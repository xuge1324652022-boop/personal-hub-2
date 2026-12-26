/** 个人主页负责本机 Agent 用量刷新，切号后立即重置。 */
import { useEffect } from 'react';
import { useAgentWorkbenchStore } from './agentWorkbenchStore';
import { useAuthStore } from '../auth/authStore';

const AUTO_SYNC_INTERVAL_MS = 60_000;
const FOCUS_SYNC_COOLDOWN_MS = 30_000;

export function useAgentUsageSync() {
  const profile = useAuthStore(s => s.user?.id || (s.status === 'idle' || s.status === 'loading' ? null : 'user:current'));
  useEffect(() => {
    if (!profile) return;
    const store = useAgentWorkbenchStore.getState();
    store.syncAuthProfile(profile);
    void store.loadAgents();
    let lastAutoSyncAt = 0;
    const sync = (force = false) => {
      if (!force && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      const now = Date.now();
      if (!force && now - lastAutoSyncAt < FOCUS_SYNC_COOLDOWN_MS) {
        return;
      }
      lastAutoSyncAt = now;
      void store.syncUsage(false);
    };
    sync(true);
    const timer = window.setInterval(() => sync(false), AUTO_SYNC_INTERVAL_MS);
    const onFocus = () => sync(false);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      store.syncAuthProfile('user:current');
    };
  }, [profile]);
}
