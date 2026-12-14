/** 处理 Xbox 账号配置的界面状态和同步操作。 */

import { isTauriEnvironment } from '@/shared/tauriEnvironment';
import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ChevronDown, RefreshCw } from 'lucide-react';
import { resolveGamingProfileId, type BatchImportLibraryResult } from '../gamingRepository';
import { useGamingStore } from '../gamingStore';
import { PlatformIcon } from './PlatformIcon';
import { formatUnixTimestampLocal } from './SteamConnectionPanel';

interface XboxSyncPanelProps {
  userId: string | null;
  lastSyncedAt: number | null;
  onOpenProviderImport: () => void;
  onOpenFileImport: () => void;
}

const BUTTON = 'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50';
const PRIMARY = BUTTON + ' bg-primary text-primary-foreground hover:bg-primary/90';
const SECONDARY = BUTTON + ' border border-border hover:bg-surface-subtle';

export function XboxSyncPanel({ userId, lastSyncedAt, onOpenProviderImport, onOpenFileImport }: XboxSyncPanelProps) {
  const [connected, setConnected] = useState<boolean | null>(null);
  const [showOptions, setShowOptions] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const desktop = isTauriEnvironment('internal-marker');

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    invoke<boolean>('gaming_xbox_connected', { userId }).then(
      (value) => { if (active) setConnected(value); },
      () => { if (active) setError('无法读取 Windows 凭据。'); }
    );
    return () => { active = false; };
  }, [desktop, userId]);

  async function run(action: () => Promise<void>) {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setError(typeof err === 'string' ? err : 'Xbox 操作失败，请稍后重试。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Xbox / Game Pass" className="rounded-xl border border-border bg-card px-4 py-3 text-xs" data-testid="gaming-xbox-sync-panel">
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="inline-flex items-center gap-1.5 text-sm font-semibold">
            <PlatformIcon platform="xbox" />
            Xbox / Game Pass
          </h2>
          {connected !== null && (
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${connected ? 'bg-emerald-500' : 'bg-muted-foreground/50'}`} />
              {connected ? '已连接 OpenXBL' : '未连接'}
            </span>
          )}
          {lastSyncedAt !== null && (
            <span className="tabular-nums text-muted-foreground">最近同步 {formatUnixTimestampLocal(lastSyncedAt)}</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {connected ? (
            <button type="button" data-testid="gaming-xbox-sync-btn" disabled={busy} className={PRIMARY}
              onClick={() => void run(async () => {
                const result = await invoke<BatchImportLibraryResult>('gaming_sync_xbox', { userId });
                const store = useGamingStore.getState();
                if (store.activeProfileId === resolveGamingProfileId(userId)) await store.loadForUser(userId);
                setNotice(`同步完成，新增 ${result.insertedCount} 条，已有 ${result.duplicateCount} 条。`);
              })}>
              <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'motion-safe:animate-spin' : ''}`} />
              {busy ? '处理中…' : '立即同步'}
            </button>
          ) : (
            <button type="button" className={PRIMARY} disabled={busy} onClick={onOpenFileImport}>导入游戏时长</button>
          )}
          <button type="button" data-testid="gaming-xbox-options" className={SECONDARY} aria-expanded={showOptions}
            onClick={() => { setShowOptions(!showOptions); }}>
            导入与设置
            <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 ${showOptions ? 'rotate-180' : ''}`} />
          </button>
        </div>
      </div>
      {showOptions && (
        <div className="mt-3 flex flex-wrap gap-2 border-t border-border pt-3">
          <button type="button" data-testid="gaming-provider-import-btn" className={SECONDARY} disabled={busy} onClick={onOpenProviderImport}>预览 OpenXBL 记录</button>
          <button type="button" data-testid="gaming-platform-import-btn" className={SECONDARY} disabled={busy} onClick={onOpenFileImport}>导入 CSV / JSON</button>
          {connected && (
            <>
              <button type="button" className={`${SECONDARY} text-destructive`} disabled={busy}
                onClick={() => void run(async () => {
                  await invoke('gaming_disconnect_xbox', { userId });
                  setConnected(false);
                })}>
                断开连接
              </button>
            </>
          )}
        </div>
      )}
      {notice && <p role="status" className="mt-2 text-emerald-700 dark:text-emerald-400">{notice}</p>}
      {error && <p role="alert" className="mt-2 text-red-700 dark:text-red-400">{error}</p>}
    </section>
  );
}
