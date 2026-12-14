/** 为单项健康指标构建详细趋势、数值及说明。 */


import type { AllDayHrSample } from '@personal-hub/contracts';

export function asMetricObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function layers(raw?: Record<string, unknown>) {
  return [raw, asMetricObject(raw?.entryData), asMetricObject(raw?.entry_data), asMetricObject(raw?.detail)];
}

function metricValue(raw: Record<string, unknown> | undefined, keys: string[]) {
  for (const layer of layers(raw)) {
    if (!layer) continue;
    for (const key of keys) {
      const value = layer[key];
      if (value !== undefined && value !== null) return value;
    }
  }
  return undefined;
}

export function finiteMetric(value: unknown, min: number, max: number): number | null {
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())
    ? Number(value) : NaN;
  return Number.isFinite(number) && number >= min && number <= max ? number : null;
}

export function readFitnessMetrics(raw?: Record<string, unknown>) {
  return {
    vo2Max: finiteMetric(metricValue(raw, ['vo2Max', 'VO2Max', 'vo2max', 'vo2_max']), 1, 150),
    fitnessAge: finiteMetric(metricValue(raw, ['fitnessAge', 'FitnessAge', 'fitness_age']), 1, 150),
  };
}

export function readHrvRange(raw?: Record<string, unknown>) {
  const range = asMetricObject(metricValue(raw, ['hrvNormalRange', 'hrv_normal_range', 'HRVNormalRange']));
  const low = finiteMetric(range?.lower ?? range?.min ?? metricValue(raw, ['hrvNormalRangeLow', 'hrv_normal_range_low']), 1, 400);
  const high = finiteMetric(range?.upper ?? range?.max ?? metricValue(raw, ['hrvNormalRangeHigh', 'hrv_normal_range_high']), 1, 400);
  return low !== null && high !== null && low < high ? { low, high } : null;
}

export function clockMinute(label: string) {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(label);
  if (!match) return null;
  const [, hour, minute, second = '0'] = match;
  return +hour < 24 && +minute < 60 && +second < 60 ? +hour * 60 + +minute + +second / 60 : null;
}

const heartSampleKeys = ['allDayHrSamples', 'all_day_hr_samples', 'allDayHeartRateSamples'];

export function readTimedHeartSamples(raw: Record<string, unknown> | undefined, scope: 'sleep' | 'day') {
  const day = asMetricObject(metricValue(raw, ['allDayHeartRate', 'all_day_heart_rate']));
  const entries = scope === 'sleep'
    ? metricValue(raw, ['sleepHeartRateSamples', 'sleep_heart_rate_samples', 'sleepHrSamples'])
    : metricValue(raw, heartSampleKeys) ?? day?.samples;
  if (!Array.isArray(entries)) return [];
  return entries.flatMap(entry => {
    const sample = asMetricObject(entry);
    const rawTime = sample?.timestamp ?? sample?.time ?? sample?.timeLabel;
    const time = typeof rawTime === 'string' && /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(rawTime) ? Date.parse(rawTime) : NaN;
    const bpm = finiteMetric(sample?.bpm ?? sample?.heartRateBpm ?? sample?.heartRate, 20, 260);
    return Number.isFinite(time) && bpm !== null ? [{ time, bpm }] : [];
  });
}

export function readTrainingForecast(raw?: Record<string, unknown>) {
  const forecast = metricValue(raw, ['trainingLoadForecast', 'training_load_forecast']);
  if (!Array.isArray(forecast)) return [];
  return forecast.flatMap(entry => {
    const item = asMetricObject(entry);
    const date = item?.date;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
    const parsed = new Date(date);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return [];
    const ctl = finiteMetric(item?.ctl, 0, Number.MAX_SAFE_INTEGER);
    const atl = finiteMetric(item?.atl, 0, Number.MAX_SAFE_INTEGER);
    const tsb = finiteMetric(item?.tsb, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
    return ctl === null && atl === null && tsb === null ? [] : [{ date, ctl, atl, tsb }];
  });
}

export function readHeartMetrics(raw?: Record<string, unknown>, date?: string) {
  const fields = asMetricObject(metricValue(raw, ['allDayHeartRate', 'all_day_heart_rate']));
  const rawSamples = metricValue(raw, heartSampleKeys) ?? fields?.samples;
  const byTime = new Map<string, AllDayHrSample>();
  if (Array.isArray(rawSamples)) {
    for (const entry of rawSamples) {
      const sample = asMetricObject(entry);
      const time = sample?.timeLabel ?? sample?.time ?? sample?.timestamp;
      const bpm = finiteMetric(sample?.bpm ?? sample?.heartRateBpm ?? sample?.heartRate, 20, 260);
      if (typeof time !== 'string' || bpm === null || !Number.isInteger(bpm)) continue;
      const timestamp = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:[+-]\d{2}:\d{2})$/.exec(time);
      const label = timestamp && timestamp[1] === date ? timestamp[2] : time;
      if (clockMinute(label) !== null) byTime.set(label, { timeLabel: label, bpm });
    }
  }
  return {
    allDayHrMinBpm: finiteMetric(metricValue(raw, ['allDayHrMinBpm', 'all_day_hr_min_bpm']) ?? fields?.minBpm, 20, 260),
    allDayHrAvgBpm: finiteMetric(metricValue(raw, ['allDayHrAvgBpm', 'all_day_hr_avg_bpm']) ?? fields?.avgBpm, 20, 260),
    allDayHrMaxBpm: finiteMetric(metricValue(raw, ['allDayHrMaxBpm', 'all_day_hr_max_bpm']) ?? fields?.maxBpm, 20, 260),
    daytimeMinHrBpm: finiteMetric(metricValue(raw, ['daytimeMinHrBpm', 'daytime_min_hr_bpm', 'lowestDaytimeHeartRate']), 20, 260),
    allDayHrSamples: [...byTime.values()],
  };
}

const stageMap = { awake: 'awake', wake: 'awake', rem: 'rem', light: 'light', deep: 'deep' } as const;
type Stage = typeof stageMap[keyof typeof stageMap];

export function readSleepTimeline(raw: Record<string, unknown> | undefined, bedtime?: string | null, wakeTime?: string | null) {
  const intervals = metricValue(raw, ['sleepStageIntervals', 'sleep_stage_intervals', 'sleepStages', 'sleep_stages']);
  if (!Array.isArray(intervals)) return [];
  const points: { stage: Stage; from: number; to: number }[] = [];
  const sessionStart = Date.parse(bedtime ?? '');
  const sessionEnd = Date.parse(wakeTime ?? '');
  const parseTime = (value: unknown) => typeof value === 'string' && /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    ? Date.parse(value) : NaN;
  for (const interval of intervals) {
    const entry = asMetricObject(interval);
    const key = typeof entry?.stage === 'string' ? entry.stage.toLowerCase() : '';
    const stage = Object.prototype.hasOwnProperty.call(stageMap, key) ? stageMap[key as keyof typeof stageMap] : undefined;
    const from = parseTime(entry?.startTime ?? entry?.start);
    const to = parseTime(entry?.endTime ?? entry?.end);
    if (stage && Number.isFinite(from) && Number.isFinite(to) && from < to
      && (!Number.isFinite(sessionStart) || from >= sessionStart)
      && (!Number.isFinite(sessionEnd) || to <= sessionEnd)) points.push({ stage, from, to });
  }
  // Overlapping intervals don't define a reliable sequence.
  points.sort((a, b) => a.from - b.from);
  return points.some((point, index) => index > 0 && points[index - 1].to > point.from) ? [] : points;
}

export function readHrvBaseline(raw?: Record<string, unknown>) {
  return finiteMetric(metricValue(raw, ['hrvBaselineMs', 'hrv_baseline_ms', 'HRVBaselineMs']), 1, 400);
}

