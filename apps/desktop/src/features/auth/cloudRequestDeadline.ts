/** 为云端读取设置可取消的等待期限，并将状态码映射为用户可读的错误。 */

const CLOUD_READ_TIMEOUT_MS = 15_000;

export function formatCloudReadError(
  error: unknown,
  fallbackPrefix: string,
  httpStatus?: number
): string {
  const errObj = error && typeof error === 'object' ? (error as { code?: unknown; message?: unknown; status?: unknown }) : null;
  const code = typeof errObj?.code === 'string' ? errObj.code.toUpperCase() : '';
  const status =
    typeof httpStatus === 'number' && httpStatus > 0
      ? httpStatus
      : typeof errObj?.status === 'number'
      ? errObj.status
      : 0;
  const rawMessage =
    typeof errObj?.message === 'string'
      ? errObj.message
      : error instanceof Error
      ? error.message
      : String(error ?? '');

  if (code === 'DATA_API_COOLDOWN') {
    if (status === 429) {
      return 'Supabase 云端请求过于频繁（429），本地记录已保留，请稍后重试。';
    }
    return rawMessage
      ? `Supabase 云端连接暂时不可用（503），本地记录已保留：${rawMessage}`
      : 'Supabase 云端服务暂时不可用（503），本地记录已保留，请稍后重试。';
  }
  if (status === 429 || /\b429\b|Too Many Requests/i.test(rawMessage)) {
    return 'Supabase 云端请求过于频繁（429），本地记录已保留，请稍后重试。';
  }
  if (
    code === 'PGRST003' ||
    status === 504 ||
    /PGRST003|Timed out acquiring connection from connection pool|504\b|Gateway Timeout/i.test(rawMessage)
  ) {
    return '云端数据库连接池繁忙或休眠中（PGRST003），本地记录已保留，请稍后重试或在 Supabase 控制台重启数据库。';
  }
  if (status === 503 || /\b503\b|Service Unavailable/i.test(rawMessage)) {
    return 'Supabase 云端服务暂时不可用（503），本地记录已保留，请稍后重试。';
  }
  return rawMessage ? `${fallbackPrefix}: ${rawMessage}` : fallbackPrefix;
}

export async function withCloudRequestDeadline<T>(
  request: (signal: AbortSignal) => Promise<T>,
  message: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  signal.throwIfAborted();

  const timer = setTimeout(() => controller.abort(new Error(message)), options.timeoutMs ?? CLOUD_READ_TIMEOUT_MS);
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([Promise.resolve().then(() => request(signal)), aborted]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}
