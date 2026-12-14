/** 组织运动活动的详细指标和可展开视图。 */

import React from 'react';
import {
  Briefcase,
  Calendar,
  ChevronDown,
  ChevronUp,
  Edit3,
  MapPin,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import type { DailyActivityRecord, WorkoutRecord } from '@personal-hub/contracts';
import type { HealthWindowDays } from '@/features/health/healthAnalytics';
import {
  formatDistanceKm,
  formatDurationSeconds,
  formatPaceSecPerKm,
} from '@/features/health/healthAnalytics';
import {
  getHealthRecordSourceBadge,
  getWorkoutDisplayTitle,
  SPORT_LABELS,
} from './healthUiUtils';
import { HealthDisclosure } from './HealthDashboard';

interface HealthActivityDisclosuresProps {
  selectedDaysWindow: HealthWindowDays;
  setSelectedDaysWindow: (days: HealthWindowDays) => void;
  visibleWorkouts: WorkoutRecord[];
  hasMonthWorkouts: boolean;
  expandedWorkoutId: string | null;
  setExpandedWorkoutId: (id: string | null) => void;
  showManualWorkoutForm: boolean;
  editingWorkoutId: string | null;
  dailyActivities: DailyActivityRecord[];
  onImportNewGpsFile: (file: File) => void;
  onToggleManualWorkoutForm: () => void;
  onViewGpsWorkout: (workoutId: string) => void;
  onAttachGpsFileToWorkout: (workoutId: string, file: File) => void;
  onStartEditWorkout: (workout: WorkoutRecord) => void;
  onDeleteWorkout: (workoutId: string) => void;
  onEditOrAddDailyActivity: (date: string, existing?: DailyActivityRecord) => void;
  onDeleteDailyActivity: (activityId: string) => void;
}

/**
 * 健康模块 · 活动视图下的运动轨迹记录列表与每日活动历史折叠面板
 */
export const HealthActivityDisclosures: React.FC<HealthActivityDisclosuresProps> = ({
  selectedDaysWindow,
  setSelectedDaysWindow,
  visibleWorkouts,
  hasMonthWorkouts,
  expandedWorkoutId,
  setExpandedWorkoutId,
  showManualWorkoutForm,
  editingWorkoutId,
  dailyActivities,
  onImportNewGpsFile,
  onToggleManualWorkoutForm,
  onViewGpsWorkout,
  onAttachGpsFileToWorkout,
  onStartEditWorkout,
  onDeleteWorkout,
  onEditOrAddDailyActivity,
  onDeleteDailyActivity,
}) => {
  return (
    <>
      <HealthDisclosure title="运动记录与轨迹">{() => (<>
        <div className="health-segment" role="group" aria-label="运动记录日期范围">
          {([7, 30] as const).map((days) => (
            <button
              type="button"
              key={days}
              aria-pressed={selectedDaysWindow === days}
              onClick={() => setSelectedDaysWindow(days)}
            >
              {days} 天
            </button>
          ))}
        </div>
        <div className="health-panel health-section space-y-4 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-foreground">
                运动与跑步记录明细（近 {selectedDaysWindow} 天：{visibleWorkouts.length} 条）
              </h3>
              <p className="text-[11px] text-muted-foreground">
                查看运动指标、标记通勤，以及导入或回看 GPX、TCX、GeoJSON 轨迹。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <label className="h-8 inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-border bg-background hover:bg-surface-subtle text-foreground transition cursor-pointer apple-pressable">
                <Upload className="w-3.5 h-3.5" strokeWidth={1.75} />
                导入 GPS 轨迹新建
                <input
                  type="file"
                  accept=".gpx,.tcx,.geojson,.json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onImportNewGpsFile(file);
                    e.target.value = '';
                  }}
                />
              </label>
              <button
                type="button"
                data-testid="health-workout-add-btn"
                onClick={onToggleManualWorkoutForm}
                className="h-8 inline-flex items-center gap-1 px-3 rounded-lg text-xs font-medium border border-border bg-background hover:bg-surface-subtle text-foreground transition apple-pressable"
              >
                <Plus className="w-3.5 h-3.5" strokeWidth={1.75} />
                {showManualWorkoutForm && !editingWorkoutId ? '收起表单' : '手动记录运动'}
              </button>
            </div>
          </div>

          {visibleWorkouts.length === 0 ? (
            <div className="health-data-note">
              近 {selectedDaysWindow} 天暂无运动记录。
              {hasMonthWorkouts && (
                <button
                  type="button"
                  className="health-button ml-2"
                  onClick={() => setSelectedDaysWindow(30)}
                >
                  查看近 30 天运动
                </button>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-border divide-y divide-border overflow-hidden">
              {visibleWorkouts.map((w: WorkoutRecord) => {
                const isExpanded = expandedWorkoutId === w.id;
                const badge = getHealthRecordSourceBadge(w);
                return (
                  <div
                    key={w.id}
                    data-testid="health-workout-item"
                    data-id={w.id}
                    data-workout-id={w.id}
                    className="bg-card p-3.5 space-y-2 hover:bg-surface-subtle/50 transition-colors"
                  >
                    <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2 min-w-0">
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`px-2 py-0.5 rounded border text-[10px] font-medium ${badge.className}`}
                          >
                            {badge.text}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-surface-subtle border border-border text-[10px] font-medium text-foreground">
                            {SPORT_LABELS[w.sportType] || w.rawSportName || w.sportType}
                          </span>
                          {w.isCommute && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 text-[10px] font-medium">
                              <Briefcase className="w-3 h-3" strokeWidth={1.75} />
                              通勤
                            </span>
                          )}
                          {w.gpsTrack && (
                            <button
                              type="button"
                              onClick={() => onViewGpsWorkout(w.id)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-500/10 text-sky-700 dark:text-sky-400 border border-sky-500/20 text-[10px] font-medium hover:bg-sky-500/20 transition"
                            >
                              <MapPin className="w-3 h-3" strokeWidth={1.75} />
                              GPS 轨迹（{w.gpsTrack.pointCount} 点）
                            </button>
                          )}
                          <span
                            data-testid="health-workout-item-title"
                            className="text-sm font-semibold text-foreground"
                          >
                            {getWorkoutDisplayTitle(w)}
                          </span>
                        </div>
                        <div className="text-[11px] text-muted-foreground flex flex-wrap items-center gap-3">
                          <span className="inline-flex items-center gap-1">
                            <Calendar className="w-3 h-3" strokeWidth={1.75} />
                            {new Date(w.startedAt).toLocaleString('zh-CN')}
                          </span>
                          {w.externalId && (
                            <span className="font-mono text-[10px]">ID: {w.externalId}</span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-4 text-xs shrink-0 tabular-nums">
                        <div>
                          <span className="text-muted-foreground text-[10px] block">距离</span>
                          <span className="font-semibold text-foreground">
                            {formatDistanceKm(w.distanceMeters)}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground text-[10px] block">时长</span>
                          <span
                            data-testid="health-workout-item-duration"
                            className="font-semibold text-foreground"
                          >
                            {formatDurationSeconds(w.durationSec)}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground text-[10px] block">配速</span>
                          <span className="font-semibold text-foreground">
                            {formatPaceSecPerKm(w.avgPaceSecPerKm)}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground text-[10px] block">心率</span>
                          <span className="font-semibold text-foreground">
                            {w.avgHrBpm !== null && w.avgHrBpm !== undefined
                              ? `${w.avgHrBpm} bpm`
                              : '--'}
                            {w.maxHrBpm !== null && w.maxHrBpm !== undefined
                              ? ` (峰 ${w.maxHrBpm}`
                              : ''}
                            {w.minHrBpm !== null && w.minHrBpm !== undefined
                              ? `${w.maxHrBpm !== null && w.maxHrBpm !== undefined ? ' / ' : ' ('}低 ${w.minHrBpm}`
                              : ''}
                            {(w.maxHrBpm !== null && w.maxHrBpm !== undefined) ||
                            (w.minHrBpm !== null && w.minHrBpm !== undefined)
                              ? ')'
                              : ''}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground text-[10px] block">热量</span>
                          <span className="font-semibold text-foreground">
                            {w.caloriesKcal !== null && w.caloriesKcal !== undefined
                              ? `${w.caloriesKcal} kcal`
                              : '--'}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground text-[10px] block">爬升</span>
                          <span className="font-semibold text-foreground">
                            {w.ascentMeters !== null && w.ascentMeters !== undefined
                              ? `${w.ascentMeters} m`
                              : '--'}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground text-[10px] block">TSS</span>
                          <span className="font-semibold text-foreground">
                            {w.trainingLoad !== null && w.trainingLoad !== undefined
                              ? `${w.trainingLoad}`
                              : '--'}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5">
                          {w.gpsTrack ? (
                            <button
                              type="button"
                              onClick={() => onViewGpsWorkout(w.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-sky-500/40 text-sky-700 dark:text-sky-400 hover:bg-sky-500/10 text-[11px]"
                              title="回看 GPS 运动轨迹"
                            >
                              <MapPin className="w-3 h-3" />
                              回看轨迹
                            </button>
                          ) : (
                            <label
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border hover:bg-accent text-muted-foreground text-[11px] cursor-pointer"
                              title="为该运动导入 GPX、TCX 或 GeoJSON 轨迹"
                            >
                              <Upload className="w-3 h-3" />
                              导入轨迹
                              <input
                                type="file"
                                accept=".gpx,.tcx,.geojson,.json"
                                className="hidden"
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  if (file) onAttachGpsFileToWorkout(w.id, file);
                                  e.target.value = '';
                                }}
                              />
                            </label>
                          )}
                          <button
                            type="button"
                            data-testid="health-workout-edit-btn"
                            onClick={() => onStartEditWorkout(w)}
                            className="p-1.5 rounded border border-border hover:bg-accent text-muted-foreground"
                            title="编辑运动指标或标记通勤"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          {w.rawMetrics && (
                            <button
                              type="button"
                              onClick={() => setExpandedWorkoutId(isExpanded ? null : w.id)}
                              className="p-1.5 rounded border border-border hover:bg-accent text-muted-foreground"
                              title="核对 Suunto MCP 原始指标"
                            >
                              {isExpanded ? (
                                <ChevronUp className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onDeleteWorkout(w.id)}
                            className="p-1.5 rounded border border-border hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 text-muted-foreground"
                            title="删除记录"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>

                    {isExpanded && w.rawMetrics && (
                      <pre className="p-2.5 rounded bg-muted/60 text-[10px] font-mono text-muted-foreground overflow-x-auto max-h-48">
                        {JSON.stringify(w.rawMetrics, null, 2)}
                      </pre>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </>)}</HealthDisclosure>

      <HealthDisclosure title="每日活动历史">{() => (<>
        {dailyActivities.length === 0 && <p className="health-empty">暂无每日活动记录</p>}
        {dailyActivities
          .slice()
          .sort((a, b) => b.date.localeCompare(a.date))
          .map((record) => (
            <div key={record.id} className="health-history-row">
              <span>
                <strong>{record.date}</strong> · {getHealthRecordSourceBadge(record).text}
              </span>
              <span>
                {[
                  record.steps != null ? record.steps.toLocaleString('zh-CN') + ' 步' : null,
                  record.caloriesKcal != null ? record.caloriesKcal + ' kcal' : null,
                  record.commuteMinutes != null ? '通勤 ' + record.commuteMinutes + ' 分钟' : null,
                ]
                  .filter(Boolean)
                  .join(' · ') || '本日暂无记录数据'}
              </span>
              <div>
                <button
                  className="health-button"
                  type="button"
                  onClick={() =>
                    onEditOrAddDailyActivity(
                      record.date,
                      record.source === 'manual' ? record : undefined
                    )
                  }
                >
                  {record.source === 'manual' ? '编辑' : '补录'}
                </button>
                {record.source === 'manual' && (
                  <button
                    className="health-button"
                    type="button"
                    onClick={() => onDeleteDailyActivity(record.id)}
                  >
                    删除
                  </button>
                )}
              </div>
            </div>
          ))}
      </>)}</HealthDisclosure>
    </>
  );
};
