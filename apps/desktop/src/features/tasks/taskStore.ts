/** 维护按账号划分的任务集合、访客草稿迁移和云端提交队列。 */

import { withCloudRequestDeadline } from '../auth/cloudRequestDeadline';
import { addDaysIso, getLocalIsoDate } from '@/shared/dateTime';
import { createUuidV4 } from '@/shared/uuid';
import { getSafeStorage } from '@/shared/safeStorage';
import { create } from 'zustand';
import {
  Task,
  TaskSchema,
  TaskStatus,
  CreateTaskInput,
  CreateTaskInputSchema,
  UUIDv4Regex,
  isValidCalendarDate,
} from '@personal-hub/contracts';
import { useAuthStore } from '../auth/authStore';
import { TaskSyncService } from './taskSyncService';

// 辅助：获取当前本地日历标准 YYYY-MM-DD（避免东八区凌晨被 UTC 截断为前一天）
export { getLocalIsoDate as getTodayIsoDate };

export interface DeleteGuestDraftsResult {
  success: boolean;
  deletedCount: number;
  remainingCount: number;
  error?: string;
}

export interface TaskState {
  tasks: Task[];
  syncedTasks: Task[];
  draftTasks: Task[];
  isInitialized: boolean;
  isSyncing: boolean;
  lastSyncError: string | null;
  currentUserId: string | null;
  guestDraftsPendingMigration: Task[];
  addTask: (input: CreateTaskInput) => Task;
  addTaskAsync: (input: CreateTaskInput) => Promise<{ task: Task; synced: boolean; error?: string }>;
  updateTask: (id: string, updates: Partial<Task>) => void;
  updateTaskAsync: (id: string, updates: Partial<Task>) => Promise<{ success: boolean; error?: string }>;
  retryTaskSync: (taskId: string) => Promise<{ success: boolean; error?: string }>;
  toggleTask: (id: string) => void;
  deleteTask: (id: string) => void;
  clearCompleted: () => void;
  loadFromStorage: (userId?: string | null) => void;
  switchUserContext: (newUserId: string | null) => Promise<void>;
  syncWithCloud: () => Promise<void>;
  markDraftAsSynced: (taskId: string, expectedUpdatedAt?: string) => void;
  mergeGuestDraftsToCurrentUser: () => Promise<void>;
  dismissGuestDraftsMigration: () => void;
  deleteGuestDrafts: (targetIds: string[]) => DeleteGuestDraftsResult;
}

export const V1_STORAGE_KEY = 'personal-hub:tasks-v1';
export const V2_STORAGE_KEY = 'personal-hub:tasks-v2';
export const V1_MIGRATED_KEY = 'personal-hub:tasks-v1-migrated';
export const V1_PENDING_CLEANUP_KEY = 'personal-hub:tasks-v1-pending-cleanup';

/**
 * 获取多用户隔离的存储 Key
 * 登录用户使用独立命名空间，杜绝多账号间数据串扰
 */
export function getTaskStorageKey(userId?: string | null): string {
  if (userId) {
    return `${V2_STORAGE_KEY}:${userId}`;
  }
  return V2_STORAGE_KEY;
}

// 默认任务种子（全量通过严格 TaskSchema 校验）
export const DEFAULT_TASKS: Task[] = [
  {
    id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
    title: '完成 Personal Hub 桌面 M0 架构搭建与基线评审',
    description: '搭建单仓库架构并实现桌面安装外壳闭环',
    priority: 'urgent',
    status: 'doing',
    dueDate: getLocalIsoDate(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    source: 'manual',
  },
  {
    id: 'c9a646d3-9c61-4cd7-893c-234208a542b2',
    title: '核对课表导入与统一 AI 网关契约设计',
    description: '接入大模型统一网关',
    priority: 'high',
    status: 'todo',
    dueDate: addDaysIso(getLocalIsoDate(), 1),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    source: 'ai',
  },
  {
    id: 'b2d89f1a-8c73-4e3f-91a5-674510b98213',
    title: '实现本地单机持久化过渡层（非 M1 阶段终态）',
    description: '单机存储仅为开发阶段过渡，M1 终态须接通云端存储与课表',
    priority: 'high',
    status: 'todo',
    dueDate: getLocalIsoDate(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    source: 'manual',
  },
];

/**
 * 尝试对先前因配额不足等原因遗留的旧 v1 数据执行异步/延迟清理归档
 */
export function tryCleanPendingV1Archive(storage: Storage): boolean {
  try {
    if (storage.getItem(V1_PENDING_CLEANUP_KEY) === 'true') {
      const v1Raw = storage.getItem(V1_STORAGE_KEY);
      if (v1Raw) {
        storage.setItem(V1_MIGRATED_KEY, v1Raw);
        storage.removeItem(V1_STORAGE_KEY);
      }
      storage.removeItem(V1_PENDING_CLEANUP_KEY);
      return true;
    }
  } catch {
    // 尽力而为，不阻断主流程
  }
  return false;
}

/**
 * 执行一次性 v1 到 v2 迁移
 * 核心机制（P1 修复）：
 * 1. 阶段一：解析并先行提交验证 v2。若 v2 写入或验证失败，中止迁移并返回 null；
 * 2. 阶段二：独立处理旧数据归档与清理。一旦 v2 提交验证成功，归档即便失败（如配额不足）
 *    也绝不回滚迁移结果，保留原 v1 并标记待清理，安全返回 migratedTasks，杜绝被种子任务覆盖！
 */
export function migrateFromV1IfNeeded(): Task[] | null {
  const storage = getSafeStorage();

  let v1Raw: string | null;
  const migratedTasks: Task[] = [];

  // --- 阶段一：解析旧数据并提交验证 V2 ---
  try {
    const v2Raw = storage.getItem(V2_STORAGE_KEY);
    if (v2Raw !== null) {
      return null;
    }

    v1Raw = storage.getItem(V1_STORAGE_KEY);
    if (!v1Raw) {
      return null;
    }

    const parsed = JSON.parse(v1Raw);
    const oldTasks = parsed?.state?.tasks;
    if (!Array.isArray(oldTasks)) {
      return null;
    }

    for (const old of oldTasks) {
      if (!old || typeof old !== 'object') continue;

      const title = typeof old.title === 'string' ? old.title.trim() : '';
      if (!title) continue;

      const validId = typeof old.id === 'string' && UUIDv4Regex.test(old.id)
        ? old.id
        : createUuidV4();

      let dueDate: string | undefined = undefined;
      let rawDueDate: string | undefined = undefined;

      if (typeof old.dueDate === 'string' && old.dueDate.trim().length > 0) {
        const trimmed = old.dueDate.trim();
        if (isValidCalendarDate(trimmed)) {
          dueDate = trimmed;
        } else {
          rawDueDate = `待确认: ${trimmed}`;
        }
      } else if (typeof old.rawDueDate === 'string' && old.rawDueDate.trim().length > 0) {
        rawDueDate = old.rawDueDate.trim();
      }

      const priority = ['low', 'medium', 'high', 'urgent'].includes(old.priority)
        ? old.priority
        : 'medium';
      const status = ['todo', 'doing', 'done', 'cancelled'].includes(old.status)
        ? old.status
        : 'todo';

      const now = new Date().toISOString();
      const createdAt = typeof old.createdAt === 'string' && isValidCalendarDate(old.createdAt)
        ? old.createdAt
        : now;

      const candidate: Task = {
        id: validId,
        title,
        description: typeof old.description === 'string' ? old.description : undefined,
        priority,
        status,
        dueDate,
        rawDueDate,
        createdAt,
        updatedAt: now,
        completedAt: status === 'done'
          ? (typeof old.completedAt === 'string' && isValidCalendarDate(old.completedAt) ? old.completedAt : now)
          : undefined,
        source: ['manual', 'ai', 'import'].includes(old.source) ? old.source : 'manual',
      };

      const result = TaskSchema.safeParse(candidate);
      if (result.success) {
        migratedTasks.push(result.data);
      }
    }

    // 写入并回读验证 v2
    const v2Payload = JSON.stringify({
      state: {
        tasks: migratedTasks,
        isInitialized: true,
      },
      version: 0,
    });
    storage.setItem(V2_STORAGE_KEY, v2Payload);

    const verified = storage.getItem(V2_STORAGE_KEY);
    if (!verified) {
      throw new Error('V2 存储验证失败');
    }
  } catch (stage1Err) {
    console.warn('[TaskStore] v1 数据写入 v2 阶段一失败:', stage1Err);
    return null;
  }

  // --- 阶段二：旧数据归档与清理（独立错误隔离） ---
  try {
    storage.setItem(V1_MIGRATED_KEY, v1Raw);
    storage.removeItem(V1_STORAGE_KEY);
    storage.removeItem(V1_PENDING_CLEANUP_KEY);
  } catch (archiveErr) {
    console.warn(
      '[TaskStore] v2 已安全写入，但归档旧 v1 出现异常（如存储配额不足）。保留原 v1 并标记待清理:',
      archiveErr
    );
    try {
      storage.setItem(V1_PENDING_CLEANUP_KEY, 'true');
    } catch {
      // 容错忽略
    }
  }

  // 阶段一已验证成功，坚决返回迁移结果，绝不返回 null 导致被种子数据覆盖！
  return migratedTasks;
}

// 全局同步批次纪元计数器（P1 修复核心：用于杜绝跨账号或旧请求污染新账号缓存）
let globalSyncEpoch = 0;
let activeTaskSync: {
  userId: string;
  controller: AbortController;
  promise: Promise<void>;
  sentDraftVersions: Map<string, string>;
  rerunRequested: boolean;
} | null = null;

function hasUnsentDraftChanges(
  currentDrafts: Task[],
  sentDraftVersions: Map<string, string>
): boolean {
  return currentDrafts.some((draft) => sentDraftVersions.get(draft.id) !== draft.updatedAt);
}

/**
 * 从存储恢复任务：
 * 1. 严格区分“云端权威快照 (syncedTasks)”与“本地未提交草稿 (draftTasks)”（P1 修复）；
 * 2. 兼容多用户隔离：按 userId 隔离命名空间，杜绝多账号间数据串扰；
 * 3. 兼容前版 v2 数据格式（即使没有 isInitialized 字段，只要 tasks 存在即视为有效数据）；
 * 4. 严格区分“用户已清空（tasks: []）”与“纯首次使用”，合法空列表绝不复活。
 */
export function resolveTasksFromStorage(userId?: string | null): {
  tasks: Task[];
  syncedTasks: Task[];
  draftTasks: Task[];
  isInitialized: boolean;
} {
  const storage = getSafeStorage();
  const storageKey = getTaskStorageKey(userId);
  const v2Raw = storage.getItem(storageKey);

  if (v2Raw !== null) {
    try {
      const parsed = JSON.parse(v2Raw);
      if (parsed && typeof parsed === 'object' && parsed.state && typeof parsed.state === 'object') {
        const syncedTasks: Task[] = [];
        const draftTasks: Task[] = [];

        if (Array.isArray(parsed.state.syncedTasks)) {
          for (const t of parsed.state.syncedTasks) {
            const res = TaskSchema.safeParse(t);
            if (res.success) syncedTasks.push(res.data);
          }
        }

        if (Array.isArray(parsed.state.draftTasks)) {
          for (const t of parsed.state.draftTasks) {
            const res = TaskSchema.safeParse(t);
            if (res.success) draftTasks.push(res.data);
          }
        }

        // 兼容处理：若数据来自旧版 v2 结构（只有 state.tasks），平滑回退
        if (syncedTasks.length === 0 && draftTasks.length === 0 && Array.isArray(parsed.state.tasks)) {
          for (const t of parsed.state.tasks) {
            const res = TaskSchema.safeParse(t);
            if (res.success) syncedTasks.push(res.data);
          }
        }

        const hasValidStateArray =
          Array.isArray(parsed.state.tasks) ||
          Array.isArray(parsed.state.syncedTasks) ||
          Array.isArray(parsed.state.draftTasks);

        if (!userId) {
          tryCleanPendingV1Archive(storage);
        }

        const combined = [...draftTasks, ...syncedTasks];
        // 用户曾经初始化过，哪怕 tasks 为合法空列表 []，必须严格保留，绝不可复活！
        if (hasValidStateArray || parsed.state.isInitialized === true) {
          return { tasks: combined, syncedTasks, draftTasks, isInitialized: true };
        }
      }
    } catch {
      // ignore JSON parse error
    }
  }

  // 若指定了已登录用户但本地暂无独立缓存，返回空列表，等待从云端同步权威数据，绝对不混入种子任务或其它用户数据！
  if (userId) {
    return { tasks: [], syncedTasks: [], draftTasks: [], isInitialized: true };
  }

  // 若无 v2 且无指定用户（单机/离线未登录状态），检查一次性迁移
  const migrated = migrateFromV1IfNeeded();
  if (migrated !== null) {
    return { tasks: migrated, syncedTasks: migrated, draftTasks: [], isInitialized: true };
  }

  // 纯首次全新使用加载种子任务
  return { tasks: DEFAULT_TASKS, syncedTasks: DEFAULT_TASKS, draftTasks: [], isInitialized: true };
}

/**
 * 统一持久化原子提交函数（P1 修复核心）：
 * 1. 杜绝预写与中间件双重写入，全链路只有唯一的持久化写入入口；
 * 2. 存储写入失败时直接同步抛错，阻断内存提交；
 * 3. 磁盘未写成，内存绝不更新，彻底杜绝“提示失败，磁盘实际已保存”的幽灵任务；
 * 4. 严格按照 userId 进行分区持久化，确保不同账号隔离；
 * 5. 同时保存权威快照与本地草稿，保持与旧版 state.tasks 消费端 100% 契约兼容。
 */
function commitTaskMutation(
  set: (next: Partial<TaskState>) => void,
  syncedTasks: Task[],
  draftTasks: Task[],
  userId?: string | null
) {
  const storage = getSafeStorage();
  const storageKey = getTaskStorageKey(userId);
  const draftIds = new Set(draftTasks.map((d) => d.id));
  const safeSynced = syncedTasks.filter((s) => !draftIds.has(s.id));
  const combinedTasks = [...draftTasks, ...safeSynced];
  const payload = JSON.stringify({
    state: {
      tasks: combinedTasks, // 保持旧版结构兼容性
      syncedTasks: safeSynced,
      draftTasks,
      isInitialized: true,
    },
    version: 1,
  });

  // 唯一持久化写入：仅且仅执行单次写盘到对应账户的存储空间
  storage.setItem(storageKey, payload);

  // 只有且仅在物理存储写入成功后，才提交内存状态
  set({
    tasks: combinedTasks,
    syncedTasks: safeSynced,
    draftTasks,
    isInitialized: true,
  });
}

const initialData = resolveTasksFromStorage();

export const useTaskStore = create<TaskState>((set, get) => ({
  tasks: initialData.tasks,
  syncedTasks: initialData.syncedTasks,
  draftTasks: initialData.draftTasks,
  isInitialized: initialData.isInitialized,
  isSyncing: false,
  lastSyncError: null,
  currentUserId: null,
  guestDraftsPendingMigration: [],

  switchUserContext: async (newUserId: string | null) => {
    // 1. 批次自增：立即使之前正在运行的所有未决异步同步请求失效（P1 修复核心）
    globalSyncEpoch++;
    activeTaskSync?.controller.abort();
    activeTaskSync = null;

    // 2. 从新用户专属物理分区加载本地缓存
    const loaded = resolveTasksFromStorage(newUserId);

    // 3. P2 需求：登录后检测访客分区是否有未提交的访客草稿
    let pendingGuestDrafts: Task[] = [];
    if (newUserId) {
      const guestData = resolveTasksFromStorage(null);
      const defaultIds = new Set(DEFAULT_TASKS.map((d) => d.id));
      pendingGuestDrafts =
        guestData.draftTasks.length > 0
          ? guestData.draftTasks
          : guestData.tasks.filter((t) => !defaultIds.has(t.id));
    }

    set({
      currentUserId: newUserId,
      tasks: loaded.tasks,
      syncedTasks: loaded.syncedTasks,
      draftTasks: loaded.draftTasks,
      isInitialized: loaded.isInitialized,
      isSyncing: false,
      lastSyncError: null,
      guestDraftsPendingMigration: pendingGuestDrafts,
    });

    // 4. 若为已登录用户，立即触发与云端权威同步
    if (newUserId) {
      await get().syncWithCloud();
    }
  },

  addTask: (rawInput) => {
    // 1. 严格契约校验
    const validatedInput = CreateTaskInputSchema.parse(rawInput);

    // 1.5 Store 级 ID 幂等去重：调用方传入稳定 UUIDv4 时，若当前账号已存在同 ID 任务，直接复用不重复插入
    if (validatedInput.id) {
      const existingSynced = get().syncedTasks.find((t) => t.id === validatedInput.id);
      if (existingSynced) {
        return existingSynced;
      }
      const existingDraft = get().draftTasks.find((t) => t.id === validatedInput.id);
      if (existingDraft) {
        return existingDraft;
      }
    }

    const newTaskCandidate: Task = {
      id: validatedInput.id ?? createUuidV4(),
      title: validatedInput.title,
      description: validatedInput.description,
      priority: validatedInput.priority,
      status: 'todo',
      dueDate: validatedInput.dueDate,
      rawDueDate: validatedInput.rawDueDate,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      source: validatedInput.source,
    };

    const newTask = TaskSchema.parse(newTaskCandidate);
    const currentUser = useAuthStore.getState().user;

    // 2. 新增任务首先进入 draftTasks（未提交草稿），原子写盘存入当前空间
    const nextDrafts = [newTask, ...get().draftTasks];
    commitTaskMutation(set, get().syncedTasks, nextDrafts, currentUser?.id);

    // 3. 若已登录云端，异步推送到 Supabase
    if (currentUser) {
      const sentSnapshot = newTask;
      TaskSyncService.createRemoteTask(sentSnapshot, currentUser.id)
        .then((success) => {
          if (success) {
            // 云端确认保存成功：严格核对版本，仅当草稿期间未被再次修改时才移入 syncedTasks
            get().markDraftAsSynced(sentSnapshot.id, sentSnapshot.updatedAt);
          } else {
            console.warn('[useTaskStore] 任务推送云端失败，已安全保留在未提交草稿中:');
          }
        })
        .catch((err) => {
          console.warn('[useTaskStore] 任务推送云端异常，已安全保留在未提交草稿中:', err);
        });
    }

    return newTask;
  },

  addTaskAsync: async (rawInput) => {
    // 1. 严格契约校验
    const validatedInput = CreateTaskInputSchema.parse(rawInput);
    const currentUser = useAuthStore.getState().user;

    // 1.5 Store 级 ID 幂等去重：防止崩溃重启或并发重试对同一预生成任务 ID 重复落盘
    let targetTask: Task | null = null;
    let isReusedDraft = false;
    if (validatedInput.id) {
      const existingSynced = get().syncedTasks.find((t) => t.id === validatedInput.id);
      if (existingSynced) {
        return { task: existingSynced, synced: true };
      }
      const existingDraft = get().draftTasks.find((t) => t.id === validatedInput.id);
      if (existingDraft) {
        targetTask = existingDraft;
        isReusedDraft = true;
      }
    }

    if (!targetTask) {
      const newTaskCandidate: Task = {
        id: validatedInput.id ?? createUuidV4(),
        title: validatedInput.title,
        description: validatedInput.description,
        priority: validatedInput.priority,
        status: 'todo',
        dueDate: validatedInput.dueDate,
        rawDueDate: validatedInput.rawDueDate,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        source: validatedInput.source,
      };

      targetTask = TaskSchema.parse(newTaskCandidate);

      // 2. 本地草稿写盘 (原子落盘)
      const nextDrafts = [targetTask, ...get().draftTasks];
      commitTaskMutation(set, get().syncedTasks, nextDrafts, currentUser?.id);
    }

    // 3. 若未登录，直接完成本地持久化
    if (!currentUser) {
      return { task: targetTask, synced: false };
    }

    // 4. 若已登录，统一执行单次云端同步（支持 23505 主键冲突幂等回读确认）
    try {
      const ok = await TaskSyncService.createRemoteTask(targetTask, currentUser.id);
      if (ok) {
        get().markDraftAsSynced(targetTask.id, targetTask.updatedAt);
        return { task: targetTask, synced: true };
      }
      return {
        task: targetTask,
        synced: false,
        error: '云端数据库响应失败或网络离线，已保留为本地草稿，请点击重试同步至云端。',
      };
    } catch (err: any) {
      if (err?.code === '23505') {
        const remote = await TaskSyncService.fetchRemoteTaskById(targetTask.id, currentUser.id);
        if (remote) {
          get().markDraftAsSynced(targetTask.id, targetTask.updatedAt);
          return { task: remote, synced: true };
        }
      }
      return {
        task: targetTask,
        synced: false,
        error: isReusedDraft
          ? `已复用本地草稿（未重复创建），云端同步暂未成功 (${err.message || '网络通信故障'})。`
          : `云端服务异常 (${err.message || '网络通信故障'})，已保留为本地草稿，可点击重试。`,
      };
    }
  },

  retryTaskSync: async (taskId: string) => {
    const currentUser = useAuthStore.getState().user;
    if (!currentUser) {
      return { success: false, error: '未登录用户无法同步至云端' };
    }

    const targetDraft =
      get().draftTasks.find((t) => t.id === taskId) ||
      get().tasks.find((t) => t.id === taskId);

    if (!targetDraft) {
      return { success: false, error: `未找到待重试草稿任务 (ID: ${taskId})` };
    }

    try {
      const ok = await TaskSyncService.createRemoteTask(targetDraft, currentUser.id);
      if (ok) {
        get().markDraftAsSynced(targetDraft.id, targetDraft.updatedAt);
        return { success: true };
      }
      return { success: false, error: '重试推送云端失败，仍保留在本地草稿' };
    } catch (err: any) {
      // 【核心 P1 防御 2】：云端已落库但回执丢失边缘场景自愈核对
      const isConflict =
        err?.code === '23505' ||
        (typeof err?.message === 'string' &&
          (err.message.includes('23505') ||
            err.message.toLowerCase().includes('duplicate key') ||
            err.message.toLowerCase().includes('unique constraint')));

      if (isConflict) {
        try {
          // 先读回当前账号下的原任务，核对已批准的内容再确认成功
          let remoteTask: Task | null = null;
          if (typeof TaskSyncService.fetchRemoteTaskById === 'function') {
            remoteTask = await TaskSyncService.fetchRemoteTaskById(targetDraft.id, currentUser.id);
          }
          if (!remoteTask && typeof TaskSyncService.fetchRemoteTasks === 'function') {
            const list = await TaskSyncService.fetchRemoteTasks(currentUser.id);
            remoteTask = list.find((t) => t.id === targetDraft.id) || null;
          }

          if (remoteTask) {
            const isAllFieldsMatch =
              remoteTask.id === targetDraft.id &&
              remoteTask.title === targetDraft.title &&
              remoteTask.priority === targetDraft.priority &&
              (remoteTask.dueDate || undefined) === (targetDraft.dueDate || undefined) &&
              (remoteTask.description || undefined) === (targetDraft.description || undefined) &&
              remoteTask.status === targetDraft.status;

            if (isAllFieldsMatch) {
              if (import.meta.env?.DEV) {
                console.log(
                  `[useTaskStore] 重试捕获 23505 主键已存在，读回核对远程任务所有已批准字段完全一致，自愈确认同步成功`
                );
              }
              get().markDraftAsSynced(targetDraft.id, targetDraft.updatedAt);
              return { success: true };
            } else {
              console.warn(
                `[useTaskStore] 重试捕获 23505 但云端字段内容不一致 (标题/优先级/截止日期/备注存在差异)，保留本地草稿以防覆盖`
              );
              return {
                success: false,
                error: `云端已存在相同 ID 任务但字段内容不一致（优先级/截止日期/备注冲突），已安全保留本地草稿以防数据被覆盖！(ID: ${targetDraft.id})`,
              };
            }
          }
        } catch (readErr) {
          console.warn('[useTaskStore] 尝试读回核对冲突任务失败:', readErr);
        }
      }

      return { success: false, error: err.message || '重试推送云端网络异常' };
    }
  },

  markDraftAsSynced: (taskId: string, expectedUpdatedAt?: string) => {
    const targetDraft = get().draftTasks.find((t) => t.id === taskId);
    if (!targetDraft) return;

    // 【核心 P1 防御】：严格核对版本！
    // 若提供了 expectedUpdatedAt，且当前草稿的 updatedAt 与其不一致，
    // 说明在上传网络请求飞行期间，用户对该草稿产生了新的修改。
    // 此时绝对不能将带最新修改的草稿标记为已同步！后续修改必须继续留在 draftTasks 中待下一轮同步！
    if (expectedUpdatedAt && targetDraft.updatedAt !== expectedUpdatedAt) {
      if (import.meta.env?.DEV) {
        console.log(
          `[useTaskStore] 收到旧版本上传回执，本地草稿已被修改更新，保留未提交草稿！`
        );
      }
      return;
    }

    const nextDrafts = get().draftTasks.filter((t) => t.id !== taskId);
    const nextSynced = [targetDraft, ...get().syncedTasks.filter((t) => t.id !== taskId)];
    const currentUser = useAuthStore.getState().user;
    commitTaskMutation(set, nextSynced, nextDrafts, currentUser?.id);
  },

  updateTask: (id, updates) => {
    const current = get().tasks.find((t) => t.id === id);
    if (!current) return;

    const candidate = {
      ...current,
      ...updates,
      updatedAt: new Date().toISOString(),
    };

    const validated = TaskSchema.parse(candidate);
    const currentUser = useAuthStore.getState().user;

    // 【核心 P1 防御 3】：未同步到云端的修改必须保留为待同步草稿 (draftTasks)！
    // 绝不可直接留在 syncedTasks 中，避免被下一次拉取覆盖！
    const nextDrafts = [validated, ...get().draftTasks.filter((t) => t.id !== id)];
    const nextSynced = get().syncedTasks.filter((t) => t.id !== id);

    commitTaskMutation(set, nextSynced, nextDrafts, currentUser?.id);

    if (currentUser) {
      const sentSnapshot = validated;
      TaskSyncService.updateRemoteTask(id, sentSnapshot, currentUser.id)
        .then((success) => {
          if (success) {
            get().markDraftAsSynced(sentSnapshot.id, sentSnapshot.updatedAt);
          } else {
            console.warn('[useTaskStore] 异步推送更新任务至云端失败，已保留在未提交草稿中:');
          }
        })
        .catch((err) => {
          console.warn('[useTaskStore] 异步推送更新任务至云端异常，已保留在未提交草稿中:', err);
        });
    }
  },

  updateTaskAsync: async (id: string, updates: Partial<Task>) => {
    const current = get().tasks.find((t) => t.id === id);
    if (!current) {
      return { success: false, error: `目标待办不存在或已被删除 (ID: ${id})` };
    }

    const candidate = {
      ...current,
      ...updates,
      updatedAt: new Date().toISOString(),
    };
    const validated = TaskSchema.parse(candidate);
    const currentUser = useAuthStore.getState().user;

    // 【核心 P1 防御 3】：未同步到云端的修改必须保留为待同步草稿 (draftTasks)！
    const nextDrafts = [validated, ...get().draftTasks.filter((t) => t.id !== id)];
    const nextSynced = get().syncedTasks.filter((t) => t.id !== id);

    commitTaskMutation(set, nextSynced, nextDrafts, currentUser?.id);

    if (!currentUser) {
      return { success: true };
    }

    try {
      const ok = await TaskSyncService.updateRemoteTask(id, validated, currentUser.id);
      if (ok) {
        get().markDraftAsSynced(validated.id, validated.updatedAt);
        return { success: true };
      }
      return {
        success: false,
        error: '云端数据库更新失败或网络离线，已保留本地修改为待同步草稿，请点击重试同步至云端。',
      };
    } catch (err: any) {
      return { success: false, error: err.message || '云端更新网络异常' };
    }
  },

  toggleTask: (id) => {
    const target = get().tasks.find((t) => t.id === id);
    if (!target) return;

    const newStatus: TaskStatus = target.status === 'done' ? 'todo' : 'done';
    const updated: Task = {
      ...target,
      status: newStatus,
      completedAt: newStatus === 'done' ? new Date().toISOString() : undefined,
      updatedAt: new Date().toISOString(),
    };
    const validated = TaskSchema.parse(updated);
    const currentUser = useAuthStore.getState().user;

    const nextDrafts = [validated, ...get().draftTasks.filter((t) => t.id !== id)];
    const nextSynced = get().syncedTasks.filter((t) => t.id !== id);

    commitTaskMutation(set, nextSynced, nextDrafts, currentUser?.id);

    if (currentUser) {
      const sentSnapshot: Task = validated;
      TaskSyncService.updateRemoteTask(id, sentSnapshot, currentUser.id)
        .then((success) => {
          if (success) {
            get().markDraftAsSynced(sentSnapshot.id, sentSnapshot.updatedAt);
          }
        })
        .catch((err) => {
          console.warn('[useTaskStore] 异步推送切换状态至云端异常:', err);
        });
    }
  },

  deleteTask: (id) => {
    const nextDrafts = get().draftTasks.filter((t) => t.id !== id);
    const nextSynced = get().syncedTasks.filter((t) => t.id !== id);
    const currentUser = useAuthStore.getState().user;
    commitTaskMutation(set, nextSynced, nextDrafts, currentUser?.id);

    if (currentUser) {
      TaskSyncService.deleteRemoteTask(id, currentUser.id).catch((err) => {
        console.warn('[useTaskStore] 异步从云端删除任务异常:', err);
      });
    }
  },

  clearCompleted: () => {
    const completedDrafts = get().draftTasks.filter((t) => t.status === 'done');
    const completedSynced = get().syncedTasks.filter((t) => t.status === 'done');

    const nextDrafts = get().draftTasks.filter((t) => t.status !== 'done');
    const nextSynced = get().syncedTasks.filter((t) => t.status !== 'done');

    const currentUser = useAuthStore.getState().user;
    commitTaskMutation(set, nextSynced, nextDrafts, currentUser?.id);

    if (currentUser) {
      for (const t of [...completedDrafts, ...completedSynced]) {
        TaskSyncService.deleteRemoteTask(t.id, currentUser.id).catch((err) => {
          console.warn('[useTaskStore] 异步批量删除云端任务异常:', err);
        });
      }
    }
  },

  loadFromStorage: (userId?: string | null) => {
    const targetUserId = userId !== undefined ? userId : get().currentUserId;
    const loaded = resolveTasksFromStorage(targetUserId);
    set({
      tasks: loaded.tasks,
      syncedTasks: loaded.syncedTasks,
      draftTasks: loaded.draftTasks,
      isInitialized: loaded.isInitialized,
    });
  },

  // 每个账号同时只运行一批同步；期间有草稿更新时，按本次发送的版本比较并有限续跑。
  syncWithCloud: () => {
    const currentUser = useAuthStore.getState().user;
    if (!currentUser || get().currentUserId !== currentUser.id) return Promise.resolve();
    if (activeTaskSync?.userId === currentUser.id) {
      if (hasUnsentDraftChanges(get().draftTasks, activeTaskSync.sentDraftVersions)) {
        activeTaskSync.rerunRequested = true;
      }
      return activeTaskSync.promise;
    }
    const controller = new AbortController();

    // 记录本次同步批次纪元及目标用户
    const syncEpoch = ++globalSyncEpoch;
    const syncTargetUserId = currentUser.id;

    const entry = {
      userId: syncTargetUserId,
      controller,
      promise: Promise.resolve(),
      sentDraftVersions: new Map<string, string>(),
      rerunRequested: false,
    };

    set({ isSyncing: true, lastSyncError: null });
    const promise = (async () => {
      try {
        for (let pass = 0; pass < 3; pass += 1) {
          entry.rerunRequested = false;
          // 记录本轮同步发起时的草稿与版本戳快照
          const draftsSent = get().draftTasks;
          const sentDraftMap = new Map(draftsSent.map((d) => [d.id, d]));
          entry.sentDraftVersions = new Map(draftsSent.map((d) => [d.id, d.updatedAt]));

          const result = await withCloudRequestDeadline((signal) => TaskSyncService.syncTasks({
            syncedTasks: get().syncedTasks,
            draftTasks: draftsSent,
            userId: syncTargetUserId,
            signal,
          }), '待办同步超时，本地记录和草稿已保留。', { timeoutMs: 30_000, signal: controller.signal });

          // 【核心 P1 防御】：核对当前会话和同步批次，丢弃过期结果！
          const activeUser = useAuthStore.getState().user;
          const activeUserId = get().currentUserId;
          if (
            syncEpoch !== globalSyncEpoch ||
            activeUserId !== syncTargetUserId ||
            activeUser?.id !== syncTargetUserId
          ) {
            console.warn(
              `[useTaskStore] 丢弃已过期的同步响应`
            );
            return; // 丢弃过期结果，绝对不污染新账号缓存与内存！
          }

          if (result.success) {
            // 【核心 P1 修复】：协调合并同步飞行期间发生变动的草稿与权威任务！
            // 绝不直接用 result.remainingDrafts 覆盖当前草稿！
            const currentDrafts = get().draftTasks;
            const currentDraftMap = new Map(currentDrafts.map((d) => [d.id, d]));
            const remainingDraftMap = new Map(result.remainingDrafts.map((d) => [d.id, d]));

            // 1. 同步开始后新创建的草稿：当前草稿中不在发起同步集合中的项，必须 100% 完整保留！
            const newlyCreatedDrafts = currentDrafts.filter((d) => !sentDraftMap.has(d.id));

            // 2. 本次同步上传失败的草稿（在 result.remainingDrafts 中）：
            //    如果用户在同步飞行期间对其进行了修改，使用当前 Store 中的最新修改版本！
            const failedDrafts = result.remainingDrafts.map((d) => {
              const inCurrent = currentDraftMap.get(d.id);
              return inCurrent || d;
            });

            // 3. 本次同步成功上传的草稿（在 draftsSent 中且不在 remainingDraftMap 中）：
            //    若用户在同步飞行期间对该草稿又进行了新的修改（currentDrafts 中的 updatedAt > sentDraft.updatedAt），
            //    说明本地有了更新的未提交修改，必须继续保留在草稿中以便下一轮同步！
            const modifiedDuringSyncDrafts: Task[] = [];
            for (const sentDraft of draftsSent) {
              if (!remainingDraftMap.has(sentDraft.id)) {
                const inCurrent = currentDraftMap.get(sentDraft.id);
                if (inCurrent && inCurrent.updatedAt !== sentDraft.updatedAt) {
                  modifiedDuringSyncDrafts.push(inCurrent);
                }
              }
            }

            // 组装最终的草稿列表（保持新建草稿在最前，且 ID 唯一）
            const finalDraftsMap = new Map<string, Task>();
            for (const d of [...newlyCreatedDrafts, ...modifiedDuringSyncDrafts, ...failedDrafts]) {
              finalDraftsMap.set(d.id, d);
            }
            const finalDrafts = Array.from(finalDraftsMap.values());

            // 组装权威快照：若云端任务与草稿重叠，以草稿优先
            const finalDraftIds = new Set(finalDrafts.map((d) => d.id));
            const authoritativeSynced = result.authoritativeTasks.filter(
              (t) => !finalDraftIds.has(t.id)
            );

            commitTaskMutation(set, authoritativeSynced, finalDrafts, syncTargetUserId);
            const shouldFollowUp =
              pass < 2 &&
              entry.rerunRequested &&
              !controller.signal.aborted &&
              hasUnsentDraftChanges(finalDrafts, entry.sentDraftVersions);
            if (shouldFollowUp) {
              set({ isSyncing: true, lastSyncError: null });
              continue;
            }
            set({ isSyncing: false, lastSyncError: result.error || null });
            return;
          } else {
            set({ isSyncing: false, lastSyncError: result.error || '云端同步异常' });
            return;
          }
        }
      } catch (err: unknown) {
        const activeUser = useAuthStore.getState().user;
        const activeUserId = get().currentUserId;
        if (
          syncEpoch !== globalSyncEpoch ||
          activeUserId !== syncTargetUserId ||
          activeUser?.id !== syncTargetUserId
        ) {
          return;
        }
        set({ isSyncing: false, lastSyncError: err instanceof Error ? err.message : '云端同步异常' });
      } finally {
        if (activeTaskSync?.controller === controller) activeTaskSync = null;
      }
    })();
    entry.promise = promise;
    activeTaskSync = entry;
    return promise;
  },

  mergeGuestDraftsToCurrentUser: async () => {
    const draftsToMigrate = get().guestDraftsPendingMigration;
    if (draftsToMigrate.length === 0) return;

    const currentUser = useAuthStore.getState().user;
    if (!currentUser) return;

    // 1. 将访客草稿合并至当前登录用户的草稿列表中
    const nextDrafts = [...draftsToMigrate, ...get().draftTasks];
    commitTaskMutation(set, get().syncedTasks, nextDrafts, currentUser.id);

    // 2. 清理访客分区中已迁移的草稿
    const storage = getSafeStorage();
    const guestData = resolveTasksFromStorage(null);
    const migrateIds = new Set(draftsToMigrate.map((d) => d.id));
    const remainingGuestTasks = guestData.tasks.filter((t) => !migrateIds.has(t.id));
    const remainingGuestSynced = guestData.syncedTasks.filter((t) => !migrateIds.has(t.id));
    const remainingGuestDrafts = guestData.draftTasks.filter((t) => !migrateIds.has(t.id));

    storage.setItem(
      V2_STORAGE_KEY,
      JSON.stringify({
        state: {
          tasks: remainingGuestTasks.length > 0 ? remainingGuestTasks : DEFAULT_TASKS,
          syncedTasks: remainingGuestSynced.length > 0 ? remainingGuestSynced : DEFAULT_TASKS,
          draftTasks: remainingGuestDrafts,
          isInitialized: true,
        },
        version: 1,
      })
    );

    // 3. 关闭提示并触发同步
    set({ guestDraftsPendingMigration: [] });
    await get().syncWithCloud();
  },

  dismissGuestDraftsMigration: () => {
    set({ guestDraftsPendingMigration: [] });
  },

  deleteGuestDrafts: (targetIds: string[]): DeleteGuestDraftsResult => {
    const targetIdSet = new Set(
      targetIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    );
    const pendingBefore = get().guestDraftsPendingMigration;

    if (targetIdSet.size === 0) {
      return {
        success: true,
        deletedCount: 0,
        remainingCount: pendingBefore.length,
      };
    }

    const storage = getSafeStorage();
    const guestData = resolveTasksFromStorage(null);

    const guestExistingIds = new Set<string>();
    for (const t of guestData.draftTasks) guestExistingIds.add(t.id);
    for (const t of guestData.syncedTasks) guestExistingIds.add(t.id);
    for (const t of guestData.tasks) guestExistingIds.add(t.id);

    const remainingGuestDrafts = guestData.draftTasks.filter((t) => !targetIdSet.has(t.id));
    const remainingDraftIds = new Set(remainingGuestDrafts.map((t) => t.id));
    const remainingGuestSynced = guestData.syncedTasks.filter(
      (t) => !targetIdSet.has(t.id) && !remainingDraftIds.has(t.id)
    );
    const remainingGuestTasks = [...remainingGuestDrafts, ...remainingGuestSynced];

    const deletedCount = Array.from(targetIdSet).filter((id) => guestExistingIds.has(id)).length;

    const payload = JSON.stringify({
      state: {
        tasks: remainingGuestTasks,
        syncedTasks: remainingGuestSynced,
        draftTasks: remainingGuestDrafts,
        isInitialized: true,
      },
      version: 1,
    });

    let previousRaw: string | null;
    try {
      previousRaw = storage.getItem(V2_STORAGE_KEY);
    } catch {
      previousRaw = null;
    }

    // 1. 先执行持久化写入；若写入本身抛错，原访客数据未被修改，返回可重试失败
    try {
      storage.setItem(V2_STORAGE_KEY, payload);
    } catch (err: unknown) {
      return {
        success: false,
        deletedCount: 0,
        remainingCount: get().guestDraftsPendingMigration.length,
        error:
          err instanceof Error && err.message
            ? err.message
            : '本地存储写入失败，请重试',
      };
    }

    // 2. 写入已成功返回：仅在回读正常返回且明确证明新内容未落盘时判定失败；
    //    若紧接着的回读本身抛错，写入已提交，绝不误报「原访客草稿已保留」
    let verified: string | null | undefined = undefined;
    try {
      verified = storage.getItem(V2_STORAGE_KEY);
    } catch (readErr) {
      console.warn('[useTaskStore] 删除访客草稿已写入本地存储，但回读校验异常:', readErr);
    }

    if (verified !== undefined && verified !== payload) {
      if (verified !== previousRaw && previousRaw !== null) {
        try {
          storage.setItem(V2_STORAGE_KEY, previousRaw);
        } catch {
          // 忽略回滚写入异常
        }
      }
      return {
        success: false,
        deletedCount: 0,
        remainingCount: get().guestDraftsPendingMigration.length,
        error: '本地存储写入校验未通过，请重试',
      };
    }

    const nextPending = get().guestDraftsPendingMigration.filter(
      (t) => !targetIdSet.has(t.id)
    );
    set({ guestDraftsPendingMigration: nextPending });

    return {
      success: true,
      deletedCount,
      remainingCount: nextPending.length,
    };
  },
}));

// 监听认证用户变更，自动切换隔离上下文
useAuthStore.subscribe((state, prevState) => {
  const prevId = prevState?.user?.id || null;
  const currentId = state?.user?.id || null;
  if (prevId !== currentId) {
    useTaskStore.getState().switchUserContext(currentId).catch((err) => {
      console.warn('[useTaskStore] 自动切换用户上下文失败:', err);
    });
  }
});

// 兼容中间件辅助接口（防未来调用扩展）
(useTaskStore as any).persist = {
  rehydrate: () => useTaskStore.getState().loadFromStorage(),
  hasHydrated: () => true,
  clearStorage: () => getSafeStorage().removeItem(V2_STORAGE_KEY),
  getOptions: () => ({ name: V2_STORAGE_KEY }),
};

if (import.meta.env?.VITE_PH_E2E === '1' && typeof window !== 'undefined') {
  (window as any).useTaskStore = useTaskStore;
}
