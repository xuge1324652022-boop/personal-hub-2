/** 显示游戏库分组、筛选和条目操作。 */

import React, { useState } from 'react';
import {
  Activity,
  Check,
  ChevronDown,
  ChevronUp,
  FileCode,
  Folder,
  Gamepad2,
  HardDrive,
  Info,
  LayoutGrid,
  List,
  Plus,
  Search,
  Upload,
} from 'lucide-react';
import type { GamingEntryRecord } from '../gamingRepository';
import {
  getLibrarySourceLabel,
  getOwnershipMeta,
  OWNERSHIP_STATUS_LIST,
  type OwnershipStatus,
} from '../platformCatalog';
import { GAME_CATEGORY_LABELS, formatPlaytimeExact, formatPlaytimeHours, type GameCategory } from '../playtimeStats';
import type {
  LibraryGameCardGroup,
  LibraryPlayStateFilter,
  OwnershipBreakdown,
} from '../libraryGrouping';
import { formatUnixTimestampLocal } from './SteamConnectionPanel';
import { GameArtwork, resolveGameArtwork } from './GameArtwork';
import { PlatformIconBadge } from './PlatformIcon';
import { GameEntryActions } from './GameEntryActions';

interface GameLibraryViewProps {
  groups: readonly LibraryGameCardGroup[];
  ownershipBreakdown: OwnershipBreakdown;
  excludedOrNonGameCount: number;
  searchQuery: string;
  ownershipFilter: OwnershipStatus | 'all';
  playStateFilter: LibraryPlayStateFilter;
  showExcludedAndNonGames: boolean;
  isSaving: boolean;
  onSearchChange: (q: string) => void;
  onOwnershipFilterChange: (f: OwnershipStatus | 'all') => void;
  onPlayStateFilterChange: (f: LibraryPlayStateFilter) => void;
  onShowExcludedChange: (show: boolean) => void;
  onOpenAddLibraryModal: () => void;
  onOpenImportModal?: () => void;
  onOpenScanModal?: () => void;
  onOpenBackfillForEntry: (entry: GamingEntryRecord) => void;
  onUpdateClassification: (gameId: string, category: GameCategory, excluded: boolean) => void;
  onSetProcessTrackingConfig?: (
    entryId: string,
    enabled: boolean,
    processName: string,
    executablePath?: string | null
  ) => Promise<{ ok: boolean; error?: string }>;
}

export const GameLibraryView: React.FC<GameLibraryViewProps> = ({
  groups,
  ownershipBreakdown,
  excludedOrNonGameCount,
  searchQuery,
  ownershipFilter,
  playStateFilter,
  showExcludedAndNonGames,
  isSaving,
  onSearchChange,
  onOwnershipFilterChange,
  onPlayStateFilterChange,
  onShowExcludedChange,
  onOpenAddLibraryModal,
  onOpenImportModal,
  onOpenScanModal,
  onOpenBackfillForEntry,
  onUpdateClassification,
  onSetProcessTrackingConfig,
}) => {
  const [expandedGroupKey, setExpandedGroupKey] = useState<string | null>(null);
  const [layout, setLayout] = useState<'grid' | 'list'>('grid');
  const [trackingEditingEntryId, setTrackingEditingEntryId] = useState<string | null>(null);
  const [trackingEnabledInput, setTrackingEnabledInput] = useState<boolean>(false);
  const [trackingProcessNameInput, setTrackingProcessNameInput] = useState<string>('');
  const [trackingExecutablePathInput, setTrackingExecutablePathInput] = useState<string>('');
  const [isSavingTracking, setIsSavingTracking] = useState<boolean>(false);

  const handleOpenTrackingConfig = (entry: GamingEntryRecord) => {
    setTrackingEditingEntryId(entry.id);
    setTrackingEnabledInput(entry.trackerEnabled ?? false);
    const defaultProcess =
      entry.trackerProcessName ||
      (entry.executablePath
        ? entry.executablePath.replace(/^.*[\\/]/, '')
        : `${entry.title.replace(/\s+/g, '')}.exe`);
    setTrackingProcessNameInput(defaultProcess);
    setTrackingExecutablePathInput(entry.executablePath || '');
  };

  const handleSaveTrackingConfig = async (entry: GamingEntryRecord) => {
    if (!onSetProcessTrackingConfig) return;
    setIsSavingTracking(true);
    try {
      const finalExePath = trackingExecutablePathInput.trim() || entry.executablePath || null;
      await onSetProcessTrackingConfig(
        entry.id,
        trackingEnabledInput,
        trackingProcessNameInput.trim(),
        finalExePath
      );
      setTrackingEditingEntryId(null);
    } finally {
      setIsSavingTracking(false);
    }
  };

  return (
    <section data-testid="gaming-library-view" className="space-y-4">
      {/* 拥有状态独立统计条（严格不把订阅/本机已安装/仅有游玩记录混算为已拥有） */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {OWNERSHIP_STATUS_LIST.map((item) => {
          const count = ownershipBreakdown[item.id];
          const active = ownershipFilter === item.id;
          return (
            <button
              key={item.id}
              type="button"
              data-testid={`gaming-ownership-count-${item.id}`}
              onClick={() => onOwnershipFilterChange(active ? 'all' : item.id)}
              title={item.description}
              className={`p-3 rounded-xl border text-left transition ${
                active
                  ? 'border-primary bg-primary/5'
                  : 'border-border bg-card hover:bg-surface-subtle/60'
              }`}
            >
              <div className="text-[11px] text-muted-foreground">{item.label}</div>
              <div className="text-lg font-bold text-foreground tabular-nums mt-0.5">
                {count}
              </div>
            </button>
          );
        })}
      </div>

      {/* 搜索与筛选工具栏 */}
      <div className="p-3 rounded-xl border border-border bg-card flex flex-col lg:flex-row lg:items-center gap-2.5">
        <div className="relative flex-1 min-w-0">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            data-testid="gaming-library-search-input"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="按游戏名搜索跨平台游戏库…"
            className="w-full h-8 pl-8 pr-3 rounded-lg bg-surface-subtle border border-border text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:bg-background focus:border-primary"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            data-testid="gaming-library-ownership-filter"
            aria-label="按拥有状态筛选"
            value={ownershipFilter}
            onChange={(e) => onOwnershipFilterChange(e.target.value as OwnershipStatus | 'all')}
            className="h-8 px-2.5 rounded-lg border border-border bg-background text-xs text-foreground"
          >
            <option value="all">全部拥有状态</option>
            {OWNERSHIP_STATUS_LIST.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>

          <select
            data-testid="gaming-library-play-filter"
            aria-label="按游玩状态筛选"
            value={playStateFilter}
            onChange={(e) => onPlayStateFilterChange(e.target.value as LibraryPlayStateFilter)}
            className="h-8 px-2.5 rounded-lg border border-border bg-background text-xs text-foreground"
          >
            <option value="all">全部游玩状态</option>
            <option value="played">已游玩（&gt; 0 小时）</option>
            <option value="never_played">从未游玩（明确 0 小时）</option>
            <option value="unknown">时长未知</option>
          </select>

          <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none px-1">
            <input
              type="checkbox"
              data-testid="gaming-library-show-excluded-toggle"
              checked={showExcludedAndNonGames}
              onChange={(e) => onShowExcludedChange(e.target.checked)}
              className="rounded border-border text-primary"
            />
            <span>
              显示未纳入统计的条目{excludedOrNonGameCount > 0 ? `（${excludedOrNonGameCount}）` : ''}
            </span>
          </label>
        </div>
      </div>

      {/* 空状态 */}
      {groups.length === 0 ? (
        <div
          data-testid="gaming-library-empty-state"
          className="p-10 rounded-xl border border-dashed border-border bg-card text-center space-y-3"
        >
          <div className="w-11 h-11 rounded-2xl bg-surface-subtle border border-border flex items-center justify-center mx-auto text-muted-foreground">
            <Gamepad2 className="w-5 h-5" strokeWidth={1.75} />
          </div>
          <div className="space-y-1 max-w-md mx-auto">
            <h3 className="text-sm font-semibold text-foreground">当前筛选条件下暂无游戏库条目</h3>
            <p className="text-xs text-muted-foreground leading-relaxed">
              此处绝不放演示数据。可通过通用 CSV / JSON 批量导入跨平台游戏库，在 Steam 标签页连接官方同步，或手动添加游戏。
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {onOpenScanModal && (
              <button
                type="button"
                data-testid="gaming-library-empty-scan-btn"
                onClick={onOpenScanModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-border bg-card text-foreground text-xs font-medium hover:bg-surface-subtle transition"
              >
                <HardDrive className="w-3.5 h-3.5" />
                <span>扫描本机已安装</span>
              </button>
            )}
            {onOpenImportModal && (
              <button
                type="button"
                data-testid="gaming-library-empty-import-btn"
                onClick={onOpenImportModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-border bg-card text-foreground text-xs font-medium hover:bg-surface-subtle transition"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>批量导入 CSV / JSON</span>
              </button>
            )}
            <button
              type="button"
              data-testid="gaming-library-empty-add-btn"
              onClick={onOpenAddLibraryModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>手动添加到游戏库</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex justify-end">
            <div role="group" aria-label="游戏库布局" className="inline-flex rounded-lg border border-border bg-card p-0.5">
              {([{ mode: 'grid', label: '封面', Icon: LayoutGrid }, { mode: 'list', label: '列表', Icon: List }] as const).map(({ mode, label, Icon }) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={layout === mode}
                  onClick={() => setLayout(mode)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs focus-visible:outline focus-visible:outline-primary ${layout === mode ? 'bg-surface-subtle font-semibold text-foreground' : 'text-muted-foreground'}`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className={layout === 'grid' ? 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,230px),1fr))] items-start gap-4' : 'space-y-2.5'} data-testid="gaming-library-list">
          {groups.map((group) => {
            const isExpanded = expandedGroupKey === group.groupKey;
            const primaryRecord = group.records[0];
            const isMultiRecord = group.records.length > 1;
            const artwork = group.coverUrl ?? group.records.map(({ entry }) => resolveGameArtwork(entry)).find(Boolean) ?? null;

            return (
              <div
                key={group.groupKey}
                data-testid={`gaming-library-card-${group.groupKey}`}
                className={`min-w-0 rounded-xl border bg-card transition overflow-hidden ${layout === 'grid' && isExpanded ? 'col-span-full' : ''} ${
                  group.allExcludedOrNonGame
                    ? 'border-border/70 bg-surface-subtle/40 opacity-85'
                    : 'border-border hover:border-foreground/20'
                }`}
              >
                {layout === 'grid' && !isExpanded && (
                  <GameArtwork url={artwork} className="aspect-[460/215] w-full" />
                )}
                <div className={`flex justify-between gap-3 p-3.5 ${layout === 'grid' && !isExpanded ? 'flex-col' : 'flex-col sm:flex-row sm:items-center'}`}>
                  <div className="flex items-start gap-3 min-w-0">
                    {(layout === 'list' || isExpanded) && (
                      <GameArtwork url={artwork} className="h-11 w-24 rounded-md" />
                    )}

                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h3 title={group.title} className="max-w-full break-words text-sm font-semibold text-foreground">
                          {group.title}
                        </h3>
                        {group.platforms.map((pid) => <PlatformIconBadge key={pid} platform={pid} />)}
                        {group.ownershipStatuses.map((os) => {
                          const om = getOwnershipMeta(os);
                          return (
                            <span
                              key={os}
                              className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${om.badgeClass}`}
                            >
                              {om.label}
                            </span>
                          );
                        })}
                        {isMultiRecord && (
                          <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary text-[10px] font-medium">
                            {group.records.length} 条平台/来源记录
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                        <span>库来源：{getLibrarySourceLabel(primaryRecord.entry.librarySource)}</span>
                        {group.latestSyncedAt !== null && (
                          <span className="tabular-nums">
                            最近同步：{formatUnixTimestampLocal(group.latestSyncedAt)}
                          </span>
                        )}
                        {group.combinedRecent14dSeconds !== null &&
                          group.combinedRecent14dSeconds > 0 && (
                            <span className="text-primary font-medium tabular-nums">
                              近 14 天：{formatPlaytimeHours(group.combinedRecent14dSeconds)}
                            </span>
                          )}
                        {group.hasOverlapPreserved && (
                          <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
                            <Info className="w-3 h-3" />
                            <span>已保留补录与平台双来源（防重叠未相加）</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className={`flex items-center justify-between gap-3 ${layout === 'grid' && !isExpanded ? 'border-t border-border pt-2.5' : 'shrink-0 sm:justify-end'}`}>
                    <div className={layout === 'grid' && !isExpanded ? 'text-left' : 'text-left sm:text-right'}>
                      <div
                        data-testid={`gaming-library-playtime-${group.groupKey}`}
                        className={`text-base font-bold tabular-nums ${
                          group.combinedPlaytimeKind === 'unknown'
                            ? 'text-muted-foreground'
                            : 'text-foreground'
                        }`}
                      >
                        {group.combinedPlaytimeLabel}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {group.combinedPlaytimeKind === 'unknown'
                          ? '时长未获取到'
                          : group.combinedPlaytimeKind === 'zero'
                          ? '从未游玩'
                          : formatPlaytimeExact(group.combinedPlaytimeSeconds ?? 0)}
                      </div>
                    </div>

                    <button
                      type="button"
                      data-testid={`gaming-library-expand-${group.groupKey}`}
                      aria-expanded={isExpanded}
                      onClick={() =>
                        setExpandedGroupKey((prev) =>
                          prev === group.groupKey ? null : group.groupKey
                        )
                      }
                      className="h-7 px-2.5 rounded-lg border border-border bg-card text-xs text-muted-foreground hover:text-foreground hover:bg-surface-subtle inline-flex items-center gap-1 transition"
                    >
                      <span>{isMultiRecord ? '各平台明细' : '详情'}</span>
                      {isExpanded ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                {/* 展开：逐条展示每个平台/来源的独立记录 */}
                {isExpanded && (
                  <div
                    data-testid={`gaming-library-details-${group.groupKey}`}
                    className="px-4 py-3 border-t border-border bg-surface-subtle/50 space-y-2"
                  >
                    <div className="text-[11px] font-medium text-muted-foreground">
                      各平台 / 来源独立记录（跨平台归并展示，底层独立存储）：
                    </div>
                    {group.records.map(({ entry, playtime, suppressedByOverlap }) => {
                      const om = getOwnershipMeta(entry.ownershipStatus);
                      return (
                        <div
                          key={entry.id}
                          data-testid={`gaming-library-subrecord-${entry.id}`}
                          className="p-3 rounded-lg border border-border bg-card flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                        >
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <PlatformIconBadge platform={entry.platformId} />
                              <span
                                className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${om.badgeClass}`}
                              >
                                {om.label}
                              </span>
                              <span className="text-[11px] text-muted-foreground">
                                来源：{getLibrarySourceLabel(entry.librarySource)}
                              </span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-subtle border border-border text-muted-foreground">
                                {GAME_CATEGORY_LABELS[entry.category]}
                              </span>
                              {entry.excluded && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 border border-amber-500/20">
                                  已排除统计
                                </span>
                              )}
                              {suppressedByOverlap && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 border border-amber-500/20">
                                  同平台已有权威累计，本条补录保留不重复相加
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
                              <span>时长：{playtime.label}（{playtime.exactLabel}）</span>
                              {playtime.recent14dSeconds !== null && (
                                <span>
                                  近 14 天：{formatPlaytimeHours(playtime.recent14dSeconds)}
                                </span>
                              )}
                              {entry.lastSyncedAt && (
                                <span>同步于：{formatUnixTimestampLocal(entry.lastSyncedAt)}</span>
                              )}
                            </div>

                            {/* 路径与进程追踪详情 */}
                            {(entry.installDir || entry.executablePath || entry.trackerEnabled) && (
                              <div className="pt-1.5 space-y-1 text-[11px] text-muted-foreground border-t border-border/40 mt-1">
                                {entry.installDir && (
                                  <div className="flex items-center gap-1.5 truncate">
                                    <Folder className="w-3 h-3 shrink-0 text-muted-foreground/70" />
                                    <span className="text-muted-foreground/80">安装路径：</span>
                                    <span className="truncate select-all">{entry.installDir}</span>
                                  </div>
                                )}
                                {entry.executablePath && (
                                  <div className="flex items-center gap-1.5 truncate font-mono text-[10px]">
                                    <FileCode className="w-3 h-3 shrink-0 text-muted-foreground/70" />
                                    <span className="text-muted-foreground/80 font-sans text-[11px]">可执行文件：</span>
                                    <span className="truncate select-all">{entry.executablePath}</span>
                                  </div>
                                )}
                                {entry.trackerEnabled && (
                                  <div className="inline-flex items-center gap-1 text-[10px] text-emerald-700 dark:text-emerald-300 font-medium bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 px-2 py-0.5 rounded">
                                    <Activity className="w-3 h-3" />
                                    <span>进程追踪已开启（{entry.trackerProcessName || '活跃'}，仅计运行时长）</span>
                                  </div>
                                )}
                              </div>
                            )}

                            {/* 内联进程追踪配置面板 */}
                            {trackingEditingEntryId === entry.id && (
                              <div
                                data-testid={`gaming-tracker-panel-${entry.id}`}
                                className="mt-2.5 p-3 rounded-lg border border-border bg-surface-subtle/80 space-y-2 text-xs"
                              >
                                <div className="flex items-center justify-between">
                                  <div className="flex items-center gap-1.5 font-medium text-foreground">
                                    <Activity className="w-3.5 h-3.5 text-primary" />
                                    <span>Windows 进程运行时长追踪设置</span>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => setTrackingEditingEntryId(null)}
                                    className="text-muted-foreground hover:text-foreground text-[11px]"
                                  >
                                    取消
                                  </button>
                                </div>

                                <div className="p-2 rounded bg-amber-500/10 border border-amber-500/20 text-[11px] text-amber-800 dark:text-amber-200">
                                  <strong>统计口径：</strong>仅在监测到指定进程运行时记录本地会话（precision: process_runtime），独立统计，<strong>绝不与平台官方或导入累计时长相加</strong>。默认关闭。
                                </div>

                                <div className="space-y-2 pt-1">
                                  <label className="flex items-center gap-2 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      data-testid={`gaming-tracker-enable-checkbox-${entry.id}`}
                                      checked={trackingEnabledInput}
                                      onChange={(e) => setTrackingEnabledInput(e.target.checked)}
                                      className="rounded border-border text-primary focus:ring-primary h-3.5 w-3.5"
                                    />
                                    <span className="font-medium text-foreground">开启此游戏的本地进程追踪</span>
                                  </label>

                                  {trackingEnabledInput && (
                                    <>
                                      <div className="space-y-1">
                                        <label className="text-[11px] text-muted-foreground block">
                                          目标可执行文件完整路径（严格匹配完整路径，杜绝同名误计；留空仅用下述文件名）：
                                        </label>
                                        <input
                                          type="text"
                                          data-testid={`gaming-tracker-path-input-${entry.id}`}
                                          value={trackingExecutablePathInput}
                                          onChange={(e) => {
                                            setTrackingExecutablePathInput(e.target.value);
                                            const v = e.target.value.trim();
                                            if (v) {
                                              const fname = v.replace(/^.*[\\/]/, '');
                                              if (fname) setTrackingProcessNameInput(fname);
                                            }
                                          }}
                                          placeholder="例如：C:\Games\Cyberpunk 2077\bin\x64\Cyberpunk2077.exe"
                                          className="w-full h-7 px-2.5 rounded border border-border bg-card text-xs text-foreground font-mono"
                                        />
                                      </div>

                                      <div className="space-y-1">
                                        <label className="text-[11px] text-muted-foreground block">
                                          目标进程名（如 <code className="font-mono text-[10px]">game.exe</code>）：
                                        </label>
                                        <input
                                          type="text"
                                          data-testid={`gaming-tracker-process-input-${entry.id}`}
                                          value={trackingProcessNameInput}
                                          onChange={(e) => setTrackingProcessNameInput(e.target.value)}
                                          placeholder="例如：Cyberpunk2077.exe"
                                          className="w-full h-7 px-2.5 rounded border border-border bg-card text-xs text-foreground font-mono"
                                        />
                                      </div>
                                    </>
                                  )}

                                  <div className="flex justify-end gap-2 pt-1">
                                    <button
                                      type="button"
                                      data-testid={`gaming-tracker-save-btn-${entry.id}`}
                                      disabled={isSavingTracking || (trackingEnabledInput && !trackingProcessNameInput.trim())}
                                      onClick={() => void handleSaveTrackingConfig(entry)}
                                      className="h-6 px-3 rounded bg-primary text-primary-foreground text-[11px] font-medium hover:bg-primary/90 transition disabled:opacity-50 inline-flex items-center gap-1"
                                    >
                                      <Check className="w-3 h-3" />
                                      <span>保存追踪配置</span>
                                    </button>
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            {onSetProcessTrackingConfig && (
                              <button
                                type="button"
                                disabled={isSaving}
                                data-testid={`gaming-config-tracker-${entry.id}`}
                                onClick={() => handleOpenTrackingConfig(entry)}
                                className="h-7 px-2 rounded-md border border-border bg-card text-[11px] hover:bg-surface-subtle transition inline-flex items-center gap-1"
                              >
                                <Activity className="w-3 h-3" />
                                <span>{entry.trackerEnabled ? '修改进程追踪' : '配置进程追踪'}</span>
                              </button>
                            )}
                            <GameEntryActions
                              entry={entry}
                              isSaving={isSaving}
                              onBackfill={onOpenBackfillForEntry}
                              onUpdateClassification={onUpdateClassification}
                              variant="library"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        </div>
      )}
    </section>
  );
};
