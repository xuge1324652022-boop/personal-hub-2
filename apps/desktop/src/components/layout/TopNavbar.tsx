import { useShallow } from 'zustand/react/shallow';
/** 根据当前页面显示顶栏标题及返回、账号状态、主题操作。 */

import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Command, Moon, Search, Sun } from 'lucide-react';
import { useAuthStore } from '@/features/auth/authStore';
import { useWorkspaceSyncStatus } from './useWorkspaceSyncStatus';
import { AppleIconBadge } from '@/design-system';
import { findModuleByPath } from '@/modules';
import { OPEN_COMMAND_EVENT } from './CommandPalette';

interface TopNavbarProps {
  darkMode: boolean;
  onToggleTheme: () => void;
}

export const TopNavbar: React.FC<TopNavbarProps> = ({ darkMode, onToggleTheme }) => {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const currentModule = findModuleByPath(pathname);
  const { user } = useAuthStore(useShallow(({ user }) => ({ user })));
  const { isSyncing, lastSyncError } = useWorkspaceSyncStatus();

  const syncLabel = isSyncing ? '同步中' : lastSyncError ? '同步异常' : user ? '已同步' : '本地';

  const openCommand = () => {
    window.dispatchEvent(new Event(OPEN_COMMAND_EVENT));
  };

  return (
    <header
      data-testid="app-topbar"
      className="apple-vibrancy-toolbar workspace-topbar shrink-0 flex items-center gap-3 select-none z-10"
    >
        <div className="workspace-breadcrumb flex items-center gap-2 min-w-0" aria-label="当前位置">
          {currentModule && (
            <AppleIconBadge
              icon={currentModule.icon}
              gradient={currentModule.accentGradient}
              size="sm"
              className="w-5 h-5"
            />
          )}
          <span className="text-[12px] text-muted-foreground hidden sm:inline">
            {currentModule?.group ?? '工作台'}
          </span>
          <span className="text-muted-foreground/50 hidden sm:inline" aria-hidden="true">
            /
          </span>
          <strong className="text-[13px] font-semibold tracking-tight text-foreground truncate">
            {currentModule?.name ?? '总览'}
          </strong>
        </div>

      <button
        type="button"
        className="apple-pressable workspace-topbar-search flex items-center gap-2 w-[min(380px,38vw)] h-8 px-3 rounded-[10px] bg-foreground/[0.05] hover:bg-foreground/[0.08] border border-transparent hover:border-border/60 text-[12.5px] text-muted-foreground hover:text-foreground transition ml-2"
        onClick={openCommand}
        aria-label="打开命令面板"
        title="搜索页面或执行操作（Ctrl / ⌘ + K）"
      >
        <Search size={13.5} strokeWidth={1.9} aria-hidden="true" />
        <span className="truncate">搜索功能、跳转模块或执行动作…</span>
        <kbd className="ml-auto inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-[5px] bg-card/80 border border-border/60 text-[10px] font-medium text-muted-foreground">
          <Command size={10} aria-hidden="true" />K
        </kbd>
      </button>

      <div className="flex items-center gap-1.5 ml-auto">
        <button
          type="button"
          onClick={() => navigate('/settings')}
          className="apple-pressable hidden sm:inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full bg-foreground/[0.045] hover:bg-foreground/[0.08] text-[11.5px] font-medium text-muted-foreground hover:text-foreground transition"
          title={lastSyncError || "账号与同步状态"}
          aria-label={`账号与同步状态：${syncLabel}`}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              lastSyncError
                ? 'bg-red-500'
                : isSyncing
                ? 'bg-primary animate-pulse'
                : user
                ? 'bg-emerald-500'
                : 'bg-amber-500'
            }`}
            aria-hidden="true"
          />
          {syncLabel}
        </button>

        <button
          type="button"
          data-testid="theme-toggle-btn"
          onClick={onToggleTheme}
          aria-label={darkMode ? '切换到浅色模式' : '切换到深色模式'}
          title={darkMode ? '切换到浅色模式' : '切换到深色模式'}
          className="apple-pressable w-8 h-8 rounded-[9px] flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] transition"
        >
          {darkMode ? (
            <Sun className="w-4 h-4" strokeWidth={1.85} />
          ) : (
            <Moon className="w-4 h-4" strokeWidth={1.85} />
          )}
        </button>

        <button
          type="button"
          onClick={() => navigate('/settings')}
          aria-label="个人账号与设置"
          title="账号与系统设置"
          className="apple-pressable ml-0.5 w-7 h-7 rounded-full bg-card border border-border/80 shadow-sm hover:border-primary/40 flex items-center justify-center text-foreground text-[10.5px] font-semibold transition"
        >
          {user?.email ? user.email.slice(0, 2).toUpperCase() : 'PH'}
        </button>
      </div>
    </header>
  );
};
