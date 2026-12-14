/** 定义功能模块声明所需的路由、导航、后台组件和生命周期接口。 */

import React from 'react';

export type ModuleGroup = '工作台' | '个人记录' | '管理';

export type ModuleId =
  | 'dashboard'
  | 'chat'
  | 'schedule'
  | 'tasks'
  | 'health'
  | 'gaming'
  | 'passwords'
  | 'profile'
  | 'automations'
  | 'settings';

export interface ModuleCommandAction {
  id: string;
  label: string;
  hint?: string;
  icon: React.ElementType;
  keywords?: string;
  run: (ctx: { navigate: (path: string) => void }) => void;
}

export interface ModuleLifecycle {
  /** 应用启动加载到当前登录用户（或 null 本地态）时触发 */
  onInitForUser?: (userId: string | null) => void | Promise<void>;
  /** 账号切换时触发 */
  onAccountChange?: (userId: string | null, prevUserId: string | null) => void | Promise<void>;
  /** 卸载或退出前清理资源 */
  onDispose?: () => void;
}

export interface FeatureModuleManifest {
  /** 模块唯一 ID */
  id: ModuleId;
  /** 架构编号（例如 M2、M3…方便对照设计文档审查） */
  code: string;
  /** 导航与标题名称 */
  name: string;
  /** 模块职责简述（在设置页模块管理中心展示） */
  description: string;
  /** 路由路径 */
  path: string;
  /** 侧边栏分组 */
  group: ModuleGroup;
  /** 侧边栏与命令面板图标 */
  icon: React.ElementType;
  /** macOS Sequoia 超椭圆图标渐变色 */
  accentGradient: string;
  /** 全局 g + 快捷键字母 */
  shortcutKey?: string;
  /** 核心基础模块不可被禁用（如总览与系统设置） */
  core?: boolean;
  /** 是否使用全画布无内边距容器（如 Chat 对话流） */
  fullBleed?: boolean;
  /** 是否跳过共享的路由淡入，例如原生窗口嵌入页。 */
  disableStageMotion?: boolean;
  /** 代码目录索引路径（便于随时定位审查与增删） */
  sourcePaths: string[];
  /** 页面主组件 */
  component: React.ComponentType;
  /** 导航交互前预取首屏模块代码 */
  preload?: () => Promise<unknown>;
  /** 可选模块级后台驻留宿主（仅当该模块处于启用态时挂载，停用即卸载） */
  backgroundHost?: React.ComponentType;
  /** 侧边栏实时徽标 Hook（可选） */
  useBadge?: () => number | string | null;
  /** 注入全局命令面板的专属操作（模块禁用时自动隐藏） */
  commands?: ModuleCommandAction[];
  /** 模块级生命周期钩子 */
  lifecycle?: ModuleLifecycle;
}
