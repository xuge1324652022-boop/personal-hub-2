import { useCallback, useEffect, useRef, useState } from 'react';
import { getSupabase } from '@/features/auth/supabaseClient';
import { startOAuthLoopbackListener, waitOAuthLoopbackCallback,
  cancelOAuthLoopbackListener, openExternalHttpsUrl } from '../mcp/mcpTransport';
import { useHealthStore } from './healthStore';
import { parseStrava } from './stravaAdapter';

async function authorize(clientId: string) {
  const state = crypto.randomUUID();
  const listener = await startOAuthLoopbackListener({
    preferredPorts: [18926, 0], expectedPath: '/oauth/strava', timeoutSeconds: 300,
  });
  try {
    const query = new URLSearchParams({ client_id: clientId, state, response_type: 'code',
      redirect_uri: listener.redirectUri, scope: 'activity:read', approval_prompt: 'force' });
    await openExternalHttpsUrl('https://www.strava.com/oauth/authorize?' + query);
    const result = await waitOAuthLoopbackCallback(listener.listenerId, 300);
    if (result.state !== state || !result.code || result.error) throw new Error('授权未完成，请重试');
    return result.code;
  } finally {
    await cancelOAuthLoopbackListener(listener.listenerId).catch(() => false);
  }
}

type Action = 'status' | 'connect' | 'sync' | 'disconnect';
const initial = { connected: false, ready: false, message: '请先登录 Personal Hub', busy: false };
const lastSync = new Map<string, number>();
export function useWatchSync(userId: string | null) {
  const [view, setView] = useState(initial);
  const generation = useRef(0);
  const lock = useRef<number | null>(null);
  const run = useCallback(async (action: Action) => {
    const current = generation.current;
    if (!userId || lock.current === current) return;
    lock.current = current;
    function update(patch: Partial<typeof initial>) {
      if (generation.current === current) setView(v => ({ ...v, ...patch }));
    }
    async function call(operation: Action, extra = {}) {
      const client = getSupabase();
      if (!client || generation.current !== current) throw new Error('请检查云端登录状态');
      const { data, error } = await client.functions.invoke('watch-strava', {
        body: { action: operation, userId, ...extra },
      });
      if (generation.current !== current) throw new Error('账号已切换');
      if (error || !data) throw new Error('授权服务不可用，请检查网络或服务部署');
      if (data.error) throw new Error(data.error);
      return data;
    }
    update({ busy: true, message: '正在检查连接…' });
    try {
      if (action === 'disconnect') {
        await call(action);
        update({ connected: false, message: '已撤销 Strava 授权并移除云端令牌' });
        return;
      }
      const status = await call('status');
      update({ ready: !!status.clientId, connected: status.connected });
      if (!status.clientId) throw new Error('应用尚未配置 Strava 授权');
      if (action === 'connect') {
        update({ message: '请在浏览器中登录并允许读取运动记录…' });
        const code = await authorize(status.clientId);
        await call('connect', { code });
        update({ connected: true });
      } else if (!status.connected) {
        update({ message: '尚未连接' });
        return;
      }
      if (action === 'status' && Date.now() - (lastSync.get(userId) ?? 0) < 3600000) {
        update({ message: '已连接，最近一小时已同步' });
        return;
      }
      update({ message: '正在同步近 30 天运动…' });
      const records = [];
      for (let page = 1; page <= 10; page++) {
        const { activities } = await call('sync', { page });
        for (const activity of activities) records.push(parseStrava(userId, activity));
        if (activities.length < 200) break;
      }
      if (generation.current !== current) return;
      const count = await useHealthStore.getState().importStrava(userId, records);
      lastSync.set(userId, Date.now());
      update({ message: new Date().toLocaleTimeString() + ' · 新增 ' + count + ' 条运动' });
    } catch (e) {
      update({ message: e instanceof Error && e.message.length < 100 ? e.message : '同步失败，请重试' });
    } finally {
      if (lock.current === current) lock.current = null;
      update({ busy: false });
    }
  }, [userId]);
  useEffect(() => {
    const current = generation.current;
    const start = window.setTimeout(() => { setView(initial); void run('status'); }, 0);
    const timer = window.setInterval(() => void run('status'), 3600000);
    return () => { generation.current = current + 1; window.clearTimeout(start); window.clearInterval(timer); };
  }, [run]);
  return { ...view, run };
}
