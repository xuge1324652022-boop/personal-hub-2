/** 渲染待办列表、筛选状态和单条任务操作。 */

import React, { useRef } from 'react';
import {
  AlertCircle,
  Calendar,
  Check,
  CheckCircle2,
  Undo2,
  Circle,
  Edit2,
  Trash2,
  X,
} from 'lucide-react';
import type { Task } from '@personal-hub/contracts';
import { APPLE_MOTION, gsap, shouldSkipMotion, useGSAP } from '@/design-system';

interface TaskListSectionProps {
  filteredTasks: Task[];
  draftTasks: Task[];
  filterKey: string;
  isLoggedIn: boolean;
  activeIndex: number;
  editingDateTaskId: string | null;
  correctingDateValue: string;
  correctingError: string;
  onSelectActive: (idx: number) => void;
  onToggleTask: (id: string) => void;
  onDeleteTask: (id: string) => void;
  onOpenDetail: (task: Task) => void;
  onOpenAddForm: () => void;
  onStartEditDate: (taskId: string) => void;
  onChangeCorrectingDate: (val: string) => void;
  onConfirmDateCorrection: (taskId: string) => void;
  onCancelDateCorrection: () => void;
}

export const TaskListSection: React.FC<TaskListSectionProps> = ({
  filteredTasks,
  draftTasks,
  filterKey,
  isLoggedIn,
  activeIndex,
  editingDateTaskId,
  correctingDateValue,
  correctingError,
  onSelectActive,
  onToggleTask,
  onDeleteTask,
  onOpenDetail,
  onOpenAddForm,
  onStartEditDate,
  onChangeCorrectingDate,
  onConfirmDateCorrection,
  onCancelDateCorrection,
}) => {
  const listContainerRef = useRef<HTMLDivElement>(null);

  // 切换筛选视图时，GSAP 驱动任务行丝滑交错入场
  useGSAP(
    () => {
      if (!listContainerRef.current || shouldSkipMotion()) return;
      const rows = listContainerRef.current.querySelectorAll<HTMLElement>('[data-testid="task-item"]');
      if (!rows.length) return;
      gsap.fromTo(
        Array.from(rows).slice(0, 18),
        { opacity: 0, y: 7 },
        {
          opacity: 1,
          y: 0,
          duration: 0.28,
          stagger: 0.022,
          ease: APPLE_MOTION.easeOut,
          overwrite: 'auto',
          clearProps: 'transform,opacity',
        }
      );
    },
    { scope: listContainerRef, dependencies: [filterKey] }
  );

  return (
    <div
      ref={listContainerRef}
      data-gsap-item
      className="apple-bento-card divide-y divide-border/60 overflow-hidden"
    >
      {filteredTasks.length === 0 ? (
        <div className="px-6 py-14 text-center space-y-2">
          <p className="text-[13px] text-muted-foreground">当前分类下没有待办事项</p>
          <button
            type="button"
            onClick={onOpenAddForm}
            className="apple-pressable text-[13px] font-semibold text-primary hover:underline"
          >
            新建第一条待办
          </button>
        </div>
      ) : (
        filteredTasks.map((task, index) => (
          <div
            key={task.id}
            data-testid="task-item"
            data-active={activeIndex === index}
            onClick={() => onSelectActive(index)}
            className={`px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 transition-colors group ${
              activeIndex === index
                ? 'bg-primary/[0.05]'
                : 'hover:bg-foreground/[0.025]'
            }`}
          >
            <div className="flex flex-1 basis-48 items-center gap-3.5 min-w-0">
              <button
                data-testid="task-toggle-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleTask(task.id);
                }}
                className="apple-pressable text-muted-foreground hover:text-emerald-500 transition shrink-0"
                title={task.status === 'done' ? '标记为未完成' : '标记为已完成'}
              >
                {task.status === 'done' ? (
                  <CheckCircle2
                    className="w-[18px] h-[18px] text-emerald-500"
                    strokeWidth={2}
                  />
                ) : (
                  <Circle className="w-[18px] h-[18px]" strokeWidth={1.8} />
                )}
              </button>
              <div className="min-w-0">
                <p
                  data-testid="task-title"
                  className={`text-[14.5px] font-medium truncate transition-colors ${
                    task.status === 'done'
                      ? 'line-through text-muted-foreground'
                      : 'text-foreground'
                  }`}
                >
                  {task.title}
                </p>
                <div className="flex flex-wrap items-center gap-2 mt-1 text-[11.5px] text-muted-foreground">
                  {task.rawDueDate ? (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="px-2 py-0.5 rounded-full bg-amber-500/12 text-amber-700 dark:text-amber-400 text-[10.5px] font-medium flex items-center gap-1">
                        <AlertCircle className="w-3 h-3 shrink-0" />
                        <span>{task.rawDueDate}</span>
                      </span>
                      {editingDateTaskId === task.id ? (
                        <div className="flex items-center gap-1 bg-background border border-primary rounded-lg px-2 py-0.5">
                          <input
                            type="date"
                            value={correctingDateValue}
                            onChange={(e) => onChangeCorrectingDate(e.target.value)}
                            className="text-[11px] bg-transparent border-0 p-0 text-foreground focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => onConfirmDateCorrection(task.id)}
                            className="px-2 py-0.5 bg-primary text-primary-foreground text-[10.5px] rounded-md font-medium"
                          >
                            确认
                          </button>
                          <button
                            type="button"
                            onClick={onCancelDateCorrection}
                            className="p-0.5 text-muted-foreground hover:text-foreground"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onStartEditDate(task.id)}
                          className="inline-flex items-center gap-0.5 text-[11px] text-primary hover:underline font-medium"
                        >
                          <Edit2 className="w-2.5 h-2.5" />
                          <span>校正日期</span>
                        </button>
                      )}
                      {editingDateTaskId === task.id && correctingError && (
                        <span className="text-[10.5px] text-red-600 dark:text-red-400">
                          {correctingError}
                        </span>
                      )}
                    </div>
                  ) : (
                    task.dueDate && (
                      <span data-testid="task-due-date" className="flex items-center gap-1 font-mono tabular-nums">
                        <Calendar className="w-3 h-3" />
                        <span>{task.dueDate}</span>
                      </span>
                    )
                  )}
                  <span className="text-[10px] text-muted-foreground font-mono truncate max-w-[140px] opacity-0 transition group-hover:opacity-100">
                    ID: {task.id.slice(0, 8)}...
                  </span>
                  {draftTasks.some((d) => d.id === task.id) ? (
                    <span className="px-2 py-0.2 rounded-full bg-amber-500/12 text-amber-700 dark:text-amber-400 text-[10px] font-semibold">
                      未提交
                    </span>
                  ) : isLoggedIn ? (
                    <span className="px-2 py-0.2 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 text-[10px] font-medium">
                      已同步
                    </span>
                  ) : null}
                  {task.source === 'ai' && (
                    <span className="px-2 py-0.2 rounded-full bg-primary/12 text-primary text-[10px] font-medium">
                      AI 审批写入
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                data-testid="task-complete-btn"
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleTask(task.id);
                }}
                className={`apple-pressable inline-flex items-center justify-center gap-1 h-7 px-2.5 rounded-[8px] text-[11.5px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-primary ${
                  task.status === 'done'
                    ? 'border border-border/80 text-muted-foreground hover:text-foreground hover:bg-surface-subtle'
                    : 'bg-primary text-primary-foreground hover:bg-primary/90'
                }`}
              >
                {task.status === 'done' ? <Undo2 className="w-3.5 h-3.5" /> : <Check className="w-3.5 h-3.5" />}
                {task.status === 'done' ? '撤销完成' : '确定完成'}
              </button>
              <button
                type="button"
                data-testid="task-open-detail-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenDetail(task);
                }}
                className="apple-pressable h-7 px-2.5 rounded-[8px] border border-border/80 bg-background/60 text-[11.5px] font-medium text-muted-foreground hover:text-foreground hover:bg-surface-subtle transition"
              >
                详情/编辑
              </button>

              {task.priority === 'urgent' && (
                <span className="text-[10.5px] px-2.5 py-0.5 rounded-full bg-red-500/12 text-red-600 dark:text-red-400 font-semibold flex items-center gap-1">
                  <AlertCircle className="w-3 h-3" />
                  <span>紧急</span>
                </span>
              )}
              {task.priority === 'high' && (
                <span className="text-[10.5px] px-2.5 py-0.5 rounded-full bg-amber-500/12 text-amber-600 dark:text-amber-400 font-semibold">
                  高优先
                </span>
              )}
              {task.priority === 'medium' && (
                <span className="text-[10.5px] px-2.5 py-0.5 rounded-full bg-primary/10 text-primary font-semibold">
                  中
                </span>
              )}
              {task.priority === 'low' && (
                <span className="text-[10.5px] px-2.5 py-0.5 rounded-full bg-foreground/[0.06] text-muted-foreground font-semibold">
                  低
                </span>
              )}

              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteTask(task.id);
                }}
                className="apple-pressable opacity-50 group-hover:opacity-100 p-1.5 text-muted-foreground hover:text-red-500 rounded-lg transition"
                title="删除任务"
              >
                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.8} />
              </button>
            </div>
          </div>
        ))
      )}
    </div>
  );
};
