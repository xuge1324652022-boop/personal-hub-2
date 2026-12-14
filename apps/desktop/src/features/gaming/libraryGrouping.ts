/** 将游戏库条目按归属、来源或分类组织为列表分组。 */

import type { GamePlatform, PlaytimeSnapshot } from './platformAdapter';
import type { GamingEntryRecord } from './gamingRepository';
import type { OwnershipStatus } from './platformCatalog';
import { countsTowardPlaytime, formatPlaytimeExact, formatPlaytimeHours } from './playtimeStats';

export type LibraryPlayStateFilter = 'all' | 'played' | 'never_played' | 'unknown';

export interface EntryPlaytimeDisplay {
  kind: 'played' | 'zero' | 'unknown';
  label: string;
  exactLabel: string;
  seconds: number | null;
  recent14dSeconds: number | null;
  lastPlayedAt: number | null;
  source: string;
  precision: 'platform_reported' | 'user_reported' | null;
}

export interface EnrichedLibraryEntry {
  entry: GamingEntryRecord;
  playtime: EntryPlaytimeDisplay;
  suppressedByOverlap: boolean;
}

export interface LibraryGameCardGroup {
  groupKey: string;
  title: string;
  coverUrl: string | null;
  platforms: GamePlatform[];
  ownershipStatuses: OwnershipStatus[];
  records: EnrichedLibraryEntry[];
  /** 仅用于展示该卡片的汇总时长：若卡片内记录全未知则为 unknown；全已知为 0 则为 zero；否则取防重叠后的总秒数 */
  combinedPlaytimeKind: 'played' | 'zero' | 'unknown';
  combinedPlaytimeSeconds: number | null;
  combinedPlaytimeLabel: string;
  combinedRecent14dSeconds: number | null;
  latestSyncedAt: number | null;
  hasExcludedOrNonGame: boolean;
  allExcludedOrNonGame: boolean;
  hasOverlapPreserved: boolean;
}

export interface OwnershipBreakdown {
  owned: number;
  subscription: number;
  installed_only: number;
  played_only: number;
  manual_added: number;
}

export function resolveEntryPlaytimeDisplay(
  entry: GamingEntryRecord,
  latestSnapshot: PlaytimeSnapshot | undefined
): EntryPlaytimeDisplay {
  if (!entry.playtimeKnown || !latestSnapshot) {
    return {
      kind: 'unknown',
      label: '未知',
      exactLabel: '暂未获取到时长',
      seconds: null,
      recent14dSeconds: null,
      lastPlayedAt: null,
      source: entry.librarySource,
      precision: null,
    };
  }

  const seconds = Math.max(0, latestSnapshot.lifetimeSeconds);
  const recent14dSeconds =
    latestSnapshot.recent14dSeconds !== null && latestSnapshot.recent14dSeconds >= 0
      ? latestSnapshot.recent14dSeconds
      : null;

  if (seconds === 0) {
    return {
      kind: 'zero',
      label: '0 小时',
      exactLabel: '从未游玩（明确 0 小时）',
      seconds: 0,
      recent14dSeconds,
      lastPlayedAt: latestSnapshot.lastPlayedAt,
      source: latestSnapshot.source,
      precision: latestSnapshot.precision,
    };
  }

  return {
    kind: 'played',
    label: formatPlaytimeHours(seconds),
    exactLabel: formatPlaytimeExact(seconds),
    seconds,
    recent14dSeconds,
    lastPlayedAt: latestSnapshot.lastPlayedAt,
    source: latestSnapshot.source,
    precision: latestSnapshot.precision,
  };
}

/**
 * 严格分开统计五种拥有状态，绝不将「订阅可玩」「本机已安装」「仅有游玩记录」混算进「已拥有」。
 * 仅统计默认纳入的游戏（category === 'game' && !excluded），若 showExcluded 为 true 则统计全部。
 */
export function computeOwnershipBreakdown(
  entries: readonly GamingEntryRecord[],
  includeExcludedAndNonGames = false
): OwnershipBreakdown {
  const breakdown: OwnershipBreakdown = {
    owned: 0,
    subscription: 0,
    installed_only: 0,
    played_only: 0,
    manual_added: 0,
  };

  for (const entry of entries) {
    if (!includeExcludedAndNonGames && (entry.category !== 'game' || entry.excluded)) {
      continue;
    }
    if (entry.ownershipStatus in breakdown) {
      breakdown[entry.ownershipStatus] += 1;
    }
  }
  return breakdown;
}

export interface LibraryFilterOptions {
  platform: GamePlatform | 'all';
  searchQuery: string;
  ownershipFilter: OwnershipStatus | 'all';
  playStateFilter: LibraryPlayStateFilter;
  showExcludedAndNonGames: boolean;
}

/**
 * 构建「我的游戏库」分组视图：
 * - 同一 gameId（如 Steam 官方库 + Steam 手动补录）或跨平台完全同名游戏归在同一张卡片下；
 * - 卡片内完整保留各平台的独立记录，展开可见各平台自己的拥有状态、库来源、时长与同步时间；
 * - 绝不把可能重叠的同平台手动补录与平台权威累计相加。
 */
export function buildLibraryCardGroups(
  entries: readonly GamingEntryRecord[],
  latestMap: ReadonlyMap<string, PlaytimeSnapshot>,
  suppressedOverlapEntryIds: readonly string[],
  filters: LibraryFilterOptions
): LibraryGameCardGroup[] {
  const suppressedSet = new Set(suppressedOverlapEntryIds);
  const searchLower = filters.searchQuery.trim().toLowerCase();

  // 先构建所有富化条目并按条件过滤单条记录
  const matchingEntries: EnrichedLibraryEntry[] = [];
  for (const entry of entries) {
    if (filters.platform !== 'all' && entry.platformId !== filters.platform) continue;
    if (!filters.showExcludedAndNonGames && !countsTowardPlaytime(entry, latestMap.get(entry.id))) {
      continue;
    }
    if (filters.ownershipFilter !== 'all' && entry.ownershipStatus !== filters.ownershipFilter) {
      continue;
    }
    if (searchLower && !entry.title.toLowerCase().includes(searchLower)) {
      continue;
    }

    const playtime = resolveEntryPlaytimeDisplay(entry, latestMap.get(entry.id));
    if (filters.playStateFilter === 'played' && playtime.kind !== 'played') continue;
    if (filters.playStateFilter === 'never_played' && playtime.kind !== 'zero') continue;
    if (filters.playStateFilter === 'unknown' && playtime.kind !== 'unknown') continue;

    matchingEntries.push({
      entry,
      playtime,
      suppressedByOverlap: suppressedSet.has(entry.id),
    });
  }

  // 分组键：同 gameId 必同组；跨平台完全同标题（去首尾空格小写）归于同一张跨平台卡片，内含独立平台记录
  const groupBuckets = new Map<string, EnrichedLibraryEntry[]>();
  const gameIdToGroupKey = new Map<string, string>();

  for (const item of matchingEntries) {
    const normalizedTitle = item.entry.title.trim().toLowerCase();
    const existingByGame = gameIdToGroupKey.get(item.entry.gameId);
    const groupKey = existingByGame ?? `title:${normalizedTitle}`;
    gameIdToGroupKey.set(item.entry.gameId, groupKey);

    const bucket = groupBuckets.get(groupKey) ?? [];
    bucket.push(item);
    groupBuckets.set(groupKey, bucket);
  }

  const groups: LibraryGameCardGroup[] = [];
  for (const [groupKey, records] of groupBuckets) {
    // 平台权威来源优先排在前
    const sortedRecords = [...records].sort((a, b) => {
      const aAuth = a.entry.preferredSource !== 'manual' ? 0 : 1;
      const bAuth = b.entry.preferredSource !== 'manual' ? 0 : 1;
      if (aAuth !== bAuth) return aAuth - bAuth;
      return (b.playtime.seconds ?? -1) - (a.playtime.seconds ?? -1);
    });

    const primary = sortedRecords[0];
    const coverUrl = sortedRecords.find((r) => Boolean(r.entry.coverUrl))?.entry.coverUrl ?? null;

    const platforms: GamePlatform[] = [];
    const ownershipStatuses: OwnershipStatus[] = [];
    let knownSecondsTotal = 0;
    let hasKnownPlaytime = false;
    let recent14dTotal = 0;
    let hasRecent14d = false;
    let latestSyncedAt: number | null = null;
    let hasOverlapPreserved = false;

    for (const r of sortedRecords) {
      if (!platforms.includes(r.entry.platformId)) {
        platforms.push(r.entry.platformId);
      }
      if (!ownershipStatuses.includes(r.entry.ownershipStatus)) {
        ownershipStatuses.push(r.entry.ownershipStatus);
      }
      if (r.entry.lastSyncedAt !== null) {
        latestSyncedAt =
          latestSyncedAt === null
            ? r.entry.lastSyncedAt
            : Math.max(latestSyncedAt, r.entry.lastSyncedAt);
      }
      if (r.suppressedByOverlap) {
        hasOverlapPreserved = true;
        continue;
      }
      if (r.playtime.seconds !== null) {
        hasKnownPlaytime = true;
        knownSecondsTotal += r.playtime.seconds;
      }
      if (r.playtime.recent14dSeconds !== null) {
        hasRecent14d = true;
        recent14dTotal += r.playtime.recent14dSeconds;
      }
    }

    const combinedPlaytimeKind: 'played' | 'zero' | 'unknown' = !hasKnownPlaytime
      ? 'unknown'
      : knownSecondsTotal === 0
      ? 'zero'
      : 'played';

    const combinedPlaytimeLabel =
      combinedPlaytimeKind === 'unknown'
        ? '未知'
        : combinedPlaytimeKind === 'zero'
        ? '0 小时'
        : formatPlaytimeHours(knownSecondsTotal);

    const hasExcludedOrNonGame = sortedRecords.some(
      (r) => !countsTowardPlaytime(r.entry, latestMap.get(r.entry.id))
    );
    const allExcludedOrNonGame = sortedRecords.every(
      (r) => !countsTowardPlaytime(r.entry, latestMap.get(r.entry.id))
    );

    groups.push({
      groupKey,
      title: primary.entry.title,
      coverUrl,
      platforms,
      ownershipStatuses,
      records: sortedRecords,
      combinedPlaytimeKind,
      combinedPlaytimeSeconds: hasKnownPlaytime ? knownSecondsTotal : null,
      combinedPlaytimeLabel,
      combinedRecent14dSeconds: hasRecent14d ? recent14dTotal : null,
      latestSyncedAt,
      hasExcludedOrNonGame,
      allExcludedOrNonGame,
      hasOverlapPreserved,
    });
  }

  // 排序：已游玩按时长降序 -> 明确 0 小时 -> 未知，同级按名称排序
  return groups.sort((a, b) => {
    const rank = (k: 'played' | 'zero' | 'unknown') => (k === 'played' ? 0 : k === 'zero' ? 1 : 2);
    const rDiff = rank(a.combinedPlaytimeKind) - rank(b.combinedPlaytimeKind);
    if (rDiff !== 0) return rDiff;
    const secDiff = (b.combinedPlaytimeSeconds ?? -1) - (a.combinedPlaytimeSeconds ?? -1);
    if (secDiff !== 0) return secDiff;
    return a.title.localeCompare(b.title, 'zh-CN');
  });
}
