/** 将原始健康记录聚合为时间窗口指标、趋势和统计摘要。 */

import { addDaysIso } from '../../shared/dateTime';
export { addDaysIso } from '../../shared/dateTime';
import type {
  AllDayHrSample,
  DailyActivityRecord,
  HabitDefinition,
  HabitLog,
  RecoveryRecord,
  SleepRecord,
  WeightRecord,
  WorkoutRecord,
  WorkoutSportType,
} from '@personal-hub/contracts';
import { getLocalIsoDate } from '@/shared/dateTime';
import {
  DEFAULT_KEEP_RUNNING_PBS,
  type ExternalSportArchives,
  type RunningPersonalBests,
} from './sportArchiveConfig';

export type HealthWindowDays = 7 | 30;

export interface DailyWorkoutBucket {
  date: string;
  shortLabel: string;
  workoutCount: number;
  runningCount: number;
  distanceKm: number;
  durationMin: number;
  avgPaceSecPerKm: number | null;
  avgHrBpm: number | null;
}

export interface SportBreakdownItem {
  sportType: WorkoutSportType;
  count: number;
  durationMinutes: number;
  distanceKm: number;
  ascentMeters: number | null;
  trainingLoad: number | null;
}

export interface WorkoutTrendSummary {
  days: HealthWindowDays;
  startDate: string;
  endDate: string;
  totalWorkouts: number;
  runningWorkouts: number;
  totalDistanceKm: number;
  runningDistanceKm: number;
  totalDurationMinutes: number;
  runningDurationMinutes: number;
  avgRunningPaceSecPerKm: number | null;
  avgHrBpm: number | null;
  maxHrBpm: number | null;
  totalCaloriesKcal: number | null;
  totalAscentMeters: number | null;
  totalTrainingLoad: number | null;
  previousPeriodDistanceKm: number;
  distanceDeltaPercent: number | null;
  currentWeekStartDate: string;
  currentWeekWorkouts: number;
  currentWeekDurationMinutes: number;
  currentWeekDistanceKm: number;
  currentWeekAscentMeters: number | null;
  commuteWorkouts: number;
  commuteDurationMinutes: number;
  commuteDistanceKm: number;
  sportBreakdown: SportBreakdownItem[];
  dailyBuckets: DailyWorkoutBucket[];
}

export interface DailySleepBucket {
  date: string;
  shortLabel: string;
  durationHours: number | null;
  durationMinutes: number | null;
  sleepScore: number | null;
  recoveryScore: number | null;
  hrvMs: number | null;
  restingHrBpm: number | null;
  minHrBpm: number | null;
}

export interface SleepRecoveryTrendSummary {
  days: HealthWindowDays;
  trackedSleepDays: number;
  napCount: number;
  avgDurationMinutes: number | null;
  avgSleepScore: number | null;
  avgSleepHrBpm: number | null;
  avgSleepMinHrBpm: number | null;
  avgSleepHrvMs: number | null;
  avgHrvMs: number | null;
  hrvBaselineMs: number | null;
  hrvBaselineSource: 'manual' | 'calculated_30d' | null;
  hrvDeltaFromBaselineMs: number | null;
  avgRecoveryScore: number | null;
  avgDaytimeMinHrBpm: number | null;
  avgAllDayHrAvgBpm: number | null;
  avgResourcesPercent: number | null;
  latestSleep: SleepRecord | null;
  latestNap: SleepRecord | null;
  latestRecovery: RecoveryRecord | null;
  latestAllDayHrRecord: RecoveryRecord | null;
  latestTrainingLoadRecord: RecoveryRecord | null;
  latestVitalityRecord: RecoveryRecord | null;
  napRecords: SleepRecord[];
  dailyBuckets: DailySleepBucket[];
}

export interface DailyActivityTrendSummary {
  days: HealthWindowDays;
  trackedDays: number;
  totalSteps: number | null;
  avgSteps: number | null;
  totalCaloriesKcal: number | null;
  avgCaloriesKcal: number | null;
  totalCommuteMinutes: number | null;
  totalCommuteDistanceKm: number | null;
  latestActivity: DailyActivityRecord | null;
  recentDays: DailyActivityRecord[];
}

export interface ActivityCalendarDay {
  date: string;
  dayOfMonth: number;
  weekdayIndex: number; // 0=Mon..6=Sun
  isFuture: boolean;
  workoutCount: number;
  workoutDurationMinutes: number;
  workoutDistanceKm: number;
  hasCommute: boolean;
  hasGpsTrack: boolean;
  hasSleep: boolean;
  sleepDurationMinutes: number | null;
  steps: number | null;
  caloriesKcal: number | null;
  daytimeMinHrBpm: number | null;
  resourcesPercent: number | null;
}

export interface WeightTrendPoint {
  date: string;
  measuredAt: string;
  weightKg: number;
  bodyFatPercent: number | null;
}

export interface WeightTrendSummary {
  days: HealthWindowDays;
  entryCount: number;
  latestWeightKg: number | null;
  latestMeasuredAt: string | null;
  deltaFromPreviousKg: number | null;
  currentAvgKg: number | null;
  previousAvgKg: number | null;
  periodDeltaKg: number | null;
  series: WeightTrendPoint[];
}

export interface HabitItemStats {
  habit: HabitDefinition;
  currentStreak: number;
  longestStreak: number;
  completedToday: boolean;
  windowCompletedDays: number;
  windowTargetDays: number;
  windowCompletionRate: number; // 0..100
}

export interface HabitOverviewSummary {
  days: HealthWindowDays;
  activeHabitCount: number;
  completedTodayCount: number;
  overallCompletionRate: number;
  bestCurrentStreak: number;
  habits: HabitItemStats[];
}

export interface WeeklyHealthReport {
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  overallTone: 'positive' | 'steady' | 'attention' | 'insufficient_data';
  headline: string;
  highlights: string[];
  suggestions: string[];
  disclaimer: string;
}

export function buildDateRangeList(endDate: string, days: number): string[] {
  const list: string[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    list.push(addDaysIso(endDate, -i));
  }
  return list;
}

export function isRunningSport(sportType: WorkoutSportType): boolean {
  return (
    sportType === 'running' ||
    sportType === 'trail_running' ||
    sportType === 'treadmill'
  );
}

export function formatDistanceKm(distanceMeters?: number | null): string {
  if (distanceMeters === null || distanceMeters === undefined || !Number.isFinite(distanceMeters)) {
    return '--';
  }
  return `${(distanceMeters / 1000).toFixed(2)} km`;
}

export function formatDurationSeconds(durationSec?: number | null): string {
  if (durationSec === null || durationSec === undefined || !Number.isFinite(durationSec) || durationSec < 0) {
    return '--';
  }
  const total = Math.round(durationSec);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatPaceSecPerKm(secPerKm?: number | null): string {
  if (secPerKm === null || secPerKm === undefined || !Number.isFinite(secPerKm) || secPerKm <= 0) {
    return '--';
  }
  const rounded = Math.round(secPerKm);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}'${String(secs).padStart(2, '0')}"/km`;
}

export function formatSleepMinutes(minutes?: number | null): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes) || minutes < 0) {
    return '--';
  }
  const total = Math.round(minutes);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} 分钟`;
  return `${h} 小时 ${m} 分钟`;
}

function roundTo(val: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

function weightedMean(values: number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return sum / values.length;
}

/**
 * 确定性计算近 7 / 30 天跑步与全部运动趋势
 */
export function computeWorkoutTrends(
  workouts: WorkoutRecord[],
  days: HealthWindowDays,
  todayDate = getLocalIsoDate()
): WorkoutTrendSummary {
  const endDate = todayDate;
  const startDate = addDaysIso(endDate, -(days - 1));
  const prevEndDate = addDaysIso(startDate, -1);
  const prevStartDate = addDaysIso(prevEndDate, -(days - 1));

  const currentItems = workouts.filter(
    (w) => w.localDate >= startDate && w.localDate <= endDate
  );
  const prevItems = workouts.filter(
    (w) => w.localDate >= prevStartDate && w.localDate <= prevEndDate
  );

  const runningItems = currentItems.filter((w) => isRunningSport(w.sportType));

  const totalDistanceMeters = currentItems.reduce(
    (sum, w) => sum + (w.distanceMeters ?? 0),
    0
  );
  const runningDistanceMeters = runningItems.reduce(
    (sum, w) => sum + (w.distanceMeters ?? 0),
    0
  );
  const totalDurationSec = currentItems.reduce((sum, w) => sum + (w.durationSec ?? 0), 0);
  const runningDurationSec = runningItems.reduce((sum, w) => sum + (w.durationSec ?? 0), 0);

  // 加权平均跑步配速：优先基于有效距离跑步记录的 (总时间 / 总公里)
  const validPaceRuns = runningItems.filter(
    (w) =>
      w.distanceMeters !== null &&
      w.distanceMeters !== undefined &&
      w.distanceMeters >= 50 &&
      w.durationSec !== null &&
      w.durationSec !== undefined &&
      w.durationSec > 0
  );
  let avgRunningPaceSecPerKm: number | null = null;
  if (validPaceRuns.length > 0) {
    const dKm =
      validPaceRuns.reduce((s, w) => s + (w.distanceMeters || 0), 0) / 1000;
    const dSec = validPaceRuns.reduce((s, w) => s + (w.durationSec ?? 0), 0);
    if (dKm > 0) {
      avgRunningPaceSecPerKm = Math.round(dSec / dKm);
    }
  } else {
    const paces = runningItems
      .map((w) => w.avgPaceSecPerKm)
      .filter((p): p is number => typeof p === 'number' && p > 0);
    const meanPace = weightedMean(paces);
    avgRunningPaceSecPerKm = meanPace ? Math.round(meanPace) : null;
  }

  const hrValues = currentItems
    .map((w) => w.avgHrBpm)
    .filter((hr): hr is number => typeof hr === 'number' && hr > 0);
  const meanHr = weightedMean(hrValues);
  const maxHrValues = currentItems
    .map((w) => w.maxHrBpm ?? w.avgHrBpm)
    .filter((hr): hr is number => typeof hr === 'number' && hr > 0);

  const calorieValues = currentItems
    .map((w) => w.caloriesKcal)
    .filter((v): v is number => typeof v === 'number' && v >= 0);
  const ascentValues = currentItems
    .map((w) => w.ascentMeters)
    .filter((v): v is number => typeof v === 'number' && v >= 0);
  const tssValues = currentItems
    .map((w) => w.trainingLoad)
    .filter((v): v is number => typeof v === 'number');

  const prevDistanceKm = roundTo(
    prevItems.reduce((sum, w) => sum + (w.distanceMeters ?? 0), 0) / 1000,
    2
  );
  const totalDistanceKm = roundTo(totalDistanceMeters / 1000, 2);

  let distanceDeltaPercent: number | null = null;
  if (prevItems.length > 0 && prevDistanceKm > 0) {
    distanceDeltaPercent = Math.round(
      ((totalDistanceKm - prevDistanceKm) / prevDistanceKm) * 100
    );
  }

  const bucketDates = buildDateRangeList(endDate, days);
  const dailyBuckets: DailyWorkoutBucket[] = bucketDates.map((date) => {
    const dayItems = currentItems.filter((w) => w.localDate === date);
    const dayRunning = dayItems.filter((w) => isRunningSport(w.sportType));
    const distKm = roundTo(
      dayItems.reduce((s, w) => s + (w.distanceMeters ?? 0), 0) / 1000,
      2
    );
    const durMin = Math.round(dayItems.reduce((s, w) => s + (w.durationSec ?? 0), 0) / 60);

    const runValid = dayRunning.filter(
      (w) =>
        w.distanceMeters !== null &&
        w.distanceMeters !== undefined &&
        w.distanceMeters >= 50 &&
        w.durationSec !== null &&
        w.durationSec !== undefined &&
        w.durationSec > 0
    );
    let dayPace: number | null = null;
    if (runValid.length > 0) {
      const km = runValid.reduce((s, w) => s + (w.distanceMeters || 0), 0) / 1000;
      const sec = runValid.reduce((s, w) => s + (w.durationSec ?? 0), 0);
      dayPace = km > 0 ? Math.round(sec / km) : null;
    }

    const dayHrs = dayItems
      .map((w) => w.avgHrBpm)
      .filter((v): v is number => typeof v === 'number' && v > 0);
    const dayAvgHr = weightedMean(dayHrs);

    return {
      date,
      shortLabel: date.slice(5),
      workoutCount: dayItems.length,
      runningCount: dayRunning.length,
      distanceKm: distKm,
      durationMin: durMin,
      avgPaceSecPerKm: dayPace,
      avgHrBpm: dayAvgHr !== null ? Math.round(dayAvgHr) : null,
    };
  });

  // 自然周（本周一至 todayDate）统计用于“周运动时长及目标”与“周爬升”
  const [ey, em, ed] = endDate.split('-').map(Number);
  const endUtc = new Date(Date.UTC(ey, em - 1, ed));
  const weekdayMonZero = (endUtc.getUTCDay() + 6) % 7; // 0=Mon..6=Sun
  const currentWeekStartDate = addDaysIso(endDate, -weekdayMonZero);
  const weekItems = workouts.filter(
    (w) => w.localDate >= currentWeekStartDate && w.localDate <= endDate
  );
  const weekAscentValues = weekItems
    .map((w) => w.ascentMeters)
    .filter((v): v is number => typeof v === 'number' && v >= 0);

  // 按运动类型统计时长与距离
  const breakdownMap = new Map<WorkoutSportType, WorkoutRecord[]>();
  for (const w of currentItems) {
    const arr = breakdownMap.get(w.sportType) || [];
    arr.push(w);
    breakdownMap.set(w.sportType, arr);
  }
  const sportBreakdown: SportBreakdownItem[] = Array.from(breakdownMap.entries())
    .map(([sportType, list]) => {
      const durMin = Math.round(list.reduce((s, w) => s + (w.durationSec ?? 0), 0) / 60);
      const distKm = roundTo(
        list.reduce((s, w) => s + (w.distanceMeters ?? 0), 0) / 1000,
        2
      );
      const ascList = list
        .map((w) => w.ascentMeters)
        .filter((v): v is number => typeof v === 'number' && v >= 0);
      const loadList = list
        .map((w) => w.trainingLoad)
        .filter((v): v is number => typeof v === 'number');
      return {
        sportType,
        count: list.length,
        durationMinutes: durMin,
        distanceKm: distKm,
        ascentMeters:
          ascList.length > 0 ? roundTo(ascList.reduce((s, v) => s + v, 0), 1) : null,
        trainingLoad:
          loadList.length > 0 ? roundTo(loadList.reduce((s, v) => s + v, 0), 1) : null,
      };
    })
    .sort((a, b) => b.durationMinutes - a.durationMinutes || b.distanceKm - a.distanceKm);

  const commuteItems = currentItems.filter((w) => Boolean(w.isCommute));

  return {
    days,
    startDate,
    endDate,
    totalWorkouts: currentItems.length,
    runningWorkouts: runningItems.length,
    totalDistanceKm,
    runningDistanceKm: roundTo(runningDistanceMeters / 1000, 2),
    totalDurationMinutes: Math.round(totalDurationSec / 60),
    runningDurationMinutes: Math.round(runningDurationSec / 60),
    avgRunningPaceSecPerKm,
    avgHrBpm: meanHr !== null ? Math.round(meanHr) : null,
    maxHrBpm: maxHrValues.length > 0 ? Math.max(...maxHrValues) : null,
    totalCaloriesKcal:
      calorieValues.length > 0 ? Math.round(calorieValues.reduce((s, v) => s + v, 0)) : null,
    totalAscentMeters:
      ascentValues.length > 0 ? roundTo(ascentValues.reduce((s, v) => s + v, 0), 1) : null,
    totalTrainingLoad:
      tssValues.length > 0 ? roundTo(tssValues.reduce((s, v) => s + v, 0), 1) : null,
    previousPeriodDistanceKm: prevDistanceKm,
    distanceDeltaPercent,
    currentWeekStartDate,
    currentWeekWorkouts: weekItems.length,
    currentWeekDurationMinutes: Math.round(
      weekItems.reduce((s, w) => s + (w.durationSec ?? 0), 0) / 60
    ),
    currentWeekDistanceKm: roundTo(
      weekItems.reduce((s, w) => s + (w.distanceMeters ?? 0), 0) / 1000,
      2
    ),
    currentWeekAscentMeters:
      weekAscentValues.length > 0
        ? roundTo(weekAscentValues.reduce((s, v) => s + v, 0), 1)
        : null,
    commuteWorkouts: commuteItems.length,
    commuteDurationMinutes: Math.round(
      commuteItems.reduce((s, w) => s + (w.durationSec ?? 0), 0) / 60
    ),
    commuteDistanceKm: roundTo(
      commuteItems.reduce((s, w) => s + (w.distanceMeters ?? 0), 0) / 1000,
      2
    ),
    sportBreakdown,
    dailyBuckets,
  };
}

/**
 * 确定性计算近 7 / 30 天睡眠、全天心率、白天最低心率、活力与恢复负荷趋势
 */
export function computeSleepRecoveryTrends(
  sleepRecords: SleepRecord[],
  recoveryRecords: RecoveryRecord[],
  days: HealthWindowDays,
  todayDate = getLocalIsoDate()
): SleepRecoveryTrendSummary {
  const endDate = todayDate;
  const startDate = addDaysIso(endDate, -(days - 1));
  const baseline30Start = addDaysIso(endDate, -29);

  const windowAllSleep = sleepRecords
    .filter((s) => s.date >= startDate && s.date <= endDate)
    .sort((a, b) => b.date.localeCompare(a.date));
  const mainWindowSleep = windowAllSleep.filter((s) => !s.isNap);
  const napWindowSleep = windowAllSleep.filter((s) => Boolean(s.isNap));

  const windowRecovery = recoveryRecords
    .filter((r) => r.date >= startDate && r.date <= endDate)
    .sort((a, b) => b.date.localeCompare(a.date));

  const durations = mainWindowSleep
    .map((s) => s.durationMinutes)
    .filter((v): v is number => typeof v === 'number' && v >= 0);
  const scores = mainWindowSleep
    .map((s) => s.sleepScore)
    .filter((v): v is number => typeof v === 'number');
  const sleepHrs = mainWindowSleep
    .map((s) => s.avgHrBpm)
    .filter((v): v is number => typeof v === 'number' && v >= 20);
  const sleepMinHrs = mainWindowSleep
    .map((s) => s.minHrBpm)
    .filter((v): v is number => typeof v === 'number' && v >= 20);
  const sleepHrvs = mainWindowSleep
    .map((s) => s.hrvMs)
    .filter((v): v is number => typeof v === 'number' && v >= 0);

  const combinedHrvs = [
    ...windowRecovery.map((r) => r.hrvMs),
    ...mainWindowSleep.map((s) => s.hrvMs),
  ].filter((v): v is number => typeof v === 'number' && v >= 0);

  const recScores = [
    ...windowRecovery.map((r) => r.recoveryScore ?? r.resourcesPercent),
    ...mainWindowSleep.map((s) => s.recoveryScore),
  ].filter((v): v is number => typeof v === 'number');

  const daytimeMinHrValues = windowRecovery
    .map((r) => r.daytimeMinHrBpm)
    .filter((v): v is number => typeof v === 'number' && v >= 20);
  const allDayAvgHrValues = windowRecovery
    .map((r) => r.allDayHrAvgBpm)
    .filter((v): v is number => typeof v === 'number' && v >= 20);
  const resourcesValues = windowRecovery
    .map((r) => r.resourcesPercent)
    .filter((v): v is number => typeof v === 'number' && v >= 0);

  const avgDur = weightedMean(durations);
  const avgScore = weightedMean(scores);
  const avgSleepHr = weightedMean(sleepHrs);
  const avgSleepMinHr = weightedMean(sleepMinHrs);
  const avgSleepHrv = weightedMean(sleepHrvs);
  const avgHrv = weightedMean(combinedHrvs);
  const avgRec = weightedMean(recScores);
  const avgDaytimeMinHr = weightedMean(daytimeMinHrValues);
  const avgAllDayHrAvg = weightedMean(allDayAvgHrValues);
  const avgResources = weightedMean(resourcesValues);

  const sleepByDate = new Map<string, SleepRecord>();
  for (const s of mainWindowSleep) {
    const prev = sleepByDate.get(s.date);
    if (!prev || (s.durationMinutes ?? 0) > (prev.durationMinutes ?? 0)) {
      sleepByDate.set(s.date, s);
    }
  }
  const recByDate = new Map(windowRecovery.map((r) => [r.date, r]));

  const dailyBuckets: DailySleepBucket[] = buildDateRangeList(endDate, days).map((date) => {
    const s = sleepByDate.get(date);
    const r = recByDate.get(date);
    return {
      date,
      shortLabel: date.slice(5),
      durationHours:
        s?.durationMinutes !== null && s?.durationMinutes !== undefined
          ? roundTo(s.durationMinutes / 60, 2)
          : null,
      durationMinutes: s?.durationMinutes ?? null,
      sleepScore: s?.sleepScore ?? null,
      recoveryScore: r?.recoveryScore ?? r?.resourcesPercent ?? s?.recoveryScore ?? null,
      hrvMs: r?.hrvMs ?? s?.hrvMs ?? null,
      restingHrBpm: r?.restingHrBpm ?? s?.avgHrBpm ?? null,
      minHrBpm: s?.minHrBpm ?? null,
    };
  });

  const sortedMainSleep = sleepRecords
    .filter((s) => !s.isNap)
    .sort((a, b) => b.date.localeCompare(a.date));
  const sortedNaps = sleepRecords
    .filter((s) => Boolean(s.isNap))
    .sort((a, b) => {
      const d = b.date.localeCompare(a.date);
      return d !== 0 ? d : (b.bedtime || '').localeCompare(a.bedtime || '');
    });
  const sortedAllRecovery = [...recoveryRecords].sort((a, b) => b.date.localeCompare(a.date));

  const latestAllDayHrRecord =
    sortedAllRecovery.find(
      (r) =>
        (r.allDayHrMinBpm !== null && r.allDayHrMinBpm !== undefined) ||
        (r.allDayHrMaxBpm !== null && r.allDayHrMaxBpm !== undefined) ||
        (r.allDayHrAvgBpm !== null && r.allDayHrAvgBpm !== undefined) ||
        (r.daytimeMinHrBpm !== null && r.daytimeMinHrBpm !== undefined) ||
        (Array.isArray(r.allDayHrSamples) && r.allDayHrSamples.length > 0)
    ) || null;
  const latestTrainingLoadRecord =
    sortedAllRecovery.find(
      (r) =>
        (r.ctl !== null && r.ctl !== undefined) ||
        (r.atl !== null && r.atl !== undefined) ||
        (r.tsb !== null && r.tsb !== undefined) ||
        Boolean(r.readinessLabel)
    ) || null;
  const latestVitalityRecord =
    sortedAllRecovery.find(
      (r) => r.resourcesPercent !== null && r.resourcesPercent !== undefined
    ) || null;

  // HRV 基线：优先采用手动/同步记录中显式提供的 hrvBaselineMs；否则使用近 30 天主睡眠/恢复 HRV 均值作为参考基线
  const manualBaselineRec = sortedAllRecovery.find(
    (r) => r.hrvBaselineMs !== null && r.hrvBaselineMs !== undefined
  );
  let hrvBaselineMs: number | null = null;
  let hrvBaselineSource: 'manual' | 'calculated_30d' | null = null;
  if (manualBaselineRec && manualBaselineRec.hrvBaselineMs !== null && manualBaselineRec.hrvBaselineMs !== undefined) {
    hrvBaselineMs = roundTo(manualBaselineRec.hrvBaselineMs, 1);
    hrvBaselineSource = 'manual';
  } else {
    const hrv30Vals = [
      ...sleepRecords
        .filter((s) => !s.isNap && s.date >= baseline30Start && s.date <= endDate)
        .map((s) => s.hrvMs),
      ...recoveryRecords
        .filter((r) => r.date >= baseline30Start && r.date <= endDate)
        .map((r) => r.hrvMs),
    ].filter((v): v is number => typeof v === 'number' && v >= 0);
    if (hrv30Vals.length >= 2) {
      const m = weightedMean(hrv30Vals);
      if (m !== null) {
        hrvBaselineMs = roundTo(m, 1);
        hrvBaselineSource = 'calculated_30d';
      }
    }
  }
  const latestHrvVal = sortedAllRecovery[0]?.hrvMs ?? sortedMainSleep[0]?.hrvMs ?? null;
  const hrvDeltaFromBaselineMs =
    latestHrvVal !== null && latestHrvVal !== undefined && hrvBaselineMs !== null
      ? roundTo(latestHrvVal - hrvBaselineMs, 1)
      : null;

  return {
    days,
    trackedSleepDays: new Set(mainWindowSleep.map((s) => s.date)).size,
    napCount: napWindowSleep.length,
    avgDurationMinutes: avgDur !== null ? Math.round(avgDur) : null,
    avgSleepScore: avgScore !== null ? Math.round(avgScore) : null,
    avgSleepHrBpm: avgSleepHr !== null ? Math.round(avgSleepHr) : null,
    avgSleepMinHrBpm: avgSleepMinHr !== null ? Math.round(avgSleepMinHr) : null,
    avgSleepHrvMs: avgSleepHrv !== null ? roundTo(avgSleepHrv, 1) : null,
    avgHrvMs: avgHrv !== null ? roundTo(avgHrv, 1) : null,
    hrvBaselineMs,
    hrvBaselineSource,
    hrvDeltaFromBaselineMs,
    avgRecoveryScore: avgRec !== null ? Math.round(avgRec) : null,
    avgDaytimeMinHrBpm: avgDaytimeMinHr !== null ? Math.round(avgDaytimeMinHr) : null,
    avgAllDayHrAvgBpm: avgAllDayHrAvg !== null ? Math.round(avgAllDayHrAvg) : null,
    avgResourcesPercent: avgResources !== null ? Math.round(avgResources) : null,
    latestSleep: sortedMainSleep[0] || null,
    latestNap: sortedNaps[0] || null,
    latestRecovery: sortedAllRecovery[0] || null,
    latestAllDayHrRecord,
    latestTrainingLoadRecord,
    latestVitalityRecord,
    napRecords: napWindowSleep,
    dailyBuckets,
  };
}

/**
 * 确定性计算近 7 / 30 天每日活动摘要（步数、主动热量与通勤，严格区分 null 缺失与实测 0）
 */
export function computeDailyActivityTrends(
  dailyActivities: DailyActivityRecord[],
  days: HealthWindowDays,
  todayDate = getLocalIsoDate()
): DailyActivityTrendSummary {
  const endDate = todayDate;
  const startDate = addDaysIso(endDate, -(days - 1));
  const windowItems = dailyActivities
    .filter((d) => d.date >= startDate && d.date <= endDate)
    .sort((a, b) => b.date.localeCompare(a.date));

  const stepValues = windowItems
    .map((d) => d.steps)
    .filter((v): v is number => typeof v === 'number' && v >= 0);
  const calorieValues = windowItems
    .map((d) => d.caloriesKcal)
    .filter((v): v is number => typeof v === 'number' && v >= 0);
  const commuteMinValues = windowItems
    .map((d) => d.commuteMinutes)
    .filter((v): v is number => typeof v === 'number' && v >= 0);
  const commuteDistValues = windowItems
    .map((d) => d.commuteDistanceKm)
    .filter((v): v is number => typeof v === 'number' && v >= 0);

  const avgStepsVal = weightedMean(stepValues);
  const avgCaloriesVal = weightedMean(calorieValues);
  const sortedAll = [...dailyActivities].sort((a, b) => b.date.localeCompare(a.date));

  return {
    days,
    trackedDays: windowItems.length,
    totalSteps:
      stepValues.length > 0 ? Math.round(stepValues.reduce((s, v) => s + v, 0)) : null,
    avgSteps: avgStepsVal !== null ? Math.round(avgStepsVal) : null,
    totalCaloriesKcal:
      calorieValues.length > 0 ? Math.round(calorieValues.reduce((s, v) => s + v, 0)) : null,
    avgCaloriesKcal: avgCaloriesVal !== null ? Math.round(avgCaloriesVal) : null,
    totalCommuteMinutes:
      commuteMinValues.length > 0
        ? roundTo(commuteMinValues.reduce((s, v) => s + v, 0), 1)
        : null,
    totalCommuteDistanceKm:
      commuteDistValues.length > 0
        ? roundTo(commuteDistValues.reduce((s, v) => s + v, 0), 2)
        : null,
    latestActivity: sortedAll[0] || null,
    recentDays: windowItems,
  };
}

/**
 * 构建 5 周活动日历网格（周一至周日对齐，覆盖 todayDate 及前 4 周）
 */
export function computeActivityCalendar(params: {
  workouts: WorkoutRecord[];
  sleepRecords: SleepRecord[];
  dailyActivities: DailyActivityRecord[];
  recoveryRecords: RecoveryRecord[];
  todayDate?: string;
}): ActivityCalendarDay[] {
  const todayDate = params.todayDate || getLocalIsoDate();
  const [y, m, d] = todayDate.split('-').map(Number);
  const todayUtc = new Date(Date.UTC(y, m - 1, d));
  const weekdayMonZero = (todayUtc.getUTCDay() + 6) % 7;
  const endOfGrid = addDaysIso(todayDate, 6 - weekdayMonZero);
  const dates = buildDateRangeList(endOfGrid, 35);

  const workoutByDate = new Map<string, WorkoutRecord[]>();
  for (const w of params.workouts) {
    const arr = workoutByDate.get(w.localDate) || [];
    arr.push(w);
    workoutByDate.set(w.localDate, arr);
  }
  const sleepByDate = new Map<string, SleepRecord>();
  for (const s of params.sleepRecords) {
    if (s.isNap) continue;
    const prev = sleepByDate.get(s.date);
    if (!prev || (s.durationMinutes ?? 0) > (prev.durationMinutes ?? 0)) {
      sleepByDate.set(s.date, s);
    }
  }
  const actByDate = new Map<string, DailyActivityRecord>();
  for (const a of params.dailyActivities) {
    actByDate.set(a.date, a);
  }
  const recByDate = new Map<string, RecoveryRecord>();
  for (const r of params.recoveryRecords) {
    recByDate.set(r.date, r);
  }

  return dates.map((date, idx) => {
    const dayWorkouts = workoutByDate.get(date) || [];
    const daySleep = sleepByDate.get(date);
    const dayAct = actByDate.get(date);
    const dayRec = recByDate.get(date);
    return {
      date,
      dayOfMonth: Number(date.slice(8, 10)),
      weekdayIndex: idx % 7,
      isFuture: date > todayDate,
      workoutCount: dayWorkouts.length,
      workoutDurationMinutes: Math.round(
        dayWorkouts.reduce((s, w) => s + (w.durationSec ?? 0), 0) / 60
      ),
      workoutDistanceKm: roundTo(
        dayWorkouts.reduce((s, w) => s + (w.distanceMeters ?? 0), 0) / 1000,
        2
      ),
      hasCommute:
        dayWorkouts.some((w) => Boolean(w.isCommute)) ||
        (dayAct?.commuteMinutes !== null && dayAct?.commuteMinutes !== undefined && dayAct.commuteMinutes > 0),
      hasGpsTrack: dayWorkouts.some((w) => Boolean(w.gpsTrack)),
      hasSleep: Boolean(daySleep),
      sleepDurationMinutes: daySleep?.durationMinutes ?? null,
      steps: dayAct?.steps ?? null,
      caloriesKcal: dayAct?.caloriesKcal ?? null,
      daytimeMinHrBpm: dayRec?.daytimeMinHrBpm ?? null,
      resourcesPercent: dayRec?.resourcesPercent ?? null,
    };
  });
}

/**
 * 解析全天心率样本文本，如 `07:30 58, 12:00 76, 18:00 92` 或 `07:30=58`
 */
export function parseAllDayHrSamplesText(text: string): AllDayHrSample[] {
  const tokens = (text || '')
    .split(/[,;\n]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const out: AllDayHrSample[] = [];
  for (const token of tokens) {
    const match = token.match(/^(.+?)[\s=＝：]+(\d{2,3})(?:\s*bpm)?$/i);
    if (!match) continue;
    const timeLabel = match[1].trim();
    const bpm = Math.round(Number(match[2]));
    if (timeLabel && Number.isFinite(bpm) && bpm >= 20 && bpm <= 260) {
      out.push({ timeLabel: timeLabel.slice(0, 32), bpm });
    }
  }
  return out;
}

export function formatAllDayHrSamplesText(samples?: AllDayHrSample[]): string {
  if (!Array.isArray(samples) || samples.length === 0) return '';
  return samples.map((s) => `${s.timeLabel} ${s.bpm}`).join(', ');
}

/**
 * 确定性计算体重记录趋势与测量频次
 */
export function computeWeightTrends(
  weightRecords: WeightRecord[],
  days: HealthWindowDays,
  todayDate = getLocalIsoDate()
): WeightTrendSummary {
  const endDate = todayDate;
  const startDate = addDaysIso(endDate, -(days - 1));
  const prevEndDate = addDaysIso(startDate, -1);
  const prevStartDate = addDaysIso(prevEndDate, -(days - 1));

  const sortedDesc = [...weightRecords].sort((a, b) =>
    b.measuredAt.localeCompare(a.measuredAt)
  );
  const windowAsc = weightRecords
    .filter((w) => w.localDate >= startDate && w.localDate <= endDate)
    .sort((a, b) => a.measuredAt.localeCompare(b.measuredAt));

  const prevWindow = weightRecords.filter(
    (w) => w.localDate >= prevStartDate && w.localDate <= prevEndDate
  );

  const latest = sortedDesc[0] || null;
  const prevEntry = sortedDesc[1] || null;

  const currentAvgRaw = weightedMean(windowAsc.map((w) => w.weightKg));
  const prevAvgRaw = weightedMean(prevWindow.map((w) => w.weightKg));

  const currentAvgKg = currentAvgRaw !== null ? roundTo(currentAvgRaw, 2) : null;
  const previousAvgKg = prevAvgRaw !== null ? roundTo(prevAvgRaw, 2) : null;

  return {
    days,
    entryCount: windowAsc.length,
    latestWeightKg: latest ? roundTo(latest.weightKg, 2) : null,
    latestMeasuredAt: latest?.measuredAt || null,
    deltaFromPreviousKg:
      latest && prevEntry ? roundTo(latest.weightKg - prevEntry.weightKg, 2) : null,
    currentAvgKg,
    previousAvgKg,
    periodDeltaKg:
      currentAvgKg !== null && previousAvgKg !== null
        ? roundTo(currentAvgKg - previousAvgKg, 2)
        : null,
    series: windowAsc.map((w) => ({
      date: w.localDate,
      measuredAt: w.measuredAt,
      weightKg: roundTo(w.weightKg, 2),
      bodyFatPercent: w.bodyFatPercent ?? null,
    })),
  };
}

/**
 * 确定性计算习惯连续打卡天数（Streak）与窗口完成率
 */
export function computeHabitStats(
  habits: HabitDefinition[],
  logs: HabitLog[],
  days: HealthWindowDays,
  todayDate = getLocalIsoDate()
): HabitOverviewSummary {
  const activeHabits = habits.filter((h) => !h.archived);
  const endDate = todayDate;
  const startDate = addDaysIso(endDate, -(days - 1));

  const habitStats: HabitItemStats[] = activeHabits.map((habit) => {
    const completedDates = new Set(
      logs
        .filter((l) => l.habitId === habit.id && l.completed)
        .map((l) => l.logDate)
    );

    const completedToday = completedDates.has(todayDate);

    // 当前连续天数：若今日尚未打卡，允许从昨日延续计算不断档
    let streakCursor = completedToday ? todayDate : addDaysIso(todayDate, -1);
    let currentStreak = 0;
    while (completedDates.has(streakCursor)) {
      currentStreak += 1;
      streakCursor = addDaysIso(streakCursor, -1);
    }

    // 历史最长连续天数
    const sortedDatesAsc = Array.from(completedDates).sort();
    let longestStreak = 0;
    let runningStreak = 0;
    let prevDate: string | null = null;
    for (const d of sortedDatesAsc) {
      if (prevDate && addDaysIso(prevDate, 1) === d) {
        runningStreak += 1;
      } else {
        runningStreak = 1;
      }
      if (runningStreak > longestStreak) longestStreak = runningStreak;
      prevDate = d;
    }

    const windowCompletedDays = Array.from(completedDates).filter(
      (d) => d >= startDate && d <= endDate
    ).length;

    const expectedTargetDays = Math.max(
      1,
      Math.round((habit.targetPerWeek / 7) * days)
    );
    const windowCompletionRate = Math.min(
      100,
      Math.round((windowCompletedDays / expectedTargetDays) * 100)
    );

    return {
      habit,
      currentStreak,
      longestStreak,
      completedToday,
      windowCompletedDays,
      windowTargetDays: expectedTargetDays,
      windowCompletionRate,
    };
  });

  const completedTodayCount = habitStats.filter((h) => h.completedToday).length;
  const overallCompletionRate =
    habitStats.length > 0
      ? Math.round(
          habitStats.reduce((s, h) => s + h.windowCompletionRate, 0) /
            habitStats.length
        )
      : 0;
  const bestCurrentStreak =
    habitStats.length > 0
      ? Math.max(...habitStats.map((h) => h.currentStreak))
      : 0;

  return {
    days,
    activeHabitCount: activeHabits.length,
    completedTodayCount,
    overallCompletionRate,
    bestCurrentStreak,
    habits: habitStats,
  };
}

/**
 * 确定性可解释每周健康与运动总结（严格非医疗诊断、基于实测数据生成结论）
 */
export function generateWeeklyHealthReport(params: {
  workouts: WorkoutRecord[];
  sleepRecords: SleepRecord[];
  recoveryRecords: RecoveryRecord[];
  weightRecords: WeightRecord[];
  habits: HabitDefinition[];
  habitLogs: HabitLog[];
  todayDate?: string;
}): WeeklyHealthReport {
  const todayDate = params.todayDate || getLocalIsoDate();
  const workout7 = computeWorkoutTrends(params.workouts, 7, todayDate);
  const sleep7 = computeSleepRecoveryTrends(
    params.sleepRecords,
    params.recoveryRecords,
    7,
    todayDate
  );
  const weight7 = computeWeightTrends(params.weightRecords, 7, todayDate);
  const habit7 = computeHabitStats(params.habits, params.habitLogs, 7, todayDate);

  const highlights: string[] = [];
  const suggestions: string[] = [];

  // 1. 运动与跑步维度
  if (workout7.totalWorkouts === 0) {
    highlights.push('近 7 天暂无同步或记录的运动训练数据。');
    suggestions.push('若已佩戴 Suunto Run 运动记录，可在顶部点击“立即同步 Suunto 数据”拉取最新训练表现。');
  } else {
    const runPart =
      workout7.runningWorkouts > 0
        ? `其中跑步 ${workout7.runningWorkouts} 次、${workout7.runningDistanceKm.toFixed(2)} km` +
          (workout7.avgRunningPaceSecPerKm
            ? `，平均配速 ${formatPaceSecPerKm(workout7.avgRunningPaceSecPerKm)}`
            : '') +
          (workout7.avgHrBpm ? `，平均心率 ${workout7.avgHrBpm} bpm` : '')
        : `累计运动 ${workout7.totalDurationMinutes} 分钟`;

    const comparePart =
      workout7.distanceDeltaPercent !== null
        ? `（较前 7 天距离 ${workout7.distanceDeltaPercent >= 0 ? '+' : ''}${workout7.distanceDeltaPercent}%）`
        : '';

    highlights.push(
      `近 7 天共完成 ${workout7.totalWorkouts} 次运动训练（累计 ${workout7.totalDistanceKm.toFixed(2)} km），${runPart}${comparePart}。`
    );

    if (workout7.distanceDeltaPercent !== null && workout7.distanceDeltaPercent > 30) {
      suggestions.push('本周跑量较上周提升幅度超过 30%，建议适当关注下肢恢复与休息间隔，保持循序渐进的训练节奏。');
    }
  }

  // 2. 睡眠与恢复维度（仅基于真实可读数据说明，绝不臆造）
  if (sleep7.trackedSleepDays > 0 && sleep7.avgDurationMinutes !== null) {
    const scoreNote =
      sleep7.avgSleepScore !== null ? `，平均睡眠评分 ${sleep7.avgSleepScore}` : '';
    const hrvNote =
      sleep7.avgSleepHrvMs !== null ? `，夜间 HRV 均值 ${sleep7.avgSleepHrvMs} ms` : '';
    const recNote =
      sleep7.avgRecoveryScore !== null ? `，恢复度均值 ${sleep7.avgRecoveryScore}%` : '';
    highlights.push(
      `近 7 天记录到 ${sleep7.trackedSleepDays} 晚主睡眠，日均睡眠 ${formatSleepMinutes(
        sleep7.avgDurationMinutes
      )}${scoreNote}${hrvNote}${recNote}。`
    );
    if (sleep7.avgDurationMinutes < 420) {
      suggestions.push('近期日均睡眠不足 7 小时，可尝试固定入睡时间窗口以支撑日常学习与训练恢复。');
    }
  } else if (sleep7.latestRecovery) {
    const parts: string[] = [];
    if (sleep7.latestRecovery.recoveryScore !== null && sleep7.latestRecovery.recoveryScore !== undefined) {
      parts.push(`恢复度 ${sleep7.latestRecovery.recoveryScore}%`);
    }
    if (sleep7.latestRecovery.resourcesPercent !== null && sleep7.latestRecovery.resourcesPercent !== undefined) {
      parts.push(`身体电量 ${sleep7.latestRecovery.resourcesPercent}%`);
    }
    if (sleep7.latestRecovery.restingHrBpm !== null && sleep7.latestRecovery.restingHrBpm !== undefined) {
      parts.push(`静息心率 ${sleep7.latestRecovery.restingHrBpm} bpm`);
    }
    highlights.push(
      parts.length > 0
        ? `Suunto MCP 当前同步到恢复/日常状态指标（${parts.join('、')}），暂未返回完整夜间睡眠分期数据。`
        : '当前账号近 7 天暂无完整的夜间睡眠记录，已如实保留空白状态（可按需手动补充）。'
    );
  } else {
    highlights.push('近 7 天暂无睡眠与恢复记录（支持后续通过 Suunto 同步或手动补录）。');
  }

  // 3. 体重记录维度
  if (weight7.latestWeightKg !== null) {
    const deltaPart =
      weight7.periodDeltaKg !== null
        ? `，7 日均值较前一周 ${weight7.periodDeltaKg >= 0 ? '+' : ''}${weight7.periodDeltaKg.toFixed(2)} kg`
        : weight7.deltaFromPreviousKg !== null
        ? `，较上次记录 ${weight7.deltaFromPreviousKg >= 0 ? '+' : ''}${weight7.deltaFromPreviousKg.toFixed(2)} kg`
        : '';
    highlights.push(
      `最新体重 ${weight7.latestWeightKg.toFixed(2)} kg，近 7 天共记录 ${weight7.entryCount} 次${deltaPart}。`
    );
    if (weight7.entryCount < 2) {
      suggestions.push('近 7 天体重记录次数较少，建议每周在相对固定时段（如晨起空腹）记录 2–3 次以提高趋势参考价值。');
    }
  } else {
    highlights.push('尚未录入体重数据，如需追踪波动趋势可在“体重记录”卡片随时录入。');
  }

  // 4. 习惯打卡维度
  if (habit7.activeHabitCount > 0) {
    highlights.push(
      `当前追踪 ${habit7.activeHabitCount} 项日常习惯，近 7 天平均完成度 ${habit7.overallCompletionRate}%，最高连续打卡 ${habit7.bestCurrentStreak} 天。`
    );
    if (habit7.overallCompletionRate >= 80) {
      suggestions.push('本周日常习惯完成度保持在 80% 以上，节奏稳定，可继续保持当前作息与打卡频率。');
    }
  } else {
    highlights.push('尚未创建自定义打卡习惯，可添加如“早睡”、“拉伸”等轻量每日目标。');
  }

  const hasAnyData =
    workout7.totalWorkouts > 0 ||
    sleep7.trackedSleepDays > 0 ||
    Boolean(sleep7.latestRecovery) ||
    weight7.latestWeightKg !== null ||
    habit7.activeHabitCount > 0;

  let overallTone: WeeklyHealthReport['overallTone'] = 'steady';
  let headline = '近 7 天健康与训练数据已汇聚，整体节奏平稳。';

  if (!hasAnyData) {
    overallTone = 'insufficient_data';
    headline = '近 7 天暂无足够健康记录，授权 Suunto MCP 或手动录入后将自动生成趋势分析。';
  } else if (
    workout7.runningWorkouts >= 2 &&
    (habit7.activeHabitCount === 0 || habit7.overallCompletionRate >= 70)
  ) {
    overallTone = 'positive';
    headline = '本周保持了稳定的运动训练与日常习惯记录，可结合恢复状态安排节奏。';
  } else if (sleep7.avgDurationMinutes !== null && sleep7.avgDurationMinutes < 400) {
    overallTone = 'attention';
    headline = '近期睡眠时长偏低，建议在规划训练与高强度任务时注意休息恢复。';
  }

  if (suggestions.length === 0 && hasAnyData) {
    suggestions.push('保持稳定的训练、睡眠与轻量记录习惯，可点击“最近 30 天”对比更长周期的变化。');
  }

  return {
    periodStart: workout7.startDate,
    periodEnd: workout7.endDate,
    generatedAt: new Date().toISOString(),
    overallTone,
    headline,
    highlights,
    suggestions,
    disclaimer: '以上趋势总结仅基于已同步和记录的数据做客观统计计算，仅供参考，不构成任何医疗诊断或专业建议。',
  };
}

export type ProfileMovementCategory =
  | 'walking'
  | 'running'
  | 'hiking'
  | 'mountaineering'
  | 'other_sport';

export interface MovementCategoryStat {
  category: Exclude<ProfileMovementCategory, 'other_sport'>;
  label: string;
  distanceKm: number;
  workoutCount: number;
  durationSec: number;
  ascentMeters: number;
  caloriesKcal: number;
  suuntoDistanceKm: number;
  keepDistanceKm: number;
  manualDistanceKm: number;
}

export interface MovementSourceBreakdown {
  suuntoDistanceKm: number;
  suuntoWorkoutCount: number;
  suuntoDurationSec: number;
  keepDistanceKm: number;
  keepDurationSec: number;
  manualDistanceKm: number;
  manualWorkoutCount: number;
  manualDurationSec: number;
  postBaselineNewDistanceKm: number;
  postBaselineNewWorkoutCount: number;
}

export interface KeepExtraStats {
  jumpRopeCount: number;
  freeTrainingMinutes: number;
  badmintonMinutes: number;
}

export interface LifetimeMovementSummary {
  walking: MovementCategoryStat;
  running: MovementCategoryStat;
  hiking: MovementCategoryStat;
  mountaineering: MovementCategoryStat;
  /** 步行 + 跑步 + 徒步 + 登山 四项累计公里数 */
  footTotalDistanceKm: number;
  /** 含骑行、游泳等全部运动记录的累计总公里数 */
  allSportsDistanceKm: number;
  /** 其他运动（如骑行、游泳）的公里数 */
  otherSportsDistanceKm: number;
  /** 全部运动记录总次数 */
  totalWorkoutCount: number;
  /** 全部运动总时长（秒） */
  totalDurationSec: number;
  /** 全部运动累计爬升（米） */
  totalAscentMeters: number;
  /** 全部运动累计消耗热量（kcal） */
  totalCaloriesKcal: number;
  /** 累计记录步数（按天去重：同日优先取每日活动步数，否则汇总当日运动步数） */
  totalSteps: number;
  /** 所有存在有效运动记录或每日活动记录的日期列表（YYYY-MM-DD，升序去重） */
  activeMovementDates: string[];
  /** 经历史水位线对账后的累计活跃运动天数（融合 Suunto 历史 232 天与新增活跃日期） */
  reconciledActiveDaysCount: number;
  /** 按日期（YYYY-MM-DD）聚合的每日运动总公里数 */
  dailyDistanceKmMap: Record<string, number>;
  /** 多源贡献明细（Suunto 颂拓 / Keep 历史归档 / 本机手动录入） */
  sourceBreakdown: MovementSourceBreakdown;
  /** Keep 专项运动积累（跳绳 / 自由训练 / 羽毛球） */
  keepExtras: KeepExtraStats;
  /** 户外跑步个人最佳纪录（自动融合 Keep 历史 PB 与最新同步/录入打破的纪录） */
  runningPbs: RunningPersonalBests;
}

/**
 * 识别单条运动记录所属的个人主页四大里程分类（兼容历史同步记录的 rawSportName / title 语义还原）
 */
export function resolveProfileMovementCategory(workout: WorkoutRecord): ProfileMovementCategory {
  if (workout.sportType === 'mountaineering') return 'mountaineering';
  if (workout.sportType === 'hiking') return 'hiking';
  if (isRunningSport(workout.sportType)) return 'running';

  if (workout.sportType === 'walking' || workout.sportType === 'other') {
    const hint = `${workout.rawSportName ?? ''} ${workout.title ?? ''}`.toLowerCase();
    if (/mountaineer|alpine|climbing|登山|爬山|攀登/.test(hint)) {
      return 'mountaineering';
    }
    if (/\bhik|\btrek|backpacking|徒步|远足/.test(hint)) {
      return 'hiking';
    }
    if (workout.sportType === 'walking' || /\bwalk|步行|健走|散步/.test(hint)) {
      return 'walking';
    }
  }

  return 'other_sport';
}

function formatClockHhMmSs(totalSec: number): string {
  const sec = Math.max(0, Math.round(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatPaceDisplay(secPerKm: number): string {
  const rounded = Math.max(1, Math.round(secPerKm));
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return `${String(m).padStart(2, '0')}'${String(s).padStart(2, '0')}" /km`;
}

function createEmptyRunningPbs(): RunningPersonalBests {
  const zeroItem = () => ({ value: 0, displayText: '--', achievedDate: '', source: '本机记录' as const });
  return {
    longestDistanceKm: zeroItem(),
    longestDurationSec: zeroItem(),
    maxCaloriesKcal: zeroItem(),
    fastestPaceSecPerKm: zeroItem(),
    pb5kSec: zeroItem(),
    pb10kSec: zeroItem(),
    pbHalfMarathonSec: zeroItem(),
    maxAscentMeters: zeroItem(),
  };
}

/**
 * 聚合全生命周期运动量统计（步行 / 跑步 / 徒步 / 登山里程、Suunto 水位线对账、Keep 历史归档、PB 动态刷新）
 */
export function computeLifetimeMovementSummary(
  workouts: WorkoutRecord[],
  dailyActivities: DailyActivityRecord[] = [],
  sportArchives?: ExternalSportArchives | null
): LifetimeMovementSummary {
  type CoreCat = Exclude<ProfileMovementCategory, 'other_sport'>;
  const CORE_CATS: CoreCat[] = ['walking', 'running', 'hiking', 'mountaineering'];

  const createEmpty = (category: CoreCat, label: string): MovementCategoryStat => ({
    category,
    label,
    distanceKm: 0,
    workoutCount: 0,
    durationSec: 0,
    ascentMeters: 0,
    caloriesKcal: 0,
    suuntoDistanceKm: 0,
    keepDistanceKm: 0,
    manualDistanceKm: 0,
  });

  const buckets: Record<CoreCat, MovementCategoryStat> = {
    walking: createEmpty('walking', '步行'),
    running: createEmpty('running', '跑步'),
    hiking: createEmpty('hiking', '徒步'),
    mountaineering: createEmpty('mountaineering', '登山'),
  };

  const suuntoBaseline = sportArchives?.suuntoBaseline?.enabled
    ? sportArchives.suuntoBaseline
    : null;
  const keepArchive = sportArchives?.keep?.enabled ? sportArchives.keep : null;

  // 用于 Suunto 截止日前（<= asOfDate）与截止日后（> asOfDate）的独立分桶，实现严格的水位线防重复对账
  const preSuuntoCat = {
    walking: { km: 0, durSec: 0, count: 0, ascent: 0, cal: 0 },
    running: { km: 0, durSec: 0, count: 0, ascent: 0, cal: 0 },
    hiking: { km: 0, durSec: 0, count: 0, ascent: 0, cal: 0 },
    mountaineering: { km: 0, durSec: 0, count: 0, ascent: 0, cal: 0 },
    other_sport: { km: 0, durSec: 0, count: 0, ascent: 0, cal: 0 },
  };
  const postSuuntoCat = {
    walking: { km: 0, durSec: 0, count: 0, ascent: 0, cal: 0 },
    running: { km: 0, durSec: 0, count: 0, ascent: 0, cal: 0 },
    hiking: { km: 0, durSec: 0, count: 0, ascent: 0, cal: 0 },
    mountaineering: { km: 0, durSec: 0, count: 0, ascent: 0, cal: 0 },
    other_sport: { km: 0, durSec: 0, count: 0, ascent: 0, cal: 0 },
  };
  const manualCat = {
    walking: { km: 0, durSec: 0, count: 0, ascent: 0, cal: 0 },
    running: { km: 0, durSec: 0, count: 0, ascent: 0, cal: 0 },
    hiking: { km: 0, durSec: 0, count: 0, ascent: 0, cal: 0 },
    mountaineering: { km: 0, durSec: 0, count: 0, ascent: 0, cal: 0 },
    other_sport: { km: 0, durSec: 0, count: 0, ascent: 0, cal: 0 },
  };

  const activeDates = new Set<string>();
  const preSuuntoDates = new Set<string>();
  const postOrNonSuuntoDates = new Set<string>();
  const dailyMetersMap = new Map<string, number>();
  const workoutStepsByDate = new Map<string, number>();

  const runningPbs: RunningPersonalBests = keepArchive
    ? {
        longestDistanceKm: { ...(keepArchive.runningPbs?.longestDistanceKm || DEFAULT_KEEP_RUNNING_PBS.longestDistanceKm) },
        longestDurationSec: { ...(keepArchive.runningPbs?.longestDurationSec || DEFAULT_KEEP_RUNNING_PBS.longestDurationSec) },
        maxCaloriesKcal: { ...(keepArchive.runningPbs?.maxCaloriesKcal || DEFAULT_KEEP_RUNNING_PBS.maxCaloriesKcal) },
        fastestPaceSecPerKm: { ...(keepArchive.runningPbs?.fastestPaceSecPerKm || DEFAULT_KEEP_RUNNING_PBS.fastestPaceSecPerKm) },
        pb5kSec: { ...(keepArchive.runningPbs?.pb5kSec || DEFAULT_KEEP_RUNNING_PBS.pb5kSec) },
        pb10kSec: { ...(keepArchive.runningPbs?.pb10kSec || DEFAULT_KEEP_RUNNING_PBS.pb10kSec) },
        pbHalfMarathonSec: { ...(keepArchive.runningPbs?.pbHalfMarathonSec || DEFAULT_KEEP_RUNNING_PBS.pbHalfMarathonSec) },
        maxAscentMeters: { ...(keepArchive.runningPbs?.maxAscentMeters || DEFAULT_KEEP_RUNNING_PBS.maxAscentMeters) },
      }
    : createEmptyRunningPbs();

  for (const w of workouts) {
    if (w.localDate) {
      activeDates.add(w.localDate);
    }

    const rawDist =
      w.distanceMeters !== null && w.distanceMeters !== undefined && Number.isFinite(w.distanceMeters)
        ? Math.max(0, w.distanceMeters)
        : w.gpsTrack && Number.isFinite(w.gpsTrack.distanceMeters)
        ? Math.max(0, w.gpsTrack.distanceMeters)
        : 0;

    const rawDur =
      w.durationSec !== null && w.durationSec !== undefined && Number.isFinite(w.durationSec)
        ? Math.max(0, w.durationSec)
        : w.movingDurationSec !== null &&
          w.movingDurationSec !== undefined &&
          Number.isFinite(w.movingDurationSec)
        ? Math.max(0, w.movingDurationSec)
        : w.elapsedDurationSec !== null &&
          w.elapsedDurationSec !== undefined &&
          Number.isFinite(w.elapsedDurationSec)
        ? Math.max(0, w.elapsedDurationSec)
        : 0;

    const rawAscent =
      w.ascentMeters !== null && w.ascentMeters !== undefined && Number.isFinite(w.ascentMeters)
        ? Math.max(0, w.ascentMeters)
        : w.gpsTrack?.elevationGainMeters !== null &&
          w.gpsTrack?.elevationGainMeters !== undefined &&
          Number.isFinite(w.gpsTrack.elevationGainMeters)
        ? Math.max(0, w.gpsTrack.elevationGainMeters)
        : 0;

    const rawCal =
      w.caloriesKcal !== null && w.caloriesKcal !== undefined && Number.isFinite(w.caloriesKcal)
        ? Math.max(0, w.caloriesKcal)
        : 0;

    if (w.stepCount !== null && w.stepCount !== undefined && w.stepCount > 0 && w.localDate) {
      workoutStepsByDate.set(w.localDate, (workoutStepsByDate.get(w.localDate) ?? 0) + w.stepCount);
    }

    if (w.localDate && rawDist > 0) {
      dailyMetersMap.set(w.localDate, (dailyMetersMap.get(w.localDate) ?? 0) + rawDist);
    }

    const cat = resolveProfileMovementCategory(w);
    const distKm = rawDist / 1000;

    const isPreBaselineSuunto =
      Boolean(suuntoBaseline) &&
      w.source === 'suunto_mcp' &&
      Boolean(w.localDate) &&
      w.localDate <= suuntoBaseline!.asOfDate;

    if (w.source === 'suunto_mcp') {
      if (isPreBaselineSuunto) {
        if (w.localDate) preSuuntoDates.add(w.localDate);
        const slot = preSuuntoCat[cat];
        slot.km += distKm;
        slot.durSec += rawDur;
        slot.count += 1;
        slot.ascent += rawAscent;
        slot.cal += rawCal;
      } else {
        if (w.localDate) postOrNonSuuntoDates.add(w.localDate);
        const slot = postSuuntoCat[cat];
        slot.km += distKm;
        slot.durSec += rawDur;
        slot.count += 1;
        slot.ascent += rawAscent;
        slot.cal += rawCal;
      }
    } else {
      if (w.localDate) postOrNonSuuntoDates.add(w.localDate);
      const slot = manualCat[cat];
      slot.km += distKm;
      slot.durSec += rawDur;
      slot.count += 1;
      slot.ascent += rawAscent;
      slot.cal += rawCal;
    }

    // 动态检测并刷新户外跑步个人最佳纪录（PB）
    if (isRunningSport(w.sportType)) {
      const pbSource = w.source === 'suunto_mcp' ? 'Suunto' : '本机记录';
      const dateStr = w.localDate || '';
      if (distKm > runningPbs.longestDistanceKm.value) {
        runningPbs.longestDistanceKm = {
          value: Number(distKm.toFixed(2)),
          displayText: `${distKm.toFixed(2)} km`,
          achievedDate: dateStr,
          source: pbSource,
        };
      }
      if (rawDur > runningPbs.longestDurationSec.value) {
        runningPbs.longestDurationSec = {
          value: Math.round(rawDur),
          displayText: formatClockHhMmSs(rawDur),
          achievedDate: dateStr,
          source: pbSource,
        };
      }
      if (rawCal > runningPbs.maxCaloriesKcal.value) {
        runningPbs.maxCaloriesKcal = {
          value: Math.round(rawCal),
          displayText: `${Math.round(rawCal).toLocaleString('en-US')} kcal`,
          achievedDate: dateStr,
          source: pbSource,
        };
      }
      if (rawAscent > runningPbs.maxAscentMeters.value) {
        runningPbs.maxAscentMeters = {
          value: Math.round(rawAscent),
          displayText: `${Math.round(rawAscent).toLocaleString('en-US')} m`,
          achievedDate: dateStr,
          source: pbSource,
        };
      }
      const paceSec =
        w.avgPaceSecPerKm && w.avgPaceSecPerKm > 120
          ? w.avgPaceSecPerKm
          : distKm >= 1 && rawDur > 0
          ? Math.round(rawDur / distKm)
          : 0;
      if (
        distKm >= 3 &&
        paceSec >= 130 &&
        (runningPbs.fastestPaceSecPerKm.value === 0 || paceSec < runningPbs.fastestPaceSecPerKm.value)
      ) {
        runningPbs.fastestPaceSecPerKm = {
          value: paceSec,
          displayText: formatPaceDisplay(paceSec),
          achievedDate: dateStr,
          source: pbSource,
        };
      }
      if (distKm >= 5 && paceSec >= 130) {
        const est5k = Math.round(paceSec * 5);
        if (runningPbs.pb5kSec.value === 0 || est5k < runningPbs.pb5kSec.value) {
          runningPbs.pb5kSec = {
            value: est5k,
            displayText: formatClockHhMmSs(est5k),
            achievedDate: dateStr,
            source: pbSource,
          };
        }
      }
      if (distKm >= 10 && paceSec >= 130) {
        const est10k = Math.round(paceSec * 10);
        if (runningPbs.pb10kSec.value === 0 || est10k < runningPbs.pb10kSec.value) {
          runningPbs.pb10kSec = {
            value: est10k,
            displayText: formatClockHhMmSs(est10k),
            achievedDate: dateStr,
            source: pbSource,
          };
        }
      }
      if (distKm >= 21.0975 && paceSec >= 130) {
        const estHalf = Math.round(paceSec * 21.0975);
        if (runningPbs.pbHalfMarathonSec.value === 0 || estHalf < runningPbs.pbHalfMarathonSec.value) {
          runningPbs.pbHalfMarathonSec = {
            value: estHalf,
            displayText: formatClockHhMmSs(estHalf),
            achievedDate: dateStr,
            source: pbSource,
          };
        }
      }
    }
  }

  // 处理每日活动：计入活跃日期与按天去重步数
  const dailyStepsByDate = new Map<string, number>();
  for (const da of dailyActivities) {
    const hasSteps = da.steps !== null && da.steps !== undefined && da.steps > 0;
    const hasEnergy =
      (da.caloriesKcal !== null && da.caloriesKcal !== undefined && da.caloriesKcal > 0) ||
      (da.activeEnergyJoules !== null &&
        da.activeEnergyJoules !== undefined &&
        da.activeEnergyJoules > 0);
    const hasCommute =
      (da.commuteMinutes !== null && da.commuteMinutes !== undefined && da.commuteMinutes > 0) ||
      (da.commuteDistanceKm !== null &&
        da.commuteDistanceKm !== undefined &&
        da.commuteDistanceKm > 0);

    if (da.date && (hasSteps || hasEnergy || hasCommute)) {
      activeDates.add(da.date);
      if (!suuntoBaseline || da.date > suuntoBaseline.asOfDate || da.source !== 'suunto_mcp') {
        postOrNonSuuntoDates.add(da.date);
      } else {
        preSuuntoDates.add(da.date);
      }
    }
    if (da.date && hasSteps && da.steps !== null && da.steps !== undefined) {
      dailyStepsByDate.set(da.date, Math.max(dailyStepsByDate.get(da.date) ?? 0, da.steps));
    }
  }

  const allStepDates = new Set<string>([
    ...dailyStepsByDate.keys(),
    ...workoutStepsByDate.keys(),
  ]);
  let totalSteps = 0;
  for (const d of allStepDates) {
    totalSteps += dailyStepsByDate.get(d) ?? workoutStepsByDate.get(d) ?? 0;
  }

  // 计算 Suunto 水位线对账后的分项值
  const reconciledPreSuunto = suuntoBaseline
    ? (() => {
        const walkKm = Math.max(preSuuntoCat.walking.km, suuntoBaseline.walkingKm);
        const runKm = Math.max(preSuuntoCat.running.km, suuntoBaseline.runningKm);
        const mountKm = Math.max(preSuuntoCat.mountaineering.km, suuntoBaseline.mountaineeringKm);
        const hikeKm = Math.max(preSuuntoCat.hiking.km, suuntoBaseline.hikingKm);
        // 若全量回溯在截止日前识别出隐藏在 Suunto "..." 归并栏里的徒步里程，从 otherSportsKm 等额扣减以保持总里程 1632.43 km 守恒
        const hikeExtractedFromOther = Math.max(0, preSuuntoCat.hiking.km - suuntoBaseline.hikingKm);
        const adjustedOtherBaselineKm = Math.max(0, suuntoBaseline.otherSportsKm - hikeExtractedFromOther);
        const otherKm = Math.max(preSuuntoCat.other_sport.km, adjustedOtherBaselineKm);

        const walkDurSec = Math.max(
          preSuuntoCat.walking.durSec,
          suuntoBaseline.walkingDurationMinutes * 60
        );
        const runDurSec = Math.max(
          preSuuntoCat.running.durSec,
          suuntoBaseline.runningDurationMinutes * 60
        );
        const mountDurSec = Math.max(
          preSuuntoCat.mountaineering.durSec,
          suuntoBaseline.mountaineeringDurationMinutes * 60
        );
        const hikeDurSec = Math.max(
          preSuuntoCat.hiking.durSec,
          suuntoBaseline.hikingDurationMinutes * 60
        );
        const hikeDurFromOther = Math.max(
          0,
          preSuuntoCat.hiking.durSec - suuntoBaseline.hikingDurationMinutes * 60
        );
        const otherDurSec = Math.max(
          preSuuntoCat.other_sport.durSec,
          Math.max(0, suuntoBaseline.otherDurationMinutes * 60 - hikeDurFromOther)
        );

        const syncedPreTotalCount =
          preSuuntoCat.walking.count +
          preSuuntoCat.running.count +
          preSuuntoCat.hiking.count +
          preSuuntoCat.mountaineering.count +
          preSuuntoCat.other_sport.count;
        const totalPreCount = Math.max(syncedPreTotalCount, suuntoBaseline.totalWorkoutCount);
        const totalPreDurSec = Math.max(
          walkDurSec + runDurSec + mountDurSec + hikeDurSec + otherDurSec,
          suuntoBaseline.totalDurationMinutes * 60
        );

        return {
          walking: { km: walkKm, durSec: walkDurSec, count: preSuuntoCat.walking.count },
          running: { km: runKm, durSec: runDurSec, count: preSuuntoCat.running.count },
          hiking: { km: hikeKm, durSec: hikeDurSec, count: preSuuntoCat.hiking.count },
          mountaineering: { km: mountKm, durSec: mountDurSec, count: preSuuntoCat.mountaineering.count },
          otherKm,
          otherDurSec,
          totalPreCount,
          totalPreDurSec,
          activeDays: Math.max(preSuuntoDates.size, suuntoBaseline.activeDaysCount),
        };
      })()
    : {
        walking: {
          km: preSuuntoCat.walking.km,
          durSec: preSuuntoCat.walking.durSec,
          count: preSuuntoCat.walking.count,
        },
        running: {
          km: preSuuntoCat.running.km,
          durSec: preSuuntoCat.running.durSec,
          count: preSuuntoCat.running.count,
        },
        hiking: {
          km: preSuuntoCat.hiking.km,
          durSec: preSuuntoCat.hiking.durSec,
          count: preSuuntoCat.hiking.count,
        },
        mountaineering: {
          km: preSuuntoCat.mountaineering.km,
          durSec: preSuuntoCat.mountaineering.durSec,
          count: preSuuntoCat.mountaineering.count,
        },
        otherKm: preSuuntoCat.other_sport.km,
        otherDurSec: preSuuntoCat.other_sport.durSec,
        totalPreCount:
          preSuuntoCat.walking.count +
          preSuuntoCat.running.count +
          preSuuntoCat.hiking.count +
          preSuuntoCat.mountaineering.count +
          preSuuntoCat.other_sport.count,
        totalPreDurSec:
          preSuuntoCat.walking.durSec +
          preSuuntoCat.running.durSec +
          preSuuntoCat.hiking.durSec +
          preSuuntoCat.mountaineering.durSec +
          preSuuntoCat.other_sport.durSec,
        activeDays: preSuuntoDates.size,
      };

  const keepByCat: Record<CoreCat, number> = {
    walking: keepArchive ? keepArchive.walkingKm : 0,
    running: keepArchive ? keepArchive.runningKm : 0,
    hiking: keepArchive ? keepArchive.hikingKm : 0,
    mountaineering: keepArchive ? keepArchive.mountaineeringKm : 0,
  };

  const roundKm = (km: number) => Number(km.toFixed(2));

  for (const cat of CORE_CATS) {
    const suuntoKm = reconciledPreSuunto[cat].km + postSuuntoCat[cat].km;
    const keepKm = keepByCat[cat];
    const manKm = manualCat[cat].km;

    buckets[cat].suuntoDistanceKm = roundKm(suuntoKm);
    buckets[cat].keepDistanceKm = roundKm(keepKm);
    buckets[cat].manualDistanceKm = roundKm(manKm);
    buckets[cat].distanceKm = roundKm(suuntoKm + keepKm + manKm);
    buckets[cat].workoutCount =
      reconciledPreSuunto[cat].count + postSuuntoCat[cat].count + manualCat[cat].count;
    buckets[cat].durationSec = Math.round(
      reconciledPreSuunto[cat].durSec + postSuuntoCat[cat].durSec + manualCat[cat].durSec
    );
    buckets[cat].ascentMeters = Math.round(
      preSuuntoCat[cat].ascent + postSuuntoCat[cat].ascent + manualCat[cat].ascent
    );
    buckets[cat].caloriesKcal = Math.round(
      preSuuntoCat[cat].cal + postSuuntoCat[cat].cal + manualCat[cat].cal
    );
  }

  const suuntoOtherKm = reconciledPreSuunto.otherKm + postSuuntoCat.other_sport.km;
  const manualOtherKm = manualCat.other_sport.km;
  const otherSportsDistanceKm = roundKm(suuntoOtherKm + manualOtherKm);

  const footTotalDistanceKm = roundKm(
    buckets.walking.distanceKm +
      buckets.running.distanceKm +
      buckets.hiking.distanceKm +
      buckets.mountaineering.distanceKm
  );
  const allSportsDistanceKm = roundKm(footTotalDistanceKm + otherSportsDistanceKm);

  const postSuuntoTotalCount =
    postSuuntoCat.walking.count +
    postSuuntoCat.running.count +
    postSuuntoCat.hiking.count +
    postSuuntoCat.mountaineering.count +
    postSuuntoCat.other_sport.count;
  const manualTotalCount =
    manualCat.walking.count +
    manualCat.running.count +
    manualCat.hiking.count +
    manualCat.mountaineering.count +
    manualCat.other_sport.count;
  const totalWorkoutCount =
    reconciledPreSuunto.totalPreCount + postSuuntoTotalCount + manualTotalCount;

  const postSuuntoDurSec =
    postSuuntoCat.walking.durSec +
    postSuuntoCat.running.durSec +
    postSuuntoCat.hiking.durSec +
    postSuuntoCat.mountaineering.durSec +
    postSuuntoCat.other_sport.durSec;
  const manualDurSec =
    manualCat.walking.durSec +
    manualCat.running.durSec +
    manualCat.hiking.durSec +
    manualCat.mountaineering.durSec +
    manualCat.other_sport.durSec;
  const keepDurationSec = keepArchive ? Math.round(keepArchive.totalDurationMinutes * 60) : 0;
  const suuntoDurationSec = Math.round(reconciledPreSuunto.totalPreDurSec + postSuuntoDurSec);
  const totalDurationSec = suuntoDurationSec + keepDurationSec + Math.round(manualDurSec);

  const totalAscentMeters = Math.round(
    CORE_CATS.reduce((s, c) => s + buckets[c].ascentMeters, 0) +
      preSuuntoCat.other_sport.ascent +
      postSuuntoCat.other_sport.ascent +
      manualCat.other_sport.ascent
  );
  const totalCaloriesKcal = Math.round(
    CORE_CATS.reduce((s, c) => s + buckets[c].caloriesKcal, 0) +
      preSuuntoCat.other_sport.cal +
      postSuuntoCat.other_sport.cal +
      manualCat.other_sport.cal
  );

  const suuntoTotalKm = roundKm(
    CORE_CATS.reduce((s, c) => s + buckets[c].suuntoDistanceKm, 0) + suuntoOtherKm
  );
  const keepTotalKm = roundKm(
    keepByCat.walking + keepByCat.running + keepByCat.hiking + keepByCat.mountaineering
  );
  const manualTotalKm = roundKm(
    CORE_CATS.reduce((s, c) => s + buckets[c].manualDistanceKm, 0) + manualOtherKm
  );
  const postBaselineNewDistanceKm = roundKm(
    postSuuntoCat.walking.km +
      postSuuntoCat.running.km +
      postSuuntoCat.hiking.km +
      postSuuntoCat.mountaineering.km +
      postSuuntoCat.other_sport.km +
      manualTotalKm
  );

  // 活跃运动天数对账：截止日前取 max(本地已拉取日期数, Suunto 历史 232 天)，再加上截止日后或非重叠本机活跃日期
  let extraDatesOutsidePreSuunto = 0;
  for (const d of postOrNonSuuntoDates) {
    if (!suuntoBaseline || d > suuntoBaseline.asOfDate) {
      extraDatesOutsidePreSuunto += 1;
    } else if (!preSuuntoDates.has(d) && suuntoBaseline.activeDaysCount === 0) {
      extraDatesOutsidePreSuunto += 1;
    }
  }
  const reconciledActiveDaysCount = Math.max(
    activeDates.size,
    reconciledPreSuunto.activeDays + extraDatesOutsidePreSuunto
  );

  const dailyDistanceKmMap: Record<string, number> = {};
  for (const [date, meters] of dailyMetersMap.entries()) {
    dailyDistanceKmMap[date] = roundKm(meters / 1000);
  }

  return {
    walking: buckets.walking,
    running: buckets.running,
    hiking: buckets.hiking,
    mountaineering: buckets.mountaineering,
    footTotalDistanceKm,
    allSportsDistanceKm,
    otherSportsDistanceKm,
    totalWorkoutCount,
    totalDurationSec,
    totalAscentMeters,
    totalCaloriesKcal,
    totalSteps: Math.round(totalSteps),
    activeMovementDates: Array.from(activeDates).sort(),
    reconciledActiveDaysCount,
    dailyDistanceKmMap,
    sourceBreakdown: {
      suuntoDistanceKm: suuntoTotalKm,
      suuntoWorkoutCount: reconciledPreSuunto.totalPreCount + postSuuntoTotalCount,
      suuntoDurationSec,
      keepDistanceKm: keepTotalKm,
      keepDurationSec,
      manualDistanceKm: manualTotalKm,
      manualWorkoutCount: manualTotalCount,
      manualDurationSec: Math.round(manualDurSec),
      postBaselineNewDistanceKm,
      postBaselineNewWorkoutCount: postSuuntoTotalCount + manualTotalCount,
    },
    keepExtras: {
      jumpRopeCount: keepArchive ? keepArchive.jumpRopeCount : 0,
      freeTrainingMinutes: keepArchive ? keepArchive.freeTrainingMinutes : 0,
      badmintonMinutes: keepArchive ? keepArchive.badmintonMinutes : 0,
    },
    runningPbs,
  };
}
