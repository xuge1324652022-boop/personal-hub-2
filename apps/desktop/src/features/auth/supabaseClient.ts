import { isTauriEnvironment } from '../../shared/tauriEnvironment';
import { desktopSessionStorage } from './desktopSessionStorage';
/** 配置正式业务客户端与密码恢复客户端，并处理本机会话存储。 */

import { customCloud } from './cloudProfile';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { desktopSupabaseFetch } from './supabaseDesktopFetch';

// 获取环境变量配置（兼容 Vite import.meta.env 与 Node.js process.env 双环境）
const getEnvVar = (key: string): string => {
  if (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env[key]) {
    return String(import.meta.env[key]).trim();
  }
  if (typeof process !== 'undefined' && process.env && process.env[key]) {
    return String(process.env[key]).trim();
  }
  return '';
};

let customClient: SupabaseClient | null = null;
let clientInstance: SupabaseClient | null = null;
let customRecoveryClient: SupabaseClient | null = null;
let recoveryClientFactory: (() => SupabaseClient | null) | null = null;

// The default project is bundled once. No service-role or Google secret belongs here.
export function defaultCloud() {
  if (customCloud) return customCloud;
  const url = getEnvVar('VITE_SUPABASE_URL').replace(/\/+$/, '');
  const anonKey = getEnvVar('VITE_SUPABASE_ANON_KEY');
  if (!anonKey || !url || url.includes('your-project.supabase.co')) return null;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' &&
        ['localhost','127.0.0.1'].includes(parsed.hostname))) return null;
    return { url, anonKey };
  } catch { return null; }
}

const checkConfigured = () => !!customClient || !!defaultCloud();

// 是否配置了有效的 Supabase 云端凭据（支持运行时动态更新）
export let isSupabaseConfigured = checkConfigured();

/**
 * 注入自定义（或已完成认证的）Supabase 客户端
 * 用于测试环境、E2E 验收脚本与产品 Store 会话共享
 */
export function setSupabaseClient(client: SupabaseClient | null): void {
  customClient = client;
  isSupabaseConfigured = checkConfigured();
}

/**
 * 注入或重置独立的恢复专用客户端 (用于测试环境)
 */
export function setCustomRecoveryClient(client: SupabaseClient | null): void {
  customRecoveryClient = client;
}

/**
 * 注入独立的恢复专用客户端工厂 (用于并发/多实例时序测试)
 */
export function setCustomRecoveryClientFactory(factory: (() => SupabaseClient | null) | null): void {
  recoveryClientFactory = factory;
}

/**
 * 重置 Supabase 客户端单例与自定义客户端
 */
export function resetSupabaseClient(): void {
  customClient = null;
  clientInstance = null;
  customRecoveryClient = null;
  recoveryClientFactory = null;
  isSupabaseConfigured = checkConfigured();
}

/**
 * 获取独立的恢复专用 Supabase 客户端
 * 核心要求：
 * 1. 与全局主业务客户端严格物理隔离；
 * 2. persistSession: false (严禁持久化到 storage，严防污染主业务登录态)；
 * 3. autoRefreshToken: false (不自动刷新，临时一次性使用)；
 * 4. 严防触发全局主客户端的 onAuthStateChange 监听。
 */
export function getIsolatedRecoveryClient(): SupabaseClient | null {
  if (recoveryClientFactory) {
    return recoveryClientFactory();
  }
  if (customRecoveryClient) {
    return customRecoveryClient;
  }

  const cloud = defaultCloud();
  if (!cloud) return null;
  const { url, anonKey } = cloud;

  return createClient(url, anonKey, {
    db: { retry: false },
    global: { fetch: desktopSupabaseFetch(url) },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * 获取全局单例 Supabase 客户端
 * 若未配置有效凭据，返回 null，保障单机离线模式安全平滑运行
 */
export function getSupabase(): SupabaseClient | null {
  if (customClient) {
    isSupabaseConfigured = true;
    return customClient;
  }

  const cloud = defaultCloud();
  if (!cloud) return null;
  const { url, anonKey } = cloud;

  isSupabaseConfigured = true;
  if (!clientInstance) {
    clientInstance = createClient(url, anonKey, {
      // Sync stores already own the pending queue. Avoid multiplying requests inside the SDK.
      db: { retry: false },
      global: { fetch: desktopSupabaseFetch(url) },
      auth: {
        persistSession: typeof localStorage !== 'undefined',
        ...(isTauriEnvironment() && typeof localStorage !== 'undefined' ? {storage: desktopSessionStorage(new URL(url).origin)} : {}),
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return clientInstance;
}

const SUPABASE_AUTH_STORAGE_KEY_RE = /^sb-[a-z0-9-]+-auth-token(?:-user|-code-verifier)?$/i;

/**
 * 清理本机持久化存储中的 Supabase 登录会话键（断网全局登出失败时的最后防线，防止重启后恢复已退出账号）
 */
export async function clearLocalSupabaseSessionStorage(
  client?: SupabaseClient | null
): Promise<void> {
  const authInternals = (client?.auth ?? null) as {
    storageKey?: string;
    storage?: {
      removeItem?: (key: string) => void | Promise<void>;
    };
  } | null;

  const targetKeys = new Set<string>();
  if (typeof authInternals?.storageKey === 'string' && authInternals.storageKey.trim()) {
    const baseKey = authInternals.storageKey.trim();
    targetKeys.add(baseKey);
    targetKeys.add(`${baseKey}-user`);
    targetKeys.add(`${baseKey}-code-verifier`);
  }

  if (authInternals?.storage && typeof authInternals.storage.removeItem === 'function') {
    for (const key of targetKeys) {
      try {
        await authInternals.storage.removeItem(key);
      } catch {
        // 忽略单个键清理异常，继续清理其余键
      }
    }
  }

  if (typeof localStorage !== 'undefined') {
    try {
      const keysToRemove = new Set<string>(targetKeys);
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && SUPABASE_AUTH_STORAGE_KEY_RE.test(k)) {
          keysToRemove.add(k);
        }
      }
      for (const k of keysToRemove) {
        localStorage.removeItem(k);
      }
    } catch {
      // 忽略受限环境下的 localStorage 异常
    }
  }
}
