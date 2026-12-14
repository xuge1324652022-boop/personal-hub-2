/** 呈现健康页的扩展指标和历史记录板块。 */

import React, { useState } from 'react';
import {
  Briefcase,
  Check,
  Edit3,
  HeartPulse,
  Mountain,
  Plus,
  Target,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  AllDayHrSample,
  HealthGoals,
  RecoveryRecord,
} from '@personal-hub/contracts';
import type {
  DailyActivityTrendSummary,
  HealthWindowDays,
  SleepRecoveryTrendSummary,
  WorkoutTrendSummary,
} from '@/features/health/healthAnalytics';
import {
  formatAllDayHrSamplesText,
  formatSleepMinutes,
  parseAllDayHrSamplesText,
} from '@/features/health/healthAnalytics';
import type { UpsertRecoveryInput } from '@/features/health/healthStore';
import {
  formatSignedMinutesDelta,
  getHealthRecordSourceBadge,
  parseNullableFloatInput,
  parseNullableIntInput,
  SPORT_LABELS,
} from './healthUiUtils';

interface HealthGoalsAndTrendsPanelProps {
  daysWindow: HealthWindowDays;
  healthGoals: HealthGoals;
  onUpdateGoals: (goals: Partial<HealthGoals>) => { success: boolean; error?: string };
  workoutTrends: WorkoutTrendSummary;
  sleepTrends: SleepRecoveryTrendSummary;
  dailyActivityTrends: DailyActivityTrendSummary;
  onNotice?: (message: string | null, isError?: boolean) => void;
}

export const HealthGoalsAndTrendsPanel: React.FC<HealthGoalsAndTrendsPanelProps> = ({
  daysWindow,
  healthGoals,
  onUpdateGoals,
  workoutTrends,
  sleepTrends,
  dailyActivityTrends,
  onNotice,
}) => {
  const [showGoalEditor, setShowGoalEditor] = useState(false);
  const [sleepGoalInput, setSleepGoalInput] = useState(
    healthGoals.sleepTargetMinutes !== null && healthGoals.sleepTargetMinutes !== undefined
      ? String(healthGoals.sleepTargetMinutes)
      : ''
  );
  const [stepsGoalInput, setStepsGoalInput] = useState(
    healthGoals.dailyStepsGoal !== null && healthGoals.dailyStepsGoal !== undefined
      ? String(healthGoals.dailyStepsGoal)
      : ''
  );
  const [caloriesGoalInput, setCaloriesGoalInput] = useState(
    healthGoals.dailyCaloriesGoalKcal !== null && healthGoals.dailyCaloriesGoalKcal !== undefined
      ? String(healthGoals.dailyCaloriesGoalKcal)
      : ''
  );
  const [weeklyWorkoutGoalInput, setWeeklyWorkoutGoalInput] = useState(
    healthGoals.weeklyWorkoutMinutesGoal !== null && healthGoals.weeklyWorkoutMinutesGoal !== undefined
      ? String(healthGoals.weeklyWorkoutMinutesGoal)
      : ''
  );
  const [goalError, setGoalError] = useState<string | null>(null);
  const [prevHealthGoals, setPrevHealthGoals] = useState(healthGoals);

  if (prevHealthGoals !== healthGoals) {
    setPrevHealthGoals(healthGoals);
    setSleepGoalInput(
      healthGoals.sleepTargetMinutes !== null && healthGoals.sleepTargetMinutes !== undefined
        ? String(healthGoals.sleepTargetMinutes)
        : ''
    );
    setStepsGoalInput(
      healthGoals.dailyStepsGoal !== null && healthGoals.dailyStepsGoal !== undefined
        ? String(healthGoals.dailyStepsGoal)
        : ''
    );
    setCaloriesGoalInput(
      healthGoals.dailyCaloriesGoalKcal !== null && healthGoals.dailyCaloriesGoalKcal !== undefined
        ? String(healthGoals.dailyCaloriesGoalKcal)
        : ''
    );
    setWeeklyWorkoutGoalInput(
      healthGoals.weeklyWorkoutMinutesGoal !== null && healthGoals.weeklyWorkoutMinutesGoal !== undefined
        ? String(healthGoals.weeklyWorkoutMinutesGoal)
        : ''
    );
  }

  const handleSaveGoals = (e: React.FormEvent) => {
    e.preventDefault();
    setGoalError(null);
    const sleepTargetMinutes = parseNullableIntInput(sleepGoalInput);
    const dailyStepsGoal = parseNullableIntInput(stepsGoalInput);
    const dailyCaloriesGoalKcal = parseNullableFloatInput(caloriesGoalInput);
    const weeklyWorkoutMinutesGoal = parseNullableIntInput(weeklyWorkoutGoalInput);

    if (
      Number.isNaN(sleepTargetMinutes) ||
      Number.isNaN(dailyStepsGoal) ||
      Number.isNaN(dailyCaloriesGoalKcal) ||
      Number.isNaN(weeklyWorkoutMinutesGoal)
    ) {
      setGoalError('目标数值格式无效，请输入有效数字或留空清除。');
      return;
    }

    const res = onUpdateGoals({
      sleepTargetMinutes,
      dailyStepsGoal,
      dailyCaloriesGoalKcal,
      weeklyWorkoutMinutesGoal,
    });
    if (!res.success) {
      setGoalError(res.error || '目标参数校验失败');
      onNotice?.(res.error || '保存个人健康目标失败', true);
      return;
    }
    setShowGoalEditor(false);
    onNotice?.('个人健康目标已更新（仅保存在本机，云端迁移待审；清空即还原为未设置）。');
  };

  const latestMainSleep = sleepTrends.latestSleep;
  const sleepTarget = healthGoals.sleepTargetMinutes ?? null;
  const latestSleepDeltaMin =
    latestMainSleep?.durationMinutes !== null &&
    latestMainSleep?.durationMinutes !== undefined &&
    sleepTarget !== null
      ? latestMainSleep.durationMinutes - sleepTarget
      : null;

  const sleepBuckets = sleepTrends.dailyBuckets;
  const maxSleepMinutesChart = Math.max(
    sleepTarget ?? 0,
    ...sleepBuckets.map((b) => b.durationMinutes ?? 0),
    540
  );

  const weeklyGoal = healthGoals.weeklyWorkoutMinutesGoal ?? null;
  const weeklyProgressPercent =
    weeklyGoal !== null && weeklyGoal > 0
      ? Math.min(100, Math.round((workoutTrends.currentWeekDurationMinutes / weeklyGoal) * 100))
      : null;

  return (
    <div className="space-y-5 min-w-0">
      {/* 个人目标设定栏 */}
      <div className="health-panel health-section space-y-4 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <Target className="w-4 h-4 text-primary shrink-0" strokeWidth={1.75} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-foreground">个人健康与运动目标设置</h3>
                <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-400 text-[10px]">
                  仅保存在本机 · 云端迁移待审
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                未设置的目标保持为空，绝不预设虚假默认值；设置后自动计算睡眠差值、步数/热量达成率与周运动时长进度。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowGoalEditor((v) => !v)}
            className="h-8 inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-border bg-background hover:bg-surface-subtle text-foreground transition shrink-0"
          >
            <Edit3 className="w-3.5 h-3.5" strokeWidth={1.75} />
            {showGoalEditor ? '收起目标设置' : '设置 / 修改目标'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-px bg-border rounded-lg overflow-hidden border border-border text-xs">
          <div className="p-3 bg-surface-subtle/60 min-w-0">
            <span className="text-[11px] text-muted-foreground">睡眠目标（与最新差值）</span>
            <div className="mt-1 font-semibold text-foreground tabular-nums">
              {sleepTarget !== null ? formatSleepMinutes(sleepTarget) : '未设置'}
              {latestSleepDeltaMin !== null && (
                <span
                  className={`ml-1.5 text-[11px] ${
                    latestSleepDeltaMin >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  ({formatSignedMinutesDelta(latestSleepDeltaMin)})
                </span>
              )}
            </div>
          </div>
          <div className="p-3 bg-surface-subtle/60 min-w-0">
            <span className="text-[11px] text-muted-foreground">每日步数目标</span>
            <div className="mt-1 font-semibold text-foreground tabular-nums">
              {healthGoals.dailyStepsGoal !== null && healthGoals.dailyStepsGoal !== undefined
                ? `${healthGoals.dailyStepsGoal.toLocaleString()} 步`
                : '未设置'}
            </div>
          </div>
          <div className="p-3 bg-surface-subtle/60 min-w-0">
            <span className="text-[11px] text-muted-foreground">每日热量目标</span>
            <div className="mt-1 font-semibold text-foreground tabular-nums">
              {healthGoals.dailyCaloriesGoalKcal !== null &&
              healthGoals.dailyCaloriesGoalKcal !== undefined
                ? `${Math.round(healthGoals.dailyCaloriesGoalKcal)} kcal`
                : '未设置'}
            </div>
          </div>
          <div className="p-3 bg-surface-subtle/60 min-w-0">
            <span className="text-[11px] text-muted-foreground">本周运动时长目标</span>
            <div className="mt-1 font-semibold text-foreground tabular-nums">
              {weeklyGoal !== null ? `${weeklyGoal} 分钟` : '未设置'}
              {weeklyProgressPercent !== null && (
                <span className="ml-1.5 text-[11px] text-primary">
                  ({weeklyProgressPercent}%)
                </span>
              )}
            </div>
          </div>
        </div>

        {showGoalEditor && (
          <form
            onSubmit={handleSaveGoals}
            className="p-3.5 rounded-lg border border-border bg-surface-subtle space-y-3 text-xs"
          >
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-muted-foreground mb-1">
                  睡眠目标（分钟，如 480=8h）
                </label>
                <input
                  type="number"
                  min="60"
                  max="960"
                  placeholder="留空=未设置"
                  value={sleepGoalInput}
                  onChange={(e) => setSleepGoalInput(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background"
                />
                <div className="flex gap-1 mt-1">
                  {[420, 450, 480].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setSleepGoalInput(String(m))}
                      className="px-1.5 py-0.5 rounded border border-border text-[10px] hover:bg-accent"
                    >
                      {formatSleepMinutes(m)}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-muted-foreground mb-1">每日步数目标（步）</label>
                <input
                  type="number"
                  min="0"
                  max="200000"
                  placeholder="留空=未设置"
                  value={stepsGoalInput}
                  onChange={(e) => setStepsGoalInput(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background"
                />
              </div>
              <div>
                <label className="block text-muted-foreground mb-1">每日消耗热量目标（kcal）</label>
                <input
                  type="number"
                  min="0"
                  max="20000"
                  step="10"
                  placeholder="留空=未设置"
                  value={caloriesGoalInput}
                  onChange={(e) => setCaloriesGoalInput(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background"
                />
              </div>
              <div>
                <label className="block text-muted-foreground mb-1">周运动时长目标（分钟）</label>
                <input
                  type="number"
                  min="0"
                  max="10080"
                  placeholder="留空=未设置"
                  value={weeklyWorkoutGoalInput}
                  onChange={(e) => setWeeklyWorkoutGoalInput(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background"
                />
              </div>
            </div>
            {goalError && <p className="text-rose-600 dark:text-rose-400 text-xs">{goalError}</p>}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setSleepGoalInput('');
                  setStepsGoalInput('');
                  setCaloriesGoalInput('');
                  setWeeklyWorkoutGoalInput('');
                }}
                className="px-2.5 py-1.5 rounded-md border border-border bg-background hover:bg-accent"
              >
                全部清空
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-primary text-primary-foreground font-medium hover:bg-primary/90"
              >
                <Check className="w-3.5 h-3.5" />
                保存目标
              </button>
            </div>
          </form>
        )}
      </div>

      {/* 睡眠趋势图表 & 本周负荷/爬升/按运动类型统计/通勤 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 min-w-0">
        {/* 7/30天主睡眠趋势柱状图 */}
        <div className="health-panel health-section space-y-3 min-w-0 overflow-hidden">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-foreground">
                近 {daysWindow} 天主睡眠时长趋势
              </h3>
              <p className="text-[11px] text-muted-foreground">
                共 {sleepTrends.trackedSleepDays} 晚主睡眠
                {sleepTrends.napCount > 0 ? `（另有 ${sleepTrends.napCount} 次小睡单独统计）` : ''}
                {sleepTarget !== null ? ` · 目标线 ${formatSleepMinutes(sleepTarget)}` : ''}
              </p>
            </div>
            <div className="text-right text-xs shrink-0 tabular-nums">
              <div className="font-semibold text-foreground">
                均值 {formatSleepMinutes(sleepTrends.avgDurationMinutes)}
              </div>
              <div className="text-[11px] text-muted-foreground">
                均值评分 {sleepTrends.avgSleepScore ?? '--'}
              </div>
            </div>
          </div>

          <div className="relative h-40 pt-4">
            {sleepTarget !== null && sleepTarget > 0 && (
              <div
                className="absolute inset-x-0 border-t border-dashed border-amber-500/80 pointer-events-none z-10 flex justify-end"
                style={{
                  bottom: `${Math.min(
                    95,
                    Math.max(8, (sleepTarget / maxSleepMinutesChart) * 100)
                  )}%`,
                }}
              >
                <span className="text-[10px] bg-card px-1 -mt-2.5 text-amber-700 dark:text-amber-400">
                  目标 {formatSleepMinutes(sleepTarget)}
                </span>
              </div>
            )}
            <div className="h-full flex items-end gap-1 pt-2 border-b border-border/70">
              {sleepBuckets.map((bucket) => {
                const dur = bucket.durationMinutes;
                const heightPct =
                  dur !== null && dur > 0
                    ? Math.max(6, Math.round((dur / maxSleepMinutesChart) * 100))
                    : 0;
                const meetsGoal =
                  dur !== null && sleepTarget !== null ? dur >= sleepTarget : null;
                const delta =
                  dur !== null && sleepTarget !== null ? dur - sleepTarget : null;
                return (
                  <div
                    key={bucket.date}
                    className="flex-1 min-w-0 flex flex-col items-center justify-end h-full group"
                    title={`${bucket.date}: ${
                      dur !== null ? formatSleepMinutes(dur) : '无主睡眠记录'
                    }${delta !== null ? ` (${formatSignedMinutesDelta(delta)})` : ''}${
                      bucket.sleepScore !== null ? ` · 评分 ${bucket.sleepScore}` : ''
                    }${bucket.hrvMs !== null ? ` · HRV ${bucket.hrvMs}ms` : ''}`}
                  >
                    <div className="w-full flex items-end justify-center h-[112px]">
                      {dur !== null ? (
                        <div
                          className={`w-full max-w-[16px] rounded-t transition-all ${
                            meetsGoal === false
                              ? 'bg-amber-500/80'
                              : meetsGoal === true
                              ? 'bg-emerald-500/85'
                              : 'bg-indigo-500/80'
                          }`}
                          style={{ height: `${dur === 0 ? 3 : heightPct}%` }}
                        />
                      ) : (
                        <div className="w-full max-w-[12px] h-[2px] bg-border/60 rounded" />
                      )}
                    </div>
                    <span className="text-[9px] text-muted-foreground mt-1 truncate max-w-full">
                      {daysWindow <= 7 || Number(bucket.date.slice(8)) % 5 === 0
                        ? bucket.shortLabel
                        : ''}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* 本周训练汇总、周爬升、通勤 & 按运动类型统计 */}
        <div className="health-panel health-section space-y-4 min-w-0 overflow-hidden">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-foreground">
                本周训练负荷 · 周爬升 · 按类型统计与通勤
              </h3>
              <p className="text-[11px] text-muted-foreground">
                自然周（自 {workoutTrends.currentWeekStartDate} 起）· 共{' '}
                {workoutTrends.currentWeekWorkouts} 次运动
              </p>
            </div>
            <Mountain className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" strokeWidth={1.75} />
          </div>

          <div className="grid grid-cols-2 gap-px bg-border rounded-lg overflow-hidden border border-border text-xs">
            <div className="p-2.5 bg-surface-subtle/60 min-w-0">
              <div className="text-[11px] text-muted-foreground">本周运动时长</div>
              <div className="font-semibold text-foreground mt-0.5 tabular-nums">
                {workoutTrends.currentWeekDurationMinutes} 分钟
              </div>
              {weeklyGoal !== null && (
                <div className="mt-1.5 h-1.5 w-full rounded-full bg-muted overflow-hidden">
                  <div
                    className="h-full bg-primary"
                    style={{ width: `${weeklyProgressPercent ?? 0}%` }}
                  />
                </div>
              )}
            </div>
            <div className="p-2.5 bg-surface-subtle/60 min-w-0">
              <div className="text-[11px] text-muted-foreground">本周距离 / 爬升</div>
              <div className="font-semibold text-foreground mt-0.5 tabular-nums">
                {workoutTrends.currentWeekDistanceKm.toFixed(1)} km ·{' '}
                {workoutTrends.currentWeekAscentMeters !== null
                  ? `${workoutTrends.currentWeekAscentMeters} m`
                  : '--'}
              </div>
            </div>
            <div className="p-2.5 bg-surface-subtle/60 min-w-0">
              <div className="text-[11px] text-muted-foreground">{daysWindow}天总负荷 TSS</div>
              <div className="font-semibold text-foreground mt-0.5 tabular-nums">
                {workoutTrends.totalTrainingLoad !== null
                  ? Math.round(workoutTrends.totalTrainingLoad)
                  : '--'}
              </div>
            </div>
            <div className="p-2.5 bg-surface-subtle/60 min-w-0">
              <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                <Briefcase className="w-3 h-3 shrink-0" strokeWidth={1.75} />
                <span className="truncate">通勤统计（{daysWindow}天）</span>
              </div>
              <div className="font-semibold text-foreground mt-0.5 tabular-nums">
                {workoutTrends.commuteWorkouts} 次 / {workoutTrends.commuteDurationMinutes} 分钟
              </div>
              {(workoutTrends.commuteDistanceKm > 0 ||
                dailyActivityTrends.totalCommuteMinutes !== null) && (
                <div className="text-[10px] text-muted-foreground tabular-nums">
                  运动 {workoutTrends.commuteDistanceKm.toFixed(1)} km · 活动{' '}
                  {dailyActivityTrends.totalCommuteMinutes ?? 0} 分钟
                </div>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            {workoutTrends.sportBreakdown.length === 0 ? (
              <p className="text-xs text-muted-foreground py-2">
                近 {daysWindow} 天暂无分类型运动统计。
              </p>
            ) : (
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-border text-muted-foreground text-left">
                    <th className="py-1.5 pr-2 font-medium">运动类型</th>
                    <th className="py-1.5 px-2 font-medium text-right">次数</th>
                    <th className="py-1.5 px-2 font-medium text-right">时长</th>
                    <th className="py-1.5 px-2 font-medium text-right">距离</th>
                    <th className="py-1.5 px-2 font-medium text-right">爬升</th>
                    <th className="py-1.5 pl-2 font-medium text-right">负荷</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {workoutTrends.sportBreakdown.map((item) => (
                    <tr key={item.sportType}>
                      <td className="py-1.5 pr-2 font-medium text-foreground">
                        {SPORT_LABELS[item.sportType]}
                      </td>
                      <td className="py-1.5 px-2 text-right">{item.count}</td>
                      <td className="py-1.5 px-2 text-right">{item.durationMinutes} min</td>
                      <td className="py-1.5 px-2 text-right">{item.distanceKm.toFixed(1)} km</td>
                      <td className="py-1.5 px-2 text-right">
                        {item.ascentMeters !== null ? `${item.ascentMeters} m` : '--'}
                      </td>
                      <td className="py-1.5 pl-2 text-right">
                        {item.trainingLoad !== null ? Math.round(item.trainingLoad) : '--'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

/* ========================================================================== */
/* 全天心率、最低白天心率、HRV 基线、活力与训练负荷（CTL / ATL / TSB）面板   */
/* ========================================================================== */

interface AllDayHrTrainingVitalityPanelProps {
  initiallyEditing?: boolean;
  todayDate: string;
  recoveryRecords: RecoveryRecord[];
  sleepTrends: SleepRecoveryTrendSummary;
  onUpsertRecovery: (
    input: UpsertRecoveryInput
  ) => Promise<{ success: boolean; record?: RecoveryRecord; error?: string }>;
  onDeleteRecovery: (id: string) => Promise<{ success: boolean; error?: string }>;
  onNotice?: (message: string | null, isError?: boolean) => void;
}

function renderHrSparkline(samples?: AllDayHrSample[]): React.ReactNode {
  if (!samples || samples.length < 2) {
    return (
      <span className="text-[11px] text-muted-foreground">
        暂无全天心率采样曲线（可在编辑中录入 `08:00 62, 14:00 84, 22:00 58`）
      </span>
    );
  }
  const minBpm = Math.min(...samples.map((s) => s.bpm));
  const maxBpm = Math.max(...samples.map((s) => s.bpm));
  const span = Math.max(10, maxBpm - minBpm);
  const w = 240;
  const h = 44;
  const pad = 4;
  const points = samples
    .map((s, idx) => {
      const x = pad + (idx / Math.max(1, samples.length - 1)) * (w - pad * 2);
      const y = pad + (h - pad * 2) - ((s.bpm - minBpm) / span) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-11">
      <polyline fill="none" stroke="#f43f5e" strokeWidth="2" strokeLinecap="round" points={points} />
    </svg>
  );
}

export const AllDayHrTrainingVitalityPanel: React.FC<AllDayHrTrainingVitalityPanelProps> = ({
  todayDate,
  initiallyEditing = false,
  recoveryRecords,
  sleepTrends,
  onUpsertRecovery,
  onDeleteRecovery,
  onNotice,
}) => {
  const [showForm, setShowForm] = useState(initiallyEditing);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [recDate, setRecDate] = useState(todayDate);
  const [allDayMin, setAllDayMin] = useState('');
  const [allDayAvg, setAllDayAvg] = useState('');
  const [allDayMax, setAllDayMax] = useState('');
  const [daytimeMin, setDaytimeMin] = useState('');
  const [samplesText, setSamplesText] = useState('');
  const [hrvMsInput, setHrvMsInput] = useState('');
  const [hrvBaselineInput, setHrvBaselineInput] = useState('');
  const [resourcesInput, setResourcesInput] = useState('');
  const [recoveryScoreInput, setRecoveryScoreInput] = useState('');
  const [restingHrInput, setRestingHrInput] = useState('');
  const [ctlInput, setCtlInput] = useState('');
  const [atlInput, setAtlInput] = useState('');
  const [tsbInput, setTsbInput] = useState('');
  const [readinessInput, setReadinessInput] = useState('');
  const [recNotesInput, setRecNotesInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const resetFormForDate = (targetDate: string, existing?: RecoveryRecord) => {
    setEditingId(existing?.id);
    setRecDate(existing?.date || targetDate);
    setAllDayMin(
      existing?.allDayHrMinBpm !== null && existing?.allDayHrMinBpm !== undefined
        ? String(existing.allDayHrMinBpm)
        : ''
    );
    setAllDayAvg(
      existing?.allDayHrAvgBpm !== null && existing?.allDayHrAvgBpm !== undefined
        ? String(existing.allDayHrAvgBpm)
        : ''
    );
    setAllDayMax(
      existing?.allDayHrMaxBpm !== null && existing?.allDayHrMaxBpm !== undefined
        ? String(existing.allDayHrMaxBpm)
        : ''
    );
    setDaytimeMin(
      existing?.daytimeMinHrBpm !== null && existing?.daytimeMinHrBpm !== undefined
        ? String(existing.daytimeMinHrBpm)
        : ''
    );
    setSamplesText(formatAllDayHrSamplesText(existing?.allDayHrSamples));
    setHrvMsInput(
      existing?.hrvMs !== null && existing?.hrvMs !== undefined ? String(existing.hrvMs) : ''
    );
    setHrvBaselineInput(
      existing?.hrvBaselineMs !== null && existing?.hrvBaselineMs !== undefined
        ? String(existing.hrvBaselineMs)
        : ''
    );
    setResourcesInput(
      existing?.resourcesPercent !== null && existing?.resourcesPercent !== undefined
        ? String(existing.resourcesPercent)
        : ''
    );
    setRecoveryScoreInput(
      existing?.recoveryScore !== null && existing?.recoveryScore !== undefined
        ? String(existing.recoveryScore)
        : ''
    );
    setRestingHrInput(
      existing?.restingHrBpm !== null && existing?.restingHrBpm !== undefined
        ? String(existing.restingHrBpm)
        : ''
    );
    setCtlInput(existing?.ctl !== null && existing?.ctl !== undefined ? String(existing.ctl) : '');
    setAtlInput(existing?.atl !== null && existing?.atl !== undefined ? String(existing.atl) : '');
    setTsbInput(existing?.tsb !== null && existing?.tsb !== undefined ? String(existing.tsb) : '');
    setReadinessInput(existing?.readinessLabel || '');
    setRecNotesInput(existing?.notes || '');
    setFormError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(recDate)) {
      setFormError('请选择有效的 YYYY-MM-DD 日期');
      return;
    }

    const parsedMin = parseNullableIntInput(allDayMin);
    const parsedAvg = parseNullableIntInput(allDayAvg);
    const parsedMax = parseNullableIntInput(allDayMax);
    const parsedDaytimeMin = parseNullableIntInput(daytimeMin);
    const parsedHrv = parseNullableFloatInput(hrvMsInput);
    const parsedHrvBaseline = parseNullableFloatInput(hrvBaselineInput);
    const parsedResources = parseNullableFloatInput(resourcesInput);
    const parsedRecScore = parseNullableFloatInput(recoveryScoreInput);
    const parsedRestingHr = parseNullableFloatInput(restingHrInput);
    const parsedCtl = parseNullableFloatInput(ctlInput);
    const parsedAtl = parseNullableFloatInput(atlInput);
    const parsedTsb = parseNullableFloatInput(tsbInput);

    if (
      [
        parsedMin,
        parsedAvg,
        parsedMax,
        parsedDaytimeMin,
        parsedHrv,
        parsedHrvBaseline,
        parsedResources,
        parsedRecScore,
        parsedRestingHr,
        parsedCtl,
        parsedAtl,
        parsedTsb,
      ].some((n) => Number.isNaN(n))
    ) {
      setFormError('存在非数字输入，请检查后重试（缺失请留空）。');
      return;
    }

    let parsedSamples: AllDayHrSample[];
    if (samplesText.trim()) {
      parsedSamples = parseAllDayHrSamplesText(samplesText);
      if (parsedSamples.length === 0) {
        setFormError('全天心率曲线格式无法解析，请使用如 `08:00 62, 12:00 78, 22:00 58` 的格式。');
        return;
      }
    } else {
      parsedSamples = [];
    }

    const res = await onUpsertRecovery({
      id: editingId,
      date: recDate,
      allDayHrMinBpm: parsedMin,
      allDayHrAvgBpm: parsedAvg,
      allDayHrMaxBpm: parsedMax,
      daytimeMinHrBpm: parsedDaytimeMin,
      allDayHrSamples: parsedSamples,
      hrvMs: parsedHrv,
      hrvBaselineMs: parsedHrvBaseline,
      resourcesPercent: parsedResources,
      recoveryScore: parsedRecScore,
      restingHrBpm: parsedRestingHr,
      ctl: parsedCtl,
      atl: parsedAtl,
      tsb: parsedTsb,
      readinessLabel: readinessInput.trim() || null,
      notes: recNotesInput.trim() || null,
    });

    if (!res.success) {
      const errMsg = res.error || '保存全天心率/恢复/训练负荷失败';
      setFormError(errMsg);
      onNotice?.(errMsg, true);
      return;
    }

    setShowForm(false);
    setEditingId(undefined);
    onNotice?.(`已保存 ${recDate} 的全天心率、训练负荷与活力记录。`);
  };

  const latestAllDay = sleepTrends.latestAllDayHrRecord;
  const latestTraining = sleepTrends.latestTrainingLoadRecord;
  const latestVitality = sleepTrends.latestVitalityRecord;
  const latestHrv =
    sleepTrends.latestRecovery?.hrvMs ?? sleepTrends.latestSleep?.hrvMs ?? null;

  return (
    <div className="health-panel health-section space-y-4 min-w-0 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <HeartPulse className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" strokeWidth={1.75} />
            <span>全天心率 · 最低白天心率 · HRV 基线 · 训练负荷（CTL/ATL/TSB）· 活力</span>
          </h3>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            严格区分“运动心率”“夜间睡眠心率”“全天心率”和“最低白天心率”；Suunto MCP 暂未返回时支持手动补录、修订与回查。
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            if (!showForm) {
              const todayExisting = recoveryRecords.find((r) => r.date === todayDate);
              resetFormForDate(todayDate, todayExisting);
            }
            setShowForm((v) => !v);
          }}
          className="h-8 inline-flex items-center gap-1 px-3 rounded-lg text-xs font-medium border border-border bg-background hover:bg-surface-subtle text-foreground transition shrink-0"
        >
          <Plus className="w-3.5 h-3.5" strokeWidth={1.75} />
          {showForm ? '收起录入表单' : '记录 / 补录日常状态'}
        </button>
      </div>

      {/* 4 个专项汇总卡 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-px bg-border rounded-lg overflow-hidden border border-border text-xs">
        <div className="p-3 bg-surface-subtle/60 space-y-1.5 min-w-0">
          <div className="flex items-center justify-between text-muted-foreground">
            <span>全天心率（最低 / 均 / 高）</span>
            {latestAllDay && (
              <span
                className={`px-1.5 py-0.5 rounded border text-[10px] ${
                  getHealthRecordSourceBadge(latestAllDay).className
                }`}
              >
                {getHealthRecordSourceBadge(latestAllDay).text}
              </span>
            )}
          </div>
          <div className="font-semibold text-foreground text-sm">
            {latestAllDay
              ? `${latestAllDay.allDayHrMinBpm ?? '--'} / ${latestAllDay.allDayHrAvgBpm ?? '--'} / ${latestAllDay.allDayHrMaxBpm ?? '--'} bpm`
              : '--'}
          </div>
          {renderHrSparkline(latestAllDay?.allDayHrSamples)}
        </div>

        <div className="p-3 bg-surface-subtle/60 space-y-1.5 min-w-0">
          <div className="flex items-center justify-between text-muted-foreground gap-1">
            <span>最低白天心率</span>
            {latestAllDay?.daytimeMinHrBpm !== null &&
              latestAllDay?.daytimeMinHrBpm !== undefined && (
                <span className="text-[10px] text-muted-foreground tabular-nums">{latestAllDay.date}</span>
              )}
          </div>
          <div className="font-semibold text-foreground text-sm tabular-nums">
            {latestAllDay?.daytimeMinHrBpm !== null &&
            latestAllDay?.daytimeMinHrBpm !== undefined
              ? `${latestAllDay.daytimeMinHrBpm} bpm`
              : '--'}
          </div>
          <div className="text-[11px] text-muted-foreground space-y-0.5 tabular-nums">
            <div>
              7/30天白天最低均值：
              {sleepTrends.avgDaytimeMinHrBpm !== null
                ? `${sleepTrends.avgDaytimeMinHrBpm} bpm`
                : '--'}
            </div>
            <div>
              夜间睡眠最低均值：
              {sleepTrends.avgSleepMinHrBpm !== null
                ? `${sleepTrends.avgSleepMinHrBpm} bpm`
                : '--'}
            </div>
          </div>
        </div>

        <div className="p-3 bg-surface-subtle/60 space-y-1.5 min-w-0">
          <div className="flex items-center justify-between text-muted-foreground gap-1">
            <span>HRV 与基线比较</span>
            {sleepTrends.hrvBaselineSource && (
              <span className="text-[10px] text-muted-foreground">
                {sleepTrends.hrvBaselineSource === 'manual' ? '手动基线' : '30天均值'}
              </span>
            )}
          </div>
          <div className="font-semibold text-foreground text-sm tabular-nums">
            {latestHrv !== null ? `${latestHrv} ms` : '--'}
            {sleepTrends.hrvDeltaFromBaselineMs !== null && (
              <span
                className={`ml-1.5 text-xs ${
                  sleepTrends.hrvDeltaFromBaselineMs >= 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-700 dark:text-amber-400'
                }`}
              >
                ({sleepTrends.hrvDeltaFromBaselineMs >= 0 ? '+' : ''}
                {sleepTrends.hrvDeltaFromBaselineMs} ms)
              </span>
            )}
          </div>
          <div className="text-[11px] text-muted-foreground tabular-nums">
            参考基线：
            {sleepTrends.hrvBaselineMs !== null ? `${sleepTrends.hrvBaselineMs} ms` : '--'}
          </div>
        </div>

        <div className="p-3 bg-surface-subtle/60 space-y-1.5 min-w-0">
          <div className="flex items-center justify-between text-muted-foreground gap-1">
            <span className="inline-flex items-center gap-1 min-w-0">
              <Zap className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" strokeWidth={1.75} />
              <span className="truncate">活力 & 训练状态</span>
            </span>
            {latestTraining?.readinessLabel && (
              <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary text-[10px] font-medium shrink-0">
                {latestTraining.readinessLabel}
              </span>
            )}
          </div>
          <div className="font-semibold text-foreground text-sm tabular-nums">
            活力：
            {latestVitality?.resourcesPercent !== null &&
            latestVitality?.resourcesPercent !== undefined
              ? `${latestVitality.resourcesPercent}%`
              : '--'}
          </div>
          <div className="text-[11px] text-muted-foreground tabular-nums">
            CTL {latestTraining?.ctl ?? '--'} · ATL {latestTraining?.atl ?? '--'} · TSB{' '}
            {latestTraining?.tsb ?? '--'}
          </div>
        </div>
      </div>

      {/* 手动录入/修订表单 */}
      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="p-4 rounded-lg border border-border bg-surface-subtle space-y-3 text-xs"
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-foreground">
              {editingId ? '编辑现有状态记录' : '新增 / 更新每日全天心率、训练负荷与活力'}
            </span>
            {editingId && (
              <button
                type="button"
                onClick={() => resetFormForDate(todayDate, undefined)}
                className="text-[11px] text-primary hover:underline"
              >
                切换为新建
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-2.5">
            <div>
              <label className="block text-muted-foreground mb-1">日期</label>
              <input
                type="date"
                value={recDate}
                onChange={(e) => setRecDate(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">全天最低心率</label>
              <input
                type="number"
                placeholder="bpm"
                value={allDayMin}
                onChange={(e) => setAllDayMin(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">全天平均心率</label>
              <input
                type="number"
                placeholder="bpm"
                value={allDayAvg}
                onChange={(e) => setAllDayAvg(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">全天最高心率</label>
              <input
                type="number"
                placeholder="bpm"
                value={allDayMax}
                onChange={(e) => setAllDayMax(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">最低白天心率</label>
              <input
                type="number"
                placeholder="bpm"
                value={daytimeMin}
                onChange={(e) => setDaytimeMin(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-border bg-background"
              />
            </div>

            <div>
              <label className="block text-muted-foreground mb-1">活力 Resources (%)</label>
              <input
                type="number"
                min="0"
                max="100"
                placeholder="0~100"
                value={resourcesInput}
                onChange={(e) => setResourcesInput(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">恢复评分 (%)</label>
              <input
                type="number"
                min="0"
                max="100"
                placeholder="0~100"
                value={recoveryScoreInput}
                onChange={(e) => setRecoveryScoreInput(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">HRV (ms)</label>
              <input
                type="number"
                step="0.1"
                placeholder="ms"
                value={hrvMsInput}
                onChange={(e) => setHrvMsInput(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">HRV 基线 (ms)</label>
              <input
                type="number"
                step="0.1"
                placeholder="可留空自动算30天"
                value={hrvBaselineInput}
                onChange={(e) => setHrvBaselineInput(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">静息心率 (bpm)</label>
              <input
                type="number"
                placeholder="bpm"
                value={restingHrInput}
                onChange={(e) => setRestingHrInput(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-border bg-background"
              />
            </div>

            <div>
              <label className="block text-muted-foreground mb-1">体能 CTL</label>
              <input
                type="number"
                step="0.1"
                placeholder="如 48"
                value={ctlInput}
                onChange={(e) => setCtlInput(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">疲劳 ATL</label>
              <input
                type="number"
                step="0.1"
                placeholder="如 56"
                value={atlInput}
                onChange={(e) => setAtlInput(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">状态平衡 TSB</label>
              <input
                type="number"
                step="0.1"
                placeholder="如 -8"
                value={tsbInput}
                onChange={(e) => setTsbInput(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">训练状态标签</label>
              <input
                type="text"
                placeholder="维持 / 巅峰 / 过载"
                value={readinessInput}
                onChange={(e) => setReadinessInput(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">备注</label>
              <input
                type="text"
                placeholder="可选备注"
                value={recNotesInput}
                onChange={(e) => setRecNotesInput(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-border bg-background"
              />
            </div>
          </div>

          <div>
            <label className="block text-muted-foreground mb-1">
              全天心率曲线采样（可选，示例：`07:30 58, 12:00 76, 18:00 112, 22:30 61`）
            </label>
            <input
              type="text"
              placeholder="07:30 58, 12:00 76, 18:00 112, 22:30 61"
              value={samplesText}
              onChange={(e) => setSamplesText(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded border border-border bg-background"
            />
          </div>

          {formError && <p className="text-rose-600 dark:text-rose-400 text-xs">{formError}</p>}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setEditingId(undefined);
              }}
              className="px-3 py-1.5 rounded border border-border bg-background hover:bg-accent"
            >
              取消
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-primary text-primary-foreground font-medium hover:bg-primary/90"
            >
              <Check className="w-3.5 h-3.5" />
              保存状态记录
            </button>
          </div>
        </form>
      )}

      {/* 历史明细 */}
      <div className="space-y-2">
        {recoveryRecords.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            暂无全天心率、训练负荷或活力记录。可通过上方按钮补录，或在 Suunto MCP 开放相应字段后自动同步。
          </p>
        ) : (
          recoveryRecords.slice(0, 12).map((rec) => {
            const badge = getHealthRecordSourceBadge(rec);
            return (
              <div
                key={rec.id}
                className="p-3 rounded-lg border border-border bg-surface-subtle flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-foreground">{rec.date}</span>
                    <span className={`px-1.5 py-0.5 rounded border text-[10px] ${badge.className}`}>
                      {badge.text}
                    </span>
                    {rec.readinessLabel && (
                      <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary text-[10px]">
                        {rec.readinessLabel}
                      </span>
                    )}
                  </div>
                  <div className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-0.5">
                    <span>
                      全天HR: {rec.allDayHrMinBpm ?? '--'}/{rec.allDayHrAvgBpm ?? '--'}/
                      {rec.allDayHrMaxBpm ?? '--'} bpm
                    </span>
                    <span>白天最低: {rec.daytimeMinHrBpm ?? '--'} bpm</span>
                    <span>
                      活力: {rec.resourcesPercent !== null && rec.resourcesPercent !== undefined ? `${rec.resourcesPercent}%` : '--'}
                    </span>
                    <span>
                      HRV: {rec.hrvMs ?? '--'}
                      {rec.hrvBaselineMs !== null && rec.hrvBaselineMs !== undefined
                        ? ` (基线 ${rec.hrvBaselineMs})`
                        : ''}
                    </span>
                    <span>
                      CTL/ATL/TSB: {rec.ctl ?? '--'}/{rec.atl ?? '--'}/{rec.tsb ?? '--'}
                    </span>
                  </div>
                  {rec.notes && <div className="text-[11px] text-muted-foreground">{rec.notes}</div>}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      resetFormForDate(rec.date, rec);
                      setShowForm(true);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border hover:bg-accent"
                  >
                    <Edit3 className="w-3 h-3" />
                    编辑
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const result = await onDeleteRecovery(rec.id);
                      if (!result.success) onNotice?.(result.error || '删除恢复记录失败。', true);
                    }}
                    className="p-1.5 rounded border border-border text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                    title="删除该条状态记录"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
