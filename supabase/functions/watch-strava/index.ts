import { createClient } from '@supabase/supabase-js';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const reply = (data: unknown) => Response.json(data, { headers });
const env = (name: string) => Deno.env.get(name) ?? '';
const base = 'https://www.strava.com';
const encode = (bytes: Uint8Array) => btoa(Array.from(bytes, n => String.fromCharCode(n)).join(''));
const decode = (str:string) => Uint8Array.from(atob(str), c=>c.charCodeAt(0));
async function tokenCodec(user: string) {
  const raw = decode(env('STRAVA_TOKEN_KEY'));
  if (raw.length !== 32) throw new Error('invalid token key');
  const key = await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
  const aad = (field:string) => new TextEncoder().encode(user + ':' + field);
  return {
    async seal(value:string, field:string) {
      if (!value) throw new Error('invalid token');
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const bytes = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(field)},key,new TextEncoder().encode(value));
      return 'gcm1:' + encode(iv) + ':' + encode(new Uint8Array(bytes));
    },
    async open(value:string, field:string) {
      if (!value.startsWith('gcm1:')) return value;
      const [,iv,data] = value.split(':');
      const bytes = await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(iv),additionalData:aad(field)},key,decode(data));
      return new TextDecoder().decode(bytes);
    },
  };
}

async function request(path: string, options: RequestInit) {
  const response = await fetch(base + path, { ...options, redirect:'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

export async function handleWatch(req: Request) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  if (req.method !== 'POST') return reply({ error: '请求无效' });
  let release: (() => Promise<void>) | undefined;
  try {
    const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const jwt = req.headers.get('Authorization')?.replace(/^Bearer /i, '');
    if (!jwt) return reply({ error: '请登录 Personal Hub' });
    const { data: { user } } = await db.auth.getUser(jwt);
    const { action, userId, code, page } = await req.json();
    if (!user || user.id !== userId) return reply({ error: '请重新登录 Personal Hub' });
    const table = () => db.from('watch_strava_tokens');
    const { data, error } = await table().select('*').eq('user_id', user.id).maybeSingle();
    if (error) throw error;
    const client_id = env('STRAVA_CLIENT_ID');
    const client_secret = env('STRAVA_CLIENT_SECRET');
    if (action === 'status') return reply({ connected: !!data, clientId: client_secret ? client_id : '' });
    if (action === 'disconnect' && !data) return reply({ connected:false });
    if (!client_id || !client_secret) return reply({ error: '应用尚未配置 Strava 授权' });
    const connect = action === 'connect' && typeof code === 'string' && !!code;
    const disconnect = action === 'disconnect';
    if (!connect && (!data || (!disconnect && (action !== 'sync' || !Number.isInteger(page) || page < 1 || page > 10))))
      return reply({ error: '请重新授权 Strava' });
    const codec = await tokenCodec(user.id);
    const refresh = !connect && data.expires_at < Date.now()/1000 + 120;
    const migrate = data && !data.access_token.startsWith('gcm1:');
    const revision = crypto.randomUUID();
    if (data && (disconnect || refresh || migrate || connect)) {
      // Compare and swap a non-secret revision before contacting the provider.
      const lease = await table().update({revision, lease_until:Math.floor(Date.now()/1000)+60})
        .eq('user_id',user.id).eq('revision',data.revision).lte('lease_until',Math.floor(Date.now()/1000))
        .select('user_id').maybeSingle().throwOnError();
      if (!lease.data) return reply({error:'授权正在更新，请稍后重试'});
      release = async () => {
        // Release only our own lease. A newer request may already own the row.
        await table().update({lease_until:0,revision:crypto.randomUUID()})
          .eq('user_id',user.id).eq('revision',revision).throwOnError();
      };
    }
    if (disconnect) {
      // Strava only exposes /oauth/deauthorize and it needs a live access token.
      let accessToken = await codec.open(data.access_token,'access');
      if (refresh) {
        const next = await request('/oauth/token', {
          method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({client_id,client_secret,grant_type:'refresh_token',
            refresh_token:await codec.open(data.refresh_token,'refresh')}),
        });
        accessToken = next.access_token;
      }
      const result = await fetch(base+'/oauth/deauthorize',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
        headers:{Authorization:'Bearer '+accessToken},
      });
      // 401 means the grant is already gone on Strava's side; local cleanup may continue.
      if (!result.ok && result.status !== 401) throw new Error(String(result.status));
      await table().delete().eq('user_id',user.id).eq('revision',revision).throwOnError();
      release = undefined;
      return reply({connected:false,revoked:true});
    }
    let token = connect ? '' : await codec.open(data.access_token,'access');
    if (connect || refresh || migrate) {
      let next = {access_token:token,refresh_token:connect?'':await codec.open(data.refresh_token,'refresh'),expires_at:data?.expires_at};
      if (connect || refresh) {
        const grant = connect ? { grant_type:'authorization_code',code } :
          {grant_type:'refresh_token',refresh_token:next.refresh_token};
        next = await request('/oauth/token', {
          method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({client_id,client_secret,...grant}),
        });
      }
      const row = {access_token:await codec.seal(next.access_token,'access'),
        refresh_token:await codec.seal(next.refresh_token,'refresh'),expires_at:next.expires_at,
        revision:crypto.randomUUID(),lease_until:0};
      if (!data) await table().insert({user_id:user.id,...row}).throwOnError();
      else await table().update(row).eq('user_id',user.id).eq('revision',revision).select('user_id').single().throwOnError();
      release = undefined;
      token=next.access_token;
    }
    if (connect) return reply({ connected: true });
    const after = Math.floor(Date.now()/1000) - 30*86400;
    const activities = await request('/api/v3/athlete/activities?per_page=200&page='+page+'&after='+after, {
      headers: { Authorization: 'Bearer '+token },
    });
    const fields = ['id','name','sport_type','start_date','start_date_local','moving_time','elapsed_time','distance','total_elevation_gain','average_heartrate','max_heartrate'];
    return reply({ activities: activities.map((a: Record<string,unknown>) =>
      Object.fromEntries(fields.map(k => [k,a[k]]))) });
  } catch (error) {
    const status = error instanceof Error ? error.message : '';
    return reply({ error: status === '429' ? 'Strava 请求频繁，请稍后重试' :
      ['400','401','403'].includes(status) ? '请重新授权并允许读取运动记录' : 'Strava 服务暂不可用，请稍后重试' });
  } finally {
    if (release) {
      try { await release(); }
      catch { console.warn('Strava lease release failed; expiration remains active'); }
    }
  }
}

if (import.meta.main) Deno.serve(handleWatch);
