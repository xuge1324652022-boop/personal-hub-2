/** 调用云端收件人接口，处理定时收件人的验证和移除。 */

import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js';
import { getSupabase } from '../auth/supabaseClient';

type RecipientAction =
  | { action: 'list' }
  | { action: 'request' | 'disable'; email: string }
  | { action: 'confirm'; email: string; code: string };

export async function manageScheduledRecipient(accessToken: string, body: RecipientAction) {
  const client = getSupabase();
  if (!client) throw new Error('云端服务暂未连接。');

  const { data, error } = await client.functions.invoke<{ recipients?: string[]; ok?: boolean }>(
    'automation-recipients',
    { body, headers: { Authorization: 'Bearer ' + accessToken }, timeout: 15_000 },
  );
  if (!error && data && (body.action === 'list' ? Array.isArray(data.recipients) : data.ok === true)) {
    return data;
  }

  if (error instanceof FunctionsHttpError) {
    const response: Response = error.context;
    if (response.status === 404) throw new Error('云端尚未启用多邮箱收件服务。');
    const details = await response.json().catch(() => null);
    if (typeof details?.error === 'string') throw new Error(details.error);
  }
  if (error instanceof FunctionsFetchError && error.context?.name === 'AbortError') {
    throw new Error(body.action === 'request'
      ? '发送请求超时。如果已收到邮件，可以直接输入验证码。'
      : '连接超时，请稍后重试。');
  }
  throw new Error('无法连接多邮箱收件服务，请稍后再试。');
}
