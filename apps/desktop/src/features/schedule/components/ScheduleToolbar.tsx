/** 提供周次导航、学期切换、导入及草稿提交入口。 */

import React from 'react';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  CloudOff,
  Copy,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
} from 'lucide-react';
import { ApplePageHeader } from '@/design-system';
import type { AcademicWeekInfo } from '../todaySchedule';
import type { SemesterConfig } from '../types';

interface ScheduleToolbarProps {
  semester: SemesterConfig;
  isStartDateValid: boolean;
  syncStatus: 'synced' | 'has_drafts' | 'offline_or_error';
  draftCount: number;
  isSyncing: boolean;
  currentWeek: number;
  isCurrentWeekEven: boolean;
  academicWeekInfo: AcademicWeekInfo;
  isViewingDefaultWeek: boolean;
  onOpenSemesterSettings: () => void;
  onOpenReplicateModal: () => void;
  onSyncDrafts: () => void;
  onPrevWeek: () => void;
  onNextWeek: () => void;
  onBackToCurrentWeek: () => void;
  onOpenImportModal: () => void;
}

/**
 * 课表顶部控制栏：同步状态徽标、学期元信息、周次切换器与快捷操作
 */
export const ScheduleToolbar: React.FC<ScheduleToolbarProps> = ({
  semester,
  isStartDateValid,
  syncStatus,
  draftCount,
  isSyncing,
  currentWeek,
  isCurrentWeekEven,
  academicWeekInfo,
  isViewingDefaultWeek,
  onOpenSemesterSettings,
  onOpenReplicateModal,
  onSyncDrafts,
  onPrevWeek,
  onNextWeek,
  onBackToCurrentWeek,
  onOpenImportModal,
}) => {
  return (
    <ApplePageHeader
      title="课表管理"
      eyebrow={
        <>
          {syncStatus === 'synced' && (
            <span
              data-testid="schedule-sync-status"
              data-sync-state="synced"
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              已同步云端
            </span>
          )}
          {syncStatus === 'has_drafts' && (
            <span
              data-testid="schedule-sync-status"
              data-sync-state="has_drafts"
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/12 text-amber-700 dark:text-amber-400"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
              {draftCount} 条未提交草稿
            </span>
          )}
          {syncStatus === 'offline_or_error' && (
            <span
              data-testid="schedule-sync-status"
              data-sync-state="offline_or_error"
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-foreground/[0.06] text-muted-foreground"
            >
              <CloudOff className="w-3 h-3" strokeWidth={1.75} />
              离线快照
            </span>
          )}
        </>
      }
      subtitle={
        <span>
          {semester.name || '未命名学期'} · 第 1 周始于{' '}
          {isStartDateValid ? (
            semester.startDate
          ) : (
            <span
              data-testid="schedule-missing-start-date-label"
              className="text-amber-700 dark:text-amber-400 font-medium"
            >
              未设置（请补齐）
            </span>
          )}{' '}
          · {semester.timezone}
        </span>
      }
      actions={
        <>
          <button
            type="button"
            data-testid="edit-semester-settings-btn"
            onClick={onOpenSemesterSettings}
            className="apple-pressable h-8 flex items-center gap-1.5 px-3 rounded-[10px] border border-border bg-card text-foreground text-[12px] font-medium hover:bg-surface-subtle transition"
          >
            <Calendar className="w-3.5 h-3.5 text-primary" strokeWidth={1.8} />
            <span>编辑学期设置</span>
          </button>

          <button
            type="button"
            data-testid="schedule-replicate-week-btn"
            onClick={onOpenReplicateModal}
            className="apple-pressable h-8 flex items-center gap-1.5 px-3 rounded-[10px] border border-border bg-card text-foreground text-[12px] font-medium hover:bg-surface-subtle transition"
          >
            <Copy className="w-3.5 h-3.5 text-primary" strokeWidth={1.8} />
            <span>复制周次</span>
          </button>

          {draftCount > 0 && (
            <button
              type="button"
              data-testid="schedule-sync-cloud-btn"
              onClick={onSyncDrafts}
              disabled={isSyncing}
              className="apple-pressable h-8 flex items-center gap-1.5 px-3 rounded-[10px] bg-amber-500/15 border border-amber-500/35 text-amber-900 dark:text-amber-200 font-semibold text-xs hover:bg-amber-500/25 transition disabled:opacity-50"
            >
              {isSyncing ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" strokeWidth={1.8} />
              ) : (
                <Send className="w-3.5 h-3.5" strokeWidth={1.8} />
              )}
              <span>提交草稿至云端 ({draftCount})</span>
            </button>
          )}

          <div className="flex items-center gap-1.5">
            {academicWeekInfo.phase === 'not_started' && (
              <span
                data-testid="schedule-academic-status-badge"
                data-academic-phase="not_started"
                className="h-8 inline-flex items-center px-2.5 rounded-[10px] bg-sky-500/12 text-sky-700 dark:text-sky-300 text-xs font-medium"
              >
                未开学
              </span>
            )}
            {academicWeekInfo.phase === 'ended' && (
              <span
                data-testid="schedule-academic-status-badge"
                data-academic-phase="ended"
                className="h-8 inline-flex items-center px-2.5 rounded-[10px] bg-foreground/[0.06] text-muted-foreground text-xs font-medium"
              >
                学期已结束
              </span>
            )}

            <div className="h-8 flex items-center gap-0.5 bg-card border border-border rounded-[10px] px-1 shadow-xs">
              <button
                type="button"
                data-testid="schedule-prev-week"
                onClick={onPrevWeek}
                className="apple-pressable p-1 rounded-[7px] hover:bg-surface-subtle text-muted-foreground hover:text-foreground transition"
                title="上一周"
              >
                <ChevronLeft className="w-3.5 h-3.5" strokeWidth={1.85} />
              </button>
              <span
                data-testid="schedule-current-week-label"
                className="text-xs font-semibold px-2.5 font-mono tabular-nums text-foreground"
              >
                第 {currentWeek} 周 ({isCurrentWeekEven ? '双周' : '单周'})
              </span>
              <button
                type="button"
                data-testid="schedule-next-week"
                onClick={onNextWeek}
                className="apple-pressable p-1 rounded-[7px] hover:bg-surface-subtle text-muted-foreground hover:text-foreground transition"
                title="下一周"
              >
                <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.85} />
              </button>
            </div>

            {isStartDateValid && (
              <button
                type="button"
                data-testid="schedule-back-to-current-week-btn"
                onClick={onBackToCurrentWeek}
                disabled={isViewingDefaultWeek}
                title={
                  academicWeekInfo.phase === 'in_progress'
                    ? `回到当前教学周（第 ${academicWeekInfo.academicWeek} 周）`
                    : academicWeekInfo.phase === 'not_started'
                    ? '回到第一周'
                    : `回到最后一周（第 ${academicWeekInfo.totalWeeks} 周）`
                }
                className={`apple-pressable h-8 inline-flex items-center gap-1 px-3 rounded-[10px] border text-xs font-medium transition ${
                  isViewingDefaultWeek
                    ? 'border-border bg-surface-subtle text-muted-foreground opacity-55 cursor-default'
                    : 'border-primary/35 bg-primary/10 text-primary hover:bg-primary/15'
                }`}
              >
                <RotateCcw className="w-3 h-3" strokeWidth={1.8} />
                <span>
                  {academicWeekInfo.phase === 'in_progress'
                    ? '回到本周'
                    : academicWeekInfo.phase === 'not_started'
                    ? '回到第 1 周'
                    : '回到末周'}
                </span>
              </button>
            )}
          </div>

          <button
            onClick={onOpenImportModal}
            className="apple-pressable h-8 flex items-center gap-1.5 px-3.5 rounded-[10px] bg-primary text-primary-foreground text-xs font-semibold shadow-sm transition"
          >
            <Sparkles className="w-3.5 h-3.5" strokeWidth={1.85} />
            <span>课表识别与导入向导</span>
          </button>
        </>
      }
    />
  );
};
