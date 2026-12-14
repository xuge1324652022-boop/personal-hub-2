/** 展示办公动作预览、执行反馈、撤销和导出重试入口。 */

import React, { useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  ExternalLink,
  FileText,
  FolderOpen,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { TaskPriority } from '@personal-hub/contracts';
import { DAY_OF_WEEK_LABELS } from '@/features/schedule/scheduleToolsService';
import type {
  MinutesActionItemDraft,
  OfficePreviewState,
} from '../office/officeTypes';
import { openOfficeBriefMarkdown } from '../office/briefFileService';

interface OfficeActionPreviewCardProps {
  msgId: string;
  preview: OfficePreviewState;
  isProcessing: boolean;
  onUpdatePreview: (
    msgId: string,
    updater: (prev: OfficePreviewState) => OfficePreviewState
  ) => void;
  onConfirm: (msgId: string) => void;
  onReject: (msgId: string) => void;
  onRetryBriefExport: (msgId: string) => void;
  onUndoScheduleReplace?: (msgId: string) => void;
  onNavigateTasks: () => void;
  onNavigateSchedule?: () => void;
}

const PRIORITY_OPTIONS: Array<{ value: TaskPriority; label: string }> = [
  { value: 'urgent', label: '紧急' },
  { value: 'high', label: '高' },
  { value: 'medium', label: '中' },
  { value: 'low', label: '低' },
];

export const OfficeActionPreviewCard: React.FC<OfficeActionPreviewCardProps> = ({
  msgId,
  preview,
  isProcessing,
  onUpdatePreview,
  onConfirm,
  onReject,
  onRetryBriefExport,
  onUndoScheduleReplace,
  onNavigateTasks,
  onNavigateSchedule,
}) => {
  const [openStatusNote, setOpenStatusNote] = useState<string | null>(null);
  const [openErrorNote, setOpenErrorNote] = useState<string | null>(null);

  const isScheduleReplace =
    preview.kind === 'schedule_replace_plan' && Boolean(preview.scheduleReplacePlan);
  const schedulePlan = preview.scheduleReplacePlan;
  const hasSelectedUndatedCourse = schedulePlan?.courses.some(course => course.selected && course.weeks.length === 0) ?? false;

  const isEditable =
    !isProcessing && (preview.status === 'pending_approval' || preview.status === 'failed');
  const selectedCount = isScheduleReplace
    ? (schedulePlan?.courses || []).filter((c) => c.selected).length
    : preview.items.filter((i) => i.selected).length;
  const totalSelectableCount = isScheduleReplace
    ? (schedulePlan?.courses || []).length
    : preview.items.length;
  const unconfirmedCount = preview.items.filter((i) => i.selected && i.needsConfirmation).length;

  const toggleScheduleCourseSelection = (courseDraftId: string, selected: boolean) => {
    onUpdatePreview(msgId, (prev) => {
      if (!prev.scheduleReplacePlan) return prev;
      return {
        ...prev,
        scheduleReplacePlan: {
          ...prev.scheduleReplacePlan,
          courses: prev.scheduleReplacePlan.courses.map((c) =>
            c.courseDraftId === courseDraftId ? { ...c, selected } : c
          ),
        },
      };
    });
  };

  const updateItemField = (
    itemId: string,
    patch: Partial<MinutesActionItemDraft>
  ) => {
    onUpdatePreview(msgId, (prev) => ({
      ...prev,
      items: prev.items.map((it) => (it.itemId === itemId ? { ...it, ...patch } : it)),
    }));
  };

  const handleOpenBrief = async () => {
    const filePath = preview.briefExportResult?.filePath;
    if (!filePath) return;
    setOpenStatusNote(null);
    setOpenErrorNote(null);
    try {
      const res = await openOfficeBriefMarkdown(filePath);
      const displayName = preview.briefExportResult?.fileName || res.filePath;
      setOpenStatusNote(
        `已打开本地简报：${displayName}（${Math.max(1, Math.round(res.bytes / 1024))} KB）`
      );
    } catch (err) {
      setOpenErrorNote(err instanceof Error ? err.message : String(err || '打开本地简报失败'));
    }
  };

  const statusBadge = (() => {
    switch (preview.status) {
      case 'executed':
        return (
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300">
            {isScheduleReplace ? '✓ 已替换整张课表' : '✓ 已全部完成'}
          </span>
        );
      case 'reverted':
        return (
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300">
            ↩ 已一键撤销恢复
          </span>
        );
      case 'partial_failed':
        return (
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
            ⚠ 待办已保存 · 简报待重试
          </span>
        );
      case 'executing':
        return (
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-primary/10 text-primary inline-flex items-center gap-1">
            <Loader2 className="w-3 h-3 animate-spin" />
            <span>正在执行…</span>
          </span>
        );
      case 'rejected':
        return (
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-600 dark:bg-slate-500/15 dark:text-slate-400">
            ✕ 已取消
          </span>
        );
      case 'invalidated':
        return (
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-200 text-slate-700 dark:bg-slate-600/30 dark:text-slate-300">
            已失效（账号已切换）
          </span>
        );
      case 'failed':
        return (
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300">
            ⚠ 需核对后重试
          </span>
        );
      case 'pending_approval':
      default:
        return (
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
            待确认预览
          </span>
        );
    }
  })();

  return (
    <div
      data-testid="office-action-preview-card"
      data-preview-kind={preview.kind}
      data-preview-status={preview.status}
      className="mt-3 rounded-xl border border-border bg-surface-subtle/60 p-3.5 space-y-3 text-xs shadow-sm"
    >
      {/* 卡片顶部标题与状态 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2.5">
        <div className="flex items-center gap-2 min-w-0">
          {isScheduleReplace ? (
            <Calendar className="w-4 h-4 text-primary shrink-0" strokeWidth={1.75} />
          ) : (
            <FileText className="w-4 h-4 text-primary shrink-0" strokeWidth={1.75} />
          )}
          <span className="font-semibold text-foreground text-[13px] truncate">
            {preview.kind === 'schedule_replace_plan'
              ? preview.briefTitle || '整张课表替换预览'
              : preview.kind === 'minutes_action_plan'
              ? `行动清单与简报预览 · ${preview.briefTitle}`
              : '待办创建预览'}
          </span>
        </div>
        {statusBadge}
      </div>

      {/* 条件写入核验依据 */}
      {preview.conditionBasis && (
        <div
          data-testid="office-condition-basis"
          className="px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50/80 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300 text-[11.5px] flex items-center gap-1.5"
        >
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
          <span>前置条件核验：{preview.conditionBasis}</span>
        </div>
      )}

      {/* 待确认字段汇总提醒 */}
      {isEditable && unconfirmedCount > 0 && (
        <div
          data-testid="office-needs-confirm-banner"
          className="px-2.5 py-1.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300 text-[11.5px] flex items-center gap-1.5"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
          <span>
            共有 <strong>{unconfirmedCount}</strong> 项包含缺失或歧义字段（已标为「待确认」），您可直接在下方编辑修正后再确认保存。
          </span>
        </div>
      )}

      {/* 整张课表替换差异预览面板 */}
      {isScheduleReplace && schedulePlan && (
        <div data-testid="office-schedule-diff-panel" className="space-y-2.5">
          {/* 差异统计胶囊 */}
          <div
            data-testid="office-schedule-diff-summary"
            className="flex flex-wrap items-center gap-2 text-[11px]"
          >
            <span className="text-muted-foreground">
              来源：{schedulePlan.sourceLabel}（原课表 {schedulePlan.existingCount} 门）
            </span>
            <span
              data-testid="office-schedule-diff-added-count"
              className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300 font-medium"
            >
              +新增 {schedulePlan.diff.added.length}
            </span>
            <span
              data-testid="office-schedule-diff-modified-count"
              className="px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300 font-medium"
            >
              ~变更 {schedulePlan.diff.modified.length}
            </span>
            <span
              data-testid="office-schedule-diff-removed-count"
              className="px-2 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300 font-medium"
            >
              -移除 {schedulePlan.diff.removed.length}
            </span>
            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 dark:bg-slate-600/30 dark:text-slate-300 font-medium">
              保留 {schedulePlan.diff.unchangedCount}
            </span>
          </div>

          {/* 警告说明 */}
          {schedulePlan.warnings.length > 0 && isEditable && (
            <div className="px-2.5 py-1.5 rounded-lg border border-amber-300 bg-amber-50/90 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300 text-[11px] space-y-0.5">
              {schedulePlan.warnings.map((w, idx) => (
                <div key={idx} className="flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {hasSelectedUndatedCourse && isEditable && (
            <p role="status" className="text-[11px] text-amber-700 dark:text-amber-300">
              已勾选的课程中有周次待定的条目。请先到课表导入页校对，或取消勾选这些条目。
            </p>
          )}

          {/* 差异变动列表（变更 + 移除明细） */}
          {(schedulePlan.diff.modified.length > 0 || schedulePlan.diff.removed.length > 0) && (
            <div className="rounded-lg border border-border bg-background/80 p-2.5 space-y-1.5 text-[11px]">
              {schedulePlan.diff.modified.map((item, idx) => (
                <div
                  key={`mod-${idx}`}
                  data-testid={`office-schedule-diff-modified-${idx}`}
                  className="text-sky-800 dark:text-sky-300"
                >
                  <span className="font-semibold">[变更] 《{item.courseName}》</span>：{item.beforeSummary}{' '}
                  → {item.afterSummary}
                </div>
              ))}
              {schedulePlan.diff.removed.map((item, idx) => (
                <div
                  key={`rem-${idx}`}
                  data-testid={`office-schedule-diff-removed-${idx}`}
                  className="text-red-700 dark:text-red-400"
                >
                  <span className="font-semibold">[将移除] 《{item.courseName}》</span>：{item.beforeSummary}
                </div>
              ))}
            </div>
          )}

          {/* 识别出的新课程清单（支持勾选） */}
          <div className="space-y-1.5">
            {schedulePlan.courses.map((course, idx) => (
              <label
                key={course.courseDraftId}
                data-testid={`office-schedule-course-${idx}`}
                className={`flex items-start gap-2 rounded-lg border p-2 transition ${
                  course.selected
                    ? 'border-border bg-background'
                    : 'border-border/50 bg-background/40 opacity-60'
                }`}
              >
                <input
                  type="checkbox"
                  data-testid={`office-schedule-course-checkbox-${idx}`}
                  checked={course.selected}
                  disabled={!isEditable}
                  onChange={(e) =>
                    toggleScheduleCourseSelection(course.courseDraftId, e.target.checked)
                  }
                  className="mt-0.5 rounded border-border text-primary focus:ring-primary/40"
                />
                <div className="flex-1 min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-foreground text-xs">{course.name}</span>
                    <span className="px-1.5 py-0.5 rounded bg-surface-subtle border border-border font-mono text-[10.5px] text-foreground">
                      {DAY_OF_WEEK_LABELS[course.dayOfWeek] || `周${course.dayOfWeek}`}{' '}
                      {course.startTime}–{course.endTime}
                    </span>
                    {course.classroom && (
                      <span className="text-[11px] text-muted-foreground">@{course.classroom}</span>
                    )}
                    {course.teacher && (
                      <span className="text-[11px] text-muted-foreground">· {course.teacher}</span>
                    )}
                  </div>
                  {course.warnings.length > 0 && (
                    <div className="text-[10.5px] text-amber-700 dark:text-amber-300">
                      提示：{course.warnings.join('；')}
                    </div>
                  )}
                </div>
              </label>
            ))}
          </div>

          {/* 替换完成后的结果栏 + 一键撤销按钮 */}
          {preview.status === 'executed' && schedulePlan.appliedCount != null && (
            <div
              data-testid="office-schedule-replace-summary"
              className="p-2.5 rounded-lg border border-emerald-200 bg-emerald-50/90 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300 flex flex-wrap items-center justify-between gap-2"
            >
              <div className="flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" strokeWidth={1.85} />
                <span>
                  <strong>整张课表已替换（仅本机草稿）：</strong>已写入本机草稿{' '}
                  <strong data-testid="office-schedule-applied-count">
                    {schedulePlan.appliedCount}
                  </strong>{' '}
                  门新课程（尚未同步云端，请前往课表页核对并手动提交；原课表快照已安全备份）
                </span>
              </div>
              <div className="flex items-center gap-2">
                {schedulePlan.undoSnapshot && onUndoScheduleReplace && (
                  <button
                    type="button"
                    data-testid="office-undo-schedule-btn"
                    disabled={isProcessing}
                    onClick={() => onUndoScheduleReplace(msgId)}
                    className="h-6 px-2.5 rounded bg-amber-600 text-white text-[11px] font-medium hover:bg-amber-700 transition inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>一键撤销恢复原课表</span>
                  </button>
                )}
                {onNavigateSchedule && (
                  <button
                    type="button"
                    data-testid="office-goto-schedule-btn"
                    onClick={onNavigateSchedule}
                    className="h-6 px-2.5 rounded border border-emerald-400/70 bg-background text-emerald-800 dark:text-emerald-300 text-[11px] font-medium hover:bg-emerald-100/70 transition inline-flex items-center gap-1"
                  >
                    <span>前往课表页核对</span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 一键撤销后的已恢复栏 */}
          {preview.status === 'reverted' && (
            <div
              data-testid="office-schedule-reverted-summary"
              className="p-2.5 rounded-lg border border-sky-200 bg-sky-50/90 text-sky-800 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300 flex flex-wrap items-center justify-between gap-2"
            >
              <div className="flex items-center gap-1.5">
                <RotateCcw className="w-4 h-4 shrink-0" strokeWidth={1.85} />
                <span>
                  <strong>已一键撤销：</strong>原课表已完整恢复（共{' '}
                  <strong data-testid="office-schedule-restored-count">
                    {schedulePlan.restoredCount ?? schedulePlan.existingCount}
                  </strong>{' '}
                  门课程）
                </span>
              </div>
              {onNavigateSchedule && (
                <button
                  type="button"
                  data-testid="office-goto-schedule-btn"
                  onClick={onNavigateSchedule}
                  className="h-6 px-2.5 rounded border border-sky-400/70 bg-background text-sky-800 dark:text-sky-300 text-[11px] font-medium hover:bg-sky-100/70 transition inline-flex items-center gap-1"
                >
                  <span>前往课表页核对</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* 行动项可编辑列表 */}
      {!isScheduleReplace && (
      <div className="space-y-2.5">
        {preview.items.map((item, idx) => (
          <div
            key={item.itemId}
            data-testid={`office-preview-item-${idx}`}
            className={`rounded-lg border p-2.5 space-y-2 transition ${
              !item.selected
                ? 'border-border/50 bg-background/50 opacity-60'
                : item.needsConfirmation && isEditable
                ? 'border-amber-300/90 bg-background dark:border-amber-500/40'
                : 'border-border bg-background'
            }`}
          >
            <div className="flex items-start gap-2">
              {preview.kind === 'minutes_action_plan' && (
                <input
                  type="checkbox"
                  data-testid={`office-item-checkbox-${idx}`}
                  checked={item.selected}
                  disabled={!isEditable}
                  onChange={(e) => updateItemField(item.itemId, { selected: e.target.checked })}
                  className="mt-1 rounded border-border text-primary focus:ring-primary/40"
                />
              )}

              <div className="flex-1 min-w-0 space-y-2">
                {/* 标题与待确认标记 */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {isEditable ? (
                    <input
                      type="text"
                      data-testid={`office-item-title-${idx}`}
                      value={item.title}
                      onChange={(e) => updateItemField(item.itemId, { title: e.target.value })}
                      placeholder="输入待办行动项标题"
                      className="flex-1 min-w-[180px] h-7 px-2 rounded border border-border bg-surface-subtle/50 text-foreground font-medium text-xs focus:outline-none focus:ring-1 focus:ring-primary"
                    />
                  ) : (
                    <span className="font-medium text-foreground text-[12.5px]">
                      {item.title}
                    </span>
                  )}

                  {item.needsConfirmation && isEditable && (
                    <span
                      data-testid={`office-item-pending-badge-${idx}`}
                      className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300 text-[10.5px] font-semibold shrink-0"
                    >
                      待确认
                    </span>
                  )}

                  {item.createdTaskId && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 text-[10px] font-mono shrink-0">
                      已落盘
                    </span>
                  )}
                </div>

                {/* 责任人、截止日期、时间段、优先级 */}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                  <label className="space-y-0.5 block">
                    <span className="text-[10.5px] text-muted-foreground">责任人</span>
                    {isEditable ? (
                      <input
                        type="text"
                        data-testid={`office-item-owner-${idx}`}
                        value={item.owner}
                        onChange={(e) => updateItemField(item.itemId, { owner: e.target.value })}
                        placeholder="待确认（填写责任人）"
                        className={`w-full h-7 px-2 rounded border text-xs bg-background focus:outline-none focus:ring-1 focus:ring-primary ${
                          !item.owner.trim()
                            ? 'border-amber-400 placeholder:text-amber-600 dark:placeholder:text-amber-400'
                            : 'border-border text-foreground'
                        }`}
                      />
                    ) : (
                      <div className="font-medium text-foreground">
                        {item.owner || '未指定'}
                      </div>
                    )}
                  </label>

                  <label className="space-y-0.5 block">
                    <span className="text-[10.5px] text-muted-foreground">截止日期</span>
                    {isEditable ? (
                      <input
                        type="date"
                        data-testid={`office-item-due-${idx}`}
                        value={item.dueDate}
                        onChange={(e) => updateItemField(item.itemId, { dueDate: e.target.value })}
                        className={`w-full h-7 px-2 rounded border text-xs font-mono bg-background focus:outline-none focus:ring-1 focus:ring-primary ${
                          !item.dueDate.trim()
                            ? 'border-amber-400 text-amber-700 dark:text-amber-300'
                            : 'border-border text-foreground'
                        }`}
                      />
                    ) : (
                      <div className="font-mono text-foreground">
                        {item.dueDate || '未设截止日'}
                      </div>
                    )}
                  </label>

                  <label className="space-y-0.5 block">
                    <span className="text-[10.5px] text-muted-foreground">建议时段</span>
                    {isEditable ? (
                      <input
                        type="text"
                        data-testid={`office-item-slot-${idx}`}
                        value={item.timeSlot}
                        onChange={(e) => updateItemField(item.itemId, { timeSlot: e.target.value })}
                        placeholder="如 14:00-15:30"
                        className="w-full h-7 px-2 rounded border border-border text-xs font-mono bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                      />
                    ) : (
                      <div className="font-mono text-foreground">{item.timeSlot || '全天灵活'}</div>
                    )}
                  </label>

                  <label className="space-y-0.5 block">
                    <span className="text-[10.5px] text-muted-foreground">优先级</span>
                    {isEditable ? (
                      <select
                        data-testid={`office-item-priority-${idx}`}
                        value={item.priority}
                        onChange={(e) =>
                          updateItemField(item.itemId, {
                            priority: e.target.value as TaskPriority,
                          })
                        }
                        className="w-full h-7 px-2 rounded border border-border text-xs bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                      >
                        {PRIORITY_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="font-medium text-foreground">
                        {PRIORITY_OPTIONS.find((p) => p.value === item.priority)?.label ||
                          item.priority}
                      </div>
                    )}
                  </label>
                </div>

                {/* 缺失/歧义原因与冲突提示 */}
                {item.confirmationReasons.length > 0 && isEditable && (
                  <div className="text-[11px] text-amber-700 dark:text-amber-300 flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3 shrink-0" />
                    <span>待确认：{item.confirmationReasons.join('；')}</span>
                  </div>
                )}

                {item.scheduleConflicts.map((conflict, cIdx) => (
                  <div
                    key={cIdx}
                    data-testid={`office-item-conflict-${idx}`}
                    className="text-[11px] text-red-600 dark:text-red-400 flex items-center gap-1 font-medium"
                  >
                    <AlertTriangle className="w-3 h-3 shrink-0" />
                    <span>日程冲突：{conflict}</span>
                  </div>
                ))}

                {item.duplicateExistingTaskTitle && (
                  <div
                    data-testid={`office-item-duplicate-${idx}`}
                    className="text-[11px] text-amber-700 dark:text-amber-300 flex items-center gap-1"
                  >
                    <AlertTriangle className="w-3 h-3 shrink-0" />
                    <span>已有近似未完成待办：「{item.duplicateExistingTaskTitle}」（若无需重复可取消勾选）</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
      )}

      {/* 简报导出文件名设置（仅纪要行动清单模式） */}
      {preview.kind === 'minutes_action_plan' &&
        (isEditable || preview.status === 'partial_failed') && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-[11px] text-muted-foreground shrink-0">导出简报文件名：</span>
            <input
              type="text"
              data-testid="office-brief-filename-input"
              disabled={isProcessing}
              value={preview.briefFileName}
              onChange={(e) =>
                onUpdatePreview(msgId, (prev) => ({
                  ...prev,
                  briefFileName: e.target.value,
                }))
              }
              className="h-7 px-2 rounded border border-border bg-background font-mono text-xs text-foreground flex-1 min-w-[200px] focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>
        )}

      {/* 分步执行结果区：阶段一（待办实际保存条数） */}
      {preview.taskSaveResult && (
        <div
          data-testid="office-task-save-summary"
          className="p-2.5 rounded-lg border border-emerald-200 bg-emerald-50/90 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300 flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 shrink-0" strokeWidth={1.85} />
            <span>
              <strong>待办已保存：</strong>实际落盘{' '}
              <strong data-testid="office-saved-task-count">
                {preview.taskSaveResult.savedCount}
              </strong>{' '}
              条{preview.taskSaveResult.verifiedInStore ? '（已核验待办库记录一致）' : ''}
            </span>
          </div>
          <button
            type="button"
            data-testid="office-goto-tasks-btn"
            onClick={onNavigateTasks}
            className="h-6 px-2.5 rounded border border-emerald-400/70 bg-background text-emerald-800 dark:text-emerald-300 text-[11px] font-medium hover:bg-emerald-100/70 transition inline-flex items-center gap-1"
          >
            <span>前往待办页核对</span>
            <ExternalLink className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* 分步执行结果区：阶段二（Markdown 简报导出成功或独立失败重试） */}
      {preview.briefExportResult?.exported && preview.briefExportResult.filePath && (
        <div
          data-testid="office-brief-export-summary"
          className="p-2.5 rounded-lg border border-emerald-200 bg-emerald-50/90 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300 space-y-1.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <FileText className="w-4 h-4 shrink-0" strokeWidth={1.85} />
              <span className="truncate">
                <strong>Markdown 简报已就绪：</strong>
                <code className="font-mono text-[11px] ml-1">
                  {preview.briefExportResult.fileName}
                </code>
              </span>
            </div>
            <button
              type="button"
              data-testid="office-open-brief-btn"
              onClick={() => void handleOpenBrief()}
              className="h-6 px-2.5 rounded bg-emerald-600 text-white text-[11px] font-medium hover:bg-emerald-700 transition inline-flex items-center gap-1 shrink-0"
            >
              <FolderOpen className="w-3 h-3" />
              <span>打开简报文件</span>
            </button>
          </div>
          <div className="text-[10.5px] font-mono text-emerald-700/85 dark:text-emerald-300/80 break-all">
            路径：{preview.briefExportResult.filePath}
          </div>
          {openStatusNote && (
            <div
              data-testid="office-brief-open-feedback"
              className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
            >
              ✓ {openStatusNote}
            </div>
          )}
          {openErrorNote && (
            <div className="text-[11px] text-red-600 dark:text-red-400">⚠ {openErrorNote}</div>
          )}
        </div>
      )}

      {preview.status === 'partial_failed' && (
        <div
          data-testid="office-brief-export-failed"
          className="p-2.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-start gap-1.5 flex-1 min-w-[200px]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" strokeWidth={1.85} />
            <div className="space-y-0.5">
              <div className="font-semibold">Markdown 简报文件导出失败（待办已保存，无需重做）</div>
              <div className="text-[11px] opacity-90">
                原因：{preview.briefExportResult?.error || preview.error || '文件写入异常'}
              </div>
            </div>
          </div>
          <button
            type="button"
            data-testid="office-retry-brief-btn"
            disabled={isProcessing}
            onClick={() => onRetryBriefExport(msgId)}
            className="h-7 px-3 rounded-lg bg-amber-600 text-white text-xs font-medium hover:bg-amber-700 transition inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isProcessing ? 'animate-spin' : ''}`} />
            <span>单独重试导出简报</span>
          </button>
        </div>
      )}

      {/* 账号切换失效提示 */}
      {preview.status === 'invalidated' && (
        <div
          data-testid="office-preview-invalidated"
          className="p-2.5 rounded-lg border border-slate-300 bg-slate-100 text-slate-700 dark:border-slate-600 dark:bg-slate-800/60 dark:text-slate-300 flex items-center gap-2"
        >
          <ShieldAlert className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          <span>{preview.error || '账号已切换，此旧预览已自动失效，不会执行任何写入。'}</span>
        </div>
      )}

      {/* 普通错误提示 */}
      {preview.status === 'failed' && preview.error && (
        <div
          data-testid="office-preview-error"
          className="p-2.5 rounded-lg border border-red-200 bg-red-50 text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300 flex items-start gap-1.5"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.75} />
          <span>{preview.error}</span>
        </div>
      )}

      {/* 底部确认与取消操作栏 */}
      {(preview.status === 'pending_approval' || preview.status === 'failed') && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-border/60">
          <span className="text-[11px] text-muted-foreground">
            已勾选 <strong>{selectedCount}</strong> / {totalSelectableCount}{' '}
            {isScheduleReplace
              ? '门课程 · 确认替换后随时支持一键撤销恢复原课表'
              : '项 · 确认后将校验当前账号与模块权限并幂等执行'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="office-reject-btn"
              disabled={isProcessing}
              onClick={() => onReject(msgId)}
              className="h-7 px-3 rounded-lg border border-border bg-background hover:bg-surface-subtle text-muted-foreground hover:text-foreground text-xs font-medium transition inline-flex items-center gap-1 disabled:opacity-50"
            >
              <X className="w-3.5 h-3.5" />
              <span>取消</span>
            </button>
            <button
              type="button"
              data-testid="office-confirm-btn"
              disabled={isProcessing || selectedCount === 0 || hasSelectedUndatedCourse}
              onClick={() => onConfirm(msgId)}
              className="h-7 px-3.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium transition inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {isProcessing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" strokeWidth={2} />
              )}
              <span>
                {preview.kind === 'schedule_replace_plan'
                  ? `确认替换整张课表 (${selectedCount})`
                  : preview.kind === 'minutes_action_plan'
                  ? `确认创建待办 (${selectedCount}) 并导出简报`
                  : '确认创建待办'}
              </span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
