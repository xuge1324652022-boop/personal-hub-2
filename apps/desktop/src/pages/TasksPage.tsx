import { useShallow } from 'zustand/react/shallow';
/** 组织待办列表、编辑操作及访客草稿迁移入口。 */

import React, { useState, useRef, useEffect } from 'react';
import { AlertCircle, Plus, RefreshCw, X } from 'lucide-react';
import { useTaskStore } from '@/features/tasks/taskStore';
import { useAuthStore } from '@/features/auth/authStore';
import { Task, TaskPriority } from '@personal-hub/contracts';
import {
  APPLE_MOTION,
  AppleAnimatedNumber,
  ApplePageHeader,
  AppleSlidingSegmented,
  gsap,
  shouldSkipMotion,
} from '@/design-system';
import { TaskGuestDraftsBanner } from '@/features/tasks/components/TaskGuestDraftsBanner';
import { TaskListSection } from '@/features/tasks/components/TaskListSection';
import { TaskModals } from '@/features/tasks/components/TaskModals';

/**
 * M3 待办与项目板块（模块化编排层）：
 * 子组件位于 src/features/tasks/components/
 */
export const TasksPage: React.FC = () => {
  const {
    tasks,
    draftTasks,
    guestDraftsPendingMigration,
    addTask,
    updateTask,
    toggleTask,
    deleteTask,
    isSyncing,
    lastSyncError,
    syncWithCloud,
    mergeGuestDraftsToCurrentUser,
    dismissGuestDraftsMigration,
    deleteGuestDrafts,
  } = useTaskStore(useShallow(state => ({
    tasks: state.tasks,
    draftTasks: state.draftTasks,
    guestDraftsPendingMigration: state.guestDraftsPendingMigration,
    addTask: state.addTask,
    updateTask: state.updateTask,
    toggleTask: state.toggleTask,
    deleteTask: state.deleteTask,
    isSyncing: state.isSyncing,
    lastSyncError: state.lastSyncError,
    syncWithCloud: state.syncWithCloud,
    mergeGuestDraftsToCurrentUser: state.mergeGuestDraftsToCurrentUser,
    dismissGuestDraftsMigration: state.dismissGuestDraftsMigration,
    deleteGuestDrafts: state.deleteGuestDrafts,
  })));
  const { user } = useAuthStore(useShallow(({ user }) => ({ user })));
  const [filter, setFilter] = useState<'all' | 'todo' | 'done'>('all');

  const [isAdding, setIsAdding] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newPriority, setNewPriority] = useState<TaskPriority>('medium');
  const [newDueDate, setNewDueDate] = useState(new Date().toISOString().split('T')[0]);
  const [formError, setFormError] = useState('');
  const createFormRef = useRef<HTMLFormElement>(null);

  const [editingDateTaskId, setEditingDateTaskId] = useState<string | null>(null);
  const [correctingDateValue, setCorrectingDateValue] = useState<string>('');
  const [correctingError, setCorrectingError] = useState<string>('');

  const [detailTask, setDetailTask] = useState<Task | null>(null);
  const [detailEditingDueDate, setDetailEditingDueDate] = useState<string>('');
  const [detailNotice, setDetailNotice] = useState<string>('');

  const [confirmDeleteGuestDraftIds, setConfirmDeleteGuestDraftIds] = useState<string[] | null>(
    null
  );
  const [isDeletingGuestDrafts, setIsDeletingGuestDrafts] = useState(false);
  const [guestDraftDeleteNotice, setGuestDraftDeleteNotice] = useState<string | null>(null);
  const [guestDraftDeleteError, setGuestDraftDeleteError] = useState<string | null>(null);
  const [failedDeleteGuestDraftIds, setFailedDeleteGuestDraftIds] = useState<string[] | null>(
    null
  );
  const deletingGuestDraftsRef = useRef(false);
  const cancelDeleteGuestBtnRef = useRef<HTMLButtonElement | null>(null);

  // 新建表单 GSAP 丝滑展开动效
  useEffect(() => {
    if (!isAdding || !createFormRef.current || shouldSkipMotion()) return;
    gsap.fromTo(
      createFormRef.current,
      { opacity: 0, y: -10, scale: 0.99 },
      { opacity: 1, y: 0, scale: 1, duration: 0.28, ease: APPLE_MOTION.easeOut, clearProps: 'transform' }
    );
  }, [isAdding]);

  useEffect(() => {
    if (confirmDeleteGuestDraftIds === null) return;
    cancelDeleteGuestBtnRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deletingGuestDraftsRef.current) {
        setConfirmDeleteGuestDraftIds(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [confirmDeleteGuestDraftIds]);

  const currentUserId = user?.id;
  const [prevUserId, setPrevUserId] = useState(currentUserId);
  if (prevUserId !== currentUserId) {
    setPrevUserId(currentUserId);
    setConfirmDeleteGuestDraftIds(null);
    setGuestDraftDeleteError(null);
    setFailedDeleteGuestDraftIds(null);
    setGuestDraftDeleteNotice(null);
    setIsDeletingGuestDrafts(false);
  }

  useEffect(() => {
    deletingGuestDraftsRef.current = false;
  }, [currentUserId]);

  const handleOpenDeleteGuestDraftsConfirm = () => {
    if (deletingGuestDraftsRef.current || isDeletingGuestDrafts) return;
    const ids = guestDraftsPendingMigration.map((t) => t.id);
    if (ids.length === 0) return;
    setGuestDraftDeleteError(null);
    setGuestDraftDeleteNotice(null);
    setConfirmDeleteGuestDraftIds(ids);
  };

  const executeDeleteGuestDrafts = (targetIds: string[]) => {
    if (deletingGuestDraftsRef.current || targetIds.length === 0) return;
    deletingGuestDraftsRef.current = true;
    setIsDeletingGuestDrafts(true);
    setGuestDraftDeleteError(null);

    try {
      const result = deleteGuestDrafts(targetIds);
      if (result.success) {
        setConfirmDeleteGuestDraftIds(null);
        setFailedDeleteGuestDraftIds(null);
        setGuestDraftDeleteError(null);
        setGuestDraftDeleteNotice(`已删除 ${result.deletedCount} 条访客草稿`);
      } else {
        setConfirmDeleteGuestDraftIds(null);
        setFailedDeleteGuestDraftIds(targetIds);
        setGuestDraftDeleteError(result.error || '本地存储写入失败，请重试');
      }
    } finally {
      queueMicrotask(() => {
        deletingGuestDraftsRef.current = false;
        setIsDeletingGuestDrafts(false);
      });
    }
  };

  const handleCreateTask = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed) {
      setFormError('待办标题不能为空或仅含空格');
      return;
    }

    try {
      addTask({
        title: trimmed,
        priority: newPriority,
        dueDate: newDueDate || new Date().toISOString().split('T')[0],
        source: 'manual',
      });

      setNewTitle('');
      setFormError('');
      setIsAdding(false);
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : '任务参数不符合契约校验');
    }
  };

  const handleConfirmDateCorrection = (taskId: string) => {
    if (!correctingDateValue) {
      setCorrectingError('请选择有效公历日期');
      return;
    }
    try {
      updateTask(taskId, {
        dueDate: correctingDateValue,
        rawDueDate: undefined,
      });
      setEditingDateTaskId(null);
      setCorrectingError('');
    } catch (err: unknown) {
      setCorrectingError(err instanceof Error ? err.message : '日期格式不合规');
    }
  };

  const filteredTasks = tasks.filter((t) => {
    if (filter === 'todo') return t.status !== 'done';
    if (filter === 'done') return t.status === 'done';
    return true;
  });

  const todoCount = tasks.filter((t) => t.status !== 'done').length;
  const doneCount = tasks.filter((t) => t.status === 'done').length;
  const [activeIndex, setActiveIndex] = useState(-1);

  if (activeIndex >= filteredTasks.length) {
    setActiveIndex(filteredTasks.length ? 0 : -1);
  }

  useEffect(() => {
    const openDetail = (task: Task) => {
      setDetailTask(task);
      setDetailEditingDueDate(task.dueDate || new Date().toISOString().split('T')[0]);
      setDetailNotice('');
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && /INPUT|TEXTAREA|SELECT/.test(target.tagName)) return;
      if (detailTask || filteredTasks.length === 0) return;
      if (event.key === 'j' || event.key === 'k') {
        event.preventDefault();
        setActiveIndex((prev) => {
          if (prev < 0) return event.key === 'j' ? 0 : filteredTasks.length - 1;
          return event.key === 'j'
            ? Math.min(prev + 1, filteredTasks.length - 1)
            : Math.max(prev - 1, 0);
        });
      } else if (event.key === 'Enter' && activeIndex >= 0 && filteredTasks[activeIndex]) {
        event.preventDefault();
        openDetail(filteredTasks[activeIndex]);
      } else if (event.key === 'x' && activeIndex >= 0 && filteredTasks[activeIndex]) {
        event.preventDefault();
        void toggleTask(filteredTasks[activeIndex].id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeIndex, detailTask, filteredTasks, toggleTask]);

  return (
    <div className="v3-page max-w-5xl mx-auto space-y-5 pb-10 min-w-0">
      <ApplePageHeader
        title="待办任务"
        eyebrow={
          <span
            className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
              user
                ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                : 'bg-foreground/[0.06] text-muted-foreground'
            }`}
          >
            {user ? '● 云端权威同步' : '○ 本机安全草稿'}
          </span>
        }
        subtitle={
          <span className="tabular-nums">
            当前共 <AppleAnimatedNumber value={todoCount} className="font-semibold text-foreground" /> 项待办 ·{' '}
            <AppleAnimatedNumber value={doneCount} className="font-semibold text-foreground" /> 项已完成（支持 j/k/x 快捷键高效流转）
          </span>
        }
        actions={
          <>
            {user && (
              <button
                onClick={() => syncWithCloud()}
                disabled={isSyncing}
                className="apple-pressable h-8 flex items-center gap-1.5 px-3 rounded-[10px] border border-border bg-card text-foreground text-[12.5px] font-medium hover:bg-surface-subtle transition disabled:opacity-50"
                title="与 Supabase 云端权威数据进行双向同步"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin text-primary' : ''}`}
                  strokeWidth={1.85}
                />
                <span>{isSyncing ? '同步中...' : '手动同步'}</span>
              </button>
            )}
            <button
              data-testid="tasks-create-btn"
              onClick={() => {
                setIsAdding(!isAdding);
                setFormError('');
              }}
              className="apple-pressable h-8 flex items-center gap-1.5 px-3.5 rounded-[10px] bg-primary text-primary-foreground text-[12.5px] font-semibold shadow-sm"
            >
              {isAdding ? (
                <X className="w-3.5 h-3.5" strokeWidth={2} />
              ) : (
                <Plus className="w-3.5 h-3.5" strokeWidth={2} />
              )}
              <span>{isAdding ? '取消添加' : '新建真实任务'}</span>
            </button>
          </>
        }
      />

      {lastSyncError && (
        <div className="p-3.5 rounded-[14px] border border-red-500/25 bg-red-500/10 flex items-center justify-between text-xs text-red-700 dark:text-red-400">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>云端同步异常: {lastSyncError}（本地草稿已安全保存）</span>
          </div>
          <button
            onClick={() => syncWithCloud()}
            className="apple-pressable px-3 py-1 rounded-[8px] bg-red-600 text-white text-[11px] font-semibold"
          >
            重试同步
          </button>
        </div>
      )}

      {user && (
        <TaskGuestDraftsBanner
          userEmail={user.email || ''}
          guestDrafts={guestDraftsPendingMigration}
          isDeletingGuestDrafts={isDeletingGuestDrafts}
          guestDraftDeleteError={guestDraftDeleteError}
          guestDraftDeleteNotice={guestDraftDeleteNotice}
          onMerge={() => {
            setGuestDraftDeleteError(null);
            setFailedDeleteGuestDraftIds(null);
            mergeGuestDraftsToCurrentUser();
          }}
          onDismiss={() => {
            setGuestDraftDeleteError(null);
            setFailedDeleteGuestDraftIds(null);
            dismissGuestDraftsMigration();
          }}
          onRequestDelete={handleOpenDeleteGuestDraftsConfirm}
          onRetryDelete={() => {
            const retryIds =
              failedDeleteGuestDraftIds && failedDeleteGuestDraftIds.length > 0
                ? failedDeleteGuestDraftIds
                : guestDraftsPendingMigration.map((t) => t.id);
            executeDeleteGuestDrafts(retryIds);
          }}
          onCloseNotice={() => setGuestDraftDeleteNotice(null)}
        />
      )}

      {isAdding && (
        <form
          ref={createFormRef}
          onSubmit={handleCreateTask}
          className="apple-bento-card p-4 sm:p-5 border-primary/35 space-y-3.5"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-[13px] font-semibold text-foreground">新建待办事项</h3>
            <span className="text-[11px] text-muted-foreground font-mono">
              UUIDv4 & TaskSchema 契约保护
            </span>
          </div>
          <input
            data-testid="tasks-input-title"
            type="text"
            required
            autoFocus
            value={newTitle}
            onChange={(e) => {
              setNewTitle(e.target.value);
              if (formError) setFormError('');
            }}
            placeholder="输入待办标题 (如: 查验 Tauri 桌面打包脚本)..."
            className="w-full px-3.5 py-2 rounded-[10px] bg-background border border-border text-[13px] focus:ring-2 focus:ring-primary/35 focus:outline-none"
          />

          {formError && (
            <p className="text-xs text-red-600 dark:text-red-400 font-medium">{formError}</p>
          )}

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="flex items-center gap-1.5">
              <span className="text-muted-foreground">优先级:</span>
              <select
                data-testid="tasks-input-priority"
                value={newPriority}
                onChange={(e) => setNewPriority(e.target.value as TaskPriority)}
                className="px-2.5 py-1.5 rounded-[8px] bg-background border border-border text-xs text-foreground"
              >
                <option value="urgent">紧急</option>
                <option value="high">高优先</option>
                <option value="medium">中等</option>
                <option value="low">低</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-muted-foreground">截止日期:</span>
              <input
                data-testid="tasks-input-duedate"
                type="date"
                value={newDueDate}
                onChange={(e) => setNewDueDate(e.target.value)}
                className="px-2.5 py-1.5 rounded-[8px] bg-background border border-border text-xs text-foreground font-mono"
              />
            </div>

            <button
              data-testid="tasks-submit-btn"
              type="submit"
              className="apple-pressable ml-auto px-4 py-1.5 rounded-[10px] bg-primary text-primary-foreground text-xs font-semibold shadow-sm"
            >
              校验并保存入库
            </button>
          </div>
        </form>
      )}

      {/* Apple GSAP 弹性胶囊筛选栏 */}
      <div data-gsap-item className="flex items-center justify-between">
        <AppleSlidingSegmented
          ariaLabel="待办筛选"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: `全部 (${tasks.length})` },
            { value: 'todo', label: `待办 (${todoCount})` },
            { value: 'done', label: `已完成 (${doneCount})` },
          ]}
        />
      </div>

      <TaskListSection
        filteredTasks={filteredTasks}
        draftTasks={draftTasks}
        filterKey={filter}
        isLoggedIn={Boolean(user)}
        activeIndex={activeIndex}
        editingDateTaskId={editingDateTaskId}
        correctingDateValue={correctingDateValue}
        correctingError={correctingError}
        onSelectActive={setActiveIndex}
        onToggleTask={toggleTask}
        onDeleteTask={deleteTask}
        onOpenDetail={(task) => {
          setDetailTask(task);
          setDetailEditingDueDate(task.dueDate || new Date().toISOString().split('T')[0]);
          setDetailNotice('');
        }}
        onOpenAddForm={() => setIsAdding(true)}
        onStartEditDate={(taskId) => {
          setEditingDateTaskId(taskId);
          setCorrectingDateValue(new Date().toISOString().split('T')[0]);
          setCorrectingError('');
        }}
        onChangeCorrectingDate={(val) => {
          setCorrectingDateValue(val);
          setCorrectingError('');
        }}
        onConfirmDateCorrection={handleConfirmDateCorrection}
        onCancelDateCorrection={() => {
          setEditingDateTaskId(null);
          setCorrectingError('');
        }}
      />

      <TaskModals
        detailTask={detailTask}
        detailEditingDueDate={detailEditingDueDate}
        detailNotice={detailNotice}
        onCloseDetail={() => setDetailTask(null)}
        onToggleDetailStatus={() => {
          if (!detailTask) return;
          toggleTask(detailTask.id);
          setDetailTask({
            ...detailTask,
            status: detailTask.status === 'done' ? 'todo' : 'done',
          });
        }}
        onChangeDetailDueDate={setDetailEditingDueDate}
        onSaveDetailDueDate={() => {
          if (!detailTask) return;
          updateTask(detailTask.id, { dueDate: detailEditingDueDate });
          setDetailTask({
            ...detailTask,
            dueDate: detailEditingDueDate,
          });
          setDetailNotice('截止日期已成功调整并保存！');
          setTimeout(() => setDetailNotice(''), 3000);
        }}
        confirmDeleteGuestDraftIds={confirmDeleteGuestDraftIds}
        isDeletingGuestDrafts={isDeletingGuestDrafts}
        cancelDeleteGuestBtnRef={cancelDeleteGuestBtnRef}
        onCancelDeleteGuest={() => setConfirmDeleteGuestDraftIds(null)}
        onConfirmDeleteGuest={executeDeleteGuestDrafts}
      />
    </div>
  );
};
