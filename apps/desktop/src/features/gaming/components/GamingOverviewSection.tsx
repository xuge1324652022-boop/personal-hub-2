/** 组织游戏生涯概览、游玩统计和可操作的游戏条目。 */

import React from 'react';
import {
  Calendar,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  Filter,
  Gamepad2,
  Info,
  Layers,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  formatPlaytimeExact,
  formatPlaytimeHours,
  countsTowardPlaytime,
  GAME_CATEGORY_LABELS,
  type PlatformAwareLifetimeSummary,
  type GameCategory,
} from '@/features/gaming/playtimeStats';
import {
  getLibrarySourceLabel,
  getOwnershipMeta,
  type PlatformCatalogMeta,
} from '@/features/gaming/platformCatalog';
import type {
  GamingEntryRecord,
  ManualPlaytimeLogRecord,
  PlaySessionRecord,
} from '@/features/gaming/gamingRepository';
import {
  resolveEntryPlaytimeDisplay,
  type LibraryGameCardGroup,
} from '@/features/gaming/libraryGrouping';
import type { PlaytimeSnapshot } from '@/features/gaming/platformAdapter';
import { formatUnixTimestampLocal } from './SteamConnectionPanel';
import { GameArtwork, resolveGameArtwork } from './GameArtwork';
import { PlatformIconBadge } from './PlatformIcon';
import { GameCategoryButton, GameEntryActions } from './GameEntryActions';
import { GamingHighlights } from './GamingHighlights';

function formatUnixTimeRange(startedAt: number, endedAt: number): string {
  const start = new Date(startedAt * 1000);
  const end = new Date(endedAt * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const startClock = `${pad(start.getHours())}:${pad(start.getMinutes())}`;
  const endClock = `${pad(end.getHours())}:${pad(end.getMinutes())}`;
  const sameDay =
    start.getFullYear() === end.getFullYear() &&
    start.getMonth() === end.getMonth() &&
    start.getDate() === end.getDate();
  return sameDay ? `${startClock} – ${endClock}` : `${startClock} – 次日 ${endClock}`;
}

interface GamingOverviewSectionProps {
  highlightGroups: LibraryGameCardGroup[];
  selectedPlatformMeta: PlatformCatalogMeta | null;
  scopedSummary: PlatformAwareLifetimeSummary;
  scopedRecent14dSeconds: number | null;
  excludedOrNonGameCount: number;
  manualLogs: ManualPlaytimeLogRecord[];
  sessions: PlaySessionRecord[];
  suppressedOverlapIds: string[];
  suppressedOverlapSet: Set<string>;
  visibleEntries: GamingEntryRecord[];
  platformScopedCount: number;
  showExcludedAndNonGames: boolean;
  setShowExcludedAndNonGames: (v: boolean) => void;
  latestSnapshotMap: ReadonlyMap<string, PlaytimeSnapshot>;
  logsByEntry: Map<string, ManualPlaytimeLogRecord[]>;
  expandedEntryId: string | null;
  setExpandedEntryId: React.Dispatch<React.SetStateAction<string | null>>;
  isSaving: boolean;
  onOpenLibrary: () => void;
  onOpenManualPlaytime: (entry?: GamingEntryRecord) => void;
  onUpdateClassification: (gameId: string, category: GameCategory, excluded: boolean) => void;
  onDeleteManualLog: (logId: string) => void;
}

/**
 * 游戏生涯 · 数据总览视图（高光卡片 + Apple Bento 4 栏统计 + 游戏条目列表与 GSAP 交错动效）
 */
export const GamingOverviewSection: React.FC<GamingOverviewSectionProps> = ({
  highlightGroups,
  selectedPlatformMeta,
  scopedSummary,
  scopedRecent14dSeconds,
  excludedOrNonGameCount,
  manualLogs,
  sessions,
  suppressedOverlapIds,
  suppressedOverlapSet,
  visibleEntries,
  platformScopedCount,
  showExcludedAndNonGames,
  setShowExcludedAndNonGames,
  latestSnapshotMap,
  logsByEntry,
  expandedEntryId,
  setExpandedEntryId,
  isSaving,
  onOpenLibrary,
  onOpenManualPlaytime,
  onUpdateClassification,
  onDeleteManualLog,
}) => {
  return (
    <div className="space-y-5">
      <GamingHighlights groups={highlightGroups} onOpenLibrary={onOpenLibrary} />

      <section className="apple-bento-card overflow-hidden">
        <div className="px-5 py-3.5 bg-surface-subtle/60 border-b border-border flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
            <Gamepad2 className="w-4 h-4 text-primary" strokeWidth={1.8} />
            <span>
              {selectedPlatformMeta
                ? `${selectedPlatformMeta.displayName} 数据总览`
                : '全平台时长总览'}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-px bg-border/60 lg:grid-cols-4 [&>div]:bg-card">
          <div className="p-5 space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Clock className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>累计时长</span>
            </div>
            <div
              data-testid="gaming-stat-lifetime"
              className="text-2xl font-bold tracking-tight text-foreground tabular-nums"
            >
              {formatPlaytimeHours(scopedSummary.lifetimeSeconds)}
            </div>
            <p className="text-[11px] text-muted-foreground tabular-nums">
              {scopedSummary.lifetimeSeconds > 0
                ? `精确合计：${formatPlaytimeExact(scopedSummary.lifetimeSeconds)}`
                : '暂无时长记录'}
            </p>
          </div>

          <div className="p-5 space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Calendar className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>近 14 天时长</span>
            </div>
            <div className="text-2xl font-bold tracking-tight text-foreground tabular-nums">
              {scopedRecent14dSeconds === null
                ? '暂无数据'
                : formatPlaytimeHours(scopedRecent14dSeconds)}
            </div>
          </div>

          <div className="p-5 space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Layers className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>已统计游戏数</span>
            </div>
            <div
              data-testid="gaming-stat-game-count"
              className="text-2xl font-bold tracking-tight text-foreground tabular-nums"
            >
              {`${scopedSummary.gameCount} 款`}
            </div>
            <p className="text-[11px] text-muted-foreground">
              {scopedSummary.timedSteamAppCount > 0
                ? `另有 ${scopedSummary.timedSteamAppCount} 项 Steam 应用计入时长`
                : '游戏数按分类统计'}
            </p>
          </div>

          <div className="p-5 space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Calendar className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>本机补录与时段会话</span>
            </div>
            <div
              data-testid="gaming-stat-record-count"
              className="text-2xl font-bold tracking-tight text-foreground tabular-nums"
            >
              {`${manualLogs.length} 条记录`}
            </div>
            <p className="text-[11px] text-muted-foreground tabular-nums">
              {`其中含明确起止时间的会话 ${sessions.length} 条（首次同步与无时段记录不编造当天会话）`}
            </p>
          </div>
        </div>

        {suppressedOverlapIds.length > 0 && (
          <div
            data-testid="gaming-overlap-notice"
            className="px-5 py-2.5 bg-amber-50/70 dark:bg-amber-500/10 border-t border-amber-200 dark:border-amber-500/20 text-[11px] text-amber-800 dark:text-amber-300 flex items-center gap-2"
          >
            <Info className="w-3.5 h-3.5 shrink-0" />
            <span>
              已保留 {suppressedOverlapIds.length} 条同游戏手动补录来源，并自动避免与平台权威累计重复相加。
            </span>
          </div>
        )}
      </section>

      {/* 游戏数据列表 */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
            <Filter className="w-3.5 h-3.5 text-muted-foreground" strokeWidth={1.75} />
            <span>游戏与应用</span>
            <span className="text-muted-foreground font-normal tabular-nums">
              （显示 {visibleEntries.length} 项）
            </span>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
            <input
              type="checkbox"
              data-testid="gaming-show-excluded-toggle"
              checked={showExcludedAndNonGames}
              onChange={(e) => setShowExcludedAndNonGames(e.target.checked)}
              className="rounded border-border text-primary focus:ring-primary"
            />
            <span>
              显示未纳入统计的条目
              {excludedOrNonGameCount > 0 ? `（${excludedOrNonGameCount}）` : ''}
            </span>
          </label>
        </div>

        {visibleEntries.length === 0 ? (
          <div
            data-testid="gaming-empty-state"
            className="apple-bento-card p-10 border-dashed text-center space-y-3"
          >
            <div className="w-11 h-11 rounded-2xl bg-surface-subtle border border-border flex items-center justify-center mx-auto text-muted-foreground">
              <Gamepad2 className="w-5 h-5" strokeWidth={1.75} />
            </div>
            <div className="space-y-1 max-w-md mx-auto">
              <h3 className="text-sm font-semibold text-foreground">
                {platformScopedCount > 0 && excludedOrNonGameCount > 0
                  ? '当前筛选下没有纳入统计的条目'
                  : selectedPlatformMeta
                  ? `${selectedPlatformMeta.displayName} 暂无记录`
                  : '还没有游戏游玩记录'}
              </h3>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {platformScopedCount > 0 && excludedOrNonGameCount > 0
                  ? `当前共有 ${excludedOrNonGameCount} 项未纳入统计的条目。可勾选上方选项查看。`
                  : '此处不展示演示数据。可在 Steam 标签页连接官方同步，或点击「手动补录」录入你的游戏记录。'}
              </p>
            </div>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                data-testid="gaming-empty-add-btn"
                onClick={() => onOpenManualPlaytime(undefined)}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition apple-pressable"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>手动补录一条</span>
              </button>
              {platformScopedCount > 0 && excludedOrNonGameCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowExcludedAndNonGames(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-border bg-card text-xs text-foreground hover:bg-surface-subtle transition apple-pressable"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>查看已排除条目</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-2.5" data-testid="gaming-entry-list">
            {visibleEntries.map((entry) => {
              const ownershipMeta = getOwnershipMeta(entry.ownershipStatus);
              const playtime = resolveEntryPlaytimeDisplay(
                entry,
                latestSnapshotMap.get(entry.id)
              );
              const isExcludedFromDefault = !countsTowardPlaytime(entry, latestSnapshotMap.get(entry.id));
              const entryLogs = logsByEntry.get(entry.id) ?? [];
              const isExpanded = expandedEntryId === entry.id;
              const isOverlapSuppressed = suppressedOverlapSet.has(entry.id);

              return (
                <div
                  key={entry.id}
                  data-testid={`gaming-entry-card-${entry.id}`}
                  className={`apple-bento-card overflow-hidden transition ${
                    isExcludedFromDefault ? 'opacity-80 bg-surface-subtle/40' : ''
                  }`}
                >
                  <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3.5">
                      <GameArtwork
                        url={resolveGameArtwork(entry)}
                        className="h-12 w-[104px] rounded-lg shadow-sm"
                      />
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <PlatformIconBadge platform={entry.platformId} />
                          <h3
                            title={entry.title}
                            className="max-w-full break-words text-sm font-semibold text-foreground"
                          >
                            {entry.title}
                          </h3>
                          <span
                            className={`px-2 py-0.5 rounded-full border text-[10px] font-medium ${ownershipMeta.badgeClass}`}
                          >
                            {ownershipMeta.label}
                          </span>
                          {entry.category !== 'game' && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 text-[10px] font-medium">
                              {GAME_CATEGORY_LABELS[entry.category]}
                              {!entry.excluded && !isOverlapSuppressed && (isExcludedFromDefault ? ' · 未计入时长' : ' · 已计入时长')}
                            </span>
                          )}
                          {entry.excluded && (
                            <span className="px-2 py-0.5 rounded-full bg-surface-subtle text-muted-foreground border border-border text-[10px] font-medium">
                              已排除
                            </span>
                          )}
                          {isOverlapSuppressed && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 text-[10px] font-medium">
                              补录来源已保留 · 防重叠未重复相加
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                          <span>来源：{getLibrarySourceLabel(entry.librarySource)}</span>
                          {entry.lastSyncedAt && (
                            <span className="tabular-nums">
                              最近同步：{formatUnixTimestampLocal(entry.lastSyncedAt)}
                            </span>
                          )}
                          {playtime.recent14dSeconds !== null && playtime.recent14dSeconds > 0 && (
                            <span className="text-primary font-medium tabular-nums">
                              近 14 天：{formatPlaytimeHours(playtime.recent14dSeconds)}
                            </span>
                          )}
                          {entry.latestManualPlayedDate && (
                            <span className="tabular-nums">
                              最近游玩日期：{entry.latestManualPlayedDate}
                            </span>
                          )}
                          {entry.manualLogCount > 0 && (
                            <span className="tabular-nums">
                              {entry.manualLogCount} 条补录
                              {entry.sessionCount > 0
                                ? `（含 ${entry.sessionCount} 条时段会话）`
                                : '（未填具体时段）'}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
                      <div className="text-left sm:text-right">
                        <div
                          className={`text-lg font-bold tracking-tight tabular-nums ${
                            playtime.kind === 'unknown' ? 'text-muted-foreground' : 'text-foreground'
                          }`}
                        >
                          {playtime.label}
                        </div>
                        <div className="text-[11px] text-muted-foreground tabular-nums">
                          {playtime.exactLabel}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <GameEntryActions
                          entry={entry}
                          isSaving={isSaving}
                          onBackfill={onOpenManualPlaytime}
                          onUpdateClassification={onUpdateClassification}
                          variant="overview"
                        />
                        <button
                          type="button"
                          data-testid={`gaming-expand-entry-${entry.id}`}
                          onClick={() =>
                            setExpandedEntryId((prev) => (prev === entry.id ? null : entry.id))
                          }
                          className="h-7 w-7 rounded-full border border-border bg-card text-muted-foreground hover:text-foreground hover:bg-surface-subtle inline-flex items-center justify-center transition apple-pressable"
                          aria-label={isExpanded ? '收起明细' : '展开明细'}
                        >
                          {isExpanded ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="px-4 py-3 border-t border-border bg-surface-subtle/50 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          <span className="text-muted-foreground">条目分类：</span>
                          {(['game', 'software', 'unclassified'] as GameCategory[]).map((cat) => (
                            <GameCategoryButton
                              key={cat}
                              entry={entry}
                              category={cat}
                              testId={`gaming-set-category-${entry.gameId}-${cat}`}
                              isSaving={isSaving}
                              onUpdateClassification={onUpdateClassification}
                              className={`px-2.5 py-0.5 rounded-full border text-[11px] transition ${
                                entry.category === cat
                                  ? 'bg-primary text-primary-foreground border-primary font-medium'
                                  : 'bg-card text-muted-foreground border-border hover:text-foreground'
                              }`}
                            >
                              {GAME_CATEGORY_LABELS[cat]}
                            </GameCategoryButton>
                          ))}
                        </div>
                        <span className="text-[11px] text-muted-foreground">
                          游戏计入游戏数。有时长的 Steam 应用也计入总时长。
                        </span>
                      </div>

                      {entryLogs.length > 0 ? (
                        <div className="space-y-1.5">
                          {entryLogs.map((log) => (
                            <div
                              key={log.id}
                              className="px-3 py-2 rounded-xl border border-border bg-card flex flex-wrap items-center justify-between gap-2 text-xs"
                            >
                              <div className="flex flex-wrap items-center gap-2 min-w-0">
                                <span className="font-mono text-[11px] text-foreground tabular-nums">
                                  {log.playedDate}
                                </span>
                                {log.hasExplicitTimeRange && log.startedAt && log.endedAt ? (
                                  <span className="px-2 py-0.5 rounded-full bg-primary/10 text-primary text-[10px] font-medium tabular-nums">
                                    时段会话 · {formatUnixTimeRange(log.startedAt, log.endedAt)}
                                  </span>
                                ) : (
                                  <span className="px-2 py-0.5 rounded-full bg-surface-subtle text-muted-foreground border border-border text-[10px]">
                                    补录记录（未填起止时间）
                                  </span>
                                )}
                                {log.note && (
                                  <span className="text-muted-foreground truncate max-w-xs">
                                    · {log.note}
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-2 shrink-0">
                                <span className="font-medium text-foreground tabular-nums">
                                  {formatPlaytimeExact(log.durationSeconds)}
                                </span>
                                <button
                                  type="button"
                                  data-testid={`gaming-delete-log-${log.id}`}
                                  disabled={isSaving}
                                  onClick={() => onDeleteManualLog(log.id)}
                                  className="p-1 rounded-full text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition disabled:opacity-50"
                                  title="删除该条补录记录"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[11px] text-muted-foreground">
                          此条目由平台官方库同步或仅入库保存，暂无手动补录明细。
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
