/** 把 AbortSignal 绑定到原生命令取消，并提供监听清理。 */

import type { invoke as tauriInvoke } from '@tauri-apps/api/core';

export function bindAbortToNativeRequest(
  invoke: typeof tauriInvoke,
  requestId: string,
  signal?: AbortSignal | null,
): () => void {
  const cancel = () => {
    void invoke('cancel_native_request', { requestId }).catch(() => {});
  };
  signal?.addEventListener('abort', cancel, { once: true });
  return () => signal?.removeEventListener('abort', cancel);
}
