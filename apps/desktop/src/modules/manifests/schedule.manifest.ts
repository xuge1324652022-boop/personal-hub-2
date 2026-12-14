/** 声明课表页面、导航及学期数据初始化入口。 */

import React from 'react';
import { CalendarDays } from 'lucide-react';
import { useScheduleStore } from '@/features/schedule/scheduleStore';
import type { FeatureModuleManifest } from '../types';

const loadSchedulePage = () => import('@/pages/SchedulePage').then((m) => ({ default: m.SchedulePage }));
const SchedulePage = React.lazy(loadSchedulePage);

export const scheduleModule: FeatureModuleManifest = {
  id: 'schedule',
  code: 'M4',
  name: '课表/日历',
  description: '教学周网格视图、AI 识图导入、调课方案审批与云端实时同步',
  path: '/schedule',
  group: '工作台',
  icon: CalendarDays,
  accentGradient: 'linear-gradient(180deg, #FF6482 0%, #FF2D55 100%)',
  shortcutKey: 's',
  sourcePaths: [
    'src/pages/SchedulePage.tsx',
    'src/features/schedule/components/ScheduleToolbar.tsx',
    'src/features/schedule/components/ScheduleWeekGrid.tsx',
    'src/features/schedule/components/ScheduleCourseCard.tsx',
    'src/features/schedule/',
  ],
  preload: loadSchedulePage,
  component: SchedulePage,
  lifecycle: {
    onInitForUser: async (userId) => {
      await useScheduleStore.getState().initializeForUser(userId);
    },
    onAccountChange: async (userId) => {
      await useScheduleStore.getState().initializeForUser(userId);
    },
  },
};
