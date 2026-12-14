/** 按供应商组织可选模型，并更新当前会话的模型选择。 */

import React from 'react';
import { Check, ChevronDown, Settings } from 'lucide-react';
import {
  doesModelSupportImages,
  doesModelSupportTools,
  getEndpointDisplayHost,
  getProviderLabel,
  type AiProvider,
  type ConfiguredChatModel,
} from '../aiConfigStore';
import { ChatModelLogo, getChatModelBrand } from './ChatModelLogo';

interface ChatModelSelectorProps {
  menuRef: React.RefObject<HTMLDivElement>;
  isStreaming: boolean;
  menuOpen: boolean;
  activeModelId: string;
  activeModelName: string;
  activeProvider: AiProvider;
  activeBaseUrl: string;
  availableModels: ConfiguredChatModel[];
  hasEndpointKey: (provider: AiProvider, baseUrl: string) => boolean;
  onToggleMenu: () => void;
  onSelectModel: (entry: ConfiguredChatModel) => void;
  onOpenSettings: () => void;
}

/**
 * AI 助手模型切换下拉菜单
 */
export const ChatModelSelector: React.FC<ChatModelSelectorProps> = ({
  menuRef,
  isStreaming,
  menuOpen,
  activeModelId,
  activeModelName,
  activeProvider,
  activeBaseUrl,
  availableModels,
  hasEndpointKey,
  onToggleMenu,
  onSelectModel,
  onOpenSettings,
}) => {
  const activeBrand = getChatModelBrand({ provider: activeProvider, baseUrl: activeBaseUrl, model: activeModelName });
  const activeProviderLabel = activeBrand?.label ?? getProviderLabel(activeProvider);
  const showProviderSuffix =
    Boolean(activeProviderLabel) &&
    !activeModelName.toLowerCase().includes(activeProviderLabel.toLowerCase());

  return (
    <div ref={menuRef} className="ph-chat-model">
      <button
        type="button"
        data-testid="chat-model-selector-btn"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        disabled={isStreaming}
        onClick={onToggleMenu}
        title={
          isStreaming
            ? 'AI 正在回复中，暂时无法切换模型'
            : `切换对话模型（当前：${activeModelName} · ${activeProviderLabel}）`
        }
        className="ph-chat-model-trigger"
      >
        <ChatModelLogo brand={activeBrand} />
        <span className="truncate ph-chat-model-name">{activeModelName}</span>
        {showProviderSuffix && (
          <span className="ph-chat-model-sub hidden sm:inline truncate">{activeProviderLabel}</span>
        )}
        <ChevronDown
          className={`w-3.5 h-3.5 text-muted-foreground shrink-0 transition-transform ${
            menuOpen ? 'rotate-180' : ''
          }`}
          strokeWidth={1.75}
        />
      </button>

      {menuOpen && !isStreaming && (
        <div
          data-testid="chat-model-menu"
          role="menu"
          aria-label="选择对话模型"
          className="ph-chat-model-menu apple-context-menu-in"
        >
          <div className="flex items-center justify-between px-2.5 py-2 text-xs font-medium text-muted-foreground">
            <span>对话模型</span>
            <span className="tabular-nums">{availableModels.length}</span>
          </div>

          <div className="max-h-64 overflow-y-auto px-1.5 space-y-0.5">
            {availableModels.map((entry) => {
              const isSelected = entry.id === activeModelId;
              const brand = getChatModelBrand(entry);
              const providerLabel = brand?.label ?? getProviderLabel(entry.provider);
              const visionSupported = doesModelSupportImages(entry);
              const toolsSupported = doesModelSupportTools(entry);
              const hasKey = hasEndpointKey(entry.provider, entry.baseUrl);

              return (
                <button
                  key={entry.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  data-testid={`chat-model-option-${entry.provider}-${entry.model}`}
                  data-model-id={entry.id}
                  data-model-name={entry.model}
                  onClick={() => onSelectModel(entry)}
                  className={`w-full px-2.5 py-2 rounded-lg text-left flex items-center gap-2.5 transition-colors ${
                    isSelected
                      ? 'bg-accent text-foreground'
                      : 'hover:bg-surface-subtle text-foreground'
                  }`}
                >
                  <ChatModelLogo brand={brand} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <span className="truncate text-[13px] font-medium leading-5 text-foreground">
                        {entry.model}
                      </span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {providerLabel}
                      </span>
                    </div>
                    <div className="text-[10px] text-muted-foreground flex items-center gap-1.5 mt-0.5 truncate">
                      <span className="truncate">
                        {getEndpointDisplayHost(entry.baseUrl)}
                      </span>
                      <span>·</span>
                      <span className="shrink-0">{toolsSupported ? '支持工具' : '无工具'}</span>
                      <span>·</span>
                      <span className="shrink-0">{visionSupported ? '支持图片' : '仅文本'}</span>
                      <span>·</span>
                      <span className="shrink-0">{hasKey ? '已配凭据' : '未配 Key'}</span>
                    </div>
                  </div>
                  <span className="grid size-4 shrink-0 place-items-center">
                    {isSelected && <Check className="size-3.5 text-primary" strokeWidth={2} />}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-1 pt-1 px-1.5 border-t border-border/60">
            <button
              type="button"
              data-testid="chat-model-manage-btn"
              onClick={onOpenSettings}
              className="w-full px-2.5 py-1.5 rounded-lg text-left text-[11px] font-medium text-primary hover:bg-surface-subtle flex items-center gap-1.5 transition"
            >
              <Settings className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
              <span>管理模型</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
