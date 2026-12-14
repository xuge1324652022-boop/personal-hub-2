/** 定义并校验健康记录、每日活动、训练轨迹和习惯数据。 */

import { z } from 'zod';
import { IsoDateSchema, UUIDv4Schema } from './common';

export const HealthDataSourceSchema = z.enum(['suunto_mcp', 'manual']);

export const WorkoutSportTypeSchema = z.enum([
  'running',
  'trail_running',
  'treadmill',
  'cycling',
  'swimming',
  'walking',
  'hiking',
  'mountaineering',
  'strength',
  'other',
]);
export type WorkoutSportType = z.infer<typeof WorkoutSportTypeSchema>;

export const GpsTrackPointSchema = z.object({
  lat: z.number().min(-90).max(90).finite(),
  lon: z.number().min(-180).max(180).finite(),
  ele: z.number().finite().nullable().optional(),
  time: z.string().nullable().optional(),
});
export type GpsTrackPoint = z.infer<typeof GpsTrackPointSchema>;

export const WorkoutGpsTrackSchema = z.object({
  fileName: z.string().min(1).max(200),
  format: z.enum(['gpx', 'tcx', 'geojson', 'json']),
  pointCount: z.number().int().min(2),
  distanceMeters: z.number().nonnegative().finite(),
  elevationGainMeters: z.number().nonnegative().finite().nullable().optional(),
  minElevationMeters: z.number().finite().nullable().optional(),
  maxElevationMeters: z.number().finite().nullable().optional(),
  startedAt: z.string().nullable().optional(),
  endedAt: z.string().nullable().optional(),
  points: z.array(GpsTrackPointSchema).min(2),
});
export type WorkoutGpsTrack = z.infer<typeof WorkoutGpsTrackSchema>;

export const WorkoutRecordSchema = z.object({
  id: UUIDv4Schema,
  userId: z.string().min(1),
  source: HealthDataSourceSchema.or(z.literal('strava')).default('manual'),
  externalId: z.string().min(1).nullable().optional(),
  sportType: WorkoutSportTypeSchema.default('running'),
  rawSportName: z.string().max(120).nullable().optional(),
  title: z.string().trim().min(1, '运动标题不能为空').max(160),
  startedAt: z.string().min(1),
  localDate: IsoDateSchema,
  durationSec: z.number().nonnegative('运动时长不能为负数').finite().nullable().optional(),
  elapsedDurationSec: z.number().nonnegative().finite().nullable().optional(),
  movingDurationSec: z.number().nonnegative().finite().nullable().optional(),
  pauseDurationSec: z.number().nonnegative().finite().nullable().optional(),
  avgSpeedKmPerHour: z.number().nonnegative().finite().nullable().optional(),
  speedCalculationBasis: z.enum(['moving_time', 'elapsed_time', 'device']).optional(),
  distanceMeters: z.number().nonnegative('运动距离不能为负数').finite().nullable().optional(),
  avgPaceSecPerKm: z.number().positive().finite().nullable().optional(),
  avgHrBpm: z.number().int().min(20).max(260).nullable().optional(),
  maxHrBpm: z.number().int().min(20).max(260).nullable().optional(),
  minHrBpm: z.number().int().min(20).max(260).nullable().optional(),
  caloriesKcal: z.number().nonnegative().finite().nullable().optional(),
  ascentMeters: z.number().nonnegative().finite().nullable().optional(),
  stepCount: z.number().int().nonnegative().nullable().optional(),
  trainingLoad: z.number().finite().nullable().optional(),
  isCommute: z.boolean().optional(),
  gpsTrack: WorkoutGpsTrackSchema.nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  rawMetrics: z.record(z.string(), z.unknown()).optional(),
  syncedAt: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type WorkoutRecord = z.infer<typeof WorkoutRecordSchema>;

export const SleepRecordSchema = z.object({
  id: UUIDv4Schema,
  userId: z.string().min(1),
  source: HealthDataSourceSchema.default('manual'),
  externalId: z.string().min(1).nullable().optional(),
  date: IsoDateSchema,
  bedtime: z.string().nullable().optional(),
  wakeTime: z.string().nullable().optional(),
  isNap: z.boolean().optional(),
  durationMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  deepSleepMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  remSleepMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  lightSleepMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  awakeMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  sleepScore: z.number().min(0).max(100).finite().nullable().optional(),
  avgHrBpm: z.number().min(20).max(240).finite().nullable().optional(),
  minHrBpm: z.number().min(20).max(240).finite().nullable().optional(),
  hrvMs: z.number().nonnegative().max(400).finite().nullable().optional(),
  recoveryScore: z.number().min(0).max(100).finite().nullable().optional(),
  quality: z.number().int().min(1).max(5).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  rawMetrics: z.record(z.string(), z.unknown()).optional(),
  syncedAt: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type SleepRecord = z.infer<typeof SleepRecordSchema>;

export const AllDayHrSampleSchema = z.object({
  timeLabel: z.string().trim().min(1).max(32),
  bpm: z.number().int().min(20).max(260),
});
export type AllDayHrSample = z.infer<typeof AllDayHrSampleSchema>;

export const RecoveryRecordSchema = z.object({
  id: UUIDv4Schema,
  userId: z.string().min(1),
  source: HealthDataSourceSchema.default('suunto_mcp'),
  externalId: z.string().min(1).nullable().optional(),
  date: IsoDateSchema,
  recoveryScore: z.number().min(0).max(100).finite().nullable().optional(),
  resourcesPercent: z.number().min(0).max(100).finite().nullable().optional(),
  restingHrBpm: z.number().min(20).max(220).finite().nullable().optional(),
  allDayHrMinBpm: z.number().int().min(20).max(260).nullable().optional(),
  allDayHrMaxBpm: z.number().int().min(20).max(260).nullable().optional(),
  allDayHrAvgBpm: z.number().int().min(20).max(260).nullable().optional(),
  daytimeMinHrBpm: z.number().int().min(20).max(260).nullable().optional(),
  allDayHrSamples: z.array(AllDayHrSampleSchema).optional(),
  hrvMs: z.number().nonnegative().max(400).finite().nullable().optional(),
  hrvBaselineMs: z.number().nonnegative().max(400).finite().nullable().optional(),
  steps: z.number().int().nonnegative().nullable().optional(),
  atl: z.number().finite().nullable().optional(),
  ctl: z.number().finite().nullable().optional(),
  tsb: z.number().finite().nullable().optional(),
  readinessLabel: z.string().max(120).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  rawMetrics: z.record(z.string(), z.unknown()).optional(),
  syncedAt: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type RecoveryRecord = z.infer<typeof RecoveryRecordSchema>;

export const DailyActivityRecordSchema = z.object({
  id: UUIDv4Schema,
  userId: z.string().min(1),
  source: HealthDataSourceSchema.default('suunto_mcp'),
  externalId: z.string().min(1).nullable().optional(),
  date: IsoDateSchema,
  steps: z.number().int().nonnegative().nullable().optional(),
  caloriesKcal: z.number().nonnegative().finite().nullable().optional(),
  activeEnergyJoules: z.number().nonnegative().finite().nullable().optional(),
  stepsGoal: z.number().int().nonnegative().nullable().optional(),
  caloriesGoalKcal: z.number().nonnegative().finite().nullable().optional(),
  commuteMinutes: z.number().nonnegative().max(1440).finite().nullable().optional(),
  commuteDistanceKm: z.number().nonnegative().max(1000).finite().nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  rawMetrics: z.record(z.string(), z.unknown()).optional(),
  syncedAt: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  /** 云端乐观锁版本：每次成功写入由云端回执 +1，用于拒绝旧缓存覆盖新编辑 */
  version: z.number().int().nonnegative().optional(),
  /** 最后写入设备标识，仅用于排查冲突，不作为身份 */
  deviceId: z.string().max(120).optional(),
});
export type DailyActivityRecord = z.infer<typeof DailyActivityRecordSchema>;

export const HealthGoalsSchema = z.object({
  sleepTargetMinutes: z.number().int().min(60).max(960).nullable().optional(),
  dailyStepsGoal: z.number().int().min(0).max(200000).nullable().optional(),
  dailyCaloriesGoalKcal: z.number().nonnegative().max(20000).finite().nullable().optional(),
  weeklyWorkoutMinutesGoal: z.number().int().min(0).max(10080).nullable().optional(),
});
export type HealthGoals = z.infer<typeof HealthGoalsSchema>;

export const WeightRecordSchema = z.object({
  id: UUIDv4Schema,
  userId: z.string().min(1),
  measuredAt: z.string().min(1),
  localDate: IsoDateSchema,
  weightKg: z
    .number()
    .min(20, '体重数值需在 20 至 300 kg 之间')
    .max(300, '体重数值需在 20 至 300 kg 之间')
    .finite(),
  bodyFatPercent: z.number().min(1).max(80).finite().nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type WeightRecord = z.infer<typeof WeightRecordSchema>;

export const HabitCategorySchema = z.enum([
  'sleep',
  'exercise',
  'nutrition',
  'mindfulness',
  'study',
  'custom',
]);
export type HabitCategory = z.infer<typeof HabitCategorySchema>;

export const HabitDefinitionSchema = z.object({
  id: UUIDv4Schema,
  userId: z.string().min(1),
  name: z.string().trim().min(1, '习惯名称不能为空').max(60, '习惯名称最多 60 个字'),
  category: HabitCategorySchema.default('custom'),
  targetPerWeek: z.number().int().min(1).max(7).default(7),
  unitLabel: z.string().max(20).nullable().optional(),
  archived: z.boolean().default(false),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type HabitDefinition = z.infer<typeof HabitDefinitionSchema>;

export const HabitLogSchema = z.object({
  id: UUIDv4Schema,
  userId: z.string().min(1),
  habitId: UUIDv4Schema,
  logDate: IsoDateSchema,
  completed: z.boolean().default(true),
  value: z.number().nonnegative().finite().nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type HabitLog = z.infer<typeof HabitLogSchema>;
