/** 维护当前账号的游戏库、游玩记录和导入、同步进度。 */

import { create } from 'zustand';
import type { GamingCloudSyncResult } from '@personal-hub/contracts';
import { gamingCloudSyncService } from './gamingSyncService';
import type { GamePlatform } from './platformAdapter';
import type { GameCategory } from './playtimeStats';
import type { OwnershipStatus } from './platformCatalog';
import type { LibraryPlayStateFilter } from './libraryGrouping';
import {
  getGamingRepository,
  resolveGamingProfileId,
  type AddLibraryGameInput,
  type AddManualRecordInput,
  type BatchImportInstalledResult,
  type BatchImportLibraryResult,
  type GamingProfileData,
  type ImportInstalledGameInput,
  type ImportLibraryItemInput,
  type LibraryGameAddedResult,
  type ManualRecordSavedResult,
  type ProcessTrackingConfig,
  type ScanLocalGamesResult,
  type SetProcessTrackingInput,
  type SteamConnectionStatus,
  type SteamWebAccess,
  type SteamSyncResult,
} from './gamingRepository';

export type GamingLoadStatus = 'idle' | 'loading' | 'ready' | 'error';
export type GamingActiveView = 'overview' | 'library';

export interface SteamNotice {
  message: string;
  fadeAt?: number;
}

export interface GamingStoreState {
  activeUserId: string | null;
  activeProfileId: string | null;
  status: GamingLoadStatus;
  loadError: string | null;
  isSaving: boolean;
  saveError: string | null;
  lastSavedMessage: string | null;

  isScanningLocal: boolean;
  scanError: string | null;
  scanResult: ScanLocalGamesResult | null;
  isImportingInstalled: boolean;

  isSyncingSteam: boolean;
  isUpdatingSteamAuth: boolean;
  steamError: string | null;
  steamNotice: SteamNotice | null;

  isCloudSyncEnabled: boolean;
  isSyncingCloud: boolean;
  cloudSyncError: string | null;
  cloudSyncNotice: string | null;
  lastCloudSyncedAt: number | null;

  data: GamingProfileData | null;
  activeView: GamingActiveView;
  selectedPlatform: GamePlatform | 'all';
  showExcludedAndNonGames: boolean;

  librarySearch: string;
  libraryOwnershipFilter: OwnershipStatus | 'all';
  libraryPlayStateFilter: LibraryPlayStateFilter;

  loadForUser: (userId: string | null) => Promise<void>;
  retryLoad: () => Promise<void>;
  addManualRecord: (
    userId: string | null,
    input: AddManualRecordInput
  ) => Promise<{ ok: true; result: ManualRecordSavedResult } | { ok: false; error: string }>;
  addManualLibraryGame: (
    userId: string | null,
    input: AddLibraryGameInput
  ) => Promise<{ ok: true; result: LibraryGameAddedResult } | { ok: false; error: string }>;
  importLibraryEntries: (
    userId: string | null,
    items: ImportLibraryItemInput[],
    previewSummary?: { duplicateCount: number; invalidCount: number },
    source?: import('./providerLibraryImport').LibraryImportSource
  ) => Promise<{ ok: true; result: BatchImportLibraryResult } | { ok: false; error: string }>;
  scanLocalInstalledGames: (
    userId: string | null
  ) => Promise<{ ok: true; result: ScanLocalGamesResult } | { ok: false; error: string }>;
  importInstalledEntries: (
    userId: string | null,
    items: ImportInstalledGameInput[]
  ) => Promise<{ ok: true; result: BatchImportInstalledResult } | { ok: false; error: string }>;
  setProcessTrackingConfig: (
    userId: string | null,
    input: SetProcessTrackingInput
  ) => Promise<{ ok: true; config: ProcessTrackingConfig } | { ok: false; error: string }>;
  recordProcessSession: (
    userId: string | null,
    entryId: string,
    startedAt: number,
    endedAt: number
  ) => Promise<{ ok: boolean; error?: string }>;
  clearScanFeedback: () => void;
  updateGameClassification: (
    userId: string | null,
    gameId: string,
    category: GameCategory,
    excluded: boolean
  ) => Promise<{ ok: boolean; error?: string }>;
  deleteManualRecord: (
    userId: string | null,
    logId: string
  ) => Promise<{ ok: boolean; error?: string }>;

  connectSteam: (
    userId: string | null, web?: SteamWebAccess
  ) => Promise<{ ok: true; connection: SteamConnectionStatus } | { ok: false; error: string }>;
  syncSteam: (
    userId: string | null
  ) => Promise<{ ok: true; result: SteamSyncResult } | { ok: false; error: string }>;
  disconnectSteam: (
    userId: string | null
  ) => Promise<{ ok: true; connection: SteamConnectionStatus } | { ok: false; error: string }>;

  loadCloudSyncSettings: (userId: string | null) => Promise<void>;
  setCloudSyncEnabled: (
    userId: string | null,
    enabled: boolean
  ) => Promise<{ ok: boolean; error?: string }>;
  syncCloud: (
    userId: string | null
  ) => Promise<{ ok: boolean; result?: GamingCloudSyncResult; error?: string }>;
  clearCloudSyncFeedback: () => void;

  setActiveView: (view: GamingActiveView) => void;
  setSelectedPlatform: (platform: GamePlatform | 'all') => void;
  setShowExcludedAndNonGames: (show: boolean) => void;
  setLibrarySearch: (q: string) => void;
  setLibraryOwnershipFilter: (filter: OwnershipStatus | 'all') => void;
  setLibraryPlayStateFilter: (filter: LibraryPlayStateFilter) => void;
  clearSaveFeedback: () => void;
  clearSteamFeedback: () => void;
  dismissSteamNotice: (notice: SteamNotice) => void;
  resetStoreForTests: () => void;
}

let loadEpoch = 0;
let pendingOverview: { profileId: string; promise: Promise<void> } | undefined;

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) return err.message.trim();
  if (typeof err === 'string' && err.trim().length > 0) return err.trim();
  return fallback;
}

export const useGamingStore = create<GamingStoreState>((set, get) => ({
  activeUserId: null,
  activeProfileId: null,
  status: 'idle',
  loadError: null,
  isSaving: false,
  saveError: null,
  lastSavedMessage: null,

  isScanningLocal: false,
  scanError: null,
  scanResult: null,
  isImportingInstalled: false,

  isSyncingSteam: false,
  isUpdatingSteamAuth: false,
  steamError: null,
  steamNotice: null,

  isCloudSyncEnabled: false,
  isSyncingCloud: false,
  cloudSyncError: null,
  cloudSyncNotice: null,
  lastCloudSyncedAt: null,

  data: null,
  activeView: 'overview',
  selectedPlatform: 'all',
  showExcludedAndNonGames: false,

  librarySearch: '',
  libraryOwnershipFilter: 'all',
  libraryPlayStateFilter: 'all',

  loadForUser: (userId: string | null) => {
    const normalizedUserId = userId && userId.trim().length > 0 ? userId.trim() : null;
    const nextProfileId = resolveGamingProfileId(normalizedUserId);
    const prevProfileId = get().activeProfileId;
    const switchedProfile = prevProfileId !== nextProfileId;
    if (!switchedProfile && pendingOverview?.profileId === nextProfileId) {
      return pendingOverview.promise;
    }
    const myEpoch = ++loadEpoch;

    // 切换账号时立即清空上一账号的界面数据与反馈，杜绝跨账号闪现或残留
    set({
      activeUserId: normalizedUserId,
      activeProfileId: nextProfileId,
      status: 'loading',
      loadError: null,
      saveError: null,
      lastSavedMessage: switchedProfile ? null : get().lastSavedMessage,
      steamError: switchedProfile ? null : get().steamError,
      steamNotice: switchedProfile ? null : get().steamNotice,
      isSyncingSteam: switchedProfile ? false : get().isSyncingSteam,
      cloudSyncError: switchedProfile ? null : get().cloudSyncError,
      cloudSyncNotice: switchedProfile ? null : get().cloudSyncNotice,
      isSyncingCloud: switchedProfile ? false : get().isSyncingCloud,
      data: switchedProfile ? null : get().data,
      selectedPlatform: switchedProfile ? 'all' : get().selectedPlatform,
      librarySearch: switchedProfile ? '' : get().librarySearch,
      libraryOwnershipFilter: switchedProfile ? 'all' : get().libraryOwnershipFilter,
      libraryPlayStateFilter: switchedProfile ? 'all' : get().libraryPlayStateFilter,
    });

    const promise = Promise.resolve().then(async () => {
      try {
        if (myEpoch !== loadEpoch) return;
        const repository = getGamingRepository();
        await repository.setActiveUser?.(normalizedUserId);
        if (myEpoch !== loadEpoch) return;
        const overview = await repository.getOverview(normalizedUserId);
        if (myEpoch !== loadEpoch) return;
        set({
          data: overview,
          status: 'ready',
          loadError: null,
        });

        if (normalizedUserId) {
          void get().loadCloudSyncSettings(normalizedUserId);
        } else {
          set({
            isCloudSyncEnabled: false,
            isSyncingCloud: false,
            cloudSyncError: null,
            cloudSyncNotice: null,
            lastCloudSyncedAt: null,
          });
        }
      } catch (err: unknown) {
        if (myEpoch !== loadEpoch) return;
        set({
          status: 'error',
          loadError: extractErrorMessage(err, '读取游戏生涯本地数据库失败，请重试'),
        });
      } finally {
        if (myEpoch === loadEpoch) pendingOverview = undefined;
      }
    });
    pendingOverview = { profileId: nextProfileId, promise };
    return promise;
  },

  retryLoad: async () => {
    await get().loadForUser(get().activeUserId);
  },

  addManualRecord: async (userId, input) => {
    if (get().isSaving) {
      return { ok: false, error: '正在保存上一条记录，请稍候' };
    }
    const normalizedUserId = userId && userId.trim().length > 0 ? userId.trim() : null;
    const targetProfileId = resolveGamingProfileId(normalizedUserId);

    set({ isSaving: true, saveError: null, lastSavedMessage: null });

    try {
      const result = await getGamingRepository().addManualRecord(normalizedUserId, input);
      const refreshed = await getGamingRepository().getOverview(normalizedUserId);

      if (get().activeProfileId === targetProfileId) {
        set({
          data: refreshed,
          status: 'ready',
          loadError: null,
          isSaving: false,
          saveError: null,
          lastSavedMessage: result.savedAsSession
            ? `已保存「${input.title.trim()}」的游玩会话到本地数据库`
            : `已保存「${input.title.trim()}」的补录记录到本地数据库`,
        });
      } else {
        set({ isSaving: false, saveError: null });
      }
      return { ok: true, result };
    } catch (err: unknown) {
      const message = extractErrorMessage(err, '保存手动补录失败，本地数据未改动');
      set({
        isSaving: false,
        saveError: message,
        lastSavedMessage: null,
      });
      return { ok: false, error: message };
    }
  },

  addManualLibraryGame: async (userId, input) => {
    if (get().isSaving) {
      return { ok: false, error: '正在保存上一条记录，请稍候' };
    }
    const normalizedUserId = userId && userId.trim().length > 0 ? userId.trim() : null;
    const targetProfileId = resolveGamingProfileId(normalizedUserId);

    set({ isSaving: true, saveError: null, lastSavedMessage: null });

    try {
      const result = await getGamingRepository().addManualLibraryGame(normalizedUserId, input);
      const refreshed = await getGamingRepository().getOverview(normalizedUserId);

      if (get().activeProfileId === targetProfileId) {
        set({
          data: refreshed,
          status: 'ready',
          loadError: null,
          isSaving: false,
          saveError: null,
          lastSavedMessage: `已将「${input.title.trim()}」添加到本机游戏库（未填时长显示为「未知」）`,
        });
      } else {
        set({ isSaving: false, saveError: null });
      }
      return { ok: true, result };
    } catch (err: unknown) {
      const message = extractErrorMessage(err, '添加到游戏库失败，本地数据未改动');
      set({
        isSaving: false,
        saveError: message,
        lastSavedMessage: null,
      });
      return { ok: false, error: message };
    }
  },

  importLibraryEntries: async (userId, items, previewSummary, source) => {
    if (get().isSaving) {
      return { ok: false, error: '正在执行保存操作，请稍候' };
    }
    const normalizedUserId = userId && userId.trim().length > 0 ? userId.trim() : null;
    const targetProfileId = resolveGamingProfileId(normalizedUserId);

    set({ isSaving: true, saveError: null, lastSavedMessage: null });

    try {
      const result = await getGamingRepository().importLibraryEntries(normalizedUserId, items, source);
      const refreshed = await getGamingRepository().getOverview(normalizedUserId);
      const totalDup = result.duplicateCount + (previewSummary?.duplicateCount ?? 0);
      const totalInvalid = result.invalidCount + (previewSummary?.invalidCount ?? 0);

      if (get().activeProfileId === targetProfileId) {
        set({
          data: refreshed,
          status: 'ready',
          loadError: null,
          isSaving: false,
          saveError: null,
          lastSavedMessage: `批量导入完成：新增 ${result.insertedCount} 条，跳过重复 ${totalDup} 条，忽略无效 ${totalInvalid} 条（数据仅存本机 SQLite）`,
        });
      } else {
        set({ isSaving: false, saveError: null });
      }
      return { ok: true, result };
    } catch (err: unknown) {
      const message = extractErrorMessage(err, '批量导入失败，本地数据未改动');
      set({
        isSaving: false,
        saveError: message,
        lastSavedMessage: null,
      });
      return { ok: false, error: message };
    }
  },

  scanLocalInstalledGames: async (userId) => {
    const normalizedUserId = userId && userId.trim().length > 0 ? userId.trim() : null;
    set({ isScanningLocal: true, scanError: null });
    try {
      const result = await getGamingRepository().scanLocalInstalledGames(normalizedUserId);
      set({
        isScanningLocal: false,
        scanError: null,
        scanResult: result,
      });
      return { ok: true, result };
    } catch (err: unknown) {
      const message = extractErrorMessage(err, '扫描本机已安装游戏失败');
      set({
        isScanningLocal: false,
        scanError: message,
      });
      return { ok: false, error: message };
    }
  },

  importInstalledEntries: async (userId, items) => {
    const normalizedUserId = userId && userId.trim().length > 0 ? userId.trim() : null;
    const targetProfileId = resolveGamingProfileId(normalizedUserId);
    set({ isImportingInstalled: true, saveError: null });
    try {
      const result = await getGamingRepository().importInstalledEntries(normalizedUserId, items);
      const refreshed = await getGamingRepository().getOverview(normalizedUserId);
      if (get().activeProfileId === targetProfileId) {
        set({
          data: refreshed,
          status: 'ready',
          isImportingInstalled: false,
          saveError: null,
          lastSavedMessage: `已成功入库 ${result.insertedCount} 款本机已安装游戏（时长标为「未知」，仅存本机）`,
        });
      } else {
        set({ isImportingInstalled: false });
      }
      return { ok: true, result };
    } catch (err: unknown) {
      const message = extractErrorMessage(err, '已安装游戏入库失败');
      set({ isImportingInstalled: false, saveError: message });
      return { ok: false, error: message };
    }
  },

  setProcessTrackingConfig: async (userId, input) => {
    const normalizedUserId = userId && userId.trim().length > 0 ? userId.trim() : null;
    const targetProfileId = resolveGamingProfileId(normalizedUserId);
    set({ isSaving: true, saveError: null });
    try {
      const config = await getGamingRepository().setProcessTrackingConfig(normalizedUserId, input);
      const refreshed = await getGamingRepository().getOverview(normalizedUserId);
      if (get().activeProfileId === targetProfileId) {
        set({
          data: refreshed,
          status: 'ready',
          isSaving: false,
          saveError: null,
          lastSavedMessage: config.enabled
            ? `已启用「${config.processName}」进程追踪（仅记录进程运行时长，不与平台总时长叠加）`
            : `已停用「${config.processName}」进程追踪`,
        });
      } else {
        set({ isSaving: false });
      }
      return { ok: true, config };
    } catch (err: unknown) {
      const message = extractErrorMessage(err, '更新进程追踪设置失败');
      set({ isSaving: false, saveError: message });
      return { ok: false, error: message };
    }
  },

  recordProcessSession: async (userId, entryId, startedAt, endedAt) => {
    const normalizedUserId = userId && userId.trim().length > 0 ? userId.trim() : null;
    const targetProfileId = resolveGamingProfileId(normalizedUserId);
    try {
      await getGamingRepository().recordProcessSession(normalizedUserId, entryId, startedAt, endedAt);
      const refreshed = await getGamingRepository().getOverview(normalizedUserId);
      if (get().activeProfileId === targetProfileId) {
        set({
          data: refreshed,
          status: 'ready',
          lastSavedMessage: '已保存 1 条进程运行时长会话（独立统计，不与平台累计相加）',
        });
      }
      return { ok: true };
    } catch (err: unknown) {
      const message = extractErrorMessage(err, '记录进程时长失败');
      return { ok: false, error: message };
    }
  },

  clearScanFeedback: () => {
    set({ scanError: null, scanResult: null });
  },

  updateGameClassification: async (userId, gameId, category, excluded) => {
    const normalizedUserId = userId && userId.trim().length > 0 ? userId.trim() : null;
    const targetProfileId = resolveGamingProfileId(normalizedUserId);
    set({ isSaving: true, saveError: null });
    try {
      await getGamingRepository().updateGameClassification(
        normalizedUserId,
        gameId,
        category,
        excluded
      );
      const refreshed = await getGamingRepository().getOverview(normalizedUserId);
      if (get().activeProfileId === targetProfileId) {
        set({
          data: refreshed,
          status: 'ready',
          isSaving: false,
          saveError: null,
        });
      } else {
        set({ isSaving: false });
      }
      return { ok: true };
    } catch (err: unknown) {
      const message = extractErrorMessage(err, '更新分类或排除状态失败');
      set({ isSaving: false, saveError: message });
      return { ok: false, error: message };
    }
  },

  deleteManualRecord: async (userId, logId) => {
    const normalizedUserId = userId && userId.trim().length > 0 ? userId.trim() : null;
    const targetProfileId = resolveGamingProfileId(normalizedUserId);
    set({ isSaving: true, saveError: null });
    try {
      await getGamingRepository().deleteManualRecord(normalizedUserId, logId);
      const refreshed = await getGamingRepository().getOverview(normalizedUserId);
      if (get().activeProfileId === targetProfileId) {
        set({
          data: refreshed,
          status: 'ready',
          isSaving: false,
          saveError: null,
          lastSavedMessage: '已删除该条补录记录并重新计算本机统计',
        });
      } else {
        set({ isSaving: false });
      }
      return { ok: true };
    } catch (err: unknown) {
      const message = extractErrorMessage(err, '删除补录记录失败');
      set({ isSaving: false, saveError: message });
      return { ok: false, error: message };
    }
  },

  connectSteam: async (userId, web) => {
    if (get().isUpdatingSteamAuth) {
      return { ok: false, error: '正在保存 Steam 连接配置，请稍候' };
    }
    const normalizedUserId = userId && userId.trim().length > 0 ? userId.trim() : null;
    const targetProfileId = resolveGamingProfileId(normalizedUserId);

    set({ isUpdatingSteamAuth: true, steamError: null, steamNotice: null });
    try {
      const connection = await getGamingRepository().connectSteam(
        normalizedUserId, web
      );
      const refreshed = await getGamingRepository().getOverview(normalizedUserId);
      if (get().activeProfileId === targetProfileId) {
        set({
          data: refreshed,
          status: 'ready',
          isUpdatingSteamAuth: false,
          steamError: null,
          steamNotice: {
            message: `已连接 Steam（${connection.steamId}），正在同步游戏时长。`,
          },
        });
      } else {
        set({ isUpdatingSteamAuth: false });
      }
      if (get().activeProfileId === targetProfileId) await get().syncSteam(normalizedUserId);
      return { ok: true, connection };
    } catch (err: unknown) {
      const message = extractErrorMessage(err, '连接 Steam 失败，请确认 Steam 客户端已登录');
      set({
        isUpdatingSteamAuth: false,
        steamError: message,
        steamNotice: null,
      });
      return { ok: false, error: message };
    }
  },

  syncSteam: async (userId) => {
    if (get().isSyncingSteam) {
      return { ok: false, error: 'Steam 正在同步中，请稍候' };
    }
    const normalizedUserId = userId && userId.trim().length > 0 ? userId.trim() : null;
    const targetProfileId = resolveGamingProfileId(normalizedUserId);

    set({ isSyncingSteam: true, steamError: null, steamNotice: null });
    try {
      const result = await getGamingRepository().syncSteam(normalizedUserId);
      const refreshed = await getGamingRepository().getOverview(normalizedUserId);
      if (get().activeProfileId === targetProfileId) {
        const parts = [
          `Steam 同步完成：共读取 ${result.totalItems} 项（游戏 ${result.gameItems} 款`,
        ];
        if (result.zeroPlaytimeGames > 0) {
          parts[0] += `，其中未游玩 0 小时 ${result.zeroPlaytimeGames} 款`;
        }
        parts[0] += '）';
        if (result.softwareItems > 0) {
          parts.push(`自动识别软件 ${result.softwareItems} 项（有时长的纳入统计）`);
        }
        if (result.overlapPreservedGames > 0) {
          parts.push(`保留同游戏手动补录 ${result.overlapPreservedGames} 项（防重叠未重复相加）`);
        }

        set({
          data: refreshed,
          status: 'ready',
          isSyncingSteam: false,
          steamError: null,
          steamNotice: { message: parts.join(' · '), fadeAt: Date.now() + 3000 },
        });
      } else {
        set({ isSyncingSteam: false });
      }
      return { ok: true, result };
    } catch (err: unknown) {
      const message = extractErrorMessage(err, 'Steam 同步失败，上次成功数据已保留');
      // 同步失败后尝试刷新一次连接状态（记录失败任务），但绝不丢失上次成功数据
      try {
        const refreshed = await getGamingRepository().getOverview(normalizedUserId);
        if (get().activeProfileId === targetProfileId) {
          set({
            data: refreshed,
            status: 'ready',
            isSyncingSteam: false,
            steamError: message,
            steamNotice: null,
          });
          return { ok: false, error: message };
        }
      } catch {
        // 保留内存现有 data
      }
      set({
        isSyncingSteam: false,
        steamError: message,
        steamNotice: null,
      });
      return { ok: false, error: message };
    }
  },

  disconnectSteam: async (userId) => {
    if (get().isUpdatingSteamAuth || get().isSyncingSteam) {
      return { ok: false, error: '当前有 Steam 操作正在进行，请稍候' };
    }
    const normalizedUserId = userId && userId.trim().length > 0 ? userId.trim() : null;
    const targetProfileId = resolveGamingProfileId(normalizedUserId);

    set({ isUpdatingSteamAuth: true, steamError: null, steamNotice: null });
    try {
      const connection = await getGamingRepository().disconnectSteam(normalizedUserId);
      const refreshed = await getGamingRepository().getOverview(normalizedUserId);
      if (get().activeProfileId === targetProfileId) {
        set({
          data: refreshed,
          status: 'ready',
          isUpdatingSteamAuth: false,
          steamError: null,
          steamNotice: {
            message: `已断开 Steam 连接，历史游戏库与时长记录已完整保留。`,
          },
        });
      } else {
        set({ isUpdatingSteamAuth: false });
      }
      return { ok: true, connection };
    } catch (err: unknown) {
      const message = extractErrorMessage(err, '断开 Steam 连接失败');
      set({
        isUpdatingSteamAuth: false,
        steamError: message,
      });
      return { ok: false, error: message };
    }
  },

  loadCloudSyncSettings: async (userId: string | null) => {
    if (!userId || userId.trim().length === 0) {
      set({ isCloudSyncEnabled: false, lastCloudSyncedAt: null });
      return;
    }
    try {
      const settings = await gamingCloudSyncService.getSettings(userId.trim());
      set({
        isCloudSyncEnabled: settings.enabled,
        lastCloudSyncedAt: settings.lastSyncedAt ? Math.floor(new Date(settings.lastSyncedAt).getTime() / 1000) : null,
      });
    } catch (err: unknown) {
      console.warn('读取云同步配置失败:', err);
    }
  },

  setCloudSyncEnabled: async (userId: string | null, enabled: boolean) => {
    const normalizedUserId = userId && userId.trim().length > 0 ? userId.trim() : null;
    if (!normalizedUserId) {
      return { ok: false, error: '请先登录用户账号后再配置云同步' };
    }

    try {
      const updated = await gamingCloudSyncService.updateSettings(normalizedUserId, enabled);
      set({
        isCloudSyncEnabled: updated.enabled,
        lastCloudSyncedAt: updated.lastSyncedAt ? Math.floor(new Date(updated.lastSyncedAt).getTime() / 1000) : null,
        cloudSyncError: null,
        cloudSyncNotice: enabled ? '已开启跨设备云同步（平台 API Key 仍保留在本机安全存储）' : '已关闭云同步，游戏数据仅保留在本机 SQLite',
      });
      return { ok: true };
    } catch (err: unknown) {
      const message = extractErrorMessage(err, '更新云同步设置失败');
      set({ cloudSyncError: message });
      return { ok: false, error: message };
    }
  },

  syncCloud: async (userId: string | null) => {
    const normalizedUserId = userId && userId.trim().length > 0 ? userId.trim() : null;
    if (!normalizedUserId) {
      return { ok: false, error: '请先登录用户账号' };
    }
    if (get().isSyncingCloud) {
      return { ok: false, error: '正在进行云同步，请稍候' };
    }

    set({ isSyncingCloud: true, cloudSyncError: null, cloudSyncNotice: null });

    try {
      const result = await gamingCloudSyncService.sync(normalizedUserId);
      if (!result.synced) {
        set({
          isSyncingCloud: false,
          cloudSyncError: result.error ?? '云端同步未完成',
        });
        return { ok: false, error: result.error };
      }

      // 同步成功后刷新本地数据视图
      const refreshed = await getGamingRepository().getOverview(normalizedUserId);
      set({
        data: refreshed,
        status: 'ready',
        isSyncingCloud: false,
        isCloudSyncEnabled: true,
        lastCloudSyncedAt: result.lastSyncedAt,
        cloudSyncError: null,
        cloudSyncNotice: `云同步完成：已从云端拉取/恢复 ${result.pulledCount} 条，已向云端推送 ${result.pushedCount} 条`,
      });

      return { ok: true, result };
    } catch (err: unknown) {
      const message = extractErrorMessage(err, '执行云同步失败');
      set({
        isSyncingCloud: false,
        cloudSyncError: message,
      });
      return { ok: false, error: message };
    }
  },

  setActiveView: (view) => set({ activeView: view }),
  setSelectedPlatform: (platform) => set({ selectedPlatform: platform }),
  setShowExcludedAndNonGames: (show) => set({ showExcludedAndNonGames: show }),
  setLibrarySearch: (q) => set({ librarySearch: q }),
  setLibraryOwnershipFilter: (filter) => set({ libraryOwnershipFilter: filter }),
  setLibraryPlayStateFilter: (filter) => set({ libraryPlayStateFilter: filter }),
  clearSaveFeedback: () => set({ saveError: null, lastSavedMessage: null }),
  clearSteamFeedback: () => set({ steamError: null, steamNotice: null }),
  dismissSteamNotice: (notice) => {
    if (get().steamNotice === notice) set({ steamNotice: null });
  },
  clearCloudSyncFeedback: () => set({ cloudSyncError: null, cloudSyncNotice: null }),

  resetStoreForTests: () => {
    loadEpoch++;
    pendingOverview = undefined;
    set({
      activeUserId: null,
      activeProfileId: null,
      status: 'idle',
      loadError: null,
      isSaving: false,
      saveError: null,
      lastSavedMessage: null,
      isSyncingSteam: false,
      isUpdatingSteamAuth: false,
      steamError: null,
      steamNotice: null,
      isCloudSyncEnabled: false,
      isSyncingCloud: false,
      cloudSyncError: null,
      cloudSyncNotice: null,
      lastCloudSyncedAt: null,
      data: null,
      activeView: 'overview',
      selectedPlatform: 'all',
      showExcludedAndNonGames: false,
      librarySearch: '',
      libraryOwnershipFilter: 'all',
      libraryPlayStateFilter: 'all',
    });
  },
}));
