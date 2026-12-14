/** 声明健康记录模块，并在账号变化时初始化健康数据。 */

import React from 'react';
import { Activity } from 'lucide-react';
import { useHealthStore } from '@/features/health/healthStore';
import type { FeatureModuleManifest } from '../types';

const loadHealthPage = () => import('@/pages/HealthPage').then((m) => ({ default: m.HealthPage }));
const HealthPage = React.lazy(loadHealthPage);

let focusAutoSyncBound = false;
function ensureHealthFocusAutoSync() {
  if (focusAutoSyncBound || typeof window === 'undefined') return;
  const ua = window.navigator?.userAgent || '';
  if (/HappyDOM|jsdom/i.test(ua)) return;
  focusAutoSyncBound = true;
  window.addEventListener('focus', () => {
    void useHealthStore.getState().autoSyncSuuntoIfNeeded();
  });
}

export const healthModule: FeatureModuleManifest = {
  id: 'health',
  code: 'M5',
  name: '健康记录',
  description: 'Suunto 官方 MCP 同步、睡眠/恢复/活动/训练多维看板与 GPS 轨迹分析',
  path: '/health',
  group: '个人记录',
  icon: Activity,
  accentGradient: 'linear-gradient(180deg, #FF5E7E 0%, #E02454 100%)',
  shortcutKey: 'h',
  sourcePaths: ['src/pages/HealthPage.tsx', 'src/features/health/'],
  preload: loadHealthPage,
  component: HealthPage,
  commands: [
    {
      id: 'act:health',
      label: '记录健康状态',
      hint: '打开健康模块',
      icon: Activity,
      keywords: 'health 健康 记录 睡眠 运动',
      run: ({ navigate }) => navigate('/health'),
    },
  ],
  lifecycle: {
    onInitForUser: async (userId) => {
      await useHealthStore.getState().initializeForUser(userId);
      ensureHealthFocusAutoSync();
      void useHealthStore.getState().autoSyncSuuntoIfNeeded();
    },
    onAccountChange: async (userId) => {
      await useHealthStore.getState().initializeForUser(userId);
      void useHealthStore.getState().autoSyncSuuntoIfNeeded();
    },
  },
};
