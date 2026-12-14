/** 将游戏时长和活跃统计转成页面摘要。 */

import { ArrowUpRight } from 'lucide-react';
import type { LibraryGameCardGroup } from '../libraryGrouping';
import { formatPlaytimeHours } from '../playtimeStats';
import { GameArtwork, resolveGameArtwork } from './GameArtwork';
import { formatUnixTimestampLocal } from './SteamConnectionPanel';

function getCover(group: LibraryGameCardGroup) {
  return group.coverUrl ?? group.records.map(({ entry }) => resolveGameArtwork(entry)).find(Boolean) ?? null;
}

export function GamingHighlights({
  groups,
  onOpenLibrary,
}: {
  groups: readonly LibraryGameCardGroup[];
  onOpenLibrary: () => void;
}) {
  const played = groups.filter((group) => group.combinedPlaytimeKind === 'played');
  const leader = played[0];
  const recent = groups.flatMap((group) =>
    group.records.flatMap(({ entry, playtime }) => {
      const dates = [
        playtime.lastPlayedAt && playtime.lastPlayedAt > 0
          ? formatUnixTimestampLocal(playtime.lastPlayedAt)
          : null,
        entry.latestManualPlayedDate,
      ];
      return dates.flatMap((date) => date ? [{ group, date }] : []);
    })
  ).sort((a, b) => b.date.localeCompare(a.date))[0];
  const featured = recent?.group ?? leader ?? groups[0];
  if (!featured) return null;

  return (
    <section className="grid gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]" aria-label="游戏生涯精选">
      <div className="relative isolate flex min-h-52 min-w-0 items-end overflow-hidden rounded-2xl bg-[#101a2a] text-[#f3f6ff]">
        <GameArtwork url={getCover(featured)} className="!absolute inset-0 -z-20 h-full w-full" priority />
        <div aria-hidden="true" className="absolute inset-0 -z-10 bg-gradient-to-t from-[#101a2a] via-[#101a2a]/70 to-[#101a2a]/5" />
        <div className="w-full min-w-0 p-5 sm:p-6">
          <div className="text-xs font-medium text-[#ffc78c]">
            {recent ? '最近游玩' : leader ? '游玩最多' : '游戏库'}
          </div>
          <h3 className="mt-1 break-words text-2xl font-semibold tracking-tight sm:text-3xl">{featured.title}</h3>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#d0def2]">
              {recent && <span>{recent.date}</span>}
              <span className="tabular-nums">累计 {featured.combinedPlaytimeLabel}</span>
            </div>
            <button type="button" onClick={onOpenLibrary} className="inline-flex items-center gap-1.5 rounded-md bg-white/10 px-3 py-2 text-xs font-medium hover:bg-white/20 focus-visible:outline focus-visible:outline-white">
              打开游戏库 <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {leader && (
        <div className="min-w-0 rounded-2xl border border-border bg-card px-4 py-3.5">
          <h3 className="text-sm font-semibold">游玩时长排行</h3>
          <ol className="mt-3 grid gap-2.5">
            {played.slice(0, 3).map((group, index) => (
              <li key={group.groupKey} className="flex min-w-0 items-center gap-2.5">
                <span className="w-3 shrink-0 text-xs font-semibold tabular-nums text-muted-foreground">{index + 1}</span>
                <GameArtwork url={getCover(group)} className="h-9 w-[70px] rounded" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2 text-xs">
                    <span className="min-w-0 truncate font-medium" title={group.title}>{group.title}</span>
                    <span className="shrink-0 font-semibold tabular-nums">{formatPlaytimeHours(group.combinedPlaytimeSeconds ?? 0)}</span>
                  </div>
                  <div aria-hidden="true" className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-subtle">
                    <div className="h-full bg-[#e78a45]" style={{ width: `${(group.combinedPlaytimeSeconds ?? 0) / (leader.combinedPlaytimeSeconds ?? 1) * 100}%` }} />
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
