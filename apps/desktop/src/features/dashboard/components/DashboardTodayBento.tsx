/** 组合今日课表、待办及首页摘要卡片。 */

import React from 'react';
import {
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  Circle,
  Clock,
  MapPin,
} from 'lucide-react';
import type { Task } from '@personal-hub/contracts';
import type { DailyCourseEntry } from '@/features/schedule/todaySchedule';
import type { OverviewInspectItem } from './DashboardHeroHeader';

interface DashboardTodayBentoProps {
  totalSavedCourses: number;
  effectiveWeek: number;
  timelineCourses: DailyCourseEntry[];
  allPendingTasksCount: number;
  pendingTasks: Task[];
  onNavigate: (path: string) => void;
  onToggleTask: (id: string) => void;
  onInspect: (item: OverviewInspectItem) => void;
}

export const DashboardTodayBento: React.FC<DashboardTodayBentoProps> = ({
  totalSavedCourses,
  effectiveWeek,
  timelineCourses,
  allPendingTasksCount,
  pendingTasks,
  onNavigate,
  onToggleTask,
  onInspect,
}) => {
  return (
    <section className="workspace-today grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* 左侧：今日时间轴课程 */}
      <div
        data-gsap-item
        className="apple-bento-card min-w-0 lg:col-span-7 p-5 sm:p-6 space-y-3.5"
        data-testid="overview-courses-section"
      >
        <div className="flex items-center justify-between pb-2 border-b border-border/60">
          <div className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-foreground">
            <CalendarDays size={15} className="text-rose-500" strokeWidth={1.9} aria-hidden="true" />
            <span>今日课程</span>
            <span className="rounded-full bg-foreground/[0.06] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-muted-foreground">
              {timelineCourses.length}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('/schedule')}
            className="apple-pressable inline-flex items-center gap-1 text-[12.5px] font-medium text-primary hover:opacity-80 transition"
          >
            完整课表
            <ArrowRight size={13} strokeWidth={1.85} aria-hidden="true" />
          </button>
        </div>

        {totalSavedCourses === 0 ? (
          <div className="py-8 text-[13px] text-muted-foreground space-y-2.5 text-center">
            <p>导入学期课表，即可在此自动排列今天的课程时间轴。</p>
            <button
              type="button"
              onClick={() => onNavigate('/schedule')}
              className="apple-pressable text-[12.5px] text-primary font-semibold inline-flex items-center gap-1"
            >
              <span>前往导入课表</span>
              <ArrowRight className="w-3.5 h-3.5" strokeWidth={1.85} />
            </button>
          </div>
        ) : timelineCourses.length === 0 ? (
          <div className="py-8 text-[13px] text-muted-foreground text-center">
            今天（第 {effectiveWeek} 周）没有排课，可专注于重点待办与个人计划。
          </div>
        ) : (
          <div className="divide-y divide-border/60">
            {timelineCourses.map(({ course, status, isSpotlight }) => {
              const openCourseDetail = () => {
                onInspect({
                  type: 'course',
                  title: course.name,
                  subtitle: `${course.startTime} - ${course.endTime} · ${course.classroom || '教室待定'}`,
                  details: [
                    { label: '课程全名', value: course.name },
                    { label: '上课时段', value: `${course.startTime} - ${course.endTime}` },
                    { label: '上课教室', value: course.classroom || '未设定' },
                    { label: '任课教师', value: course.teacher || '未设定' },
                    { label: '排课周次', value: `第 ${effectiveWeek} 周` },
                    {
                      label: '课次状态',
                      value: status === 'ended' ? '已结束' : status === 'ongoing' ? '进行中' : '待上课',
                    },
                  ],
                });
              };

              if (isSpotlight) {
                return (
                  <div
                    key={course.id}
                    data-testid="overview-next-course"
                    className="p-3.5 my-1.5 rounded-[14px] bg-primary/[0.06] dark:bg-primary/[0.12] border border-primary/20 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1.5 text-xs font-mono font-semibold text-primary">
                        <Clock className="w-3.5 h-3.5" strokeWidth={1.85} />
                        <span>
                          {course.startTime} - {course.endTime}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-primary text-primary-foreground shadow-sm">
                          {status === 'ongoing' ? '当前进行中' : '下一节'}
                        </span>
                        <button
                          type="button"
                          data-testid="overview-course-detail-btn"
                          onClick={openCourseDetail}
                          className="text-[11.5px] text-primary hover:underline font-medium px-1.5 py-0.5 rounded"
                        >
                          查看详情
                        </button>
                      </div>
                    </div>

                    <div
                      className="text-[15px] font-semibold text-foreground leading-snug cursor-pointer hover:text-primary transition"
                      onClick={openCourseDetail}
                    >
                      {course.name}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground/80">
                      <span className="inline-flex items-center gap-1 font-medium">
                        <MapPin className="w-3.5 h-3.5 text-muted-foreground" strokeWidth={1.75} />
                        <span>{course.classroom || '教室待补充'}</span>
                      </span>
                      {course.teacher && <span className="text-muted-foreground">· {course.teacher}</span>}
                    </div>
                  </div>
                );
              }

              const isEnded = status === 'ended';
              return (
                <div
                  key={course.id}
                  data-testid="overview-course-item"
                  className={`py-3 px-1 flex items-start justify-between gap-3 ${
                    isEnded ? 'opacity-60' : ''
                  }`}
                >
                  <div
                    className="min-w-0 space-y-0.5 cursor-pointer hover:opacity-80 transition"
                    onClick={openCourseDetail}
                  >
                    <p className="text-[13.5px] font-medium text-foreground truncate">{course.name}</p>
                    <p className="text-xs text-muted-foreground truncate">
                      {course.classroom || '教室待定'}
                      {course.teacher ? ` · ${course.teacher}` : ''}
                    </p>
                  </div>
                  <div className="text-right shrink-0 space-y-0.5">
                    <div className="text-xs font-mono tabular-nums text-foreground/85">
                      {course.startTime} - {course.endTime}
                    </div>
                    <div className="flex items-center justify-end gap-1.5">
                      <span className="text-[11px] text-muted-foreground">
                        {isEnded ? '已结束' : status === 'ongoing' ? '进行中' : '待上课'}
                      </span>
                      <button
                        type="button"
                        data-testid="overview-course-detail-btn"
                        onClick={openCourseDetail}
                        className="text-[11px] text-primary hover:underline font-medium ml-1"
                      >
                        详情
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 右侧：重点待办 */}
      <div
        data-gsap-item
        className="apple-bento-card min-w-0 lg:col-span-5 p-5 sm:p-6 space-y-3.5"
        data-testid="overview-tasks-section"
      >
        <div className="flex items-center justify-between pb-2 border-b border-border/60">
          <div className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-foreground">
            <CheckCircle2 size={15} className="text-emerald-500" strokeWidth={1.9} aria-hidden="true" />
            <span>重点待办</span>
            <span className="rounded-full bg-foreground/[0.06] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-muted-foreground">
              {allPendingTasksCount}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('/tasks')}
            className="apple-pressable inline-flex items-center gap-1 text-[12.5px] font-medium text-primary hover:opacity-80 transition"
          >
            全部待办
            <ArrowRight size={13} strokeWidth={1.85} aria-hidden="true" />
          </button>
        </div>

        {pendingTasks.length === 0 ? (
          <div className="py-8 text-[13px] text-muted-foreground text-center">
            暂无待办事项，今日任务已全部清空。
          </div>
        ) : (
          <div className="divide-y divide-border/60">
            {pendingTasks.map((t) => {
              const openTaskDetail = () => {
                onInspect({
                  type: 'task',
                  title: t.title,
                  subtitle: t.dueDate ? `截止 ${t.dueDate}` : '无截止日期',
                  details: [
                    { label: '待办标题', value: t.title },
                    { label: '当前状态', value: t.status === 'done' ? '已完成' : '进行中' },
                    {
                      label: '优先级',
                      value: t.priority === 'urgent' ? '紧急' : t.priority === 'high' ? '高优' : '普通',
                    },
                    { label: '截止日期', value: t.dueDate || '未设定' },
                    { label: '任务描述', value: t.description || '无详细描述' },
                  ],
                });
              };

              return (
                <div
                  key={t.id}
                  data-testid="overview-task-item"
                  className="py-3 px-1 flex items-center justify-between gap-3 group"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => onToggleTask(t.id)}
                      aria-label={`完成待办 ${t.title}`}
                      className="apple-pressable text-muted-foreground hover:text-emerald-500 transition shrink-0"
                    >
                      <Circle className="w-4 h-4" strokeWidth={1.85} />
                    </button>
                    <div
                      className="min-w-0 cursor-pointer hover:opacity-80 transition"
                      onClick={openTaskDetail}
                    >
                      <p className="text-[13.5px] font-medium text-foreground truncate">{t.title}</p>
                      {t.dueDate && (
                        <p className="text-[11px] text-muted-foreground mt-0.5 font-mono tabular-nums">
                          截止 {t.dueDate}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`text-[11px] px-2 py-0.5 rounded-full font-medium shrink-0 ${
                        t.priority === 'urgent'
                          ? 'bg-red-500/12 text-red-600 dark:text-red-400'
                          : t.priority === 'high'
                          ? 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
                          : 'bg-foreground/[0.05] text-muted-foreground'
                      }`}
                    >
                      {t.priority === 'urgent'
                        ? '紧急'
                        : t.priority === 'high'
                        ? '高优'
                        : t.priority === 'low'
                        ? '低'
                        : '中'}
                    </span>
                    <button
                      type="button"
                      data-testid="overview-task-detail-btn"
                      onClick={openTaskDetail}
                      className="text-[11px] text-primary hover:underline font-medium"
                    >
                      详情
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
};
