/** 封装游戏模块对 Tauri 命令和本机仓库的访问。 */

import { isTauriEnvironment } from '@/shared/tauriEnvironment';
import { invoke } from '@tauri-apps/api/core';
import type { GamingCloudSyncBundle } from '@personal-hub/contracts';
import type { GamePlatform, PlaytimeSnapshot } from './platformAdapter';
import { summarizeLatestPlaytime, type GameCategory, type GamingPlatformEntry } from './playtimeStats';
import type { OwnershipStatus } from './platformCatalog';
import type { LibraryImportSource } from './providerLibraryImport';

export interface GamingPlatformInfo {
  id: GamePlatform;
  displayName: string;
}

export type SteamWebAccess = { steamId?: string; apiKey: string };

export interface SteamConnectionStatus {
  connected: boolean;
  accountId: string | null;
  steamId: string | null;
  hasApiKey: boolean;
  disconnectedAt: number | null;
  lastSyncedAt: number | null;
  lastAttemptAt: number | null;
  lastSyncStatus: 'never' | 'succeeded' | 'failed';
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  credentialStorageName: string;
}

export interface SteamSyncResult {
  syncedAt: number;
  totalItems: number;
  gameItems: number;
  zeroPlaytimeGames: number;
  softwareItems: number;
  overlapPreservedGames: number;
  connection: SteamConnectionStatus;
}

export interface GamingEntryRecord {
  id: string;
  gameId: string;
  title: string;
  platformId: GamePlatform;
  accountId: string;
  externalGameId: string;
  preferredSource: string;
  category: GameCategory;
  excluded: boolean;
  ownershipStatus: OwnershipStatus;
  librarySource: string;
  coverUrl: string | null;
  playtimeKnown: boolean;
  lastSyncedAt: number | null;
  latestManualPlayedDate: string | null;
  manualLogCount: number;
  sessionCount: number;
  installDir?: string | null;
  executablePath?: string | null;
  trackerEnabled?: boolean;
  trackerProcessName?: string | null;
}

export interface ManualPlaytimeLogRecord {
  id: string;
  entryId: string;
  gameId: string;
  title: string;
  platformId: GamePlatform;
  playedDate: string;
  durationSeconds: number;
  originalUnit: 'seconds' | 'minutes';
  hasExplicitTimeRange: boolean;
  startedAt: number | null;
  endedAt: number | null;
  note: string | null;
  createdAt: number;
}

export interface PlaySessionRecord {
  entryId: string;
  source: string;
  sourceSessionId: string;
  startedAt: number;
  endedAt: number;
  durationSeconds: number;
  precision: 'process_runtime' | 'confirmed_play' | 'user_reported';
}

export interface GamingProfileData {
  profileId: string;
  schemaVersion: number;
  platforms: GamingPlatformInfo[];
  entries: GamingEntryRecord[];
  snapshots: PlaytimeSnapshot[];
  manualLogs: ManualPlaytimeLogRecord[];
  sessions: PlaySessionRecord[];
  steamConnection: SteamConnectionStatus;
}

export interface AddManualRecordInput {
  entryId?: string | null;
  title: string;
  platformId: GamePlatform;
  playedDate: string;
  durationSeconds: number;
  originalUnit: 'minutes' | 'seconds';
  startedAt?: number | null;
  endedAt?: number | null;
  category?: GameCategory;
  excluded?: boolean;
  ownershipStatus?: OwnershipStatus;
  note?: string | null;
}

export interface AddLibraryGameInput {
  title: string;
  platformId: GamePlatform;
  ownershipStatus: OwnershipStatus;
  category?: GameCategory;
  excluded?: boolean;
}

export interface LibraryGameAddedResult {
  entryId: string;
  gameId: string;
  ownershipStatus: OwnershipStatus;
  playtimeKnown: boolean;
}

export interface ManualRecordSavedResult {
  logId: string;
  entryId: string;
  gameId: string;
  savedAsSession: boolean;
  lifetimeSeconds: number;
}

export interface ImportLibraryItemInput {
  title: string;
  platformId: GamePlatform;
  ownershipStatus: OwnershipStatus;
  lifetimeSeconds: number | null;
  originalUnit?: 'minutes' | 'seconds' | null;
  externalGameId?: string | null;
  category?: GameCategory;
  excluded?: boolean;
  lastPlayedAt?: number | null;
}

export interface BatchImportLibraryResult {
  importedAt: number;
  insertedCount: number;
  duplicateCount: number;
  invalidCount: number;
}

export interface ScannedGameCandidate {
  title: string;
  platformId: GamePlatform;
  externalGameId: string | null;
  installDir: string | null;
  executablePath: string | null;
  manifestSource: string;
  alreadyInLibrary: boolean;
}

export interface ScanLocalGamesResult {
  scannedAt: number;
  items: ScannedGameCandidate[];
  totalFound: number;
  newFound: number;
}

export interface ImportInstalledGameInput {
  title: string;
  platformId: GamePlatform;
  externalGameId?: string | null;
  installDir?: string | null;
  executablePath?: string | null;
  category?: GameCategory;
  excluded?: boolean;
}

export interface BatchImportInstalledResult {
  importedAt: number;
  insertedCount: number;
  duplicateCount: number;
}

export interface ProcessTrackingConfig {
  entryId: string;
  enabled: boolean;
  processName: string;
  executablePath: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SetProcessTrackingInput {
  entryId: string;
  enabled: boolean;
  processName: string;
  executablePath?: string | null;
}

export interface GamingCloudRestoreResult {
  restoredEntries: number;
  restoredAccounts: number;
  restoredSessions: number;
  updatedEntries: number;
}

export interface GamingRepositoryPort {
  getOverview(userId: string | null): Promise<GamingProfileData>;
  addManualRecord(userId: string | null, input: AddManualRecordInput): Promise<ManualRecordSavedResult>;
  addManualLibraryGame(userId: string | null, input: AddLibraryGameInput): Promise<LibraryGameAddedResult>;
  importLibraryEntries(
    userId: string | null,
    items: ImportLibraryItemInput[],
    source?: LibraryImportSource
  ): Promise<BatchImportLibraryResult>;
  scanLocalInstalledGames(userId: string | null): Promise<ScanLocalGamesResult>;
  importInstalledEntries(
    userId: string | null,
    items: ImportInstalledGameInput[]
  ): Promise<BatchImportInstalledResult>;
  setProcessTrackingConfig(
    userId: string | null,
    input: SetProcessTrackingInput
  ): Promise<ProcessTrackingConfig>;
  recordProcessSession(
    userId: string | null,
    entryId: string,
    startedAt: number,
    endedAt: number
  ): Promise<void>;
  updateGameClassification(
    userId: string | null,
    gameId: string,
    category: GameCategory,
    excluded: boolean
  ): Promise<void>;
  deleteManualRecord(userId: string | null, logId: string): Promise<void>;
  connectSteam(userId: string | null, web?: SteamWebAccess): Promise<SteamConnectionStatus>;
  syncSteam(userId: string | null): Promise<SteamSyncResult>;
  disconnectSteam(userId: string | null): Promise<SteamConnectionStatus>;
  setActiveUser?(userId: string | null): Promise<void>;
  exportCloudBundle?(userId: string | null): Promise<GamingCloudSyncBundle>;
  restoreCloudBundle?(
    userId: string | null,
    bundle: GamingCloudSyncBundle
  ): Promise<GamingCloudRestoreResult>;
}

export function createEmptySteamConnectionStatus(
  storageName = 'Windows 凭据管理器'
): SteamConnectionStatus {
  return {
    connected: false,
    accountId: null,
    steamId: null,
    hasApiKey: false,
    disconnectedAt: null,
    lastSyncedAt: null,
    lastAttemptAt: null,
    lastSyncStatus: 'never',
    lastErrorCode: null,
    lastErrorMessage: null,
    credentialStorageName: storageName,
  };
}

export function resolveGamingProfileId(userId?: string | null): string {
  const trimmed = typeof userId === 'string' ? userId.trim() : '';
  return trimmed.length > 0 ? `user:${trimmed}` : 'guest';
}

export async function fetchXboxTitleHistory(apiKey: string): Promise<unknown> {
  if (!isTauriEnvironment('global-runtime')) throw new Error('请在 Personal Hub 桌面客户端读取 Xbox 记录。');
  try {
    return await invoke('gaming_preview_xbox_history', { apiKey });
  } catch (err) {
    throw new Error(formatInvokeError(err), { cause: err });
  }
}

function formatInvokeError(err: unknown): string {
  if (typeof err === 'string' && err.trim().length > 0) return err.trim();
  if (err instanceof Error && err.message.trim().length > 0) return err.message.trim();
  return '本地 SQLite 仓储访问失败，请重试';
}

export async function getGamingPlaytimeSeconds(userId: string | null): Promise<number> {
  if (!isTauriEnvironment('global-runtime')) throw new Error('请在桌面客户端查看全平台累计时长');
  try {
    const entries = await invoke<(GamingPlatformEntry & { snapshot: PlaytimeSnapshot | null })[]>(
      'gaming_get_playtime_summary',
      { userId: userId?.trim() || null }
    );
    const latest = new Map<string, PlaytimeSnapshot>();
    for (const entry of entries) {
      if (entry.snapshot) latest.set(entry.id, entry.snapshot);
    }
    return summarizeLatestPlaytime(entries, latest).lifetimeSeconds;
  } catch (err) {
    throw new Error(formatInvokeError(err), { cause: err });
  }
}

export const tauriGamingRepository: GamingRepositoryPort = {
  async getOverview(userId: string | null): Promise<GamingProfileData> {
    if (!isTauriEnvironment('global-runtime')) {
      throw new Error('当前环境未连接 Tauri 本地 SQLite 仓储，请在桌面客户端中打开游戏生涯');
    }
    try {
      return await invoke<GamingProfileData>('gaming_get_overview', {
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
      });
    } catch (err) {
      throw new Error(formatInvokeError(err), { cause: err });
    }
  },

  async addManualRecord(
    userId: string | null,
    input: AddManualRecordInput
  ): Promise<ManualRecordSavedResult> {
    if (!isTauriEnvironment('global-runtime')) {
      throw new Error('当前环境未连接 Tauri 本地 SQLite 仓储，无法保存手动补录');
    }
    try {
      return await invoke<ManualRecordSavedResult>('gaming_add_manual_record', {
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
        input: {
          entryId: input.entryId ?? null,
          title: input.title,
          platformId: input.platformId,
          playedDate: input.playedDate,
          durationSeconds: input.durationSeconds,
          originalUnit: input.originalUnit,
          startedAt: input.startedAt ?? null,
          endedAt: input.endedAt ?? null,
          category: input.category ?? null,
          excluded: input.excluded ?? null,
          ownershipStatus: input.ownershipStatus ?? null,
          note: input.note ?? null,
        },
      });
    } catch (err) {
      throw new Error(formatInvokeError(err), { cause: err });
    }
  },

  async addManualLibraryGame(
    userId: string | null,
    input: AddLibraryGameInput
  ): Promise<LibraryGameAddedResult> {
    if (!isTauriEnvironment('global-runtime')) {
      throw new Error('当前环境未连接 Tauri 本地 SQLite 仓储，无法添加到游戏库');
    }
    try {
      return await invoke<LibraryGameAddedResult>('gaming_add_manual_library_game', {
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
        input: {
          title: input.title,
          platformId: input.platformId,
          ownershipStatus: input.ownershipStatus,
          category: input.category ?? null,
          excluded: input.excluded ?? null,
        },
      });
    } catch (err) {
      throw new Error(formatInvokeError(err), { cause: err });
    }
  },

  async importLibraryEntries(
    userId: string | null,
    items: ImportLibraryItemInput[],
    source?: LibraryImportSource
  ): Promise<BatchImportLibraryResult> {
    if (!isTauriEnvironment('global-runtime')) {
      throw new Error('当前环境未连接 Tauri 本地 SQLite 仓储，无法执行游戏库批量导入');
    }
    try {
      return await invoke<BatchImportLibraryResult>('gaming_import_library_entries', {
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
        source: source ?? null,
        items: items.map((item) => ({
          title: item.title,
          platformId: item.platformId,
          ownershipStatus: item.ownershipStatus,
          lifetimeSeconds: item.lifetimeSeconds ?? null,
          originalUnit: item.originalUnit ?? null,
          externalGameId: item.externalGameId ?? null,
          category: item.category ?? null,
          excluded: item.excluded ?? null,
          lastPlayedAt: item.lastPlayedAt ?? null,
        })),
      });
    } catch (err) {
      throw new Error(formatInvokeError(err), { cause: err });
    }
  },

  async scanLocalInstalledGames(userId: string | null): Promise<ScanLocalGamesResult> {
    if (!isTauriEnvironment('global-runtime')) {
      throw new Error('当前环境未连接 Tauri 本机清单扫描器，请在桌面客户端中执行扫描');
    }
    try {
      return await invoke<ScanLocalGamesResult>('gaming_scan_installed_games', {
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
      });
    } catch (err) {
      throw new Error(formatInvokeError(err), { cause: err });
    }
  },

  async importInstalledEntries(
    userId: string | null,
    items: ImportInstalledGameInput[]
  ): Promise<BatchImportInstalledResult> {
    if (!isTauriEnvironment('global-runtime')) {
      throw new Error('当前环境未连接 Tauri 本地 SQLite 仓储，无法执行已安装游戏入库');
    }
    try {
      return await invoke<BatchImportInstalledResult>('gaming_import_installed_entries', {
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
        items: items.map((item) => ({
          title: item.title,
          platformId: item.platformId,
          externalGameId: item.externalGameId ?? null,
          installDir: item.installDir ?? null,
          executablePath: item.executablePath ?? null,
          category: item.category ?? null,
          excluded: item.excluded ?? null,
        })),
      });
    } catch (err) {
      throw new Error(formatInvokeError(err), { cause: err });
    }
  },

  async setProcessTrackingConfig(
    userId: string | null,
    input: SetProcessTrackingInput
  ): Promise<ProcessTrackingConfig> {
    if (!isTauriEnvironment('global-runtime')) {
      throw new Error('当前环境未连接 Tauri 本地配置仓储，无法更新进程追踪设置');
    }
    try {
      return await invoke<ProcessTrackingConfig>('gaming_set_process_tracking_config', {
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
        input,
      });
    } catch (err) {
      throw new Error(formatInvokeError(err), { cause: err });
    }
  },

  async recordProcessSession(
    userId: string | null,
    entryId: string,
    startedAt: number,
    endedAt: number
  ): Promise<void> {
    if (!isTauriEnvironment('global-runtime')) {
      throw new Error('当前环境未连接 Tauri 本地会话仓储，无法记录进程会话');
    }
    try {
      await invoke<void>('gaming_record_process_session', {
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
        entryId,
        startedAt,
        endedAt,
      });
    } catch (err) {
      throw new Error(formatInvokeError(err), { cause: err });
    }
  },

  async updateGameClassification(
    userId: string | null,
    gameId: string,
    category: GameCategory,
    excluded: boolean
  ): Promise<void> {
    if (!isTauriEnvironment('global-runtime')) {
      throw new Error('当前环境未连接 Tauri 本地 SQLite 仓储，无法更新分类与排除状态');
    }
    try {
      await invoke<void>('gaming_update_game_classification', {
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
        gameId,
        category,
        excluded,
      });
    } catch (err) {
      throw new Error(formatInvokeError(err), { cause: err });
    }
  },

  async deleteManualRecord(userId: string | null, logId: string): Promise<void> {
    if (!isTauriEnvironment('global-runtime')) {
      throw new Error('当前环境未连接 Tauri 本地 SQLite 仓储，无法删除补录记录');
    }
    try {
      await invoke<void>('gaming_delete_manual_record', {
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
        logId,
      });
    } catch (err) {
      throw new Error(formatInvokeError(err), { cause: err });
    }
  },

  async connectSteam(
    userId: string | null, web?: SteamWebAccess
  ): Promise<SteamConnectionStatus> {
    if (!isTauriEnvironment('global-runtime')) {
      throw new Error('当前环境未连接 Steam 客户端，请在桌面客户端中连接 Steam');
    }
    try {
      return await invoke<SteamConnectionStatus>('gaming_connect_steam', {
        apiKey: web?.apiKey ?? null,
        steamId: web?.steamId ?? null,
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
      });
    } catch (err) {
      throw new Error(formatInvokeError(err), { cause: err });
    }
  },

  async syncSteam(userId: string | null): Promise<SteamSyncResult> {
    if (!isTauriEnvironment('global-runtime')) {
      throw new Error('当前环境未连接 Tauri 本地数据库与网络能力，请在桌面客户端中同步 Steam');
    }
    try {
      return await invoke<SteamSyncResult>('gaming_sync_steam', {
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
      });
    } catch (err) {
      throw new Error(formatInvokeError(err), { cause: err });
    }
  },

  async disconnectSteam(userId: string | null): Promise<SteamConnectionStatus> {
    if (!isTauriEnvironment('global-runtime')) {
      throw new Error('当前环境未连接 Steam 客户端，无法断开 Steam 连接');
    }
    try {
      return await invoke<SteamConnectionStatus>('gaming_disconnect_steam', {
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
      });
    } catch (err) {
      throw new Error(formatInvokeError(err), { cause: err });
    }
  },

  async setActiveUser(userId: string | null): Promise<void> {
    if (!isTauriEnvironment('global-runtime')) return;
    try {
      await invoke<void>('gaming_set_active_user', {
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
      });
    } catch (err) {
      console.warn('Failed to set active tracking user:', err);
    }
  },

  async exportCloudBundle(userId: string | null): Promise<GamingCloudSyncBundle> {
    if (!isTauriEnvironment('global-runtime')) {
      throw new Error('当前环境未连接 Tauri 本地数据库，无法导出云同步数据包');
    }
    try {
      return await invoke<GamingCloudSyncBundle>('gaming_export_cloud_bundle', {
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
      });
    } catch (err) {
      throw new Error(formatInvokeError(err), { cause: err });
    }
  },

  async restoreCloudBundle(
    userId: string | null,
    bundle: GamingCloudSyncBundle
  ): Promise<GamingCloudRestoreResult> {
    if (!isTauriEnvironment('global-runtime')) {
      throw new Error('当前环境未连接 Tauri 本地数据库，无法恢复云同步数据包');
    }
    try {
      return await invoke<GamingCloudRestoreResult>('gaming_restore_cloud_bundle', {
        userId: userId && userId.trim().length > 0 ? userId.trim() : null,
        bundle,
      });
    } catch (err) {
      throw new Error(formatInvokeError(err), { cause: err });
    }
  },
};

let activeRepository: GamingRepositoryPort = tauriGamingRepository;

export function getGamingRepository(): GamingRepositoryPort {
  return activeRepository;
}

export function setGamingRepositoryForTests(repo: GamingRepositoryPort | null): void {
  activeRepository = repo ?? tauriGamingRepository;
}
