import { createClient } from '@supabase/supabase-js';
import { defaultCloud, getSupabase } from './supabaseClient';
import { desktopSupabaseFetch } from './supabaseDesktopFetch';
import { useAuthStore } from './authStore';
import * as native from '../mcp/mcpTransport';

export const GOOGLE_RETURN = 'http://127.0.0.1:18927/oauth/google';
type Cloud = NonNullable<ReturnType<typeof defaultCloud>>;
export async function probeGoogle(cloud: Cloud, signal: AbortSignal, request = desktopSupabaseFetch(cloud.url) ?? fetch) {
  const response = await request(cloud.url + '/auth/v1/settings', {
    headers:{apikey:cloud.anonKey}, signal, cache:'no-store',
  });
  if (!response.ok) throw new Error('云服务连接失败');
  const settings = await response.json();
  if (typeof settings.external?.google !== 'boolean') throw new Error('未能读取登录方式');
  return settings.external.google as boolean;
}

type Transport = Pick<typeof native,'startOAuthLoopbackListener'|'cancelOAuthLoopbackListener'|'waitOAuthLoopbackCallback'|'openExternalHttpsUrl'>;

// Keep the PKCE verifier and Google provider tokens out of the persistent app session.
export async function googleGrant(cloud: Cloud, signal: AbortSignal, bridge: Transport = native,
  request = desktopSupabaseFetch(cloud.url) ?? fetch) {
  signal.throwIfAborted();
  const isolated = createClient(cloud.url,cloud.anonKey,{
    auth:{ flowType:'pkce', persistSession:false, autoRefreshToken:false, detectSessionInUrl:false,
      storageKey:'hub-google-' + crypto.randomUUID() },
    global:{fetch:(input,init) => request(input,{...init, signal})},
  });
  const listener = await bridge.startOAuthLoopbackListener({
    preferredPorts:[18927], expectedPath:'/oauth/google', timeoutSeconds:180,
  });
  const cancel = () => { void bridge.cancelOAuthLoopbackListener(listener.listenerId).catch(()=>false); };
  signal.addEventListener('abort',cancel,{once:true});
  try {
    signal.throwIfAborted();
    if (listener.redirectUri !== GOOGLE_RETURN) throw new Error('回调端口被占用');
    const {data,error} = await isolated.auth.signInWithOAuth({
      provider:'google',
      options:{redirectTo:GOOGLE_RETURN,skipBrowserRedirect:true,queryParams:{prompt:'select_account'}},
    });
    if (error || !data.url) throw new Error('授权初始化失败');
    const url = new URL(data.url);
    if (url.origin !== new URL(cloud.url).origin || url.protocol !== 'https:' ||
        url.searchParams.get('code_challenge_method')?.toLowerCase() !== 's256' ||
        !url.searchParams.get('code_challenge')) throw new Error('授权地址不安全');
    signal.throwIfAborted();
    if (!await bridge.openExternalHttpsUrl(data.url)) throw new Error('无法打开浏览器');
    signal.throwIfAborted();
    const callback = await bridge.waitOAuthLoopbackCallback(listener.listenerId,180);
    signal.throwIfAborted();
    if (callback.error || !callback.code) throw new Error('授权未完成');
    const result = await isolated.auth.exchangeCodeForSession(callback.code);
    signal.throwIfAborted();
    const session = result.data.session;
    if (result.error || !session || session.user.app_metadata.provider !== 'google' &&
        !session.user.identities?.some(i=>i.provider==='google')) throw new Error('授权验证失败');
    return {access_token:session.access_token, refresh_token:session.refresh_token};
  } finally {
    signal.removeEventListener('abort',cancel);
    cancel();
  }
}

export async function loginGoogle(signal:AbortSignal) {
  const main = getSupabase();
  const cloud = defaultCloud();
  const canLogin = () => {
    const state = useAuthStore.getState();
    return !signal.aborted && !state.user && !state.isPasswordRecoveryMode && state.status !== 'loading';
  };
  if (!main || !cloud || !canLogin()) throw new Error('登录状态已变化');
  const tokens = await googleGrant(cloud,signal);
  if (!canLogin() || main !== getSupabase()) throw new Error('登录状态已变化');
  const result = await main.auth.setSession(tokens);
  if (result.error || !result.data.session) throw new Error('登录失败');
  // The existing SIGNED_IN subscription switches stores and synchronizes the account.
}
