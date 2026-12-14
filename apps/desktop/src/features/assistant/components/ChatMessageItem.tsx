/** 渲染会话消息正文、附件和单条消息操作。 */

import React from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Settings,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { ChatUiMessage, OfficePreviewState } from '../chatSessionStore';
import { ComputerUseChatCard } from '@/features/computerUse/components/ComputerUseChatCard';
import { InAppComputerUseCard } from '@/features/computerUse/components/InAppComputerUseCard';
import { OfficeToolTraceBar } from './OfficeToolTraceBar';
import { OfficeActionPreviewCard } from './OfficeActionPreviewCard';

/** 从既有消息 ID（msg-<timestamp>-...）安全提取相对时间标签 */
function formatMessageRelativeTime(msgId: string): string | null {
  const match = /^msg-(\d{12,15})(?:-|$)/.exec(msgId);
  if (!match) return null;
  const ts = Number(match[1]);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m 前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h 前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay}d 前`;
  const diffMonth = Math.floor(diffDay / 30);
  return `${diffMonth}mo 前`;
}

/** 轻量行内 Markdown：只处理 **粗体** 与 `代码`，保留换行与其余原文 */
export function renderChatRichText(content: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const pattern = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(content)) !== null) {
    if (match.index > cursor) parts.push(content.slice(cursor, match.index));
    const token = match[0];
    if (token.startsWith('**')) {
      parts.push(
        <strong key={'b' + key++} className="font-semibold text-foreground">
          {token.slice(2, -2)}
        </strong>
      );
    } else {
      parts.push(
        <code
          key={'c' + key++}
          className="ph-chat-inline-code"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    cursor = match.index + token.length;
  }
  if (cursor < content.length) parts.push(content.slice(cursor));
  return parts;
}

interface ChatMessageItemProps {
  msg: ChatUiMessage;
  isReasoningExpanded: boolean;
  isCopied: boolean;
  processingCallId: string | null;
  processingOfficePlanId: string | null;
  showApprovalPanel: boolean;
  onToggleReasoning: (msgId: string) => void;
  onNavigateSettings: () => void;
  onNavigateTasks: () => void;
  onNavigateSchedule?: () => void;
  onOpenModelSelector: () => void;
  onUpdateToolParams: (msgId: string, params: Record<string, any>) => void;
  onApproveTool: (msgId: string) => void;
  onRejectTool: (msgId: string) => void;
  onStopComputerUse: (callId: string) => void;
  onOpenApprovalDrawer: () => void;
  onCopyMessage: (msgId: string, content: string) => void;
  onUpdateOfficePreview: (
    msgId: string,
    updater: (prev: OfficePreviewState) => OfficePreviewState
  ) => void;
  onConfirmOfficePreview: (msgId: string) => void;
  onRejectOfficePreview: (msgId: string) => void;
  onRetryOfficeBriefExport: (msgId: string) => void;
  onUndoOfficePreview?: (msgId: string) => void;
}

/**
 * AI 助手单条消息（对齐极简对话流：右对齐柔和用户气泡 + 纯净无框 AI 回复与轻量底部操作栏）
 */
export const ChatMessageItem: React.FC<ChatMessageItemProps> = React.memo(
  ({
    msg,
    isReasoningExpanded,
    isCopied,
    processingCallId,
    processingOfficePlanId,
    showApprovalPanel,
    onToggleReasoning,
    onNavigateSettings,
    onNavigateTasks,
    onNavigateSchedule,
    onOpenModelSelector,
    onUpdateToolParams,
    onApproveTool,
    onRejectTool,
    onStopComputerUse,
    onOpenApprovalDrawer,
    onCopyMessage,
    onUpdateOfficePreview,
    onConfirmOfficePreview,
    onRejectOfficePreview,
    onRetryOfficeBriefExport,
    onUndoOfficePreview,
  }) => {
    const isUser = msg.role === 'user';
    const relativeTime = !isUser ? formatMessageRelativeTime(msg.id) : null;

    return (
      <div
        data-chat-bubble
        className={`ph-chat-msg-row flex flex-col min-w-0 ${isUser ? 'items-end' : 'items-start'}`}
      >
        <div
          className={
            isUser
              ? 'ph-chat-user-message min-w-0'
              : 'ph-chat-assistant-message w-full min-w-0'
          }
        >
          {/* 思考过程极简行内折叠条 */}
          {msg.reasoningContent && (
            <div className="ph-chat-reasoning">
              <button
                type="button"
                onClick={() => onToggleReasoning(msg.id)}
                className="ph-chat-reasoning-toggle"
              >
                <span>思考过程</span>
                {isReasoningExpanded ? (
                  <ChevronDown size={13} strokeWidth={1.85} />
                ) : (
                  <ChevronRight size={13} strokeWidth={1.85} />
                )}
              </button>
              {isReasoningExpanded && (
                <div className="ph-chat-reasoning-body">
                  {msg.reasoningContent}
                </div>
              )}
            </div>
          )}

          {/* 用户上传的文档附件标签（仅元数据，正文存本机附件库） */}
          {msg.textAttachments && msg.textAttachments.length > 0 && (
            <div
              data-testid={`chat-msg-docs-${msg.id}`}
              className="mb-2 flex flex-wrap gap-1.5"
            >
              {msg.textAttachments.map((doc) => (
                <div
                  key={doc.id}
                  data-testid={`chat-msg-doc-${doc.id}`}
                  title={doc.rangeNote ? `读取范围：${doc.rangeNote}` : doc.name}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border border-border/80 bg-background/90 text-foreground"
                >
                  <FileText className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
                  <span className="truncate max-w-[200px]">{doc.name}</span>
                  <span className="opacity-70 font-mono text-[10px]">{doc.charCount} 字</span>
                  {doc.rangeNote && (
                    <span className="opacity-75 text-[10px]">· 部分提取</span>
                  )}
                </div>
              ))}
            </div>
          )}

          {msg.attachmentNotice && (
            <div
              data-testid={`chat-msg-doc-notice-${msg.id}`}
              className="mb-2 px-2.5 py-1.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300 text-[11px] leading-relaxed"
            >
              {msg.attachmentNotice}
            </div>
          )}

          {/* 附带图片缩略图 */}
          {msg.attachments && msg.attachments.length > 0 && (
            <div
              data-testid={`chat-msg-images-${msg.id}`}
              className="mb-2 flex flex-wrap gap-2"
            >
              {msg.attachments.map((att) => (
                <div
                  key={att.id}
                  className="max-w-full rounded-[10px] overflow-hidden border border-border/70 bg-background"
                >
                  <img
                    src={att.dataUrl}
                    alt={att.name}
                    className="max-h-44 max-w-full sm:max-w-[240px] object-contain block"
                  />
                </div>
              ))}
            </div>
          )}

          {/* 工具读取与数据来源溯源栏 */}
          {!isUser && msg.toolTraces && msg.toolTraces.length > 0 && (
            <OfficeToolTraceBar traces={msg.toolTraces} />
          )}

          {/* 消息正文与流式光标 */}
          {(msg.content || msg.isStreaming) && (
            <div
              data-testid="chat-message-text"
              className="whitespace-pre-wrap [overflow-wrap:anywhere]"
            >
              {isUser ? msg.content : renderChatRichText(msg.content)}
              {msg.isStreaming && (
                <span className="inline-block w-1.5 h-4 bg-primary ml-1 animate-pulse align-middle rounded-sm" />
              )}
            </div>
          )}

          {/* 错误提示横幅 */}
          {msg.error && (
            <div className="mt-3 p-3 rounded-xl border border-red-200 bg-red-50 text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400 space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold text-xs">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
                <span>
                  {msg.errorCode === 'UNSUPPORTED_TOOLS'
                    ? '模型缺少工具调用能力'
                    : '调用异常提示'}
                </span>
              </div>
              <p className="text-xs leading-normal">{msg.error}</p>
              <div className="flex flex-wrap items-center gap-3 pt-0.5">
                {msg.errorCode === 'UNSUPPORTED_TOOLS' && (
                  <button
                    type="button"
                    data-testid="chat-msg-switch-compatible-btn"
                    onClick={onOpenModelSelector}
                    className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1 rounded bg-red-600 text-white hover:bg-red-700 transition"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>选择支持工具调用的兼容模型</span>
                  </button>
                )}
                {msg.error.includes('设置') && (
                  <button
                    type="button"
                    onClick={onNavigateSettings}
                    className="flex items-center gap-1 text-xs font-medium underline hover:opacity-80"
                  >
                    <Settings className="w-3 h-3" strokeWidth={1.75} />
                    <span>前往「系统设置」配置 API 密钥</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 办公助手可编辑写入预览与分步重试卡片 */}
          {!isUser && msg.officePreview && (
            <OfficeActionPreviewCard
              msgId={msg.id}
              preview={msg.officePreview}
              isProcessing={processingOfficePlanId === msg.officePreview.planId}
              onUpdatePreview={onUpdateOfficePreview}
              onConfirm={onConfirmOfficePreview}
              onReject={onRejectOfficePreview}
              onRetryBriefExport={onRetryOfficeBriefExport}
              onUndoScheduleReplace={onUndoOfficePreview}
              onNavigateTasks={onNavigateTasks}
              onNavigateSchedule={onNavigateSchedule}
            />
          )}

          {/* 兼容既有轻量内联工具调用摘要 */}
          {msg.toolCall &&
            (msg.toolCall.name === 'computer_use.notepad' ? (
              <div className="mt-3">
                <ComputerUseChatCard
                  toolCall={msg.toolCall}
                  onUpdateParams={(params) => onUpdateToolParams(msg.id, params)}
                  onApprove={() => onApproveTool(msg.id)}
                  onReject={() => onRejectTool(msg.id)}
                  onStop={() => onStopComputerUse(msg.toolCall!.id)}
                  isProcessing={processingCallId === msg.toolCall.id}
                />
              </div>
            ) : msg.toolCall.name === 'computer_use.in_app' ? (
              <div className="mt-3">
                <InAppComputerUseCard
                  toolCall={msg.toolCall}
                  onApprove={() => onApproveTool(msg.id)}
                  onReject={() => onRejectTool(msg.id)}
                  onStop={() => onStopComputerUse(msg.toolCall!.id)}
                  isProcessing={processingCallId === msg.toolCall.id}
                />
              </div>
            ) : (
              <div className="mt-3 p-3 rounded-xl bg-surface-subtle/80 border border-border space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-semibold text-foreground">
                    {msg.toolCall.name === 'tasks.create'
                      ? `工具申请：新建待办 · ${msg.toolCall.params.title || ''}`
                      : msg.toolCall.name === 'tasks.update'
                      ? `工具申请：更新待办 · ${
                          msg.toolCall.originalSnapshot?.title || msg.toolCall.params.taskId
                        }`
                      : msg.toolCall.name === 'schedule.reschedule'
                      ? `工具申请：调课 · ${msg.toolCall.params.courseName || ''}`
                      : msg.toolCall.name === 'schedule.replicate_week'
                      ? `工具申请：排课沿用 · 第 ${msg.toolCall.params.sourceWeek} 周 → 第 ${msg.toolCall.params.targetWeek} 周`
                      : `工具申请：${msg.toolCall.name}`}
                  </span>
                  <span
                    className={
                      msg.toolCall.status === 'executed'
                        ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                        : msg.toolCall.status === 'rejected'
                        ? 'text-red-600 dark:text-red-400 font-medium'
                        : msg.toolCall.status === 'failed'
                        ? 'text-red-600 dark:text-red-400 font-medium'
                        : 'text-amber-700 dark:text-amber-400 font-medium'
                    }
                  >
                    {msg.toolCall.status === 'executed'
                      ? '✓ 已执行并持久化'
                      : msg.toolCall.status === 'rejected'
                      ? '✕ 已拒绝'
                      : msg.toolCall.status === 'failed'
                      ? '⚠ 写入失败'
                      : '待确认'}
                  </span>
                </div>

                {msg.toolCall.name === 'schedule.reschedule' && (
                  <div className="text-[11px] text-muted-foreground space-y-0.5">
                    <div>
                      {msg.toolCall.params.origDate} {msg.toolCall.params.origStartTime}–
                      {msg.toolCall.params.origEndTime} → {msg.toolCall.params.newDate}{' '}
                      {msg.toolCall.params.newStartTime}–{msg.toolCall.params.newEndTime}
                    </div>
                    <div>生效范围：{msg.toolCall.params.scopeLabel}</div>
                    <div>冲突检查：{msg.toolCall.params.conflictSummary}</div>
                  </div>
                )}

                {msg.toolCall.name === 'schedule.replicate_week' && (
                  <div className="text-[11px] text-muted-foreground space-y-0.5">
                    <div>
                      基准源周：第 {msg.toolCall.params.sourceWeek} 周（共{' '}
                      {msg.toolCall.params.sourceCourses?.length || 0} 节）→ 目标周：第{' '}
                      {msg.toolCall.params.targetWeek} 周
                    </div>
                    <div>调整差异：{msg.toolCall.params.diffSummary}</div>
                    <div>冲突检查：{msg.toolCall.params.conflictSummary}</div>
                  </div>
                )}

                {msg.toolCall.result && (
                  <p className="text-emerald-700 dark:text-emerald-400 font-mono text-[11px]">
                    {msg.toolCall.result}
                  </p>
                )}
                {msg.toolCall.error && (
                  <p className="text-red-600 dark:text-red-400 font-mono text-[11px]">
                    {msg.toolCall.error}
                  </p>
                )}

                {(msg.toolCall.status === 'pending_approval' || msg.toolCall.status === 'failed') &&
                  !showApprovalPanel && (
                    <button
                      type="button"
                      onClick={onOpenApprovalDrawer}
                      className="h-7 px-2.5 rounded-md border border-border bg-background hover:bg-accent text-[11px] font-medium text-primary inline-flex items-center gap-1 transition"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.75} />
                      <span>打开审批面板</span>
                    </button>
                  )}
              </div>
            ))}
        </div>

        {/* 轻量底部操作栏（复制图标 + 相对时间） */}
        {!msg.isStreaming && msg.content.trim().length > 0 && (
          <div className={`ph-chat-msg-footer${isUser ? ' is-user' : ''}`}>
            <button
              type="button"
              data-testid={`chat-copy-msg-${msg.id}`}
              aria-label="复制消息内容"
              title={isCopied ? '已复制' : '复制'}
              onClick={() => onCopyMessage(msg.id, msg.content)}
              className="ph-chat-msg-action"
            >
              {isCopied ? (
                <>
                  <Check size={13.5} className="text-emerald-600 dark:text-emerald-400" strokeWidth={2} />
                  <span className="text-emerald-700 dark:text-emerald-400 text-[11.5px]">已复制</span>
                </>
              ) : (
                <Copy size={13.5} strokeWidth={1.75} />
              )}
            </button>
            {relativeTime && <span className="ph-chat-msg-time">{relativeTime}</span>}
          </div>
        )}
      </div>
    );
  }
);

ChatMessageItem.displayName = 'ChatMessageItem';
