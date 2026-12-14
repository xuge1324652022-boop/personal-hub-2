import { useShallow } from 'zustand/react/shallow';
/** 装配健康看板、训练详情、手工录入与健康数据状态入口。 */

import { useWatchSync } from '@/features/health/useWatchSync';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Footprints,
  HeartPulse,
  Moon,
  Plus,
  RefreshCw,
  Zap,
} from 'lucide-react';
import type {
  DailyActivityRecord,
  HabitCategory,
  SleepRecord,
  WeightRecord,
  WorkoutGpsTrack,
  WorkoutRecord,
  WorkoutSportType,
} from '@personal-hub/contracts';
import {
  APPLE_MOTION,
  AppleIconBadge,
  AppleSlidingSegmented,
  gsap,
  type SegmentedOption,
  shouldSkipMotion,
  useGSAP,
} from '@/design-system';
import { useAuthStore } from '@/features/auth/authStore';
import { useHealthStore } from '@/features/health/healthStore';
import {
  buildDateRangeList,
  computeDailyActivityTrends,
  computeHabitStats,
  computeSleepRecoveryTrends,
  computeWeightTrends,
  computeWorkoutTrends,
  formatSleepMinutes,
  generateWeeklyHealthReport,
} from '@/features/health/healthAnalytics';
import { computeTrackDurationSeconds, parseGpsTrackFile } from '@/features/health/gpsTrackParser';
import { GpsTrackModal } from '@/features/health/components/GpsTrackModal';
import { WorkoutDetailDrawer } from '@/features/health/components/WorkoutDetailDrawer';
import { AllDayHrTrainingVitalityPanel } from '@/features/health/components/HealthExtendedPanels';
import {
  getHealthRecordSourceBadge,
  parseNullableFloatInput,
  parseNullableIntInput,
  SPORT_LABELS,
} from '@/features/health/components/healthUiUtils';
import { buildHealthDashboard } from '@/features/health/healthDashboardModel';
import { HealthMovementCheckIn, HealthWaterCheckIn } from '@/features/health/components/HealthDailyCheckIns';
import {
  HealthDashboard,
  HealthDisclosure,
  healthViews,
  type HealthView,
} from '@/features/health/components/HealthDashboard';
import { HealthDataStatusModal } from '@/features/health/components/HealthDataStatusModal';
import {
  HealthManualEntryModal,
  HealthQuickGoalModal,
  HealthQuickWeightModal,
} from '@/features/health/components/HealthManualEntryModal';
import { HealthOverviewDisclosures } from '@/features/health/components/HealthOverviewDisclosures';
import { HealthActivityDisclosures } from '@/features/health/components/HealthActivityDisclosures';
import { getLocalIsoDate } from '@/shared/dateTime';

const HEALTH_VIEW_ICONS: Record<HealthView, React.ElementType> = {
  overview: HeartPulse,
  sleep: Moon,
  recovery: Zap,
  activity: Footprints,
  progress: Activity,
};

const HEALTH_SEGMENTED_OPTIONS: SegmentedOption<HealthView>[] = healthViews.map((item) => ({
  value: item.key,
  label: item.label,
  icon: HEALTH_VIEW_ICONS[item.key],
}));

export const HealthPage: React.FC = () => {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const authReady = useAuthStore((state) => state.status !== 'idle' && state.status !== 'loading');
  return <HealthWorkspace key={userId ?? 'guest'} userId={userId} authReady={authReady} />;
};

function HealthWorkspace({ userId, authReady }: { userId: string | null; authReady: boolean }) {
  const {
    activeUserId,
    workouts,
    sleepRecords,
    recoveryRecords,
    dailyActivities,
    weightRecords,
    habits,
    habitLogs,
    healthGoals,
    selectedDaysWindow,
    aiHealthSharingEnabled,
    lastSuuntoSyncAt,
    lastDiagnostics,
    dailyActivitySync,
    cloudSyncStatus,
    lastSyncError,
    suuntoConnection,
    isAuthorizingSuunto,
    isSyncingSuunto,
    suuntoAuthError,
    suuntoSyncMessage,
    localPersistError,
    initializeForUser,
    setSelectedDaysWindow,
    setAiHealthSharingEnabled,
    updateHealthGoals,
    retryLocalPersist,
    connectSuuntoOAuth,
    completeSuuntoCallbackUrl,
    cancelSuuntoAuth,
    disconnectSuunto,
    syncFromSuunto,
    addManualWorkout,
    updateWorkout,
    attachGpsTrackToWorkout,
    deleteWorkout,
    addManualSleep,
    updateSleep,
    deleteSleep,
    upsertDailyActivity,
    deleteDailyActivity,
    resolveDailyActivityConflict,
    upsertRecoveryRecord,
    deleteRecoveryRecord,
    addWeightRecord,
    updateWeightRecord,
    deleteWeightRecord,
    createHabit,
    deleteHabit,
    toggleHabitCheckIn,
  } = useHealthStore(useShallow(state => ({
    activeUserId: state.activeUserId,
    workouts: state.workouts,
    sleepRecords: state.sleepRecords,
    recoveryRecords: state.recoveryRecords,
    dailyActivities: state.dailyActivities,
    weightRecords: state.weightRecords,
    habits: state.habits,
    habitLogs: state.habitLogs,
    healthGoals: state.healthGoals,
    selectedDaysWindow: state.selectedDaysWindow,
    aiHealthSharingEnabled: state.aiHealthSharingEnabled,
    lastSuuntoSyncAt: state.lastSuuntoSyncAt,
    lastDiagnostics: state.lastDiagnostics,
    dailyActivitySync: state.dailyActivitySync,
    cloudSyncStatus: state.cloudSyncStatus,
    lastSyncError: state.lastSyncError,
    suuntoConnection: state.suuntoConnection,
    isAuthorizingSuunto: state.isAuthorizingSuunto,
    isSyncingSuunto: state.isSyncingSuunto,
    suuntoAuthError: state.suuntoAuthError,
    suuntoSyncMessage: state.suuntoSyncMessage,
    localPersistError: state.localPersistError,
    initializeForUser: state.initializeForUser,
    setSelectedDaysWindow: state.setSelectedDaysWindow,
    setAiHealthSharingEnabled: state.setAiHealthSharingEnabled,
    updateHealthGoals: state.updateHealthGoals,
    retryLocalPersist: state.retryLocalPersist,
    connectSuuntoOAuth: state.connectSuuntoOAuth,
    completeSuuntoCallbackUrl: state.completeSuuntoCallbackUrl,
    cancelSuuntoAuth: state.cancelSuuntoAuth,
    disconnectSuunto: state.disconnectSuunto,
    syncFromSuunto: state.syncFromSuunto,
    addManualWorkout: state.addManualWorkout,
    updateWorkout: state.updateWorkout,
    attachGpsTrackToWorkout: state.attachGpsTrackToWorkout,
    deleteWorkout: state.deleteWorkout,
    addManualSleep: state.addManualSleep,
    updateSleep: state.updateSleep,
    deleteSleep: state.deleteSleep,
    upsertDailyActivity: state.upsertDailyActivity,
    deleteDailyActivity: state.deleteDailyActivity,
    resolveDailyActivityConflict: state.resolveDailyActivityConflict,
    upsertRecoveryRecord: state.upsertRecoveryRecord,
    deleteRecoveryRecord: state.deleteRecoveryRecord,
    addWeightRecord: state.addWeightRecord,
    updateWeightRecord: state.updateWeightRecord,
    deleteWeightRecord: state.deleteWeightRecord,
    createHabit: state.createHabit,
    deleteHabit: state.deleteHabit,
    toggleHabitCheckIn: state.toggleHabitCheckIn,
  })));

  useEffect(() => {
    const targetId = userId;
    if (activeUserId !== targetId) {
      initializeForUser(targetId);
    }
  }, [userId, activeUserId, initializeForUser]);

  const [todayDate, setTodayDate] = useState(getLocalIsoDate);
  useEffect(() => {
    let timer: number;
    const refreshDate = () => {
      window.clearTimeout(timer);
      setTodayDate(getLocalIsoDate());
      const midnight = new Date();
      midnight.setHours(24, 0, 0, 0);
      timer = window.setTimeout(refreshDate, midnight.getTime() - Date.now());
    };
    refreshDate();
    window.addEventListener('focus', refreshDate);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', refreshDate);
    };
  }, []);
  const contentRef = useRef<HTMLDivElement>(null);

  const [view, setView] = useState<HealthView>('overview');
  const previousView = useRef(view);
  const [showDataStatus, setShowDataStatus] = useState(false);
  const [recordMenu, setRecordMenu] = useState(false);
  const [recordRecovery, setRecordRecovery] = useState(false);

  // UI 控制状态
  const [showManualCallback, setShowManualCallback] = useState(false);
  const [manualCallbackUrl, setManualCallbackUrl] = useState('');
  const [manualClientId, setManualClientId] = useState('');
  const [showAdvancedClientId, setShowAdvancedClientId] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [expandedWorkoutId, setExpandedWorkoutId] = useState<string | null>(null);
  const [viewingGpsWorkoutId, setViewingGpsWorkoutId] = useState<string | null>(null);
  const [drawerWorkout, setDrawerWorkout] = useState<WorkoutRecord | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [showQuickGoalModal, setShowQuickGoalModal] = useState(false);
  const [showQuickWeightModal, setShowQuickWeightModal] = useState(false);
  const [goalWeeklyHoursInput, setGoalWeeklyHoursInput] = useState('');
  const [goalDailyStepsInput, setGoalDailyStepsInput] = useState('');
  const [showManualWorkoutForm, setShowManualWorkoutForm] = useState(false);
  const [showManualSleepForm, setShowManualSleepForm] = useState(false);
  const [showManualActivityForm, setShowManualActivityForm] = useState(false);

  // 手动/编辑运动表单
  const [editingWorkoutId, setEditingWorkoutId] = useState<string | null>(null);
  const workoutSubmitInFlight = useRef(false);
  const [mwTitle, setMwTitle] = useState('');
  const [mwSport, setMwSport] = useState<WorkoutSportType>('running');
  const [mwDate, setMwDate] = useState(todayDate);
  const [mwDurationMin, setMwDurationMin] = useState('');
  const [mwDistanceKm, setMwDistanceKm] = useState('');
  const [mwAvgHr, setMwAvgHr] = useState('');
  const [mwMaxHr, setMwMaxHr] = useState('');
  const [mwMinHr, setMwMinHr] = useState('');
  const [mwCalories, setMwCalories] = useState('');
  const [mwAscent, setMwAscent] = useState('');
  const [mwTrainingLoad, setMwTrainingLoad] = useState('');
  const [mwIsCommute, setMwIsCommute] = useState(false);
  const [mwPendingTrack, setMwPendingTrack] = useState<WorkoutGpsTrack | null>(null);
  const [mwNotes, setMwNotes] = useState('');
  const [formNotice, setFormNotice] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  const clearFormNotice = () => setFormNotice(null);
  const notifyForm = (
    text: string | null,
    type: 'success' | 'error' | 'info' = 'success'
  ) => {
    if (!text) {
      setFormNotice(null);
      return;
    }
    setFormNotice({ type, text });
  };
  const handlePanelNotice = (message: string | null, isError?: boolean) => {
    notifyForm(message, isError ? 'error' : 'success');
  };
  const handleOpenWorkoutDetail = (workout: WorkoutRecord) => {
    setDrawerWorkout(workout);
    setIsDrawerOpen(true);
  };

  const openQuickGoalModal = () => {
    const defaultHours =
      healthGoals?.weeklyWorkoutMinutesGoal != null
        ? String(Number((healthGoals.weeklyWorkoutMinutesGoal / 60).toFixed(1)))
        : '3.5';
    const defaultSteps =
      healthGoals?.dailyStepsGoal != null ? String(healthGoals.dailyStepsGoal) : '10000';
    setGoalWeeklyHoursInput(defaultHours);
    setGoalDailyStepsInput(defaultSteps);
    setShowQuickGoalModal(true);
  };

  const handleSaveQuickGoals = (e: React.FormEvent) => {
    e.preventDefault();
    const weeklyHours = parseNullableFloatInput(goalWeeklyHoursInput);
    const dailySteps = parseNullableIntInput(goalDailyStepsInput);
    if (Number.isNaN(weeklyHours) || Number.isNaN(dailySteps)) {
      notifyForm('目标数值格式无效，请检查后重试。', 'error');
      return;
    }
    const res = updateHealthGoals({
      weeklyWorkoutMinutesGoal: weeklyHours != null ? Math.round(weeklyHours * 60) : undefined,
      dailyStepsGoal: dailySteps ?? undefined,
    });
    if (res.success) {
      notifyForm('本周健康与运动目标已更新。', 'success');
      setShowQuickGoalModal(false);
    } else {
      notifyForm(res.error || '更新目标失败', 'error');
    }
  };

  const handleRetryLocalPersist = () => {
    const res = retryLocalPersist();
    if (res.success) {
      notifyForm('本机保存重试成功，待保存改动已写入本机存储。', 'success');
    } else {
      notifyForm(res.error || '重试本地保存失败，请清理存储空间后重试。', 'error');
    }
  };
  const guardPersistResult = (
    res: { success: boolean; error?: string },
    fallbackError: string
  ) => {
    if (!res.success) {
      notifyForm(res.error || fallbackError, 'error');
    }
  };
  const runGuardedAction = async (
    promise: Promise<{ success: boolean; error?: string }>,
    fallbackError: string
  ) => {
    guardPersistResult(await promise, fallbackError);
  };

  // 手动/编辑睡眠表单
  const [editingSleepId, setEditingSleepId] = useState<string | null>(null);
  const [msDate, setMsDate] = useState(todayDate);
  const [msIsNap, setMsIsNap] = useState(false);
  const [msDurationMinutes, setMsDurationMinutes] = useState('');
  const [msDeepMin, setMsDeepMin] = useState('');
  const [msRemMin, setMsRemMin] = useState('');
  const [msLightMin, setMsLightMin] = useState('');
  const [msAwakeMin, setMsAwakeMin] = useState('');
  const [msScore, setMsScore] = useState('');
  const [msHrv, setMsHrv] = useState('');
  const [msAvgHr, setMsAvgHr] = useState('');
  const [msMinHr, setMsMinHr] = useState('');
  const [msQuality, setMsQuality] = useState('');
  const [msNotes, setMsNotes] = useState('');

  // 每日活动补录与编辑表单
  const [editingActivityId, setEditingActivityId] = useState<string | undefined>(undefined);
  const [daDate, setDaDate] = useState(todayDate);
  const [daSteps, setDaSteps] = useState('');
  const [daCalories, setDaCalories] = useState('');
  const [daStepsGoal, setDaStepsGoal] = useState('');
  const [daCaloriesGoal, setDaCaloriesGoal] = useState('');
  const [daCommuteMin, setDaCommuteMin] = useState('');
  const [daCommuteDistKm, setDaCommuteDistKm] = useState('');
  const [daNotes, setDaNotes] = useState('');

  // 体重表单
  const [editingWeightId, setEditingWeightId] = useState<string | null>(null);
  const [weightDate, setWeightDate] = useState(todayDate);
  const [weightInput, setWeightInput] = useState('');
  const [bodyFatInput, setBodyFatInput] = useState('');
  const [weightNotes, setWeightNotes] = useState('');

  // 习惯表单
  const [habitName, setHabitName] = useState('');
  const [habitCategory, setHabitCategory] = useState<HabitCategory>('exercise');
  const [habitTarget, setHabitTarget] = useState('5');

  // 确定性趋势聚合
  const workoutTrends = useMemo(
    () => computeWorkoutTrends(workouts, selectedDaysWindow, todayDate),
    [workouts, selectedDaysWindow, todayDate]
  );
  const sleepTrends = useMemo(
    () =>
      computeSleepRecoveryTrends(
        sleepRecords,
        recoveryRecords,
        selectedDaysWindow,
        todayDate
      ),
    [sleepRecords, recoveryRecords, selectedDaysWindow, todayDate]
  );
  const dailyActivityTrends = useMemo(
    () => computeDailyActivityTrends(dailyActivities, selectedDaysWindow, todayDate),
    [dailyActivities, selectedDaysWindow, todayDate]
  );
  const weightTrends = useMemo(
    () => computeWeightTrends(weightRecords, selectedDaysWindow, todayDate),
    [weightRecords, selectedDaysWindow, todayDate]
  );
  const habitStats = useMemo(
    () => computeHabitStats(habits, habitLogs, selectedDaysWindow, todayDate),
    [habits, habitLogs, selectedDaysWindow, todayDate]
  );
  const weeklyReport = useMemo(
    () =>
      generateWeeklyHealthReport({
        workouts,
        sleepRecords,
        recoveryRecords,
        weightRecords,
        habits,
        habitLogs,
        todayDate,
      }),
    [workouts, sleepRecords, recoveryRecords, weightRecords, habits, habitLogs, todayDate]
  );

  const recent7Dates = useMemo(() => buildDateRangeList(todayDate, 7), [todayDate]);

  const handleConnectAndSync = async () => {
    clearFormNotice();
    const res = await connectSuuntoOAuth({
      manualClientId: manualClientId.trim() || undefined,
    });
    if (res.success) {
      const syncRes = await syncFromSuunto({ days: 30, todayIsoDate: todayDate });
      if (!syncRes.success && syncRes.error) {
        notifyForm(syncRes.error, 'error');
      }
    }
  };

  const handleManualCallbackSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCallbackUrl.trim()) return;
    const res = await completeSuuntoCallbackUrl(manualCallbackUrl.trim());
    if (res.success) {
      setManualCallbackUrl('');
      setShowManualCallback(false);
      const syncRes = await syncFromSuunto({ days: 30, todayIsoDate: todayDate });
      if (!syncRes.success && syncRes.error) {
        notifyForm(syncRes.error, 'error');
      }
    }
  };

  const resetWorkoutForm = () => {
    setEditingWorkoutId(null);
    setMwTitle('');
    setMwSport('running');
    setMwDate(todayDate);
    setMwDurationMin('');
    setMwDistanceKm('');
    setMwAvgHr('');
    setMwMaxHr('');
    setMwMinHr('');
    setMwCalories('');
    setMwAscent('');
    setMwTrainingLoad('');
    setMwIsCommute(false);
    setMwPendingTrack(null);
    setMwNotes('');
  };

  const startEditWorkout = (w: WorkoutRecord) => {
    setEditingWorkoutId(w.id);
    setMwTitle(w.title);
    setMwSport(w.sportType);
    setMwDate(w.localDate);
    setMwDurationMin(
      w.durationSec !== null && w.durationSec !== undefined
        ? String(Number((w.durationSec / 60).toFixed(1)))
        : ''
    );
    setMwDistanceKm(
      w.distanceMeters !== null && w.distanceMeters !== undefined
        ? String(Number((w.distanceMeters / 1000).toFixed(2)))
        : ''
    );
    setMwAvgHr(w.avgHrBpm !== null && w.avgHrBpm !== undefined ? String(w.avgHrBpm) : '');
    setMwMaxHr(w.maxHrBpm !== null && w.maxHrBpm !== undefined ? String(w.maxHrBpm) : '');
    setMwMinHr(w.minHrBpm !== null && w.minHrBpm !== undefined ? String(w.minHrBpm) : '');
    setMwCalories(
      w.caloriesKcal !== null && w.caloriesKcal !== undefined ? String(w.caloriesKcal) : ''
    );
    setMwAscent(
      w.ascentMeters !== null && w.ascentMeters !== undefined ? String(w.ascentMeters) : ''
    );
    setMwTrainingLoad(
      w.trainingLoad !== null && w.trainingLoad !== undefined ? String(w.trainingLoad) : ''
    );
    setMwIsCommute(Boolean(w.isCommute));
    setMwPendingTrack(w.gpsTrack ?? null);
    setMwNotes(w.notes || '');
    setShowManualWorkoutForm(true);
  };

  const handleImportGpsIntoForm = async (file: File) => {
    clearFormNotice();
    const content = await file.text();
    const parsed = parseGpsTrackFile({ fileName: file.name, content });
    if (!parsed.success) {
      notifyForm((parsed as { error: string }).error, 'error');
      return;
    }
    const track = parsed.track;
    setMwPendingTrack(track);
    setMwDistanceKm(String(Number((track.distanceMeters / 1000).toFixed(2))));
    if (track.elevationGainMeters !== null && track.elevationGainMeters !== undefined) {
      setMwAscent(String(track.elevationGainMeters));
    }
    const durSec = computeTrackDurationSeconds(track);
    if (durSec !== null && durSec > 0) {
      setMwDurationMin(String(Math.max(1, Math.round(durSec / 60))));
    }
    if (track.startedAt && /^\d{4}-\d{2}-\d{2}/.test(track.startedAt)) {
      setMwDate(track.startedAt.slice(0, 10));
    }
    if (!mwTitle.trim()) {
      setMwTitle(file.name.replace(/\.[^.]+$/, ''));
    }
    setShowManualWorkoutForm(true);
    notifyForm(
      `已解析轨迹 ${track.fileName}（${track.pointCount} 点，${(track.distanceMeters / 1000).toFixed(2)} km），确认信息后点击保存即可入库。`,
      'info'
    );
  };

  const handleAttachGpsFileToExistingWorkout = async (workoutId: string, file: File) => {
    clearFormNotice();
    const content = await file.text();
    const parsed = parseGpsTrackFile({ fileName: file.name, content });
    if (!parsed.success) {
      notifyForm((parsed as { error: string }).error, 'error');
      return;
    }
    const res = await attachGpsTrackToWorkout(workoutId, parsed.track);
    if (!res.success) {
      notifyForm(res.error || '关联 GPS 轨迹失败', 'error');
      return;
    }
    notifyForm(
      `已为运动记录关联 GPS 轨迹：${parsed.track.fileName}（${parsed.track.pointCount} 点）。`,
      'success'
    );
    setViewingGpsWorkoutId(workoutId);
  };

  const handleManualWorkoutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (workoutSubmitInFlight.current) return;
    clearFormNotice();
    const durationMinutes = parseNullableFloatInput(mwDurationMin);
    const distanceKm = parseNullableFloatInput(mwDistanceKm);
    const avgHrBpm = parseNullableIntInput(mwAvgHr);
    const maxHrBpm = parseNullableIntInput(mwMaxHr);
    const minHrBpm = parseNullableIntInput(mwMinHr);
    const caloriesKcal = parseNullableFloatInput(mwCalories);
    const ascentMeters = parseNullableFloatInput(mwAscent);
    const trainingLoad = parseNullableFloatInput(mwTrainingLoad);

    if (
      [
        durationMinutes,
        distanceKm,
        avgHrBpm,
        maxHrBpm,
        minHrBpm,
        caloriesKcal,
        ascentMeters,
        trainingLoad,
      ].some((n) => Number.isNaN(n))
    ) {
      notifyForm('运动数值输入格式无效，请检查后重试。', 'error');
      return;
    }

    const payload = {
      sportType: mwSport,
      title: mwTitle.trim() || `${SPORT_LABELS[mwSport]} · ${mwDate}`,
      localDate: mwDate,
      durationMinutes,
      distanceKm,
      avgHrBpm,
      maxHrBpm,
      minHrBpm,
      caloriesKcal,
      ascentMeters,
      trainingLoad,
      isCommute: mwIsCommute,
      gpsTrack: mwPendingTrack,
      notes: mwNotes,
    };

    const wasEditing = Boolean(editingWorkoutId);
    workoutSubmitInFlight.current = true;
    const res = await (editingWorkoutId
      ? updateWorkout(editingWorkoutId, payload)
      : addManualWorkout(payload)
    ).finally(() => {
      workoutSubmitInFlight.current = false;
    });

    if (!res.success) {
      if (!editingWorkoutId && res.record) {
        setEditingWorkoutId(res.record.id);
      }
      notifyForm(
        !editingWorkoutId && res.record
          ? `${res.error || '保存运动记录失败'}。本次录入已暂存，请重试本地保存。`
          : res.error || '保存运动记录失败',
        'error'
      );
      return;
    }
    resetWorkoutForm();
    setShowManualWorkoutForm(false);
    notifyForm(wasEditing ? '运动记录已更新。' : '运动记录已保存。', 'success');
  };

  const resetSleepForm = () => {
    setEditingSleepId(null);
    setMsDate(todayDate);
    setMsIsNap(false);
    setMsDurationMinutes('');
    setMsDeepMin('');
    setMsRemMin('');
    setMsLightMin('');
    setMsAwakeMin('');
    setMsScore('');
    setMsHrv('');
    setMsAvgHr('');
    setMsMinHr('');
    setMsQuality('');
    setMsNotes('');
  };

  const startEditSleep = (s: SleepRecord) => {
    setEditingSleepId(s.id);
    setMsDate(s.date);
    setMsIsNap(Boolean(s.isNap));
    setMsDurationMinutes(
      s.durationMinutes !== null && s.durationMinutes !== undefined ? String(s.durationMinutes) : ''
    );
    setMsDeepMin(
      s.deepSleepMinutes !== null && s.deepSleepMinutes !== undefined
        ? String(s.deepSleepMinutes)
        : ''
    );
    setMsRemMin(
      s.remSleepMinutes !== null && s.remSleepMinutes !== undefined ? String(s.remSleepMinutes) : ''
    );
    setMsLightMin(
      s.lightSleepMinutes !== null && s.lightSleepMinutes !== undefined
        ? String(s.lightSleepMinutes)
        : ''
    );
    setMsAwakeMin(
      s.awakeMinutes !== null && s.awakeMinutes !== undefined ? String(s.awakeMinutes) : ''
    );
    setMsScore(s.sleepScore !== null && s.sleepScore !== undefined ? String(s.sleepScore) : '');
    setMsHrv(s.hrvMs !== null && s.hrvMs !== undefined ? String(s.hrvMs) : '');
    setMsAvgHr(s.avgHrBpm !== null && s.avgHrBpm !== undefined ? String(s.avgHrBpm) : '');
    setMsMinHr(s.minHrBpm !== null && s.minHrBpm !== undefined ? String(s.minHrBpm) : '');
    setMsQuality(s.quality !== null && s.quality !== undefined ? String(s.quality) : '');
    setMsNotes(s.notes || '');
    setShowManualSleepForm(true);
  };

  const handleManualSleepSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFormNotice();
    const durationMinutes = parseNullableIntInput(msDurationMinutes);
    const deepSleepMinutes = parseNullableIntInput(msDeepMin);
    const remSleepMinutes = parseNullableIntInput(msRemMin);
    const lightSleepMinutes = parseNullableIntInput(msLightMin);
    const awakeMinutes = parseNullableIntInput(msAwakeMin);
    const sleepScore = parseNullableFloatInput(msScore);
    const hrvMs = parseNullableFloatInput(msHrv);
    const avgHrBpm = parseNullableFloatInput(msAvgHr);
    const minHrBpm = parseNullableFloatInput(msMinHr);
    const quality = parseNullableIntInput(msQuality);

    if (
      [
        durationMinutes,
        deepSleepMinutes,
        remSleepMinutes,
        lightSleepMinutes,
        awakeMinutes,
        sleepScore,
        hrvMs,
        avgHrBpm,
        minHrBpm,
        quality,
      ].some((n) => Number.isNaN(n))
    ) {
      notifyForm('睡眠或心率数值格式无效，请检查后重试。', 'error');
      return;
    }

    if (
      [
        durationMinutes,
        deepSleepMinutes,
        remSleepMinutes,
        lightSleepMinutes,
        awakeMinutes,
        sleepScore,
        hrvMs,
        avgHrBpm,
        minHrBpm,
        quality,
      ].every((value) => value === null) &&
      !msNotes.trim()
    ) {
      notifyForm('请至少填写一项睡眠数据或备注。', 'error');
      return;
    }

    const payload = {
      date: msDate,
      isNap: msIsNap,
      durationMinutes,
      deepSleepMinutes,
      remSleepMinutes,
      lightSleepMinutes,
      awakeMinutes,
      sleepScore,
      hrvMs,
      avgHrBpm,
      minHrBpm,
      quality,
      notes: msNotes,
    };

    const wasEditing = Boolean(editingSleepId);
    const res = editingSleepId
      ? await updateSleep(editingSleepId, payload)
      : await addManualSleep(payload);

    if (!res.success) {
      if (!editingSleepId && res.record) {
        setEditingSleepId(res.record.id);
      }
      notifyForm(res.error || '保存睡眠记录失败', 'error');
      return;
    }
    resetSleepForm();
    setShowManualSleepForm(false);
    notifyForm(wasEditing ? '睡眠记录已修订。' : '睡眠记录已保存。', 'success');
  };

  const resetDailyActivityForm = (targetDate: string, existing?: DailyActivityRecord) => {
    setEditingActivityId(existing?.id);
    setDaDate(existing?.date || targetDate);
    setDaSteps(
      existing?.steps !== null && existing?.steps !== undefined ? String(existing.steps) : ''
    );
    setDaCalories(
      existing?.caloriesKcal !== null && existing?.caloriesKcal !== undefined
        ? String(existing.caloriesKcal)
        : ''
    );
    setDaStepsGoal(
      existing?.stepsGoal !== null && existing?.stepsGoal !== undefined
        ? String(existing.stepsGoal)
        : ''
    );
    setDaCaloriesGoal(
      existing?.caloriesGoalKcal !== null && existing?.caloriesGoalKcal !== undefined
        ? String(existing.caloriesGoalKcal)
        : ''
    );
    setDaCommuteMin(
      existing?.commuteMinutes !== null && existing?.commuteMinutes !== undefined
        ? String(existing.commuteMinutes)
        : ''
    );
    setDaCommuteDistKm(
      existing?.commuteDistanceKm !== null && existing?.commuteDistanceKm !== undefined
        ? String(existing.commuteDistanceKm)
        : ''
    );
    setDaNotes(existing?.notes || '');
  };

  const handleDailyActivitySubmit = (e: React.FormEvent) => {
    e.preventDefault();
    clearFormNotice();
    const steps = parseNullableIntInput(daSteps);
    const caloriesKcal = parseNullableFloatInput(daCalories);
    const stepsGoal = parseNullableIntInput(daStepsGoal);
    const caloriesGoalKcal = parseNullableFloatInput(daCaloriesGoal);
    const commuteMinutes = parseNullableFloatInput(daCommuteMin);
    const commuteDistanceKm = parseNullableFloatInput(daCommuteDistKm);

    if (
      [steps, caloriesKcal, stepsGoal, caloriesGoalKcal, commuteMinutes, commuteDistanceKm].some(
        (n) => Number.isNaN(n)
      )
    ) {
      notifyForm('每日活动数字格式无效，请检查（未测量请留空）。', 'error');
      return;
    }

    const res = upsertDailyActivity({
      id: editingActivityId,
      date: daDate,
      steps,
      caloriesKcal,
      stepsGoal,
      caloriesGoalKcal,
      commuteMinutes,
      commuteDistanceKm,
      notes: daNotes,
    });
    if (!res.success) {
      if (!editingActivityId && res.record) {
        setEditingActivityId(res.record.id);
      }
      notifyForm(res.error || '保存每日活动失败', 'error');
      return;
    }
    setShowManualActivityForm(false);
    setEditingActivityId(undefined);
    notifyForm(`已保存 ${daDate} 的步数、热量与通勤记录（仅保存在本机）。`, 'success');
  };

  const startEditWeight = (wt: WeightRecord) => {
    setEditingWeightId(wt.id);
    setWeightDate(wt.localDate);
    setWeightInput(String(wt.weightKg));
    setBodyFatInput(
      wt.bodyFatPercent !== null && wt.bodyFatPercent !== undefined ? String(wt.bodyFatPercent) : ''
    );
    setWeightNotes(wt.notes || '');
  };

  const handleWeightSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFormNotice();
    const val = Number(weightInput);
    if (!Number.isFinite(val)) {
      notifyForm('请输入合法的体重数字（kg）', 'error');
      return;
    }
    const bf = parseNullableFloatInput(bodyFatInput);
    if (Number.isNaN(bf)) {
      notifyForm('请输入合法的体脂百分比或留空', 'error');
      return;
    }
    const wasEditing = Boolean(editingWeightId);
    const res = editingWeightId
      ? await updateWeightRecord(editingWeightId, {
          weightKg: val,
          bodyFatPercent: bf,
          measuredAt: `${weightDate}T08:00:00.000Z`,
          notes: weightNotes,
        })
      : await addWeightRecord({
          weightKg: val,
          bodyFatPercent: bf,
          measuredAt: `${weightDate}T08:00:00.000Z`,
          notes: weightNotes,
        });
    if (!res.success) {
      if (!editingWeightId && res.record) {
        setEditingWeightId(res.record.id);
      }
      notifyForm(res.error || '记录体重失败', 'error');
      return;
    }
    setEditingWeightId(null);
    setWeightDate(todayDate);
    setWeightInput('');
    setBodyFatInput('');
    setWeightNotes('');
    notifyForm(wasEditing ? '体重记录已更新。' : '体重记录已保存。', 'success');
  };

  const viewingGpsWorkout = useMemo(
    () =>
      viewingGpsWorkoutId ? workouts.find((w) => w.id === viewingGpsWorkoutId) ?? null : null,
    [viewingGpsWorkoutId, workouts]
  );

  const handleCreateHabit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFormNotice();
    const res = await createHabit({
      name: habitName,
      category: habitCategory,
      targetPerWeek: Number(habitTarget) || 7,
    });
    if (!res.success) {
      notifyForm(res.error || '创建习惯失败', 'error');
      return;
    }
    setHabitName('');
  };

  const windowStartDate = workoutTrends.startDate;
  const visibleWorkouts = useMemo(
    () => workouts.filter((w) => w.localDate >= windowStartDate && w.localDate <= todayDate),
    [workouts, windowStartDate, todayDate]
  );
  const monthStartDate = buildDateRangeList(todayDate, 30)[0];
  const hasMonthWorkouts =
    selectedDaysWindow === 7 &&
    workouts.some(
      (workout) => workout.localDate >= monthStartDate && workout.localDate < windowStartDate
    );

  const dashboard = useMemo(
    () =>
      buildHealthDashboard({
        today: todayDate,
        sleep: sleepRecords,
        recovery: recoveryRecords,
        activity: dailyActivities,
        workouts,
      }),
    [todayDate, sleepRecords, recoveryRecords, dailyActivities, workouts]
  );

  const refreshHealth = async () => {
    clearFormNotice();
    const result = await syncFromSuunto({ days: 30, todayIsoDate: todayDate });
    if (!result.success) notifyForm('同步失败，已保留本机记录。打开数据状态可查看详情。', 'error');
  };
  const closeEntry = () => {
    setRecordMenu(false);
    setRecordRecovery(false);
    setShowManualWorkoutForm(false);
    setShowManualSleepForm(false);
    setShowManualActivityForm(false);
  };
  const accountReady = authReady && activeUserId === userId;
  const watch = useWatchSync(accountReady ? userId : null);
  const lastSyncTime = lastSuuntoSyncAt ? new Date(lastSuuntoSyncAt) : null;
  const lastSyncText =
    lastSyncTime && Number.isFinite(lastSyncTime.getTime())
      ? lastSyncTime.toLocaleString('zh-CN', {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : null;
  const syncLabel = isSyncingSuunto
    ? '同步中…'
    : suuntoAuthError
    ? '同步异常'
    : lastSyncText
    ? '上次同步 ' + lastSyncText
    : suuntoConnection.isConnected
    ? '已连接，待同步'
    : watch.connected ? 'Strava · ' + watch.message : '未连接';
  function refreshConnectedWatches() {
    if (suuntoConnection.isConnected) void refreshHealth();
    if (watch.connected) void watch.run('sync');
    if (!suuntoConnection.isConnected && !watch.connected) setShowDataStatus(true);
  }
  const hasEntry =
    recordMenu ||
    recordRecovery ||
    showManualWorkoutForm ||
    showManualSleepForm ||
    showManualActivityForm;

  // 首次入场由模块舞台处理，只有切换健康子页时才播放此动画。
  useGSAP(
    () => {
      const changed = previousView.current !== view;
      previousView.current = view;
      if (!changed || !contentRef.current || !accountReady || shouldSkipMotion()) return;
      gsap.fromTo(
        contentRef.current,
        { opacity: 0.84 },
        {
          opacity: 1,
          duration: 0.16,
          ease: APPLE_MOTION.easeOut,
          clearProps: 'opacity',
        }
      );
    },
    { scope: contentRef, dependencies: [view, accountReady], revertOnUpdate: true }
  );

  return (
    <div className="health-page" data-view={view}>
      <header data-gsap-item className="health-heading">
        <div className="flex items-center gap-3.5">
          <AppleIconBadge
            icon={HeartPulse}
            gradient="linear-gradient(180deg, #FF5E7E 0%, #FF2D55 100%)"
            size="lg"
          />
          <div>
            <h1>
              {view === 'overview'
                ? '健康总览'
                : healthViews.find((option) => option.key === view)?.label}
            </h1>
            <p>
              <time dateTime={dashboard.today}>{dashboard.today}</time> · 数据源 Suunto{watch.connected ? ' / Strava' : ''} / 手动记录
            </p>
          </div>
        </div>
        <div className="health-header-actions">
          <button
            type="button"
            className="health-button apple-pressable"
            onClick={() => setShowDataStatus(true)}
            data-testid="health-data-status"
          >
            <span
              className="health-sync-dot"
              data-synced={Boolean(lastSyncText) && !suuntoAuthError}
              aria-hidden="true"
            />
            {syncLabel}
          </button>
          <button
            type="button"
            className="health-button apple-pressable"
            disabled={!accountReady || isSyncingSuunto}
            onClick={() =>
              refreshConnectedWatches()
            }
          >
            <RefreshCw
              size={15}
              className={isSyncingSuunto ? 'animate-spin' : undefined}
              aria-hidden="true"
            />
            刷新
          </button>
          <button
            type="button"
            className="health-primary apple-pressable"
            disabled={!accountReady}
            onClick={() => setRecordMenu(true)}
          >
            <Plus size={17} aria-hidden="true" />
            记录健康状态
          </button>
        </div>
      </header>

      <div data-gsap-item className="mb-4">
        <AppleSlidingSegmented
          options={HEALTH_SEGMENTED_OPTIONS}
          value={view}
          onChange={(next) => setView(next)}
          ariaLabel="健康视图"
        />
      </div>

      <div ref={contentRef} className="health-content">
        {formNotice && (
          <p
            className="health-banner"
            role={formNotice.type === 'error' ? 'alert' : 'status'}
            data-testid={formNotice.type === 'error' ? 'health-error-message' : undefined}
          >
            {formNotice.text}
          </p>
        )}
        {suuntoAuthError && !showDataStatus && !formNotice && (
          <p className="health-banner" role="status">
            {lastSyncText
              ? '连接或同步异常，当前显示本机缓存（' + lastSyncText + '）。'
              : '连接或同步异常。打开数据状态可查看详情。'}
          </p>
        )}
        {localPersistError && !showDataStatus && (
          <div className="health-banner" role="alert">
            本机保存失败。
            <button type="button" className="health-button ml-2" onClick={handleRetryLocalPersist}>
              重试保存
            </button>
          </div>
        )}

        {!accountReady ? (
          <div className="health-metrics" role="status" aria-label="正在读取健康记录">
            {[0, 1, 2, 3].map((item) => (
              <div className="health-panel health-skeleton animate-pulse" key={item} />
            ))}
          </div>
        ) : (
          <>
            {view === 'activity' && <div className="health-check-ins">
              <HealthWaterCheckIn userId={userId} today={todayDate} />
              <HealthMovementCheckIn
                workouts={dashboard.getDay(todayDate).workouts}
                isConnected={suuntoConnection.isConnected || watch.connected}
                isSyncing={isSyncingSuunto}
                onSync={() => refreshConnectedWatches()}
              />
            </div>}
            <HealthDashboard
              onView={(next) => {
                setView(next);
                document.querySelector('.health-page')?.scrollIntoView({ block: 'start' });
              }}
              view={view}
              data={dashboard}
              goals={healthGoals}
              days={selectedDaysWindow}
              setDays={setSelectedDaysWindow}
              onViewTrack={(workout) => setViewingGpsWorkoutId(workout.id)}
              onOpenWorkoutDetail={handleOpenWorkoutDetail}
              onOpenDataStatus={() => setShowDataStatus(true)}
              onOpenRecordMenu={() => setRecordMenu(true)}
              onEditGoals={openQuickGoalModal}
              onQuickRecordWeight={() => {
                setWeightDate(todayDate);
                setWeightInput('');
                setBodyFatInput('');
                setWeightNotes('');
                setShowQuickWeightModal(true);
              }}
              onQuickRecordHabit={() => {
                const el = document.querySelector(
                  '.health-disclosure:has(.health-habits-panel), .health-disclosure'
                ) as HTMLDetailsElement | null;
                if (el) el.open = true;
                document.querySelector('.health-habits-panel')?.scrollIntoView({ behavior: 'smooth' });
              }}
            />

            {view === 'sleep' && (
              <HealthDisclosure title="睡眠历史">{() => (<>
                {sleepRecords.length === 0 && <p className="health-empty">暂无睡眠记录</p>}
                {sleepRecords
                  .slice()
                  .sort((a, b) => b.date.localeCompare(a.date))
                  .map((record) => (
                    <div key={record.id} className="health-history-row">
                      <span>
                        <strong>{record.date}</strong> · {record.isNap ? '小睡' : '主睡眠'} ·{' '}
                        {getHealthRecordSourceBadge(record).text}
                      </span>
                      <span>
                        {record.durationMinutes == null
                          ? '未提供时长'
                          : formatSleepMinutes(record.durationMinutes)}
                      </span>
                      <div>
                        {record.source === 'manual' ? (
                          <>
                            <button
                              className="health-button"
                              type="button"
                              onClick={() => startEditSleep(record)}
                            >
                              编辑
                            </button>
                            <button
                              className="health-button"
                              type="button"
                              onClick={() =>
                                void runGuardedAction(deleteSleep(record.id), '删除睡眠记录失败')
                              }
                            >
                              删除
                            </button>
                          </>
                        ) : (
                          <button
                            className="health-button"
                            type="button"
                            onClick={() => {
                              resetSleepForm();
                              setMsDate(record.date);
                              setShowManualSleepForm(true);
                            }}
                          >
                            补录
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
              </>)}</HealthDisclosure>
            )}

            {view === 'recovery' && (
              <HealthDisclosure title="训练负荷、全天心率与活力">{() => (<>
                <AllDayHrTrainingVitalityPanel
                  todayDate={todayDate}
                  recoveryRecords={recoveryRecords}
                  sleepTrends={sleepTrends}
                  onUpsertRecovery={upsertRecoveryRecord}
                  onDeleteRecovery={deleteRecoveryRecord}
                  onNotice={handlePanelNotice}
                />
              </>)}</HealthDisclosure>
            )}

            {view === 'activity' && (
              <HealthActivityDisclosures
                selectedDaysWindow={selectedDaysWindow}
                setSelectedDaysWindow={setSelectedDaysWindow}
                visibleWorkouts={visibleWorkouts}
                hasMonthWorkouts={hasMonthWorkouts}
                expandedWorkoutId={expandedWorkoutId}
                setExpandedWorkoutId={setExpandedWorkoutId}
                showManualWorkoutForm={showManualWorkoutForm}
                editingWorkoutId={editingWorkoutId}
                dailyActivities={dailyActivities}
                onImportNewGpsFile={(file) => {
                  resetWorkoutForm();
                  void handleImportGpsIntoForm(file);
                }}
                onToggleManualWorkoutForm={() => {
                  if (showManualWorkoutForm && editingWorkoutId) {
                    resetWorkoutForm();
                    return;
                  }
                  if (!showManualWorkoutForm) resetWorkoutForm();
                  setShowManualWorkoutForm(!showManualWorkoutForm);
                }}
                onViewGpsWorkout={(id) => setViewingGpsWorkoutId(id)}
                onAttachGpsFileToWorkout={(id, file) =>
                  void handleAttachGpsFileToExistingWorkout(id, file)
                }
                onStartEditWorkout={startEditWorkout}
                onDeleteWorkout={(id) =>
                  void runGuardedAction(deleteWorkout(id), '删除运动记录失败')
                }
                onEditOrAddDailyActivity={(date, existing) => {
                  resetDailyActivityForm(date, existing);
                  setShowManualActivityForm(true);
                }}
                onDeleteDailyActivity={(id) =>
                  guardPersistResult(deleteDailyActivity(id), '删除活动记录失败')
                }
              />
            )}

            {view === 'overview' && (
              <HealthOverviewDisclosures
                selectedDaysWindow={selectedDaysWindow}
                todayDate={todayDate}
                workoutTrends={workoutTrends}
                sleepTrends={sleepTrends}
                dailyActivityTrends={dailyActivityTrends}
                weightTrends={weightTrends}
                weightRecords={weightRecords}
                habitStats={habitStats}
                habitLogs={habitLogs}
                recent7Dates={recent7Dates}
                weeklyReport={weeklyReport}
                healthGoals={healthGoals}
                aiHealthSharingEnabled={aiHealthSharingEnabled}
                onToggleAiHealthSharing={(checked) =>
                  guardPersistResult(
                    setAiHealthSharingEnabled(checked),
                    '保存 AI 隐私共享开关至本机失败'
                  )
                }
                onUpdateGoals={updateHealthGoals}
                onPanelNotice={handlePanelNotice}
                editingWeightId={editingWeightId}
                weightDate={weightDate}
                setWeightDate={setWeightDate}
                weightInput={weightInput}
                setWeightInput={setWeightInput}
                bodyFatInput={bodyFatInput}
                setBodyFatInput={setBodyFatInput}
                weightNotes={weightNotes}
                setWeightNotes={setWeightNotes}
                onSubmitWeight={handleWeightSubmit}
                onCancelEditWeight={() => {
                  setEditingWeightId(null);
                  setWeightDate(todayDate);
                  setWeightInput('');
                  setBodyFatInput('');
                  setWeightNotes('');
                }}
                onStartEditWeight={startEditWeight}
                onDeleteWeight={(id) =>
                  void runGuardedAction(deleteWeightRecord(id), '删除体重记录失败')
                }
                habitName={habitName}
                setHabitName={setHabitName}
                habitCategory={habitCategory}
                setHabitCategory={setHabitCategory}
                habitTarget={habitTarget}
                setHabitTarget={setHabitTarget}
                onCreateHabit={handleCreateHabit}
                onToggleHabitCheckIn={(habitId, date, isMakeup) =>
                  void runGuardedAction(
                    toggleHabitCheckIn(habitId, date),
                    isMakeup ? '保存习惯补卡失败' : '保存习惯打卡失败'
                  )
                }
                onDeleteHabit={(habitId) =>
                  void runGuardedAction(deleteHabit(habitId), '删除习惯失败')
                }
              />
            )}
          </>
        )}
      </div>

      {accountReady && showDataStatus && (
        <HealthDataStatusModal watch={watch}
          close={() => setShowDataStatus(false)}
          suuntoConnection={suuntoConnection}
          isAuthorizingSuunto={isAuthorizingSuunto}
          isSyncingSuunto={isSyncingSuunto}
          lastSuuntoSyncAt={lastSuuntoSyncAt}
          cloudSyncStatus={cloudSyncStatus}
          lastSyncError={lastSyncError}
          localPersistError={localPersistError}
          suuntoAuthError={suuntoAuthError}
          suuntoSyncMessage={suuntoSyncMessage}
          lastDiagnostics={lastDiagnostics}
          showManualCallback={showManualCallback}
          setShowManualCallback={setShowManualCallback}
          showAdvancedClientId={showAdvancedClientId}
          setShowAdvancedClientId={setShowAdvancedClientId}
          manualClientId={manualClientId}
          setManualClientId={setManualClientId}
          manualCallbackUrl={manualCallbackUrl}
          setManualCallbackUrl={setManualCallbackUrl}
          showDiagnostics={showDiagnostics}
          setShowDiagnostics={setShowDiagnostics}
          onConnectAndSync={() => void handleConnectAndSync()}
          onCancelSuuntoAuth={() => cancelSuuntoAuth()}
          onDisconnectSuunto={() => disconnectSuunto()}
          onSyncNow={async () => {
            clearFormNotice();
            const res = await syncFromSuunto({ days: 30, todayIsoDate: todayDate });
            if (!res.success && res.error) {
              notifyForm(res.error, 'error');
            }
          }}
          onSyncFullHistory={async () => {
            clearFormNotice();
            const res = await useHealthStore.getState().syncAllHistoryFromSuunto({ years: 5 });
            if (!res.success && res.error) {
              notifyForm(res.error, 'error');
            }
          }}
          onRetryLocalPersist={handleRetryLocalPersist}
          dailyActivityConflicts={dailyActivitySync.pending.filter((item) => item.versionConflict)}
          onResolveDailyActivityConflict={async (key, strategy) => {
            clearFormNotice();
            const res = await resolveDailyActivityConflict(key, strategy);
            if (!res.success && res.error) {
              notifyForm(res.error, 'error');
            }
          }}
          onManualCallbackSubmit={handleManualCallbackSubmit}
        />
      )}

      {accountReady && hasEntry && (
        <HealthManualEntryModal
          close={closeEntry}
          formNotice={formNotice}
          recordMenu={recordMenu}
          recordRecovery={recordRecovery}
          showManualWorkoutForm={showManualWorkoutForm}
          showManualSleepForm={showManualSleepForm}
          showManualActivityForm={showManualActivityForm}
          onSelectSleepEntry={() => {
            clearFormNotice();
            setRecordMenu(false);
            resetSleepForm();
            setShowManualSleepForm(true);
          }}
          onSelectActivityEntry={() => {
            clearFormNotice();
            setRecordMenu(false);
            resetDailyActivityForm(todayDate);
            setShowManualActivityForm(true);
          }}
          onSelectWorkoutEntry={() => {
            clearFormNotice();
            setRecordMenu(false);
            resetWorkoutForm();
            setShowManualWorkoutForm(true);
          }}
          onSelectRecoveryEntry={() => {
            clearFormNotice();
            setRecordMenu(false);
            setRecordRecovery(true);
          }}
          todayDate={todayDate}
          recoveryRecords={recoveryRecords}
          sleepTrends={sleepTrends}
          onUpsertRecovery={upsertRecoveryRecord}
          onDeleteRecovery={deleteRecoveryRecord}
          onPanelNotice={handlePanelNotice}
          editingWorkoutId={editingWorkoutId}
          mwPendingTrack={mwPendingTrack}
          mwSport={mwSport}
          setMwSport={setMwSport}
          mwTitle={mwTitle}
          setMwTitle={setMwTitle}
          mwDate={mwDate}
          setMwDate={setMwDate}
          mwDurationMin={mwDurationMin}
          setMwDurationMin={setMwDurationMin}
          mwDistanceKm={mwDistanceKm}
          setMwDistanceKm={setMwDistanceKm}
          mwAvgHr={mwAvgHr}
          setMwAvgHr={setMwAvgHr}
          mwMaxHr={mwMaxHr}
          setMwMaxHr={setMwMaxHr}
          mwMinHr={mwMinHr}
          setMwMinHr={setMwMinHr}
          mwCalories={mwCalories}
          setMwCalories={setMwCalories}
          mwAscent={mwAscent}
          setMwAscent={setMwAscent}
          mwTrainingLoad={mwTrainingLoad}
          setMwTrainingLoad={setMwTrainingLoad}
          mwIsCommute={mwIsCommute}
          setMwIsCommute={setMwIsCommute}
          mwNotes={mwNotes}
          setMwNotes={setMwNotes}
          onImportGpsIntoForm={handleImportGpsIntoForm}
          onCancelWorkoutForm={() => {
            resetWorkoutForm();
            setShowManualWorkoutForm(false);
          }}
          onSubmitWorkoutForm={handleManualWorkoutSubmit}
          editingSleepId={editingSleepId}
          msIsNap={msIsNap}
          setMsIsNap={setMsIsNap}
          msDate={msDate}
          setMsDate={setMsDate}
          msDurationMinutes={msDurationMinutes}
          setMsDurationMinutes={setMsDurationMinutes}
          msScore={msScore}
          setMsScore={setMsScore}
          msHrv={msHrv}
          setMsHrv={setMsHrv}
          msQuality={msQuality}
          setMsQuality={setMsQuality}
          msDeepMin={msDeepMin}
          setMsDeepMin={setMsDeepMin}
          msRemMin={msRemMin}
          setMsRemMin={setMsRemMin}
          msLightMin={msLightMin}
          setMsLightMin={setMsLightMin}
          msAwakeMin={msAwakeMin}
          setMsAwakeMin={setMsAwakeMin}
          msAvgHr={msAvgHr}
          setMsAvgHr={setMsAvgHr}
          msMinHr={msMinHr}
          setMsMinHr={setMsMinHr}
          msNotes={msNotes}
          setMsNotes={setMsNotes}
          onCancelSleepForm={() => {
            resetSleepForm();
            setShowManualSleepForm(false);
          }}
          onSubmitSleepForm={handleManualSleepSubmit}
          daDate={daDate}
          setDaDate={setDaDate}
          daSteps={daSteps}
          setDaSteps={setDaSteps}
          daCalories={daCalories}
          setDaCalories={setDaCalories}
          daStepsGoal={daStepsGoal}
          setDaStepsGoal={setDaStepsGoal}
          daCaloriesGoal={daCaloriesGoal}
          setDaCaloriesGoal={setDaCaloriesGoal}
          daCommuteMin={daCommuteMin}
          setDaCommuteMin={setDaCommuteMin}
          daCommuteDistKm={daCommuteDistKm}
          setDaCommuteDistKm={setDaCommuteDistKm}
          daNotes={daNotes}
          setDaNotes={setDaNotes}
          onResetActivityBlank={() => resetDailyActivityForm(todayDate, undefined)}
          onSubmitActivityForm={handleDailyActivitySubmit}
        />
      )}

      <GpsTrackModal
        workout={viewingGpsWorkout}
        onClose={() => setViewingGpsWorkoutId(null)}
        onReplaceTrackFile={(workoutId, file) =>
          void handleAttachGpsFileToExistingWorkout(workoutId, file)
        }
        persistError={localPersistError}
        onRetryPersist={() => {
          const res = retryLocalPersist();
          if (res.success) {
            notifyForm('本机保存重试成功，待保存改动已写入本机存储。', 'success');
          } else {
            notifyForm(res.error || '重试本地保存失败，请清理存储空间后重试。', 'error');
          }
          return res;
        }}
      />

      <WorkoutDetailDrawer
        workout={drawerWorkout}
        isOpen={isDrawerOpen}
        onClose={() => {
          setIsDrawerOpen(false);
          setDrawerWorkout(null);
        }}
        onViewTrack={(w: WorkoutRecord) => {
          setViewingGpsWorkoutId(w.id);
        }}
        onToggleCommute={async (workoutId, current) => {
          const nextVal = !current;
          const res = await updateWorkout(workoutId, { isCommute: nextVal });
          if (res.success) {
            notifyForm(`已${nextVal ? '标记为' : '取消'}通勤`, 'success');
            setDrawerWorkout((prev) =>
              prev && prev.id === workoutId ? { ...prev, isCommute: nextVal } : prev
            );
          } else {
            notifyForm(res.error || '更新通勤状态失败', 'error');
          }
        }}
        onSaveNotes={async (workoutId, notes) => {
          const res = await updateWorkout(workoutId, { notes });
          if (res.success) {
            notifyForm('备注已保存', 'success');
            setDrawerWorkout((prev) =>
              prev && prev.id === workoutId ? { ...prev, notes } : prev
            );
          } else {
            notifyForm(res.error || '保存备注失败', 'error');
          }
        }}
        onEditWorkout={(w: WorkoutRecord) => {
          setIsDrawerOpen(false);
          startEditWorkout(w);
        }}
      />

      {showQuickGoalModal && (
        <HealthQuickGoalModal
          close={() => setShowQuickGoalModal(false)}
          goalWeeklyHoursInput={goalWeeklyHoursInput}
          setGoalWeeklyHoursInput={setGoalWeeklyHoursInput}
          goalDailyStepsInput={goalDailyStepsInput}
          setGoalDailyStepsInput={setGoalDailyStepsInput}
          onSave={handleSaveQuickGoals}
        />
      )}

      {showQuickWeightModal && (
        <HealthQuickWeightModal
          close={() => setShowQuickWeightModal(false)}
          weightDate={weightDate}
          setWeightDate={setWeightDate}
          weightInput={weightInput}
          setWeightInput={setWeightInput}
          bodyFatInput={bodyFatInput}
          setBodyFatInput={setBodyFatInput}
          weightNotes={weightNotes}
          setWeightNotes={setWeightNotes}
          onSubmit={(e) => {
            void handleWeightSubmit(e);
            setShowQuickWeightModal(false);
          }}
        />
      )}
    </div>
  );
}
