/** 处理 Streamable HTTP 的 MCP 会话、JSON-RPC 消息及事件流。 */

import { executeMcpHttp, McpHttpTransport } from './mcpTransport';

export const MCP_PROTOCOL_VERSION = '2025-03-26';

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpToolContentItem {
  type: string;
  text?: string;
  mimeType?: string;
  data?: string;
  [key: string]: unknown;
}

export interface McpToolCallResult {
  content: McpToolContentItem[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  raw?: unknown;
}

export type McpErrorCode =
  | 'UNAUTHORIZED'
  | 'SESSION_EXPIRED'
  | 'RPC_ERROR'
  | 'HTTP_ERROR'
  | 'INVALID_RESPONSE'
  | 'NETWORK_ERROR';

export class McpClientError extends Error {
  code: McpErrorCode;
  statusCode?: number;

  constructor(code: McpErrorCode, message: string, statusCode?: number) {
    super(message);
    this.name = 'McpClientError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: string | number | null;
  result?: unknown;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
}

/**
 * 解析 Streamable HTTP 下服务端返回的 SSE (text/event-stream) 数据帧
 */
export function parseSseJsonRpcMessages(sseText: string): JsonRpcResponse[] {
  const normalized = sseText.replace(/\r\n/g, '\n');
  const blocks = normalized.split('\n\n');
  const parsed: JsonRpcResponse[] = [];

  for (const block of blocks) {
    const trimmedBlock = block.trim();
    if (!trimmedBlock) continue;

    const dataLines: string[] = [];
    for (const rawLine of trimmedBlock.split('\n')) {
      if (rawLine.startsWith(':')) continue; // keepalive / comment
      if (rawLine.startsWith('data:')) {
        dataLines.push(rawLine.slice('data:'.length).trimStart());
      }
    }

    if (dataLines.length === 0) continue;
    const payloadStr = dataLines.join('\n').trim();
    if (!payloadStr || payloadStr === '[DONE]') continue;

    try {
      const obj = JSON.parse(payloadStr);
      if (Array.isArray(obj)) {
        for (const item of obj) {
          if (item && typeof item === 'object') parsed.push(item as JsonRpcResponse);
        }
      } else if (obj && typeof obj === 'object') {
        parsed.push(obj as JsonRpcResponse);
      }
    } catch {
      // 忽略非 JSON SSE 消息帧
    }
  }

  return parsed;
}

function extractMatchingRpcResponse(
  body: string,
  contentType: string,
  expectedId: string | number
): JsonRpcResponse {
  const ct = (contentType || '').toLowerCase();

  if (ct.includes('text/html')) {
    throw new McpClientError(
      'UNAUTHORIZED',
      'MCP 服务端返回了登录 HTML 页面（可能授权已失效），请重新连接并授权 Suunto 账号'
    );
  }

  let messages: JsonRpcResponse[];
  if (ct.includes('text/event-stream') || (!ct.includes('json') && body.includes('\ndata:'))) {
    messages = parseSseJsonRpcMessages(body);
  } else {
    try {
      const parsed = JSON.parse(body);
      messages = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      if (body.includes('data:')) {
        messages = parseSseJsonRpcMessages(body);
      } else {
        throw new McpClientError(
          'INVALID_RESPONSE',
          `MCP 响应非合法 JSON 或 SSE 格式: ${body.slice(0, 160)}`
        );
      }
    }
  }

  const exact = messages.find((m) => m.id === expectedId);
  if (exact) return exact;

  const firstWithPayload = messages.find(
    (m) => m.result !== undefined || m.error !== undefined
  );
  if (firstWithPayload) return firstWithPayload;

  throw new McpClientError('INVALID_RESPONSE', 'MCP 响应中未包含匹配的 JSON-RPC 结果');
}

export interface StreamableHttpMcpClientOptions {
  serverUrl: string;
  getAccessToken: () => Promise<string | null>;
  refreshAccessToken?: () => Promise<string | null>;
  transport?: McpHttpTransport;
  clientInfo?: { name: string; version: string };
  timeoutSeconds?: number;
}

export class StreamableHttpMcpClient {
  private readonly serverUrl: string;
  private readonly getAccessToken: () => Promise<string | null>;
  private readonly refreshAccessToken?: () => Promise<string | null>;
  private readonly transport?: McpHttpTransport;
  private readonly clientInfo: { name: string; version: string };
  private readonly defaultTimeoutSeconds: number;

  private sessionId: string | null = null;
  private protocolVersion = MCP_PROTOCOL_VERSION;
  private initialized = false;
  private rpcSeq = 1;
  private serverInfo: Record<string, unknown> | null = null;

  constructor(options: StreamableHttpMcpClientOptions) {
    this.serverUrl = options.serverUrl;
    this.getAccessToken = options.getAccessToken;
    this.refreshAccessToken = options.refreshAccessToken;
    this.transport = options.transport;
    this.clientInfo = options.clientInfo || {
      name: 'personal-hub-desktop',
      version: '1.0.0',
    };
    this.defaultTimeoutSeconds = options.timeoutSeconds ?? 90;
  }

  getSessionId(): string | null {
    return this.sessionId;
  }

  getProtocolVersion(): string {
    return this.protocolVersion;
  }

  getServerInfo(): Record<string, unknown> | null {
    return this.serverInfo;
  }

  private async postJsonRpc(
    payload: Record<string, unknown>,
    token: string,
    timeoutSeconds: number
  ) {
    const headers: Record<string, string> = {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'MCP-Protocol-Version': this.protocolVersion,
    };
    if (this.sessionId) {
      headers['Mcp-Session-Id'] = this.sessionId;
    }

    return executeMcpHttp(
      {
        url: this.serverUrl,
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        timeoutSeconds,
        followRedirects: false,
      },
      this.transport
    );
  }

  async initialize(): Promise<void> {
    this.sessionId = null;
    this.initialized = false;

    const reqId = `init-${this.rpcSeq++}`;
    const initPayload = {
      jsonrpc: '2.0',
      id: reqId,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: this.clientInfo,
      },
    };

    let token = await this.getAccessToken();
    if (!token) {
      throw new McpClientError('UNAUTHORIZED', '尚未授权连接 Suunto MCP 账号');
    }

    let resp = await this.postJsonRpc(initPayload, token, 30);
    if (resp.statusCode === 401 && this.refreshAccessToken) {
      const refreshed = await this.refreshAccessToken();
      if (!refreshed) {
        throw new McpClientError('UNAUTHORIZED', 'Suunto 授权已过期且刷新失败，请重新授权');
      }
      token = refreshed;
      resp = await this.postJsonRpc(initPayload, token, 30);
    }

    if (resp.statusCode === 401 || resp.statusCode === 302) {
      throw new McpClientError(
        'UNAUTHORIZED',
        'Suunto MCP 拒绝访问（401 未授权），请重新完成 OAuth 登录授权',
        resp.statusCode
      );
    }

    if (resp.statusCode >= 400) {
      throw new McpClientError(
        'HTTP_ERROR',
        `MCP initialize 握手失败 (HTTP ${resp.statusCode}): ${resp.body.slice(0, 200)}`,
        resp.statusCode
      );
    }

    const returnedSession = resp.headers['mcp-session-id'];
    if (returnedSession) {
      this.sessionId = returnedSession;
    }

    const rpc = extractMatchingRpcResponse(
      resp.body,
      resp.headers['content-type'] || '',
      reqId
    );
    if (rpc.error) {
      throw new McpClientError(
        'RPC_ERROR',
        rpc.error.message || `MCP initialize 返回错误 (${rpc.error.code})`
      );
    }

    const result = (rpc.result || {}) as Record<string, unknown>;
    if (typeof result.protocolVersion === 'string' && result.protocolVersion) {
      this.protocolVersion = result.protocolVersion;
    }
    if (result.serverInfo && typeof result.serverInfo === 'object') {
      this.serverInfo = result.serverInfo as Record<string, unknown>;
    }

    // 发送 notifications/initialized（规范允许 200/202/204 无响应体）
    await this.postJsonRpc(
      {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      },
      token,
      15
    );

    this.initialized = true;
  }

  private async requestRpc<T>(
    method: string,
    params: Record<string, unknown>,
    timeoutSeconds = this.defaultTimeoutSeconds,
    allowSessionRetry = true,
    allowTokenRetry = true
  ): Promise<T> {
    if (!this.initialized) {
      await this.initialize();
    }

    const token = await this.getAccessToken();
    if (!token) {
      throw new McpClientError('UNAUTHORIZED', '尚未获取有效的 Suunto 访问令牌');
    }

    const reqId = this.rpcSeq++;
    const payload = {
      jsonrpc: '2.0',
      id: reqId,
      method,
      params,
    };

    const resp = await this.postJsonRpc(payload, token, timeoutSeconds);

    if (resp.statusCode === 401 || resp.statusCode === 302) {
      if (allowTokenRetry && this.refreshAccessToken) {
        const nextToken = await this.refreshAccessToken();
        if (nextToken) {
          return this.requestRpc<T>(method, params, timeoutSeconds, allowSessionRetry, false);
        }
      }
      throw new McpClientError(
        'UNAUTHORIZED',
        'Suunto 访问令牌已失效，请重新授权连接',
        resp.statusCode
      );
    }

    if (resp.statusCode === 404 && this.sessionId && allowSessionRetry) {
      this.sessionId = null;
      this.initialized = false;
      await this.initialize();
      return this.requestRpc<T>(method, params, timeoutSeconds, false, allowTokenRetry);
    }

    if (resp.statusCode >= 400) {
      throw new McpClientError(
        'HTTP_ERROR',
        `MCP 请求 ${method} 失败 (HTTP ${resp.statusCode}): ${resp.body.slice(0, 220)}`,
        resp.statusCode
      );
    }

    const newSession = resp.headers['mcp-session-id'];
    if (newSession) {
      this.sessionId = newSession;
    }

    const rpc = extractMatchingRpcResponse(
      resp.body,
      resp.headers['content-type'] || '',
      reqId
    );
    if (rpc.error) {
      throw new McpClientError(
        'RPC_ERROR',
        rpc.error.message || `MCP 方法 ${method} 返回错误 (${rpc.error.code})`
      );
    }

    return rpc.result as T;
  }

  async listTools(): Promise<McpToolDefinition[]> {
    const allTools: McpToolDefinition[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < 10; page += 1) {
      const res = await this.requestRpc<{
        tools?: McpToolDefinition[];
        nextCursor?: string;
      }>('tools/list', cursor ? { cursor } : {}, 30);

      if (Array.isArray(res?.tools)) {
        allTools.push(...res.tools);
      }
      if (!res?.nextCursor) break;
      cursor = res.nextCursor;
    }

    return allTools;
  }

  async callTool(
    name: string,
    args: Record<string, unknown> = {},
    timeoutSeconds = this.defaultTimeoutSeconds
  ): Promise<McpToolCallResult> {
    const res = await this.requestRpc<{
      content?: McpToolContentItem[];
      structuredContent?: Record<string, unknown>;
      isError?: boolean;
    }>('tools/call', { name, arguments: args }, timeoutSeconds);

    const content = Array.isArray(res?.content) ? res.content : [];
    const result: McpToolCallResult = {
      content,
      structuredContent: res?.structuredContent,
      isError: Boolean(res?.isError),
      raw: res,
    };

    if (result.isError) {
      const textMsg = content
        .map((c) => (typeof c.text === 'string' ? c.text : ''))
        .filter(Boolean)
        .join('\n');
      throw new McpClientError(
        'RPC_ERROR',
        textMsg || `Suunto MCP 工具 [${name}] 返回执行错误`
      );
    }

    return result;
  }

  async close(): Promise<void> {
    if (!this.sessionId) return;
    try {
      const token = await this.getAccessToken();
      if (!token) return;
      await executeMcpHttp(
        {
          url: this.serverUrl,
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${token}`,
            'Mcp-Session-Id': this.sessionId,
            'MCP-Protocol-Version': this.protocolVersion,
          },
          timeoutSeconds: 10,
          followRedirects: false,
        },
        this.transport
      );
    } catch {
      // 会话注销为尽力清理，不阻断上层断开流程
    } finally {
      this.sessionId = null;
      this.initialized = false;
    }
  }
}
