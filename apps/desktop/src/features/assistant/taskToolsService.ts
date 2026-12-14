/** 验证助手的任务查询与变更请求，并构建可审批的任务动作。 */

import {
  Task,
  TaskPriority,
  TaskStatus,
} from '@personal-hub/contracts';
import { getLocalIsoDate } from '@/shared/dateTime';

export interface TaskListParams {
  status?: TaskStatus | 'all';
  priority?: TaskPriority;
  search?: string;
  limit?: number;
}

export interface TaskListResult {
  success: boolean;
  tasks: Task[];
  totalCount: number;
  userId: string | null;
  error?: string;
}

export interface TaskCreateParams {
  title: string;
  priority?: TaskPriority;
  dueDate?: string;
  rawDueDate?: string;
  description?: string;
}

export interface TaskUpdateParams {
  taskId: string;
  updates: {
    title?: string;
    priority?: TaskPriority;
    status?: TaskStatus;
    dueDate?: string;
    rawDueDate?: string;
    description?: string;
  };
}

/**
 * tasks.list: 待办查询工具（只读操作，严格基于当前账号上下文隔离）
 * 核心安全规则：
 * 1. 严格以 activeUserId 校验 Store 上下文，绝不越权返回其他账号数据；
 * 2. 支持按 status、priority、search 关键字过滤以及 limit 数量限制；
 * 3. 作为只读操作，无需审批即可执行返回。
 */
export function executeTaskList(
  params: TaskListParams = {},
  activeUserId: string | null,
  context: {
    tasks: Task[];
    currentUserId: string | null;
  }
): TaskListResult {
  // 核心安全校验：确保 Store 上下文与当前调用者一致
  if (context.currentUserId !== activeUserId) {
    return {
      success: false,
      tasks: [],
      totalCount: 0,
      userId: activeUserId,
      error: `账号隔离校验拦截：当前活动用户 [${activeUserId || '访客'}] 与存储上下文 [${context.currentUserId || '访客'}] 不一致，阻止跨账号查询！`,
    };
  }

  let result = [...context.tasks];

  // 1. 状态过滤
  if (params.status && params.status !== 'all') {
    result = result.filter((t) => t.status === params.status);
  }

  // 2. 优先级过滤
  if (params.priority) {
    result = result.filter((t) => t.priority === params.priority);
  }

  // 3. 关键字搜索（标题或描述）
  if (params.search && params.search.trim()) {
    const q = params.search.trim().toLowerCase();
    result = result.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        (t.description && t.description.toLowerCase().includes(q))
    );
  }

  const totalCount = result.length;
  if (params.limit && params.limit > 0) {
    result = result.slice(0, params.limit);
  }

  return {
    success: true,
    tasks: result,
    totalCount,
    userId: activeUserId,
  };
}

/**
 * 将 tasks.list 查询结果格式化为对用户友好的自然语言 Markdown 文本
 */
export function formatTaskListMessage(result: TaskListResult): string {
  if (!result.success) {
    return `⚠️ 待办查询受阻: ${result.error}`;
  }

  if (result.tasks.length === 0) {
    return '当前账号下暂无符合条件的待办任务。';
  }

  const lines = [
    `已为您查询当前账号下的待办任务（共 ${result.totalCount} 项）：`,
    '',
  ];

  result.tasks.forEach((t, idx) => {
    const statusIcon =
      t.status === 'done'
        ? '✅ [已完成]'
        : t.status === 'doing'
        ? '⏳ [进行中]'
        : '📋 [待办]';
    const prioLabel =
      t.priority === 'urgent'
        ? '🔴 紧急'
        : t.priority === 'high'
        ? '🟠 高'
        : t.priority === 'medium'
        ? '🟡 中'
        : '⚪ 低';
    const dueInfo = t.dueDate
      ? ` | 截止: ${t.dueDate}`
      : t.rawDueDate
      ? ` | 原始日期: ${t.rawDueDate}`
      : '';
    lines.push(`${idx + 1}. ${statusIcon} **${t.title}** (${prioLabel}${dueInfo})`);
    if (t.description) {
      lines.push(`   *备注: ${t.description}*`);
    }
  });

  return lines.join('\n');
}

/**
 * 辅助意图解析：从自然语言中识别待办相关工具调用意图
 */
export function parseTaskToolIntent(
  userText: string,
  existingTasks: Task[],
  _activeUserId?: string | null
): {
  type: 'list' | 'create' | 'update' | 'none';
  listParams?: TaskListParams;
  createParams?: TaskCreateParams;
  updateParams?: TaskUpdateParams & { originalSnapshot: Partial<Task> };
} {
  const text = userText.trim();

  // 1. 意图一：查询待办 (tasks.list)
  const isQueryIntent =
    /(查询|查看|列出|看下|查一下|显示|看一看|看看)/i.test(text) ||
    text.includes('有哪些待办') ||
    text.includes('有哪些任务') ||
    text.includes('待办列表') ||
    text.includes('待办事项') ||
    text.includes('看下任务') ||
    text.includes('今天有什么任务') ||
    text.includes('未完成待办') ||
    /(还有多少|有多少|未完成).*(待办|任务)/.test(text) ||
    /(待办|任务).*(还有多少|有多少)/.test(text) ||
    /^(我(的)?)?(待办|任务|日程)(列表|清单)?$/i.test(text);

  if (isQueryIntent) {
    const statusFilter =
      text.includes('未完成') || text.includes('待做') || text.includes('还有多少')
        ? 'todo'
        : text.includes('已完成')
        ? 'done'
        : 'all';

    let priorityFilter: TaskPriority | undefined;
    if (text.includes('紧急')) priorityFilter = 'urgent';
    else if (text.includes('重要') || text.includes('高优')) priorityFilter = 'high';

    return {
      type: 'list',
      listParams: {
        status: statusFilter,
        priority: priorityFilter,
      },
    };
  }

  // 2. 意图二：更新已有待办 (tasks.update)
  // 支持：“把待办 xxx 标记为完成”、“完成待办 xxx”、“把任务 xxx 的优先级改成紧急”
  const isCompleteIntent =
    /(完成|搞定|标记为完成|做完了|勾选)(待办|任务)?[:：\s]*(.+)/i.exec(text) ||
    /把(待办|任务)?[:：\s]*(.+?)(标记为完成|做完了|完成)/i.exec(text);

  if (isCompleteIntent) {
    const rawTarget = (isCompleteIntent[3] || isCompleteIntent[2] || '').trim();
    const cleanTarget = rawTarget.replace(/^[“”"']|[“”"']$/g, '').trim();

    // 在当前用户的现有任务中精确或模糊匹配
    const matched = existingTasks.find(
      (t) =>
        t.title === cleanTarget ||
        (cleanTarget.length >= 2 && t.title.includes(cleanTarget)) ||
        t.id === cleanTarget
    );

    if (matched) {
      return {
        type: 'update',
        updateParams: {
          taskId: matched.id,
          updates: {
            status: 'done',
          },
          originalSnapshot: {
            title: matched.title,
            status: matched.status,
            priority: matched.priority,
            dueDate: matched.dueDate,
          },
        },
      };
    }
  }

  // 支持更改优先级意图：“把待办 xxx 优先级改为紧急”
  const isPriorityIntent = /把(待办|任务)?[:：\s]*(.+?)(优先级)?(改成|调整为|设为)[:：\s]*(紧急|高|中|低)/i.exec(text);
  if (isPriorityIntent) {
    const rawTarget = isPriorityIntent[2].trim().replace(/^[“”"']|[“”"']$/g, '');
    const prioStr = isPriorityIntent[5];
    const priorityMap: Record<string, TaskPriority> = {
      紧急: 'urgent',
      高: 'high',
      中: 'medium',
      低: 'low',
    };
    const targetPrio = priorityMap[prioStr] || 'high';

    const matched = existingTasks.find(
      (t) =>
        t.title === rawTarget ||
        (rawTarget.length >= 2 && t.title.includes(rawTarget)) ||
        t.id === rawTarget
    );

    if (matched) {
      return {
        type: 'update',
        updateParams: {
          taskId: matched.id,
          updates: {
            priority: targetPrio,
          },
          originalSnapshot: {
            title: matched.title,
            status: matched.status,
            priority: matched.priority,
            dueDate: matched.dueDate,
          },
        },
      };
    }
  }

  // 3. 意图三：新建待办 (tasks.create)
  const isCreateIntent =
    /(新建|创建|添加|记一下|安排|提醒我|加一个|做个待办|做个任务|新增)/i.test(text) ||
    /^(待办|任务)[:：\s]*/i.test(text) ||
    (text.includes('待办') && /(要|需|记得|明|后|今)/i.test(text));

  if (isCreateIntent) {
    const taskTitle =
      text
        .replace(/^(帮我|请|帮我创建|新建|添加|记一下|安排)?(一个)?(待办|任务)?[:：\s]*/g, '')
        .trim() || text;

    let priority: TaskPriority = 'medium';
    if (text.includes('紧急') || text.includes('立刻') || text.includes('马上')) {
      priority = 'urgent';
    } else if (text.includes('重要') || text.includes('高优')) {
      priority = 'high';
    }

    let dueDate = getLocalIsoDate();
    if (text.includes('明天') || text.includes('次日')) {
      dueDate = new Date(Date.now() + 86400000).toISOString().split('T')[0];
    } else if (text.includes('后天')) {
      dueDate = new Date(Date.now() + 172800000).toISOString().split('T')[0];
    }

    return {
      type: 'create',
      createParams: {
        title: taskTitle.replace(/^[“”"']|[“”"']$/g, ''),
        priority,
        dueDate,
      },
    };
  }

  return { type: 'none' };
}
