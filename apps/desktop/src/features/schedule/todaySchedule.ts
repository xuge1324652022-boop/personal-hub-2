/** 按本地日期和学期规则定位今日课程，供概览和晨报使用。 */

import { formatIsoCalendarDate } from '@/shared/dateTime';
import { Course, isValidSemesterStartDate } from './types';

export interface DailyCourseEntry {
  course: Course;
  status: 'ended' | 'ongoing' | 'next' | 'upcoming';
  isSpotlight: boolean;
}

export type AcademicWeekPhase =
  | 'in_progress'
  | 'not_started'
  | 'ended'
  | 'invalid_start_date';

export interface AcademicWeekInfo {
  phase: AcademicWeekPhase;
  /** 当前教学周（仅学期进行中时为 1..totalWeeks；未开学、学期已结束或首周无效时为 null） */
  academicWeek: number | null;
  /** 默认应浏览的周次：进行中=当前教学周，未开学=1，学期已结束=最后一周，首周无效=1 */
  defaultViewingWeek: number;
  /** 学期时区下的当前公历日期 YYYY-MM-DD */
  todayIsoDate: string;
  /** 学期时区下的当前星期几（1=周一 .. 7=周日） */
  todayDayOfWeek: number;
  /** 实际生效的 IANA 时区 */
  timezone: string;
  /** 规范化后的学期总周数 */
  totalWeeks: number;
}

export interface CalendarDateParts {
  year: number;
  month: number;
  day: number;
  isoDate: string;
  dayOfWeek: number; // 1=周一 .. 7=周日
  timezone: string;
}

const DEFAULT_SCHEDULE_TIMEZONE = 'Asia/Shanghai';

let customNowProvider: (() => Date) | null = null;

export function getScheduleNow(): Date {
  return customNowProvider ? customNowProvider() : new Date();
}

export function setScheduleNowProviderForTests(provider: (() => Date) | null): void {
  customNowProvider = provider;
}

function resolveValidTimeZone(timezone?: string): string {
  const candidate = typeof timezone === 'string' && timezone.trim().length > 0
    ? timezone.trim()
    : DEFAULT_SCHEDULE_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: candidate }).format(new Date(0));
    return candidate;
  } catch {
    return DEFAULT_SCHEDULE_TIMEZONE;
  }
}

/**
 * 按指定学期时区提取公历年月日与星期几（1=周一..7=周日），避免宿主系统时区不同或跨午夜算错。
 */
export function getCalendarDatePartsInTimeZone(
  now: Date = getScheduleNow(),
  timezone?: string
): CalendarDateParts {
  const effectiveTz = resolveValidTimeZone(timezone);
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: effectiveTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(now);
  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);
  const day = Number(parts.find((p) => p.type === 'day')?.value);

  const safeYear = Number.isFinite(year) ? year : now.getFullYear();
  const safeMonth = Number.isFinite(month) ? month : now.getMonth() + 1;
  const safeDay = Number.isFinite(day) ? day : now.getDate();

  const utcDay = new Date(Date.UTC(safeYear, safeMonth - 1, safeDay)).getUTCDay();
  const dayOfWeek = utcDay === 0 ? 7 : utcDay;
  const isoDate = formatIsoCalendarDate(safeYear, safeMonth, safeDay);

  return {
    year: safeYear,
    month: safeMonth,
    day: safeDay,
    isoDate,
    dayOfWeek,
    timezone: effectiveTz,
  };
}

/**
 * 统一教学周与学期状态计算（供课表页、scheduleStore 与总览页共用）：
 * - 严格按学期配置时区的公历日期计算；
 * - 区分「当前教学周（academicWeek）」与「默认浏览周（defaultViewingWeek）」；
 * - 学期未开始 -> phase='not_started'，默认浏览第 1 周；
 * - 学期已结束 -> phase='ended'，默认浏览最后一周；
 * - 首周日期缺失或无效 -> phase='invalid_start_date'，默认浏览第 1 周。
 */
export function resolveAcademicWeekInfo(
  startDate: string,
  totalWeeks: number,
  timezone?: string,
  now: Date = getScheduleNow()
): AcademicWeekInfo {
  const safeTotalWeeks = Number.isFinite(totalWeeks) && totalWeeks >= 1 ? Math.floor(totalWeeks) : 20;
  const todayParts = getCalendarDatePartsInTimeZone(now, timezone);

  if (!isValidSemesterStartDate(startDate)) {
    return {
      phase: 'invalid_start_date',
      academicWeek: null,
      defaultViewingWeek: 1,
      todayIsoDate: todayParts.isoDate,
      todayDayOfWeek: todayParts.dayOfWeek,
      timezone: todayParts.timezone,
      totalWeeks: safeTotalWeeks,
    };
  }

  const [startYear, startMonth, startDay] = startDate.trim().split('-').map(Number);
  const startUtcMs = Date.UTC(startYear, startMonth - 1, startDay);
  const todayUtcMs = Date.UTC(todayParts.year, todayParts.month - 1, todayParts.day);
  const diffDays = Math.floor((todayUtcMs - startUtcMs) / 86_400_000);

  if (diffDays < 0) {
    return {
      phase: 'not_started',
      academicWeek: null,
      defaultViewingWeek: 1,
      todayIsoDate: todayParts.isoDate,
      todayDayOfWeek: todayParts.dayOfWeek,
      timezone: todayParts.timezone,
      totalWeeks: safeTotalWeeks,
    };
  }

  const computedWeek = Math.floor(diffDays / 7) + 1;
  if (computedWeek > safeTotalWeeks) {
    return {
      phase: 'ended',
      academicWeek: null,
      defaultViewingWeek: safeTotalWeeks,
      todayIsoDate: todayParts.isoDate,
      todayDayOfWeek: todayParts.dayOfWeek,
      timezone: todayParts.timezone,
      totalWeeks: safeTotalWeeks,
    };
  }

  return {
    phase: 'in_progress',
    academicWeek: computedWeek,
    defaultViewingWeek: computedWeek,
    todayIsoDate: todayParts.isoDate,
    todayDayOfWeek: todayParts.dayOfWeek,
    timezone: todayParts.timezone,
    totalWeeks: safeTotalWeeks,
  };
}

function parseTimeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return -1;
  return h * 60 + m;
}

/**
 * 根据学期第一周周一日期推算当前所在教学周；若不在 1..totalWeeks 范围内则回退到 fallbackWeek
 */
export function resolveCurrentAcademicWeek(
  startDate: string,
  totalWeeks: number,
  fallbackWeek: number,
  now: Date = getScheduleNow(),
  timezone?: string
): number {
  const info = resolveAcademicWeekInfo(startDate, totalWeeks, timezone, now);
  if (info.phase === 'in_progress' && info.academicWeek !== null) {
    return info.academicWeek;
  }
  return fallbackWeek;
}

/**
 * 将今日课程按开始时间升序排列，并突出标记「下一节」（优先尚未开始的下一节课，若今日已无后续待上课程则突出当前进行中的课程）
 */
export function classifyTodayCourses(
  courses: Course[],
  now: Date = getScheduleNow()
): DailyCourseEntry[] {
  const sorted = [...courses].sort(
    (a, b) =>
      a.startTime.localeCompare(b.startTime) ||
      a.endTime.localeCompare(b.endTime) ||
      a.name.localeCompare(b.name, 'zh-CN')
  );

  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  let nextCourseId: string | null = null;
  let ongoingCourseId: string | null = null;

  for (const c of sorted) {
    const startMin = parseTimeToMinutes(c.startTime);
    const endMin = parseTimeToMinutes(c.endTime);
    if (startMin > nowMinutes && nextCourseId === null) {
      nextCourseId = c.id;
    } else if (startMin <= nowMinutes && nowMinutes < endMin && ongoingCourseId === null) {
      ongoingCourseId = c.id;
    }
  }

  const spotlightId = nextCourseId ?? ongoingCourseId;

  return sorted.map((course) => {
    const startMin = parseTimeToMinutes(course.startTime);
    const endMin = parseTimeToMinutes(course.endTime);

    let status: DailyCourseEntry['status'] = 'upcoming';
    if (course.id === nextCourseId) {
      status = 'next';
    } else if (startMin <= nowMinutes && nowMinutes < endMin) {
      status = 'ongoing';
    } else if (endMin <= nowMinutes) {
      status = 'ended';
    }

    return {
      course,
      status,
      isSpotlight: course.id === spotlightId,
    };
  });
}
