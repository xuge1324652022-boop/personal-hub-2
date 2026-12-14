/** 在工作区顶层展示当前自动操作状态，用户离开聊天页后仍能停止任务。 */

import React, { useEffect, useState } from 'react';
import { Square, Loader2 } from 'lucide-react';
import {
  subscribeActiveInAppTask,
  stopActiveInAppTask,
} from '@/features/computerUse/inAppTaskState';
import type { InAppComputerUseParams } from '@/features/computerUse/inAppComputerUseService';

export const GlobalComputerUseBanner: React.FC = () => {
  const [activeTask, setActiveTask] = useState<InAppComputerUseParams | null>(null);
  const [isStopping, setIsStopping] = useState(false);

  useEffect(() => {
    return subscribeActiveInAppTask((task) => {
      setActiveTask(task);
      if (!task) {
        setIsStopping(false);
      }
    });
  }, []);

  if (!activeTask) return null;

  const handleStop = async () => {
    setIsStopping(true);
    await stopActiveInAppTask();
  };

  return (
    <aside
      role="status"
      aria-label="Computer Use 全局控制条"
      data-testid="global-computer-use-banner"
      className="sticky top-0 z-50 w-full bg-amber-500/15 border-b border-amber-500/30 px-4 py-2 backdrop-blur-sm flex items-center justify-between shadow-sm animate-in fade-in"
    >
      <div className="flex items-center gap-2.5 text-xs text-foreground min-w-0">
        <span className="flex h-2 w-2 relative shrink-0">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75"></span>
          <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-500"></span>
        </span>
        <span className="font-semibold text-amber-700 dark:text-amber-400 shrink-0">
          AI 正在操作界面（Computer Use 进行中）
        </span>
        <span className="text-muted-foreground hidden sm:inline shrink-0">|</span>
        <span className="text-muted-foreground truncate max-w-[320px]">
          【{activeTask.page}】{activeTask.targetSummary || activeTask.action}
        </span>
        <span className="text-[11px] text-muted-foreground hidden md:inline shrink-0">
          （全站前台焦点屏障守护中 · 失焦或点击停止立即中断）
        </span>
      </div>

      <button
        type="button"
        data-testid="global-computer-use-stop-btn"
        onClick={handleStop}
        disabled={isStopping}
        className="h-7 px-3 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium flex items-center gap-1.5 shadow-sm transition active:scale-95 disabled:opacity-50 shrink-0 ml-2"
        title="立即停止当前 Computer Use 操作，保持界面与数据零改动"
      >
        {isStopping ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        ) : (
          <Square className="w-3 h-3 fill-current" />
        )}
        <span>{isStopping ? '正在停止...' : '停止操作 (Stop)'}</span>
      </button>
    </aside>
  );
};
