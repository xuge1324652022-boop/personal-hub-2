/** 处理定时收件人的验证、查询和移除，检查请求者及收件人状态。 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { MailPort } from '../_shared/types.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

const emailPattern = /^(?!\.)(?!.*\.\.)[A-Za-z0-9_'+.\-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;

function reply(status: number, body: object): Response {
  return Response.json(body, { status, headers: cors });
}

interface HandlerOptions {
  client: SupabaseClient;
  mailer?: MailPort;
  from: string;
  secret: string;
  smtp?: { ownerId: string; from: string; mailer: MailPort } | null;
}

export function createAutomationRecipientsHandler({ client, mailer, from, secret, smtp }: HandlerOptions) {
  const encoder = new TextEncoder();

  /** 将验证码绑定到账号和邮箱，数据库只保存带服务端密钥的摘要。 */
  async function codeHash(userId: string, email: string, code: string): Promise<string> {
    const key = await crypto.subtle.importKey(
      'raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
    );
    const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(JSON.stringify([userId, email, code])));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'POST') return reply(405, { error: '不支持此请求方式。' });

    const authorization = request.headers.get('Authorization');
    const token = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];
    if (!token) return reply(401, { error: '请登录后管理定时收件邮箱。' });

    try {
      const { data: { user }, error: authError } = await client.auth.getUser(token);
      if (authError || !user) return reply(401, { error: '登录已失效，请重新登录。' });
      const primary = user.email?.trim().toLowerCase();
      if (!primary || !user.email_confirmed_at) {
        return reply(403, { error: '请先验证登录账号的主邮箱。' });
      }

      const body = await request.json().catch(() => null);
      const action = body?.action;

      if (action === 'list') {
        const { data, error } = await client.from('automation_recipients')
          .select('email').eq('user_id', user.id).eq('enabled', true).order('email');
        if (error) throw error;
        return reply(200, { recipients: (data ?? []).map((row) => row.email).filter((email) => email !== primary) });
      }

      if (action !== 'request' && action !== 'confirm' && action !== 'disable') {
        return reply(400, { error: '无法识别此操作。' });
      }
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (email.length > 254 || !emailPattern.test(email)) {
        return reply(400, { error: '请输入有效的邮箱地址。' });
      }
      if (email === primary) return reply(400, { error: '主邮箱已接收定时晨报。' });

      if (action === 'disable') {
        const { error } = await client.from('automation_recipients')
          .update({ enabled: false }).eq('user_id', user.id).eq('email', email);
        if (error) throw error;
        return reply(200, { ok: true });
      }

      // 让数据库在同一事务里核对次数、有效期和摘要，并启用收件人。
      if (action === 'confirm') {
        const code = typeof body.code === 'string' ? body.code.trim() : '';
        if (!/^\d{6}$/.test(code)) return reply(400, { error: '请输入六位验证码。' });
        const { data, error } = await client.rpc('confirm_automation_recipient_verification', {
          p_user_id: user.id,
          p_email: email,
          p_code_hash: await codeHash(user.id, email, code),
        });
        if (error) throw error;
        if (data !== true) return reply(400, { error: '验证码无效、已过期或尝试次数已用完。' });
        return reply(200, { ok: true });
      }

      // 仅 SMTP 配置归属账号可使用其自定义发件通道，其他请求使用默认通道。
      const sender = smtp && smtp.ownerId === user.id ? smtp : { mailer, from };
      if (!sender.mailer) return reply(503, { error: '晨报验证邮件通道暂未配置。' });
      const { data: existing, error: existingError } = await client.from('automation_recipients')
        .select('email').eq('user_id', user.id).eq('email', email).eq('enabled', true).maybeSingle();
      if (existingError) throw existingError;
      if (existing) return reply(409, { error: '该邮箱已接收定时晨报。' });

      const randomNumber = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
      const code = randomNumber.toString().padStart(6, '0');
      // 先在数据库登记挑战并检查发送频率，再请求邮件服务。
      const { data: allowed, error: challengeError } = await client.rpc('begin_automation_recipient_verification', {
        p_user_id: user.id,
        p_email: email,
        p_code_hash: await codeHash(user.id, email, code),
      });
      if (challengeError) throw challengeError;
      if (allowed !== true) {
        return reply(429, { error: '验证码发送过于频繁，请稍后再试。' });
      }

      const message = '您的 Personal Hub 晨报收件邮箱验证码为 ' + code + '，10 分钟内有效。若非本人操作，请忽略此邮件。';
      const result = await sender.mailer.send({
        idempotencyKey: 'phub-recipient-' + crypto.randomUUID(),
        from: sender.from,
        to: email,
        subject: 'Personal Hub 晨报收件邮箱验证',
        bodyText: message,
        bodyHtml: '<p>' + message + '</p>',
      });
      if (!result.success) return reply(502, { error: '验证邮件发送失败，请稍后再试。' });
      return reply(200, { ok: true });
    } catch {
      return reply(503, { error: '定时收件服务暂不可用，请稍后再试。' });
    }
  };
}
