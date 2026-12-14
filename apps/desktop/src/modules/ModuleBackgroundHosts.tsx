/** 仅为已启用的功能挂载其声明的后台组件。 */

import React, { useEffect, useMemo, useRef } from 'react';
import { useAuthStore } from '@/features/auth/authStore';
import { useModuleRegistryStore } from './moduleRegistryStore';
import { getEnabledModules, runSingleModuleDispose, runSingleModuleInit } from './registry';
import type { ModuleId } from './types';

/**
 * 模块级后台驻留宿主调度器：
 * 1. 仅渲染当前已启用模块声明的 `backgroundHost`，实现停用即彻底停止后台 Hook/轮询；
 * 2. 监听模块实时启用/停用切换，动态触发单模块 `onInitForUser` / `onDispose`。
 */
export const ModuleBackgroundHosts: React.FC = () => {
  const disabledModuleIds = useModuleRegistryStore((s) => s.disabledModuleIds);
  const prevDisabledRef = useRef<Set<ModuleId>>(new Set(disabledModuleIds));

  const hosts = useMemo(
    () =>
      getEnabledModules(disabledModuleIds)
        .filter((mod) => Boolean(mod.backgroundHost))
        .map((mod) => ({ id: mod.id, Host: mod.backgroundHost! })),
    [disabledModuleIds]
  );

  useEffect(() => {
    const prevSet = prevDisabledRef.current;
    const nextSet = new Set<ModuleId>(disabledModuleIds);
    const currentUserId = useAuthStore.getState().user?.id ?? null;

    // 新被停用的模块 -> 触发单模块资源清理
    for (const id of nextSet) {
      if (!prevSet.has(id)) {
        runSingleModuleDispose(id);
      }
    }
    // 新被重新启用的模块 -> 触发单模块初始化
    for (const id of prevSet) {
      if (!nextSet.has(id)) {
        runSingleModuleInit(id, currentUserId);
      }
    }

    prevDisabledRef.current = nextSet;
  }, [disabledModuleIds]);

  return (
    <>
      {hosts.map(({ id, Host }) => (
        <Host key={id} />
      ))}
    </>
  );
};
