/** 将用户确认的助手动作分派给对应执行器，按审批状态防止重复执行。 */

import { createUuidV4 } from '@/shared/uuid';
import { Task, CreateTaskInput } from '@personal-hub/contracts';
import type { Course, SemesterConfig } from '../schedule/types';
import { readPersistedScheduleSnapshot } from '../schedule/scheduleStore';
import { ScheduleSyncService } from '../schedule/scheduleSyncService';
import {
  ScheduleRescheduleParams,
  ScheduleReplicateWeekParams,
  buildRescheduleMutationCourses,
  getMergedUserCourses,
  isCourseActiveInWeek,
  verifyRescheduledCoursesInSnapshot,
  setPendingReplicateProposal,
} from '../schedule/scheduleToolsService';
import { ComputerUseService } from '../computerUse/computerUseService';
import type { InAppComputerUseParams, InAppExecutionResult } from '../computerUse/inAppComputerUseService';
import {
  getActiveInAppTask,
  isTaskCancelled,
  resetTaskCancellation,
  setActiveInAppTask,
} from '../computerUse/inAppTaskState';

export interface ToolCallExecution {
  id: string;
  name:
    | 'tasks.create'
    | 'tasks.update'
    | 'tasks.list'
    | 'schedule.reschedule'
    | 'schedule.replicate_week'
    | 'schedule.list'
    | 'computer_use.notepad'
    | string;
  userId?: string | null; // 请求生成时的用户 ID (用于跨账号隔离校验，可选)
  params: Record<string, any>;
  originalSnapshot?: Partial<Task> & Record<string, any>; // update/reschedule 时记录原始字段快照用于对比与重试
  status: 'pending_approval' | 'executed' | 'rejected' | 'failed';
  createdTaskId?: string; // 记录首次尝试写入成功创建的本地任务 ID (用于失败后安全重试，防重复新建)
  result?: string;
  error?: string;
  createdAt?: string;
}

export interface ScheduleStoreApprovalContext {
  activeUserId: string | null;
  semester: SemesterConfig;
  syncedCourses: Course[];
  draftCourses: Course[];
  lastSyncError?: string | null;
  saveCoursesAsDrafts: (courses: Course[]) => void;
  submitDraftsToCloud: () => Promise<boolean>;
  applyRescheduleAtomicResult?: (
    updatedSourceCourse: Course,
    createdMovedCourse: Course | null
  ) => void;
  rescheduleCourseAtomic?: (params: {
    userId: string;
    sourceCourseId: string;
    sourceUpdatedWeeks: number[];
    movedCourse: Course | null;
    sourceCourse?: Course | null;

  }) => Promise<{ success: boolean; error?: string }>;
  getVisibleCoursesForWeek: (weekNumber: number) => Course[];
  getLatestState?: () => {
    syncedCourses: Course[];
    draftCourses: Course[];
    lastSyncError?: string | null;
  };
  fetchRemoteCourses?: (userId: string) => Promise<Course[]>;
  readLocalSnapshot?: (userId: string | null) => {
    syncedCourses: Course[];
    draftCourses: Course[];
  };
  applySyncedCoursesSnapshot?: (courses: Course[]) => void;
}

export interface ApprovalExecutionResult {
  success: boolean;
  status: 'executed' | 'rejected' | 'failed' | 'ignored';
  task?: Task;
  updatedFields?: Record<string, { from?: any; to: any }>;
  error?: string;
}

export interface TaskStoreApprovalContext {
  tasks?: Task[];
  draftTasks?: Task[];
  addTask: (input: CreateTaskInput) => Task;
  updateTask?: (id: string, updates: Partial<Task>) => void;
  addTaskAsync?: (input: CreateTaskInput) => Promise<{ task: Task; synced: boolean; error?: string }>;
  updateTaskAsync?: (id: string, updates: Partial<Task>) => Promise<{ success: boolean; error?: string }>;
  retryTaskSync?: (taskId: string) => Promise<{ success: boolean; error?: string }>;
  cloudSyncStatus?: 'success' | 'failed';
  cloudSyncError?: string;
  createRemoteTask?: (task: Task, userId: string) => Promise<boolean> | boolean;
  updateRemoteTask?: (id: string, updates: Partial<Task>, userId: string) => Promise<boolean> | boolean;
}

/**
 * 解析重载参数，提取 activeUserId 与 taskStore
 */
function resolveApprovalArgs(
  toolCall: ToolCallExecution,
  activeUserIdOrStore: string | null | undefined | TaskStoreApprovalContext,
  optionalStore?: TaskStoreApprovalContext
): { activeUserId: string | null; taskStore: TaskStoreApprovalContext } {
  if (
    activeUserIdOrStore !== null &&
    typeof activeUserIdOrStore === 'object' &&
    'addTask' in activeUserIdOrStore
  ) {
    return {
      activeUserId: toolCall.userId ?? null,
      taskStore: activeUserIdOrStore as TaskStoreApprovalContext,
    };
  }

  return {
    activeUserId: (activeUserIdOrStore as string | null) ?? null,
    taskStore: (optionalStore || ({} as any)) as TaskStoreApprovalContext,
  };
}

/**
 * 审批执行器（同步核心业务逻辑与安全隔离屏障）
 * 严格落实规格书与审查要求：
 * 1. 状态判断：非待审批或失败（重试）状态直接忽略；
 * 2. 幂等拦截：已成功执行的调用 ID 阻止重复点击执行；
 * 3. 跨账号隔离：审批期间若用户切换账号，严格阻断跨账号写入；
 * 4. 真实写入与云端故障安全回滚：支持云端/存储写入失败后安全重试，不污染已执行锁。
 */
export function executeToolApproval(
  toolCall: ToolCallExecution,
  executedIds: Set<string>,
  activeUserIdOrStore: string | null | undefined | TaskStoreApprovalContext,
  optionalStore?: TaskStoreApprovalContext
): ApprovalExecutionResult {
  const { activeUserId, taskStore } = resolveApprovalArgs(
    toolCall,
    activeUserIdOrStore,
    optionalStore
  );

  // 1. 幂等防重：如果该调用 ID 已经成功完成，严格阻止重复点击与重复调用
  if (executedIds.has(toolCall.id)) {
    return {
      success: false,
      status: 'ignored',
      error: '该工具请求已执行完毕，已阻止重复调用',
    };
  }

  // 2. 状态判断：非待审批或失败（重试）状态，直接忽略
  if (toolCall.status !== 'pending_approval' && toolCall.status !== 'failed') {
    return {
      success: false,
      status: 'ignored',
      error: '工具调用非待审批状态',
    };
  }

  // 3. 【核心安全准则】：审批期间切换账号防御！
  // 若生成审批请求时的账号与当前活跃登录账号不一致，坚决拒绝跨账号写入！
  if (toolCall.userId !== undefined && toolCall.userId !== activeUserId) {
    const origUser = toolCall.userId || '访客模式';
    const currUser = activeUserId || '访客模式';
    const errorMsg = `账号已切换拦截：该待办写入请求由 [${origUser}] 发起，当前登录为 [${currUser}]，已安全阻断跨账号写入！`;
    toolCall.status = 'failed';
    toolCall.error = errorMsg;
    return {
      success: false,
      status: 'failed',
      error: errorMsg,
    };
  }

  // 4. 执行 tasks.create 写入
  if (toolCall.name === 'tasks.create') {
    if (!toolCall.params.title || !toolCall.params.title.trim()) {
      executedIds.delete(toolCall.id);
      return {
        success: false,
        status: 'failed',
        error: '待办标题不能为空',
      };
    }

    try {
      // 4.1 检查是否为失败重试 (已有草稿任务 ID，绝不重复创建)
      let createdTask: Task | undefined;
      if (toolCall.createdTaskId) {
        const pool = [...(taskStore.draftTasks || []), ...(taskStore.tasks || [])];
        createdTask = pool.find((t) => t.id === toolCall.createdTaskId);
      }

      if (!createdTask) {
        createdTask = taskStore.addTask({
          title: toolCall.params.title.trim(),
          priority: toolCall.params.priority || 'medium',
          dueDate: toolCall.params.dueDate,
          description: toolCall.params.description,
          source: 'ai',
        });
        toolCall.createdTaskId = createdTask.id;
      }

      // 4.2 云端状态拦截校验
      if (taskStore.cloudSyncStatus === 'failed') {
        executedIds.delete(toolCall.id);
        const errorMsg =
          taskStore.cloudSyncError ||
          '云端数据库响应失败或网络离线，已保留为本地草稿，请点击重试同步至云端。';
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          task: createdTask,
          error: errorMsg,
        };
      }

      // 成功写入后才加入幂等防重集合
      executedIds.add(toolCall.id);
      toolCall.status = 'executed';
      toolCall.result = `已成功创建待办 (ID: ${createdTask.id})`;
      toolCall.error = undefined;

      return {
        success: true,
        status: 'executed',
        task: createdTask,
      };
    } catch (err: unknown) {
      executedIds.delete(toolCall.id);
      const errorMsg = err instanceof Error ? err.message : '待办写入持久化失败';
      toolCall.status = 'failed';
      toolCall.error = errorMsg;

      return {
        success: false,
        status: 'failed',
        error: errorMsg,
      };
    }
  }

  // 5. 执行 tasks.update 写入
  if (toolCall.name === 'tasks.update') {
    const taskId = toolCall.params.taskId;
    const updates = toolCall.params.updates || {};

    const existingTasks = taskStore.tasks || [];
    const targetTask = existingTasks.find((t) => t.id === taskId);
    if (!targetTask) {
      executedIds.delete(toolCall.id);
      const errorMsg = `目标待办不存在或已被删除 (ID: ${taskId})，无法执行更新！`;
      toolCall.status = 'failed';
      toolCall.error = errorMsg;
      return {
        success: false,
        status: 'failed',
        error: errorMsg,
      };
    }

    // 计算实际变更字段 Diff
    const diff: Record<string, { from: any; to: any }> = {};
    for (const key of Object.keys(updates)) {
      diff[key] = {
        from: (targetTask as any)[key],
        to: updates[key],
      };
    }

    try {
      if (taskStore.updateTask) {
        taskStore.updateTask(taskId, updates);
      }

      // 云端状态拦截校验
      if (taskStore.cloudSyncStatus === 'failed') {
        executedIds.delete(toolCall.id);
        const errorMsg =
          taskStore.cloudSyncError ||
          '云端数据库更新失败或网络离线，已保留本地修改，请点击重试同步至云端。';
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          updatedFields: diff,
          error: errorMsg,
        };
      }

      executedIds.add(toolCall.id);
      toolCall.status = 'executed';
      toolCall.result = `已成功更新待办 (ID: ${taskId})`;
      toolCall.error = undefined;

      return {
        success: true,
        status: 'executed',
        updatedFields: diff,
      };
    } catch (err: unknown) {
      executedIds.delete(toolCall.id);
      const errorMsg = err instanceof Error ? err.message : '待办更新持久化失败';
      toolCall.status = 'failed';
      toolCall.error = errorMsg;

      return {
        success: false,
        status: 'failed',
        error: errorMsg,
      };
    }
  }

  // 6. tasks.list 等只读工具
  if (toolCall.name === 'tasks.list') {
    toolCall.status = 'executed';
    return {
      success: true,
      status: 'executed',
    };
  }

  return {
    success: false,
    status: 'failed',
    error: `未知工具名称: ${toolCall.name}`,
  };
}

/**
 * 审批执行器（异步版本，支持任务 Store 单通道写入与失败后安全重试）
 * 核心安全防御规则：
 * 1. 幂等拦截与非待审批状态忽略；
 * 2. 审批期间跨账号切换坚决阻断；
 * 3. 杜绝双重写入：优先由任务 Store 统一执行唯一一次云端调用；
 * 4. 失败重试防幽灵复用：重试严格复用已有草稿任务 ID，绝不重复调用 addTask 新建任务，本地条数不变。
 */
export async function executeToolApprovalAsync(
  toolCall: ToolCallExecution,
  executedIds: Set<string>,
  activeUserIdOrStore: string | null | undefined | TaskStoreApprovalContext,
  optionalStore?: TaskStoreApprovalContext,
  scheduleStore?: ScheduleStoreApprovalContext
): Promise<ApprovalExecutionResult> {
  const { activeUserId, taskStore } = resolveApprovalArgs(
    toolCall,
    activeUserIdOrStore,
    optionalStore
  );

  // 1. 幂等防重：已执行完成或正在执行等待中的工具调用阻止重复执行
  if (executedIds.has(toolCall.id)) {
    return {
      success: false,
      status: 'ignored',
      error: '该工具请求已执行完毕或正在等待响应中，已阻止并发重复调用',
    };
  }

  // 2. 状态校验：非待审批或失败（重试）状态直接忽略
  if (toolCall.status !== 'pending_approval' && toolCall.status !== 'failed') {
    return {
      success: false,
      status: 'ignored',
      error: '工具调用非待审批状态',
    };
  }

  // 3. 【核心安全准则】：审批期间切换账号防御！
  if (toolCall.userId !== undefined && toolCall.userId !== activeUserId) {
    const origUser = toolCall.userId || '访客模式';
    const currUser = activeUserId || '访客模式';
    const errorMsg = `账号已切换拦截：该待办写入请求由 [${origUser}] 发起，当前登录为 [${currUser}]，已安全阻断跨账号写入！`;
    toolCall.status = 'failed';
    toolCall.error = errorMsg;
    return {
      success: false,
      status: 'failed',
      error: errorMsg,
    };
  }

  // 【核心 P1 防御 1】：在首次 await 异步调用前立即锁定审批 ID！
  // 杜绝首次请求在途飞行时并发重复点击导致生成两个不同任务 ID、两条草稿和两次云端写入！
  executedIds.add(toolCall.id);

  try {
    // 4. 执行 tasks.create 写入
    if (toolCall.name === 'tasks.create') {
      if (!toolCall.params.title || !toolCall.params.title.trim()) {
        executedIds.delete(toolCall.id);
        return {
          success: false,
          status: 'failed',
          error: '待办标题不能为空',
        };
      }

      // 4.1 检查是否为失败重试（本地草稿已存在）
      if (toolCall.createdTaskId) {
        const pool = [...(taskStore.draftTasks || []), ...(taskStore.tasks || [])];
        const existingDraft = pool.find((t) => t.id === toolCall.createdTaskId);

        // 【核心 P1 防御 3】：已有 createdTaskId 但本地原草稿已被删除！
        // 坚决停止重试，绝不自动新建新任务！
        if (!existingDraft) {
          executedIds.delete(toolCall.id);
          toolCall.status = 'failed';
          const errorMsg = `原草稿待办已不存在或已被删除 (ID: ${toolCall.createdTaskId})，已终止重试！`;
          toolCall.error = errorMsg;
          return {
            success: false,
            status: 'failed',
            error: errorMsg,
          };
        }

        // 仅在已有草稿存在时才执行重试
        if (taskStore.retryTaskSync) {
          const retryRes = await taskStore.retryTaskSync(existingDraft.id);
          if (retryRes.success) {
            executedIds.add(toolCall.id);
            toolCall.status = 'executed';
            toolCall.result = `已成功创建待办 (ID: ${existingDraft.id})`;
            toolCall.error = undefined;
            return {
              success: true,
              status: 'executed',
              task: existingDraft,
            };
          } else {
            executedIds.delete(toolCall.id);
            toolCall.status = 'failed';
            toolCall.error = retryRes.error || '重试同步至云端失败，仍保留在本地草稿。';
            return {
              success: false,
              status: 'failed',
              task: existingDraft,
              error: toolCall.error,
            };
          }
        } else if (taskStore.createRemoteTask && activeUserId) {
          try {
            const ok = await taskStore.createRemoteTask(existingDraft, activeUserId);
            if (ok) {
              executedIds.add(toolCall.id);
              toolCall.status = 'executed';
              toolCall.result = `已成功创建待办 (ID: ${existingDraft.id})`;
              toolCall.error = undefined;
              return {
                success: true,
                status: 'executed',
                task: existingDraft,
              };
            } else {
              executedIds.delete(toolCall.id);
              toolCall.status = 'failed';
              toolCall.error = '云端数据库响应失败或网络离线，已保留为本地草稿，请点击重试同步至云端。';
              return {
                success: false,
                status: 'failed',
                task: existingDraft,
                error: toolCall.error,
              };
            }
          } catch (err: any) {
            executedIds.delete(toolCall.id);
            toolCall.status = 'failed';
            toolCall.error = `云端服务异常 (${err.message || '网络通信故障'})，已保留为本地草稿，可点击重试。`;
            return {
              success: false,
              status: 'failed',
              task: existingDraft,
              error: toolCall.error,
            };
          }
        }

        executedIds.add(toolCall.id);
        toolCall.status = 'executed';
        toolCall.result = `已成功创建待办 (ID: ${existingDraft.id})`;
        toolCall.error = undefined;
        return {
          success: true,
          status: 'executed',
          task: existingDraft,
        };
      }

      // 4.2 首次批准执行：通过 Store 统一异步单通道落盘与云端同步（杜绝双重写入）
      if (taskStore.addTaskAsync) {
        const res = await taskStore.addTaskAsync({
          title: toolCall.params.title.trim(),
          priority: toolCall.params.priority || 'medium',
          dueDate: toolCall.params.dueDate,
          description: toolCall.params.description,
          source: 'ai',
        });

        toolCall.createdTaskId = res.task.id;

        if (res.synced || !activeUserId) {
          executedIds.add(toolCall.id);
          toolCall.status = 'executed';
          toolCall.result = `已成功创建待办 (ID: ${res.task.id})`;
          toolCall.error = undefined;
          return {
            success: true,
            status: 'executed',
            task: res.task,
          };
        } else {
          executedIds.delete(toolCall.id);
          toolCall.status = 'failed';
          toolCall.error = res.error || '云端同步失败，已保留为本地草稿，请点击重试同步至云端。';
          return {
            success: false,
            status: 'failed',
            task: res.task,
            error: toolCall.error,
          };
        }
      }

      // 兼容简单的同步 Mock Store（无 addTaskAsync 且非真实 Store）
      const createdTask = taskStore.addTask({
        title: toolCall.params.title.trim(),
        priority: toolCall.params.priority || 'medium',
        dueDate: toolCall.params.dueDate,
        description: toolCall.params.description,
        source: 'ai',
      });
      toolCall.createdTaskId = createdTask.id;

      if (taskStore.cloudSyncStatus === 'failed') {
        executedIds.delete(toolCall.id);
        toolCall.status = 'failed';
        toolCall.error = taskStore.cloudSyncError || '云端同步失败，已保留本地草稿';
        return {
          success: false,
          status: 'failed',
          task: createdTask,
          error: toolCall.error,
        };
      }

      if (activeUserId && taskStore.createRemoteTask) {
        try {
          const ok = await taskStore.createRemoteTask(createdTask, activeUserId);
          if (!ok) {
            executedIds.delete(toolCall.id);
            toolCall.status = 'failed';
            toolCall.error = '云端数据库响应失败或网络离线，已保留为本地草稿，请点击重试同步至云端。';
            return {
              success: false,
              status: 'failed',
              task: createdTask,
              error: toolCall.error,
            };
          }
        } catch (err: any) {
          executedIds.delete(toolCall.id);
          toolCall.status = 'failed';
          toolCall.error = `云端服务异常 (${err.message || '网络通信故障'})，已保留为本地草稿，可点击重试。`;
          return {
            success: false,
            status: 'failed',
            task: createdTask,
            error: toolCall.error,
          };
        }
      }

      executedIds.add(toolCall.id);
      toolCall.status = 'executed';
      toolCall.result = `已成功创建待办 (ID: ${createdTask.id})`;
      toolCall.error = undefined;
      return {
        success: true,
        status: 'executed',
        task: createdTask,
      };
    }

    // 5. 执行 tasks.update 写入
    if (toolCall.name === 'tasks.update') {
      const taskId = toolCall.params.taskId;
      const updates = toolCall.params.updates || {};

      const existingTasks = taskStore.tasks || [];
      const targetTask = existingTasks.find((t) => t.id === taskId);
      if (!targetTask) {
        executedIds.delete(toolCall.id);
        const errorMsg = `目标待办不存在或已被删除 (ID: ${taskId})，无法执行更新！`;
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          error: errorMsg,
        };
      }

      const diff: Record<string, { from: any; to: any }> = {};
      for (const key of Object.keys(updates)) {
        diff[key] = {
          from: (targetTask as any)[key],
          to: updates[key],
        };
      }

      if (taskStore.updateTaskAsync) {
        const res = await taskStore.updateTaskAsync(taskId, updates);
        if (res.success) {
          executedIds.add(toolCall.id);
          toolCall.status = 'executed';
          toolCall.result = `已成功更新待办 (ID: ${taskId})`;
          toolCall.error = undefined;
          return {
            success: true,
            status: 'executed',
            updatedFields: diff,
          };
        } else {
          executedIds.delete(toolCall.id);
          toolCall.status = 'failed';
          toolCall.error = res.error || '云端更新失败，已保留本地修改';
          return {
            success: false,
            status: 'failed',
            updatedFields: diff,
            error: toolCall.error,
          };
        }
      }

      if (taskStore.updateTask) {
        taskStore.updateTask(taskId, updates);
      }

      if (taskStore.cloudSyncStatus === 'failed') {
        executedIds.delete(toolCall.id);
        toolCall.status = 'failed';
        toolCall.error = taskStore.cloudSyncError || '云端更新失败，已保留本地修改';
        return {
          success: false,
          status: 'failed',
          updatedFields: diff,
          error: toolCall.error,
        };
      }

      if (activeUserId && taskStore.updateRemoteTask) {
        try {
          const ok = await taskStore.updateRemoteTask(taskId, updates, activeUserId);
          if (!ok) {
            executedIds.delete(toolCall.id);
            toolCall.status = 'failed';
            toolCall.error = '云端数据库更新失败或网络离线，已保留本地修改，请点击重试同步至云端。';
            return {
              success: false,
              status: 'failed',
              updatedFields: diff,
              error: toolCall.error,
            };
          }
        } catch (err: any) {
          executedIds.delete(toolCall.id);
          toolCall.status = 'failed';
          toolCall.error = `云端更新异常 (${err.message || '网络通信故障'})，已保留本地修改，可点击重试。`;
          return {
            success: false,
            status: 'failed',
            updatedFields: diff,
            error: toolCall.error,
          };
        }
      }

      executedIds.add(toolCall.id);
      toolCall.status = 'executed';
      toolCall.result = `已成功更新待办 (ID: ${taskId})`;
      toolCall.error = undefined;
      return {
        success: true,
        status: 'executed',
        updatedFields: diff,
      };
    }

    // 6. schedule.reschedule 调课写入 + 云端同步 + 可读回校验 + 安全重试
    if (toolCall.name === 'schedule.reschedule') {
      if (!scheduleStore) {
        executedIds.delete(toolCall.id);
        const errorMsg = '课表 Store 上下文未就绪，无法执行调课写入';
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          error: errorMsg,
        };
      }

      if ((scheduleStore.activeUserId ?? null) !== (activeUserId ?? null)) {
        executedIds.delete(toolCall.id);
        const errorMsg = `账号已切换拦截：当前登录为 [${activeUserId || '访客模式'}]，课表存储上下文为 [${scheduleStore.activeUserId || '访客模式'}]，已阻断跨账号调课！`;
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          error: errorMsg,
        };
      }

      const params = toolCall.params as ScheduleRescheduleParams;
      if (!params || !params.courseId || !params.newStartTime || !params.newEndTime) {
        executedIds.delete(toolCall.id);
        const errorMsg = '调课参数不完整，无法执行写入';
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          error: errorMsg,
        };
      }

      const preMerged = getMergedUserCourses(
        scheduleStore.syncedCourses || [],
        scheduleStore.draftCourses || []
      );

      // 优先使用首次规划保存的原始课程快照，若未提供则从当前课表中定位
      const liveSource = preMerged.find((c) => c.id === params.courseId);
      const snapshotSource =
        toolCall.originalSnapshot && (toolCall.originalSnapshot as Course).id === params.courseId
          ? (toolCall.originalSnapshot as Course)
          : undefined;
      const baseCourse = liveSource || snapshotSource;

      if (!baseCourse) {
        executedIds.delete(toolCall.id);
        const errorMsg = `目标课程不存在或已被删除 (ID: ${params.courseId})，无法执行调课`;
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          error: errorMsg,
        };
      }

      const mutation = buildRescheduleMutationCourses(
        baseCourse,
        params,
        activeUserId || baseCourse.userId
      );

      // 核心事务规范：
      // 1. 将单周/多周调课的两条云端写入放进同一个数据库事务，任一步失败整笔回滚；
      // 2. 审批只提交本次调课涉及的记录，绝不误提交其他无关联的本地草稿；
      // 3. 复用同一 params.createdCourseId 确保幂等重试安全。
      if (activeUserId) {
        const rescheduleAtomicFn =
          scheduleStore.rescheduleCourseAtomic ??
          ((p: any) => ScheduleSyncService.rescheduleCourseAtomic(p));

        const movedCoursePayload = mutation.createdMovedCourse || mutation.updatedSourceCourse;
        const atomicResult = await rescheduleAtomicFn({
          userId: activeUserId,
          sourceCourseId: mutation.updatedSourceCourse.id,
          sourceUpdatedWeeks: mutation.createdMovedCourse ? mutation.updatedSourceCourse.weeks : mutation.updatedSourceCourse.weeks,
          movedCourse: movedCoursePayload,
          sourceCourse: mutation.updatedSourceCourse,
        });

        if (!atomicResult.success) {
          executedIds.delete(toolCall.id);
          const errorMsg =
            atomicResult.error ||
            '云端调课事务执行失败已整笔回滚，请点击重试（原课次完好无损，新课次无任何残留）。';
          toolCall.status = 'failed';
          toolCall.error = errorMsg;
          return {
            success: false,
            status: 'failed',
            error: errorMsg,
          };
        }

        // 仅在云端事务成功后，将本次调课涉及的记录同步至本地已同步并从草稿中移出
        if (scheduleStore.applyRescheduleAtomicResult) {
          scheduleStore.applyRescheduleAtomicResult(
            mutation.updatedSourceCourse,
            mutation.createdMovedCourse
          );
        }

        const fetchRemote =
          scheduleStore.fetchRemoteCourses ??
          ((uid: string) => ScheduleSyncService.fetchRemoteCourses(uid));
        const remoteCourses = await fetchRemote(activeUserId);
        const readBackCheck = verifyRescheduledCoursesInSnapshot(remoteCourses, params);
        if (!readBackCheck.verified) {
          executedIds.delete(toolCall.id);
          const errorMsg =
            readBackCheck.reason ||
            '云端课表写入后未通过可读回校验，请点击重试。';
          toolCall.status = 'failed';
          toolCall.error = errorMsg;
          return {
            success: false,
            status: 'failed',
            error: errorMsg,
          };
        }

        scheduleStore.applySyncedCoursesSnapshot?.(remoteCourses);
      } else {
        // 访客/离线模式：仅更新本次调课涉及的记录，不提交其他草稿
        if (scheduleStore.applyRescheduleAtomicResult) {
          scheduleStore.applyRescheduleAtomicResult(
            mutation.updatedSourceCourse,
            mutation.createdMovedCourse
          );
        } else {
          scheduleStore.saveCoursesAsDrafts([
            mutation.updatedSourceCourse,
            ...(mutation.createdMovedCourse ? [mutation.createdMovedCourse] : []),
          ]);
        }

        // 访客/离线模式：直接从 localStorage 持久层回读校验
        const snapReader = scheduleStore.readLocalSnapshot ?? readPersistedScheduleSnapshot;
        const persisted = snapReader(null);
        const persistedMerged = getMergedUserCourses(
          persisted.syncedCourses,
          persisted.draftCourses
        );
        const readBackCheck = verifyRescheduledCoursesInSnapshot(persistedMerged, params);
        if (!readBackCheck.verified) {
          executedIds.delete(toolCall.id);
          const errorMsg =
            readBackCheck.reason ||
            '本地存储回读未检测到已保存的调课结果，请点击重试。';
          toolCall.status = 'failed';
          toolCall.error = errorMsg;
          return {
            success: false,
            status: 'failed',
            error: errorMsg,
          };
        }
      }

      // 核对课表周视图读回状态：原周原时段课次已移出，新课次已出现在目标周目标时段
      const visibleWeekCourses = scheduleStore.getVisibleCoursesForWeek(params.origWeek);
      const origStillAtOldSlot =
        params.splitRequired &&
        visibleWeekCourses.some(
          (c) =>
            c.id === params.courseId &&
            isCourseActiveInWeek(c, params.origWeek, params.semesterId) &&
            c.dayOfWeek === params.origDayOfWeek &&
            c.startTime === params.origStartTime
        );
      if (origStillAtOldSlot) {
        executedIds.delete(toolCall.id);
        const errorMsg = '保存读回异常：原课次在当前周视图中仍未移出，请重试。';
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          error: errorMsg,
        };
      }

      executedIds.add(toolCall.id);
      toolCall.status = 'executed';
      toolCall.result = `调课已保存并完成可读回确认：${params.courseName} (${params.origDate} ${params.origStartTime}–${params.origEndTime} → ${params.newDate} ${params.newStartTime}–${params.newEndTime})`;
      toolCall.error = undefined;

      return {
        success: true,
        status: 'executed',
      };
    }

    // 6.2. schedule.replicate_week 周次排课沿用/复制周次 + 保存写盘 + 逐条读回核验 + 前后周零副作用校验
    if (toolCall.name === 'schedule.replicate_week') {
      if (!scheduleStore) {
        executedIds.delete(toolCall.id);
        const errorMsg = '课表 Store 上下文未就绪，无法执行周次排课沿用';
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          error: errorMsg,
        };
      }

      if ((scheduleStore.activeUserId ?? null) !== (activeUserId ?? null)) {
        executedIds.delete(toolCall.id);
        const errorMsg = `账号已切换拦截：当前登录为 [${activeUserId || '访客模式'}]，课表存储上下文为 [${scheduleStore.activeUserId || '访客模式'}]，已阻断跨账号周次沿用！`;
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          error: errorMsg,
        };
      }

      const params = toolCall.params as ScheduleReplicateWeekParams;
      if (!params || typeof params.sourceWeek !== 'number' || typeof params.targetWeek !== 'number') {
        executedIds.delete(toolCall.id);
        const errorMsg = '周次排课沿用参数不完整，缺少源周或目标周次';
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          error: errorMsg,
        };
      }

      // 1. 严格重新读取源周、目标周与第 11 周最新即时排课（防并发篡改与二次检查）
      const preSourceCourses = scheduleStore.getVisibleCoursesForWeek(params.sourceWeek);
      const preTargetCourses = scheduleStore.getVisibleCoursesForWeek(params.targetWeek);
      const preMidWeek11Courses = scheduleStore.getVisibleCoursesForWeek(11);

      // 2. 严格核对源周排课：若审批等待期间源周排课发生变动，必须拦截并更新预览请用户重新确认
      const origSourceCourses = params.sourceCourses || [];
      const isSourceChanged =
        origSourceCourses.length !== preSourceCourses.length ||
        !origSourceCourses.every((osc) =>
          preSourceCourses.some(
            (psc) =>
              psc.name === osc.name &&
              psc.dayOfWeek === osc.dayOfWeek &&
              psc.startTime === osc.startTime &&
              psc.endTime === osc.endTime
          )
        );

      // 3. 严格检测目标周即时冲突与重复：检测拟复制课程与目标周当前所有已有课程是否存在重叠
      const freshConflicts: any[] = [];
      const coursesToSave: Course[] = [];
      const nowIso = new Date().toISOString();

      for (const sc of preSourceCourses) {
        // 检查目标周是否已有同名且同时段课程，避免重复添加
        const existsInTarget = preTargetCourses.some(
          (tc) =>
            tc.name === sc.name &&
            tc.dayOfWeek === sc.dayOfWeek &&
            tc.startTime === sc.startTime &&
            tc.endTime === sc.endTime
        );
        if (existsInTarget) continue;

        // 冲突检查：目标周同一星期是否有其他课程在同一时段重叠
        const overlapping = preTargetCourses.filter(
          (tc) =>
            tc.dayOfWeek === sc.dayOfWeek &&
            tc.name !== sc.name &&
            sc.startTime < tc.endTime &&
            tc.startTime < sc.endTime
        );

        for (const ov of overlapping) {
          freshConflicts.push({
            courseId: ov.id,
            courseName: ov.name,
            weekNumber: params.targetWeek,
            dateStr: (ov as any).dateStr || `${ov.dayOfWeek}`,
            dayOfWeek: ov.dayOfWeek,
            startTime: ov.startTime,
            endTime: ov.endTime,
            classroom: ov.classroom,
          });
        }

        // 为目标周生成独立的排课实体，新生成标准 UUID，确保源周与目标周实体完全解耦
        const clonedId = createUuidV4();

        const newTargetCourse: Course = {
          ...sc,
          id: clonedId,
          weeks: [params.targetWeek],
          weekType: 'all',
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        coursesToSave.push(newTargetCourse);
      }

      // 若源周排课在审批期间发生变动：更新预览并拦截执行
      if (isSourceChanged) {
        params.sourceCourses = preSourceCourses;
        params.conflicts = freshConflicts;
        params.conflictSummary =
          freshConflicts.length === 0
            ? `目标周（第 ${params.targetWeek} 周）未检测到时间冲突`
            : `⚠️ 检测到 ${freshConflicts.length} 处时间重叠冲突：与目标周课程《${freshConflicts[0].courseName}》（周${freshConflicts[0].dayOfWeek} ${freshConflicts[0].startTime}–${freshConflicts[0].endTime}）时段重叠`;
        params.diffSummary = `源周（第 ${params.sourceWeek} 周）排课已更新为 ${preSourceCourses.length} 节，目标周现有 ${preTargetCourses.length} 节排课。`;

        executedIds.delete(toolCall.id);
        const errorMsg = `排课防并发拦截：源周（第 ${params.sourceWeek} 周）排课在等待审批期间发生变动，已自动更新方案预览，请重新确认批准。`;
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          error: errorMsg,
        };
      }

      // 若目标周在审批等待期间新增了重叠冲突：更新预览并拦截执行
      if (freshConflicts.length > 0) {
        params.conflicts = freshConflicts;
        params.conflictSummary = `⚠️ 检测到 ${freshConflicts.length} 处时间重叠冲突：与目标周已有课程《${freshConflicts[0].courseName}》（周${freshConflicts[0].dayOfWeek} ${freshConflicts[0].startTime}–${freshConflicts[0].endTime}）时段重叠`;
        params.diffSummary = `目标周（第 ${params.targetWeek} 周）已有 ${preTargetCourses.length} 节排课，检测到 ${freshConflicts.length} 处新冲突。`;

        executedIds.delete(toolCall.id);
        const errorMsg = `排课冲突拦截：目标周（第 ${params.targetWeek} 周）检测到 ${freshConflicts.length} 处时间重叠冲突（与《${freshConflicts[0].courseName}》周${freshConflicts[0].dayOfWeek} ${freshConflicts[0].startTime}–${freshConflicts[0].endTime} 冲突），已更新方案预览并阻断写入，请重新确认排课方案。`;
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          error: errorMsg,
        };
      }

      if (coursesToSave.length > 0) {
        scheduleStore.saveCoursesAsDrafts(coursesToSave);
      }

      // 3. 逐条读回核对第 targetWeek 周排课
      const targetReadBack = scheduleStore.getVisibleCoursesForWeek(params.targetWeek);
      if (targetReadBack.length < params.sourceCourses.length) {
        executedIds.delete(toolCall.id);
        const errorMsg = `周次沿用读回核验失败：目标第 ${params.targetWeek} 周读回课程数 (${targetReadBack.length}) 低于源周课程数 (${params.sourceCourses.length})。`;
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          error: errorMsg,
        };
      }

      // 逐条断言源周的每一门课程在目标周均完整存在
      for (const sc of params.sourceCourses) {
        const matched = targetReadBack.find(
          (tc) =>
            tc.name === sc.name &&
            tc.dayOfWeek === sc.dayOfWeek &&
            tc.startTime === sc.startTime &&
            tc.endTime === sc.endTime
        );
        if (!matched) {
          executedIds.delete(toolCall.id);
          const errorMsg = `周次沿用读回核验失败：第 ${params.targetWeek} 周缺少《${sc.name}》（周${sc.dayOfWeek} ${sc.startTime}–${sc.endTime}）排课记录。`;
          toolCall.status = 'failed';
          toolCall.error = errorMsg;
          return {
            success: false,
            status: 'failed',
            error: errorMsg,
          };
        }
      }

      // 4. 严格核对源周（第 sourceWeek 周）数据与操作前严格完全一致
      const sourceReadBackAfter = scheduleStore.getVisibleCoursesForWeek(params.sourceWeek);
      if (sourceReadBackAfter.length !== preSourceCourses.length) {
        executedIds.delete(toolCall.id);
        const errorMsg = `副作用拦截：源周（第 ${params.sourceWeek} 周）排课数量由 ${preSourceCourses.length} 变更为 ${sourceReadBackAfter.length}，已阻断！`;
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          error: errorMsg,
        };
      }

      // 5. 严格核对第 11 周数据与操作前严格完全一致（若操作不以第 11 周为源或目标）
      if (params.sourceWeek !== 11 && params.targetWeek !== 11) {
        const midWeek11After = scheduleStore.getVisibleCoursesForWeek(11);
        if (midWeek11After.length !== preMidWeek11Courses.length) {
          executedIds.delete(toolCall.id);
          const errorMsg = `副作用拦截：第 11 周排课数量由 ${preMidWeek11Courses.length} 变更为 ${midWeek11After.length}，已阻断！`;
          toolCall.status = 'failed';
          toolCall.error = errorMsg;
          return {
            success: false,
            status: 'failed',
            error: errorMsg,
          };
        }
      }

      setPendingReplicateProposal(null, { userId: activeUserId });
      executedIds.add(toolCall.id);
      toolCall.status = 'executed';
      toolCall.result = `第 ${params.sourceWeek} 周 → 第 ${params.targetWeek} 周，本机课表新增 ${coursesToSave.length} 条草稿，目标周读回共 ${targetReadBack.length} 节。草稿可在课表页核对并同步。`;
      toolCall.error = undefined;

      return {
        success: true,
        status: 'executed',
      };
    }

    // 6.5. 执行 computer_use.notepad 自动化
    if (toolCall.name === 'computer_use.notepad') {
      const targetHwnd = toolCall.params.targetHwnd;
      const testText = toolCall.params.testText || 'Personal Hub Computer Use 验证测试';
      const stepDelayMs = toolCall.params.stepDelayMs ?? 200;

      if (!targetHwnd) {
        executedIds.delete(toolCall.id);
        const errorMsg = '未选定目标记事本窗口，请先手动选定记事本窗口后再执行！';
        toolCall.status = 'failed';
        toolCall.error = errorMsg;
        return {
          success: false,
          status: 'failed',
          error: errorMsg,
        };
      }

      const result = await ComputerUseService.runNotepadTest({
        task_id: toolCall.id,
        target_hwnd: Number(targetHwnd),
        test_text: testText,
        step_delay_ms: stepDelayMs,
      });

      toolCall.params.executionResult = result;

      if (result.status === 'executed' && result.verified) {
        executedIds.add(toolCall.id);
        toolCall.status = 'executed';
        toolCall.result = `已成功定位编辑区，写入并读回校验通过 (窗口: 「${result.target_title}」)`;
        toolCall.error = undefined;
        return {
          success: true,
          status: 'executed',
        };
      } else if (result.status === 'blocked') {
        executedIds.delete(toolCall.id);
        toolCall.status = 'failed';
        toolCall.error = result.error || '前台窗口已切换，已在 Rust 层强制阻断执行以防误操作';
        return {
          success: false,
          status: 'failed',
          error: toolCall.error,
        };
      } else if (result.status === 'stopped') {
        executedIds.delete(toolCall.id);
        toolCall.status = 'failed';
        toolCall.error = '用户已点击停止，后续步骤已终止';
        return {
          success: false,
          status: 'failed',
          error: toolCall.error,
        };
      } else {
        executedIds.delete(toolCall.id);
        toolCall.status = 'failed';
        toolCall.error = result.error || 'UI Automation 执行未达预期或读回校验不匹配';
        return {
          success: false,
          status: 'failed',
          error: toolCall.error,
        };
      }
    }

    // 6.6. 执行全站 In-App Computer Use 自动化
    if (toolCall.name === 'computer_use.in_app') {
      if (toolCall.params.executionResult?.requiresLocalSaveRetry) {
        executedIds.delete(toolCall.id);
        return {
          success: false,
          status: 'failed',
          error: '请在「健康记录」点击「重试本地保存」，避免重复录入同一条运动记录。',
        };
      }
      const page = toolCall.params.page;
      const action = toolCall.params.action;
      const stepDelayMs = toolCall.params.stepDelayMs ?? 200;
      const inAppParams: InAppComputerUseParams = {
        taskId: toolCall.id,
        page,
        action,
        isReadOnly: Boolean(toolCall.params.isReadOnly),
        targetSummary: toolCall.params.targetSummary || '',
        changeDetails: toolCall.params.changeDetails,
        impactScope: toolCall.params.impactScope,
        payload: toolCall.params.payload,
        stepDelayMs,
      };

      // 同步占锁，确保在懒加载执行引擎期间并发审批被拒绝且全局停止入口立即可用
      let result: InAppExecutionResult;
      if (getActiveInAppTask()) {
        result = {
          success: false,
          status: 'failed',
          page,
          action,
          isReadOnly: inAppParams.isReadOnly,
          steps: [],
          verified: false,
          error: '已有界面操作正在执行，请等当前操作结束后再重试。',
          persisted: false,
        };
      } else {
        setActiveInAppTask(inAppParams);
        try {
          const { InAppComputerUseEngine } = await import('../computerUse/inAppComputerUseService');
          if (isTaskCancelled(inAppParams.taskId)) {
            result = {
              success: false,
              status: 'stopped',
              page,
              action,
              isReadOnly: inAppParams.isReadOnly,
              steps: [],
              verified: false,
              error: '用户已点击停止，后续操作与保存未执行，目标保持零改动',
              persisted: false,
            };
          } else {
            result = await InAppComputerUseEngine.runAction(inAppParams, { alreadyClaimed: true });
          }
        } catch (err) {
          result = {
            success: false,
            status: 'failed',
            page,
            action,
            isReadOnly: inAppParams.isReadOnly,
            steps: [],
            verified: false,
            error: err instanceof Error ? err.message : '界面自动化执行模块加载失败',
            persisted: false,
          };
        } finally {
          if (getActiveInAppTask()?.taskId === inAppParams.taskId) {
            resetTaskCancellation(inAppParams.taskId);
            setActiveInAppTask(null);
          }
        }
      }

      toolCall.params.executionResult = result;

      if (result.status === 'executed' && result.verified) {
        executedIds.add(toolCall.id);
        toolCall.status = 'executed';
        toolCall.result = result.readBackSummary || '操作已成功执行并经权威读回核对一致！';
        toolCall.error = undefined;
        return {
          success: true,
          status: 'executed',
        };
      } else if (result.status === 'blocked') {
        executedIds.delete(toolCall.id);
        toolCall.status = 'failed';
        toolCall.error = result.error || '前台焦点安全防御已触发，已强制阻断误操作';
        return {
          success: false,
          status: 'failed',
          error: toolCall.error,
        };
      } else if (result.status === 'stopped') {
        executedIds.delete(toolCall.id);
        toolCall.status = 'failed';
        toolCall.error = result.error || '用户已点击停止，后续操作与保存未执行，目标保持零改动';
        return {
          success: false,
          status: 'failed',
          error: toolCall.error,
        };
      } else {
        executedIds.delete(toolCall.id);
        toolCall.status = 'failed';
        toolCall.error = result.error || '执行未达预期或读回校验不匹配';
        return {
          success: false,
          status: 'failed',
          error: toolCall.error,
        };
      }
    }

    // 7. tasks.list / schedule.list 等只读工具
    if (toolCall.name === 'tasks.list' || toolCall.name === 'schedule.list') {
      toolCall.status = 'executed';
      return {
        success: true,
        status: 'executed',
      };
    }

    executedIds.delete(toolCall.id);
    return {
      success: false,
      status: 'failed',
      error: `未知工具名称: ${toolCall.name}`,
    };
  } catch (err: any) {
    // 【核心 P1 防御 2】：本地写盘异常 (如 QuotaExceededError) 或异步抛错时安全释放锁并返回失败
    executedIds.delete(toolCall.id);
    toolCall.status = 'failed';
    const errorMsg = err instanceof Error ? err.message : '本地持久化写盘异常';
    toolCall.error = errorMsg;
    return {
      success: false,
      status: 'failed',
      error: errorMsg,
    };
  }
}

/**
 * 拒绝执行工具调用
 */
export function executeToolRejection(
  toolCall: ToolCallExecution,
  executedIds: Set<string>
): ApprovalExecutionResult {
  if (toolCall.status !== 'pending_approval' && toolCall.status !== 'failed') {
    return {
      success: false,
      status: 'ignored',
      error: '工具调用非待审批状态',
    };
  }

  executedIds.add(toolCall.id);
  toolCall.status = 'rejected';
  toolCall.result = '用户主动拒绝';
  toolCall.error = undefined;

  return {
    success: true,
    status: 'rejected',
  };
}
