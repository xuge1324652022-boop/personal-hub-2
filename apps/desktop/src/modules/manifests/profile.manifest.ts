import { AgentBackgroundHost } from '@/features/agentWorkbench/components/AgentBackgroundHost';
/** 声明个人资料页面和模块导航元数据。 */

import React from 'react';
import { UserRound } from 'lucide-react';
import type { FeatureModuleManifest } from '../types';

const loadProfilePage = () =>
  import('@/pages/PersonalProfilePage').then((module) => ({ default: module.PersonalProfilePage }));

const PersonalProfilePage = React.lazy(loadProfilePage);

export const profileModule: FeatureModuleManifest = {
  id: 'profile',
  code: 'M12',
  name: '个人主页',
  description: '个人求职作品集、中国/全球旅行打卡点亮地图、护照签证管理、运动里程与年度活跃热力图',
  path: '/profile',
  group: '管理',
  icon: UserRound,
  accentGradient: 'linear-gradient(180deg, #5E7CE2 0%, #3B5BDB 100%)',
  shortcutKey: 'u',
  sourcePaths: [
    'src/pages/PersonalProfilePage.tsx',
    'src/features/profile/portfolioConfig.ts',
    'src/features/profile/components/ProfilePortfolioSection.tsx',
    'src/features/travel/components/ProfileTravelMapSection.tsx',
    'src/features/travel/components/ProfilePassportVisaSection.tsx',
    'src/features/profile/components/',
    'src/features/travel/',
  ],
  preload: loadProfilePage,
  backgroundHost: AgentBackgroundHost,
  component: PersonalProfilePage,
};
