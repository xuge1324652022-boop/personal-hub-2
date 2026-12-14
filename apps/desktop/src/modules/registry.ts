/** 集中登记功能清单，并调度路由查询、启用判断和客户端生命周期。 */

import type { FeatureModuleManifest, ModuleGroup, ModuleId } from './types';
import { dashboardModule } from './manifests/dashboard.manifest';
import { chatModule } from './manifests/chat.manifest';
import { scheduleModule } from './manifests/schedule.manifest';
import { tasksModule } from './manifests/tasks.manifest';
import { healthModule } from './manifests/health.manifest';
import { gamingModule } from './manifests/gaming.manifest';
import { passwordsModule } from './manifests/passwords.manifest';
import { profileModule } from './manifests/profile.manifest';
import { automationsModule } from './manifests/automations.manifest';
import { settingsModule } from './manifests/settings.manifest';

/**
 * 功能清单由路由、导航、快捷键和命令面板共用。
 * 新功能在独立 manifest 声明入口及生命周期，跨模块调用沿各自的业务接口接入。
 */
export const ALL_FEATURE_MODULES: readonly FeatureModuleManifest[] = [
  // 工作台
  dashboardModule,
  chatModule,
  scheduleModule,
  tasksModule,
  // 个人记录
  healthModule,
  gamingModule,
  passwordsModule,
  // 管理
  profileModule,
  automationsModule,
  settingsModule,
];

export const MODULE_GROUPS: readonly ModuleGroup[] = ['工作台', '个人记录', '管理'];

/** 保留核心入口并排除已停用的非核心模块。 */
export function getEnabledModules(disabledIds: readonly ModuleId[]): FeatureModuleManifest[] {
  if (!disabledIds.length) return [...ALL_FEATURE_MODULES];
  const disabledSet = new Set(disabledIds);
  return ALL_FEATURE_MODULES.filter((mod) => mod.core || !disabledSet.has(mod.id));
}

export function findModuleByPath(pathname: string): FeatureModuleManifest | undefined {
  return ALL_FEATURE_MODULES.find((mod) => mod.path === pathname);
}

export function findModuleById(id: ModuleId): FeatureModuleManifest | undefined {
  return ALL_FEATURE_MODULES.find((mod) => mod.id === id);
}

/**
 * 统一触发当前已启用模块的用户态初始化钩子（跳过用户已停用的非核心模块）
 */
export function runModulesInitForUser(
  userId: string | null,
  disabledIds: readonly ModuleId[] = []
): void {
  for (const mod of getEnabledModules(disabledIds)) {
    if (mod.lifecycle?.onInitForUser) {
      Promise.resolve(mod.lifecycle.onInitForUser(userId)).catch((err) => {
        console.warn(`[ModuleRegistry] 模块 ${mod.id} 初始化异常:`, err);
      });
    }
  }
}

/**
 * 统一触发当前已启用模块的账号切换钩子（跳过用户已停用的非核心模块）
 */
export function runModulesAccountChange(
  userId: string | null,
  prevUserId: string | null,
  disabledIds: readonly ModuleId[] = []
): void {
  for (const mod of getEnabledModules(disabledIds)) {
    if (mod.lifecycle?.onAccountChange) {
      Promise.resolve(mod.lifecycle.onAccountChange(userId, prevUserId)).catch((err) => {
        console.warn(`[ModuleRegistry] 模块 ${mod.id} 切换账号同步异常:`, err);
      });
    }
  }
}

/**
 * 单独初始化某个刚被重新启用的功能模块
 */
export function runSingleModuleInit(id: ModuleId, userId: string | null): void {
  const mod = findModuleById(id);
  if (mod?.lifecycle?.onInitForUser) {
    Promise.resolve(mod.lifecycle.onInitForUser(userId)).catch((err) => {
      console.warn(`[ModuleRegistry] 重新启用模块 ${mod.id} 初始化异常:`, err);
    });
  }
}

/**
 * 单独清理某个刚被用户停用的功能模块
 */
export function runSingleModuleDispose(id: ModuleId): void {
  const mod = findModuleById(id);
  try {
    mod?.lifecycle?.onDispose?.();
  } catch (err) {
    console.warn(`[ModuleRegistry] 停用模块 ${id} 清理异常:`, err);
  }
}

/**
 * 统一释放所有已注册模块的驻留调度器与缓存刷盘
 */
export function runModulesDispose(): void {
  for (const mod of ALL_FEATURE_MODULES) {
    try {
      mod.lifecycle?.onDispose?.();
    } catch (err) {
      console.warn(`[ModuleRegistry] 模块 ${mod.id} 清理异常:`, err);
    }
  }
}
