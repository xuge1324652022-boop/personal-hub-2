/** 声明自动化页面、导航信息及其注册配置。 */

import React from 'react';
import { Zap } from 'lucide-react';
import type { FeatureModuleManifest } from '../types';

const loadAutomationsPage = () => import('@/pages/AutomationsPage').then((m) => ({ default: m.AutomationsPage }));
const AutomationsPage = React.lazy(loadAutomationsPage);

export const automationsModule: FeatureModuleManifest = {
  id: 'automations',
  code: 'M11',
  name: '自动化规则',
  description: '定时日报摘要、自然语言触发器解析、Dry-Run 演练与邮件投递引擎',
  path: '/automations',
  group: '管理',
  icon: Zap,
  accentGradient: 'linear-gradient(180deg, #FFD60A 0%, #F59E0B 100%)',
  shortcutKey: 'a',
  sourcePaths: ['src/pages/AutomationsPage.tsx', 'src/features/automation/'],
  preload: loadAutomationsPage,
  component: AutomationsPage,
};
