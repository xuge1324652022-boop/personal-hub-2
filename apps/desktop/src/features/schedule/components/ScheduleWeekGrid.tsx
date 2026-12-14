/** 按星期和节次把课程定位到当前周网格。 */

import React, { useMemo, useRef } from 'react';
import { APPLE_MOTION, gsap, shouldSkipMotion, useGSAP } from '@/design-system';
import type { Course } from '../types';
import { ScheduleCourseCard } from './ScheduleCourseCard';

export interface WeekDayMeta {
  dayOfWeek: number;
  dayName: string;
  dateStr: string;
  isToday: boolean;
}

interface ScheduleWeekGridProps {
  currentWeek: number;
  /** 翻周方向：1=下一周(从右滑入)，-1=上一周(从左滑入)，0=首次进入(柔和上浮) */
  transitionDirection: -1 | 0 | 1;
  daysWithDates: WeekDayMeta[];
  visibleCourses: Course[];
  draftCourseIds: ReadonlySet<string>;
  onOpenContextMenu: (e: React.MouseEvent, dayOfWeek: number, course: Course | null) => void;
  onViewDetail: (course: Course) => void;
  onEditCourse: (course: Course) => void;
}

/**
 * Apple Calendar 风格 7 天周视图网格：
 * - 按天预分组课程避免弹出浮层时全表重算
 * - 纯 GPU 合成层方向感知水平翻周动画（force3D + killTweensOf 抗连点残影）
 */
export const ScheduleWeekGrid: React.FC<ScheduleWeekGridProps> = React.memo(
  ({
    currentWeek,
    transitionDirection,
    daysWithDates,
    visibleCourses,
    draftCourseIds,
    onOpenContextMenu,
    onViewDetail,
    onEditCourse,
  }) => {
    const gridRef = useRef<HTMLDivElement>(null);

    const coursesByDay = useMemo(() => {
      const grouped = new Map<number, Course[]>();
      for (const course of visibleCourses) {
        const list = grouped.get(course.dayOfWeek);
        if (list) list.push(course);
        else grouped.set(course.dayOfWeek, [course]);
      }
      return grouped;
    }, [visibleCourses]);

    // 方向感知 GPU 60fps 翻周动效（头部日期与 7 列课程卡统一沿物理方向交错滑动）
    useGSAP(
      () => {
        const root = gridRef.current;
        if (!root || shouldSkipMotion()) return;

        const dateNodes = Array.from(root.querySelectorAll<HTMLElement>('[data-schedule-date-anim]'));
        const cards = Array.from(root.querySelectorAll<HTMLElement>('[data-testid="schedule-course-card"]'));
        const empties = Array.from(root.querySelectorAll<HTMLElement>('[data-schedule-empty-anim]'));

        gsap.killTweensOf([...dateNodes, ...cards, ...empties]);

        const isHorizontal = transitionDirection !== 0;
        const slideX = transitionDirection === 1 ? 22 : transitionDirection === -1 ? -22 : 0;
        const slideY = isHorizontal ? 0 : 10;

        if (dateNodes.length > 0 && isHorizontal) {
          gsap.fromTo(
            dateNodes,
            { opacity: 0.35, x: slideX * 0.45, force3D: true },
            {
              opacity: 1,
              x: 0,
              duration: 0.24,
              stagger: { each: 0.012, from: transitionDirection === 1 ? 'start' : 'end' },
              ease: APPLE_MOTION.easePill,
              force3D: true,
              overwrite: 'auto',
              clearProps: 'transform,opacity',
            }
          );
        }

        if (cards.length > 0) {
          gsap.fromTo(
            cards,
            {
              opacity: 0,
              x: slideX,
              y: slideY,
              scale: isHorizontal ? 0.985 : 0.978,
              force3D: true,
            },
            {
              opacity: 1,
              x: 0,
              y: 0,
              scale: 1,
              duration: isHorizontal ? 0.3 : 0.34,
              stagger: {
                each: 0.016,
                amount: 0.14,
                from: transitionDirection === -1 ? 'end' : 'start',
              },
              ease: APPLE_MOTION.easePill,
              force3D: true,
              overwrite: 'auto',
              clearProps: 'transform,opacity,scale',
            }
          );
        }

        if (empties.length > 0 && isHorizontal) {
          gsap.fromTo(
            empties,
            { opacity: 0 },
            {
              opacity: 1,
              duration: 0.22,
              ease: APPLE_MOTION.easeOut,
              overwrite: 'auto',
              clearProps: 'opacity',
            }
          );
        }
      },
      { scope: gridRef, dependencies: [currentWeek] }
    );

    return (
      <div ref={gridRef} className="apple-bento-card overflow-hidden">
        <div className="grid grid-cols-7 border-b border-border/60 text-center bg-foreground/[0.025]">
          {daysWithDates.map((day) => (
            <div
              key={day.dayOfWeek}
              data-testid={`schedule-day-header-${day.dayOfWeek}`}
              data-date={day.dateStr}
              data-is-today={day.isToday ? 'true' : 'false'}
              className={`py-2.5 text-xs font-medium border-r border-border/50 last:border-r-0 min-w-0 transition-colors duration-200 ${
                day.isToday ? 'text-primary bg-primary/[0.06] font-semibold' : 'text-foreground'
              }`}
            >
              <div>{day.dayName}</div>
              <div
                data-schedule-date-anim
                className={`text-[10.5px] font-mono mt-0.5 tabular-nums ${
                  day.isToday ? 'text-primary font-semibold' : 'text-muted-foreground'
                }`}
              >
                {day.isToday ? `${day.dateStr} · 今天` : day.dateStr}
              </div>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 min-h-[480px] divide-x divide-border/50">
          {daysWithDates.map((day) => {
            const dayCourses = coursesByDay.get(day.dayOfWeek) ?? [];

            return (
              <div
                key={day.dayOfWeek}
                data-testid={`schedule-day-column-${day.dayOfWeek}`}
                onContextMenu={(e) => onOpenContextMenu(e, day.dayOfWeek, null)}
                className={`p-2 space-y-2 relative min-w-0 flex flex-col min-h-[480px] cursor-default select-none transition-colors duration-200 ${
                  day.isToday ? 'bg-primary/[0.018]' : ''
                }`}
              >
                {dayCourses.length === 0 ? (
                  <div
                    data-testid={`schedule-empty-day-${day.dayOfWeek}`}
                    data-schedule-empty-anim
                    className="flex-1 flex flex-col items-center justify-center text-[10.5px] text-muted-foreground/40 font-mono py-12"
                  >
                    <span>无课程</span>
                    <span className="text-[9.5px] text-muted-foreground/30 mt-1">右键可新增</span>
                  </div>
                ) : (
                  <>
                    {dayCourses.map((course) => (
                      <ScheduleCourseCard
                        key={course.id}
                        course={course}
                        dayOfWeek={day.dayOfWeek}
                        isDraft={draftCourseIds.has(course.id)}
                        onContextMenu={onOpenContextMenu}
                        onViewDetail={onViewDetail}
                        onEditCourse={onEditCourse}
                      />
                    ))}
                    <div
                      data-testid={`schedule-empty-slot-${day.dayOfWeek}`}
                      className="flex-1 min-h-[40px]"
                    />
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }
);

ScheduleWeekGrid.displayName = 'ScheduleWeekGrid';
