import { useShallow } from 'zustand/react/shallow';
/** 组织游戏生涯概览、游戏库、导入和同步界面。 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Cloud,
  Database,
  Gamepad2,
  HardDrive,
  LayoutGrid,
  Link2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Upload,
  X,
} from 'lucide-react';
import {
  AppleIconBadge,
  AppleSlidingSegmented,
  type SegmentedOption,
} from '@/design-system';
import { useAuthStore } from '@/features/auth/authStore';
import type { GamePlatform } from '@/features/gaming/platformAdapter';
import {
  buildLatestSnapshotMap,
  countsTowardPlaytime,
  summarizeLatestPlaytime,
  type GameCategory,
} from '@/features/gaming/playtimeStats';
import {
  getPlatformMeta,
  PLATFORM_CATALOG,
  type OwnershipStatus,
} from '@/features/gaming/platformCatalog';
import {
  createEmptySteamConnectionStatus,
  resolveGamingProfileId,
  type GamingEntryRecord,
  type ManualPlaytimeLogRecord,
} from '@/features/gaming/gamingRepository';
import {
  buildLibraryCardGroups,
  computeOwnershipBreakdown,
} from '@/features/gaming/libraryGrouping';
import { useGamingStore } from '@/features/gaming/gamingStore';
import type { LibraryImportSource } from '@/features/gaming/providerLibraryImport';
import { formatUnixTimestampLocal } from '@/features/gaming/components/SteamConnectionPanel';
import { GameLibraryView } from '@/features/gaming/components/GameLibraryView';
import { LibraryImportModal } from '@/features/gaming/components/LibraryImportModal';
import { InstalledScanModal } from '@/features/gaming/components/InstalledScanModal';
import { CloudSyncModal } from '@/features/gaming/components/CloudSyncModal';
import { GamingPlatformFilterBar } from '@/features/gaming/components/GamingPlatformFilterBar';
import { GamingOverviewSection } from '@/features/gaming/components/GamingOverviewSection';
import { GamingManualModal } from '@/features/gaming/components/GamingManualModal';
import { getLocalIsoDate } from '@/shared/dateTime';

const EMPTY_ROWS: never[] = [];

const PINNED_PLATFORM_ORDER = new Map<GamePlatform, number>(
  (['steam', 'xbox', 'playstation', 'nintendo'] as const).map((id, index) => [id, index])
);

function parseLocalDateTimeToUnixSeconds(
  dateStr: string,
  timeStr: string,
  addDays = 0
): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !/^\d{2}:\d{2}$/.test(timeStr)) {
    return null;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  if (
    !Number.isInteger(y) ||
    !Number.isInteger(m) ||
    !Number.isInteger(d) ||
    !Number.isInteger(hh) ||
    !Number.isInteger(mm)
  ) {
    return null;
  }
  const dt = new Date(y, m - 1, d + addDays, hh, mm, 0, 0);
  if (Number.isNaN(dt.getTime())) return null;
  return Math.floor(dt.getTime() / 1000);
}

export const GamingPage: React.FC<{ focusSteamSync?: boolean }> = ({ focusSteamSync = false }) => {
  const user = useAuthStore((state) => state.user);
  const authStatus = useAuthStore((state) => state.status);
  const {
    activeProfileId,
    status,
    loadError,
    isSaving,
    saveError,
    lastSavedMessage,
    isScanningLocal,
    scanError,
    scanResult,
    isImportingInstalled,
    isSyncingSteam,
    isUpdatingSteamAuth,
    steamError,
    steamNotice,
    dismissSteamNotice,
    isCloudSyncEnabled,
    data: storedData,
    activeView,
    selectedPlatform,
    showExcludedAndNonGames,
    librarySearch,
    libraryOwnershipFilter,
    libraryPlayStateFilter,
    loadForUser,
    retryLoad,
    addManualRecord,
    addManualLibraryGame,
    importLibraryEntries,
    scanLocalInstalledGames,
    importInstalledEntries,
    setProcessTrackingConfig,
    clearScanFeedback,
    updateGameClassification,
    deleteManualRecord,
    connectSteam,
    syncSteam,
    disconnectSteam,
    setActiveView,
    setSelectedPlatform,
    setShowExcludedAndNonGames,
    setLibrarySearch,
    setLibraryOwnershipFilter,
    setLibraryPlayStateFilter,
    clearSaveFeedback,
    clearSteamFeedback,
    clearCloudSyncFeedback,
  } = useGamingStore(useShallow(state => ({
    activeProfileId: state.activeProfileId,
    status: state.status,
    loadError: state.loadError,
    isSaving: state.isSaving,
    saveError: state.saveError,
    lastSavedMessage: state.lastSavedMessage,
    isScanningLocal: state.isScanningLocal,
    scanError: state.scanError,
    scanResult: state.scanResult,
    isImportingInstalled: state.isImportingInstalled,
    isSyncingSteam: state.isSyncingSteam,
    isUpdatingSteamAuth: state.isUpdatingSteamAuth,
    steamError: state.steamError,
    steamNotice: state.steamNotice,
    dismissSteamNotice: state.dismissSteamNotice,
    isCloudSyncEnabled: state.isCloudSyncEnabled,
    data: state.data,
    activeView: state.activeView,
    selectedPlatform: state.selectedPlatform,
    showExcludedAndNonGames: state.showExcludedAndNonGames,
    librarySearch: state.librarySearch,
    libraryOwnershipFilter: state.libraryOwnershipFilter,
    libraryPlayStateFilter: state.libraryPlayStateFilter,
    loadForUser: state.loadForUser,
    retryLoad: state.retryLoad,
    addManualRecord: state.addManualRecord,
    addManualLibraryGame: state.addManualLibraryGame,
    importLibraryEntries: state.importLibraryEntries,
    scanLocalInstalledGames: state.scanLocalInstalledGames,
    importInstalledEntries: state.importInstalledEntries,
    setProcessTrackingConfig: state.setProcessTrackingConfig,
    clearScanFeedback: state.clearScanFeedback,
    updateGameClassification: state.updateGameClassification,
    deleteManualRecord: state.deleteManualRecord,
    connectSteam: state.connectSteam,
    syncSteam: state.syncSteam,
    disconnectSteam: state.disconnectSteam,
    setActiveView: state.setActiveView,
    setSelectedPlatform: state.setSelectedPlatform,
    setShowExcludedAndNonGames: state.setShowExcludedAndNonGames,
    setLibrarySearch: state.setLibrarySearch,
    setLibraryOwnershipFilter: state.setLibraryOwnershipFilter,
    setLibraryPlayStateFilter: state.setLibraryPlayStateFilter,
    clearSaveFeedback: state.clearSaveFeedback,
    clearSteamFeedback: state.clearSteamFeedback,
    clearCloudSyncFeedback: state.clearCloudSyncFeedback,
  })));

  const currentUserId = user?.id ?? null;
  const expectedProfileId = resolveGamingProfileId(currentUserId);
  const authReady = authStatus !== 'idle' && authStatus !== 'loading';
  const profileReady = authReady && activeProfileId === expectedProfileId;
  const data = profileReady ? storedData : null;
  const isInitialLoading = !profileReady || (status === 'loading' && !data);

  useEffect(() => {
    if (authReady && (activeProfileId !== expectedProfileId || status === 'idle')) {
      void loadForUser(currentUserId);
    }
  }, [authReady, activeProfileId, expectedProfileId, currentUserId, status, loadForUser]);

  // 界面展开/弹窗状态
  const [showAllPlatformStatus, setShowAllPlatformStatus] = useState(false);
  const [expandedEntryId, setExpandedEntryId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'playtime' | 'library'>('playtime');
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importDefaultPlatform, setImportDefaultPlatform] = useState<GamePlatform | null>(null);
  const [importSource, setImportSource] = useState<LibraryImportSource>();
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [cloudSyncModalOpen, setCloudSyncModalOpen] = useState(false);

  const openScanModal = () => {
    clearSaveFeedback();
    clearScanFeedback();
    setScanModalOpen(true);
  };

  const openImportModal = (platform?: GamePlatform | null, source?: LibraryImportSource) => {
    clearSaveFeedback();
    setImportSource(source);
    setImportDefaultPlatform(
      platform ?? (selectedPlatform !== 'all' ? selectedPlatform : null)
    );
    setImportModalOpen(true);
  };

  // 手动补录 / 手动入库表单状态
  const [targetEntryId, setTargetEntryId] = useState<string | null>(null);
  const [formTitle, setFormTitle] = useState('');
  const [formPlatform, setFormPlatform] = useState<GamePlatform>('steam');
  const [formDate, setFormDate] = useState(getLocalIsoDate());
  const [formHours, setFormHours] = useState('1');
  const [formMinutes, setFormMinutes] = useState('0');
  const [useExplicitTimeRange, setUseExplicitTimeRange] = useState(false);
  const [formStartTime, setFormStartTime] = useState('20:00');
  const [formEndTime, setFormEndTime] = useState('21:00');
  const [formEndNextDay, setFormEndNextDay] = useState(false);
  const [formCategory, setFormCategory] = useState<GameCategory>('game');
  const [formExcluded, setFormExcluded] = useState(false);
  const [formOwnershipStatus, setFormOwnershipStatus] = useState<OwnershipStatus>('played_only');
  const [formNote, setFormNote] = useState('');
  const [formValidationError, setFormValidationError] = useState<string | null>(null);

  const openManualModal = (
    prefill?: GamingEntryRecord,
    mode: 'playtime' | 'library' = 'playtime'
  ) => {
    clearSaveFeedback();
    setFormValidationError(null);
    setModalMode(mode);
    if (prefill) {
      setTargetEntryId(prefill.id);
      setFormTitle(prefill.title);
      setFormPlatform(prefill.platformId);
      setFormCategory(prefill.category);
      setFormExcluded(prefill.excluded);
      setFormOwnershipStatus(prefill.ownershipStatus);
    } else {
      setTargetEntryId(null);
      setFormTitle('');
      setFormPlatform(selectedPlatform !== 'all' ? selectedPlatform : 'steam');
      setFormCategory('game');
      setFormExcluded(false);
      setFormOwnershipStatus(mode === 'library' ? 'manual_added' : 'played_only');
    }
    setFormDate(getLocalIsoDate());
    setFormHours('1');
    setFormMinutes('0');
    setUseExplicitTimeRange(false);
    setFormStartTime('20:00');
    setFormEndTime('21:00');
    setFormEndNextDay(false);
    setFormNote('');
    setModalOpen(true);
  };

  // 起止时间实时换算提示
  const computedTimeRange = useMemo(() => {
    if (!useExplicitTimeRange) return null;
    const startSec = parseLocalDateTimeToUnixSeconds(formDate, formStartTime, 0);
    const endSec = parseLocalDateTimeToUnixSeconds(
      formDate,
      formEndTime,
      formEndNextDay ? 1 : 0
    );
    if (startSec === null || endSec === null) {
      return { valid: false as const, error: '请填写有效的日期与起止时间' };
    }
    if (endSec <= startSec) {
      return {
        valid: false as const,
        error: '结束时间必须晚于开始时间（跨零点请勾选「跨至次日」）',
      };
    }
    return {
      valid: true as const,
      startedAt: startSec,
      endedAt: endSec,
      spanSeconds: endSec - startSec,
    };
  }, [useExplicitTimeRange, formDate, formStartTime, formEndTime, formEndNextDay]);

  const handleSubmitManualRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormValidationError(null);

    const trimmedTitle = formTitle.trim();
    if (!trimmedTitle) {
      setFormValidationError('请填写游戏或条目名称');
      return;
    }

    if (modalMode === 'library') {
      const res = await addManualLibraryGame(currentUserId, {
        title: trimmedTitle,
        platformId: formPlatform,
        ownershipStatus: formOwnershipStatus,
        category: formCategory,
        excluded: formExcluded,
      });
      if (res.ok) {
        setModalOpen(false);
        setFormValidationError(null);
      }
      return;
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(formDate)) {
      setFormValidationError('请选择有效的游玩日期');
      return;
    }

    let durationSeconds: number;
    let startedAt: number | null = null;
    let endedAt: number | null = null;

    if (useExplicitTimeRange) {
      if (!computedTimeRange || !computedTimeRange.valid) {
        setFormValidationError(computedTimeRange?.error || '请填写有效的起止时间');
        return;
      }
      startedAt = computedTimeRange.startedAt;
      endedAt = computedTimeRange.endedAt;
      durationSeconds = computedTimeRange.spanSeconds;
    } else {
      const hoursNum = formHours.trim() === '' ? 0 : Number(formHours);
      const minsNum = formMinutes.trim() === '' ? 0 : Number(formMinutes);
      if (
        !Number.isFinite(hoursNum) ||
        !Number.isFinite(minsNum) ||
        hoursNum < 0 ||
        minsNum < 0 ||
        !Number.isInteger(minsNum)
      ) {
        setFormValidationError('请输入非负游玩时长（分钟须为整数）');
        return;
      }
      durationSeconds = Math.round(hoursNum * 3600 + minsNum * 60);
      if (durationSeconds <= 0) {
        setFormValidationError('游玩时长必须大于 0 分钟');
        return;
      }
    }

    const res = await addManualRecord(currentUserId, {
      entryId: targetEntryId,
      title: trimmedTitle,
      platformId: formPlatform,
      playedDate: formDate,
      durationSeconds,
      originalUnit: 'minutes',
      startedAt,
      endedAt,
      category: formCategory,
      excluded: formExcluded,
      ownershipStatus: formOwnershipStatus,
      note: formNote.trim() || null,
    });

    if (res.ok) {
      setModalOpen(false);
      setFormValidationError(null);
    }
  };

  // 使用统一统计口径计算当前视角与总览指标
  const entries = data?.entries ?? EMPTY_ROWS;
  const snapshots = data?.snapshots ?? EMPTY_ROWS;
  const manualLogs = data?.manualLogs ?? EMPTY_ROWS;
  const sessions = data?.sessions ?? EMPTY_ROWS;
  const steamConnection = data?.steamConnection ?? createEmptySteamConnectionStatus();
  useEffect(() => {
    if (!profileReady || !steamConnection.connected) return;
    const refresh = () => {
      const store = useGamingStore.getState();
      if (store.activeProfileId !== expectedProfileId || store.isSyncingSteam || store.isUpdatingSteamAuth) return;
      const last = store.data?.steamConnection.lastSyncedAt ?? 0;
      if (Date.now() / 1000 - last > 300) void store.syncSteam(currentUserId);
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [profileReady, steamConnection.connected, expectedProfileId, currentUserId]);


  const latestSnapshotMap = useMemo(
    () => buildLatestSnapshotMap(entries, snapshots),
    [entries, snapshots]
  );
  const allSummary = useMemo(
    () => summarizeLatestPlaytime(entries, latestSnapshotMap),
    [entries, latestSnapshotMap]
  );

  const logsByEntry = useMemo(() => {
    const map = new Map<string, ManualPlaytimeLogRecord[]>();
    for (const log of manualLogs) {
      const list = map.get(log.entryId) ?? [];
      list.push(log);
      map.set(log.entryId, list);
    }
    return map;
  }, [manualLogs]);

  const platformScopedEntries = useMemo(() => {
    if (selectedPlatform === 'all') return entries;
    return entries.filter((e) => e.platformId === selectedPlatform);
  }, [entries, selectedPlatform]);

  const scopedSummary = useMemo(
    () => selectedPlatform === 'all' ? allSummary : summarizeLatestPlaytime(platformScopedEntries, latestSnapshotMap),
    [allSummary, selectedPlatform, platformScopedEntries, latestSnapshotMap]
  );

  const excludedOrNonGameCount = useMemo(
    () => platformScopedEntries.filter((entry) => !countsTowardPlaytime(entry, latestSnapshotMap.get(entry.id))).length,
    [platformScopedEntries, latestSnapshotMap]
  );

  const suppressedOverlapSet = useMemo(
    () => new Set(allSummary.suppressedOverlapEntryIds),
    [allSummary.suppressedOverlapEntryIds]
  );

  const scopedRecent14dSeconds = useMemo(() => {
    let total = 0;
    let hasAny = false;
    for (const entry of platformScopedEntries) {
      if (!scopedSummary.byEntry.has(entry.id)) continue;
      const snap = latestSnapshotMap.get(entry.id);
      if (snap && snap.recent14dSeconds !== null && snap.recent14dSeconds >= 0) {
        hasAny = true;
        total += snap.recent14dSeconds;
      }
    }
    return hasAny ? total : null;
  }, [platformScopedEntries, latestSnapshotMap, scopedSummary.byEntry]);

  const visibleEntries = useMemo(() => {
    const filtered = showExcludedAndNonGames
      ? platformScopedEntries
      : platformScopedEntries.filter((entry) => countsTowardPlaytime(entry, latestSnapshotMap.get(entry.id)));

    return [...filtered].sort((a, b) => {
      const aSnap = latestSnapshotMap.get(a.id);
      const bSnap = latestSnapshotMap.get(b.id);
      const aSec = a.playtimeKnown && aSnap ? aSnap.lifetimeSeconds : -1;
      const bSec = b.playtimeKnown && bSnap ? bSnap.lifetimeSeconds : -1;
      if (bSec !== aSec) return bSec - aSec;
      return a.title.localeCompare(b.title, 'zh-CN');
    });
  }, [platformScopedEntries, showExcludedAndNonGames, latestSnapshotMap]);

  const ownershipBreakdown = useMemo(
    () => computeOwnershipBreakdown(platformScopedEntries, showExcludedAndNonGames),
    [platformScopedEntries, showExcludedAndNonGames]
  );

  const libraryGroups = useMemo(
    () => activeView === 'library'
      ? buildLibraryCardGroups(entries, latestSnapshotMap, allSummary.suppressedOverlapEntryIds, {
        platform: selectedPlatform,
        searchQuery: librarySearch,
        ownershipFilter: libraryOwnershipFilter,
        playStateFilter: libraryPlayStateFilter,
        showExcludedAndNonGames,
      })
      : EMPTY_ROWS,
    [
      activeView,
      entries,
      latestSnapshotMap,
      allSummary.suppressedOverlapEntryIds,
      selectedPlatform,
      librarySearch,
      libraryOwnershipFilter,
      libraryPlayStateFilter,
      showExcludedAndNonGames,
    ]
  );

  const highlightGroups = useMemo(
    () => activeView === 'overview'
      ? buildLibraryCardGroups(
        platformScopedEntries,
        latestSnapshotMap,
        scopedSummary.suppressedOverlapEntryIds,
        {
          platform: 'all',
          searchQuery: '',
          ownershipFilter: 'all',
          playStateFilter: 'all',
          showExcludedAndNonGames: false,
        }
      )
      : EMPTY_ROWS,
    [activeView, platformScopedEntries, latestSnapshotMap, scopedSummary.suppressedOverlapEntryIds]
  );

  const entryCountByPlatform = useMemo(() => {
    const counts = new Map<GamePlatform, number>();
    for (const entry of entries) {
      if (entry.category === 'game' && !entry.excluded) {
        counts.set(entry.platformId, (counts.get(entry.platformId) ?? 0) + 1);
      }
    }
    return counts;
  }, [entries]);

  const sortedPlatformsForTabs = useMemo(() => {
    return [...PLATFORM_CATALOG].sort((a, b) => {
      const priorityDiff =
        (PINNED_PLATFORM_ORDER.get(a.id) ?? PINNED_PLATFORM_ORDER.size) -
        (PINNED_PLATFORM_ORDER.get(b.id) ?? PINNED_PLATFORM_ORDER.size);
      if (priorityDiff !== 0) return priorityDiff;
      const aCount = entryCountByPlatform.get(a.id) ?? 0;
      const bCount = entryCountByPlatform.get(b.id) ?? 0;
      if (bCount !== aCount) return bCount - aCount;
      return 0;
    });
  }, [entryCountByPlatform]);

  const highlightedPlatformTabs = sortedPlatformsForTabs.slice(0, 10);
  const selectedPlatformMeta =
    selectedPlatform === 'all' ? null : getPlatformMeta(selectedPlatform);

  const hasData = Boolean(data);
  const viewOptions = useMemo<SegmentedOption<'overview' | 'library'>[]>(
    () => [
      {
        value: 'overview',
        label: '数据总览',
        icon: LayoutGrid,
        testId: 'gaming-tab-overview',
      },
      {
        value: 'library',
        label: '我的游戏库',
        icon: BookOpen,
        badge: hasData ? allSummary.gameCount : undefined,
        testId: 'gaming-tab-library',
      },
    ],
    [hasData, allSummary.gameCount]
  );

  return (
    <div
      className="v3-page mx-auto max-w-[1280px] min-w-0 space-y-5 pb-10"
      data-testid="gaming-page"
    >
      {/* 顶部标题栏 */}
      <div
        data-gsap-item
        className="reader-masthead flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-border/60"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <AppleIconBadge
            icon={Gamepad2}
            gradient="linear-gradient(180deg, #FF9F0A 0%, #FF3B30 100%)"
            size="lg"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="reader-title">游戏生涯</h1>
              <span
                data-testid="gaming-cloud-sync-status-badge"
                className={`inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full border font-medium ${
                  isCloudSyncEnabled
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                    : 'border-border bg-surface-subtle text-muted-foreground'
                }`}
              >
                {isCloudSyncEnabled ? (
                  <>
                    <Cloud className="w-3 h-3" strokeWidth={1.75} />
                    <span>云同步已开启</span>
                  </>
                ) : (
                  <>
                    <Database className="w-3 h-3" strokeWidth={1.75} />
                    <span>仅存本机</span>
                  </>
                )}
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {user ? `${user.email} 的游戏记录` : '正在查看此设备的访客游戏记录。'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="gaming-cloud-sync-btn"
            onClick={() => {
              clearCloudSyncFeedback();
              setCloudSyncModalOpen(true);
            }}
            disabled={status === 'loading'}
            className="h-8 flex items-center gap-1.5 px-3.5 rounded-full border border-border bg-card text-foreground text-xs font-medium hover:bg-surface-subtle transition disabled:opacity-50 disabled:cursor-not-allowed apple-pressable"
          >
            <Cloud className="w-3.5 h-3.5 text-primary" strokeWidth={1.75} />
            <span>云同步</span>
            {isCloudSyncEnabled && (
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            )}
          </button>
          <button
            type="button"
            data-testid="gaming-refresh-btn"
            onClick={() => void retryLoad()}
            disabled={status === 'loading' || isSyncingSteam}
            className="h-8 flex items-center gap-1.5 px-3.5 rounded-full border border-border bg-card text-foreground text-xs font-medium hover:bg-surface-subtle transition disabled:opacity-50 disabled:cursor-not-allowed apple-pressable"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${status === 'loading' ? 'animate-spin text-primary' : ''}`}
              strokeWidth={1.75}
            />
            <span>刷新</span>
          </button>
          <button
            type="button"
            data-testid="gaming-scan-installed-btn"
            onClick={openScanModal}
            disabled={status === 'loading'}
            className="h-8 flex items-center gap-1.5 px-3.5 rounded-full border border-border bg-card text-foreground text-xs font-medium hover:bg-surface-subtle transition disabled:opacity-50 disabled:cursor-not-allowed apple-pressable"
          >
            <HardDrive className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>扫描本机已安装</span>
          </button>
          <button
            type="button"
            data-testid="gaming-open-import-btn"
            onClick={() => openImportModal()}
            disabled={status === 'loading'}
            className="h-8 flex items-center gap-1.5 px-3.5 rounded-full border border-border bg-card text-foreground text-xs font-medium hover:bg-surface-subtle transition disabled:opacity-50 disabled:cursor-not-allowed apple-pressable"
          >
            <Upload className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>批量导入</span>
          </button>
          <button
            type="button"
            data-testid="gaming-open-add-library-btn"
            onClick={() => openManualModal(undefined, 'library')}
            disabled={status === 'loading'}
            className="h-8 flex items-center gap-1.5 px-3.5 rounded-full border border-border bg-card text-foreground text-xs font-medium hover:bg-surface-subtle transition disabled:opacity-50 disabled:cursor-not-allowed apple-pressable"
          >
            <BookOpen className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>添加游戏</span>
          </button>
          <button
            type="button"
            data-testid="gaming-open-manual-btn"
            onClick={() => openManualModal(undefined, 'playtime')}
            disabled={status === 'loading'}
            className="h-8 flex items-center gap-1.5 px-4 rounded-full bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition disabled:opacity-50 disabled:cursor-not-allowed apple-pressable"
          >
            <Plus className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>手动补录</span>
          </button>
        </div>
      </div>

      {/* 顶层视图切换：数据总览 vs 我的游戏库 */}
      <div data-gsap-item className="flex flex-wrap items-center justify-between gap-3">
        <AppleSlidingSegmented
          options={viewOptions}
          value={activeView}
          onChange={setActiveView}
          ariaLabel="游戏生涯视图切换"
        />

        {selectedPlatform === 'all' && !focusSteamSync && (
          <button
            type="button"
            data-testid="gaming-jump-steam-btn"
            onClick={() => setSelectedPlatform('steam')}
            className="h-8 px-3 rounded-full border border-border bg-card text-xs text-muted-foreground hover:text-foreground hover:bg-surface-subtle inline-flex items-center gap-1.5 transition apple-pressable"
          >
            <Link2 className="w-3.5 h-3.5 text-primary" />
            <span>
              {steamConnection.connected
                ? `Steam 已连接 · 最近同步 ${formatUnixTimestampLocal(steamConnection.lastSyncedAt)}`
                : '连接 Steam'}
            </span>
          </button>
        )}
      </div>

      {/* 操作成功提示条 */}
      {lastSavedMessage && (
        <div
          role="status"
          data-testid="gaming-save-success-banner"
          className="p-3 rounded-xl border border-emerald-200 bg-emerald-50 dark:border-emerald-500/20 dark:bg-emerald-500/10 flex items-center justify-between text-xs text-emerald-700 dark:text-emerald-400"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{lastSavedMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => clearSaveFeedback()}
            className="p-1 rounded-full hover:bg-emerald-500/10 transition"
            aria-label="关闭成功提示"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 页内保存失败提示条 */}
      {saveError && !modalOpen && !importModalOpen && (
        <div
          role="alert"
          data-testid="gaming-page-save-error"
          className="p-3 rounded-xl border border-red-200 bg-red-50 dark:border-red-500/20 dark:bg-red-500/10 flex items-center justify-between text-xs text-red-700 dark:text-red-400"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>操作未保存：{saveError}</span>
          </div>
          <button
            type="button"
            onClick={() => clearSaveFeedback()}
            className="p-1 rounded-full hover:bg-red-500/10 transition"
            aria-label="关闭错误提示"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 平台筛选条 + 全部 15 个平台能力矩阵 */}
      <GamingPlatformFilterBar
        status={status}
        selectedPlatform={selectedPlatform}
        setSelectedPlatform={setSelectedPlatform}
        totalGameCount={allSummary.gameCount}
        highlightedPlatformTabs={highlightedPlatformTabs}
        entryCountByPlatform={entryCountByPlatform}
        showAllPlatformStatus={showAllPlatformStatus}
        setShowAllPlatformStatus={setShowAllPlatformStatus}
        expectedProfileId={expectedProfileId}
        currentUserId={currentUserId}
        entries={entries}
        steamPanelProps={{
          connection: steamConnection,
          focusSync: focusSteamSync && profileReady && status === 'ready',
          isSyncing: isSyncingSteam,
          isUpdatingAuth: isUpdatingSteamAuth,
          steamError,
          steamNotice,
          onConnect: (web) => connectSteam(currentUserId, web),
          onSync: () => syncSteam(currentUserId),
          onDisconnect: () => disconnectSteam(currentUserId),
          onClearFeedback: clearSteamFeedback,
          onDismissNotice: dismissSteamNotice,
        }}
        onOpenImportModal={openImportModal}
        onOpenScanModal={openScanModal}
      />

      {/* 加载中与加载失败全局态 */}
      {isInitialLoading && (
        <div
          data-testid="gaming-loading-state"
          className="apple-bento-card p-8 text-center space-y-2"
        >
          <RefreshCw className="w-5 h-5 mx-auto animate-spin text-primary" />
          <p className="text-xs text-muted-foreground">正在从本机 SQLite 读取游戏生涯数据…</p>
        </div>
      )}

      {profileReady && status === 'error' && (
        <div
          role="alert"
          data-testid="gaming-load-error-state"
          className="p-6 rounded-2xl border border-red-200 bg-red-50/70 dark:border-red-500/20 dark:bg-red-500/10 text-center space-y-3"
        >
          <ShieldAlert className="w-6 h-6 mx-auto text-red-600 dark:text-red-400" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-red-700 dark:text-red-400">
              游戏生涯本地数据加载失败
            </p>
            <p className="text-xs text-red-700/80 dark:text-red-300/80 max-w-lg mx-auto">
              {loadError || '无法读取本机 SQLite 数据库，请重试。'}
            </p>
          </div>
          <button
            type="button"
            data-testid="gaming-retry-load-btn"
            onClick={() => void retryLoad()}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-red-600 text-white text-xs font-medium hover:bg-red-700 transition apple-pressable"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>重试加载</span>
          </button>
        </div>
      )}

      <div>
        {data && activeView === 'overview' && (
          <GamingOverviewSection
            highlightGroups={highlightGroups}
            selectedPlatformMeta={selectedPlatformMeta}
            scopedSummary={scopedSummary}
            scopedRecent14dSeconds={scopedRecent14dSeconds}
            excludedOrNonGameCount={excludedOrNonGameCount}
            manualLogs={manualLogs}
            sessions={sessions}
            suppressedOverlapIds={allSummary.suppressedOverlapEntryIds}
            suppressedOverlapSet={suppressedOverlapSet}
            visibleEntries={visibleEntries}
            platformScopedCount={platformScopedEntries.length}
            showExcludedAndNonGames={showExcludedAndNonGames}
            setShowExcludedAndNonGames={setShowExcludedAndNonGames}
            latestSnapshotMap={latestSnapshotMap}
            logsByEntry={logsByEntry}
            expandedEntryId={expandedEntryId}
            setExpandedEntryId={setExpandedEntryId}
            isSaving={isSaving}
            onOpenLibrary={() => setActiveView('library')}
            onOpenManualPlaytime={(entry) => openManualModal(entry, 'playtime')}
            onUpdateClassification={(gameId, category, excluded) =>
              void updateGameClassification(currentUserId, gameId, category, excluded)
            }
            onDeleteManualLog={(logId) => void deleteManualRecord(currentUserId, logId)}
          />
        )}

        {data && activeView === 'library' && (
          <GameLibraryView
            groups={libraryGroups}
            ownershipBreakdown={ownershipBreakdown}
            excludedOrNonGameCount={excludedOrNonGameCount}
            searchQuery={librarySearch}
            ownershipFilter={libraryOwnershipFilter}
            playStateFilter={libraryPlayStateFilter}
            showExcludedAndNonGames={showExcludedAndNonGames}
            isSaving={isSaving}
            onSearchChange={setLibrarySearch}
            onOwnershipFilterChange={setLibraryOwnershipFilter}
            onPlayStateFilterChange={setLibraryPlayStateFilter}
            onShowExcludedChange={setShowExcludedAndNonGames}
            onOpenAddLibraryModal={() => openManualModal(undefined, 'library')}
            onOpenImportModal={() => openImportModal()}
            onOpenScanModal={openScanModal}
            onOpenBackfillForEntry={(entry) => openManualModal(entry, 'playtime')}
            onUpdateClassification={(gameId, category, excluded) =>
              void updateGameClassification(currentUserId, gameId, category, excluded)
            }
            onSetProcessTrackingConfig={(entryId, enabled, processName, executablePath) =>
              setProcessTrackingConfig(currentUserId, {
                entryId,
                enabled,
                processName,
                executablePath,
              })
            }
          />
        )}
      </div>

      {/* 本机已安装清单扫描弹窗 */}
      <InstalledScanModal
        isOpen={scanModalOpen}
        userId={currentUserId}
        isScanning={isScanningLocal}
        scanResult={scanResult}
        scanError={scanError}
        isImporting={isImportingInstalled}
        onClose={() => setScanModalOpen(false)}
        onScan={async () => {
          await scanLocalInstalledGames(currentUserId);
        }}
        onConfirmImport={(items) => importInstalledEntries(currentUserId, items)}
      />

      {/* 通用 CSV / JSON 批量导入游戏库弹窗 */}
      <LibraryImportModal
        key={expectedProfileId}
        isOpen={importModalOpen}
        defaultPlatform={importDefaultPlatform}
        source={importSource}
        existingEntries={entries}
        isSaving={isSaving}
        saveError={saveError}
        onClose={() => setImportModalOpen(false)}
        onConfirmImport={(items, summary) =>
          importLibraryEntries(currentUserId, items, summary, importSource)
        }
      />

      {/* 手动补录 / 手动添加到游戏库弹窗 */}
      {modalOpen && (
        <GamingManualModal
          modalMode={modalMode}
          setModalMode={setModalMode}
          isSaving={isSaving}
          formValidationError={formValidationError}
          saveError={saveError}
          targetEntryId={targetEntryId}
          setTargetEntryId={setTargetEntryId}
          formTitle={formTitle}
          setFormTitle={setFormTitle}
          formPlatform={formPlatform}
          setFormPlatform={setFormPlatform}
          formOwnershipStatus={formOwnershipStatus}
          setFormOwnershipStatus={setFormOwnershipStatus}
          formDate={formDate}
          setFormDate={setFormDate}
          useExplicitTimeRange={useExplicitTimeRange}
          setUseExplicitTimeRange={setUseExplicitTimeRange}
          formHours={formHours}
          setFormHours={setFormHours}
          formMinutes={formMinutes}
          setFormMinutes={setFormMinutes}
          formStartTime={formStartTime}
          setFormStartTime={setFormStartTime}
          formEndTime={formEndTime}
          setFormEndTime={setFormEndTime}
          formEndNextDay={formEndNextDay}
          setFormEndNextDay={setFormEndNextDay}
          computedTimeRange={computedTimeRange}
          formCategory={formCategory}
          setFormCategory={setFormCategory}
          formExcluded={formExcluded}
          setFormExcluded={setFormExcluded}
          formNote={formNote}
          setFormNote={setFormNote}
          onClose={() => setModalOpen(false)}
          onSubmit={handleSubmitManualRecord}
        />
      )}

      {/* 游戏生涯跨设备云同步模态框 */}
      <CloudSyncModal
        open={cloudSyncModalOpen}
        onClose={() => setCloudSyncModalOpen(false)}
        userId={currentUserId}
        userEmail={user?.email}
      />
    </div>
  );
};
