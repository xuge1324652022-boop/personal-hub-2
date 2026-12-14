import { useShallow } from 'zustand/react/shallow';
/** 读取各业务 Store 的今日摘要并组织工作区首页。 */

import React, { useState } from 'react';
import { useModuleRegistryStore } from '@/modules/moduleRegistryStore';
const InlineAssistant = React.lazy(() => import('./ChatPage').then(m => ({ default: m.ChatPage })));
import { useNavigate } from 'react-router-dom';
import { getLocalIsoDate } from '@/shared/dateTime';
import { useTaskStore } from '@/features/tasks/taskStore';
import { useScheduleStore } from '@/features/schedule/scheduleStore';
import {
  classifyTodayCourses,
  getScheduleNow,
  resolveAcademicWeekInfo,
} from '@/features/schedule/todaySchedule';
import { useHealthStore } from '@/features/health/healthStore';
import {
  computeSleepRecoveryTrends,
  computeWorkoutTrends,
} from '@/features/health/healthAnalytics';
import { useChatSessionStore } from '@/features/assistant/chatSessionStore';
import {
  DashboardHeroHeader,
  OverviewInspectItem,
} from '@/features/dashboard/components/DashboardHeroHeader';
import { DashboardTodayBento } from '@/features/dashboard/components/DashboardTodayBento';
import {
  DashboardInspectModal,
  DashboardSecondarySummaries,
} from '@/features/dashboard/components/DashboardSecondarySummaries';

/**
 * M2 总览板块（模块化编排层）：
 * 子视图拆分为 DashboardHeroHeader / DashboardTodayBento / DashboardSecondarySummaries / DashboardInspectModal
 */
export const DashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const showAssistant = useModuleRegistryStore(s => !s.disabledModuleIds.includes('chat'));
  const assistant = React.useRef<HTMLElement>(null);
  const [quickPrompt, setQuickPrompt] = useState('');
  const [inspectingItem, setInspectingItem] = useState<OverviewInspectItem | null>(null);

  const { tasks, toggleTask } = useTaskStore(useShallow(({ tasks, toggleTask }) => ({ tasks, toggleTask })));
  const {
    semester,
    syncedCourses,
    draftCourses,
    getVisibleCoursesForWeek,
  } = useScheduleStore(useShallow(({ semester, syncedCourses, draftCourses, getVisibleCoursesForWeek }) => ({ semester, syncedCourses, draftCourses, getVisibleCoursesForWeek })));
  const { workouts, sleepRecords, recoveryRecords, suuntoConnection } = useHealthStore(useShallow(({ workouts, sleepRecords, recoveryRecords, suuntoConnection }) => ({ workouts, sleepRecords, recoveryRecords, suuntoConnection })));

  const today = getScheduleNow();
  const academicWeekInfo = resolveAcademicWeekInfo(
    semester.startDate,
    semester.totalWeeks || 20,
    semester.timezone,
    today
  );
  const dateStr = today.toLocaleDateString('zh-CN', {
    timeZone: academicWeekInfo.timezone,
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  });
  const todayDayOfWeek = academicWeekInfo.todayDayOfWeek;
  const effectiveWeek = academicWeekInfo.defaultViewingWeek;
  const totalSavedCourses = syncedCourses.length + draftCourses.length;
  const weekCourses =
    academicWeekInfo.phase === 'in_progress' ? getVisibleCoursesForWeek(effectiveWeek) : [];
  const todayCourses = weekCourses.filter((c) => c.dayOfWeek === todayDayOfWeek);
  const timelineCourses = classifyTodayCourses(todayCourses, today);

  const allPendingTasks = tasks.filter((t) => t.status !== 'done');
  const pendingTasks = allPendingTasks.slice(0, 5);
  const urgentTasks = allPendingTasks.filter((t) => t.priority === 'urgent').length;
  const nextCourse =
    timelineCourses.find((entry) => entry.status === 'ongoing') ??
    timelineCourses.find((entry) => entry.status === 'next') ??
    timelineCourses.find((entry) => entry.status === 'upcoming');

  const todayIso = getLocalIsoDate();
  const healthWorkout7 = computeWorkoutTrends(workouts, 7, todayIso);
  const healthSleep7 = computeSleepRecoveryTrends(sleepRecords, recoveryRecords, 7, todayIso);
  const latestWorkout = workouts[0] || null;


  const handleQuickPromptSubmit = () => {
    if (!showAssistant) return;
    const trimmed = quickPrompt.trim();
    if (trimmed) {
      const chat = useChatSessionStore.getState();
      chat.setDraft(chat.draft.trim() ? `${chat.draft}\n\n${trimmed}` : trimmed);
    }
    setQuickPrompt('');
    assistant.current?.scrollIntoView({ block: 'nearest' });
    assistant.current?.querySelector<HTMLElement>('[data-testid="chat-input"]')?.focus({ preventScroll: true });
  };

  return (
    <div className="workspace-overview mx-auto w-full max-w-6xl space-y-5 pb-6">
      <DashboardHeroHeader
        dateStr={dateStr}
        academicWeekInfo={academicWeekInfo}
        timelineCoursesCount={timelineCourses.length}
        nextCourse={nextCourse}
        pendingTasksCount={allPendingTasks.length}
        urgentTasksCount={urgentTasks}
        hasVisiblePending={pendingTasks.length > 0}
        healthWorkout7={healthWorkout7}
        healthSleep7={healthSleep7}
        showAssistant={showAssistant}
        quickPrompt={quickPrompt}
        onQuickPromptChange={setQuickPrompt}
        onQuickPromptSubmit={handleQuickPromptSubmit}
      />

      <DashboardTodayBento
        totalSavedCourses={totalSavedCourses}
        effectiveWeek={effectiveWeek}
        timelineCourses={timelineCourses}
        allPendingTasksCount={allPendingTasks.length}
        pendingTasks={pendingTasks}
        onNavigate={navigate}
        onToggleTask={toggleTask}
        onInspect={setInspectingItem}
      />

      {showAssistant && (
        <section ref={assistant} aria-label="AI 助手" className="ph-inline-assistant">
          <React.Suspense fallback={<div className="p-5 text-sm text-muted-foreground">正在载入 AI 助手…</div>}>
            <InlineAssistant />
          </React.Suspense>
        </section>
      )}

      <DashboardSecondarySummaries
        suuntoConnected={suuntoConnection.isConnected}
        healthWorkout7={healthWorkout7}
        healthSleep7={healthSleep7}
        latestWorkout={latestWorkout}
        onNavigate={navigate}
      />

      <DashboardInspectModal item={inspectingItem} onClose={() => setInspectingItem(null)} />
    </div>
  );
};
