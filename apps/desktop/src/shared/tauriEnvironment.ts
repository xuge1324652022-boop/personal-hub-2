/** 集中识别 Tauri 运行时及原生标记，供各业务选择传输或存储。 */

type TauriDetection = 'runtime' | 'global-runtime' | 'internal-marker' | 'global-marker';

export function isTauriEnvironment(detection: TauriDetection = 'runtime'): boolean {
  if (typeof window === 'undefined') return false;

  const markers = window as Window & { __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };
  switch (detection) {
    case 'runtime':
      return Boolean(markers.__TAURI_INTERNALS__);
    case 'global-runtime':
      return Boolean(markers.__TAURI_INTERNALS__ || markers.__TAURI__);
    case 'internal-marker':
      return '__TAURI_INTERNALS__' in markers;
    case 'global-marker':
      return '__TAURI_INTERNALS__' in markers || '__TAURI__' in markers;
  }
}
