/** 适配模型请求与流式响应，组装消息和工具调用并处理取消。 */

import { Channel, invoke } from '@tauri-apps/api/core';
import { bindAbortToNativeRequest } from '@/shared/nativeRequest';
import { isTauriEnvironment } from '@/shared/tauriEnvironment';
/**
 * 真实大模型通信与流式对话服务
 * 兼容 OpenAI / DeepSeek 等标准 Chat Completion 流式 (SSE) 协议
 * 严格落实规格书 6.1、6.4、14.2 节规范与全部 P1 阻断项修复：
 * 1. 外部端点严格限制 HTTPS 协议，阻止未加密 HTTP 泄漏密钥
 * 2. 彻底杜绝假成功：连接探测严格验证大模型 JSON 与实际 message/delta 结构，识别 HTML 代理页与 choices: [{}] 空结构
 * 3. 流式处理识别流内 error 帧并中断报错，空输出收 [DONE] 判为失败，中途断流严格判定为失败并保留已生成文本
 * 4. 成功、异常和取消全路径显式释放与取消流资源 (cancel + releaseLock)
 */

import { validateBaseUrlSecurity, buildChatCompletionsUrl } from './aiConfigStore';

export type ChatContentPart =
  | {
      type: 'text';
      text: string;
    }
  | {
      type: 'image_url';
      image_url: {
        url: string;
        detail?: 'auto' | 'low' | 'high';
      };
    };

export interface AssistantToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface ToolCallDeltaChunk {
  index?: number;
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
}

export interface ChatToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ChatContentPart[] | null;
  reasoning_content?: string;
  tool_calls?: AssistantToolCall[];
  tool_call_id?: string;
  name?: string;
}

export function formatMultimodalUserContent(
  text: string,
  imageUrls: string[]
): string | ChatContentPart[] {
  const trimmedText = text.trim();
  if (imageUrls.length === 0) {
    return trimmedText;
  }

  const parts: ChatContentPart[] = [
    {
      type: 'text',
      text: trimmedText || '请查看我发送的图片并回复。',
    },
    ...imageUrls.map(
      (url): ChatContentPart => ({
        type: 'image_url',
        image_url: { url },
      })
    ),
  ];
  return parts;
}

export interface StreamChatOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: AiChatMessage[];
  tools?: ChatToolDefinition[];
  disableThinking?: boolean;
  toolChoice?: 'auto' | 'none';
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  onChunk: (chunk: string, fullContent: string) => void;
  onReasoningChunk?: (chunk: string, fullReasoning: string) => void;
  onToolCallDelta?: (toolCalls: AssistantToolCall[]) => void;
  onError: (error: AiChatError) => void;
  onComplete: (
    fullContent: string,
    fullReasoning?: string,
    toolCalls?: AssistantToolCall[],
    finishReason?: string
  ) => void | Promise<void>;
}

export type AiErrorCode =
  | 'NO_API_KEY'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'UNAUTHORIZED'
  | 'INSUFFICIENT_BALANCE'
  | 'RATE_LIMITED'
  | 'SERVER_ERROR'
  | 'INVALID_REQUEST'
  | 'UNSUPPORTED_TOOLS'
  | 'ABORTED'
  | 'STREAM_INTERRUPTED'
  | 'UNKNOWN';

export interface AiChatError {
  code: AiErrorCode;
  statusCode?: number;
  message: string;
  details?: string;
}

/**
 * 安全释放与取消 ReadableStreamReader 资源
 */
async function safeReleaseReader(reader: ReadableStreamDefaultReader<Uint8Array> | null | undefined): Promise<void> {
  if (!reader) return;
  try {
    await reader.cancel();
  } catch {
    // 忽略 cancel 抛错
  }
  try {
    reader.releaseLock();
  } catch {
    // 忽略 releaseLock 抛错
  }
}

/**
 * 判断当前是否处于明确的断网状态
 */
export function isOffline(): boolean {
  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    return !navigator.onLine;
  }
  return false;
}

/**
 * 解析并分类 HTTP 错误或网络异常为友好且具体的中文错误对象
 */
export async function parseAiError(response?: Response, error?: unknown): Promise<AiChatError> {
  // 1. 如果明确断网或发生网络层抛错
  if (isOffline()) {
    return {
      code: 'NETWORK_ERROR',
      message: '网络连接不可用，请检查您的网络设置或网络代理后重试。',
    };
  }

  if (error instanceof Error) {
    if (error.name === 'AbortError') {
      return {
        code: 'ABORTED',
        message: '模型生成已主动停止。',
      };
    }

    const errStr = error.message.toLowerCase();
    if (
      errStr.includes('failed to fetch') ||
      errStr.includes('networkerror') ||
      errStr.includes('enotfound') ||
      errStr.includes('econnrefused') ||
      errStr.includes('network')
    ) {
      return {
        code: 'NETWORK_ERROR',
        message: '无法连接到模型服务地址，请检查网络连接、API 基础地址或代理配置是否正常。',
        details: error.message,
      };
    }
  }

  // 2. 如果存在 HTTP 响应状态码
  if (response) {
    const status = response.status;
    let detailMsg = '';
    try {
      const text = await response.text();
      try {
        const json = JSON.parse(text);
        detailMsg = json.error?.message || json.message || text;
      } catch {
        detailMsg = text;
      }
    } catch {
      // 无法读取响应体时忽略
    }

    if (status === 401 || status === 403) {
      return {
        code: 'UNAUTHORIZED',
        statusCode: status,
        message: 'API 密钥无效或已过期 (HTTP 401/403)。请在「系统设置」中检查并重新填入有效的 API Key。',
        details: detailMsg,
      };
    }

    if (
      status === 402 ||
      (status !== 429 &&
        (/insufficient\s+balance/i.test(detailMsg) || detailMsg.includes('余额不足')))
    ) {
      return {
        code: 'INSUFFICIENT_BALANCE',
        statusCode: status,
        message: `账户余额不足 (HTTP ${status})。请为当前模型服务商账号充值，或在「系统设置」中更换其他可用 API Key。`,
        details: detailMsg,
      };
    }

    if (status === 429) {
      return {
        code: 'RATE_LIMITED',
        statusCode: status,
        message: 'API 速率限制或账户额度不足 (HTTP 429)。请检查您的模型账户余额或稍后重试。',
        details: detailMsg,
      };
    }

    if (status === 400 || status === 404 || status === 422) {
      const lowerDetail = detailMsg.toLowerCase();
      if (
        (lowerDetail.includes('tool') || lowerDetail.includes('function')) &&
        (lowerDetail.includes('not support') ||
          lowerDetail.includes('unsupported') ||
          lowerDetail.includes('does not support') ||
          lowerDetail.includes('not enabled') ||
          detailMsg.includes('不支持'))
      ) {
        return {
          code: 'UNSUPPORTED_TOOLS',
          statusCode: status,
          message: `当前所选模型不支持工具调用 (HTTP ${status})。请切换至支持工具调用的兼容模型（如 deepseek-chat / deepseek-flash / gpt-4o-mini）。`,
          details: detailMsg,
        };
      }
      return {
        code: 'INVALID_REQUEST',
        statusCode: status,
        message: `模型端点或模型名称无效 (HTTP ${status})。请在「系统设置」中核对模型名称（例如 deepseek-chat）和 Base URL。`,
        details: detailMsg,
      };
    }

    if (status >= 500) {
      return {
        code: 'SERVER_ERROR',
        statusCode: status,
        message: `大模型服务提供商服务端异常 (HTTP ${status})。服务可能正在维护，请稍后再试。`,
        details: detailMsg,
      };
    }

    return {
      code: 'UNKNOWN',
      statusCode: status,
      message: `请求模型服务异常 (HTTP ${status})：${detailMsg || '未知错误'}`,
      details: detailMsg,
    };
  }

  // 3. 兜底未知异常
  return {
    code: 'UNKNOWN',
    message: error instanceof Error ? error.message : '与大模型服务通信发生未知异常',
  };
}

/**
 * 按流式 index 增量拼接 OpenAI / DeepSeek 标准 delta.tool_calls 分片
 */
export function createToolCallStreamAccumulator() {
  const slots = new Map<
    number,
    { id: string; name: string; argumentsText: string }
  >();

  return {
    push(deltas: unknown): boolean {
      if (!Array.isArray(deltas) || deltas.length === 0) return false;
      let changed = false;
      deltas.forEach((rawItem, fallbackIdx) => {
        if (!rawItem || typeof rawItem !== 'object') return;
        const item = rawItem as ToolCallDeltaChunk;
        const idx = typeof item.index === 'number' && item.index >= 0 ? item.index : fallbackIdx;
        let slot = slots.get(idx);
        if (!slot) {
          slot = {
            id: '',
            name: '',
            argumentsText: '',
          };
          slots.set(idx, slot);
        }
        if (typeof item.id === 'string' && item.id.trim()) {
          slot.id = item.id.trim();
          changed = true;
        }
        if (typeof item.function?.name === 'string' && item.function.name) {
          slot.name += item.function.name;
          changed = true;
        }
        if (typeof item.function?.arguments === 'string' && item.function.arguments.length > 0) {
          slot.argumentsText += item.function.arguments;
          changed = true;
        }
      });
      return changed;
    },
    build(): AssistantToolCall[] {
      const sortedIndices = Array.from(slots.keys()).sort((a, b) => a - b);
      const result: AssistantToolCall[] = [];
      for (const idx of sortedIndices) {
        const slot = slots.get(idx)!;
        const trimmedName = slot.name.trim();
        if (!trimmedName) continue;
        result.push({
          id: slot.id || `call_${idx}_${Date.now()}`,
          type: 'function',
          function: {
            name: trimmedName,
            arguments: slot.argumentsText.trim() || '{}',
          },
        });
      }
      return result;
    },
  };
}

/**
 * 核心流式对话调用 (OpenAI SSE 协议，支持原生 Function Calling 流式分片拼接)
 * 严格杜绝假成功：
 * 1. 流内异常立即中断并报错
 * 2. 收到 [DONE] 但既无文本/思考输出也无有效 tool_calls 时严格判定为失败
 * 3. 未收到 [DONE] 断流判定为失败并保留已生成文本
 * 4. 成功、失败、异常、取消、超时全路径释放流资源
 */
export async function streamChatCompletion(options: StreamChatOptions): Promise<void> {
  const {
    baseUrl,
    apiKey,
    model,
    messages,
    tools,
    toolChoice,
    temperature = 0.7,
    maxTokens = 2048,
    timeoutMs = 90000,
    signal,
    onChunk,
    onReasoningChunk,
    onToolCallDelta,
    onError,
    onComplete,
  } = options;

  // 0. 前置取消守卫：若外部 signal 已主动取消，立即退出
  if (signal?.aborted) {
    onError({
      code: 'ABORTED',
      message: '模型生成已主动停止。',
    });
    return;
  }

  // 1. 前置安全校验：API Base URL 协议校验（强制 HTTPS，阻断外部明文 HTTP）
  const urlSec = validateBaseUrlSecurity(baseUrl);
  if (!urlSec.valid) {
    onError({
      code: 'INVALID_REQUEST',
      message: urlSec.error || 'API Base URL 安全校验不通过。',
    });
    return;
  }

  // 2. 前置检查：API Key 是否为空
  if (!apiKey || !apiKey.trim()) {
    onError({
      code: 'NO_API_KEY',
      message: '未配置大模型 API Key。请前往「系统设置」填写当前端点对应的 API Key。',
    });
    return;
  }

  // 3. 前置检查：是否处于脱机状态
  if (isOffline()) {
    onError({
      code: 'NETWORK_ERROR',
      message: '网络连接不可用，请检查网络设置后重试。',
    });
    return;
  }

  const hasTools = Array.isArray(tools) && tools.length > 0;
  const timeoutSec = Math.max(5, Math.ceil(timeoutMs / 1000));

  // 【桌面原生通道】：优先调用 Rust 原生流式通道（突破 WebView2 代理限制，纯内存传递，支持在途停止）
  if (isTauriEnvironment()) {
    if (signal?.aborted) {
      onError({
        code: 'ABORTED',
        message: '模型生成已主动停止。',
      });
      return;
    }

    try {
      const reqId = `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      let streamFinished = false;

      const streamChannel = new Channel<{
        event_type: 'chunk' | 'error' | 'done' | 'aborted';
        content?: string;
        reasoning_content?: string;
        tool_calls_delta?: ToolCallDeltaChunk[];
        finish_reason?: string;
        error_code?: AiErrorCode;
        error_message?: string;
      }>();

      let fullContent = '';
      let fullReasoning = '';
      let lastFinishReason: string | undefined;
      const toolAcc = createToolCallStreamAccumulator();

      streamChannel.onmessage = (event) => {
        if (event.event_type === 'chunk') {
          if (event.content) {
            fullContent += event.content;
            onChunk(event.content, fullContent);
          }
          if (event.reasoning_content) {
            fullReasoning += event.reasoning_content;
            onReasoningChunk?.(event.reasoning_content, fullReasoning);
          }
          if (event.tool_calls_delta && toolAcc.push(event.tool_calls_delta)) {
            onToolCallDelta?.(toolAcc.build());
          }
          if (event.finish_reason) {
            lastFinishReason = event.finish_reason;
          }
        } else if (event.event_type === 'done') {
          if (streamFinished) return;
          streamFinished = true;
          const finalToolCalls = toolAcc.build();
          if (!fullContent.trim() && !fullReasoning.trim() && finalToolCalls.length === 0) {
            onError({
              code: 'INVALID_REQUEST',
              message: '服务端返回的模型响应内容为空，未生成任何实质文本或工具调用。',
            });
          } else {
            onComplete(
              fullContent,
              fullReasoning,
              finalToolCalls.length > 0 ? finalToolCalls : undefined,
              lastFinishReason
            );
          }
        } else if (event.event_type === 'aborted') {
          if (streamFinished) return;
          streamFinished = true;
          onError({
            code: 'ABORTED',
            message: event.error_message || '模型生成已主动停止。',
          });
        } else if (event.event_type === 'error') {
          if (streamFinished) return;
          streamFinished = true;
          onError({
            code: event.error_code || 'SERVER_ERROR',
            message: event.error_message || '模型生成失败',
          });
        }
      };

      if (signal?.aborted) {
        onError({ code: 'ABORTED', message: '模型生成已主动停止。' });
        return;
      }
      const unbindAbort = bindAbortToNativeRequest(invoke, reqId, signal);

      try {
        await invoke('native_chat_stream', {
          request: {
            request_id: reqId,
            ...(options.disableThinking ? { disable_thinking: true } : {}),
            base_url: baseUrl,
            api_key: apiKey,
            model,
            messages,
            temperature,
            max_tokens: maxTokens,
            timeout_seconds: timeoutSec,
            ...(hasTools
              ? {
                  tools,
                  ...(toolChoice ? { tool_choice: toolChoice } : {}),
                }
              : {}),
          },
          onEvent: streamChannel,
        });

        // 核心终点保障：原生调用结束后，检查是否收到终止事件，避免一直卡在“生成中”
        if (!streamFinished) {
          streamFinished = true;
          const isAborted = signal?.aborted;
          onError({
            code: isAborted ? 'ABORTED' : 'STREAM_INTERRUPTED',
            message: isAborted ? '模型生成已主动停止。' : '原生流式通道已关闭，但未收到服务端终止帧 [DONE]。',
          });
        }
        return;
      } catch (nativeErr: any) {
        // 核心防重复策略：原生请求已发出且失败，坚决不自动退回 WebView fetch 重发！
        if (!streamFinished) {
          streamFinished = true;
          const isAborted = signal?.aborted || nativeErr?.message?.includes('主动停止');
          onError({
            code: isAborted ? 'ABORTED' : 'NETWORK_ERROR',
            message: isAborted ? '模型生成已主动停止。' : (nativeErr?.message || '原生流式请求异常'),
          });
        }
        return;
      } finally {
        unbindAbort();
      }
    } catch (importErr) {
      console.warn('[AiChatService] 导入 Tauri IPC 模块失败，回退至 Web fetch:', importErr);
    }
  }

  // 4. 构建标准端点（与凭据索引严格共用同一个 URL 构造逻辑）与超时控制器
  const url = buildChatCompletionsUrl(baseUrl);
  const internalController = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => internalController.abort();
  if (signal) {
    if (signal.aborted) {
      onError({ code: 'ABORTED', message: '模型生成已主动停止。' });
      return;
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timerId = setTimeout(() => {
    timedOut = true;
    internalController.abort();
  }, timeoutMs);

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: model.trim(),
        messages,
        stream: true,
        ...(options.disableThinking ? { thinking: { type: 'disabled' } } : {}),
        temperature,
        max_tokens: maxTokens,
        ...(hasTools
          ? {
              tools,
              ...(toolChoice ? { tool_choice: toolChoice } : {}),
            }
          : {}),
      }),
      signal: internalController.signal,
    });
  } catch (err: unknown) {
    clearTimeout(timerId);
    signal?.removeEventListener('abort', onExternalAbort);
    if (timedOut) {
      onError({
        code: 'TIMEOUT',
        message: '请求模型服务超时，请检查网络连接或稍后重试。',
      });
      return;
    }
    const errorObj = await parseAiError(undefined, err);
    onError(errorObj);
    return;
  }

  // 5. 检查 HTTP 状态码
  if (!response.ok) {
    clearTimeout(timerId);
    signal?.removeEventListener('abort', onExternalAbort);
    const errorObj = await parseAiError(response);
    onError(errorObj);
    return;
  }

  // 6. 检查 Content-Type：防 HTML 代理拦截页冒充 200
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    clearTimeout(timerId);
    signal?.removeEventListener('abort', onExternalAbort);
    onError({
      code: 'INVALID_REQUEST',
      message: '服务端返回了 HTML 页面而非大模型流式响应，疑似代理重定向或无效端点，调用失败。',
    });
    return;
  }

  // 7. 读取 SSE 响应流
  if (!response.body) {
    clearTimeout(timerId);
    signal?.removeEventListener('abort', onExternalAbort);
    onError({
      code: 'SERVER_ERROR',
      message: '服务端响应体为空，无法建立流式传输。',
    });
    return;
  }

  let fullContent = '';
  let fullReasoning = '';
  let lastFinishReason: string | undefined;
  let receivedDone = false;
  const toolAcc = createToolCallStreamAccumulator();
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith(':')) {
          continue;
        }

        // 正常流式结束符
        if (line === 'data: [DONE]') {
          receivedDone = true;
          const finalToolCalls = toolAcc.build();
          const hasOutput =
            fullContent.trim().length > 0 ||
            fullReasoning.trim().length > 0 ||
            finalToolCalls.length > 0;
          await safeReleaseReader(reader);

          if (!hasOutput) {
            onError({
              code: 'SERVER_ERROR',
              message: '大模型服务返回了空的生成内容（未接收到任何有效输出即结束），调用失败。',
            });
            return;
          }

          await onComplete(
            fullContent,
            fullReasoning,
            finalToolCalls.length > 0 ? finalToolCalls : undefined,
            lastFinishReason
          );
          return;
        }

        if (line.startsWith('data:')) {
          const jsonStr = line.slice(5).trim();
          try {
            const parsed = JSON.parse(jsonStr);

            if (parsed.error) {
              const streamErrMsg =
                parsed.error.message ||
                (typeof parsed.error === 'string' ? parsed.error : '模型生成中途出现异常');

              await safeReleaseReader(reader);
              onError({
                code: 'SERVER_ERROR',
                message: `大模型流式生成异常中断：${streamErrMsg}（已保留已生成内容）`,
                details: JSON.stringify(parsed.error),
              });
              return;
            }

            const choice0 = parsed.choices?.[0];
            const delta = choice0?.delta;
            if (typeof choice0?.finish_reason === 'string' && choice0.finish_reason) {
              lastFinishReason = choice0.finish_reason;
            }

            if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
              const chunk = delta.reasoning_content;
              fullReasoning += chunk;
              if (onReasoningChunk) {
                onReasoningChunk(chunk, fullReasoning);
              }
            }

            if (typeof delta?.content === 'string' && delta.content.length > 0) {
              const chunk = delta.content;
              fullContent += chunk;
              onChunk(chunk, fullContent);
            }

            if (Array.isArray(delta?.tool_calls) && toolAcc.push(delta.tool_calls)) {
              onToolCallDelta?.(toolAcc.build());
            }
          } catch {
            // 忽略非 JSON 行
          }
        }
      }
    }

    await safeReleaseReader(reader);

    if (!receivedDone && !signal?.aborted && !timedOut) {
      onError({
        code: 'STREAM_INTERRUPTED',
        message: '大模型流式传输中途异常中断（未收到完整结束标记），已保留已接收的部分内容。',
      });
      return;
    }

    if (timedOut) {
      onError({
        code: 'TIMEOUT',
        message: '流式生成响应超时，请稍后重试。',
      });
      return;
    }

    if (receivedDone) {
      const finalToolCalls = toolAcc.build();
      const hasOutput =
        fullContent.trim().length > 0 ||
        fullReasoning.trim().length > 0 ||
        finalToolCalls.length > 0;
      if (!hasOutput) {
        onError({
          code: 'SERVER_ERROR',
          message: '大模型服务返回了空的生成内容，调用失败。',
        });
        return;
      }
      await onComplete(
        fullContent,
        fullReasoning,
        finalToolCalls.length > 0 ? finalToolCalls : undefined,
        lastFinishReason
      );
    }
  } catch (err: unknown) {
    await safeReleaseReader(reader);
    if (signal?.aborted) {
      onError({
        code: 'ABORTED',
        message: '模型生成已主动停止。',
      });
      return;
    }
    if (timedOut) {
      onError({
        code: 'TIMEOUT',
        message: '请求模型服务超时，请检查网络连接或稍后重试。',
      });
      return;
    }
    const errorObj = await parseAiError(undefined, err);
    onError(errorObj);
  } finally {
    clearTimeout(timerId);
    signal?.removeEventListener('abort', onExternalAbort);
    try {
      reader.releaseLock();
    } catch {
      // 忽略
    }
  }
}

/**
 * 轻量测试大模型连接性（用于「设置」页的“测试连接”功能）
 * 【P1 核心修复】：
 * 1. 外部端点严格校验 HTTPS 协议
 * 2. 严格检查 Content-Type 是否为 JSON，杜绝 HTTP 200 HTML 代理假成功
 * 3. 严格解析验证 choices 结构与实际 message/delta 字段，杜绝 choices: [{}] 空结构假成功
 */
export async function testModelConnection(
  config: {
    baseUrl: string;
    apiKey: string;
    model: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
  optionalTimeoutMs?: number,
  optionalSignal?: AbortSignal
): Promise<{ ok: boolean; message: string; code?: AiErrorCode; details?: string }> {
  const signal = config.signal || optionalSignal;
  const timeoutMs = config.timeoutMs ?? optionalTimeoutMs ?? 12000;
  const { baseUrl, apiKey, model } = config;

  // 0. 前置取消守卫：若外部 signal 已主动取消，绝不调用任何原生或网络接口，立即退出
  if (signal?.aborted) {
    return {
      ok: false,
      code: 'ABORTED',
      message: '模型生成已主动停止。',
    };
  }

  // 1. 安全校验：外部端点 HTTPS 协议强制
  const urlSec = validateBaseUrlSecurity(baseUrl);
  if (!urlSec.valid) {
    return {
      ok: false,
      code: 'INVALID_REQUEST',
      message: urlSec.error || 'Base URL 协议不合规。',
    };
  }

  // 2. 密钥检查
  if (!apiKey || !apiKey.trim()) {
    return {
      ok: false,
      code: 'NO_API_KEY',
      message: '请先填入当前端点对应的 API Key 再测试连接。',
    };
  }

  // 3. 离线检查
  if (isOffline()) {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      message: '网络连接不可用，请检查网络后再试。',
    };
  }

  // 【核心架构增强】：在桌面端环境优先调用 Rust 原生智能网络桥接
  // 彻底解除 Windows WebView2 在本地回环代理 (127.0.0.1:xxxx) 下受 AppContainer 隔离导致的超时阻断
  if (isTauriEnvironment()) {
    if (signal?.aborted) {
      return {
        ok: false,
        code: 'ABORTED',
        message: '模型生成已主动停止。',
      };
    }

    const reqId = `test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let unbindAbort: (() => void) | undefined;
    try {

      unbindAbort = bindAbortToNativeRequest(invoke, reqId, signal);

      if (signal?.aborted) {
        return {
          ok: false,
          code: 'ABORTED',
          message: '模型生成已主动停止。',
        };
      }

      const timeoutSec = Math.ceil(timeoutMs / 1000);
      const nativeRes = await invoke<{
        ok: boolean;
        status_code: number;
        code: AiErrorCode;
        message: string;
        elapsed_ms: number;
        network_mode: string;
        proxy_used?: string;
        details?: string;
        diagnosis_log: string;
      }>('test_model_connection_native', {
        request: {
          base_url: baseUrl,
          api_key: apiKey,
          model,
          timeout_seconds: timeoutSec,
          request_id: reqId,
        },
      });

      if (signal?.aborted) {
        return {
          ok: false,
          code: 'ABORTED',
          message: '模型生成已主动停止。',
        };
      }

      return {
        ok: nativeRes.ok,
        code: nativeRes.code,
        message: nativeRes.message,
        details: nativeRes.details || `底层网络模式: ${nativeRes.network_mode} (耗时: ${nativeRes.elapsed_ms}ms) | ${nativeRes.diagnosis_log}`,
      };
    } catch (invokeErr: any) {
      if (signal?.aborted) {
        return {
          ok: false,
          code: 'ABORTED',
          message: '模型生成已主动停止。',
        };
      }
      return {
        ok: false,
        code: 'NETWORK_ERROR',
        message: `原生网络连接测试异常：${invokeErr?.message || String(invokeErr)}`,
      };
    } finally {
      unbindAbort?.();
    }
  }

  // 4. 构建统一请求端点（与凭据索引严格共用同一个 URL 构造逻辑）
  const url = buildChatCompletionsUrl(baseUrl);

  const controller = new AbortController();
  let isTimedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let externalAbortHandler: (() => void) | null = null;

  try {
    // 若外部 signal 已主动取消，立即退出
    if (signal?.aborted) {
      return {
        ok: false,
        code: 'ABORTED',
        message: '模型生成已主动停止。',
      };
    }

    if (signal) {
      externalAbortHandler = () => {
        controller.abort();
      };
      signal.addEventListener('abort', externalAbortHandler, { once: true });
    }

    // 启动超时计时器（默认 12 秒）
    timeoutId = setTimeout(() => {
      isTimedOut = true;
      controller.abort();
    }, timeoutMs);

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: model.trim(),
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        stream: false,
      }),
      signal: controller.signal,
    });

    // 4. HTTP 状态码拦截
    if (!res.ok) {
      const err = await parseAiError(res);
      return {
        ok: false,
        code: err.code,
        message: err.message,
      };
    }

    // 5. 【P1 修复】：检查 Content-Type，杜绝 HTML 代理拦截页伪造 200 假成功
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('application/json')) {
      return {
        ok: false,
        code: 'INVALID_REQUEST',
        message: `服务端返回了非 JSON 格式响应 (Content-Type: ${contentType || '未知'})，疑似网络代理拦截页或无效端点，握手失败。`,
      };
    }

    // 6. 【P1 修复】：深入解析 JSON 结构，验证是否为真实大模型有效响应
    let json: any;
    try {
      json = await res.json();
    } catch (jsonErr: unknown) {
      // 【核心修复】：若响应体读取过程中发生超时或主动取消，坚决不作为普通 JSON 语法错误吞掉，交给外层统一处理
      if (isTimedOut || signal?.aborted || (jsonErr instanceof Error && jsonErr.name === 'AbortError')) {
        throw jsonErr;
      }
      return {
        ok: false,
        code: 'INVALID_REQUEST',
        message: '服务端响应体无法解析为合法 JSON，握手失败。',
      };
    }

    if (json.error) {
      return {
        ok: false,
        code: 'SERVER_ERROR',
        message: `模型服务端返回错误：${json.error.message || JSON.stringify(json.error)}`,
      };
    }

    if (!json.choices || !Array.isArray(json.choices) || json.choices.length === 0) {
      return {
        ok: false,
        code: 'INVALID_REQUEST',
        message: '服务端返回的 JSON 中缺少标准 choices 数组，非有效大模型端点，握手失败。',
      };
    }

    // 【P1 核心修复】：严格校验 choices[0] 是否包含实质性模型生成内容
    // 彻底拦截 choices: [{}]、空字符串 message.content: ""、纯空格文本、空工具列表 tool_calls: [] 等假成功
    const firstChoice = json.choices[0];
    const hasValidContent =
      firstChoice &&
      typeof firstChoice === 'object' &&
      ((firstChoice.message &&
        typeof firstChoice.message === 'object' &&
        ((typeof firstChoice.message.content === 'string' &&
          firstChoice.message.content.trim().length > 0) ||
          (typeof firstChoice.message.reasoning_content === 'string' &&
            firstChoice.message.reasoning_content.trim().length > 0) ||
          (Array.isArray(firstChoice.message.tool_calls) &&
            firstChoice.message.tool_calls.length > 0))) ||
        (firstChoice.delta &&
          typeof firstChoice.delta === 'object' &&
          ((typeof firstChoice.delta.content === 'string' &&
            firstChoice.delta.content.trim().length > 0) ||
            (typeof firstChoice.delta.reasoning_content === 'string' &&
              firstChoice.delta.reasoning_content.trim().length > 0) ||
            (Array.isArray(firstChoice.delta.tool_calls) &&
              firstChoice.delta.tool_calls.length > 0))) ||
        (typeof firstChoice.text === 'string' && firstChoice.text.trim().length > 0));

    if (!hasValidContent) {
      return {
        ok: false,
        code: 'INVALID_REQUEST',
        message:
          '服务端返回的模型响应内容为空（空字符串、空工具列表或缺失实质输出），非有效模型应答，握手失败。',
      };
    }

    return {
      ok: true,
      message: `连接成功！已成功握手大模型 [${model}] (HTTP 200 验证通过)。`,
    };
  } catch (err: unknown) {
    // 【核心修复】：将超时与主动取消分别处理
    if (isTimedOut) {
      return {
        ok: false,
        code: 'TIMEOUT',
        message: '连接测试超时，请检查网络或稍后重试',
      };
    }

    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      return {
        ok: false,
        code: 'ABORTED',
        message: '模型生成已主动停止。',
      };
    }

    const errorObj = await parseAiError(undefined, err);
    return {
      ok: false,
      code: errorObj.code,
      message: errorObj.message,
    };
  } finally {
    // 【核心修复】：在所有退出路径（成功、失败、异常、超时、取消）严格清理计时器与事件监听
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
    if (signal && externalAbortHandler) {
      signal.removeEventListener('abort', externalAbortHandler);
    }
  }
}
