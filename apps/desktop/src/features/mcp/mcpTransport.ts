/** 选择桌面原生或浏览器 HTTP 通道，并适配 MCP 请求和取消信号。 */

import { invoke } from '@tauri-apps/api/core';
import { isTauriEnvironment } from '@/shared/tauriEnvironment';

export interface McpHttpRequest {
  url: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'HEAD';
  headers?: Record<string, string>;
  body?: string;
  timeoutSeconds?: number;
  requestId?: string;
  followRedirects?: boolean;
}

export interface McpHttpResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  elapsedMs?: number;
  networkMode?: string;
}

export type McpHttpTransport = (req: McpHttpRequest) => Promise<McpHttpResponse>;

export interface OAuthLoopbackSession {
  listenerId: string;
  port: number;
  redirectUri: string;
}

export interface OAuthLoopbackCallback {
  rawQuery: string;
  code?: string | null;
  state?: string | null;
  error?: string | null;
  errorDescription?: string | null;
}

function normalizeHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {};
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    result[lower] = result[lower] ? `${result[lower]}, ${value}` : value;
  });
  return result;
}

export async function defaultFetchTransport(req: McpHttpRequest): Promise<McpHttpResponse> {
  const started = Date.now();
  const controller = new AbortController();
  const timeoutMs = Math.max(5_000, (req.timeoutSeconds ?? 60) * 1000);
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body,
      redirect: req.followRedirects === false ? 'manual' : 'follow',
      signal: controller.signal,
    });
    const body = await response.text();
    return {
      statusCode: response.status,
      headers: normalizeHeaders(response.headers),
      body,
      elapsedMs: Date.now() - started,
      networkMode: 'fetch',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function executeMcpHttp(
  req: McpHttpRequest,
  transportOverride?: McpHttpTransport
): Promise<McpHttpResponse> {
  if (transportOverride) {
    return transportOverride(req);
  }

  if (isTauriEnvironment()) {
    const resp = await invoke<{
      status_code: number;
      headers: Record<string, string>;
      body: string;
      elapsed_ms: number;
      network_mode: string;
    }>('native_http_request', {
      request: {
        url: req.url,
        method: req.method,
        headers: req.headers ?? null,
        body: req.body ?? null,
        timeout_seconds: req.timeoutSeconds ?? 60,
        request_id: req.requestId ?? null,
        follow_redirects: req.followRedirects ?? true,
      },
    });
    return {
      statusCode: resp.status_code,
      headers: resp.headers || {},
      body: resp.body || '',
      elapsedMs: resp.elapsed_ms,
      networkMode: resp.network_mode,
    };
  }

  return defaultFetchTransport(req);
}

export async function startOAuthLoopbackListener(options?: {
  preferredPorts?: number[];
  expectedPath?: string;
  timeoutSeconds?: number;
}): Promise<OAuthLoopbackSession> {
  if (!isTauriEnvironment()) {
    throw new Error('当前运行在非 Tauri 桌面环境，无法启动本地 127.0.0.1 授权回调端口');
  }
  const session = await invoke<{
    listener_id: string;
    port: number;
    redirect_uri: string;
  }>('start_oauth_loopback_listener', {
    preferredPorts: options?.preferredPorts ?? [18923, 18924, 18925, 0],
    expectedPath: options?.expectedPath ?? '/oauth/callback',
    timeoutSeconds: options?.timeoutSeconds ?? 300,
  });
  return {
    listenerId: session.listener_id,
    port: session.port,
    redirectUri: session.redirect_uri,
  };
}

export async function waitOAuthLoopbackCallback(
  listenerId: string,
  timeoutSeconds = 300
): Promise<OAuthLoopbackCallback> {
  if (!isTauriEnvironment()) {
    throw new Error('当前非 Tauri 桌面环境，无法等待原生回环回调');
  }
  const cb = await invoke<{
    raw_query: string;
    code?: string | null;
    state?: string | null;
    error?: string | null;
    error_description?: string | null;
  }>('wait_oauth_loopback_callback', {
    listenerId,
    timeoutSeconds,
  });
  return {
    rawQuery: cb.raw_query,
    code: cb.code ?? null,
    state: cb.state ?? null,
    error: cb.error ?? null,
    errorDescription: cb.error_description ?? null,
  };
}

export async function cancelOAuthLoopbackListener(listenerId: string): Promise<boolean> {
  if (!isTauriEnvironment()) {
    return false;
  }
  return invoke<boolean>('cancel_oauth_loopback_listener', { listenerId });
}

export async function openExternalHttpsUrl(url: string): Promise<boolean> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') {
    throw new Error(`安全拦截：外部授权页仅允许 https:// 协议，收到 ${parsed.protocol}`);
  }

  if (isTauriEnvironment()) {
    return invoke<boolean>('open_external_https_url', { url });
  }

  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
  }

  return false;
}
