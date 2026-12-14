/** 将同项目请求交给原生网络层，对数据 API 的限流和短时故障执行冷却。 */

import { isTauriEnvironment } from '@/shared/tauriEnvironment';
import { invoke } from '@tauri-apps/api/core';
import { bindAbortToNativeRequest } from '@/shared/nativeRequest';
import { createUuidV4 } from '@/shared/uuid';

interface NativeSupabaseResponse {
  status_code: number;
  headers: Record<string, string>;
  body: string;
}

const DATA_API_TEMPORARY_ERRORS = new Set([429, 502, 503, 504, 520, 522, 524]);
const MAX_DATA_API_COOLDOWN_MS = 60_000;

/** 接受秒数和 HTTP 日期两种 Retry-After 格式，限制异常值造成的冷却时长。 */
function retryDelayMs(retryAfter: string | null, now: number): number {
  const seconds = retryAfter?.trim();
  const delay = seconds && /^\d+$/.test(seconds)
    ? Number(seconds) * 1_000
    : seconds ? Date.parse(seconds) - now : NaN;
  return Number.isFinite(delay) ? Math.min(MAX_DATA_API_COOLDOWN_MS, Math.max(1_000, delay)) : 5_000;
}

export function desktopSupabaseFetch(projectUrl: string): typeof fetch | undefined {
  if (!isTauriEnvironment('internal-marker')) return undefined;

  const project = new URL(projectUrl);
  if (project.protocol !== 'https:') return undefined;
  const projectPath = project.pathname.replace(/\/$/, '');
  // 当前客户端共用一个数据 API 冷却窗口，连续失败不能缩短服务端给出的等待时间。
  let cooldownUntil = 0;
  let cooldownStatus = 503;

  const pauseDataRequests = (status: number, retryAfter: string | null = null) => {
    const now = Date.now();
    const next = now + retryDelayMs(retryAfter, now);
    if (next <= cooldownUntil) return;
    cooldownUntil = next;
    cooldownStatus = status;
  };

  return async (input, init) => {
    const request = new Request(input, init);
    const target = new URL(request.url);
    const path = target.pathname.slice(projectPath.length);
    if (target.origin !== project.origin || !target.pathname.startsWith(projectPath) ||
        !['/auth/v1/', '/rest/v1/', '/functions/v1/'].some((prefix) => path.startsWith(prefix))) {
      return fetch(request);
    }

    request.signal.throwIfAborted();
    const isDataRequest = path.startsWith('/rest/v1/');
    const remaining = cooldownUntil - Date.now();
    if (isDataRequest && remaining > 0) {
      return Response.json({
        code: 'DATA_API_COOLDOWN',
        message: cooldownStatus === 429 ? '云端请求过于频繁，请稍后重试。' : '云端连接暂时不可用，请稍后重试。',
      }, {
        status: cooldownStatus,
        headers: { 'retry-after': String(Math.ceil(remaining / 1_000)) },
      });
    }

    // 请求体只读一次，原生调用结束后移除 AbortSignal 监听。
    const body = request.body === null ? null : await request.text();
    request.signal.throwIfAborted();
    const requestId = `supabase-${createUuidV4()}`;
    const unbindAbort = bindAbortToNativeRequest(invoke, requestId, request.signal);

    try {
      const result = await invoke<NativeSupabaseResponse>('native_supabase_request', {
        request: {
          url: request.url,
          method: request.method,
          headers: Object.fromEntries(request.headers),
          body,
          request_id: requestId,
        },
      });
      request.signal.throwIfAborted();
      const empty = request.method === 'HEAD' || [204, 205, 304].includes(result.status_code);
      const response = new Response(empty ? null : result.body, { status: result.status_code, headers: result.headers });
      if (isDataRequest && DATA_API_TEMPORARY_ERRORS.has(response.status)) {
        pauseDataRequests(response.status === 429 ? 429 : 503, response.headers.get('retry-after'));
      }
      return response;
    } catch (error) {
      request.signal.throwIfAborted();
      if (isDataRequest) pauseDataRequests(503);
      throw new TypeError(typeof error === 'string' ? error : '无法连接 Supabase', { cause: error });
    } finally {
      unbindAbort();
    }
  };
}
