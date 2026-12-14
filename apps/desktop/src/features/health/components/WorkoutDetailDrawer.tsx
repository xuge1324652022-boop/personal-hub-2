/** 展示训练明细、轨迹、时长和运动指标。 */

import React, { useMemo, useState, useEffect } from 'react';
import {
  Activity,
  Bike,
  Briefcase,
  ChevronDown,
  ChevronUp,
  Dumbbell,
  Footprints,
  Heart,
  HelpCircle,
  Info,
  MapPin,
  Mountain,
  Timer,
  Waves,
  X,
  Zap,
} from 'lucide-react';
import type { WorkoutRecord, WorkoutSportType } from '@personal-hub/contracts';
import { buildTrackProjection } from '../trackProjection';
import {
  formatDistanceKm,
  formatDurationSeconds,
  formatPaceSecPerKm,
} from '@/features/health/healthAnalytics';
import {
  getHealthRecordSourceBadge,
  getWorkoutDisplayTitle,
  getWorkoutDurationAnalysis,
} from './healthUiUtils';

interface WorkoutDetailDrawerProps {
  workout: WorkoutRecord | null;
  isOpen: boolean;
  onClose: () => void;
  onViewTrack?: (workout: WorkoutRecord) => void;
  onToggleCommute?: (workoutId: string, current: boolean) => void;
  onSaveNotes?: (workoutId: string, notes: string) => Promise<void>;
  onEditWorkout?: (workout: WorkoutRecord) => void;
}

const SPORT_ICONS: Record<WorkoutSportType, React.ElementType> = {
  running: Footprints,
  trail_running: Mountain,
  treadmill: Footprints,
  cycling: Bike,
  swimming: Waves,
  walking: Footprints,
  hiking: MapPin,
  mountaineering: Mountain,
  strength: Dumbbell,
  other: Activity,
};

export const WorkoutDetailDrawer: React.FC<WorkoutDetailDrawerProps> = ({
  workout,
  isOpen,
  onClose,
  onToggleCommute,
  onSaveNotes,
  onEditWorkout,
}) => {
  const [showRawJson, setShowRawJson] = useState(false);
  const [notesEditing, setNotesEditing] = useState(false);
  const [notesText, setNotesText] = useState(workout?.notes || '');
  const [isSavingNotes, setIsSavingNotes] = useState(false);
  const [prevWorkout, setPrevWorkout] = useState(workout);

  if (prevWorkout !== workout) {
    setPrevWorkout(workout);
    if (workout) {
      setNotesText(workout.notes || '');
      setNotesEditing(false);
      setShowRawJson(false);
    }
  }

  // 按 Esc 键关闭抽屉
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const analysis = useMemo(() => {
    if (!workout) return null;
    return getWorkoutDurationAnalysis(workout);
  }, [workout]);

  const gpsTrack = workout?.gpsTrack;
  const routeGeo = useMemo(() => {
    if (!gpsTrack) return null;
    return buildTrackProjection(gpsTrack.points, 580, 220, 20);
  }, [gpsTrack]);

  if (!isOpen || !workout || !analysis) return null;

  const SportIcon = SPORT_ICONS[workout.sportType] || Activity;
  const sourceBadge = getHealthRecordSourceBadge(workout);

  const handleSaveNotesClick = async () => {
    if (!onSaveNotes) return;
    setIsSavingNotes(true);
    try {
      await onSaveNotes(workout.id, notesText.trim());
      setNotesEditing(false);
    } finally {
      setIsSavingNotes(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-hidden flex justify-end" role="dialog" aria-modal="true" aria-labelledby="workout-drawer-title">
      {/* 遮罩背景（淡入动效） */}
      <div
        className="fixed inset-0 bg-neutral-900/40 dark:bg-black/60 backdrop-blur-xs transition-opacity duration-200"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* 抽屉主容器（自右向左平滑滑入 200ms） */}
      <div className="relative w-full max-w-xl bg-white dark:bg-neutral-900 shadow-2xl h-full flex flex-col z-10 overflow-hidden border-l border-neutral-200 dark:border-neutral-800 animate-in slide-in-from-right duration-200">
        {/* 顶部标题栏 */}
        <header className="p-4 sm:px-6 border-b border-neutral-200 dark:border-neutral-800 bg-neutral-50/80 dark:bg-neutral-950/80 backdrop-blur sticky top-0 z-10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-primary-100 dark:bg-primary-950/60 text-primary-700 dark:text-primary-300 flex items-center justify-center shrink-0">
              <SportIcon size={20} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 id="workout-drawer-title" className="text-base font-bold text-neutral-900 dark:text-neutral-100 truncate">
                  {getWorkoutDisplayTitle(workout)}
                </h2>
                <span className={`px-2 py-0.5 rounded text-[10px] font-medium border ${sourceBadge.className}`}>
                  {sourceBadge.text}
                </span>
                {workout.isCommute && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 text-[10px] font-medium">
                    <Briefcase size={12} />
                    通勤
                  </span>
                )}
              </div>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5 flex items-center gap-2">
                <span>{new Date(workout.startedAt).toLocaleString('zh-CN')}</span>
                {workout.externalId && <span className="font-mono text-[10px] opacity-70">ID: {workout.externalId}</span>}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            {onEditWorkout && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onEditWorkout(workout);
                }}
                className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition"
              >
                编辑
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition"
              aria-label="关闭详情"
            >
              <X size={18} />
            </button>
          </div>
        </header>

        {/* 抽屉滚动内容 */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
          {/* 长时间暂停智能解释横幅（完美回应用户对于 10小时/2.63km 的困惑） */}
          {analysis.hasLongPause && (
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 text-amber-800 dark:text-amber-200 text-xs space-y-1">
              <div className="flex items-center gap-1.5 font-semibold">
                <Info size={14} className="text-amber-600 dark:text-amber-400 shrink-0" />
                <span>包含长时间暂停（已在周统计与平均速度中校准）</span>
              </div>
              <p className="text-neutral-600 dark:text-neutral-300 leading-relaxed text-[11px]">
                该条记录总历时为 <strong>{formatDurationSeconds(analysis.elapsedDurationSec)}</strong>，其中包含 <strong>{formatDurationSeconds(analysis.pauseDurationSec)}</strong> 的长时间暂停或待机。实际运动时间为 <strong>{formatDurationSeconds(analysis.displayDurationSec)}</strong>。平均速度已采用实际运动时间计算，周统计亦不计入暂停耗时。
              </p>
            </div>
          )}

          {/* 核心指标矩阵卡片 */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 rounded-xl bg-neutral-50 dark:bg-neutral-800/60 border border-neutral-200/70 dark:border-neutral-800">
              <span className="text-[11px] text-neutral-500 block mb-0.5">实际运动时间</span>
              <span className="text-base font-bold text-neutral-900 dark:text-neutral-100 tabular-nums">
                {formatDurationSeconds(analysis.displayDurationSec) || '—'}
              </span>
            </div>

            <div className="p-3 rounded-xl bg-neutral-50 dark:bg-neutral-800/60 border border-neutral-200/70 dark:border-neutral-800">
              <span className="text-[11px] text-neutral-500 block mb-0.5">运动距离</span>
              <span className="text-base font-bold text-neutral-900 dark:text-neutral-100 tabular-nums">
                {formatDistanceKm(workout.distanceMeters) || '—'}
              </span>
            </div>

            <div className="p-3 rounded-xl bg-neutral-50 dark:bg-neutral-800/60 border border-neutral-200/70 dark:border-neutral-800">
              <span className="text-[11px] text-neutral-500 block mb-0.5">平均速度</span>
              <span className="text-base font-bold text-neutral-900 dark:text-neutral-100 tabular-nums">
                {analysis.speedKmPerHour != null ? `${analysis.speedKmPerHour} km/h` : '—'}
              </span>
              <span className="text-[9px] text-neutral-400 block mt-0.5">{analysis.speedBasisText}</span>
            </div>

            <div className="p-3 rounded-xl bg-neutral-50 dark:bg-neutral-800/60 border border-neutral-200/70 dark:border-neutral-800">
              <span className="text-[11px] text-neutral-500 block mb-0.5">平均配速</span>
              <span className="text-base font-bold text-neutral-900 dark:text-neutral-100 tabular-nums">
                {formatPaceSecPerKm(workout.avgPaceSecPerKm) || '—'}
              </span>
            </div>
          </div>

          {/* 耗时透析卡片（区分总历时、实际运动、暂停时间） */}
          <div className="p-4 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 space-y-3">
            <h3 className="text-xs font-semibold text-neutral-700 dark:text-neutral-300 flex items-center gap-1.5">
              <Timer size={14} className="text-primary-600" />
              耗时构成拆解（核对 Suunto 原始字段）
            </h3>
            <div className="grid grid-cols-3 gap-2 text-center text-xs">
              <div className="p-2.5 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-100 dark:border-neutral-800/80">
                <span className="text-[10px] text-neutral-400 block">实际运动耗时</span>
                <strong className="text-sm text-emerald-600 dark:text-emerald-400">
                  {formatDurationSeconds(analysis.displayDurationSec) || '—'}
                </strong>
              </div>
              <div className="p-2.5 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-100 dark:border-neutral-800/80">
                <span className="text-[10px] text-neutral-400 block">总历时 (Elapsed)</span>
                <strong className="text-sm text-neutral-800 dark:text-neutral-200">
                  {formatDurationSeconds(analysis.elapsedDurationSec || analysis.displayDurationSec) || '—'}
                </strong>
              </div>
              <div className="p-2.5 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-100 dark:border-neutral-800/80">
                <span className="text-[10px] text-neutral-400 block">暂停/待机时长</span>
                <strong className={`text-sm ${analysis.pauseDurationSec && analysis.pauseDurationSec > 600 ? 'text-amber-600' : 'text-neutral-500'}`}>
                  {formatDurationSeconds(analysis.pauseDurationSec) || '0 秒'}
                </strong>
              </div>
            </div>
          </div>

          {/* 生理与负荷卡片 */}
          <div className="p-4 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 space-y-3">
            <h3 className="text-xs font-semibold text-neutral-700 dark:text-neutral-300 flex items-center gap-1.5">
              <Heart size={14} className="text-rose-500" />
              心率与训练负荷
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <span className="text-[10px] text-neutral-400 block">平均心率</span>
                <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                  {workout.avgHrBpm ? `${workout.avgHrBpm} bpm` : '—'}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-neutral-400 block">心率极值</span>
                <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                  {workout.maxHrBpm || workout.minHrBpm ? `${workout.maxHrBpm ?? '—'} / ${workout.minHrBpm ?? '—'} bpm` : '—'}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-neutral-400 block">卡路里消耗</span>
                <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                  {workout.caloriesKcal != null ? `${workout.caloriesKcal} kcal` : '—'}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-neutral-400 block">训练负荷 (TSS)</span>
                <span className="font-semibold text-neutral-800 dark:text-neutral-200 flex items-center gap-1">
                  <Zap size={12} className="text-amber-500 fill-amber-500" />
                  {workout.trainingLoad != null ? workout.trainingLoad : '—'}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-neutral-400 block">累计爬升</span>
                <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                  {workout.ascentMeters != null ? `${workout.ascentMeters} 米` : '—'}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-neutral-400 block">总步数</span>
                <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                  {workout.stepCount != null ? `${workout.stepCount.toLocaleString('zh-CN')} 步` : '—'}
                </span>
              </div>
            </div>
          </div>

          {/* GPS 地图与轨迹区域（有轨迹渲染 SVG 地图，无轨迹友好展示室内运动） */}
          <div className="p-4 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-neutral-700 dark:text-neutral-300 flex items-center gap-1.5">
                <MapPin size={14} className="text-sky-500" />
                运动轨迹与地图
              </h3>
              {workout.gpsTrack && (
                <span className="text-[10px] text-neutral-400 font-mono">
                  {workout.gpsTrack.pointCount} 个 GPS 采样点
                </span>
              )}
            </div>

            {workout.gpsTrack && routeGeo ? (
              <div className="space-y-2">
                <div className="w-full bg-neutral-900 rounded-xl overflow-hidden p-3 shadow-inner">
                  <svg viewBox="0 0 580 220" className="w-full h-44 block" role="img" aria-label="运动轨迹地图">
                    <polyline
                      fill="none"
                      stroke="#38bdf8"
                      strokeWidth="3.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      points={routeGeo.polylinePoints}
                    />
                    {routeGeo.startPoint && (
                      <circle cx={routeGeo.startPoint.x} cy={routeGeo.startPoint.y} r="5.5" fill="#22c55e" stroke="#ffffff" strokeWidth="2" />
                    )}
                    {routeGeo.endPoint && (
                      <circle cx={routeGeo.endPoint.x} cy={routeGeo.endPoint.y} r="5.5" fill="#ef4444" stroke="#ffffff" strokeWidth="2" />
                    )}
                  </svg>
                </div>
                <div className="flex items-center justify-between text-[10px] text-neutral-400 px-1">
                  <span>● 绿色起点 · ● 红色终点</span>
                  <span className="truncate">{routeGeo.boundsText}</span>
                </div>
              </div>
            ) : (
              <div className="p-6 text-center rounded-xl bg-neutral-50 dark:bg-neutral-900/60 border border-dashed border-neutral-200 dark:border-neutral-800 space-y-1">
                <Dumbbell size={24} className="mx-auto text-neutral-400" />
                <p className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                  室内/无 GPS 轨迹记录
                </p>
                <p className="text-[11px] text-neutral-400 max-w-xs mx-auto">
                  该运动在室内器械进行或未开启 GPS 定位，核心生理与心率数据已完整记录。
                </p>
              </div>
            )}
          </div>

          {/* 备注与通勤操作 */}
          <div className="p-4 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
                备注与分类标记
              </h3>
              {onToggleCommute && (
                <button
                  type="button"
                  onClick={() => onToggleCommute(workout.id, Boolean(workout.isCommute))}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition inline-flex items-center gap-1.5 ${
                    workout.isCommute
                      ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30'
                      : 'border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-400 hover:bg-neutral-50 dark:hover:bg-neutral-900'
                  }`}
                >
                  <Briefcase size={12} />
                  {workout.isCommute ? '已标记为通勤（点击取消）' : '标记为通勤'}
                </button>
              )}
            </div>

            {notesEditing ? (
              <div className="space-y-2">
                <textarea
                  value={notesText}
                  onChange={(e) => setNotesText(e.target.value)}
                  placeholder="添加关于本次运动的心得、天气、装备或体感记录..."
                  className="w-full p-2.5 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-xs focus:ring-2 focus:ring-primary-500 focus:outline-none"
                  rows={3}
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setNotesEditing(false)}
                    className="px-3 py-1 rounded-md text-xs border border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-400"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={isSavingNotes}
                    onClick={handleSaveNotesClick}
                    className="px-3 py-1 rounded-md text-xs bg-primary-600 text-white font-medium hover:bg-primary-700 disabled:opacity-50"
                  >
                    {isSavingNotes ? '保存中...' : '保存备注'}
                  </button>
                </div>
              </div>
            ) : (
              <div
                onClick={() => setNotesEditing(true)}
                className="p-3 rounded-lg bg-neutral-50 dark:bg-neutral-900/60 border border-neutral-100 dark:border-neutral-800 text-xs text-neutral-600 dark:text-neutral-400 cursor-pointer hover:border-neutral-300 transition"
                title="点击编辑备注"
              >
                {workout.notes ? (
                  <p className="whitespace-pre-wrap">{workout.notes}</p>
                ) : (
                  <span className="text-neutral-400 italic">暂无备注（点击此处添加运动心得或装备记录）</span>
                )}
              </div>
            )}
          </div>

          {/* Suunto 原始数据核对折叠区（透明溯源） */}
          <div className="border border-neutral-200 dark:border-neutral-800 rounded-xl overflow-hidden bg-white dark:bg-neutral-950">
            <button
              type="button"
              onClick={() => setShowRawJson(!showRawJson)}
              className="w-full p-3.5 flex items-center justify-between text-left text-xs font-semibold text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-900/50 transition"
            >
              <div className="flex items-center gap-1.5">
                <HelpCircle size={14} className="text-neutral-400" />
                <span>核对 Suunto 原始数据字段与单位</span>
              </div>
              {showRawJson ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>

            {showRawJson && (
              <div className="p-4 border-t border-neutral-100 dark:border-neutral-800/80 bg-neutral-50/50 dark:bg-neutral-900/40 space-y-3">
                <p className="text-[11px] text-neutral-500 leading-normal">
                  以下为设备同步上报的原始 JSON 结构。可核对 <code>totalTimeSeconds</code>、<code>movingTime</code>、<code>avgSpeed</code> 及 <code>tss</code> 原始数值。
                </p>
                <pre className="p-3 rounded-lg bg-neutral-950 text-emerald-400 text-[10px] font-mono overflow-x-auto max-h-60">
                  {JSON.stringify(workout.rawMetrics || workout, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
