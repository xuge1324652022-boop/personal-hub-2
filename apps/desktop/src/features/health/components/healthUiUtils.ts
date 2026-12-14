/** 统一健康组件使用的指标文案和显示格式。 */

import type { WorkoutRecord, WorkoutSportType } from '@personal-hub/contracts';

/**
 * 统一空状态文案（设计文档 §6）。
 * 健康数据不允许"为了视觉完整而造数据"：缺失、未同步与真实 0 必须可区分。
 */
export const HEALTH_EMPTY_TEXT = {
  /** 设备尚未同步任何数据 */
  waitingForSync: '等待设备同步',
  /** 当前统计周期内没有记录 */
  noRecordInPeriod: '本周期暂无记录',
  /** 数据源本身不提供该指标 */
  metricNotSupported: '当前设备暂不提供此指标',
  /** 历史样本不足以计算均值/基线 */
  insufficientHistory: '历史数据不足，暂无法计算趋势',
  /** 同步失败时的引导文案 */
  syncFailed: '同步失败 · 请检查设备连接后重试',
} as const;

export const SPORT_LABELS: Record<WorkoutSportType, string> = {
  running: '户外跑步',
  trail_running: '越野跑',
  treadmill: '跑步机',
  walking: '步行',
  hiking: '徒步',
  mountaineering: '登山',
  cycling: '骑行',
  swimming: '游泳',
  strength: '力量训练',
  other: '其他运动',
};

export function getWorkoutDisplayTitle(workout: WorkoutRecord): string {
  const { source, rawSportName, sportType, localDate, title } = workout;
  if (
    source !== 'suunto_mcp' ||
    !rawSportName ||
    title !== `${rawSportName} · ${localDate}`
  ) {
    return title;
  }

  if (sportType !== 'other') {
    const label = sportType === 'walking' ? '步行' : SPORT_LABELS[sportType];
    return `${label} · ${localDate}`;
  }

  if (rawSportName.trim().toLowerCase() === 'badminton') {
    return `羽毛球 · ${localDate}`;
  }

  return title;
}

export function parseNullableIntInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return Number.NaN;
  return Math.round(num);
}

export function parseNullableFloatInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return Number.NaN;
  return num;
}

export function formatSignedMinutesDelta(deltaMinutes: number | null): string {
  if (deltaMinutes === null || !Number.isFinite(deltaMinutes)) return '--';
  const sign = deltaMinutes >= 0 ? '+' : '-';
  const absMin = Math.abs(Math.round(deltaMinutes));
  const h = Math.floor(absMin / 60);
  const m = absMin % 60;
  return h > 0 ? `${sign}${h}h ${m}m` : `${sign}${m}m`;
}

export function getHealthRecordSourceBadge(record: {
  source?: 'suunto_mcp' | 'manual' | 'strava';
  rawMetrics?: Record<string, unknown>;
}): { text: string; className: string } {
  if (record.source === 'strava') return { text: 'Strava', className: 'bg-orange-500/10 text-orange-600 border-orange-500/30' };
  if (record.source === 'suunto_mcp') {
    if (record.rawMetrics?.__manuallyEdited) {
      return {
        text: 'Suunto MCP · 已修订',
        className: 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/30',
      };
    }
    return {
      text: 'Suunto MCP',
      className: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
    };
  }
  return {
    text: '手动记录',
    className: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30',
  };
}

export interface WorkoutDurationAnalysis {
  movingDurationSec: number | null;
  elapsedDurationSec: number | null;
  pauseDurationSec: number | null;
  displayDurationSec: number | null;
  hasLongPause: boolean;
  speedKmPerHour: number | null;
  speedBasisText: string;
}

/**
 * 深入拆解与分析运动耗时（区分总历时、实际运动时间与暂停时间）
 * 无论新同步还是历史记录，均能准确还原与解释是否存在长时间暂停
 */
export function getWorkoutDurationAnalysis(workout: WorkoutRecord): WorkoutDurationAnalysis {
  const raw = workout.rawMetrics || {};
  let moving = workout.movingDurationSec ?? null;
  let elapsed = workout.elapsedDurationSec ?? null;
  let pause = workout.pauseDurationSec ?? null;

  // 尝试从 rawMetrics 补充提取
  if (moving === null) {
    const rawMoving = raw.movingTimeSeconds ?? raw.moving_time_seconds ?? raw.movingTime ?? raw.moving_time ?? raw.activeTimeSeconds ?? raw.activeTime;
    if (typeof rawMoving === 'number' && Number.isFinite(rawMoving)) {
      moving = Math.round(rawMoving);
    }
  }

  if (elapsed === null) {
    const rawElapsed = raw.totalTimeSeconds ?? raw.total_time_seconds ?? raw.totalTime ?? raw.total_time ?? raw.elapsedTimeSeconds ?? raw.elapsedTime;
    if (typeof rawElapsed === 'number' && Number.isFinite(rawElapsed)) {
      elapsed = Math.round(rawElapsed);
    }
  }

  // 若仅有 durationSec 且时长异常超长（例如 > 3小时但距离仅几公里），判定 durationSec 可能为总历时
  const dur = workout.durationSec ?? null;
  if (elapsed === null && dur !== null && dur > 7200 && workout.distanceMeters && workout.distanceMeters < 5000) {
    elapsed = dur;
  }

  // 若有 raw.avgSpeed (通常为 m/s) 且具备距离，可估算实际移动耗时
  if (moving === null && workout.distanceMeters && workout.distanceMeters > 0) {
    const rawSpeedMps = typeof raw.avgSpeed === 'number' ? raw.avgSpeed : typeof raw.averageSpeed === 'number' ? raw.averageSpeed : null;
    if (rawSpeedMps && rawSpeedMps > 0.5 && rawSpeedMps < 20) {
      moving = Math.round(workout.distanceMeters / rawSpeedMps);
    }
  }

  // 计算暂停时间
  if (elapsed !== null && moving !== null && elapsed > moving) {
    if (pause === null) {
      pause = elapsed - moving;
    }
  } else if (pause !== null && elapsed !== null && moving === null) {
    moving = Math.max(0, elapsed - pause);
  }

  const hasLongPause = (pause !== null && pause >= 1800) || (elapsed !== null && moving !== null && elapsed - moving >= 1800);
  const displayDurationSec = moving ?? dur ?? elapsed;

  // 计算合理平均速度
  let speedKmPerHour = workout.avgSpeedKmPerHour ?? null;
  let speedBasisText = '基于运动时长计算';

  if (speedKmPerHour === null && workout.distanceMeters && workout.distanceMeters > 0) {
    const calcTime = (moving && moving > 0) ? moving : displayDurationSec;
    if (calcTime && calcTime > 0) {
      speedKmPerHour = Number(((workout.distanceMeters / 1000) / (calcTime / 3600)).toFixed(2));
      speedBasisText = (moving && moving > 0) ? '基于实际运动时间计算' : '基于总历时计算';
    }
  } else if (workout.speedCalculationBasis === 'moving_time' || moving) {
    speedBasisText = '基于实际运动时间计算';
  } else if (workout.speedCalculationBasis === 'device') {
    speedBasisText = 'Suunto 设备原始测算';
  }

  return {
    movingDurationSec: moving,
    elapsedDurationSec: elapsed,
    pauseDurationSec: pause,
    displayDurationSec,
    hasLongPause,
    speedKmPerHour,
    speedBasisText,
  };
}
