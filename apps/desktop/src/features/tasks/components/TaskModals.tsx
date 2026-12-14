/** 承载待办的录入编辑和需要用户确认的操作弹窗。 */

import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { Task } from '@personal-hub/contracts';
import { APPLE_MOTION, gsap, shouldSkipMotion } from '@/design-system';

interface TaskModalsProps {
  detailTask: Task | null;
  detailEditingDueDate: string;
  detailNotice: string;
  onCloseDetail: () => void;
  onToggleDetailStatus: () => void;
  onChangeDetailDueDate: (val: string) => void;
  onSaveDetailDueDate: () => void;
  confirmDeleteGuestDraftIds: string[] | null;
  isDeletingGuestDrafts: boolean;
  cancelDeleteGuestBtnRef: React.RefObject<HTMLButtonElement>;
  onCancelDeleteGuest: () => void;
  onConfirmDeleteGuest: (ids: string[]) => void;
}

export const TaskModals: React.FC<TaskModalsProps> = ({
  detailTask,
  detailEditingDueDate,
  detailNotice,
  onCloseDetail,
  onToggleDetailStatus,
  onChangeDetailDueDate,
  onSaveDetailDueDate,
  confirmDeleteGuestDraftIds,
  isDeletingGuestDrafts,
  cancelDeleteGuestBtnRef,
  onCancelDeleteGuest,
  onConfirmDeleteGuest,
}) => {
  const detailRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!detailTask || !detailRef.current || shouldSkipMotion()) return;
    gsap.fromTo(
      detailRef.current,
      { opacity: 0, scale: 0.95, y: 8 },
      { opacity: 1, scale: 1, y: 0, duration: 0.24, ease: APPLE_MOTION.easePill }
    );
  }, [detailTask]);

  useEffect(() => {
    if (!confirmDeleteGuestDraftIds || !confirmRef.current || shouldSkipMotion()) return;
    gsap.fromTo(
      confirmRef.current,
      { opacity: 0, scale: 0.95, y: 8 },
      { opacity: 1, scale: 1, y: 0, duration: 0.24, ease: APPLE_MOTION.easePill }
    );
  }, [confirmDeleteGuestDraftIds]);

  return (
    <>
      {detailTask && (
        <div
          data-testid="task-detail-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-sm p-4"
        >
          <div
            ref={detailRef}
            className="apple-vibrancy-popover w-full max-w-md rounded-[20px] p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-border/60 pb-3">
              <h3 className="text-[15px] font-semibold text-foreground">待办详情</h3>
              <button
                type="button"
                data-testid="task-detail-close-btn"
                onClick={onCloseDetail}
                className="apple-pressable p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3.5 text-xs">
              <div>
                <span className="text-muted-foreground block mb-1">待办标题</span>
                <p data-testid="task-detail-title" className="font-semibold text-foreground text-[14.5px]">
                  {detailTask.title}
                </p>
              </div>

              <div className="flex items-center justify-between py-1">
                <span className="text-muted-foreground">当前状态</span>
                <div className="flex items-center gap-2">
                  <span
                    data-testid="task-detail-status"
                    className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium ${
                      detailTask.status === 'done'
                        ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                        : 'bg-amber-500/12 text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {detailTask.status === 'done' ? '已完成' : '未完成'}
                  </span>
                  <button
                    type="button"
                    data-testid="task-detail-toggle-btn"
                    onClick={onToggleDetailStatus}
                    className="apple-pressable px-2.5 py-1 rounded-[8px] border border-border text-[11px] hover:bg-surface-subtle"
                  >
                    {detailTask.status === 'done' ? '标记为未完成' : '标记为已完成'}
                  </button>
                </div>
              </div>

              <div className="space-y-2 pt-2.5 border-t border-border/60">
                <span className="text-muted-foreground block font-medium">调整截止日期</span>
                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    data-testid="task-detail-duedate-input"
                    value={detailEditingDueDate}
                    onChange={(e) => onChangeDetailDueDate(e.target.value)}
                    className="flex-1 px-3 py-1.5 rounded-[10px] border border-border bg-background text-xs font-mono"
                  />
                  <button
                    type="button"
                    data-testid="task-detail-save-btn"
                    onClick={onSaveDetailDueDate}
                    className="apple-pressable px-3.5 py-1.5 rounded-[10px] bg-primary text-primary-foreground font-semibold text-xs shadow-sm transition"
                  >
                    保存调整
                  </button>
                </div>
              </div>

              {detailNotice && (
                <p className="text-[11.5px] text-emerald-600 dark:text-emerald-400 font-medium pt-1">
                  {detailNotice}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {confirmDeleteGuestDraftIds !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="tasks-delete-guest-confirm-title"
          data-testid="tasks-delete-guest-confirm-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-sm p-4"
        >
          <div
            ref={confirmRef}
            className="apple-vibrancy-popover w-full max-w-md rounded-[20px] overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-border/60">
              <h3
                id="tasks-delete-guest-confirm-title"
                className="text-[15px] font-semibold text-foreground"
              >
                删除本机访客草稿
              </h3>
              <button
                type="button"
                disabled={isDeletingGuestDrafts}
                onClick={onCancelDeleteGuest}
                className="p-1.5 rounded-full text-muted-foreground hover:text-foreground transition disabled:opacity-50"
                aria-label="关闭确认框"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p
                data-testid="tasks-delete-guest-confirm-message"
                className="text-[13px] text-foreground leading-relaxed"
              >
                永久删除这 {confirmDeleteGuestDraftIds.length} 条本机访客待办草稿？当前账号的待办和云端数据不会受影响。
              </p>
              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  ref={cancelDeleteGuestBtnRef}
                  type="button"
                  data-testid="tasks-delete-guest-cancel-btn"
                  disabled={isDeletingGuestDrafts}
                  onClick={onCancelDeleteGuest}
                  className="apple-pressable px-3.5 py-1.5 rounded-[10px] border border-border bg-card text-foreground text-xs font-medium hover:bg-surface-subtle transition disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  type="button"
                  data-testid="tasks-delete-guest-confirm-btn"
                  disabled={isDeletingGuestDrafts}
                  onClick={() => onConfirmDeleteGuest(confirmDeleteGuestDraftIds)}
                  className="apple-pressable px-3.5 py-1.5 rounded-[10px] bg-red-600 text-white text-xs font-semibold hover:bg-red-700 transition disabled:opacity-50"
                >
                  {isDeletingGuestDrafts ? '删除中...' : `删除 ${confirmDeleteGuestDraftIds.length} 条`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
