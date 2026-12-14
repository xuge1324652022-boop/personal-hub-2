/** 维护每日活动同步基线、待同步操作和缓存兼容；网络和持久化由上层负责。 */

import type { DailyActivityRecord } from '@personal-hub/contracts';
import { createUuidV4 } from '@/shared/uuid';

export interface DailyActivityBaseline {
  /** 上一次成功拉取/推送后云端记录的版本 */
  version: number;
  updatedAt: string;
}

export interface DailyActivityPendingChange {
  key: string;
  op: 'upsert' | 'delete';
  record?: DailyActivityRecord;
  queuedAt: string;
  versionConflict?: boolean;
  /** 检测到版本冲突时保留的云端新版快照，供用户决定覆盖或采用 */
  remoteConflictSnapshot?: DailyActivityRecord;
  remoteConflictVersion?: number;
}

export interface DailyActivitySyncState {
  /** 身份键（source:date）→ 已确认的云端基线 */
  baseline: Record<string, DailyActivityBaseline>;
  /** 尚未拿到成功回执的本地变更，按身份键去重（最新操作覆盖旧操作） */
  pending: DailyActivityPendingChange[];
  /** 升级前存量是否已一次性补传完成 */
  legacyBackfillDone: boolean;
  lastPulledAt: string | null;
  /** 稳定设备标识，仅用于冲突排查，不作为身份 */
  deviceId: string;
}

/** 为首次使用生成空同步基线与设备标识。 */
export function createDefaultDailyActivitySyncState(): DailyActivitySyncState {
  return {
    baseline: {},
    pending: [],
    legacyBackfillDone: false,
    lastPulledAt: null,
    deviceId: createUuidV4(),
  };
}

/** 升级旧缓存：没有基线时视为「历史存量待确认」，不把整个缓存当作已同步数据 */
export function normalizeDailyActivitySyncState(raw: unknown): DailyActivitySyncState {
  const fallback = createDefaultDailyActivitySyncState();
  if (!raw || typeof raw !== 'object') return fallback;
  const value = raw as Partial<DailyActivitySyncState>;
  const baseline: Record<string, DailyActivityBaseline> = {};
  if (value.baseline && typeof value.baseline === 'object') {
    for (const [key, entry] of Object.entries(value.baseline)) {
      if (entry && typeof entry.version === 'number') {
        baseline[key] = {
          version: entry.version,
          updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : '',
        };
      }
    }
  }
  const pending = Array.isArray(value.pending)
    ? value.pending.filter(
        (item): item is DailyActivityPendingChange =>
          Boolean(item) &&
          typeof item.key === 'string' &&
          (item.op === 'upsert' || item.op === 'delete')
      )
    : [];
  return {
    baseline,
    pending,
    legacyBackfillDone: Boolean(value.legacyBackfillDone),
    lastPulledAt: typeof value.lastPulledAt === 'string' ? value.lastPulledAt : null,
    deviceId: typeof value.deviceId === 'string' && value.deviceId ? value.deviceId : fallback.deviceId,
  };
}

/** 每个身份键只保留最近一次本机操作；同一记录的更新继续保留已知冲突。 */
export function queueDailyActivityChange(
  syncState: DailyActivitySyncState,
  key: string,
  op: DailyActivityPendingChange['op'],
  record?: DailyActivityRecord
): DailyActivitySyncState {
  const previous = syncState.pending.find((item) => item.key === key);
  const pending = syncState.pending.filter((item) => item.key !== key);
  pending.push({
    key, op, record, queuedAt: new Date().toISOString(),
    versionConflict: op === 'upsert' && previous?.versionConflict ? true : undefined,
  });
  return { ...syncState, pending };
}
