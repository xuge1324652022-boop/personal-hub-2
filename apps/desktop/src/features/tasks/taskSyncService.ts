/** 负责待办的 Supabase 数据读写、记录转换和云端错误诊断。 */

import { formatCloudReadError, withCloudRequestDeadline } from '../auth/cloudRequestDeadline';
import { Task } from '@personal-hub/contracts';
import { getSupabase } from '../auth/supabaseClient';
import { remoteRowToTask, taskToRemoteRow } from './taskAdapter';

export interface SyncParams {
  syncedTasks: Task[];
  draftTasks: Task[];
  userId: string;
  signal?: AbortSignal;
}

export interface SyncResult {
  success: boolean;
  authoritativeTasks: Task[];
  remainingDrafts: Task[];
  pushedDraftsCount: number;
  error?: string;
}

export type RemoteMutationResult = {
  success: boolean;
  isConflict?: boolean; // 是否为 PostgreSQL 23505 唯一主键冲突
  rowsAffected: number; // 实际写入或更新的行数
  error?: string;
};

export class TaskSyncService {
  /**
   * 从 Supabase 云端拉取当前用户的全部权威任务
   * 严格按 user_id 过滤，保障多用户隔离安全
   */
  static async fetchRemoteTasks(userId?: string, signal?: AbortSignal): Promise<Task[]> {
    const supabase = getSupabase();
    if (!supabase) return [];

    let query = supabase.from('tasks').select('*');
    if (userId) {
      query = query.eq('user_id', userId);
    }

    const { data, error, status } = await withCloudRequestDeadline(async (readSignal) => {
      const ordered = query.order('created_at', { ascending: false });
      ordered.abortSignal?.(readSignal);
      return await ordered;
    }, '待办云端读取超时，本地记录已保留。', { signal });

    if (error) {
      throw new Error(formatCloudReadError(error, '从云端拉取任务失败', status));
    }

    if (!data || !Array.isArray(data)) {
      return [];
    }

    // 每一项经过契约校验过滤
    const tasks: Task[] = [];
    for (const row of data) {
      try {
        tasks.push(remoteRowToTask(row));
      } catch (err) {
        console.warn('[TaskSyncService] 忽略不符合契约的云端任务', err instanceof Error ? err.name : 'UnknownError');
      }
    }
    return tasks;
  }

  /**
   * 按 ID 精确查询当前账号下的指定远程任务（用于 23505 冲突等回执丢失场景的读回核对）
   */
  static async fetchRemoteTaskById(id: string, userId: string): Promise<Task | null> {
    const supabase = getSupabase();
    if (!supabase) return null;

    const { data, error } = await supabase
      .from('tasks')
      .select('*')
      .eq('id', id)
      .eq('user_id', userId)
      .maybeSingle();

    if (error || !data) {
      return null;
    }

    try {
      return remoteRowToTask(data);
    } catch {
      return null;
    }
  }

  /**
   * 创建远程任务
   */
  static async createRemoteTask(task: Task, userId: string, signal?: AbortSignal): Promise<boolean> {
    const supabase = getSupabase();
    if (!supabase) return false;

    const row = taskToRemoteRow(task, userId);
    signal?.throwIfAborted();
    const query = supabase.from('tasks').insert([row]);
    if (signal) query.abortSignal?.(signal);
    const { error } = await query;

    if (error) {
      const isConflict =
        error.code === '23505' ||
        (typeof error.message === 'string' &&
          (error.message.includes('23505') ||
            error.message.toLowerCase().includes('duplicate key') ||
            error.message.toLowerCase().includes('unique constraint')));

      if (isConflict) {
        const conflictErr: any = new Error(error.message);
        conflictErr.code = '23505';
        throw conflictErr;
      }

      console.warn(`[TaskSyncService] 推送新建任务至云端失败 (${task.id}):`, error.message);
      return false;
    }
    return true;
  }

  /**
   * 更新远程任务
   */
  static async updateRemoteTask(id: string, updates: Partial<Task>, userId?: string, signal?: AbortSignal): Promise<boolean> {
    const supabase = getSupabase();
    if (!supabase) return false;

    const updatePayload: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };

    if (updates.title !== undefined) updatePayload.title = updates.title;
    if (updates.description !== undefined) updatePayload.description = updates.description || null;
    if (updates.priority !== undefined) updatePayload.priority = updates.priority;
    if (updates.status !== undefined) updatePayload.status = updates.status;
    if (updates.dueDate !== undefined) {
      updatePayload.due_date = updates.dueDate ? new Date(updates.dueDate).toISOString() : null;
    }
    if (updates.completedAt !== undefined) {
      updatePayload.completed_at = updates.completedAt || null;
    }

    let query = supabase.from('tasks').update(updatePayload).eq('id', id);
    if (userId) {
      query = query.eq('user_id', userId);
    }
    signal?.throwIfAborted();
    const selected = query.select();
    if (signal) selected.abortSignal?.(signal);
    const { data, error } = await selected;

    if (error) {
      console.warn(`[TaskSyncService] 更新云端任务失败 (${id}):`, error.message);
      return false;
    }

    // 必须确认目标行确实写入 (影响行数 > 0)，返回 0 行严正判定为 false！
    const rows = Array.isArray(data) ? data.length : 0;
    if (rows === 0) {
      console.warn(`[TaskSyncService] 更新云端任务返回零行受影响 (${id})`);
      return false;
    }

    return true;
  }

  /**
   * 删除远程任务
   */
  static async deleteRemoteTask(id: string, userId?: string): Promise<boolean> {
    const supabase = getSupabase();
    if (!supabase) return false;

    let query = supabase.from('tasks').delete().eq('id', id);
    if (userId) {
      query = query.eq('user_id', userId);
    }
    const { error } = await query;

    if (error) {
      console.warn(`[TaskSyncService] 从云端删除任务失败 (${id}):`, error.message);
      return false;
    }
    return true;
  }

  /**
   * 核心双向协调：云端权威拉取 + 本地草稿补推
   * 遵循 ADR-005: 云端权威、本地缓存及草稿
   * 
   * 核心机制修复（P1 修复）：
   * 1. 严格区分云端权威快照 (syncedTasks) 与未提交草稿 (draftTasks)；
   * 2. 云端已删除的任务绝不作为本地草稿重新回传（杜绝僵尸复活）；
   * 3. 推送失败的草稿严格保留在 remainingDrafts 中，绝不在同步后丢弃！
   */
  static async syncTasks(
    localTasksOrParams: Task[] | SyncParams,
    userId?: string
  ): Promise<SyncResult> {
    let targetUserId: string;
    let currentSynced: Task[];
    let currentDrafts: Task[];
    const signal = Array.isArray(localTasksOrParams) ? undefined : localTasksOrParams.signal;

    if (Array.isArray(localTasksOrParams)) {
      targetUserId = userId || '';
      currentSynced = localTasksOrParams;
      currentDrafts = [];
    } else {
      targetUserId = localTasksOrParams.userId;
      currentSynced = localTasksOrParams.syncedTasks || [];
      currentDrafts = localTasksOrParams.draftTasks || [];
    }

    try {
      // 1. 从云端拉取当前用户的权威数据 (作为最新权威快照)
      const remoteTasks = await this.fetchRemoteTasks(targetUserId, signal);
      signal?.throwIfAborted();
      const remoteTaskMap = new Map(remoteTasks.map((t) => [t.id, t]));

      // 2. 区分待创建与待更新的草稿 (P1 修复核心：严防虚假成功清除草稿)
      const remainingDrafts: Task[] = [];
      let pushedCount = 0;
      let anyError = '';

      for (const draft of currentDrafts) {
        signal?.throwIfAborted();
        let success = false;
        const existsInCloud = remoteTaskMap.has(draft.id);

        if (existsInCloud) {
          // 云端已存在相同 ID（如首次上传已成功落库，本地在等待期间修改了新标题）：执行 UPDATE 更新云端
          // 核心断言：updateRemoteTask 内部已通过 .select() 校验确认影响行数 > 0
          const updateSuccess = await this.updateRemoteTask(draft.id, draft, targetUserId, signal);
          if (updateSuccess) {
            success = true;
            pushedCount++;
            const existingIdx = remoteTasks.findIndex((t) => t.id === draft.id);
            if (existingIdx !== -1) {
              remoteTasks[existingIdx] = draft;
            } else {
              remoteTasks.unshift(draft);
            }
          }
        } else {
          // 云端尚无该记录：执行 CREATE 插入云端
          try {
            const createSuccess = await this.createRemoteTask(draft, targetUserId, signal);
            if (createSuccess) {
              success = true;
              pushedCount++;
              if (!remoteTasks.some((t) => t.id === draft.id)) {
                remoteTasks.unshift(draft);
              }
            }
          } catch (err: any) {
            // 【审查重点】：仅且仅当捕获到主键冲突 (23505) 时，才降级尝试 UPDATE！
            const isConflict =
              err.code === '23505' ||
              (typeof err.message === 'string' &&
                (err.message.includes('23505') ||
                  err.message.toLowerCase().includes('duplicate key') ||
                  err.message.toLowerCase().includes('unique constraint')));

            if (isConflict) {
              const fallbackUpdateSuccess = await this.updateRemoteTask(draft.id, draft, targetUserId, signal);
              if (fallbackUpdateSuccess) {
                success = true;
                pushedCount++;
                const existingIdx = remoteTasks.findIndex((t) => t.id === draft.id);
                if (existingIdx !== -1) {
                  remoteTasks[existingIdx] = draft;
                } else {
                  remoteTasks.unshift(draft);
                }
              }
            } else {
              // 非主键冲突错误（如权限拒绝 42501、网络故障），坚决不转 UPDATE！
              console.warn(`[TaskSyncService] 推送新建任务失败，非主键冲突拒绝:`, err.message);
            }
          }
        }

        if (!success) {
          // 上传或更新失败（包括受影响 0 行、非主键冲突拒绝等）：严正保留在未提交草稿中，绝不丢弃！
          remainingDrafts.push(draft);
          anyError = `部分草稿未成功上传云端，已安全保留在本地待重试`;
        }
      }

      signal?.throwIfAborted();
      return {
        success: true,
        authoritativeTasks: remoteTasks,
        remainingDrafts,
        pushedDraftsCount: pushedCount,
        error: anyError || undefined,
      };
    } catch (err: any) {
      // 网络断开等异常情况：优雅降级，保留现有本地快照和全部未提交草稿
      return {
        success: false,
        authoritativeTasks: currentSynced,
        remainingDrafts: currentDrafts,
        pushedDraftsCount: 0,
        error: err.message || '任务同步异常',
      };
    }
  }
}
