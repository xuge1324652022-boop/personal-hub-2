/** 计算游玩时长、周期趋势和游戏统计摘要。 */

import type { PlaytimeSnapshot } from './platformAdapter';

export type GameCategory = 'game' | 'software' | 'unclassified';

export const GAME_CATEGORY_LABELS: Record<GameCategory, string> = {
  game: '游戏',
  software: '软件',
  unclassified: '未分类',
};

export interface GamingEntry {
  id: string;
  gameId: string;
  category: GameCategory;
  excluded: boolean;
  preferredSource: string;
}

export function inferPlaytimeIncrease(previous: PlaytimeSnapshot, current: PlaytimeSnapshot) {
  if (
    previous.entryId !== current.entryId || previous.source !== current.source ||
    previous.observedAt >= current.observedAt || previous.lifetimeSeconds > current.lifetimeSeconds
  ) return null;
  return {
    precision: 'inferred' as const,
    from: previous.observedAt,
    to: current.observedAt,
    seconds: current.lifetimeSeconds - previous.lifetimeSeconds,
  };
}

export interface GamingPlatformEntry extends GamingEntry {
  platformId: string;
}

export function countsTowardPlaytime(entry: GamingPlatformEntry, snapshot?: PlaytimeSnapshot): boolean {
  return !entry.excluded && (
    entry.category === 'game' ||
    (entry.platformId === 'steam' && (snapshot?.lifetimeSeconds ?? 0) > 0)
  );
}

export function buildLatestSnapshotMap(
  entries: readonly GamingEntry[],
  snapshots: readonly PlaytimeSnapshot[]
): Map<string, PlaytimeSnapshot> {
  const preferredSources = new Map(entries.map((entry) => [entry.id, entry.preferredSource]));
  const latest = new Map<string, PlaytimeSnapshot>();
  for (const snapshot of snapshots) {
    if (snapshot.source !== preferredSources.get(snapshot.entryId)) continue;
    const previous = latest.get(snapshot.entryId);
    if (!previous || previous.observedAt < snapshot.observedAt) {
      latest.set(snapshot.entryId, snapshot);
    }
  }
  return latest;
}

export interface PlatformAwareLifetimeSummary {
  lifetimeSeconds: number;
  gameCount: number;
  timedSteamAppCount: number;
  byGame: Map<string, number>;
  byEntry: Map<string, number>;
  byPlatform: Map<string, { lifetimeSeconds: number; gameIds: Set<string> }>;
  suppressedOverlapEntryIds: string[];
}

/**
 * 面向多平台与后续平台接入的防重叠累计统计：
 * 1. 游戏与有时长的 Steam 应用进入默认统计，每个条目仅取首选来源的最新快照。
 * 2. 防止同游戏同平台下「手动补录（user_reported）」与「平台累计（platform_reported）」直接相加：
 *    若同一 (gameId, platformId) 已存在权威平台累计快照，则压制可能重叠的手动补录条目，不重复计入总时长。
 */
export function summarizePlatformAwareLifetime(
  entries: readonly GamingPlatformEntry[],
  snapshots: readonly PlaytimeSnapshot[]
): PlatformAwareLifetimeSummary {
  return summarizeLatestPlaytime(entries, buildLatestSnapshotMap(entries, snapshots));
}

export function summarizeLatestPlaytime(
  entries: readonly GamingPlatformEntry[],
  latestByEntry: ReadonlyMap<string, PlaytimeSnapshot>
): PlatformAwareLifetimeSummary {
  const hasPlatformReportedKey = new Set<string>();
  for (const entry of entries) {
    if (entry.excluded || (entry.category !== 'game' && entry.platformId !== 'steam')) continue;
    const snapshot = latestByEntry.get(entry.id);
    if (snapshot?.precision === 'platform_reported' && snapshot.source !== 'manual') {
      hasPlatformReportedKey.add(entry.gameId + '::' + entry.platformId);
    }
  }

  let lifetimeSeconds = 0;
  const byGame = new Map<string, number>();
  const byEntry = new Map<string, number>();
  const byPlatform = new Map<string, { lifetimeSeconds: number; gameIds: Set<string> }>();
  const suppressedOverlapEntryIds: string[] = [];

  const countedGames = new Set<string>();
  const timedSteamApps = new Set<string>();

  for (const entry of entries) {
    const snap = latestByEntry.get(entry.id);
    if (!countsTowardPlaytime(entry, snap)) continue;
    if (entry.category === 'game') countedGames.add(entry.gameId);
    const key = `${entry.gameId}::${entry.platformId}`;
    const isManualOverlap =
      snap !== undefined &&
      (snap.source === 'manual' || snap.precision === 'user_reported') &&
      hasPlatformReportedKey.has(key);

    if (isManualOverlap) {
      suppressedOverlapEntryIds.push(entry.id);
      continue;
    }

    const seconds = snap?.lifetimeSeconds ?? 0;
    if (entry.category !== 'game') timedSteamApps.add(entry.gameId);
    byEntry.set(entry.id, seconds);
    lifetimeSeconds += seconds;
    byGame.set(entry.gameId, (byGame.get(entry.gameId) ?? 0) + seconds);

    const platformBucket = byPlatform.get(entry.platformId) ?? {
      lifetimeSeconds: 0,
      gameIds: new Set<string>(),
    };
    platformBucket.lifetimeSeconds += seconds;
    if (entry.category === 'game') platformBucket.gameIds.add(entry.gameId);
    byPlatform.set(entry.platformId, platformBucket);
  }

  return {
    lifetimeSeconds,
    gameCount: countedGames.size,
    timedSteamAppCount: timedSteamApps.size,
    byGame,
    byEntry,
    byPlatform,
    suppressedOverlapEntryIds,
  };
}

export function formatPlaytimeHours(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 小时';
  if (seconds < 3600) {
    const mins = Math.max(1, Math.round(seconds / 60));
    return `${mins} 分钟`;
  }
  const hours = seconds / 3600;
  const rounded = Math.round(hours * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)} 小时`;
}

export function formatPlaytimeExact(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 分钟';
  const totalMinutes = Math.floor(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours === 0) return `${Math.max(1, totalMinutes)} 分钟`;
  if (mins === 0) return `${hours} 小时`;
  return `${hours} 小时 ${mins} 分钟`;
}
