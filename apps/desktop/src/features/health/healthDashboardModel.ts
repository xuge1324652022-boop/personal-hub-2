/** 把健康汇总结果映射为看板卡片需要的数据模型。 */


import type { DailyActivityRecord, RecoveryRecord, SleepRecord, WorkoutRecord } from '@personal-hub/contracts';
import { clockMinute, finiteMetric, readFitnessMetrics, readHeartMetrics, readHrvRange, readSleepTimeline, readTimedHeartSamples, readTrainingForecast } from './healthMetricDetails';
import { addDaysIso, buildDateRangeList } from './healthAnalytics';

type DatedRecord = SleepRecord | RecoveryRecord | DailyActivityRecord;
type HealthSource = SleepRecord['source'];
export type Measurement = { value: number; source: HealthSource; date: string };
export type TrendPoint = { date: string; value: number | null; source?: HealthSource; forecast?: boolean; detail?: string };

function deviceFirst<T extends DatedRecord>(records: T[]) {
  return [...records].sort((a, b) => Number(b.source === 'suunto_mcp') - Number(a.source === 'suunto_mcp') ||
    (b.updatedAt ?? b.syncedAt ?? b.createdAt ?? '').localeCompare(a.updatedAt ?? a.syncedAt ?? a.createdAt ?? ''));
}

function dated<T extends DatedRecord>(records: T[]) {
  const days = new Map<string, T[]>();
  for (const record of deviceFirst(records)) {
    const group = days.get(record.date);
    if (group) group.push(record);
    else days.set(record.date, [record]);
  }
  return days;
}

function read<T extends DatedRecord>(records: T[], readValue: (record: T) => number | null | undefined, allowNegative = false): Measurement | null {
  for (const record of records) {
    const value = readValue(record);
    if (typeof value === 'number' && Number.isFinite(value) && (allowNegative || value >= 0)) {
      return { value, source: record.source, date: record.date };
    }
  }
  return null;
}

export type HealthDashboardInput = {
  today: string;
  sleep: SleepRecord[];
  recovery: RecoveryRecord[];
  activity: DailyActivityRecord[];
  workouts: WorkoutRecord[];
};

export function buildHealthDashboard({ today, sleep, recovery, activity, workouts }: HealthDashboardInput) {
  const sleepDays = dated(sleep.filter(item => !item.isNap));
  const recoveryDays = dated(recovery);
  const activityDays = dated(activity);
  const nights = [...sleepDays.keys()].filter(date => date <= today).sort().reverse();
  const nightAt = (date: string) => {
    const all = sleepDays.get(date) ?? [];
    return all.find(item => item.durationMinutes != null) ?? all[0] ?? null;
  };
  const latestNight = nights.map(nightAt).find(night => night?.durationMinutes != null) ??
    (nights[0] ? nightAt(nights[0]) : null);
  const nightHrvAt = (date: string) => read(sleepDays.get(date) ?? [], item => item.hrvMs);
  const hrvAt = (date: string) => nightHrvAt(date) ?? read(recoveryDays.get(date) ?? [], item => item.hrvMs);
  const stepsAt = (date: string) => read(activityDays.get(date) ?? [], item => item.steps);
  // Only use the explicit active-energy field, or calories already normalized as daily activity by the adapter.
  const energyAt = (date: string) => read(activityDays.get(date) ?? [], item =>
    item.activeEnergyJoules != null ? item.activeEnergyJoules / 4184 : item.caloriesKcal);
  const reportDates = [...new Set([...sleepDays.keys(), ...recoveryDays.keys()])].filter(date => date <= today).sort().reverse();
  const latestNightHrv = nights.map(nightHrvAt).find(value => value !== null) ?? null;
  const latestHrv = reportDates.map(hrvAt).find(value => value !== null) ?? null;
  const datedRecovery = [...recoveryDays.keys()].filter(date => date <= today).sort().reverse();
  const baseline = latestHrv ? datedRecovery.filter(date => date <= latestHrv.date)
    .map(date => read(recoveryDays.get(date) ?? [], item => item.hrvBaselineMs))
    .find(value => value !== null) ?? null : null;
  const hrvRanges = new Map(reportDates.flatMap(date => {
    const candidates = [...(recoveryDays.get(date) ?? []), ...(sleepDays.get(date) ?? [])];
    const range = candidates.filter(record => record.source === 'suunto_mcp')
      .map(record => readHrvRange(record.rawMetrics)).find(value => value !== null);
    return range ? [[date, range] as const] : [];
  }));
  const heartDays = dated(recovery.map(record => {
    const raw = readHeartMetrics(record.rawMetrics, record.date);
    return {
      ...record,
      allDayHrMinBpm: record.allDayHrMinBpm ?? raw.allDayHrMinBpm,
      allDayHrMaxBpm: record.allDayHrMaxBpm ?? raw.allDayHrMaxBpm,
      allDayHrAvgBpm: record.allDayHrAvgBpm ?? raw.allDayHrAvgBpm,
      daytimeMinHrBpm: record.daytimeMinHrBpm ?? raw.daytimeMinHrBpm,
      allDayHrSamples: record.allDayHrSamples?.length ? record.allDayHrSamples : raw.allDayHrSamples,
    };
  }));
  const heartAt = (date: string) => {
    const records = heartDays.get(date) ?? [];
    const sampleRecord = records.find(record => record.allDayHrSamples?.some(sample => clockMinute(sample.timeLabel) !== null));
    const samplesByTime = new Map((sampleRecord?.allDayHrSamples ?? []).flatMap(sample => {
      const minute = clockMinute(sample.timeLabel);
      const bpm = finiteMetric(sample.bpm, 20, 260);
      return minute === null || bpm === null ? [] : [[minute, { ...sample, minute, bpm }] as const];
    }));
    const samples = [...samplesByTime.values()].sort((a, b) => a.minute - b.minute);
    return {
      min: read(records, record => record.allDayHrMinBpm),
      max: read(records, record => record.allDayHrMaxBpm),
      average: read(records, record => record.allDayHrAvgBpm),
      daytimeMin: read(records, record => record.daytimeMinHrBpm),
      resting: read(records, record => record.restingHrBpm),
      nightMin: read(sleepDays.get(date) ?? [], record => record.minHrBpm),
      samples,
      sampleSource: sampleRecord?.source,
    };
  };
  const recordedRecovery = deviceFirst(recovery.filter(item => item.date <= today && item.source === 'suunto_mcp'))
    .sort((a, b) => b.date.localeCompare(a.date)).find(item =>
      item.recoveryScore != null || item.resourcesPercent != null || Boolean(item.readinessLabel?.trim())) ?? null;
  const sortedWorkouts = workouts.filter(item => item.localDate <= today)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const weekday = (new Date(today + 'T12:00:00Z').getUTCDay() + 6) % 7;
  const weekStart = addDaysIso(today, -weekday);
  const weekWorkouts = sortedWorkouts.filter(item => item.localDate >= weekStart);
  const series = (days: number, sample: (date: string) => Measurement | null): TrendPoint[] =>
    buildDateRangeList(today, days).map(date => {
      const measured = sample(date);
      return { date, value: measured?.value ?? null, source: measured?.source };
    });
  const weekHrv = series(7, hrvAt).flatMap(point => point.value === null ? [] : [point.value]);
  const getDay = (date: string) => ({
    steps: stepsAt(date), energy: energyAt(date), sleep: nightAt(date),
    workouts: sortedWorkouts.filter(item => item.localDate === date),
    activities: activityDays.get(date) ?? [],
  });
  const fitnessDates = [...new Set([...recoveryDays.keys(), ...sortedWorkouts.map(record => record.localDate)])]
    .filter(date => date <= today).sort().reverse();
  const workoutsByDate = new Map<string, WorkoutRecord[]>();
  for (const workout of sortedWorkouts) {
    const day = workoutsByDate.get(workout.localDate) ?? [];
    day.push(workout);
    workoutsByDate.set(workout.localDate, day);
  }
  const deviceFitnessAt = (date: string, key: 'vo2Max' | 'fitnessAge') => {
    const records = [
      ...(recoveryDays.get(date) ?? []), ...(workoutsByDate.get(date) ?? []).flatMap(record => record.source === 'suunto_mcp' ? [{ ...record, date, source: record.source }] : []),
    ];
    return read(records.filter(record => record.source === 'suunto_mcp'), record => readFitnessMetrics(record.rawMetrics)[key]);
  };
  const loadAt = (date: string, key: 'ctl' | 'atl' | 'tsb') => read(recoveryDays.get(date) ?? [], record => record[key], key === 'tsb');
  const latestValue = <T,>(dates: string[], fn: (date: string) => T | null) =>
    dates.map(fn).find(value => value !== null) ?? null;
  const recordedAscent = weekWorkouts.flatMap(workout => workout.ascentMeters == null ? [] : [workout.ascentMeters]);
  const activeDates = new Set([...activityDays.keys(), ...sleepDays.keys(), ...sortedWorkouts.map(item => item.localDate)]);
  const forecastLimit = addDaysIso(today, 14);
  const futureLoad = datedRecovery.flatMap(date => (recoveryDays.get(date) ?? [])
    .filter(record => record.source === 'suunto_mcp')
    .map(record => readTrainingForecast(record.rawMetrics).filter(point =>
      point.date > today && point.date <= forecastLimit)))
    .find(points => points.length > 0) ?? [];
  const predictions = new Map(futureLoad.map(point => [point.date, point]));
  const projectionEnd = futureLoad.length
    ? futureLoad.reduce((end, point) => point.date > end ? point.date : end, today)
    : today;
  const projectionDays = (Date.parse(projectionEnd) - Date.parse(today)) / 86400000;
  const loadWithForecast = (days: number, key: 'ctl' | 'atl' | 'tsb'): TrendPoint[] => [
    ...series(days, date => loadAt(date, key)),
    ...Array.from({ length: projectionDays }, (_, index): TrendPoint => {
      const date = addDaysIso(today, index + 1);
      return { date, value: predictions.get(date)?.[key] ?? null, source: 'suunto_mcp', forecast: true };
    }),
  ];
  const weeklyWorkoutSeries = (metric: 'durationSec' | 'ascentMeters' | 'distanceMeters' | 'trainingLoad'): TrendPoint[] =>
    Array.from({ length: 6 }, (_, index) => {
      const date = addDaysIso(weekStart, (index - 5) * 7);
      const end = addDaysIso(date, 7);
      const recorded = sortedWorkouts.filter(item => item.localDate >= date && item.localDate < end)
        .flatMap(item => {
          if (metric === 'trainingLoad' && item.source !== 'suunto_mcp') return [];
          const value = item[metric];
          return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? [value] : [];
        });
      return {
        date, value: recorded.length ? recorded.reduce((sum, value) => sum + value, 0) : null,
        detail: recorded.length ? recorded.length + ' 条运动记录' : undefined,
      };
    });
  const sleepHeart = (night: SleepRecord | null) => {
    const start = Date.parse(night?.bedtime ?? '');
    const end = Date.parse(night?.wakeTime ?? '');
    if (!night || night.source !== 'suunto_mcp' || !(end > start)) return [];
    const inputs = [-1, 0, 1].flatMap(offset => recoveryDays.get(addDaysIso(night.date, offset)) ?? [])
      .filter(record => record.source === 'suunto_mcp')
      .flatMap(record => readTimedHeartSamples(record.rawMetrics, 'day'));
    const byTime = new Map([...inputs, ...readTimedHeartSamples(night.rawMetrics, 'sleep')]
      .filter(point => point.time >= start && point.time <= end).map(point => [point.time, point]));
    return [...byTime.values()].sort((a, b) => a.time - b.time);
  };
  return {
    today, latestNight, todayNight: nightAt(today), latestHrv, latestNightHrv, baseline, recordedRecovery,
    weekHrvAverage: weekHrv.length ? weekHrv.reduce((sum, value) => sum + value, 0) / weekHrv.length : null,
    weekHrvCount: weekHrv.length, weekStart, weekWorkouts, latestWorkout: sortedWorkouts[0] ?? null,
    getDay, activeDates, heartAt, nightAt, hrvRanges,
    fitness: {
      vo2Max: latestValue(fitnessDates, date => deviceFitnessAt(date, 'vo2Max')),
      fitnessAge: latestValue(fitnessDates, date => deviceFitnessAt(date, 'fitnessAge')),
      ctl: latestValue(datedRecovery, date => loadAt(date, 'ctl')),
      atl: latestValue(datedRecovery, date => loadAt(date, 'atl')),
      tsb: latestValue(datedRecovery, date => loadAt(date, 'tsb')),
    },
    weeklyAscent: recordedAscent.length ? recordedAscent.reduce((total, meters) => total + meters, 0) : null,
    sleepTimeline: (night: SleepRecord | null) => readSleepTimeline(night?.rawMetrics, night?.bedtime, night?.wakeTime),
    sleepHeart, weeklyWorkoutSeries, loadWithForecast,
    heartSeries: (days: number) => series(days, date => heartAt(date).daytimeMin),
    sleepMetricSeries: (days: number, key: 'avgHrBpm' | 'minHrBpm' | 'sleepScore') =>
      series(days, date => read(sleepDays.get(date) ?? [], record => record[key])),
    loadSeries: (days: number, key: 'ctl' | 'atl' | 'tsb') => series(days, date => loadAt(date, key)),
    vo2Series: (days: number) => series(days, date => deviceFitnessAt(date, 'vo2Max')),
    sleepSeries: (days: number) => series(days, date => read(nightAt(date) ? [nightAt(date)!] : [], item => item.durationMinutes)),
    hrvSeries: (days: number) => series(days, hrvAt),
    activitySeries: (metric: 'steps' | 'energy', days = 7) => series(days, metric === 'steps' ? stepsAt : energyAt),
  };
}

export type HealthDashboardData = ReturnType<typeof buildHealthDashboard>;

export function sleepStageValues(night: SleepRecord | null) {
  return [
    { label: '深睡', minutes: night?.deepSleepMinutes ?? null, color: 'var(--health-deep)' },
    { label: '快速眼动', minutes: night?.remSleepMinutes ?? null, color: 'var(--health-rem)' },
    { label: '浅睡', minutes: night?.lightSleepMinutes ?? null, color: 'var(--health-light)' },
    { label: '清醒', minutes: night?.awakeMinutes ?? null, color: 'var(--health-awake)' },
  ];
}

export function calendarMonthDays(month: string) {
  const first = month + '-01';
  const start = new Date(first + 'T12:00:00Z');
  const weekday = (start.getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  return Array.from({ length: Math.ceil((weekday + length) / 7) * 7 }, (_, index) => {
    const date = addDaysIso(first, index - weekday);
    return { date, inMonth: date.startsWith(month + '-') };
  });
}

