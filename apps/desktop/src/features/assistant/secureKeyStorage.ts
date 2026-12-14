/** 连接桌面凭据存储并维护模型密钥的读写边界。 */

import { invoke } from '@tauri-apps/api/core';
import { isTauriEnvironment as hasTauriRuntime } from '../../shared/tauriEnvironment';

/**
 * 安全凭据存储适配层 (Secure Credential Storage Adapter)
 * 遵循规格书安全基线：API 密钥严禁以明文形式写入 localStorage，
 * 桌面端原生运行环境无缝接入 Windows 凭据管理器 (Windows Credential Manager / Advapi32)，
 * 启动时由系统安全凭据自愈恢复，支持跨会话与关闭重启生命周期。
 */

export interface SecureStorageInfo {
  available: boolean;
  backend: 'windows_credential_manager' | 'browser_session' | 'mock_secure_storage' | 'generic_fallback';
  name: string;
}

export interface SaveApiKeyResult {
  success: boolean;
  persistedAcrossRestarts: boolean; // 核心契约：是否原生支持跨重启持久化（仅当成功写入系统凭据管理器时为 true）
  backend: SecureStorageInfo['backend'];
  name: string;
}

// 模拟/降级内存存储（用于非 Tauri / 测试环境）
const memorySecureVault = new Map<string, string>();

// 【P1 核心串行调度】：端点级串行 I/O 队列链，确保同一端点的写盘与删除严格串行，杜绝底层乱序
const endpointIOChains = new Map<string, Promise<any>>();

// 自定义 hook（专用于单元测试高精度模拟异步竞态时序）
let customKeyReaderHook: ((keyId: string) => Promise<string | null>) | null = null;
let customKeyWriterHook: ((keyId: string, apiKey: string) => Promise<SaveApiKeyResult | null>) | null = null;
let customKeyDeleterHook: ((keyId: string) => Promise<boolean | null>) | null = null;
let mockTauriEnvironment: boolean | null = null;

/**
 * 端点级串行任务协调器：确保同一端点的物理操作按 FIFO 队列严格串行
 */
export function enqueueEndpointIO<T>(keyId: string, task: () => Promise<T>): Promise<T> {
  const normalizedKey = keyId.trim();
  const prevChain = endpointIOChains.get(normalizedKey) || Promise.resolve();
  const nextChain = prevChain.then(
    () => task(),
    () => task()
  );
  endpointIOChains.set(normalizedKey, nextChain);
  return nextChain;
}

/**
 * 判断当前是否运行在 Tauri 原生桌面端环境
 */
function shouldUseNativeKeyStorage(): boolean {
  return mockTauriEnvironment ?? hasTauriRuntime();
}

/**
 * 辅助测试方法：模拟 Tauri 原生环境开关
 */
export function _setMockTauriEnvironment(val: boolean | null): void {
  mockTauriEnvironment = val;
}

/**
 * 获取当前环境所使用的安全存储提供程序信息
 */
export async function getSecureStorageInfo(): Promise<SecureStorageInfo> {
  if (shouldUseNativeKeyStorage()) {
    try {
      if (hasTauriRuntime()) {
        const info = await invoke<SecureStorageInfo>('get_secure_storage_info');
        return info;
      }
      return {
        available: true,
        backend: 'windows_credential_manager',
        name: 'Windows 凭据管理器',
      };
    } catch (e) {
      console.warn('[SecureStorage] 获取 Tauri 凭据信息失败，回退到通用安全配置:', e);
    }
  }

  return {
    available: true,
    backend: typeof window === 'undefined' ? 'mock_secure_storage' : 'browser_session',
    name: typeof window === 'undefined' ? '单测内存安全隔离库' : '浏览器会话安全内存',
  };
}

/**
 * 安全保存 API 密钥（按端点自动串行调度）
 * @param keyId 凭据唯一联合标识 (如 provider:normalizedUrl)
 * @param apiKey 密钥明文
 * @returns 明确返回是否支持跨重启持久化 (persistedAcrossRestarts)
 */
export function saveSecureApiKey(keyId: string, apiKey: string): Promise<SaveApiKeyResult> {
  const normalizedKey = keyId.trim();
  const trimmedKey = apiKey.trim();

  // 严格按端点串行协调
  return enqueueEndpointIO(normalizedKey, async () => {
    if (customKeyWriterHook) {
      const hooked = await customKeyWriterHook(normalizedKey, trimmedKey);
      if (hooked) return hooked;
    }

    if (shouldUseNativeKeyStorage()) {
      try {
        if (hasTauriRuntime()) {
          await invoke('save_secure_api_key', {
            keyId: normalizedKey,
            apiKey: trimmedKey,
          });
        } else {
          if (trimmedKey) memorySecureVault.set(normalizedKey, trimmedKey);
          else memorySecureVault.delete(normalizedKey);
        }
        return {
          success: true,
          persistedAcrossRestarts: true, // 原生系统凭据管理器写入成功，支持跨重启持久化
          backend: 'windows_credential_manager',
          name: 'Windows 凭据管理器',
        };
      } catch (err) {
        console.error('[SecureStorage] 写入 Windows 凭据管理器失败:', err);
        throw err;
      }
    }

    // 非 Tauri 环境（测试/Web 浏览器），暂存于隔离的 secure memory
    if (trimmedKey) {
      memorySecureVault.set(normalizedKey, trimmedKey);
    } else {
      memorySecureVault.delete(normalizedKey);
    }

    return {
      success: true,
      persistedAcrossRestarts: false,
      backend: typeof window === 'undefined' ? 'mock_secure_storage' : 'browser_session',
      name: typeof window === 'undefined' ? '单测内存安全隔离库' : '浏览器会话安全内存',
    };
  });
}

/**
 * 安全读取 API 密钥
 * @param keyId 凭据唯一联合标识
 */
export async function getSecureApiKey(keyId: string): Promise<string | null> {
  try { return await readCredentialStrict(keyId); }
  catch (err) {
    console.error('[SecureStorage] 读取 Windows 凭据管理器失败:', err);
    return null;
  }
}

// A missing credential is recoverable. An inaccessible credential must not be replaced.
export async function readCredentialStrict(keyId: string): Promise<string | null> {
  if (customKeyReaderHook) {
    return customKeyReaderHook(keyId);
  }

  const normalizedKey = keyId.trim();

  if (shouldUseNativeKeyStorage()) {
    if (hasTauriRuntime()) {
      return await invoke<string | null>('get_secure_api_key', {keyId: normalizedKey});
    }
  }

  return memorySecureVault.get(normalizedKey) || null;
}

/**
 * 安全删除 API 密钥（按端点自动串行调度）
 * @param keyId 凭据唯一联合标识
 */
export function deleteSecureApiKey(keyId: string): Promise<boolean> {
  const normalizedKey = keyId.trim();

  // 严格按端点串行协调
  return enqueueEndpointIO(normalizedKey, async () => {
    if (customKeyDeleterHook) {
      const hooked = await customKeyDeleterHook(normalizedKey);
      if (hooked !== null) return hooked;
    }

    if (shouldUseNativeKeyStorage()) {
      if (hasTauriRuntime()) {
        try {
          await invoke('delete_secure_api_key', {
            keyId: normalizedKey,
          });
          return true;
        } catch (err) {
          console.error('[SecureStorage] 删除 Windows 凭据管理器失败:', err);
          throw err;
        }
      }
    }

    memorySecureVault.delete(normalizedKey);
    return true;
  });
}

/**
 * 辅助测试方法：重置模拟隔离存储、hook 与串行队列
 */
export function _resetMemorySecureVault(): void {
  memorySecureVault.clear();
  endpointIOChains.clear();
  customKeyReaderHook = null;
  customKeyWriterHook = null;
  customKeyDeleterHook = null;
  mockTauriEnvironment = null;
}

/**
 * 辅助测试方法：注入可控延迟读取 hook
 */
export function _setCustomKeyReaderHook(hook: ((keyId: string) => Promise<string | null>) | null): void {
  customKeyReaderHook = hook;
}

/**
 * 辅助测试方法：注入可控延迟写入 hook
 */
export function _setCustomKeyWriterHook(hook: ((keyId: string, apiKey: string) => Promise<SaveApiKeyResult | null>) | null): void {
  customKeyWriterHook = hook;
}

/**
 * 辅助测试方法：注入可控延迟删除 hook
 */
export function _setCustomKeyDeleterHook(hook: ((keyId: string) => Promise<boolean | null>) | null): void {
  customKeyDeleterHook = hook;
}
