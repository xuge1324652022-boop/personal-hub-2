/**
 * 多平台运动历史归档与水位线校准配置（Suunto 全量基线 + Keep 历史积累与个人最佳纪录 PB）
 *
 * 设计目标：
 * 1. 完整纳入 Keep 历史积累数据（户外行走 3457.76 km、徒步 15.19 km、户外跑步 1082.22 km、总运动 71305 分钟、专项训练与 8 项跑步 PB）；
 * 2. 以截止锚点（asOfDate: 2026-11-26）对 Suunto 历史总量（424 项活动 / 1632.43 km / 232 天 / 565h24m）执行水位线对账，
 *    避免已同步的近 30 天记录与历史总量重复相加，同时确保 asOfDate 之后同步的每一笔新运动 100% 增量累加；
 * 3. 支持用户在前端界面随时查看各平台贡献明细、校准数值或一键触发 Suunto 多年份全量回溯同步。
 */

export interface RunningPersonalBestItem {
  value: number;
  displayText: string;
  achievedDate: string;
  source: 'Keep' | 'Suunto' | '本机记录';
}

export interface RunningPersonalBests {
  longestDistanceKm: RunningPersonalBestItem;
  longestDurationSec: RunningPersonalBestItem;
  maxCaloriesKcal: RunningPersonalBestItem;
  fastestPaceSecPerKm: RunningPersonalBestItem;
  pb5kSec: RunningPersonalBestItem;
  pb10kSec: RunningPersonalBestItem;
  pbHalfMarathonSec: RunningPersonalBestItem;
  maxAscentMeters: RunningPersonalBestItem;
}

export interface KeepHistoricalArchive {
  enabled: boolean;
  asOfDate: string;
  /** Keep 户外行走公里数（不含徒步 15.19 km，避免与总行走 3472.95 km 重复） */
  walkingKm: number;
  /** Keep 徒步公里数 */
  hikingKm: number;
  /** Keep 户外跑步公里数 */
  runningKm: number;
  /** Keep 登山公里数 */
  mountaineeringKm: number;
  /** Keep 全部数据总运动时长（分钟） */
  totalDurationMinutes: number;
  /** Keep 自由训练时长（分钟） */
  freeTrainingMinutes: number;
  /** Keep 羽毛球时长（分钟） */
  badmintonMinutes: number;
  /** Keep 跳绳累计个数 */
  jumpRopeCount: number;
  /** Keep 户外跑步个人最佳纪录（PB） */
  runningPbs: RunningPersonalBests;
}

export interface SuuntoHistoricalBaseline {
  enabled: boolean;
  /** 基线快照截止日期（YYYY-MM-DD）：该日期及之前的 Suunto 记录按水位线对账防重，该日期之后的新记录 100% 逐笔叠加 */
  asOfDate: string;
  totalWorkoutCount: number;
  activeDaysCount: number;
  totalDurationMinutes: number;
  walkingKm: number;
  walkingDurationMinutes: number;
  runningKm: number;
  runningDurationMinutes: number;
  hikingKm: number;
  hikingDurationMinutes: number;
  mountaineeringKm: number;
  mountaineeringDurationMinutes: number;
  otherSportsKm: number;
  otherDurationMinutes: number;
}

export interface ExternalSportArchives {
  keep: KeepHistoricalArchive;
  suuntoBaseline: SuuntoHistoricalBaseline;
  lastFullSuuntoBackfillAt: string | null;
}

export const DEFAULT_KEEP_RUNNING_PBS: RunningPersonalBests = {
  longestDistanceKm: {
    value: 21.18,
    displayText: '21.18 km',
    achievedDate: '2025-01-20',
    source: 'Keep',
  },
  longestDurationSec: {
    value: 3 * 3600 + 15 * 60 + 5,
    displayText: '03:15:05',
    achievedDate: '2026-06-23',
    source: 'Keep',
  },
  maxCaloriesKcal: {
    value: 1483,
    displayText: '1,483 kcal',
    achievedDate: '2025-01-20',
    source: 'Keep',
  },
  fastestPaceSecPerKm: {
    value: 3 * 60 + 31,
    displayText: "03'31\" /km",
    achievedDate: '2025-04-16',
    source: 'Keep',
  },
  pb5kSec: {
    value: 25 * 60 + 50,
    displayText: '00:25:50',
    achievedDate: '2024-04-30',
    source: 'Keep',
  },
  pb10kSec: {
    value: 50 * 60 + 58,
    displayText: '00:50:58',
    achievedDate: '2024-04-03',
    source: 'Keep',
  },
  pbHalfMarathonSec: {
    value: 1 * 3600 + 57 * 60 + 16,
    displayText: '01:57:16',
    achievedDate: '2025-01-20',
    source: 'Keep',
  },
  maxAscentMeters: {
    value: 1026,
    displayText: '1,026 m',
    achievedDate: '2025-01-20',
    source: 'Keep',
  },
};

export function createDefaultSportArchives(): ExternalSportArchives {
  return {
    keep: {
      enabled: true,
      asOfDate: '2026-11-26',
      walkingKm: 3457.76,
      hikingKm: 15.19,
      runningKm: 1082.22,
      mountaineeringKm: 0,
      totalDurationMinutes: 71305,
      freeTrainingMinutes: 215,
      badmintonMinutes: 184,
      jumpRopeCount: 8419,
      runningPbs: {
        longestDistanceKm: { ...DEFAULT_KEEP_RUNNING_PBS.longestDistanceKm },
        longestDurationSec: { ...DEFAULT_KEEP_RUNNING_PBS.longestDurationSec },
        maxCaloriesKcal: { ...DEFAULT_KEEP_RUNNING_PBS.maxCaloriesKcal },
        fastestPaceSecPerKm: { ...DEFAULT_KEEP_RUNNING_PBS.fastestPaceSecPerKm },
        pb5kSec: { ...DEFAULT_KEEP_RUNNING_PBS.pb5kSec },
        pb10kSec: { ...DEFAULT_KEEP_RUNNING_PBS.pb10kSec },
        pbHalfMarathonSec: { ...DEFAULT_KEEP_RUNNING_PBS.pbHalfMarathonSec },
        maxAscentMeters: { ...DEFAULT_KEEP_RUNNING_PBS.maxAscentMeters },
      },
    },
    suuntoBaseline: {
      enabled: true,
      asOfDate: '2026-11-26',
      totalWorkoutCount: 424,
      activeDaysCount: 232,
      // 491h44m + 42h29m + 11h26m + 19h45m = 565h24m = 33,924 分钟
      totalDurationMinutes: 33924,
      walkingKm: 1215.6,
      walkingDurationMinutes: 491 * 60 + 44,
      runningKm: 370.8,
      runningDurationMinutes: 42 * 60 + 29,
      hikingKm: 0,
      hikingDurationMinutes: 0,
      mountaineeringKm: 20.65,
      mountaineeringDurationMinutes: 11 * 60 + 26,
      otherSportsKm: 25.38,
      otherDurationMinutes: 19 * 60 + 45,
    },
    lastFullSuuntoBackfillAt: null,
  };
}

export function normalizeSportArchives(raw?: Partial<ExternalSportArchives> | null): ExternalSportArchives {
  const defaults = createDefaultSportArchives();
  if (!raw || typeof raw !== 'object') return defaults;

  const numOr = (val: unknown, fallback: number) =>
    typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : fallback;

  const rawKeep = raw.keep;
  const rawSuunto = raw.suuntoBaseline;

  return {
    keep: {
      enabled: typeof rawKeep?.enabled === 'boolean' ? rawKeep.enabled : defaults.keep.enabled,
      asOfDate:
        typeof rawKeep?.asOfDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawKeep.asOfDate)
          ? rawKeep.asOfDate
          : defaults.keep.asOfDate,
      walkingKm: numOr(rawKeep?.walkingKm, defaults.keep.walkingKm),
      hikingKm: numOr(rawKeep?.hikingKm, defaults.keep.hikingKm),
      runningKm: numOr(rawKeep?.runningKm, defaults.keep.runningKm),
      mountaineeringKm: numOr(rawKeep?.mountaineeringKm, defaults.keep.mountaineeringKm),
      totalDurationMinutes: numOr(rawKeep?.totalDurationMinutes, defaults.keep.totalDurationMinutes),
      freeTrainingMinutes: numOr(rawKeep?.freeTrainingMinutes, defaults.keep.freeTrainingMinutes),
      badmintonMinutes: numOr(rawKeep?.badmintonMinutes, defaults.keep.badmintonMinutes),
      jumpRopeCount: numOr(rawKeep?.jumpRopeCount, defaults.keep.jumpRopeCount),
      runningPbs: {
        ...defaults.keep.runningPbs,
        ...(rawKeep?.runningPbs || {}),
      },
    },
    suuntoBaseline: {
      enabled:
        typeof rawSuunto?.enabled === 'boolean'
          ? rawSuunto.enabled
          : defaults.suuntoBaseline.enabled,
      asOfDate:
        typeof rawSuunto?.asOfDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawSuunto.asOfDate)
          ? rawSuunto.asOfDate
          : defaults.suuntoBaseline.asOfDate,
      totalWorkoutCount: numOr(
        rawSuunto?.totalWorkoutCount,
        defaults.suuntoBaseline.totalWorkoutCount
      ),
      activeDaysCount: numOr(rawSuunto?.activeDaysCount, defaults.suuntoBaseline.activeDaysCount),
      totalDurationMinutes: numOr(
        rawSuunto?.totalDurationMinutes,
        defaults.suuntoBaseline.totalDurationMinutes
      ),
      walkingKm: numOr(rawSuunto?.walkingKm, defaults.suuntoBaseline.walkingKm),
      walkingDurationMinutes: numOr(
        rawSuunto?.walkingDurationMinutes,
        defaults.suuntoBaseline.walkingDurationMinutes
      ),
      runningKm: numOr(rawSuunto?.runningKm, defaults.suuntoBaseline.runningKm),
      runningDurationMinutes: numOr(
        rawSuunto?.runningDurationMinutes,
        defaults.suuntoBaseline.runningDurationMinutes
      ),
      hikingKm: numOr(rawSuunto?.hikingKm, defaults.suuntoBaseline.hikingKm),
      hikingDurationMinutes: numOr(
        rawSuunto?.hikingDurationMinutes,
        defaults.suuntoBaseline.hikingDurationMinutes
      ),
      mountaineeringKm: numOr(
        rawSuunto?.mountaineeringKm,
        defaults.suuntoBaseline.mountaineeringKm
      ),
      mountaineeringDurationMinutes: numOr(
        rawSuunto?.mountaineeringDurationMinutes,
        defaults.suuntoBaseline.mountaineeringDurationMinutes
      ),
      otherSportsKm: numOr(rawSuunto?.otherSportsKm, defaults.suuntoBaseline.otherSportsKm),
      otherDurationMinutes: numOr(
        rawSuunto?.otherDurationMinutes,
        defaults.suuntoBaseline.otherDurationMinutes
      ),
    },
    lastFullSuuntoBackfillAt:
      typeof raw.lastFullSuuntoBackfillAt === 'string' ? raw.lastFullSuuntoBackfillAt : null,
  };
}
