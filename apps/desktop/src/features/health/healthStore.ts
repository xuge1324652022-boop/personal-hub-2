/** 管理健康记录的账号范围、本机保存、云端变更队列和 Suunto 导入。 */

import { createUuidV4 } from '@/shared/uuid';
import { formatLocalPersistError } from '../../shared/storageErrors';
import { create } from 'zustand';
import {
  AllDayHrSample,
  DailyActivityRecord,
  DailyActivityRecordSchema,
  HabitCategory,
  HabitDefinition,
  HabitDefinitionSchema,
  HabitLog,
  HabitLogSchema,
  HealthGoals,
  HealthGoalsSchema,
  RecoveryRecord,
  RecoveryRecordSchema,
  SleepRecord,
  SleepRecordSchema,
  WeightRecord,
  WeightRecordSchema,
  WorkoutGpsTrack,
  WorkoutRecord,
  WorkoutRecordSchema,
  WorkoutSportType,
} from '@personal-hub/contracts';
import { getSafeStorage } from '@/shared/safeStorage';
import { getLocalIsoDate } from '@/shared/dateTime';
import {
  authorizeSuuntoAccount,
  cancelPendingSuuntoAuthorization,
  completeSuuntoAuthorizationFromUrl,
  disconnectSuuntoAccount,
  getSuuntoConnectionState,
  SuuntoConnectionState,
} from '@/features/mcp/suuntoAuthCoordinator';
import { SUUNTO_CHINA_MCP_URL } from '@/features/mcp/oauth2Pkce';
import type { McpHttpTransport } from '@/features/mcp/mcpTransport';
import type { SuuntoSyncDiagnostics } from './suuntoMcpAdapter';
import { computeTrackDurationSeconds } from './gpsTrackParser';
import {
  dailyActivityContentMatches,
  dailyActivityIdentityKey,
  deleteCloudHealthRow,
  fetchAllDailyActivities,
  fetchCloudHealthSnapshot,
  fetchDailyActivityDeletions,
  pushDailyActivityChanges,
  pushHealthChangesToCloud,
  type CloudHealthSnapshot,
  type DailyActivitySyncOperation,
} from './healthSyncService';
import type { HealthWindowDays } from './healthAnalytics';
import {
  createDefaultSportArchives,
  ExternalSportArchives,
  KeepHistoricalArchive,
  normalizeSportArchives,
  SuuntoHistoricalBaseline,
} from './sportArchiveConfig';
import {
  createDefaultDailyActivitySyncState,
  normalizeDailyActivitySyncState,
  queueDailyActivityChange,
  type DailyActivitySyncState,
} from './dailyActivitySyncState';

export { createDefaultDailyActivitySyncState } from './dailyActivitySyncState';
export type { DailyActivityBaseline, DailyActivityPendingChange, DailyActivitySyncState } from './dailyActivitySyncState';

export type HealthCloudSyncStatus =
  | 'local_only'
  | 'synced'
  | 'syncing'
  | 'schema_pending'
  | 'error';

export interface PersistedHealthData {
  workouts: WorkoutRecord[];
  sleepRecords: SleepRecord[];
  recoveryRecords: RecoveryRecord[];
  dailyActivities: DailyActivityRecord[];
  /** 兼容旧版的本地删除标记；新版以 dailyActivitySync.pending 与云端墓碑为准 */
  deletedDailyActivityKeys: string[];
  dailyActivitySync: DailyActivitySyncState;
  weightRecords: WeightRecord[];
  habits: HabitDefinition[];
  habitLogs: HabitLog[];
  healthGoals: HealthGoals;
  aiHealthSharingEnabled: boolean;
  lastSuuntoSyncAt: string | null;
  lastDiagnostics: SuuntoSyncDiagnostics | null;
  sportArchives: ExternalSportArchives;
}

export interface ManualWorkoutInput {
  sportType: WorkoutSportType;
  title: string;
  localDate?: string;
  durationMinutes: number | null;
  distanceKm?: number | null;
  avgHrBpm?: number | null;
  maxHrBpm?: number | null;
  minHrBpm?: number | null;
  caloriesKcal?: number | null;
  ascentMeters?: number | null;
  trainingLoad?: number | null;
  isCommute?: boolean;
  gpsTrack?: WorkoutGpsTrack | null;
  notes?: string | null;
}

export interface ManualSleepInput {
  date: string;
  isNap?: boolean;
  durationMinutes: number | null;
  deepSleepMinutes?: number | null;
  remSleepMinutes?: number | null;
  lightSleepMinutes?: number | null;
  awakeMinutes?: number | null;
  sleepScore?: number | null;
  hrvMs?: number | null;
  avgHrBpm?: number | null;
  minHrBpm?: number | null;
  quality?: number | null;
  notes?: string | null;
}

export interface UpsertDailyActivityInput {
  id?: string;
  date: string;
  steps?: number | null;
  caloriesKcal?: number | null;
  stepsGoal?: number | null;
  caloriesGoalKcal?: number | null;
  commuteMinutes?: number | null;
  commuteDistanceKm?: number | null;
  notes?: string | null;
}

export interface UpsertRecoveryInput {
  id?: string;
  date: string;
  recoveryScore?: number | null;
  resourcesPercent?: number | null;
  restingHrBpm?: number | null;
  allDayHrMinBpm?: number | null;
  allDayHrMaxBpm?: number | null;
  allDayHrAvgBpm?: number | null;
  daytimeMinHrBpm?: number | null;
  allDayHrSamples?: AllDayHrSample[];
  hrvMs?: number | null;
  hrvBaselineMs?: number | null;
  ctl?: number | null;
  atl?: number | null;
  tsb?: number | null;
  readinessLabel?: string | null;
  notes?: string | null;
}

interface HealthState extends PersistedHealthData {
  activeUserId: string | null;
  syncEpoch: number;
  selectedDaysWindow: HealthWindowDays;
  cloudSyncStatus: HealthCloudSyncStatus;
  lastSyncError: string | null;
  suuntoConnection: SuuntoConnectionState;
  isAuthorizingSuunto: boolean;
  isSyncingSuunto: boolean;
  suuntoAuthError: string | null;
  suuntoSyncMessage: string | null;
  localPersistError: string | null;

  initializeForUser: (userId: string | null) => Promise<void>;
  setSelectedDaysWindow: (days: HealthWindowDays) => void;
  setAiHealthSharingEnabled: (enabled: boolean) => { success: boolean; error?: string };
  updateHealthGoals: (goals: Partial<HealthGoals>) => { success: boolean; error?: string };
  updateSportArchives: (patch: {
    keep?: Partial<KeepHistoricalArchive>;
    suuntoBaseline?: Partial<SuuntoHistoricalBaseline>;
    lastFullSuuntoBackfillAt?: string | null;
  }) => { success: boolean; error?: string };
  retryLocalPersist: () => { success: boolean; error?: string };

  // Suunto OAuth + MCP 同步
  refreshSuuntoConnection: () => Promise<SuuntoConnectionState>;
  connectSuuntoOAuth: (options?: {
    manualClientId?: string;
    transport?: McpHttpTransport;
    onAuthorizationOpened?: (info: { authorizationUrl: string; redirectUri: string }) => void;
  }) => Promise<{ success: boolean; error?: string }>;
  completeSuuntoCallbackUrl: (
    callbackUrlOrQuery: string,
    transport?: McpHttpTransport
  ) => Promise<{ success: boolean; error?: string }>;
  cancelSuuntoAuth: () => Promise<void>;
  disconnectSuunto: () => Promise<void>;
  syncFromSuunto: (options?: {
    days?: number;
    workoutDays?: number;
    todayIsoDate?: string;
    timezoneOffset?: string;
    transport?: McpHttpTransport;
    silent?: boolean;
  }) => Promise<{ success: boolean; count?: number; error?: string }>;
  syncAllHistoryFromSuunto: (options?: {
    years?: number;
    transport?: McpHttpTransport;
  }) => Promise<{ success: boolean; count?: number; error?: string }>;
  autoSyncSuuntoIfNeeded: () => Promise<void>;

  // 手动记录、编辑与习惯管理
  importStrava: (userId: string, records: WorkoutRecord[]) => Promise<number>;
  addManualWorkout: (
    input: ManualWorkoutInput
  ) => Promise<{ success: boolean; record?: WorkoutRecord; error?: string }>;
  updateWorkout: (
    id: string,
    patch: Partial<ManualWorkoutInput>
  ) => Promise<{ success: boolean; record?: WorkoutRecord; error?: string }>;
  attachGpsTrackToWorkout: (
    id: string,
    gpsTrack: WorkoutGpsTrack
  ) => Promise<{ success: boolean; record?: WorkoutRecord; error?: string }>;
  deleteWorkout: (id: string) => Promise<{ success: boolean; error?: string }>;

  addManualSleep: (
    input: ManualSleepInput
  ) => Promise<{ success: boolean; record?: SleepRecord; error?: string }>;
  updateSleep: (
    id: string,
    patch: Partial<ManualSleepInput>
  ) => Promise<{ success: boolean; record?: SleepRecord; error?: string }>;
  deleteSleep: (id: string) => Promise<{ success: boolean; error?: string }>;

  upsertDailyActivity: (
    input: UpsertDailyActivityInput
  ) => { success: boolean; record?: DailyActivityRecord; error?: string };
  deleteDailyActivity: (id: string) => { success: boolean; error?: string };
  /** 把本机已有的每日活动补传到云端，并重试未成功的删除（幂等，可重复调用） */
  backfillDailyActivitiesToCloud: () => Promise<{
    success: boolean;
    synced: boolean;
    error?: string;
  }>;
  /** 显式解决每日活动版本冲突：保留本机覆盖云端，或放弃本机修改采用云端新版 */
  resolveDailyActivityConflict: (
    key: string,
    strategy: 'keep_local' | 'accept_remote'
  ) => Promise<{
    success: boolean;
    synced: boolean;
    error?: string;
  }>;

  upsertRecoveryRecord: (
    input: UpsertRecoveryInput
  ) => Promise<{ success: boolean; record?: RecoveryRecord; error?: string }>;
  deleteRecoveryRecord: (id: string) => Promise<{ success: boolean; error?: string }>;

  addWeightRecord: (input: {
    weightKg: number;
    bodyFatPercent?: number | null;
    measuredAt?: string;
    notes?: string;
  }) => Promise<{ success: boolean; record?: WeightRecord; error?: string }>;
  updateWeightRecord: (
    id: string,
    patch: {
      weightKg?: number;
      bodyFatPercent?: number | null;
      measuredAt?: string;
      notes?: string | null;
    }
  ) => Promise<{ success: boolean; record?: WeightRecord; error?: string }>;
  deleteWeightRecord: (id: string) => Promise<{ success: boolean; error?: string }>;

  createHabit: (input: {
    name: string;
    category?: HabitCategory;
    targetPerWeek?: number;
    unitLabel?: string;
  }) => Promise<{ success: boolean; habit?: HabitDefinition; error?: string }>;
  archiveHabit: (id: string, archived?: boolean) => Promise<{ success: boolean; error?: string }>;
  deleteHabit: (id: string) => Promise<{ success: boolean; error?: string }>;
  toggleHabitCheckIn: (
    habitId: string,
    logDate?: string
  ) => Promise<{ success: boolean; completed?: boolean; error?: string }>;
}

const DEFAULT_HEALTH_GOALS: HealthGoals = {
  sleepTargetMinutes: null,
  dailyStepsGoal: null,
  dailyCaloriesGoalKcal: null,
  weeklyWorkoutMinutesGoal: null,
};

const DEFAULT_PERSISTED: PersistedHealthData = {
  workouts: [],
  sleepRecords: [],
  recoveryRecords: [],
  dailyActivities: [],
  deletedDailyActivityKeys: [],
  dailyActivitySync: createDefaultDailyActivitySyncState(),
  weightRecords: [],
  habits: [],
  habitLogs: [],
  healthGoals: { ...DEFAULT_HEALTH_GOALS },
  aiHealthSharingEnabled: false, // 严格默认关闭隐私共享开关
  lastSuuntoSyncAt: null,
  lastDiagnostics: null,
  sportArchives: createDefaultSportArchives(),
};

function getHealthStorageKey(userId: string | null): string {
  return `personal-hub:health-v1:${userId || 'guest'}`;
}

function getDefaultConnectionState(userId: string | null): SuuntoConnectionState {
  return {
    accountScope: (userId || 'guest').trim() || 'guest',
    endpointUrl: SUUNTO_CHINA_MCP_URL,
    isConnected: false,
    hasRefreshToken: false,
    clientIdPreview: null,
    scope: null,
    expiresAt: null,
    awaitingBrowserCallback: false,
    redirectUri: null,
    manualFallbackAvailable: false,
  };
}

export interface LocalPersistResult {
  success: boolean;
  error?: string;
  isQuotaExceeded?: boolean;
}

const describePersistError = (cause: unknown) => formatLocalPersistError(
  cause,
  '写入本机存储失败（存储配额不足 / QuotaExceededError）：当前改动仅暂存在内存，尚未保存至本机，重启后将会丢失。请清理缓存或较旧轨迹后点击“重试本地保存”。',
  (detail) => `写入本机存储失败（${detail}）：当前改动仅暂存在内存，尚未保存至本机，重启后将会丢失。请点击“重试本地保存”。`,
);

function saveHealthToStorage(
  userId: string | null,
  data: PersistedHealthData
): LocalPersistResult {
  try {
    if (import.meta.env?.VITE_PH_E2E === '1' && typeof window !== 'undefined' && (window as any).__MOCK_HEALTH_PERSIST_ERROR__) {
      throw new Error((window as any).__MOCK_HEALTH_PERSIST_ERROR__);
    }
    const storage = getSafeStorage();
    // 注意：仅持久化非涉密健康业务字段，OAuth Token 由 Windows 凭据管理器单独托管
    storage.setItem(getHealthStorageKey(userId), JSON.stringify(data));
    return { success: true };
  } catch (err) {
    console.warn('[HealthStore] 保存本地健康缓存失败:', err);
    const formatted = describePersistError(err);
    return {
      success: false,
      error: formatted.error,
      isQuotaExceeded: formatted.isQuotaExceeded,
    };
  }
}

function loadHealthFromStorage(userId: string | null): PersistedHealthData {
  try {
    const storage = getSafeStorage();
    const raw = storage.getItem(getHealthStorageKey(userId));
    if (!raw) {
      return {
        ...DEFAULT_PERSISTED,
        healthGoals: { ...DEFAULT_HEALTH_GOALS },
        sportArchives: createDefaultSportArchives(),
      };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedHealthData>;
    const parsedGoals = HealthGoalsSchema.safeParse(parsed.healthGoals || {});
    return {
      workouts: Array.isArray(parsed.workouts) ? parsed.workouts : [],
      sleepRecords: Array.isArray(parsed.sleepRecords) ? parsed.sleepRecords : [],
      recoveryRecords: Array.isArray(parsed.recoveryRecords) ? parsed.recoveryRecords : [],
      dailyActivities: Array.isArray(parsed.dailyActivities) ? parsed.dailyActivities : [],
      deletedDailyActivityKeys: Array.isArray(parsed.deletedDailyActivityKeys)
        ? parsed.deletedDailyActivityKeys.filter((key): key is string => typeof key === 'string')
        : [],
      dailyActivitySync: normalizeDailyActivitySyncState(parsed.dailyActivitySync),
      weightRecords: Array.isArray(parsed.weightRecords) ? parsed.weightRecords : [],
      habits: Array.isArray(parsed.habits) ? parsed.habits : [],
      habitLogs: Array.isArray(parsed.habitLogs) ? parsed.habitLogs : [],
      healthGoals: parsedGoals.success
        ? { ...DEFAULT_HEALTH_GOALS, ...parsedGoals.data }
        : { ...DEFAULT_HEALTH_GOALS },
      aiHealthSharingEnabled: Boolean(parsed.aiHealthSharingEnabled), // 默认 false
      lastSuuntoSyncAt:
        typeof parsed.lastSuuntoSyncAt === 'string' ? parsed.lastSuuntoSyncAt : null,
      lastDiagnostics: parsed.lastDiagnostics ?? null,
      sportArchives: normalizeSportArchives(parsed.sportArchives),
    };
  } catch {
    return {
      ...DEFAULT_PERSISTED,
      healthGoals: { ...DEFAULT_HEALTH_GOALS },
      sportArchives: createDefaultSportArchives(),
    };
  }
}

function mergeByKey<T>(
  existing: T[],
  incoming: T[],
  keyOf: (item: T) => string,
  sortFn: (a: T, b: T) => number
): T[] {
  const map = new Map<string, T>();
  for (const item of existing) {
    map.set(keyOf(item), item);
  }
  for (const item of incoming) {
    map.set(keyOf(item), item);
  }
  return Array.from(map.values()).sort(sortFn);
}

function isSameHealthContext(
  state: Pick<HealthState, 'syncEpoch' | 'activeUserId'>,
  expectedEpoch: number,
  expectedUserId: string | null
): boolean {
  return state.syncEpoch === expectedEpoch && state.activeUserId === expectedUserId;
}

function commitLocalSnapshot(
  get: () => HealthState,
  set: (partial: Partial<HealthState>) => void
): LocalPersistResult {
  const state = get();
  const res = saveHealthToStorage(state.activeUserId, {
    workouts: state.workouts,
    sleepRecords: state.sleepRecords,
    recoveryRecords: state.recoveryRecords,
    dailyActivities: state.dailyActivities,
    deletedDailyActivityKeys: state.deletedDailyActivityKeys,
    dailyActivitySync: state.dailyActivitySync,
    weightRecords: state.weightRecords,
    habits: state.habits,
    habitLogs: state.habitLogs,
    healthGoals: state.healthGoals,
    aiHealthSharingEnabled: state.aiHealthSharingEnabled,
    lastSuuntoSyncAt: state.lastSuuntoSyncAt,
    lastDiagnostics: state.lastDiagnostics,
    sportArchives: state.sportArchives,
  });

  if (!res.success) {
    set({ localPersistError: res.error || '写入本机存储失败' });
    return res;
  }

  if (state.localPersistError !== null) {
    set({ localPersistError: null });
  }
  return { success: true };
}

async function persistAndSyncRecord<TExtra extends Record<string, unknown>>(
  get: () => HealthState,
  set: (partial: Partial<HealthState>) => void,
  extraResult: TExtra,
  cloudPayload: Parameters<typeof pushHealthChangesToCloud>[0]
): Promise<TExtra & { success: boolean; error?: string }> {
  const persistRes = commitLocalSnapshot(get, set);
  await syncSingleEntityToCloud(get, set, cloudPayload);
  if (!persistRes.success) {
    return { ...extraResult, success: false, error: persistRes.error };
  }
  return { ...extraResult, success: true };
}

async function persistAndDeleteCloudRow(
  get: () => HealthState,
  set: (partial: Partial<HealthState>) => void,
  table: Parameters<typeof deleteCloudHealthRow>[0],
  id: string
): Promise<LocalPersistResult> {
  const persistRes = commitLocalSnapshot(get, set);
  const userId = get().activeUserId;
  if (userId) {
    await deleteCloudHealthRow(table, id, userId);
  }
  return persistRes;
}

const STALE_SYNC_ERROR = '账号已切换，已丢弃每日活动同步结果';

function isDailyActivitySyncBound(
  state: Pick<HealthState, 'syncEpoch' | 'activeUserId'>,
  expectedEpoch: number,
  expectedUserId: string | null
): boolean {
  return (
    Boolean(state.activeUserId) &&
    state.activeUserId !== 'guest' &&
    isSameHealthContext(state, expectedEpoch, expectedUserId)
  );
}

type DailyActivitySyncResult = { success: boolean; synced: boolean; error?: string };

// 用账号和同步纪元约束进行中的写入，切换账号后晚到的回执不能回写当前状态。
let dailyActivityReplayInFlight: {
  epoch: number;
  userId: string | null;
  promise: Promise<DailyActivitySyncResult>;
} | null = null;
let dailyActivityFollowUpTimer: ReturnType<typeof setTimeout> | null = null;

function clearDailyActivityFollowUpTimer(): void {
  if (dailyActivityFollowUpTimer !== null) {
    clearTimeout(dailyActivityFollowUpTimer);
    dailyActivityFollowUpTimer = null;
  }
}

function dailyActivityConflictMessage(key: string): string {
  return `每日活动版本冲突（${key}）：云端有新版，本机编辑已保留。请在「健康数据状态」中选择保留本机或采用云端新版。`;
}

/** 只提交尚能基于当前版本写入的变更；旧回执只确认当时发送的操作。 */
async function replayPendingDailyActivities(
  get: () => HealthState,
  set: (partial: Partial<HealthState>) => void,
  expectedEpoch: number,
  expectedUserId: string | null
): Promise<DailyActivitySyncResult> {
  if (dailyActivityReplayInFlight?.epoch === expectedEpoch &&
      dailyActivityReplayInFlight.userId === expectedUserId) {
    return dailyActivityReplayInFlight.promise;
  }
  clearDailyActivityFollowUpTimer();

  let shouldScheduleFollowUp = false;
  const run = async (): Promise<DailyActivitySyncResult> => {
    const state = get();
    if (!isDailyActivitySyncBound(state, expectedEpoch, expectedUserId)) {
      return { success: false, synced: false, error: STALE_SYNC_ERROR };
    }
    const syncState = state.dailyActivitySync;
    if (syncState.pending.length === 0) {
      if (!(state.cloudSyncStatus === 'schema_pending' && state.lastSyncError)) {
        set({ cloudSyncStatus: 'synced', lastSyncError: null });
      }
      return { success: true, synced: true, error: state.cloudSyncStatus === 'schema_pending' ? state.lastSyncError ?? undefined : undefined };
    }

    const ready = syncState.pending.filter((item) => !item.versionConflict);
    if (ready.length === 0) {
      const error = dailyActivityConflictMessage(syncState.pending[0].key);
      set({ cloudSyncStatus: 'error', lastSyncError: error });
      return { success: true, synced: false, error };
    }
    const sent = new Set(ready);
    const operations: DailyActivitySyncOperation[] = ready.map((item) => ({
      key: item.key,
      op: item.op,
      record: item.record,
      expectedVersion: syncState.baseline[item.key]?.version ?? 0,
    }));
    const receipt = await pushDailyActivityChanges(state.activeUserId!, operations, syncState.deviceId);
    const current = get();
    if (!isDailyActivitySyncBound(current, expectedEpoch, expectedUserId)) {
      return { success: false, synced: false, error: STALE_SYNC_ERROR };
    }

    const applied = new Map(receipt.applied.map((item) => [item.key, item]));
    const conflicts = new Set(receipt.failed.filter((item) => item.conflict).map((item) => item.key));
    const nextBaseline = { ...current.dailyActivitySync.baseline };
    for (const item of receipt.applied) {
      if (item.version > 0) {
        if (item.version >= (nextBaseline[item.key]?.version ?? 0)) {
          nextBaseline[item.key] = { version: item.version, updatedAt: item.syncedAt };
        }
      } else {
        delete nextBaseline[item.key];
      }
    }
    // 只确认这批实际发送的队列项；发送期间的新编辑仍留在队列。
    const confirmed = new Set<string>();
    const nextPending = current.dailyActivitySync.pending.flatMap((item) => {
      if (sent.has(item) && applied.has(item.key)) {
        confirmed.add(item.key);
        return [];
      }
      if (item.op === 'upsert' && conflicts.has(item.key)) {
        return [{ ...item, versionConflict: true }];
      }
      return [item];
    });
    const nextRecords = current.dailyActivities.map((record) => {
      const key = dailyActivityIdentityKey(record);
      const receiptItem = applied.get(key);
      if (!confirmed.has(key) || !receiptItem || receiptItem.version === 0) return record;
      return { ...record, version: receiptItem.version, syncedAt: receiptItem.syncedAt };
    });

    const conflict = nextPending.find((item) => item.versionConflict);
    const hasFreshPending =
      receipt.synced &&
      !receipt.schemaPending &&
      !receipt.deletionStateSchemaPending &&
      !conflict &&
      nextPending.some((item) => !item.versionConflict);
    const synced = receipt.synced && nextPending.length === 0;
    let status: HealthCloudSyncStatus = synced ? 'synced' : hasFreshPending ? 'syncing' : 'error';
    let lastSyncError: string | null = null;
    if (receipt.schemaPending) {
      status = 'schema_pending';
      lastSyncError = '云端每日活动迁移（00011/00012）尚未部署，变更已保留在本机待同步队列。';
    } else if (receipt.deletionStateSchemaPending) {
      status = 'schema_pending';
      lastSyncError = '云端删除状态表（00012）尚未部署，已删除记录可能在旧设备上重新出现。';
    } else if (conflict) {
      lastSyncError = dailyActivityConflictMessage(conflict.key);
    } else if (!synced && !hasFreshPending) {
      lastSyncError = receipt.error || '每日活动还有待同步变更，已保留在本机。';
    }
    shouldScheduleFollowUp = hasFreshPending;

    set({
      dailyActivities: nextRecords,
      dailyActivitySync: { ...current.dailyActivitySync, baseline: nextBaseline, pending: nextPending },
      deletedDailyActivityKeys: current.deletedDailyActivityKeys.filter((key) => !confirmed.has(key)),
      cloudSyncStatus: status,
      lastSyncError,
    });
    commitLocalSnapshot(get, set);
    return { success: true, synced, error: lastSyncError || undefined };
  };

  const promise = run().finally(() => {
    if (dailyActivityReplayInFlight?.promise === promise) dailyActivityReplayInFlight = null;
    // 只有成功回执之后仍有新变更时才续跑，错误和等待选择的冲突不会触发循环。
    if (shouldScheduleFollowUp) {
      clearDailyActivityFollowUpTimer();
      dailyActivityFollowUpTimer = setTimeout(() => {
        dailyActivityFollowUpTimer = null;
        if (!isDailyActivitySyncBound(get(), expectedEpoch, expectedUserId)) return;
        const stillReady = get().dailyActivitySync.pending.some((item) => !item.versionConflict);
        if (stillReady) {
          void replayPendingDailyActivities(get, set, expectedEpoch, expectedUserId);
        }
      }, 0);
      if (typeof dailyActivityFollowUpTimer === 'object' && 'unref' in dailyActivityFollowUpTimer) {
        (dailyActivityFollowUpTimer as { unref?: () => void }).unref?.();
      }
    }
  });
  dailyActivityReplayInFlight = { epoch: expectedEpoch, userId: expectedUserId, promise };
  return promise;
}

/**
 * 拉取后对账：待上传变更 > 本地基线 > 云端；只有确认需要补传的历史存量才入队，
 * 日常初始化不会把已经同步的整个缓存重新写回云端。
 */
async function reconcileDailyActivities(
  get: () => HealthState,
  set: (partial: Partial<HealthState>) => void,
  expectedEpoch: number,
  expectedUserId: string | null,
  cloud: CloudHealthSnapshot
): Promise<{ success: boolean; synced: boolean; error?: string }> {
  const state = get();
  if (!isDailyActivitySyncBound(state, expectedEpoch, expectedUserId)) {
    return { success: false, synced: false, error: STALE_SYNC_ERROR };
  }
  if (cloud.schemaPending || cloud.dailyActivitiesSchemaPending) {
    set({
      cloudSyncStatus: 'schema_pending',
      lastSyncError: '云端每日活动迁移（00011/00012）尚未部署，本机数据已保留并继续排队等待同步。',
    });
    return { success: true, synced: false };
  }

  const userId = state.activeUserId!;
  const deletions = await fetchDailyActivityDeletions(userId);
  if (!isDailyActivitySyncBound(get(), expectedEpoch, expectedUserId)) {
    return { success: false, synced: false, error: STALE_SYNC_ERROR };
  }
  const deletedKeys = new Set(
    deletions.schemaPending ? state.deletedDailyActivityKeys : deletions.keys
  );

  const current = get();
  const baseline = { ...current.dailyActivitySync.baseline };
  let syncState = { ...current.dailyActivitySync };
  const pendingMap = new Map(syncState.pending.map((item) => [item.key, item]));
  const cloudMap = new Map(
    cloud.dailyActivities.map((record) => [dailyActivityIdentityKey(record), record])
  );
  for (const key of deletedKeys) cloudMap.delete(key);

  const localMap = new Map(
    current.dailyActivities.map((record) => [dailyActivityIdentityKey(record), record])
  );

  // 1. 待上传变更优先：旧设备不得用缓存覆盖尚未上传的本地编辑
  // 2. 云端版本低于已确认基线：视为过期值，忽略
  const accepted = new Map<string, DailyActivityRecord>();
  for (const [key, remote] of cloudMap) {
    const base = baseline[key];
    const remoteVersion = remote.version ?? base?.version ?? 1;
    if (base && remoteVersion < base.version) continue;

    const pending = pendingMap.get(key);
    if (pending) {
      if (pending.op !== 'upsert') continue;
      if (pending.record && dailyActivityContentMatches(pending.record, remote)) {
        pendingMap.delete(key);
      } else {
        if (remoteVersion > (base?.version ?? 0)) {
          pendingMap.set(key, {
            ...pending,
            versionConflict: true,
            remoteConflictSnapshot: remote,
            remoteConflictVersion: remoteVersion,
          });
        }
        continue;
      }
    }
    accepted.set(key, remote);
    baseline[key] = {
      version: remote.version ?? base?.version ?? 1,
      updatedAt: remote.updatedAt || '',
    };
  }

  // 已同步记录被其它设备删除：本机不得保留，更不得重新上传
  for (const key of Array.from(localMap.keys())) {
    if (pendingMap.has(key)) continue;
    if (deletedKeys.has(key) || (baseline[key] && !cloudMap.has(key))) {
      localMap.delete(key);
      delete baseline[key];
    }
  }

  syncState = { ...syncState, pending: Array.from(pendingMap.values()) };

  // 升级前从未同步的历史存量：只做一次性补传；已被其它设备删除的键不复活
  if (!syncState.legacyBackfillDone) {
    for (const [key, record] of localMap) {
      if (baseline[key] || pendingMap.has(key) || deletedKeys.has(key)) continue;
      syncState = queueDailyActivityChange(syncState, key, 'upsert', record);
      pendingMap.set(key, syncState.pending[syncState.pending.length - 1]);
    }
    syncState = { ...syncState, legacyBackfillDone: true };
  }

  // 旧版本地删除标记升级为可同步的删除操作；重新录入会以 upsert 覆盖它
  for (const key of current.deletedDailyActivityKeys) {
    if (pendingMap.has(key) || localMap.has(key)) continue;
    syncState = queueDailyActivityChange(syncState, key, 'delete');
    pendingMap.set(key, syncState.pending[syncState.pending.length - 1]);
  }

  for (const [key, record] of accepted) {
    if (!pendingMap.has(key)) localMap.set(key, record);
  }

  set({
    dailyActivities: Array.from(localMap.values()).sort((a, b) => b.date.localeCompare(a.date)),
    dailyActivitySync: {
      ...syncState,
      baseline,
      lastPulledAt: new Date().toISOString(),
    },
  });
  commitLocalSnapshot(get, set);

  const replayResult = await replayPendingDailyActivities(
    get,
    set,
    expectedEpoch,
    expectedUserId
  );
  if (deletions.schemaPending && replayResult.synced && isSameHealthContext(get(), expectedEpoch, expectedUserId)) {
    set({
      cloudSyncStatus: 'schema_pending',
      lastSyncError: '云端删除状态表（00012）尚未部署，旧设备仍可能重新上传已删除记录。',
    });
  }
  return replayResult;
}

let healthEpochSeq = 1;

export const useHealthStore = create<HealthState>((set, get) => ({
  ...DEFAULT_PERSISTED,
  activeUserId: null,
  syncEpoch: 0,
  selectedDaysWindow: 7,
  cloudSyncStatus: 'local_only',
  lastSyncError: null,
  suuntoConnection: getDefaultConnectionState(null),
  isAuthorizingSuunto: false,
  isSyncingSuunto: false,
  suuntoAuthError: null,
  suuntoSyncMessage: null,
  localPersistError: null,

  initializeForUser: async (userId: string | null) => {
    clearDailyActivityFollowUpTimer();
    const epoch = healthEpochSeq++;
    const normalizedId = userId || null;
    const localData = loadHealthFromStorage(normalizedId);

    set({
      ...localData,
      activeUserId: normalizedId,
      syncEpoch: epoch,
      cloudSyncStatus: normalizedId ? 'syncing' : 'local_only',
      lastSyncError: null,
      suuntoConnection: getDefaultConnectionState(normalizedId),
      isAuthorizingSuunto: false,
      isSyncingSuunto: false,
      suuntoAuthError: null,
      suuntoSyncMessage: null,
      localPersistError: null,
    });

    const connState = await getSuuntoConnectionState(normalizedId);
    if (!isSameHealthContext(get(), epoch, normalizedId)) return;
    set({ suuntoConnection: connState });

    if (!normalizedId) return;

    try {
      const cloud = await fetchCloudHealthSnapshot(normalizedId);
      if (!isSameHealthContext(get(), epoch, normalizedId)) return;

      if (!cloud) {
        set({ cloudSyncStatus: 'local_only' });
        return;
      }

      if (cloud.schemaPending) {
        set({
          cloudSyncStatus: 'schema_pending',
          lastSyncError: '云端 00005_health_module.sql 迁移尚未应用，已继续使用本地加密/安全隔离存储。',
        });
        return;
      }

      const stateNow = get();
      const mergedWorkouts = mergeByKey(
        stateNow.workouts,
        cloud.workouts,
        (w) =>
          w.source !== 'manual' && w.externalId
            ? `${w.source}:${w.externalId}`
            : `id:${w.id}`,
        (a, b) => b.startedAt.localeCompare(a.startedAt)
      );
      const mergedSleep = mergeByKey(
        stateNow.sleepRecords,
        cloud.sleepRecords,
        (s) =>
          s.source === 'suunto_mcp' && s.externalId
            ? `${s.source}:${s.externalId}`
            : `id:${s.id}`,
        (a, b) => b.date.localeCompare(a.date)
      );
      const mergedRecovery = mergeByKey(
        stateNow.recoveryRecords,
        cloud.recoveryRecords,
        (r) => `${r.source}:${r.date}`,
        (a, b) => b.date.localeCompare(a.date)
      );
      const mergedWeights = mergeByKey(
        stateNow.weightRecords,
        cloud.weightRecords,
        (w) => w.id,
        (a, b) => b.measuredAt.localeCompare(a.measuredAt)
      );
      const mergedHabits = mergeByKey(
        stateNow.habits,
        cloud.habits,
        (h) => h.id,
        (a, b) => (a.createdAt || '').localeCompare(b.createdAt || '')
      );
      const mergedLogs = mergeByKey(
        stateNow.habitLogs,
        cloud.habitLogs,
        (l) => `${l.habitId}:${l.logDate}`,
        (a, b) => b.logDate.localeCompare(a.logDate)
      );

      set({
        workouts: mergedWorkouts,
        sleepRecords: mergedSleep,
        recoveryRecords: mergedRecovery,
        weightRecords: mergedWeights,
        habits: mergedHabits,
        habitLogs: mergedLogs,
        cloudSyncStatus: 'syncing',
        lastSyncError: null,
      });
      commitLocalSnapshot(get, set);

      // 每日活动单独对账：pending > 已确认基线 > 云端，避免旧缓存覆盖本地编辑或复活已删除记录
      await reconcileDailyActivities(get, set, epoch, normalizedId, cloud);
    } catch (err) {
      if (!isSameHealthContext(get(), epoch, normalizedId)) return;
      set({
        cloudSyncStatus: 'error',
        lastSyncError: err instanceof Error ? err.message : '拉取云端健康记录失败',
      });
    }
  },

  setSelectedDaysWindow: (days) => set({ selectedDaysWindow: days }),

  setAiHealthSharingEnabled: (enabled) => {
    set({ aiHealthSharingEnabled: Boolean(enabled) });
    return commitLocalSnapshot(get, set);
  },

  updateHealthGoals: (patch) => {
    const nextCandidate: HealthGoals = {
      ...get().healthGoals,
      ...patch,
    };
    const parsed = HealthGoalsSchema.safeParse(nextCandidate);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || '目标参数校验失败' };
    }
    set({ healthGoals: parsed.data });
    const persistRes = commitLocalSnapshot(get, set);
    if (!persistRes.success) {
      return { success: false, error: persistRes.error };
    }
    return { success: true };
  },

  updateSportArchives: (patch) => {
    const cur = get().sportArchives;
    const merged = normalizeSportArchives({
      keep: patch.keep ? { ...cur.keep, ...patch.keep } : cur.keep,
      suuntoBaseline: patch.suuntoBaseline
        ? { ...cur.suuntoBaseline, ...patch.suuntoBaseline }
        : cur.suuntoBaseline,
      lastFullSuuntoBackfillAt:
        patch.lastFullSuuntoBackfillAt !== undefined
          ? patch.lastFullSuuntoBackfillAt
          : cur.lastFullSuuntoBackfillAt,
    });
    set({ sportArchives: merged });
    const persistRes = commitLocalSnapshot(get, set);
    if (!persistRes.success) {
      return { success: false, error: persistRes.error };
    }
    return { success: true };
  },

  retryLocalPersist: () => commitLocalSnapshot(get, set),

  refreshSuuntoConnection: async () => {
    const state = get();
    const userId = state.activeUserId;
    const epoch = state.syncEpoch;
    const conn = await getSuuntoConnectionState(userId);
    if (isSameHealthContext(get(), epoch, userId)) {
      set({ suuntoConnection: conn });
    }
    return conn;
  },

  connectSuuntoOAuth: async (options) => {
    const scopeUser = get().activeUserId;
    const epoch = get().syncEpoch;
    set({
      isAuthorizingSuunto: true,
      suuntoAuthError: null,
      suuntoSyncMessage: null,
    });

    try {
      const conn = await authorizeSuuntoAccount({
        userId: scopeUser,
        manualClientId: options?.manualClientId,
        transport: options?.transport,
        onAuthorizationOpened: (info) => {
          if (isSameHealthContext(get(), epoch, scopeUser)) {
            set((prev) => ({
              suuntoConnection: {
                ...prev.suuntoConnection,
                awaitingBrowserCallback: true,
                redirectUri: info.redirectUri,
                manualFallbackAvailable: true,
              },
            }));
          }
          options?.onAuthorizationOpened?.(info);
        },
      });

      if (!isSameHealthContext(get(), epoch, scopeUser)) {
        return { success: false, error: '账号已切换，旧授权结果已忽略' };
      }

      set({
        suuntoConnection: conn,
        isAuthorizingSuunto: false,
        suuntoAuthError: null,
        suuntoSyncMessage: '已成功完成 Suunto OAuth 授权！正在准备同步您的运动与睡眠数据。',
      });
      return { success: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Suunto 账号授权失败';
      if (isSameHealthContext(get(), epoch, scopeUser)) {
        const conn = await getSuuntoConnectionState(scopeUser);
        if (!isSameHealthContext(get(), epoch, scopeUser)) {
          return { success: false, error: '账号已切换，旧授权异常已忽略' };
        }
        set({
          suuntoConnection: conn,
          isAuthorizingSuunto: false,
          suuntoAuthError: msg,
        });
      }
      return { success: false, error: msg };
    }
  },

  completeSuuntoCallbackUrl: async (callbackUrlOrQuery, transport) => {
    const scopeUser = get().activeUserId;
    const epoch = get().syncEpoch;
    set({ suuntoAuthError: null });

    try {
      const conn = await completeSuuntoAuthorizationFromUrl({
        userId: scopeUser,
        callbackUrlOrQuery,
        transport,
      });
      if (!isSameHealthContext(get(), epoch, scopeUser)) {
        return { success: false, error: '账号已切换' };
      }
      set({
        suuntoConnection: conn,
        isAuthorizingSuunto: false,
        suuntoAuthError: null,
        suuntoSyncMessage: '已通过手动回调链接完成 Suunto 授权！',
      });
      return { success: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '解析回调链接失败';
      if (isSameHealthContext(get(), epoch, scopeUser)) {
        set({ suuntoAuthError: msg });
      }
      return { success: false, error: msg };
    }
  },

  cancelSuuntoAuth: async () => {
    const scopeUser = get().activeUserId;
    const epoch = get().syncEpoch;
    await cancelPendingSuuntoAuthorization(scopeUser);
    const conn = await getSuuntoConnectionState(scopeUser);
    if (!isSameHealthContext(get(), epoch, scopeUser)) return;
    set({
      suuntoConnection: conn,
      isAuthorizingSuunto: false,
      suuntoAuthError: null,
    });
  },

  disconnectSuunto: async () => {
    const scopeUser = get().activeUserId;
    const epoch = get().syncEpoch;
    const conn = await disconnectSuuntoAccount(scopeUser);
    if (!isSameHealthContext(get(), epoch, scopeUser)) return;
    set({
      suuntoConnection: conn,
      isAuthorizingSuunto: false,
      suuntoAuthError: null,
      suuntoSyncMessage: '已断开 Suunto 授权并从系统凭据库移除 OAuth 令牌。',
    });
  },

  syncFromSuunto: async (options) => {
    const state = get();
    const epoch = state.syncEpoch;
    const userId = state.activeUserId;
    const windowDays = options?.days ?? 30;
    const workoutDays = options?.workoutDays ?? windowDays;
    const isStillCurrent = () => isSameHealthContext(get(), epoch, userId);

    set({
      isSyncingSuunto: true,
      suuntoAuthError: null,
      suuntoSyncMessage: options?.silent ? state.suuntoSyncMessage : null,
    });

    try {
      const { dedupSleep, syncSuuntoMcpHealthData } = await import('./suuntoMcpAdapter');
      if (!isStillCurrent()) {
        return { success: false, error: '账号已切换，丢弃旧同步请求' };
      }
      const result = await syncSuuntoMcpHealthData({
        userId,
        windowDays,
        workoutWindowDays: workoutDays,
        todayIsoDate: options?.todayIsoDate,
        timezoneOffset: options?.timezoneOffset,
        transport: options?.transport,
        existingWorkouts: state.workouts,
      });

      if (!isStillCurrent()) {
        return { success: false, error: '账号已切换，丢弃旧同步结果' };
      }

      const conn = await getSuuntoConnectionState(userId);
      // 读取连接状态返回后、写入界面状态与本地快照前再次核验账号与 syncEpoch
      if (!isStillCurrent()) {
        return { success: false, error: '账号已切换，丢弃旧同步结果' };
      }

      const cur = get();
      const existingWorkoutByExternal = new Map(
        cur.workouts
          .filter((w) => w.source === 'suunto_mcp' && w.externalId)
          .map((w) => [w.externalId!, w])
      );
      const preservedWorkouts = result.workouts.map((w) => {
        const prev = w.externalId ? existingWorkoutByExternal.get(w.externalId) : undefined;
        if (!prev) return w;
        return {
          ...w,
          isCommute: prev.isCommute ?? w.isCommute,
          gpsTrack: prev.gpsTrack ?? w.gpsTrack,
        };
      });

      // 清理早期因小整数 activityId 误作 externalId 遗留的脏键记录，避免与真实 workoutKey 记录并存产生重复
      const incomingStartedSet = new Set(preservedWorkouts.map((w) => w.startedAt));
      const cleanedExistingWorkouts = cur.workouts.filter((w) => {
        if (w.source !== 'suunto_mcp' || !w.externalId) return true;
        if (/^\d{1,3}$/.test(w.externalId.trim()) && incomingStartedSet.has(w.startedAt)) {
          return false;
        }
        return true;
      });

      const mergedWorkouts = mergeByKey(
        cleanedExistingWorkouts,
        preservedWorkouts,
        (w) =>
          w.source === 'suunto_mcp' && w.externalId
            ? `${w.source}:${w.externalId}`
            : `id:${w.id}`,
        (a, b) => b.startedAt.localeCompare(a.startedAt)
      );

      // 若本次拉回新版规范化睡眠，先按同源旧数据清理同睡床时间或被取代的历史分片快照，再经 dedupSleep 归并
      const incomingBedtimes = new Set(
        result.sleepRecords
          .map((s) => (s.bedtime ? `${s.isNap ? 'nap' : 'main'}:${s.bedtime}` : null))
          .filter((v): v is string => v !== null)
      );
      const prunedOldSleep = cur.sleepRecords.filter((s) => {
        if (s.source !== 'suunto_mcp') return true;
        if (s.bedtime && incomingBedtimes.has(`${s.isNap ? 'nap' : 'main'}:${s.bedtime}`)) {
          return false;
        }
        return true;
      });
      const mergedSleepRaw = mergeByKey(
        prunedOldSleep,
        result.sleepRecords,
        (s) =>
          s.source === 'suunto_mcp' && s.externalId
            ? `${s.source}:${s.externalId}`
            : `id:${s.id}`,
        (a, b) => b.date.localeCompare(a.date)
      );
      const manualSleeps = mergedSleepRaw.filter((s) => s.source !== 'suunto_mcp');
      const suuntoSleepsDeduped = dedupSleep(
        mergedSleepRaw.filter((s) => s.source === 'suunto_mcp')
      );
      const mergedSleep = [...suuntoSleepsDeduped, ...manualSleeps].sort((a, b) => {
        const dCmp = b.date.localeCompare(a.date);
        return dCmp !== 0 ? dCmp : (b.bedtime || '').localeCompare(a.bedtime || '');
      });

      const mergedRecovery = mergeByKey(
        cur.recoveryRecords,
        result.recoveryRecords,
        (r) => `${r.source}:${r.date}`,
        (a, b) => b.date.localeCompare(a.date)
      );
      // 设备导入只把本次实际拉回的每日活动入队，保留已确认版本；不把整个本地缓存重新上传
      const incomingDailyActivities = result.dailyActivities.map((daily) => {
        const previous = cur.dailyActivities.find((item) => item.source === daily.source && item.date === daily.date);
        return {
          ...daily,
          version: daily.version ?? previous?.version,
          syncedAt: daily.syncedAt ?? previous?.syncedAt,
          createdAt: daily.createdAt ?? previous?.createdAt,
        };
      });
      const mergedDailyActivities = mergeByKey(
        cur.dailyActivities,
        incomingDailyActivities,
        (d) => `${d.source}:${d.date}`,
        (a, b) => b.date.localeCompare(a.date)
      );
      const pendingDailyKeys = new Set(cur.dailyActivitySync.pending.map((item) => item.key));
      const mergedDailyMap = new Map(
        mergedDailyActivities.map((daily) => [dailyActivityIdentityKey(daily), daily])
      );
      let nextDailyActivitySync = cur.dailyActivitySync;
      for (const daily of incomingDailyActivities) {
        const key = dailyActivityIdentityKey(daily);
        if (pendingDailyKeys.has(key) || cur.deletedDailyActivityKeys.includes(key)) continue;
        nextDailyActivitySync = queueDailyActivityChange(
          nextDailyActivitySync,
          key,
          'upsert',
          mergedDailyMap.get(key) || daily
        );
      }

      const { endpoints, sleepStats } = result.diagnostics;
      const endpointByCat = new Map(endpoints.map((ep) => [ep.category, ep]));
      const statusSummaryParts = [
        `运动 ${result.workouts.length} 条${
          endpointByCat.get('workouts')?.status === 'call_error'
            ? '（调用失败）'
            : endpointByCat.get('workouts')?.status === 'parse_error'
            ? '（解析失败）'
            : ''
        }`,
        `睡眠 ${sleepStats.mergedMainCount} 晚主睡眠${
          sleepStats.mergedNapCount > 0 ? ` + ${sleepStats.mergedNapCount} 条小睡` : ''
        }${
          sleepStats.rawRowCount > 0
            ? `（原始 ${sleepStats.rawRowCount} / ${sleepStats.uniqueSleepIdCount} SleepId）`
            : endpointByCat.get('sleep')?.status === 'call_error'
            ? '（调用失败）'
            : endpointByCat.get('sleep')?.status === 'parse_error'
            ? '（解析失败）'
            : endpointByCat.get('sleep')?.status === 'empty'
            ? '（接口无数据）'
            : ''
        }`,
        `每日活动 ${result.dailyActivities.length} 天${
          endpointByCat.get('daily_activity')?.status === 'call_error'
            ? '（调用失败）'
            : endpointByCat.get('daily_activity')?.status === 'parse_error'
            ? '（解析失败）'
            : endpointByCat.get('daily_activity')?.status === 'empty'
            ? '（接口无数据）'
            : ''
        }`,
        `恢复接口：${endpointByCat.get('recovery')?.message || '接口无数据'}`,
      ];

      if (!isStillCurrent()) {
        return { success: false, error: '账号已切换，丢弃旧同步结果' };
      }

      set({
        workouts: mergedWorkouts,
        sleepRecords: mergedSleep,
        recoveryRecords: mergedRecovery,
        dailyActivities: mergedDailyActivities,
        dailyActivitySync: nextDailyActivitySync,
        lastSuuntoSyncAt: result.diagnostics.syncedAt,
        lastDiagnostics: result.diagnostics,
        suuntoConnection: conn,
        isSyncingSuunto: false,
        suuntoSyncMessage: null,
      });
      const persistRes = commitLocalSnapshot(get, set);
      if (persistRes.success) {
        const windowLabel =
          workoutDays > windowDays
            ? `历年运动回溯（${workoutDays} 天）+ 近 ${windowDays} 天日常`
            : `近 ${windowDays} 天同步`;
        set({
          suuntoSyncMessage: `${windowLabel}：${statusSummaryParts.join('；')}。`,
        });
      }

      if (userId) {
        const cloudRes = await pushHealthChangesToCloud({
          userId,
          workouts: preservedWorkouts,
          sleepRecords: result.sleepRecords,
          recoveryRecords: result.recoveryRecords,
        });
        if (isStillCurrent()) {
          set({
            cloudSyncStatus: cloudRes.synced
              ? 'synced'
              : cloudRes.schemaPending
              ? 'schema_pending'
              : 'error',
            lastSyncError: cloudRes.error ?? null,
          });
        }
        await replayPendingDailyActivities(get, set, epoch, userId);
      }

      if (!persistRes.success) {
        return {
          success: false,
          count: result.workouts.length,
          error: persistRes.error,
        };
      }

      return { success: true, count: result.workouts.length };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Suunto 数据同步失败';
      if (isStillCurrent()) {
        const conn = await getSuuntoConnectionState(userId);
        // 失败路径同样必须在读取连接状态返回后，写界面状态前校验账号与 syncEpoch
        if (!isStillCurrent()) {
          return { success: false, error: '账号已切换，丢弃旧同步失败状态' };
        }
        set({
          suuntoConnection: conn,
          isSyncingSuunto: false,
          suuntoAuthError: msg,
        });
      }
      return { success: false, error: msg };
    }
  },

  syncAllHistoryFromSuunto: async (options) => {
    const years = Math.max(1, Math.min(10, Math.round(options?.years ?? 5)));
    const workoutDays = years * 365;
    const res = await get().syncFromSuunto({
      days: 30,
      workoutDays,
      transport: options?.transport,
    });
    if (res.success) {
      get().updateSportArchives({
        lastFullSuuntoBackfillAt: new Date().toISOString(),
      });
    }
    return res;
  },

  autoSyncSuuntoIfNeeded: async () => {
    if (typeof window === 'undefined') return;
    const ua = window.navigator?.userAgent || '';
    if (/HappyDOM|jsdom/i.test(ua)) return;

    const state = get();
    if (!state.suuntoConnection.isConnected || state.isSyncingSuunto || state.isAuthorizingSuunto) {
      return;
    }

    const nowMs = Date.now();
    const lastMs = state.lastSuuntoSyncAt ? Date.parse(state.lastSuuntoSyncAt) : Number.NaN;
    // 15 分钟节流保护，避免频繁切回窗口重复请求
    if (Number.isFinite(lastMs) && nowMs - lastMs < 15 * 60 * 1000) {
      return;
    }

    // 自适应增量抓取窗口：根据距上次成功同步的真实间隔天数动态回溯（+5 天缓冲防时区/延迟），杜绝跨周/跨月漏抓
    const daysSinceLast = Number.isFinite(lastMs)
      ? Math.max(1, Math.ceil((nowMs - lastMs) / 86_400_000))
      : 365;
    const adaptiveWorkoutDays = Number.isFinite(lastMs)
      ? Math.max(14, Math.min(365, daysSinceLast + 5))
      : 365;
    const adaptiveDailyDays = Math.max(7, Math.min(30, daysSinceLast + 2));

    await get().syncFromSuunto({
      days: adaptiveDailyDays,
      workoutDays: adaptiveWorkoutDays,
      silent: true,
    });
  },

  importStrava: async (userId, records) => {
    const state = get();
    if (state.activeUserId !== userId || !userId) throw new Error('账号已切换');
    const seen = new Set(state.workouts.filter(w => w.source === 'strava').map(w => w.externalId));
    const suunto = new Set(state.workouts.filter(w => w.source === 'suunto_mcp').map(w => Date.parse(w.startedAt)));
    const fresh = records.filter(w => {
      if (w.userId !== userId || w.source !== 'strava' || !w.externalId ||
          seen.has(w.externalId) || suunto.has(Date.parse(w.startedAt))) return false;
      seen.add(w.externalId);
      return true;
    });
    if (!fresh.length) return 0;
    set({ workouts: [...fresh, ...state.workouts].sort((a,b) => b.startedAt.localeCompare(a.startedAt)) });
    const saved = await persistAndSyncRecord(get, set, {}, { userId, workouts: fresh });
    if (!saved.success) throw new Error('请重试本地保存');
    return fresh.length;
  },

  addManualWorkout: async (input) => {
    const userId = get().activeUserId || 'guest';
    const localDate = input.localDate || getLocalIsoDate();
    const nowIso = new Date().toISOString();
    const durationSec =
      input.durationMinutes !== null &&
      input.durationMinutes !== undefined &&
      Number.isFinite(input.durationMinutes)
        ? Math.round(Math.max(0, input.durationMinutes) * 60)
        : null;
    const distanceMeters =
      input.distanceKm !== null && input.distanceKm !== undefined && Number.isFinite(input.distanceKm)
        ? Math.round(Math.max(0, input.distanceKm) * 1000)
        : null;
    const { avgPaceSecPerKm } = computeWorkoutDerivedFields({ durationSec, distanceMeters });

    const candidate: WorkoutRecord = {
      id: createUuidV4(),
      userId,
      source: 'manual',
      externalId: null,
      sportType: input.sportType,
      rawSportName: null,
      title: input.title.trim(),
      startedAt: input.gpsTrack?.startedAt || `${localDate}T08:00:00.000Z`,
      localDate,
      durationSec,
      distanceMeters,
      avgPaceSecPerKm,
      avgHrBpm: input.avgHrBpm ?? null,
      maxHrBpm: input.maxHrBpm ?? null,
      minHrBpm: input.minHrBpm ?? null,
      caloriesKcal: input.caloriesKcal ?? null,
      ascentMeters: input.ascentMeters ?? null,
      stepCount: null,
      trainingLoad: input.trainingLoad ?? null,
      isCommute: Boolean(input.isCommute),
      gpsTrack: input.gpsTrack ?? null,
      notes: input.notes?.trim() || null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const parsed = WorkoutRecordSchema.safeParse(candidate);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || '运动记录参数校验失败' };
    }

    set((state) => ({
      workouts: [parsed.data, ...state.workouts].sort((a, b) =>
        b.startedAt.localeCompare(a.startedAt)
      ),
    }));
    // 和其他健康录入一致：写盘失败时保留原记录 ID，供「重试本地保存」写入。
    return persistAndSyncRecord(
      get,
      set,
      { record: parsed.data },
      { userId, workouts: [parsed.data] }
    );
  },

  updateWorkout: async (id, patch) => {
    const existing = get().workouts.find((w) => w.id === id);
    if (!existing) {
      return { success: false, error: '未找到要编辑的运动记录' };
    }
    const localDate = patch.localDate ?? existing.localDate;
    const durationSec =
      patch.durationMinutes !== undefined
        ? patch.durationMinutes !== null && Number.isFinite(patch.durationMinutes)
          ? Math.round(Math.max(0, patch.durationMinutes) * 60)
          : null
        : existing.durationSec ?? null;
    const distanceMeters =
      patch.distanceKm !== undefined
        ? patch.distanceKm !== null && Number.isFinite(patch.distanceKm)
          ? Math.round(Math.max(0, patch.distanceKm) * 1000)
          : null
        : existing.distanceMeters ?? null;
    const { avgPaceSecPerKm } = computeWorkoutDerivedFields({ durationSec, distanceMeters });

    const nextRawMetrics = {
      ...(existing.rawMetrics || {}),
      ...(existing.source === 'suunto_mcp' ? { __manuallyEdited: true } : {}),
    };

    const candidate: WorkoutRecord = {
      ...existing,
      sportType: patch.sportType ?? existing.sportType,
      title: (patch.title ?? existing.title).trim(),
      localDate,
      startedAt:
        patch.localDate && patch.localDate !== existing.localDate
          ? `${localDate}${existing.startedAt.slice(10) || 'T08:00:00.000Z'}`
          : existing.startedAt,
      durationSec,
      distanceMeters,
      avgPaceSecPerKm,
      avgHrBpm: patch.avgHrBpm !== undefined ? patch.avgHrBpm : existing.avgHrBpm ?? null,
      maxHrBpm: patch.maxHrBpm !== undefined ? patch.maxHrBpm : existing.maxHrBpm ?? null,
      minHrBpm: patch.minHrBpm !== undefined ? patch.minHrBpm : existing.minHrBpm ?? null,
      caloriesKcal:
        patch.caloriesKcal !== undefined ? patch.caloriesKcal : existing.caloriesKcal ?? null,
      ascentMeters:
        patch.ascentMeters !== undefined ? patch.ascentMeters : existing.ascentMeters ?? null,
      trainingLoad:
        patch.trainingLoad !== undefined ? patch.trainingLoad : existing.trainingLoad ?? null,
      isCommute: patch.isCommute !== undefined ? Boolean(patch.isCommute) : existing.isCommute,
      gpsTrack: patch.gpsTrack !== undefined ? patch.gpsTrack : existing.gpsTrack ?? null,
      notes:
        patch.notes !== undefined
          ? patch.notes?.trim() || null
          : existing.notes ?? null,
      rawMetrics: Object.keys(nextRawMetrics).length > 0 ? nextRawMetrics : undefined,
      updatedAt: new Date().toISOString(),
    };

    const parsed = WorkoutRecordSchema.safeParse(candidate);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || '编辑运动校验失败' };
    }

    set((state) => ({
      workouts: state.workouts
        .map((w) => (w.id === id ? parsed.data : w))
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
    }));
    return persistAndSyncRecord(
      get,
      set,
      { record: parsed.data },
      { userId: get().activeUserId || 'guest', workouts: [parsed.data] }
    );
  },

  attachGpsTrackToWorkout: async (id, gpsTrack) => {
    const existing = get().workouts.find((w) => w.id === id);
    if (!existing) {
      return { success: false, error: '未找到要挂载轨迹的运动记录' };
    }
    const trackDurationSec = computeTrackDurationSeconds(gpsTrack);
    const nextDurationSec =
      existing.durationSec !== null && existing.durationSec !== undefined
        ? existing.durationSec
        : trackDurationSec;
    const nextDistanceMeters =
      existing.distanceMeters !== null && existing.distanceMeters !== undefined
        ? existing.distanceMeters
        : gpsTrack.distanceMeters;
    const nextAscentMeters =
      existing.ascentMeters !== null && existing.ascentMeters !== undefined
        ? existing.ascentMeters
        : gpsTrack.elevationGainMeters ?? null;
    const { avgPaceSecPerKm } = computeWorkoutDerivedFields({
      durationSec: nextDurationSec ?? null,
      distanceMeters: nextDistanceMeters ?? null,
    });

    const candidate: WorkoutRecord = {
      ...existing,
      gpsTrack,
      durationSec: nextDurationSec,
      distanceMeters: nextDistanceMeters,
      ascentMeters: nextAscentMeters,
      avgPaceSecPerKm,
      updatedAt: new Date().toISOString(),
    };
    const parsed = WorkoutRecordSchema.safeParse(candidate);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || '轨迹数据校验失败' };
    }

    set((state) => ({
      workouts: state.workouts.map((w) => (w.id === id ? parsed.data : w)),
    }));
    return persistAndSyncRecord(
      get,
      set,
      { record: parsed.data },
      { userId: get().activeUserId || 'guest', workouts: [parsed.data] }
    );
  },

  deleteWorkout: async (id) => {
    set((state) => ({
      workouts: state.workouts.filter((w) => w.id !== id),
    }));
    return persistAndDeleteCloudRow(get, set, 'workout_records', id);
  },

  addManualSleep: async (input) => {
    const userId = get().activeUserId || 'guest';
    const nowIso = new Date().toISOString();
    const isNap = Boolean(input.isNap);
    const candidate: SleepRecord = {
      id: createUuidV4(),
      userId,
      source: 'manual',
      externalId: null,
      date: input.date,
      bedtime: null,
      wakeTime: null,
      isNap,
      durationMinutes:
        input.durationMinutes !== null &&
        input.durationMinutes !== undefined &&
        Number.isFinite(input.durationMinutes)
          ? Math.round(input.durationMinutes)
          : null,
      deepSleepMinutes: input.deepSleepMinutes ?? null,
      remSleepMinutes: input.remSleepMinutes ?? null,
      lightSleepMinutes: input.lightSleepMinutes ?? null,
      awakeMinutes: input.awakeMinutes ?? null,
      sleepScore: input.sleepScore ?? null,
      hrvMs: input.hrvMs ?? null,
      avgHrBpm: input.avgHrBpm ?? null,
      minHrBpm: input.minHrBpm ?? null,
      quality: input.quality ?? null,
      notes: input.notes?.trim() || null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const parsed = SleepRecordSchema.safeParse(candidate);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || '睡眠记录参数校验失败' };
    }

    set((state) => ({
      sleepRecords: [
        parsed.data,
        ...state.sleepRecords.filter(
          (s) => !(s.source === 'manual' && s.date === input.date && Boolean(s.isNap) === isNap)
        ),
      ].sort((a, b) => b.date.localeCompare(a.date)),
    }));
    return persistAndSyncRecord(
      get,
      set,
      { record: parsed.data },
      { userId, sleepRecords: [parsed.data] }
    );
  },

  updateSleep: async (id, patch) => {
    const existing = get().sleepRecords.find((s) => s.id === id);
    if (!existing) {
      return { success: false, error: '未找到要编辑的睡眠记录' };
    }
    const nextRawMetrics = {
      ...(existing.rawMetrics || {}),
      ...(existing.source === 'suunto_mcp' ? { __manuallyEdited: true } : {}),
    };
    const candidate: SleepRecord = {
      ...existing,
      date: patch.date ?? existing.date,
      isNap: patch.isNap !== undefined ? Boolean(patch.isNap) : existing.isNap,
      durationMinutes:
        patch.durationMinutes !== undefined
          ? patch.durationMinutes !== null && Number.isFinite(patch.durationMinutes)
            ? Math.round(patch.durationMinutes)
            : null
          : existing.durationMinutes ?? null,
      deepSleepMinutes:
        patch.deepSleepMinutes !== undefined
          ? patch.deepSleepMinutes
          : existing.deepSleepMinutes ?? null,
      remSleepMinutes:
        patch.remSleepMinutes !== undefined
          ? patch.remSleepMinutes
          : existing.remSleepMinutes ?? null,
      lightSleepMinutes:
        patch.lightSleepMinutes !== undefined
          ? patch.lightSleepMinutes
          : existing.lightSleepMinutes ?? null,
      awakeMinutes:
        patch.awakeMinutes !== undefined ? patch.awakeMinutes : existing.awakeMinutes ?? null,
      sleepScore: patch.sleepScore !== undefined ? patch.sleepScore : existing.sleepScore ?? null,
      hrvMs: patch.hrvMs !== undefined ? patch.hrvMs : existing.hrvMs ?? null,
      avgHrBpm: patch.avgHrBpm !== undefined ? patch.avgHrBpm : existing.avgHrBpm ?? null,
      minHrBpm: patch.minHrBpm !== undefined ? patch.minHrBpm : existing.minHrBpm ?? null,
      quality: patch.quality !== undefined ? patch.quality : existing.quality ?? null,
      notes:
        patch.notes !== undefined
          ? patch.notes?.trim() || null
          : existing.notes ?? null,
      rawMetrics: Object.keys(nextRawMetrics).length > 0 ? nextRawMetrics : undefined,
      updatedAt: new Date().toISOString(),
    };
    const parsed = SleepRecordSchema.safeParse(candidate);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || '编辑睡眠校验失败' };
    }

    set((state) => ({
      sleepRecords: state.sleepRecords
        .map((s) => (s.id === id ? parsed.data : s))
        .sort((a, b) => b.date.localeCompare(a.date)),
    }));
    return persistAndSyncRecord(
      get,
      set,
      { record: parsed.data },
      { userId: get().activeUserId || 'guest', sleepRecords: [parsed.data] }
    );
  },

  deleteSleep: async (id) => {
    set((state) => ({
      sleepRecords: state.sleepRecords.filter((s) => s.id !== id),
    }));
    return persistAndDeleteCloudRow(get, set, 'sleep_records', id);
  },

  upsertDailyActivity: (input) => {
    const userId = get().activeUserId || 'guest';
    const nowIso = new Date().toISOString();
    const existing = input.id
      ? get().dailyActivities.find((d) => d.id === input.id)
      : get().dailyActivities.find((d) => d.source === 'manual' && d.date === input.date);

    const nextRawMetrics = {
      ...(existing?.rawMetrics || {}),
      ...(existing?.source === 'suunto_mcp' ? { __manuallyEdited: true } : {}),
    };

    const candidate: DailyActivityRecord = {
      id: existing?.id || createUuidV4(),
      userId,
      source: existing?.source || 'manual',
      externalId: existing?.externalId ?? null,
      date: input.date,
      steps: input.steps !== undefined ? input.steps : existing?.steps ?? null,
      caloriesKcal:
        input.caloriesKcal !== undefined ? input.caloriesKcal : existing?.caloriesKcal ?? null,
      activeEnergyJoules:
        input.caloriesKcal !== undefined
          ? input.caloriesKcal !== null
            ? Math.round(input.caloriesKcal * 4184)
            : null
          : existing?.activeEnergyJoules ?? null,
      stepsGoal: input.stepsGoal !== undefined ? input.stepsGoal : existing?.stepsGoal ?? null,
      caloriesGoalKcal:
        input.caloriesGoalKcal !== undefined
          ? input.caloriesGoalKcal
          : existing?.caloriesGoalKcal ?? null,
      commuteMinutes:
        input.commuteMinutes !== undefined ? input.commuteMinutes : existing?.commuteMinutes ?? null,
      commuteDistanceKm:
        input.commuteDistanceKm !== undefined
          ? input.commuteDistanceKm
          : existing?.commuteDistanceKm ?? null,
      notes:
        input.notes !== undefined
          ? input.notes?.trim() || null
          : existing?.notes ?? null,
      rawMetrics: Object.keys(nextRawMetrics).length > 0 ? nextRawMetrics : undefined,
      syncedAt: existing?.syncedAt,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };

    const parsed = DailyActivityRecordSchema.safeParse(candidate);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || '每日活动参数校验失败' };
    }

    const epoch = get().syncEpoch;
    const scopedUserId = get().activeUserId;
    const identity = dailyActivityIdentityKey(parsed.data);
    const nextSyncState =
      scopedUserId && scopedUserId !== 'guest'
        ? queueDailyActivityChange(get().dailyActivitySync, identity, 'upsert', parsed.data)
        : get().dailyActivitySync;
    set((state) => ({
      dailyActivities: [
        parsed.data,
        ...state.dailyActivities.filter((d) => d.id !== parsed.data.id),
      ].sort((a, b) => b.date.localeCompare(a.date)),
      dailyActivitySync: nextSyncState,
      cloudSyncStatus: scopedUserId && scopedUserId !== 'guest' ? 'syncing' : state.cloudSyncStatus,
    }));
    const persistRes = commitLocalSnapshot(get, set);
    if (!persistRes.success) {
      return { success: false, record: parsed.data, error: persistRes.error };
    }
    if (scopedUserId && scopedUserId !== 'guest') {
      void replayPendingDailyActivities(get, set, epoch, scopedUserId);
    }
    return { success: true, record: parsed.data };
  },

  deleteDailyActivity: (id) => {
    const state = get();
    const record = state.dailyActivities.find((d) => d.id === id);
    if (!record) return commitLocalSnapshot(get, set);

    const identity = dailyActivityIdentityKey(record);
    const userId = state.activeUserId;
    const nextSyncState =
      userId && userId !== 'guest'
        ? queueDailyActivityChange(state.dailyActivitySync, identity, 'delete')
        : state.dailyActivitySync;
    set((curr) => ({
      dailyActivities: curr.dailyActivities.filter((d) => d.id !== id),
      deletedDailyActivityKeys: curr.deletedDailyActivityKeys.includes(identity)
        ? curr.deletedDailyActivityKeys
        : [...curr.deletedDailyActivityKeys, identity],
      dailyActivitySync: nextSyncState,
      cloudSyncStatus: userId && userId !== 'guest' ? 'syncing' : curr.cloudSyncStatus,
    }));
    const persistRes = commitLocalSnapshot(get, set);
    if (persistRes.success && userId && userId !== 'guest') {
      void replayPendingDailyActivities(get, set, state.syncEpoch, userId);
    }
    return persistRes;
  },

  backfillDailyActivitiesToCloud: () =>
    replayPendingDailyActivities(get, set, get().syncEpoch, get().activeUserId),

  // 冲突处理以云端最新快照为基线，让用户选择采纳新版或再次提交本机内容。
  resolveDailyActivityConflict: async (key, strategy) => {
    const state = get();
    const epoch = state.syncEpoch;
    const userId = state.activeUserId;
    if (!userId || userId === 'guest') {
      return { success: false, synced: false, error: '当前处于访客模式，无法同步云端记录。' };
    }
    clearDailyActivityFollowUpTimer();
    if (
      dailyActivityReplayInFlight?.epoch === epoch &&
      dailyActivityReplayInFlight.userId === userId
    ) {
      await dailyActivityReplayInFlight.promise.catch(() => {});
    }
    if (!isDailyActivitySyncBound(get(), epoch, userId)) {
      return { success: false, synced: false, error: STALE_SYNC_ERROR };
    }
    const targetPending = get().dailyActivitySync.pending.find((item) => item.key === key);
    if (!targetPending) {
      return { success: true, synced: get().dailyActivitySync.pending.length === 0 };
    }

    set({ cloudSyncStatus: 'syncing', lastSyncError: null });
    try {
      const [remoteList, deletions] = await Promise.all([
        fetchAllDailyActivities(userId),
        fetchDailyActivityDeletions(userId),
      ]);
      if (!isDailyActivitySyncBound(get(), epoch, userId)) {
        return { success: false, synced: false, error: STALE_SYNC_ERROR };
      }
      if (remoteList.schemaPending) {
        const error = '云端每日活动迁移（00011/00012）尚未部署，请先完成迁移。';
        set({ cloudSyncStatus: 'schema_pending', lastSyncError: error });
        return { success: false, synced: false, error };
      }

      const deletedSet = new Set(deletions.schemaPending ? [] : deletions.keys);
      const remoteRecord = deletedSet.has(key)
        ? undefined
        : remoteList.records.find((record) => dailyActivityIdentityKey(record) === key);
      const remoteVersion = remoteRecord?.version ?? (remoteRecord ? 1 : 0);

      const current = get();
      const nextBaseline = { ...current.dailyActivitySync.baseline };
      if (remoteRecord && remoteVersion > 0) {
        nextBaseline[key] = {
          version: remoteVersion,
          updatedAt: remoteRecord.updatedAt || remoteRecord.syncedAt || '',
        };
      } else {
        delete nextBaseline[key];
      }

      if (strategy === 'accept_remote') {
        const nextPending = current.dailyActivitySync.pending.filter((item) => item.key !== key);
        const filteredRecords = current.dailyActivities.filter(
          (record) => dailyActivityIdentityKey(record) !== key
        );
        const nextRecords = remoteRecord
          ? [remoteRecord, ...filteredRecords].sort((a, b) => b.date.localeCompare(a.date))
          : filteredRecords;
        const remainingConflict = nextPending.find((item) => item.versionConflict);
        set({
          dailyActivities: nextRecords,
          dailyActivitySync: {
            ...current.dailyActivitySync,
            baseline: nextBaseline,
            pending: nextPending,
          },
          deletedDailyActivityKeys: current.deletedDailyActivityKeys.filter((k) => k !== key),
          cloudSyncStatus: remainingConflict ? 'error' : nextPending.length === 0 ? 'synced' : 'syncing',
          lastSyncError: remainingConflict ? dailyActivityConflictMessage(remainingConflict.key) : null,
        });
        commitLocalSnapshot(get, set);
        if (nextPending.some((item) => !item.versionConflict)) {
          return replayPendingDailyActivities(get, set, epoch, userId);
        }
        return {
          success: true,
          synced: nextPending.length === 0,
          error: remainingConflict ? dailyActivityConflictMessage(remainingConflict.key) : undefined,
        };
      }

      // strategy === 'keep_local'：用最新云端版本号推进基线并解除冲突标记，再原子覆盖云端
      const nextPending = current.dailyActivitySync.pending.map((item) =>
        item.key === key
          ? {
              key: item.key,
              op: item.op,
              record: item.record,
              queuedAt: item.queuedAt,
            }
          : item
      );
      set({
        dailyActivitySync: {
          ...current.dailyActivitySync,
          baseline: nextBaseline,
          pending: nextPending,
        },
        cloudSyncStatus: 'syncing',
        lastSyncError: null,
      });
      commitLocalSnapshot(get, set);
      return replayPendingDailyActivities(get, set, epoch, userId);
    } catch (err) {
      if (!isDailyActivitySyncBound(get(), epoch, userId)) {
        return { success: false, synced: false, error: STALE_SYNC_ERROR };
      }
      const message = err instanceof Error ? err.message : '拉取云端最新版本失败，请稍后重试。';
      set({ cloudSyncStatus: 'error', lastSyncError: message });
      return { success: false, synced: false, error: message };
    }
  },

  upsertRecoveryRecord: async (input) => {
    const userId = get().activeUserId || 'guest';
    const nowIso = new Date().toISOString();
    const existing = input.id
      ? get().recoveryRecords.find((r) => r.id === input.id)
      : get().recoveryRecords.find((r) => r.source === 'manual' && r.date === input.date);

    const nextRawMetrics = {
      ...(existing?.rawMetrics || {}),
      ...(existing?.source === 'suunto_mcp' ? { __manuallyEdited: true } : {}),
    };

    const candidate: RecoveryRecord = {
      id: existing?.id || createUuidV4(),
      userId,
      source: existing?.source || 'manual',
      externalId: existing?.externalId ?? null,
      date: input.date,
      recoveryScore:
        input.recoveryScore !== undefined ? input.recoveryScore : existing?.recoveryScore ?? null,
      resourcesPercent:
        input.resourcesPercent !== undefined
          ? input.resourcesPercent
          : existing?.resourcesPercent ?? null,
      restingHrBpm:
        input.restingHrBpm !== undefined ? input.restingHrBpm : existing?.restingHrBpm ?? null,
      allDayHrMinBpm:
        input.allDayHrMinBpm !== undefined ? input.allDayHrMinBpm : existing?.allDayHrMinBpm ?? null,
      allDayHrMaxBpm:
        input.allDayHrMaxBpm !== undefined ? input.allDayHrMaxBpm : existing?.allDayHrMaxBpm ?? null,
      allDayHrAvgBpm:
        input.allDayHrAvgBpm !== undefined ? input.allDayHrAvgBpm : existing?.allDayHrAvgBpm ?? null,
      daytimeMinHrBpm:
        input.daytimeMinHrBpm !== undefined
          ? input.daytimeMinHrBpm
          : existing?.daytimeMinHrBpm ?? null,
      allDayHrSamples:
        input.allDayHrSamples !== undefined
          ? input.allDayHrSamples
          : existing?.allDayHrSamples,
      hrvMs: input.hrvMs !== undefined ? input.hrvMs : existing?.hrvMs ?? null,
      hrvBaselineMs:
        input.hrvBaselineMs !== undefined ? input.hrvBaselineMs : existing?.hrvBaselineMs ?? null,
      steps: existing?.steps ?? null,
      ctl: input.ctl !== undefined ? input.ctl : existing?.ctl ?? null,
      atl: input.atl !== undefined ? input.atl : existing?.atl ?? null,
      tsb: input.tsb !== undefined ? input.tsb : existing?.tsb ?? null,
      readinessLabel:
        input.readinessLabel !== undefined
          ? input.readinessLabel?.trim() || null
          : existing?.readinessLabel ?? null,
      notes:
        input.notes !== undefined
          ? input.notes?.trim() || null
          : existing?.notes ?? null,
      rawMetrics: Object.keys(nextRawMetrics).length > 0 ? nextRawMetrics : undefined,
      syncedAt: existing?.syncedAt,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };

    const parsed = RecoveryRecordSchema.safeParse(candidate);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || '恢复/心率状态参数校验失败' };
    }

    set((state) => ({
      recoveryRecords: [
        parsed.data,
        ...state.recoveryRecords.filter((r) => r.id !== parsed.data.id),
      ].sort((a, b) => b.date.localeCompare(a.date)),
    }));
    return persistAndSyncRecord(
      get,
      set,
      { record: parsed.data },
      { userId, recoveryRecords: [parsed.data] }
    );
  },

  deleteRecoveryRecord: async (id) => {
    set((state) => ({
      recoveryRecords: state.recoveryRecords.filter((r) => r.id !== id),
    }));
    return persistAndDeleteCloudRow(get, set, 'recovery_records', id);
  },

  addWeightRecord: async (input) => {
    const userId = get().activeUserId || 'guest';
    const measuredAt = input.measuredAt || new Date().toISOString();
    const localDate = measuredAt.slice(0, 10);
    const nowIso = new Date().toISOString();

    const candidate: WeightRecord = {
      id: createUuidV4(),
      userId,
      measuredAt,
      localDate,
      weightKg: Number(input.weightKg),
      bodyFatPercent:
        input.bodyFatPercent !== null && input.bodyFatPercent !== undefined
          ? Number(input.bodyFatPercent)
          : null,
      notes: input.notes?.trim() || null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const parsed = WeightRecordSchema.safeParse(candidate);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || '体重记录校验失败' };
    }

    set((state) => ({
      weightRecords: [parsed.data, ...state.weightRecords].sort((a, b) =>
        b.measuredAt.localeCompare(a.measuredAt)
      ),
    }));
    return persistAndSyncRecord(
      get,
      set,
      { record: parsed.data },
      { userId, weightRecords: [parsed.data] }
    );
  },

  updateWeightRecord: async (id, patch) => {
    const existing = get().weightRecords.find((w) => w.id === id);
    if (!existing) {
      return { success: false, error: '未找到要编辑的体重记录' };
    }
    const measuredAt = patch.measuredAt ?? existing.measuredAt;
    const candidate: WeightRecord = {
      ...existing,
      measuredAt,
      localDate: measuredAt.slice(0, 10),
      weightKg: patch.weightKg !== undefined ? Number(patch.weightKg) : existing.weightKg,
      bodyFatPercent:
        patch.bodyFatPercent !== undefined ? patch.bodyFatPercent : existing.bodyFatPercent ?? null,
      notes:
        patch.notes !== undefined
          ? patch.notes?.trim() || null
          : existing.notes ?? null,
      updatedAt: new Date().toISOString(),
    };
    const parsed = WeightRecordSchema.safeParse(candidate);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || '编辑体重校验失败' };
    }

    set((state) => ({
      weightRecords: state.weightRecords
        .map((w) => (w.id === id ? parsed.data : w))
        .sort((a, b) => b.measuredAt.localeCompare(a.measuredAt)),
    }));
    return persistAndSyncRecord(
      get,
      set,
      { record: parsed.data },
      { userId: get().activeUserId || 'guest', weightRecords: [parsed.data] }
    );
  },

  deleteWeightRecord: async (id) => {
    set((state) => ({
      weightRecords: state.weightRecords.filter((w) => w.id !== id),
    }));
    return persistAndDeleteCloudRow(get, set, 'weight_records', id);
  },

  createHabit: async (input) => {
    const userId = get().activeUserId || 'guest';
    const nowIso = new Date().toISOString();
    const candidate: HabitDefinition = {
      id: createUuidV4(),
      userId,
      name: input.name.trim(),
      category: input.category || 'custom',
      targetPerWeek: input.targetPerWeek ?? 7,
      unitLabel: input.unitLabel?.trim() || null,
      archived: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const parsed = HabitDefinitionSchema.safeParse(candidate);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || '习惯定义校验失败' };
    }

    set((state) => ({
      habits: [...state.habits, parsed.data],
    }));
    return persistAndSyncRecord(
      get,
      set,
      { habit: parsed.data },
      { userId, habits: [parsed.data] }
    );
  },

  archiveHabit: async (id, archived = true) => {
    let updatedHabit: HabitDefinition | null = null;
    set((state) => ({
      habits: state.habits.map((h) => {
        if (h.id !== id) return h;
        updatedHabit = { ...h, archived, updatedAt: new Date().toISOString() };
        return updatedHabit;
      }),
    }));
    const persistRes = commitLocalSnapshot(get, set);
    if (updatedHabit) {
      await syncSingleEntityToCloud(get, set, {
        userId: get().activeUserId || 'guest',
        habits: [updatedHabit],
      });
    }
    return persistRes;
  },

  deleteHabit: async (id) => {
    set((state) => ({
      habits: state.habits.filter((h) => h.id !== id),
      habitLogs: state.habitLogs.filter((l) => l.habitId !== id),
    }));
    return persistAndDeleteCloudRow(get, set, 'habit_definitions', id);
  },

  toggleHabitCheckIn: async (habitId, logDate = getLocalIsoDate()) => {
    const userId = get().activeUserId || 'guest';
    const existing = get().habitLogs.find(
      (l) => l.habitId === habitId && l.logDate === logDate
    );
    const nowIso = new Date().toISOString();

    const nextLog: HabitLog = existing
      ? { ...existing, completed: !existing.completed, updatedAt: nowIso }
      : {
          id: createUuidV4(),
          userId,
          habitId,
          logDate,
          completed: true,
          value: null,
          notes: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

    const parsed = HabitLogSchema.safeParse(nextLog);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || '打卡参数无效' };
    }

    set((state) => ({
      habitLogs: existing
        ? state.habitLogs.map((l) => (l.id === existing.id ? parsed.data : l))
        : [parsed.data, ...state.habitLogs],
    }));
    return persistAndSyncRecord(
      get,
      set,
      { completed: parsed.data.completed },
      { userId, habitLogs: [parsed.data] }
    );
  },
}));

function computeWorkoutDerivedFields(params: {
  durationSec: number | null;
  distanceMeters: number | null;
}): { avgPaceSecPerKm: number | null } {
  const { durationSec, distanceMeters } = params;
  const avgPaceSecPerKm =
    distanceMeters !== null &&
    distanceMeters >= 50 &&
    durationSec !== null &&
    durationSec > 0
      ? Math.round(durationSec / (distanceMeters / 1000))
      : null;
  return { avgPaceSecPerKm };
}

async function syncSingleEntityToCloud(
  get: () => HealthState,
  set: (partial: Partial<HealthState>) => void,
  payload: Parameters<typeof pushHealthChangesToCloud>[0]
): Promise<void> {
  const { activeUserId, syncEpoch } = get();
  if (!activeUserId) return;
  const cloudRes = await pushHealthChangesToCloud({
    ...payload,
    userId: activeUserId,
  });
  if (!isSameHealthContext(get(), syncEpoch, activeUserId)) return;
  set({
    cloudSyncStatus: cloudRes.synced
      ? 'synced'
      : cloudRes.schemaPending
      ? 'schema_pending'
      : 'error',
    lastSyncError: cloudRes.error ?? null,
  });
}

if (import.meta.env?.VITE_PH_E2E === '1' && typeof window !== 'undefined') {
  (window as any).useHealthStore = useHealthStore;
}
