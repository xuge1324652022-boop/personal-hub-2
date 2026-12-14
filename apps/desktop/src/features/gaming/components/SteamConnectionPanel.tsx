/** 配置 Steam 账号并触发游戏库与游玩数据同步。 */

import { getLocalIsoDate } from '@/shared/dateTime';
import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Link2,
  RefreshCw,
  ShieldCheck,
  Unlink,
  X,
} from 'lucide-react';
import { OfficialPortal } from './OfficialPortal';
import type { SteamConnectionStatus, SteamWebAccess } from '../gamingRepository';
import type { SteamNotice } from '../gamingStore';

const STEAM_NOTICE_FADE_MS = 200;

interface SteamConnectionPanelProps {
  connection: SteamConnectionStatus;
  focusSync?: boolean;
  isSyncing: boolean;
  isUpdatingAuth: boolean;
  steamError: string | null;
  steamNotice: SteamNotice | null;
  onConnect: (web?: SteamWebAccess) => Promise<{ ok: boolean; error?: string }>;
  onSync: () => Promise<{ ok: boolean; error?: string }>;
  onDisconnect: () => Promise<{ ok: boolean; error?: string }>;
  onClearFeedback: () => void;
  onDismissNotice: (notice: SteamNotice) => void;
}

export function formatUnixTimestampLocal(unixSeconds: number | null): string {
  if (!unixSeconds || unixSeconds <= 0) return '尚未同步';
  const d = new Date(unixSeconds * 1000);
  if (Number.isNaN(d.getTime())) return '尚未同步';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${getLocalIsoDate(d)} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export const SteamConnectionPanel: React.FC<SteamConnectionPanelProps> = ({
  connection,
  focusSync,
  isSyncing,
  isUpdatingAuth,
  steamError,
  steamNotice,
  onConnect,
  onSync,
  onDisconnect,
  onClearFeedback,
  onDismissNotice,
}) => {
  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [fadingNotice, setFadingNotice] = useState<SteamNotice | null>(null);

  const panelRef = useRef<HTMLElement>(null);
  const [webMode, setWebMode] = useState(false);
  const keyInput = useRef<HTMLInputElement>(null);
  const connectRef = useRef<HTMLButtonElement>(null);
  const syncRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!focusSync || connectModalOpen || isUpdatingAuth || isSyncing) return;
    panelRef.current?.scrollIntoView?.({ block: 'nearest' });
    const button = connection.connected ? syncRef.current : connectRef.current;
    if (!button?.disabled) button?.focus({ preventScroll: true });
  }, [focusSync, connection.connected, isSyncing, connectModalOpen, isUpdatingAuth]);

  useEffect(() => {
    if (steamNotice?.fadeAt === undefined) return;

    const remainingMs = steamNotice.fadeAt - Date.now();
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const fadeMs = reduceMotion ? 0 : STEAM_NOTICE_FADE_MS;
    if (remainingMs + fadeMs <= 0) {
      onDismissNotice(steamNotice);
      return;
    }

    const fadeTimer = fadeMs > 0
      ? window.setTimeout(() => setFadingNotice(steamNotice), Math.max(0, remainingMs))
      : undefined;
    const dismissTimer = window.setTimeout(() => onDismissNotice(steamNotice), remainingMs + fadeMs);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(dismissTimer);
    };
  }, [steamNotice, onDismissNotice]);

  const openConnectModal = () => {
    onClearFeedback();
    setLocalError(null);
    setWebMode(connection.hasApiKey);
    setConnectModalOpen(true);
  };

  const handleSubmitConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);

    const apiKey = keyInput.current?.value.trim() ?? '';
    if (webMode && !/^[a-f0-9]{32}$/i.test(apiKey)) {
      setLocalError('请粘贴 Steam 官网显示的 32 位十六进制密钥。');
      return;
    }
    const steamId = (e.currentTarget.querySelector<HTMLInputElement>('[name=steamId]')?.value ?? '').trim();
    if (keyInput.current) keyInput.current.value = '';
    const res = await onConnect(webMode ? { apiKey, steamId: steamId || undefined } : undefined);
    if (res.ok) {
      setLocalError(null);
      setConnectModalOpen(false);
    } else if (res.error) {
      setLocalError(res.error);
    }
  };

  const effectiveError =
    steamError || (connection.lastSyncStatus === 'failed' ? connection.lastErrorMessage : null);

  return (
    <section
      ref={panelRef}
      data-testid="steam-connection-panel"
      className="rounded-xl border border-border bg-card overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-foreground">
              {connection.hasApiKey ? 'Steam Web API 同步' : 'Steam 客户端同步'}
            </span>
            <span
              data-testid="steam-connection-badge"
              className={`text-[10px] px-2 py-0.5 rounded-full border font-medium ${
                isSyncing
                  ? 'bg-primary/10 text-primary border-primary/20'
                  : connection.connected
                  ? 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20 dark:text-emerald-400'
                  : 'bg-surface-subtle text-muted-foreground border-border'
              }`}
            >
              {isSyncing ? '同步中…' : connection.connected ? '已连接' : '未连接'}
            </span>
            {connection.steamId && (
              <span className="text-[11px] font-mono text-muted-foreground">
                SteamID: {connection.steamId}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
            <span data-testid="steam-last-synced-at" className="tabular-nums">
              最近成功同步：{formatUnixTimestampLocal(connection.lastSyncedAt)}
            </span>
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
              <span>{connection.hasApiKey ? '密钥保存在 Windows 凭据管理器' : '仅从本机读取时长'}</span>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            ref={connectRef}
            data-testid="steam-connect-btn"
            onClick={openConnectModal}
            disabled={isSyncing || isUpdatingAuth}
            className={`h-8 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition disabled:opacity-50 disabled:cursor-not-allowed ${
              connection.connected
                ? 'text-muted-foreground hover:bg-surface-subtle hover:text-foreground'
                : 'bg-primary text-primary-foreground hover:bg-primary/90'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>{connection.connected ? '重新连接 Steam' : '连接 Steam'}</span>
          </button>

          <button
            type="button"
            ref={syncRef}
            data-testid="steam-sync-btn"
            onClick={() => void onSync()}
            disabled={!connection.connected || isSyncing || isUpdatingAuth}
            className="h-8 px-3 rounded-lg bg-primary text-primary-foreground text-xs font-medium inline-flex items-center gap-1.5 hover:bg-primary/90 transition disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>{isSyncing ? '同步中…' : '立即同步'}</span>
          </button>

          {connection.connected && (
            <button
              type="button"
              data-testid="steam-disconnect-btn"
              onClick={() => void onDisconnect()}
              disabled={isSyncing || isUpdatingAuth}
              className="h-8 px-2 rounded-lg text-muted-foreground hover:text-destructive hover:bg-surface-subtle text-xs font-medium inline-flex items-center gap-1.5 transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Unlink className="w-3.5 h-3.5" />
              <span>断开连接</span>
            </button>
          )}
        </div>
      </div>

      {/* 同步成功提示 */}
      {steamNotice && (
        <div
          role="status"
          data-testid="steam-notice-banner"
          className={`px-4 py-2.5 border-t border-emerald-200 bg-emerald-50/70 dark:border-emerald-500/20 dark:bg-emerald-500/10 flex items-center justify-between gap-2 text-xs text-emerald-700 dark:text-emerald-400 motion-safe:transition-opacity motion-safe:duration-200 ${fadingNotice === steamNotice ? 'opacity-0' : ''}`}
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>{steamNotice.message}</span>
          </div>
          <button
            type="button"
            onClick={() => onDismissNotice(steamNotice)}
            className="p-1 rounded hover:bg-emerald-500/10 transition"
            aria-label="关闭 Steam 提示"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 同步失败可操作提示（保留上次成功数据） */}
      {effectiveError && (
        <div
          role="alert"
          data-testid="steam-error-banner"
          className="px-4 py-2.5 border-t border-red-200 bg-red-50/70 dark:border-red-500/20 dark:bg-red-500/10 flex items-start justify-between gap-2 text-xs text-red-700 dark:text-red-400"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{effectiveError}</span>
          </div>
          {steamError && (
            <button
              type="button"
              onClick={onClearFeedback}
              className="p-1 rounded hover:bg-red-500/10 transition shrink-0"
              aria-label="关闭 Steam 错误提示"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* 连接 Steam 配置弹窗 */}
      {connectModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="steam-connect-modal-title"
          data-testid="steam-connect-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-border bg-card shadow-lg overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-border bg-surface-subtle">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-primary" />
                <h3
                  id="steam-connect-modal-title"
                  className="text-sm font-semibold text-foreground"
                >
                  连接 Steam
                </h3>
              </div>
              <button
                type="button"
                disabled={isUpdatingAuth}
                onClick={() => setConnectModalOpen(false)}
                className="p-1 rounded-md text-muted-foreground hover:text-foreground transition disabled:opacity-50"
                aria-label="关闭 Steam 连接弹窗"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitConnect} className="p-5 space-y-4">
              {localError && (
                <div
                  role="alert"
                  data-testid="steam-connect-modal-error"
                  className="p-3 rounded-lg border border-red-200 bg-red-50 dark:border-red-500/20 dark:bg-red-500/10 flex items-start gap-2 text-xs text-red-700 dark:text-red-400"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{localError}</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-1 rounded-lg bg-surface-subtle p-1 text-xs">
                {[false, true].map(web => (
                  <button key={String(web)} type="button" disabled={isUpdatingAuth} aria-pressed={webMode === web}
                    data-testid={web ? 'steam-mode-web' : 'steam-mode-local'}
                    className="rounded-md py-2 text-muted-foreground aria-pressed:bg-card aria-pressed:text-primary aria-pressed:shadow-sm"
                    onClick={() => { setWebMode(web); setLocalError(null); }}>
                    {web ? '官方 Web API' : '本机客户端'}
                  </button>
                ))}
              </div>
              {webMode ? (
                <div className="space-y-3 text-xs">
                  <OfficialPortal platform="steam" />
                  <label className="block">Steam Web API Key
                    <input ref={keyInput} type="password" autoComplete="off" disabled={isUpdatingAuth}
                      data-testid="steam-input-apikey" placeholder="粘贴官网显示的 32 位密钥" spellCheck={false}
                      className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2" />
                  </label>
                  <label className="block">SteamID64（可选）
                    <input name="steamId" inputMode="numeric" autoComplete="off" disabled={isUpdatingAuth}
                      defaultValue={connection.steamId ?? ''} placeholder="留空自动识别本机已登录账号"
                      className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2" />
                  </label>
                  <p className="text-muted-foreground">密钥仅保存在本机 Windows 凭据管理器。可读取范围取决于游戏详情和时长隐私设置。</p>
                </div>
              ) : (
              <div className="p-3 rounded-lg border border-border bg-surface-subtle/60 text-[11px] text-muted-foreground space-y-1 leading-relaxed">
                <p className="font-medium text-foreground">使用这台电脑上的 Steam 账号</p>
                <p>已登录时直接连接当前账号。未登录时将打开官方 Steam 客户端，请在两分钟内完成登录。</p>
                <p>自动同步本机记录的累计时长。未缓存的游戏可能缺失，部分游戏仅显示编号。无需公开个人资料。</p>
              </div>

              )}
              {!webMode && connection.hasApiKey && <p className="text-xs text-muted-foreground">切换到本机同步将移除本机保存的 Steam 密钥。</p>}
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  disabled={isUpdatingAuth}
                  onClick={() => setConnectModalOpen(false)}
                  className="px-3.5 py-1.5 rounded-lg border border-border bg-card text-foreground text-xs font-medium hover:bg-surface-subtle transition disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  type="submit"
                  data-testid="steam-connect-submit-btn"
                  disabled={isUpdatingAuth}
                  className="px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {webMode ? (isUpdatingAuth ? '正在验证…' : '验证并同步') : (isUpdatingAuth ? '等待 Steam 登录…' : '登录并同步')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
};
