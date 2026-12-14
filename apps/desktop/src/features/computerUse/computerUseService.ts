/** 与原生桌面自动操作接口通信，并管理运行及取消状态。 */

import { invoke } from '@tauri-apps/api/core';
import { isTauriEnvironment } from '../../shared/tauriEnvironment';

/**
// Windows Computer Use 原型服务层
// 封装与 Tauri Rust 后端 UI Automation 自动化与安全屏障的通信
*/

export interface NotepadWindowItem {
  hwnd: number;
  title: string;
  pid: number;
  class_name: string;
  is_active: boolean;
}

export interface ComputerUseStepRecord {
  step_index: number;
  step_name: string;
  status: 'success' | 'blocked' | 'stopped' | 'failed';
  message: string;
  timestamp: string;
}

export interface ComputerUseRunParams {
  task_id: string;
  target_hwnd: number;
  test_text: string;
  step_delay_ms?: number;
}

export interface ComputerUseExecutionResult {
  success: boolean;
  status: 'executed' | 'blocked' | 'stopped' | 'failed';
  target_hwnd: number;
  target_title: string;
  typed_text: string;
  read_back_text: string;
  verified: boolean;
  steps: ComputerUseStepRecord[];
  error?: string;
}

export function verifyReadBackText(expected: string, actual: string): boolean {
  const expTrim = (expected || '').trim();
  const actTrim = (actual || '').trim();
  if (!expTrim || !actTrim) return false;
  return expTrim.replace(/\r\n/g, '\n') === actTrim.replace(/\r\n/g, '\n');
}

let mockWindowsList: NotepadWindowItem[] | null = null;
let mockRunHandler: ((params: ComputerUseRunParams) => Promise<ComputerUseExecutionResult>) | null = null;
const mockCancelledTasks: Set<string> = new Set();

export function _setMockWindowsList(list: NotepadWindowItem[] | null): void {
  mockWindowsList = list;
}

export function _setMockRunHandler(
  handler: ((params: ComputerUseRunParams) => Promise<ComputerUseExecutionResult>) | null
): void {
  mockRunHandler = handler;
}

export class ComputerUseService {
  /**
   * 枚举系统中已打开的记事本窗口
   */
  static async listNotepadWindows(): Promise<NotepadWindowItem[]> {
    if (mockWindowsList !== null) {
      return [...mockWindowsList];
    }

    if (isTauriEnvironment()) {
      try {
        return await invoke<NotepadWindowItem[]>('computer_use_list_notepad_windows');
      } catch (err) {
        console.warn('[ComputerUseService] 获取记事本窗口失败:', err);
        return [];
      }
    }

    // 非 Tauri 环境返回空数组
    return [];
  }

  /**
   * 拉起新的记事本窗口并返回窗口信息
   */
  static async launchNotepad(): Promise<NotepadWindowItem> {
    if (mockWindowsList !== null) {
      const launched: NotepadWindowItem = {
        hwnd: 10001,
        title: '无标题 - 记事本',
        pid: 8888,
        class_name: 'Notepad',
        is_active: true,
      };
      mockWindowsList.push(launched);
      return launched;
    }

    if (isTauriEnvironment()) {
      return await invoke<NotepadWindowItem>('computer_use_launch_notepad');
    }

    throw new Error('仅在 Windows 桌面端支持拉起记事本');
  }

  /**
   * 执行记事本 UI Automation 自动化输入与读回校验全流程
   */
  static async runNotepadTest(params: ComputerUseRunParams): Promise<ComputerUseExecutionResult> {
    if (mockRunHandler) {
      return await mockRunHandler(params);
    }

    if (isTauriEnvironment()) {
      return await invoke<ComputerUseExecutionResult>('computer_use_run_notepad_test', { params });
    }

    // 默认单元测试模拟实现
    const isCancelled = mockCancelledTasks.has(params.task_id);
    if (isCancelled) {
      return {
        success: false,
        status: 'stopped',
        target_hwnd: params.target_hwnd,
        target_title: '模拟记事本',
        typed_text: '',
        read_back_text: '',
        verified: false,
        steps: [
          {
            step_index: 1,
            step_name: '选定目标记事本窗口',
            status: 'success',
            message: '已选定模拟窗口',
            timestamp: new Date().toISOString(),
          },
          {
            step_index: 2,
            step_name: '用户主动停止',
            status: 'stopped',
            message: '用户已点击停止，后续操作未执行',
            timestamp: new Date().toISOString(),
          },
        ],
        error: '用户已主动停止操作，后续步骤已终止',
      };
    }

    return {
      success: true,
      status: 'executed',
      target_hwnd: params.target_hwnd,
      target_title: '无标题 - 记事本',
      typed_text: params.test_text,
      read_back_text: params.test_text,
      verified: true,
      steps: [
        {
          step_index: 1,
          step_name: '选定目标记事本窗口',
          status: 'success',
          message: '已确认目标窗口: 「无标题 - 记事本」',
          timestamp: new Date().toISOString(),
        },
        {
          step_index: 2,
          step_name: '前台窗口安全屏障',
          status: 'success',
          message: '目标记事本窗口处于前台，安全锁定建立完成',
          timestamp: new Date().toISOString(),
        },
        {
          step_index: 3,
          step_name: 'UI Automation 定位编辑区',
          status: 'success',
          message: '成功定位记事本编辑区并获得焦点',
          timestamp: new Date().toISOString(),
        },
        {
          step_index: 4,
          step_name: '输入测试文字',
          status: 'success',
          message: `已成功写入测试内容: ${params.test_text}`,
          timestamp: new Date().toISOString(),
        },
        {
          step_index: 5,
          step_name: '读回校验文字',
          status: 'success',
          message: '读回校验一致：已成功从编辑区权威读回写入内容',
          timestamp: new Date().toISOString(),
        },
      ],
    };
  }

  /**
   * 中止正在执行的 Computer Use 任务
   */
  static async cancelComputerUseTask(taskId?: string): Promise<boolean> {
    if (taskId) {
      mockCancelledTasks.add(taskId);
    }
    if (isTauriEnvironment()) {
      try {
        return await invoke<boolean>('computer_use_cancel_task', { taskId });
      } catch (err) {
        console.warn('[ComputerUseService] 取消任务失败:', err);
        return false;
      }
    }
    return true;
  }
}

if (import.meta.env?.VITE_PH_E2E === '1' && typeof window !== 'undefined') {
  (window as any).__stopComputerUseTask = (taskId?: string) => {
    return ComputerUseService.cancelComputerUseTask(taskId);
  };
  (window as any).__listNotepads = () => {
    return ComputerUseService.listNotepadWindows();
  };
}
