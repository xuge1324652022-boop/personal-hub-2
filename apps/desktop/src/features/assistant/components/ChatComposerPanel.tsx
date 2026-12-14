/** 装配聊天输入、附件、模型入口和发送、停止操作。 */

import React from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Database,
  FileText,
  ImagePlus,
  Snowflake,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import type { AiProvider, ConfiguredChatModel } from '../aiConfigStore';
import {
  MAX_CHAT_IMAGE_ATTACHMENTS,
  MAX_CHAT_TEXT_ATTACHMENTS,
  type ChatImageAttachment,
  type ChatTextAttachment,
  type ModelCapabilityWarning,
} from '../chatSessionStore';
import { readStorageString, removeStorageKey, writeStorageString } from '@/shared/safeStorage';
import { ChatModelSelector } from './ChatModelSelector';
import { ChatComposerSnow } from './ChatComposerSnow';

const CHAT_SNOW_HIDDEN_KEY = 'personal-hub:chat-snow-hidden-v1';
const SNOW_TOGGLE_CYCLE_MS = 30_000;
const SNOW_TOGGLE_VISIBLE_MS = 10_000;

function readInitialSnowHidden(): boolean {
  return readStorageString(CHAT_SNOW_HIDDEN_KEY) === '1';
}

function persistSnowHidden(hidden: boolean) {
  if (hidden) writeStorageString(CHAT_SNOW_HIDDEN_KEY, '1');
  else removeStorageKey(CHAT_SNOW_HIDDEN_KEY);
}

export interface LocalQuickQueryItem {
  label: string;
  query: string;
}

interface ChatComposerPanelProps {
  inputRef: React.RefObject<HTMLInputElement>;
  localQueries: readonly LocalQuickQueryItem[];
  showUnsupportedImageWarning: boolean;
  configuredVisionModel: ConfiguredChatModel | null;
  modelCapabilityWarning: ModelCapabilityWarning | null;
  configuredToolModel: ConfiguredChatModel | null;
  imageImportError: string | null;
  copyError: string | null;
  pendingImages: ChatImageAttachment[];
  pendingDocs: ChatTextAttachment[];
  draft: string;
  hasApiKey: boolean;
  isStreaming: boolean;
  isPreparingImages: boolean;
  isParsingDocs: boolean;
  modelMenuRef: React.RefObject<HTMLDivElement>;
  modelMenuOpen: boolean;
  activeModelId: string;
  activeModelName: string;
  activeProvider: AiProvider;
  activeBaseUrl: string;
  availableModels: ConfiguredChatModel[];
  imageInputRef: React.RefObject<HTMLInputElement>;
  docInputRef: React.RefObject<HTMLInputElement>;
  hasEndpointKey: (provider: AiProvider, baseUrl: string) => boolean;
  onAskLocal: (query: string) => void;
  onSelectModel: (entry: ConfiguredChatModel) => void;
  onOpenModelMenu: () => void;
  onToggleModelMenu: () => void;
  onDismissErrors: () => void;
  onDismissCapabilityWarning: () => void;
  onRemovePendingImage: (id: string) => void;
  onRemovePendingDoc: (id: string) => void;
  onChangeDraft: (value: string) => void;
  onInputPaste: (e: React.ClipboardEvent<HTMLInputElement>) => void;
  onSend: () => void;
  onStop: () => void;
  onOpenSettings: () => void;
  onImageFileSelect: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onDocFileSelect: (e: React.ChangeEvent<HTMLInputElement>) => void;
}

/**
 * AI 助手底部双层悬浮输入框与冬季飘雪冰霜特效栏
 * （支持本地快捷查询、DOCX / TXT / Markdown 文档附件、多图预览与兼容模型切换）
 */
export const ChatComposerPanel: React.FC<ChatComposerPanelProps> = ({
  inputRef,
  localQueries,
  showUnsupportedImageWarning,
  configuredVisionModel,
  modelCapabilityWarning,
  configuredToolModel,
  imageImportError,
  copyError,
  pendingImages,
  pendingDocs,
  draft,
  hasApiKey,
  isStreaming,
  isPreparingImages,
  isParsingDocs,
  modelMenuRef,
  modelMenuOpen,
  activeModelId,
  activeModelName,
  activeProvider,
  activeBaseUrl,
  availableModels,
  imageInputRef,
  docInputRef,
  hasEndpointKey,
  onAskLocal,
  onSelectModel,
  onOpenModelMenu,
  onToggleModelMenu,
  onDismissErrors,
  onDismissCapabilityWarning,
  onRemovePendingImage,
  onRemovePendingDoc,
  onChangeDraft,
  onInputPaste,
  onSend,
  onStop,
  onOpenSettings,
  onImageFileSelect,
  onDocFileSelect,
}) => {
  const showToolOrDocCapabilityBanner =
    modelCapabilityWarning && modelCapabilityWarning.missing !== 'images';
  const localQueriesRef = React.useRef<HTMLDetailsElement>(null);
  const [snowHidden, setSnowHidden] = React.useState<boolean>(readInitialSnowHidden);
  const [snowToggleShown, setSnowToggleShown] = React.useState<boolean>(true);
  const [snowTogglePinned, setSnowTogglePinned] = React.useState<boolean>(false);

  const hasWarningBanner = Boolean(
    showUnsupportedImageWarning ||
      showToolOrDocCapabilityBanner ||
      imageImportError ||
      copyError ||
      isParsingDocs
  );
  const snowVisible = !snowHidden && !hasWarningBanner;
  const [prevSnowVisible, setPrevSnowVisible] = React.useState(snowVisible);
  if (prevSnowVisible !== snowVisible) {
    setPrevSnowVisible(snowVisible);
    if (snowVisible) {
      setSnowToggleShown(true);
    }
  }
  const snowToggleVisible = snowHidden || snowToggleShown || snowTogglePinned;
  const canSend =
    !isPreparingImages &&
    !isParsingDocs &&
    (Boolean(draft.trim()) || pendingImages.length > 0 || pendingDocs.length > 0);

  const handleToggleSnow = () => {
    setSnowHidden((prev) => {
      const next = !prev;
      persistSnowHidden(next);
      return next;
    });
    setSnowToggleShown(true);
    setSnowTogglePinned(false);
  };

  React.useEffect(() => {
    if (!snowVisible) return;
    let hideTimer: number | null = null;
    let cycleTimer: number | null = null;

    const clearTimers = () => {
      if (hideTimer !== null) {
        window.clearTimeout(hideTimer);
        hideTimer = null;
      }
      if (cycleTimer !== null) {
        window.clearTimeout(cycleTimer);
        cycleTimer = null;
      }
    };

    const scheduleHideAndNextCycle = () => {
      clearTimers();
      hideTimer = window.setTimeout(() => {
        setSnowToggleShown(false);
      }, SNOW_TOGGLE_VISIBLE_MS);
      cycleTimer = window.setTimeout(() => {
        setSnowToggleShown(true);
        scheduleHideAndNextCycle();
      }, SNOW_TOGGLE_CYCLE_MS);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        clearTimers();
      } else {
        setSnowToggleShown(true);
        scheduleHideAndNextCycle();
      }
    };

    if (document.visibilityState !== 'hidden') {
      scheduleHideAndNextCycle();
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearTimers();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [snowVisible]);

  React.useEffect(() => {
    if (modelMenuOpen && localQueriesRef.current) localQueriesRef.current.open = false;
  }, [modelMenuOpen]);

  React.useEffect(() => {
    const closeFromOutside = (event: PointerEvent) => {
      const details = localQueriesRef.current;
      if (details?.open && !details.contains(event.target as Node)) details.open = false;
    };
    document.addEventListener('pointerdown', closeFromOutside);
    return () => document.removeEventListener('pointerdown', closeFromOutside);
  }, []);

  return (
    <div className="ph-chat-composer">
      <div className="ph-chat-column space-y-2">
        {showUnsupportedImageWarning && (
          <div
            data-testid="chat-unsupported-image-warning"
            role="status"
            className="px-3 py-2 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300 text-xs flex flex-wrap items-center justify-between gap-2"
          >
            <div className="flex items-start gap-1.5 min-w-0 flex-1">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.75} />
              <span className="leading-relaxed break-words">
                当前模型「{activeModelName}」不支持图片输入，已为您保留 {pendingImages.length} 张图片附件。请改选支持视觉的模型后再发送。
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {configuredVisionModel && (
                <button
                  type="button"
                  data-testid="chat-switch-vision-model-btn"
                  disabled={isStreaming}
                  onClick={() => onSelectModel(configuredVisionModel)}
                  className="h-6 px-2.5 rounded-md border border-amber-500 bg-amber-600 text-white text-[11px] font-medium hover:bg-amber-700 transition shrink-0 disabled:opacity-50 inline-flex items-center gap-1"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>一键切换为 {configuredVisionModel.model}</span>
                </button>
              )}
              <button
                type="button"
                data-testid="chat-switch-model-hint-btn"
                disabled={isStreaming}
                onClick={onOpenModelMenu}
                className="h-6 px-2 rounded-md border border-amber-400/60 bg-background text-amber-800 dark:text-amber-300 text-[11px] font-medium hover:bg-amber-100/70 transition shrink-0 disabled:opacity-50"
              >
                改选其他模型
              </button>
            </div>
          </div>
        )}

        {showToolOrDocCapabilityBanner && (
          <div
            data-testid="chat-unsupported-tool-warning"
            role="alert"
            className="px-3 py-2 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-300 text-xs flex flex-wrap items-center justify-between gap-2"
          >
            <div className="flex items-start gap-1.5 min-w-0 flex-1">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.75} />
              <span className="leading-relaxed break-words">
                {modelCapabilityWarning.message}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {configuredToolModel && (
                <button
                  type="button"
                  data-testid="chat-switch-compatible-model-btn"
                  disabled={isStreaming}
                  onClick={() => onSelectModel(configuredToolModel)}
                  className="h-6 px-2.5 rounded-md border border-amber-500 bg-amber-600 text-white text-[11px] font-medium hover:bg-amber-700 transition shrink-0 disabled:opacity-50 inline-flex items-center gap-1"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>切换为兼容模型 {configuredToolModel.model}</span>
                </button>
              )}
              <button
                type="button"
                data-testid="chat-open-compatible-selector-btn"
                disabled={isStreaming}
                onClick={onOpenModelMenu}
                className="h-6 px-2 rounded-md border border-amber-400/60 bg-background text-amber-800 dark:text-amber-300 text-[11px] font-medium hover:bg-amber-100/70 transition shrink-0 disabled:opacity-50"
              >
                选择其他模型
              </button>
              <button
                type="button"
                aria-label="关闭能力提示"
                onClick={onDismissCapabilityWarning}
                className="p-0.5 rounded hover:bg-amber-100 dark:hover:bg-amber-500/15 shrink-0"
              >
                <X className="w-3.5 h-3.5" strokeWidth={1.75} />
              </button>
            </div>
          </div>
        )}

        {(imageImportError || copyError) && (
          <div
            data-testid="chat-image-error"
            role="alert"
            className="px-3 py-2 rounded-lg border border-red-200 bg-red-50 text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400 text-xs flex items-start justify-between gap-2"
          >
            <div className="flex items-start gap-1.5 min-w-0 flex-1">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.75} />
              <span className="leading-relaxed break-words">{imageImportError || copyError}</span>
            </div>
            <button
              type="button"
              aria-label="关闭提示"
              onClick={onDismissErrors}
              className="p-0.5 rounded hover:bg-red-100 dark:hover:bg-red-500/15 shrink-0"
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.75} />
            </button>
          </div>
        )}

        {isParsingDocs && (
          <div
            data-testid="chat-doc-parsing-status"
            role="status"
            className="px-3 py-2 rounded-lg border border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300 text-xs flex items-center gap-2"
          >
            <span className="inline-block w-3 h-3 rounded-full border-2 border-sky-500 border-t-transparent animate-spin shrink-0" />
            <span className="leading-relaxed">
              正在本机解析文档，完成后才会加入待发送附件；解析期间暂不可发送。
            </span>
          </div>
        )}

        {/* 右上方悬浮「隐藏雪花 × / 显示雪花」轻胶囊（开启雪花时每 30s 显示一次，持续 10s 后渐隐） */}
        {!hasWarningBanner && (
          <div className="ph-chat-snow-bar">
            <button
              type="button"
              data-testid="chat-snow-toggle"
              onClick={handleToggleSnow}
              onMouseEnter={() => setSnowTogglePinned(true)}
              onMouseLeave={() => setSnowTogglePinned(false)}
              onFocus={() => setSnowTogglePinned(true)}
              onBlur={() => setSnowTogglePinned(false)}
              tabIndex={snowToggleVisible ? 0 : -1}
              aria-hidden={!snowToggleVisible}
              className={`ph-chat-snow-pill${snowHidden ? ' is-muted' : ''}${
                !snowToggleVisible ? ' is-faded' : ''
              }`}
              aria-pressed={!snowHidden}
              title={snowHidden ? '开启雪花与冰霜特效' : '隐藏雪花与冰霜特效'}
            >
              {snowHidden ? (
                <>
                  <Snowflake size={12} strokeWidth={1.85} aria-hidden="true" />
                  <span>开启雪花</span>
                </>
              ) : (
                <>
                  <span>隐藏雪花</span>
                  <X size={11} strokeWidth={2} aria-hidden="true" />
                </>
              )}
            </button>
          </div>
        )}

        {/* 双层圆角壳体：外环浅灰白柔光 + 内层纯白冰霜输入盒 */}
        <div className={`ph-chat-entry-shell${snowVisible ? ' has-snow' : ''}`}>
          <div className="ph-chat-entry">
            {snowVisible && <ChatComposerSnow playing />}

            <div className="ph-chat-entry-inner">
              {/* 待发送附件预览区（文档 + 图片紧凑卡片） */}
              {(pendingDocs.length > 0 || pendingImages.length > 0) && (
                <div className="ph-chat-attachments">
                  {pendingDocs.length > 0 && (
                    <div
                      data-testid="chat-pending-docs"
                      className="flex flex-wrap gap-2"
                    >
                      {pendingDocs.map((doc) => (
                        <div
                          key={doc.id}
                          data-testid={`chat-pending-doc-${doc.id}`}
                          className="ph-chat-attachment-chip"
                        >
                          <FileText className="w-3.5 h-3.5 text-primary shrink-0 mt-0.5" strokeWidth={1.75} />
                          <div className="min-w-0 text-[11px] leading-tight">
                            <div className="font-medium text-foreground truncate max-w-[180px]" title={doc.name}>
                              {doc.name}
                            </div>
                            <div className="text-muted-foreground font-mono text-[10px]">
                              {doc.parseSummary
                                ? `${doc.parseSummary} · ${doc.charCount} 字`
                                : `${doc.charCount} 字 · ${Math.max(1, Math.round(doc.sizeBytes / 1024))} KB`}
                            </div>
                            {doc.rangeNote && (
                              <div
                                data-testid={`chat-doc-range-${doc.id}`}
                                className="mt-0.5 text-amber-700 dark:text-amber-400 text-[10px] leading-tight"
                              >
                                部分提取：{doc.rangeNote}
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            data-testid={`chat-remove-doc-${doc.id}`}
                            aria-label={`移除文档附件 ${doc.name}`}
                            onClick={() => onRemovePendingDoc(doc.id)}
                            className="ph-chat-attachment-remove"
                          >
                            <X className="w-2.5 h-2.5" strokeWidth={2.1} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {pendingImages.length > 0 && (
                    <div
                      data-testid="chat-pending-images"
                      className="flex flex-wrap gap-2"
                    >
                      {pendingImages.map((img) => (
                        <div
                          key={img.id}
                          className="ph-chat-image-thumb"
                          title={`${img.name} (${Math.max(1, Math.round(img.sizeBytes / 1024))} KB)`}
                        >
                          <img
                            src={img.dataUrl}
                            alt={img.name}
                            className="w-9 h-9 rounded-[7px] object-cover shrink-0 block"
                          />
                          <div className="min-w-0 pr-3 text-[11px] leading-tight">
                            <div className="font-medium text-foreground truncate max-w-[116px]">{img.name}</div>
                            <div className="text-muted-foreground font-mono text-[10px]">
                              {Math.max(1, Math.round(img.sizeBytes / 1024))} KB
                            </div>
                          </div>
                          <button
                            type="button"
                            data-testid={`chat-remove-image-${img.id}`}
                            aria-label={`移除图片 ${img.name}`}
                            onClick={() => onRemovePendingImage(img.id)}
                            className="ph-chat-attachment-remove is-corner"
                          >
                            <X className="w-2.5 h-2.5" strokeWidth={2.2} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* <input type="text"> 保持首个 <input> DOM 顺序 */}
              <input
                ref={inputRef}
                type="text"
                aria-label="输入消息"
                data-testid="chat-input"
                value={draft}
                onChange={(e) => onChangeDraft(e.target.value)}
                onPaste={onInputPaste}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    onSend();
                  }
                }}
                placeholder="给助手发送消息"
                className="ph-chat-input"
              />

              {/* Unified Bottom Toolbar inside the Input Box */}
              <div className="ph-chat-tools">
                <div className="ph-chat-insert">
                  <button
                    type="button"
                    data-testid="chat-doc-upload-btn"
                    disabled={isStreaming || isParsingDocs}
                    onClick={() => docInputRef.current?.click()}
                    title={`导入本地文档 (.docx / .txt / .md，最多 ${MAX_CHAT_TEXT_ATTACHMENTS} 份)`}
                    aria-label="导入文档"
                    className="ph-chat-icon"
                  >
                    <FileText size={15} strokeWidth={1.75} />
                  </button>

                  <button
                    type="button"
                    data-testid="chat-image-upload-btn"
                    disabled={isStreaming || isPreparingImages}
                    onClick={() => imageInputRef.current?.click()}
                    title={`导入图片 (支持点击选择、拖拽或 Ctrl+V 粘贴，最多 ${MAX_CHAT_IMAGE_ATTACHMENTS} 张)`}
                    aria-label="导入图片"
                    className="ph-chat-icon"
                  >
                    <ImagePlus size={15.5} strokeWidth={1.75} />
                  </button>

                  <ChatModelSelector
                    menuRef={modelMenuRef}
                    isStreaming={isStreaming}
                    menuOpen={modelMenuOpen}
                    activeModelId={activeModelId}
                    activeModelName={activeModelName}
                    activeProvider={activeProvider}
                    activeBaseUrl={activeBaseUrl}
                    availableModels={availableModels}
                    hasEndpointKey={hasEndpointKey}
                    onToggleMenu={onToggleModelMenu}
                    onSelectModel={onSelectModel}
                    onOpenSettings={onOpenSettings}
                  />
                </div>

                <div className="ph-chat-actions">
                  <details
                    ref={localQueriesRef}
                    className="ph-chat-local"
                    onKeyDown={(event) => {
                      if (event.key === 'Escape' && event.currentTarget.open) {
                        event.currentTarget.open = false;
                        event.currentTarget.querySelector('summary')?.focus();
                      }
                    }}
                  >
                    <summary
                      className="ph-chat-icon ph-chat-local-toggle"
                      aria-label="本地查询"
                      title="本地查询，无需配置模型"
                    >
                      <Database size={14} strokeWidth={1.75} />
                      <span>本地查询</span>
                    </summary>
                    <div className="ph-chat-local-options">
                      {localQueries.map(({ label, query }) => (
                        <button
                          key={label}
                          type="button"
                          disabled={isStreaming}
                          onClick={() => {
                            if (localQueriesRef.current) localQueriesRef.current.open = false;
                            onAskLocal(query);
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </details>

                  {isStreaming ? (
                    <button
                      type="button"
                      data-testid="chat-stop-btn"
                      onClick={onStop}
                      className="ph-chat-send is-active"
                      aria-label="停止生成"
                      title="停止生成"
                    >
                      <Square className="w-3 h-3 fill-current" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid="chat-send-btn"
                      onClick={onSend}
                      disabled={!canSend}
                      className={`ph-chat-send${canSend ? ' is-active' : ''}`}
                      aria-label="发送消息"
                      title="发送消息"
                    >
                      <ArrowUp size={16} strokeWidth={2.25} />
                    </button>
                  )}
                </div>
              </div>

              <input
                ref={imageInputRef}
                type="file"
                accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                multiple
                data-testid="chat-image-file-input"
                onChange={onImageFileSelect}
                className="hidden"
              />

              <input
                ref={docInputRef}
                type="file"
                accept=".docx,.txt,.md,.markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
                multiple
                data-testid="chat-doc-file-input"
                onChange={onDocFileSelect}
                className="hidden"
              />
            </div>
          </div>
        </div>

        {!hasApiKey && (
          <button type="button" onClick={onOpenSettings} className="ph-chat-key-link">
            配置模型密钥
          </button>
        )}
      </div>
    </div>
  );
};
