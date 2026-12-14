/** 集中展示会话中的待审批操作及其确认入口。 */

import React, { useEffect, useRef } from 'react';
import {
  AlertTriangle,
  CheckCircle,
  ChevronLeft,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { ChatUiMessage } from '../chatSessionStore';
import {
  DAY_OF_WEEK_LABELS,
  type ScheduleReplicateWeekParams,
  type ScheduleRescheduleParams,
} from '@/features/schedule/scheduleToolsService';
import { ComputerUseChatCard } from '@/features/computerUse/components/ComputerUseChatCard';
import { InAppComputerUseCard } from '@/features/computerUse/components/InAppComputerUseCard';
import { APPLE_MOTION, gsap, shouldSkipMotion } from '@/design-system';

interface ChatApprovalDrawerProps {
  pendingApprovals: ChatUiMessage[];
  processingCallId: string | null;
  onClose: () => void;
  onUpdateToolParams: (msgId: string, params: Record<string, any>) => void;
  onApprove: (msgId: string) => void;
  onReject: (msgId: string) => void;
  onStopComputerUse: (callId: string) => void;
}

export const ChatApprovalDrawer: React.FC<ChatApprovalDrawerProps> = ({
  pendingApprovals,
  processingCallId,
  onClose,
  onUpdateToolParams,
  onApprove,
  onReject,
  onStopComputerUse,
}) => {
  const drawerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!drawerRef.current || shouldSkipMotion()) return;
    gsap.fromTo(
      drawerRef.current,
      { opacity: 0, x: 20 },
      { opacity: 1, x: 0, duration: 0.28, ease: APPLE_MOTION.easeOut, clearProps: 'transform' }
    );
  }, []);

  return (
    <>
      <div
        onClick={onClose}
        className="absolute inset-0 z-20 bg-black/20 backdrop-blur-[2px] md:hidden"
        aria-hidden="true"
      />
      <aside
        ref={drawerRef}
        data-testid="chat-approval-panel"
        className="apple-vibrancy-sidebar w-80 max-w-[90vw] md:w-[290px] xl:w-80 shrink-0 border-l border-border/60 border-r-0 flex flex-col absolute inset-y-0 right-0 z-30 shadow-xl md:static md:shadow-none"
      >
        <div className="h-12 shrink-0 px-4 border-b border-border/60 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-primary" strokeWidth={1.85} />
            <h2 className="text-[13px] font-semibold text-foreground">
              工具调用审批 ({pendingApprovals.length})
            </h2>
          </div>
          <button
            type="button"
            aria-label="收起审批面板"
            onClick={onClose}
            className="apple-pressable w-7 h-7 rounded-lg text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] inline-flex items-center justify-center transition"
          >
            <ChevronLeft className="w-4 h-4 rotate-180" strokeWidth={1.85} />
          </button>
        </div>

        <div className="flex-1 p-4 space-y-3 overflow-y-auto text-xs">
          {pendingApprovals.map((m) => {
            const callId = m.toolCall?.id || '';
            const isProcessing = processingCallId === callId;
            const isFailed = m.toolCall?.status === 'failed';

            return (
              <div
                key={m.id}
                data-testid={`chat-approval-item-${m.id}`}
                className={`p-3.5 rounded-[16px] border space-y-2.5 ${
                  isFailed
                    ? 'border-red-500/30 bg-red-500/[0.06]'
                    : 'border-amber-500/30 bg-amber-500/[0.06]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`font-semibold text-xs ${
                      isFailed
                        ? 'text-red-700 dark:text-red-400 inline-flex items-center gap-1'
                        : 'text-amber-800 dark:text-amber-400'
                    }`}
                  >
                    {isFailed ? (
                      <>
                        <AlertTriangle className="w-3.5 h-3.5" strokeWidth={1.75} />
                        <span>写入失败 (可重试)</span>
                      </>
                    ) : (
                      '待确认操作'
                    )}
                  </span>
                  <span className="text-[11px] text-muted-foreground font-mono">
                    {m.toolCall?.name}
                  </span>
                </div>

                {m.toolCall?.name === 'computer_use.notepad' ? (
                  <ComputerUseChatCard
                    toolCall={m.toolCall}
                    onUpdateParams={(params) => onUpdateToolParams(m.id, params)}
                    onApprove={() => onApprove(m.id)}
                    onReject={() => onReject(m.id)}
                    onStop={() => onStopComputerUse(m.toolCall!.id)}
                    isProcessing={isProcessing}
                    isDrawer={true}
                  />
                ) : m.toolCall?.name === 'computer_use.in_app' ? (
                  <InAppComputerUseCard
                    toolCall={m.toolCall}
                    onApprove={() => onApprove(m.id)}
                    onReject={() => onReject(m.id)}
                    onStop={() => onStopComputerUse(m.toolCall!.id)}
                    isProcessing={isProcessing}
                  />
                ) : (
                  <>
                    <div className="p-2.5 rounded-[12px] bg-card border border-border/60 space-y-1 text-xs">
                      {m.toolCall?.name === 'tasks.create' ? (
                        <>
                          <div className="text-foreground font-medium">
                            待办：{m.toolCall.params.title}
                          </div>
                          <div className="text-muted-foreground text-[11px]">
                            优先级：{m.toolCall.params.priority || 'medium'} · 截止：
                            {m.toolCall.params.dueDate || '无'}
                          </div>
                          {m.toolCall.params.description && (
                            <div className="text-muted-foreground text-[11px]">
                              备注：{m.toolCall.params.description}
                            </div>
                          )}
                        </>
                      ) : m.toolCall?.name === 'tasks.update' ? (
                        <>
                          <div className="text-foreground font-medium">
                            目标：{m.toolCall.originalSnapshot?.title || m.toolCall.params.taskId}
                          </div>
                          <div className="text-muted-foreground text-[11px]">拟更新字段：</div>
                          {Object.entries(m.toolCall.params.updates || {}).map(([key, val]) => (
                            <div key={key} className="pl-1 text-[11px] flex items-center gap-1">
                              <span className="text-amber-700 dark:text-amber-400">{key}:</span>
                              {m.toolCall?.originalSnapshot && key in m.toolCall.originalSnapshot && (
                                <span className="line-through opacity-60 text-muted-foreground">
                                  {String((m.toolCall.originalSnapshot as any)[key])}
                                </span>
                              )}
                              <span>→</span>
                              <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                {String(val)}
                              </span>
                            </div>
                          ))}
                        </>
                      ) : m.toolCall?.name === 'schedule.reschedule' ? (
                        (() => {
                          const rp = m.toolCall.params as ScheduleRescheduleParams;
                          const hasConflicts =
                            Array.isArray(rp.conflicts) && rp.conflicts.length > 0;
                          return (
                            <div
                              data-testid="chat-approval-schedule-details"
                              className="space-y-1.5 text-[11px]"
                            >
                              <div className="text-foreground font-semibold text-xs">
                                课程：{rp.courseName}
                                {rp.classroom ? ` · ${rp.classroom}` : ''}
                              </div>
                              <div className="text-muted-foreground">
                                <span className="font-medium text-foreground">原日期：</span>
                                <span>
                                  {rp.origDate}（{DAY_OF_WEEK_LABELS[rp.origDayOfWeek] || ''} · 第
                                  {rp.origWeek}周）
                                </span>
                              </div>
                              <div className="text-muted-foreground">
                                <span className="font-medium text-foreground">原时段：</span>
                                <span className="line-through opacity-75">
                                  {rp.origStartTime}–{rp.origEndTime}
                                </span>
                              </div>
                              <div className="text-muted-foreground">
                                <span className="font-medium text-foreground">新日期：</span>
                                <span className="font-semibold text-primary">
                                  {rp.newDate}（{DAY_OF_WEEK_LABELS[rp.newDayOfWeek] || ''} · 第
                                  {rp.newWeek}周）
                                </span>
                              </div>
                              <div className="text-muted-foreground">
                                <span className="font-medium text-foreground">新时段：</span>
                                <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                  {rp.newStartTime}–{rp.newEndTime}
                                </span>
                              </div>
                              <div className="text-muted-foreground">
                                <span className="font-medium text-foreground">教室变更：</span>
                                {rp.newClassroom && rp.newClassroom !== rp.classroom ? (
                                  <span>
                                    <span className="line-through opacity-75">
                                      {rp.classroom || '未设置'}
                                    </span>
                                    {' → '}
                                    <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                      {rp.newClassroom}
                                    </span>
                                  </span>
                                ) : (
                                  <span>
                                    {rp.newClassroom || rp.classroom || '未设置'}（保持不变）
                                  </span>
                                )}
                              </div>
                              <div className="text-muted-foreground">
                                <span className="font-medium text-foreground">生效范围：</span>
                                <span>{rp.scopeLabel}</span>
                              </div>
                              <div
                                className={
                                  hasConflicts
                                    ? 'text-amber-700 dark:text-amber-400 font-medium'
                                    : 'text-emerald-700 dark:text-emerald-400'
                                }
                              >
                                <span className="font-medium">冲突检查：</span>
                                <span>{rp.conflictSummary}</span>
                              </div>
                            </div>
                          );
                        })()
                      ) : m.toolCall?.name === 'schedule.replicate_week' ? (
                        (() => {
                          const rwp = m.toolCall.params as ScheduleReplicateWeekParams;
                          const hasConflicts =
                            Array.isArray(rwp.conflicts) && rwp.conflicts.length > 0;
                          return (
                            <div
                              data-testid="chat-approval-replicate-details"
                              className="space-y-1.5 text-[11px]"
                            >
                              <div className="text-foreground font-semibold text-xs">
                                操作目标：将第 {rwp.sourceWeek} 周排课原样沿用到第 {rwp.targetWeek} 周
                              </div>
                              <div className="text-muted-foreground">
                                <span className="font-medium text-foreground">源周基准：</span>
                                <span>
                                  第 {rwp.sourceWeek} 周（共 {rwp.sourceCourses?.length || 0} 节排课）
                                </span>
                              </div>
                              <div className="text-muted-foreground">
                                <span className="font-medium text-foreground">目标周次：</span>
                                <span className="font-semibold text-primary">
                                  第 {rwp.targetWeek} 周（当前 {rwp.targetExistingCourses?.length || 0}{' '}
                                  节排课）
                                </span>
                              </div>
                              <div className="text-muted-foreground">
                                <span className="font-medium text-foreground">调整差异：</span>
                                <span>{rwp.diffSummary}</span>
                              </div>
                              <div
                                className={
                                  hasConflicts
                                    ? 'text-amber-700 dark:text-amber-400 font-medium'
                                    : 'text-emerald-700 dark:text-emerald-400'
                                }
                              >
                                <span className="font-medium">冲突检查：</span>
                                <span>{rwp.conflictSummary}</span>
                              </div>
                              <div className="text-[10px] text-muted-foreground/80 mt-1">
                                影响范围：仅为第 {rwp.targetWeek} 周新增/沿用对应排课，第{' '}
                                {rwp.sourceWeek} 周及第 11 周数据严格原样保持（零副作用）。
                              </div>
                            </div>
                          );
                        })()
                      ) : (
                        <div className="font-mono text-[11px]">
                          参数：{JSON.stringify(m.toolCall?.params)}
                        </div>
                      )}
                    </div>

                    {isFailed && m.toolCall?.error && (
                      <p className="text-[11px] text-red-600 dark:text-red-400 leading-normal">
                        {m.toolCall.error}
                      </p>
                    )}

                    <div className="flex gap-2 pt-0.5">
                      <button
                        type="button"
                        data-testid={`chat-approve-btn-${m.id}`}
                        onClick={() => onApprove(m.id)}
                        disabled={isProcessing}
                        className="apple-pressable flex-1 h-8 rounded-[10px] bg-primary text-primary-foreground text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-sm transition disabled:opacity-50"
                      >
                        {isFailed ? (
                          <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.8} />
                        ) : (
                          <CheckCircle className="w-3.5 h-3.5" strokeWidth={1.8} />
                        )}
                        <span>{isProcessing ? '处理中…' : isFailed ? '重试写入' : '批准执行'}</span>
                      </button>
                      <button
                        type="button"
                        data-testid={`chat-reject-btn-${m.id}`}
                        onClick={() => onReject(m.id)}
                        disabled={isProcessing}
                        className="apple-pressable flex-1 h-8 rounded-[10px] border border-border bg-card text-foreground text-xs font-medium hover:bg-surface-subtle transition inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5" strokeWidth={1.8} />
                        <span>拒绝</span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </aside>
    </>
  );
};
