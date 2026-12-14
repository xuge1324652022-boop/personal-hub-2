/** 集中识别本地存储错误并格式化业务可用的失败提示。 */

export function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, code, message } = error as { name?: unknown; code?: unknown; message?: unknown };
  return name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    code === 22 ||
    code === 1014 ||
    (typeof message === 'string' && /quota/i.test(message));
}

export function formatLocalPersistError(
  cause: unknown,
  quotaMessage: string,
  writeMessage: (detail: string) => string,
): { error: string; isQuotaExceeded: boolean } {
  if (isQuotaExceededError(cause)) {
    return { error: quotaMessage, isQuotaExceeded: true };
  }

  const detail = cause instanceof Error ? cause.message : String(cause ?? '未知存储写入异常');
  return { error: writeMessage(detail), isQuotaExceeded: false };
}
