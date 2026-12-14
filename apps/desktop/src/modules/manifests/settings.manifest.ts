/** 声明设置页面及其核心模块配置。 */

import React from 'react';
import { Blocks, Settings } from 'lucide-react';
import type { FeatureModuleManifest } from '../types';

const loadSettingsPage = () => import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage }));
const SettingsPage = React.lazy(loadSettingsPage);

export const settingsModule: FeatureModuleManifest = {
  id: 'settings',
  code: 'M1',
  name: '系统设置',
  description: '外观主题、功能模块开关中心、账号安全、AI 密钥与本机备份恢复',
  path: '/settings',
  group: '管理',
  icon: Settings,
  accentGradient: 'linear-gradient(180deg, #8E8E93 0%, #636366 100%)',
  core: true,
  sourcePaths: ['src/pages/SettingsPage.tsx', 'src/features/settings/components/'],
  preload: loadSettingsPage,
  component: SettingsPage,
  commands: [
    {
      id: 'act:modules',
      label: '打开功能模块与插件化中心',
      hint: '检查/开关 13 个板块',
      icon: Blocks,
      keywords: 'modules 模块 开关 插件 增删 检查',
      run: ({ navigate }) => navigate('/settings?section=modules'),
    },
    {
      id: 'act:settings',
      label: '系统设置与偏好配置',
      hint: '偏好、账号与密钥',
      icon: Settings,
      keywords: 'settings 设置 外观 账号 备份',
      run: ({ navigate }) => navigate('/settings'),
    },
  ],
};
