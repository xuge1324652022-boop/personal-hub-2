/** 从健康记录及习惯定义推导每日打卡的展示数据。 */

import { IsoDateSchema, type WorkoutRecord } from '@personal-hub/contracts';
import { z } from 'zod';

export const DAILY_WATER_ML = 2500;
export const DAILY_WALK_METERS = 1000;
export const DAILY_RUN_METERS = 2000;

const waterEntrySchema = z.object({
  id: z.guid(),
  date: IsoDateSchema,
  recordedAt: z.string().datetime(),
  milliliters: z.number().int().positive().safe(),
});

export type WaterEntry = z.infer<typeof waterEntrySchema>;

function waterEntryKey(userId: string | null): string {
  return `personal-hub:health-water-v1:${userId ?? 'guest'}`;
}

export function readWaterEntries(storage: Pick<Storage, 'getItem'>, userId: string | null): WaterEntry[] {
  const stored = storage.getItem(waterEntryKey(userId));
  if (!stored) return [];
  const records: unknown = JSON.parse(stored);
  const parsed = z.array(waterEntrySchema).safeParse(records);
  if (!parsed.success) throw new Error('饮水记录无法读取');
  return parsed.data;
}

export function writeWaterEntries(storage: Pick<Storage, 'setItem'>, userId: string | null, entries: WaterEntry[]): void {
  storage.setItem(waterEntryKey(userId), JSON.stringify(entries));
}

export function waterTotalForDate(entries: readonly WaterEntry[], date: string): number {
  return entries.reduce((total, entry) => entry.date === date ? total + entry.milliliters : total, 0);
}

const runningSports = new Set<WorkoutRecord['sportType']>(['running', 'trail_running', 'treadmill']);

export function summarizeSuuntoDistances(workouts: readonly WorkoutRecord[]) {
  let walking = 0;
  let running = 0;
  const counted = new Set<string>();
  for (const workout of workouts) {
    const meters = workout.distanceMeters;
    if (workout.source !== 'suunto_mcp' || meters == null || !Number.isFinite(meters) || meters <= 0) continue;
    const key = workout.externalId ? `suunto:${workout.externalId}` : `id:${workout.id}`;
    if (counted.has(key)) continue;
    if (workout.sportType === 'walking') {
      walking += meters;
    } else if (runningSports.has(workout.sportType)) {
      running += meters;
    } else {
      continue;
    }
    counted.add(key);
  }
  return { walking, running };
}
