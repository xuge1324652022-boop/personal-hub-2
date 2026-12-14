/** 定义办公计划、工具追踪、预览和执行回执之间的契约。 */

import { z } from 'zod';
import type { TaskPriority } from '@personal-hub/contracts';
import type { ScheduleTableSnapshot } from '@/features/schedule/scheduleStore';
import type { WeekType } from '@/features/schedule/types';

export const MAX_CHAT_TEXT_ATTACHMENTS = 3;
export const MAX_TEXT_ATTACHMENT_BYTES = 512 * 1024; // 512 KB
/** 单个 DOCX 允许的最大体积，与 Rust 侧 `MAX_DOCX_FILE_BYTES` 保持一致 */
export const MAX_DOCX_ATTACHMENT_BYTES = 16 * 1024 * 1024;

/** 附件来源类型：纯文本纪要 / 本地解析出的 Word 文档 */
export type ChatAttachmentKind = 'text' | 'docx';

export interface ChatTextAttachment {
  id: string;
  name: string;
  mimeType: string;
  content: string;
  sizeBytes: number;
  charCount: number;
  /** 来源类型；缺省视为 text，兼容历史持久化数据 */
  kind?: ChatAttachmentKind;
  /** 解析结果摘要，如「DOCX · 12 段 / 3 表」 */
  parseSummary?: string;
  /** 截断时的提取范围说明，如「已提取第 1–42 块 / 共 120 块，截至「第 8 章」」 */
  rangeNote?: string;
  /** 是否在解析阶段被截断 */
  truncated?: boolean;
  /** 章节切分结果，仅运行时使用，不写入消息持久化 */
  sections?: { headingPath: string[]; text: string }[];
}

export const ChatTextAttachmentSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  mimeType: z.string(),
  content: z.string(),
  sizeBytes: z.number(),
  charCount: z.number(),
  kind: z.enum(['text', 'docx']).optional(),
  parseSummary: z.string().optional(),
  rangeNote: z.string().optional(),
  truncated: z.boolean().optional(),
});

/**
 * 统一读取状态枚举：
 * - ok: 正常读取到有效记录
 * - empty: 数据源连接正常且确无匹配记录
 * - stale_cache: 远端/同步处于离线或错误状态，当前仅返回本机旧缓存
 * - query_error: 数据源读取失败或账号上下文异常，无法获取可信结果
 * - no_permission: 模块已停用或隐私授权未开启
 */
export type ToolDataStatus = 'ok' | 'empty' | 'stale_cache' | 'query_error' | 'no_permission';

export interface OfficeToolTraceItem {
  id: string;
  toolName: string;
  label: string;
  status: ToolDataStatus;
  sourceLabel: string;
  summary: string;
  itemCount?: number;
  timestamp: string;
}

export const OfficeToolTraceItemSchema = z.object({
  id: z.string().min(1),
  toolName: z.string().min(1),
  label: z.string(),
  status: z.enum(['ok', 'empty', 'stale_cache', 'query_error', 'no_permission']),
  sourceLabel: z.string(),
  summary: z.string(),
  itemCount: z.number().optional(),
  timestamp: z.string(),
});

export interface MinutesActionItemDraft {
  itemId: string;
  selected: boolean;
  title: string;
  owner: string;
  dueDate: string; // YYYY-MM-DD 或空字符串
  timeSlot: string; // HH:MM-HH:MM 或空字符串
  priority: TaskPriority;
  notes: string;
  needsConfirmation: boolean;
  confirmationReasons: string[];
  scheduleConflicts: string[];
  duplicateExistingTaskTitle?: string;
  /** 预览生成时即预分配并持久化的稳定任务 UUIDv4，确保崩溃/中断后重试由 TaskStore 层严格幂等去重 */
  targetTaskId?: string;
  /** 首次写入成功后记录的任务 ID，保证重复确认或超时重试严格幂等不重复新建 */
  createdTaskId?: string;
}

export const MinutesActionItemDraftSchema = z.object({
  itemId: z.string().min(1),
  selected: z.boolean(),
  title: z.string(),
  owner: z.string(),
  dueDate: z.string(),
  timeSlot: z.string(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']),
  notes: z.string(),
  needsConfirmation: z.boolean(),
  confirmationReasons: z.array(z.string()),
  scheduleConflicts: z.array(z.string()),
  duplicateExistingTaskTitle: z.string().optional(),
  targetTaskId: z.string().optional(),
  createdTaskId: z.string().optional(),
});

export type OfficePreviewStatus =
  | 'pending_approval'
  | 'executing'
  | 'executed'
  | 'reverted'
  | 'partial_failed'
  | 'rejected'
  | 'failed'
  | 'invalidated';

export interface ScheduleReplaceCourseDraft {
  courseDraftId: string;
  selected: boolean;
  name: string;
  teacher: string;
  classroom: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  weeks: number[];
  weekType: WeekType;
  confidence: 'high' | 'medium' | 'low';
  warnings: string[];
}

export const ScheduleReplaceCourseDraftSchema = z.object({
  courseDraftId: z.string().min(1),
  selected: z.boolean(),
  name: z.string(),
  teacher: z.string(),
  classroom: z.string(),
  dayOfWeek: z.number().int().min(1).max(7),
  startTime: z.string(),
  endTime: z.string(),
  weeks: z.array(z.number().int()),
  weekType: z.enum(['all', 'odd', 'even']),
  confidence: z.enum(['high', 'medium', 'low']),
  warnings: z.array(z.string()),
});

export interface ScheduleReplaceDiffItem {
  changeType: 'added' | 'modified' | 'removed' | 'unchanged';
  courseName: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  classroom?: string;
  teacher?: string;
  weeksSummary: string;
  beforeSummary?: string;
  afterSummary?: string;
}

export const ScheduleReplaceDiffItemSchema = z.object({
  changeType: z.enum(['added', 'modified', 'removed', 'unchanged']),
  courseName: z.string(),
  dayOfWeek: z.number().int().min(1).max(7),
  startTime: z.string(),
  endTime: z.string(),
  classroom: z.string().optional(),
  teacher: z.string().optional(),
  weeksSummary: z.string(),
  beforeSummary: z.string().optional(),
  afterSummary: z.string().optional(),
});

export interface ScheduleReplaceDiffSummary {
  added: ScheduleReplaceDiffItem[];
  modified: ScheduleReplaceDiffItem[];
  removed: ScheduleReplaceDiffItem[];
  unchangedCount: number;
}

export const ScheduleReplaceDiffSummarySchema = z.object({
  added: z.array(ScheduleReplaceDiffItemSchema),
  modified: z.array(ScheduleReplaceDiffItemSchema),
  removed: z.array(ScheduleReplaceDiffItemSchema),
  unchangedCount: z.number().int().min(0),
});

const PersistedScheduleSnapshotSchema = z.object({
  syncedCourses: z.array(z.any()),
  draftCourses: z.array(z.any()),
  syncStatus: z.enum(['synced', 'has_drafts', 'offline_or_error']),
  capturedAt: z.string(),
});

export interface ScheduleReplacePlanState {
  sourceLabel: string;
  existingCount: number;
  courses: ScheduleReplaceCourseDraft[];
  diff: ScheduleReplaceDiffSummary;
  warnings: string[];
  appliedCount?: number;
  appliedCourseIds?: string[];
  appliedAt?: string;
  /** 替换完成时每门课程的内容指纹（id → 指纹行），撤销前用于复核是否被后续手动修改 */
  appliedFingerprint?: Record<string, string>;
  revertedAt?: string;
  restoredCount?: number;
  /** 撤销时保留的用户后续手动改动数量 */
  preservedEditCount?: number;
  undoSnapshot?: ScheduleTableSnapshot;
}

export const ScheduleReplacePlanStateSchema = z.object({
  sourceLabel: z.string(),
  existingCount: z.number().int().min(0),
  courses: z.array(ScheduleReplaceCourseDraftSchema),
  diff: ScheduleReplaceDiffSummarySchema,
  warnings: z.array(z.string()),
  appliedCount: z.number().optional(),
  appliedCourseIds: z.array(z.string()).optional(),
  appliedAt: z.string().optional(),
  appliedFingerprint: z.record(z.string(), z.string()).optional(),
  revertedAt: z.string().optional(),
  restoredCount: z.number().optional(),
  preservedEditCount: z.number().optional(),
  undoSnapshot: PersistedScheduleSnapshotSchema.optional(),
});

export interface OfficeTaskSaveSummary {
  savedCount: number;
  totalSelected: number;
  savedTaskIds: string[];
  verifiedInStore: boolean;
  savedAt: string;
  error?: string;
}

export interface OfficeBriefExportSummary {
  exported: boolean;
  filePath?: string;
  fileName?: string;
  bytesWritten?: number;
  savedAt?: string;
  error?: string;
}

export interface OfficePreviewState {
  planId: string;
  kind: 'single_task_create' | 'minutes_action_plan' | 'schedule_replace_plan';
  userId: string | null;
  sourceVersion: string;
  status: OfficePreviewStatus;
  briefTitle: string;
  briefFileName: string;
  minutesSummary: string;
  conditionBasis?: string;
  items: MinutesActionItemDraft[];
  taskSaveResult?: OfficeTaskSaveSummary;
  briefExportResult?: OfficeBriefExportSummary;
  scheduleReplacePlan?: ScheduleReplacePlanState;
  error?: string;
  createdAt: string;
}

export const OfficePreviewStateSchema = z.object({
  planId: z.string().min(1),
  kind: z.enum(['single_task_create', 'minutes_action_plan', 'schedule_replace_plan']),
  userId: z.string().nullable(),
  sourceVersion: z.string(),
  status: z.enum([
    'pending_approval',
    'executing',
    'executed',
    'reverted',
    'partial_failed',
    'rejected',
    'failed',
    'invalidated',
  ]),
  briefTitle: z.string(),
  briefFileName: z.string(),
  minutesSummary: z.string(),
  conditionBasis: z.string().optional(),
  items: z.array(MinutesActionItemDraftSchema),
  taskSaveResult: z
    .object({
      savedCount: z.number(),
      totalSelected: z.number(),
      savedTaskIds: z.array(z.string()),
      verifiedInStore: z.boolean(),
      savedAt: z.string(),
      error: z.string().optional(),
    })
    .optional(),
  briefExportResult: z
    .object({
      exported: z.boolean(),
      filePath: z.string().optional(),
      fileName: z.string().optional(),
      bytesWritten: z.number().optional(),
      savedAt: z.string().optional(),
      error: z.string().optional(),
    })
    .optional(),
  scheduleReplacePlan: ScheduleReplacePlanStateSchema.optional(),
  error: z.string().optional(),
  createdAt: z.string(),
});
