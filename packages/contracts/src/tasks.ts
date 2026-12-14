/** 定义任务状态、优先级和创建更新参数的共享契约。 */

import { z } from 'zod';
import { IsoDateSchema, UUIDv4Schema } from './common';

// 任务优先级
export const TaskPrioritySchema = z.enum(['low', 'medium', 'high', 'urgent']);
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;

// 任务状态
export const TaskStatusSchema = z.enum(['todo', 'doing', 'done', 'cancelled']);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

// 待办任务实体
export const TaskSchema = z.object({
  id: UUIDv4Schema,
  title: z.string().trim().min(1, '标题不能为空或纯空白'),
  description: z.string().optional(),
  priority: TaskPrioritySchema.default('medium'),
  status: TaskStatusSchema.default('todo'),
  dueDate: IsoDateSchema.optional(),
  rawDueDate: z.string().optional(), // 保留不明确的原始非标日期（如：“待确认: 毕业前”），杜绝虚构日期
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
  completedAt: IsoDateSchema.optional(),
  source: z.enum(['manual', 'ai', 'import']).default('manual'),
});
export type Task = z.infer<typeof TaskSchema>;

// 新建任务输入契约校验
export const CreateTaskInputSchema = z.object({
  id: UUIDv4Schema.optional(),
  title: z.string().trim().min(1, '待办标题不能为空或纯空白'),
  description: z.string().optional(),
  priority: TaskPrioritySchema.default('medium'),
  dueDate: IsoDateSchema.optional(),
  rawDueDate: z.string().optional(),
  source: z.enum(['manual', 'ai', 'import']).default('manual'),
});
export type CreateTaskInput = z.infer<typeof CreateTaskInputSchema>;
