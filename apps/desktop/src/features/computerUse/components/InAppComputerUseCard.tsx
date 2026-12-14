/** 显示内置任务的步骤、等待审批和完成结果。 */

import React from 'react';
import {
  Monitor,
  CheckCircle,
  XCircle,
  AlertTriangle,
  Square,
  Play,
} from 'lucide-react';
import { ToolCallExecution } from '../../assistant/approvalExecutor';
import { InAppExecutionResult } from '../inAppComputerUseService';

interface InAppComputerUseCardProps {
  toolCall: ToolCallExecution;
  onApprove?: () => void;
  onReject?: () => void;
  onStop?: () => void;
  isProcessing?: boolean;
}

export const InAppComputerUseCard: React.FC<InAppComputerUseCardProps> = ({
  toolCall,
  onApprove,
  onReject,
  onStop,
  isProcessing = false,
}) => {
  const executionResult: InAppExecutionResult | undefined =
    toolCall.params?.executionResult;

  const isExecuted = toolCall.status === 'executed';
  const isRejected = toolCall.status === 'rejected';
  const isFailed = toolCall.status === 'failed';
  const isPending = toolCall.status === 'pending_approval';

  const isBlocked =
    executionResult?.status === 'blocked' ||
    (isFailed && toolCall.error?.includes('前台'));
  const isStopped =
    executionResult?.status === 'stopped' ||
    (isFailed && (toolCall.error?.includes('停止') || toolCall.error?.includes('终止')));

  const targetSummary = toolCall.params?.targetSummary || 'Personal Hub 业务板块操作';
  const changeDetails = toolCall.params?.changeDetails || '执行界面交互操作';
  const impactScope = toolCall.params?.impactScope || '当前工作区数据';

  return (
    <div
      data-testid="in-app-computer-use-card"
      data-card-id={toolCall.id}
      className={`rounded-xl border p-3.5 space-y-3 text-xs ${
        isExecuted
          ? 'border-emerald-300 bg-emerald-50/40 dark:border-emerald-800/40 dark:bg-emerald-950/10'
          : isBlocked
          ? 'border-amber-300 bg-amber-50/50 dark:border-amber-800/40 dark:bg-amber-950/10'
          : isStopped
          ? 'border-neutral-300 bg-neutral-50/60 dark:border-neutral-700 dark:bg-neutral-900/20'
          : isRejected
          ? 'border-neutral-300 bg-neutral-50/40 dark:border-neutral-700 dark:bg-neutral-900/10'
          : isFailed
          ? 'border-red-300 bg-red-50/50 dark:border-red-800/40 dark:bg-red-950/10'
          : 'border-blue-200 bg-blue-50/30 dark:border-blue-800/30 dark:bg-blue-950/10'
      }`}
    >
      {/* 头部标题与状态指示 */}
      <div className="flex items-center justify-between gap-2 border-b border-border/40 pb-2">
        <div className="flex items-center gap-1.5 font-semibold text-foreground">
          <Monitor className="w-4 h-4 text-primary" strokeWidth={1.75} />
          <span>全站 Computer Use · 界面自动化</span>
          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-surface-subtle text-muted-foreground border border-border">
            In-App
          </span>
        </div>
        <span
          data-testid={
            isExecuted
              ? 'cu-card-status-executed'
              : isBlocked
              ? 'cu-card-status-blocked'
              : isStopped
              ? 'cu-card-status-stopped'
              : isRejected
              ? 'cu-card-status-rejected'
              : isFailed
              ? 'cu-card-status-failed'
              : isProcessing
              ? 'cu-card-status-processing'
              : 'cu-card-status-pending'
          }
          className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
            isExecuted
              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
              : isBlocked
              ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
              : isStopped
              ? 'bg-neutral-200 text-neutral-800 dark:bg-neutral-800 dark:text-neutral-300'
              : isRejected
              ? 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400'
              : isFailed
              ? 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300'
              : isProcessing
              ? 'bg-blue-100 text-blue-800 animate-pulse dark:bg-blue-900/40 dark:text-blue-300'
              : 'bg-primary/10 text-primary'
          }`}
        >
          {isExecuted
            ? '✓ 执行完成并读回一致'
            : isBlocked
            ? '⚠ 前台失焦已阻断'
            : isStopped
            ? '⏹ 用户已停止'
            : isRejected
            ? '✕ 已拒绝 (零改动)'
            : isFailed
            ? '✕ 执行失败'
            : isProcessing
            ? '● 界面执行中…'
            : '待审批执行'}
        </span>
      </div>

      {/* 核心三要素展示 (目标、拟变更内容、影响范围) */}
      <div className="space-y-1.5 bg-background/60 p-2.5 rounded-lg border border-border/50 text-xs">
        <div className="flex items-start gap-2">
          <span className="text-muted-foreground shrink-0 w-20">操作目标：</span>
          <span className="font-medium text-foreground" data-testid="cu-card-target">{targetSummary}</span>
        </div>
        <div className="flex items-start gap-2">
          <span className="text-muted-foreground shrink-0 w-20">拟变更内容：</span>
          <span className="font-medium text-foreground" data-testid="cu-card-change-details">{changeDetails}</span>
        </div>
        <div className="flex items-start gap-2">
          <span className="text-muted-foreground shrink-0 w-20">影响范围：</span>
          <span className="text-muted-foreground" data-testid="cu-card-impact-scope">{impactScope}</span>
        </div>
      </div>

      {/* 步骤流转详情 (Timeline) */}
      {executionResult && executionResult.steps && executionResult.steps.length > 0 && (
        <div className="space-y-1.5 pt-1" data-testid="in-app-steps-timeline">
          <div className="text-[11px] font-medium text-muted-foreground">执行步骤与核验流转：</div>
          <div className="space-y-1 bg-background/80 p-2 rounded-lg border border-border/50 font-mono text-[11px]">
            {executionResult.steps.map((st) => (
              <div key={st.stepIndex} className="flex items-start gap-1.5">
                <span className="shrink-0 text-muted-foreground">[{st.stepIndex}]</span>
                <span
                  className={
                    st.status === 'success'
                      ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                      : st.status === 'blocked'
                      ? 'text-amber-700 dark:text-amber-400 font-medium'
                      : st.status === 'stopped'
                      ? 'text-neutral-600 dark:text-neutral-400 font-medium'
                      : 'text-red-600 dark:text-red-400 font-medium'
                  }
                >
                  {st.status === 'success'
                    ? '✓'
                    : st.status === 'blocked'
                    ? '⚠'
                    : st.status === 'stopped'
                    ? '⏹'
                    : '✕'}
                </span>
                <span className="text-foreground">{st.stepName}:</span>
                <span className="text-muted-foreground flex-1 break-words">{st.message}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 结果汇报或错误提示 */}
      {toolCall.error && (
        <div
          data-testid="in-app-computer-use-error"
          className="p-2 rounded-md bg-red-50 text-red-700 border border-red-200 dark:bg-red-950/20 dark:text-red-300 dark:border-red-900/40 text-[11px] flex items-start gap-1.5"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span className="break-words">{toolCall.error}</span>
        </div>
      )}

      {toolCall.result && isExecuted && (
        <div
          data-testid="in-app-computer-use-result"
          className="p-2 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 dark:bg-emerald-950/20 dark:text-emerald-300 dark:border-emerald-900/40 text-[11px] flex items-start gap-1.5"
        >
          <CheckCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span className="break-words">{toolCall.result}</span>
        </div>
      )}

      {/* 底部按钮栏 */}
      <div className="flex items-center justify-end gap-2 pt-1 border-t border-border/30">
        {isPending && !isProcessing && (
          <>
            <button
              type="button"
              data-testid="in-app-reject-btn"
              data-testid-alias="cu-card-reject-btn"
              onClick={onReject}
              className="h-7 px-3 rounded-lg border border-border bg-background hover:bg-surface-subtle text-muted-foreground hover:text-foreground text-xs font-medium inline-flex items-center gap-1 transition"
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>拒绝 (零改动)</span>
            </button>
            <button
              type="button"
              data-testid="in-app-approve-btn"
              data-testid-alias="cu-card-approve-btn"
              onClick={onApprove}
              className="h-7 px-3.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 inline-flex items-center gap-1 transition shadow-sm"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>批准执行并读回</span>
            </button>
          </>
        )}

        {isProcessing && (
          <button
            type="button"
            data-testid="in-app-stop-btn"
            onClick={onStop}
            className="h-7 px-3 rounded-lg border border-red-300 bg-red-50 text-red-700 hover:bg-red-100 dark:border-red-800 dark:bg-red-950/20 dark:text-red-300 text-xs font-medium inline-flex items-center gap-1 transition"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            <span>停止操作</span>
          </button>
        )}

        {isRejected && (
          <span data-testid="cu-card-status-rejected" className="text-[11px] text-muted-foreground">用户已拒绝，已保证 0 改动</span>
        )}
      </div>
    </div>
  );
};
