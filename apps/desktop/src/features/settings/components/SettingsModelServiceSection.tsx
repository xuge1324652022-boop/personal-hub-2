/** 管理模型服务的配置、模型选择和连接测试界面。 */

import React from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle,
  Eye,
  EyeOff,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import { AppleBentoCard, AppleIconBadge } from '@/design-system';
import {
  type AiProvider,
  buildChatCompletionsUrl,
  type ConfiguredChatModel,
  doesModelSupportImages,
  getConfiguredModelId,
  getEndpointKey,
  getOfficialDeepSeekImageSupport,
  getProviderLabel,
  PROVIDER_DEFAULTS,
} from '@/features/assistant/aiConfigStore';
import { isTauriEnvironment } from '@/shared/tauriEnvironment';

interface SettingsModelServiceSectionProps {
  currentProvider: AiProvider;
  currentBaseUrl: string;
  currentAiModel: string;
  configuredModels: ConfiguredChatModel[];
  endpointKeys: Record<string, string>;
  storageName?: string;
  isKeyLoading: boolean;
  isKeyPersisted: boolean;
  formProvider: AiProvider;
  formBaseUrl: string;
  formModel: string;
  formApiKey: string;
  formSupportsImages: boolean;
  setFormSupportsImages: (v: boolean) => void;
  showApiKey: boolean;
  setShowApiKey: React.Dispatch<React.SetStateAction<boolean>>;
  customModelMode: boolean;
  setCustomModelMode: (v: boolean) => void;
  isSaving: boolean;
  savedNotice: boolean;
  saveMessage: string;
  testingConnection: boolean;
  connectionResult: { ok: boolean; message: string; details?: string } | null;
  onProviderChange: (next: AiProvider) => void;
  onBaseUrlChange: (url: string) => void;
  onApiKeyChange: (val: string) => void;
  onClearApiKey: () => Promise<void>;
  onModelValueChange: (val: string) => void;
  onTestConnection: () => Promise<void>;
  onSave: () => Promise<void>;
  onLoadConfiguredModel: (entry: ConfiguredChatModel) => void;
  onRemoveConfiguredModel: (id: string) => void;
}

/**
 * 系统设置 · 大模型连接配置、系统安全凭据库与多模型管理卡片
 */
export const SettingsModelServiceSection: React.FC<SettingsModelServiceSectionProps> = ({
  currentProvider,
  currentBaseUrl,
  currentAiModel,
  configuredModels,
  endpointKeys,
  storageName,
  isKeyLoading,
  isKeyPersisted,
  formProvider,
  formBaseUrl,
  formModel,
  formApiKey,
  formSupportsImages,
  setFormSupportsImages,
  showApiKey,
  setShowApiKey,
  customModelMode,
  setCustomModelMode,
  isSaving,
  savedNotice,
  saveMessage,
  testingConnection,
  connectionResult,
  onProviderChange,
  onBaseUrlChange,
  onApiKeyChange,
  onClearApiKey,
  onModelValueChange,
  onTestConnection,
  onSave,
  onLoadConfiguredModel,
  onRemoveConfiguredModel,
}) => {
  const officialImageSupport = getOfficialDeepSeekImageSupport(formBaseUrl, formModel);

  return (
    <AppleBentoCard padding="md" className="space-y-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border/70">
        <div className="flex items-center gap-3 min-w-0">
          <AppleIconBadge
            icon={Sparkles}
            gradient="linear-gradient(180deg, #BF5AF2 0%, #7D3DF2 100%)"
            size="md"
          />
          <div>
            <h3
              id="settings-models"
              tabIndex={-1}
              className="text-sm font-semibold text-foreground"
            >
              模型服务
            </h3>
            <p className="text-[11.5px] text-muted-foreground">
              配置流式对话端点、多模态能力与操作系统级加密密钥托管
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`text-[11px] px-2.5 py-0.5 rounded-full border font-medium flex items-center gap-1 ${
              formApiKey.trim()
                ? isKeyPersisted
                  ? 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20 dark:text-emerald-400'
                  : 'bg-amber-500/10 text-amber-700 border-amber-500/20 dark:text-amber-400'
                : 'bg-surface-subtle text-muted-foreground border-border'
            }`}
          >
            {formApiKey.trim() ? (
              isKeyPersisted ? (
                <>
                  <ShieldCheck className="w-3 h-3" />
                  <span>已安全保存至 {storageName || 'Windows 凭据管理器'} (重启自动拉取)</span>
                </>
              ) : isTauriEnvironment() ? (
                <>
                  <AlertTriangle className="w-3 h-3" />
                  <span>有未保存修改 (尚未保存至凭据管理器，重启后失效)</span>
                </>
              ) : (
                <>
                  <AlertTriangle className="w-3 h-3" />
                  <span>有未保存修改 (浏览器临时内存，刷新/关闭后失效)</span>
                </>
              )
            ) : (
              <span>未配置 API Key</span>
            )}
          </span>
        </div>
      </div>

      <div className="space-y-4 text-xs">
        {/* Provider Selection */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {(
            [
              { id: 'deepseek', label: 'DeepSeek 官方 API', desc: 'api.deepseek.com' },
              { id: 'openai', label: 'OpenAI 官方 API', desc: 'api.openai.com' },
              { id: 'custom', label: '自定义兼容端点', desc: '第三方/本地代理' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onProviderChange(item.id)}
              className={`p-3 rounded-xl border text-left transition flex flex-col justify-between apple-pressable ${
                formProvider === item.id
                  ? 'border-primary bg-primary/5 text-foreground ring-1 ring-primary'
                  : 'border-border bg-surface-subtle/60 hover:bg-surface-subtle text-muted-foreground'
              }`}
            >
              <span className="font-semibold text-[11.5px] text-foreground">{item.label}</span>
              <span className="text-[10px] text-muted-foreground font-mono mt-0.5">
                {item.desc}
              </span>
            </button>
          ))}
        </div>

        {/* Base URL */}
        <div className="space-y-1">
          <label className="block text-[11px] font-semibold text-foreground">
            API Base URL (端点基础路径)
          </label>
          <input
            type="text"
            value={formBaseUrl}
            onChange={(e) => onBaseUrlChange(e.target.value)}
            placeholder="https://api.deepseek.com"
            className="w-full px-3 py-1.5 rounded-lg bg-background border border-border text-xs focus:ring-1 focus:ring-primary focus:outline-none font-mono"
          />
          <p className="text-[10px] text-muted-foreground">
            程序将向{' '}
            <code className="bg-muted px-1 rounded">{buildChatCompletionsUrl(formBaseUrl)}</code>{' '}
            发起标准 OpenAI 兼容流式请求。
          </p>
        </div>

        {/* API Key */}
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <label className="text-[11px] font-semibold text-foreground">
                当前服务商 API 密钥 (API Key · 安全凭据托管)
              </label>
              {isKeyLoading && (
                <span className="text-[10px] text-muted-foreground flex items-center gap-1">
                  <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                  正在拉取凭据...
                </span>
              )}
            </div>
            {formApiKey && (
              <button
                type="button"
                onClick={() => void onClearApiKey()}
                disabled={isSaving}
                className="text-[10px] text-muted-foreground hover:text-red-500 transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                清空并从凭据管理器中移除
              </button>
            )}
          </div>
          <div className="relative">
            <input
              type={showApiKey ? 'text' : 'password'}
              value={formApiKey}
              onChange={(e) => onApiKeyChange(e.target.value)}
              placeholder={`为 ${formProvider} 填入独立 API 密钥 (sk-...)`}
              className="w-full pl-3 pr-10 py-1.5 rounded-lg bg-background border border-border text-xs focus:ring-1 focus:ring-primary focus:outline-none font-mono"
            />
            <button
              type="button"
              onClick={() => setShowApiKey((prev) => !prev)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              title={showApiKey ? '隐藏密钥' : '显示密钥'}
            >
              {showApiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
          <div className="flex flex-col gap-1 text-[10px] text-muted-foreground mt-1">
            <p>
              遵循规格书安全基线：在桌面原生环境下，API 密钥将通过{' '}
              <strong>{storageName || 'Windows 凭据管理器'}</strong>{' '}
              进行加密持久化托管。关闭应用或电脑重启后均可<strong>自动自愈读取</strong>
              ，并与浏览器 localStorage 明文彻底物理隔离；外部 Base URL{' '}
              <strong>强制 HTTPS 加密传输</strong>。
            </p>
            {!isTauriEnvironment() && (
              <p className="text-amber-700 dark:text-amber-400 font-medium">
                ℹ️ 当前运行于 Web 浏览器环境：密钥仅存于当前页面会话内存，
                <strong>不支持跨重启持久化</strong>。若需关闭重启自动读取，请使用 Personal Hub 桌面端安装版。
              </p>
            )}
            {isTauriEnvironment() && formApiKey.trim() && !isKeyPersisted && (
              <p className="text-amber-700 dark:text-amber-400 font-medium">
                ⚠️ 当前密钥尚未持久化，请点击「保存模型配置」将其加密写入 Windows 凭据管理器。
              </p>
            )}
          </div>
        </div>

        {/* Model Name */}
        <div className="space-y-2">
          <label className="block text-[11px] font-semibold text-foreground">
            对话模型名称 (Model)
          </label>
          {!customModelMode ? (
            <div className="flex items-center gap-2">
              <select
                value={formModel}
                onChange={(e) => {
                  if (e.target.value === '__custom__') {
                    setCustomModelMode(true);
                    onModelValueChange('');
                  } else {
                    onModelValueChange(e.target.value);
                  }
                }}
                className="flex-1 px-3 py-1.5 rounded-lg bg-background border border-border focus:ring-1 focus:ring-primary text-xs"
              >
                <optgroup label="DeepSeek 官方预设模型">
                  <option value="deepseek-flash">DeepSeek-V4.1-Flash (deepseek-flash)</option>
                  <option value="deepseek-v4-pro">DeepSeek-V4-Pro (deepseek-v4-pro)</option>
                </optgroup>
                <optgroup label="OpenAI 兼容模型">
                  <option value="gpt-4o">gpt-4o</option>
                  <option value="gpt-4o-mini">gpt-4o-mini</option>
                </optgroup>
                <option value="__custom__">⚙️ 自定义其他模型...</option>
              </select>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={formModel}
                onChange={(e) => onModelValueChange(e.target.value)}
                placeholder="例如: qwen-max, claude-3-5-sonnet, deepseek-v3"
                className="flex-1 px-3 py-1.5 rounded-lg bg-background border border-border text-xs focus:ring-1 focus:ring-primary font-mono focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  setCustomModelMode(false);
                  onModelValueChange(PROVIDER_DEFAULTS[formProvider].model);
                }}
                className="px-3 py-1.5 rounded-full border border-border bg-muted text-muted-foreground hover:text-foreground text-[11px]"
              >
                返回预设
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <p className="text-[11px] text-muted-foreground">
              当前配置生效模型：
              <span className="font-mono text-foreground font-semibold ml-1">
                {formModel || '未指定'}
              </span>
            </p>
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-[11px] text-muted-foreground hover:text-foreground select-none">
              <input
                type="checkbox"
                data-testid="settings-model-supports-images"
                checked={officialImageSupport ?? formSupportsImages}
                disabled={officialImageSupport !== undefined}
                onChange={(e) => setFormSupportsImages(e.target.checked)}
                className="rounded border-border text-primary focus:ring-primary w-3.5 h-3.5"
              />
              <span>支持图片输入（多模态视觉）</span>
            </label>
          </div>
        </div>

        {/* Test Connection Action & Feedback */}
        <div className="pt-3 border-t border-border/70 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void onTestConnection()}
              disabled={testingConnection}
              className="h-8 flex items-center gap-1.5 px-3.5 rounded-full border border-border bg-surface-subtle text-foreground text-xs hover:bg-accent transition font-medium disabled:opacity-50 disabled:cursor-not-allowed apple-pressable"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${testingConnection ? 'animate-spin' : ''}`}
                strokeWidth={1.75}
              />
              <span>{testingConnection ? '正在探测连通性...' : '测试大模型连接'}</span>
            </button>

            <button
              type="button"
              data-testid="settings-save-model-btn"
              onClick={() => void onSave()}
              disabled={isSaving}
              className="h-8 flex items-center gap-1.5 px-4 rounded-full bg-primary text-primary-foreground text-[12px] font-medium hover:bg-primary/90 transition disabled:bg-muted disabled:text-muted-foreground disabled:border disabled:border-border disabled:cursor-not-allowed apple-pressable"
            >
              {isSaving ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" strokeWidth={1.75} />
              ) : savedNotice ? (
                <CheckCircle className="w-3.5 h-3.5" strokeWidth={1.75} />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.75} />
              )}
              <span>{isSaving ? '正在保存…' : savedNotice ? saveMessage : '保存模型配置'}</span>
            </button>
          </div>

          {connectionResult && (
            <div
              className={`flex flex-col gap-1 text-xs px-3 py-1.5 rounded-xl max-w-full ${
                connectionResult.ok
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                  : 'bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20'
              }`}
            >
              <div className="flex items-center gap-1.5">
                {connectionResult.ok ? (
                  <CheckCircle className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <XCircle className="w-3.5 h-3.5 shrink-0" />
                )}
                <span className="leading-tight font-medium">{connectionResult.message}</span>
              </div>
              {connectionResult.details && (
                <div className="text-[10px] opacity-80 font-mono pl-5 break-all">
                  {connectionResult.details}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Configured Chat Models List */}
        <div className="pt-3 border-t border-border/70 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-foreground">
              已配置对话模型列表（可在 AI 助手顶部直接切换）
            </span>
            <span className="text-[11px] text-muted-foreground font-mono">
              共 {configuredModels.length} 项
            </span>
          </div>
          <div
            data-testid="settings-configured-models"
            className="rounded-xl border border-border divide-y divide-border overflow-hidden bg-surface-subtle/50"
          >
            {configuredModels.map((entry) => {
              const isActive =
                entry.id ===
                getConfiguredModelId(currentProvider, currentBaseUrl, currentAiModel);
              const epKey = getEndpointKey(entry.provider, entry.baseUrl);
              const hasKey = Boolean((endpointKeys[epKey] || '').trim());
              const visionOk = doesModelSupportImages(entry);

              return (
                <div
                  key={entry.id}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-card hover:bg-surface-subtle transition min-w-0"
                >
                  <button
                    type="button"
                    onClick={() => onLoadConfiguredModel(entry)}
                    className="flex-1 min-w-0 text-left flex items-center gap-2.5"
                  >
                    <span className="w-4 h-4 shrink-0 inline-flex items-center justify-center">
                      {isActive && <Check className="w-3.5 h-3.5 text-primary" strokeWidth={2} />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className="font-mono text-xs font-medium text-foreground truncate">
                          {entry.model}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full border border-border bg-surface-subtle text-muted-foreground">
                          {getProviderLabel(entry.provider)}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full border border-border bg-background text-muted-foreground">
                          {visionOk ? '支持图片' : '仅文本'}
                        </span>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded-full border ${
                            hasKey
                              ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                              : 'border-border bg-surface-subtle text-muted-foreground'
                          }`}
                        >
                          {hasKey ? '已配凭据' : '未配 Key'}
                        </span>
                      </div>
                      <p className="text-[10px] text-muted-foreground font-mono truncate mt-0.5">
                        {entry.baseUrl}
                      </p>
                    </div>
                  </button>

                  {configuredModels.length > 1 && (
                    <button
                      type="button"
                      aria-label={`移除模型 ${entry.model}`}
                      title="移除此模型配置"
                      onClick={() => onRemoveConfiguredModel(entry.id)}
                      className="p-1.5 rounded-full text-muted-foreground hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10 transition shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </AppleBentoCard>
  );
};
