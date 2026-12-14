/** 定义代理工作台跨 IPC 复用的连接和用量数据契约。 */

import { z } from 'zod';

// ==========================================
// Agent 工作台 (Agent Workbench) 契约与类型定义
// ==========================================

export const AgentIdSchema = z.enum([
  'codebuddy',
  'codex',
  'antigravity',
  'deepseek-harness',
  'workbuddy',
  'zcode',
  'qoder',
  'trae-work-cn',
  'traecode',
  'kimi-code',
  'doubao',
]);
export type AgentId = z.infer<typeof AgentIdSchema>;

export const AgentCapabilityTypeSchema = z.enum([
  'local_cli', // 本机命令行工具
  'launch_shortcut',      // 启动快捷方式（仅可启动原应用）
  'plain_model_api',      // 普通模型 API（非完整环境交互）
]);

export const AgentConnectionStatusSchema = z.enum([
  'installed', // 已检测到本机工具
  'launch_only',   // 仅可启动原应用
  'not_connected', // 暂未接入
]);

export const AgentInfoSchema = z.object({
  id: AgentIdSchema,
  name: z.string(),
  description: z.string(),
  capabilityType: AgentCapabilityTypeSchema,
  connectionStatus: AgentConnectionStatusSchema,
  executablePath: z.string().nullable().optional(),
  icon: z.string().optional(),
  canChatDirectly: z.boolean(),
  canLaunchApp: z.boolean(),
  canImportHistory: z.boolean(),
  historySource: z.string().nullish(),
  statusBadge: z.string(),
  capabilityBadge: z.string(),
});
export type AgentInfo = z.infer<typeof AgentInfoSchema>;

export const AgentUsageIdSchema = z.enum([...AgentIdSchema.options, 'minimax-code', 'codebuddy-ide']);
export type AgentUsageId = z.infer<typeof AgentUsageIdSchema>;

export const AgentTokenRecordSchema = z.object({
  id: z.string(),
  userId: z.string().optional(),
  agentId: AgentUsageIdSchema,
  sessionId: z.string(),
  turnId: z.string().nullable().optional(),
  responseId: z.string().nullable().optional(),
  runId: z.string().min(1),
  model: z.string().default('unknown'),
  inputTokens: z.number().int().nonnegative().default(0),
  cachedTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative().default(0),
  reasoningTokens: z.number().int().nonnegative().default(0),
  totalTokens: z.number().int().nonnegative().default(0),
  isEstimated: z.boolean().default(false),
  source: z
    .enum([
      'actual_tool_output',
      'official_export',
      'local_log_import',
      'estimated',
      'usage_unavailable',
      'ccusage_snapshot',
    ])
    .default('actual_tool_output'),
  recordedAt: z.number().int().positive(),
});
export type AgentTokenRecord = z.infer<typeof AgentTokenRecordSchema>;

export const AgentTokenStatsSchema = z.object({
  totalInputTokens: z.number().int().nonnegative(),
  totalCachedTokens: z.number().int().nonnegative(),
  totalOutputTokens: z.number().int().nonnegative(),
  totalReasoningTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
  recordsCount: z.number().int().nonnegative(),
  estimatedCount: z.number().int().nonnegative(),
  unknownUsageCount: z.number().int().nonnegative(),
  accountSourceCount: z.number().int().nonnegative().optional(),
});
export type AgentTokenStats = z.infer<typeof AgentTokenStatsSchema>;

export const AgentPlatformTokenStatsSchema = z.object({
  agentId: z.string(),
  totalTokens: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  cachedTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative(),
  recordsCount: z.number().int().nonnegative(),
  lastRecordedAt: z.number().int().nullable().optional(),
  accountObservedAt: z.number().int().positive().nullable().optional(),
  officialBilledDays: z.number().int().nonnegative().optional(),
});
export type AgentPlatformTokenStats = z.infer<typeof AgentPlatformTokenStatsSchema>;

export const AgentTokenFilterSchema = z.object({
  agentId: AgentUsageIdSchema.optional(),
  model: z.string().optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  sessionId: z.string().optional(),
  source: z.string().optional(),
});
export type AgentTokenFilter = z.infer<typeof AgentTokenFilterSchema>;
