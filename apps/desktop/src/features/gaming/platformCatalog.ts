/** 维护游戏平台的显示信息和可用平台配置。 */

import type { GamePlatform } from './platformAdapter';

export type OwnershipStatus =
  | 'owned'
  | 'subscription'
  | 'installed_only'
  | 'played_only'
  | 'manual_added';

export interface OwnershipStatusMeta {
  id: OwnershipStatus;
  label: string;
  description: string;
  badgeClass: string;
}

export const OWNERSHIP_STATUS_LIST: readonly OwnershipStatusMeta[] = [
  {
    id: 'owned',
    label: '已拥有',
    description: '由平台官方库明确返回或用户确认拥有的游戏，不与订阅/仅安装混算',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
  },
  {
    id: 'subscription',
    label: '订阅可玩',
    description: '通过订阅服务（如 Game Pass / PS Plus / EA Play）可玩，独立统计',
    badgeClass: 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-500/15 dark:text-violet-300 dark:border-violet-500/30',
  },
  {
    id: 'installed_only',
    label: '本机已安装',
    description: '仅检测到本机安装文件，不能自动标为账号已拥有',
    badgeClass: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30',
  },
  {
    id: 'played_only',
    label: '仅有游玩记录',
    description: '仅存在游玩时长或补录记录，不反推账号拥有权',
    badgeClass: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
  },
  {
    id: 'manual_added',
    label: '手动添加',
    description: '用户手动加入跨平台游戏库的条目',
    badgeClass: 'bg-surface-subtle text-muted-foreground border-border',
  },
];

export const OWNERSHIP_STATUS_MAP: Record<OwnershipStatus, OwnershipStatusMeta> = Object.fromEntries(
  OWNERSHIP_STATUS_LIST.map((item) => [item.id, item])
) as Record<OwnershipStatus, OwnershipStatusMeta>;

export function getOwnershipMeta(status: string): OwnershipStatusMeta {
  return (
    OWNERSHIP_STATUS_MAP[status as OwnershipStatus] ?? OWNERSHIP_STATUS_MAP.manual_added
  );
}

export function getLibrarySourceLabel(source: string): string {
  switch (source) {
    case 'steam_local_cache':
      return 'Steam 本机缓存';
    case 'steam_iplayerservice':
    case 'steam':
      return 'Steam 官方 IPlayerService';
    case 'manual':
      return '本机手动录入';
    case 'import':
      return 'CSV / JSON 批量导入';
    case 'openxbl':
      return 'OpenXBL 游玩历史';
    case 'legendary':
      return 'Legendary 游戏库';
    case 'local_scan':
      return '本机安装检测';
    default:
      return source;
  }
}

export interface PlatformCatalogMeta {
  id: GamePlatform;
  displayName: string;
  shortLabel: string;
  batchLabel: string;
  phaseLabel: string;
  libraryCapability: string;
  playtimeCapability: string;
  integrationStatus: string;
  fallbackText: string;
  statusText: string;
  planSummary: string;
  badgeClass: string;
}

export const PLATFORM_CATALOG: readonly PlatformCatalogMeta[] = [
  {
    id: 'steam',
    displayName: 'Steam',
    shortLabel: 'Steam',
    batchLabel: 'Steam 客户端',
    phaseLabel: '已接入',
    libraryCapability: '通过官方 Web API 读取可见游戏库，或读取本机时长',
    playtimeCapability: '累计时长与近 14 天时长以官方接口或本机缓存为准',
    integrationStatus: '登录 Steam 客户端后自动同步，也可通过官方 Web API 同步',
    fallbackText: '未缓存的记录可通过 CSV/JSON 导入或手动补录',
    statusText: '登录本机 Steam 客户端即可同步',
    planSummary: '自动识别当前 Steam 账号，读取本机已同步的游戏时长',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-500/15 dark:text-slate-300 dark:border-slate-500/30',
  },
  {
    id: 'windows',
    displayName: 'Windows PC',
    shortLabel: 'PC',
    batchLabel: '第二批（已支持本机扫描与进程追踪）',
    phaseLabel: 'P0.4 已接入',
    libraryCapability: '支持通用 CSV/JSON 批量导入 + 本机卸载清单扫描（仅标为「本机已安装」，时长未知）',
    playtimeCapability: '支持配置可执行文件进程追踪（仅记「进程运行时长」，独立统计，不与平台总时长叠加）；支持导入与补录',
    integrationStatus: 'P0.4 已支持 CSV/JSON 导入、本机安装清单扫描与可选进程运行时长追踪',
    fallbackText: '支持一键扫描本机已安装游戏；可为具体游戏开启进程追踪，不读取任何第三方账号凭据',
    statusText: '已支持 CSV/JSON 导入 · 本机安装扫描已接入 · 进程追踪已接入',
    planSummary: '支持本机已安装清单扫描（仅标本机已安装）与用户显式配置的进程追踪（仅记运行时长）',
    badgeClass: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30',
  },
  {
    id: 'epic',
    displayName: 'Epic Games',
    shortLabel: 'Epic',
    batchLabel: '第二批（已支持本机清单扫描）',
    phaseLabel: '扫描已接入',
    libraryCapability: '可导入 Legendary 账号游戏库，或只读扫描 Epic 本机清单（Manifests）',
    playtimeCapability: '官方未开放无凭据时长接口；支持导入/补录，可配置 Windows 进程追踪记录运行时长',
    integrationStatus: '支持 Legendary 游戏库文件导入与 Epic 本机扫描',
    fallbackText: '可导入 Legendary 导出的游戏库 JSON，或扫出本机已安装游戏',
    statusText: '已支持 CSV/JSON 导入与本机 Manifests 扫描 · 自动云端同步未接入',
    planSummary: '支持读取本机 Epic Launcher 的 Manifests 清单（仅标本机已安装），不要求输入账号密码',
    badgeClass: 'bg-zinc-100 text-zinc-700 border-zinc-200 dark:bg-zinc-500/15 dark:text-zinc-300 dark:border-zinc-500/30',
  },
  {
    id: 'gog',
    displayName: 'GOG',
    shortLabel: 'GOG',
    batchLabel: '第二批（已支持本机清单扫描）',
    phaseLabel: '扫描已接入',
    libraryCapability: '支持通用 CSV/JSON 批量导入 + GOG 本机注册表清单扫描（仅标为「本机已安装」，时长未知）',
    playtimeCapability: '官方未开放公开查询时长接口；支持导入/补录，可配置 Windows 进程追踪记录运行时长',
    integrationStatus: '已支持 CSV/JSON 批量导入与 GOG 本机安装清单扫描 · 无开放云端 API',
    fallbackText: '可直接扫描 GOG 本机安装游戏，或通过 CSV/JSON 导入 GOG 购买清单',
    statusText: '已支持 CSV/JSON 导入与本机注册表扫描 · 自动云端同步未接入',
    planSummary: '支持只读扫描本机 GOG 安装注册表项（仅标本机已安装），不依赖网络与凭据',
    badgeClass: 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-500/15 dark:text-purple-300 dark:border-purple-500/30',
  },
  {
    id: 'ubisoft',
    displayName: 'Ubisoft Connect',
    shortLabel: 'Ubi',
    batchLabel: '仅导入 / 手动可用',
    phaseLabel: '导入已可用',
    libraryCapability: '已支持 CSV/JSON 批量导入与手动添加（暂无在线账号库自动同步）',
    playtimeCapability: '导入可填写累计时长（缺省显示「未知」），或手动补录',
    integrationStatus: '已支持 CSV/JSON 批量导入与手动补录 · 无自动在线同步',
    fallbackText: '通过通用 CSV/JSON 模板批量导入 Ubisoft 游戏库，不读取登录凭据',
    statusText: '已支持 CSV/JSON 导入与手动补录 · 无自动同步',
    planSummary: '通过通用 CSV/JSON 导入与手动管理维护库数据，不读取登录 Cookie 或密码',
    badgeClass: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-500/15 dark:text-blue-300 dark:border-blue-500/30',
  },
  {
    id: 'ea',
    displayName: 'EA app',
    shortLabel: 'EA',
    batchLabel: '仅导入 / 手动可用',
    phaseLabel: '导入已可用',
    libraryCapability: '已支持 CSV/JSON 批量导入（严格区分「已拥有」与「订阅可玩」）',
    playtimeCapability: '导入可填写累计时长（缺省显示「未知」），或手动补录',
    integrationStatus: '已支持 CSV/JSON 批量导入与手动补录 · 无自动在线同步',
    fallbackText: '在模板中可将 EA Play 标为 subscription，已购游戏标为 owned 分开保存',
    statusText: '已支持 CSV/JSON 导入与手动补录 · 区分已拥有/订阅',
    planSummary: '支持 CSV/JSON 导入并严格区分已拥有与 EA Play 订阅可玩',
    badgeClass: 'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-500/15 dark:text-orange-300 dark:border-orange-500/30',
  },
  {
    id: 'battlenet',
    displayName: 'Battle.net',
    shortLabel: 'BN',
    batchLabel: '仅导入 / 手动可用',
    phaseLabel: '导入已可用',
    libraryCapability: '已支持 CSV/JSON 批量导入与手动添加（暂无在线账号库自动同步）',
    playtimeCapability: '导入可填写累计时长（缺省显示「未知」），或手动补录',
    integrationStatus: '已支持 CSV/JSON 批量导入与手动补录 · 无自动在线同步',
    fallbackText: '通过通用 CSV/JSON 模板批量导入，后续可按需启用 Windows 进程追踪',
    statusText: '已支持 CSV/JSON 导入与手动补录 · 无自动同步',
    planSummary: '支持通用 CSV/JSON 导入与手动补录',
    badgeClass: 'bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-cyan-500/15 dark:text-cyan-300 dark:border-cyan-500/30',
  },
  {
    id: 'riot',
    displayName: 'Riot Games',
    shortLabel: 'Riot',
    batchLabel: '仅导入 / 手动可用',
    phaseLabel: '导入已可用',
    libraryCapability: '已支持 CSV/JSON 批量导入与手动添加（暂无在线账号库自动同步）',
    playtimeCapability: '导入可填写累计时长（缺省显示「未知」），不拿局部对局充当总时长',
    integrationStatus: '已支持 CSV/JSON 批量导入与手动补录 · 无自动在线同步',
    fallbackText: '通过通用 CSV/JSON 模板批量导入，后续可按需配置 Windows 进程追踪',
    statusText: '已支持 CSV/JSON 导入与手动补录 · 无自动同步',
    planSummary: '支持通用 CSV/JSON 导入；局部对局数据不冒充总时长',
    badgeClass: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-500/15 dark:text-red-300 dark:border-red-500/30',
  },
  {
    id: 'playstation',
    displayName: 'PlayStation',
    shortLabel: 'PS',
    batchLabel: '仅导入 / 手动可用',
    phaseLabel: '导入已可用',
    libraryCapability: '已支持 CSV/JSON 批量导入（区分「已拥有」与 PS Plus「订阅可玩」）',
    playtimeCapability: '导入可填写累计时长（缺省显示「未知」），或手动补录',
    integrationStatus: '已支持 CSV/JSON 批量导入与手动补录 · 无自动在线同步',
    fallbackText: '使用通用 CSV/JSON 模板批量导入 PS 游戏库，不读取登录 Cookie 或密码',
    statusText: '已支持 CSV/JSON 导入与手动补录 · 无自动同步',
    planSummary: '支持通用 CSV/JSON 导入与手动管理，区分已拥有与订阅可玩',
    badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/30',
  },
  {
    id: 'xbox',
    displayName: 'Xbox / Game Pass',
    shortLabel: 'Xbox',
    batchLabel: '按需同步',
    phaseLabel: '支持文件导入',
    libraryCapability: '从 OpenXBL 历史文件导入已游玩的 Xbox 游戏，购买库和 Game Pass 订阅另用 CSV/JSON 导入',
    playtimeCapability: '导入 OpenXBL 返回的累计分钟数，缺失时标为「未知」',
    integrationStatus: '支持历史文件导入，已连接的旧账号可继续同步',
    fallbackText: '在模板中将 Game Pass 标为 subscription，买断游戏标为 owned 分开保存',
    statusText: '已支持 CSV/JSON 导入与手动补录 · 区分已拥有/订阅',
    planSummary: '支持通用 CSV/JSON 导入，订阅可玩与已拥有分开统计',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
  },
  {
    id: 'nintendo',
    displayName: 'Nintendo Switch',
    shortLabel: 'NS',
    batchLabel: '仅导入 / 手动可用',
    phaseLabel: '导入已可用',
    libraryCapability: '无官方开放库接口；已支持通用 CSV/JSON 批量导入与手动添加',
    playtimeCapability: '文件导入累计时长（缺省显示「未知」）或手动补录，不编造每日会话',
    integrationStatus: '已支持 CSV/JSON 批量导入与手动补录 · 无官方在线同步',
    fallbackText: '使用通用 CSV/JSON 模板批量导入 Switch 游戏库与估算时长',
    statusText: '已支持 CSV/JSON 导入与手动补录 · 无官方同步',
    planSummary: '支持通用 CSV/JSON 导入与手动管理；无可用会话时不编造每日数据',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30',
  },
  {
    id: 'heybox',
    displayName: '小黑盒',
    shortLabel: '黑盒',
    batchLabel: '仅导入 / 手动可用',
    phaseLabel: '导入已可用',
    libraryCapability: '已支持通用 CSV/JSON 批量导入与手动添加（暂无自动镜像同步）',
    playtimeCapability: '导入累计时长或手动补录；与原平台重复的记录请勿盲目叠加',
    integrationStatus: '已支持 CSV/JSON 批量导入与手动补录 · 无自动同步',
    fallbackText: '可将整理好的清单按通用 CSV/JSON 模板预览并批量导入',
    statusText: '已支持 CSV/JSON 导入与手动补录 · 无自动同步',
    planSummary: '支持通用 CSV/JSON 导入与手动管理',
    badgeClass: 'bg-stone-100 text-stone-700 border-stone-200 dark:bg-stone-500/15 dark:text-stone-300 dark:border-stone-500/30',
  },
  {
    id: 'android',
    displayName: 'Android',
    shortLabel: 'Android',
    batchLabel: '仅导入 / 手动可用',
    phaseLabel: '导入已可用',
    libraryCapability: '已支持通用 CSV/JSON 批量导入与手动添加',
    playtimeCapability: '导入累计时长（缺省显示「未知」）或手动补录',
    integrationStatus: '已支持 CSV/JSON 批量导入与手动补录 · 无自动采集',
    fallbackText: '通过通用 CSV/JSON 模板批量导入移动端游戏清单',
    statusText: '已支持 CSV/JSON 导入与手动补录 · 无自动采集',
    planSummary: '支持通用 CSV/JSON 导入与手动管理',
    badgeClass: 'bg-lime-50 text-lime-700 border-lime-200 dark:bg-lime-500/15 dark:text-lime-300 dark:border-lime-500/30',
  },
  {
    id: 'ios',
    displayName: 'iOS / iPadOS',
    shortLabel: 'iOS',
    batchLabel: '仅导入 / 手动可用',
    phaseLabel: '导入已可用',
    libraryCapability: '已支持通用 CSV/JSON 批量导入与手动添加',
    playtimeCapability: '导入累计时长（缺省显示「未知」）或手动补录',
    integrationStatus: '已支持 CSV/JSON 批量导入与手动补录 · 无自动采集',
    fallbackText: '通过通用 CSV/JSON 模板批量导入移动端游戏清单',
    statusText: '已支持 CSV/JSON 导入与手动补录 · 无自动采集',
    planSummary: '支持通用 CSV/JSON 导入与手动管理',
    badgeClass: 'bg-neutral-100 text-neutral-700 border-neutral-200 dark:bg-neutral-500/15 dark:text-neutral-300 dark:border-neutral-500/30',
  },
  {
    id: 'other',
    displayName: '其他',
    shortLabel: '其他',
    batchLabel: '仅导入 / 手动可用',
    phaseLabel: '导入已可用',
    libraryCapability: '已支持通用 CSV/JSON 批量导入与手动添加',
    playtimeCapability: '导入累计时长（缺省显示「未知」）或手动补录',
    integrationStatus: '已支持 CSV/JSON 批量导入与手动补录',
    fallbackText: '适用于掌机、独立客户端、网页或其他未列出平台游戏',
    statusText: '已支持 CSV/JSON 导入与手动补录',
    planSummary: '用于掌机、网页或其他未列出平台，完整保留来源与原始单位',
    badgeClass: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
  },
];

export const PLATFORM_META_MAP: Record<GamePlatform, PlatformCatalogMeta> = Object.fromEntries(
  PLATFORM_CATALOG.map((item) => [item.id, item])
) as Record<GamePlatform, PlatformCatalogMeta>;

export function getPlatformMeta(platformId: string): PlatformCatalogMeta {
  return (
    PLATFORM_META_MAP[platformId as GamePlatform] ?? {
      id: 'other',
      displayName: platformId,
      shortLabel: platformId,
      batchLabel: '自定义',
      phaseLabel: '手动可用',
      libraryCapability: '手动添加',
      playtimeCapability: '手动补录',
      integrationStatus: '手动可用',
      fallbackText: '支持手动管理',
      statusText: '支持手动入库与补录',
      planSummary: '自定义平台记录',
      badgeClass: 'bg-surface-subtle text-muted-foreground border-border',
    }
  );
}
