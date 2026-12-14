/** 持久化用户偏好并将主题回写到应用外观。 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { getSafeStorage } from '@/shared/safeStorage';

export type ThemeMode = 'light' | 'dark';

export function applyThemeToDocument(theme: ThemeMode): void {
  if (typeof document === 'undefined' || !document.documentElement) {
    return;
  }
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  root.setAttribute('data-theme', theme);
}

interface SettingsState {
  // 主题模式 (默认浅色)
  theme: ThemeMode;

  // 模型选择
  deepseekModel: string;

  // 窗口行为配置 (严格遵守规格书 3.1：默认关闭即退出，不残留后台)
  autoStart: boolean;
  minimizeToTray: boolean;

  // 自动化邮件非敏感配置 (M3)
  digestRecipientEmail: string;
  digestTime: string;
  digestEnabled: boolean;

  // 更新方法
  setTheme: (theme: ThemeMode) => void;
  setDeepseekModel: (model: string) => void;
  setAutoStart: (enabled: boolean) => void;
  setMinimizeToTray: (enabled: boolean) => void;
  setAutomationConfig: (config: {
    digestRecipientEmail?: string;
    digestTime?: string;
    digestEnabled?: boolean;
  }) => void;
}

// 清理旧版本 localStorage 中的明文密钥字段
export function scrubLegacyPlaintextKeys() {
  const storage = typeof window !== 'undefined' && window.localStorage
    ? window.localStorage
    : typeof globalThis !== 'undefined'
    ? (globalThis as any).localStorage
    : null;

  if (!storage) return;

  try {
    const raw = storage.getItem('personal-hub:settings-v1');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.state) {
        let changed = false;
        if ('deepseekApiKey' in parsed.state) {
          delete parsed.state.deepseekApiKey;
          changed = true;
        }
        if ('resendApiKey' in parsed.state) {
          delete parsed.state.resendApiKey;
          changed = true;
        }
        if (changed) {
          storage.setItem('personal-hub:settings-v1', JSON.stringify(parsed));
        }
      }
    }
  } catch {
    // 忽略解析异常
  }
}

// 立即执行清理
scrubLegacyPlaintextKeys();

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      theme: 'light',
      deepseekModel: 'deepseek-flash',

      // 规格书 3.1 明确规定：默认关闭即退出，避免后台残留令人困惑
      autoStart: false,
      minimizeToTray: false,

      digestRecipientEmail: '',
      digestTime: '07:00',
      digestEnabled: true,

      setTheme: (theme) => {
        const normalized: ThemeMode = theme === 'dark' ? 'dark' : 'light';
        applyThemeToDocument(normalized);
        set({ theme: normalized });
      },
      setDeepseekModel: (model) => set({ deepseekModel: model }),
      setAutoStart: (enabled) => set({ autoStart: enabled }),
      setMinimizeToTray: (enabled) => set({ minimizeToTray: enabled }),
      setAutomationConfig: (config) => set((state) => ({ ...state, ...config })),
    }),
    {
      name: 'personal-hub:settings-v2', // 切换为 v2，彻底杜绝明文密钥残留
      storage: createJSONStorage(getSafeStorage),
      // 保证只有非敏感通用设置被持久化
      partialize: (state) => ({
        theme: state.theme,
        deepseekModel: state.deepseekModel,
        autoStart: state.autoStart,
        minimizeToTray: state.minimizeToTray,
        digestRecipientEmail: state.digestRecipientEmail,
        digestTime: state.digestTime,
        digestEnabled: state.digestEnabled,
      }),
      onRehydrateStorage: () => (state) => {
        scrubLegacyPlaintextKeys();
        if (state) {
          applyThemeToDocument(state.theme === 'dark' ? 'dark' : 'light');
          if (['deepseek-chat', 'deepseek-reasoner'].includes(state.deepseekModel)) {
            state.setDeepseekModel('deepseek-flash');
          }
        }
      },
    }
  )
);
