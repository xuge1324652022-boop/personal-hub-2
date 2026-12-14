/** 比较课表替换前后的课程集合，为审批预览生成新增、变更和移除摘要。 */

import { DAY_OF_WEEK_LABELS } from '@/features/schedule/scheduleToolsService';
import type { Course, WeekType } from '@/features/schedule/types';
import type { ScheduleReplaceCourseDraft, ScheduleReplaceDiffItem, ScheduleReplaceDiffSummary } from './officeTypes';

function formatWeeksCompact(weeks: number[], weekType: WeekType = 'all'): string {
  if (!weeks || weeks.length === 0) return '未指定周次';
  const sorted = Array.from(new Set(weeks)).sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
    } else {
      ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = sorted[i];
      prev = sorted[i];
    }
  }
  ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
  const suffix = weekType === 'odd' ? '（单周）' : weekType === 'even' ? '（双周）' : '';
  return `第${ranges.join(',')}周${suffix}`;
}

function describeCourseSlot(c: {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  classroom?: string;
  teacher?: string;
  weeks: number[];
  weekType: WeekType;
}): string {
  const day = DAY_OF_WEEK_LABELS[c.dayOfWeek] || `周${c.dayOfWeek}`;
  const room = c.classroom?.trim() ? ` @${c.classroom.trim()}` : '';
  const teacher = c.teacher?.trim() ? ` · ${c.teacher.trim()}` : '';
  return `${day} ${c.startTime}–${c.endTime}${room}${teacher} · ${formatWeeksCompact(c.weeks, c.weekType)}`;
}

export function computeScheduleReplaceDiff(
  existingCourses: Course[],
  proposedCourses: ScheduleReplaceCourseDraft[]
): ScheduleReplaceDiffSummary {
  const activeProposed = proposedCourses.filter((c) => c.selected);
  const remainingExisting = existingCourses.map((c, index) => ({ course: c, used: false, index }));

  const added: ScheduleReplaceDiffItem[] = [];
  const modified: ScheduleReplaceDiffItem[] = [];
  let unchangedCount = 0;

  // 第一趟：先完成全量精确匹配，避免靠前的变更项在模糊匹配阶段抢占靠后未变更的同名课节
  const unmatchedProposed: ScheduleReplaceCourseDraft[] = [];
  for (const next of activeProposed) {
    const normName = next.name.trim().toLowerCase();
    const exactMatch = remainingExisting.find(
      (e) =>
        !e.used &&
        e.course.name.trim().toLowerCase() === normName &&
        e.course.dayOfWeek === next.dayOfWeek &&
        e.course.startTime === next.startTime &&
        e.course.endTime === next.endTime &&
        (e.course.classroom || '').trim() === next.classroom.trim() &&
        (e.course.teacher || '').trim() === next.teacher.trim() &&
        formatWeeksCompact(e.course.weeks, e.course.weekType) ===
          formatWeeksCompact(next.weeks, next.weekType)
    );
    if (exactMatch) {
      exactMatch.used = true;
      unchangedCount += 1;
    } else {
      unmatchedProposed.push(next);
    }
  }

  // 第二趟：对未精确匹配的项执行次优匹配（同名+同星期优先，其次仅同名）
  for (const next of unmatchedProposed) {
    const normName = next.name.trim().toLowerCase();
    const match =
      remainingExisting.find(
        (e) =>
          !e.used &&
          e.course.name.trim().toLowerCase() === normName &&
          e.course.dayOfWeek === next.dayOfWeek
      ) ||
      remainingExisting.find(
        (e) => !e.used && e.course.name.trim().toLowerCase() === normName
      );

    if (match) {
      match.used = true;
      modified.push({
        changeType: 'modified',
        courseName: next.name,
        dayOfWeek: next.dayOfWeek,
        startTime: next.startTime,
        endTime: next.endTime,
        classroom: next.classroom || undefined,
        teacher: next.teacher || undefined,
        weeksSummary: formatWeeksCompact(next.weeks, next.weekType),
        beforeSummary: describeCourseSlot(match.course),
        afterSummary: describeCourseSlot(next),
      });
    } else {
      added.push({
        changeType: 'added',
        courseName: next.name,
        dayOfWeek: next.dayOfWeek,
        startTime: next.startTime,
        endTime: next.endTime,
        classroom: next.classroom || undefined,
        teacher: next.teacher || undefined,
        weeksSummary: formatWeeksCompact(next.weeks, next.weekType),
        afterSummary: describeCourseSlot(next),
      });
    }
  }

  const removed: ScheduleReplaceDiffItem[] = remainingExisting
    .filter((e) => !e.used)
    .map((e) => ({
      changeType: 'removed',
      courseName: e.course.name,
      dayOfWeek: e.course.dayOfWeek,
      startTime: e.course.startTime,
      endTime: e.course.endTime,
      classroom: e.course.classroom || undefined,
      teacher: e.course.teacher || undefined,
      weeksSummary: formatWeeksCompact(e.course.weeks, e.course.weekType),
      beforeSummary: describeCourseSlot(e.course),
    }));

  return { added, modified, removed, unchangedCount };
}
