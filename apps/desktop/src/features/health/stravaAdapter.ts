import { WorkoutRecordSchema, type WorkoutRecord } from '@personal-hub/contracts';
import { createUuidV4 } from '@/shared/uuid';

const sports: Record<string, WorkoutRecord['sportType']> = {
  Run: 'running', VirtualRun: 'running', TrailRun: 'trail_running', Walk: 'walking',
  Hike: 'hiking', Ride: 'cycling', VirtualRide: 'cycling', MountainBikeRide: 'cycling',
  GravelRide: 'cycling', EBikeRide: 'cycling', Swim: 'swimming', WeightTraining: 'strength',
};
function hr(n: unknown) {
  return typeof n === 'number' && n >= 20 && n <= 260 ? Math.round(n) : null;
}
export function parseStrava(userId: string, a: Record<string, unknown>) {
  if (!Number.isSafeInteger(a.id) || typeof a.start_date !== 'string' ||
    !Number.isFinite(Date.parse(a.start_date))) throw new Error('Strava 记录格式异常');
  const sport = String(a.sport_type);
  const moving = Number(a.moving_time);
  const elapsed = Number(a.elapsed_time);
  const distance = Number(a.distance);
  return WorkoutRecordSchema.parse({
    id: createUuidV4(), userId, source: 'strava', externalId: String(a.id),
    sportType: sports[sport] ?? 'other', rawSportName: sport,
    title: (String(a.name ?? '').trim() || sport).slice(0,160),
    startedAt: new Date(a.start_date).toISOString(),
    localDate: String(a.start_date_local ?? a.start_date).slice(0,10),
    movingDurationSec: moving, elapsedDurationSec: elapsed, durationSec: moving || elapsed,
    pauseDurationSec: Math.max(0,elapsed-moving), distanceMeters: distance,
    avgPaceSecPerKm: distance && moving ? moving*1000/distance : null,
    avgSpeedKmPerHour: moving ? distance*3.6/moving : null, speedCalculationBasis: 'moving_time',
    ascentMeters: a.total_elevation_gain, avgHrBpm: hr(a.average_heartrate),
    maxHrBpm: hr(a.max_heartrate), syncedAt: new Date().toISOString(),
  });
}
