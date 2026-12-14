import { useShallow } from 'zustand/react/shallow';
/** 展示游戏资料的云端同步状态及备份操作。 */

import React, { useState } from 'react';
import {
  Cloud,
  RefreshCw,
  ShieldCheck,
  X,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import { useGamingStore } from '../gamingStore';
import { formatUnixTimestampLocal } from './SteamConnectionPanel';

interface CloudSyncModalProps {
  open: boolean;
  onClose: () => void;
  userId: string | null;
  userEmail?: string | null;
}

export const CloudSyncModal: React.FC<CloudSyncModalProps> = ({
  open,
  onClose,
  userId,
  userEmail,
}) => {
  const {
    isCloudSyncEnabled,
    isSyncingCloud,
    cloudSyncError,
    cloudSyncNotice,
    lastCloudSyncedAt,
    setCloudSyncEnabled,
    syncCloud,
    clearCloudSyncFeedback,
  } = useGamingStore(useShallow(state => ({
    isCloudSyncEnabled: state.isCloudSyncEnabled,
    isSyncingCloud: state.isSyncingCloud,
    cloudSyncError: state.cloudSyncError,
    cloudSyncNotice: state.cloudSyncNotice,
    lastCloudSyncedAt: state.lastCloudSyncedAt,
    setCloudSyncEnabled: state.setCloudSyncEnabled,
    syncCloud: state.syncCloud,
    clearCloudSyncFeedback: state.clearCloudSyncFeedback,
  })));

  const [isToggling, setIsToggling] = useState(false);

  if (!open) return null;

  const handleToggle = async () => {
    if (!userId) return;
    setIsToggling(true);
    clearCloudSyncFeedback();
    try {
      await setCloudSyncEnabled(userId, !isCloudSyncEnabled);
    } finally {
      setIsToggling(false);
    }
  };

  const handleSyncNow = async () => {
    if (!userId || isSyncingCloud) return;
    clearCloudSyncFeedback();
    await syncCloud(userId);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in"
      data-testid="gaming-cloud-sync-modal"
    >
      <div className="relative w-full max-w-lg rounded-2xl border border-border bg-card p-6 shadow-2xl space-y-5">
        {/* 顶部标题与关闭按钮 */}
        <div className="flex items-center justify-between border-b border-border/70 pb-4">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-primary/10 text-primary">
              <Cloud className="w-5 h-5" strokeWidth={2} />
            </div>
            <div>
              <h3 className="text-base font-semibold text-foreground">
                游戏生涯跨设备云同步
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5">
                {userId
                  ? `当前绑定云端账号：${userEmail ?? userId}`
                  : '未登录账号 · 云同步仅支持已登录账号'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-surface-subtle text-muted-foreground hover:text-foreground transition"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 反馈提示 */}
        {cloudSyncNotice && (
          <div
            role="status"
            data-testid="gaming-cloud-sync-notice"
            className="p-3 rounded-lg border border-emerald-200 bg-emerald-50 dark:border-emerald-500/20 dark:bg-emerald-500/10 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className="flex-1">{cloudSyncNotice}</span>
          </div>
        )}

        {cloudSyncError && (
          <div
            role="alert"
            data-testid="gaming-cloud-sync-error"
            className="p-3 rounded-lg border border-rose-200 bg-rose-50 dark:border-rose-500/20 dark:bg-rose-500/10 flex items-center gap-2 text-xs text-rose-700 dark:text-rose-400"
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="flex-1">{cloudSyncError}</span>
          </div>
        )}

        {/* 开关设置卡片 */}
        <div className="rounded-xl border border-border bg-surface-subtle/50 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-sm font-medium text-foreground block">
                跨设备游戏库云同步
              </span>
              <span
                data-testid="gaming-cloud-sync-status"
                className="text-xs text-muted-foreground mt-0.5 block"
              >
                {isCloudSyncEnabled
                  ? `已开启 · 最近同步：${
                      lastCloudSyncedAt
                        ? formatUnixTimestampLocal(lastCloudSyncedAt)
                        : '尚未同步'
                    }`
                  : '默认关闭 · 数据仅保存在本机 SQLite 数据库，离线可用'}
              </span>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={isCloudSyncEnabled}
              disabled={!userId || isToggling}
              data-testid="gaming-cloud-sync-toggle"
              onClick={handleToggle}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden disabled:opacity-50 disabled:cursor-not-allowed ${
                isCloudSyncEnabled ? 'bg-primary' : 'bg-muted'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                  isCloudSyncEnabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {!userId && (
            <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
              当前为访客模式（未登录）。登录 Personal Hub 账号后即可启用多端同步。
            </p>
          )}
        </div>

        {/* 立即同步操作卡片 */}
        {isCloudSyncEnabled && (
          <div className="rounded-xl border border-border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <span className="text-xs font-medium text-foreground block">
                手动触发双向同步
              </span>
              <span className="text-[11px] text-muted-foreground">
                从云端拉取更新并合并本地最新条目与时长快照（重复同步不增加条目或累加时长）
              </span>
            </div>
            <button
              type="button"
              data-testid="gaming-cloud-sync-now-btn"
              onClick={handleSyncNow}
              disabled={!userId || isSyncingCloud}
              className="h-8 flex items-center justify-center gap-1.5 px-3.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isSyncingCloud ? 'animate-spin' : ''}`}
                strokeWidth={2}
              />
              <span>{isSyncingCloud ? '正在同步…' : '立即同步到云端'}</span>
            </button>
          </div>
        )}

        {/* 凭据安全红线合规提示 */}
        <div className="rounded-xl border border-border/80 bg-surface-subtle/30 p-3.5 flex items-start gap-2.5">
          <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          <div className="text-[11px] text-muted-foreground leading-relaxed space-y-1">
            <p className="font-medium text-foreground">平台授权凭据安全边界</p>
            <p>
              Steam Web API 密钥和旧版 Xbox 连接凭据
              <strong>仅保存在本机 Windows 凭据管理器中，绝对不上云、不写入云端数据库</strong>。
            </p>
            <p>
              云端仅同步公开的游戏条目、外部 ID、分类、封面 URL 与累计时长快照，严格遵循行级安全权限隔离（RLS）。
            </p>
          </div>
        </div>

        {/* 底部按钮 */}
        <div className="flex justify-end pt-2">
          <button
            type="button"
            data-testid="gaming-cloud-sync-close-btn"
            onClick={onClose}
            className="h-8 px-4 rounded-lg border border-border bg-card text-foreground text-xs font-medium hover:bg-surface-subtle transition"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
};
