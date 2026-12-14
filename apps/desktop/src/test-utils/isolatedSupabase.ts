/** 加载云端测试项目配置，并防止把测试写入指向正式项目。 */

import { loadRootEnv } from './loadRootEnv';

export function loadIsolatedSupabase(env = process.env) {
  if (env === process.env) loadRootEnv({ stripQuotes: true });

  const url = env.ISOLATED_TEST_SUPABASE_URL?.trim();
  const anonKey = env.ISOLATED_TEST_SUPABASE_ANON_KEY?.trim();
  const serviceRoleKey = env.ISOLATED_TEST_SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !anonKey) {
    throw new Error('请配置独立的 ISOLATED_TEST_SUPABASE_URL 和 ISOLATED_TEST_SUPABASE_ANON_KEY。');
  }

  const appUrls = [env.VITE_SUPABASE_URL, env.SUPABASE_URL]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  if (appUrls.length === 0) {
    throw new Error('请提供应用 Supabase 地址，以核验验收环境是否独立。');
  }

  const testUrl = new URL(url);
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(testUrl.hostname);
  const matchesAppUrl = appUrls.some((value) => {
    const appUrl = new URL(value);
    return appUrl.origin === testUrl.origin || (!isLoopback && appUrl.hostname === testUrl.hostname);
  });
  const matchesAppKey = [env.VITE_SUPABASE_ANON_KEY, env.SUPABASE_ANON_KEY]
    .some((key) => key?.trim() === anonKey);
  if (matchesAppUrl || matchesAppKey) {
    throw new Error('写入型回归必须使用与应用不同的 Supabase 项目。');
  }
  return { url, anonKey, serviceRoleKey };
}
