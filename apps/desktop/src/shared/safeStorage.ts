/** 提供跨模块本地存储适配和字符串、JSON 读写工具。 */

/** 统一访问 WebView 和 Node 测试环境的本地存储，保留各调用方原有的失败处理方式。 */
function findLocalStorage(): Storage | null {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return globalThis.localStorage ?? null;
}

/** 可选配置、草稿和展示缓存通过此入口降级，隐私模式拒绝访问时由调用方收到空结果。 */
function resolveLocalStorage(): Storage | null {
  try {
    return findLocalStorage();
  } catch {
    // 隐私模式或受限沙箱环境可能拒绝访问 localStorage
  }
  return null;
}

/** 供 Zustand 和原有存储调用直接使用；缺少存储时使用空适配器，访问异常继续向上传递。 */
export function getSafeStorage(): Storage {
  return findLocalStorage() ?? {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
    clear: () => {},
    length: 0,
    key: () => null,
  };
}

export function readStorageString(key: string): string | null {
  const storage = resolveLocalStorage();
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorageString(key: string, value: string): boolean {
  const storage = resolveLocalStorage();
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeStorageKey(key: string): boolean {
  const storage = resolveLocalStorage();
  if (!storage) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function readStorageJson<T>(key: string, fallback: T): T {
  const raw = readStorageString(key);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeStorageJson(key: string, value: unknown): boolean {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) return false;
    return writeStorageString(key, serialized);
  } catch {
    return false;
  }
}

/**
 * 严格写盘：存储不可用时静默跳过，写入异常（如配额满 QuotaExceededError）时原样抛出，
 * 供需要向上层反馈落盘失败的业务 Store 使用。
 */
export function writeStorageJsonStrict(key: string, value: unknown): void {
  const storage = resolveLocalStorage();
  if (!storage) return;
  const serialized = JSON.stringify(value);
  if (serialized === undefined) return;
  storage.setItem(key, serialized);
}
