/** 组织健康概览的指标详情与可展开内容。 */

import React from 'react';
import {
  Check,
  Clock,
  Edit3,
  Flame,
  Scale,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  HabitCategory,
  HabitLog,
  HealthGoals,
  WeightRecord,
} from '@personal-hub/contracts';
import type {
  DailyActivityTrendSummary,
  HealthWindowDays,
  SleepRecoveryTrendSummary,
  WorkoutTrendSummary,
} from '@/features/health/healthAnalytics';
import {
  computeHabitStats,
  computeWeightTrends,
  formatPaceSecPerKm,
  generateWeeklyHealthReport,
} from '@/features/health/healthAnalytics';
import { HealthDisclosure } from './HealthDashboard';
import { HealthGoalsAndTrendsPanel } from './HealthExtendedPanels';

const HABIT_CATEGORY_LABELS: Record<HabitCategory, string> = {
  sleep: '作息睡眠',
  exercise: '运动恢复',
  nutrition: '饮食营养',
  mindfulness: '正念专注',
  study: '学习自律',
  custom: '日常习惯',
};

interface HealthOverviewDisclosuresProps {
  selectedDaysWindow: HealthWindowDays;
  todayDate: string;
  workoutTrends: WorkoutTrendSummary;
  sleepTrends: SleepRecoveryTrendSummary;
  dailyActivityTrends: DailyActivityTrendSummary;
  weightTrends: ReturnType<typeof computeWeightTrends>;
  weightRecords: WeightRecord[];
  habitStats: ReturnType<typeof computeHabitStats>;
  habitLogs: HabitLog[];
  recent7Dates: string[];
  weeklyReport: ReturnType<typeof generateWeeklyHealthReport>;
  healthGoals: HealthGoals;
  aiHealthSharingEnabled: boolean;
  onToggleAiHealthSharing: (next: boolean) => void;
  onUpdateGoals: (goals: Partial<HealthGoals>) => { success: boolean; error?: string };
  onPanelNotice: (message: string | null, isError?: boolean) => void;
  // Weight form
  editingWeightId: string | null;
  weightDate: string;
  setWeightDate: (v: string) => void;
  weightInput: string;
  setWeightInput: (v: string) => void;
  bodyFatInput: string;
  setBodyFatInput: (v: string) => void;
  weightNotes: string;
  setWeightNotes: (v: string) => void;
  onSubmitWeight: (e: React.FormEvent) => Promise<void>;
  onCancelEditWeight: () => void;
  onStartEditWeight: (wt: WeightRecord) => void;
  onDeleteWeight: (id: string) => void;
  // Habit form
  habitName: string;
  setHabitName: (v: string) => void;
  habitCategory: HabitCategory;
  setHabitCategory: (v: HabitCategory) => void;
  habitTarget: string;
  setHabitTarget: (v: string) => void;
  onCreateHabit: (e: React.FormEvent) => Promise<void>;
  onToggleHabitCheckIn: (habitId: string, date: string, isMakeup?: boolean) => void;
  onDeleteHabit: (habitId: string) => void;
}

/**
 * 健康模块 · 总览底部扩展折叠面板（个人目标进阶趋势 + 体重 / 习惯打卡 / 每周可解释总结）
 */
export const HealthOverviewDisclosures: React.FC<HealthOverviewDisclosuresProps> = ({
  selectedDaysWindow,
  todayDate,
  workoutTrends,
  sleepTrends,
  dailyActivityTrends,
  weightTrends,
  weightRecords,
  habitStats,
  habitLogs,
  recent7Dates,
  weeklyReport,
  healthGoals,
  aiHealthSharingEnabled,
  onToggleAiHealthSharing,
  onUpdateGoals,
  onPanelNotice,
  editingWeightId,
  weightDate,
  setWeightDate,
  weightInput,
  setWeightInput,
  bodyFatInput,
  setBodyFatInput,
  weightNotes,
  setWeightNotes,
  onSubmitWeight,
  onCancelEditWeight,
  onStartEditWeight,
  onDeleteWeight,
  habitName,
  setHabitName,
  habitCategory,
  setHabitCategory,
  habitTarget,
  setHabitTarget,
  onCreateHabit,
  onToggleHabitCheckIn,
  onDeleteHabit,
}) => {
  const maxBucketDist = Math.max(1, ...workoutTrends.dailyBuckets.map((b) => b.distanceKm));
  const weightSeries = weightTrends.series;
  const minWeight =
    weightSeries.length > 0 ? Math.min(...weightSeries.map((p) => p.weightKg)) - 0.8 : 50;
  const maxWeight =
    weightSeries.length > 0 ? Math.max(...weightSeries.map((p) => p.weightKg)) + 0.8 : 70;
  const weightRange = Math.max(1, maxWeight - minWeight);

  return (
    <>
      <HealthDisclosure title="个人目标与进阶趋势">{() => (<>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 min-w-0">
          {/* 跑步/运动距离柱状图 */}
          <div className="health-panel health-section space-y-3 min-w-0 overflow-hidden">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-foreground">
                  近 {selectedDaysWindow} 天每日运动距离分布（km）
                </h3>
                <p className="text-[11px] text-muted-foreground tabular-nums">
                  总距离 {workoutTrends.totalDistanceKm.toFixed(2)} km · 总耗时{' '}
                  {workoutTrends.totalDurationMinutes} 分钟
                  {workoutTrends.distanceDeltaPercent !== null
                    ? ` · 环比前周期 ${workoutTrends.distanceDeltaPercent >= 0 ? '+' : ''}${workoutTrends.distanceDeltaPercent}%`
                    : ''}
                </p>
              </div>
            </div>

            {workoutTrends.totalWorkouts === 0 ? (
              <div className="health-data-note">
                当前周期暂无运动数据，请授权同步 Suunto 或手动补充记录
              </div>
            ) : (
              <div className="w-full overflow-hidden">
                <svg
                  viewBox="0 0 560 150"
                  className="w-full h-40 block"
                  role="img"
                  aria-label="运动距离趋势柱状图"
                >
                  {workoutTrends.dailyBuckets.map((bucket, idx) => {
                    const count = workoutTrends.dailyBuckets.length;
                    const slotW = 524 / Math.max(1, count);
                    const barW = Math.max(4, Math.min(24, slotW * 0.65));
                    const x = 18 + idx * slotW + (slotW - barW) / 2;
                    const barH =
                      bucket.distanceKm > 0
                        ? Math.max(6, (bucket.distanceKm / maxBucketDist) * 102)
                        : 2;
                    const y = 122 - barH;
                    const showLabel = count <= 10 || idx % 5 === 0 || idx === count - 1;
                    return (
                      <g key={bucket.date}>
                        <rect
                          x={x}
                          y={y}
                          width={barW}
                          height={barH}
                          rx={4}
                          className={
                            bucket.distanceKm > 0
                              ? 'fill-rose-500/85 hover:fill-rose-400 transition-colors'
                              : 'fill-muted'
                          }
                        >
                          <title>
                            {`${bucket.date} · 距离 ${bucket.distanceKm.toFixed(2)} km · ${bucket.durationMin} 分钟${
                              bucket.avgPaceSecPerKm !== null && bucket.avgPaceSecPerKm !== undefined
                                ? ` · 配速 ${formatPaceSecPerKm(bucket.avgPaceSecPerKm)}`
                                : ''
                            }${
                              bucket.avgHrBpm !== null && bucket.avgHrBpm !== undefined
                                ? ` · 心率 ${bucket.avgHrBpm} bpm`
                                : ''
                            }`}
                          </title>
                        </rect>
                        {showLabel && (
                          <text
                            x={x + barW / 2}
                            y={140}
                            textAnchor="middle"
                            className="fill-muted-foreground text-[9px]"
                          >
                            {bucket.shortLabel}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}
          </div>

          {/* 体重趋势折线图 */}
          <div className="health-panel health-section space-y-3 min-w-0 overflow-hidden">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-foreground">
                近 {selectedDaysWindow} 天体重趋势（kg）
              </h3>
              <p className="text-[11px] text-muted-foreground tabular-nums">
                {weightTrends.currentAvgKg !== null
                  ? `周期均值 ${weightTrends.currentAvgKg.toFixed(2)} kg · 记录 ${weightTrends.entryCount} 次`
                  : '记录每次体重后自动生成趋势变化线'}
              </p>
            </div>

            {weightSeries.length === 0 ? (
              <div className="h-40 flex items-center justify-center rounded-xl border border-dashed border-border text-xs text-muted-foreground">
                暂无体重记录，可在下方「体重记录」卡片添加
              </div>
            ) : (
              <div className="w-full overflow-hidden">
                <svg
                  viewBox="0 0 560 154"
                  className="w-full h-40 block"
                  role="img"
                  aria-label="体重变化折线图"
                >
                  {weightSeries.length > 1 && (
                    <polyline
                      fill="none"
                      stroke="#10b981"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      points={weightSeries
                        .map((pt, idx) => {
                          const x =
                            32 + (idx / Math.max(1, weightSeries.length - 1)) * 496;
                          const y = 118 - ((pt.weightKg - minWeight) / weightRange) * 84;
                          return `${x.toFixed(1)},${y.toFixed(1)}`;
                        })
                        .join(' ')}
                    />
                  )}
                  {weightSeries.map((pt, idx) => {
                    const x =
                      weightSeries.length === 1
                        ? 280
                        : 32 + (idx / Math.max(1, weightSeries.length - 1)) * 496;
                    const y = 118 - ((pt.weightKg - minWeight) / weightRange) * 84;
                    return (
                      <g key={`${pt.measuredAt}-${idx}`}>
                        <circle cx={x} cy={y} r={4.5} fill="#10b981">
                          <title>{`${pt.date}: ${pt.weightKg.toFixed(2)} kg`}</title>
                        </circle>
                        {(weightSeries.length <= 8 ||
                          idx === 0 ||
                          idx === weightSeries.length - 1) && (
                          <>
                            <text
                              x={x}
                              y={Math.max(12, y - 9)}
                              textAnchor="middle"
                              className="fill-foreground text-[9px] font-medium"
                            >
                              {pt.weightKg.toFixed(1)}
                            </text>
                            <text
                              x={x}
                              y={142}
                              textAnchor="middle"
                              className="fill-muted-foreground text-[9px]"
                            >
                              {pt.date.slice(5)}
                            </text>
                          </>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}
          </div>
        </div>
        <HealthGoalsAndTrendsPanel
          daysWindow={selectedDaysWindow}
          healthGoals={healthGoals}
          onUpdateGoals={onUpdateGoals}
          workoutTrends={workoutTrends}
          sleepTrends={sleepTrends}
          dailyActivityTrends={dailyActivityTrends}
          onNotice={onPanelNotice}
        />
      </>)}</HealthDisclosure>

      <HealthDisclosure title="体重、习惯与每周回顾">{() => (<>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 min-w-0">
          {/* 体重录入与历史 */}
          <div className="health-panel health-section space-y-4 min-w-0 overflow-hidden">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2 min-w-0">
                <Scale
                  className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0"
                  strokeWidth={1.75}
                />
                <span className="truncate">体重记录（手动测量）</span>
              </h3>
              <span className="text-[11px] text-muted-foreground tabular-nums shrink-0">
                近 {selectedDaysWindow} 天已记 {weightTrends.entryCount} 次
              </span>
            </div>

            <form
              onSubmit={(e) => void onSubmitWeight(e)}
              className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs"
            >
              <input
                type="date"
                value={weightDate}
                onChange={(e) => setWeightDate(e.target.value)}
                className="w-full min-w-0 px-2 py-1.5 rounded-lg border border-border bg-background tabular-nums"
              />
              <input
                type="number"
                step="0.01"
                min="20"
                max="300"
                value={weightInput}
                onChange={(e) => setWeightInput(e.target.value)}
                placeholder="体重 (kg)"
                className="w-full min-w-0 px-2.5 py-1.5 rounded-lg border border-border bg-background"
              />
              <input
                type="number"
                step="0.1"
                min="1"
                max="80"
                value={bodyFatInput}
                onChange={(e) => setBodyFatInput(e.target.value)}
                placeholder="体脂 % (可选)"
                className="w-full min-w-0 px-2.5 py-1.5 rounded-lg border border-border bg-background"
              />
              <input
                type="text"
                value={weightNotes}
                onChange={(e) => setWeightNotes(e.target.value)}
                placeholder="备注（如晨起）"
                className="col-span-2 w-full min-w-0 px-2.5 py-1.5 rounded-lg border border-border bg-background"
              />
              <div className="col-span-2 sm:col-span-1 flex gap-1.5 min-w-0">
                <button
                  type="submit"
                  className="flex-1 h-8 px-3 rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90 transition truncate apple-pressable"
                >
                  {editingWeightId ? '保存修改' : '记录体重'}
                </button>
                {editingWeightId && (
                  <button
                    type="button"
                    onClick={onCancelEditWeight}
                    className="h-8 px-2.5 rounded-lg border border-border hover:bg-surface-subtle transition shrink-0"
                  >
                    取消
                  </button>
                )}
              </div>
            </form>

            {weightRecords.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4 text-center border border-dashed border-border rounded-xl">
                暂无体重记录
              </p>
            ) : (
              <div className="rounded-xl border border-border divide-y divide-border max-h-56 overflow-y-auto text-xs">
                {weightRecords.slice(0, 10).map((wt) => (
                  <div
                    key={wt.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 bg-card hover:bg-surface-subtle/50 transition-colors"
                  >
                    <div className="min-w-0">
                      <span className="font-semibold text-foreground tabular-nums">
                        {wt.weightKg.toFixed(2)} kg
                      </span>
                      {wt.bodyFatPercent !== null && wt.bodyFatPercent !== undefined && (
                        <span className="ml-2 text-muted-foreground tabular-nums">
                          体脂 {wt.bodyFatPercent}%
                        </span>
                      )}
                      {wt.notes && (
                        <span className="ml-2 text-muted-foreground">· {wt.notes}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-muted-foreground shrink-0 tabular-nums">
                      <span>{wt.localDate}</span>
                      <button
                        type="button"
                        onClick={() => onStartEditWeight(wt)}
                        className="p-1 hover:text-primary"
                        title="编辑体重"
                      >
                        <Edit3 className="w-3.5 h-3.5" strokeWidth={1.75} />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteWeight(wt.id)}
                        className="p-1 hover:text-red-600 dark:hover:text-red-400"
                        title="删除"
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 习惯管理与每日打卡 */}
          <div className="health-panel health-section health-habits-panel space-y-4 min-w-0 overflow-hidden">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2 min-w-0">
                <Flame
                  className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0"
                  strokeWidth={1.75}
                />
                <span className="truncate">习惯打卡与连续天数（Streak）</span>
              </h3>
              <span className="text-[11px] text-muted-foreground tabular-nums shrink-0">
                今日 {habitStats.completedTodayCount} / {habitStats.activeHabitCount}
              </span>
            </div>

            <form
              onSubmit={(e) => void onCreateHabit(e)}
              className="grid grid-cols-1 sm:grid-cols-12 gap-2 text-xs"
            >
              <input
                type="text"
                value={habitName}
                onChange={(e) => setHabitName(e.target.value)}
                placeholder="新增习惯名称（如：跑后拉伸）"
                className="sm:col-span-5 w-full min-w-0 px-2.5 py-1.5 rounded-lg border border-border bg-background"
              />
              <select
                value={habitCategory}
                onChange={(e) => setHabitCategory(e.target.value as HabitCategory)}
                className="sm:col-span-3 w-full min-w-0 px-2 py-1.5 rounded-lg border border-border bg-background"
              >
                {Object.entries(HABIT_CATEGORY_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
              <div className="sm:col-span-4 flex gap-1.5 min-w-0">
                <input
                  type="number"
                  min="1"
                  max="7"
                  value={habitTarget}
                  onChange={(e) => setHabitTarget(e.target.value)}
                  title="每周目标天数"
                  className="w-12 shrink-0 px-2 py-1.5 rounded-lg border border-border bg-background tabular-nums"
                />
                <button
                  type="submit"
                  className="flex-1 h-8 px-3 rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90 transition apple-pressable"
                >
                  添加
                </button>
              </div>
            </form>

            {habitStats.habits.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4 text-center border border-dashed border-border rounded-xl">
                暂无日常习惯，添加后支持一键打卡与 7 天视图追踪
              </p>
            ) : (
              <div className="rounded-xl border border-border divide-y divide-border max-h-60 overflow-y-auto text-xs">
                {habitStats.habits.map((item) => (
                  <div
                    key={item.habit.id}
                    className="p-3 bg-card hover:bg-surface-subtle/50 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <button
                          type="button"
                          onClick={() => onToggleHabitCheckIn(item.habit.id, todayDate, false)}
                          className={`w-6 h-6 shrink-0 rounded-md flex items-center justify-center border transition-colors ${
                            item.completedToday
                              ? 'bg-emerald-500 border-emerald-500 text-white'
                              : 'border-border hover:border-primary'
                          }`}
                          title={item.completedToday ? '取消今日打卡' : '完成今日打卡'}
                        >
                          {item.completedToday && <Check className="w-3.5 h-3.5" strokeWidth={2} />}
                        </button>
                        <div className="min-w-0">
                          <div className="font-semibold text-foreground truncate">
                            {item.habit.name}
                          </div>
                          <div className="text-[10px] text-muted-foreground tabular-nums">
                            {HABIT_CATEGORY_LABELS[item.habit.category]} · 连续 {item.currentStreak}{' '}
                            天 · {selectedDaysWindow}天完成率 {item.windowCompletionRate}%
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <div className="flex items-center gap-1">
                          {recent7Dates.map((d) => {
                            const done = habitLogs.some(
                              (l) => l.habitId === item.habit.id && l.logDate === d && l.completed
                            );
                            return (
                              <button
                                key={d}
                                type="button"
                                onClick={() => onToggleHabitCheckIn(item.habit.id, d, true)}
                                title={`${d}: ${done ? '已打卡（点击取消）' : '未打卡（点击补卡）'}`}
                                className={`w-3.5 h-3.5 rounded-sm transition-colors ${
                                  done
                                    ? 'bg-emerald-500'
                                    : 'bg-muted hover:bg-muted-foreground/30'
                                }`}
                              />
                            );
                          })}
                        </div>
                        <button
                          type="button"
                          onClick={() => onDeleteHabit(item.habit.id)}
                          className="p-1 text-muted-foreground hover:text-red-600 dark:hover:text-red-400"
                          title="删除习惯"
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* 可解释每周健康总结 + AI 助手隐私开关 */}
        <div className="health-panel health-section space-y-4 min-w-0 overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-border">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-4 h-4 text-primary shrink-0" strokeWidth={1.75} />
              <h3 className="text-sm font-semibold text-foreground">
                可解释每周运动与作息回顾（{weeklyReport.periodStart} ~ {weeklyReport.periodEnd}）
              </h3>
            </div>
            <label className="inline-flex items-center gap-2 text-xs cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={aiHealthSharingEnabled}
                onChange={(e) => onToggleAiHealthSharing(e.target.checked)}
                className="rounded border-border text-primary focus:ring-primary w-4 h-4"
              />
              <span className="font-medium text-foreground">允许 AI 助手读取健康摘要</span>
            </label>
          </div>

          <div className="text-sm font-medium text-foreground">{weeklyReport.headline}</div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="space-y-1.5 min-w-0">
              <div className="font-semibold text-foreground">数据事实摘要</div>
              <ul className="list-disc pl-4 space-y-1 text-muted-foreground">
                {weeklyReport.highlights.map((h, i) => (
                  <li key={i}>{h}</li>
                ))}
              </ul>
            </div>
            <div className="space-y-1.5 min-w-0">
              <div className="font-semibold text-foreground">参考建议</div>
              <ul className="list-disc pl-4 space-y-1 text-muted-foreground">
                {weeklyReport.suggestions.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-surface-subtle border border-border flex items-start gap-2 text-[11px] text-muted-foreground">
            <ShieldAlert
              className="w-4 h-4 shrink-0 text-amber-700 dark:text-amber-400 mt-0.5"
              strokeWidth={1.75}
            />
            <div className="min-w-0">
              <span>{weeklyReport.disclaimer}</span>
              <span className="ml-1 inline-flex items-center gap-1">
                <Clock className="w-3 h-3 shrink-0" strokeWidth={1.75} />
                每日邮件摘要中的健康模块亦严格默认关闭，可在「自动化规则」页独立决定是否包含。
              </span>
            </div>
          </div>
        </div>
      </>)}</HealthDisclosure>
    </>
  );
};
