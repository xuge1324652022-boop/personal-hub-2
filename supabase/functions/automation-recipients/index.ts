/** 为定时收件人 Edge Function 装配 Supabase、投递通道和 HTTP 处理器。 */

import { createClient } from '@supabase/supabase-js';
import { ResendMailAdapter } from '../_shared/resendMailAdapter.ts';
import { getSmtp163Sender } from '../_shared/smtp163MailAdapter.ts';
import { createAutomationRecipientsHandler } from './handler.ts';

declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): void;
};

const url = Deno.env.get('SUPABASE_URL') ?? '';
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const resendApiKey = Deno.env.get('RESEND_API_KEY')?.trim();
const from = Deno.env.get('RESEND_FROM_EMAIL')?.trim() ?? '';
const client = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const mailer = resendApiKey && from && !/@resend\.dev(?:>|$)/i.test(from)
  ? new ResendMailAdapter({ apiKey: resendApiKey, fromDefault: from, dryRun: false })
  : undefined;

const smtp = getSmtp163Sender((name) => Deno.env.get(name));
const secret = Deno.env.get('AUTOMATION_RECIPIENT_HMAC_SECRET')?.trim();
if (!secret || secret.length < 32 || secret === serviceKey) throw new Error('请配置独立的 AUTOMATION_RECIPIENT_HMAC_SECRET');
Deno.serve(createAutomationRecipientsHandler({ client, mailer, from, secret, smtp }));
