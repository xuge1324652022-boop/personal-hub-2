/** 个人主页负责本机 Agent 用量刷新，切号后立即重置。 */
import { useEffect } from 'react';
import { useAgentWorkbenchStore } from './agentWorkbenchStore';
import { useAuthStore } from '../auth/authStore';

export function useAgentUsageSync() {
  const profile = useAuthStore(s => s.user?.id || (s.status === 'idle' || s.status === 'loading' ? null : 'user:current'));
  useEffect(() => {
    if (!profile) return;
    const store = useAgentWorkbenchStore.getState();
    store.syncAuthProfile(profile);
    void store.loadAgents();
    const sync = () => void store.syncUsage();
    sync();
    const timer = window.setInterval(sync, 15_000);
    window.addEventListener('focus', sync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', sync);
      store.syncAuthProfile('user:current');
    };
  }, [profile]);
}
