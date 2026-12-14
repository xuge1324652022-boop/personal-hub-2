/** 登录后提示处理访客草稿，并提供迁移、保留和删除操作。 */

import React from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import type { Task } from '@personal-hub/contracts';

interface TaskGuestDraftsBannerProps {
  userEmail: string;
  guestDrafts: Task[];
  isDeletingGuestDrafts: boolean;
  guestDraftDeleteError: string | null;
  guestDraftDeleteNotice: string | null;
  onMerge: () => void;
  onDismiss: () => void;
  onRequestDelete: () => void;
  onRetryDelete: () => void;
  onCloseNotice: () => void;
}

export const TaskGuestDraftsBanner: React.FC<TaskGuestDraftsBannerProps> = ({
  userEmail,
  guestDrafts,
  isDeletingGuestDrafts,
  guestDraftDeleteError,
  guestDraftDeleteNotice,
  onMerge,
  onDismiss,
  onRequestDelete,
  onRetryDelete,
  onCloseNotice,
}) => {
  return (
    <>
      {guestDrafts.length > 0 && (
        <div
          data-gsap-item
          data-testid="tasks-guest-drafts-banner"
          className="apple-bento-card p-4 sm:p-5 border-amber-500/30 bg-amber-500/[0.06] space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-foreground font-semibold text-xs">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>检测到你在访客（未登录）状态下创建了 {guestDrafts.length} 条待办草稿</span>
            </div>
            <span className="text-[11px] text-amber-700 dark:text-amber-400 font-mono">
              归属目标账号: {userEmail}
            </span>
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            离线或访客模式下的修改暂存在本机草稿中。请确认是否将这些草稿归属并提交至当前登录账号？
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              data-testid="tasks-merge-guest-drafts-btn"
              disabled={isDeletingGuestDrafts}
              onClick={onMerge}
              className="apple-pressable px-3.5 py-1.5 rounded-[10px] bg-primary text-primary-foreground text-xs font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
              确认合并并提交到当前账号 ({guestDrafts.length} 条)
            </button>
            <button
              type="button"
              data-testid="tasks-dismiss-guest-drafts-btn"
              disabled={isDeletingGuestDrafts}
              onClick={onDismiss}
              className="apple-pressable px-3 py-1.5 rounded-[10px] border border-border bg-card text-muted-foreground hover:text-foreground text-xs transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
              暂不合并（保留在访客空间）
            </button>
            <button
              type="button"
              data-testid="tasks-delete-guest-drafts-btn"
              disabled={isDeletingGuestDrafts}
              onClick={onRequestDelete}
              className="apple-pressable px-2.5 py-1.5 rounded-[10px] text-xs text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
              删除访客草稿（{guestDrafts.length} 条）
            </button>
          </div>
          {guestDraftDeleteError && (
            <div
              role="alert"
              data-testid="tasks-delete-guest-error"
              className="mt-2 p-2.5 rounded-[12px] border border-red-500/25 bg-red-500/10 flex items-center justify-between gap-2 text-xs text-red-700 dark:text-red-400"
            >
              <div className="flex items-center gap-2">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>删除访客草稿失败：{guestDraftDeleteError}（原访客草稿已保留）</span>
              </div>
              <button
                type="button"
                data-testid="tasks-retry-delete-guest-drafts-btn"
                disabled={isDeletingGuestDrafts}
                onClick={onRetryDelete}
                className="apple-pressable px-2.5 py-1 rounded-[8px] bg-red-600 text-white text-[11px] hover:bg-red-700 transition shrink-0 disabled:opacity-50"
              >
                重试删除
              </button>
            </div>
          )}
        </div>
      )}

      {guestDraftDeleteNotice && (
        <div
          role="status"
          data-testid="tasks-delete-guest-notice"
          className="p-3 rounded-[14px] border border-emerald-500/25 bg-emerald-500/10 flex items-center justify-between text-xs text-emerald-700 dark:text-emerald-400"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{guestDraftDeleteNotice}</span>
          </div>
          <button
            type="button"
            onClick={onCloseNotice}
            className="p-1 rounded hover:bg-emerald-500/10 transition"
            aria-label="关闭提示"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </>
  );
};
