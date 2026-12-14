/** 管理模型供应商、模型选择和凭据引用的持久化配置。 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { getSafeStorage } from '@/shared/safeStorage';
import {
  SecureStorageInfo,
  SaveApiKeyResult,
  getSecureStorageInfo,
  saveSecureApiKey,
  getSecureApiKey,
  deleteSecureApiKey,
} from './secureKeyStorage';

export type AiProvider = 'deepseek' | 'openai' | 'custom';

export interface ConfiguredChatModel {
  id: string;
  provider: AiProvider;
  baseUrl: string;
  model: string;
  supportsImages?: boolean;
  supportsTools?: boolean;
  supportsTextAttachments?: boolean;
  isFactoryDefault?: boolean;
  updatedAt?: string;
}

export function getEndpointDisplayHost(baseUrl: string): string {
  try {
    const u = new URL(baseUrl);
    return u.host;
  } catch {
    return baseUrl;
  }
}

export function getProviderLabel(provider: AiProvider): string {
  if (provider === 'deepseek') return 'DeepSeek';
  if (provider === 'openai') return 'OpenAI';
  return '自定义';
}

export function getSelectedModelAccountKey(userId: string | null): string {
  return userId || 'guest';
}

/**
 * 规范化 Base URL（去除多余首尾空格、末尾斜杠，保留完整路径、查询参数与片段标识符）
 * 核心安全规则：凭据查找与实际请求必须共用此规范化逻辑，且查询参数绝不被静默抹除，防止带旧密钥串发！
 */
export function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  try {
    const url = new URL(trimmed);
    const cleanPath = url.pathname.replace(/\/+$/, '');
    return `${url.protocol}//${url.host}${cleanPath}${url.search}${url.hash}`;
  } catch {
    return trimmed;
  }
}

export function getConfiguredModelId(
  provider: AiProvider,
  baseUrl: string,
  model: string
): string {
  return `${provider}::${normalizeBaseUrl(baseUrl)}::${model.trim()}`;
}

function inferModelSupportsImages(model: string): boolean {
  const m = model.trim().toLowerCase();
  if (!m) return false;
  return (
    m.includes('deepseek-flash') ||
    m.includes('deepseek-v4-flash') ||
    /(^|[-_])(vl|vision)([-_]|$)/.test(m) ||
    m.includes('vl') ||
    m.includes('vision') ||
    m.includes('gpt-4o') ||
    m.includes('gpt-4.1') ||
    m.includes('gpt-4-turbo') ||
    m.includes('gpt-5') ||
    m.startsWith('o3') ||
    m.startsWith('o4') ||
    m.startsWith('claude-3') ||
    m.startsWith('claude-4') ||
    m.startsWith('claude-sonnet-4') ||
    m.startsWith('claude-opus-4') ||
    m.startsWith('claude-haiku-4') ||
    m.startsWith('gemini') ||
    m.includes('llava') ||
    m.includes('internvl') ||
    m.includes('glm-4v')
  );
}

export function getOfficialDeepSeekImageSupport(baseUrl: string, model: string): boolean | undefined {
  if (!isDeepSeekOfficialEndpoint(baseUrl)) return undefined;
  switch (model.trim().toLowerCase()) {
    case 'deepseek-flash':
    case 'deepseek-v4-flash':
    case 'deepseek-v4-flash-vision-exp':
      return true;
    case 'deepseek-v4-pro':
      return false;
  }
}

/**
 * 官方模型以端点能力为准，自定义模型优先使用已保存的开关。
 */
export function doesModelSupportImages(config: {
  baseUrl: string;
  model: string;
  supportsImages?: boolean;
}): boolean {
  return getOfficialDeepSeekImageSupport(config.baseUrl, config.model)
    ?? config.supportsImages
    ?? inferModelSupportsImages(config.model);
}

/**
 * 推断指定模型是否支持标准 Function Calling (tools) 工具调用
 */
export function inferModelSupportsTools(model: string, _provider?: AiProvider): boolean {
  const m = model.trim().toLowerCase();
  if (!m) return false;
  if (
    m.includes('no-tool') ||
    m.includes('notool') ||
    m.includes('no_tool') ||
    m.includes('plain-chat') ||
    m.includes('embedding') ||
    m.includes('whisper') ||
    m.includes('tts') ||
    m.includes('dall-e') ||
    m.includes('r1-zero') ||
    m.includes('r1-distill')
  ) {
    return false;
  }
  return true;
}

export function doesModelSupportTools(config: {
  provider: AiProvider;
  model: string;
  supportsTools?: boolean;
}): boolean {
  if (typeof config.supportsTools === 'boolean') {
    return config.supportsTools;
  }
  return inferModelSupportsTools(config.model, config.provider);
}

export function doesModelSupportTextAttachments(config: {
  provider: AiProvider;
  model: string;
  supportsTextAttachments?: boolean;
}): boolean {
  if (typeof config.supportsTextAttachments === 'boolean') {
    return config.supportsTextAttachments;
  }
  return Boolean(config.model.trim());
}

/**
 * 统一构建标准 Chat Completions API 请求完整 URL
 * 凭据查找、连接探测和流式对话严格共用此逻辑构造请求端点
 */
export function buildChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  try {
    const url = new URL(trimmed);
    const cleanPath = url.pathname.replace(/\/+$/, '');
    return `${url.protocol}//${url.host}${cleanPath}/chat/completions${url.search}${url.hash}`;
  } catch {
    return `${trimmed}/chat/completions`;
  }
}

/**
 * 生成服务商与端点联合绑定的唯一凭据键
 * 遵循安全基线：API 密钥必须同时绑定 Provider 和规范化 Endpoint，更换地址绝不串号！
 */
export function getEndpointKey(provider: AiProvider, baseUrl: string): string {
  return `${provider}:${normalizeBaseUrl(baseUrl)}`;
}

export interface AiConfigState {
  provider: AiProvider;
  baseUrl: string;
  model: string;
  configuredModels: ConfiguredChatModel[];
  selectedModelIdByUser: Record<string, string>;
  temperature: number;
  maxTokens: number;

  // 内存受保护密钥（按服务商 + 规范化端点严格双重绑定，绝不序列化写入 localStorage）
  sessionKeys: Record<string, string>;

  // 安全凭据管理器持久化状态（仅当原生凭据库写入成功时为 true）
  storageInfo: SecureStorageInfo | null;
  persistedKeyMap: Record<string, boolean>;
  lastPersistedKeyMap: Record<string, string>;
  isKeyLoading: boolean;

  // 【P1 核心时序防护】：按端点维护操作版本号（写、删除、修改自增，丢弃过期旧读取）
  keyOpVersion: Record<string, number>;

  // 连接测试状态
  testStatus: 'idle' | 'testing' | 'success' | 'error';
  testMessage: string | null;

  // Actions
  setProvider: (provider: AiProvider) => void;
  setBaseUrl: (baseUrl: string) => void;
  setModel: (model: string) => void;
  upsertConfiguredModel: (
    input: {
      provider: AiProvider;
      baseUrl: string;
      model: string;
      supportsImages?: boolean;
      supportsTools?: boolean;
      supportsTextAttachments?: boolean;
    },
    options?: {
      activate?: boolean;
      userId?: string | null;
    }
  ) => ConfiguredChatModel;
  removeConfiguredModel: (modelId: string) => void;
  selectConfiguredModel: (modelId: string, userId: string | null) => ConfiguredChatModel | null;
  syncSelectedModelForUser: (userId: string | null) => void;
  getActiveConfiguredModel: () => ConfiguredChatModel;
  preloadConfiguredEndpointKeys: () => Promise<void>;
  finalizeRehydratedModels: () => void;
  setApiKey: (apiKey: string, provider?: AiProvider, baseUrl?: string) => void;
  getApiKey: (provider?: AiProvider, baseUrl?: string) => string;

  // 凭据管理器原生持久化与生命周期方法
  persistApiKey: (apiKey: string, provider?: AiProvider, baseUrl?: string) => Promise<SaveApiKeyResult>;
  loadPersistedApiKey: (provider?: AiProvider, baseUrl?: string) => Promise<string | null>;
  deletePersistedApiKey: (provider?: AiProvider, baseUrl?: string) => Promise<boolean>;
  refreshStorageInfo: () => Promise<SecureStorageInfo>;

  setTemperature: (temperature: number) => void;
  setMaxTokens: (maxTokens: number) => void;
  setTestStatus: (status: 'idle' | 'testing' | 'success' | 'error', message?: string | null) => void;
  resetToDefaults: () => void;
}

// 默认提供商推荐配置
export const PROVIDER_DEFAULTS: Record<AiProvider, { baseUrl: string; model: string }> = {
  deepseek: {
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash',
  },
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
  custom: {
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash',
  },
};

export const DEEPSEEK_LEGACY_MODELS = ['deepseek-chat', 'deepseek-reasoner'];

/**
 * 判断指定端点是否为 DeepSeek 官方端点
 */
export function isDeepSeekOfficialEndpoint(baseUrl: string): boolean {
  if (!baseUrl) return false;
  const trimmed = baseUrl.trim().toLowerCase();
  try {
    const url = new URL(trimmed);
    return url.hostname === 'api.deepseek.com';
  } catch {
    return trimmed.includes('api.deepseek.com');
  }
}

/**
 * 校验 API Base URL 的协议安全性
 * 规格书安全基线：严禁通过明文 HTTP 协议向外部网络发送 API 密钥，外部 Base URL 必须使用 HTTPS！
 * 仅允许本地开发测试（localhost / 127.0.0.1）使用 HTTP。
 */
export function validateBaseUrlSecurity(baseUrl: string): { valid: boolean; error?: string } {
  const trimmed = baseUrl.trim();
  if (!trimmed) {
    return { valid: false, error: 'API Base URL 不能为空' };
  }

  let urlObj: URL;
  try {
    urlObj = new URL(trimmed);
  } catch {
    return {
      valid: false,
      error: 'API Base URL 格式无效，必须包含有效的协议与域名（例如 https://api.deepseek.com）',
    };
  }

  const isLocalhost =
    urlObj.hostname === 'localhost' ||
    urlObj.hostname === '127.0.0.1' ||
    urlObj.hostname === '::1';

  if (urlObj.protocol === 'http:' && !isLocalhost) {
    return {
      valid: false,
      error: '出于安全基线考量：严禁通过未加密的 HTTP 协议向外部网络发送 API 密钥，外部 Base URL 必须使用 HTTPS 协议！',
    };
  }

  if (urlObj.protocol !== 'https:' && urlObj.protocol !== 'http:') {
    return {
      valid: false,
      error: 'API Base URL 协议必须为 HTTPS（或本地开发使用的 HTTP）',
    };
  }

  // 核心安全规则：严格拒绝包含查询参数（?query=...）或片段（#hash）的 Base URL
  if (urlObj.search && urlObj.search.trim() !== '') {
    return {
      valid: false,
      error: '出于安全规范考量：API Base URL 严禁包含查询参数（如 ?tenant=...），请仅提供标准协议、域名及基础路径。',
    };
  }

  if (urlObj.hash && urlObj.hash.trim() !== '') {
    return {
      valid: false,
      error: '出于安全规范考量：API Base URL 严禁包含 URL 片段标识符（如 #...），请仅提供标准协议、域名及基础路径。',
    };
  }

  return { valid: true };
}

/**
 * 清除旧版本在 localStorage 中留下的明文密钥凭据（P1 级安全加固）
 */
export function scrubLegacyAiPlaintextKeys() {
  const storage =
    typeof window !== 'undefined' && window.localStorage
      ? window.localStorage
      : typeof globalThis !== 'undefined'
      ? (globalThis as any).localStorage
      : null;

  if (!storage) return;

  try {
    // 1. 清理 personal-hub:ai-config-v1 遗留的明文
    const v1Raw = storage.getItem('personal-hub:ai-config-v1');
    if (v1Raw) {
      storage.removeItem('personal-hub:ai-config-v1');
    }

    // 2. 检查任何其他版本存储，确保彻底无明文 key
    const v2Raw = storage.getItem('personal-hub:ai-config-v2');
    if (v2Raw) {
      const parsed = JSON.parse(v2Raw);
      if (parsed?.state) {
        let changed = false;
        if ('apiKey' in parsed.state) {
          delete parsed.state.apiKey;
          changed = true;
        }
        if ('sessionKeys' in parsed.state) {
          delete parsed.state.sessionKeys;
          changed = true;
        }
        if (changed) {
          storage.setItem('personal-hub:ai-config-v2', JSON.stringify(parsed));
        }
      }
    }
  } catch {
    // 忽略异常
  }
}

// 模块加载时立即执行清理
scrubLegacyAiPlaintextKeys();

/**
 * 迁移已保存的旧大模型配置：
 * 核心契约：迁移只针对 DeepSeek 官方端点，保留自定义端点的模型名！
 */
export function migrateStoredAiConfigs() {
  const storage =
    typeof window !== 'undefined' && window.localStorage
      ? window.localStorage
      : typeof globalThis !== 'undefined'
      ? (globalThis as any).localStorage
      : null;

  if (!storage) return;

  try {
    // 1. 迁移 personal-hub:ai-config-v2
    const v2Raw = storage.getItem('personal-hub:ai-config-v2');
    if (v2Raw) {
      const parsed = JSON.parse(v2Raw);
      if (parsed?.state) {
        let changed = false;
        const effectiveBaseUrl =
          typeof parsed.state.baseUrl === 'string' && parsed.state.baseUrl.trim() !== ''
            ? parsed.state.baseUrl
            : parsed.state.provider === 'deepseek'
            ? PROVIDER_DEFAULTS.deepseek.baseUrl
            : '';
        const isOfficial = isDeepSeekOfficialEndpoint(effectiveBaseUrl);

        // 仅当实际端点为 DeepSeek 官方端点时才迁移旧模型名；保留自定义端点的模型名！
        if (isOfficial && DEEPSEEK_LEGACY_MODELS.includes(parsed.state.model)) {
          parsed.state.model = 'deepseek-flash';
          changed = true;
        }

        if (Array.isArray(parsed.state.configuredModels)) {
          parsed.state.configuredModels = parsed.state.configuredModels.map((entry: Partial<ConfiguredChatModel> | null) => {
            if (typeof entry?.baseUrl === 'string' && typeof entry.model === 'string') {
              const supportsImages = getOfficialDeepSeekImageSupport(entry.baseUrl, entry.model);
              if (supportsImages !== undefined && entry.supportsImages !== supportsImages) {
                changed = true;
                return { ...entry, supportsImages };
              }
            }
            return entry;
          });
        }

        if (changed) {
          storage.setItem('personal-hub:ai-config-v2', JSON.stringify(parsed));
        }
      }
    }
  } catch {
    // 忽略异常
  }
}

// 模块加载时立即执行存储迁移
migrateStoredAiConfigs();

function createDefaultConfiguredModel(): ConfiguredChatModel {
  return {
    id: getConfiguredModelId(
      'deepseek',
      PROVIDER_DEFAULTS.deepseek.baseUrl,
      PROVIDER_DEFAULTS.deepseek.model
    ),
    provider: 'deepseek',
    baseUrl: normalizeBaseUrl(PROVIDER_DEFAULTS.deepseek.baseUrl),
    model: PROVIDER_DEFAULTS.deepseek.model,
    supportsImages: true,
    supportsTools: true,
    supportsTextAttachments: true,
    isFactoryDefault: true,
  };
}

function normalizeConfiguredModelEntry(entry: {
  provider: AiProvider;
  baseUrl: string;
  model: string;
  supportsImages?: boolean;
  supportsTools?: boolean;
  supportsTextAttachments?: boolean;
  isFactoryDefault?: boolean;
  updatedAt?: string;
}): ConfiguredChatModel {
  const provider: AiProvider =
    entry.provider === 'openai' || entry.provider === 'custom' ? entry.provider : 'deepseek';
  const normalizedUrl = normalizeBaseUrl(
    entry.baseUrl && entry.baseUrl.trim() ? entry.baseUrl : PROVIDER_DEFAULTS[provider].baseUrl
  );
  let normalizedModel = entry.model.trim() || PROVIDER_DEFAULTS[provider].model;
  if (isDeepSeekOfficialEndpoint(normalizedUrl) && DEEPSEEK_LEGACY_MODELS.includes(normalizedModel)) {
    normalizedModel = 'deepseek-flash';
  }
  return {
    id: getConfiguredModelId(provider, normalizedUrl, normalizedModel),
    provider,
    baseUrl: normalizedUrl,
    model: normalizedModel,
    supportsImages: doesModelSupportImages({
      baseUrl: normalizedUrl,
      model: normalizedModel,
      supportsImages: entry.supportsImages,
    }),
    supportsTools:
      typeof entry.supportsTools === 'boolean'
        ? entry.supportsTools
        : inferModelSupportsTools(normalizedModel, provider),
    supportsTextAttachments:
      typeof entry.supportsTextAttachments === 'boolean'
        ? entry.supportsTextAttachments
        : true,
    ...(entry.isFactoryDefault ? { isFactoryDefault: true } : {}),
    updatedAt: entry.updatedAt,
  };
}

export const useAiConfigStore = create<AiConfigState>()(
  persist(
    (set, get) => ({
      provider: 'deepseek',
      baseUrl: PROVIDER_DEFAULTS.deepseek.baseUrl,
      model: PROVIDER_DEFAULTS.deepseek.model,
      configuredModels: [createDefaultConfiguredModel()],
      selectedModelIdByUser: {},
      temperature: 0.7,
      maxTokens: 2048,

      // 各端点的受保护密钥（按 provider + normalizedBaseUrl 双重联合绑定，保存在运行时内存）
      sessionKeys: {},

      // 安全凭据管理器状态
      storageInfo: null,
      persistedKeyMap: {},
      lastPersistedKeyMap: {},
      isKeyLoading: false,

      // 操作版本映射表（用于拦截丢弃过期异步读取）
      keyOpVersion: {},

      testStatus: 'idle',
      testMessage: null,

      setProvider: (newProvider) => {
        const defaults = PROVIDER_DEFAULTS[newProvider];
        set((state) => {
          const isUrlDefault =
            normalizeBaseUrl(state.baseUrl) === normalizeBaseUrl(PROVIDER_DEFAULTS.deepseek.baseUrl) ||
            normalizeBaseUrl(state.baseUrl) === normalizeBaseUrl(PROVIDER_DEFAULTS.openai.baseUrl);

          const nextBaseUrl = isUrlDefault ? defaults.baseUrl : state.baseUrl;
          return {
            provider: newProvider,
            baseUrl: nextBaseUrl,
            model: defaults.model,
            testStatus: 'idle',
            testMessage: null,
          };
        });

        // 切换服务商时，尝试从凭据管理器自动拉取该服务商已持久化的 Key
        const nextUrl = get().baseUrl;
        const targetKey = getEndpointKey(newProvider, nextUrl);
        if (!get().sessionKeys[targetKey]) {
          get().loadPersistedApiKey(newProvider, nextUrl).catch(() => {});
        }
      },

      setBaseUrl: (baseUrl) => {
        const nextBaseUrl = baseUrl.trim();
        set({
          baseUrl: nextBaseUrl,
          testStatus: 'idle',
          testMessage: null,
        });

        // 切换端点时，尝试从凭据管理器自动拉取该端点已持久化的 Key
        const targetKey = getEndpointKey(get().provider, nextBaseUrl);
        if (!get().sessionKeys[targetKey]) {
          get().loadPersistedApiKey(get().provider, nextBaseUrl).catch(() => {});
        }
      },

      setModel: (model) =>
        set({
          model: model.trim(),
          testStatus: 'idle',
          testMessage: null,
        }),

      upsertConfiguredModel: (input, options) => {
        const entry = {
          ...normalizeConfiguredModelEntry(input),
          isFactoryDefault: false,
        };
        const activate = options?.activate ?? true;
        set((state) => {
          const existing = (Array.isArray(state.configuredModels) ? state.configuredModels : []).filter(
            (m) => !m.isFactoryDefault
          );
          const idx = existing.findIndex((m) => m.id === entry.id);
          const nextModels =
            idx >= 0
              ? existing.map((m, i) => (i === idx ? { ...m, ...entry, isFactoryDefault: false } : m))
              : [...existing, entry];

          const nextSelectedByUser =
            activate && options?.userId !== undefined
              ? {
                  ...state.selectedModelIdByUser,
                  [getSelectedModelAccountKey(options.userId)]: entry.id,
                }
              : state.selectedModelIdByUser;

          return {
            configuredModels: nextModels,
            selectedModelIdByUser: nextSelectedByUser,
            ...(activate
              ? {
                  provider: entry.provider,
                  baseUrl: entry.baseUrl,
                  model: entry.model,
                  testStatus: 'idle' as const,
                  testMessage: null,
                }
              : {}),
          };
        });

        const key = getEndpointKey(entry.provider, entry.baseUrl);
        if (!get().sessionKeys[key]) {
          get().loadPersistedApiKey(entry.provider, entry.baseUrl).catch(() => {});
        }
        return entry;
      },

      removeConfiguredModel: (modelId) => {
        const state = get();
        const remaining = (state.configuredModels || []).filter((m) => m.id !== modelId);
        const nextModels = remaining.length > 0 ? remaining : [createDefaultConfiguredModel()];

        const nextSelectedByUser: Record<string, string> = {};
        for (const [accountKey, selectedId] of Object.entries(state.selectedModelIdByUser || {})) {
          if (selectedId !== modelId && nextModels.some((m) => m.id === selectedId)) {
            nextSelectedByUser[accountKey] = selectedId;
          }
        }

        const activeStillExists = nextModels.some(
          (m) =>
            m.id === getConfiguredModelId(state.provider, state.baseUrl, state.model)
        );
        const fallbackActive = nextModels[0];

        set({
          configuredModels: nextModels,
          selectedModelIdByUser: nextSelectedByUser,
          ...(activeStillExists
            ? {}
            : {
                provider: fallbackActive.provider,
                baseUrl: fallbackActive.baseUrl,
                model: fallbackActive.model,
                testStatus: 'idle' as const,
                testMessage: null,
              }),
        });
      },

      selectConfiguredModel: (modelId, userId) => {
        const state = get();
        const target =
          (state.configuredModels || []).find((m) => m.id === modelId) ||
          (state.configuredModels || []).find((m) => m.model === modelId) ||
          null;
        if (!target) return null;

        const accountKey = getSelectedModelAccountKey(userId);
        set({
          provider: target.provider,
          baseUrl: target.baseUrl,
          model: target.model,
          selectedModelIdByUser: {
            ...state.selectedModelIdByUser,
            [accountKey]: target.id,
          },
          testStatus: 'idle',
          testMessage: null,
        });

        const epKey = getEndpointKey(target.provider, target.baseUrl);
        if (!get().sessionKeys[epKey]) {
          get().loadPersistedApiKey(target.provider, target.baseUrl).catch(() => {});
        }
        return target;
      },

      syncSelectedModelForUser: (userId) => {
        const state = get();
        const accountKey = getSelectedModelAccountKey(userId);
        const rememberedId = state.selectedModelIdByUser?.[accountKey];
        if (!rememberedId) return;

        const target = (state.configuredModels || []).find((m) => m.id === rememberedId);
        if (!target) return;

        const currentId = getConfiguredModelId(state.provider, state.baseUrl, state.model);
        if (currentId !== target.id) {
          set({
            provider: target.provider,
            baseUrl: target.baseUrl,
            model: target.model,
            testStatus: 'idle',
            testMessage: null,
          });
        }

        const epKey = getEndpointKey(target.provider, target.baseUrl);
        if (!get().sessionKeys[epKey]) {
          get().loadPersistedApiKey(target.provider, target.baseUrl).catch(() => {});
        }
      },

      getActiveConfiguredModel: () => {
        const state = get();
        const activeId = getConfiguredModelId(state.provider, state.baseUrl, state.model);
        const found = (state.configuredModels || []).find((m) => m.id === activeId);
        if (found) return found;
        return normalizeConfiguredModelEntry({
          provider: state.provider,
          baseUrl: state.baseUrl,
          model: state.model,
        });
      },

      preloadConfiguredEndpointKeys: async () => {
        const state = get();
        const seen = new Set<string>();
        const targets: Array<{ provider: AiProvider; baseUrl: string }> = [];

        const candidates = [
          ...(state.configuredModels || []),
          { provider: state.provider, baseUrl: state.baseUrl },
        ];
        for (const item of candidates) {
          const epKey = getEndpointKey(item.provider, item.baseUrl);
          if (seen.has(epKey)) continue;
          seen.add(epKey);
          if (!get().sessionKeys[epKey]) {
            targets.push({ provider: item.provider, baseUrl: item.baseUrl });
          }
        }

        for (const t of targets) {
          await get().loadPersistedApiKey(t.provider, t.baseUrl).catch(() => {});
        }
      },

      finalizeRehydratedModels: () => {
        const state = get();
        const effectiveBaseUrl =
          typeof state.baseUrl === 'string' && state.baseUrl.trim() !== ''
            ? state.baseUrl
            : state.provider === 'deepseek'
            ? PROVIDER_DEFAULTS.deepseek.baseUrl
            : '';
        const isOfficial = isDeepSeekOfficialEndpoint(effectiveBaseUrl);
        const fixedModel =
          isOfficial && DEEPSEEK_LEGACY_MODELS.includes(state.model)
            ? 'deepseek-flash'
            : state.model;

        const rawList = Array.isArray(state.configuredModels) ? state.configuredModels : [];
        const normalizedMap = new Map<string, ConfiguredChatModel>();
        for (const item of rawList) {
          if (!item || typeof item.model !== 'string' || !item.model.trim()) continue;
          const norm = normalizeConfiguredModelEntry(item);
          normalizedMap.set(norm.id, norm);
        }
        const activeEntry = normalizeConfiguredModelEntry({
          provider: state.provider,
          baseUrl: effectiveBaseUrl,
          model: fixedModel,
        });
        if (!normalizedMap.has(activeEntry.id)) {
          normalizedMap.set(activeEntry.id, activeEntry);
        }

        set({
          model: fixedModel,
          configuredModels: Array.from(normalizedMap.values()),
          selectedModelIdByUser: state.selectedModelIdByUser || {},
        });
      },

      setApiKey: (apiKey, targetProvider, targetBaseUrl) => {
        const activeProvider = targetProvider || get().provider;
        const activeBaseUrl = targetBaseUrl || get().baseUrl;
        const key = getEndpointKey(activeProvider, activeBaseUrl);
        const trimmed = apiKey.trim();

        set((state) => {
          const persistedValue = state.lastPersistedKeyMap[key] || '';
          // 【P2 核心修复】：密钥内容发生变化时，该端点必然不再属于“已持久化”状态，标为未保存（false）
          // 仅当当前输入与已持久化快照完全一致且存在有效持久化内容时，才保持/恢复为 true；否则只要有变动或未保存，一律标为 false
          const isPersisted = Boolean(
            persistedValue &&
            trimmed === persistedValue &&
            state.storageInfo?.backend === 'windows_credential_manager'
          );

          return {
            sessionKeys: {
              ...state.sessionKeys,
              [key]: trimmed,
            },
            // 修改密钥使之前的旧读取版本失效
            keyOpVersion: {
              ...state.keyOpVersion,
              [key]: (state.keyOpVersion[key] || 0) + 1,
            },
            persistedKeyMap: {
              ...state.persistedKeyMap,
              [key]: isPersisted,
            },
            testStatus: 'idle',
            testMessage: null,
          };
        });
      },

      getApiKey: (targetProvider, targetBaseUrl) => {
        const activeProvider = targetProvider || get().provider;
        const activeBaseUrl = targetBaseUrl || get().baseUrl;
        const key = getEndpointKey(activeProvider, activeBaseUrl);
        return get().sessionKeys[key] || '';
      },

      persistApiKey: async (apiKey, targetProvider, targetBaseUrl) => {
        const activeProvider = targetProvider || get().provider;
        const activeBaseUrl = targetBaseUrl || get().baseUrl;
        const key = getEndpointKey(activeProvider, activeBaseUrl);
        const trimmed = apiKey.trim();

        // 【P1 核心防御】：发起保存时立即递增版本号，使得在途旧读取结果必定失效被丢弃
        const nextVersion = (get().keyOpVersion[key] || 0) + 1;
        set((state) => ({
          keyOpVersion: {
            ...state.keyOpVersion,
            [key]: nextVersion,
          },
        }));

        try {
          const saveResult = await saveSecureApiKey(key, trimmed);

          // 【P1 核心防御】：核验回执返回时的最新版本号！
          // 若在异步写盘期间用户点击了清空、保存了新 Key 或修改了输入，最新版本号已发生推进
          const currentVersion = get().keyOpVersion[key] || 0;
          if (currentVersion !== nextVersion) {
            console.warn(
              `[AiConfigStore] 丢弃过期的旧保存回执: 发起版本 ${nextVersion}, 当前最新版本 ${currentVersion} (${key})`
            );
            return saveResult; // 坚决丢弃，绝不覆盖内存，绝不错误标记已持久化！
          }

          // 【P1 核心修复】：只有原生凭据库（如 Windows 凭据管理器）持久化成功，才标为 persistedKeyMap 为 true！
          // 浏览器会话或单测内存模式明确不标为持久化！
          const isPersisted = Boolean(trimmed && saveResult.persistedAcrossRestarts);

          set((state) => ({
            sessionKeys: {
              ...state.sessionKeys,
              [key]: trimmed,
            },
            persistedKeyMap: {
              ...state.persistedKeyMap,
              [key]: isPersisted,
            },
            lastPersistedKeyMap: isPersisted
              ? {
                  ...state.lastPersistedKeyMap,
                  [key]: trimmed,
                }
              : {
                  ...state.lastPersistedKeyMap,
                  [key]: '',
                },
            testStatus: 'idle',
            testMessage: null,
          }));

          return saveResult;
        } catch (err) {
          console.error('[AiConfigStore] 持久化密钥至凭据管理器失败:', err);
          throw err;
        }
      },

      loadPersistedApiKey: async (targetProvider, targetBaseUrl) => {
        const activeProvider = targetProvider || get().provider;
        const activeBaseUrl = targetBaseUrl || get().baseUrl;
        const key = getEndpointKey(activeProvider, activeBaseUrl);

        // 捕获请求发起时刻的版本号快照
        const requestVersion = get().keyOpVersion[key] || 0;

        set({ isKeyLoading: true });
        try {
          const secret = await getSecureApiKey(key);

          // 【P1 核心时序校验】：若在读取等待期间该端点发生过保存、删除或修改，坚决丢弃旧读取！
          const currentVersion = get().keyOpVersion[key] || 0;
          if (currentVersion !== requestVersion) {
            console.warn(
              `[AiConfigStore] 丢弃过期的旧读取响应: 请求版本 ${requestVersion}, 当前版本 ${currentVersion} (${key})`
            );
            return null;
          }

          const hasSecret = Boolean(secret && secret.trim());
          const trimmedSecret = (secret || '').trim();
          const storageInfo = get().storageInfo;
          // 仅系统级原生安全凭据库才标为跨重启持久化
          const isNativePersisted = hasSecret && storageInfo?.backend === 'windows_credential_manager';

          if (hasSecret) {
            set((state) => ({
              sessionKeys: {
                ...state.sessionKeys,
                [key]: trimmedSecret,
              },
              persistedKeyMap: {
                ...state.persistedKeyMap,
                [key]: isNativePersisted,
              },
              lastPersistedKeyMap: isNativePersisted
                ? {
                    ...state.lastPersistedKeyMap,
                    [key]: trimmedSecret,
                  }
                : state.lastPersistedKeyMap,
            }));
          } else {
            set((state) => ({
              persistedKeyMap: {
                ...state.persistedKeyMap,
                [key]: false,
              },
              lastPersistedKeyMap: {
                ...state.lastPersistedKeyMap,
                [key]: '',
              },
            }));
          }
          return secret;
        } catch (err) {
          console.error('[AiConfigStore] 从凭据管理器读取密钥失败:', err);
          return null;
        } finally {
          set({ isKeyLoading: false });
        }
      },

      deletePersistedApiKey: async (targetProvider, targetBaseUrl) => {
        const activeProvider = targetProvider || get().provider;
        const activeBaseUrl = targetBaseUrl || get().baseUrl;
        const key = getEndpointKey(activeProvider, activeBaseUrl);

        // 【P1 核心防御】：发起删除时立即递增版本号，使未返回的旧读取立即失效
        const nextVersion = (get().keyOpVersion[key] || 0) + 1;
        set((state) => ({
          keyOpVersion: {
            ...state.keyOpVersion,
            [key]: nextVersion,
          },
        }));

        try {
          await deleteSecureApiKey(key);

          // 【P1 核心防御】：核验删除回执返回时的最新版本号！
          const currentVersion = get().keyOpVersion[key] || 0;
          if (currentVersion !== nextVersion) {
            console.warn(
              `[AiConfigStore] 丢弃过期的旧删除回执: 发起版本 ${nextVersion}, 当前最新版本 ${currentVersion} (${key})`
            );
            return true;
          }

          set((state) => {
            const nextSessionKeys = { ...state.sessionKeys };
            delete nextSessionKeys[key];
            const nextLastPersisted = { ...state.lastPersistedKeyMap };
            delete nextLastPersisted[key];
            return {
              sessionKeys: nextSessionKeys,
              persistedKeyMap: {
                ...state.persistedKeyMap,
                [key]: false,
              },
              lastPersistedKeyMap: nextLastPersisted,
              testStatus: 'idle',
              testMessage: null,
            };
          });
          return true;
        } catch (err) {
          console.error('[AiConfigStore] 从凭据管理器删除密钥失败:', err);
          throw err;
        }
      },

      refreshStorageInfo: async () => {
        try {
          const info = await getSecureStorageInfo();
          set({ storageInfo: info });
          return info;
        } catch {
          const fallback: SecureStorageInfo = {
            available: true,
            backend: 'generic_fallback',
            name: '系统安全存储',
          };
          set({ storageInfo: fallback });
          return fallback;
        }
      },

      setTemperature: (temperature) => set({ temperature }),

      setMaxTokens: (maxTokens) => set({ maxTokens }),

      setTestStatus: (testStatus, testMessage = null) => set({ testStatus, testMessage }),

      resetToDefaults: () =>
        set({
          provider: 'deepseek',
          baseUrl: PROVIDER_DEFAULTS.deepseek.baseUrl,
          model: PROVIDER_DEFAULTS.deepseek.model,
          configuredModels: [createDefaultConfiguredModel()],
          selectedModelIdByUser: {},
          temperature: 0.7,
          maxTokens: 2048,
          sessionKeys: {},
          persistedKeyMap: {},
          lastPersistedKeyMap: {},
          keyOpVersion: {},
          testStatus: 'idle',
          testMessage: null,
        }),
    }),
    {
      name: 'personal-hub:ai-config-v2', // 升级为 v2 存储，彻底与旧版隔离
      storage: createJSONStorage(getSafeStorage),
      // 核心安全契约：绝对不将任何 apiKey 或 sessionKeys 持久化至 localStorage！
      partialize: (state) => ({
        provider: state.provider,
        baseUrl: state.baseUrl,
        model: state.model,
        configuredModels: state.configuredModels,
        selectedModelIdByUser: state.selectedModelIdByUser,
        temperature: state.temperature,
        maxTokens: state.maxTokens,
      }),
      onRehydrateStorage: () => (state) => {
        scrubLegacyAiPlaintextKeys();
        migrateStoredAiConfigs();
        if (state) {
          state.finalizeRehydratedModels();
          // 状态水合完成后立即异步从安全凭据管理器拉取 API Key
          state.refreshStorageInfo().catch(() => {});
          state.preloadConfiguredEndpointKeys().catch(() => {});
        }
      },
    }
  )
);

// 模块加载即触发安全存储探测与自愈拉取
if (typeof window !== 'undefined') {
  useAiConfigStore.getState().refreshStorageInfo().catch(() => {});
  useAiConfigStore.getState().preloadConfiguredEndpointKeys().catch(() => {});
}
