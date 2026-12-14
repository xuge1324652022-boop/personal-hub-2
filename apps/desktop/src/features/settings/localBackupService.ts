import { z } from 'zod';
/** 汇集本地业务数据并校验可导入的备份格式。 */

import { getSafeStorage } from '@/shared/safeStorage';
import { useTaskStore, V2_STORAGE_KEY } from '../tasks/taskStore';
import { useSettingsStore } from './settingsStore';
import { useChatSessionStore, CHAT_HISTORY_STORAGE_PREFIX, CHAT_DRAFT_STORAGE_PREFIX } from '../assistant/chatSessionStore';
import { useScheduleStore } from '../schedule/scheduleStore';
import { useHealthStore } from '../health/healthStore';
import { useAutomationStore } from '../automation/automationStore';

export const LOCAL_BACKUP_APP_ID = 'personal-hub-desktop';
export const LOCAL_BACKUP_SCHEMA_VERSION = 1;

export type BackupSlotKey =
  | 'tasks'
  | 'coursesSynced'
  | 'coursesDrafts'
  | 'semesterConfig'
  | 'health'
  | 'automationRule'
  | 'automationHistory'
  | 'chatHistory'
  | 'chatDraft'
  | 'settings'
  | 'aiConfig';

export interface LocalBackupSummary {
  moduleCount: number;
  tasksCount: number;
  coursesCount: number;
  workoutsCount: number;
  chatMessagesCount: number;
}

export interface LocalBackupPayload {
  app: typeof LOCAL_BACKUP_APP_ID;
  schemaVersion: typeof LOCAL_BACKUP_SCHEMA_VERSION;
  exportedAt: string;
  sourceUserId: string | null;
  entries: Partial<Record<BackupSlotKey, unknown>>;
  summary: LocalBackupSummary;
}

const SENSITIVE_KEY_RE =
  /(?:api_?key|session_?keys|last_?persisted_?key_?map|access_?token|refresh_?token|id_?token|password|secret|credential)/i;

/**
 * 递归剥离任何潜在涉密字段，确保导出文件绝不含 API 密钥、OAuth 令牌或密码
 */
export function stripSensitiveFields(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripSensitiveFields(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (["__proto__", "constructor", "prototype"].includes(k) || SENSITIVE_KEY_RE.test(k)) {
        continue;
      }
      out[k] = stripSensitiveFields(v);
    }
    return out;
  }
  return value;
}

function resolveStorageKeys(userId: string | null): Record<BackupSlotKey, string> {
  const uid = userId || 'guest';
  return {
    tasks: userId ? `${V2_STORAGE_KEY}:${userId}` : V2_STORAGE_KEY,
    coursesSynced: `personal-hub:courses-synced:${uid}`,
    coursesDrafts: `personal-hub:courses-drafts:${uid}`,
    semesterConfig: `personal-hub:semester-config:${uid}`,
    health: `personal-hub:health-v1:${uid}`,
    automationRule: `personal-hub:automation-rule:${uid}`,
    automationHistory: `personal-hub:automation-history:${uid}`,
    chatHistory: `${CHAT_HISTORY_STORAGE_PREFIX}${uid}`,
    chatDraft: `${CHAT_DRAFT_STORAGE_PREFIX}${uid}`,
    settings: 'personal-hub:settings-v2',
    aiConfig: 'personal-hub:ai-config-v2',
  };
}

function safeReadEntry(storage: Storage, key: string): unknown | undefined {
  const raw = storage.getItem(key);
  if (raw === null || raw === undefined) return undefined;
  try {
    return stripSensitiveFields(JSON.parse(raw));
  } catch {
    // 聊天草稿等纯文本键
    return raw;
  }
}

function computeSummary(entries: Partial<Record<BackupSlotKey, unknown>>): LocalBackupSummary {
  const moduleCount = Object.keys(entries).length;

  let tasksCount = 0;
  const tasksEntry = entries.tasks as any;
  if (Array.isArray(tasksEntry?.state?.tasks)) {
    tasksCount = tasksEntry.state.tasks.length;
  } else if (Array.isArray(tasksEntry?.state?.syncedTasks) || Array.isArray(tasksEntry?.state?.draftTasks)) {
    tasksCount = (tasksEntry.state.syncedTasks?.length || 0) + (tasksEntry.state.draftTasks?.length || 0);
  } else if (Array.isArray(tasksEntry?.tasks)) {
    tasksCount = tasksEntry.tasks.length;
  }

  const synced = Array.isArray(entries.coursesSynced) ? entries.coursesSynced : [];
  const drafts = Array.isArray(entries.coursesDrafts) ? entries.coursesDrafts : [];
  const seenCourseIds = new Set<string>();
  for (const c of [...synced, ...drafts] as any[]) {
    if (c?.id) seenCourseIds.add(String(c.id));
  }
  const coursesCount = seenCourseIds.size;

  let workoutsCount = 0;
  const healthEntry = entries.health as any;
  if (Array.isArray(healthEntry?.workouts)) {
    workoutsCount = healthEntry.workouts.length;
  }

  let chatMessagesCount = 0;
  const chatEntry = entries.chatHistory as any;
  if (Array.isArray(chatEntry?.messages)) {
    chatMessagesCount = chatEntry.messages.length;
  }

  return {
    moduleCount,
    tasksCount,
    coursesCount,
    workoutsCount,
    chatMessagesCount,
  };
}

export interface ExportLocalBackupResult {
  backup: LocalBackupPayload;
  jsonString: string;
  suggestedFileName: string;
  summary: LocalBackupSummary;
}

/**
 * 导出当前账号的非涉密本地数据快照
 */
export function exportLocalBackup(userId: string | null): ExportLocalBackupResult {
  const storage = getSafeStorage();
  const keyMap = resolveStorageKeys(userId);
  const entries: Partial<Record<BackupSlotKey, unknown>> = {};

  for (const [slot, storageKey] of Object.entries(keyMap) as Array<[BackupSlotKey, string]>) {
    if (slot === 'aiConfig') continue;
    const val = slot === 'chatDraft' ? storage.getItem(storageKey) ?? undefined : safeReadEntry(storage, storageKey);
    if (val !== undefined) {
      entries[slot] = val;
    }
  }

  const exportedAt = new Date().toISOString();
  const summary = computeSummary(entries);
  const backup: LocalBackupPayload = {
    app: LOCAL_BACKUP_APP_ID,
    schemaVersion: LOCAL_BACKUP_SCHEMA_VERSION,
    exportedAt,
    sourceUserId: userId,
    entries,
    summary,
  };

  const stamp = exportedAt.replace(/[:.]/g, '-').slice(0, 19);
  const suggestedFileName = `personal-hub-backup-${stamp}.json`;

  return {
    backup,
    jsonString: JSON.stringify(backup, null, 2),
    suggestedFileName,
    summary,
  };
}

export interface RestoreLocalBackupResult {
  success: boolean;
  restoredSlots: BackupSlotKey[];
  summary?: LocalBackupSummary;
  error?: string;
}

const VALID_SLOTS = new Set<BackupSlotKey>([
  'tasks',
  'coursesSynced',
  'coursesDrafts',
  'semesterConfig',
  'health',
  'automationRule',
  'automationHistory',
  'chatHistory',
  'chatDraft',
  'settings',
  'aiConfig',
]);

/**
 * 校验并从备份 JSON 恢复当前账号本地数据，并热刷新各模块状态
 */
const id = z.string().min(1).max(256);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const record = z.looseObject({ id, userId: z.string().nullable().optional() });
const course = record.extend({
  name: id, dayOfWeek: z.number().int().min(1).max(7),
  startTime: z.string(), endTime: z.string(), weeks: z.array(z.number().int().positive()).optional(),
});
const task = record.extend({ title:z.string(), status:z.string(), priority:z.string().optional() });
const taskState = z.looseObject({
  tasks:z.array(task).optional(), syncedTasks:z.array(task).optional(), draftTasks:z.array(task).optional(),
}).refine(v=>Boolean(v.tasks || v.syncedTasks || v.draftTasks));
const message = record.extend({role:z.enum(['user','assistant']),content:z.string()});
const activity = record.extend({date:day,source:z.enum(['manual','suunto_mcp']),version:z.number().int().nonnegative().optional()});
const settings = z.object({
  theme:z.enum(['dark','light','system']).optional(),deepseekModel:id.optional(),
  autoStart:z.boolean().optional(),minimizeToTray:z.boolean().optional(),
  digestRecipientEmail:z.string().optional(),digestTime:z.string().optional(),digestEnabled:z.boolean().optional(),
});
const wrapped = (schema:z.ZodType) => z.object({state:schema, version:z.number().optional()});
const slotSchemas: Record<Exclude<BackupSlotKey,'aiConfig'>,z.ZodType> = {
  tasks:z.union([wrapped(taskState),taskState]),
  settings:z.union([wrapped(settings),settings.refine(v=>Object.keys(v).length>0)]),
  coursesSynced:z.array(course), coursesDrafts:z.array(course),
  semesterConfig:z.looseObject({startDate:day,totalWeeks:z.number().int().positive().optional()}),
  health:z.looseObject({
    workouts:z.array(record), sleepRecords:z.array(record).optional(), recoveryRecords:z.array(record).optional(),
    weightRecords:z.array(record).optional(), habits:z.array(record).optional(), habitLogs:z.array(record).optional(),
    dailyActivities:z.array(activity).optional(), deletedDailyActivityKeys:z.array(z.string()).optional(),
    dailyActivitySync:z.looseObject({
      baseline:z.record(z.string(),z.object({version:z.number().int().nonnegative(),updatedAt:z.string()})),
      pending:z.array(z.looseObject({key:z.string().regex(/^(manual|suunto_mcp):\d{4}-\d{2}-\d{2}$/),
        op:z.enum(['upsert','delete']), record:activity.optional(), queuedAt:z.string()})),
    }).optional(),
    aiHealthSharingEnabled:z.boolean().optional(),
  }),
  automationRule:z.object({rule:record.extend({enabled:z.boolean(),sendTime:z.string(),recipientEmail:z.string()}),
    isDraftDirty:z.boolean(),draftVersion:z.number().int()}),
  automationHistory:z.array(z.record(z.string(),z.unknown())),
  chatDraft:z.string(),
  chatHistory:z.union([z.array(message),z.object({version:z.number(),messages:z.array(message),
    savedConversations:z.array(z.object({id,updatedAt:z.number(),draft:z.string(),messages:z.array(message)})).optional()})]),
};

export async function restoreLocalBackup(
  rawJson: string,
  targetUserId: string | null
): Promise<RestoreLocalBackupResult> {
  if (rawJson.length > 64 * 1024 * 1024) {
    return { success:false, restoredSlots:[], error:'备份过大，无法安全读取。' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      success: false,
      restoredSlots: [],
      error: '备份文件不是有效的 JSON 格式，已中止恢复，原有数据保持不变。',
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return {
      success: false,
      restoredSlots: [],
      error: '备份文件内容结构无效，已中止恢复。',
    };
  }

  const doc = parsed as Record<string, unknown>;
  if (doc.app !== LOCAL_BACKUP_APP_ID) {
    return {
      success: false,
      restoredSlots: [],
      error: '该文件不是 Personal Hub Desktop 导出的有效备份文件，已中止恢复。',
    };
  }
  if (doc.schemaVersion !== LOCAL_BACKUP_SCHEMA_VERSION) {
    return {
      success: false,
      restoredSlots: [],
      error: `不支持的备份格式版本 (${String(doc.schemaVersion)})，当前仅支持 v${LOCAL_BACKUP_SCHEMA_VERSION}。`,
    };
  }
  if (!doc.entries || typeof doc.entries !== 'object' || Array.isArray(doc.entries)) {
    return {
      success: false,
      restoredSlots: [],
      error: '备份文件缺少有效的数据条目 (entries)，已中止恢复。',
    };
  }

  const storage = getSafeStorage();
  const keyMap = resolveStorageKeys(targetUserId);
  const rawEntries = doc.entries as Record<string, unknown>;
  if (doc.sourceUserId != null && doc.sourceUserId !== targetUserId) {
    return {success:false,restoredSlots:[],error:'请切换到导出备份时的账号再恢复。'};
  }
  const sanitizedEntries: Partial<Record<BackupSlotKey, unknown>> = {};
  const restoredSlots: BackupSlotKey[] = [];

  const previous = new Map<string,string|null>();
  try {
    for (const [slot, val] of Object.entries(rawEntries)) {
      if (slot === 'aiConfig' || !VALID_SLOTS.has(slot as BackupSlotKey) || val == null) continue;
      const name = slot as Exclude<BackupSlotKey,'aiConfig'>;
      const parsedSlot = slotSchemas[name].safeParse(stripSensitiveFields(val));
      if (!parsedSlot.success) return {success:false,restoredSlots:[],error:'备份条目格式错误：'+name};
      if (name === 'health') {
        // Never grant health access through a backup.
        (parsedSlot.data as {aiHealthSharingEnabled:boolean}).aiHealthSharingEnabled =
          useHealthStore.getState().activeUserId === targetUserId && useHealthStore.getState().aiHealthSharingEnabled === true;
      }
      sanitizedEntries[name] = parsedSlot.data;
    }
    const entries = Object.keys(sanitizedEntries) as BackupSlotKey[];
    if (!entries.length) return {success:false,restoredSlots:[],error:'没有可安全恢复的数据。'};
    for (const name of entries) {
      const storageKey = keyMap[name];
      const value = sanitizedEntries[name];
      const encoded = name === 'chatDraft' ? String(value) : JSON.stringify(value);
      previous.set(storageKey, storage.getItem(storageKey));
      storage.setItem(storageKey, encoded);
      if (storage.getItem(storageKey) !== encoded) throw new Error('写入校验失败');
      restoredSlots.push(name);
    }
  } catch {
    let rollbackFailed = false;
    for (const [key,old] of [...previous].reverse()) {
      try {
        if (storage.getItem(key) !== old) {
          if (old === null) storage.removeItem(key);
          else storage.setItem(key,old);
        }
        if (storage.getItem(key) !== old) rollbackFailed = true;
      } catch { rollbackFailed = true; }
    }
    return {success:false,restoredSlots:rollbackFailed ? restoredSlots : [],
      error:rollbackFailed ? '存储异常，无法完整回滚，请保留备份。' : '恢复失败，已保留原数据。'};
  }

  // 热刷新各 Store 状态，确保恢复后界面立即呈现最新数据
  try {
    if (sanitizedEntries.settings && typeof sanitizedEntries.settings === 'object') {
      const settingsDoc = sanitizedEntries.settings as any;
      const settingsState = settingsDoc?.state && typeof settingsDoc.state === 'object' ? settingsDoc.state : settingsDoc;
      if (settingsState.theme === 'dark' || settingsState.theme === 'light') {
        useSettingsStore.getState().setTheme(settingsState.theme);
      }
      if (typeof settingsState.deepseekModel === 'string' && settingsState.deepseekModel.trim()) {
        useSettingsStore.getState().setDeepseekModel(settingsState.deepseekModel);
      }
      if (typeof settingsState.autoStart === 'boolean') {
        useSettingsStore.getState().setAutoStart(settingsState.autoStart);
      }
      if (typeof settingsState.minimizeToTray === 'boolean') {
        useSettingsStore.getState().setMinimizeToTray(settingsState.minimizeToTray);
      }
    }
    if (sanitizedEntries.tasks) {
      useTaskStore.getState().loadFromStorage(targetUserId);
    }
    if (sanitizedEntries.coursesSynced || sanitizedEntries.coursesDrafts || sanitizedEntries.semesterConfig) {
      const nextPatch: Record<string, unknown> = {
        activeUserId: targetUserId,
      };
      if (Array.isArray(sanitizedEntries.coursesSynced)) {
        nextPatch.syncedCourses = sanitizedEntries.coursesSynced;
      }
      if (Array.isArray(sanitizedEntries.coursesDrafts)) {
        nextPatch.draftCourses = sanitizedEntries.coursesDrafts;
        nextPatch.syncStatus = (sanitizedEntries.coursesDrafts as unknown[]).length > 0 ? 'has_drafts' : 'synced';
      }
      if (sanitizedEntries.semesterConfig && typeof sanitizedEntries.semesterConfig === 'object') {
        nextPatch.semester = sanitizedEntries.semesterConfig;
      }
      useScheduleStore.setState(nextPatch as any);
    }
    if (sanitizedEntries.chatHistory || sanitizedEntries.chatDraft) {
      useChatSessionStore.getState().initializeForUser(targetUserId);
    }
    if (sanitizedEntries.health) {
      await useHealthStore.getState().initializeForUser(targetUserId);
    }
    if (sanitizedEntries.automationRule || sanitizedEntries.automationHistory) {
      await useAutomationStore.getState().initializeForUser(targetUserId);
    }
  } catch (err) {
    console.warn('[LocalBackupService] 恢复后热刷新部分 Store 出现非致命提示:', err);
  }

  return {
    success: true,
    restoredSlots,
    summary: computeSummary(sanitizedEntries),
  };
}
