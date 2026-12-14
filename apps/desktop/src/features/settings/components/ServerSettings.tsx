import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Server } from 'lucide-react';
import { customCloud } from '../../auth/cloudProfile';
import { isTauriEnvironment } from '@/shared/tauriEnvironment';

export function ServerSettings({locked}:{locked:boolean}) {
  const [address,setAddress] = useState('');
  const [key,setKey] = useState('');
  const [busy,setBusy] = useState(false);
  const [verified,setVerified] = useState('');
  const [message,setMessage] = useState('');
  const [saved,setSaved] = useState(false);
  const [reset,setReset] = useState(false);
  if (!isTauriEnvironment()) return null;
  const current = customCloud?.url || 'Personal Hub 默认云服务';
  function clear() { setVerified(''); setMessage(''); setReset(false); }
  async function run(action:'check'|'save'|'default') {
    if (busy || locked || saved) return;
    setBusy(true);
    setMessage('正在验证认证服务和待办接口…');
    const profile = { url:address.trim(), anonKey:key.trim() };
    try {
      if (action === 'check') {
        const info = await invoke<{url:string;google:boolean}>('check_cloud_server',{profile});
        setVerified(info.url);
        setMessage('检测通过 · Google 登录' + (info.google ? '已开启':'未开启'));
      } else {
        await invoke('select_cloud_server',{profile:action === 'default' ? null : profile});
        setSaved(true);
        setKey('');
        setMessage('已保存。请完全退出并重新打开 Personal Hub，切换到' +
          (action === 'default' ? '默认云服务' : verified) + '。');
      }
    } catch (e) {
      setVerified('');
      setMessage(typeof e === 'string' ? e : '操作失败，请核对服务配置。');
    } finally { setBusy(false); }
  }
  const field='w-full rounded-lg bg-background border border-border px-3 py-2 text-xs';
  const button='px-3 py-1.5 rounded-full border border-border bg-card font-medium disabled:opacity-50 hover:bg-accent';
  return <details data-testid="server-settings" className="rounded-xl border border-border bg-surface-subtle p-3 text-xs">
    <summary className="cursor-pointer break-all font-medium"><Server className="inline mr-2" size={14}/>云服务器 · {current}</summary>
    <p className="mt-3 leading-relaxed text-muted-foreground">腾讯云 CVM、阿里云 ECS 或其他主机需先部署兼容的 Supabase 服务。只连接可信域名，登录信息将交给所选服务。切换后使用独立缓存和账号，不自动迁移原有数据。</p>
    <fieldset disabled={busy || locked || saved} className="mt-3 space-y-3 min-w-0">
      <label className="block space-y-1"><span>自定义服务器地址</span>
        <input type="url" autoComplete="off" className={field} placeholder="https://hub.example.com" value={address}
          onChange={e=>{clear();setAddress(e.target.value);}} /></label>
      <details><summary className="cursor-pointer">高级设置 · 自动配置不可用时填写公开密钥</summary>
        <input type="password" aria-label="Supabase 公开密钥" autoComplete="new-password" className={field+' mt-2'}
          placeholder="仅限 publishable 或 anon 公钥" value={key} onChange={e=>{clear();setKey(e.target.value);}}/>
        <p className="mt-1 text-muted-foreground">禁止填写数据库密码、管理密钥或云厂商 AccessKey。</p>
      </details>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={!address.trim()} onClick={()=>{clear();void run('check');}}>检测连接</button>
        {verified && <button type="button" className={button+' break-all'} onClick={()=>void run('save')}>确认切换到 {verified}</button>}
        {customCloud && <button type="button" className={button} onClick={()=>{if(reset) void run('default');else {clear();setReset(true);}}}>
          {reset ? '确认恢复默认服务器':'恢复默认服务器'}</button>}
      </div>
    </fieldset>
    <p role="status" className="mt-2 break-all text-muted-foreground">{message}</p>
  </details>;
}
