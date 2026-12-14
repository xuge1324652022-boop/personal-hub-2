import { useShallow } from 'zustand/react/shallow';
/** 组织课表周视图、学期设置、课程操作及本机草稿提交。 */

import { createUuidV4 } from '@/shared/uuid';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useInRouterContext, useLocation, useSearchParams } from 'react-router-dom';
import { AlertCircle, RefreshCw, Sparkles } from 'lucide-react';
import { useScheduleStore } from '../features/schedule/scheduleStore';
import { Course, isValidSemesterStartDate } from '../features/schedule/types';
import { getScheduleNow, resolveAcademicWeekInfo } from '../features/schedule/todaySchedule';
import { ScheduleImportModal } from '../features/schedule/components/ScheduleImportModal';
import { SemesterSettingsModal } from '../features/schedule/components/SemesterSettingsModal';
import { ReplicateWeekModal } from '../features/schedule/components/ReplicateWeekModal';
import { ScheduleToolbar } from '../features/schedule/components/ScheduleToolbar';
import { ScheduleWeekGrid } from '../features/schedule/components/ScheduleWeekGrid';
import {
  ScheduleContextMenuState,
  ScheduleCourseOverlays,
} from '../features/schedule/components/ScheduleCourseOverlays';
import { useAuthStore } from '../features/auth/authStore';

function parsePositiveWeek(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) {
    return raw;
  }
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const parsed = Number(raw.trim());
    if (Number.isInteger(parsed) && parsed >= 1) return parsed;
  }
  return null;
}

const RouterAwareScheduleContent: React.FC<{
  explicitWeekFromRoute: number | null;
  onClearRouteWeek?: () => void;
}> = ({ explicitWeekFromRoute, onClearRouteWeek }) => {
  const { user, status: authStatus } = useAuthStore(useShallow(({ user, status }) => ({ user, status })));
  const {
    semester,
    currentWeek,
    semesterLoaded,
    activeUserId,
    setCurrentWeek,
    resetToCurrentAcademicWeek,
    draftCourses,
    syncStatus,
    isSyncing,
    lastSyncError,
    initializeForUser,
    saveCourseAsDraft,
    removeCourseSingleWeek,
    submitDraftsToCloud,
    getVisibleCoursesForWeek,
    getWeekDaysWithDates,
  } = useScheduleStore(useShallow(state => ({
    semester: state.semester,
    currentWeek: state.currentWeek,
    semesterLoaded: state.semesterLoaded,
    activeUserId: state.activeUserId,
    setCurrentWeek: state.setCurrentWeek,
    resetToCurrentAcademicWeek: state.resetToCurrentAcademicWeek,
    draftCourses: state.draftCourses,
    syncStatus: state.syncStatus,
    isSyncing: state.isSyncing,
    lastSyncError: state.lastSyncError,
    initializeForUser: state.initializeForUser,
    saveCourseAsDraft: state.saveCourseAsDraft,
    removeCourseSingleWeek: state.removeCourseSingleWeek,
    submitDraftsToCloud: state.submitDraftsToCloud,
    getVisibleCoursesForWeek: state.getVisibleCoursesForWeek,
    getWeekDaysWithDates: state.getWeekDaysWithDates,
  })));

  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isSemesterModalOpen, setIsSemesterModalOpen] = useState(false);
  const [isReplicateModalOpen, setIsReplicateModalOpen] = useState(false);
  const [validateSemesterOnOpen, setValidateSemesterOnOpen] = useState(false);
  const [weekDirection, setWeekDirection] = useState<-1 | 0 | 1>(0);

  const [contextMenu, setContextMenu] = useState<ScheduleContextMenuState>({
    isOpen: false,
    x: 0,
    y: 0,
    dayOfWeek: 1,
    course: null,
  });
  const contextMenuRef = useRef<HTMLDivElement>(null);

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [addDayOfWeek, setAddDayOfWeek] = useState<number>(1);
  const [addCourseName, setAddCourseName] = useState<string>('');
  const [addStartTime, setAddStartTime] = useState<string>('08:00');
  const [addEndTime, setAddEndTime] = useState<string>('09:40');
  const [addClassroom, setAddClassroom] = useState<string>('');
  const [addTeacher, setAddTeacher] = useState<string>('');
  const [addError, setAddError] = useState<string>('');

  const [deletingCourseInfo, setDeletingCourseInfo] = useState<{
    course: Course;
    dayOfWeek: number;
  } | null>(null);
  const [isDeletingWeek, setIsDeletingWeek] = useState(false);
  const [deleteWeekError, setDeleteWeekError] = useState<string>('');

  const [editingCourse, setEditingCourse] = useState<Course | null>(null);
  const [viewingCourseDetail, setViewingCourseDetail] = useState<Course | null>(null);
  const [editStartTime, setEditStartTime] = useState<string>('');
  const [editEndTime, setEditEndTime] = useState<string>('');
  const [editScope, setEditScope] = useState<'single' | 'all'>('single');
  const [editError, setEditError] = useState<string>('');

  const currentUserId = user?.id ?? null;
  const isAuthLoading = authStatus === 'loading';

  useEffect(() => {
    if (isAuthLoading) return;
    void initializeForUser(currentUserId, {
      explicitWeek: explicitWeekFromRoute,
      resetToCurrentWeek: explicitWeekFromRoute === null,
    });
  }, [currentUserId, isAuthLoading, explicitWeekFromRoute, initializeForUser]);

  const isSemesterReady =
    !isAuthLoading && semesterLoaded && activeUserId === currentUserId;

  const isStartDateValid = isValidSemesterStartDate(semester.startDate);
  const academicWeekInfo = useMemo(
    () =>
      resolveAcademicWeekInfo(
        semester.startDate,
        semester.totalWeeks || 20,
        semester.timezone,
        getScheduleNow()
      ),
    [semester.startDate, semester.totalWeeks, semester.timezone]
  );

  const daysWithDates = getWeekDaysWithDates(currentWeek);
  const visibleCourses = getVisibleCoursesForWeek(currentWeek);
  const draftCourseIds = useMemo(() => new Set(draftCourses.map((d) => d.id)), [draftCourses]);
  const isCurrentWeekEven = currentWeek % 2 === 0;
  const isViewingDefaultWeek = currentWeek === academicWeekInfo.defaultViewingWeek;

  const handlePrevWeek = useCallback(() => {
    const prev = useScheduleStore.getState().currentWeek;
    if (prev > 1) setWeekDirection(-1);
    setCurrentWeek(prev - 1);
  }, [setCurrentWeek]);

  const handleNextWeek = useCallback(() => {
    const prev = useScheduleStore.getState().currentWeek;
    setWeekDirection(1);
    setCurrentWeek(prev + 1);
  }, [setCurrentWeek]);

  const handleBackToCurrentWeek = useCallback(() => {
    const prev = useScheduleStore.getState().currentWeek;
    const target = academicWeekInfo.defaultViewingWeek;
    setWeekDirection(target > prev ? 1 : target < prev ? -1 : 0);
    resetToCurrentAcademicWeek();
    onClearRouteWeek?.();
  }, [academicWeekInfo.defaultViewingWeek, resetToCurrentAcademicWeek, onClearRouteWeek]);

  const handleSyncClick = useCallback(async () => {
    if (!isStartDateValid || !semester.name.trim()) {
      await submitDraftsToCloud();
      setValidateSemesterOnOpen(true);
      setIsSemesterModalOpen(true);
      return;
    }
    await submitDraftsToCloud();
  }, [isStartDateValid, semester.name, submitDraftsToCloud]);

  const handleOpenContextMenu = useCallback(
    (e: React.MouseEvent, dayOfWeek: number, course: Course | null) => {
      e.preventDefault();
      e.stopPropagation();

      const menuWidth = 140;
      const menuHeight = course ? 80 : 44;
      const padding = 8;

      let x = e.clientX;
      let y = e.clientY;

      if (typeof window !== 'undefined') {
        const windowWidth = window.innerWidth || 1024;
        const windowHeight = window.innerHeight || 768;
        if (x + menuWidth > windowWidth - padding) {
          x = Math.max(padding, windowWidth - menuWidth - padding);
        }
        if (y + menuHeight > windowHeight - padding) {
          y = Math.max(padding, windowHeight - menuHeight - padding);
        }
      }

      setContextMenu({
        isOpen: true,
        x,
        y,
        dayOfWeek,
        course,
      });
    },
    []
  );

  const handleStartEditCourse = useCallback((course: Course) => {
    setEditingCourse(course);
    setEditStartTime(course.startTime);
    setEditEndTime(course.endTime);
    setEditError('');
  }, []);

  useEffect(() => {
    if (!contextMenu.isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu((prev) => ({ ...prev, isOpen: false }));
      }
    };

    const handlePointerDown = (e: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu((prev) => ({ ...prev, isOpen: false }));
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pointerdown', handlePointerDown);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [contextMenu.isOpen]);

  const openAddCourseModal = (dayOfWeek: number) => {
    setAddDayOfWeek(dayOfWeek);
    setAddCourseName('');
    setAddStartTime('08:00');
    setAddEndTime('09:40');
    setAddClassroom('');
    setAddTeacher('');
    setAddError('');
    setIsAddModalOpen(true);
  };

  const handleSaveNewCourse = () => {
    const trimmedName = addCourseName.trim();
    if (!trimmedName) {
      setAddError('课程名称不能为空');
      return;
    }
    const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!timeRegex.test(addStartTime) || !timeRegex.test(addEndTime)) {
      setAddError('时间格式必须为 HH:mm');
      return;
    }
    if (addStartTime >= addEndTime) {
      setAddError('结束时间必须晚于开始时间');
      return;
    }

    const newId = createUuidV4();

    const nowIso = new Date().toISOString();
    const newCourse: Course = {
      id: newId,
      userId: activeUserId || '00000000-0000-0000-0000-000000000000',
      semesterId: semester.id,
      name: trimmedName,
      dayOfWeek: addDayOfWeek,
      startTime: addStartTime,
      endTime: addEndTime,
      classroom: addClassroom.trim() || undefined,
      teacher: addTeacher.trim() || undefined,
      weeks: [currentWeek],
      weekType: 'all',
      source: 'manual',
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    saveCourseAsDraft(newCourse);
    setIsAddModalOpen(false);
  };

  const handleSaveCourseEdit = () => {
    if (!editingCourse) return;
    if (!editStartTime || !editEndTime) {
      setEditError('开始时间与结束时间均不能为空');
      return;
    }
    if (editStartTime >= editEndTime) {
      setEditError('结束时间必须晚于开始时间');
      return;
    }

    if (editScope === 'single' && editingCourse.weeks.length > 1) {
      const remainingWeeks = editingCourse.weeks.filter((w) => w !== currentWeek);
      saveCourseAsDraft({
        ...editingCourse,
        weeks: remainingWeeks,
        updatedAt: new Date().toISOString(),
      });
      const movedCourseId = createUuidV4();
      const movedCourse: Course = {
        ...editingCourse,
        id: movedCourseId,
        startTime: editStartTime,
        endTime: editEndTime,
        weeks: [currentWeek],
        weekType: 'all',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      saveCourseAsDraft(movedCourse);
    } else {
      saveCourseAsDraft({
        ...editingCourse,
        startTime: editStartTime,
        endTime: editEndTime,
        updatedAt: new Date().toISOString(),
      });
    }
    setEditingCourse(null);
  };

  if (!isSemesterReady) {
    return (
      <div
        data-testid="schedule-semester-loading"
        className="max-w-6xl mx-auto py-16 flex flex-col items-center justify-center gap-3 text-center"
      >
        <RefreshCw className="w-5 h-5 animate-spin text-primary" strokeWidth={1.75} />
        <p className="text-xs text-muted-foreground">
          正在加载当前账号学期配置并定位当前教学周…
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-5 pb-8 min-w-0">
      <ScheduleToolbar
        semester={semester}
        isStartDateValid={isStartDateValid}
        syncStatus={syncStatus}
        draftCount={draftCourses.length}
        isSyncing={isSyncing}
        currentWeek={currentWeek}
        isCurrentWeekEven={isCurrentWeekEven}
        academicWeekInfo={academicWeekInfo}
        isViewingDefaultWeek={isViewingDefaultWeek}
        onOpenSemesterSettings={() => {
          setValidateSemesterOnOpen(!isStartDateValid);
          setIsSemesterModalOpen(true);
        }}
        onOpenReplicateModal={() => setIsReplicateModalOpen(true)}
        onSyncDrafts={() => void handleSyncClick()}
        onPrevWeek={handlePrevWeek}
        onNextWeek={handleNextWeek}
        onBackToCurrentWeek={handleBackToCurrentWeek}
        onOpenImportModal={() => setIsImportModalOpen(true)}
      />

      {!isStartDateValid && (
        <div
          data-testid="missing-start-date-banner"
          className="p-3.5 rounded-[14px] bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              当前学期第一周周一日期为空或无效，日历日期暂无法计算且无法提交云端。请点击「编辑学期设置」填入实际的第一周周一
              {draftCourses.length > 0 ? `，保存后可直接提交原有 ${draftCourses.length} 条草稿` : ''}。
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setValidateSemesterOnOpen(true);
              setIsSemesterModalOpen(true);
            }}
            className="apple-pressable px-3 py-1 rounded-[8px] bg-amber-500 text-amber-950 font-semibold text-[11px] whitespace-nowrap self-start sm:self-auto"
          >
            立即设置首周日期
          </button>
        </div>
      )}

      {lastSyncError && (
        <div className="p-3.5 rounded-[14px] bg-destructive/10 border border-destructive/20 text-destructive text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span>{lastSyncError}</span>
          </div>
          <button
            onClick={() => void handleSyncClick()}
            className="apple-pressable px-2.5 py-1 rounded-[8px] bg-destructive/20 hover:bg-destructive/30 text-[11px] font-semibold transition"
          >
            重试同步
          </button>
        </div>
      )}

      <ScheduleWeekGrid
        currentWeek={currentWeek}
        transitionDirection={weekDirection}
        daysWithDates={daysWithDates}
        visibleCourses={visibleCourses}
        draftCourseIds={draftCourseIds}
        onOpenContextMenu={handleOpenContextMenu}
        onViewDetail={setViewingCourseDetail}
        onEditCourse={handleStartEditCourse}
      />

      <div className="px-4 py-3 rounded-[14px] border border-border/60 bg-foreground/[0.025] flex items-center gap-2.5 text-xs text-muted-foreground">
        <Sparkles className="w-3.5 h-3.5 text-primary shrink-0" strokeWidth={1.8} />
        <span>
          规则驱动课表展开与离线草稿保护：单双周根据学期周编号严格展开；收到云端写入确认前显示「未提交」，断网时本地安全保留。
        </span>
      </div>

      <SemesterSettingsModal
        isOpen={isSemesterModalOpen}
        onClose={() => {
          setIsSemesterModalOpen(false);
          setValidateSemesterOnOpen(false);
        }}
        initialValidate={validateSemesterOnOpen}
      />

      <ScheduleImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
      />

      <ReplicateWeekModal
        isOpen={isReplicateModalOpen}
        onClose={() => setIsReplicateModalOpen(false)}
        defaultSourceWeek={currentWeek}
      />

      <ScheduleCourseOverlays
        currentWeek={currentWeek}
        daysWithDates={daysWithDates}
        editingCourse={editingCourse}
        editStartTime={editStartTime}
        editEndTime={editEndTime}
        editScope={editScope}
        editError={editError}
        onChangeEditStartTime={setEditStartTime}
        onChangeEditEndTime={setEditEndTime}
        onChangeEditScope={setEditScope}
        onCloseEdit={() => setEditingCourse(null)}
        onSaveEdit={handleSaveCourseEdit}
        viewingCourseDetail={viewingCourseDetail}
        onCloseDetail={() => setViewingCourseDetail(null)}
        contextMenu={contextMenu}
        contextMenuRef={contextMenuRef}
        onContextAdd={() => {
          const day = contextMenu.dayOfWeek;
          setContextMenu((prev) => ({ ...prev, isOpen: false }));
          openAddCourseModal(day);
        }}
        onContextDelete={() => {
          const target = contextMenu.course;
          const day = contextMenu.dayOfWeek;
          setContextMenu((prev) => ({ ...prev, isOpen: false }));
          if (target) {
            setDeletingCourseInfo({ course: target, dayOfWeek: day });
            setDeleteWeekError('');
            setIsDeletingWeek(false);
          }
        }}
        isAddModalOpen={isAddModalOpen}
        addDayOfWeek={addDayOfWeek}
        addCourseName={addCourseName}
        addStartTime={addStartTime}
        addEndTime={addEndTime}
        addClassroom={addClassroom}
        addTeacher={addTeacher}
        addError={addError}
        onChangeAddName={setAddCourseName}
        onChangeAddStart={setAddStartTime}
        onChangeAddEnd={setAddEndTime}
        onChangeAddClassroom={setAddClassroom}
        onChangeAddTeacher={setAddTeacher}
        onCloseAdd={() => setIsAddModalOpen(false)}
        onSaveAdd={handleSaveNewCourse}
        deletingCourseInfo={deletingCourseInfo}
        isDeletingWeek={isDeletingWeek}
        deleteWeekError={deleteWeekError}
        onCloseDeleteWeek={() => setDeletingCourseInfo(null)}
        onConfirmDeleteWeek={async () => {
          if (!deletingCourseInfo) return;
          setIsDeletingWeek(true);
          setDeleteWeekError('');
          try {
            await removeCourseSingleWeek(deletingCourseInfo.course.id, currentWeek);
            setDeletingCourseInfo(null);
          } catch (err: any) {
            setDeleteWeekError(err?.message || '删除本节失败，请重试');
          } finally {
            setIsDeletingWeek(false);
          }
        }}
      />
    </div>
  );
};

const SchedulePageWithRouter: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const stateWeek = (location.state as { week?: unknown } | null)?.week;
  const queryWeek = searchParams.get('week');
  const explicitWeek = parsePositiveWeek(queryWeek) ?? parsePositiveWeek(stateWeek);

  const handleClearRouteWeek = () => {
    if (searchParams.has('week')) {
      const next = new URLSearchParams(searchParams);
      next.delete('week');
      setSearchParams(next, { replace: true });
    }
  };

  return (
    <RouterAwareScheduleContent
      explicitWeekFromRoute={explicitWeek}
      onClearRouteWeek={handleClearRouteWeek}
    />
  );
};

export const SchedulePage: React.FC = () => {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <SchedulePageWithRouter />;
  }
  return <RouterAwareScheduleContent explicitWeekFromRoute={null} />;
};
