/** 执行已确认办公计划，管理课表草稿、简报导出及撤销回执。 */

import { computeScheduleReplaceDiff } from './scheduleReplaceDiff';
import { createUuidV4 } from '@/shared/uuid';
import { clockRangesOverlap } from '@/shared/dateTime';
import { isValidCalendarDate } from '@personal-hub/contracts';
import { useAuthStore } from '@/features/auth/authStore';
import { useModuleRegistryStore } from '@/modules/moduleRegistryStore';
import {
  readPersistedScheduleSnapshot,
  useScheduleStore,
} from '@/features/schedule/scheduleStore';
import { getMergedUserCourses } from '@/features/schedule/scheduleToolsService';
import { useTaskStore } from '@/features/tasks/taskStore';
import {
  renderMinutesActionBriefMarkdown,
  writeOfficeBriefMarkdown,
} from './briefFileService';
import {
  computeOfficeSourceVersion,
  executeScheduleQueryAgenda,
} from './officeTools';
import type { MinutesActionItemDraft, OfficePreviewState } from './officeTypes';

// 进程内幂等执行互斥锁（阻止并发双击确认或请求超时期间重复提交）
const inFlightPlanIds = new Set<string>();
const completedPlanSnapshots = new Map<string, OfficePreviewState>();

export function _resetOfficeExecutionLocksForTests(): void {
  inFlightPlanIds.clear();
  completedPlanSnapshots.clear();
}

export interface ConfirmOfficePreviewResult {
  ignored?: boolean;
  nextPreview: OfficePreviewState;
  summaryNote: string;
}

function resolveCurrentLiveUserId(sessionUserId: string | null): string | null {
  const authUser = useAuthStore.getState().user;
  return authUser?.id ?? sessionUserId ?? null;
}

function buildAccountSwitchInvalidation(
  preview: OfficePreviewState,
  originalUserId: string | null,
  liveUserId: string | null
): ConfirmOfficePreviewResult {
  const invalidated: OfficePreviewState = {
    ...preview,
    status: 'invalidated',
    error: `账号已切换（原操作账号：${originalUserId || '访客'}，当前账号：${liveUserId || '访客'}），为防跨账号误覆盖已禁止撤销恢复。`,
  };
  return {
    nextPreview: invalidated,
    summaryNote: `\n\n⚠️ [禁止跨账号撤销] ${invalidated.error}`,
  };
}

/** 课表指纹可用的最小字段集，避免为此引入 Course 类型耦合 */
interface FingerprintableCourse {
  id: string;
  name: string;
  teacher?: string;
  classroom?: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  weeks: number[];
  weekType?: string;
}

/**
 * 生成单门课程的内容指纹。
 * 撤销课表替换前用它复核：如果指纹变了，说明用户替换后又手动改过，不能整表覆盖。
 */
export function courseFingerprintLine(course: FingerprintableCourse): string {
  return [
    course.name.trim(),
    (course.teacher || '').trim(),
    (course.classroom || '').trim(),
    course.dayOfWeek,
    course.startTime,
    course.endTime,
    [...(course.weeks || [])].sort((a, b) => a - b).join(','),
    course.weekType || '',
  ].join('|');
}

export function buildCourseFingerprint(
  courses: readonly FingerprintableCourse[]
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const course of courses) {
    map[course.id] = courseFingerprintLine(course);
  }
  return map;
}

function buildRichTaskDescription(item: MinutesActionItemDraft): string | undefined {
  const parts: string[] = [];
  if (item.owner.trim()) {
    parts.push(`责任人：${item.owner.trim()}`);
  }
  if (item.timeSlot.trim()) {
    parts.push(`建议时段：${item.timeSlot.trim()}`);
  }
  if (item.notes.trim()) {
    parts.push(item.notes.trim());
  }
  return parts.length > 0 ? parts.join(' | ') : undefined;
}

/**
 * 确认并执行办公预览（支持单条待办创建与会议纪要批量创建待办 + 本地 Markdown 简报导出）
 * 安全与幂等保障：
 * 1. 重新校验当前活跃账号与预览生成时账号一致，切换账号后旧预览立即失效（invalidated）；
 * 2. 重新校验 tasks 模块启用权限；
 * 3. 每条行动项持久化绑定 `createdTaskId`：重复确认、超时重试或导出失败后重试绝不二次新建待办；
 * 4. 待办保存与简报导出分步核算：若待办已保存但简报导出失败，标记 `partial_failed` 并支持单独重试导出。
 */
export interface ConfirmOfficePreviewOptions {
  /** 每条待办写入后实时回调，供外层立即持久化中间态 createdTaskId，进一步防崩溃重复 */
  onProgress?: (partialPreview: OfficePreviewState) => void;
}

export async function confirmOfficePreviewExecution(
  preview: OfficePreviewState,
  expectedSessionUserId: string | null,
  options?: ConfirmOfficePreviewOptions
): Promise<ConfirmOfficePreviewResult> {
  if (inFlightPlanIds.has(preview.planId)) {
    return {
      ignored: true,
      nextPreview: preview,
      summaryNote: '该确认请求正在执行中，已忽略重复点击。',
    };
  }

  if (preview.status === 'executed' || preview.status === 'reverted') {
    return {
      ignored: true,
      nextPreview: preview,
      summaryNote:
        preview.status === 'reverted'
          ? '该课表替换方案已撤销并恢复原课表，不再重复执行。'
          : '该行动方案已完成执行，不会重复生效。',
    };
  }

  // 1. 账号归属实时重校验
  const liveUserId = resolveCurrentLiveUserId(expectedSessionUserId);
  if ((preview.userId || null) !== (liveUserId || null)) {
    const invalidated: OfficePreviewState = {
      ...preview,
      status: 'invalidated',
      error: `账号已切换（预览创建账号：${preview.userId || '访客'}，当前账号：${liveUserId || '访客'}），旧预览已自动失效，未执行任何写入。`,
    };
    return {
      nextPreview: invalidated,
      summaryNote: `\n\n⚠️ [预览已失效] ${invalidated.error}`,
    };
  }

  // 1.5 分支处理：整张课表替换预览（带一键撤销快照）
  if (preview.kind === 'schedule_replace_plan') {
    if (!useModuleRegistryStore.getState().isModuleEnabled('schedule')) {
      const failedPerm: OfficePreviewState = {
        ...preview,
        status: 'failed',
        error: '课表/日历模块当前处于停用状态，无法替换课表。请先在设置中启用课表模块后重试。',
      };
      return {
        nextPreview: failedPerm,
        summaryNote: `\n\n⚠️ [权限不足] ${failedPerm.error}`,
      };
    }

    const plan = preview.scheduleReplacePlan;
    const selectedCourses = (plan?.courses || []).filter((c) => c.selected);
    if (!plan || selectedCourses.length === 0) {
      return {
        nextPreview: {
          ...preview,
          status: 'failed',
          error: '请至少勾选 1 门有效课程后再确认替换整张课表。',
        },
        summaryNote: '',
      };
    }

    for (const c of selectedCourses) {
      if (!c.name.trim() || c.dayOfWeek < 1 || c.dayOfWeek > 7 || c.startTime >= c.endTime || c.weeks.length === 0) {
        return {
          nextPreview: {
            ...preview,
            status: 'failed',
            error: `课程《${c.name || '未命名'}》的时间或周次配置无效，请核对后再确认替换。`,
          },
          summaryNote: '',
        };
      }
    }

    inFlightPlanIds.add(preview.planId);
    try {
      let schedStore = useScheduleStore.getState();
      if (!schedStore.semesterLoaded || (schedStore.activeUserId || null) !== (liveUserId || null)) {
        await schedStore.initializeForUser(liveUserId);
        schedStore = useScheduleStore.getState();
      }

      const currentVersion = computeOfficeSourceVersion(liveUserId);
      if (preview.sourceVersion && preview.sourceVersion !== currentVersion) {
        const latestExisting = getMergedUserCourses(schedStore.syncedCourses, schedStore.draftCourses);
        const refreshedDiff = computeScheduleReplaceDiff(latestExisting, plan.courses);
        const versionBlocked: OfficePreviewState = {
          ...preview,
          sourceVersion: currentVersion,
          status: 'failed',
          scheduleReplacePlan: {
            ...plan,
            existingCount: latestExisting.length,
            diff: refreshedDiff,
          },
          error:
            '检测到预览生成后本机课表发生了变更，已为您刷新最新整表差异，请核对后再次点击确认替换。',
        };
        return {
          nextPreview: versionBlocked,
          summaryNote: `\n\n⚠️ [课表版本变更需复核] ${versionBlocked.error}`,
        };
      }

      const currentSemesterId = schedStore.semester.id;
      const { previousSnapshot, createdCourses } = await schedStore.replaceScheduleCourses(
        selectedCourses.map((c) => ({
          semesterId: currentSemesterId,
          name: c.name.trim(),
          teacher: c.teacher.trim() || undefined,
          classroom: c.classroom.trim() || undefined,
          dayOfWeek: c.dayOfWeek,
          startTime: c.startTime,
          endTime: c.endTime,
          weeks: [...c.weeks],
          weekType: c.weekType,
          source: 'ai' as const,
        }))
      );

      // 权威回读核验：确认内存中与持久化存储中均已替换为全新课表
      const postStore = useScheduleStore.getState();
      const postMerged = getMergedUserCourses(postStore.syncedCourses, postStore.draftCourses);
      const persisted = readPersistedScheduleSnapshot(liveUserId);
      const createdIdSet = new Set(createdCourses.map((c) => c.id));
      const storeMatches =
        postMerged.length === createdCourses.length &&
        postMerged.every((c) => createdIdSet.has(c.id));
      if (!storeMatches) {
        await useScheduleStore
          .getState()
          .restoreScheduleSnapshot(previousSnapshot, liveUserId);
        throw new Error('替换后回读课表状态不一致，已自动回滚并恢复原课表。');
      }
      if (typeof window !== 'undefined' && window.localStorage) {
        const persistedMerged = getMergedUserCourses(persisted.syncedCourses, persisted.draftCourses);
        if (persistedMerged.length !== createdCourses.length) {
          await useScheduleStore
            .getState()
            .restoreScheduleSnapshot(previousSnapshot, liveUserId);
          throw new Error('替换后本地存储回读核验不一致，已自动回滚并恢复原课表。');
        }
      }

      const appliedAt = new Date().toISOString();
      const donePreview: OfficePreviewState = {
        ...preview,
        status: 'executed',
        scheduleReplacePlan: {
          ...plan,
          appliedCount: createdCourses.length,
          appliedCourseIds: createdCourses.map((c) => c.id),
          appliedAt,
          // 记录替换完成时的内容指纹，供撤销前复核
          appliedFingerprint: buildCourseFingerprint(
            getMergedUserCourses(postStore.syncedCourses, postStore.draftCourses)
          ),
          undoSnapshot: previousSnapshot,
        },
        error: undefined,
      };
      completedPlanSnapshots.set(preview.planId, donePreview);
      return {
        nextPreview: donePreview,
        summaryNote: `\n\n✅ [已替换整张课表（仅本机草稿）] 已写入 ${createdCourses.length} 门新课程到本机课表草稿（尚未同步至云端或其他设备，请前往课表页核对并手动提交同步；原课表 ${plan.existingCount} 门已备份快照）。如需还原，可随时点击下方卡片「一键撤销并恢复原课表」。`,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err || '替换整张课表失败');
      return {
        nextPreview: {
          ...preview,
          status: 'failed',
          error: errMsg,
        },
        summaryNote: `\n\n⚠️ [课表替换失败] ${errMsg}`,
      };
    } finally {
      inFlightPlanIds.delete(preview.planId);
    }
  }

  // 2. 模块权限实时重校验
  if (!useModuleRegistryStore.getState().isModuleEnabled('tasks')) {
    const failedPerm: OfficePreviewState = {
      ...preview,
      status: 'failed',
      error: '待办模块当前处于停用状态，无法保存待办事项。请先在设置中启用待办模块后重试。',
    };
    return {
      nextPreview: failedPerm,
      summaryNote: `\n\n⚠️ [权限不足] ${failedPerm.error}`,
    };
  }

  const selectedItems = preview.items.filter((it) => it.selected);
  if (selectedItems.length === 0) {
    const failedEmpty: OfficePreviewState = {
      ...preview,
      status: 'failed',
      error: '请至少勾选 1 条需要保存的行动项后再确认。',
    };
    return {
      nextPreview: failedEmpty,
      summaryNote: '',
    };
  }

  // 校验必填标题与合法日期格式
  for (const it of selectedItems) {
    if (!it.title.trim()) {
      return {
        nextPreview: {
          ...preview,
          status: 'failed',
          error: '存在标题为空的行动项，请补充标题后再确认。',
        },
        summaryNote: '',
      };
    }
    if (it.dueDate.trim() && (!/^\d{4}-\d{2}-\d{2}$/.test(it.dueDate.trim()) || !isValidCalendarDate(it.dueDate.trim()))) {
      return {
        nextPreview: {
          ...preview,
          status: 'failed',
          error: `行动项「${it.title}」的截止日期「${it.dueDate}」不是有效日历日期（格式需为 YYYY-MM-DD），请修正后重试。`,
        },
        summaryNote: '',
      };
    }
  }

  inFlightPlanIds.add(preview.planId);
  try {
    let taskStore = useTaskStore.getState();
    if (!taskStore.isInitialized || (taskStore.currentUserId || null) !== (liveUserId || null)) {
      taskStore.loadFromStorage(liveUserId);
      taskStore = useTaskStore.getState();
    }

    // 3. 数据版本重校验（仅针对首次确认，排除已创建部分待办或已落盘任一预生成 ID 后的幂等重试）
    const liveTaskIds = new Set(
      [...useTaskStore.getState().tasks, ...useTaskStore.getState().draftTasks].map((t) => t.id)
    );
    const hasPartialCreated = preview.items.some(
      (it) =>
        Boolean(it.createdTaskId) ||
        Boolean(it.targetTaskId && liveTaskIds.has(it.targetTaskId))
    );
    const currentVersion = computeOfficeSourceVersion(liveUserId);
    if (!hasPartialCreated && preview.sourceVersion && preview.sourceVersion !== currentVersion) {
      const liveOpenTasks = useTaskStore.getState().tasks.filter((t) => t.status !== 'done');
      let hasNewConflict = false;
      const recheckedItems: MinutesActionItemDraft[] = [];

      for (const it of preview.items) {
        if (!it.selected) {
          recheckedItems.push(it);
          continue;
        }
        const nextConflicts = [...it.scheduleConflicts];
        let nextDup = it.duplicateExistingTaskTitle;
        const dupNow = liveOpenTasks.find(
          (t) => t.title.trim().toLowerCase() === it.title.trim().toLowerCase()
        );
        if (dupNow && !nextDup) {
          nextDup = dupNow.title;
          hasNewConflict = true;
        }

        if (it.dueDate.trim() && useModuleRegistryStore.getState().isModuleEnabled('schedule')) {
          const { output: schedLatest } = await executeScheduleQueryAgenda(
            { targetDate: it.dueDate.trim(), period: 'all' },
            liveUserId
          );
          if (schedLatest.status === 'ok' && schedLatest.courses.length > 0) {
            if (preview.kind === 'single_task_create' && preview.conditionBasis) {
              hasNewConflict = true;
              const msg = `${it.dueDate} 最新课表新增了课程《${schedLatest.courses[0].name}》，原“无课”条件已不再成立`;
              if (!nextConflicts.includes(msg)) nextConflicts.push(msg);
            } else if (it.timeSlot.trim()) {
              const slotParts = it.timeSlot.match(/^(\d{1,2}:\d{2})\s*[-–~]\s*(\d{1,2}:\d{2})$/);
              if (slotParts) {
                for (const c of schedLatest.courses) {
                  if (clockRangesOverlap(c.startTime, c.endTime, slotParts[1], slotParts[2])) {
                    const cMsg = `${it.dueDate} ${c.startTime}–${c.endTime} 与最新排课《${c.name}》冲突`;
                    if (!nextConflicts.includes(cMsg)) {
                      nextConflicts.push(cMsg);
                      hasNewConflict = true;
                    }
                  }
                }
              }
            }
          }
        }

        recheckedItems.push({
          ...it,
          scheduleConflicts: nextConflicts,
          duplicateExistingTaskTitle: nextDup,
        });
      }

      if (hasNewConflict) {
        const versionBlocked: OfficePreviewState = {
          ...preview,
          sourceVersion: currentVersion,
          items: recheckedItems,
          status: 'failed',
          error:
            '检测到预览生成后本机日程或待办发生了变更，存在新的同名重复或时段冲突（已在卡片更新标出）。请核对调整后再次确认。',
        };
        return {
          nextPreview: versionBlocked,
          summaryNote: `\n\n⚠️ [版本变更需复核] ${versionBlocked.error}`,
        };
      }
    }

    const updatedItems: MinutesActionItemDraft[] = preview.items.map((it) => ({
      ...it,
      targetTaskId: it.targetTaskId || it.createdTaskId || createUuidV4(),
    }));
    const savedTaskIds: string[] = [];

    try {
      // 阶段一：幂等批量创建待办（基于预生成稳定 targetTaskId + Store 级 ID 去重 + 逐条进度落盘，崩溃重试零重复）
      for (const item of updatedItems) {
        if (!item.selected) continue;

        const stableId = item.createdTaskId || item.targetTaskId!;
        const livePool = [
          ...useTaskStore.getState().tasks,
          ...useTaskStore.getState().draftTasks,
        ];
        const existingById = livePool.find((t) => t.id === stableId);

        if (existingById) {
          item.createdTaskId = existingById.id;
          item.targetTaskId = existingById.id;
          savedTaskIds.push(existingById.id);
          continue;
        }

        const dueClean = item.dueDate.trim() || undefined;
        const desc = buildRichTaskDescription(item);

        const addRes = await useTaskStore.getState().addTaskAsync({
          id: stableId,
          title: item.title.trim(),
          priority: item.priority,
          dueDate: dueClean,
          description: desc,
          source: 'ai',
        });

        item.createdTaskId = addRes.task.id;
        item.targetTaskId = addRes.task.id;
        savedTaskIds.push(addRes.task.id);

        options?.onProgress?.({
          ...preview,
          items: updatedItems.map((x) => ({ ...x })),
          status: 'executing',
        });
      }
    } catch (batchErr) {
      const errMsg = batchErr instanceof Error ? batchErr.message : String(batchErr || '批量写入待办中断');
      return {
        nextPreview: {
          ...preview,
          items: updatedItems,
          status: savedTaskIds.length > 0 ? 'partial_failed' : 'failed',
          error:
            savedTaskIds.length > 0
              ? `已保存 ${savedTaskIds.length} 条待办，后续条目写入中断（${errMsg}）。重试确认时将自动跳过已落盘任务，绝不重复创建。`
              : errMsg,
        },
        summaryNote: `\n\n⚠️ [写入中断] ${errMsg}`,
      };
    }

    // 权威回读核验：确认所有 savedTaskIds 均真实存在于当前账号 TaskStore 中
    const postTasks = useTaskStore.getState().tasks;
    const postTaskIdSet = new Set(postTasks.map((t) => t.id));
    const verifiedCount = savedTaskIds.filter((id) => postTaskIdSet.has(id)).length;
    const savedAt = new Date().toISOString();

    const taskSaveResult = {
      savedCount: verifiedCount,
      totalSelected: selectedItems.length,
      savedTaskIds,
      verifiedInStore: verifiedCount === selectedItems.length,
      savedAt,
    };

    // 单条待办创建无需导出简报文件
    if (preview.kind === 'single_task_create') {
      const donePreview: OfficePreviewState = {
        ...preview,
        items: updatedItems,
        status: 'executed',
        taskSaveResult,
        error: undefined,
      };
      completedPlanSnapshots.set(preview.planId, donePreview);
      const firstItem = updatedItems.find((x) => x.selected);
      return {
        nextPreview: donePreview,
        summaryNote: `\n\n✅ [已保存待办] 已创建并落盘核验 ${verifiedCount} 条待办${
          firstItem ? `：「${firstItem.title}」` : ''
        }。`,
      };
    }

    // 阶段二：生成并导出本地可打开的 Markdown 简报
    const confirmedItems = updatedItems.filter((it) => it.selected);
    const briefMarkdown = renderMinutesActionBriefMarkdown(preview, confirmedItems, savedAt);
    try {
      const briefRes = await writeOfficeBriefMarkdown(
        preview.briefFileName || 'meeting-action-brief.md',
        briefMarkdown
      );
      const donePreview: OfficePreviewState = {
        ...preview,
        items: updatedItems,
        status: 'executed',
        taskSaveResult,
        briefExportResult: {
          exported: true,
          filePath: briefRes.filePath,
          fileName: briefRes.fileName,
          bytesWritten: briefRes.bytesWritten,
          savedAt: briefRes.savedAt,
        },
        error: undefined,
      };
      completedPlanSnapshots.set(preview.planId, donePreview);
      return {
        nextPreview: donePreview,
        summaryNote: `\n\n✅ [已完成行动清单落盘与简报导出] 实际保存待办 ${verifiedCount} 条，并已生成本地简报文件：\`${briefRes.fileName}\`。`,
      };
    } catch (exportErr) {
      const errMsg =
        exportErr instanceof Error ? exportErr.message : String(exportErr || '简报文件写入失败');
      const partialPreview: OfficePreviewState = {
        ...preview,
        items: updatedItems,
        status: 'partial_failed',
        taskSaveResult,
        briefExportResult: {
          exported: false,
          fileName: preview.briefFileName,
          error: errMsg,
        },
        error: `待办已保存成功（${verifiedCount} 条），但 Markdown 简报导出失败：${errMsg}`,
      };
      return {
        nextPreview: partialPreview,
        summaryNote: `\n\n⚠️ [部分完成：待办已保存 ${verifiedCount} 条，简报导出失败] 待办已安全落盘（不会重复创建），您可在下方卡片直接点击「单独重试导出简报」。`,
      };
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err || '执行写入失败');
    return {
      nextPreview: {
        ...preview,
        status: 'failed',
        error: errMsg,
      },
      summaryNote: `\n\n⚠️ [执行失败] ${errMsg}`,
    };
  } finally {
    inFlightPlanIds.delete(preview.planId);
  }
}

/**
 * 单独重试导出本地 Markdown 简报（仅执行阶段二导出，绝不触碰或重复创建阶段一已保存的待办！）
 */
export async function retryExportOfficeBriefOnly(
  preview: OfficePreviewState,
  expectedSessionUserId: string | null
): Promise<ConfirmOfficePreviewResult> {
  if (inFlightPlanIds.has(preview.planId)) {
    return {
      ignored: true,
      nextPreview: preview,
      summaryNote: '正在导出简报中，请勿重复点击。',
    };
  }

  const liveUserId = resolveCurrentLiveUserId(expectedSessionUserId);
  if ((preview.userId || null) !== (liveUserId || null)) {
    const invalidated: OfficePreviewState = {
      ...preview,
      status: 'invalidated',
      error: '账号已切换，旧预览无法继续导出简报。',
    };
    return {
      nextPreview: invalidated,
      summaryNote: `\n\n⚠️ [预览已失效] ${invalidated.error}`,
    };
  }

  inFlightPlanIds.add(preview.planId);
  try {
    const confirmedItems = preview.items.filter((it) => it.selected);
    const nowIso = new Date().toISOString();
    const briefMarkdown = renderMinutesActionBriefMarkdown(preview, confirmedItems, nowIso);
    const briefRes = await writeOfficeBriefMarkdown(
      preview.briefFileName || 'meeting-action-brief.md',
      briefMarkdown
    );

    const savedCount = preview.taskSaveResult?.savedCount ?? confirmedItems.length;
    const recoveredPreview: OfficePreviewState = {
      ...preview,
      status: 'executed',
      briefExportResult: {
        exported: true,
        filePath: briefRes.filePath,
        fileName: briefRes.fileName,
        bytesWritten: briefRes.bytesWritten,
        savedAt: briefRes.savedAt,
      },
      error: undefined,
    };
    completedPlanSnapshots.set(preview.planId, recoveredPreview);
    return {
      nextPreview: recoveredPreview,
      summaryNote: `\n\n✅ [简报重试导出成功] 已补全导出本地简报 \`${briefRes.fileName}\`（原已保存的 ${savedCount} 条待办保持不变，未重复创建）。`,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err || '重试导出简报失败');
    return {
      nextPreview: {
        ...preview,
        status: 'partial_failed',
        briefExportResult: {
          exported: false,
          fileName: preview.briefFileName,
          error: errMsg,
        },
        error: `简报重试导出仍失败：${errMsg}`,
      },
      summaryNote: '',
    };
  } finally {
    inFlightPlanIds.delete(preview.planId);
  }
}

/**
 * 一键撤销整张课表替换：原子恢复替换前拍摄的完整 syncedCourses + draftCourses 快照并做权威回读核验。
 */
export async function undoOfficeScheduleReplace(
  preview: OfficePreviewState,
  expectedSessionUserId: string | null
): Promise<ConfirmOfficePreviewResult> {
  if (inFlightPlanIds.has(preview.planId)) {
    return {
      ignored: true,
      nextPreview: preview,
      summaryNote: '正在撤销课表替换，请勿重复点击。',
    };
  }

  if (preview.kind !== 'schedule_replace_plan') {
    return {
      ignored: true,
      nextPreview: preview,
      summaryNote: '',
    };
  }

  if (preview.status === 'reverted') {
    return {
      ignored: true,
      nextPreview: preview,
      summaryNote: '该次课表替换已撤销并恢复原课表，无需重复操作。',
    };
  }

  if (preview.status !== 'executed' || !preview.scheduleReplacePlan?.undoSnapshot) {
    return {
      nextPreview: {
        ...preview,
        error: '当前记录不存在可撤销的原课表快照。',
      },
      summaryNote: '',
    };
  }

  const liveUserId = resolveCurrentLiveUserId(expectedSessionUserId);
  if ((preview.userId || null) !== (liveUserId || null)) {
    return buildAccountSwitchInvalidation(preview, preview.userId || null, liveUserId);
  }

  // 升级前的历史撤销卡没有 appliedFingerprint：无法确认替换完成后用户是否又手工新增或编辑过课程。
  // 这种情况下整表恢复会静默抹掉后续修改，必须阻断并让用户人工核对。
  const legacyFingerprint = preview.scheduleReplacePlan.appliedFingerprint;
  if (!legacyFingerprint || Object.keys(legacyFingerprint).length === 0) {
    const blocked: OfficePreviewState = {
      ...preview,
      status: 'invalidated',
      error:
        '这是升级前生成的旧版撤销记录，缺少替换完成时的课表指纹，无法核验替换后是否又有手工新增或编辑。当前课表可能已有变化，为避免误覆盖已禁止一键撤销，请到课表页人工核对后手动调整。',
    };
    return {
      nextPreview: blocked,
      summaryNote: `\n\n⚠️ [旧版撤销卡禁止覆盖] ${blocked.error}`,
    };
  }

  if (!useModuleRegistryStore.getState().isModuleEnabled('schedule')) {
    return {
      nextPreview: {
        ...preview,
        error: '课表模块当前已停用，无法执行撤销恢复。请启用课表模块后重试。',
      },
      summaryNote: '',
    };
  }

  inFlightPlanIds.add(preview.planId);
  try {
    let schedStore = useScheduleStore.getState();
    if (!schedStore.semesterLoaded || (schedStore.activeUserId || null) !== (liveUserId || null)) {
      await schedStore.initializeForUser(liveUserId);
      schedStore = useScheduleStore.getState();
    }

    // 初始化可能等待云端/本机读取；等待期间切号必须在这里拦下，不能进入快照写入
    const liveAfterInit = resolveCurrentLiveUserId(expectedSessionUserId);
    if (
      liveAfterInit !== liveUserId ||
      (schedStore.activeUserId || null) !== (liveUserId || null) ||
      (preview.userId || null) !== (liveUserId || null)
    ) {
      return buildAccountSwitchInvalidation(preview, liveUserId, liveAfterInit);
    }

    const snapshot = preview.scheduleReplacePlan.undoSnapshot;
    const appliedFingerprint = preview.scheduleReplacePlan.appliedFingerprint;

    // 撤销前复核：替换完成后用户可能又手动加了课、改了时间或删了课。
    // 若指纹不一致，不能整表覆盖，否则会把这些后续修改一起抹掉。
    const currentMerged = getMergedUserCourses(schedStore.syncedCourses, schedStore.draftCourses);
    const currentFingerprint = buildCourseFingerprint(currentMerged);
    const changedCourses = appliedFingerprint
      ? currentMerged.filter((course) => currentFingerprint[course.id] !== appliedFingerprint[course.id])
      : [];
    const deletedIds = appliedFingerprint
      ? Object.keys(appliedFingerprint).filter((id) => !currentFingerprint[id])
      : [];
    const hasLaterEdits = changedCourses.length > 0 || deletedIds.length > 0;

    let effectiveSnapshot = snapshot;
    if (hasLaterEdits) {
      const deletedSet = new Set(deletedIds);
      const changedIds = new Set(changedCourses.map((course) => course.id));
      const keepSynced = (snapshot.syncedCourses || []).filter(
        (course) => !deletedSet.has(course.id) && !changedIds.has(course.id)
      );
      const keepDrafts = (snapshot.draftCourses || []).filter(
        (course) => !deletedSet.has(course.id) && !changedIds.has(course.id)
      );
      // 用户后续新增/修改的课程按草稿保留，避免伪装成已同步状态
      effectiveSnapshot = {
        ...snapshot,
        syncedCourses: keepSynced,
        draftCourses: [
          ...keepDrafts,
          ...changedCourses.map((course) => ({ ...course, weeks: [...course.weeks] })),
        ],
      };
    }

    const { restoredCount } = await schedStore.restoreScheduleSnapshot(
      effectiveSnapshot,
      liveUserId
    );
    // 保留后续修改时，写入的课程数包含用户新增的课程，不能直接当作「替换前课表」的门数
    const originalCourseCount =
      (snapshot.syncedCourses?.length ?? 0) + (snapshot.draftCourses?.length ?? 0);

    // 权威回读校验：确认恢复后的课程列表与本次实际写入的快照一致
    const postStore = useScheduleStore.getState();
    const expectedSyncedIds = new Set((effectiveSnapshot.syncedCourses || []).map((c) => c.id));
    const expectedDraftIds = new Set((effectiveSnapshot.draftCourses || []).map((c) => c.id));
    const syncedOk =
      postStore.syncedCourses.length === expectedSyncedIds.size &&
      postStore.syncedCourses.every((c) => expectedSyncedIds.has(c.id));
    const draftOk =
      postStore.draftCourses.length === expectedDraftIds.size &&
      postStore.draftCourses.every((c) => expectedDraftIds.has(c.id));

    if (!syncedOk || !draftOk) {
      throw new Error('撤销后回读课表与原快照不一致，请前往课表页人工核对。');
    }

    const revertedAt = new Date().toISOString();
    const revertedPreview: OfficePreviewState = {
      ...preview,
      status: 'reverted',
      scheduleReplacePlan: {
        ...preview.scheduleReplacePlan,
        revertedAt,
        restoredCount: hasLaterEdits ? originalCourseCount : restoredCount,
        preservedEditCount: hasLaterEdits ? changedCourses.length : 0,
      },
      error: undefined,
    };
    completedPlanSnapshots.set(preview.planId, revertedPreview);

    const summaryNote = hasLaterEdits
      ? `\n\n↩️ [已撤销替换并保留你的后续修改] 已恢复替换前的课表（共 ${originalCourseCount} 门课程），并保留了替换后你手动新增或修改的 ${changedCourses.length} 门课程${
          deletedIds.length > 0 ? `、以及你删除的 ${deletedIds.length} 门课程` : ''
        }。请前往课表页核对。`
      : `\n\n↩️ [已一键撤销并恢复原课表] 已完整还原替换前的课表（共 ${restoredCount} 门课程，已回读核验一致）。`;

    return {
      nextPreview: revertedPreview,
      summaryNote,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err || '一键撤销课表替换失败');
    return {
      nextPreview: {
        ...preview,
        error: errMsg,
      },
      summaryNote: `\n\n⚠️ [撤销失败] ${errMsg}`,
    };
  } finally {
    inFlightPlanIds.delete(preview.planId);
  }
}
