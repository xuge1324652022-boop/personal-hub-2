/** 展示应用的网络相关状态及诊断操作。 */

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Network } from 'lucide-react';
import { AppleBentoCard, AppleIconBadge } from '@/design-system';
import { isTauriEnvironment } from '@/shared/tauriEnvironment';

export function SettingsNetworkCard() {
  const [route, setRoute] = useState<'system_proxy' | 'direct' | 'unavailable' | null>(null);

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let current = true;
    const refresh = () => {
      void invoke<{ supabase_auth_uses_proxy: boolean }>('probe_native_network').then((probe) => {
        if (current) setRoute(probe.supabase_auth_uses_proxy ? 'system_proxy' : 'direct');
      }).catch(() => { if (current) setRoute('unavailable'); });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      current = false;
      window.removeEventListener('focus', refresh);
    };
  }, []);

  if (!isTauriEnvironment()) return null;

  return (
    <AppleBentoCard padding="md" className="space-y-3 min-w-0" testId="settings-network-card">
      <div className="flex items-center gap-3 pb-3 border-b border-border/70">
        <AppleIconBadge icon={Network} gradient="linear-gradient(180deg, #48AAC5 0%, #167994 100%)" size="md" />
        <h3 id="settings-network" tabIndex={-1} className="text-sm font-semibold text-foreground">网络</h3>
      </div>
      <dl className="divide-y divide-border/60 text-xs">
        <div className="flex items-center justify-between gap-3 pb-2">
          <dt className="font-medium text-foreground">普通服务与云端数据</dt>
          <dd className="text-muted-foreground">直连</dd>
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-2 pt-2">
          <dt className="font-medium text-foreground">Supabase 登录与邮箱验证</dt>
          <dd className="text-muted-foreground" aria-live="polite">
            {route === 'system_proxy' ? '使用系统或环境代理' : route === 'direct' ? '直连 · 未检测到代理' : route === 'unavailable' ? '无法检测代理' : '正在检测代理…'}
          </dd>
        </div>
      </dl>
    </AppleBentoCard>
  );
}
