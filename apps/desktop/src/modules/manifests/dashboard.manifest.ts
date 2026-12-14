/** 声明工作区首页入口及首页导航元数据。 */

import React from 'react';
import { LayoutDashboard } from 'lucide-react';
import type { FeatureModuleManifest } from '../types';

const loadDashboardPage = () => import('@/pages/DashboardPage').then((m) => ({ default: m.DashboardPage }));
const DashboardPage = React.lazy(loadDashboardPage);

export const dashboardModule: FeatureModuleManifest = {
  id: 'dashboard',
  code: 'M2',
  name: '总览',
  description: '聚合今日课程、未完成待办、近 7 天运动睡眠的 Bento 首屏',
  path: '/',
  group: '工作台',
  icon: LayoutDashboard,
  accentGradient: 'linear-gradient(180deg, #5AC8FA 0%, #007AFF 100%)',
  shortcutKey: 'd',
  core: true,
  sourcePaths: ['src/pages/DashboardPage.tsx', 'src/features/dashboard/components/'],
  preload: loadDashboardPage,
  component: DashboardPage,
};
