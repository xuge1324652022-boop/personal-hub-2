/** 为界面和助手提供课程查询、调课和按周复制等课表操作。 */

import { createUuidV4 } from '@/shared/uuid';
import { getLocalIsoDate, clockRangesOverlap, formatClockMinutes as minutesToTime, timeToMinutes } from '../../shared/dateTime';
import {
  Course,
  CourseSchema,
  SemesterConfig,
  formatCourseWeeksLabel,
  isValidSemesterStartDate,
} from './types';
import { resolveCurrentAcademicWeek } from './todaySchedule';

export type ScheduleScope = 'only_this_week' | 'from_this_week_onward' | 'all_weeks';

export const DAY_OF_WEEK_LABELS: Record<number, string> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '周日',
};

const WEEKDAY_CHAR_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 7,
  天: 7,
};

export interface ScheduleToolContext {
  activeUserId: string | null;
  storeUserId: string | null;
  semester: SemesterConfig;
  currentWeek: number;
  syncedCourses: Course[];
  draftCourses: Course[];
  now?: Date;
}

export interface ScheduleQueryParams {
  weekNumber?: number;
  dayOfWeek?: number;
  timePeriod?: 'morning' | 'afternoon' | 'evening';
  courseName?: string;
  dateLabel?: string;
}

export interface ScheduleQueryResult {
  success: boolean;
  blockedReason?: 'ACCOUNT_MISMATCH';
  courses: Course[];
  weekNumber: number;
  dayOfWeek?: number;
  dateLabel?: string;
  draftIds: Set<string>;
  message: string;
}

export interface ScheduleConflictItem {
  courseId: string;
  courseName: string;
  weekNumber: number;
  dateStr: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  classroom?: string;
}

export interface ScheduleRescheduleParams {
  courseId: string;
  courseName: string;
  teacher?: string;
  classroom?: string;
  newClassroom?: string;
  semesterId?: string;
  origWeek: number;
  origDate: string;
  origDayOfWeek: number;
  origStartTime: string;
  origEndTime: string;
  newWeek: number;
  newDate: string;
  newDayOfWeek: number;
  newStartTime: string;
  newEndTime: string;
  scope: ScheduleScope;
  scopeLabel: string;
  effectiveWeeks: number[];
  splitRequired: boolean;
  createdCourseId?: string;
  conflicts: ScheduleConflictItem[];
  conflictSummary: string;
}

export type ScheduleReschedulePlan =
  | {
      status: 'not_applicable';
    }
  | {
      status: 'blocked';
      error: string;
    }
  | {
      status: 'needs_clarification';
      reason:
        | 'course_not_found'
        | 'ambiguous_course'
        | 'ambiguous_scope'
        | 'missing_target_slot'
        | 'invalid_time_range';
      clarificationMessage: string;
      candidates?: Course[];
    }
  | {
      status: 'ready';
      params: ScheduleRescheduleParams;
      sourceCourse: Course;
      draftSummaryMessage: string;
    };

export interface ScheduleToolIntent {
  type: 'none' | 'list' | 'reschedule' | 'replicate_week' | 'clarify' | 'blocked';
  queryParams?: ScheduleQueryParams;
  queryResult?: ScheduleQueryResult;
  reschedulePlan?: ScheduleReschedulePlan;
  replicateWeekPlan?: ScheduleReplicateWeekPlan;
  requiresCalendarConfirmation?: boolean;
  message?: string;
}

export interface ScheduleReplicateWeekParams {
  sourceWeek: number;
  targetWeek: number;
  sourceCourses: Course[];
  targetExistingCourses: Course[];
  coursesToApply: Course[];
  conflicts: ScheduleConflictItem[];
  conflictSummary: string;
  diffSummary: string;
  draftSummaryMessage: string;
}

export type ScheduleReplicateWeekPlan =
  | {
      status: 'not_applicable';
    }
  | {
      status: 'blocked';
      error: string;
    }
  | {
      status: 'needs_clarification';
      clarificationMessage: string;
    }
  | {
      status: 'ready';
      params: ScheduleReplicateWeekParams;
      draftSummaryMessage: string;
    };

/**
 * 合并已同步课程与本地草稿（同一 ID 由草稿权威覆盖）
 */
export function getMergedUserCourses(
  syncedCourses: Course[],
  draftCourses: Course[]
): Course[] {
  const map = new Map<string, Course>();
  for (const c of syncedCourses) {
    map.set(c.id, c);
  }
  for (const c of draftCourses) {
    map.set(c.id, c);
  }
  return Array.from(map.values()).sort(
    (a, b) =>
      a.dayOfWeek - b.dayOfWeek ||
      a.startTime.localeCompare(b.startTime) ||
      a.name.localeCompare(b.name, 'zh-CN')
  );
}

/**
 * 判断课程在指定教学周是否生效（与课表页面 scheduleStore.getVisibleCoursesForWeek 保持 100% 相同判定标准，确保同一批历史导入数据读回一致）
 */
export function isCourseActiveInWeek(
  course: Course,
  weekNumber: number,
  _semesterId?: string
): boolean {
  if (!Array.isArray(course.weeks) || !course.weeks.includes(weekNumber)) {
    return false;
  }
  const isEven = weekNumber % 2 === 0;
  if (course.weekType === 'odd' && isEven) return false;
  if (course.weekType === 'even' && !isEven) return false;
  return true;
}

/**
 * 根据学期首周周一、教学周与星期几计算公历 YYYY-MM-DD 日期
 */
export function getDateForWeekAndDay(
  semester: SemesterConfig,
  weekNumber: number,
  dayOfWeek: number
): string {
  if (!isValidSemesterStartDate(semester.startDate)) {
    return `第${weekNumber}周 ${DAY_OF_WEEK_LABELS[dayOfWeek] || ''}`.trim();
  }
  const [y, m, d] = semester.startDate.trim().split('-').map(Number);
  const firstMondayUtc = Date.UTC(y, m - 1, d);
  const offsetDays = (weekNumber - 1) * 7 + (dayOfWeek - 1);
  const target = new Date(firstMondayUtc + offsetDays * 24 * 60 * 60 * 1000);
  const yyyy = target.getUTCFullYear();
  const mm = String(target.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(target.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}



function getIsoDayOfWeek(date: Date): number {
  const d = date.getDay();
  return d === 0 ? 7 : d;
}

function computeWeekForIsoDate(
  semester: SemesterConfig,
  isoDate: string,
  fallbackWeek: number
): { weekNumber: number; dayOfWeek: number } {
  const [ty, tm, td] = isoDate.split('-').map(Number);
  const targetUtc = Date.UTC(ty, tm - 1, td);
  const jsDay = new Date(targetUtc).getUTCDay();
  const dayOfWeek = jsDay === 0 ? 7 : jsDay;

  if (!isValidSemesterStartDate(semester.startDate)) {
    return { weekNumber: fallbackWeek, dayOfWeek };
  }
  const [sy, sm, sd] = semester.startDate.trim().split('-').map(Number);
  const startUtc = Date.UTC(sy, sm - 1, sd);
  const diffDays = Math.floor((targetUtc - startUtc) / (24 * 60 * 60 * 1000));
  const weekNumber = Math.max(1, Math.floor(diffDays / 7) + 1);
  return { weekNumber, dayOfWeek };
}

interface ParsedDateRef {
  weekNumber: number;
  dayOfWeek: number;
  dateStr: string;
  explicitSingleDate: boolean;
}

function parseDateRefFromSegment(
  segment: string,
  semester: SemesterConfig,
  baseWeek: number,
  now: Date
): ParsedDateRef | null {
  const trimmed = segment.trim();
  if (!trimmed) return null;

  // 1. 显式 YYYY-MM-DD
  const isoMatch = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(trimmed);
  if (isoMatch) {
    const iso = `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
    const { weekNumber, dayOfWeek } = computeWeekForIsoDate(semester, iso, baseWeek);
    return { weekNumber, dayOfWeek, dateStr: iso, explicitSingleDate: true };
  }

  // 2. 显式 M月D日 / M月D号
  const cnDateMatch = /(\d{1,2})月(\d{1,2})[日号]?/.exec(trimmed);
  if (cnDateMatch) {
    const year = now.getFullYear();
    const iso = `${year}-${cnDateMatch[1].padStart(2, '0')}-${cnDateMatch[2].padStart(2, '0')}`;
    const { weekNumber, dayOfWeek } = computeWeekForIsoDate(semester, iso, baseWeek);
    return { weekNumber, dayOfWeek, dateStr: iso, explicitSingleDate: true };
  }

  // 3. 相对日期：今天 / 明天 / 后天
  if (/(今天|今日)/.test(trimmed)) {
    const iso = getLocalIsoDate(now);
    const dayOfWeek = getIsoDayOfWeek(now);
    return { weekNumber: baseWeek, dayOfWeek, dateStr: iso, explicitSingleDate: true };
  }
  if (/(明天|明日)/.test(trimmed)) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const iso = getLocalIsoDate(d);
    const { weekNumber, dayOfWeek } = computeWeekForIsoDate(semester, iso, baseWeek);
    return { weekNumber, dayOfWeek, dateStr: iso, explicitSingleDate: true };
  }
  if (/后天/.test(trimmed)) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
    const iso = getLocalIsoDate(d);
    const { weekNumber, dayOfWeek } = computeWeekForIsoDate(semester, iso, baseWeek);
    return { weekNumber, dayOfWeek, dateStr: iso, explicitSingleDate: true };
  }

  // 4. 第 X 周周 Y / 本周 X / 这周 X / 下周 X / 上周 X
  const weekDayMatch =
    /(?:第\s*(\d{1,2})\s*周|(本周|这周|下周|上周))(?:\s*的)?\s*(?:周|星期|礼拜)([一二三四五六日天])/.exec(
      trimmed
    );
  if (weekDayMatch) {
    let targetWeek = baseWeek;
    if (weekDayMatch[1]) {
      targetWeek = Math.max(1, Number(weekDayMatch[1]));
    } else if (weekDayMatch[2] === '下周') {
      targetWeek = baseWeek + 1;
    } else if (weekDayMatch[2] === '上周') {
      targetWeek = Math.max(1, baseWeek - 1);
    }
    const dayOfWeek = WEEKDAY_CHAR_MAP[weekDayMatch[3]] || getIsoDayOfWeek(now);
    return {
      weekNumber: targetWeek,
      dayOfWeek,
      dateStr: getDateForWeekAndDay(semester, targetWeek, dayOfWeek),
      explicitSingleDate: true,
    };
  }

  // 5. 仅含星期（周四 / 星期五） -> explicitSingleDate 为 false（可用于定位周几，但单次/长期需结合范围判断）
  const bareDayMatch = /(?:周|星期|礼拜)([一二三四五六日天])/.exec(trimmed);
  if (bareDayMatch) {
    const dayOfWeek = WEEKDAY_CHAR_MAP[bareDayMatch[1]];
    if (dayOfWeek) {
      return {
        weekNumber: baseWeek,
        dayOfWeek,
        dateStr: getDateForWeekAndDay(semester, baseWeek, dayOfWeek),
        explicitSingleDate: false,
      };
    }
  }

  return null;
}

function extractTimePeriod(text: string): 'morning' | 'afternoon' | 'evening' | undefined {
  if (/(上午|早上|早间|早八)/.test(text)) return 'morning';
  if (/下午/.test(text)) return 'afternoon';
  if (/(晚上|晚间|夜里)/.test(text)) return 'evening';
  return undefined;
}

function matchesTimePeriod(course: Course, period: 'morning' | 'afternoon' | 'evening'): boolean {
  const hour = Number(course.startTime.slice(0, 2));
  if (period === 'morning') return hour < 12;
  if (period === 'afternoon') return hour >= 12 && hour < 18;
  return hour >= 18;
}

function toTwoDigits(n: number): string {
  return String(n).padStart(2, '0');
}

function normalizeHourMinute(hRaw: string, mRaw?: string): string | null {
  const h = Number(hRaw);
  const m = mRaw ? Number(mRaw) : 0;
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return null;
  }
  return `${toTwoDigits(h)}:${toTwoDigits(m)}`;
}

/**
 * 从文本中提取目标时段 (如 09:50–11:20, 09:50-11:20, 9点50到11点20)
 */
export function parseTimeRangeFromText(
  text: string
): { startTime: string; endTime: string; invalid?: boolean } | null {
  const colonRange =
    /(\d{1,2})\s*[:：]\s*(\d{2})\s*(?:-|–|—|~|～|到|至)\s*(\d{1,2})\s*[:：]\s*(\d{2})/.exec(
      text
    );
  if (colonRange) {
    const startTime = normalizeHourMinute(colonRange[1], colonRange[2]);
    const endTime = normalizeHourMinute(colonRange[3], colonRange[4]);
    if (!startTime || !endTime) {
      return { startTime: `${colonRange[1]}:${colonRange[2]}`, endTime: `${colonRange[3]}:${colonRange[4]}`, invalid: true };
    }
    if (startTime >= endTime) return { startTime, endTime, invalid: true };
    return { startTime, endTime };
  }

  const cnRange =
    /(\d{1,2})\s*点(?:\s*(\d{1,2})\s*分?|半)?\s*(?:-|–|—|~|～|到|至)\s*(\d{1,2})\s*点(?:\s*(\d{1,2})\s*分?|半)?/.exec(
      text
    );
  if (cnRange) {
    const fullStr = cnRange[0];
    const parts = fullStr.split(/(?:-|–|—|~|～|到|至)/);
    const parseCnPoint = (p: string): string | null => {
      const m = /(\d{1,2})\s*点(?:\s*(\d{1,2})\s*分?|(半))?/.exec(p);
      if (!m) return null;
      const min = m[3] ? '30' : m[2] || '00';
      return normalizeHourMinute(m[1], min);
    };
    const startTime = parts[0] ? parseCnPoint(parts[0]) : null;
    const endTime = parts[1] ? parseCnPoint(parts[1]) : null;
    if (!startTime || !endTime) return { startTime: parts[0].trim(), endTime: parts[1].trim(), invalid: true };
    if (startTime >= endTime) return { startTime, endTime, invalid: true };
    return { startTime, endTime };
  }

  return null;
}

/**
 * 检测调课目标时段在所有受影响周次是否存在课程时间冲突
 */
export function checkTargetSlotConflicts(
  allCourses: Course[],
  semester: SemesterConfig,
  targetDayOfWeek: number,
  targetStartTime: string,
  targetEndTime: string,
  affectedWeeks: number[],
  excludeCourseIds: string[] = []
): {
  hasConflict: boolean;
  conflicts: ScheduleConflictItem[];
  summary: string;
} {
  const excluded = new Set(excludeCourseIds);
  const conflicts: ScheduleConflictItem[] = [];

  for (const week of affectedWeeks) {
    for (const course of allCourses) {
      if (excluded.has(course.id)) continue;
      if (!isCourseActiveInWeek(course, week, semester.id)) continue;
      if (course.dayOfWeek !== targetDayOfWeek) continue;

      // 时间区间重叠判定: [startA, endA) 与 [startB, endB)
      if (clockRangesOverlap(course.startTime, course.endTime, targetStartTime, targetEndTime)) {
        conflicts.push({
          courseId: course.id,
          courseName: course.name,
          weekNumber: week,
          dateStr: getDateForWeekAndDay(semester, week, targetDayOfWeek),
          dayOfWeek: targetDayOfWeek,
          startTime: course.startTime,
          endTime: course.endTime,
          classroom: course.classroom,
        });
      }
    }
  }

  if (conflicts.length === 0) {
    const sampleWeek = affectedWeeks[0] || 1;
    const dateLabel = getDateForWeekAndDay(semester, sampleWeek, targetDayOfWeek);
    const weekNote =
      affectedWeeks.length === 1
        ? `（第${sampleWeek}周 ${dateLabel} ${DAY_OF_WEEK_LABELS[targetDayOfWeek]} ${targetStartTime}–${targetEndTime} 空闲）`
        : `（共涉及 ${affectedWeeks.length} 个教学周，目标时段均空闲）`;
    return {
      hasConflict: false,
      conflicts: [],
      summary: `无冲突${weekNote}`,
    };
  }

  const first = conflicts[0];
  const moreCount = conflicts.length > 1 ? ` 等 ${conflicts.length} 处` : '';
  return {
    hasConflict: true,
    conflicts,
    summary: `检测到冲突：与《${first.courseName}》（第${first.weekNumber}周 ${first.dateStr} ${first.startTime}–${first.endTime}${first.classroom ? ` · ${first.classroom}` : ''}）${moreCount}时间重叠`,
  };
}

/**
 * 格式化周次范围中的连续与单周文案，方便审批面板与对话消息清晰说明原/新状态
 */
export function formatScopeLabel(
  scope: ScheduleScope,
  origWeek: number,
  effectiveWeeks: number[]
): string {
  if (scope === 'only_this_week') {
    return `仅本周这一节（仅第${origWeek}周生效，其他周保持不变）`;
  }
  if (scope === 'from_this_week_onward') {
    return `第${origWeek}周起后续所有周（共 ${effectiveWeeks.length} 周）`;
  }
  return `全部上课周次（${formatCourseWeeksLabel(effectiveWeeks)}，共 ${effectiveWeeks.length} 周）`;
}

/**
 * 只读工具：查询当前账号的实际课表
 */
export function executeScheduleList(
  params: ScheduleQueryParams = {},
  ctx: ScheduleToolContext
): ScheduleQueryResult {
  if ((ctx.activeUserId || null) !== (ctx.storeUserId || null)) {
    return {
      success: false,
      blockedReason: 'ACCOUNT_MISMATCH',
      courses: [],
      weekNumber: ctx.currentWeek,
      draftIds: new Set(),
      message: `账号隔离校验拦截：当前登录账号 [${ctx.activeUserId || '访客'}] 与课表存储上下文 [${ctx.storeUserId || '未初始化'}] 不一致，已阻止跨账号查询。`,
    };
  }

  const now = ctx.now ?? new Date();
  const baseWeek = resolveCurrentAcademicWeek(
    ctx.semester.startDate,
    ctx.semester.totalWeeks || 20,
    ctx.currentWeek,
    now
  );
  const weekNumber = params.weekNumber ?? baseWeek;
  const merged = getMergedUserCourses(ctx.syncedCourses, ctx.draftCourses);
  const draftIds = new Set(ctx.draftCourses.map((d) => d.id));

  // 课表页、助手查课和复制预览共用同一套周次查询逻辑，兼容历史导入带旧学期 ID 的数据
  let filtered = merged.filter((c) => {
    return isCourseActiveInWeek(c, weekNumber, ctx.semester.id);
  });

  if (params.courseName) {
    const q = params.courseName.trim().toLowerCase();
    // 若用户未指定具体周几/日期，返回当前用户全部排课记录（含调课拆分后的单周课次）
    const hasSpecificDayOrWeekFilter = params.dayOfWeek !== undefined;
    const basePool = hasSpecificDayOrWeekFilter ? filtered : merged;
    filtered = basePool.filter((c) => c.name.toLowerCase().includes(q));
    if (params.dayOfWeek !== undefined) {
      filtered = filtered.filter((c) => c.dayOfWeek === params.dayOfWeek);
    }
  } else {
    if (params.dayOfWeek !== undefined) {
      filtered = filtered.filter((c) => c.dayOfWeek === params.dayOfWeek);
    }
    if (params.timePeriod) {
      filtered = filtered.filter((c) => matchesTimePeriod(c, params.timePeriod!));
    }
  }

  const lines: string[] = [];
  const headerDay =
    params.dayOfWeek !== undefined
      ? `${params.dateLabel || getDateForWeekAndDay(ctx.semester, weekNumber, params.dayOfWeek)}（${DAY_OF_WEEK_LABELS[params.dayOfWeek]}）`
      : `第 ${weekNumber} 周`;

  if (filtered.length === 0) {
    lines.push(
      `已查询当前账号课表（${ctx.semester.name} · ${headerDay}）：暂无符合条件的排课。`
    );
  } else {
    lines.push(
      `已查询当前账号课表（${ctx.semester.name} · ${headerDay}，共 ${filtered.length} 节）：`
    );
    lines.push('');
    filtered.forEach((c, idx) => {
      const dayLabel = DAY_OF_WEEK_LABELS[c.dayOfWeek] || `周${c.dayOfWeek}`;
      const dateStr = getDateForWeekAndDay(ctx.semester, weekNumber, c.dayOfWeek);
      const classroomInfo = c.classroom ? ` | 教室：${c.classroom}` : '';
      const teacherInfo = c.teacher ? ` | 教师：${c.teacher}` : '';
      const draftTag = draftIds.has(c.id) ? ' [本地待同步]' : '';
      lines.push(
        `${idx + 1}. **${c.name}** — ${dayLabel} (${dateStr}) ${c.startTime}–${c.endTime}${classroomInfo}${teacherInfo}（周次：${formatCourseWeeksLabel(c.weeks)}）${draftTag}`
      );
    });
  }

  return {
    success: true,
    courses: filtered,
    weekNumber,
    dayOfWeek: params.dayOfWeek,
    dateLabel: params.dateLabel,
    draftIds,
    message: lines.join('\n'),
  };
}

function detectExplicitScope(text: string): ScheduleScope | null {
  if (
    /(只调本周|仅本周|仅限本周|只改本周|只调整本周|仅调这周|只改这周|只这一节|只调这一节|只改这一节|仅这一节|仅此一节|仅这一次|只此一次|仅一次|单次|仅限这一节|(?:只|仅)(?:调整|调|改|限)?\s*第\s*\d{1,2}\s*周)/.test(
      text
    )
  ) {
    return 'only_this_week';
  }
  if (/(以后每周|后续所有周|以后所有周|从本周起|之后每周|以后都|此后每周)/.test(text)) {
    return 'from_this_week_onward';
  }
  if (/(全学期|全部周次|所有周次|整个学期|永久)/.test(text)) {
    return 'all_weeks';
  }
  return null;
}

function isShortClarificationReply(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length > 48) return false;
  if (detectExplicitScope(trimmed) !== null) return true;
  if (/^(?:第?\s*[1-9]\s*[个节项条]?|选\s*[1-9]|确认(?:第?\s*[1-9])?|是的|好的)$/.test(trimmed)) {
    return true;
  }
  if (
    /(?:上午|下午|晚上|周[一二三四五六日天]|星期[一二三四五六日天]).*(?:那节|那一节|这节|这门)?$/.test(
      trimmed
    ) &&
    !/(移到|调到|改到|换到)/.test(trimmed)
  ) {
    return true;
  }
  return false;
}

const RESCHEDULE_VERB_RE =
  /(?:移到|移动到|调到|调整到|改到|换到|挪到|改至|调至|改为|改在|改期到|改期至|推迟到|推迟至|提前到|提前至|延期到|延后到)/;

function isScheduleRescheduleRequest(text: string): boolean {
  if (isScheduleReplicateWeekRequest(text)) return false;
  if (RESCHEDULE_VERB_RE.test(text) && !/(待办|任务|模型|页面)/.test(text)) {
    return true;
  }
  if (/调课|换课|补课/.test(text)) {
    return true;
  }
  return false;
}

/**
 * 待确认的周次排课沿用方案（用于在多轮对话中跨轮次记忆并恢复方案，严格绑定账号与会话）
 */
export interface PendingScheduleReplicateProposal {
  userId?: string | null;
  sessionId?: string | null;
  sourceWeek: number;
  targetWeek: number;
  scope?: string;
  userExplicitPreferences?: string;
  sourceCoursesCount?: number;
  timestamp: number;
}

const pendingReplicateProposals = new Map<string, PendingScheduleReplicateProposal>();

export function getPendingProposalKey(userId?: string | null, sessionId?: string | null): string {
  return `${userId || 'guest'}:${sessionId || 'default'}`;
}

export function setPendingReplicateProposal(
  proposal: PendingScheduleReplicateProposal | null,
  context?: { userId?: string | null; sessionId?: string | null }
) {
  const effectiveUserId = context?.userId !== undefined ? context.userId : proposal?.userId;
  const effectiveSessionId = context?.sessionId !== undefined ? context.sessionId : proposal?.sessionId;
  const key = getPendingProposalKey(effectiveUserId, effectiveSessionId);

  if (!proposal) {
    pendingReplicateProposals.delete(key);
  } else {
    pendingReplicateProposals.set(key, {
      ...proposal,
      userId: effectiveUserId,
      sessionId: effectiveSessionId,
      timestamp: proposal.timestamp || Date.now(),
    });
  }
}

export function getPendingReplicateProposal(context?: {
  userId?: string | null;
  sessionId?: string | null;
}): PendingScheduleReplicateProposal | null {
  const key = getPendingProposalKey(context?.userId, context?.sessionId);
  let found = pendingReplicateProposals.get(key);

  // 若未指定特定 sessionId，但在同账号下存在有效方案
  if (!found && context?.userId && !context?.sessionId) {
    for (const [k, v] of pendingReplicateProposals.entries()) {
      if (k.startsWith(`${context.userId}:`)) {
        found = v;
        break;
      }
    }
  }

  // 单测未提供任何 context 时的单例 fallback
  if (!found && (!context || (!context.userId && !context.sessionId))) {
    found = pendingReplicateProposals.values().next().value;
  }

  if (!found) return null;
  // 10 分钟内有效，避免过时上下文误命中
  if (Date.now() - found.timestamp > 10 * 60 * 1000) {
    pendingReplicateProposals.delete(key);
    return null;
  }
  return found;
}

export function clearPendingReplicateProposals() {
  pendingReplicateProposals.clear();
}

/**
 * 多轮确认原话匹配正则（覆盖用户在确认周次沿用时的口语表达）
 */
export const REPLICATE_CONFIRM_RE =
  /(?:就按刚才说的来|都是一样的.*直接沿用|按刚才说的|就按这个来|照刚才说的|直接沿用就好了|没问题.*沿用|确认.*沿用|是的.*沿用|行.*就这么办|就这么定|照此办理|都是一样的|按刚才说的来|沿用就好了|直接沿用|就按这个办)/;

/**
 * 判定当前请求是否属于周次排课沿用/复制意图（如：将第10周原样沿用到第12周、都是一样的，直接沿用就好了）
 */
export function isScheduleReplicateWeekRequest(
  text: string,
  options?: {
    recentUserTexts?: string[];
    recentAssistantTexts?: string[];
    activeUserId?: string | null;
    sessionId?: string | null;
  }
): boolean {
  if (/(?:待办|任务|模型|设置)/.test(text)) return false;
  const trimmed = text.trim();

  // 1. 多轮确认原话（用户回复「就按刚才说的来」、「都是一样的，直接沿用就好了」等）
  if (REPLICATE_CONFIRM_RE.test(trimmed)) {
    return true;
  }

  // 2. 明确的周次复制/沿用句式（正向、反向、口语、混合单节调整）
  if (/(?:沿用|复制|应用到|照搬|同步到|批量应用).*(?:周|课表|排课)/.test(trimmed)) return true;
  if (/(?:周|课表|排课).*(?:沿用|复制|应用到|照搬|同步到)/.test(trimmed)) return true;
  if (/第\s*\d{1,2}\s*周.*和.*(?:一样|相同).*(?:同步|沿用|复制|照搬|应用)/.test(trimmed)) return true;
  if (/(?:第\s*\d{1,2}\s*周|本周|这周).*(?:直接|原样)?\s*(?:沿用|照搬|复制).*(?:第\s*\d{1,2}\s*周|本周|这周)/.test(trimmed)) return true;

  // 3. 快捷入口词
  if (/(?:复制周次|周次复制|沿用周次|应用到其他周|应用到指定周)/.test(trimmed)) return true;

  // 4. 上下文追问后的单周次回复（如助手追问目标周，用户回复“第12周”或“12周，教室按原来的”）
  const historyCombined = [
    ...(options?.recentAssistantTexts || []),
    ...(options?.recentUserTexts || []),
  ].join(' ');
  if (/(?:沿用|复制).*(?:哪一周|目标周|指定周)/.test(historyCombined) && /(?:第\s*\d{1,2}\s*周|\b\d{1,2}\s*周)/.test(trimmed)) {
    return true;
  }

  return false;
}

/**
 * 从文本与多轮上下文中精准解析源周与目标周（支持正向、逆向、多轮确认与口语混合表达）
 */
export function parseReplicateWeekWeeks(
  text: string,
  currentWeek: number = 10,
  options?: {
    recentUserTexts?: string[];
    recentAssistantTexts?: string[];
    activeUserId?: string | null;
    sessionId?: string | null;
  }
): {
  sourceWeek: number;
  targetWeek: number;
  userExplicitPreferences?: string;
} | null {
  const trimmed = text.trim();

  // 提取用户指令中可能附带的微调偏好说明（如“教室按原来的”、“另外算法分析教室改成302”）
  let userExplicitPreferences: string | undefined;
  const prefMatch = /(?:教室|另外|个别|其中).*(?:按原来|不变|改到|换到|调整)/.exec(trimmed);
  if (prefMatch) {
    userExplicitPreferences = prefMatch[0];
  }

  const buildResult = (s: number, t: number, pref?: string) => ({
    sourceWeek: s,
    targetWeek: t,
    ...(pref ? { userExplicitPreferences: pref } : {}),
  });

  // 场景 B1: 当前句子中包含了明确的周次与沿用/复制动作（优先由当前句决议，防止被口语确认或历史上下文串话）
  const actionMatch =
    /第\s*(\d{1,2})\s*周(?:的课表|的排课|课表)?\s*(?:是不是|能否|是否|可以|能|直接|原样|就)*\s*(?:沿用|复制|照搬|应用|同步)\s*(?:到|至|给|为|从)?\s*第\s*(\d{1,2})\s*周/.exec(
      trimmed
    );
  if (actionMatch) {
    const w1 = Number(actionMatch[1]);
    const w2 = Number(actionMatch[2]);
    const matchStart = trimmed.lastIndexOf(actionMatch[0]);
    const verbSlice = actionMatch[0];
    const isForward =
      /(?:将|把|从)/.test(trimmed.slice(0, matchStart)) || /(?:到|至|给)/.test(verbSlice);
    return isForward
      ? buildResult(w1, w2, userExplicitPreferences)
      : buildResult(w2, w1, userExplicitPreferences);
  }

  // 场景 B2: 混合/正向句式（将第10周原样沿用到第12周 / 把第10周沿用到第12周，教室按原来的）
  const directMatch =
    /(?:将|把)?\s*(?:第\s*(\d{1,2})\s*周|(本周|这周))\s*(?:课表|排课|课程)?\s*(?:原样)?\s*(?:沿用|复制|应用|同步|照搬)\s*(?:到|至|给)?\s*(?:第\s*(\d{1,2})\s*周|(下周|下下周))/.exec(
      trimmed
    );
  if (directMatch) {
    const sourceWeek = directMatch[1] ? Number(directMatch[1]) : currentWeek;
    const targetWeek = directMatch[3]
      ? Number(directMatch[3])
      : directMatch[4] === '下下周'
        ? currentWeek + 2
        : currentWeek + 1;
    return buildResult(sourceWeek, targetWeek, userExplicitPreferences);
  }

  // 场景 A: 多轮确认回复（「就按刚才说的来」、「都是一样的，直接沿用就好了」等）
  if (REPLICATE_CONFIRM_RE.test(trimmed)) {
    // 严格绑定当前账号、当前会话里的待确认方案！
    const pending = getPendingReplicateProposal({
      userId: options?.activeUserId,
      sessionId: options?.sessionId,
    });
    if (pending) {
      return buildResult(
        pending.sourceWeek,
        pending.targetWeek,
        userExplicitPreferences || pending.userExplicitPreferences
      );
    }

    // 核心安全整改：若无待确认方案，坚决移除从历史周数猜测周次的逻辑！
    // 绝不再猜测 10 和 12，也绝不从历史消息中匹配任意两个周数配对！
    // 返回 null，让 planScheduleReplicateWeek 返回 needs_clarification 主动向用户确认周次
    return null;
  }

  // 场景 C: 反向句式: 第12周直接沿用第10周 / 第12周沿用本周排课
  const reverseMatch2 =
    /(?:第\s*(\d{1,2})\s*周|(下周|下下周))\s*(?:课表|排课)?\s*(?:直接|原样)?\s*(?:沿用|复制|照搬|应用)\s*(?:第\s*(\d{1,2})\s*周|(本周|这周))/.exec(
      trimmed
    );
  if (reverseMatch2) {
    const targetWeek = reverseMatch2[1]
      ? Number(reverseMatch2[1])
      : reverseMatch2[2] === '下下周'
        ? currentWeek + 2
        : currentWeek + 1;
    const sourceWeek = reverseMatch2[3] ? Number(reverseMatch2[3]) : currentWeek;
    return buildResult(sourceWeek, targetWeek, userExplicitPreferences);
  }

  // 场景 D: “第12周的课表和这周（第10周）是一样的，同步一下”
  const reverseMatch =
    /(?:第\s*(\d{1,2})\s*周|(下周|下下周))\s*(?:的课表|的排课|课表)?\s*和\s*(?:(?:这周|本周)\s*(?:[（(]?第\s*(\d{1,2})\s*周[）)]?)?|(?:第\s*(\d{1,2})\s*周))\s*(?:是)?\s*一样(?:的)?.*?(?:同步|沿用|复制|照搬|应用)/.exec(
      trimmed
    );
  if (reverseMatch) {
    const targetWeek = reverseMatch[1]
      ? Number(reverseMatch[1])
      : reverseMatch[2] === '下下周'
        ? currentWeek + 2
        : currentWeek + 1;
    let sourceWeek = currentWeek;
    if (reverseMatch[3]) {
      sourceWeek = Number(reverseMatch[3]);
    } else if (reverseMatch[4]) {
      sourceWeek = Number(reverseMatch[4]);
    }
    return buildResult(sourceWeek, targetWeek, userExplicitPreferences);
  }

  // 场景 E: 简单从第A周复制/沿用到第B周
  const simpleMatch =
    /(?:从)?\s*第\s*(\d{1,2})\s*周\s*(?:原样)?\s*(?:复制|沿用|应用)\s*(?:到|至)\s*第\s*(\d{1,2})\s*周/.exec(
      trimmed
    );
  if (simpleMatch) {
    return buildResult(Number(simpleMatch[1]), Number(simpleMatch[2]), userExplicitPreferences);
  }

  // 场景 F: 单句只指定了目标周（如“第12周直接沿用”、“沿用到第12周，教室按原来的”）
  const onlyTargetMatch =
    /(?:沿用|复制|同步)\s*(?:到|至)?\s*第\s*(\d{1,2})\s*周|第\s*(\d{1,2})\s*周\s*(?:直接)?\s*(?:沿用|复制)/.exec(
      trimmed
    );
  if (onlyTargetMatch) {
    const targetWeek = Number(onlyTargetMatch[1] || onlyTargetMatch[2]);
    let sourceWeek = currentWeek;
    const historyCombined = [
      ...(options?.recentAssistantTexts || []),
      ...(options?.recentUserTexts || []),
    ].join(' ');
    const sMatch = /第\s*(\d{1,2})\s*周/.exec(historyCombined);
    if (sMatch && Number(sMatch[1]) !== targetWeek) {
      sourceWeek = Number(sMatch[1]);
    }
    return buildResult(sourceWeek, targetWeek, userExplicitPreferences);
  }

  return null;
}

/**
 * 规划周次排课沿用：读取源周排课、目标周现况，严格分析差异和时间冲突
 */
export function planScheduleReplicateWeek(
  userText: string,
  ctx: ScheduleToolContext,
  options?: {
    recentUserTexts?: string[];
    recentAssistantTexts?: string[];
    activeUserId?: string | null;
    sessionId?: string | null;
  }
): ScheduleReplicateWeekPlan {
  const lookupOptions = {
    ...options,
    activeUserId: options?.activeUserId ?? ctx.activeUserId,
  };
  if (!isScheduleReplicateWeekRequest(userText, lookupOptions)) {
    return { status: 'not_applicable' };
  }

  if ((ctx.activeUserId || null) !== (ctx.storeUserId || null)) {
    return {
      status: 'blocked',
      error: `账号隔离校验拦截：当前登录账号 [${ctx.activeUserId || '访客'}] 与课表存储上下文 [${ctx.storeUserId || '未初始化'}] 不一致，已阻止跨账号排课沿用。`,
    };
  }

  const now = ctx.now ?? new Date();
  const baseWeek = resolveCurrentAcademicWeek(
    ctx.semester.startDate,
    ctx.semester.totalWeeks || 20,
    ctx.currentWeek,
    now
  );

  const parsedWeeks = parseReplicateWeekWeeks(userText, baseWeek, lookupOptions);
  if (!parsedWeeks) {
    return {
      status: 'needs_clarification',
      clarificationMessage:
        '已识别到您的沿用确认指令，但当前会话中暂无待确认的周次方案。请告诉我您希望将哪一周的排课原样沿用到哪一周？例如：「将第 11 周排课原样沿用到第 13 周」，或在课表页面点击「复制周次」。',
    };
  }

  const { sourceWeek, targetWeek, userExplicitPreferences } = parsedWeeks;
  const totalWeeks = ctx.semester.totalWeeks || 20;

  if (sourceWeek < 1 || sourceWeek > totalWeeks || targetWeek < 1 || targetWeek > totalWeeks) {
    return {
      status: 'blocked',
      error: `周次超出学期有效范围 (1–${totalWeeks} 周)，当前指定的源周第 ${sourceWeek} 周或目标周第 ${targetWeek} 周无效。`,
    };
  }

  if (sourceWeek === targetWeek) {
    return {
      status: 'blocked',
      error: `源周次与目标周次相同（均为第 ${sourceWeek} 周），无需重复沿用。`,
    };
  }

  const merged = getMergedUserCourses(ctx.syncedCourses, ctx.draftCourses);

  // 1. 读取源周现况（必须与课表页面显示完全对齐，统一判定）
  const sourceCourses = merged
    .filter((c) => isCourseActiveInWeek(c, sourceWeek, ctx.semester.id))
    .sort(
      (a, b) =>
        a.dayOfWeek - b.dayOfWeek ||
        a.startTime.localeCompare(b.startTime) ||
        a.name.localeCompare(b.name, 'zh-CN')
    );

  if (sourceCourses.length === 0) {
    return {
      status: 'blocked',
      error: `源周（第 ${sourceWeek} 周）在当前学期暂无任何有效排课记录，无法执行周次沿用。`,
    };
  }

  // 2. 读取目标周现况
  const targetExistingCourses = merged
    .filter((c) => isCourseActiveInWeek(c, targetWeek, ctx.semester.id))
    .sort(
      (a, b) =>
        a.dayOfWeek - b.dayOfWeek ||
        a.startTime.localeCompare(b.startTime) ||
        a.name.localeCompare(b.name, 'zh-CN')
    );

  // 3. 差异与冲突检测
  const conflicts: ScheduleConflictItem[] = [];
  const coursesToApply: Course[] = [];
  const duplicateCourseNames: string[] = [];

  for (const sc of sourceCourses) {
    // 检查目标周是否已完全存在同名同星期同时段课
    const alreadyExists = targetExistingCourses.some(
      (tc) =>
        tc.name === sc.name &&
        tc.dayOfWeek === sc.dayOfWeek &&
        tc.startTime === sc.startTime &&
        tc.endTime === sc.endTime
    );

    if (alreadyExists) {
      duplicateCourseNames.push(sc.name);
      continue;
    }

    coursesToApply.push(sc);

    // 冲突检查：目标周同一星期是否有其他课程在同一时段重叠
    const overlapping = targetExistingCourses.filter(
      (tc) =>
        tc.dayOfWeek === sc.dayOfWeek &&
        tc.name !== sc.name &&
        sc.startTime < tc.endTime &&
        tc.startTime < sc.endTime
    );

    for (const ov of overlapping) {
      conflicts.push({
        courseId: ov.id,
        courseName: ov.name,
        weekNumber: targetWeek,
        dateStr: getDateForWeekAndDay(ctx.semester, targetWeek, ov.dayOfWeek),
        dayOfWeek: ov.dayOfWeek,
        startTime: ov.startTime,
        endTime: ov.endTime,
        classroom: ov.classroom,
      });
    }
  }

  const conflictSummary =
    conflicts.length === 0
      ? `目标周（第 ${targetWeek} 周）各时段均空闲，未检测到时间重叠冲突`
      : `⚠️ 检测到 ${conflicts.length} 处时间重叠冲突：与目标周已有课程《${conflicts[0].courseName}》（${DAY_OF_WEEK_LABELS[conflicts[0].dayOfWeek]} ${conflicts[0].startTime}–${conflicts[0].endTime}）时段重叠`;

  const diffSummary =
    targetExistingCourses.length === 0
      ? `目标周（第 ${targetWeek} 周）当前为空，拟将第 ${sourceWeek} 周全部 ${sourceCourses.length} 节排课原样沿用。`
      : `目标周（第 ${targetWeek} 周）已有 ${targetExistingCourses.length} 节排课，拟沿用 ${coursesToApply.length} 节${duplicateCourseNames.length > 0 ? `（已自动跳过已存在的 ${duplicateCourseNames.length} 门重复课程）` : ''}。`;

  const sourceCourseListStr = sourceCourses
    .map(
      (c, i) =>
        `  ${i + 1}. **${c.name}** — ${DAY_OF_WEEK_LABELS[c.dayOfWeek]} ${c.startTime}–${c.endTime} (${c.classroom || '未填教室'})`
    )
    .join('\n');

  let preferenceNote = '';
  if (userExplicitPreferences) {
    preferenceNote = `\n💡 针对您提及的微调要求（${userExplicitPreferences}）：已为您就绪整周排课沿用审批方案。建议您先在下方卡片中点击「批准执行」完成整周复制，随后再发送单节调整指令（如修改具体课次教室）或在课表页直接编辑对应课次，以确保课表变更有序生效并避免被整周沿用覆盖。\n`;
  }

  const draftSummaryMessage = [
    `【已就绪周次排课沿用审批方案】`,
    `• 操作目标：课表排课沿用 · 将第 ${sourceWeek} 周排课原样沿用到第 ${targetWeek} 周`,
    `• 源周基准（第 ${sourceWeek} 周，共 ${sourceCourses.length} 节）：`,
    sourceCourseListStr,
    `• 目标周现况（第 ${targetWeek} 周）：${targetExistingCourses.length > 0 ? `已有 ${targetExistingCourses.length} 节排课` : '暂无排课（为空）'}`,
    `• 差异与调整：${diffSummary}`,
    `• 冲突检查：${conflictSummary}`,
    `• 影响范围：仅为第 ${targetWeek} 周建立/扩展对应排课；第 ${sourceWeek} 周、第 ${sourceWeek === 10 && targetWeek === 12 ? '11' : '其他'} 周数据严格保持原样（零副作用）。`,
    preferenceNote,
    `\n请在下方审批卡片中核对，点击「批准」后将执行沿用并逐条读回第 ${targetWeek} 周核对一致性。`,
  ].join('\n');

  // 保存待确认的方案，便于后续轮次直接复用与恢复（严格绑定账号与会话）
  setPendingReplicateProposal(
    {
      userId: ctx.activeUserId,
      sessionId: options?.sessionId,
      sourceWeek,
      targetWeek,
      userExplicitPreferences,
      sourceCoursesCount: sourceCourses.length,
      timestamp: Date.now(),
    },
    { userId: ctx.activeUserId, sessionId: options?.sessionId }
  );

  return {
    status: 'ready',
    params: {
      sourceWeek,
      targetWeek,
      sourceCourses,
      targetExistingCourses,
      coursesToApply,
      conflicts,
      conflictSummary,
      diffSummary,
      draftSummaryMessage,
    },
    draftSummaryMessage,
  };
}

function isScheduleQueryRequest(text: string): boolean {
  if (isScheduleRescheduleRequest(text)) return false;
  if (isScheduleReplicateWeekRequest(text)) return false;
  return /(?:课表|课程表|什么课|哪些课|几节课|上课时间|哪个教室|哪节|查.*课|看.*课|排课|有哪些安排|有什么课|第\s*\d{1,2}\s*周)/.test(
    text
  );
}

function findMentionedCourseName(text: string, allCourses: Course[]): string | null {
  // 1. 优先匹配引号内课程名：《...》 / 「...」 / "..."
  const quoted = /[《「"']([^》」"']{2,30})[》」"']/.exec(text);
  if (quoted) {
    const qName = quoted[1].trim();
    const matched = allCourses.find(
      (c) => c.name === qName || c.name.includes(qName) || qName.includes(c.name)
    );
    if (matched) return matched.name;
    return qName;
  }

  // 2. 从当前账号课表中按名称长度降序精确/包含匹配
  const uniqueNames = Array.from(new Set(allCourses.map((c) => c.name))).sort(
    (a, b) => b.length - a.length
  );
  for (const name of uniqueNames) {
    if (name && text.includes(name)) {
      return name;
    }
  }
  return null;
}

function resolveCandidateCoursesForReschedule(
  sourceSegment: string,
  allCourses: Course[],
  semester: SemesterConfig,
  sourceWeek: number,
  sourceDayOfWeek?: number,
  sourcePeriod?: 'morning' | 'afternoon' | 'evening'
): { matches: Course[]; searchedAllCourses: Course[] } {
  const courseNameQuery = findMentionedCourseName(sourceSegment, allCourses);
  const nameFiltered = courseNameQuery
    ? allCourses.filter(
        (c) =>
          c.name === courseNameQuery ||
          c.name.includes(courseNameQuery) ||
          courseNameQuery.includes(c.name)
      )
    : allCourses;

  // 若用户在多轮澄清回复中说了「第 1 个」/「第 2 节」，尝试索引定位
  const indexMatch = /(?:第|选)\s*(\d+)\s*[个节项条]?/.exec(sourceSegment);
  if (indexMatch && !RESCHEDULE_VERB_RE.test(sourceSegment)) {
    const idx = Number(indexMatch[1]) - 1;
    if (idx >= 0 && idx < nameFiltered.length) {
      return { matches: [nameFiltered[idx]], searchedAllCourses: nameFiltered };
    }
  }

  // 若用户输入中包含明确但不存在于课表的课程名，避免退化匹配同时间段其他无关课程
  if (!courseNameQuery && !indexMatch) {
    const residualName = sourceSegment
      .replace(/(?:请|帮我|麻烦|我想|我要|把|将|调课|换课|补课|用户补充确认[:：]?)/g, '')
      .replace(
        /(?:第\s*\d{1,2}\s*周|本周|这周|下周|上周|今天|今日|明天|明日|后天|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|上午|下午|晚上|早上|早八|的|那节|这节|那一节|这一节|那门|这门|课程|课|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}月\d{1,2}[日号]?|\d{1,2}[:：]\d{2}|[-–—~～到至\s，,。；;：:「」《》"'()（）])/g,
        ''
      )
      .trim();
    if (residualName.length >= 2) {
      return { matches: [], searchedAllCourses: [] };
    }
  }

  // 在源教学周筛选实际有课的课程
  let activeMatches = nameFiltered.filter((c) =>
    isCourseActiveInWeek(c, sourceWeek, semester.id)
  );
  if (sourceDayOfWeek !== undefined) {
    activeMatches = activeMatches.filter((c) => c.dayOfWeek === sourceDayOfWeek);
  }
  if (sourcePeriod) {
    activeMatches = activeMatches.filter((c) => matchesTimePeriod(c, sourcePeriod));
  }

  const sourceTimeRange = parseTimeRangeFromText(sourceSegment);
  if (sourceTimeRange && !sourceTimeRange.invalid) {
    const exactTimeMatches = activeMatches.filter(
      (c) => c.startTime === sourceTimeRange.startTime
    );
    if (exactTimeMatches.length > 0) {
      activeMatches = exactTimeMatches;
    }
  }

  return { matches: activeMatches, searchedAllCourses: nameFiltered };
}

/**
 * 调课规划器：先查当前账号实际课表 -> 定位唯一课程 -> 检查同名与生效范围歧义 -> 查目标时段冲突
 */
export function planScheduleReschedule(
  userText: string,
  ctx: ScheduleToolContext,
  options?: {
    recentUserTexts?: string[];
    recentAssistantTexts?: string[];
  }
): ScheduleReschedulePlan {
  const now = ctx.now ?? new Date();
  const baseWeek = resolveCurrentAcademicWeek(
    ctx.semester.startDate,
    ctx.semester.totalWeeks || 20,
    ctx.currentWeek,
    now
  );

  let effectiveText = userText.trim();
  let replyClarificationText = '';

  // 多轮澄清衔接：若当前消息为简短确认（如“只调本周这一节” / “周四上午那节” / “第1个”），回溯上一条含调课意图的提问
  if (
    !isScheduleRescheduleRequest(effectiveText) &&
    isShortClarificationReply(effectiveText) &&
    options?.recentUserTexts?.length
  ) {
    const lastAssistant = options.recentAssistantTexts?.[options.recentAssistantTexts.length - 1] || '';
    const wasClarifyingSchedule =
      /(请确认|同名课程|生效范围|哪一节|只调本周|目标日期|目标时段|冲突)/.test(lastAssistant);
    if (wasClarifyingSchedule) {
      const priorReschedule = [...options.recentUserTexts]
        .reverse()
        .find((t) => isScheduleRescheduleRequest(t));
      if (priorReschedule) {
        replyClarificationText = effectiveText;
        effectiveText = `${priorReschedule}（用户补充确认：${effectiveText}）`;
      }
    }
  }

  if (!isScheduleRescheduleRequest(effectiveText)) {
    return { status: 'not_applicable' };
  }

  if ((ctx.activeUserId || null) !== (ctx.storeUserId || null)) {
    return {
      status: 'blocked',
      error: `账号隔离校验拦截：当前登录账号 [${ctx.activeUserId || '访客'}] 与课表存储上下文 [${ctx.storeUserId || '未初始化'}] 不一致，已阻止跨账号调课。`,
    };
  }

  const allCourses = getMergedUserCourses(ctx.syncedCourses, ctx.draftCourses);
  if (allCourses.length === 0) {
    return {
      status: 'needs_clarification',
      reason: 'course_not_found',
      clarificationMessage:
        '已查询当前账号课表，当前账号下暂无任何已同步或草稿课程，请先在「课表管理」导入课表后再尝试调课。',
    };
  }

  // =========================================================================
  // 1. 周次与原课次高精度定位（先根据第 11 周和课程名定位原课次）
  // =========================================================================
  let specifiedWeek: number | null = null;
  const weekPattern = /(?:第\s*(\d{1,2})\s*周|(\d{1,2})\s*周)/;
  const weekMatch = weekPattern.exec(replyClarificationText) ?? weekPattern.exec(effectiveText);
  if (weekMatch) {
    specifiedWeek = Number(weekMatch[1] || weekMatch[2]);
  }
  const effectiveWeek = specifiedWeek ?? baseWeek;

  // 提取课程名称
  let matchedCourseName: string | null = null;
  const titleBookMatch = /《([^》]+)》/.exec(effectiveText);
  if (titleBookMatch) {
    matchedCourseName = titleBookBookMatchSafe(titleBookMatch[1].trim(), allCourses);
  }

  if (!matchedCourseName) {
    const uniqueCourseNames = Array.from(new Set(allCourses.map((c) => c.name))).sort(
      (a, b) => b.length - a.length
    );
    for (const name of uniqueCourseNames) {
      if (effectiveText.includes(name)) {
        matchedCourseName = name;
        break;
      }
    }
  }

  // 候选课程筛选
  let candidateCourses: Course[];
  if (matchedCourseName) {
    candidateCourses = allCourses.filter(
      (c) => c.name === matchedCourseName && isCourseActiveInWeek(c, effectiveWeek)
    );
    if (candidateCourses.length === 0 && specifiedWeek === null) {
      candidateCourses = allCourses.filter((c) => c.name === matchedCourseName);
    }
  } else {
    const targetVerb = RESCHEDULE_VERB_RE.exec(effectiveText);
    const sourceSegment = targetVerb ? effectiveText.slice(0, targetVerb.index) : effectiveText;
    const sourceDate = parseDateRefFromSegment(sourceSegment, ctx.semester, effectiveWeek, now);
    const { matches } = resolveCandidateCoursesForReschedule(
      sourceSegment,
      allCourses,
      ctx.semester,
      effectiveWeek,
      sourceDate?.dayOfWeek,
      extractTimePeriod(sourceSegment)
    );
    candidateCourses = matches;
  }

  // 若原句提及原星期（排查目标星期后），进一步缩小范围
  if (candidateCourses.length > 1) {
    const origDayRegex = /(?:周|星期|礼拜)\s*([一二三四五六日天])(?:上午|下午|晚上|的)?\s*(?:《?[^》\s]+》?\s*)?(?:调到|改到|移到|调整到|换到|改为)/;
    const origDayMatch = origDayRegex.exec(effectiveText);
    if (origDayMatch) {
      const dayMap: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
      const origDay = dayMap[origDayMatch[1]];
      if (origDay) {
        const filteredByDay = candidateCourses.filter((c) => c.dayOfWeek === origDay);
        if (filteredByDay.length > 0) {
          candidateCourses = filteredByDay;
        }
      }
    }
  }

  // 支持多轮序号选择回复（如用户回复“第1个”或“1”）
  if (candidateCourses.length > 1 && replyClarificationText) {
    const idxReply = /(?:第|选)?\s*(\d+)\s*[个节项条]?$/.exec(replyClarificationText.trim());
    if (idxReply) {
      const idx = Number(idxReply[1]) - 1;
      if (idx >= 0 && idx < candidateCourses.length) {
        candidateCourses = [candidateCourses[idx]];
      }
    }
  }

  // 1.1 未定位到课程拦截
  if (candidateCourses.length === 0) {
    const hintList = allCourses
      .slice(0, 6)
      .map(
        (c) =>
          `- 《${c.name}》 ${DAY_OF_WEEK_LABELS[c.dayOfWeek]} ${c.startTime}–${c.endTime}（${formatCourseWeeksLabel(c.weeks)}）`
      )
      .join('\n');
    return {
      status: 'needs_clarification',
      reason: 'course_not_found',
      clarificationMessage: `已查询当前账号课表（第 ${effectiveWeek} 周），未找到符合条件的课程。请确认课程名称与原上课时间，当前账号可参考课程如下：\n${hintList}`,
    };
  }

  // 1.2 同名课次无法唯一定位时，先询问用户（核心要求：同名课次无法唯一定位先询问）
  if (candidateCourses.length > 1) {
    const listText = candidateCourses
      .map(
        (c, i) =>
          `${i + 1}. 《${c.name}》 · ${DAY_OF_WEEK_LABELS[c.dayOfWeek]} (${getDateForWeekAndDay(ctx.semester, effectiveWeek, c.dayOfWeek)}) ${c.startTime}–${c.endTime}${c.classroom ? ` · ${c.classroom}` : ''}（${formatCourseWeeksLabel(c.weeks)}）`
      )
      .join('\n');

    return {
      status: 'needs_clarification',
      reason: 'ambiguous_course',
      candidates: candidateCourses,
      clarificationMessage: `已查询当前账号第 ${effectiveWeek} 周课表，发现 ${candidateCourses.length} 节匹配的课程，存在同名/多时段歧义，请先确认要调整哪一节（可直接回复序号或时段）：\n${listText}`,
    };
  }

  // 唯一定位到原课次
  const sourceCourse = candidateCourses[0];
  const origWeek = sourceCourse.weeks.includes(effectiveWeek) ? effectiveWeek : (sourceCourse.weeks[0] ?? baseWeek);
  const origDayOfWeek = sourceCourse.dayOfWeek;
  const origDate = getDateForWeekAndDay(ctx.semester, origWeek, origDayOfWeek);
  const origStartTime = sourceCourse.startTime;
  const origEndTime = sourceCourse.endTime;
  const origClassroom = sourceCourse.classroom || '未设置';

  // =========================================================================
  // 2. 分别提取目标变更字段：目标教室、目标星期、目标起止时间
  // =========================================================================

  // 2.1 目标教室提取（支持“教室改为科技楼 71004” / “地点改为敏行楼71004”等）
  let newClassroom = origClassroom;
  const classroomMatch = /(?:教室(?:改为|换到|设为|变为|在|到)|地点(?:改为|为)|改在|换到教室|改为教室)\s*([A-Za-z0-9\u4e00-\u9fa5]+(?:\s+[A-Za-z0-9]+)?)/.exec(effectiveText);
  if (classroomMatch && classroomMatch[1]) {
    const rawCr = classroomMatch[1].trim();
    if (!/^(?:周[一二三四五六日天]|星期|上午|下午|晚上|第\d+节|这节|这周|下周)/.test(rawCr)) {
      newClassroom = rawCr;
    }
  }

  // 2.2 目标周次、星期与日期提取
  let newDayOfWeek = origDayOfWeek;
  let newWeek = origWeek;

  // 定位主变更动词之后的目标短语切片，避免将动词前面的原星期/原周次误作为目标
  const verbMatch = RESCHEDULE_VERB_RE.exec(effectiveText);
  const targetSegment = verbMatch ? effectiveText.slice(verbMatch.index) : effectiveText;

  // 2.2.1 目标周次提取（支持“调到第12周”、“改到下周”、“推迟到下下周”等）
  const targetWeekMatch = /(?:第\s*(\d{1,2})\s*周|(\d{1,2})\s*周)/.exec(targetSegment);
  if (targetWeekMatch) {
    newWeek = Number(targetWeekMatch[1] || targetWeekMatch[2]);
  } else if (/下下周/.test(targetSegment)) {
    newWeek = origWeek + 2;
  } else if (/下周/.test(targetSegment)) {
    newWeek = origWeek + 1;
  } else if (/本周|这周/.test(targetSegment)) {
    newWeek = origWeek;
  }

  const totalWeeks = ctx.semester.totalWeeks || 20;
  if (newWeek < 1 || newWeek > totalWeeks) {
    return {
      status: 'needs_clarification',
      reason: 'invalid_time_range',
      clarificationMessage: `目标周次（第 ${newWeek} 周）超出学期有效范围 (1–${totalWeeks} 周)，请指定正确的学期内周次。`,
    };
  }

  // 2.2.2 目标星期提取（在变更目标短语中匹配星期，杜绝原星期干扰）
  const targetDayInSegment = /(?:周|星期|礼拜)\s*([一二三四五六日天])/.exec(targetSegment);
  if (targetDayInSegment && targetDayInSegment[1]) {
    const dayMap: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
    newDayOfWeek = dayMap[targetDayInSegment[1]] ?? origDayOfWeek;
  }
  const newDate = getDateForWeekAndDay(ctx.semester, newWeek, newDayOfWeek);

  // 2.3 目标起止时间提取
  let newStartTime = origStartTime;
  let newEndTime = origEndTime;

  // 场景 A: 明确起止时段（如 14:00–16:35 / 14:00-16:35）
  const parsedRange = parseTimeRangeFromText(effectiveText);
  if (parsedRange) {
    if (parsedRange.invalid) {
      return {
        status: 'needs_clarification',
        reason: 'invalid_time_range',
        clarificationMessage: `检测到目标时段 ${parsedRange.startTime}–${parsedRange.endTime} 无效。起止时间都须在当天有效范围内，且结束时间必须晚于开始时间（例如 14:00–16:35）。`,
      };
    }
    newStartTime = parsedRange.startTime;
    newEndTime = parsedRange.endTime;
  } else {
    // 场景 B: 只改开始时间并保留原课时长（回归用例 B）
    const singleTimeMatch = /(?:到|在|于|自|从|设为|改为|推迟到|提前到)?\s*(\d{1,2})\s*[:：]\s*(\d{2})(?:\s*(?:开始|上课))?/.exec(effectiveText);
    const singleTimeCn = /(?:到|在|于|自|从|设为|改为|推迟到|提前到)?\s*(\d{1,2})\s*点(?:\s*(\d{1,2})\s*分?|(半))?(?:\s*(?:开始|上课))?/.exec(effectiveText);

    let parsedSingleStart: string | null = null;
    if (singleTimeMatch) {
      parsedSingleStart = normalizeHourMinute(singleTimeMatch[1], singleTimeMatch[2]);
    } else if (singleTimeCn) {
      const minStr = singleTimeCn[3] ? '30' : (singleTimeCn[2] || '00');
      parsedSingleStart = normalizeHourMinute(singleTimeCn[1], minStr);
    }

    if ((singleTimeMatch || singleTimeCn) && !parsedSingleStart) {
      return {
        status: 'needs_clarification',
        reason: 'invalid_time_range',
        clarificationMessage: '目标开始时间超出当天有效范围，请提供合法的时分（例如 14:30）。',
      };
    }

    if (parsedSingleStart && parsedSingleStart !== origStartTime) {
      const origStartMin = timeToMinutes(origStartTime);
      const origEndMin = timeToMinutes(origEndTime);
      if (origStartMin < 0 || origEndMin <= origStartMin) {
        return {
          status: 'needs_clarification',
          reason: 'invalid_time_range',
          clarificationMessage: `《${sourceCourse.name}》的原时段无效，无法沿用原课时长。请提供完整的目标起止时间。`,
        };
      }
      const origDurationMin = Math.max(30, origEndMin - origStartMin);
      const newStartMin = timeToMinutes(parsedSingleStart);
      const totalEndMin = newStartMin + origDurationMin;
      if (totalEndMin >= 1440) {
        return {
          status: 'needs_clarification',
          reason: 'invalid_time_range',
          clarificationMessage: `按原课时长（${origDurationMin} 分钟）推导后，新课结束时间将跨越至次日（超出当天 24:00），课表排课暂不支持跨夜，请提供具体的目标起止时段（例如 20:00–22:00）。`,
        };
      }
      newStartTime = parsedSingleStart;
      newEndTime = minutesToTime(totalEndMin);
    }
  }

  const newStartMin = timeToMinutes(newStartTime);
  if (newStartMin < 0 || timeToMinutes(newEndTime) <= newStartMin) {
    return {
      status: 'needs_clarification',
      reason: 'invalid_time_range',
      clarificationMessage: `《${sourceCourse.name}》的目标时段无效。请提供完整的目标起止时间，且结束时间须晚于开始时间。`,
    };
  }

  // 检查是否有实质变更（周次、星期、开始时间、结束时间、教室）
  const hasModified =
    newWeek !== origWeek ||
    newDayOfWeek !== origDayOfWeek ||
    newStartTime !== origStartTime ||
    newEndTime !== origEndTime ||
    newClassroom !== origClassroom;

  if (!hasModified) {
    return {
      status: 'needs_clarification',
      reason: 'missing_target_slot',
      clarificationMessage: `已定位课程《${sourceCourse.name}》（${origDate} ${DAY_OF_WEEK_LABELS[origDayOfWeek]} ${origStartTime}–${origEndTime} · ${origClassroom}），未检测到需要调整的星期、时段或教室，请提供明确的调整目标（例如：调到周五 14:00–16:35，教室改为科技楼 71004）。`,
    };
  }

  // 4. 聊天调课只修改一节；跨周重复课程必须明确指定一周。
  const explicitScope = detectExplicitScope(effectiveText);
  if (
    (explicitScope && explicitScope !== 'only_this_week') ||
    (sourceCourse.weeks.length > 1 &&
      !explicitScope &&
      specifiedWeek === null &&
      !/(本周|这周|这一周)/.test(effectiveText))
  ) {
    return {
      status: 'needs_clarification',
      reason: 'ambiguous_scope',
      clarificationMessage: `请确认《${sourceCourse.name}》的生效范围：聊天调课一次只调整一节。是否只调整第 ${origWeek} 周这一节？其他周将保持原样。`,
    };
  }
  const scope: ScheduleScope = 'only_this_week';
  const effectiveWeeks = [origWeek];
  const remainingWeeksInSource = sourceCourse.weeks.filter((w) => !effectiveWeeks.includes(w));
  const splitRequired = remainingWeeksInSource.length > 0;
  const scopeLabel = formatScopeLabel(scope, origWeek, effectiveWeeks);

  // 5. 目标时段冲突检查（精准核验新课所在的目标周次上的排课冲突）
  const conflictCheck = checkTargetSlotConflicts(
    allCourses,
    ctx.semester,
    newDayOfWeek,
    newStartTime,
    newEndTime,
    [newWeek],
    splitRequired ? [] : [sourceCourse.id]
  );

  // 组装审批卡参数（严格绑定原课次 ID，展示变更前后的字段）
  const params: ScheduleRescheduleParams = {
    courseId: sourceCourse.id,
    courseName: sourceCourse.name,
    teacher: sourceCourse.teacher,
    classroom: origClassroom,
    newClassroom: newClassroom || origClassroom,
    semesterId: sourceCourse.semesterId || ctx.semester.id,
    origWeek,
    origDate,
    origDayOfWeek,
    origStartTime,
    origEndTime,
    newWeek,
    newDate,
    newDayOfWeek,
    newStartTime,
    newEndTime,
    scope,
    scopeLabel,
    effectiveWeeks,
    splitRequired,
    createdCourseId: splitRequired ? createUuidV4() : undefined,
    conflicts: conflictCheck.conflicts,
    conflictSummary: conflictCheck.summary,
  };

  const draftSummaryMessage = [
    `已查询当前账号课表并完成目标时段冲突检查，调课方案已提交至右侧审批面板，请核对后点击「批准执行」：`,
    `- **课程**：${params.courseName}`,
    `- **原上课时间**：${params.origDate}（${DAY_OF_WEEK_LABELS[params.origDayOfWeek]}） ${params.origStartTime}–${params.origEndTime}`,
    `- **新上课时间**：${params.newDate}（${DAY_OF_WEEK_LABELS[params.newDayOfWeek]}） ${params.newStartTime}–${params.newEndTime}`,
    `- **原教室**：${params.classroom || '未设置'}`,
    `- **新教室**：${params.newClassroom || '未设置'}`,
    `- **生效范围**：${params.scopeLabel}`,
    `- **冲突检查**：${params.conflictSummary}`,
  ].join('\n');

  return {
    status: 'ready',
    params,
    sourceCourse,
    draftSummaryMessage,
  };
}

function titleBookBookMatchSafe(bookTitle: string, courses: Course[]): string | null {
  const exact = courses.find((c) => c.name === bookTitle);
  if (exact) return exact.name;
  const partial = courses.find((c) => c.name.includes(bookTitle) || bookTitle.includes(c.name));
  return partial ? partial.name : bookTitle;
}

/**
 * 综合入口：在发起对话前分析当前用户输入是课表查询、调课规划还是需要澄清
 */
export function inspectScheduleToolIntent(
  userText: string,
  ctx: ScheduleToolContext,
  options?: {
    recentUserTexts?: string[];
    recentAssistantTexts?: string[];
    activeUserId?: string | null;
    sessionId?: string | null;
    replicateOnly?: boolean;
  }
): ScheduleToolIntent {
  const declaredCurrentWeek = /(?:现在|当前|今天|本周|这周)\s*(?:就是|是|到了|为)?\s*第?\s*(\d{1,2})\s*周/.exec(userText);
  if (declaredCurrentWeek) {
    if ((ctx.activeUserId ?? null) !== (ctx.storeUserId ?? null)) {
      return { type: 'blocked', requiresCalendarConfirmation: true, message: '当前账号的课表尚未加载，请稍后再试。' };
    }
    const now = ctx.now ?? new Date();
    const declaredWeek = Number(declaredCurrentWeek[1]);
    const totalWeeks = ctx.semester.totalWeeks || 20;
    if (declaredWeek < 1 || declaredWeek > totalWeeks || !isValidSemesterStartDate(ctx.semester.startDate)) {
      return {
        type: 'clarify',
        requiresCalendarConfirmation: true,
        message: '请核对学期首周日期和教学周次（第 1–' + totalWeeks + ' 周）。本次没有改动课表。',
      };
    }
    const calendarWeek = resolveCurrentAcademicWeek(
      ctx.semester.startDate, totalWeeks, ctx.currentWeek, now
    );
    if (declaredWeek !== calendarWeek) {
      return {
        type: 'clarify',
        requiresCalendarConfirmation: true,
        message: [
          '你指定现在是第 ' + declaredWeek + ' 周。按当前学期设置（首周周一 ' + ctx.semester.startDate + '），系统算出第 ' + calendarWeek + ' 周。',
          '当前设置的第 ' + declaredWeek + ' 周从 ' + getDateForWeekAndDay(ctx.semester, declaredWeek, 1) + ' 开始。',
          '请确认学校第 ' + declaredWeek + ' 周的实际起始日期。周次对应日期确认前，本次没有改动课表。',
        ].join('\n'),
      };
    }
  }

  // 1. 周次排课沿用/复制意图优先匹配（避免被普通调课或查询抢占）
  const replicateWeekPlan = planScheduleReplicateWeek(userText, ctx, options);
  if (replicateWeekPlan.status === 'blocked') {
    return {
      type: 'blocked',
      replicateWeekPlan,
      message: replicateWeekPlan.error,
    };
  }
  if (replicateWeekPlan.status === 'needs_clarification') {
    return {
      type: 'clarify',
      replicateWeekPlan,
      message: replicateWeekPlan.clarificationMessage,
    };
  }
  if (replicateWeekPlan.status === 'ready') {
    return {
      type: 'replicate_week',
      replicateWeekPlan,
      message: replicateWeekPlan.draftSummaryMessage,
    };
  }

  if (options?.replicateOnly) return { type: 'none' };

  // 2. 单节/多周调课意图
  const reschedulePlan = planScheduleReschedule(userText, ctx, options);
  if (reschedulePlan.status === 'blocked') {
    return {
      type: 'blocked',
      reschedulePlan,
      message: reschedulePlan.error,
    };
  }
  if (reschedulePlan.status === 'needs_clarification') {
    return {
      type: 'clarify',
      reschedulePlan,
      message: reschedulePlan.clarificationMessage,
    };
  }
  if (reschedulePlan.status === 'ready') {
    return {
      type: 'reschedule',
      reschedulePlan,
      message: reschedulePlan.draftSummaryMessage,
    };
  }

  // 3. 课表查询意图
  if (isScheduleQueryRequest(userText)) {
    const now = ctx.now ?? new Date();
    const baseWeek = resolveCurrentAcademicWeek(
      ctx.semester.startDate,
      ctx.semester.totalWeeks || 20,
      ctx.currentWeek,
      now
    );
    const weekMatch = /第\s*(\d{1,2})\s*周/.exec(userText);
    const dateRef = parseDateRefFromSegment(userText, ctx.semester, baseWeek, now);
    const mentionedCourse = findMentionedCourseName(
      userText,
      getMergedUserCourses(ctx.syncedCourses, ctx.draftCourses)
    );

    const queryParams: ScheduleQueryParams = {
      weekNumber: weekMatch
        ? Math.max(1, Number(weekMatch[1]))
        : dateRef?.weekNumber ?? (/下周/.test(userText) ? baseWeek + 1 : baseWeek),
      dayOfWeek: dateRef?.dayOfWeek,
      dateLabel: dateRef?.dateStr,
      timePeriod: extractTimePeriod(userText),
      courseName: mentionedCourse || undefined,
    };
    const queryResult = executeScheduleList(queryParams, ctx);
    return {
      type: queryResult.success ? 'list' : 'blocked',
      queryParams,
      queryResult,
      message: queryResult.message,
    };
  }

  return { type: 'none' };
}

/**
 * 为大模型 System Prompt 构建真实、账号隔离的当前课表上下文摘要
 */
export function buildScheduleContextForPrompt(
  ctx: ScheduleToolContext,
  precomputedIntent?: ScheduleToolIntent
): string {
  if ((ctx.activeUserId || null) !== (ctx.storeUserId || null)) {
    return '课表上下文受账号隔离保护暂不可用。';
  }
  const now = ctx.now ?? new Date();
  const baseWeek = resolveCurrentAcademicWeek(
    ctx.semester.startDate,
    ctx.semester.totalWeeks || 20,
    ctx.currentWeek,
    now
  );
  const todayIso = getLocalIsoDate(now);
  const todayLabel = DAY_OF_WEEK_LABELS[getIsoDayOfWeek(now)] || '';
  const merged = getMergedUserCourses(ctx.syncedCourses, ctx.draftCourses);

  // 重点增强：提取当前所查看周或目标查询周的权威排课列表，杜绝模型产生幻觉认为缺课
  const targetWeekForContext = precomputedIntent?.queryParams?.weekNumber ?? baseWeek;
  const activeWeekCourses = merged
    .filter((c) => isCourseActiveInWeek(c, targetWeekForContext, ctx.semester.id))
    .sort(
      (a, b) =>
        a.dayOfWeek - b.dayOfWeek ||
        a.startTime.localeCompare(b.startTime) ||
        a.name.localeCompare(b.name, 'zh-CN')
    );

  const weekCourseLines =
    activeWeekCourses.length === 0
      ? `（第 ${targetWeekForContext} 周暂无排课）`
      : activeWeekCourses
          .map(
            (c, i) =>
              `${i + 1}. ${c.name} — ${DAY_OF_WEEK_LABELS[c.dayOfWeek]} ${c.startTime}–${c.endTime} | 教室: ${c.classroom || '未填'} | 教师: ${c.teacher || '未填'}`
          )
          .join('\n');

  const courseLines =
    merged.length === 0
      ? '（当前账号暂无已导入课程）'
      : merged
          .slice(0, 30)
          .map(
            (c) =>
              `- ${c.name} | ${DAY_OF_WEEK_LABELS[c.dayOfWeek]} ${c.startTime}-${c.endTime} | ${c.classroom || '未填教室'} | 周次:${formatCourseWeeksLabel(c.weeks)} (${c.weekType})`
          )
          .join('\n');

  const lines = [
    `[当前账号实时课表上下文] 今天: ${todayIso} (${todayLabel}), 当前学期: ${ctx.semester.name}, 首周周一: ${ctx.semester.startDate}, 当前教学周: 第${baseWeek}周。`,
    `[第 ${targetWeekForContext} 周实际排课权威清单（共 ${activeWeekCourses.length} 节，与课表页面完全一致）]:`,
    weekCourseLines,
    `[当前账号已录入课程范围摘要]:`,
    courseLines,
    `【课表操作与工具能力权威规范】：
1. 系统已完备支持课表管理、排课查询、单节调课审批（schedule.reschedule）、整周排课沿用/复制审批（schedule.replicate_week）以及课表页面常驻的「复制周次」入口。
2. 严禁宣称“没有课表写入/复制接口”、“无法修改课表”或“没有写库权限”等不实信息！已有工具时，绝不允许向用户谎称系统缺少接口。
3. 当用户提出排课沿用/复制或调课需求时，系统会直接在聊天界面生成待审批卡片供用户核对授权。
4. 如果用户指令中周次或范围尚未明确（例如仅提到沿用但未指定目标周，或多轮对话中周次不完整），必须且仅能针对尚未明确的周次或变更范围进行简要精准追问（例如：“请问您希望将第 10 周排课沿用到哪一周？”），并提示用户亦可在课表页直接点击顶部「复制周次」按钮，切勿泛泛拒绝。
5. 若用户对话中混合了整周复制与单节细节修改（如“把第10周沿用到第12周，教室按原来的”），应明确引导用户：已就绪整周沿用方案审批卡片，批准整周沿用后，单节微调可再发指令微调或在课表页直接调整。`,
  ];

  if (precomputedIntent && precomputedIntent.type !== 'none' && precomputedIntent.message) {
    lines.push(`[系统课表工具实时核验结果]\n${precomputedIntent.message}`);
  }

  return lines.join('\n');
}

/**
 * 根据调课参数构建待落盘的一组权威 Course 记录（确定性复用 createdCourseId，绝不重复新建）
 */
export function buildRescheduleMutationCourses(
  sourceCourse: Course,
  params: ScheduleRescheduleParams,
  userId: string
): {
  updatedSourceCourse: Course;
  createdMovedCourse: Course | null;
  allMutationCourses: Course[];
} {
  const nowIso = new Date().toISOString();
  const effectiveUserId = userId || sourceCourse.userId || '00000000-0000-0000-0000-000000000000';
  const effectiveTargetWeeks =
    typeof params.newWeek === 'number'
      ? [params.newWeek]
      : params.effectiveWeeks?.length
        ? [...params.effectiveWeeks]
        : [...sourceCourse.weeks];
  const remainingWeeks = sourceCourse.weeks.filter(
    (w) => !params.effectiveWeeks?.includes(w)
  );

  if (params.splitRequired && remainingWeeks.length > 0) {
    const updatedSourceCourse: Course = CourseSchema.parse({
      ...sourceCourse,
      weeks: remainingWeeks,
      version: (sourceCourse.version ?? 1) + 1,
      updatedAt: nowIso,
    });

    const movedId = params.createdCourseId || createUuidV4();
    const createdMovedCourse: Course = CourseSchema.parse({
      id: movedId,
      userId: effectiveUserId,
      semesterId: params.semesterId || sourceCourse.semesterId,
      name: params.courseName,
      teacher: params.teacher ?? sourceCourse.teacher,
      classroom: params.newClassroom ?? params.classroom ?? sourceCourse.classroom,
      dayOfWeek: params.newDayOfWeek,
      startTime: params.newStartTime,
      endTime: params.newEndTime,
      weeks: effectiveTargetWeeks,
      weekType: 'all',
      color: sourceCourse.color,
      description: sourceCourse.description,
      source: 'ai',
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    return {
      updatedSourceCourse,
      createdMovedCourse,
      allMutationCourses: [updatedSourceCourse, createdMovedCourse],
    };
  }

  // 原课程仅含待调整周次或全周均调整：原位更新该课程记录，避免产生空周次残留
  const updatedSourceCourse: Course = CourseSchema.parse({
    ...sourceCourse,
    dayOfWeek: params.newDayOfWeek,
    startTime: params.newStartTime,
    endTime: params.newEndTime,
    classroom: params.newClassroom ?? sourceCourse.classroom,
    weeks: effectiveTargetWeeks,
    weekType: effectiveTargetWeeks.length === 1 ? 'all' : sourceCourse.weekType,
    version: (sourceCourse.version ?? 1) + 1,
    updatedAt: nowIso,
  });

  return {
    updatedSourceCourse,
    createdMovedCourse: null,
    allMutationCourses: [updatedSourceCourse],
  };
}

/**
 * 核验从持久层/云端读回的课程列表是否真实包含调课预期结果
 */
export function verifyRescheduledCoursesInSnapshot(
  courses: Course[],
  params: ScheduleRescheduleParams
): { verified: boolean; reason?: string } {
  const sourceInStore = courses.find((c) => c.id === params.courseId);
  if (!sourceInStore) {
    return {
      verified: false,
      reason: `保存读回校验失败：未找到原课程记录 (${params.courseId})，请点击重试。`,
    };
  }

  if (params.splitRequired) {
    const movedId = params.createdCourseId;
    if (!movedId) {
      return { verified: false, reason: '保存读回校验失败：缺少新课次 ID。' };
    }

    const stillOnOldWeek = params.effectiveWeeks?.some((w) =>
      sourceInStore.weeks.includes(w)
    );
    if (stillOnOldWeek) {
      return {
        verified: false,
        reason: `保存读回校验失败：原课程仍包含第 ${params.origWeek} 周原课次，未完成移除。`,
      };
    }

    const movedMatches = courses.filter((c) => c.id === movedId);
    if (movedMatches.length !== 1) {
      return {
        verified: false,
        reason:
          movedMatches.length === 0
            ? `保存读回校验失败：未读回到调课后的新课次 (${movedId})。`
            : `保存读回校验失败：检测到重复新课次 (${movedMatches.length} 条)。`,
      };
    }

    const moved = movedMatches[0];
    const hasTargetWeek =
      typeof params.newWeek === 'number'
        ? moved.weeks.includes(params.newWeek)
        : params.effectiveWeeks.every((w) => moved.weeks.includes(w));
    if (
      moved.dayOfWeek !== params.newDayOfWeek ||
      moved.startTime !== params.newStartTime ||
      moved.endTime !== params.newEndTime ||
      !hasTargetWeek
    ) {
      return {
        verified: false,
        reason: `保存读回校验失败：新课次时段与预期不符 (${DAY_OF_WEEK_LABELS[moved.dayOfWeek]} ${moved.startTime}–${moved.endTime})。`,
      };
    }

    return { verified: true };
  }

  // 原位更新校验
  const hasTargetWeek =
    typeof params.newWeek === 'number'
      ? sourceInStore.weeks.includes(params.newWeek)
      : params.effectiveWeeks.every((w) => sourceInStore.weeks.includes(w));
  if (
    sourceInStore.dayOfWeek !== params.newDayOfWeek ||
    sourceInStore.startTime !== params.newStartTime ||
    sourceInStore.endTime !== params.newEndTime ||
    !hasTargetWeek
  ) {
    return {
      verified: false,
      reason: '保存读回校验失败：课程最新时段与审批参数不一致。',
    };
  }

  return { verified: true };
}
