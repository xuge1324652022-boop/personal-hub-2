/** 在网格中展示课程名称、节次和对应操作入口。 */

import React from 'react';
import { Clock, Edit2, Eye, MapPin, User } from 'lucide-react';
import { Course, formatCourseWeeksLabel } from '../types';

export interface ScheduleCourseCardProps {
  course: Course;
  dayOfWeek: number;
  isDraft: boolean;
  onContextMenu: (e: React.MouseEvent, dayOfWeek: number, course: Course) => void;
  onViewDetail: (course: Course) => void;
  onEditCourse: (course: Course) => void;
}

/**
 * 独立记忆化课程卡片组件（GPU 合成层平滑上浮 + 清晰操作区）
 */
export const ScheduleCourseCard: React.FC<ScheduleCourseCardProps> = React.memo(
  ({ course, dayOfWeek, isDraft, onContextMenu, onViewDetail, onEditCourse }) => {
    return (
      <div
        data-testid="schedule-course-card"
        data-course-name={course.name}
        data-course-id={course.id}
        data-day-col={dayOfWeek}
        onContextMenu={(e) => onContextMenu(e, dayOfWeek, course)}
        className={`schedule-course-card p-2.5 rounded-[12px] border border-l-[3px] text-xs space-y-1 min-w-0 cursor-default shadow-xs ${
          isDraft
            ? 'bg-amber-500/[0.08] border-amber-500/30 border-l-amber-500 hover:bg-amber-500/[0.12] hover:border-amber-500/45'
            : 'bg-primary/[0.06] dark:bg-primary/[0.11] border-primary/20 border-l-primary hover:bg-primary/[0.095] dark:hover:bg-primary/[0.16] hover:border-primary/35'
        }`}
      >
        <div className="flex items-start justify-between gap-1">
          <p
            data-testid="schedule-course-name"
            className="font-semibold text-foreground line-clamp-2 leading-snug min-w-0 flex-1"
          >
            {course.name}
          </p>
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              data-testid="schedule-course-detail-btn"
              onClick={() => onViewDetail(course)}
              className="schedule-card-action p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-background/80"
              title="查看该课程详情"
            >
              <Eye className="w-3 h-3" />
            </button>
            <button
              type="button"
              data-testid="schedule-course-edit-btn"
              onClick={() => onEditCourse(course)}
              className="schedule-card-action p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-background/80"
              title="修改该课程时间"
            >
              <Edit2 className="w-3 h-3" />
            </button>
          </div>
        </div>

        <div
          data-testid="schedule-course-time"
          className="flex items-center gap-1 text-[10.5px] text-muted-foreground font-mono tabular-nums"
        >
          <Clock className="w-3 h-3 text-muted-foreground/70 shrink-0" strokeWidth={1.75} />
          <span className="truncate">
            {course.startTime} - {course.endTime}
          </span>
        </div>

        {course.classroom && (
          <div className="flex items-center gap-1 text-[10.5px] text-muted-foreground">
            <MapPin className="w-3 h-3 text-muted-foreground/70 shrink-0" strokeWidth={1.75} />
            <span className="truncate">{course.classroom}</span>
          </div>
        )}

        {course.teacher && (
          <div className="flex items-center gap-1 text-[10.5px] text-muted-foreground">
            <User className="w-3 h-3 text-muted-foreground/70 shrink-0" strokeWidth={1.75} />
            <span className="truncate">{course.teacher}</span>
          </div>
        )}

        <div className="flex items-center gap-1 pt-0.5 flex-wrap">
          {isDraft && (
            <span className="text-[9.5px] px-1.5 rounded-full bg-amber-500/20 text-amber-700 dark:text-amber-300 font-semibold whitespace-nowrap">
              未提交
            </span>
          )}
          {course.weekType === 'odd' && (
            <span className="text-[9.5px] px-1.5 rounded-full bg-blue-500/12 text-blue-700 dark:text-blue-400 font-medium">
              单周
            </span>
          )}
          {course.weekType === 'even' && (
            <span className="text-[9.5px] px-1.5 rounded-full bg-purple-500/12 text-purple-700 dark:text-purple-400 font-medium">
              双周
            </span>
          )}
          <span className="text-[9.5px] text-muted-foreground/75 font-mono tabular-nums">
            {formatCourseWeeksLabel(course.weeks)}
          </span>
        </div>
      </div>
    );
  }
);

ScheduleCourseCard.displayName = 'ScheduleCourseCard';
