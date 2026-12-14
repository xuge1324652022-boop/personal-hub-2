/** 管理当前账号的晨报规则、执行历史、云端配置和手动预览。 */

import { create } from 'zustand';
import { readStorageJson, writeStorageJsonStrict } from '../../shared/safeStorage';
import { getSupabase, isSupabaseConfigured } from '../auth/supabaseClient';
import {
  AutomationRule,
  AutomationRuleSchema,
  AutomationHistoryItem,
} from './types';
import { aggregateDigestData, renderDeterministicDigest, type RenderedDigest } from '../../../../../supabase/functions/_shared/digestRenderer';
import { getLocalIsoDate } from './timezoneService';
import { ResendMailAdapter } from '../../../../../supabase/functions/_shared/resendMailAdapter';
import { useScheduleStore } from '../schedule/scheduleStore';
import { useTaskStore } from '../tasks/taskStore';
import { useHealthStore } from '../health/healthStore';
import { generateWeeklyHealthReport } from '../health/healthAnalytics';

export type AutomationSyncStatus =
  | 'synced' // 云端规则已保存，且本地无脏修改
  | 'has_drafts' // 存在本地未保存/未同步的草稿修改
  | 'local_only' // 仅本地持久化（未上传或未确认至云端）
  | 'error'; // 云端同步发生错误

export type DispatcherDeploymentStatus =
  | 'pending_deployment' // M3 第一单元：调度器待第二单元部署
  | 'ready'; // 已就绪

export interface StoredAutomationData {
  rule: AutomationRule;
  isDraftDirty: boolean;
  draftVersion: number;
}

export type AutomationSaveResult =
  | { success: true; target: 'cloud' | 'local_draft'; message: string }
  | { success: false; error: string };

interface AutomationState {
  rule: AutomationRule | null;
  persistedRule: AutomationRule | null;
  isStagingMode: boolean; // 执行暂存模式：开启期间输入与开关变更仅在内存暂存，绝不提前写盘
  isLoading: boolean;
  isSaving: boolean;
  syncStatus: AutomationSyncStatus;
  dispatcherStatus: DispatcherDeploymentStatus;
  lastError: string | null;
  activeUserId: string | null;
  syncEpoch: number;
  draftVersion: number;
  isDraftDirty: boolean;
  previewDigest: RenderedDigest | null;

  // 执行历史与测试发送状态
  historyRuns: AutomationHistoryItem[];
  historyEpoch: number;
  isLoadingHistory: boolean;
  isTestSending: boolean;
  testSendResult: { success: boolean; message: string; timestamp: string } | null;

  // 动作
  initializeForUser: (userId: string | null) => Promise<void>;
  setStagingMode: (staging: boolean) => void;
  updateRuleFields: (fields: Partial<AutomationRule>) => void;
  discardUnsavedChanges: () => void;
  restoreRuleSnapshot: (snapshot: {
    rule: AutomationRule | null;
    isDraftDirty: boolean;
    draftVersion: number;
    syncStatus: AutomationSyncStatus;
    isStagingMode?: boolean;
  }) => void;
  saveRule: () => Promise<AutomationSaveResult>;
  generatePreview: () => void;
  loadExecutionHistory: () => Promise<void>;
  triggerTestSendNow: () => Promise<{ success: boolean; message: string }>;
}

function getStorageKey(userId: string | null): string {
  return `personal-hub:automation-rule:${userId || 'guest'}`;
}

function getHistoryStorageKey(userId: string | null): string {
  return `personal-hub:automation-history:${userId || 'guest'}`;
}

function saveHistoryToLocal(userId: string | null, items: AutomationHistoryItem[]): void {
  try {
    writeStorageJsonStrict(getHistoryStorageKey(userId), items);
  } catch (err) {
    console.warn(`[AutomationStore] 本地保存历史日志异常:`, err);
  }
}

function loadHistoryFromLocal(userId: string | null): AutomationHistoryItem[] {
  const parsed = readStorageJson<unknown>(getHistoryStorageKey(userId), []);
  return Array.isArray(parsed) ? (parsed as AutomationHistoryItem[]) : [];
}

export function createDefaultRule(userId: string | null): AutomationRule {
  return {
    id: crypto.randomUUID(),
    userId: userId || '00000000-0000-0000-0000-000000000000',
    ruleType: 'daily_digest',
    enabled: false, // 严格默认关闭
    sendTime: '07:00',
    timezone: 'Asia/Shanghai',
    recipientEmail: '',
    includeSchedule: true,
    includeTasks: true,
    aiSummaryEnabled: false,
    includeHealthSummary: false, // 严格默认关闭，保护健康数据隐私
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function saveToLocalStorage(key: string, data: StoredAutomationData): void {
  try {
    writeStorageJsonStrict(key, data);
  } catch (err) {
    console.warn(`[AutomationStore] 本地写盘失败 [${key}]:`, err);
    throw err;
  }
}

function loadFromLocalStorage(key: string): StoredAutomationData | null {
  const parsed = readStorageJson<Record<string, unknown> | null>(key, null);
  if (!parsed || typeof parsed !== 'object') return null;
  if (parsed.rule && typeof parsed.rule === 'object') {
    const validation = AutomationRuleSchema.safeParse(parsed.rule);
    if (validation.success) {
      return {
        rule: validation.data,
        isDraftDirty: Boolean(parsed.isDraftDirty),
        draftVersion: Number(parsed.draftVersion) || 0,
      };
    }
  } else {
    // 兼容扁平旧结构
    const validation = AutomationRuleSchema.safeParse(parsed);
    if (validation.success) {
      return {
        rule: validation.data,
        isDraftDirty: false,
        draftVersion: 0,
      };
    }
  }
  return null;
}

export const useAutomationStore = create<AutomationState>((set, get) => ({
  rule: null,
  persistedRule: null,
  isStagingMode: false,
  isLoading: false,
  isSaving: false,
  syncStatus: 'local_only',
  dispatcherStatus: 'pending_deployment',
  lastError: null,
  activeUserId: null,
  syncEpoch: 0,
  draftVersion: 0,
  isDraftDirty: false,
  previewDigest: null,
  historyRuns: [],
  historyEpoch: 0,
  isLoadingHistory: false,
  isTestSending: false,
  testSendResult: null,

  initializeForUser: async (userId: string | null) => {
    const newEpoch = get().syncEpoch + 1;
    const newHistoryEpoch = (get().historyEpoch || 0) + 1;
    const isSameUser = get().activeUserId === userId;
    const hasDirtyDraft = Boolean(get().isDraftDirty && isSameUser && get().rule);
    const existingRule = get().rule;
    const existingVersion = get().draftVersion;

    if (!isSameUser) {
      // 关键防御 1：切换身份时第一时间同步清空上一账号的内存状态，防止数据泄漏与跨账号覆盖
      set({
        activeUserId: userId,
        syncEpoch: newEpoch,
        historyEpoch: newHistoryEpoch,
        rule: null,
        persistedRule: null,
        draftVersion: 0,
        isDraftDirty: false,
        syncStatus: 'local_only',
        isLoading: true,
        lastError: null,
        previewDigest: null, // 清空上一个账号的预览
        historyRuns: loadHistoryFromLocal(userId),
        isLoadingHistory: false,
        testSendResult: null,
      });
    } else {
      set({
        syncEpoch: newEpoch,
        historyEpoch: newHistoryEpoch,
        isLoading: true,
      });
    }

    const storageKey = getStorageKey(userId);
    let loadedData = loadFromLocalStorage(storageKey);

    if (!loadedData) {
      // 首次启动：生成默认规则并写入本地
      const defaultRule = createDefaultRule(userId);
      loadedData = {
        rule: defaultRule,
        isDraftDirty: false,
        draftVersion: 0,
      };
      try {
        saveToLocalStorage(storageKey, loadedData);
      } catch (err) {
        console.warn('[AutomationStore] 首次初始化写盘异常:', err);
      }
    }

    if (hasDirtyDraft && existingRule) {
      // 同一账号在内存中已有未提交草稿：完好保留内存修改，绝不被本地存储覆盖
      set({
        rule: existingRule,
        persistedRule: loadedData.rule ? { ...loadedData.rule } : null,
        draftVersion: existingVersion,
        isDraftDirty: true,
        syncStatus: 'has_drafts',
        isLoading: false,
      });
    } else {
      set({
        rule: loadedData.rule,
        persistedRule: loadedData.rule ? { ...loadedData.rule } : null,
        draftVersion: loadedData.draftVersion,
        isDraftDirty: loadedData.isDraftDirty,
        syncStatus: loadedData.isDraftDirty ? 'has_drafts' : 'local_only',
        isLoading: false,
      });
    }
    get().generatePreview();

    // 未登录访客模式无需向云端发起请求
    if (!userId) {
      return;
    }

    // 2. 若云端 Supabase 可用且已认证，从云端拉取权威规则
    const client = getSupabase();
    if (client && isSupabaseConfigured) {
      const fetchVersion = get().draftVersion;
      const fetchEpoch = newEpoch;
      const fetchUserId = userId;

      try {
        const { data, error } = await client
          .from('automation_rules')
          .select('*')
          .eq('user_id', userId)
          .eq('rule_type', 'daily_digest')
          .maybeSingle();

        // 核心防线 2：防串扰检查
        if (get().activeUserId !== fetchUserId || get().syncEpoch !== fetchEpoch) {
          console.warn(
            `[AutomationStore] 丢弃已过期的跨账号云端规则响应 (目标: ${fetchUserId}, 当前: ${get().activeUserId}, 批次: ${fetchEpoch}/${get().syncEpoch})`
          );
          return;
        }

        if (error) {
          console.warn('[AutomationStore] 云端规则读取失败:', error.message);
          if (get().draftVersion !== fetchVersion || get().isDraftDirty) {
            return;
          }
          set({
            syncStatus: 'error',
            lastError: `云端规则拉取失败: ${error.message}`,
          });
        } else if (data) {
          if (get().isDraftDirty || get().draftVersion !== fetchVersion) {
            return;
          }

          const remoteRule: AutomationRule = {
            id: data.id,
            userId: data.user_id,
            ruleType: 'daily_digest',
            enabled: Boolean(data.enabled),
            sendTime: (data.send_time || '07:00').substring(0, 5),
            timezone: data.timezone || 'Asia/Shanghai',
            recipientEmail: data.recipient_email || '',
            includeSchedule: Boolean(data.include_schedule ?? true),
            includeTasks: Boolean(data.include_tasks ?? true),
            aiSummaryEnabled: Boolean(data.ai_summary_enabled ?? false),
            includeHealthSummary: Boolean(data.include_health_summary ?? false),
            createdAt: data.created_at,
            updatedAt: data.updated_at,
          };

          // 保存至本地存储为已同步快照
          try {
            saveToLocalStorage(storageKey, {
              rule: remoteRule,
              isDraftDirty: false,
              draftVersion: fetchVersion,
            });
          } catch (err) {
            console.warn('[AutomationStore] 云端快照写盘异常:', err);
          }

          set({
            rule: remoteRule,
            persistedRule: { ...remoteRule },
            draftVersion: fetchVersion,
            isDraftDirty: false,
            syncStatus: 'synced',
          });
          get().generatePreview();
        } else {
          if (!get().isDraftDirty && get().draftVersion === fetchVersion) {
            set({ syncStatus: 'local_only' });
          }
        }
      } catch (err: any) {
        console.warn('[AutomationStore] 云端拉取异常:', err.message);
        if (get().activeUserId === fetchUserId && get().syncEpoch === fetchEpoch) {
          if (!get().isDraftDirty && get().draftVersion === fetchVersion) {
            set({
              syncStatus: 'error',
              lastError: err.message || '网络连接离线',
            });
          }
        }
      }
    }

    get().loadExecutionHistory().catch(() => {});
  },

  setStagingMode: (staging: boolean) => {
    set({ isStagingMode: staging });
  },

  updateRuleFields: (fields: Partial<AutomationRule>) => {
    const current = get().rule;
    if (!current) return;

    const newVersion = get().draftVersion + 1;
    const updated: AutomationRule = {
      ...current,
      ...fields,
      updatedAt: new Date().toISOString(),
    };

    const userId = get().activeUserId;
    const storageKey = getStorageKey(userId);

    // 暂存模式（如 Computer Use 执行期间）：仅在内存中暂存，绝不提前写盘！
    // 保证在提交前停止或拒绝时，本地草稿和正式规则 100% 保持未修改的原样（零改动保证）。
    if (get().isStagingMode) {
      set({
        rule: updated,
        draftVersion: newVersion,
        isDraftDirty: true,
        syncStatus: 'has_drafts',
        lastError: null,
      });
      get().generatePreview();
      return;
    }

    // 普通编辑模式：尝试持久化草稿到 localStorage，捕获 QuotaExceededError
    let diskError: string | null = null;
    try {
      saveToLocalStorage(storageKey, {
        rule: updated,
        isDraftDirty: true,
        draftVersion: newVersion,
      });
    } catch (err: any) {
      console.warn('[AutomationStore] 草稿写盘异常 (QuotaExceededError 等):', err);
      diskError = err?.message || '存储空间不足';
    }

    set({
      rule: updated,
      draftVersion: newVersion,
      isDraftDirty: true,
      syncStatus: 'has_drafts',
      lastError: diskError
        ? `草稿写盘受阻 (${diskError})：修改仅暂存在内存中，退出后可能丢失，请及时清理本地存储！`
        : null,
    });
    get().generatePreview();
  },

  discardUnsavedChanges: () => {
    const persisted = get().persistedRule;
    if (!persisted) return;

    const userId = get().activeUserId;
    const storageKey = getStorageKey(userId);

    // 彻底还原本地磁盘存储为已持久化的基线
    try {
      saveToLocalStorage(storageKey, {
        rule: persisted,
        isDraftDirty: false,
        draftVersion: get().draftVersion,
      });
    } catch {}

    set({
      rule: { ...persisted },
      isDraftDirty: false,
      isStagingMode: false,
      syncStatus: get().activeUserId ? 'synced' : 'local_only',
      lastError: null,
    });
    get().generatePreview();
  },

  restoreRuleSnapshot: (snapshot) => {
    if (!snapshot.rule) return;
    const userId = get().activeUserId;
    const storageKey = getStorageKey(userId);
    try {
      saveToLocalStorage(storageKey, {
        rule: snapshot.rule,
        isDraftDirty: snapshot.isDraftDirty,
        draftVersion: snapshot.draftVersion,
      });
    } catch {}

    set({
      rule: { ...snapshot.rule },
      isDraftDirty: snapshot.isDraftDirty,
      draftVersion: snapshot.draftVersion,
      syncStatus: snapshot.syncStatus,
      isStagingMode: Boolean(snapshot.isStagingMode),
      lastError: null,
    });
    get().generatePreview();
  },

  saveRule: async (): Promise<AutomationSaveResult> => {
    const current = get().rule;
    if (!current) {
      return { success: false, error: '无有效规则对象' };
    }

    // 1. Zod 严格校验 (包含 IANA 时区严格校验、格式校验)
    const validation = AutomationRuleSchema.safeParse(current);
    if (!validation.success) {
      const errMsg = validation.error.issues[0]?.message || '规则参数不符合规范';
      set({ lastError: errMsg });
      return { success: false, error: errMsg };
    }

    const saveVersion = get().draftVersion;
    const saveEpoch = get().syncEpoch;
    const saveUser = get().activeUserId;

    set({ isSaving: true, lastError: null });

    const storageKey = getStorageKey(saveUser);

    // 2. 本地持久化写盘
    try {
      saveToLocalStorage(storageKey, {
        rule: current,
        isDraftDirty: true,
        draftVersion: saveVersion,
      });
    } catch (err: any) {
      set({ isSaving: false, lastError: `本地写盘失败: ${err.message}` });
      return { success: false, error: '本地存储空间不足' };
    }

    const client = getSupabase();

    // 3. 核心防线 2 (P1 问题 2 修复)：区分“已写入本地”与“已获云端确认”
    // - 访客模式 (saveUser 为 null): 无云端账号，本地持久化即为最终态 (isDraftDirty: false, syncStatus: 'local_only')
    // - 登录模式但云端未连接/未配置: 修改已安全写入本地，但【未获云端确认】，必须继续标记为待同步草稿 (isDraftDirty: true, syncStatus: 'has_drafts')
    //   从而在后续云端恢复并拉取旧云端快照时，坚决阻止旧云端数据覆盖本地新保存的修改！
    if (!client || !isSupabaseConfigured || !saveUser) {
      const isDirtyForCloud = Boolean(saveUser);
      set({
        isSaving: false,
        isDraftDirty: isDirtyForCloud,
        isStagingMode: false,
        syncStatus: isDirtyForCloud ? 'has_drafts' : 'local_only',
        persistedRule: { ...current },
        lastError: null,
      });

      try {
        saveToLocalStorage(storageKey, {
          rule: current,
          isDraftDirty: isDirtyForCloud,
          draftVersion: saveVersion,
        });
      } catch {}

      return {
        success: true,
        target: 'local_draft',
        message: saveUser
          ? '已保存至本地磁盘（待云端连接后自动同步）'
          : '本地草稿已保存（未同步至云端调度服务）',
      };
    }

    // 4. 同步至云端 Supabase
    try {
      const payload = {
        id: current.id,
        user_id: saveUser,
        rule_type: 'daily_digest',
        enabled: current.enabled,
        send_time: current.sendTime.length === 5 ? `${current.sendTime}:00` : current.sendTime,
        timezone: current.timezone,
        recipient_email: current.recipientEmail.trim(),
        include_schedule: current.includeSchedule,
        include_tasks: current.includeTasks,
        ai_summary_enabled: current.aiSummaryEnabled,
        include_health_summary: Boolean(current.includeHealthSummary),
        updated_at: new Date().toISOString(),
      };

      let { error } = await client
        .from('automation_rules')
        .upsert(payload, { onConflict: 'id' });

      // 若远端库暂未应用 00005_health_module.sql，优雅降级为不传 include_health_summary 列，确保 M3 规则保存不中断
      if (
        error &&
        (error.code === 'PGRST204' ||
          error.code === '42703' ||
          String(error.message || '').includes('include_health_summary'))
      ) {
        const { include_health_summary: _omit, ...legacyPayload } = payload;
        const retryRes = await client
          .from('automation_rules')
          .upsert(legacyPayload, { onConflict: 'id' });
        error = retryRes.error;
      }

      if (error) {
        throw error;
      }

      // 保存期间账号与批次核对
      if (get().activeUserId !== saveUser || get().syncEpoch !== saveEpoch) {
        console.warn('[AutomationStore] 保存期间已切换用户，丢弃过期保存回执');
        return { success: false, error: '用户已切换，丢弃过期保存回执' };
      }

      // 保存期间用户再次编辑了规则
      if (get().draftVersion !== saveVersion) {
        console.warn(
          `[AutomationStore] 保存期间用户再次编辑了规则 (保存版本: ${saveVersion}, 当前版本: ${get().draftVersion})，保留未提交草稿状态！`
        );
        set({ isSaving: false, syncStatus: 'has_drafts' });
        return {
          success: true,
          target: 'cloud',
          message: '已同步部分版本，但存在最新未保存修改',
        };
      }

      // 版本完全吻合，已获云端权威确认！清除脏标记，标为 synced
      set({
        isSaving: false,
        isDraftDirty: false,
        isStagingMode: false,
        syncStatus: 'synced',
        persistedRule: { ...current },
        lastError: null,
      });

      try {
        saveToLocalStorage(storageKey, {
          rule: current,
          isDraftDirty: false,
          draftVersion: saveVersion,
        });
      } catch {}

      const msg = current.enabled
        ? '云端规则已保存（定时调度器待第二单元部署后生效）'
        : '云端规则已保存（当前为停用状态）';

      return {
        success: true,
        target: 'cloud',
        message: msg,
      };
    } catch (err: any) {
      console.error('[AutomationStore] 云端同步规则失败:', err);
      if (get().activeUserId === saveUser && get().syncEpoch === saveEpoch) {
        set({
          isSaving: false,
          syncStatus: 'error',
          lastError: `云端同步失败: ${err.message || '网络连接异常'}`,
        });
      }
      return { success: false, error: err.message };
    }
  },

  generatePreview: () => {
    const current = get().rule;
    if (!current) return;

    const scheduleState = useScheduleStore.getState();
    const taskState = useTaskStore.getState();
    const activeUserId = get().activeUserId ?? null;

    // 核心安全防线 (P1 问题 1 修复)：
    // 严格核对任务与课表 Store 的当前活动用户上下文。
    // 在账号切换过渡期，若任一模块的分区尚未对齐（如自动化已切至 B，但任务 Store 仍在 A），
    // 视为“分区未就绪”，立即清空预览，坚决杜绝上一账号的待办与课程泄漏！
    const scheduleUserId = scheduleState.activeUserId ?? null;
    const taskUserId = taskState.currentUserId ?? null;

    if (scheduleUserId !== activeUserId || taskUserId !== activeUserId) {
      set({ previewDigest: null });
      return;
    }

    const now = new Date();
    const localDate = getLocalIsoDate(now, current.timezone);

    // 此时分区已完全对齐：读取云端确认数据 (syncedCourses, syncedTasks)，绝不混入草稿
    const confirmedCourses = scheduleState.syncedCourses || [];
    const courseMap = new Map<string, typeof confirmedCourses[0]>();
    for (const c of confirmedCourses) {
      if (c && c.id && !courseMap.has(c.id)) {
        courseMap.set(c.id, c);
      }
    }
    const cleanCourses = Array.from(courseMap.values());

    const confirmedTasks = taskState.syncedTasks || [];
    const taskMap = new Map<string, typeof confirmedTasks[0]>();
    for (const t of confirmedTasks) {
      if (t && t.id && !taskMap.has(t.id)) {
        taskMap.set(t.id, t);
      }
    }
    const cleanTasks = Array.from(taskMap.values());

    const healthState = useHealthStore.getState();
    const healthSummaryLines =
      current.includeHealthSummary &&
      (healthState.activeUserId || null) === (get().activeUserId || null)
        ? generateWeeklyHealthReport({
            workouts: healthState.workouts,
            sleepRecords: healthState.sleepRecords,
            recoveryRecords: healthState.recoveryRecords,
            weightRecords: healthState.weightRecords,
            habits: healthState.habits,
            habitLogs: healthState.habitLogs,
            todayDate: localDate,
          }).highlights
        : undefined;

    const digestData = aggregateDigestData({
      courses: cleanCourses,
      tasks: cleanTasks,
      localDate,
      timezone: current.timezone,
      semester: scheduleState.semester,
      includeSchedule: current.includeSchedule,
      includeTasks: current.includeTasks,
      nickname: '同学',
      healthSummaryLines,
    });

    const rendered = renderDeterministicDigest(digestData);
    set({ previewDigest: rendered });
  },

  /**
   * 5. 加载执行历史记录与投递日志
   */
  loadExecutionHistory: async () => {
    const userId = get().activeUserId;
    const requestUserId = userId;
    const requestEpoch = (get().historyEpoch || 0) + 1;
    set({ historyEpoch: requestEpoch, isLoadingHistory: true });

    // 先读本地缓存秒级上屏 (针对当前用户隔离缓存)
    const localItems = loadHistoryFromLocal(userId);
    if (get().activeUserId !== requestUserId || get().historyEpoch !== requestEpoch) {
      return;
    }
    set({ historyRuns: localItems });

    const supabase = getSupabase();
    if (supabase && userId && isSupabaseConfigured) {
      try {
        const columns = 'id, rule_id, local_date, kind, status, attempt_count, error_message, created_at, updated_at, daily_reports(subject, to_email, provider_message_id, body_text)';
        const queryHistory = (select: string) => supabase.from('automation_runs')
          .select(select).eq('user_id', userId).order('created_at', { ascending: false }).limit(20);
        let { data, error } = await queryHistory('additional_recipient_email, ' + columns);
        if (error?.code === '42703' || error?.code === 'PGRST204') {
          ({ data, error } = await queryHistory(columns));
        }

        // 核心时序防线：核对当前账号与世代！
        // 若在异步网络请求返回前用户已切换账号或发起了新的加载，立即丢弃，绝不污染新账号页面或存储！
        if (get().activeUserId !== requestUserId || get().historyEpoch !== requestEpoch) {
          return;
        }

        if (!error && Array.isArray(data)) {
          const cloudItems: AutomationHistoryItem[] = data.map((r: any) => {
            const report = Array.isArray(r.daily_reports)
              ? r.daily_reports[0]
              : r.daily_reports;
            const isDryRun =
              r.kind === 'test_send' ||
              (typeof report?.provider_message_id === 'string' &&
                report.provider_message_id.startsWith('resend_dryrun_'));
            return {
              id: r.id,
              runId: r.id,
              ruleId: r.rule_id,
              kind: r.kind || 'daily_digest',
              scheduledFor: r.local_date,
              executedAt: r.updated_at || r.created_at,
              status: isDryRun && r.status === 'sent' ? 'dry_run_success' : r.status,
              attemptCount: r.attempt_count || 1,
              recipientEmail: report?.to_email || r.additional_recipient_email || get().rule?.recipientEmail || '',
              subject: report?.subject,
              providerMessageId: report?.provider_message_id,
              errorMessage: r.error_message,
              bodyPreview: report?.body_text?.slice(0, 100),
              isDryRun,
            };
          });

          // 合并本地测试记录与云端记录
          const testItems = localItems.filter((item) => item.kind === 'test_send');
          const merged = [...testItems, ...cloudItems]
            .sort((a, b) => new Date(b.executedAt).getTime() - new Date(a.executedAt).getTime())
            .slice(0, 30);

          set({ historyRuns: merged, isLoadingHistory: false });
          saveHistoryToLocal(userId, merged);
          return;
        }
      } catch (err) {
        console.warn('[AutomationStore] 加载云端执行历史异常，保持本地状态:', err);
      }
    }

    if (get().activeUserId === requestUserId && get().historyEpoch === requestEpoch) {
      set({ isLoadingHistory: false });
    }
  },

  /**
   * 6. 立即触发一次测试发送演练
   */
  triggerTestSendNow: async () => {
    const currentRule = get().rule;
    if (!currentRule) {
      return { success: false, message: '自动化规则未就绪，无法触发测试发送' };
    }

    if (!currentRule.recipientEmail || !currentRule.recipientEmail.includes('@')) {
      return { success: false, message: '请先在左侧输入有效的接收邮箱，再进行测试发送' };
    }

    set({ isTestSending: true, testSendResult: null });

    try {
      // 重新生成最新确定性渲染数据
      get().generatePreview();
      const preview = get().previewDigest;
      if (!preview) {
        throw new Error('晨报数据聚合渲染失败，请检查排课与待办数据');
      }

      const userId = get().activeUserId || 'guest';
      const localDate = getLocalIsoDate(new Date(), currentRule.timezone);

      // 安全邮件适配器：默认 dryRun 保护，杜绝无授权外发
      const mailer = new ResendMailAdapter({ dryRun: true });
      const idempotencyKey = `test_send_${currentRule.id}_${localDate}_${Date.now()}`;

      const res = await mailer.send({
        idempotencyKey,
        from: 'Personal Hub <digest@personal-hub.app>',
        to: currentRule.recipientEmail,
        subject: `[测试发送] ${preview.subject}`,
        bodyText: preview.bodyText,
        bodyHtml: preview.bodyHtml,
      });

      const historyItem: AutomationHistoryItem = {
        id: crypto.randomUUID(),
        runId: crypto.randomUUID(),
        ruleId: currentRule.id,
        kind: 'test_send',
        scheduledFor: localDate,
        executedAt: new Date().toISOString(),
        status: res.success ? 'sent' : 'failed_terminal',
        attemptCount: 1,
        recipientEmail: currentRule.recipientEmail,
        subject: `[测试发送] ${preview.subject}`,
        providerMessageId: res.providerMessageId,
        errorMessage: res.errorMessage,
        bodyPreview: preview.bodyText.slice(0, 120),
        isDryRun: true,
      };

      const updatedHistory = [historyItem, ...get().historyRuns].slice(0, 30);
      set({
        historyRuns: updatedHistory,
        isTestSending: false,
        testSendResult: {
          success: res.success,
          message: res.success
            ? `测试发送演练成功！业务数据只读聚合完成，任务与快照在隔离内存中流转，正式任务与真实外发 0 触碰 (MessageID: ${res.providerMessageId})`
            : `测试发送失败: ${res.errorMessage}`,
          timestamp: new Date().toLocaleTimeString(),
        },
      });

      saveHistoryToLocal(userId, updatedHistory);

      return {
        success: res.success,
        message: res.success
          ? `测试发送演练成功！已完成数据只读聚合与隔离内存流转，日志已记录至下方执行列表。`
          : `测试发送失败: ${res.errorMessage}`,
      };
    } catch (err: any) {
      const errMsg = err.message || '测试发送异常';
      set({
        isTestSending: false,
        testSendResult: {
          success: false,
          message: errMsg,
          timestamp: new Date().toLocaleTimeString(),
        },
      });
      return { success: false, message: errMsg };
    }
  },
}));
