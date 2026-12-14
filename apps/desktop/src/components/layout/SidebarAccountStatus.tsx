import { useShallow } from 'zustand/react/shallow';
/** 展示账号与同步状态，提供登录、退出及工作区同步重试入口。 */

import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronRight, Cloud, CloudOff, RefreshCw } from 'lucide-react';
import { useAuthStore } from '@/features/auth/authStore';
import { useTaskStore } from '@/features/tasks/taskStore';
import { retryWorkspaceSync, useWorkspaceSyncStatus } from './useWorkspaceSyncStatus';
import { APPLE_MOTION, gsap, shouldSkipMotion } from '@/design-system';

/**
 * 侧边栏底部「账号与云端同步状态」独立功能块
 * 与主导航列表解耦，避免 Sidebar 主文件直接承担同步业务状态。
 */
export const SidebarAccountStatus: React.FC = () => {
  const navigate = useNavigate();
  const tasks = useTaskStore((state) => state.tasks);
  const syncedCount = useTaskStore((state) => state.syncedTasks.length);
  const { isSyncing, lastSyncError } = useWorkspaceSyncStatus();
  const { user, isConfigured } = useAuthStore(useShallow(({ user, isConfigured }) => ({ user, isConfigured })));

  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!accountMenuOpen) return;
    if (popoverRef.current && !shouldSkipMotion()) {
      gsap.fromTo(
        popoverRef.current,
        { opacity: 0, y: 8, scale: 0.96 },
        { opacity: 1, y: 0, scale: 1, duration: 0.22, ease: APPLE_MOTION.easeOut }
      );
    }
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [accountMenuOpen]);

  const accountName = user?.email ? user.email.split('@')[0] : '个人自用';
  const accountInitials = user?.email ? user.email.slice(0, 2).toUpperCase() : 'PH';

  const getSyncStatusText = () => {
    if (isSyncing) return '同步中…';
    if (!isConfigured) return '本地单机';
    if (!user) return '本地离线 · 未登录';
    if (lastSyncError) return '同步异常';
    return '云端已同步';
  };

  return (
    <div className="p-2.5 border-t border-border/60 relative" ref={menuRef}>
      {accountMenuOpen && (
        <div
          ref={popoverRef}
          className="apple-vibrancy-popover workspace-account-menu absolute left-2.5 bottom-full mb-2 p-3.5 rounded-[16px] z-50 text-xs space-y-2.5 text-foreground"
        >
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 font-semibold">
              {user ? (
                <Cloud className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" strokeWidth={1.85} />
              ) : (
                <CloudOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" strokeWidth={1.85} />
              )}
              <span>{user ? '云端权威同步已启用' : '当前为本地持久化模式'}</span>
            </div>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              {user
                ? lastSyncError
                  ? `最近同步异常：${lastSyncError}`
                  : isSyncing ? '正在同步待办与课表…' : `${user.email} · 已同步 ${syncedCount} 项任务`
                : isConfigured
                ? `未登录 Supabase，已在本机保存 ${tasks.length} 项任务`
                : `单机安全存储中，已保存 ${tasks.length} 项任务`}
            </p>
          </div>
          <div className="flex items-center gap-1.5 pt-1.5 border-t border-border/60">
            {user && (
              <button
                type="button"
                onClick={() => void retryWorkspaceSync(user.id)}
                disabled={isSyncing}
                className="apple-pressable flex-1 h-7 px-2 rounded-[8px] border border-border bg-surface-subtle hover:bg-accent text-[11px] font-medium flex items-center justify-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed transition"
              >
                <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} strokeWidth={1.75} />
                <span>{isSyncing ? '同步中' : '立即同步'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setAccountMenuOpen(false);
                navigate('/settings');
              }}
              className="apple-pressable flex-1 h-7 px-2 rounded-[8px] border border-border hover:bg-surface-subtle text-[11px] font-medium flex items-center justify-center gap-1 transition"
            >
              <span>账号设置</span>
              <ChevronRight className="w-3 h-3" strokeWidth={1.75} />
            </button>
          </div>
        </div>
      )}

      <button
        type="button"
        data-testid="sidebar-account-sync-btn"
        onClick={() => setAccountMenuOpen((prev) => !prev)}
        aria-expanded={accountMenuOpen}
        aria-label="查看账号与同步状态"
        className="apple-pressable w-full flex items-center gap-2.5 px-2 py-1.5 rounded-[11px] hover:bg-foreground/[0.055] transition text-left"
        title="查看账号与同步状态"
      >
        <div className="relative w-7 h-7 rounded-full bg-card border border-border/80 shadow-sm flex items-center justify-center text-foreground text-[11px] font-semibold shrink-0">
          <span>{accountInitials}</span>
          <span
            className={`absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 ring-sidebar ${
              user
                ? isSyncing
                  ? 'bg-primary animate-pulse'
                  : lastSyncError
                  ? 'bg-red-500'
                  : 'bg-emerald-500'
                : 'bg-amber-500'
            }`}
          />
        </div>
        <div className="workspace-nav-label flex-1 min-w-0">
          <p className="text-[12.5px] font-medium text-foreground truncate leading-tight">
            {accountName}
          </p>
          <p className="text-[11px] text-muted-foreground truncate leading-tight mt-0.5">
            {getSyncStatusText()}
          </p>
        </div>
      </button>
    </div>
  );
};
