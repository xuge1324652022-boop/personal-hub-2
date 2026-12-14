/** 通过 Suunto MCP 拉取训练与健康数据，并归一化为健康模块记录。 */

import { createUuidV4 } from '@/shared/uuid';
import { addDaysIso } from '../../shared/dateTime';
export { addDaysIso } from '../../shared/dateTime';
import { asMetricObject, readFitnessMetrics, readHeartMetrics, readHrvBaseline, readHrvRange, readSleepTimeline, readTrainingForecast } from './healthMetricDetails';
import type {
  DailyActivityRecord,
  RecoveryRecord,
  SleepRecord,
  WorkoutRecord,
  WorkoutSportType,
} from '@personal-hub/contracts';
import {
  McpToolCallResult,
  McpToolDefinition,
  StreamableHttpMcpClient,
} from '@/features/mcp/streamableHttpMcpClient';
import { SUUNTO_CHINA_MCP_URL } from '@/features/mcp/oauth2Pkce';
import {
  getValidSuuntoAccessToken,
  refreshSuuntoTokensWithLock,
} from '@/features/mcp/suuntoAuthCoordinator';
import { loadSuuntoAuthBundle } from '@/features/mcp/suuntoTokenVault';
import type { McpHttpTransport } from '@/features/mcp/mcpTransport';
import { getLocalIsoDate } from '@/shared/dateTime';

export type SuuntoToolCategory =
  | 'workouts'
  | 'workout_detail'
  | 'sleep'
  | 'recovery'
  | 'daily_activity'
  | 'routes'
  | 'profile'
  | 'other';

export interface SuuntoToolDiagnostic {
  toolName: string;
  category: SuuntoToolCategory;
  argsUsed: Record<string, unknown>;
  itemCount: number;
  rawCount?: number;
  rawPreview: string;
  error?: string;
}

export type SuuntoEndpointStatus =
  | 'ok'
  | 'empty'
  | 'parse_error'
  | 'call_error'
  | 'not_supported';

export interface SuuntoEndpointDiagnostic {
  category: 'workouts' | 'workout_detail' | 'sleep' | 'recovery' | 'daily_activity';
  label: string;
  toolNames: string[];
  status: SuuntoEndpointStatus;
  rawRecordCount: number;
  parsedRecordCount: number;
  savedRecordCount: number;
  callCount: number;
  failedCallCount: number;
  message: string;
}

export interface SuuntoSleepSyncStats {
  rawRowCount: number;
  uniqueSleepIdCount: number;
  mergedTotalCount: number;
  mergedMainCount: number;
  mergedNapCount: number;
}

export interface SuuntoSyncDiagnostics {
  syncedAt: string;
  endpointUrl: string;
  windowDays: number;
  workoutWindowDays?: number;
  timezoneOffset: string;
  discoveredTools: Array<{
    name: string;
    description?: string;
    inputSchemaKeys: string[];
  }>;
  toolCalls: SuuntoToolDiagnostic[];
  endpoints: SuuntoEndpointDiagnostic[];
  sleepStats: SuuntoSleepSyncStats;
  sleepReadableFields: string[];
  recoveryReadableFields: string[];
  dailyActivityReadableFields: string[];
  warnings: string[];
}

export interface SuuntoSyncResult {
  workouts: WorkoutRecord[];
  sleepRecords: SleepRecord[];
  recoveryRecords: RecoveryRecord[];
  dailyActivities: DailyActivityRecord[];
  diagnostics: SuuntoSyncDiagnostics;
}

/**
 * 已知 Suunto MCP 官方工具名称精确路由表，避免工具描述中的关联/免责声明文本产生串词误判
 */
const KNOWN_TOOL_CATEGORY_MAP: Record<string, SuuntoToolCategory> = {
  list_user_workouts: 'workouts',
  get_workout_detail: 'workout_detail',
  get_sleep_summary: 'sleep',
  get_recovery_summary: 'recovery',
  get_all_day_heart_rate: 'recovery',
  get_heart_rate_summary: 'recovery',
  get_training_load: 'recovery',
  get_vo2max_summary: 'recovery',
  get_daily_activity_summary: 'daily_activity',
  get_user_routes: 'routes',
  get_route_detail: 'routes',
  search_public_routes: 'routes',
  recommend_route: 'routes',
  get_user_profile: 'profile',
  get_user_sport_preferences: 'profile',
  update_user_profile: 'profile',
};

const OFFICIAL_HALF_OPEN_TOOLS = new Set([
  'list_user_workouts',
  'get_sleep_summary',
  'get_recovery_summary',
  'get_daily_activity_summary',
]);

export function formatLocalTimezoneOffset(date = new Date()): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${sign}${hh}:${mm}`;
}

function parseTimezoneOffsetMinutes(tzOffset: string): number {
  if (tzOffset === 'Z' || tzOffset === 'z') return 0;
  const match = tzOffset.match(/^([+-])(\d{2}):?(\d{2})$/);
  if (!match) return 0;
  const sign = match[1] === '-' ? -1 : 1;
  return sign * (Number(match[2]) * 60 + Number(match[3]));
}

function epochMsToIsoDateInTz(ms: number, tzOffset: string): string {
  const offsetMs = parseTimezoneOffsetMinutes(tzOffset) * 60_000;
  return new Date(ms + offsetMs).toISOString().slice(0, 10);
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const cleaned = val.trim().replace(/[^\d.-]/g, '');
    if (!cleaned || cleaned === '-' || cleaned === '.') return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  if (val && typeof val === 'object' && 'value' in (val as Record<string, unknown>)) {
    return toFiniteNumber((val as Record<string, unknown>).value);
  }
  return null;
}

function parseDurationStringToSec(raw: string): number | null {
  const trimmed = raw.trim();
  const hms = trimmed.match(/^(\d+):(\d{1,2}):(\d{1,2})(?:\.\d+)?$/);
  if (hms) {
    return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
  }
  const ms = trimmed.match(/^(\d+):(\d{1,2})$/);
  if (ms) {
    return Number(ms[1]) * 60 + Number(ms[2]);
  }
  const cnMatch = trimmed.match(
    /(?:(\d+)\s*(?:小时|h))?\s*(?:(\d+)\s*(?:分钟?|min|m))?\s*(?:(\d+)\s*(?:秒|s))?/i
  );
  if (cnMatch && (cnMatch[1] || cnMatch[2] || cnMatch[3])) {
    return (
      Number(cnMatch[1] || 0) * 3600 +
      Number(cnMatch[2] || 0) * 60 +
      Number(cnMatch[3] || 0)
    );
  }
  return null;
}

function parsePaceStringToSecPerKm(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    if (raw >= 60) return raw;
    if (raw >= 2 && raw < 30) return raw * 60;
    return null;
  }
  if (typeof raw === 'string') {
    const m = raw.trim().match(/(\d{1,2})\s*[:'’分]\s*(\d{1,2})/);
    if (m) {
      const sec = Number(m[1]) * 60 + Number(m[2]);
      return sec > 0 ? sec : null;
    }
    return toFiniteNumber(raw);
  }
  return null;
}

function extractLocalDate(rawTimestamp?: unknown, tzOffset?: string): string {
  if (typeof rawTimestamp === 'string' && rawTimestamp.trim()) {
    const trimmed = rawTimestamp.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
    const hasExplicitZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
    if (hasExplicitZone) {
      const epoch = Date.parse(trimmed);
      if (!Number.isNaN(epoch)) {
        return epochMsToIsoDateInTz(epoch, tzOffset || formatLocalTimezoneOffset());
      }
    }
    const directDate = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
    if (directDate) return directDate[1];

    const epoch = Date.parse(trimmed);
    if (!Number.isNaN(epoch)) {
      return epochMsToIsoDateInTz(epoch, tzOffset || formatLocalTimezoneOffset());
    }
  }
  if (typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp)) {
    const ms = rawTimestamp > 1e12 ? rawTimestamp : rawTimestamp * 1000;
    if (Number.isFinite(ms)) {
      return epochMsToIsoDateInTz(ms, tzOffset || formatLocalTimezoneOffset());
    }
  }
  return getLocalIsoDate();
}

function normalizeTimestampIso(
  rawTimestamp?: unknown,
  fallbackDate?: string,
  tzOffset?: string
): string {
  if (typeof rawTimestamp === 'string' && rawTimestamp.trim()) {
    const trimmed = rawTimestamp.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const tz = tzOffset || formatLocalTimezoneOffset();
      const parsed = Date.parse(`${trimmed}T08:00:00${tz}`);
      return Number.isNaN(parsed) ? `${trimmed}T08:00:00.000Z` : new Date(parsed).toISOString();
    }
    const hasExplicitZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
    const normalizedInput =
      hasExplicitZone || !tzOffset || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(trimmed)
        ? trimmed
        : `${trimmed.replace(' ', 'T')}${tzOffset}`;
    const ms = Date.parse(normalizedInput);
    if (!Number.isNaN(ms)) {
      return new Date(ms).toISOString();
    }
  }
  if (typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp)) {
    const ms = rawTimestamp > 1e12 ? rawTimestamp : rawTimestamp * 1000;
    const dt = new Date(ms);
    if (!Number.isNaN(dt.getTime())) return dt.toISOString();
  }
  return `${fallbackDate || getLocalIsoDate()}T08:00:00.000Z`;
}

const SUUNTO_NUMERIC_ACTIVITY_MAP: Record<number, { sportType: WorkoutSportType; label: string }> = {
  0: { sportType: 'walking', label: 'Walking' },
  1: { sportType: 'running', label: 'Running' },
  2: { sportType: 'cycling', label: 'Cycling' },
  11: { sportType: 'hiking', label: 'Hiking' },
  13: { sportType: 'strength', label: 'Strength training' },
  14: { sportType: 'mountaineering', label: 'Mountaineering' },
  17: { sportType: 'strength', label: 'Gym' },
  21: { sportType: 'trail_running', label: 'Trail running' },
  22: { sportType: 'swimming', label: 'Pool swimming' },
  23: { sportType: 'swimming', label: 'Openwater swimming' },
  29: { sportType: 'mountaineering', label: 'Trekking / Alpine' },
  74: { sportType: 'hiking', label: 'Trekking' },
  82: { sportType: 'treadmill', label: 'Treadmill' },
};

export function normalizeSportType(
  rawSport?: unknown,
  fallbackActivityId?: unknown
): {
  sportType: WorkoutSportType;
  rawSportName: string | null;
} {
  const rawStr =
    typeof rawSport === 'string'
      ? rawSport.trim()
      : typeof rawSport === 'number'
      ? String(rawSport)
      : '';
  const lower = rawStr.toLowerCase();

  const tryNumericCode = (candidate: unknown) => {
    const n =
      typeof candidate === 'number' && Number.isInteger(candidate)
        ? candidate
        : typeof candidate === 'string' && /^\d{1,3}$/.test(candidate.trim())
        ? Number(candidate.trim())
        : null;
    if (n !== null && n in SUUNTO_NUMERIC_ACTIVITY_MAP) {
      const mapped = SUUNTO_NUMERIC_ACTIVITY_MAP[n];
      return { sportType: mapped.sportType, rawSportName: rawStr && !/^\d+$/.test(rawStr) ? rawStr : mapped.label };
    }
    return null;
  };

  if (!lower) {
    const byFallback = tryNumericCode(fallbackActivityId);
    if (byFallback) return byFallback;
    return { sportType: 'running', rawSportName: null };
  }

  const directNumeric = /^\d{1,3}$/.test(lower) ? tryNumericCode(lower) : null;
  if (directNumeric) return directNumeric;

  if (lower.includes('trail') || lower.includes('越野')) {
    return { sportType: 'trail_running', rawSportName: rawStr };
  }
  if (lower.includes('treadmill') || lower.includes('跑步机') || lower.includes('indoor_running')) {
    return { sportType: 'treadmill', rawSportName: rawStr };
  }
  if (lower.includes('run') || lower.includes('跑') || lower === 'running') {
    return { sportType: 'running', rawSportName: rawStr };
  }
  if (lower.includes('cycl') || lower.includes('bike') || lower.includes('骑')) {
    return { sportType: 'cycling', rawSportName: rawStr };
  }
  if (lower.includes('swim') || lower.includes('泳')) {
    return { sportType: 'swimming', rawSportName: rawStr };
  }
  if (
    lower.includes('mountaineer') ||
    lower.includes('alpine') ||
    lower.includes('climbing') ||
    lower.includes('登山') ||
    lower.includes('爬山') ||
    lower.includes('攀登')
  ) {
    return { sportType: 'mountaineering', rawSportName: rawStr };
  }
  if (
    lower.includes('hike') ||
    lower.includes('hiking') ||
    lower.includes('trek') ||
    lower.includes('backpacking') ||
    lower.includes('徒步') ||
    lower.includes('远足')
  ) {
    return { sportType: 'hiking', rawSportName: rawStr };
  }
  if (
    lower.includes('walk') ||
    lower.includes('步行') ||
    lower.includes('健走') ||
    lower.includes('散步')
  ) {
    return { sportType: 'walking', rawSportName: rawStr };
  }
  if (lower.includes('strength') || lower.includes('gym') || lower.includes('力量')) {
    return { sportType: 'strength', rawSportName: rawStr };
  }

  const byFallbackCode = tryNumericCode(fallbackActivityId);
  if (byFallbackCode) {
    return { sportType: byFallbackCode.sportType, rawSportName: rawStr || byFallbackCode.rawSportName };
  }

  return { sportType: 'other', rawSportName: rawStr };
}

/**
 * 从 MCP tools/call 返回结构中递归抽取结构化 JSON 对象或记录数组
 */
export function extractStructuredPayloads(result: McpToolCallResult): unknown[] {
  const items: unknown[] = [];

  if (result.structuredContent) {
    items.push(result.structuredContent);
  }

  for (const part of result.content || []) {
    if (part.type === 'text' && typeof part.text === 'string') {
      const trimmed = part.text.trim();
      if (!trimmed) continue;
      try {
        items.push(JSON.parse(trimmed));
        continue;
      } catch {
        // 尝试从 Markdown ```json ... ``` 代码块中抽取 JSON
        const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
        if (fence?.[1]) {
          try {
            items.push(JSON.parse(fence[1].trim()));
            continue;
          } catch {
            // 继续降级
          }
        }
        items.push({ rawText: trimmed });
      }
    } else if (part && typeof part === 'object' && !('text' in part)) {
      items.push(part);
    }
  }

  return items;
}

function unwrapRecordArray(payloads: unknown[], preferredKeys: string[]): Record<string, unknown>[] {
  const collected: Record<string, unknown>[] = [];

  const visit = (node: unknown, depth = 0) => {
    if (!node || depth > 4) return;
    if (Array.isArray(node)) {
      for (const el of node) {
        if (el && typeof el === 'object' && !Array.isArray(el)) {
          collected.push(el as Record<string, unknown>);
        } else {
          visit(el, depth + 1);
        }
      }
      return;
    }

    if (typeof node === 'object') {
      const rec = node as Record<string, unknown>;
      for (const key of preferredKeys) {
        if (key in rec && rec[key] !== undefined) {
          visit(rec[key], depth + 1);
          return;
        }
      }
      let foundArray = false;
      for (const value of Object.values(rec)) {
        if (Array.isArray(value)) {
          visit(value, depth + 1);
          foundArray = true;
        } else if (value && typeof value === 'object' && 'items' in (value as Record<string, unknown>)) {
          visit(value, depth + 1);
          foundArray = true;
        }
      }
      if (!foundArray && Object.keys(rec).length > 1 && !('rawText' in rec)) {
        collected.push(rec);
      }
    }
  };

  for (const p of payloads) {
    visit(p, 0);
  }
  return collected;
}

function getFieldValue(
  rec: Record<string, unknown>,
  key: string,
  caseInsensitive = false
): unknown {
  if (rec[key] !== undefined && rec[key] !== null && rec[key] !== '') {
    return rec[key];
  }
  if (!caseInsensitive) return undefined;
  const targetLower = key.toLowerCase();
  for (const [k, v] of Object.entries(rec)) {
    if (k.toLowerCase() === targetLower && v !== undefined && v !== null && v !== '') {
      return v;
    }
  }
  return undefined;
}

function pickFirst(
  rec: Record<string, unknown>,
  keys: string[],
  caseInsensitive = false
): unknown {
  for (const k of keys) {
    const val = getFieldValue(rec, k, caseInsensitive);
    if (val !== undefined) return val;
  }
  return undefined;
}

function pickFirstMatch(
  recs: Array<Record<string, unknown> | undefined>,
  keys: string[],
  caseInsensitive = false
): { key: string; value: unknown } | null {
  for (const k of keys) {
    for (const rec of recs) {
      if (!rec) continue;
      const val = getFieldValue(rec, k, caseInsensitive);
      if (val !== undefined) {
        return { key: k, value: val };
      }
    }
  }
  return null;
}

function pickFirstFrom(
  recs: Array<Record<string, unknown> | undefined>,
  keys: string[],
  caseInsensitive = false
): unknown {
  return pickFirstMatch(recs, keys, caseInsensitive)?.value;
}

function extractTssValue(rawVal: unknown): number | null {
  const direct = toFiniteNumber(rawVal);
  if (direct !== null) return Number(direct.toFixed(2));
  if (rawVal && typeof rawVal === 'object' && !Array.isArray(rawVal)) {
    const obj = rawVal as Record<string, unknown>;
    const nested = toFiniteNumber(
      pickFirst(obj, ['trainingStressScore', 'training_stress_score', 'tss', 'score', 'value'], true)
    );
    if (nested !== null) return Number(nested.toFixed(2));
  }
  return null;
}

export function normalizeWorkoutRecord(
  raw: Record<string, unknown>,
  userId: string,
  nowIso = new Date().toISOString(),
  tzOffset?: string
): WorkoutRecord | null {
  const summaryObj =
    raw.summary && typeof raw.summary === 'object' && !Array.isArray(raw.summary)
      ? (raw.summary as Record<string, unknown>)
      : undefined;
  const sources = [raw, summaryObj];

  // 优先提取单次运动唯一标识（workoutKey / workoutId），严禁让代表运动类型枚举的小整数 activityId (0..300) 抢占唯一键导致同类运动被去重覆盖
  const primaryExternalRaw = pickFirstFrom(sources, [
    'workoutKey',
    'workout_key',
    'workoutId',
    'workout_id',
    'exerciseId',
    'exercise_id',
    'id',
    'key',
  ]);
  const fallbackActivityIdRaw = pickFirstFrom(sources, ['activityId', 'activity_id']);
  const isSmallSportEnumCode = (val: unknown): boolean => {
    if (typeof val === 'number') return Number.isInteger(val) && val >= 0 && val <= 300;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      return /^\d{1,3}$/.test(trimmed) && Number(trimmed) <= 300;
    }
    return false;
  };
  const externalRaw =
    primaryExternalRaw !== undefined && !isSmallSportEnumCode(primaryExternalRaw)
      ? primaryExternalRaw
      : fallbackActivityIdRaw !== undefined && !isSmallSportEnumCode(fallbackActivityIdRaw)
      ? fallbackActivityIdRaw
      : primaryExternalRaw !== undefined
      ? undefined
      : undefined;
  const externalId = externalRaw !== undefined ? String(externalRaw) : undefined;

  const startRaw = pickFirstFrom(sources, [
    'startTime',
    'start_time',
    'startedAt',
    'started_at',
    'localStartTime',
    'dateTime',
    'date',
    'timestamp',
  ]);
  const explicitLocalDate = pickFirstFrom(sources, ['localDate', 'local_date']);
  const localDate = explicitLocalDate
    ? extractLocalDate(explicitLocalDate, tzOffset)
    : extractLocalDate(startRaw, tzOffset);
  const startedAt = normalizeTimestampIso(startRaw, localDate, tzOffset);

  // 时长拆解：区分「实际运动时间（moving time）」、「总历时（elapsed time）」与「暂停时间（pause time）」
  let movingDurationSec: number | null;
  const movingRaw = pickFirstFrom(sources, [
    'movingTimeSeconds',
    'moving_time_seconds',
    'movingTime',
    'moving_time',
    'activeTimeSeconds',
    'active_time_seconds',
    'activeTime',
    'active_time',
  ]);
  if (typeof movingRaw === 'string' && movingRaw.includes(':')) {
    movingDurationSec = parseDurationStringToSec(movingRaw);
  } else {
    movingDurationSec = toFiniteNumber(movingRaw);
  }

  let elapsedDurationSec: number | null;
  const elapsedRaw = pickFirstFrom(sources, [
    'totalTimeSeconds',
    'total_time_seconds',
    'elapsedTimeSeconds',
    'elapsed_time_seconds',
    'totalTime',
    'total_time',
    'elapsedTime',
    'elapsed_time',
  ]);
  if (typeof elapsedRaw === 'string' && elapsedRaw.includes(':')) {
    elapsedDurationSec = parseDurationStringToSec(elapsedRaw);
  } else {
    elapsedDurationSec = toFiniteNumber(elapsedRaw);
  }

  // 若无直接 elapsed，但有 stopTime 和 startTime，计算差值
  if (elapsedDurationSec === null) {
    const stopRaw = pickFirstFrom(sources, ['stopTime', 'stop_time', 'endedAt', 'ended_at']);
    if (stopRaw && startRaw) {
      try {
        const startMs = new Date(String(startRaw)).getTime();
        const stopMs = new Date(String(stopRaw)).getTime();
        if (!isNaN(startMs) && !isNaN(stopMs) && stopMs > startMs) {
          elapsedDurationSec = Math.round((stopMs - startMs) / 1000);
        }
      } catch {}
    }
  }

  // 显式通用 durationSec
  let genericDurationSec: number | null;
  const durSecVal = pickFirstFrom(sources, [
    'durationSec',
    'duration_sec',
    'durationSeconds',
    'duration_seconds',
    'durationInSeconds',
  ]);
  if (typeof durSecVal === 'string' && durSecVal.includes(':')) {
    genericDurationSec = parseDurationStringToSec(durSecVal);
  } else {
    genericDurationSec = toFiniteNumber(durSecVal);
  }

  if (genericDurationSec === null) {
    const durMin = toFiniteNumber(pickFirstFrom(sources, ['durationMinutes', 'duration_minutes', 'durationMin']));
    if (durMin !== null) {
      genericDurationSec = durMin * 60;
    } else {
      const genericDur = pickFirstFrom(sources, ['duration']);
      if (typeof genericDur === 'string') {
        genericDurationSec = parseDurationStringToSec(genericDur) ?? toFiniteNumber(genericDur);
      } else {
        genericDurationSec = toFiniteNumber(genericDur);
      }
    }
  }

  // 暂停时间
  let pauseDurationSec: number | null = toFiniteNumber(
    pickFirstFrom(sources, ['pauseDuration', 'pause_duration', 'pauseDurationSeconds', 'pause_duration_seconds', 'pauseTime', 'pause_time'])
  );

  // 综合归一化：优先实际运动时间，避免长暂停将周运动时长异常拉高；实测 0 秒必须保留为 0
  let durationSec: number | null = null;
  if (movingDurationSec !== null && movingDurationSec > 0) {
    durationSec = movingDurationSec;
  } else if (genericDurationSec !== null && genericDurationSec >= 0) {
    durationSec = genericDurationSec;
  } else if (elapsedDurationSec !== null && elapsedDurationSec >= 0) {
    durationSec = elapsedDurationSec;
  } else if (movingDurationSec === 0) {
    durationSec = 0;
  }

  // 若总历时与运动时间均具备，补齐暂停时间
  if (elapsedDurationSec !== null && durationSec !== null && elapsedDurationSec > durationSec) {
    if (pauseDurationSec === null) {
      pauseDurationSec = Math.max(0, elapsedDurationSec - durationSec);
    }
  }

  // 距离（米）
  let distanceMeters: number | null = toFiniteNumber(
    pickFirstFrom(sources, ['distanceMeters', 'distance_meters', 'totalDistance', 'total_distance', 'distance_m'])
  );
  if (distanceMeters === null) {
    const kmVal = toFiniteNumber(pickFirstFrom(sources, ['distanceKm', 'distance_km']));
    if (kmVal !== null) {
      distanceMeters = kmVal * 1000;
    } else {
      const rawDistanceField = pickFirstFrom(sources, ['distance']);
      if (rawDistanceField !== undefined) {
        const dObj = rawDistanceField as Record<string, unknown> | undefined;
        if (dObj && typeof dObj === 'object' && 'unit' in dObj) {
          const val = toFiniteNumber(dObj.value ?? dObj.amount);
          const unit = String(dObj.unit || '').toLowerCase();
          if (val !== null) {
            distanceMeters = unit.includes('km') ? val * 1000 : val;
          }
        } else {
          const rawDistStr = typeof rawDistanceField === 'string' ? rawDistanceField.toLowerCase() : '';
          const val = toFiniteNumber(rawDistanceField);
          if (val !== null) {
            const explicitUnit = String(
              pickFirstFrom(sources, ['distanceUnit', 'distance_unit']) || ''
            ).toLowerCase();
            if (rawDistStr.includes('km') || explicitUnit.includes('km') || explicitUnit.includes('公里')) {
              distanceMeters = val * 1000;
            } else if (explicitUnit === 'm' || explicitUnit.includes('米')) {
              distanceMeters = val;
            } else if (val > 0 && val < 150 && durationSec && durationSec > 60 && val / durationSec < 0.25) {
              distanceMeters = Math.round(val * 1000);
            } else {
              distanceMeters = val;
            }
          }
        }
      }
    }
  }

  if (durationSec === null && distanceMeters === null && !externalId) {
    return null;
  }

  const finalDurationSec =
    durationSec !== null && durationSec >= 0 ? Math.round(durationSec) : null;
  const finalDistanceMeters =
    distanceMeters !== null && distanceMeters >= 0 ? Math.round(distanceMeters) : null;

  // 心率（avg / max / min）
  const hrNested = (raw.heartRate || raw.heart_rate || raw.hr) as Record<string, unknown> | undefined;
  const avgHrRaw = toFiniteNumber(
    pickFirstFrom(sources, [
      'hrAvgValue',
      'avgHrBpm',
      'avg_hr_bpm',
      'avgHr',
      'avg_hr',
      'averageHeartRate',
      'averageHeartRateBpm',
      'avgHeartRate',
      'hrAvg',
    ]) ?? (hrNested && typeof hrNested === 'object' ? hrNested.avg ?? hrNested.average : undefined)
  );
  const maxHrRaw = toFiniteNumber(
    pickFirstFrom(sources, [
      'hrMaxValue',
      'maxHrBpm',
      'max_hr_bpm',
      'maxHr',
      'max_hr',
      'maxHeartRate',
      'maxHeartRateBpm',
      'hrMax',
    ]) ?? (hrNested && typeof hrNested === 'object' ? hrNested.max ?? hrNested.maximum : undefined)
  );
  const minHrRaw = toFiniteNumber(
    pickFirstFrom(sources, [
      'hrMinValue',
      'minHrBpm',
      'min_hr_bpm',
      'minHr',
      'min_hr',
      'minHeartRate',
      'minHeartRateBpm',
      'hrMin',
    ]) ?? (hrNested && typeof hrNested === 'object' ? hrNested.min ?? hrNested.minimum : undefined)
  );

  // 配速（秒/公里）
  let avgPaceSecPerKm = parsePaceStringToSecPerKm(
    pickFirstFrom(sources, ['avgPaceSecPerKm', 'avg_pace_sec_per_km', 'avgPace', 'avg_pace', 'pace', 'averagePace'])
  );
  if (avgPaceSecPerKm === null) {
    const avgSpeedMps = toFiniteNumber(
      pickFirstFrom(sources, ['avgSpeed', 'avg_speed', 'averageSpeed', 'speedAvg'])
    );
    if (avgSpeedMps !== null && avgSpeedMps > 0.2 && avgSpeedMps < 20) {
      avgPaceSecPerKm = Math.round(1000 / avgSpeedMps);
    } else if (
      finalDistanceMeters !== null &&
      finalDistanceMeters >= 50 &&
      finalDurationSec !== null &&
      finalDurationSec > 0
    ) {
      avgPaceSecPerKm = Math.round(finalDurationSec / (finalDistanceMeters / 1000));
    }
  }

  const rawSportField = pickFirstFrom(sources, [
    'sportType',
    'sport_type',
    'sportName',
    'sport_name',
    'workoutType',
    'workout_type',
    'sport',
    'activityName',
    'activity_name',
    'activityType',
    'activity_type',
    'type',
  ]);
  const numericSportCode = pickFirstFrom(sources, ['activityId', 'activity_id', 'sportId', 'sport_id']);
  const { sportType, rawSportName } = normalizeSportType(rawSportField, numericSportCode);

  const sportLabelMap: Record<WorkoutSportType, string> = {
    running: '户外跑步',
    trail_running: '越野跑',
    treadmill: '跑步机',
    cycling: '骑行',
    swimming: '游泳',
    walking: '步行',
    hiking: '徒步',
    mountaineering: '登山',
    strength: '力量训练',
    other: '运动训练',
  };

  const explicitTitle = pickFirstFrom(sources, ['title', 'name', 'workoutName', 'activityTitle']);
  const title =
    typeof explicitTitle === 'string' && explicitTitle.trim()
      ? explicitTitle.trim().slice(0, 160)
      : `${rawSportName || sportLabelMap[sportType]} · ${localDate}`;

  const caloriesRaw = toFiniteNumber(
    pickFirstFrom(sources, [
      'caloriesKcal',
      'calories_kcal',
      'energy',
      'totalEnergy',
      'energyKcal',
      'activeCalories',
      'calories',
      'energyConsumption',
      'kcal',
    ])
  );
  const ascentRaw = toFiniteNumber(
    pickFirstFrom([summaryObj, raw], [
      'ascentMeters',
      'ascent_meters',
      'totalAscent',
      'total_ascent',
      'ascent',
      'elevationGain',
    ])
  );
  const stepCountRaw = toFiniteNumber(
    pickFirstFrom(sources, ['stepCount', 'step_count', 'steps', 'totalSteps'])
  );
  const trainingLoadRaw = extractTssValue(
    pickFirstFrom(sources, ['tss', 'trainingLoad', 'training_load'])
  );

  // 平均速度（km/h）及计算基准说明（优先使用实际运动时间计算，避免长时间暂停导致速度严重失真）
  let avgSpeedKmPerHour: number | null = null;
  let speedBasis: 'moving_time' | 'elapsed_time' | 'device' | undefined = undefined;
  const rawAvgSpeed = toFiniteNumber(
    pickFirstFrom(sources, ['avgSpeed', 'avg_speed', 'averageSpeed', 'speedAvg', 'avgSpeedKmh', 'avg_speed_kmh'])
  );

  // 若有实际运动时长且存在显著长暂停（暂停 > 10分钟或总历时超过运动用时1.5倍），优先按实际运动用时计算速度
  const hasSignificantPause = movingDurationSec && elapsedDurationSec && (elapsedDurationSec - movingDurationSec >= 600 || elapsedDurationSec > movingDurationSec * 1.5);
  if (hasSignificantPause && finalDistanceMeters !== null && finalDistanceMeters > 0 && movingDurationSec && movingDurationSec > 0) {
    avgSpeedKmPerHour = Number(((finalDistanceMeters / 1000) / (movingDurationSec / 3600)).toFixed(2));
    speedBasis = 'moving_time';
  } else if (rawAvgSpeed !== null && rawAvgSpeed > 0) {
    avgSpeedKmPerHour = rawAvgSpeed < 30 ? Number((rawAvgSpeed * 3.6).toFixed(2)) : Number(rawAvgSpeed.toFixed(2));
    speedBasis = 'device';
  } else if (finalDistanceMeters !== null && finalDistanceMeters > 0) {
    const calcDuration = (movingDurationSec && movingDurationSec > 0) ? movingDurationSec : finalDurationSec;
    if (calcDuration !== null && calcDuration > 0) {
      avgSpeedKmPerHour = Number(((finalDistanceMeters / 1000) / (calcDuration / 3600)).toFixed(2));
      speedBasis = (movingDurationSec && movingDurationSec > 0) ? 'moving_time' : 'elapsed_time';
    }
  }

  const safeAvgHr = avgHrRaw !== null && avgHrRaw >= 20 && avgHrRaw <= 260 ? Math.round(avgHrRaw) : null;
  const safeMaxHr = maxHrRaw !== null && maxHrRaw >= 20 && maxHrRaw <= 260 ? Math.round(maxHrRaw) : null;
  const safeMinHr = minHrRaw !== null && minHrRaw >= 20 && minHrRaw <= 260 ? Math.round(minHrRaw) : null;

  return {
    id: createUuidV4(),
    userId,
    source: 'suunto_mcp',
    externalId: externalId || `${localDate}:${sportType}:${finalDurationSec ?? 'na'}:${finalDistanceMeters ?? 'na'}`,
    sportType,
    rawSportName,
    title,
    startedAt,
    localDate,
    durationSec: finalDurationSec,
    elapsedDurationSec: elapsedDurationSec !== null && elapsedDurationSec >= 0 ? Math.round(elapsedDurationSec) : null,
    movingDurationSec: movingDurationSec !== null && movingDurationSec >= 0 ? Math.round(movingDurationSec) : null,
    pauseDurationSec: pauseDurationSec !== null && pauseDurationSec >= 0 ? Math.round(pauseDurationSec) : null,
    avgSpeedKmPerHour,
    speedCalculationBasis: speedBasis,
    distanceMeters: finalDistanceMeters,
    avgPaceSecPerKm: avgPaceSecPerKm !== null && avgPaceSecPerKm > 0 ? Math.round(avgPaceSecPerKm) : null,
    avgHrBpm: safeAvgHr,
    maxHrBpm: safeMaxHr,
    minHrBpm: safeMinHr,
    caloriesKcal: caloriesRaw !== null && caloriesRaw >= 0 ? Math.round(caloriesRaw) : null,
    ascentMeters: ascentRaw !== null && ascentRaw >= 0 ? Number(ascentRaw.toFixed(1)) : null,
    stepCount: stepCountRaw !== null && stepCountRaw >= 0 ? Math.round(stepCountRaw) : null,
    trainingLoad: trainingLoadRaw,
    notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 1000) : null,
    rawMetrics: raw,
    syncedAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

function isSuuntoSleepPayload(recs: Array<Record<string, unknown> | undefined>): boolean {
  const keys = new Set<string>();
  for (const r of recs) {
    if (!r) continue;
    for (const k of Object.keys(r)) {
      keys.add(k.toLowerCase());
    }
  }
  return (
    recs.length > 1 ||
    keys.has('entrydata') ||
    keys.has('sleepid') ||
    keys.has('sleepqualityscore') ||
    keys.has('isnap') ||
    keys.has('deepsleepduration') ||
    keys.has('remsleepduration') ||
    keys.has('lightsleepduration') ||
    keys.has('avghrv') ||
    keys.has('hravg') ||
    keys.has('hrmin')
  );
}

function buildCanonicalSleepExternalId(params: {
  sleepIdRaw?: string;
  bedtimeIso?: string | null;
  isNap: boolean;
  date: string;
}): { canonicalId: string; rawSleepId?: string } {
  const kind = params.isNap ? 'nap' : 'main';
  if (params.bedtimeIso) {
    return {
      canonicalId: `sleep:${kind}:${params.bedtimeIso}`,
      rawSleepId: params.sleepIdRaw,
    };
  }
  if (params.sleepIdRaw) {
    return {
      canonicalId: params.sleepIdRaw,
      rawSleepId: params.sleepIdRaw,
    };
  }
  return {
    canonicalId: `sleep:${kind}:${params.date}`,
    rawSleepId: undefined,
  };
}

export function normalizeSleepItem(
  raw: Record<string, unknown>,
  userId: string,
  nowIso = new Date().toISOString(),
  tzOffset?: string,
  options?: { allowStandaloneRecovery?: boolean }
): { sleep: SleepRecord | null; recovery: RecoveryRecord | null; rawSleepId?: string } {
  const entryData =
    raw.entryData && typeof raw.entryData === 'object' && !Array.isArray(raw.entryData)
      ? (raw.entryData as Record<string, unknown>)
      : raw.entry_data && typeof raw.entry_data === 'object' && !Array.isArray(raw.entry_data)
      ? (raw.entry_data as Record<string, unknown>)
      : undefined;
  const sources = [entryData, raw];
  const suuntoShape = isSuuntoSleepPayload(sources);

  const isNapRaw = pickFirstFrom(sources, ['IsNap', 'isNap', 'is_nap', 'nap'], true);
  const isNap = typeof isNapRaw === 'boolean' ? isNapRaw : isNapRaw === 1 || isNapRaw === 'true';

  const bedtimeRaw = pickFirstFrom(sources, ['bedtime', 'bedTime', 'sleepStart', 'startTime', 'start_time', 'timestamp'], true);
  const wakeRaw = pickFirstFrom(sources, ['wakeTime', 'wake_time', 'sleepEnd', 'endTime', 'end_time'], true);
  const explicitDateRaw = pickFirstFrom(sources, ['date', 'sleepDate', 'sleep_date', 'recordDate', 'record_date'], true);

  let durationSecExact: number | null = null;
  let durationMinutes = toFiniteNumber(
    pickFirstFrom(sources, ['durationMinutes', 'duration_minutes', 'totalSleepMinutes', 'sleepDurationMinutes'], true)
  );
  if (durationMinutes === null) {
    const durSecMatch = pickFirstMatch(
      sources,
      ['durationSec', 'duration_sec', 'durationSeconds', 'duration', 'totalSleepTime', 'sleepDuration'],
      true
    );
    const durVal = toFiniteNumber(durSecMatch?.value);
    if (durVal !== null && durVal >= 0) {
      const matchedKey = durSecMatch?.key.toLowerCase() || '';
      const isSeconds =
        suuntoShape ||
        matchedKey.includes('sec') ||
        (matchedKey.includes('duration') && !matchedKey.includes('min')) ||
        durVal > 1440;
      if (isSeconds) {
        durationSecExact = durVal;
        durationMinutes = Math.round(durVal / 60);
      } else {
        durationMinutes = Math.round(durVal);
      }
    } else {
      const durHours = toFiniteNumber(pickFirstFrom(sources, ['durationHours', 'sleepHours'], true));
      if (durHours !== null && durHours >= 0) {
        durationMinutes = Math.round(durHours * 60);
      }
    }
  }

  const bedtimeIso =
    bedtimeRaw !== undefined
      ? normalizeTimestampIso(bedtimeRaw, undefined, tzOffset)
      : null;

  let wakeTimeIso: string | null =
    wakeRaw !== undefined
      ? normalizeTimestampIso(wakeRaw, undefined, tzOffset)
      : null;
  if (!wakeTimeIso && bedtimeIso && (durationSecExact !== null || durationMinutes !== null)) {
    const bedMs = Date.parse(bedtimeIso);
    if (!Number.isNaN(bedMs)) {
      const durMs = (durationSecExact !== null ? durationSecExact : (durationMinutes || 0) * 60) * 1000;
      wakeTimeIso = new Date(bedMs + durMs).toISOString();
    }
  }

  const date = explicitDateRaw !== undefined
    ? extractLocalDate(explicitDateRaw, tzOffset)
    : wakeTimeIso
    ? extractLocalDate(wakeTimeIso, tzOffset)
    : bedtimeRaw !== undefined
    ? extractLocalDate(bedtimeRaw, tzOffset)
    : getLocalIsoDate();

  const stageToMin = (keys: string[]): number | null => {
    const m = pickFirstMatch(sources, keys, true);
    if (!m) return null;
    const v = toFiniteNumber(m.value);
    if (v === null || v < 0) return null;
    const lowerKey = m.key.toLowerCase();
    const isMinutesKey = lowerKey.includes('minute') || lowerKey.endsWith('min');
    if (isMinutesKey) return Math.round(v);
    const isSec = suuntoShape || lowerKey.includes('sec') || lowerKey.includes('duration') || v > 1440;
    return isSec ? Math.round(v / 60) : Math.round(v);
  };

  let deepSleepMinutes = stageToMin(['deepSleepMinutes', 'deep_sleep_minutes', 'deepSleepSec', 'deepSleepDuration', 'deep']);
  let remSleepMinutes = stageToMin(['remSleepMinutes', 'rem_sleep_minutes', 'remSleepSec', 'remSleepDuration', 'rem']);
  let lightSleepMinutes = stageToMin(['lightSleepMinutes', 'light_sleep_minutes', 'lightSleepSec', 'lightSleepDuration', 'light']);
  let awakeMinutes = stageToMin([
    'awakeMinutes',
    'awake_minutes',
    'awakeSec',
    'awakeDuration',
    'wakeAfterSleepOnsetDuration',
    'waso',
    'awake',
  ]);

  if (awakeMinutes === null && suuntoShape) {
    const wasoMin = stageToMin(['wakeAfterSleepOnsetDuration', 'waso']);
    const latencyMin = stageToMin(['sleepOnsetLatencyDuration', 'latencyDuration', 'latency']);
    const wakeBeforeMin = stageToMin(['wakeBeforeOffBedDuration', 'wakeBeforeSleepEndDuration']);
    const parts = [wasoMin, latencyMin, wakeBeforeMin].filter((v): v is number => v !== null);
    if (parts.length > 0) {
      awakeMinutes = parts.reduce((sum, v) => sum + v, 0);
    }
  }

  // Suunto 小睡 (IsNap=true) 不返回睡眠分期，若全部阶段均为 0 视为“未提供”而非 0
  if (
    isNap &&
    (durationMinutes ?? 0) > 0 &&
    (deepSleepMinutes ?? 0) === 0 &&
    (remSleepMinutes ?? 0) === 0 &&
    (lightSleepMinutes ?? 0) === 0
  ) {
    deepSleepMinutes = null;
    remSleepMinutes = null;
    lightSleepMinutes = null;
    awakeMinutes = awakeMinutes === 0 ? null : awakeMinutes;
  }

  let sleepScore = toFiniteNumber(
    pickFirstFrom(sources, ['sleepScore', 'sleep_score', 'sleepQualityScore', 'score'], true)
  );
  // Suunto 对小睡及未分期短片断返回哨兵值 SleepQualityScore: 0，不应误展示为实测 0 分
  if (
    suuntoShape &&
    sleepScore === 0 &&
    (isNap || ((deepSleepMinutes ?? 0) === 0 && (remSleepMinutes ?? 0) === 0))
  ) {
    sleepScore = null;
  }

  const avgHrBpm = toFiniteNumber(
    pickFirstFrom(sources, ['avgHrBpm', 'avg_hr_bpm', 'hrAvg', 'avgHr', 'avg_hr', 'avgSleepHr'], true)
  );
  const minHrBpm = toFiniteNumber(
    pickFirstFrom(sources, ['minHrBpm', 'min_hr_bpm', 'hrMin', 'minHr', 'min_hr'], true)
  );
  const hrvMs = toFiniteNumber(
    pickFirstFrom(sources, ['hrvMs', 'hrv_ms', 'avgHrv', 'hrv', 'averageHrv', 'rmssd'], true)
  );
  const recoveryScore = toFiniteNumber(
    pickFirstFrom(sources, ['recoveryScore', 'recovery_score', 'recovery', 'sleepRecovery'], true)
  );
  const resourcesPercent = toFiniteNumber(
    pickFirstFrom(sources, ['resourcesPercent', 'resources', 'bodyResources', 'energyLevel'], true)
  );

  const sleepIdRawVal = pickFirstFrom(sources, ['sleepId', 'sleep_id', 'id', 'key'], true);
  const { canonicalId, rawSleepId } = buildCanonicalSleepExternalId({
    sleepIdRaw: sleepIdRawVal !== undefined ? String(sleepIdRawVal) : undefined,
    bedtimeIso,
    isNap,
    date,
  });

  const safeSleepAvgHr = avgHrRawSafe(avgHrBpm);
  const safeSleepMinHr = avgHrRawSafe(minHrBpm);
  const safeHrvMs = hrvMs !== null && hrvMs >= 0 && hrvMs <= 400 ? Number(hrvMs.toFixed(1)) : null;

  const hasSleepData =
    durationMinutes !== null ||
    sleepScore !== null ||
    deepSleepMinutes !== null ||
    remSleepMinutes !== null ||
    lightSleepMinutes !== null ||
    bedtimeRaw !== undefined ||
    readSleepTimeline(raw, bedtimeIso, wakeTimeIso).length > 0;

  const sleep: SleepRecord | null = hasSleepData
    ? {
        id: createUuidV4(),
        userId,
        source: 'suunto_mcp',
        externalId: canonicalId,
        date,
        bedtime: bedtimeIso,
        wakeTime: wakeTimeIso,
        isNap,
        durationMinutes:
          durationMinutes !== null && durationMinutes >= 0 && durationMinutes <= 1440
            ? Math.round(durationMinutes)
            : null,
        deepSleepMinutes,
        remSleepMinutes,
        lightSleepMinutes,
        awakeMinutes,
        sleepScore: sleepScore !== null && sleepScore >= 0 && sleepScore <= 100 ? Math.round(sleepScore) : null,
        avgHrBpm: safeSleepAvgHr,
        minHrBpm: safeSleepMinHr,
        hrvMs: safeHrvMs,
        recoveryScore:
          recoveryScore !== null && recoveryScore >= 0 && recoveryScore <= 100
            ? Math.round(recoveryScore)
            : null,
        quality:
          sleepScore !== null && sleepScore > 0
            ? Math.max(1, Math.min(5, Math.round(sleepScore / 20)))
            : null,
        notes: null,
        rawMetrics: rawSleepId ? { ...raw, __rawSleepId: rawSleepId } : raw,
        syncedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      }
    : null;

  // 注意：独立恢复记录只来自 recovery 类别工具或含明确恢复字段 (recoveryScore/resourcesPercent/atl/ctl/tsb/restingHr/steps/readiness) 的对象
  // 不得将 get_sleep_summary 自带的 AvgHRV/HRAvg 伪装为“独立恢复接口成功返回”
  const steps = toFiniteNumber(pickFirstFrom(sources, ['steps', 'stepCount', 'step_count', 'dailySteps'], true));
  const restingHr = toFiniteNumber(
    pickFirstFrom(sources, ['restingHrBpm', 'resting_hr', 'restingHr', 'rhr'], true)
  );
  const atl = toFiniteNumber(pickFirstFrom(sources, ['atl', 'fatigue'], true));
  const ctl = toFiniteNumber(pickFirstFrom(sources, ['ctl', 'fitness'], true));
  const tsb = toFiniteNumber(pickFirstFrom(sources, ['tsb', 'form', 'trainingStatusBalance'], true));
  const readinessRaw = pickFirstFrom(sources, ['readinessLabel', 'readiness', 'recoveryStatus', 'statusLabel'], true);

  const allowRecoveryFromSleepTool = options?.allowStandaloneRecovery !== false;
  const heart = allowRecoveryFromSleepTool ? readHeartMetrics(raw, date) : null;
  const baseline = readHrvBaseline(raw);
  const range = readHrvRange(raw);
  const fitness = readFitnessMetrics(raw);
  const hasExplicitRecoveryMetrics =
    recoveryScore !== null ||
    resourcesPercent !== null ||
    restingHr !== null ||
    steps !== null ||
    atl !== null ||
    ctl !== null ||
    tsb !== null ||
    readinessRaw !== undefined || baseline !== null || range !== null ||
    fitness.vo2Max !== null || fitness.fitnessAge !== null ||
    (allowRecoveryFromSleepTool && readTrainingForecast(raw).length > 0) ||
    (heart !== null && (heart.allDayHrSamples.length > 0 || heart.allDayHrAvgBpm !== null ||
      heart.allDayHrMaxBpm !== null || heart.allDayHrMinBpm !== null || heart.daytimeMinHrBpm !== null));
  const hasRecoveryData =
    hasExplicitRecoveryMetrics || (allowRecoveryFromSleepTool && safeHrvMs !== null);

  const recovery: RecoveryRecord | null = hasRecoveryData
    ? {
        id: createUuidV4(),
        userId,
        source: 'suunto_mcp',
        externalId: `recovery:${date}`,
        date,
        recoveryScore:
          recoveryScore !== null && recoveryScore >= 0 && recoveryScore <= 100
            ? Math.round(recoveryScore)
            : null,
        resourcesPercent:
          resourcesPercent !== null && resourcesPercent >= 0 && resourcesPercent <= 100
            ? Math.round(resourcesPercent)
            : null,
        restingHrBpm: avgHrRawSafe(restingHr),
        ...(heart ? {
          ...heart,
          allDayHrMinBpm: heart.allDayHrMinBpm === null ? null : Math.round(heart.allDayHrMinBpm),
          allDayHrMaxBpm: heart.allDayHrMaxBpm === null ? null : Math.round(heart.allDayHrMaxBpm),
          allDayHrAvgBpm: heart.allDayHrAvgBpm === null ? null : Math.round(heart.allDayHrAvgBpm),
          daytimeMinHrBpm: heart.daytimeMinHrBpm === null ? null : Math.round(heart.daytimeMinHrBpm),
        } : {}),
        hrvBaselineMs: baseline,
        hrvMs: safeHrvMs,
        steps: steps !== null && steps >= 0 ? Math.round(steps) : null,
        atl,
        ctl,
        tsb,
        readinessLabel: typeof readinessRaw === 'string' ? readinessRaw.slice(0, 120) : null,
        rawMetrics: raw,
        syncedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      }
    : null;

  return { sleep, recovery, rawSleepId };
}

function avgHrRawSafe(val: number | null): number | null {
  return val !== null && val >= 20 && val <= 240 ? Math.round(val) : null;
}

/**
 * 解析 get_daily_activity_summary 返回：
 * 既支持官方 `{ data: [{ Name: "stepcount" | "energyconsumption", Sources: { Samples: [{ TimeISO8601, Value }] } }] }`
 * （其中 energyconsumption 单位为焦耳 J，换算 kcal = round(J / 4184)，实测 0.0 -> 0 kcal），
 * 也兼容平铺 `{ date, steps, caloriesKcal }` 结构。
 */
export function normalizeDailyActivityPayloads(
  payloads: unknown[],
  userId: string,
  nowIso = new Date().toISOString(),
  tzOffset?: string
): { records: DailyActivityRecord[]; rawSampleCount: number } {
  const byDate = new Map<
    string,
    {
      steps: number | null;
      caloriesKcal: number | null;
      activeEnergyJoules: number | null;
      stepsGoal: number | null;
      caloriesGoalKcal: number | null;
      rawParts: unknown[];
    }
  >();

  let rawSampleCount = 0;

  const ensureDateBucket = (date: string) => {
    let bucket = byDate.get(date);
    if (!bucket) {
      bucket = {
        steps: null,
        caloriesKcal: null,
        activeEnergyJoules: null,
        stepsGoal: null,
        caloriesGoalKcal: null,
        rawParts: [],
      };
      byDate.set(date, bucket);
    }
    return bucket;
  };

  const nodes = unwrapRecordArray(payloads, ['data', 'metrics', 'activities', 'items', 'records', 'list']);

  for (const node of nodes) {
    const metricNameRaw = pickFirst(node, ['Name', 'name', 'metric', 'type'], true);
    const sourcesVal = pickFirst(node, ['Sources', 'sources'], true);
    const extractedSamples: unknown[] = [];

    if (Array.isArray(sourcesVal)) {
      for (const src of sourcesVal) {
        if (src && typeof src === 'object' && !Array.isArray(src)) {
          const arr = pickFirst(
            src as Record<string, unknown>,
            ['Samples', 'samples', 'items', 'values'],
            true
          );
          if (Array.isArray(arr)) extractedSamples.push(...arr);
        }
      }
    } else if (sourcesVal && typeof sourcesVal === 'object') {
      const arr = pickFirst(
        sourcesVal as Record<string, unknown>,
        ['Samples', 'samples', 'items', 'values'],
        true
      );
      if (Array.isArray(arr)) extractedSamples.push(...arr);
    }

    if (extractedSamples.length === 0) {
      const directSamples = pickFirst(node, ['Samples', 'samples'], true);
      if (Array.isArray(directSamples)) extractedSamples.push(...directSamples);
    }

    if (typeof metricNameRaw === 'string' && extractedSamples.length > 0) {
      const metricLower = metricNameRaw.toLowerCase();
      for (const sample of extractedSamples) {
        if (!sample || typeof sample !== 'object') continue;
        rawSampleCount += 1;
        const sampleRec = sample as Record<string, unknown>;
        const tsRaw = pickFirst(sampleRec, ['TimeISO8601', 'time', 'timestamp', 'date'], true);
        const val = toFiniteNumber(pickFirst(sampleRec, ['Value', 'value', 'amount'], true));
        if (tsRaw === undefined || val === null || val < 0) continue;

        const date = extractLocalDate(tsRaw, tzOffset);
        const bucket = ensureDateBucket(date);
        bucket.rawParts.push({ metric: metricNameRaw, sample: sampleRec });

        if (metricLower.includes('step')) {
          bucket.steps = Math.round(val);
        } else if (metricLower.includes('energyconsumption') || metricLower.includes('joule')) {
          bucket.activeEnergyJoules = Number(val.toFixed(1));
          bucket.caloriesKcal = Math.round(val / 4184);
        } else if (metricLower.includes('calor') || metricLower.includes('kcal')) {
          bucket.caloriesKcal = Math.round(val);
        } else if (metricLower.includes('energy')) {
          // 若是通用 energy 序列且数值很大（>= 50000 明显大于日消耗 kcal 上限），按焦耳处理
          if (val >= 50_000) {
            bucket.activeEnergyJoules = Number(val.toFixed(1));
            bucket.caloriesKcal = Math.round(val / 4184);
          } else {
            bucket.caloriesKcal = Math.round(val);
          }
        }
      }
      continue;
    }

    // 平铺结构兼容
    const flatDateRaw = pickFirst(node, ['date', 'localDate', 'TimeISO8601', 'timestamp'], true);
    const stepsVal = toFiniteNumber(pickFirst(node, ['steps', 'stepcount', 'stepCount', 'dailySteps'], true));
    const energyJoulesVal = toFiniteNumber(pickFirst(node, ['energyconsumption', 'energyJoules', 'activeEnergyJoules'], true));
    const kcalVal = toFiniteNumber(pickFirst(node, ['caloriesKcal', 'calories_kcal', 'calories', 'kcal'], true));
    const stepsGoalVal = toFiniteNumber(pickFirst(node, ['stepsGoal', 'stepGoal', 'dailyStepGoal'], true));
    const caloriesGoalVal = toFiniteNumber(pickFirst(node, ['caloriesGoalKcal', 'caloriesGoal'], true));

    if (
      flatDateRaw !== undefined &&
      (stepsVal !== null || energyJoulesVal !== null || kcalVal !== null)
    ) {
      rawSampleCount += 1;
      const date = extractLocalDate(flatDateRaw, tzOffset);
      const bucket = ensureDateBucket(date);
      bucket.rawParts.push(node);
      if (stepsVal !== null && stepsVal >= 0) {
        bucket.steps = Math.round(stepsVal);
      }
      if (energyJoulesVal !== null && energyJoulesVal >= 0) {
        bucket.activeEnergyJoules = Number(energyJoulesVal.toFixed(1));
        bucket.caloriesKcal = Math.round(energyJoulesVal / 4184);
      }
      if (kcalVal !== null && kcalVal >= 0) {
        bucket.caloriesKcal = Math.round(kcalVal);
      }
      if (stepsGoalVal !== null && stepsGoalVal >= 0) {
        bucket.stepsGoal = Math.round(stepsGoalVal);
      }
      if (caloriesGoalVal !== null && caloriesGoalVal >= 0) {
        bucket.caloriesGoalKcal = Math.round(caloriesGoalVal);
      }
    }
  }

  const records: DailyActivityRecord[] = Array.from(byDate.entries())
    .map(([date, bucket]) => ({
      id: createUuidV4(),
      userId,
      source: 'suunto_mcp' as const,
      externalId: `daily_activity:${date}`,
      date,
      steps: bucket.steps,
      caloriesKcal: bucket.caloriesKcal,
      activeEnergyJoules: bucket.activeEnergyJoules,
      stepsGoal: bucket.stepsGoal,
      caloriesGoalKcal: bucket.caloriesGoalKcal,
      rawMetrics: { entries: bucket.rawParts },
      syncedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    }))
    .sort((a, b) => b.date.localeCompare(a.date));

  return { records, rawSampleCount };
}

/**
 * 工具名优先分类，彻底隔离 description 中对其它工具的引用/提示引起的串词误判
 */
export function classifyTool(tool: McpToolDefinition): SuuntoToolCategory {
  const name = tool.name.trim().toLowerCase();
  if (name in KNOWN_TOOL_CATEGORY_MAP) {
    return KNOWN_TOOL_CATEGORY_MAP[name];
  }

  if (
    name.includes('daily_activity') ||
    name.includes('dailyactivity') ||
    (name.includes('activity') && name.includes('summary'))
  ) {
    return 'daily_activity';
  }
  if (/(workout|exercise).*(detail|by_id|single)/.test(name) || name === 'get_workout') {
    return 'workout_detail';
  }
  if (name.includes('workout') || name.includes('exercise')) {
    return 'workouts';
  }
  if (name.includes('sleep')) {
    return 'sleep';
  }
  if (
    name.includes('recovery') ||
    name.includes('readiness') ||
    name.includes('fatigue') ||
    name.includes('hrv') ||
    name.includes('resource')
  ) {
    return 'recovery';
  }
  if (name.includes('route')) {
    return 'routes';
  }
  if (name.includes('profile') || name.includes('preference')) {
    return 'profile';
  }

  // 仅当 tool.name 无法归类时才退化查看 description（移除常见免责/引用句）
  const desc = (tool.description || '')
    .toLowerCase()
    .replace(/(?:use|see|refer to|except|not for|note:|for workout(?:s)? details?)[^.;\n]*/g, ' ');
  if (desc.includes('sleep')) return 'sleep';
  if (desc.includes('recovery') || desc.includes('readiness') || desc.includes('fatigue')) return 'recovery';
  if (desc.includes('daily activity') || desc.includes('step count')) return 'daily_activity';
  if (/(workout|exercise).*(detail|by_id|single)/.test(desc) && !desc.includes('workouts')) {
    return 'workout_detail';
  }
  if (desc.includes('workout') || desc.includes('exercise') || desc.includes('sport')) {
    return 'workouts';
  }
  return 'other';
}

function shouldUseHalfOpenIsoArgs(tool: McpToolDefinition): boolean {
  if (OFFICIAL_HALF_OPEN_TOOLS.has(tool.name.trim().toLowerCase())) {
    return true;
  }
  const props = ((tool.inputSchema || {}) as {
    properties?: Record<string, { description?: string }>;
  }).properties;
  if (!props) return false;
  const endProp = props.endDate || props.end_date;
  const startProp = props.startDate || props.start_date;
  const combinedDesc = `${startProp?.description || ''} ${endProp?.description || ''}`.toLowerCase();
  return (
    combinedDesc.includes('exclusive') ||
    combinedDesc.includes('yyyy-mm-ddthh:mm:ss') ||
    combinedDesc.includes('timezone') ||
    combinedDesc.includes('iso-8601') ||
    combinedDesc.includes('iso 8601')
  );
}

function buildToolArguments(
  tool: McpToolDefinition,
  startDate: string,
  endInclusiveDate: string,
  days: number,
  tzOffset: string,
  offset?: number
): Record<string, unknown> {
  const schema = (tool.inputSchema || {}) as {
    properties?: Record<string, { type?: string; maximum?: number; description?: string }>;
  };
  const props = schema.properties || {};
  const args: Record<string, unknown> = {};
  const halfOpenIso = shouldUseHalfOpenIsoArgs(tool);
  const endExclusiveDate = addDaysIso(endInclusiveDate, 1);

  for (const [key, propDef] of Object.entries(props)) {
    const lower = key.toLowerCase();
    const propDesc = (propDef?.description || '').toLowerCase();
    const wantsIsoDateTime =
      halfOpenIso ||
      propDesc.includes('yyyy-mm-ddthh:mm:ss') ||
      propDesc.includes('iso-8601') ||
      propDesc.includes('timezone');

    if (lower === 'start_date' || lower === 'startdate' || lower === 'from' || lower === 'since' || lower === 'date_from') {
      args[key] = wantsIsoDateTime ? `${startDate}T00:00:00${tzOffset}` : startDate;
    } else if (lower === 'end_date' || lower === 'enddate' || lower === 'to' || lower === 'until' || lower === 'date_to') {
      const targetEndDate = halfOpenIso || propDesc.includes('exclusive') ? endExclusiveDate : endInclusiveDate;
      args[key] = wantsIsoDateTime ? `${targetEndDate}T00:00:00${tzOffset}` : targetEndDate;
    } else if (lower === 'start_time' || lower === 'starttime') {
      args[key] = `${startDate}T00:00:00${tzOffset}`;
    } else if (lower === 'end_time' || lower === 'endtime') {
      args[key] = `${endExclusiveDate}T00:00:00${tzOffset}`;
    } else if (lower === 'days' || lower === 'lookback_days' || lower === 'window_days' || lower === 'last_days') {
      const maxDays = typeof propDef?.maximum === 'number' ? propDef.maximum : days;
      args[key] = Math.min(days, maxDays);
    } else if (lower === 'limit' || lower === 'page_size' || lower === 'pagesize' || lower === 'count') {
      const maxLim = typeof propDef?.maximum === 'number' ? propDef.maximum : 100;
      args[key] = Math.min(100, maxLim);
    } else if (lower === 'offset' && typeof offset === 'number' && offset > 0) {
      args[key] = offset;
    }
  }

  return args;
}

function dedupWorkouts(items: WorkoutRecord[]): WorkoutRecord[] {
  const byKey = new Map<string, WorkoutRecord>();
  for (const w of items) {
    const k = `${w.source}:${w.externalId || `${w.startedAt}:${w.sportType}`}`;
    byKey.set(k, w);
  }
  return Array.from(byKey.values()).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function dedupSleep(items: SleepRecord[]): SleepRecord[] {
  const byKey = new Map<string, SleepRecord>();
  const isBetterSnapshot = (candidate: SleepRecord, existing: SleepRecord): boolean => {
    const cScored = candidate.sleepScore !== null && candidate.sleepScore !== undefined ? 1 : 0;
    const eScored = existing.sleepScore !== null && existing.sleepScore !== undefined ? 1 : 0;
    if (cScored !== eScored) return cScored > eScored;

    const cDur = candidate.durationMinutes ?? -1;
    const eDur = existing.durationMinutes ?? -1;
    if (cDur !== eDur) return cDur > eDur;

    const cStageCount = [
      candidate.deepSleepMinutes,
      candidate.remSleepMinutes,
      candidate.lightSleepMinutes,
      candidate.hrvMs,
    ].filter((v) => v !== null && v !== undefined).length;
    const eStageCount = [
      existing.deepSleepMinutes,
      existing.remSleepMinutes,
      existing.lightSleepMinutes,
      existing.hrvMs,
    ].filter((v) => v !== null && v !== undefined).length;
    return cStageCount >= eStageCount;
  };

  for (const s of items) {
    const kind = s.isNap ? 'nap' : 'main';
    const canonicalKey = s.externalId
      ? `${s.source}:${s.externalId}`
      : s.bedtime
      ? `${s.source}:sleep:${kind}:${s.bedtime}`
      : `${s.source}:sleep:${kind}:${s.date}`;
    const prev = byKey.get(canonicalKey);
    if (!prev || isBetterSnapshot(s, prev)) {
      byKey.set(canonicalKey, {
        ...s,
        externalId: s.externalId || canonicalKey.replace(`${s.source}:`, ''),
      });
    }
  }

  return Array.from(byKey.values()).sort((a, b) => {
    const dateCmp = b.date.localeCompare(a.date);
    if (dateCmp !== 0) return dateCmp;
    if (Boolean(a.isNap) !== Boolean(b.isNap)) return a.isNap ? 1 : -1;
    return (b.bedtime || '').localeCompare(a.bedtime || '');
  });
}

function dedupRecovery(items: RecoveryRecord[]): RecoveryRecord[] {
  const byKey = new Map<string, RecoveryRecord>();
  for (const r of items) {
    const k = `${r.source}:${r.date}`;
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, r);
      continue;
    }
    const present = Object.fromEntries(Object.entries(r).filter(([, value]) =>
      value != null && (!Array.isArray(value) || value.length > 0)));
    byKey.set(k, {
      ...prev, ...present,
      rawMetrics: {
        ...prev.rawMetrics, ...r.rawMetrics,
        ...((r.rawMetrics?.entryData || prev.rawMetrics?.entryData) ? {
          entryData: { ...asMetricObject(prev.rawMetrics?.entryData), ...asMetricObject(r.rawMetrics?.entryData) },
        } : {}),
      },
    });
  }
  return Array.from(byKey.values()).sort((a, b) => b.date.localeCompare(a.date));
}

function dedupDailyActivities(items: DailyActivityRecord[]): DailyActivityRecord[] {
  const byKey = new Map<string, DailyActivityRecord>();
  for (const item of items) {
    const k = `${item.source}:${item.date}`;
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, item);
    } else {
      byKey.set(k, {
        ...prev,
        ...item,
        steps: item.steps ?? prev.steps,
        caloriesKcal: item.caloriesKcal ?? prev.caloriesKcal,
        activeEnergyJoules: item.activeEnergyJoules ?? prev.activeEnergyJoules,
        stepsGoal: item.stepsGoal ?? prev.stepsGoal,
        caloriesGoalKcal: item.caloriesGoalKcal ?? prev.caloriesGoalKcal,
      });
    }
  }
  return Array.from(byKey.values()).sort((a, b) => b.date.localeCompare(a.date));
}

export function splitDateChunks(
  startDate: string,
  endDate: string,
  chunkDays = 14
): Array<{ start: string; end: string; days: number }> {
  const chunks: Array<{ start: string; end: string; days: number }> = [];
  let cursor = startDate;
  while (cursor <= endDate) {
    const candidateEnd = addDaysIso(cursor, chunkDays - 1);
    const segmentEnd = candidateEnd < endDate ? candidateEnd : endDate;
    const msDiff = Date.parse(`${segmentEnd}T00:00:00Z`) - Date.parse(`${cursor}T00:00:00Z`);
    const days = Math.max(1, Math.round(msDiff / 86_400_000) + 1);
    chunks.push({ start: cursor, end: segmentEnd, days });
    cursor = addDaysIso(segmentEnd, 1);
  }
  return chunks;
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      await worker(items[idx]);
    }
  });
  await Promise.all(workers);
}

/**
 * 执行一次完整的 Suunto MCP 真实健康数据同步：
 * - 自动连接 mcp.suunto.cn/open/mcp (Streamable HTTP) 并完成 OAuth Token 刷新防护
 * - 通过 tool.name 优先精确路由 workouts / workout_detail / sleep / recovery / daily_activity 工具
 * - 按本地时区半开区间 [start, endExclusive) 分片查询并处理分页
 * - 并发补全运动详情（爬升 / 心率 / 热量 / TSS）
 * - 区分“调用失败 / 接口无数据 / 解析失败 / 同步成功”，保留 null 与实测 0 的严格语义边界
 */
export async function syncSuuntoMcpHealthData(params: {
  userId?: string | null;
  windowDays?: number;
  /** 运动记录独立查询窗口天数（支持最高 3650 天全量历年回溯，不连带放大睡眠/恢复接口请求） */
  workoutWindowDays?: number;
  todayIsoDate?: string;
  timezoneOffset?: string;
  mcpServerUrl?: string;
  transport?: McpHttpTransport;
  existingWorkouts?: WorkoutRecord[];
  maxDetailEnrich?: number;
}): Promise<SuuntoSyncResult> {
  const userId = (params.userId || 'guest').trim() || 'guest';
  const windowDays = Math.max(1, Math.min(30, params.windowDays ?? 30));
  const workoutWindowDays = Math.max(
    1,
    Math.min(3650, Math.round(params.workoutWindowDays ?? params.windowDays ?? 30))
  );
  const endDate = params.todayIsoDate || getLocalIsoDate();
  const startDate = addDaysIso(endDate, -(windowDays - 1));
  const workoutStartDate = addDaysIso(endDate, -(workoutWindowDays - 1));
  const tzOffset = params.timezoneOffset || formatLocalTimezoneOffset();
  const serverUrl = params.mcpServerUrl || SUUNTO_CHINA_MCP_URL;
  const nowIso = new Date().toISOString();

  const client = new StreamableHttpMcpClient({
    serverUrl,
    transport: params.transport,
    timeoutSeconds: 90,
    getAccessToken: () =>
      getValidSuuntoAccessToken({ userId, transport: params.transport }),
    refreshAccessToken: async () => {
      const bundle = await loadSuuntoAuthBundle(userId);
      if (!bundle.tokens?.refreshToken || !bundle.client) return null;
      const next = await refreshSuuntoTokensWithLock({
        userId,
        client: bundle.client,
        currentTokens: bundle.tokens,
        transport: params.transport,
      });
      return next.accessToken;
    },
  });

  const warnings: string[] = [];
  const toolCalls: SuuntoToolDiagnostic[] = [];
  const rawWorkouts: Array<{ workout: WorkoutRecord; toolName: string }> = [];
  const rawSleepEntries: Array<{ sleep: SleepRecord; rawSleepId?: string }> = [];
  const rawRecovery: RecoveryRecord[] = [];
  const rawDailyActivities: DailyActivityRecord[] = [];
  const sleepRawRowCounter = { count: 0 };

  type TrackCategory = 'workouts' | 'workout_detail' | 'sleep' | 'recovery' | 'daily_activity';
  const categoryStats = new Map<
    TrackCategory,
    {
      rawCount: number;
      parsedCount: number;
      callCount: number;
      failedCallCount: number;
      rawTextErrorCount: number;
      toolNames: Set<string>;
    }
  >();

  const initCategoryStat = (cat: TrackCategory) => {
    let entry = categoryStats.get(cat);
    if (!entry) {
      entry = {
        rawCount: 0,
        parsedCount: 0,
        callCount: 0,
        failedCallCount: 0,
        rawTextErrorCount: 0,
        toolNames: new Set(),
      };
      categoryStats.set(cat, entry);
    }
    return entry;
  };

  try {
    await client.initialize();
    const tools = await client.listTools();

    const discoveredTools = tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchemaKeys: Object.keys(
        ((t.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties) || {}
      ),
    }));

    const workoutTools = tools.filter((t) => classifyTool(t) === 'workouts');
    const workoutDetailTools = tools.filter((t) => classifyTool(t) === 'workout_detail');
    const sleepTools = tools.filter((t) => classifyTool(t) === 'sleep');
    const recoveryTools = tools.filter((t) => classifyTool(t) === 'recovery');
    const dailyActivityTools = tools.filter((t) => classifyTool(t) === 'daily_activity');

    if (workoutTools.length === 0) {
      warnings.push('Suunto MCP 工具列表中未识别到运动查询工具，可在“MCP 工具诊断”中核对工具清单。');
    }

    const queryToolAcrossWindow = async (
      tool: McpToolDefinition,
      category: 'workouts' | 'sleep' | 'recovery' | 'daily_activity'
    ) => {
      const stat = initCategoryStat(category);
      stat.toolNames.add(tool.name);

      const schemaPropsMap =
        ((tool.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties) || {};
      const schemaProps = Object.keys(schemaPropsMap).map((k) => k.toLowerCase());
      const supportsExplicitRange = schemaProps.some((k) =>
        ['start_date', 'startdate', 'from', 'since', 'start_time', 'starttime', 'date_from'].includes(k)
      );
      const supportsPagination = schemaProps.includes('offset') && schemaProps.includes('limit');

      const isOfficialSuuntoRange = OFFICIAL_HALF_OPEN_TOOLS.has(tool.name.trim().toLowerCase());
      const catStartDate = category === 'workouts' ? workoutStartDate : startDate;
      const catWindowDays = category === 'workouts' ? workoutWindowDays : windowDays;
      const chunkSpanDays =
        category === 'workouts' && catWindowDays > 45
          ? 28
          : isOfficialSuuntoRange
          ? 15
          : 14;
      const rawSegments = supportsExplicitRange
        ? splitDateChunks(catStartDate, endDate, chunkSpanDays)
        : [{ start: catStartDate, end: endDate, days: catWindowDays }];
      // 长周期历史回溯时优先从近期向远期拉取，保证最新运动最先落盘并加轻量节流保护
      const isLongBackfill = category === 'workouts' && rawSegments.length > 4;
      const segments = isLongBackfill ? rawSegments.slice().reverse() : rawSegments;
      const segmentPauseMs = isLongBackfill && !params.transport ? 65 : 0;

      for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
        const seg = segments[segIdx];
        let offset = 0;
        const maxPages = supportsPagination ? 25 : 1;

        for (let page = 0; page < maxPages; page += 1) {
          const args = buildToolArguments(tool, seg.start, seg.end, seg.days, tzOffset, offset);
          stat.callCount += 1;
          try {
            let res: McpToolCallResult;
            try {
              res = await client.callTool(tool.name, args, 90);
            } catch (firstErr) {
              const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
              if (!params.transport && /429|rate limit|too many requests/i.test(firstMsg)) {
                await new Promise((r) => setTimeout(r, 1200));
                res = await client.callTool(tool.name, args, 90);
              } else {
                throw firstErr;
              }
            }
            const payloads = extractStructuredPayloads(res);

            // 若服务端未标 isError 但直接返回非 JSON 文本提示，识别为文本型调用/解析异常而非“空数据”
            const rawTextItems = payloads.filter(
              (p): p is { rawText: string } =>
                Boolean(p) && typeof p === 'object' && 'rawText' in (p as Record<string, unknown>)
            );
            const nonRawTextPayloads = payloads.filter(
              (p) => !(p && typeof p === 'object' && 'rawText' in (p as Record<string, unknown>))
            );
            if (rawTextItems.length > 0 && nonRawTextPayloads.length === 0) {
              const rawMsg = rawTextItems.map((x) => x.rawText).join(' ').slice(0, 200);
              stat.rawTextErrorCount += 1;
              stat.failedCallCount += 1;
              warnings.push(`调用 ${tool.name} (${seg.start} ~ ${seg.end}) 返回非结构化文本: ${rawMsg}`);
              toolCalls.push({
                toolName: tool.name,
                category,
                argsUsed: args,
                itemCount: 0,
                rawCount: 0,
                rawPreview: rawMsg,
                error: rawMsg,
              });
              break;
            }

            let rawCountThisCall = 0;
            let parsedCountThisCall = 0;

            if (category === 'daily_activity') {
              const { records, rawSampleCount } = normalizeDailyActivityPayloads(
                payloads,
                userId,
                nowIso,
                tzOffset
              );
              rawCountThisCall = rawSampleCount;
              parsedCountThisCall = records.length;
              rawDailyActivities.push(...records);
            } else {
              const records = unwrapRecordArray(payloads, [
                'workouts',
                'activities',
                'sleep',
                'sleeps',
                'sleepRecords',
                'recovery',
                'heartRateRecords',
                'trainingLoadRecords',
                'fitnessRecords',
                'items',
                'records',
                'data',
                'list',
              ]);
              rawCountThisCall = records.length;

              for (const rec of records) {
                if (category === 'workouts') {
                  const w = normalizeWorkoutRecord(rec, userId, nowIso, tzOffset);
                  if (w) {
                    rawWorkouts.push({ workout: w, toolName: tool.name });
                    parsedCountThisCall += 1;
                  }
                } else if (category === 'sleep') {
                  sleepRawRowCounter.count += 1;
                  const { sleep, recovery, rawSleepId } = normalizeSleepItem(
                    rec,
                    userId,
                    nowIso,
                    tzOffset,
                    { allowStandaloneRecovery: /recovery|readiness/i.test(tool.name) }
                  );
                  if (sleep) {
                    rawSleepEntries.push({ sleep, rawSleepId });
                    parsedCountThisCall += 1;
                  }
                  if (recovery) {
                    rawRecovery.push(recovery);
                  }
                } else {
                  const { sleep, recovery } = normalizeSleepItem(rec, userId, nowIso, tzOffset, {
                    allowStandaloneRecovery: true,
                  });
                  if (recovery) {
                    rawRecovery.push(recovery);
                    parsedCountThisCall += 1;
                  } else if (sleep) {
                    rawSleepEntries.push({ sleep });
                    parsedCountThisCall += 1;
                  }
                }
              }
            }

            stat.rawCount += rawCountThisCall;
            stat.parsedCount += parsedCountThisCall;

            if (rawCountThisCall > 0 && parsedCountThisCall === 0) {
              warnings.push(
                `${tool.name} (${seg.start} ~ ${seg.end}) 返回 ${rawCountThisCall} 条原始记录，但未能解析出有效字段`
              );
            }

            toolCalls.push({
              toolName: tool.name,
              category,
              argsUsed: args,
              itemCount: parsedCountThisCall,
              rawCount: rawCountThisCall,
              rawPreview: JSON.stringify(payloads).slice(0, 600),
            });

            const sentLimit = typeof args.limit === 'number' ? args.limit : 0;
            if (!supportsPagination || !sentLimit || rawCountThisCall < sentLimit) {
              break;
            }
            offset += rawCountThisCall;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            stat.failedCallCount += 1;
            warnings.push(`调用 ${tool.name} (${seg.start} ~ ${seg.end}) 失败: ${msg}`);
            toolCalls.push({
              toolName: tool.name,
              category,
              argsUsed: args,
              itemCount: 0,
              rawCount: 0,
              rawPreview: '',
              error: msg,
            });
            break;
          }
        }
        if (segmentPauseMs > 0 && segIdx + 1 < segments.length) {
          await new Promise((r) => setTimeout(r, segmentPauseMs));
        }
      }
    };

    // 1. 优先查询全部轻量级汇总接口（运动列表 / 睡眠 / 每日活动 / 恢复），避免被大量 detail 请求触发限流连带阻断
    for (const t of workoutTools) {
      await queryToolAcrossWindow(t, 'workouts');
    }
    for (const t of sleepTools) {
      await queryToolAcrossWindow(t, 'sleep');
    }
    for (const t of dailyActivityTools) {
      await queryToolAcrossWindow(t, 'daily_activity');
    }
    for (const t of recoveryTools) {
      await queryToolAcrossWindow(t, 'recovery');
    }

    // 先按本地已有 Suunto 详情缓存回填（避免短时间内重复请求触发服务端 429 "already fetched recently"）
    const existingByExternalId = new Map<string, WorkoutRecord>();
    for (const prev of params.existingWorkouts || []) {
      if (prev.source === 'suunto_mcp' && prev.externalId) {
        existingByExternalId.set(prev.externalId, prev);
      }
    }
    for (const { workout } of rawWorkouts) {
      if (!workout.externalId) continue;
      const cached = existingByExternalId.get(workout.externalId);
      if (!cached) continue;
      const hasCachedDetail = Boolean(
        cached.rawMetrics &&
          typeof cached.rawMetrics === 'object' &&
          'detail' in cached.rawMetrics
      );
      if (hasCachedDetail || cached.ascentMeters !== null) {
        workout.durationSec = workout.durationSec ?? cached.durationSec;
        workout.distanceMeters = workout.distanceMeters ?? cached.distanceMeters;
        workout.avgHrBpm = workout.avgHrBpm ?? cached.avgHrBpm;
        workout.maxHrBpm = workout.maxHrBpm ?? cached.maxHrBpm;
        workout.minHrBpm = workout.minHrBpm ?? cached.minHrBpm;
        workout.avgPaceSecPerKm = workout.avgPaceSecPerKm ?? cached.avgPaceSecPerKm;
        workout.ascentMeters = workout.ascentMeters ?? cached.ascentMeters;
        workout.caloriesKcal = workout.caloriesKcal ?? cached.caloriesKcal;
        workout.stepCount = workout.stepCount ?? cached.stepCount;
        workout.trainingLoad = workout.trainingLoad ?? cached.trainingLoad;
        if (hasCachedDetail) {
          workout.rawMetrics = {
            ...(workout.rawMetrics || {}),
            detail: (cached.rawMetrics as Record<string, unknown>).detail,
          };
        }
      }
    }

    // 2. 详情补全：低并发 + 速率保护，仅对尚未缓存详情且缺关键字段（心率/时长/爬升/热量）的运动拉取
    if (workoutDetailTools.length > 0 && rawWorkouts.length > 0) {
      const detailStat = initCategoryStat('workout_detail');
      const detailTool = workoutDetailTools[0];
      detailStat.toolNames.add(detailTool.name);

      const schemaProps = Object.keys(
        ((detailTool.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties) || {}
      );
      const idParamKey =
        schemaProps.find((k) =>
          ['workout_id', 'workoutid', 'activity_id', 'activityid', 'id', 'workout_key', 'key'].includes(
            k.toLowerCase()
          )
        ) || 'workout_id';

      const defaultMaxDetail = workoutWindowDays > 90 ? 20 : 45;
      const maxDetailCount = Math.max(1, Math.min(60, params.maxDetailEnrich ?? defaultMaxDetail));
      const seenDetailIds = new Set<string>();
      const targetsToEnrich = rawWorkouts
        .filter(({ workout, toolName }) => {
          if (!workout.externalId || seenDetailIds.has(workout.externalId)) return false;
          const alreadyHasDetail = Boolean(
            workout.rawMetrics &&
              typeof workout.rawMetrics === 'object' &&
              'detail' in workout.rawMetrics
          );
          if (alreadyHasDetail) return false;

          const isOfficialList =
            toolName === 'list_user_workouts' || 'totalTimeSeconds' in (workout.rawMetrics || {});
          const missingHrOrDuration =
            workout.avgHrBpm === null ||
            workout.avgHrBpm === undefined ||
            workout.durationSec === null ||
            workout.durationSec === undefined;
          const missingDetailMetricsOnSuunto =
            isOfficialList &&
            (workout.ascentMeters === null ||
              workout.ascentMeters === undefined ||
              workout.caloriesKcal === null ||
              workout.caloriesKcal === undefined);
          if (!missingHrOrDuration && !missingDetailMetricsOnSuunto) return false;
          seenDetailIds.add(workout.externalId);
          return true;
        })
        .slice(0, maxDetailCount);

      let rateLimitAborted = false;
      const pauseMs = params.transport ? 0 : 90;

      await runWithConcurrency(targetsToEnrich, 2, async ({ workout }) => {
        if (rateLimitAborted) return;
        detailStat.callCount += 1;
        const detailArgs = { [idParamKey]: workout.externalId };
        try {
          const res = await client.callTool(detailTool.name, detailArgs, 45);
          const payloads = extractStructuredPayloads(res);
          const recs = unwrapRecordArray(payloads, ['workout', 'activity', 'data', 'detail']);
          detailStat.rawCount += recs.length;
          if (recs[0]) {
            const enriched = normalizeWorkoutRecord(recs[0], userId, nowIso, tzOffset);
            if (enriched) {
              workout.durationSec = workout.durationSec ?? enriched.durationSec;
              workout.distanceMeters = workout.distanceMeters ?? enriched.distanceMeters;
              workout.avgHrBpm = workout.avgHrBpm ?? enriched.avgHrBpm;
              workout.maxHrBpm = workout.maxHrBpm ?? enriched.maxHrBpm;
              workout.minHrBpm = workout.minHrBpm ?? enriched.minHrBpm;
              workout.avgPaceSecPerKm = workout.avgPaceSecPerKm ?? enriched.avgPaceSecPerKm;
              workout.ascentMeters = workout.ascentMeters ?? enriched.ascentMeters;
              workout.caloriesKcal = workout.caloriesKcal ?? enriched.caloriesKcal;
              workout.stepCount = workout.stepCount ?? enriched.stepCount;
              workout.trainingLoad = workout.trainingLoad ?? enriched.trainingLoad;
              workout.rawMetrics = { ...(workout.rawMetrics || {}), detail: recs[0] };
              detailStat.parsedCount += 1;
            }
          }
          toolCalls.push({
            toolName: detailTool.name,
            category: 'workout_detail',
            argsUsed: detailArgs,
            itemCount: recs.length > 0 ? 1 : 0,
            rawCount: recs.length,
            rawPreview: JSON.stringify(payloads).slice(0, 400),
          });
          if (pauseMs > 0) {
            await new Promise((r) => setTimeout(r, pauseMs));
          }
        } catch (err) {
          detailStat.failedCallCount += 1;
          const msg = err instanceof Error ? err.message : String(err);
          if (/rate limit exceeded/i.test(msg)) {
            rateLimitAborted = true;
          }
          toolCalls.push({
            toolName: detailTool.name,
            category: 'workout_detail',
            argsUsed: detailArgs,
            itemCount: 0,
            rawCount: 0,
            rawPreview: '',
            error: msg,
          });
        }
      });

      if (rateLimitAborted) {
        warnings.push('部分运动详情因 Suunto MCP 速率限制暂缓拉取，稍后再次同步将从缓存断点续补。');
      }
    }

    const workouts = dedupWorkouts(rawWorkouts.map((x) => x.workout));

    // 统计睡眠：原始条数 vs 唯一 SleepId 条数 vs 归并主睡眠 / 小睡条数
    const uniqueSleepIdKeys = new Set<string>();
    for (const item of rawSleepEntries) {
      uniqueSleepIdKeys.add(item.rawSleepId || item.sleep.externalId || `${item.sleep.date}:${item.sleep.bedtime || ''}`);
    }
    const sleepRecords = dedupSleep(rawSleepEntries.map((x) => x.sleep));
    const mergedMainCount = sleepRecords.filter((s) => !s.isNap).length;
    const mergedNapCount = sleepRecords.filter((s) => Boolean(s.isNap)).length;
    const sleepStats: SuuntoSleepSyncStats = {
      rawRowCount: sleepRawRowCounter.count,
      uniqueSleepIdCount: uniqueSleepIdKeys.size,
      mergedTotalCount: sleepRecords.length,
      mergedMainCount,
      mergedNapCount,
    };

    const recoveryRecords = dedupRecovery(rawRecovery);
    const dailyActivities = dedupDailyActivities(rawDailyActivities);

    const buildEndpointDiagnostic = (
      category: SuuntoEndpointDiagnostic['category'],
      label: string,
      toolsForCat: McpToolDefinition[],
      savedRecordCount: number
    ): SuuntoEndpointDiagnostic => {
      const stat = categoryStats.get(category);
      const toolNames = toolsForCat.map((t) => t.name);

      if (toolsForCat.length === 0) {
        return {
          category,
          label,
          toolNames: [],
          status: 'not_supported',
          rawRecordCount: 0,
          parsedRecordCount: 0,
          savedRecordCount: 0,
          callCount: 0,
          failedCallCount: 0,
          message: 'MCP 工具清单未暴露该类接口',
        };
      }

      if (!stat || stat.callCount === 0) {
        return {
          category,
          label,
          toolNames,
          status: 'empty',
          rawRecordCount: 0,
          parsedRecordCount: 0,
          savedRecordCount,
          callCount: 0,
          failedCallCount: 0,
          message: category === 'workout_detail' ? '列表字段完整，无需补充详情' : '未发起查询',
        };
      }

      if (stat.failedCallCount > 0 && stat.parsedCount === 0) {
        return {
          category,
          label,
          toolNames,
          status: 'call_error',
          rawRecordCount: stat.rawCount,
          parsedRecordCount: stat.parsedCount,
          savedRecordCount,
          callCount: stat.callCount,
          failedCallCount: stat.failedCallCount,
          message: `调用失败 (${stat.failedCallCount}/${stat.callCount} 次请求失败)`,
        };
      }

      if (stat.rawCount > 0 && stat.parsedCount === 0) {
        return {
          category,
          label,
          toolNames,
          status: 'parse_error',
          rawRecordCount: stat.rawCount,
          parsedRecordCount: 0,
          savedRecordCount,
          callCount: stat.callCount,
          failedCallCount: stat.failedCallCount,
          message: `解析失败（返回 ${stat.rawCount} 条原始记录但未识别有效字段）`,
        };
      }

      if (stat.rawCount === 0 && stat.parsedCount === 0) {
        return {
          category,
          label,
          toolNames,
          status: 'empty',
          rawRecordCount: 0,
          parsedRecordCount: 0,
          savedRecordCount: 0,
          callCount: stat.callCount,
          failedCallCount: stat.failedCallCount,
          message: '接口无数据（服务端返回空数组）',
        };
      }

      const partialWarn =
        stat.failedCallCount > 0 ? `（另有 ${stat.failedCallCount} 次分片请求失败）` : '';
      return {
        category,
        label,
        toolNames,
        status: 'ok',
        rawRecordCount: stat.rawCount,
        parsedRecordCount: stat.parsedCount,
        savedRecordCount,
        callCount: stat.callCount,
        failedCallCount: stat.failedCallCount,
        message: `同步成功：保留 ${savedRecordCount} 条${partialWarn}`,
      };
    };

    const endpoints: SuuntoEndpointDiagnostic[] = [
      buildEndpointDiagnostic('workouts', '运动列表', workoutTools, workouts.length),
      buildEndpointDiagnostic(
        'workout_detail',
        '运动详情（爬升/补充）',
        workoutDetailTools,
        categoryStats.get('workout_detail')?.parsedCount || 0
      ),
      buildEndpointDiagnostic('sleep', '睡眠与夜间 HRV/心率', sleepTools, sleepRecords.length),
      buildEndpointDiagnostic('daily_activity', '每日活动步数/热量', dailyActivityTools, dailyActivities.length),
      buildEndpointDiagnostic('recovery', '独立恢复指标', recoveryTools, recoveryRecords.length),
    ];

    const sleepReadableFields = Array.from(
      new Set(
        sleepRecords.flatMap((s) =>
          (
            [
              ['durationMinutes', '睡眠时长'],
              ['deepSleepMinutes', '深睡'],
              ['remSleepMinutes', 'REM'],
              ['lightSleepMinutes', '浅睡'],
              ['awakeMinutes', '清醒'],
              ['sleepScore', '睡眠评分'],
              ['avgHrBpm', '夜间平均心率'],
              ['minHrBpm', '夜间最低心率'],
              ['hrvMs', '夜间 HRV'],
              ['recoveryScore', '睡眠恢复度'],
            ] as const
          )
            .filter(([field]) => s[field] !== null && s[field] !== undefined)
            .map(([, label]) => label)
        )
      )
    );

    const recoveryReadableFields = Array.from(
      new Set(
        recoveryRecords.flatMap((r) =>
          (
            [
              ['recoveryScore', '恢复度'],
              ['resourcesPercent', '身体电量/资源'],
              ['restingHrBpm', '静息心率'],
              ['hrvMs', 'HRV'],
              ['steps', '步数'],
              ['atl', 'ATL 疲劳度'],
              ['ctl', 'CTL 体能'],
              ['tsb', 'TSB 状态值'],
            ] as const
          )
            .filter(([field]) => r[field] !== null && r[field] !== undefined)
            .map(([, label]) => label)
        )
      )
    );

    const dailyActivityReadableFields = Array.from(
      new Set(
        dailyActivities.flatMap((d) =>
          (
            [
              ['steps', '每日步数'],
              ['caloriesKcal', '每日热量'],
            ] as const
          )
            .filter(([field]) => d[field] !== null && d[field] !== undefined)
            .map(([, label]) => label)
        )
      )
    );

    return {
      workouts,
      sleepRecords,
      recoveryRecords,
      dailyActivities,
      diagnostics: {
        syncedAt: nowIso,
        endpointUrl: serverUrl,
        windowDays,
        workoutWindowDays,
        timezoneOffset: tzOffset,
        discoveredTools,
        toolCalls,
        endpoints,
        sleepStats,
        sleepReadableFields,
        recoveryReadableFields,
        dailyActivityReadableFields,
        warnings,
      },
    };
  } finally {
    await client.close();
  }
}
