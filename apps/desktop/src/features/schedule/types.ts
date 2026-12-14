/** 定义桌面课程、学期和节次的领域类型及周次约定。 */

import { z } from 'zod';

// HH:mm 时间格式校验 (00:00 - 23:59)
export const TimeSlotSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式必须为 HH:mm');

// 公历有效日期严格校验 YYYY-MM-DD
export const SemesterStartDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式必须为 YYYY-MM-DD')
  .refine((val) => {
    const parts = val.split('-').map(Number);
    const year = parts[0];
    const month = parts[1];
    const day = parts[2];
    if (month < 1 || month > 12) return false;
    const daysInMonth = new Date(year, month, 0).getDate();
    return day >= 1 && day <= daysInMonth;
  }, '必须为真实公历有效日期');

// 单双周类型
export const WeekTypeSchema = z.enum(['all', 'odd', 'even']);
export type WeekType = z.infer<typeof WeekTypeSchema>;

// 学期配置契约
export const SemesterConfigSchema = z.object({
  id: z.guid(),
  userId: z.guid(),
  name: z.string().min(1, '学期名称不能为空'),
  startDate: SemesterStartDateSchema, // 第一周周一的公历日期
  totalWeeks: z.number().int().min(1).max(30).default(20),
  timezone: z.string().min(1).default('Asia/Shanghai'),
  isActive: z.boolean().default(true),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});
export type SemesterConfig = z.infer<typeof SemesterConfigSchema>;

// 课程核心实体契约
export const CourseSchema = z.object({
  id: z.guid(),
  userId: z.guid(),
  semesterId: z.guid().optional(),
  name: z.string().min(1, '课程名称不能为空'),
  teacher: z.string().optional(),
  classroom: z.string().optional(),
  dayOfWeek: z.number().int().min(1).max(7), // 1: 周一 ... 7: 周日
  startTime: TimeSlotSchema,
  endTime: TimeSlotSchema,
  weeks: z.array(z.number().int().min(1).max(30)).min(1, '上课周数不能为空'),
  weekType: WeekTypeSchema.default('all'),
  color: z.string().optional(),
  description: z.string().optional(),
  source: z.enum(['manual', 'import', 'ai']).default('import'),
  version: z.number().int().default(1),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
}).refine((data) => {
  return data.startTime < data.endTime;
}, {
  message: '课程结束时间必须晚于开始时间',
  path: ['endTime'],
});
export type Course = z.infer<typeof CourseSchema>;

// CSV 解析出的课程候选（待人工校对）
export interface ParsedCourseCandidate {
  tempId: string;
  name: string;
  teacher?: string;
  classroom?: string;
  dayOfWeek: number;
  rawDayOfWeek?: string; // 原始识别或填写的星期文本（用于模糊或非法时的人工校对）
  startTime: string;
  endTime: string;
  weeks: number[];
  weekType: WeekType;
  rawWeeks?: string; // 原始填写的周次文本（用于无法解析时的人工校正）
  description?: string;
  confidence: 'high' | 'medium' | 'low';
  warnings: string[];
}

// 导入与校对向导提交参数
export interface SubmitScheduleImportInput {
  semesterName: string;
  firstWeekMondayDate: string; // YYYY-MM-DD
  timezone: string;
  candidates: ParsedCourseCandidate[];
}

export const TIMEZONE_OPTIONS = [
  { value: 'Asia/Shanghai', label: 'Asia/Shanghai (北京时间 +08:00)' },
  { value: 'Asia/Hong_Kong', label: 'Asia/Hong_Kong (香港时间 +08:00)' },
  { value: 'Asia/Tokyo', label: 'Asia/Tokyo (东京时间 +09:00)' },
  { value: 'UTC', label: 'UTC (世界协调时 +00:00)' },
] as const;

export function isValidSemesterStartDate(dateStr: string | null | undefined): boolean {
  if (typeof dateStr !== 'string') return false;
  return SemesterStartDateSchema.safeParse(dateStr.trim()).success;
}

export function getWeekdayNoticeForStartDate(dateStr: string): string | null {
  const trimmed = (dateStr ?? '').trim();
  if (!isValidSemesterStartDate(trimmed)) return null;
  const [y, m, d] = trimmed.split('-').map(Number);
  const weekday = new Date(y, m - 1, d).getDay();
  if (weekday === 1) return null;
  const labels = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `提示：所选日期 ${trimmed} 为${labels[weekday]}，通常第一周起始应为周一`;
}

export interface SemesterValidationResult {
  valid: boolean;
  normalizedName: string;
  normalizedStartDate: string;
  errors: {
    name?: string;
    startDate?: string;
    totalWeeks?: string;
  };
  weekdayWarning: string | null;
}

export function validateSemesterFields(input: {
  name?: string | null;
  startDate?: string | null;
  totalWeeks?: number;
}): SemesterValidationResult {
  const normalizedName = typeof input.name === 'string' ? input.name.trim() : '';
  const normalizedStartDate = typeof input.startDate === 'string' ? input.startDate.trim() : '';
  const errors: SemesterValidationResult['errors'] = {};

  if (!normalizedName) {
    errors.name = '请填写学期名称';
  }

  if (!normalizedStartDate) {
    errors.startDate = '请填写第一周周一日期（格式 YYYY-MM-DD）';
  } else if (!SemesterStartDateSchema.safeParse(normalizedStartDate).success) {
    errors.startDate = '第一周周一日期无效，请输入有效公历日期（YYYY-MM-DD）';
  }

  if (
    input.totalWeeks !== undefined &&
    (!Number.isInteger(input.totalWeeks) || input.totalWeeks < 1 || input.totalWeeks > 30)
  ) {
    errors.totalWeeks = '学期总周数需在 1 到 30 周之间';
  }

  return {
    valid: Object.keys(errors).length === 0,
    normalizedName,
    normalizedStartDate,
    errors,
    weekdayWarning: errors.startDate ? null : getWeekdayNoticeForStartDate(normalizedStartDate),
  };
}

/**
 * 格式化课程周次显示（支持连续区间与单周拆课后的非连续周次，如 "1-9,11-16周" 或 "第10周"）
 */
export function formatCourseWeeksLabel(weeks: number[]): string {
  const uniqueSorted = Array.from(
    new Set(weeks.filter((w) => Number.isInteger(w) && w >= 1))
  ).sort((a, b) => a - b);

  if (uniqueSorted.length === 0) return '暂无周次';
  if (uniqueSorted.length === 1) return `第${uniqueSorted[0]}周`;

  const ranges: string[] = [];
  let start = uniqueSorted[0];
  let prev = uniqueSorted[0];

  for (let i = 1; i < uniqueSorted.length; i += 1) {
    const curr = uniqueSorted[i];
    if (curr === prev + 1) {
      prev = curr;
      continue;
    }
    ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = curr;
    prev = curr;
  }
  ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
  return `${ranges.join(',')}周`;
}
