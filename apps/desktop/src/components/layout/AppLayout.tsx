/** 承载工作区骨架，在账号变化时调度已启用模块的生命周期。 */

import { isTauriEnvironment } from '@/shared/tauriEnvironment';
import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { TopNavbar } from './TopNavbar';
import { useAuthStore } from '@/features/auth/authStore';
import {
  applyThemeToDocument,
  useSettingsStore,
} from '@/features/settings/settingsStore';
import { setupDeepLinkListener } from '@/features/auth/deepLinkService';
import { GlobalPasswordRecoveryModal } from '@/features/auth/GlobalPasswordRecoveryModal';
import { GlobalComputerUseBanner } from '@/components/common/GlobalComputerUseBanner';
import { CommandPalette } from './CommandPalette';
import { KeyboardShortcuts } from './KeyboardShortcuts';
import {
  findModuleByPath,
  ModuleBackgroundHosts,
  runModulesAccountChange,
  runModulesDispose,
  runModulesInitForUser,
  useModuleRegistryStore,
} from '@/modules';

export const AppLayout: React.FC = () => {
  const theme = useSettingsStore((s) => s.theme);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const darkMode = theme === 'dark';
  const navigate = useNavigate();
  const recoveryNavigate = useRef(navigate);
  useLayoutEffect(() => {
    recoveryNavigate.current = navigate;
  }, [navigate]);
  const location = useLocation();
  const currentModule = findModuleByPath(location.pathname);
  const isFullBleed = Boolean(currentModule?.fullBleed);
  const recoveryEmail = useAuthStore((s) => s.recoveryEmail);
  const recoveryError = useAuthStore((s) => s.recoveryError);

  useLayoutEffect(() => {
    const appearance = darkMode ? 'dark' : 'light';
    applyThemeToDocument(appearance);
    if (isTauriEnvironment('internal-marker')) {
      void invoke('set_main_window_appearance', { theme: appearance }).catch((error) => {
        console.warn('无法同步桌面窗口主题', error);
      });
    }
  }, [darkMode]);

  // 全局深层链接监听器（覆盖所有页面，无论停留在哪个路由均可可靠捕获并展示重置流程）
  useEffect(() => {
    const unlisten = setupDeepLinkListener((params) => {
      if (params.isValid) {
        useAuthStore.getState().enterPasswordRecovery(params).then((res) => {
          if (res.success) {
            recoveryNavigate.current('/settings?tab=security&recovery=1');
          }
        });
      } else if (!params.ignoreAutomaticCallback) {
        useAuthStore.getState().reportRecoveryFailure(params);
      }
    });

    return () => {
      unlisten();
    };
  }, []);

  // 模块化生命周期调度：由 ModuleRegistry 按启用状态统一驱动各功能板块初始化、账号切换与释放
  useEffect(() => {
    let disposed = false;
    let initialized = false;
    useAuthStore.getState().initialize().then(() => {
      if (disposed) return;
      initialized = true;
      const currentUser = useAuthStore.getState().user;
      const disabledIds = useModuleRegistryStore.getState().disabledModuleIds;
      runModulesInitForUser(currentUser?.id || null, disabledIds);
    });

    const unsubscribe = useAuthStore.subscribe((state, prevState) => {
      const nextId = state.user?.id || null;
      const prevId = prevState.user?.id || null;
      if (initialized && nextId !== prevId) {
        const disabledIds = useModuleRegistryStore.getState().disabledModuleIds;
        runModulesAccountChange(nextId, prevId, disabledIds);
      }
    });

    const handleBeforeUnload = () => {
      runModulesDispose();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      disposed = true;
      window.removeEventListener('beforeunload', handleBeforeUnload);
      unsubscribe();
      runModulesDispose();
    };
  }, []);

  return (
    <div className="fixed inset-0 flex overflow-clip bg-background text-foreground">
      {/* 按启用状态动态挂载各功能模块的后台驻留宿主 */}
      <ModuleBackgroundHosts />

      <GlobalPasswordRecoveryModal
        key={
          recoveryEmail
            ? `recovery-${recoveryEmail}`
            : recoveryError
            ? `recovery-err-${recoveryError}`
            : 'recovery-none'
        }
      />

      {/* macOS Sequoia 半透明磨砂侧边栏 */}
      <Sidebar />

      {/* Spotlight 风格全局命令面板（Ctrl / ⌘ + K） */}
      <CommandPalette />
      <KeyboardShortcuts />

      {/* 主工作区 */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <TopNavbar
          darkMode={darkMode}
          onToggleTheme={() => setTheme(darkMode ? 'light' : 'dark')}
        />
        <GlobalComputerUseBanner />
        <main
          key={location.pathname}
          data-workspace-route={location.pathname}
          className={`min-h-0 min-w-0 flex-1 bg-background ${
            isFullBleed
              ? 'overflow-hidden p-0'
              : 'workspace-content overflow-x-hidden overflow-y-auto overscroll-y-contain'
          }`}
        >
          <Outlet />
        </main>
      </div>
    </div>
  );
};
