/** 声明游戏生涯模块，并连接游戏数据的账号生命周期。 */

import React from 'react';
import { useLocation } from 'react-router-dom';
import { Gamepad2 } from 'lucide-react';
import type { FeatureModuleManifest } from '../types';

const loadGamingPage = () =>
  import('@/pages/GamingPage').then((m) => ({ default: m.GamingPage }));

const GamingPage = React.lazy(loadGamingPage);

function GamingRoute() {
  const { search } = useLocation();
  return React.createElement(GamingPage, {
    focusSteamSync: new URLSearchParams(search).get('steam') === 'sync',
  });
}

export const gamingModule: FeatureModuleManifest = {
  id: 'gaming',
  code: 'M7',
  name: '游戏生涯',
  description: 'Steam / Xbox 官方账号同步、本地已安装扫描与跨平台时长聚合',
  path: '/gaming',
  group: '个人记录',
  icon: Gamepad2,
  accentGradient: 'linear-gradient(180deg, #BF5AF2 0%, #8E24AA 100%)',
  shortcutKey: 'g',
  sourcePaths: ['src/pages/GamingPage.tsx', 'src/features/gaming/'],
  disableStageMotion: true,
  preload: loadGamingPage,
  component: GamingRoute,
};
