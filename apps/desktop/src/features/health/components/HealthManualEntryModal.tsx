/** 提供健康指标的手工录入和字段校验。 */

import React from 'react';
import { MapPin, Upload } from 'lucide-react';
import type { WorkoutGpsTrack, WorkoutSportType } from '@personal-hub/contracts';
import { AllDayHrTrainingVitalityPanel } from './HealthExtendedPanels';
import { SPORT_LABELS } from './healthUiUtils';
import { HealthModal } from './HealthModal';

type VitalityPanelProps = React.ComponentProps<typeof AllDayHrTrainingVitalityPanel>;

interface HealthManualEntryModalProps {
  close: () => void;
  formNotice: { type: 'success' | 'error' | 'info'; text: string } | null;
  recordMenu: boolean;
  recordRecovery: boolean;
  showManualWorkoutForm: boolean;
  showManualSleepForm: boolean;
  showManualActivityForm: boolean;
  onSelectSleepEntry: () => void;
  onSelectActivityEntry: () => void;
  onSelectWorkoutEntry: () => void;
  onSelectRecoveryEntry: () => void;
  // Recovery panel props
  todayDate: string;
  recoveryRecords: VitalityPanelProps['recoveryRecords'];
  sleepTrends: VitalityPanelProps['sleepTrends'];
  onUpsertRecovery: VitalityPanelProps['onUpsertRecovery'];
  onDeleteRecovery: VitalityPanelProps['onDeleteRecovery'];
  onPanelNotice: VitalityPanelProps['onNotice'];
  // Manual workout form props
  editingWorkoutId: string | null;
  mwPendingTrack: WorkoutGpsTrack | null;
  mwSport: WorkoutSportType;
  setMwSport: (v: WorkoutSportType) => void;
  mwTitle: string;
  setMwTitle: (v: string) => void;
  mwDate: string;
  setMwDate: (v: string) => void;
  mwDurationMin: string;
  setMwDurationMin: (v: string) => void;
  mwDistanceKm: string;
  setMwDistanceKm: (v: string) => void;
  mwAvgHr: string;
  setMwAvgHr: (v: string) => void;
  mwMaxHr: string;
  setMwMaxHr: (v: string) => void;
  mwMinHr: string;
  setMwMinHr: (v: string) => void;
  mwCalories: string;
  setMwCalories: (v: string) => void;
  mwAscent: string;
  setMwAscent: (v: string) => void;
  mwTrainingLoad: string;
  setMwTrainingLoad: (v: string) => void;
  mwIsCommute: boolean;
  setMwIsCommute: (v: boolean) => void;
  mwNotes: string;
  setMwNotes: (v: string) => void;
  onImportGpsIntoForm: (file: File) => Promise<void>;
  onCancelWorkoutForm: () => void;
  onSubmitWorkoutForm: (e: React.FormEvent) => Promise<void>;
  // Manual sleep form props
  editingSleepId: string | null;
  msIsNap: boolean;
  setMsIsNap: (v: boolean) => void;
  msDate: string;
  setMsDate: (v: string) => void;
  msDurationMinutes: string;
  setMsDurationMinutes: (v: string) => void;
  msScore: string;
  setMsScore: (v: string) => void;
  msHrv: string;
  setMsHrv: (v: string) => void;
  msQuality: string;
  setMsQuality: (v: string) => void;
  msDeepMin: string;
  setMsDeepMin: (v: string) => void;
  msRemMin: string;
  setMsRemMin: (v: string) => void;
  msLightMin: string;
  setMsLightMin: (v: string) => void;
  msAwakeMin: string;
  setMsAwakeMin: (v: string) => void;
  msAvgHr: string;
  setMsAvgHr: (v: string) => void;
  msMinHr: string;
  setMsMinHr: (v: string) => void;
  msNotes: string;
  setMsNotes: (v: string) => void;
  onCancelSleepForm: () => void;
  onSubmitSleepForm: (e: React.FormEvent) => Promise<void>;
  // Manual activity form props
  daDate: string;
  setDaDate: (v: string) => void;
  daSteps: string;
  setDaSteps: (v: string) => void;
  daCalories: string;
  setDaCalories: (v: string) => void;
  daStepsGoal: string;
  setDaStepsGoal: (v: string) => void;
  daCaloriesGoal: string;
  setDaCaloriesGoal: (v: string) => void;
  daCommuteMin: string;
  setDaCommuteMin: (v: string) => void;
  daCommuteDistKm: string;
  setDaCommuteDistKm: (v: string) => void;
  daNotes: string;
  setDaNotes: (v: string) => void;
  onResetActivityBlank: () => void;
  onSubmitActivityForm: (e: React.FormEvent) => void;
}

/**
 * 健康模块 · 手动记录菜单与四类明细录入模态框（运动 / 睡眠 / 每日活动 / 恢复）
 */
export const HealthManualEntryModal: React.FC<HealthManualEntryModalProps> = (props) => {
  const {
    close,
    formNotice,
    recordMenu,
    recordRecovery,
    showManualWorkoutForm,
    showManualSleepForm,
    showManualActivityForm,
    onSelectSleepEntry,
    onSelectActivityEntry,
    onSelectWorkoutEntry,
    onSelectRecoveryEntry,
    todayDate,
    recoveryRecords,
    sleepTrends,
    onUpsertRecovery,
    onDeleteRecovery,
    onPanelNotice,
    editingWorkoutId,
    mwPendingTrack,
    mwSport,
    setMwSport,
    mwTitle,
    setMwTitle,
    mwDate,
    setMwDate,
    mwDurationMin,
    setMwDurationMin,
    mwDistanceKm,
    setMwDistanceKm,
    mwAvgHr,
    setMwAvgHr,
    mwMaxHr,
    setMwMaxHr,
    mwMinHr,
    setMwMinHr,
    mwCalories,
    setMwCalories,
    mwAscent,
    setMwAscent,
    mwTrainingLoad,
    setMwTrainingLoad,
    mwIsCommute,
    setMwIsCommute,
    mwNotes,
    setMwNotes,
    onImportGpsIntoForm,
    onCancelWorkoutForm,
    onSubmitWorkoutForm,
    editingSleepId,
    msIsNap,
    setMsIsNap,
    msDate,
    setMsDate,
    msDurationMinutes,
    setMsDurationMinutes,
    msScore,
    setMsScore,
    msHrv,
    setMsHrv,
    msQuality,
    setMsQuality,
    msDeepMin,
    setMsDeepMin,
    msRemMin,
    setMsRemMin,
    msLightMin,
    setMsLightMin,
    msAwakeMin,
    setMsAwakeMin,
    msAvgHr,
    setMsAvgHr,
    msMinHr,
    setMsMinHr,
    msNotes,
    setMsNotes,
    onCancelSleepForm,
    onSubmitSleepForm,
    daDate,
    setDaDate,
    daSteps,
    setDaSteps,
    daCalories,
    setDaCalories,
    daStepsGoal,
    setDaStepsGoal,
    daCaloriesGoal,
    setDaCaloriesGoal,
    daCommuteMin,
    setDaCommuteMin,
    daCommuteDistKm,
    setDaCommuteDistKm,
    daNotes,
    setDaNotes,
    onResetActivityBlank,
    onSubmitActivityForm,
  } = props;

  return (
    <HealthModal title="记录健康状态" close={close}>
      {formNotice && (
        <p className="health-banner" role={formNotice.type === 'error' ? 'alert' : 'status'}>
          {formNotice.text}
        </p>
      )}
      {recordMenu &&
        !showManualWorkoutForm &&
        !showManualSleepForm &&
        !showManualActivityForm &&
        !recordRecovery && (
          <div className="health-entry-options">
            <button type="button" className="health-button apple-pressable" onClick={onSelectSleepEntry}>
              记录睡眠
            </button>
            <button type="button" className="health-button apple-pressable" onClick={onSelectActivityEntry}>
              记录每日活动
            </button>
            <button type="button" className="health-button apple-pressable" onClick={onSelectWorkoutEntry}>
              记录运动
            </button>
            <button type="button" className="health-button apple-pressable" onClick={onSelectRecoveryEntry}>
              记录心率、恢复或训练负荷
            </button>
          </div>
        )}
      {recordRecovery && (
        <AllDayHrTrainingVitalityPanel
          initiallyEditing
          todayDate={todayDate}
          recoveryRecords={recoveryRecords}
          sleepTrends={sleepTrends}
          onUpsertRecovery={onUpsertRecovery}
          onDeleteRecovery={onDeleteRecovery}
          onNotice={onPanelNotice}
        />
      )}
      {showManualWorkoutForm && (
        <form
          onSubmit={(e) => void onSubmitWorkoutForm(e)}
          className="p-4 rounded-xl border border-border bg-surface-subtle space-y-3 text-xs"
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-foreground">
              {editingWorkoutId ? '编辑运动记录' : '新增手动运动记录'}
            </span>
            {mwPendingTrack && (
              <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700 dark:text-emerald-400">
                <MapPin className="w-3 h-3" />
                已附带轨迹：{mwPendingTrack.fileName}（{mwPendingTrack.pointCount} 点）
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-muted-foreground mb-1">运动类型</label>
              <select
                data-testid="health-workout-sport-select"
                value={mwSport}
                onChange={(e) => setMwSport(e.target.value as WorkoutSportType)}
                className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background"
              >
                {Object.entries(SPORT_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">标题（可选）</label>
              <input
                data-testid="health-workout-title-input"
                type="text"
                value={mwTitle}
                onChange={(e) => setMwTitle(e.target.value)}
                placeholder="例如：操场 5km 有氧跑"
                className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">日期</label>
              <input
                data-testid="health-workout-date-input"
                type="date"
                value={mwDate}
                onChange={(e) => setMwDate(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">时长（分钟）</label>
              <input
                data-testid="health-workout-duration-input"
                type="number"
                step="0.1"
                min="0"
                value={mwDurationMin}
                onChange={(e) => setMwDurationMin(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">距离（km，可选）</label>
              <input
                data-testid="health-workout-distance-input"
                type="number"
                step="0.01"
                min="0"
                value={mwDistanceKm}
                onChange={(e) => setMwDistanceKm(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">平均心率（bpm）</label>
              <input
                type="number"
                min="20"
                max="260"
                value={mwAvgHr}
                onChange={(e) => setMwAvgHr(e.target.value)}
                placeholder="如 152"
                className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">最高心率（bpm）</label>
              <input
                type="number"
                min="20"
                max="260"
                value={mwMaxHr}
                onChange={(e) => setMwMaxHr(e.target.value)}
                placeholder="可选"
                className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">最低心率（bpm）</label>
              <input
                type="number"
                min="20"
                max="260"
                value={mwMinHr}
                onChange={(e) => setMwMinHr(e.target.value)}
                placeholder="可选"
                className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">消耗热量（kcal）</label>
              <input
                type="number"
                min="0"
                value={mwCalories}
                onChange={(e) => setMwCalories(e.target.value)}
                placeholder="可选"
                className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">累计爬升（m）</label>
              <input
                type="number"
                min="0"
                value={mwAscent}
                onChange={(e) => setMwAscent(e.target.value)}
                placeholder="可选"
                className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">训练负荷 TSS</label>
              <input
                type="number"
                step="0.1"
                value={mwTrainingLoad}
                onChange={(e) => setMwTrainingLoad(e.target.value)}
                placeholder="可选"
                className="w-full px-2.5 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div className="flex items-end pb-1.5">
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={mwIsCommute}
                  onChange={(e) => setMwIsCommute(e.target.checked)}
                  className="rounded border-border text-primary w-4 h-4"
                />
                <span className="font-medium text-foreground">标记为通勤运动</span>
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <input
                type="text"
                value={mwNotes}
                onChange={(e) => setMwNotes(e.target.value)}
                placeholder="备注（可选）"
                className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-md border border-border bg-background"
              />
              <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-border hover:bg-accent cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                {mwPendingTrack ? '更换轨迹文件' : '附带 GPS 轨迹文件'}
                <input
                  type="file"
                  accept=".gpx,.tcx,.geojson,.json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void onImportGpsIntoForm(file);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onCancelWorkoutForm}
                className="px-3 py-1.5 rounded-md border border-border hover:bg-accent"
              >
                取消
              </button>
              <button
                data-testid="health-workout-submit-btn"
                type="submit"
                className="px-3.5 py-1.5 rounded-md bg-primary text-primary-foreground font-medium"
              >
                {editingWorkoutId ? '保存修改' : '保存运动记录'}
              </button>
            </div>
          </div>
        </form>
      )}

      {showManualSleepForm && (
        <form
          onSubmit={(e) => void onSubmitSleepForm(e)}
          className="p-4 rounded-xl border border-border bg-surface-subtle space-y-3 text-xs"
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-foreground">
              {editingSleepId ? '编辑睡眠记录' : '新增睡眠 / 小睡记录'}
            </span>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={msIsNap}
                onChange={(e) => setMsIsNap(e.target.checked)}
                className="rounded border-border text-primary w-3.5 h-3.5"
              />
              <span>日间小睡（不计入夜间主睡眠均值）</span>
            </label>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-2.5">
            <div>
              <label className="block text-muted-foreground mb-1">日期</label>
              <input
                type="date"
                value={msDate}
                onChange={(e) => setMsDate(e.target.value)}
                className="w-full px-2 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">时长（分钟）</label>
              <input
                type="number"
                min="0"
                max="1440"
                value={msDurationMinutes}
                onChange={(e) => setMsDurationMinutes(e.target.value)}
                placeholder="如 450"
                className="w-full px-2 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">睡眠评分（0-100）</label>
              <input
                type="number"
                min="0"
                max="100"
                value={msScore}
                onChange={(e) => setMsScore(e.target.value)}
                placeholder="可选"
                className="w-full px-2 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">夜间 HRV（ms）</label>
              <input
                type="number"
                step="0.1"
                min="0"
                max="400"
                value={msHrv}
                onChange={(e) => setMsHrv(e.target.value)}
                placeholder="可选"
                className="w-full px-2 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">主观质量（1-5）</label>
              <select
                value={msQuality}
                onChange={(e) => setMsQuality(e.target.value)}
                className="w-full px-2 py-1.5 rounded-md border border-border bg-background"
              >
                <option value="5">5 · 精力充沛</option>
                <option value="4">4 · 良好</option>
                <option value="3">3 · 一般</option>
                <option value="2">2 · 较浅</option>
                <option value="1">1 · 欠佳</option>
              </select>
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">深睡（分钟）</label>
              <input
                type="number"
                min="0"
                value={msDeepMin}
                onChange={(e) => setMsDeepMin(e.target.value)}
                placeholder="可选"
                className="w-full px-2 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">REM（分钟）</label>
              <input
                type="number"
                min="0"
                value={msRemMin}
                onChange={(e) => setMsRemMin(e.target.value)}
                placeholder="可选"
                className="w-full px-2 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">浅睡（分钟）</label>
              <input
                type="number"
                min="0"
                value={msLightMin}
                onChange={(e) => setMsLightMin(e.target.value)}
                placeholder="可选"
                className="w-full px-2 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">清醒（分钟）</label>
              <input
                type="number"
                min="0"
                value={msAwakeMin}
                onChange={(e) => setMsAwakeMin(e.target.value)}
                placeholder="可选"
                className="w-full px-2 py-1.5 rounded-md border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1">夜间平均 / 最低心率</label>
              <div className="flex gap-1">
                <input
                  type="number"
                  min="20"
                  max="240"
                  value={msAvgHr}
                  onChange={(e) => setMsAvgHr(e.target.value)}
                  placeholder="均"
                  className="w-1/2 px-1.5 py-1.5 rounded-md border border-border bg-background"
                />
                <input
                  type="number"
                  min="20"
                  max="240"
                  value={msMinHr}
                  onChange={(e) => setMsMinHr(e.target.value)}
                  placeholder="低"
                  className="w-1/2 px-1.5 py-1.5 rounded-md border border-border bg-background"
                />
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 justify-between">
            <input
              type="text"
              value={msNotes}
              onChange={(e) => setMsNotes(e.target.value)}
              placeholder="备注（可选）"
              className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded-md border border-border bg-background"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onCancelSleepForm}
                className="px-3 py-1.5 rounded-md border border-border hover:bg-accent"
              >
                取消
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 rounded-md bg-primary text-primary-foreground font-medium"
              >
                {editingSleepId ? '保存修改' : '保存睡眠记录'}
              </button>
            </div>
          </div>
        </form>
      )}

      {showManualActivityForm && (
        <form
          onSubmit={onSubmitActivityForm}
          className="p-3 rounded-xl border border-border bg-background space-y-2 text-[11px]"
        >
          <div className="grid grid-cols-2 gap-1.5">
            <div>
              <label className="block text-muted-foreground mb-0.5">日期</label>
              <input
                type="date"
                value={daDate}
                onChange={(e) => setDaDate(e.target.value)}
                className="w-full px-1.5 py-1 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-0.5">步数</label>
              <input
                type="number"
                min="0"
                placeholder="步数"
                value={daSteps}
                onChange={(e) => setDaSteps(e.target.value)}
                className="w-full px-1.5 py-1 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-0.5">消耗热量 (kcal)</label>
              <input
                type="number"
                min="0"
                placeholder="kcal"
                value={daCalories}
                onChange={(e) => setDaCalories(e.target.value)}
                className="w-full px-1.5 py-1 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-0.5">当日步数目标</label>
              <input
                type="number"
                min="0"
                placeholder="可选覆盖目标"
                value={daStepsGoal}
                onChange={(e) => setDaStepsGoal(e.target.value)}
                className="w-full px-1.5 py-1 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-0.5">当日热量目标</label>
              <input
                type="number"
                min="0"
                placeholder="可选 kcal"
                value={daCaloriesGoal}
                onChange={(e) => setDaCaloriesGoal(e.target.value)}
                className="w-full px-1.5 py-1 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-0.5">通勤时长 (分)</label>
              <input
                type="number"
                min="0"
                placeholder="分钟"
                value={daCommuteMin}
                onChange={(e) => setDaCommuteMin(e.target.value)}
                className="w-full px-1.5 py-1 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-0.5">通勤距离 (km)</label>
              <input
                type="number"
                min="0"
                step="0.1"
                placeholder="km"
                value={daCommuteDistKm}
                onChange={(e) => setDaCommuteDistKm(e.target.value)}
                className="w-full px-1.5 py-1 rounded border border-border bg-background"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-0.5">备注</label>
              <input
                type="text"
                placeholder="可选"
                value={daNotes}
                onChange={(e) => setDaNotes(e.target.value)}
                className="w-full px-1.5 py-1 rounded border border-border bg-background"
              />
            </div>
          </div>
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={onResetActivityBlank}
              className="px-2 py-1 rounded border border-border hover:bg-accent"
            >
              新建空白
            </button>
            <button
              type="submit"
              className="px-2.5 py-1 rounded bg-primary text-primary-foreground font-medium"
            >
              保存活动
            </button>
          </div>
        </form>
      )}
    </HealthModal>
  );
};

interface HealthQuickGoalModalProps {
  close: () => void;
  goalWeeklyHoursInput: string;
  setGoalWeeklyHoursInput: (v: string) => void;
  goalDailyStepsInput: string;
  setGoalDailyStepsInput: (v: string) => void;
  onSave: (e: React.FormEvent) => void;
}

export const HealthQuickGoalModal: React.FC<HealthQuickGoalModalProps> = ({
  close,
  goalWeeklyHoursInput,
  setGoalWeeklyHoursInput,
  goalDailyStepsInput,
  setGoalDailyStepsInput,
  onSave,
}) => (
  <HealthModal title="修改本周运动与健康目标" close={close}>
    <form onSubmit={onSave} className="space-y-4 text-xs">
      <p className="text-muted-foreground text-xs">
        设定本周的目标参数。首屏的运动进度和达成率将实时基于这些目标计算。
      </p>
      <div className="space-y-3">
        <div>
          <label className="block text-foreground font-medium mb-1">每周运动时长目标（小时）</label>
          <input
            type="number"
            step="0.5"
            min="0.5"
            max="50"
            value={goalWeeklyHoursInput}
            onChange={(e) => setGoalWeeklyHoursInput(e.target.value)}
            placeholder="例如 3.5"
            className="w-full px-3 py-2 rounded-lg border border-border bg-background"
          />
        </div>
        <div>
          <label className="block text-foreground font-medium mb-1">每日步数目标（步）</label>
          <input
            type="number"
            step="500"
            min="1000"
            max="100000"
            value={goalDailyStepsInput}
            onChange={(e) => setGoalDailyStepsInput(e.target.value)}
            placeholder="例如 10000"
            className="w-full px-3 py-2 rounded-lg border border-border bg-background"
          />
        </div>
      </div>
      <div className="flex justify-end gap-2 pt-2 border-t border-border">
        <button
          type="button"
          className="px-3 py-1.5 rounded-lg border border-border hover:bg-surface-subtle"
          onClick={close}
        >
          取消
        </button>
        <button
          type="submit"
          className="px-4 py-1.5 rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90"
        >
          保存目标
        </button>
      </div>
    </form>
  </HealthModal>
);

interface HealthQuickWeightModalProps {
  close: () => void;
  weightDate: string;
  setWeightDate: (v: string) => void;
  weightInput: string;
  setWeightInput: (v: string) => void;
  bodyFatInput: string;
  setBodyFatInput: (v: string) => void;
  weightNotes: string;
  setWeightNotes: (v: string) => void;
  onSubmit: (e: React.FormEvent) => void;
}

export const HealthQuickWeightModal: React.FC<HealthQuickWeightModalProps> = ({
  close,
  weightDate,
  setWeightDate,
  weightInput,
  setWeightInput,
  bodyFatInput,
  setBodyFatInput,
  weightNotes,
  setWeightNotes,
  onSubmit,
}) => (
  <HealthModal title="快捷记录体重" close={close}>
    <form onSubmit={onSubmit} className="space-y-4 text-xs">
      <div className="space-y-3">
        <div>
          <label className="block text-foreground font-medium mb-1">测量日期</label>
          <input
            type="date"
            value={weightDate}
            onChange={(e) => setWeightDate(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-border bg-background"
          />
        </div>
        <div>
          <label className="block text-foreground font-medium mb-1">体重 (kg) *</label>
          <input
            type="number"
            step="0.05"
            min="20"
            max="300"
            required
            value={weightInput}
            onChange={(e) => setWeightInput(e.target.value)}
            placeholder="例如 68.5"
            className="w-full px-3 py-2 rounded-lg border border-border bg-background"
          />
        </div>
        <div>
          <label className="block text-foreground font-medium mb-1">体脂率 %（可选）</label>
          <input
            type="number"
            step="0.1"
            min="1"
            max="70"
            value={bodyFatInput}
            onChange={(e) => setBodyFatInput(e.target.value)}
            placeholder="例如 18.2"
            className="w-full px-3 py-2 rounded-lg border border-border bg-background"
          />
        </div>
        <div>
          <label className="block text-foreground font-medium mb-1">测量备注（可选）</label>
          <input
            type="text"
            value={weightNotes}
            onChange={(e) => setWeightNotes(e.target.value)}
            placeholder="例如 晨起空腹"
            className="w-full px-3 py-2 rounded-lg border border-border bg-background"
          />
        </div>
      </div>
      <div className="flex justify-end gap-2 pt-2 border-t border-border">
        <button
          type="button"
          className="px-3 py-1.5 rounded-lg border border-border hover:bg-surface-subtle"
          onClick={close}
        >
          取消
        </button>
        <button
          type="submit"
          className="px-4 py-1.5 rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90"
        >
          保存体重
        </button>
      </div>
    </form>
  </HealthModal>
);
