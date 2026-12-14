/** 在健康记录与 Supabase 数据行之间转换，处理分页、版本冲突和迁移兼容。 */

import { getSupabase, isSupabaseConfigured } from '@/features/auth/supabaseClient';
import {
  AllDayHrSampleSchema,
  DailyActivityRecord,
  DailyActivityRecordSchema,
  HabitDefinition,
  HabitDefinitionSchema,
  HabitLog,
  HabitLogSchema,
  RecoveryRecord,
  RecoveryRecordSchema,
  SleepRecord,
  SleepRecordSchema,
  WeightRecord,
  WeightRecordSchema,
  WorkoutGpsTrackSchema,
  WorkoutRecord,
  WorkoutRecordSchema,
} from '@personal-hub/contracts';

export interface CloudHealthSnapshot {
  workouts: WorkoutRecord[];
  sleepRecords: SleepRecord[];
  recoveryRecords: RecoveryRecord[];
  dailyActivities: DailyActivityRecord[];
  weightRecords: WeightRecord[];
  habits: HabitDefinition[];
  habitLogs: HabitLog[];
  schemaPending?: boolean;
  /** 00011 迁移尚未部署：其余实体照常同步，仅每日活动降级为本地保存 */
  dailyActivitiesSchemaPending?: boolean;
}

export interface HealthSyncResult {
  synced: boolean;
  schemaPending?: boolean;
  dailyActivitiesSchemaPending?: boolean;
  error?: string;
}

function isMissingHealthSchemaError(err: unknown): boolean {
  const msg =
    typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message?: unknown }).message || '')
      : String(err || '');
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('Could not find the table')
  );
}

function isMissingVersionedRpcError(err: unknown): boolean {
  const msg =
    typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message?: unknown }).message || '')
      : String(err || '');
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  return (
    code === '42883' ||
    code === 'PGRST202' ||
    (msg.includes('upsert_daily_activity_versioned') &&
      (msg.includes('does not exist') || msg.includes('Could not find')))
  );
}

function isDailyActivityVersionConflictError(err: unknown): boolean {
  const msg =
    typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message?: unknown }).message || '')
      : String(err || '');
  const code = typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
  return code === 'PT409' || msg.includes('stale version') || msg.includes('版本冲突');
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err || '未知错误');
}

function workoutToDbRow(w: WorkoutRecord, userId: string) {
  const mergedRawMetrics: Record<string, unknown> = {
    ...(w.rawMetrics || {}),
  };
  if (w.durationSec === null || w.durationSec === undefined) {
    mergedRawMetrics.__durationMissing = true;
  } else {
    delete mergedRawMetrics.__durationMissing;
  }
  if (w.minHrBpm !== null && w.minHrBpm !== undefined) {
    mergedRawMetrics.__minHrBpm = w.minHrBpm;
  }
  if (w.stepCount !== null && w.stepCount !== undefined) {
    mergedRawMetrics.__stepCount = w.stepCount;
  }
  if (typeof w.isCommute === 'boolean') {
    mergedRawMetrics.__isCommute = w.isCommute;
  }
  if (w.gpsTrack) {
    mergedRawMetrics.__gpsTrack = w.gpsTrack;
  } else {
    delete mergedRawMetrics.__gpsTrack;
  }

  // 兼容远端 00005_health_module.sql 旧 CHECK 约束，同时通过 raw_metrics.__sportType 无损往返保存徒步与登山类型
  let dbSportType: string = w.sportType;
  if (w.sportType === 'hiking') {
    dbSportType = 'walking';
    mergedRawMetrics.__sportType = 'hiking';
  } else if (w.sportType === 'mountaineering') {
    dbSportType = 'other';
    mergedRawMetrics.__sportType = 'mountaineering';
  } else {
    delete mergedRawMetrics.__sportType;
  }

  return {
    id: w.id,
    user_id: userId,
    source: w.source,
    external_id: w.externalId ?? null,
    sport_type: dbSportType,
    raw_sport_name: w.rawSportName ?? null,
    title: w.title,
    started_at: w.startedAt,
    local_date: w.localDate,
    duration_sec: w.durationSec ?? 0,
    distance_meters: w.distanceMeters ?? null,
    avg_pace_sec_per_km: w.avgPaceSecPerKm ?? null,
    avg_hr_bpm: w.avgHrBpm ?? null,
    max_hr_bpm: w.maxHrBpm ?? null,
    calories_kcal: w.caloriesKcal ?? null,
    ascent_meters: w.ascentMeters ?? null,
    training_load: w.trainingLoad ?? null,
    notes: w.notes ?? null,
    raw_metrics: Object.keys(mergedRawMetrics).length > 0 ? mergedRawMetrics : null,
    synced_at: w.syncedAt ?? null,
  };
}

function dbRowToWorkout(row: Record<string, unknown>): WorkoutRecord | null {
  const rawMetrics =
    row.raw_metrics && typeof row.raw_metrics === 'object'
      ? (row.raw_metrics as Record<string, unknown>)
      : undefined;
  const durationMissing = rawMetrics?.__durationMissing === true;

  const restoredSportType =
    rawMetrics?.__sportType === 'hiking' || rawMetrics?.__sportType === 'mountaineering'
      ? rawMetrics.__sportType
      : row.sport_type;

  const parsed = WorkoutRecordSchema.safeParse({
    id: row.id,
    userId: row.user_id,
    source: row.source,
    externalId: row.external_id,
    sportType: restoredSportType,
    rawSportName: row.raw_sport_name,
    title: row.title,
    startedAt: row.started_at,
    localDate: row.local_date,
    durationSec: durationMissing
      ? null
      : row.duration_sec !== null && row.duration_sec !== undefined
      ? Number(row.duration_sec)
      : null,
    distanceMeters:
      row.distance_meters !== null && row.distance_meters !== undefined
        ? Number(row.distance_meters)
        : null,
    avgPaceSecPerKm:
      row.avg_pace_sec_per_km !== null && row.avg_pace_sec_per_km !== undefined
        ? Number(row.avg_pace_sec_per_km)
        : null,
    avgHrBpm: row.avg_hr_bpm,
    maxHrBpm: row.max_hr_bpm,
    minHrBpm: typeof rawMetrics?.__minHrBpm === 'number' ? rawMetrics.__minHrBpm : null,
    caloriesKcal:
      row.calories_kcal !== null && row.calories_kcal !== undefined
        ? Number(row.calories_kcal)
        : null,
    ascentMeters:
      row.ascent_meters !== null && row.ascent_meters !== undefined
        ? Number(row.ascent_meters)
        : null,
    stepCount: typeof rawMetrics?.__stepCount === 'number' ? rawMetrics.__stepCount : null,
    trainingLoad:
      row.training_load !== null && row.training_load !== undefined
        ? Number(row.training_load)
        : null,
    isCommute: typeof rawMetrics?.__isCommute === 'boolean' ? rawMetrics.__isCommute : undefined,
    gpsTrack: rawMetrics?.__gpsTrack
      ? (() => {
          const trackRes = WorkoutGpsTrackSchema.safeParse(rawMetrics.__gpsTrack);
          return trackRes.success ? trackRes.data : null;
        })()
      : null,
    notes: row.notes,
    rawMetrics,
    syncedAt: typeof row.synced_at === 'string' ? row.synced_at : undefined,
    createdAt: typeof row.created_at === 'string' ? row.created_at : undefined,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : undefined,
  });
  return parsed.success ? parsed.data : null;
}

function sleepToDbRow(s: SleepRecord, userId: string) {
  const mergedRawMetrics: Record<string, unknown> = {
    ...(s.rawMetrics || {}),
  };
  if (typeof s.isNap === 'boolean') {
    mergedRawMetrics.__isNap = s.isNap;
  }
  if (s.minHrBpm !== null && s.minHrBpm !== undefined) {
    mergedRawMetrics.__minHrBpm = s.minHrBpm;
  }

  return {
    id: s.id,
    user_id: userId,
    source: s.source,
    external_id: s.externalId ?? null,
    record_date: s.date,
    bedtime: s.bedtime ?? null,
    wake_time: s.wakeTime ?? null,
    duration_minutes: s.durationMinutes ?? null,
    deep_sleep_minutes: s.deepSleepMinutes ?? null,
    rem_sleep_minutes: s.remSleepMinutes ?? null,
    light_sleep_minutes: s.lightSleepMinutes ?? null,
    awake_minutes: s.awakeMinutes ?? null,
    sleep_score: s.sleepScore ?? null,
    avg_hr_bpm: s.avgHrBpm ?? null,
    hrv_ms: s.hrvMs ?? null,
    recovery_score: s.recoveryScore ?? null,
    quality: s.quality ?? null,
    notes: s.notes ?? null,
    raw_metrics: Object.keys(mergedRawMetrics).length > 0 ? mergedRawMetrics : null,
    synced_at: s.syncedAt ?? null,
  };
}

function dbRowToSleep(row: Record<string, unknown>): SleepRecord | null {
  const rawMetrics =
    row.raw_metrics && typeof row.raw_metrics === 'object'
      ? (row.raw_metrics as Record<string, unknown>)
      : undefined;

  const parsed = SleepRecordSchema.safeParse({
    id: row.id,
    userId: row.user_id,
    source: row.source,
    externalId: row.external_id,
    date: row.record_date,
    bedtime: row.bedtime,
    wakeTime: row.wake_time,
    isNap: typeof rawMetrics?.__isNap === 'boolean' ? rawMetrics.__isNap : undefined,
    durationMinutes: row.duration_minutes,
    deepSleepMinutes: row.deep_sleep_minutes,
    remSleepMinutes: row.rem_sleep_minutes,
    lightSleepMinutes: row.light_sleep_minutes,
    awakeMinutes: row.awake_minutes,
    sleepScore: row.sleep_score !== null && row.sleep_score !== undefined ? Number(row.sleep_score) : null,
    avgHrBpm: row.avg_hr_bpm !== null && row.avg_hr_bpm !== undefined ? Number(row.avg_hr_bpm) : null,
    minHrBpm: typeof rawMetrics?.__minHrBpm === 'number' ? rawMetrics.__minHrBpm : null,
    hrvMs: row.hrv_ms !== null && row.hrv_ms !== undefined ? Number(row.hrv_ms) : null,
    recoveryScore:
      row.recovery_score !== null && row.recovery_score !== undefined
        ? Number(row.recovery_score)
        : null,
    quality: row.quality,
    notes: row.notes,
    rawMetrics,
    syncedAt: typeof row.synced_at === 'string' ? row.synced_at : undefined,
    createdAt: typeof row.created_at === 'string' ? row.created_at : undefined,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : undefined,
  });
  return parsed.success ? parsed.data : null;
}

function recoveryToDbRow(r: RecoveryRecord, userId: string) {
  const mergedRawMetrics: Record<string, unknown> = {
    ...(r.rawMetrics || {}),
  };
  if (r.allDayHrMinBpm !== null && r.allDayHrMinBpm !== undefined) {
    mergedRawMetrics.__allDayHrMinBpm = r.allDayHrMinBpm;
  } else {
    delete mergedRawMetrics.__allDayHrMinBpm;
  }
  if (r.allDayHrMaxBpm !== null && r.allDayHrMaxBpm !== undefined) {
    mergedRawMetrics.__allDayHrMaxBpm = r.allDayHrMaxBpm;
  } else {
    delete mergedRawMetrics.__allDayHrMaxBpm;
  }
  if (r.allDayHrAvgBpm !== null && r.allDayHrAvgBpm !== undefined) {
    mergedRawMetrics.__allDayHrAvgBpm = r.allDayHrAvgBpm;
  } else {
    delete mergedRawMetrics.__allDayHrAvgBpm;
  }
  if (r.daytimeMinHrBpm !== null && r.daytimeMinHrBpm !== undefined) {
    mergedRawMetrics.__daytimeMinHrBpm = r.daytimeMinHrBpm;
  } else {
    delete mergedRawMetrics.__daytimeMinHrBpm;
  }
  if (Array.isArray(r.allDayHrSamples) && r.allDayHrSamples.length > 0) {
    mergedRawMetrics.__allDayHrSamples = r.allDayHrSamples;
  } else {
    delete mergedRawMetrics.__allDayHrSamples;
  }
  if (r.hrvBaselineMs !== null && r.hrvBaselineMs !== undefined) {
    mergedRawMetrics.__hrvBaselineMs = r.hrvBaselineMs;
  } else {
    delete mergedRawMetrics.__hrvBaselineMs;
  }
  if (r.notes) {
    mergedRawMetrics.__notes = r.notes;
  } else {
    delete mergedRawMetrics.__notes;
  }

  return {
    id: r.id,
    user_id: userId,
    source: r.source,
    external_id: r.externalId ?? null,
    record_date: r.date,
    recovery_score: r.recoveryScore ?? null,
    resources_percent: r.resourcesPercent ?? null,
    resting_hr_bpm: r.restingHrBpm ?? null,
    hrv_ms: r.hrvMs ?? null,
    steps: r.steps ?? null,
    atl: r.atl ?? null,
    ctl: r.ctl ?? null,
    tsb: r.tsb ?? null,
    readiness_label: r.readinessLabel ?? null,
    raw_metrics: Object.keys(mergedRawMetrics).length > 0 ? mergedRawMetrics : null,
    synced_at: r.syncedAt ?? null,
  };
}

function dbRowToRecovery(row: Record<string, unknown>): RecoveryRecord | null {
  const rawMetrics =
    row.raw_metrics && typeof row.raw_metrics === 'object'
      ? (row.raw_metrics as Record<string, unknown>)
      : undefined;

  const parsedSamples = Array.isArray(rawMetrics?.__allDayHrSamples)
    ? rawMetrics!.__allDayHrSamples
        .map((s) => AllDayHrSampleSchema.safeParse(s))
        .filter((res) => res.success)
        .map((res) => res.data)
    : undefined;

  const parsed = RecoveryRecordSchema.safeParse({
    id: row.id,
    userId: row.user_id,
    source: row.source,
    externalId: row.external_id,
    date: row.record_date,
    recoveryScore:
      row.recovery_score !== null && row.recovery_score !== undefined
        ? Number(row.recovery_score)
        : null,
    resourcesPercent:
      row.resources_percent !== null && row.resources_percent !== undefined
        ? Number(row.resources_percent)
        : null,
    restingHrBpm:
      row.resting_hr_bpm !== null && row.resting_hr_bpm !== undefined
        ? Number(row.resting_hr_bpm)
        : null,
    allDayHrMinBpm:
      typeof rawMetrics?.__allDayHrMinBpm === 'number' ? rawMetrics.__allDayHrMinBpm : null,
    allDayHrMaxBpm:
      typeof rawMetrics?.__allDayHrMaxBpm === 'number' ? rawMetrics.__allDayHrMaxBpm : null,
    allDayHrAvgBpm:
      typeof rawMetrics?.__allDayHrAvgBpm === 'number' ? rawMetrics.__allDayHrAvgBpm : null,
    daytimeMinHrBpm:
      typeof rawMetrics?.__daytimeMinHrBpm === 'number' ? rawMetrics.__daytimeMinHrBpm : null,
    allDayHrSamples: parsedSamples,
    hrvMs: row.hrv_ms !== null && row.hrv_ms !== undefined ? Number(row.hrv_ms) : null,
    hrvBaselineMs:
      typeof rawMetrics?.__hrvBaselineMs === 'number' ? rawMetrics.__hrvBaselineMs : null,
    steps: row.steps,
    atl: row.atl !== null && row.atl !== undefined ? Number(row.atl) : null,
    ctl: row.ctl !== null && row.ctl !== undefined ? Number(row.ctl) : null,
    tsb: row.tsb !== null && row.tsb !== undefined ? Number(row.tsb) : null,
    readinessLabel: row.readiness_label,
    notes: typeof rawMetrics?.__notes === 'string' ? rawMetrics.__notes : null,
    rawMetrics,
    syncedAt: typeof row.synced_at === 'string' ? row.synced_at : undefined,
    createdAt: typeof row.created_at === 'string' ? row.created_at : undefined,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : undefined,
  });
  return parsed.success ? parsed.data : null;
}

function weightToDbRow(w: WeightRecord, userId: string) {
  return {
    id: w.id,
    user_id: userId,
    measured_at: w.measuredAt,
    local_date: w.localDate,
    weight_kg: w.weightKg,
    body_fat_percent: w.bodyFatPercent ?? null,
    notes: w.notes ?? null,
  };
}

function dbRowToWeight(row: Record<string, unknown>): WeightRecord | null {
  const parsed = WeightRecordSchema.safeParse({
    id: row.id,
    userId: row.user_id,
    measuredAt: row.measured_at,
    localDate: row.local_date,
    weightKg: Number(row.weight_kg),
    bodyFatPercent:
      row.body_fat_percent !== null && row.body_fat_percent !== undefined
        ? Number(row.body_fat_percent)
        : null,
    notes: row.notes,
    createdAt: typeof row.created_at === 'string' ? row.created_at : undefined,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : undefined,
  });
  return parsed.success ? parsed.data : null;
}

function habitToDbRow(h: HabitDefinition, userId: string) {
  return {
    id: h.id,
    user_id: userId,
    name: h.name,
    category: h.category,
    target_per_week: h.targetPerWeek,
    unit_label: h.unitLabel ?? null,
    archived: h.archived,
  };
}

function dbRowToHabit(row: Record<string, unknown>): HabitDefinition | null {
  const parsed = HabitDefinitionSchema.safeParse({
    id: row.id,
    userId: row.user_id,
    name: row.name,
    category: row.category,
    targetPerWeek: row.target_per_week,
    unitLabel: row.unit_label,
    archived: row.archived,
    createdAt: typeof row.created_at === 'string' ? row.created_at : undefined,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : undefined,
  });
  return parsed.success ? parsed.data : null;
}

function habitLogToDbRow(l: HabitLog, userId: string) {
  return {
    id: l.id,
    user_id: userId,
    habit_id: l.habitId,
    log_date: l.logDate,
    completed: l.completed,
    value: l.value ?? null,
    notes: l.notes ?? null,
  };
}

function dbRowToHabitLog(row: Record<string, unknown>): HabitLog | null {
  const parsed = HabitLogSchema.safeParse({
    id: row.id,
    userId: row.user_id,
    habitId: row.habit_id,
    logDate: row.log_date,
    completed: row.completed,
    value: row.value !== null && row.value !== undefined ? Number(row.value) : null,
    notes: row.notes,
    createdAt: typeof row.created_at === 'string' ? row.created_at : undefined,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : undefined,
  });
  return parsed.success ? parsed.data : null;
}

/**
 * 每日活动的身份三元组是 (user_id, source, date)：
 * - 手工录入：source='manual'，同一天只有一条；
 * - 设备导入：source='suunto_mcp' + externalId='daily_activity:<date>'。
 * 因此同一天两种来源并存，不会互相覆盖。迁移表用 record_date 存日期（避免与 SQL 关键字 date 混淆）。
 */
export function dailyActivityIdentityKey(record: Pick<DailyActivityRecord, 'source' | 'date'>): string {
  return `${record.source}:${record.date}`;
}

function dailyActivityContent(record: DailyActivityRecord) {
  return {
    external_id: record.externalId ?? null,
    steps: record.steps ?? null,
    calories_kcal: record.caloriesKcal ?? null,
    active_energy_joules: record.activeEnergyJoules ?? null,
    steps_goal: record.stepsGoal ?? null,
    calories_goal_kcal: record.caloriesGoalKcal ?? null,
    commute_minutes: record.commuteMinutes ?? null,
    commute_distance_km: record.commuteDistanceKm ?? null,
    notes: record.notes ?? null,
    raw_metrics: record.rawMetrics && Object.keys(record.rawMetrics).length > 0 ? record.rawMetrics : null,
  };
}

export function dailyActivityContentMatches(a: DailyActivityRecord, b: DailyActivityRecord): boolean {
  const canonicalContent = (record: DailyActivityRecord) => JSON.stringify(dailyActivityContent(record), (_, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));
  });
  return canonicalContent(a) === canonicalContent(b);
}

function dailyActivityToDbRow(record: DailyActivityRecord, userId: string) {
  return {
    id: record.id,
    user_id: userId,
    source: record.source,
    record_date: record.date,
    ...dailyActivityContent(record),
    synced_at: record.syncedAt ?? null,
    created_at: record.createdAt ?? null,
    updated_at: record.updatedAt ?? null,
    version: record.version ?? 1,
    device_id: record.deviceId ?? null,
  };
}

function dbRowToDailyActivity(row: Record<string, unknown>): DailyActivityRecord | null {
  const parsed = DailyActivityRecordSchema.safeParse({
    id: row.id,
    userId: row.user_id,
    source: row.source,
    externalId: row.external_id,
    date: row.record_date ?? row.date,
    steps: row.steps,
    caloriesKcal: row.calories_kcal,
    activeEnergyJoules: row.active_energy_joules,
    stepsGoal: row.steps_goal,
    caloriesGoalKcal: row.calories_goal_kcal,
    commuteMinutes: row.commute_minutes,
    commuteDistanceKm: row.commute_distance_km,
    notes: row.notes,
    rawMetrics: row.raw_metrics && typeof row.raw_metrics === 'object' ? row.raw_metrics : undefined,
    syncedAt: typeof row.synced_at === 'string' ? row.synced_at : undefined,
    createdAt: typeof row.created_at === 'string' ? row.created_at : undefined,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : undefined,
    version: row.version !== null && row.version !== undefined ? Number(row.version) : undefined,
    deviceId: typeof row.device_id === 'string' ? row.device_id : undefined,
  });
  return parsed.success ? parsed.data : null;
}

export const DAILY_ACTIVITY_PAGE_SIZE = 200;

/** 稳定 keyset 分页：按 UUID id 升序游标，不受同日多来源影响，空白设备可读回任意条数 */
export async function fetchAllDailyActivities(
  userId: string
): Promise<{ records: DailyActivityRecord[]; schemaPending: boolean }> {
  if (!isSupabaseConfigured || !userId || userId === 'guest') {
    return { records: [], schemaPending: false };
  }
  const supabase = getSupabase();
  if (!supabase) return { records: [], schemaPending: false };

  const records: DailyActivityRecord[] = [];
  let cursor: string | null = null;
  // 上限兜底：防止游标异常导致无限循环，正常 200/页 可覆盖 20 万条
  for (let page = 0; page < 1000; page += 1) {
    let query = supabase
      .from('daily_activities')
      .select('*')
      .eq('user_id', userId)
      .order('id', { ascending: true })
      .limit(DAILY_ACTIVITY_PAGE_SIZE);
    if (cursor) query = query.gt('id', cursor);

    const { data, error } = await query;
    if (error) {
      if (isMissingHealthSchemaError(error)) return { records: [], schemaPending: true };
      throw error;
    }
    const rows = (data || []) as Record<string, unknown>[];
    for (const row of rows) {
      const parsed = dbRowToDailyActivity(row);
      if (parsed) records.push(parsed);
    }
    if (rows.length < DAILY_ACTIVITY_PAGE_SIZE) break;
    const lastId = rows[rows.length - 1]?.id;
    if (typeof lastId !== 'string' || lastId === cursor) break;
    cursor = lastId;
  }
  return { records, schemaPending: false };
}

/** 读取服务端删除状态（00012 迁移新增的墓碑表） */
export async function fetchDailyActivityDeletions(
  userId: string
): Promise<{ keys: string[]; schemaPending: boolean }> {
  if (!isSupabaseConfigured || !userId || userId === 'guest') return { keys: [], schemaPending: false };
  const supabase = getSupabase();
  if (!supabase) return { keys: [], schemaPending: false };
  try {
    const { data, error } = await supabase
      .from('deleted_daily_activities')
      .select('source,record_date')
      .eq('user_id', userId);
    if (error) {
      if (isMissingHealthSchemaError(error)) return { keys: [], schemaPending: true };
      throw error;
    }
    return {
      keys: (data || []).map(
        (row) => `${String(row.source)}:${String(row.record_date)}`
      ),
      schemaPending: false,
    };
  } catch (err) {
    if (isMissingHealthSchemaError(err)) return { keys: [], schemaPending: true };
    throw err;
  }
}

export interface DailyActivitySyncOperation {
  key: string;
  op: 'upsert' | 'delete';
  record?: DailyActivityRecord;
  /** 拉取时记下的云端版本；写入以此 +1，过期写入会被后续拉取判为陈旧并丢弃 */
  expectedVersion?: number;
}

export interface DailyActivityPushFailure {
  key: string;
  error: string;
  conflict?: boolean;
}

export interface DailyActivityPushReceipt {
  /** 全部 pending 成功才算 true；部分成功时 applied 仍会被本地确认 */
  synced: boolean;
  schemaPending: boolean;
  /** 00012 墓碑表缺失：记录仍可删除，但删除状态无法跨设备同步 */
  deletionStateSchemaPending: boolean;
  applied: Array<{ key: string; version: number; syncedAt: string }>;
  failed: DailyActivityPushFailure[];
  error?: string;
}

function splitDailyActivityKey(key: string): { source: string; date: string } {
  const separator = key.indexOf(':');
  return separator >= 0
    ? { source: key.slice(0, separator), date: key.slice(separator + 1) }
    : { source: 'manual', date: key };
}

/** 只推送 pending 变更；成功回执带版本号，失败时键保持不变以便重试 */
export async function pushDailyActivityChanges(
  userId: string,
  operations: DailyActivitySyncOperation[],
  deviceId: string
): Promise<DailyActivityPushReceipt> {
  const empty: DailyActivityPushReceipt = {
    synced: false,
    schemaPending: false,
    deletionStateSchemaPending: false,
    applied: [],
    failed: [],
  };
  if (!isSupabaseConfigured || !userId || userId === 'guest' || operations.length === 0) {
    return { ...empty, synced: true };
  }
  const supabase = getSupabase();
  if (!supabase) return empty;

  const syncedAt = new Date().toISOString();
  const applied: DailyActivityPushReceipt['applied'] = [];
  const failed: DailyActivityPushFailure[] = [];
  let schemaPending = false;
  const deletionStateSchemaPending = false;

  for (const operation of operations) {
    const { source, date } = splitDailyActivityKey(operation.key);
    try {
      if (operation.op === 'delete') {
        const {error} = await (supabase as any).rpc('delete_daily_activity_versioned', {
          p_user_id:userId, p_source:source, p_record_date:date,
          p_expected_version:operation.expectedVersion ?? 0, p_device_id:deviceId,
        });
        if (error) throw error;
        applied.push({ key: operation.key, version: 0, syncedAt });
        continue;
      }

      if (!operation.record) {
        failed.push({ key: operation.key, error: '本地待同步记录缺失' });
        continue;
      }

      const row = {
        ...dailyActivityToDbRow(operation.record, userId),
        synced_at: syncedAt,
      };
      let version: number;
      try {
        // 00012 的服务端 RPC 做原子版本比对，避免两台设备同时用同一基线覆盖彼此
        const { data, error } = await (supabase as any).rpc('upsert_daily_activity_versioned', {
          p_user_id: userId,
          p_source: source,
          p_record_date: date,
          p_row: row,
          p_expected_version: operation.expectedVersion ?? 0,
          p_device_id: deviceId,
        });
        if (error) throw error;
        const returnedVersion = typeof data === 'number' ? data : Number(data);
        version = Number.isFinite(returnedVersion)
          ? returnedVersion
          : (operation.expectedVersion ?? 0) + 1;
      } catch (rpcError) {
        if (!isMissingVersionedRpcError(rpcError)) throw rpcError;
        schemaPending = true;
        throw rpcError;
      }
      applied.push({ key: operation.key, version, syncedAt });
    } catch (err) {
      if (isMissingHealthSchemaError(err) || isMissingVersionedRpcError(err)) schemaPending = true;
      failed.push({
        key: operation.key,
        error: errorMessage(err),
        conflict: isDailyActivityVersionConflictError(err),
      });
    }
  }

  return {
    synced: failed.length === 0,
    schemaPending,
    deletionStateSchemaPending,
    applied,
    failed,
    error: failed[0]?.error,
  };
}

export async function fetchCloudHealthSnapshot(
  userId: string
): Promise<CloudHealthSnapshot | null> {
  if (!isSupabaseConfigured || !userId || userId === 'guest') return null;
  const supabase = getSupabase();
  if (!supabase) return null;

  try {
    const [wRes, sRes, rRes, wtRes, hRes, lRes] = await Promise.all([
      supabase.from('workout_records').select('*').eq('user_id', userId).order('started_at', { ascending: false }).limit(200),
      supabase.from('sleep_records').select('*').eq('user_id', userId).order('record_date', { ascending: false }).limit(90),
      supabase.from('recovery_records').select('*').eq('user_id', userId).order('record_date', { ascending: false }).limit(90),
      supabase.from('weight_records').select('*').eq('user_id', userId).order('measured_at', { ascending: false }).limit(180),
      supabase.from('habit_definitions').select('*').eq('user_id', userId).order('created_at', { ascending: true }),
      supabase.from('habit_logs').select('*').eq('user_id', userId).order('log_date', { ascending: false }).limit(400),
    ]);

    const firstError = wRes.error || sRes.error || rRes.error || wtRes.error || hRes.error || lRes.error;
    if (firstError) {
      if (isMissingHealthSchemaError(firstError)) {
        return {
          workouts: [],
          sleepRecords: [],
          recoveryRecords: [],
          dailyActivities: [],
          weightRecords: [],
          habits: [],
          habitLogs: [],
          schemaPending: true,
        };
      }
      throw firstError;
    }

    // 每日活动单独走 keyset 分页：00011 未部署时只降级该实体，不影响其它健康数据
    const dailyPage = await fetchAllDailyActivities(userId);
    const dailyActivitiesSchemaPending = dailyPage.schemaPending;

    return {
      workouts: (wRes.data || []).map((row) => dbRowToWorkout(row as Record<string, unknown>)).filter((x): x is WorkoutRecord => x !== null),
      sleepRecords: (sRes.data || []).map((row) => dbRowToSleep(row as Record<string, unknown>)).filter((x): x is SleepRecord => x !== null),
      recoveryRecords: (rRes.data || []).map((row) => dbRowToRecovery(row as Record<string, unknown>)).filter((x): x is RecoveryRecord => x !== null),
      dailyActivities: dailyPage.records,
      weightRecords: (wtRes.data || []).map((row) => dbRowToWeight(row as Record<string, unknown>)).filter((x): x is WeightRecord => x !== null),
      habits: (hRes.data || []).map((row) => dbRowToHabit(row as Record<string, unknown>)).filter((x): x is HabitDefinition => x !== null),
      habitLogs: (lRes.data || []).map((row) => dbRowToHabitLog(row as Record<string, unknown>)).filter((x): x is HabitLog => x !== null),
      dailyActivitiesSchemaPending,
    };
  } catch (err) {
    if (isMissingHealthSchemaError(err)) {
      return {
        workouts: [],
        sleepRecords: [],
        recoveryRecords: [],
        dailyActivities: [],
        weightRecords: [],
        habits: [],
        habitLogs: [],
        schemaPending: true,
      };
    }
    throw err;
  }
}

export async function pushHealthChangesToCloud(params: {
  userId: string;
  workouts?: WorkoutRecord[];
  sleepRecords?: SleepRecord[];
  recoveryRecords?: RecoveryRecord[];
  dailyActivities?: DailyActivityRecord[];
  weightRecords?: WeightRecord[];
  habits?: HabitDefinition[];
  habitLogs?: HabitLog[];
}): Promise<HealthSyncResult> {
  if (!isSupabaseConfigured || !params.userId || params.userId === 'guest') {
    return { synced: false };
  }
  const supabase = getSupabase();
  if (!supabase) return { synced: false };

  try {
    if (params.workouts && params.workouts.length > 0) {
      const deviceItems = params.workouts.filter((w) => w.source !== 'manual' && w.externalId);
      const manualItems = params.workouts.filter((w) => !(w.source !== 'manual' && w.externalId));
      if (deviceItems.length > 0) {
        const { error } = await supabase
          .from('workout_records')
          .upsert(deviceItems.map((w) => workoutToDbRow(w, params.userId)), {
            onConflict: 'user_id,source,external_id',
          });
        if (error) throw error;
      }
      if (manualItems.length > 0) {
        const { error } = await supabase
          .from('workout_records')
          .upsert(manualItems.map((w) => workoutToDbRow(w, params.userId)), { onConflict: 'id' });
        if (error) throw error;
      }
    }

    if (params.sleepRecords && params.sleepRecords.length > 0) {
      const suuntoSleep = params.sleepRecords.filter((s) => s.source === 'suunto_mcp' && s.externalId);
      const manualSleep = params.sleepRecords.filter((s) => !(s.source === 'suunto_mcp' && s.externalId));
      if (suuntoSleep.length > 0) {
        const { error } = await supabase
          .from('sleep_records')
          .upsert(suuntoSleep.map((s) => sleepToDbRow(s, params.userId)), {
            onConflict: 'user_id,source,external_id',
          });
        if (error) throw error;
      }
      if (manualSleep.length > 0) {
        const { error } = await supabase
          .from('sleep_records')
          .upsert(manualSleep.map((s) => sleepToDbRow(s, params.userId)), { onConflict: 'id' });
        if (error) throw error;
      }
    }

    if (params.recoveryRecords && params.recoveryRecords.length > 0) {
      const { error } = await supabase
        .from('recovery_records')
        .upsert(params.recoveryRecords.map((r) => recoveryToDbRow(r, params.userId)), {
          onConflict: 'user_id,source,record_date',
        });
      if (error) throw error;
    }

    // 每日活动使用 00011 迁移新增的表：未部署时仅该实体降级，不影响其它健康数据同步
    let dailyActivitiesSchemaPending = false;
    if (params.dailyActivities && params.dailyActivities.length > 0) {
      try {
        for (const record of params.dailyActivities) {
          const { error } = await (supabase as any).rpc('upsert_daily_activity_versioned', {
            p_user_id: params.userId, p_source: record.source, p_record_date: record.date,
            p_row: dailyActivityToDbRow(record, params.userId),
            p_expected_version: record.version ?? 0, p_device_id: record.deviceId ?? null,
          });
          if (error) throw error;
        }
      } catch (err) {
        if (!isMissingHealthSchemaError(err)) throw err;
        dailyActivitiesSchemaPending = true;
      }
    }

    if (params.weightRecords && params.weightRecords.length > 0) {
      const { error } = await supabase
        .from('weight_records')
        .upsert(params.weightRecords.map((w) => weightToDbRow(w, params.userId)), { onConflict: 'id' });
      if (error) throw error;
    }

    if (params.habits && params.habits.length > 0) {
      const { error } = await supabase
        .from('habit_definitions')
        .upsert(params.habits.map((h) => habitToDbRow(h, params.userId)), { onConflict: 'id' });
      if (error) throw error;
    }

    if (params.habitLogs && params.habitLogs.length > 0) {
      const { error } = await supabase
        .from('habit_logs')
        .upsert(params.habitLogs.map((l) => habitLogToDbRow(l, params.userId)), {
          onConflict: 'user_id,habit_id,log_date',
        });
      if (error) throw error;
    }

    return { synced: true, dailyActivitiesSchemaPending };
  } catch (err) {
    if (isMissingHealthSchemaError(err)) {
      return {
        synced: false,
        schemaPending: true,
        error: '云端数据库尚未应用健康模块迁移，已自动以本地安全副本保存。',
      };
    }
    return {
      synced: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function deleteCloudHealthRow(
  table:
    | 'workout_records'
    | 'sleep_records'
    | 'recovery_records'
    | 'daily_activities'
    | 'weight_records'
    | 'habit_definitions'
    | 'habit_logs',
  id: string,
  userId: string
): Promise<HealthSyncResult> {
  if (!isSupabaseConfigured || !userId || userId === 'guest') {
    return { synced: false };
  }
  const supabase = getSupabase();
  if (!supabase) return { synced: false };

  try {
    const { error } = await supabase
      .from(table)
      .delete()
      .eq('id', id)
      .eq('user_id', userId);
    if (error) throw error;
    return { synced: true };
  } catch (err) {
    if (isMissingHealthSchemaError(err)) {
      return { synced: false, schemaPending: true };
    }
    return { synced: false, error: err instanceof Error ? err.message : String(err) };
  }
}
