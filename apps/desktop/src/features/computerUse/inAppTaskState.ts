/** 保存供页面共享的任务占用、进度和取消标记。 */

import { ComputerUseService } from './computerUseService';
import type { InAppComputerUseParams } from './inAppComputerUseService';

// 全局任务取消管理器
const cancelledTaskRegistry = new Set<string>();

export function cancelInAppTask(taskId: string): boolean {
  cancelledTaskRegistry.add(taskId);
  return true;
}

export function isTaskCancelled(taskId: string): boolean {
  return cancelledTaskRegistry.has(taskId);
}

export function resetTaskCancellation(taskId: string): void {
  cancelledTaskRegistry.delete(taskId);
}

// 全局当前活跃任务发布与订阅管理（供全站全局停止入口常驻感知）
let activeInAppTask: InAppComputerUseParams | null = null;
const activeTaskListeners = new Set<(task: InAppComputerUseParams | null) => void>();

export function getActiveInAppTask(): InAppComputerUseParams | null {
  return activeInAppTask;
}

export function subscribeActiveInAppTask(fn: (task: InAppComputerUseParams | null) => void): () => void {
  activeTaskListeners.add(fn);
  fn(activeInAppTask);
  return () => {
    activeTaskListeners.delete(fn);
  };
}

export function setActiveInAppTask(task: InAppComputerUseParams | null): void {
  activeInAppTask = task;
  for (const listener of activeTaskListeners) {
    try {
      listener(activeInAppTask);
    } catch (e) {
      console.warn('[InAppComputerUse] activeTaskListener 触发异常:', e);
    }
  }
}

export async function stopActiveInAppTask(): Promise<boolean> {
  if (!activeInAppTask) return false;
  const taskId = activeInAppTask.taskId;
  cancelInAppTask(taskId);
  try {
    await ComputerUseService.cancelComputerUseTask(taskId);
  } catch {}
  return true;
}
