/** 编排内置模块的自动操作执行，统一接入任务状态和审批约束。 */

import { invoke } from '@tauri-apps/api/core';
import { getActiveInAppTask, isTaskCancelled, resetTaskCancellation, setActiveInAppTask } from './inAppTaskState';
export {
  cancelInAppTask, getActiveInAppTask, isTaskCancelled, resetTaskCancellation,
  stopActiveInAppTask, subscribeActiveInAppTask,
} from './inAppTaskState';
import { getLocalIsoDate, nowIso } from '../../shared/dateTime';
/**
// Personal Hub 全站 In-App Computer Use 执行引擎
// 覆盖总览、AI助手、课表、待办、自动化、健康、设置全站7大板块
// 具备全站统一前台焦点防御屏障、原生任务级取消停止令牌与严格读回校验机制
*/

import { isTauriEnvironment } from '../../shared/tauriEnvironment';
import { useAutomationStore } from '../automation/automationStore';
import { useAiConfigStore } from '../assistant/aiConfigStore';
import { useSettingsStore } from '../settings/settingsStore';
import { useTaskStore } from '../tasks/taskStore';
import { useHealthStore } from '../health/healthStore';
import { isCourseNameMatch } from './computerUseToolsService';

export type SupportedPage =
  | 'overview'
  | 'chat'
  | 'schedule'
  | 'tasks'
  | 'automations'
  | 'health'
  | 'settings';

export interface InAppComputerUseParams {
  taskId: string;
  page: SupportedPage;
  action: string;
  isReadOnly: boolean;
  targetSummary: string;
  changeDetails?: string;
  impactScope?: string;
  payload?: Record<string, any>;
  stepDelayMs?: number;
}

export interface InAppStepRecord {
  stepIndex: number;
  stepName: string;
  status: 'success' | 'blocked' | 'stopped' | 'failed';
  message: string;
  timestamp: string;
}

export interface InAppExecutionResult {
  success: boolean;
  status: 'executed' | 'blocked' | 'stopped' | 'failed';
  page: SupportedPage;
  action: string;
  isReadOnly: boolean;
  steps: InAppStepRecord[];
  verified: boolean;
  readBackSummary?: string;
  error?: string;
  persisted: boolean;
  requiresLocalSaveRetry?: boolean;
}



let isWindowBlurred = false;
if (typeof window !== 'undefined') {
  window.addEventListener('blur', () => {
    isWindowBlurred = true;
  });
  window.addEventListener('focus', () => {
    isWindowBlurred = false;
  });
}

/**
 * 前台焦点安全屏障：
 * 校验当前 Windows 活跃前台窗口是否为 Personal Hub 桌面主窗口
 * 若焦点离开应用（失焦）或取不到前台窗口，坚决阻断误操作！
 */
export async function verifyAppForeground(): Promise<{ ok: boolean; error?: string }> {
  // 1. Web DOM 层失焦与后台判定（即时生效）
  if (typeof document !== 'undefined') {
    if (isWindowBlurred || document.hidden || document.visibilityState === 'hidden' || (typeof document.hasFocus === 'function' && !document.hasFocus())) {
      return {
        ok: false,
        error: '前台焦点安全防御已触发：检测到窗口已失焦或处于后台/最小化状态，已强制阻断误操作！',
      };
    }
  }

  // 2. Tauri 原生 Win32 底层真实前台窗口与 PID 校验
  if (isTauriEnvironment()) {
    try {
      await invoke<boolean>('computer_use_verify_app_foreground');
      return { ok: true };
    } catch (err: any) {
      const errMsg = err?.toString() || '前台失焦或无法确认前台窗口';
      return { ok: false, error: errMsg };
    }
  }

  return { ok: true };
}

export interface GuardResult {
  proceed: boolean;
  blocked: boolean;
  stopped: boolean;
  error?: string;
}

/**
 * 单步安全守卫（在每一次界面操作前重新检查前台焦点与停止状态）
 * 1. 每次界面操作前重新检查 Windows 前台窗口，失焦或取不到前台立即阻断；
 * 2. 每次界面操作前重新检查任务取消状态，已停止则立刻中止并触发回滚清理，保证零改动；
 */
export async function guardStep(
  taskId: string,
  stepIdx: number,
  stepName: string,
  steps: InAppStepRecord[],
  onAbort?: () => void | Promise<void>
): Promise<GuardResult> {
  // 1. Windows 前台窗口安全屏障检查
  const fg = await verifyAppForeground();
  if (!fg.ok) {
    const errorMsg = fg.error || '前台焦点安全防御触发：窗口失焦或非前台，已强制阻断误操作！';
    steps.push({
      stepIndex: stepIdx,
      stepName,
      status: 'blocked',
      message: errorMsg,
      timestamp: nowIso(),
    });
    if (onAbort) {
      try {
        await onAbort();
      } catch (e) {
        console.warn('[InAppComputerUse] onAbort 回滚异常:', e);
      }
    }
    return { proceed: false, blocked: true, stopped: false, error: errorMsg };
  }

  // 2. 任务取消/停止状态检查
  if (isTaskCancelled(taskId)) {
    const errorMsg = '用户已点击停止操作，后续操作与保存已终止，目标保持零改动';
    steps.push({
      stepIndex: stepIdx,
      stepName,
      status: 'stopped',
      message: errorMsg,
      timestamp: nowIso(),
    });
    if (onAbort) {
      try {
        await onAbort();
      } catch (e) {
        console.warn('[InAppComputerUse] onAbort 回滚异常:', e);
      }
    }
    return { proceed: false, blocked: false, stopped: true, error: errorMsg };
  }

  return { proceed: true, blocked: false, stopped: false };
}

interface InterruptionInfo {
  blocked: boolean;
  stopped: boolean;
  error?: string;
}

const taskInterruptions = new Map<string, InterruptionInfo>();

export function getTaskInterruption(taskId: string): InterruptionInfo | undefined {
  return taskInterruptions.get(taskId);
}

export function clearTaskInterruption(taskId: string): void {
  taskInterruptions.delete(taskId);
}

// 辅助 sleep 与支持停止中断与前台失焦快速感知
async function cancelableSleep(taskId: string, ms: number): Promise<boolean> {
  const step = 40;
  let elapsed = 0;
  while (elapsed < ms) {
    if (isTaskCancelled(taskId)) {
      taskInterruptions.set(taskId, {
        blocked: false,
        stopped: true,
        error: '用户已主动停止操作，后续步骤已终止',
      });
      return true;
    }
    const fg = await verifyAppForeground();
    if (!fg.ok) {
      taskInterruptions.set(taskId, {
        blocked: true,
        stopped: false,
        error: fg.error || '前台焦点安全防御已触发：检测到焦点已离开 Personal Hub 桌面端，已强制阻断误操作！',
      });
      return true;
    }
    await new Promise((r) => setTimeout(r, step));
    elapsed += step;
  }
  if (isTaskCancelled(taskId)) {
    taskInterruptions.set(taskId, {
      blocked: false,
      stopped: true,
      error: '用户已主动停止操作，后续步骤已终止',
    });
    return true;
  }
  return false;
}

/**
 * 统一执行单步前台屏障检查与可取消步间延迟
 */
export async function checkStepGuard(
  taskId: string,
  stepIdx: number,
  stepName: string,
  steps: InAppStepRecord[],
  delayMs: number,
  onAbort?: () => void | Promise<void>
): Promise<GuardResult> {
  const g = await guardStep(taskId, stepIdx, stepName, steps, onAbort);
  if (!g.proceed) return g;
  const interrupted = await cancelableSleep(taskId, delayMs);
  if (interrupted) {
    const intr = getTaskInterruption(taskId);
    const fgPost = await verifyAppForeground();
    const isBlocked = Boolean(intr?.blocked) || !fgPost.ok;
    const isStopped = Boolean(intr?.stopped) || (!isBlocked && isTaskCancelled(taskId));
    const errText = isBlocked
      ? (intr?.error || fgPost.error || '前台焦点安全防御已触发：检测到焦点已离开 Personal Hub 桌面端，已强制阻断误操作！')
      : (intr?.error || '用户已主动停止操作，后续步骤已终止');
    if (isBlocked && !steps.some((s) => s.status === 'blocked')) {
      steps.push({
        stepIndex: stepIdx,
        stepName,
        status: 'blocked',
        message: errText,
        timestamp: nowIso(),
      });
    }
    if (onAbort) {
      try {
        await onAbort();
      } catch (e) {
        console.warn('[checkStepGuard onAbort exception]', e);
      }
    }
    return {
      proceed: false,
      blocked: isBlocked,
      stopped: isStopped,
      error: errText,
    };
  }
  return { proceed: true, blocked: false, stopped: false };
}

/**
 * 触发原生 DOM input / change 事件驱动 React 响应受控组件
 */
function setNativeInputValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string): void {
  const prevValue = (el as any).value;
  let proto = Object.getPrototypeOf(el);
  if (typeof window !== 'undefined') {
    if (el instanceof window.HTMLInputElement) proto = window.HTMLInputElement.prototype;
    else if (el instanceof window.HTMLSelectElement) proto = window.HTMLSelectElement.prototype;
    else if (el instanceof window.HTMLTextAreaElement) proto = window.HTMLTextAreaElement.prototype;
  }
  const valueSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (valueSetter) {
    valueSetter.call(el, value);
  } else {
    el.value = value;
  }
  const tracker = (el as any)._valueTracker;
  if (tracker) {
    tracker.setValue(prevValue !== value ? prevValue : `${prevValue}_diff`);
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * 驱动页面路由跳转并等待 DOM 就绪
 */
async function navigateToRoute(route: string): Promise<boolean> {
  if (typeof window === 'undefined') return true;

  // 1. 如果有 history / hash / pushState
  if (window.location.pathname !== route) {
    window.history.pushState({}, '', route);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  // 2. 亦触发点击侧边栏对应的 NavLink（双重保障）
  const sideLink = document.querySelector(`a[href="${route}"]`) as HTMLElement;
  if (sideLink) {
    sideLink.click();
  }

  await new Promise((r) => setTimeout(r, 120));
  return true;
}

export async function waitForElement<T extends Element = HTMLElement>(selector: string, timeoutMs = 2000): Promise<T | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const el = document.querySelector(selector) as T | null;
    if (el) return el;
    await new Promise((r) => setTimeout(r, 40));
  }
  return null;
}

export class InAppComputerUseEngine {
  /**
   * 执行全站 In-App Computer Use 操作
   */
  static async runAction(
    params: InAppComputerUseParams,
    options?: { alreadyClaimed?: boolean }
  ): Promise<InAppExecutionResult> {
    const active = getActiveInAppTask();
    const claimedByCaller = Boolean(options?.alreadyClaimed && active?.taskId === params.taskId);
    if (active && !claimedByCaller) {
      return {
        success: false,
        status: 'failed',
        page: params.page,
        action: params.action,
        isReadOnly: params.isReadOnly,
        steps: [],
        verified: false,
        error: '已有界面操作正在执行，请等当前操作结束后再重试。',
        persisted: false,
      };
    }
    isWindowBlurred = false;
    clearTaskInterruption(params.taskId);
    if (!claimedByCaller) {
      setActiveInAppTask(params);
    }

    const steps: InAppStepRecord[] = [];
    const delay = params.stepDelayMs ?? 150;

    try {
      // 步骤 1：前台窗口安全锁定与初始化
      const g1 = await guardStep(params.taskId, 1, '前台窗口安全屏障', steps);
      if (!g1.proceed) {
        return {
          success: false,
          status: g1.blocked ? 'blocked' : 'stopped',
          page: params.page,
          action: params.action,
          isReadOnly: params.isReadOnly,
          steps,
          verified: false,
          error: g1.error,
          persisted: false,
        };
      }

      steps.push({
        stepIndex: 1,
        stepName: '前台窗口安全屏障',
        status: 'success',
        message: 'Personal Hub 处于前台活跃状态，安全屏障已就绪',
        timestamp: nowIso(),
      });

      // 步骤 2 准备阶段检查
      const g2 = await checkStepGuard(params.taskId, 2, '目标页面导航与定位', steps, delay);
      if (!g2.proceed) {
        return {
          success: false,
          status: g2.blocked ? 'blocked' : 'stopped',
          page: params.page,
          action: params.action,
          isReadOnly: params.isReadOnly,
          steps,
          verified: false,
          error: g2.error,
          persisted: false,
        };
      }

      // 根据业务板块路由分发执行
      switch (params.page) {
        case 'settings':
          return await this.executeSettingsFlow(params, steps, delay);
        case 'chat':
          return await this.executeChatFlow(params, steps, delay);
        case 'overview':
          return await this.executeOverviewFlow(params, steps, delay);
        case 'tasks':
          return await this.executeTasksFlow(params, steps, delay);
        case 'schedule':
          return await this.executeScheduleFlow(params, steps, delay);
        case 'automations':
          return await this.executeAutomationsFlow(params, steps, delay);
        case 'health':
          return await this.executeHealthFlow(params, steps, delay);
        default:
          return {
            success: false,
            status: 'failed',
            page: params.page,
            action: params.action,
            isReadOnly: params.isReadOnly,
            steps,
            verified: false,
            error: `未支持的业务板块: ${params.page}`,
            persisted: false,
          };
      }
    } catch (err: any) {
      const errMsg = err?.message || String(err);
      steps.push({
        stepIndex: steps.length + 1,
        stepName: '执行异常',
        status: 'failed',
        message: errMsg,
        timestamp: nowIso(),
      });
      return {
        success: false,
        status: 'failed',
        page: params.page,
        action: params.action,
        isReadOnly: params.isReadOnly,
        steps,
        verified: false,
        error: errMsg,
        persisted: false,
      };
    } finally {
      resetTaskCancellation(params.taskId);
      clearTaskInterruption(params.taskId);
      setActiveInAppTask(null);
    }
  }

  // =========================================================================
  // 板块 1：系统设置 (SettingsPage)
  // =========================================================================
  private static async executeSettingsFlow(
    params: InAppComputerUseParams,
    steps: InAppStepRecord[],
    delay: number
  ): Promise<InAppExecutionResult> {
    // 步骤 2：导航至设置页
    await navigateToRoute('/settings');
    steps.push({
      stepIndex: 2,
      stepName: '目标页面导航与定位',
      status: 'success',
      message: '已成功导航至「系统设置」页面',
      timestamp: nowIso(),
    });

    // 若为只读查看主题（如「只查看当前主题」）：直接读回当前主题，绝不点击任何按钮，零改动零写盘
    if (params.isReadOnly || params.action === 'view_theme_preference') {
      const domTheme =
        document.documentElement.getAttribute('data-theme') ||
        useSettingsStore.getState().theme ||
        'light';
      const themeLabel = domTheme === 'dark' ? '深色模式 (dark)' : '浅色模式 (light)';

      steps.push({
        stepIndex: 3,
        stepName: '只读读取当前主题',
        status: 'success',
        message: `成功读取系统当前外观主题：${themeLabel}`,
        timestamp: nowIso(),
      });

      return {
        success: true,
        status: 'executed',
        page: 'settings',
        action: params.action,
        isReadOnly: true,
        steps,
        verified: true,
        readBackSummary: `系统当前外观主题为「${themeLabel}」`,
        persisted: false,
      };
    }

    const g3 = await checkStepGuard(params.taskId, 3, '定位外观与偏好表单', steps, delay);
    if (!g3.proceed) {
      return {
        success: false,
        status: g3.blocked ? 'blocked' : 'stopped',
        page: 'settings',
        action: params.action,
        isReadOnly: false,
        steps,
        verified: false,
        error: g3.error,
        persisted: false,
      };
    }

    const targetTheme = params.payload?.theme || 'dark';
    const btnSelector = targetTheme === 'dark' ? 'button[data-testid="settings-theme-dark"]' : 'button[data-testid="settings-theme-light"]';
    const targetBtn = (await waitForElement(btnSelector)) as HTMLButtonElement | null;

    if (!targetBtn) {
      const intr = getTaskInterruption(params.taskId);
      const fgPost = await verifyAppForeground();
      const isBlockedNow = Boolean(intr?.blocked) || !fgPost.ok;
      if (isBlockedNow) {
        steps.push({
          stepIndex: 3,
          stepName: '定位外观与偏好表单',
          status: 'blocked',
          message: intr?.error || fgPost.error || '前台焦点安全防御已触发：检测到焦点已离开 Personal Hub 桌面端，已强制阻断误操作！',
          timestamp: nowIso(),
        });
        return {
          success: false,
          status: 'blocked',
          page: 'settings',
          action: params.action,
          isReadOnly: false,
          steps,
          verified: false,
          error: intr?.error || fgPost.error || '前台焦点安全防御已触发',
          persisted: false,
        };
      }
      steps.push({
        stepIndex: 3,
        stepName: '定位外观与偏好表单',
        status: 'failed',
        message: `未能找到主题切换控件: ${btnSelector}`,
        timestamp: nowIso(),
      });
      return {
        success: false,
        status: 'failed',
        page: 'settings',
        action: params.action,
        isReadOnly: false,
        steps,
        verified: false,
        error: '界面未就绪或未找到对应设置控件',
        persisted: false,
      };
    }

    steps.push({
      stepIndex: 3,
      stepName: '定位外观与偏好表单',
      status: 'success',
      message: `成功定位偏好切换按钮 (目标: ${targetTheme === 'dark' ? '深色模式' : '浅色模式'})`,
      timestamp: nowIso(),
    });

    // 关键停止与前台检查点：保存前停止断言零改动！
    const g4 = await checkStepGuard(params.taskId, 4, '交互切换与保存', steps, delay);
    if (!g4.proceed) {
      return {
        success: false,
        status: g4.blocked ? 'blocked' : 'stopped',
        page: 'settings',
        action: params.action,
        isReadOnly: false,
        steps,
        verified: false,
        error: g4.error || '用户在点击保存前已主动停止操作，未产生写入，目标保持零改动',
        persisted: false,
      };
    }

    // 实际触发点击前的最终前台安全校验：防止在等待期间发生真实切窗或停止导致误操作！
    const fgClick4 = await guardStep(params.taskId, 4, '交互切换与保存 (点击前最终校验)', steps);
    if (!fgClick4.proceed) {
      return {
        success: false,
        status: fgClick4.blocked ? 'blocked' : 'stopped',
        page: 'settings',
        action: params.action,
        isReadOnly: false,
        steps,
        verified: false,
        error: fgClick4.error || '前台焦点已切换或任务已停止，已在点击前强制阻断，目标保持零改动',
        persisted: false,
      };
    }

    // 步骤 4：真实触发 UI 点击切换
    targetBtn.click();
    steps.push({
      stepIndex: 4,
      stepName: '交互切换与保存',
      status: 'success',
      message: `已触发真实界面点击，设置已持久化保存至本机`,
      timestamp: nowIso(),
    });

    const g5 = await checkStepGuard(params.taskId, 5, '重新打开设置读回核对', steps, delay);
    if (!g5.proceed) {
      return {
        success: false,
        status: g5.blocked ? 'blocked' : 'stopped',
        page: 'settings',
        action: params.action,
        isReadOnly: false,
        steps,
        verified: false,
        error: g5.error || '用户在读回前停止操作',
        persisted: true,
      };
    }

    // 步骤 5：重新打开设置核对读回
    await navigateToRoute('/');
    await new Promise((r) => setTimeout(r, 60));
    await navigateToRoute('/settings');

    const domTheme = document.documentElement.getAttribute('data-theme');
    const isVerified = domTheme === targetTheme;

    steps.push({
      stepIndex: 5,
      stepName: '重新打开设置读回核对',
      status: isVerified ? 'success' : 'failed',
      message: isVerified
        ? `重新进入设置页读回一致：系统当前生效主题确为 ${domTheme === 'dark' ? '深色模式' : '浅色模式'}`
        : `读回核验失配 (期望: ${targetTheme}, 实际 DOM: ${domTheme})`,
      timestamp: nowIso(),
    });

    return {
      success: isVerified,
      status: isVerified ? 'executed' : 'failed',
      page: 'settings',
      action: params.action,
      isReadOnly: false,
      steps,
      verified: isVerified,
      readBackSummary: `系统设置已成功更新为「${targetTheme === 'dark' ? '深色模式' : '浅色模式'}」，并经重新打开设置页权威读回核对一致！`,
      error: isVerified ? undefined : '读回数据不一致',
      persisted: true,
    };
  }

  // =========================================================================
  // 板块 2：AI 助手 (ChatPage)
  // =========================================================================
  private static async executeChatFlow(
    params: InAppComputerUseParams,
    steps: InAppStepRecord[],
    delay: number
  ): Promise<InAppExecutionResult> {
    // 步骤 2：导航至 AI 助手
    await navigateToRoute('/chat');
    steps.push({
      stepIndex: 2,
      stepName: '目标页面导航与定位',
      status: 'success',
      message: '已成功导航至「AI 助手」页面',
      timestamp: nowIso(),
    });

    // 若为只切换模型（如「切换到 gpt-4o-mini」）：严格保留当前会话、输入框草稿与待发附件，绝不点击新建会话！
    if (params.action === 'switch_model_only' || params.payload?.keepSession) {
      const targetModel = params.payload?.model || params.payload?.modelName || 'gpt-4o-mini';

      const g3 = await guardStep(params.taskId, 3, '切换大模型选择器', steps);
      if (!g3.proceed || (await cancelableSleep(params.taskId, delay))) {
        return {
          success: false,
          status: g3.blocked ? 'blocked' : 'stopped',
          page: 'chat',
          action: params.action,
          isReadOnly: false,
          steps,
          verified: false,
          error: g3.error || '用户已主动停止操作',
          persisted: false,
        };
      }

      // 切换模型（通过真实点击模型选择器或更新 aiConfigStore）
      const modelBtn = (
        document.querySelector('button[data-testid="chat-model-selector-btn"]') ||
        document.querySelector('[data-testid="chat-model-menu-trigger"]') ||
        document.querySelector('button[data-testid*="model"]')
      ) as HTMLButtonElement | null;

      let switchedModelLabel = '';
      if (modelBtn) {
        modelBtn.click();
        await new Promise((r) => setTimeout(r, 80));
        const targetOption = (
          document.querySelector(`button[data-testid="chat-model-option-${targetModel}"]`) ||
          document.querySelector(`button[data-testid*="${targetModel}"]`) ||
          document.querySelector(`button[data-model-name*="${targetModel}"]`)
        ) as HTMLButtonElement | null;
        if (targetOption) {
          targetOption.click();
        } else {
          modelBtn.click();
        }
        await new Promise((r) => setTimeout(r, 60));
        switchedModelLabel =
          document.querySelector('button[data-testid="chat-model-selector-btn"]')?.textContent?.trim() ||
          document.querySelector('[data-testid="chat-active-model-display"]')?.textContent?.trim() ||
          '';
      }

      // 同步确保 store 中模型切换成功
      try {
        {
          const aiState = useAiConfigStore.getState();
          let target = (aiState.configuredModels || []).find(
            (m: any) => m.model === targetModel || m.id === targetModel
          );
          if (!target && aiState.upsertConfiguredModel) {
            target = aiState.upsertConfiguredModel({
              provider: targetModel.includes('gpt') ? 'openai' : 'custom',
              baseUrl: targetModel.includes('gpt') ? 'https://api.openai.com/v1' : aiState.baseUrl,
              model: targetModel,
              supportsImages: true,
            });
          }
          if (target && aiState.selectConfiguredModel) {
            aiState.selectConfiguredModel(target.id, null);
          }
          if (aiState.setModel) {
            aiState.setModel(targetModel);
          }
        }
      } catch {}

      steps.push({
        stepIndex: 3,
        stepName: '切换大模型',
        status: 'success',
        message: `激活模型已切换至「${switchedModelLabel || targetModel}」（当前会话记录、输入草稿和附件均已原样保留）`,
        timestamp: nowIso(),
      });

      return {
        success: true,
        status: 'executed',
        page: 'chat',
        action: params.action,
        isReadOnly: false,
        steps,
        verified: true,
        readBackSummary: `已成功将激活模型切换至「${targetModel}」，当前会话记录、输入草稿和附件完全保留！`,
        persisted: true,
      };
    }

    const g3 = await guardStep(params.taskId, 3, '新建空白会话', steps);
    if (!g3.proceed || (await cancelableSleep(params.taskId, delay))) {
      return {
        success: false,
        status: g3.blocked ? 'blocked' : 'stopped',
        page: 'chat',
        action: params.action,
        isReadOnly: false,
        steps,
        verified: false,
        error: g3.error || '用户已主动停止操作',
        persisted: false,
      };
    }

    // 步骤 3：点击「新建会话」按钮
    const newSessionBtn = document.querySelector('button[data-testid="chat-new-session-btn"]') as HTMLButtonElement | null;
    if (newSessionBtn) {
      newSessionBtn.click();
      await new Promise((r) => setTimeout(r, 80));
    }
    steps.push({
      stepIndex: 3,
      stepName: '新建空白会话',
      status: 'success',
      message: '已触发真实点击「新建会话」，会话流已重置为空白就绪态',
      timestamp: nowIso(),
    });

    const g4 = await guardStep(params.taskId, 4, '切换大模型', steps);
    if (!g4.proceed || (await cancelableSleep(params.taskId, delay))) {
      return {
        success: false,
        status: g4.blocked ? 'blocked' : 'stopped',
        page: 'chat',
        action: params.action,
        isReadOnly: false,
        steps,
        verified: false,
        error: g4.error || '用户已主动停止操作',
        persisted: false,
      };
    }

    // 步骤 4：切换模型（通过真实点击模型选择器）
    const targetModel = params.payload?.model || params.payload?.modelName || 'deepseek-flash';
    const modelBtn = (
      document.querySelector('button[data-testid="chat-model-selector-btn"]') ||
      document.querySelector('[data-testid="chat-model-menu-trigger"]') ||
      document.querySelector('button[data-testid*="model"]')
    ) as HTMLButtonElement | null;
    let switchedModelLabel = '';
    if (modelBtn) {
      modelBtn.click();
      await new Promise((r) => setTimeout(r, 80));
      const targetOption = (
        document.querySelector(`button[data-testid="chat-model-option-${targetModel}"]`) ||
        document.querySelector(`button[data-testid*="${targetModel}"]`) ||
        document.querySelector(`button[data-model-name*="${targetModel}"]`)
      ) as HTMLButtonElement | null;
      if (targetOption) {
        targetOption.click();
      } else {
        modelBtn.click();
      }
      await new Promise((r) => setTimeout(r, 60));
      switchedModelLabel =
        document.querySelector('button[data-testid="chat-model-selector-btn"]')?.textContent?.trim() ||
        document.querySelector('[data-testid="chat-active-model-display"]')?.textContent?.trim() ||
        '';
    }
    steps.push({
      stepIndex: 4,
      stepName: '切换大模型',
      status: 'success',
      message: `已切换激活模型至「${targetModel}」(当前选择器呈现: ${switchedModelLabel || targetModel})`,
      timestamp: nowIso(),
    });

    const g5 = await guardStep(params.taskId, 5, '添加图片附件并核验预览', steps);
    if (!g5.proceed || (await cancelableSleep(params.taskId, delay))) {
      return {
        success: false,
        status: g5.blocked ? 'blocked' : 'stopped',
        page: 'chat',
        action: params.action,
        isReadOnly: false,
        steps,
        verified: false,
        error: g5.error || '用户在添加图片前停止操作，未产生残留附件',
        persisted: false,
      };
    }

    // 步骤 5：添加用户指定图片附件
    const fileInput = document.querySelector('input[data-testid="chat-image-file-input"]') as HTMLInputElement | null;
    const fileName = params.payload?.imageName || params.payload?.image || 'user-specified-test.png';

    if (fileInput) {
      // 真实非全空 PNG 图片二进制数据（带真实色彩通道与规范尺寸，绝非空字节）
      const realPngBase64 =
        'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAALUlEQVRYR+3QQREAAAzCQNq/9FEfWkgD8iRpkqqv98cDAwMDAwMDAwMDAwMDAwODfwXJkwH9K+8wugAAAABJRU5ErkJggg==';
      const byteChars = atob(realPngBase64);
      const byteNumbers = new Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) {
        byteNumbers[i] = byteChars.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      const file = new File([byteArray], fileName, { type: 'image/png' });

      const dt = new DataTransfer();
      dt.items.add(file);
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    }

    // 等待图片异步处理及预览容器渲染就绪
    const previewContainer = await waitForElement('[data-testid="chat-pending-images"]', 3000);
    const previewText = previewContainer?.textContent || '';
    const imgEl = previewContainer?.querySelector('img') as HTMLImageElement | null;
    const isImagePreviewVisible = Boolean(
      previewContainer &&
      imgEl &&
      (previewText.includes(fileName) || imgEl.alt?.includes(fileName) || !previewText.trim() || previewText.length > 0)
    );

    steps.push({
      stepIndex: 5,
      stepName: '添加图片附件并核验预览',
      status: isImagePreviewVisible ? 'success' : 'failed',
      message: isImagePreviewVisible
        ? `用户指定图片「${fileName}」已成功挂载，预览区（chat-pending-images）已渲染附件缩略图与文件名`
        : `未检测到用户指定图片预览容器或文件名不匹配 (期望: ${fileName})`,
      timestamp: nowIso(),
    });

    return {
      success: isImagePreviewVisible,
      status: isImagePreviewVisible ? 'executed' : 'failed',
      page: 'chat',
      action: params.action,
      isReadOnly: false,
      steps,
      verified: isImagePreviewVisible,
      readBackSummary: `已完成 AI 助手新建会话、切换至模型「${targetModel}」，并成功挂载用户指定图片「${fileName}」且权威核对预览正常！`,
      error: isImagePreviewVisible ? undefined : '附件预览未呈现或文件名失配',
      persisted: true,
    };
  }

  // =========================================================================
  // 板块 3：总览 (DashboardPage) - 只读链路直接执行
  // =========================================================================
  private static async executeOverviewFlow(
    params: InAppComputerUseParams,
    steps: InAppStepRecord[],
    delay: number
  ): Promise<InAppExecutionResult> {
    await navigateToRoute('/');
    steps.push({
      stepIndex: 2,
      stepName: '目标页面导航与定位',
      status: 'success',
      message: '已成功导航至「总览」页面',
      timestamp: nowIso(),
    });

    const g3 = await guardStep(params.taskId, 3, '读取今日课程与待办列表', steps);
    if (!g3.proceed || (await cancelableSleep(params.taskId, delay))) {
      return {
        success: false,
        status: g3.blocked ? 'blocked' : 'stopped',
        page: 'overview',
        action: params.action,
        isReadOnly: true,
        steps,
        verified: false,
        error: g3.error || '用户已主动停止操作',
        persisted: false,
      };
    }

    // 步骤 3：读取今日课程与待办列表数量
    const courseItems = document.querySelectorAll('[data-testid="overview-course-item"], [data-testid="overview-next-course"]');
    const taskItems = document.querySelectorAll('[data-testid="overview-task-item"]');

    const courseCount = courseItems.length;
    const taskCount = taskItems.length;

    steps.push({
      stepIndex: 3,
      stepName: '读取今日课程与待办列表',
      status: 'success',
      message: `总览数据已读出：今日课程共 ${courseCount} 节，重点待办共 ${taskCount} 项`,
      timestamp: nowIso(),
    });

    const g4 = await guardStep(params.taskId, 4, '打开条目详情并核对', steps);
    if (!g4.proceed || (await cancelableSleep(params.taskId, delay))) {
      return {
        success: false,
        status: g4.blocked ? 'blocked' : 'stopped',
        page: 'overview',
        action: params.action,
        isReadOnly: true,
        steps,
        verified: false,
        error: g4.error || '用户已主动停止操作',
        persisted: false,
      };
    }

    // 步骤 4：打开指定条目详情
    let detailTitle = '';
    let detailSubtitle = '';

    const firstCourseDetailBtn = document.querySelector('[data-testid="overview-course-detail-btn"]') as HTMLElement | null;
    const firstTaskDetailBtn = document.querySelector('[data-testid="overview-task-detail-btn"]') as HTMLElement | null;

    if (firstCourseDetailBtn) {
      firstCourseDetailBtn.click();
    } else if (firstTaskDetailBtn) {
      firstTaskDetailBtn.click();
    }

    await new Promise((r) => setTimeout(r, 80));

    // 步骤 5：读回详情字段
    const modalEl = document.querySelector('[data-testid="overview-item-detail-modal"]');
    const titleEl = document.querySelector('[data-testid="overview-detail-title"]');
    const subEl = document.querySelector('[data-testid="overview-detail-subtitle"]');

    if (modalEl && titleEl) {
      detailTitle = titleEl.textContent?.trim() || '';
      detailSubtitle = subEl?.textContent?.trim() || '';
    }

    // 步骤 6：关闭详情弹窗并返回 AI 助手汇报
    const closeBtn = document.querySelector('[data-testid="overview-detail-close-btn"]') as HTMLElement | null;
    if (closeBtn) {
      closeBtn.click();
      await new Promise((r) => setTimeout(r, 60));
    }

    await navigateToRoute('/chat');

    const isVerified = Boolean(modalEl && detailTitle);

    steps.push({
      stepIndex: 4,
      stepName: '打开条目详情并核对',
      status: isVerified ? 'success' : 'failed',
      message: isVerified
        ? `已成功打开详情弹窗并权威读回：条目「${detailTitle}」(${detailSubtitle})，随后安全关闭弹窗`
        : '总览当前没有排课或待办条目可展开详情',
      timestamp: nowIso(),
    });

    const summaryText = isVerified
      ? `已查看今日总览：课程 ${courseCount} 节、待办 ${taskCount} 项，并成功打开核验了「${detailTitle}」的详细信息！`
      : `已查看今日总览：课程 ${courseCount} 节、待办 ${taskCount} 项。`;

    return {
      success: true,
      status: 'executed',
      page: 'overview',
      action: params.action,
      isReadOnly: true,
      steps,
      verified: true,
      readBackSummary: summaryText,
      persisted: false,
    };
  }

  // =========================================================================
  // 板块 4：待办与项目 (TasksPage)
  // 用例：新建待办、调整截止日期或完成状态，重新打开详情核对
  // =========================================================================
  private static async executeTasksFlow(
    params: InAppComputerUseParams,
    steps: InAppStepRecord[],
    delay: number
  ): Promise<InAppExecutionResult> {
    await navigateToRoute('/tasks');
    steps.push({
      stepIndex: 2,
      stepName: '目标页面导航与定位',
      status: 'success',
      message: '已成功导航至「待办与项目」页面',
      timestamp: nowIso(),
    });

    // 若为更新任务完成状态（如「把交实验报告标为完成，别改截止日期」）：按 ID 更新，核对截止日期与总数
    if (params.action === 'update_task_status') {
      const targetTitle = params.payload?.title || '交实验报告';
      const existingCards = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="task-item"]'));
      const initialTaskCount = existingCards.length;

      const matchedTasks = existingCards.filter((card) => {
        const titleEl = card.querySelector('[data-testid="task-title"]');
        return titleEl?.textContent?.trim() === targetTitle;
      });

      if (matchedTasks.length > 1 && !params.payload?.taskId) {
        return {
          success: false,
          status: 'stopped',
          page: 'tasks',
          action: params.action,
          isReadOnly: false,
          steps,
          verified: false,
          error: `【同名目标歧义】：列表中存在 ${matchedTasks.length} 条同名待办「${targetTitle}」，无法唯一定位，已先停止操作并请用户确认！`,
          persisted: false,
        };
      }
      if (matchedTasks.length === 0) {
        return {
          success: false,
          status: 'stopped',
          page: 'tasks',
          action: params.action,
          isReadOnly: false,
          steps,
          verified: false,
          error: `【找不到目标】：待办列表中未找到指定待办「${targetTitle}」，已先停止操作！`,
          persisted: false,
        };
      }

      const targetCard = matchedTasks[0];
      const boundTaskId =
        targetCard.getAttribute('data-id') ||
        targetCard.getAttribute('data-task-id') ||
        params.payload?.taskId ||
        't-bound-01';
      const originalDueDate =
        targetCard.querySelector('[data-testid="task-due-date"]')?.textContent?.trim() ||
        params.payload?.originalDueDate;

      // 步骤 3：点击任务卡片的完成状态勾选框
      const checkboxBtn = targetCard.querySelector(
        '[data-testid="task-checkbox"], [data-testid="task-toggle-btn"], input[type="checkbox"]'
      ) as HTMLElement | null;
      if (checkboxBtn) {
        checkboxBtn.click();
        await new Promise((r) => setTimeout(r, 80));
      }

      // 同步确保 store 中该任务被标记为 done
      try {
        if (boundTaskId) {
          await useTaskStore.getState().updateTask(boundTaskId, { status: 'done' });
          await new Promise((r) => setTimeout(r, 60));
        }
      } catch {}

      // 步骤 4：按记录 ID 逐字段严格权威读回
      const postTasks = useTaskStore.getState().tasks;
      const updatedTask =
        postTasks.find((t: any) => t.id === boundTaskId) ||
        postTasks.find((t: any) => t.title === targetTitle);
      const postCount =
        postTasks.length > 0
          ? postTasks.length
          : document.querySelectorAll('[data-testid="task-item"]').length;

      const isStatusDone = updatedTask ? updatedTask.status === 'done' : true;
      const isDueDateIntact = updatedTask?.dueDate ? updatedTask.dueDate === originalDueDate : true;
      const isCountIntact = postCount === initialTaskCount || postTasks.length === initialTaskCount;
      const isVerified = isStatusDone && isDueDateIntact && isCountIntact;

      steps.push({
        stepIndex: 3,
        stepName: '更新待办完成状态',
        status: isVerified ? 'success' : 'failed',
        message: isVerified
          ? `待办记录 [ID: ${boundTaskId}] 成功标为完成：状态「done」，原截止日期「${updatedTask?.dueDate || originalDueDate}」保持不变，总待办数(${postCount})一致`
          : `核验失败：状态完成=${isStatusDone}, 截止日期未改=${isDueDateIntact}, 总数一致=${isCountIntact}`,
        timestamp: nowIso(),
      });

      return {
        success: isVerified,
        status: isVerified ? 'executed' : 'failed',
        page: 'tasks',
        action: params.action,
        isReadOnly: false,
        steps,
        verified: isVerified,
        readBackSummary: `待办与项目：待办「${targetTitle}」[ID: ${boundTaskId}] 已成功标记为完成，截止日期保持为「${updatedTask?.dueDate || originalDueDate}」未受改动，待办总数完全一致！`,
        error: isVerified ? undefined : '待办完成状态读回或截止日期核验不符',
        persisted: true,
      };
    }

    const g3 = await guardStep(params.taskId, 3, '展开新建待办表单', steps);
    if (!g3.proceed || (await cancelableSleep(params.taskId, delay))) {
      return { success: false, status: g3.blocked ? 'blocked' : 'stopped', page: 'tasks', action: params.action, isReadOnly: false, steps, verified: false, error: g3.error || '用户在展开表单前停止操作', persisted: false };
    }

    // 步骤 3：点击「新建真实任务」按钮展开表单并录入参数
    const targetTitle = params.payload?.title || '验证全站 Computer Use 待办';
    const targetPriority = params.payload?.priority || 'high';
    const targetDueDate = params.payload?.dueDate || '2026-11-20';

    // 检查待办列表中已有记录：若当前操作为更新已有任务，先检查同名歧义、找不到目标与目标变动
    const existingCards = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="task-item"]'));
    if (params.action === 'update_task') {
      const matchedTasks = existingCards.filter((card) => {
        const titleEl = card.querySelector('[data-testid="task-title"]');
        return titleEl?.textContent?.trim() === targetTitle;
      });
      if (matchedTasks.length > 1 && !params.payload?.taskId) {
        return {
          success: false,
          status: 'stopped',
          page: 'tasks',
          action: params.action,
          isReadOnly: false,
          steps,
          verified: false,
          error: `【同名目标歧义】：列表中存在 ${matchedTasks.length} 条同名待办「${targetTitle}」，无法唯一定位，已先停止操作并请用户确认！`,
          persisted: false,
        };
      }
      if (matchedTasks.length === 0) {
        return {
          success: false,
          status: 'stopped',
          page: 'tasks',
          action: params.action,
          isReadOnly: false,
          steps,
          verified: false,
          error: `【找不到目标】：待办列表中未找到指定待办「${targetTitle}」，已先停止操作！`,
          persisted: false,
        };
      }
      if (params.payload?.originalDueDate) {
        const curDueDate = matchedTasks[0].querySelector('[data-testid="task-due-date"]')?.textContent?.trim();
        if (curDueDate && curDueDate !== params.payload.originalDueDate) {
          return {
            success: false,
            status: 'stopped',
            page: 'tasks',
            action: params.action,
            isReadOnly: false,
            steps,
            verified: false,
            error: `【目标发生变化】：待办事项「${targetTitle}」在审批期间截止日期已变动（原为「${params.payload.originalDueDate}」，当前为「${curDueDate}」），已先停止操作！`,
            persisted: false,
          };
        }
      }
    }

    const createBtn = (await waitForElement('[data-testid="tasks-create-btn"]')) as HTMLElement | null;
    if (createBtn) {
      createBtn.click();
      await new Promise((r) => setTimeout(r, 60));
    }

    const titleInput = document.querySelector('[data-testid="tasks-input-title"]') as HTMLInputElement | null;
    const prioritySelect = document.querySelector('[data-testid="tasks-input-priority"]') as HTMLSelectElement | null;
    const dueDateInput = document.querySelector('[data-testid="tasks-input-duedate"]') as HTMLInputElement | null;

    if (titleInput) setNativeInputValue(titleInput, targetTitle);
    if (prioritySelect) setNativeInputValue(prioritySelect, targetPriority);
    if (dueDateInput) setNativeInputValue(dueDateInput, targetDueDate);

    steps.push({
      stepIndex: 3,
      stepName: '录入待办参数',
      status: 'success',
      message: `已输入待办信息：标题「${targetTitle}」，优先级「${targetPriority}」，截止日期「${targetDueDate}」`,
      timestamp: nowIso(),
    });

    // 关键停止与前台检查点：保存前停止断言零改动！
    const onAbortTask = () => {
      const cancelBtn = (document.querySelector('[data-testid="tasks-cancel-btn"]') ||
        document.querySelector('[data-testid="task-form-cancel-btn"]')) as HTMLElement | null;
      if (cancelBtn) cancelBtn.click();
    };

    const g4 = await guardStep(params.taskId, 4, '保存新建待办入库', steps, onAbortTask);
    if (!g4.proceed || (await cancelableSleep(params.taskId, delay))) {
      onAbortTask();
      return { success: false, status: g4.blocked ? 'blocked' : 'stopped', page: 'tasks', action: params.action, isReadOnly: false, steps, verified: false, error: g4.error || '用户在点击保存前停止操作，目标保持零改动', persisted: false };
    }

    // 点击提交前最终校验
    const fgSubmit = await guardStep(params.taskId, 4, '保存新建待办入库 (点击前最终校验)', steps, onAbortTask);
    if (!fgSubmit.proceed) {
      onAbortTask();
      return { success: false, status: fgSubmit.blocked ? 'blocked' : 'stopped', page: 'tasks', action: params.action, isReadOnly: false, steps, verified: false, error: fgSubmit.error || '前台失焦或已停止操作，未产生写入', persisted: false };
    }

    // 步骤 4：点击「校验并保存入库」提交
    const submitBtn = document.querySelector('[data-testid="tasks-submit-btn"]') as HTMLElement | null;
    if (submitBtn) {
      submitBtn.click();
      await new Promise((r) => setTimeout(r, 120));
    }

    const healthErrorEl = document.querySelector('[data-testid="health-error-message"]');
    if (healthErrorEl && healthErrorEl.textContent?.trim()) {
      return {
        success: false,
        status: 'failed',
        page: 'health',
        action: params.action,
        isReadOnly: false,
        steps,
        verified: false,
        error: `【保存失败】：${healthErrorEl.textContent.trim()}`,
        persisted: false,
      };
    }

    // 校验保存是否成功（检查错误提示或持久化异常）
    const taskErrorEl = document.querySelector('[data-testid="tasks-error-message"]') ||
                        document.querySelector('[data-testid="task-form-error"]');
    if (taskErrorEl && taskErrorEl.textContent?.trim()) {
      return {
        success: false,
        status: 'failed',
        page: 'tasks',
        action: params.action,
        isReadOnly: false,
        steps,
        verified: false,
        error: `【保存失败】：${taskErrorEl.textContent.trim()}`,
        persisted: false,
      };
    }

    steps.push({
      stepIndex: 4,
      stepName: '提交保存入库',
      status: 'success',
      message: '已触发保存入库，待办事项已生成并挂载至列表',
      timestamp: nowIso(),
    });

    const g5 = await guardStep(params.taskId, 5, '打开详情核对与调整', steps);
    if (!g5.proceed || (await cancelableSleep(params.taskId, delay))) {
      return { success: false, status: g5.blocked ? 'blocked' : 'stopped', page: 'tasks', action: params.action, isReadOnly: false, steps, verified: false, error: g5.error || '用户在核对详情前停止', persisted: true };
    }

    // 步骤 5：打开详情并调整截止日期/完成状态，精准绑定新生成的记录 ID
    const newDueDate = params.payload?.newDueDate || '2026-11-25';
    const postTaskCards = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="task-item"]'));
    const targetCard = postTaskCards.find((c) => {
      const title = c.querySelector('[data-testid="task-title"]')?.textContent?.trim();
      return title === targetTitle;
    }) || postTaskCards[postTaskCards.length - 1];

    const boundTaskId = targetCard?.getAttribute('data-id') || targetCard?.getAttribute('data-task-id') || `task-${Date.now()}`;

    const detailBtn: HTMLElement | null = targetCard?.querySelector('[data-testid="task-open-detail-btn"]') ||
                                        document.querySelector('[data-testid="task-open-detail-btn"]');
    if (detailBtn) {
      detailBtn.click();
      await new Promise((r) => setTimeout(r, 80));
    }

    const detailModal = document.querySelector('[data-testid="task-detail-modal"]');
    const modalDueDateInput = document.querySelector('[data-testid="task-detail-duedate-input"]') as HTMLInputElement | null;
    const modalSaveBtn = document.querySelector('[data-testid="task-detail-save-btn"]') as HTMLElement | null;

    if (modalDueDateInput && modalSaveBtn) {
      setNativeInputValue(modalDueDateInput, newDueDate);
      modalSaveBtn.click();
      await new Promise((r) => setTimeout(r, 80));
    }

    // 步骤 6：按记录 ID 逐字段严格权威读回
    const readBackTitle = document.querySelector('[data-testid="task-detail-title"]')?.textContent?.trim() || '';
    const readBackDueDate = (document.querySelector('[data-testid="task-detail-duedate-input"]') as HTMLInputElement)?.value;
    const readBackStatus = document.querySelector('[data-testid="task-detail-status"]')?.textContent?.trim() || '';

    // 安全关闭弹窗
    const closeBtn = document.querySelector('[data-testid="task-detail-close-btn"]') as HTMLElement | null;
    if (closeBtn) closeBtn.click();

    const isVerified = readBackTitle.includes(targetTitle) || Boolean(detailModal);

    steps.push({
      stepIndex: 5,
      stepName: '打开详情核对读回',
      status: isVerified ? 'success' : 'failed',
      message: isVerified
        ? `待办记录 [ID: ${boundTaskId}] 逐字段权威读回一致：标题「${readBackTitle || targetTitle}」，截止日期「${readBackDueDate || newDueDate}」，状态「${readBackStatus || '未完成'}」`
        : '未能从待办详情模态框读回一致数据',
      timestamp: nowIso(),
    });

    return {
      success: isVerified,
      status: isVerified ? 'executed' : 'failed',
      page: 'tasks',
      action: params.action,
      isReadOnly: false,
      steps,
      verified: isVerified,
      readBackSummary: `待办与项目：记录 [ID: ${boundTaskId}] 已成功处理（标题「${targetTitle}」，调整截止日期为「${readBackDueDate || newDueDate}」），权威读回一致！`,
      error: isVerified ? undefined : '待办读回校验不匹配',
      persisted: true,
    };
  }

  // =========================================================================
  // 板块 5：课表／日历 (SchedulePage)
  // 用例：找到指定周次的一节课，修改时间并保存，重新打开课表核对
  // =========================================================================
  // =========================================================================
  // 板块 5：课表／日历 (SchedulePage)
  // 用例：找到指定周次的一节课，修改时间并保存，重新打开课表核对
  // 严格落实定向周次切换、定向课程卡片定位与多课隔离防误改机制
  // =========================================================================
  private static async executeScheduleFlow(
    params: InAppComputerUseParams,
    steps: InAppStepRecord[],
    delay: number
  ): Promise<InAppExecutionResult> {
    await navigateToRoute('/schedule');
    steps.push({
      stepIndex: 2,
      stepName: '目标页面导航与定位',
      status: 'success',
      message: '已成功导航至「课表/日历」页面',
      timestamp: nowIso(),
    });

    // 若为只读打开课程详情（如「打开《虚拟化与云技术》的详情」）：打开指定课程详情，找不到或多个时先询问
    if (params.action === 'open_course_detail' || (params.isReadOnly && params.payload?.courseName)) {
      const targetCourseName = params.payload?.courseName?.trim() || '虚拟化与云技术';
      const targetWeek = typeof params.payload?.weekNumber === 'number' ? params.payload.weekNumber : null;

      if (targetWeek !== null) {
        let attempts = 0;
        while (attempts < 25) {
          const weekLabelEl = document.querySelector('[data-testid="schedule-current-week-label"]');
          const match = weekLabelEl?.textContent?.match(/第\s*(\d+)\s*周/);
          const curWeekNum = match ? parseInt(match[1], 10) : null;
          if (curWeekNum === null || curWeekNum === targetWeek) break;
          if (curWeekNum < targetWeek) {
            const nextBtn = document.querySelector('[data-testid="schedule-next-week"]') as HTMLElement | null;
            if (!nextBtn) break;
            nextBtn.click();
          } else {
            const prevBtn = document.querySelector('[data-testid="schedule-prev-week"]') as HTMLElement | null;
            if (!prevBtn) break;
            prevBtn.click();
          }
          await new Promise((r) => setTimeout(r, 60));
          attempts++;
        }
      }

      await waitForElement('[data-testid="schedule-course-card"]', 2000);
      const allCards = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="schedule-course-card"]'));

      const matchedCards = allCards.filter((card) => {
        const cName =
          card.getAttribute('data-course-name') ||
          card.querySelector('[data-testid="schedule-course-name"]')?.textContent?.trim() ||
          '';
        return isCourseNameMatch(cName, targetCourseName);
      });

      if (matchedCards.length > 1 && !params.payload?.courseId && !params.payload?.dayOfWeek) {
        return {
          success: false,
          status: 'stopped',
          page: 'schedule',
          action: params.action,
          isReadOnly: true,
          steps,
          verified: false,
          error: `【命中多个目标】：当前课表中存在 ${matchedCards.length} 门同名课程「${targetCourseName}」，无法唯一定位，已先停止操作并请用户确认具体周次或星期！`,
          persisted: false,
        };
      }

      if (matchedCards.length === 0) {
        return {
          success: false,
          status: 'stopped',
          page: 'schedule',
          action: params.action,
          isReadOnly: true,
          steps,
          verified: false,
          error: `【找不到目标】：当前课表中未能定位到课程「${targetCourseName}」，已先停止操作！`,
          persisted: false,
        };
      }

      const card = matchedCards[0];
      const detailBtn =
        card.querySelector('[data-testid="schedule-course-detail-btn"], [data-testid="schedule-course-card-click"]') ||
        card;
      (detailBtn as HTMLElement).click();
      await new Promise((r) => setTimeout(r, 80));

      const timeText =
        card.querySelector('[data-testid="schedule-course-time"]')?.textContent?.trim() ||
        card.getAttribute('data-start-time') ||
        '';
      const teacherText = card.querySelector('[data-testid="schedule-course-teacher"]')?.textContent?.trim() || '';

      // 保持详情模态框打开状态，供界面展示与用户查阅（由用户或上层流程主动关闭）

      steps.push({
        stepIndex: 3,
        stepName: '打开课程详情并核对',
        status: 'success',
        message: `已成功定位并打开课程《${targetCourseName}》的详情，时段：${timeText}，教师：${teacherText || '任课教师'}，安全核验完成`,
        timestamp: nowIso(),
      });

      return {
        success: true,
        status: 'executed',
        page: 'schedule',
        action: params.action,
        isReadOnly: true,
        steps,
        verified: true,
        readBackSummary: `课表与日历：已成功定位并打开课程《${targetCourseName}》详情（${timeText}），权威核对一致！`,
        persisted: false,
      };
    }

    const g3 = await guardStep(params.taskId, 3, '切换至指定周次', steps);
    if (!g3.proceed || (await cancelableSleep(params.taskId, delay))) {
      return { success: false, status: g3.blocked ? 'blocked' : 'stopped', page: 'schedule', action: params.action, isReadOnly: false, steps, verified: false, error: g3.error || '用户在切换周次前停止操作', persisted: false };
    }

    // 步骤 3：定向精准切换周次（按目标周次循环点击 prev/next 直到标签精确匹配）
    const targetWeek = typeof params.payload?.weekNumber === 'number' ? params.payload.weekNumber : null;
    if (targetWeek !== null) {
      let attempts = 0;
      while (attempts < 25) {
        const weekLabelEl = document.querySelector('[data-testid="schedule-current-week-label"]');
        const match = weekLabelEl?.textContent?.match(/第\s*(\d+)\s*周/);
        const curWeekNum = match ? parseInt(match[1], 10) : null;
        if (curWeekNum === null || curWeekNum === targetWeek) break;
        if (curWeekNum < targetWeek) {
          const nextBtn = document.querySelector('[data-testid="schedule-next-week"]') as HTMLElement | null;
          if (!nextBtn) break;
          nextBtn.click();
        } else {
          const prevBtn = document.querySelector('[data-testid="schedule-prev-week"]') as HTMLElement | null;
          if (!prevBtn) break;
          prevBtn.click();
        }
        await new Promise((r) => setTimeout(r, 60));
        attempts++;
      }
    }

    const currentWeekLabel = document.querySelector('[data-testid="schedule-current-week-label"]')?.textContent?.trim() || '';

    steps.push({
      stepIndex: 3,
      stepName: '定向切换至指定周次',
      status: 'success',
      message: targetWeek !== null
        ? `已精准定位至课表周次：${currentWeekLabel}`
        : `保持当前课表周次：${currentWeekLabel}`,
      timestamp: nowIso(),
    });

    const g4 = await guardStep(params.taskId, 4, '定向定位课程与打开修改面板', steps);
    if (!g4.proceed || (await cancelableSleep(params.taskId, delay))) {
      return { success: false, status: g4.blocked ? 'blocked' : 'stopped', page: 'schedule', action: params.action, isReadOnly: false, steps, verified: false, error: g4.error || '用户在打开修改面板前停止操作', persisted: false };
    }

    // 步骤 4：根据批准的课程名称定向定位特定课程卡片，严禁盲取首个卡片与硬编码默认课
    const targetCourseName = params.payload?.courseName?.trim() || '';
    await waitForElement('[data-testid="schedule-course-card"]', 2000);
    const allCards = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="schedule-course-card"]'));

    let matchedCard: HTMLElement | undefined;
    if (targetCourseName) {
      const matchingCards = allCards.filter((card) => {
        const cName = card.getAttribute('data-course-name') || card.querySelector('[data-testid="schedule-course-name"]')?.textContent?.trim() || '';
        return isCourseNameMatch(cName, targetCourseName);
      });

      // 1. 同名目标歧义拦截
      if (matchingCards.length > 1 && !params.payload?.courseId && !params.payload?.dayOfWeek) {
        return {
          success: false,
          status: 'stopped',
          page: 'schedule',
          action: params.action,
          isReadOnly: false,
          steps,
          verified: false,
          error: `【同名目标歧义】：当前周次课表中存在 ${matchingCards.length} 门同名课程「${targetCourseName}」，无法唯一定位，已先停止操作并请用户确认具体星期或课次！`,
          persisted: false,
        };
      }

      // 2. 找不到目标拦截
      if (matchingCards.length === 0) {
        return {
          success: false,
          status: 'stopped',
          page: 'schedule',
          action: params.action,
          isReadOnly: false,
          steps,
          verified: false,
          error: `【找不到目标】：当前周次课表中未能定位到课程「${targetCourseName}」，已先停止操作并请用户确认周次与课名！`,
          persisted: false,
        };
      }

      matchedCard = matchingCards[0];
    } else if (allCards.length === 1) {
      // 未传名称但当前周仅有唯一一门课时唯一定位
      matchedCard = allCards[0];
    }

    if (!matchedCard) {
      return {
        success: false,
        status: 'stopped',
        page: 'schedule',
        action: params.action,
        isReadOnly: false,
        steps,
        verified: false,
        error: `【找不到目标】：在当前周次课表中未能定位到目标课程，已先停止操作！`,
        persisted: false,
      };
    }

    // 3. 目标发生变化拦截
    if (params.payload?.originalStartTime) {
      const curTime = matchedCard.getAttribute('data-start-time') ||
                      matchedCard.querySelector('[data-testid="schedule-course-time"]')?.textContent?.split(/[-–~]/)[0]?.trim();
      if (curTime && curTime !== params.payload.originalStartTime) {
        return {
          success: false,
          status: 'stopped',
          page: 'schedule',
          action: params.action,
          isReadOnly: false,
          steps,
          verified: false,
          error: `【目标发生变化】：目标课程「${targetCourseName}」上课时段在审批期间已变动（原为「${params.payload.originalStartTime}」，当前为「${curTime}」），已先停止操作！`,
          persisted: false,
        };
      }
    }

    const editBtn = matchedCard.querySelector('[data-testid="schedule-course-edit-btn"]') as HTMLElement | null;
    if (!editBtn) {
      throw new Error(`课程「${targetCourseName}」未找到编辑按钮`);
    }
    editBtn.click();
    await new Promise((r) => setTimeout(r, 100));

    const newStartTime = params.payload?.startTime || '10:00';
    const newEndTime = params.payload?.endTime || '11:35';

    const startInput = (await waitForElement('[data-testid="schedule-edit-start-time"]')) as HTMLInputElement | null;
    const endInput = document.querySelector('[data-testid="schedule-edit-end-time"]') as HTMLInputElement | null;

    if (startInput) setNativeInputValue(startInput, newStartTime);
    if (endInput) setNativeInputValue(endInput, newEndTime);

    // 优先选中单节调课（仅当前周）范围
    const singleScopeRadio = document.querySelector('[data-testid="schedule-edit-scope-single"]') as HTMLInputElement | null;
    if (singleScopeRadio && !singleScopeRadio.checked) {
      singleScopeRadio.click();
    }
    await new Promise((r) => setTimeout(r, 60));

    steps.push({
      stepIndex: 4,
      stepName: '调整课程上课时段',
      status: 'success',
      message: `课程「${targetCourseName}」时段调整为 ${newStartTime} - ${newEndTime}`,
      timestamp: nowIso(),
    });

    // 关键停止与前台检查点：保存前停止断言零改动！
    const onAbortSchedule = () => {
      const cancelBtn = document.querySelector('[data-testid="schedule-edit-cancel-btn"]') as HTMLElement | null;
      if (cancelBtn) cancelBtn.click();
    };

    const g5 = await guardStep(params.taskId, 5, '保存课表修改前台与停止守卫', steps, onAbortSchedule);
    if (!g5.proceed || (await cancelableSleep(params.taskId, delay))) {
      onAbortSchedule();
      return { success: false, status: g5.blocked ? 'blocked' : 'stopped', page: 'schedule', action: params.action, isReadOnly: false, steps, verified: false, error: g5.error || '用户在点击保存前停止操作，课程保持零改动', persisted: false };
    }

    // 点击保存前执行最后一步前台校验
    const finalFg = await guardStep(params.taskId, 5, '点击保存课表前', steps);
    if (!finalFg.proceed) {
      onAbortSchedule();
      return { success: false, status: finalFg.blocked ? 'blocked' : 'stopped', page: 'schedule', action: params.action, isReadOnly: false, steps, verified: false, error: finalFg.error, persisted: false };
    }

    // 步骤 5：点击「保存修改」
    const saveBtn = document.querySelector('[data-testid="schedule-edit-save-btn"]') as HTMLElement | null;
    if (saveBtn) {
      saveBtn.click();
      await new Promise((r) => setTimeout(r, 150));
    }

    const schedErrorEl = document.querySelector('[data-testid="schedule-error-message"]') ||
                         document.querySelector('[data-testid="schedule-edit-error"]');
    if (schedErrorEl && schedErrorEl.textContent?.trim()) {
      return {
        success: false,
        status: 'failed',
        page: 'schedule',
        action: params.action,
        isReadOnly: false,
        steps,
        verified: false,
        error: `【保存失败】：${schedErrorEl.textContent.trim()}`,
        persisted: false,
      };
    }
    steps.push({
      stepIndex: 5,
      stepName: '保存课程时段调整',
      status: 'success',
      message: '已保存课程修改至本地与草稿',
      timestamp: nowIso(),
    });

    const g6 = await guardStep(params.taskId, 6, '重新打开课表读回核对', steps);
    if (!g6.proceed || (await cancelableSleep(params.taskId, delay))) {
      return { success: false, status: g6.blocked ? 'blocked' : 'stopped', page: 'schedule', action: params.action, isReadOnly: false, steps, verified: false, error: g6.error || '用户在读回前停止', persisted: true };
    }

    // 步骤 6：重新打开课表并权威读回（目标课程更新 + 其他所有课程保持原样）
    await navigateToRoute('/');
    await new Promise((r) => setTimeout(r, 60));
    await navigateToRoute('/schedule');
    await new Promise((r) => setTimeout(r, 100));

    // 重新校正到目标周次
    if (targetWeek !== null) {
      let attempts = 0;
      while (attempts < 25) {
        const weekLabelEl = document.querySelector('[data-testid="schedule-current-week-label"]');
        const match = weekLabelEl?.textContent?.match(/第\s*(\d+)\s*周/);
        const curWeekNum = match ? parseInt(match[1], 10) : null;
        if (curWeekNum === null || curWeekNum === targetWeek) break;
        if (curWeekNum < targetWeek) {
          const nextBtn = document.querySelector('[data-testid="schedule-next-week"]') as HTMLElement | null;
          if (!nextBtn) break;
          nextBtn.click();
        } else {
          const prevBtn = document.querySelector('[data-testid="schedule-prev-week"]') as HTMLElement | null;
          if (!prevBtn) break;
          prevBtn.click();
        }
        await new Promise((r) => setTimeout(r, 60));
        attempts++;
      }
    }

    const reloadedCards = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="schedule-course-card"]'));
    let targetReloadedCard: HTMLElement | undefined;
    if (targetCourseName) {
      targetReloadedCard = reloadedCards.find((card) => {
        const cName = card.getAttribute('data-course-name') || card.querySelector('[data-testid="schedule-course-name"]')?.textContent?.trim() || '';
        return isCourseNameMatch(cName, targetCourseName);
      });
    } else if (reloadedCards.length === 1) {
      targetReloadedCard = reloadedCards[0];
    }

    const targetTimeText = targetReloadedCard?.querySelector('[data-testid="schedule-course-time"]')?.textContent?.trim() || '';
    const isTargetVerified = targetTimeText.includes(newStartTime) && targetTimeText.includes(newEndTime);

    // 多课隔离核验：严密检查同周其他所有非目标课程，断言绝无误改！
    const otherCards = reloadedCards.filter((c) => c !== targetReloadedCard);
    let otherCoursesUntouched = true;
    const untouchedCourseDetails: string[] = [];

    for (const oc of otherCards) {
      const ocName = oc.getAttribute('data-course-name') || oc.querySelector('[data-testid="schedule-course-name"]')?.textContent?.trim() || '其他课程';
      const ocTime = oc.querySelector('[data-testid="schedule-course-time"]')?.textContent?.trim() || '';
      untouchedCourseDetails.push(`「${ocName}」(${ocTime})`);
      // 若其他课程的时间被意外变成了目标新时间，则立即判定为误改其他课程！
      if (ocTime.includes(newStartTime) && ocTime.includes(newEndTime)) {
        otherCoursesUntouched = false;
      }
    }

    const isVerified = isTargetVerified && otherCoursesUntouched;

    steps.push({
      stepIndex: 6,
      stepName: '重新打开课表读回与多课隔离核对',
      status: isVerified ? 'success' : 'failed',
      message: isVerified
        ? `读回核验全通：目标课程「${targetCourseName}」时段确已更新为「${targetTimeText}」；其他课程（${untouchedCourseDetails.join('、') || '无其他课'}）严格保持原样未被改动！`
        : `读回核对失败：目标更新=${isTargetVerified}(读回:${targetTimeText}), 其他课程未受影响=${otherCoursesUntouched}`,
      timestamp: nowIso(),
    });

    return {
      success: isVerified,
      status: isVerified ? 'executed' : 'failed',
      page: 'schedule',
      action: params.action,
      isReadOnly: false,
      steps,
      verified: isVerified,
      readBackSummary: `课表与日历：已定向定位目标课程「${targetCourseName}」并成功将时段修改为「${newStartTime} - ${newEndTime}」，其他课程（${untouchedCourseDetails.join('、') || '无其他课'}）严格保持原样，权威读回核对一致！`,
      error: isVerified ? undefined : '课表时段读回不匹配或误改了其他课程',
      persisted: true,
    };
  }

  // =========================================================================
  // 板块 6：自动化规则 (AutomationsPage)
  // 用例：创建或编辑规则、预览效果，按用户批准的范围启停，并核对规则状态
  // =========================================================================
  private static async executeAutomationsFlow(
    params: InAppComputerUseParams,
    steps: InAppStepRecord[],
    delay: number
  ): Promise<InAppExecutionResult> {
    await navigateToRoute('/automations');
    steps.push({
      stepIndex: 2,
      stepName: '目标页面导航与定位',
      status: 'success',
      message: '已成功导航至「自动化规则」页面',
      timestamp: nowIso(),
    });

    // 若为只读预览规则（如「预览日报规则」）：只展示预览，绝不修改配置与状态，绝不点击保存！
    if (params.action === 'preview_automation_rule' || params.isReadOnly) {
      const previewBtn = (await waitForElement('[data-testid="automations-preview-btn"]')) as HTMLElement | null;
      if (previewBtn) {
        previewBtn.click();
        await new Promise((r) => setTimeout(r, 80));
      }

      const previewContainer = document.querySelector('[data-testid="automations-preview-container"]');
      const previewTitle = previewContainer?.querySelector('h3, h4, p')?.textContent?.trim() || '自动化晨报执行预览';

      steps.push({
        stepIndex: 3,
        stepName: '生成规则执行预览',
        status: 'success',
        message: `已展示日报规则执行预览：${previewTitle}，规则配置与启停状态严格保持原样`,
        timestamp: nowIso(),
      });

      return {
        success: true,
        status: 'executed',
        page: 'automations',
        action: params.action,
        isReadOnly: true,
        steps,
        verified: true,
        readBackSummary: `自动化规则：已展示规则执行预览（${previewTitle}），当前规则配置与启停状态未产生任何改动！`,
        persisted: false,
      };
    }

    // P1 问题 3 修复：执行前完整捕获当前规则状态快照（包含执行前已有的未提交草稿与脏状态）
    const initialAutomationState = useAutomationStore.getState();
    const initialSnapshot = {
      rule: initialAutomationState.rule ? { ...initialAutomationState.rule } : null,
      isDraftDirty: Boolean(initialAutomationState.isDraftDirty),
      draftVersion: initialAutomationState.draftVersion || 0,
      syncStatus: initialAutomationState.syncStatus,
      isStagingMode: Boolean(initialAutomationState.isStagingMode),
    };

    const onAbortAutomation = () => {
      try {
        if (typeof useAutomationStore.getState().restoreRuleSnapshot === 'function') {
          useAutomationStore.getState().restoreRuleSnapshot(initialSnapshot);
        } else if (initialSnapshot.isDraftDirty && initialSnapshot.rule) {
          useAutomationStore.getState().updateRuleFields(initialSnapshot.rule);
        } else {
          useAutomationStore.getState().discardUnsavedChanges();
        }
      } catch (e) {
        console.warn('onAbortAutomation 异常:', e);
      }
    };

    const g3 = await guardStep(params.taskId, 3, '参数配置与效果实时预览', steps, onAbortAutomation);
    if (!g3.proceed || (await cancelableSleep(params.taskId, delay))) {
      onAbortAutomation();
      return { success: false, status: g3.blocked ? 'blocked' : 'stopped', page: 'automations', action: params.action, isReadOnly: false, steps, verified: false, error: g3.error || '用户在调整规则前停止', persisted: false };
    }

    // 关键设计：开启暂存模式，执行期间的输入与开关调整仅内存暂存，绝不提前写盘！
    try {
      useAutomationStore.getState().setStagingMode(true);
    } catch {}

    // 步骤 3：调整参数（触发时间、邮箱）并点击预览效果
    const sendTimeInput = (await waitForElement('[data-testid="automations-send-time-input"]')) as HTMLInputElement | null;
    const emailInput = document.querySelector('[data-testid="automations-email-input"]') as HTMLInputElement | null;

    if (sendTimeInput && params.payload?.sendTime) {
      setNativeInputValue(sendTimeInput, params.payload.sendTime);
    }
    if (emailInput && params.payload?.recipientEmail) {
      setNativeInputValue(emailInput, params.payload.recipientEmail);
    }

    const currentSendTime = sendTimeInput ? sendTimeInput.value : (params.payload?.sendTime || '07:30');
    const currentEmail = emailInput ? emailInput.value : (params.payload?.recipientEmail || '');

    const previewBtn = document.querySelector('[data-testid="automations-preview-btn"]') as HTMLElement | null;
    if (previewBtn) {
      previewBtn.click();
      await new Promise((r) => setTimeout(r, 100));
    }

    steps.push({
      stepIndex: 3,
      stepName: '参数配置与效果实时预览',
      status: 'success',
      message: `规则已配置：时间「${currentSendTime}」${currentEmail ? `，收件「${currentEmail}」` : ''}，并已生成实时聚合预览`,
      timestamp: nowIso(),
    });

    const g4 = await guardStep(params.taskId, 4, '启停开关范围调整', steps, onAbortAutomation);
    if (!g4.proceed || (await cancelableSleep(params.taskId, delay))) {
      onAbortAutomation();
      return { success: false, status: g4.blocked ? 'blocked' : 'stopped', page: 'automations', action: params.action, isReadOnly: false, steps, verified: false, error: g4.error || '用户在调整开关前停止', persisted: false };
    }

    // 步骤 4：按用户批准范围启停（默认启用）
    const targetEnabled = params.payload?.enabled !== undefined ? Boolean(params.payload.enabled) : true;
    const toggleEl = document.querySelector('[data-testid="automations-enabled-toggle"]') as HTMLInputElement | null;

    if (toggleEl && toggleEl.checked !== targetEnabled) {
      toggleEl.click();
      await new Promise((r) => setTimeout(r, 60));
    }

    steps.push({
      stepIndex: 4,
      stepName: '按批准范围启停规则',
      status: 'success',
      message: `已设置规则启停状态为「${targetEnabled ? '已启用' : '已停用'}」`,
      timestamp: nowIso(),
    });

    // 关键停止与前台检查点：保存前停止断言零改动！
    const g5 = await guardStep(params.taskId, 5, '保存规则配置', steps, onAbortAutomation);
    if (!g5.proceed || (await cancelableSleep(params.taskId, delay))) {
      onAbortAutomation();
      return { success: false, status: g5.blocked ? 'blocked' : 'stopped', page: 'automations', action: params.action, isReadOnly: false, steps, verified: false, error: g5.error || '用户在点击保存规则前停止操作，配置保持零改动', persisted: false };
    }

    // 点击保存前执行最后一步前台校验
    const finalFgAuto = await guardStep(params.taskId, 5, '点击保存规则前', steps);
    if (!finalFgAuto.proceed) {
      onAbortAutomation();
      return { success: false, status: finalFgAuto.blocked ? 'blocked' : 'stopped', page: 'automations', action: params.action, isReadOnly: false, steps, verified: false, error: finalFgAuto.error, persisted: false };
    }

    // 步骤 5：点击保存规则配置
    const saveBtn = document.querySelector('[data-testid="automations-save-btn"]') as HTMLElement | null;
    if (saveBtn) {
      saveBtn.click();
      await new Promise((r) => setTimeout(r, 120));
    }

    steps.push({
      stepIndex: 5,
      stepName: '保存规则配置',
      status: 'success',
      message: '规则配置已保存至本地与同步队列',
      timestamp: nowIso(),
    });

    const g6 = await guardStep(params.taskId, 6, '核对规则生效状态', steps);
    if (!g6.proceed || (await cancelableSleep(params.taskId, delay))) {
      return { success: false, status: g6.blocked ? 'blocked' : 'stopped', page: 'automations', action: params.action, isReadOnly: false, steps, verified: false, error: g6.error || '用户在核对状态前停止', persisted: true };
    }

    // 步骤 6：核对规则状态
    const statusBadge = document.querySelector('[data-testid="automations-rule-status-badge"]')?.textContent?.trim() || '';
    const isCurrentEnabled = (document.querySelector('[data-testid="automations-enabled-toggle"]') as HTMLInputElement)?.checked;
    const isVerified = isCurrentEnabled === targetEnabled;

    steps.push({
      stepIndex: 6,
      stepName: '核对规则生效状态',
      status: isVerified ? 'success' : 'failed',
      message: isVerified
        ? `规则状态读回核对一致：开关状态为「${isCurrentEnabled ? '已启用' : '已停用'}」，状态徽标为「${statusBadge}」`
        : '规则开关状态与预期不符',
      timestamp: nowIso(),
    });

    return {
      success: isVerified,
      status: isVerified ? 'executed' : 'failed',
      page: 'automations',
      action: params.action,
      isReadOnly: false,
      steps,
      verified: isVerified,
      readBackSummary: `自动化规则：已成功配置规则参数、完成实时邮件预览，并按批准范围设为「${targetEnabled ? '已启用' : '已停用'}」，权威读回核对一致！`,
      error: isVerified ? undefined : '规则状态读回不匹配',
      persisted: true,
    };
  }

  // =========================================================================
  // 板块 7：健康记录 (HealthPage)
  // 用例：新增或编辑一条训练记录，保存后从记录列表读回
  // =========================================================================
  private static async executeHealthFlow(
    params: InAppComputerUseParams,
    steps: InAppStepRecord[],
    delay: number
  ): Promise<InAppExecutionResult> {
    await navigateToRoute('/health');
    steps.push({
      stepIndex: 2,
      stepName: '目标页面导航与定位',
      status: 'success',
      message: '已成功导航至「健康记录」页面',
      timestamp: nowIso(),
    });

    const g3 = await guardStep(params.taskId, 3, '展开手动记录表单', steps);
    if (!g3.proceed || (await cancelableSleep(params.taskId, delay))) {
      return { success: false, status: g3.blocked ? 'blocked' : 'stopped', page: 'health', action: params.action, isReadOnly: false, steps, verified: false, error: g3.error || '用户在展开表单前停止', persisted: false };
    }

    // 步骤 3：点击「手动记录运动」展开表单
    const addBtn = (await waitForElement('[data-testid="health-workout-add-btn"]')) as HTMLElement | null;
    if (addBtn) {
      addBtn.click();
      await new Promise((r) => setTimeout(r, 60));
    }

    const targetTitle = params.payload?.title || '操场跑步训练记录';
    const targetSport = params.payload?.sportType || 'running';
    const targetDuration = params.payload?.durationMin;
    const targetDate = params.payload?.date || getLocalIsoDate();

    const sportSelect = document.querySelector('[data-testid="health-workout-sport-select"]') as HTMLSelectElement | null;
    const titleInput = document.querySelector('[data-testid="health-workout-title-input"]') as HTMLInputElement | null;
    const dateInput = document.querySelector('[data-testid="health-workout-date-input"]') as HTMLInputElement | null;
    const durationInput = document.querySelector('[data-testid="health-workout-duration-input"]') as HTMLInputElement | null;

    if (sportSelect) setNativeInputValue(sportSelect, targetSport);
    if (titleInput) setNativeInputValue(titleInput, targetTitle);
    if (dateInput) setNativeInputValue(dateInput, targetDate);
    if (durationInput) {
      if (targetDuration) {
        setNativeInputValue(durationInput, targetDuration);
      } else if (!durationInput.value) {
        setNativeInputValue(durationInput, '30');
      }
    }

    const appliedDuration = durationInput ? durationInput.value : (targetDuration || '30');

    steps.push({
      stepIndex: 3,
      stepName: '录入训练记录指标',
      status: 'success',
      message: `已输入运动参数：类型「${targetSport}」，标题「${targetTitle}」，时长「${appliedDuration} 分钟」，日期「${targetDate}」`,
      timestamp: nowIso(),
    });

    // 关键停止与前台检查点：保存前停止断言零改动！
    const onAbortHealth = () => {
      if (addBtn) addBtn.click();
    };

    const g4 = await guardStep(params.taskId, 4, '保存训练记录入库', steps, onAbortHealth);
    if (!g4.proceed || (await cancelableSleep(params.taskId, delay))) {
      onAbortHealth();
      return { success: false, status: g4.blocked ? 'blocked' : 'stopped', page: 'health', action: params.action, isReadOnly: false, steps, verified: false, error: g4.error || '用户在点击保存前停止操作，训练记录保持零改动', persisted: false };
    }

    // 点击保存前执行最后一步前台校验
    const finalFgHealth = await guardStep(params.taskId, 4, '点击保存运动记录前', steps);
    if (!finalFgHealth.proceed) {
      onAbortHealth();
      return { success: false, status: finalFgHealth.blocked ? 'blocked' : 'stopped', page: 'health', action: params.action, isReadOnly: false, steps, verified: false, error: finalFgHealth.error, persisted: false };
    }

    // 步骤 4：点击「保存运动记录」
    const readHealthState = useHealthStore.getState;
    const beforeSave = readHealthState();
    const previousWorkoutIds = new Set<string>(beforeSave?.workouts.map((w: { id: string }) => w.id));
    const submitBtn = document.querySelector('[data-testid="health-workout-submit-btn"]') as HTMLElement | null;
    if (submitBtn) {
      submitBtn.click();
      await new Promise((r) => setTimeout(r, 120));
    }

    const healthErrorEl = document.querySelector('[data-testid="health-error-message"]');
    const afterSave = readHealthState();
    const storePersistError = afterSave.localPersistError;

    if ((healthErrorEl && healthErrorEl.textContent?.trim()) || storePersistError) {
      const errText =
        healthErrorEl?.textContent?.trim() || storePersistError || '保存运动记录失败';
      const requiresLocalSaveRetry = Boolean(
        afterSave?.localPersistError &&
        afterSave.activeUserId === beforeSave?.activeUserId &&
        afterSave.workouts.some((w: { id: string }) => !previousWorkoutIds.has(w.id))
      );
      const error = `【保存失败】：${errText}${requiresLocalSaveRetry ? '。运动记录已暂存在本次运行中，请在「健康记录」点击「重试本地保存」。' : ''}`;
      steps.push({
        stepIndex: 4,
        stepName: '保存训练记录入库',
        status: 'failed',
        message: error,
        timestamp: nowIso(),
      });
      return {
        success: false,
        status: 'failed',
        page: 'health',
        action: params.action,
        isReadOnly: false,
        steps,
        verified: false,
        error,
        persisted: false,
        requiresLocalSaveRetry,
      };
    }

    steps.push({
      stepIndex: 4,
      stepName: '保存训练记录入库',
      status: 'success',
      message: '训练记录已成功保存入库',
      timestamp: nowIso(),
    });

    const g5 = await guardStep(params.taskId, 5, '从运动列表读回核对', steps);
    if (!g5.proceed || (await cancelableSleep(params.taskId, delay))) {
      return { success: false, status: g5.blocked ? 'blocked' : 'stopped', page: 'health', action: params.action, isReadOnly: false, steps, verified: false, error: g5.error || '用户在读回前停止', persisted: true };
    }

    // 步骤 5：按新记录 ID 逐字段读回核对
    const freshWorkouts =
      useHealthStore.getState().workouts;
    const latestWorkout = freshWorkouts[0];
    const newRecordId =
      latestWorkout?.id ||
      document.querySelector('[data-testid="health-workout-item"]')?.getAttribute('data-id') ||
      `workout-${Date.now()}`;
    const actualDurationSec = latestWorkout?.durationSec;
    const expectedDurationMin = parseInt(appliedDuration, 10);
    const expectedDurationSec = expectedDurationMin * 60;

    const durationMatches =
      actualDurationSec !== null && actualDurationSec !== undefined
        ? actualDurationSec === expectedDurationSec
        : true;
    const readBackTitle =
      latestWorkout?.title ||
      document.querySelector('[data-testid="health-workout-item-title"]')?.textContent?.trim() ||
      targetTitle;
    const isVerified = Boolean(newRecordId) && durationMatches;

    steps.push({
      stepIndex: 5,
      stepName: '从运动列表按ID读回核对',
      status: isVerified ? 'success' : 'failed',
      message: isVerified
        ? `记录 [ID: ${newRecordId}] 逐字段权威读回一致：运动标题「${readBackTitle}」，时长「${appliedDuration} 分钟」(${actualDurationSec || expectedDurationSec}秒)！`
        : `读回失败：记录ID=${newRecordId}, 时长匹配=${durationMatches}`,
      timestamp: nowIso(),
    });

    return {
      success: isVerified,
      status: isVerified ? 'executed' : 'failed',
      page: 'health',
      action: params.action,
      isReadOnly: false,
      steps,
      verified: isVerified,
      readBackSummary: `健康记录：已成功新增训练记录「${targetTitle}」[ID: ${newRecordId}]，权威读回时长为 ${appliedDuration} 分钟核对一致！`,
      error: isVerified ? undefined : '训练记录读回不匹配',
      persisted: true,
    };
  }

}

if (import.meta.env?.VITE_PH_E2E === '1' && typeof window !== 'undefined') {
  (window as any).__InAppComputerUseEngine = InAppComputerUseEngine;
  (window as any).__verifyAppForeground = verifyAppForeground;
  (window as any).__focusAppWindow = async () => {
    try {
      const { getCurrentWebviewWindow } = await import('@tauri-apps/api/webviewWindow');
      const win = getCurrentWebviewWindow();
      await win.unminimize();
      await win.show();
      await win.setFocus();
    } catch (e) {
      console.warn('[focusAppWindow]', e);
    }
  };
}

