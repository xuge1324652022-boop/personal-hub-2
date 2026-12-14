/** 管理学期、课程草稿、当前周和同步状态，区分本机编辑与云端提交。 */

import { createUuidV4 } from '@/shared/uuid';
import { readStorageJson, writeStorageJsonStrict } from '@/shared/safeStorage';
import { create } from 'zustand';
import { useAuthStore } from '@/features/auth/authStore';
import {
  Course,
  isValidSemesterStartDate,
  SemesterConfig,
  validateSemesterFields,
} from './types';
import { ScheduleSyncService } from './scheduleSyncService';
import {
  AcademicWeekInfo,
  getCalendarDatePartsInTimeZone,
  getScheduleNow,
  resolveAcademicWeekInfo,
} from './todaySchedule';

export interface InitializeScheduleOptions {
  /** 链接或 AI 助手明确指定的目标周次，优先生效 */
  explicitWeek?: number | null;
  /** 重新进入课表页时是否重新定位到当前教学周 */
  resetToCurrentWeek?: boolean;
}

export interface SetCurrentWeekOptions {
  source?: 'user' | 'explicit' | 'auto';
}

export interface ScheduleTableSnapshot {
  syncedCourses: Course[];
  draftCourses: Course[];
  syncStatus: 'synced' | 'has_drafts' | 'offline_or_error';
  capturedAt: string;
}

export interface ScheduleState {
  // 当前学期配置
  semester: SemesterConfig;
  currentWeek: number; // 用户当前正在浏览的周 (1-totalWeeks)

  // 双轨数据：云端权威已同步 vs 本地未提交草稿
  syncedCourses: Course[];
  draftCourses: Course[];

  // 状态标记
  isLoading: boolean;
  isCloudRefreshing: boolean;
  semesterLoaded: boolean; // 当前账号的学期配置是否已加载就绪（避免冷启动/异步加载闪现旧周）
  hasUserNavigatedWeek: boolean; // 用户是否主动翻周或指定了周次（后台同步不得抢回视图）
  pendingExplicitWeek: number | null; // 外部（如 AI 助手）预约打开的指定周次
  isSyncing: boolean;
  syncStatus: 'synced' | 'has_drafts' | 'offline_or_error';
  lastSyncError: string | null;
  activeUserId: string | null;
  syncEpoch: number; // 异步响应防串扰纪元
  isSemesterModifiedByUser: boolean; // 用户是否主动修改过学期
  semesterModifiedAt: number | null; // 用户主动修改学期的时间戳

  // 操作 Actions
  setCurrentWeek: (week: number, options?: SetCurrentWeekOptions) => void;
  resetToCurrentAcademicWeek: () => void;
  requestWeekNavigation: (week: number) => void;
  getCurrentAcademicWeekInfo: () => AcademicWeekInfo;
  updateSemesterConfig: (config: Partial<SemesterConfig>) => void;
  syncSemesterToCloud: () => Promise<boolean>;
  initializeForUser: (userId: string | null, options?: InitializeScheduleOptions) => Promise<void>;
  importConfirmedCourses: (courses: Omit<Course, 'id' | 'userId' | 'createdAt' | 'updatedAt' | 'version'>[]) => Promise<void>;
  replaceScheduleCourses: (
    courses: Omit<Course, 'id' | 'userId' | 'createdAt' | 'updatedAt' | 'version'>[]
  ) => Promise<{ previousSnapshot: ScheduleTableSnapshot; createdCourses: Course[] }>;
  restoreScheduleSnapshot: (
    snapshot: ScheduleTableSnapshot,
    expectedUserId: string | null
  ) => Promise<{ restoredCount: number }>;
  saveCourseAsDraft: (course: Course) => void;
  saveCoursesAsDrafts: (courses: Course[]) => void;
  applyRescheduleAtomicResult: (updatedSourceCourse: Course, createdMovedCourse: Course | null) => void;
  removeCourse: (courseId: string) => Promise<void>;
  removeCourseSingleWeek: (courseId: string, week: number) => Promise<boolean>;
  submitDraftsToCloud: () => Promise<boolean>;
  getVisibleCoursesForWeek: (weekNumber: number) => Course[];
  getWeekDaysWithDates: (weekNumber: number) => { dayOfWeek: number; dayName: string; dateStr: string; fullDateStr: string; isToday: boolean }[];
}

export function createDefaultSemesterConfig(userId?: string | null): SemesterConfig {
  const effectiveUserId = userId || '00000000-0000-0000-0000-000000000000';
  const id = createUuidV4();
  const now = new Date().toISOString();
  return {
    id,
    userId: effectiveUserId,
    name: '2026-2027学年第二学期',
    startDate: '2026-03-02', // 2026年3月2日 (星期一)
    totalWeeks: 20,
    timezone: 'Asia/Shanghai',
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };
}

function getStorageKeys(userId: string | null) {
  const uid = userId || 'guest';
  return {
    syncedKey: `personal-hub:courses-synced:${uid}`,
    draftsKey: `personal-hub:courses-drafts:${uid}`,
    semesterKey: `personal-hub:semester-config:${uid}`,
  };
}

function loadFromStorage<T>(key: string, fallback: T): T {
  return readStorageJson(key, fallback);
}

/**
 * P1 整改：存储写盘失败时必须坚决抛出错误，阻止上层误判导入成功
 */
function saveToStorage<T>(key: string, data: T): void {
  try {
    writeStorageJsonStrict(key, data);
  } catch (err) {
    console.error(`[ScheduleStore] 存储写盘失败 [${key}]:`, err);
    throw err;
  }
}

/**
 * 从持久化存储直接回读当前账号的课表快照（用于落盘可读回校验）
 */
export function readPersistedScheduleSnapshot(userId: string | null): {
  syncedCourses: Course[];
  draftCourses: Course[];
  semester: SemesterConfig | null;
} {
  const { syncedKey, draftsKey, semesterKey } = getStorageKeys(userId);
  return {
    syncedCourses: loadFromStorage<Course[]>(syncedKey, []),
    draftCourses: loadFromStorage<Course[]>(draftsKey, []),
    semester: loadFromStorage<SemesterConfig | null>(semesterKey, null),
  };
}

function clampWeek(week: number, totalWeeks?: number): number {
  const safeTotal = Number.isFinite(totalWeeks) && (totalWeeks as number) >= 1
    ? Math.floor(totalWeeks as number)
    : 20;
  const safeWeek = Number.isFinite(week) ? Math.floor(week) : 1;
  return Math.max(1, Math.min(safeTotal, safeWeek));
}

function resolveDefaultWeekForSemester(semester: SemesterConfig): number {
  return resolveAcademicWeekInfo(
    semester.startDate,
    semester.totalWeeks || 20,
    semester.timezone,
    getScheduleNow()
  ).defaultViewingWeek;
}

const initialDefaultSemester = createDefaultSemesterConfig(null);

export const useScheduleStore = create<ScheduleState>((set, get) => ({
  semester: initialDefaultSemester,
  currentWeek: resolveDefaultWeekForSemester(initialDefaultSemester),
  syncedCourses: [],
  draftCourses: [],
  isLoading: false,
  isCloudRefreshing: false,
  semesterLoaded: false,
  hasUserNavigatedWeek: false,
  pendingExplicitWeek: null,
  isSyncing: false,
  syncStatus: 'synced',
  lastSyncError: null,
  activeUserId: null,
  syncEpoch: 0,
  isSemesterModifiedByUser: false,
  semesterModifiedAt: null,

  setCurrentWeek: (week: number, options?: SetCurrentWeekOptions) => {
    const clamped = clampWeek(week, get().semester.totalWeeks);
    const source = options?.source ?? 'user';
    set({
      currentWeek: clamped,
      hasUserNavigatedWeek: source !== 'auto',
      ...(source === 'explicit' ? { pendingExplicitWeek: null } : {}),
    });
  },

  resetToCurrentAcademicWeek: () => {
    const semester = get().semester;
    const defaultWeek = resolveDefaultWeekForSemester(semester);
    set({
      currentWeek: defaultWeek,
      hasUserNavigatedWeek: false,
      pendingExplicitWeek: null,
    });
  },

  requestWeekNavigation: (week: number) => {
    const safeWeek = Math.max(1, Math.floor(week));
    if (get().semesterLoaded) {
      set({
        currentWeek: clampWeek(safeWeek, get().semester.totalWeeks),
        hasUserNavigatedWeek: true,
        pendingExplicitWeek: null,
      });
    } else {
      set({ pendingExplicitWeek: safeWeek });
    }
  },

  getCurrentAcademicWeekInfo: () => {
    const semester = get().semester;
    return resolveAcademicWeekInfo(
      semester.startDate,
      semester.totalWeeks || 20,
      semester.timezone,
      getScheduleNow()
    );
  },

  updateSemesterConfig: (config: Partial<SemesterConfig>) => {
    const current = get().semester;
    const candidateName =
      typeof config.name === 'string' ? config.name.trim() : current.name;
    const candidateStartDate =
      typeof config.startDate === 'string' ? config.startDate.trim() : current.startDate;
    const candidateTotalWeeks =
      config.totalWeeks !== undefined ? config.totalWeeks : current.totalWeeks;

    const validation = validateSemesterFields({
      name: candidateName,
      startDate: candidateStartDate,
      totalWeeks: candidateTotalWeeks,
    });
    if (!validation.valid) {
      throw new Error(
        validation.errors.startDate ||
          validation.errors.name ||
          validation.errors.totalWeeks ||
          '学期配置无效，请补齐有效的第一周周一日期'
      );
    }

    const updated: SemesterConfig = {
      ...current,
      ...config,
      name: validation.normalizedName,
      startDate: validation.normalizedStartDate,
      totalWeeks: candidateTotalWeeks,
      updatedAt: new Date().toISOString(),
    };
    const { semesterKey } = getStorageKeys(get().activeUserId);
    saveToStorage(semesterKey, updated);

    const nextWeek = get().hasUserNavigatedWeek
      ? clampWeek(get().currentWeek, updated.totalWeeks)
      : resolveDefaultWeekForSemester(updated);

    set({
      semester: updated,
      currentWeek: nextWeek,
      semesterLoaded: true,
      isSemesterModifiedByUser: true,
      semesterModifiedAt: Date.now(),
      lastSyncError: null,
    });
  },

  syncSemesterToCloud: async () => {
    const userId = get().activeUserId;
    if (!userId) {
      return false;
    }

    const currentEpoch = get().syncEpoch;
    const semester = get().semester;
    const validation = validateSemesterFields({
      name: semester.name,
      startDate: semester.startDate,
      totalWeeks: semester.totalWeeks,
    });
    if (!validation.valid) {
      set({
        lastSyncError:
          validation.errors.startDate ||
          validation.errors.name ||
          validation.errors.totalWeeks ||
          '学期配置无效，请先补齐第一周周一日期',
      });
      return false;
    }

    set({ isSyncing: true, lastSyncError: null });
    try {
      await ScheduleSyncService.syncSemesterConfig(userId, semester);
      if (get().activeUserId === userId && get().syncEpoch === currentEpoch) {
        set({
          isSyncing: false,
          syncStatus: get().draftCourses.length > 0 ? 'has_drafts' : 'synced',
          lastSyncError: null,
        });
      }
      return true;
    } catch (err: any) {
      if (get().activeUserId === userId && get().syncEpoch === currentEpoch) {
        set({
          isSyncing: false,
          lastSyncError: err?.message || '学期配置同步云端失败',
        });
      }
      return false;
    }
  },

  /**
   * 用户上下文切换与初始化（包含学期配置与课表双向从云端完整恢复）
   * P1 核心防线：
   * 1. 切换账号第一时间同步清空上一账号的草稿与已同步数据，写盘失败绝不泄露旧数据；
   * 2. 无缓存恢复或空缓存登录时权威采纳云端学期，仅在用户网络等待期间真正主动编辑学期时保留本地新修改！
   */
  initializeForUser: async (userId: string | null, options?: InitializeScheduleOptions) => {
    const prevState = get();
    const newEpoch = prevState.syncEpoch + 1;
    const requestStartTime = Date.now();
    const isSameAccountAlreadyLoaded =
      prevState.activeUserId === userId && prevState.semesterLoaded;

    const explicitTargetWeek =
      options?.explicitWeek != null && Number.isFinite(options.explicitWeek) && options.explicitWeek >= 1
        ? Math.floor(options.explicitWeek)
        : prevState.pendingExplicitWeek;

    const { syncedKey, draftsKey, semesterKey } = getStorageKeys(userId);
    const localSynced = loadFromStorage<Course[]>(syncedKey, []);
    const localDrafts = loadFromStorage<Course[]>(draftsKey, []);
    let localSemester = loadFromStorage<SemesterConfig | null>(semesterKey, null);
    const hasPersistedLocalSemester = localSemester !== null;

    if (localSemester && userId && localSemester.userId !== userId) {
      localSemester = { ...localSemester, userId };
    }

    if (!isSameAccountAlreadyLoaded) {
      // 切换身份或冷启动：第一时间同步清空上一账号可见数据，防跨账号泄露
      // 若为已登录账号且本地尚无缓存学期配置，保持 semesterLoaded=false 等待云端权威学期，杜绝闪现旧周或默认周
      if (hasPersistedLocalSemester && localSemester) {
        const targetWeek =
          explicitTargetWeek != null
            ? clampWeek(explicitTargetWeek, localSemester.totalWeeks)
            : resolveDefaultWeekForSemester(localSemester);
        set({
          activeUserId: userId,
          syncEpoch: newEpoch,
          syncedCourses: localSynced,
          draftCourses: localDrafts,
          semester: localSemester,
          currentWeek: targetWeek,
          semesterLoaded: true,
          hasUserNavigatedWeek: explicitTargetWeek != null,
          pendingExplicitWeek: null,
          syncStatus: localDrafts.length > 0 ? 'has_drafts' : 'synced',
          isLoading: false,
          lastSyncError: null,
          isSemesterModifiedByUser: false,
          semesterModifiedAt: null,
        });
      } else if (!userId) {
        // 访客首次冷启动：生成本地默认学期并立即就绪
        const guestSemester = createDefaultSemesterConfig(null);
        try {
          saveToStorage(semesterKey, guestSemester);
        } catch (err: any) {
          console.warn(`[ScheduleStore] 访客空缓存首次写盘受阻:`, err);
          set({ lastSyncError: err.message || '本地存储写盘受限' });
        }
        const targetWeek =
          explicitTargetWeek != null
            ? clampWeek(explicitTargetWeek, guestSemester.totalWeeks)
            : resolveDefaultWeekForSemester(guestSemester);
        set({
          activeUserId: null,
          isCloudRefreshing: false,
          syncEpoch: newEpoch,
          syncedCourses: localSynced,
          draftCourses: localDrafts,
          semester: guestSemester,
          currentWeek: targetWeek,
          semesterLoaded: true,
          hasUserNavigatedWeek: explicitTargetWeek != null,
          pendingExplicitWeek: null,
          syncStatus: localDrafts.length > 0 ? 'has_drafts' : 'synced',
          isLoading: false,
          lastSyncError: null,
          isSemesterModifiedByUser: false,
          semesterModifiedAt: null,
        });
        return;
      } else {
        // 已登录账号冷启动且无本地学期缓存：保持 semesterLoaded=false 直到远端学期返回或降级完成
        const fallbackSemester = createDefaultSemesterConfig(userId);
        set({
          activeUserId: userId,
          syncEpoch: newEpoch,
          syncedCourses: localSynced,
          draftCourses: localDrafts,
          semester: fallbackSemester,
          semesterLoaded: false,
          hasUserNavigatedWeek: explicitTargetWeek != null,
          pendingExplicitWeek: explicitTargetWeek ?? null,
          syncStatus: localDrafts.length > 0 ? 'has_drafts' : 'synced',
          isLoading: true,
          lastSyncError: null,
          isSemesterModifiedByUser: false,
          semesterModifiedAt: null,
        });
      }
    } else {
      // 同账号已就绪时的重新进入或后台刷新：不清空已加载数据，不闪现旧周
      const nextPatch: Partial<ScheduleState> = {
        syncEpoch: newEpoch,
      };
      if (explicitTargetWeek != null) {
        nextPatch.currentWeek = clampWeek(explicitTargetWeek, prevState.semester.totalWeeks);
        nextPatch.hasUserNavigatedWeek = true;
        nextPatch.pendingExplicitWeek = null;
      } else if (options?.resetToCurrentWeek) {
        nextPatch.currentWeek = resolveDefaultWeekForSemester(prevState.semester);
        nextPatch.hasUserNavigatedWeek = false;
        nextPatch.pendingExplicitWeek = null;
      }
      set(nextPatch);
    }

    // 2. 若未登录（访客模式），不向云端发起请求
    if (!userId) {
      set({ isCloudRefreshing: false });
      return;
    }
    set({ isCloudRefreshing: true });

    // 3. 在线模式：尝试从云端完整恢复学期配置与权威课表
    try {
      const [remoteCourses, remoteSemester] = await Promise.all([
        ScheduleSyncService.fetchRemoteCourses(userId),
        ScheduleSyncService.fetchRemoteSemesterConfig(userId),
      ]);

      // 防串扰检查：若在此期间已切换用户或发起了新初始化，放弃旧响应
      if (get().activeUserId !== userId || get().syncEpoch !== newEpoch) {
        console.warn(`[ScheduleStore] 丢弃已过期的课表同步响应 (目标用户: ${userId})`);
        return;
      }

      saveToStorage(syncedKey, remoteCourses);

      // P1 核心防线：
      // 检查请求等待期间用户是否【主动编辑了学期】或当前是否存在【本地未提交草稿】
      const modAt = get().semesterModifiedAt;
      const modifiedByUserDuringRequest =
        get().isSemesterModifiedByUser &&
        modAt !== null &&
        modAt >= requestStartTime;
      const hasLocalDrafts = get().draftCourses.length > 0;

      let resolvedSemester = get().semester;

      if (remoteSemester && !modifiedByUserDuringRequest && !hasLocalDrafts) {
        resolvedSemester = remoteSemester;
        saveToStorage(semesterKey, remoteSemester);
      } else if (!hasPersistedLocalSemester && !modifiedByUserDuringRequest) {
        // 远端和本地均无学期配置：安全落盘默认学期
        try {
          saveToStorage(semesterKey, resolvedSemester);
        } catch (storageErr: any) {
          console.warn(`[ScheduleStore] 空缓存默认学期写盘受阻:`, storageErr);
        }
      }

      // 定位周次规则：
      // - 若本次冷启动尚未定位完毕（!wasSemesterLoaded）：优先应用 explicitTargetWeek，否则定位到当前教学周；
      // - 若已定位且用户未手动翻周（!hasUserNavigatedWeek）：按最新学期定位到当前教学周；
      // - 若用户已主动翻周或明确指定了周次（hasUserNavigatedWeek）：后台同步绝不抢回视图！
      const wasSemesterLoaded = get().semesterLoaded;
      const pendingExplicit = get().pendingExplicitWeek ?? explicitTargetWeek;
      const userLockedWeek = get().hasUserNavigatedWeek;

      let nextCurrentWeek = get().currentWeek;
      let nextHasUserNavigated = userLockedWeek;

      if (!wasSemesterLoaded) {
        if (pendingExplicit != null) {
          nextCurrentWeek = clampWeek(pendingExplicit, resolvedSemester.totalWeeks);
          nextHasUserNavigated = true;
        } else if (!userLockedWeek) {
          nextCurrentWeek = resolveDefaultWeekForSemester(resolvedSemester);
          nextHasUserNavigated = false;
        } else {
          nextCurrentWeek = clampWeek(nextCurrentWeek, resolvedSemester.totalWeeks);
        }
      } else if (!userLockedWeek) {
        nextCurrentWeek = resolveDefaultWeekForSemester(resolvedSemester);
      } else {
        // 用户已主动翻周：只做越界保护，严禁抢回当前教学周
        nextCurrentWeek = clampWeek(nextCurrentWeek, resolvedSemester.totalWeeks);
      }

      set({
        syncedCourses: remoteCourses,
        semester: resolvedSemester,
        currentWeek: nextCurrentWeek,
        semesterLoaded: true,
        isLoading: false,
        isCloudRefreshing: false,
        lastSyncError: null,
        hasUserNavigatedWeek: nextHasUserNavigated,
        pendingExplicitWeek: null,
        syncStatus: get().draftCourses.length > 0 ? 'has_drafts' : 'synced',
      });
    } catch (err: any) {
      console.warn('[ScheduleStore] 拉取云端课表失败，平滑降级展示本地快照:', err);
      if (get().activeUserId === userId && get().syncEpoch === newEpoch) {
        const currentSem = get().semester;
        if (!hasPersistedLocalSemester) {
          try {
            saveToStorage(semesterKey, currentSem);
          } catch {
            // 忽略降级写盘异常
          }
        }
        const wasSemesterLoaded = get().semesterLoaded;
        const pendingExplicit = get().pendingExplicitWeek ?? explicitTargetWeek;
        const nextWeek = !wasSemesterLoaded
          ? pendingExplicit != null
            ? clampWeek(pendingExplicit, currentSem.totalWeeks)
            : resolveDefaultWeekForSemester(currentSem)
          : clampWeek(get().currentWeek, currentSem.totalWeeks);

        set({
          currentWeek: nextWeek,
          semesterLoaded: true,
          isLoading: false,
          isCloudRefreshing: false,
          pendingExplicitWeek: null,
          syncStatus: 'offline_or_error',
          lastSyncError: err.message || '网络连接离线',
        });
      }
    }
  },

  /**
   * 导入校对后的课程列表
   * P1 整改：先确认持久化写盘成功，若写盘失败（如配额超限）内存不残留幽灵任务，坚决抛错阻止向导关闭
   */
  importConfirmedCourses: async (newCoursesData) => {
    const userId = get().activeUserId || '00000000-0000-0000-0000-000000000000';
    const now = new Date().toISOString();
    const currentSemesterId = get().semester.id;

    const createdCourses: Course[] = newCoursesData.map((data) => ({
      ...data,
      id: createUuidV4(),
      userId,
      semesterId: data.semesterId || currentSemesterId,
      version: 1,
      createdAt: now,
      updatedAt: now,
    }));

    const currentDrafts = get().draftCourses;
    const nextDrafts = [...currentDrafts, ...createdCourses];
    const { draftsKey } = getStorageKeys(get().activeUserId);

    // 关键防御：先真实写盘！若 QuotaExceededError，直接在此抛错，内存不变更
    saveToStorage(draftsKey, nextDrafts);

    // 确认写盘成功后再更新 Store 内存
    set({
      draftCourses: nextDrafts,
      syncStatus: 'has_drafts',
    });
  },

  /**
   * 原子替换当前账号整张课表，并返回替换前的完整快照以支持一键撤销。
   * 写盘失败时自动回滚已写键并抛错，杜绝半写状态或旧数据损坏。
   */
  replaceScheduleCourses: async (newCoursesData) => {
    const state = get();
    const activeUid = state.activeUserId;
    const effectiveUserId = activeUid || '00000000-0000-0000-0000-000000000000';
    const now = new Date().toISOString();
    const currentSemesterId = state.semester.id;

    const previousSnapshot: ScheduleTableSnapshot = {
      syncedCourses: state.syncedCourses.map((c) => ({ ...c, weeks: [...c.weeks] })),
      draftCourses: state.draftCourses.map((c) => ({ ...c, weeks: [...c.weeks] })),
      syncStatus: state.syncStatus,
      capturedAt: now,
    };

    const createdCourses: Course[] = newCoursesData.map((data) => ({
      ...data,
      id: createUuidV4(),
      userId: effectiveUserId,
      semesterId: data.semesterId || currentSemesterId,
      weeks: [...data.weeks],
      version: 1,
      createdAt: now,
      updatedAt: now,
    }));

    const { syncedKey, draftsKey } = getStorageKeys(activeUid);
    saveToStorage(syncedKey, []);
    try {
      saveToStorage(draftsKey, createdCourses);
    } catch (err) {
      // 回滚 syncedKey 以保持原子性
      try {
        saveToStorage(syncedKey, previousSnapshot.syncedCourses);
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    set({
      syncedCourses: [],
      draftCourses: createdCourses,
      syncStatus: createdCourses.length > 0 ? 'has_drafts' : 'synced',
      lastSyncError: null,
    });

    return { previousSnapshot, createdCourses };
  },

  /**
   * 从替换前快照原子恢复整张课表（一键撤销入口）。
   */
  restoreScheduleSnapshot: async (
    snapshot: ScheduleTableSnapshot,
    expectedUserId: string | null
  ) => {
    const state = get();
    const expectedUid = expectedUserId || null;
    const authUid = useAuthStore.getState().user?.id || null;
    // 真正写盘前的最后一道边界：账号或课表 Store 归属变化则整次撤销作废
    if (authUid !== expectedUid || (state.activeUserId || null) !== expectedUid) {
      throw new Error('账号已切换，撤销恢复已取消，未写入任何课表。');
    }
    const { syncedKey, draftsKey } = getStorageKeys(expectedUid);

    const prevSyncedBackup = state.syncedCourses;
    const restoredSynced = (snapshot.syncedCourses || []).map((c) => ({
      ...c,
      weeks: [...(c.weeks || [])],
    }));
    const restoredDrafts = (snapshot.draftCourses || []).map((c) => ({
      ...c,
      weeks: [...(c.weeks || [])],
    }));

    saveToStorage(syncedKey, restoredSynced);
    try {
      saveToStorage(draftsKey, restoredDrafts);
    } catch (err) {
      try {
        saveToStorage(syncedKey, prevSyncedBackup);
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    const nextSyncStatus: 'synced' | 'has_drafts' | 'offline_or_error' =
      restoredDrafts.length > 0 ? 'has_drafts' : snapshot.syncStatus || 'synced';

    set({
      syncedCourses: restoredSynced,
      draftCourses: restoredDrafts,
      syncStatus: nextSyncStatus,
      lastSyncError: null,
    });

    const uniqueIds = new Set<string>([
      ...restoredSynced.map((c) => c.id),
      ...restoredDrafts.map((c) => c.id),
    ]);
    return { restoredCount: uniqueIds.size };
  },

  /**
   * 原子批量保存或更新多条课程草稿（单次写盘与状态提交，避免拆课调课时出现半写状态）
   */
  saveCoursesAsDrafts: (courses: Course[]) => {
    if (courses.length === 0) return;
    const drafts = [...get().draftCourses];
    const nowIso = new Date().toISOString();

    for (const course of courses) {
      const idx = drafts.findIndex((c) => c.id === course.id);
      const updatedCourse = { ...course, updatedAt: course.updatedAt || nowIso };
      if (idx !== -1) {
        drafts[idx] = updatedCourse;
      } else {
        drafts.push(updatedCourse);
      }
    }

    const { draftsKey } = getStorageKeys(get().activeUserId);
    saveToStorage(draftsKey, drafts);
    set({ draftCourses: drafts, syncStatus: 'has_drafts', lastSyncError: null });
  },

  /**
   * 单条保存或编辑课程为草稿
   */
  saveCourseAsDraft: (course: Course) => {
    get().saveCoursesAsDrafts([{ ...course, updatedAt: new Date().toISOString() }]);
  },

  /**
   * 调课事务提交成功后原子生效
   * 严格约束：审批只提交本次调课涉及的记录，绝不误提交其他无关联的本地草稿！
   */
  applyRescheduleAtomicResult: (
    updatedSourceCourse: Course,
    createdMovedCourse: Course | null
  ) => {
    const userId = get().activeUserId;
    const { syncedKey, draftsKey } = getStorageKeys(userId);

    const involvedIds = new Set<string>([updatedSourceCourse.id]);
    if (createdMovedCourse) {
      involvedIds.add(createdMovedCourse.id);
    }

    const nextSynced: Course[] = get().syncedCourses.map((c) => {
      if (c.id === updatedSourceCourse.id) {
        return updatedSourceCourse;
      }
      if (createdMovedCourse && c.id === createdMovedCourse.id) {
        return createdMovedCourse;
      }
      return c;
    });

    if (!nextSynced.some((c) => c.id === updatedSourceCourse.id)) {
      nextSynced.push(updatedSourceCourse);
    }
    if (createdMovedCourse && !nextSynced.some((c) => c.id === createdMovedCourse.id)) {
      nextSynced.push(createdMovedCourse);
    }

    // 仅将本次调课涉及的课程从未提交草稿中移出，所有其他草稿 100% 完整保留！
    const nextDrafts = get().draftCourses.filter((d) => !involvedIds.has(d.id));

    saveToStorage(syncedKey, nextSynced);
    saveToStorage(draftsKey, nextDrafts);

    set({
      syncedCourses: nextSynced,
      draftCourses: nextDrafts,
      syncStatus: nextDrafts.length > 0 ? 'has_drafts' : 'synced',
      lastSyncError: null,
    });
  },

  /**
   * 删除整门课程（云端明确确认后再更新本地，只按课程 ID 移除目标记录）
   */
  removeCourse: async (courseId: string) => {
    const userId = get().activeUserId;
    const { syncedKey, draftsKey } = getStorageKeys(userId);

    const isTargetSynced = get().syncedCourses.some((c) => c.id === courseId);

    // 若为云端已同步课程且用户已登录，必须等云端明确确认成功后再更新本地
    if (isTargetSynced && userId) {
      let success: boolean;
      try {
        success = await ScheduleSyncService.deleteRemoteCourse(courseId, userId);
      } catch (err: any) {
        console.error('[ScheduleStore] 云端删除课程异常:', err);
        const errorMsg = err?.message || '云端删除课程失败，请检查网络';
        set({ lastSyncError: errorMsg });
        throw new Error(errorMsg, { cause: err });
      }

      if (!success) {
        const errorMsg = '云端删除课程未确认成功，本地记录已保留';
        set({ lastSyncError: errorMsg });
        throw new Error(errorMsg);
      }
    }

    // 云端已明确确认（或纯草稿/未登录）：重新读取最新 store 数据，严格按 courseId 移除，保留等待期间新增的草稿
    const currentSynced = get().syncedCourses;
    const currentDrafts = get().draftCourses;

    const nextSynced = currentSynced.filter((c) => c.id !== courseId);
    const nextDrafts = currentDrafts.filter((c) => c.id !== courseId);

    saveToStorage(syncedKey, nextSynced);
    saveToStorage(draftsKey, nextDrafts);
    set({
      syncedCourses: nextSynced,
      draftCourses: nextDrafts,
      syncStatus: nextDrafts.length > 0 ? 'has_drafts' : 'synced',
      lastSyncError: null,
    });
  },

  /**
   * 单周删除课程（云端明确确认后再更新本地，只按课程 ID 修改目标记录；
   * 云端更新只提交本次删除涉及的周次，已有编辑继续留在草稿）
   */
  removeCourseSingleWeek: async (courseId: string, week: number): Promise<boolean> => {
    const userId = get().activeUserId;
    const { syncedKey, draftsKey } = getStorageKeys(userId);

    // 1. 严格按 courseId 唯一识别
    const syncedTarget = get().syncedCourses.find((c) => c.id === courseId);
    const draftTarget = get().draftCourses.find((c) => c.id === courseId);

    if (!syncedTarget && !draftTarget) {
      console.warn(`[ScheduleStore] 未找到待删除课程 [ID: ${courseId}]`);
      return false;
    }

    // 2. 判断是否需要云端同步（目标课程在云端已同步且当前处于已登录状态）
    if (syncedTarget && userId) {
      const remainingWeeks = syncedTarget.weeks.filter((w) => w !== week);
      const hasRemainingWeeks = remainingWeeks.length > 0;
      const nowIso = new Date().toISOString();

      // 云端更新只提交本次删除涉及的周次，绝不附带本地未提交草稿中的编辑字段！
      const courseForCloud: Course = {
        ...syncedTarget,
        weeks: remainingWeeks,
        updatedAt: nowIso,
      };

      let success: boolean;
      try {
        if (hasRemainingWeeks) {
          success = await ScheduleSyncService.updateRemoteCourse(courseForCloud, userId);
        } else {
          success = await ScheduleSyncService.deleteRemoteCourse(courseId, userId);
        }
      } catch (err: any) {
        console.error('[ScheduleStore] 云端更新/删除单周异常:', err);
        const errorMsg = err?.message || '云端同步单周删除失败，卡片已保留';
        set({ lastSyncError: errorMsg });
        throw new Error(errorMsg, { cause: err });
      }

      // 严格检查接口返回值：必须为 true
      if (!success) {
        const errorMsg = '云端未确认成功(返回 false)，本地数据已保留';
        set({ lastSyncError: errorMsg });
        throw new Error(errorMsg);
      }

      // 云端已明确确认！现在更新本地：
      // 必须重新从 Store 读取最新状态，严禁覆盖等待网络期间新追加的草稿
      const currentSynced = get().syncedCourses;
      const currentDrafts = get().draftCourses;

      // 更新已同步列表（只修改目标 courseId 的记录）
      const nextSynced = hasRemainingWeeks
        ? currentSynced.map((c) => (c.id === courseId ? courseForCloud : c))
        : currentSynced.filter((c) => c.id !== courseId);

      // 更新草稿列表：
      // 若同 ID 存在未提交编辑，仅剔除该周次，保留其他已编辑字段；
      // 其他新增或已有的草稿完全原样保留！
      const nextDrafts = currentDrafts
        .map((c) => {
          if (c.id === courseId) {
            const draftRemainingWeeks = c.weeks.filter((w) => w !== week);
            return {
              ...c,
              weeks: draftRemainingWeeks,
              updatedAt: nowIso,
            };
          }
          return c;
        })
        .filter((c) => c.weeks.length > 0);

      saveToStorage(syncedKey, nextSynced);
      saveToStorage(draftsKey, nextDrafts);
      set({
        syncedCourses: nextSynced,
        draftCourses: nextDrafts,
        syncStatus: nextDrafts.length > 0 ? 'has_drafts' : 'synced',
        lastSyncError: null,
      });

      return true;
    } else {
      // 纯本地草稿或未登录访客模式
      const currentSynced = get().syncedCourses;
      const currentDrafts = get().draftCourses;
      const nowIso = new Date().toISOString();

      const nextSynced = syncedTarget
        ? (() => {
            const remainingWeeks = syncedTarget.weeks.filter((w) => w !== week);
            return remainingWeeks.length > 0
              ? currentSynced.map((c) => (c.id === courseId ? { ...c, weeks: remainingWeeks, updatedAt: nowIso } : c))
              : currentSynced.filter((c) => c.id !== courseId);
          })()
        : currentSynced;

      const nextDrafts = currentDrafts
        .map((c) => {
          if (c.id === courseId) {
            const remainingWeeks = c.weeks.filter((w) => w !== week);
            return {
              ...c,
              weeks: remainingWeeks,
              updatedAt: nowIso,
            };
          }
          return c;
        })
        .filter((c) => c.weeks.length > 0);

      saveToStorage(syncedKey, nextSynced);
      saveToStorage(draftsKey, nextDrafts);
      set({
        syncedCourses: nextSynced,
        draftCourses: nextDrafts,
        syncStatus: nextDrafts.length > 0 ? 'has_drafts' : 'synced',
        lastSyncError: null,
      });

      return true;
    }
  },

  /**
   * 用户确认：将本地未提交草稿批量提交上云
   * P1 整改：提交回执严格核对实际确认的版本，网络等待期间新导入或新修改的草稿 100% 完整保留！
   */
  submitDraftsToCloud: async () => {
    const userId = get().activeUserId;
    if (!userId) {
      set({ lastSyncError: '请先登录账号后再提交至云端' });
      return false;
    }

    const semester = get().semester;
    const semValidation = validateSemesterFields({
      name: semester.name,
      startDate: semester.startDate,
      totalWeeks: semester.totalWeeks,
    });
    if (!semValidation.valid) {
      set({
        syncStatus: get().draftCourses.length > 0 ? 'has_drafts' : 'offline_or_error',
        lastSyncError:
          semValidation.errors.startDate ||
          semValidation.errors.name ||
          semValidation.errors.totalWeeks ||
          '学期首周日期为空或无效，请先点击「编辑学期设置」补齐后再提交',
      });
      return false;
    }

    const currentEpoch = get().syncEpoch;
    set({ isSyncing: true, lastSyncError: null });

    const draftsToPush = [...get().draftCourses];
    // 记录发出推送时每个草稿的版本戳快照
    const sentSnapshotMap = new Map<string, string>();
    for (const d of draftsToPush) {
      sentSnapshotMap.set(d.id, d.updatedAt);
    }

    const { syncedKey, draftsKey } = getStorageKeys(userId);

    try {
      const result = await ScheduleSyncService.syncCourses(userId, draftsToPush, get().semester);

      // 防串扰校验
      if (get().activeUserId !== userId || get().syncEpoch !== currentEpoch) {
        console.warn('[ScheduleStore] 同步响应返回时用户或纪元已改变，丢弃该响应');
        return false;
      }

      if (result.success) {
        // P1 核心防线：计算最新的剩余草稿列表
        // 遍历当前最新的 draftCourses（请求飞行期间可能新增了第二批草稿，或修改了草稿）
        const currentDrafts = get().draftCourses;
        const nextDrafts: Course[] = [];

        for (const draft of currentDrafts) {
          const pushedUpdatedAt = result.successfullyPushedMap.get(draft.id);
          const sentUpdatedAt = sentSnapshotMap.get(draft.id);

          // 仅当：该草稿确实落库成功，且在等待期间未被用户再次修改 (draft.updatedAt === sentUpdatedAt)
          if (pushedUpdatedAt && sentUpdatedAt && draft.updatedAt === sentUpdatedAt) {
            // 收到云端确认且版本完全匹配 -> 安全移出草稿
            continue;
          }

          // 其他情况：
          // 1. 飞行期间新导入的草稿（不在 sentSnapshotMap 中）；
          // 2. 飞行期间用户再次修改了标题/教室/时间（draft.updatedAt !== sentUpdatedAt）；
          // 3. 本次上传失败的草稿。
          // 全部 100% 完整保留在本地未提交草稿中！
          nextDrafts.push(draft);
        }

        saveToStorage(syncedKey, result.syncedCourses);
        saveToStorage(draftsKey, nextDrafts);

        set({
          syncedCourses: result.syncedCourses,
          draftCourses: nextDrafts,
          isSyncing: false,
          syncStatus: nextDrafts.length > 0 ? 'has_drafts' : 'synced',
          isSemesterModifiedByUser: nextDrafts.length > 0 ? get().isSemesterModifiedByUser : false,
          semesterModifiedAt: nextDrafts.length > 0 ? get().semesterModifiedAt : null,
        });

        return nextDrafts.length === 0;
      } else {
        // 写入失败：100% 保留全部草稿，绝不清除
        set({
          isSyncing: false,
          syncStatus: 'has_drafts',
          lastSyncError: result.error || '写入失败，草稿已在本地保留',
        });
        return false;
      }
    } catch (err: any) {
      // 异常保护：保留全部草稿
      if (get().activeUserId === userId && get().syncEpoch === currentEpoch) {
        set({
          isSyncing: false,
          syncStatus: 'has_drafts',
          lastSyncError: err.message || '网络连接异常，草稿已保留',
        });
      }
      return false;
    }
  },

  /**
   * 周视图：按周数计算可见课程（精准过滤单双周与指定周）
   */
  getVisibleCoursesForWeek: (weekNumber: number) => {
    const courseMap = new Map<string, Course>();
    for (const c of get().syncedCourses) {
      courseMap.set(c.id, c);
    }
    for (const c of get().draftCourses) {
      courseMap.set(c.id, c); // 草稿优先覆盖
    }

    const isCurrentWeekEven = weekNumber % 2 === 0;
    const isCurrentWeekOdd = !isCurrentWeekEven;

    return Array.from(courseMap.values()).filter((course) => {
      if (!course.weeks.includes(weekNumber)) {
        return false;
      }

      if (course.weekType === 'odd' && !isCurrentWeekOdd) {
        return false;
      }
      if (course.weekType === 'even' && !isCurrentWeekEven) {
        return false;
      }

      return true;
    });
  },

  /**
   * 按学期配置时区的公历日期计算某一周（周一至周日）的日期表头，不受宿主系统时区与夏令时偏移影响
   */
  getWeekDaysWithDates: (weekNumber: number) => {
    const semester = get().semester;
    const dayNames = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

    if (!isValidSemesterStartDate(semester.startDate)) {
      return dayNames.map((name, idx) => ({
        dayOfWeek: idx + 1,
        dayName: name,
        dateStr: '--/--',
        fullDateStr: '',
        isToday: false,
      }));
    }

    const [startYear, startMonth, startDay] = semester.startDate.trim().split('-').map(Number);
    const todayStr = getCalendarDatePartsInTimeZone(getScheduleNow(), semester.timezone).isoDate;

    return dayNames.map((name, idx) => {
      const dayOffset = (weekNumber - 1) * 7 + idx;
      const targetUtc = new Date(Date.UTC(startYear, startMonth - 1, startDay + dayOffset));

      const y = targetUtc.getUTCFullYear();
      const m = targetUtc.getUTCMonth() + 1;
      const d = targetUtc.getUTCDate();
      const fullDateStr = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

      return {
        dayOfWeek: idx + 1,
        dayName: name,
        dateStr: `${m}/${d}`,
        fullDateStr,
        isToday: fullDateStr === todayStr,
      };
    });
  },
}));

if (import.meta.env?.VITE_PH_E2E === '1' && typeof window !== 'undefined') {
  (window as any).useScheduleStore = useScheduleStore;
}
