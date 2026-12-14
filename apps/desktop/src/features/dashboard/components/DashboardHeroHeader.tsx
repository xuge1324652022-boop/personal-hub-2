/** 展示首页日期、问候语和主要工作区入口。 */

import React from 'react';
import {
  Activity,
  CalendarDays,
  CheckCircle2,
  Moon,
  Send,
} from 'lucide-react';
import { LogoMark } from '@/components/common/LogoMark';
import { AppleAnimatedNumber, AppleIconBadge } from '@/design-system';
import type { DailyCourseEntry, AcademicWeekInfo } from '@/features/schedule/todaySchedule';
import {
  formatPaceSecPerKm,
  formatSleepMinutes,
  type WorkoutTrendSummary,
  type SleepRecoveryTrendSummary,
} from '@/features/health/healthAnalytics';

export interface OverviewInspectItem {
  type: 'course' | 'task';
  title: string;
  subtitle: string;
  details: Array<{ label: string; value: string }>;
}

export interface DashboardHealthSummaries {
  healthWorkout7: Pick<WorkoutTrendSummary, 'runningWorkouts' | 'runningDistanceKm' | 'totalWorkouts' | 'avgRunningPaceSecPerKm'>;
  healthSleep7: Pick<SleepRecoveryTrendSummary, 'avgDurationMinutes' | 'avgRecoveryScore' | 'avgSleepScore' | 'avgHrvMs'>;
}

interface DashboardHeroHeaderProps extends DashboardHealthSummaries {
  dateStr: string;
  academicWeekInfo: AcademicWeekInfo;
  timelineCoursesCount: number;
  nextCourse?: DailyCourseEntry;
  pendingTasksCount: number;
  urgentTasksCount: number;
  hasVisiblePending: boolean;
  showAssistant?: boolean;
  quickPrompt: string;
  onQuickPromptChange: (value: string) => void;
  onQuickPromptSubmit: () => void;
}

export const DashboardHeroHeader: React.FC<DashboardHeroHeaderProps> = ({
  dateStr,
  academicWeekInfo,
  timelineCoursesCount,
  nextCourse,
  pendingTasksCount,
  urgentTasksCount,
  hasVisiblePending,
  healthWorkout7,
  healthSleep7,
  showAssistant = true,
  quickPrompt,
  onQuickPromptChange,
  onQuickPromptSubmit,
}) => {
  return (
    <header data-gsap-item className="workspace-hero space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div>
          <p className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-primary tracking-tight">
            <CalendarDays className="size-3.5" aria-hidden="true" />
            <span>{dateStr}</span>
            {academicWeekInfo.phase === 'in_progress' && (
              <span className="text-muted-foreground font-medium">
                · 第 {academicWeekInfo.academicWeek} 周
              </span>
            )}
            {academicWeekInfo.phase === 'not_started' && (
              <span className="text-muted-foreground font-medium">· 未开学</span>
            )}
            {academicWeekInfo.phase === 'ended' && (
              <span className="text-muted-foreground font-medium">· 学期已结束</span>
            )}
          </p>
          <h1 className="workspace-heading mt-1">今天</h1>
        </div>
      </div>

      {/* Apple Sequoia 4-Cell Bento KPI Strip */}
      <div data-gsap-item className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="apple-bento-card p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-muted-foreground">今日课程</span>
            <AppleIconBadge
              icon={CalendarDays}
              gradient="linear-gradient(180deg, #FF6482 0%, #FF2D55 100%)"
              size="sm"
            />
          </div>
          <div className="text-[24px] font-bold tracking-tight text-foreground leading-none">
            <AppleAnimatedNumber value={timelineCoursesCount} suffix=" 节" />
          </div>
          <span className="text-[11.5px] text-muted-foreground truncate">
            {nextCourse
              ? `${nextCourse.course.startTime} ${nextCourse.course.name}`
              : '今天没有排课'}
          </span>
        </div>

        <div className="apple-bento-card p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-muted-foreground">未完成待办</span>
            <AppleIconBadge
              icon={CheckCircle2}
              gradient="linear-gradient(180deg, #32D74B 0%, #28CD41 100%)"
              size="sm"
            />
          </div>
          <div className="text-[24px] font-bold tracking-tight text-foreground leading-none">
            <AppleAnimatedNumber value={pendingTasksCount} />
          </div>
          <span className="text-[11.5px] text-muted-foreground truncate">
            {urgentTasksCount > 0
              ? `${urgentTasksCount} 项紧急任务`
              : hasVisiblePending
              ? '按优先级聚焦推进'
              : '今日全部已清空'}
          </span>
        </div>

        <div className="apple-bento-card p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-muted-foreground">近 7 天运动</span>
            <AppleIconBadge
              icon={Activity}
              gradient="linear-gradient(180deg, #FF9F0A 0%, #FF6B00 100%)"
              size="sm"
            />
          </div>
          <div className="text-[24px] font-bold tracking-tight text-foreground leading-none truncate">
            {healthWorkout7.runningWorkouts > 0 ? (
              <AppleAnimatedNumber
                value={healthWorkout7.runningDistanceKm}
                decimals={1}
                suffix=" km"
              />
            ) : healthWorkout7.totalWorkouts > 0 ? (
              <AppleAnimatedNumber value={healthWorkout7.totalWorkouts} suffix=" 次" />
            ) : (
              <span className="text-[18px] font-semibold text-muted-foreground">暂无记录</span>
            )}
          </div>
          <span className="text-[11.5px] text-muted-foreground truncate">
            配速 {formatPaceSecPerKm(healthWorkout7.avgRunningPaceSecPerKm)}
          </span>
        </div>

        <div className="apple-bento-card p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-muted-foreground">睡眠与恢复</span>
            <AppleIconBadge
              icon={Moon}
              gradient="linear-gradient(180deg, #7A7AFF 0%, #5856D6 100%)"
              size="sm"
            />
          </div>
          <div className="text-[22px] font-bold tracking-tight text-foreground leading-none truncate">
            {healthSleep7.avgDurationMinutes !== null ? (
              formatSleepMinutes(healthSleep7.avgDurationMinutes)
            ) : healthSleep7.avgRecoveryScore !== null ? (
              <AppleAnimatedNumber
                value={healthSleep7.avgRecoveryScore}
                prefix="恢复 "
                suffix="%"
              />
            ) : (
              <span className="text-[18px] font-semibold text-muted-foreground">未提供</span>
            )}
          </div>
          <span className="text-[11.5px] text-muted-foreground truncate">
            评分 {healthSleep7.avgSleepScore ?? '--'} · HRV{' '}
            {healthSleep7.avgHrvMs !== null ? `${healthSleep7.avgHrvMs} ms` : '--'}
          </span>
        </div>
      </div>

      {/* Apple Intelligence Spotlight Composer */}
      {showAssistant && <form
        data-gsap-item
        className="apple-bento-card flex items-center gap-3 px-4 py-2.5 rounded-[16px] focus-within:ring-2 focus-within:ring-primary/35 transition"
        onSubmit={(event) => {
          event.preventDefault();
          onQuickPromptSubmit();
        }}
      >
        <LogoMark size={26} className="shrink-0" alt="" />
        <input
          aria-label="向 AI 助手提问"
          value={quickPrompt}
          onChange={(event) => onQuickPromptChange(event.target.value)}
          placeholder="今天想先处理什么？在下方助手中继续编辑…"
          className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-muted-foreground"
        />
        <button
          type="submit"
          className="apple-pressable inline-flex items-center justify-center gap-1.5 h-8 px-3.5 rounded-[10px] bg-primary text-primary-foreground text-[12.5px] font-semibold shadow-sm"
          aria-label="定位到 AI 助手"
        >
          <Send className="size-3.5" strokeWidth={1.85} aria-hidden="true" />
          <span>定位到 AI 助手</span>
        </button>
      </form>}
    </header>
  );
};
