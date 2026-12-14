/** 声明待办模块并接入当前账号的本机加载和云端同步。 */

import React from 'react';
import { CheckSquare, Plus, RefreshCw } from 'lucide-react';
import { useTaskStore } from '@/features/tasks/taskStore';
import type { FeatureModuleManifest } from '../types';

const loadTasksPage = () => import('@/pages/TasksPage').then((m) => ({ default: m.TasksPage }));
const TasksPage = React.lazy(loadTasksPage);

export const tasksModule: FeatureModuleManifest = {
  id: 'tasks',
  code: 'M3',
  name: '待办与项目',
  description: 'GTD 任务流、四档优先级、自然语言日期校正与双向云端同步',
  path: '/tasks',
  group: '工作台',
  icon: CheckSquare,
  accentGradient: 'linear-gradient(180deg, #32D74B 0%, #28CD41 100%)',
  shortcutKey: 't',
  sourcePaths: ['src/pages/TasksPage.tsx', 'src/features/tasks/'],
  preload: loadTasksPage,
  component: TasksPage,
  useBadge: () => {
    const count = useTaskStore((s) => s.tasks.filter((t) => t.status !== 'done').length);
    return count > 0 ? count : null;
  },
  commands: [
    {
      id: 'act:new-task',
      label: '新建待办',
      hint: '打开待办页',
      icon: Plus,
      keywords: 'task todo 待办 新建',
      run: ({ navigate }) => navigate('/tasks'),
    },
    {
      id: 'act:sync',
      label: '立即同步云端',
      hint: '同步待办',
      icon: RefreshCw,
      keywords: 'sync 同步 云端',
      run: () => {
        void useTaskStore.getState().syncWithCloud();
      },
    },
  ],
};
