/** 呈现桌面自动操作过程、结果及可用控制。 */

import React, { useState, useEffect, useRef } from 'react';
import {
  Monitor,
  RefreshCw,
  PlusSquare,
  ShieldAlert,
  ShieldCheck,
  CheckCircle,
  XCircle,
  AlertTriangle,
  Square,
  RotateCcw,
  Play,
} from 'lucide-react';
import {
  ComputerUseService,
  NotepadWindowItem,
  ComputerUseExecutionResult,
} from '../computerUseService';
import { ToolCallExecution } from '../../assistant/approvalExecutor';

interface ComputerUseChatCardProps {
  toolCall: ToolCallExecution;
  onUpdateParams: (params: Record<string, any>) => void;
  onApprove?: () => void;
  onReject?: () => void;
  onStop?: () => void;
  isProcessing?: boolean;
  isDrawer?: boolean;
}

export const ComputerUseChatCard: React.FC<ComputerUseChatCardProps> = ({
  toolCall,
  onUpdateParams,
  onApprove,
  onReject,
  onStop,
  isProcessing = false,
  isDrawer: _isDrawer = false,
}) => {
  const [candidateWindows, setCandidateWindows] = useState<NotepadWindowItem[]>(
    toolCall.params.candidateWindows || []
  );
  const [selectedHwnd, setSelectedHwnd] = useState<number | string>(
    toolCall.params.targetHwnd ?? (candidateWindows[0]?.hwnd || '')
  );
  const [testText, setTestText] = useState<string>(
    toolCall.params.testText || 'Personal Hub Computer Use 验证测试'
  );
  const [isRefreshing, setIsRefreshing] = useState(
    () => (toolCall.params.candidateWindows || []).length === 0 && toolCall.status === 'pending_approval'
  );
  const [isLaunching, setIsLaunching] = useState(false);
  const hasAutoFetchedRef = useRef(false);
  const onUpdateParamsRef = useRef(onUpdateParams);
  const selectedHwndRef = useRef(selectedHwnd);
  useEffect(() => {
    onUpdateParamsRef.current = onUpdateParams;
    selectedHwndRef.current = selectedHwnd;
  }, [onUpdateParams, selectedHwnd]);

  const executionResult: ComputerUseExecutionResult | undefined =
    toolCall.params.executionResult;

  // 刷新记事本窗口列表
  const handleRefreshWindows = async () => {
    setIsRefreshing(true);
    try {
      const list = await ComputerUseService.listNotepadWindows();
      setCandidateWindows(list);
      onUpdateParams({ candidateWindows: list });
      if (list.length > 0 && !list.some((w) => w.hwnd === Number(selectedHwnd))) {
        setSelectedHwnd(list[0].hwnd);
        onUpdateParams({ targetHwnd: list[0].hwnd, targetTitle: list[0].title });
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  // 快捷拉起记事本
  const handleLaunchNotepad = async () => {
    setIsLaunching(true);
    try {
      const launched = await ComputerUseService.launchNotepad();
      const updatedList = await ComputerUseService.listNotepadWindows();
      setCandidateWindows(updatedList.length > 0 ? updatedList : [launched]);
      setSelectedHwnd(launched.hwnd);
      onUpdateParams({
        candidateWindows: updatedList.length > 0 ? updatedList : [launched],
        targetHwnd: launched.hwnd,
        targetTitle: launched.title,
      });
    } catch (err: any) {
      console.warn('拉起记事本失败:', err);
    } finally {
      setIsLaunching(false);
    }
  };

  // 切换窗口选择
  const handleSelectWindow = (hwndVal: number | string) => {
    setSelectedHwnd(hwndVal);
    const matched = candidateWindows.find((w) => w.hwnd === Number(hwndVal));
    onUpdateParams({
      targetHwnd: Number(hwndVal),
      targetTitle: matched?.title || '',
    });
  };

  // 修改测试文字
  const handleTextChange = (val: string) => {
    setTestText(val);
    onUpdateParams({ testText: val });
  };

  // 初始化拉取一次窗口列表（若当前为空且待审批）
  useEffect(() => {
    if (hasAutoFetchedRef.current) return;
    if (candidateWindows.length > 0 || toolCall.status !== 'pending_approval') return;
    hasAutoFetchedRef.current = true;
    let cancelled = false;
    void ComputerUseService.listNotepadWindows()
      .then((list) => {
        if (cancelled) return;
        setCandidateWindows(list);
        onUpdateParamsRef.current({ candidateWindows: list });
        if (list.length > 0 && !list.some((w) => w.hwnd === Number(selectedHwndRef.current))) {
          setSelectedHwnd(list[0].hwnd);
          onUpdateParamsRef.current({ targetHwnd: list[0].hwnd, targetTitle: list[0].title });
        }
      })
      .finally(() => {
        if (!cancelled) setIsRefreshing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [candidateWindows.length, toolCall.status]);

  const isExecuted = toolCall.status === 'executed';
  const isFailed = toolCall.status === 'failed';
  const isPending = toolCall.status === 'pending_approval';

  const isBlocked =
    executionResult?.status === 'blocked' ||
    (isFailed && toolCall.error?.includes('窗口已切换'));
  const isStopped =
    executionResult?.status === 'stopped' ||
    (isFailed && toolCall.error?.includes('停止'));

  return (
    <div
      data-testid={`computer-use-card-${toolCall.id}`}
      className={`rounded-xl border p-3 space-y-2.5 text-xs ${
        isExecuted
          ? 'border-emerald-300 bg-emerald-50/40 dark:border-emerald-800/40 dark:bg-emerald-950/10'
          : isBlocked
          ? 'border-amber-300 bg-amber-50/50 dark:border-amber-800/40 dark:bg-amber-950/10'
          : isStopped
          ? 'border-neutral-300 bg-neutral-50/60 dark:border-neutral-700 dark:bg-neutral-900/20'
          : isFailed
          ? 'border-red-300 bg-red-50/50 dark:border-red-800/40 dark:bg-red-950/10'
          : 'border-blue-200 bg-blue-50/30 dark:border-blue-800/30 dark:bg-blue-950/10'
      }`}
    >
      {/* 头部标题与状态 */}
      <div className="flex items-center justify-between gap-2 border-b border-border/40 pb-2">
        <div className="flex items-center gap-1.5 font-semibold text-foreground">
          <Monitor className="w-4 h-4 text-primary" strokeWidth={1.75} />
          <span>Windows Computer Use 原型</span>
          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-surface-subtle text-muted-foreground border border-border">
            UI Automation
          </span>
        </div>
        <span
          className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
            isExecuted
              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
              : isBlocked
              ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
              : isStopped
              ? 'bg-neutral-200 text-neutral-800 dark:bg-neutral-800 dark:text-neutral-300'
              : isFailed
              ? 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300'
              : isProcessing
              ? 'bg-blue-100 text-blue-800 animate-pulse dark:bg-blue-900/40 dark:text-blue-300'
              : 'bg-primary/10 text-primary'
          }`}
        >
          {isExecuted
            ? '✓ 读回校验成功'
            : isBlocked
            ? '⚠ 窗口切换已阻断'
            : isStopped
            ? '⏹ 用户已停止'
            : isFailed
            ? '✕ 执行失败'
            : isProcessing
            ? '● 执行中…'
            : '待选定执行'}
        </span>
      </div>

      {/* 目标窗口手动选定区 */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label className="text-[11px] font-medium text-foreground flex items-center gap-1">
            <span>手动选定记事本窗口：</span>
          </label>
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="computer-use-refresh-windows-btn"
              onClick={handleRefreshWindows}
              disabled={isProcessing || isRefreshing}
              className="h-6 px-1.5 rounded hover:bg-surface-subtle text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-0.5 transition"
              title="刷新记事本窗口列表"
            >
              <RefreshCw
                className={`w-3 h-3 ${isRefreshing ? 'animate-spin' : ''}`}
                strokeWidth={1.75}
              />
              <span>刷新</span>
            </button>
            <button
              type="button"
              data-testid="computer-use-launch-notepad-btn"
              onClick={handleLaunchNotepad}
              disabled={isProcessing || isLaunching}
              className="h-6 px-1.5 rounded hover:bg-surface-subtle text-[11px] text-primary hover:text-primary/80 inline-flex items-center gap-0.5 transition"
              title="拉起新的记事本进程"
            >
              <PlusSquare className="w-3 h-3" strokeWidth={1.75} />
              <span>启动记事本</span>
            </button>
          </div>
        </div>

        {candidateWindows.length > 0 ? (
          <select
            data-testid="computer-use-window-select"
            value={selectedHwnd}
            onChange={(e) => handleSelectWindow(e.target.value)}
            disabled={isProcessing || isExecuted}
            className="w-full h-8 px-2 rounded-lg border border-border bg-background text-foreground text-xs focus:ring-1 focus:ring-primary focus:outline-none disabled:opacity-60"
          >
            {candidateWindows.map((win) => (
              <option key={win.hwnd} value={win.hwnd}>
                {win.title || '无标题'} (PID: {win.pid}, HWND: {win.hwnd})
                {win.is_active ? ' [前台]' : ''}
              </option>
            ))}
          </select>
        ) : (
          <div className="p-2 rounded-lg border border-dashed border-border bg-background/50 text-[11px] text-muted-foreground flex items-center justify-between">
            <span>未检测到已打开的记事本窗口</span>
            <button
              type="button"
              onClick={handleLaunchNotepad}
              disabled={isLaunching}
              className="px-2 py-0.5 rounded bg-primary/10 hover:bg-primary/20 text-primary font-medium text-[11px] transition"
            >
              {isLaunching ? '启动中…' : '点此快速打开记事本'}
            </button>
          </div>
        )}
      </div>

      {/* 测试文本输入框 */}
      <div className="space-y-1">
        <label className="text-[11px] font-medium text-foreground">
          拟输入测试文字：
        </label>
        <input
          type="text"
          data-testid="computer-use-test-text-input"
          value={testText}
          onChange={(e) => handleTextChange(e.target.value)}
          disabled={isProcessing || isExecuted}
          placeholder="输入写入记事本的测试文本"
          className="w-full h-7 px-2 rounded-lg border border-border bg-background text-foreground text-xs focus:ring-1 focus:ring-primary focus:outline-none disabled:opacity-60 font-mono"
        />
      </div>

      {/* 安全边界说明 */}
      <div className="p-2 rounded-lg bg-surface-subtle border border-border/50 text-[11px] text-muted-foreground space-y-1">
        <div className="flex items-center gap-1 font-medium text-foreground">
          <ShieldCheck className="w-3.5 h-3.5 text-primary" strokeWidth={1.75} />
          <span>Rust 操作范围限制与前台屏障</span>
        </div>
        <div className="leading-relaxed text-[11px] space-y-0.5">
          <p>• 限制范围：仅操作选定记事本窗口，严禁跨进程/越界操作其他应用。</p>
          <p>• 焦点锁定：输入前及每一步校验前台焦点，切换窗口立即在 Rust 层阻断。</p>
          <p>• 主动停止：运行期间可随时点击「停止」按钮，后续步骤坚决不再执行。</p>
        </div>
      </div>

      {/* 详细执行步骤记录展示 (若已有执行结果) */}
      {executionResult && executionResult.steps && executionResult.steps.length > 0 && (
        <div
          data-testid="computer-use-steps-timeline"
          className="p-2.5 rounded-lg bg-background border border-border space-y-1.5"
        >
          <div className="font-semibold text-foreground text-[11px] flex items-center justify-between">
            <span>执行步骤流转（UI Automation & Rust 校验）:</span>
            <span className="font-mono text-[10px] text-muted-foreground">
              {executionResult.steps.length} 个记录点
            </span>
          </div>
          <div className="space-y-1 text-[11px]">
            {executionResult.steps.map((st) => (
              <div
                key={st.step_index}
                data-testid={`computer-use-step-${st.step_index}`}
                className="flex items-start gap-1.5"
              >
                {st.status === 'success' ? (
                  <CheckCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                ) : st.status === 'blocked' ? (
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                ) : st.status === 'stopped' ? (
                  <Square className="w-3.5 h-3.5 text-neutral-500 fill-current shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-foreground">
                    步骤 {st.step_index}：{st.step_name}
                  </div>
                  <div className="text-muted-foreground text-[10px] break-all">
                    {st.message}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* 读回结果对比 */}
          {executionResult.read_back_text && (
            <div className="mt-2 pt-1.5 border-t border-border/40 text-[11px] space-y-0.5">
              <div className="text-muted-foreground">
                <span className="font-medium text-foreground">写入文本：</span>
                <span className="font-mono">{executionResult.typed_text}</span>
              </div>
              <div className="text-muted-foreground">
                <span className="font-medium text-foreground">读回校验：</span>
                <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                  {executionResult.read_back_text}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 报错或阻断信息 */}
      {toolCall.error && (
        <div
          data-testid="computer-use-error-message"
          className="p-2 rounded-lg bg-red-50 text-red-800 dark:bg-red-950/20 dark:text-red-300 border border-red-200 dark:border-red-900/30 text-[11px] flex items-start gap-1.5"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-600" />
          <span className="break-all">{toolCall.error}</span>
        </div>
      )}

      {/* 控制操作栏（审批、停止、重试） */}
      <div className="flex items-center gap-2 pt-1">
        {isProcessing ? (
          <button
            type="button"
            data-testid="computer-use-stop-btn"
            data-call-id={toolCall.id}
            onClick={() => {
              onStop?.();
              void ComputerUseService.cancelComputerUseTask(toolCall.id);
            }}
            className="flex-1 h-8 rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium inline-flex items-center justify-center gap-1.5 transition shadow-sm"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            <span>停止操作 (中止后续步骤)</span>
          </button>
        ) : isPending || isFailed ? (
          <>
            <button
              type="button"
              data-testid="computer-use-approve-btn"
              onClick={onApprove}
              disabled={!selectedHwnd || candidateWindows.length === 0}
              className="flex-1 h-8 rounded-lg bg-primary text-primary-foreground font-medium inline-flex items-center justify-center gap-1.5 hover:bg-primary/90 transition disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
            >
              {isFailed ? (
                <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.75} />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current" />
              )}
              <span>{isFailed ? '重试执行' : '确认选定并开始执行'}</span>
            </button>
            {onReject && (
              <button
                type="button"
                data-testid="computer-use-reject-btn"
                onClick={onReject}
                className="h-8 px-3 rounded-lg border border-border bg-background text-foreground hover:bg-surface-subtle transition inline-flex items-center justify-center gap-1"
              >
                <XCircle className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>放弃</span>
              </button>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
};
