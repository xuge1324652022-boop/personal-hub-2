/** 转换任务记录的字段与日期，适配本机和云端的表示。 */

import { Task, TaskSchema } from '@personal-hub/contracts';

export interface RemoteTaskRow {
  id: string;
  user_id: string;
  title: string;
  description: string | null;
  priority: string;
  status: string;
  due_date: string | null;
  completed_at: string | null;
  source: string;
  version?: number;
  created_at: string;
  updated_at: string;
}

/**
 * 将 Supabase 数据库 Row 转换为前端标准 Task 实体
 * 严格执行 TaskSchema 校验，确保符合共享契约
 */
export function remoteRowToTask(row: RemoteTaskRow): Task {
  const candidate = {
    id: row.id,
    title: row.title,
    description: row.description || undefined,
    priority: row.priority || 'medium',
    status: row.status || 'todo',
    dueDate: row.due_date ? row.due_date.split('T')[0] : undefined,
    completedAt: row.completed_at || undefined,
    source: row.source || 'manual',
    createdAt: row.created_at || new Date().toISOString(),
    updatedAt: row.updated_at || new Date().toISOString(),
  };

  return TaskSchema.parse(candidate);
}

/**
 * 将前端 Task 实体转换为 Supabase 数据库插入/更新 Row
 */
export function taskToRemoteRow(task: Task, userId: string): Omit<RemoteTaskRow, 'version'> {
  // 确保待办实体合法
  const validated = TaskSchema.parse(task);

  return {
    id: validated.id,
    user_id: userId,
    title: validated.title,
    description: validated.description || null,
    priority: validated.priority,
    status: validated.status,
    due_date: validated.dueDate ? new Date(validated.dueDate).toISOString() : null,
    completed_at: validated.completedAt || null,
    source: validated.source,
    created_at: validated.createdAt,
    updated_at: validated.updatedAt,
  };
}
