/** 定义桌面自动化规则、投递配置与运行记录的状态契约。 */

import { z } from 'zod';
import { isValidIanaTimezone } from './timezoneService';

/**
 * 自动化规则类型：首发聚焦 daily_digest 每日日程待办摘要
 */
export type AutomationRuleType = 'daily_digest';

/**
 * 发送状态机严格状态：
 * scheduled -> claimed -> rendering -> sending -> sent
 * 异常状态：retryable_failed -> scheduled, sending -> uncertain (超时防重复), 最终失败 -> failed_terminal, 逾期弃发 -> missed
 */
const AutomationRunStatusSchema = z.enum([
  'scheduled',
  'claimed',
  'rendering',
  'sending',
  'sent',
  'retryable_failed',
  'failed_terminal',
  'uncertain',
  'missed',
]);

export type AutomationRunStatus = z.infer<typeof AutomationRunStatusSchema>;

/**
 * 自动化规则 Zod Schema
 */
export const AutomationRuleSchema = z.object({
  id: z.guid(),
  userId: z.string().min(1, '用户标识不能为空'),
  ruleType: z.literal('daily_digest').default('daily_digest'),
  enabled: z.boolean().default(false), // 严格默认关闭
  sendTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, '时间格式必须为 HH:mm 或 HH:mm:ss'),
  timezone: z
    .string()
    .min(1, '时区不能为空')
    .refine((val) => isValidIanaTimezone(val), {
      message: '必须为合法的 IANA 时区标识符（如 Asia/Shanghai、America/New_York、Pacific/Kiritimati）',
    })
    .default('Asia/Shanghai'),
  recipientEmail: z.string().email('必须为合法的邮箱地址').or(z.literal('')),
  includeSchedule: z.boolean().default(true),
  includeTasks: z.boolean().default(true),
  aiSummaryEnabled: z.boolean().default(false),
  includeHealthSummary: z.boolean().optional(),
  // Supabase 的 TIMESTAMPTZ 可使用 +00:00 等时区偏移量返回。
  createdAt: z.string().datetime({ offset: true, message: '晨报规则创建时间格式无效' }).optional(),
  updatedAt: z.string().datetime({ offset: true, message: '晨报规则更新时间格式无效' }).optional(),
});

export type AutomationRule = z.infer<typeof AutomationRuleSchema>;

/**
 * 运行任务执行记录 Schema
 */
export const AutomationRunSchema = z.object({
  id: z.guid(),
  userId: z.guid(),
  ruleId: z.guid(),
  localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '本地日期格式必须为 YYYY-MM-DD'),
  kind: z.string().default('daily_digest'),
  status: AutomationRunStatusSchema,
  attemptCount: z.number().int().min(0).default(0),
  claimedAt: z.string().datetime({ offset: true }).nullable().optional(),
  errorMessage: z.string().nullable().optional(),
  createdAt: z.string().datetime({ offset: true }).optional(),
  updatedAt: z.string().datetime({ offset: true }).optional(),
});

export type AutomationRun = z.infer<typeof AutomationRunSchema>;

/**
 * 日报实体 Schema
 */
export const DailyReportSchema = z.object({
  id: z.guid(),
  runId: z.guid(),
  userId: z.guid(),
  subject: z.string().min(1),
  bodyText: z.string(),
  bodyHtml: z.string(),
  providerMessageId: z.string().nullable().optional(),
  status: z.enum(['draft', 'rendered', 'sent', 'failed']),
  sentAt: z.string().datetime().nullable().optional(),
  createdAt: z.string().datetime().optional(),
});

export type DailyReport = z.infer<typeof DailyReportSchema>;


/**
 * 桌面端展示的执行历史与投递日志项
 */
export interface AutomationHistoryItem {
  id: string;
  runId: string;
  ruleId: string;
  kind: string;
  scheduledFor: string;
  executedAt: string;
  status: AutomationRunStatus | 'dry_run_success';
  attemptCount: number;
  recipientEmail: string;
  subject?: string;
  providerMessageId?: string;
  errorMessage?: string;
  bodyPreview?: string;
  isDryRun?: boolean;
}
