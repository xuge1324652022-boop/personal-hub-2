/** 驱动模型调用办公工具的多步流程，汇总查询结果和待审批动作。 */

import { applySkills, skillContext, healthReadPolicy } from './skillRouter';
import { runAgentLoop, createAssistantMessageEventStream, withLLMStreamCleanup, LLMReplyLoopGuard, type Reply } from './minimaxRuntime.js';
import {
  streamChatCompletion,
  type AiChatError,
  type AssistantToolCall,
  type AiChatMessage,

} from '../aiChatService';
import {
  dispatchOfficeToolCall,
  getRegisteredOfficeToolDefinitions,
  type OfficeToolRuntimeContext,
} from './officeTools';
import type { recognizeScheduleFromImage } from '@/features/schedule/scheduleRecognitionService';
import type { OfficePreviewState, OfficeToolTraceItem } from './officeTypes';

export const MAX_OFFICE_TOOL_ROUNDS = 8;

/**
 * 允许在同轮中真实并发执行的只读查询工具集合；
 * 写入预览/有状态工具仍严格按序串行执行，避免并发写冲突。
 */
export const READ_ONLY_OFFICE_TOOLS = new Set<string>([
  'schedule_query_agenda',
  'tasks_query_items',
  'health_query_summary',
]);

export interface RunOfficeAgentLoopOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  enableTools: boolean;
  /** Raw user instruction before attachment serialization. */
  userInstruction?: string;
  initialMessages: AiChatMessage[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  activeUserId: string | null;
  attachedImages?: string[];
  recognizeScheduleFn?: typeof recognizeScheduleFromImage;
  streamChatFn?: typeof streamChatCompletion;
  dispatchToolFn?: typeof dispatchOfficeToolCall;
  isStillValid: () => boolean;
  onContentUpdate: (content: string) => void;
  onReasoningUpdate: (reasoning: string) => void;
  onTraceAdded: (traces: OfficeToolTraceItem[]) => void;
  onPreviewGenerated: (preview: OfficePreviewState) => void;
}

export interface OfficeAgentLoopOutcome {
  ok: boolean;
  finalContent: string;
  finalReasoning: string;
  traces: OfficeToolTraceItem[];
  preview?: OfficePreviewState;
  error?: AiChatError;
  hitMaxRounds?: boolean;
}

function summarizeFallbackFromPreviewAndTraces(
  traces: OfficeToolTraceItem[],
  preview?: OfficePreviewState
): string {
  if (preview) {
    if (preview.kind === 'minutes_action_plan') {
      const pendingCount = preview.items.filter((i) => i.needsConfirmation).length;
      const conflictCount = preview.items.filter((i) => i.scheduleConflicts.length > 0).length;
      return [
        `已解析会议纪要并结合现有日程与待办生成 **${preview.items.length} 项行动清单预览**：`,
        pendingCount > 0 ? `- 其中 **${pendingCount} 项**存在待确认字段（如责任人或截止日期），请在下方预览卡片中核对补充。` : '- 各项责任人与截止时间已齐备。',
        conflictCount > 0 ? `- 检测到 **${conflictCount} 项**存在日程或紧急任务冲突提示，已在卡片中标出。` : '- 暂未发现明显课程冲突。',
        '',
        '核对无误后点击下方「确认创建待办并导出简报」，即可批量保存待办并生成可打开的本地 Markdown 简报。',
      ].join('\n');
    }
    if (preview.kind === 'schedule_replace_plan' && preview.scheduleReplacePlan) {
      const plan = preview.scheduleReplacePlan;
      return [
        `已根据课表截图完成整表差异比对（原课表 ${plan.existingCount} 门 → 新课表 ${plan.courses.length} 门）：`,
        `- 新增 **${plan.diff.added.length}** 门、变更 **${plan.diff.modified.length}** 门、移除 **${plan.diff.removed.length}** 门、保留 **${plan.diff.unchangedCount}** 门。`,
        '',
        '请在下方预览卡片中核对差异后点击「确认替换整张课表」；替换完成后随时支持一键撤销并恢复原课表。',
      ].join('\n');
    }
    const first = preview.items[0];
    return `已核验前置条件（${preview.conditionBasis || '待办创建预演'}），为您生成待办预览「**${first?.title || ''}**」，请核对下方卡片，确认后保存。`;
  }
  if (traces.length > 0) {
    return traces.map((t) => `• **${t.label}**（来源：${t.sourceLabel}）：${t.summary}`).join('\n');
  }
  return '';
}


function parseArguments(raw: string): unknown {
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** Pi owns the tool loop, history ordering and validation. Only Hub owns credentials and approvals. */
function planningReads(text: string): AssistantToolCall[] {
  // Only preselect reads for an explicit day and a joint schedule/task request.
  const days = text.match(/今天|明天|后天/g);
  if (days?.length !== 1 || !/待办|任务/.test(text) ||
      !/课表|日程|有课|有什么安排|有空|课程/.test(text) ||
      !/排序|优先|规划|排一下|先做|安排一下/.test(text) ||
      /不要|不用|无需|别查|不查|禁止|别用|不允许|不使用|不访问|假设|举例|例如|翻译|模拟|如果|新建|创建|添加|删除|修改|<document_attachment>/.test(text)) return [];
  const relativeDay = days[0] === '明天' ? 'tomorrow' : days[0] === '今天' ? 'today' : 'day_after_tomorrow';
  const period = text.includes('下午') ? 'afternoon' : text.includes('上午') ? 'morning' : text.includes('晚上') ? 'evening' : 'all';
  const read = (name: string, args: object): AssistantToolCall => ({
    id: 'call_' + crypto.randomUUID().replace(/-/g, '').slice(0, 24),
    type:'function', function:{ name, arguments:JSON.stringify(args) },
  });
  return [read('schedule_query_agenda', { relativeDay, period }), read('tasks_query_items', {status:'open'})];
}

export async function runOfficeAgentLoop(options: RunOfficeAgentLoopOptions): Promise<OfficeAgentLoopOutcome> {
  const { baseUrl, apiKey, model, initialMessages, temperature, maxTokens, timeoutMs = 90000,
    signal, activeUserId, attachedImages, recognizeScheduleFn, isStillValid,
    streamChatFn = streamChatCompletion, dispatchToolFn = dispatchOfficeToolCall,
    onContentUpdate, onReasoningUpdate, onTraceAdded, onPreviewGenerated } = options;
  const valid = () => !signal?.aborted && isStillValid();
  const lastUser = [...initialMessages].reverse().find(m => m.role === 'user')?.content;
  const instruction = options.userInstruction ?? (typeof lastUser === 'string' && !lastUser.includes('<document_attachment') ? lastUser : '');
  const skillPlan = skillContext(instruction, initialMessages);
  const messagesWithSkills = applySkills(initialMessages, skillPlan.guide);
  const hasDocument = typeof lastUser === 'string' && lastUser.includes('<document_attachment');
  const disableThinking = /^(?:deepseek-(?:flash|v4(?:\.1)?-(?:flash|pro))|mimo-v2(?:[.-].*)?)$/i.test(model.trim())
    && !!instruction && !attachedImages?.length && !hasDocument && !skillPlan.complex
    && !/深度思考|深入分析|深入推理|详细推导|仔细推理|复杂推理|think hard|<document_attachment>/i.test(instruction);
  let retried = false;
  const firstReads = options.enableTools && !attachedImages?.length && !hasDocument ? planningReads(instruction) : [];
  const health = healthReadPolicy(instruction);
  const definitions = options.enableTools ? getRegisteredOfficeToolDefinitions().filter(tool =>
    tool.function.name !== 'health_query_summary' || health.enabled) : [];
  if (options.enableTools && health.days && !attachedImages?.length && !hasDocument && !firstReads.length) {
    firstReads.push({
      id: 'call_' + crypto.randomUUID().replace(/-/g, '').slice(0, 24),
      type: 'function',
      function: { name: 'health_query_summary', arguments: JSON.stringify({ days: health.days }) },
    });
  }
  const runtime: OfficeToolRuntimeContext = { baseUrl, apiKey, model, signal, attachedImages, recognizeScheduleFn };
  const traces: OfficeToolTraceItem[] = [];
  let preview: OfficePreviewState | undefined;
  let finalReasoning = '';
  let finalContent = '';
  let error: AiChatError | undefined;
  let rounds = 0;
  let hitMaxRounds = false;
  const tools = definitions.map(({function: spec}) => ({
    ...spec,
    executionMode: READ_ONLY_OFFICE_TOOLS.has(spec.name) ? 'parallel' as const : 'sequential' as const,
    async execute(_id: string, args: unknown) {
      if (!valid()) throw new Error('请求已取消');
      const details = await dispatchToolFn(spec.name, JSON.stringify(args), activeUserId, runtime);
      return { content: [{ type: 'text' as const, text: details.serializedResult }], details };
    },
  }));

  try {
    await runAgentLoop([], { messages: messagesWithSkills.map(wire => ({role:'user', wire})), tools }, {
      model: { id: model },
      convertToLlm: messages => messages.map(m => {
        if (m.role !== 'toolResult') return m.wire;
        return { role:'tool', tool_call_id:m.toolCallId, name:m.toolName,
          content:m.content.map(c => c.text).join('\n') };
      }),
      shouldStopAfterTurn: () => !valid() || !!error || !!preview,
    }, event => {
      if (event.type !== 'turn_end' || !valid() || !event.toolResults.length) return;
      for (const result of event.toolResults) {
        if (result.details) {
          traces.push(result.details.trace);
          if (result.details.preview) {
            preview = result.details.preview;
            onPreviewGenerated(preview);
          }
        } else {
          traces.push({ id:'pi-' + result.toolCallId, toolName:result.toolName, label:result.toolName,
            status:'query_error', sourceLabel:'工具调用失败', summary:'参数或工具执行异常，已反馈给模型纠正。',
            timestamp:new Date().toISOString() });
        }
      }
      onTraceAdded([...traces]);
      rounds++;
    }, signal, (_, context) => {
      const stream = createAssistantMessageEventStream();
      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal?.addEventListener('abort', cancel, { once:true });
      const guard = new LLMReplyLoopGuard();
      const observe = (type:'text_delta'|'thinking_delta', delta:string) => {
        if (!valid() || controller.signal.aborted) return false;
        if (!guard.feed({type,delta})) return true;
        error = {code:'STREAM_INTERRUPTED',message:'模型持续重复输出，已停止本次生成。'};
        cancel();
        return false;
      };
      hitMaxRounds = rounds >= MAX_OFFICE_TOOL_ROUNDS;
      const allowTools = definitions.length > 0 && !hitMaxRounds;
      const messages = [...context.messages];
      if (hitMaxRounds) messages.push({role:'system',content:'工具轮次已用完。仅根据已返回的结果总结，写入预览仍需用户确认。'});
      const generate = async (): Promise<void> => {
        let text = '';
        let reasoning = '';
        let calls: AssistantToolCall[] = [];
        if (valid() && allowTools && rounds === 0 && firstReads.length) {
          calls = firstReads;
        } else if (valid()) await streamChatFn({
          baseUrl, apiKey, model, messages, temperature, maxTokens, timeoutMs, signal: controller.signal,
          ...(disableThinking ? { disableThinking: true } : {}),
          ...(allowTools ? {tools:definitions, toolChoice:'auto' as const} : {}),
          onChunk(delta,full) {
            if (!observe('text_delta',delta)) return;
            text = full;
            onContentUpdate(full);
          },
          onReasoningChunk(delta,full) {
            if (!observe('thinking_delta',delta)) return;
            reasoning = full;
            onReasoningUpdate([finalReasoning,full].filter(Boolean).join('\n\n'));
          },
          onError(e) { error ??= e; },
          onComplete(full,thinking,toolCalls) {
            text = full;
            reasoning = thinking || reasoning;
            if (allowTools) calls = toolCalls ?? [];
          },
        });
        // A refusal to choose on an ordinary planning request is not a tool result.
        // Retry once with a concrete output contract, never retry a mutation.
        if (valid() && !error && !retried && !calls.length && !preview &&
            /排序|优先|先做|规划|安排|推荐|帮我选|帮我决定|你来定/.test(instruction) &&
            /(?:不能|无法|不便|不可以|不适合)(?:直接)?(?:替你|替您|代你|代您|帮你|帮您|为你|为您)(?:做|作|决定|选择|安排)/.test(text)) {
          retried = true;
          messages.push({role:'system', content:'用户要求的是具体建议。若需要个人数据，请先查工具。依据已有信息给出首选方案、理由和下一步，说明假设。只做建议，不代表用户作承诺或写入数据。'});
          onContentUpdate('');
          return generate();
        }
        if (!valid() || error) calls = [];
        finalReasoning = [finalReasoning,reasoning].filter(Boolean).join('\n\n');
        const reply: Reply = {
          role:'assistant', timestamp:Date.now(),
          stopReason: !valid() ? 'aborted' : error ? 'error' : calls.length ? 'toolUse' : 'stop',
          wire:{role:'assistant',content:text || null, ...(reasoning ? {reasoning_content:reasoning} : {}),
            ...(calls.length ? {tool_calls:calls} : {})},
          content:[{type:'text',text}, ...calls.map(tc => ({type:'toolCall' as const, id:tc.id,
            name:tc.function.name, arguments:parseArguments(tc.function.arguments)}))],
        };
        finalContent = calls.length ? '' : text.trim();
        if (calls.length && text && valid()) onContentUpdate('');
        stream.push({type:'done',message:reply});
      };
      void generate().catch(() => {
        error ??= {code:'UNKNOWN', message:'模型请求未完成，请重试。'};
        cancel();
      });
      return withLLMStreamCleanup(stream, {signal:controller.signal,
        close:() => signal?.removeEventListener('abort',cancel)});
    });
  } catch {
    error ??= {code:'UNKNOWN', message:'智能体运行异常，请重试。'};
  }
  if (!valid()) error = {code:'ABORTED',message:'模型生成已主动停止。'};
  if (!error) {
    if (preview || !finalContent) finalContent = summarizeFallbackFromPreviewAndTraces(traces,preview);
    if (finalContent) onContentUpdate(finalContent);
    else error = {code:'STREAM_INTERRUPTED',message:'模型未返回有效内容，请重试。'};
  }
  return {ok:!error, finalContent, finalReasoning, traces, preview, error, hitMaxRounds};
}
