/**
 * M3 第二单元：云端每日晨报调度器 Edge Function / Worker 生产入口 (自包含与健壮加固版)
 * 文件：supabase/functions/dispatch-automation-digest/index.ts
 *
 * 核心安全与设计契约：
 * 1. 独立密钥鉴权：请求头严格校验 x-cron-secret，常量时间比对防时序攻击，拒绝非法公网探测；
 * 2. 纯 POST 请求契约：严禁 GET / HEAD 窥探状态；
 * 3. 环境变量提取：兼容 Deno.env 与 process.env，支持 SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, RESEND_API_KEY, CRON_SECRET；
 * 4. 组装生产端口：自包含 _shared 模块驱动，100% 独立于桌面端 monorepo，保障 Supabase CLI 顺利打包部署；
 * 5. 超时熔断保护：内置 25 秒请求全局超时保护，杜绝数据库或服务商挂起导致的 Edge Function 无限卡死；
 * 6. 执行统计与错误传递：数据库或数据处理故障坚决返回 HTTP 500 并传递错误明细，杜绝假成功。
 */

import { createClient } from '@supabase/supabase-js';
import { AutomationDispatcher } from '../_shared/automationDispatcher.ts';
import { SupabaseDatabasePort } from '../_shared/supabaseDatabasePort.ts';
import { ResendMailAdapter } from '../_shared/resendMailAdapter.ts';
import { getSmtp163Sender } from '../_shared/smtp163MailAdapter.ts';
import { Clock, DatabasePort, MailPort } from '../_shared/types.ts';

declare const Deno: any;

export interface DispatchCronHandlerOptions {
  db?: DatabasePort;
  mailer?: MailPort;
  clock?: Clock;
  timeoutMs?: number;
}

// 常量时间字符串比对 (防时序攻击)
function timingSafeEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  let mismatch = a.length === b.length ? 0 : 1;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const charA = i < a.length ? a.charCodeAt(i) : 0;
    const charB = i < b.length ? b.charCodeAt(i) : 0;
    mismatch |= charA ^ charB;
  }
  return mismatch === 0;
}

function getEnvVar(key: string): string {
  if (typeof Deno !== 'undefined' && Deno?.env?.get) {
    return Deno.env.get(key) || '';
  }
  if (typeof process !== 'undefined' && process.env) {
    return process.env[key] || '';
  }
  return '';
}

export async function handleDispatchCronRequest(
  req: Request,
  injectedOptions?: DispatchCronHandlerOptions
): Promise<Response> {
  const startTime = Date.now();

  // 1. 仅允许 POST 方法
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method Not Allowed: POST only' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // 2. 独立 Cron 密钥强校验 (防公网未授权探测与时序攻击)
  const envSecret = getEnvVar('CRON_SECRET');
  const providedSecret = req.headers.get('x-cron-secret') || '';

  if (!envSecret || !providedSecret || !timingSafeEqual(envSecret, providedSecret)) {
    return new Response(JSON.stringify({ error: 'Unauthorized: invalid cron secret' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // 3. 读取环境变量与演练前置校验
  const isExplicitDryRun = getEnvVar('DISPATCH_DRY_RUN') === 'true';
  const requireDryRunHeader =
    req.headers.get('x-require-dry-run') === 'true' || req.headers.get('x-dispatch-dry-run') === 'true';

  // 核心安全防线：若客户端显式要求必须演练 (x-require-dry-run: true)，但服务端未开启 DISPATCH_DRY_RUN=true，
  // 必须在执行任何规则扫描、任务排期、认领或发信前坚决拒绝 (412 Precondition Failed)，
  // 彻底阻断云端误配生产发信导致的误发风险！
  if (requireDryRunHeader && !isExplicitDryRun) {
    return new Response(
      JSON.stringify({
        success: false,
        error:
          'Precondition Failed: Client requires dry-run mode (x-require-dry-run: true), but server DISPATCH_DRY_RUN is not true. Request rejected to prevent accidental real mail dispatch.',
        isDryRun: false,
      }),
      {
        status: 412,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }

  const resendFromEmail = getEnvVar('RESEND_FROM_EMAIL') || 'Personal Hub <onboarding@resend.dev>';

  // Test/dry-run tasks always use the injected or simulated transport.
  const smtp = isExplicitDryRun || injectedOptions?.mailer ? null : getSmtp163Sender(getEnvVar);
  let dbPort: DatabasePort;
  let mailPort: MailPort;

  if (injectedOptions?.db && injectedOptions?.mailer) {
    dbPort = injectedOptions.db;
    mailPort = injectedOptions.mailer;
  } else {
    const supabaseUrl = getEnvVar('SUPABASE_URL');
    const serviceRoleKey = getEnvVar('SUPABASE_SERVICE_ROLE_KEY');
    const resendApiKey = getEnvVar('RESEND_API_KEY');

    if (!supabaseUrl || !serviceRoleKey) {
      return new Response(
        JSON.stringify({ error: 'Server Configuration Error: Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY' }),
        {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }

    // A production worker needs at least one configured real delivery channel.
    if (!resendApiKey && !smtp && !isExplicitDryRun) {
      return new Response(
        JSON.stringify({
          error:
            'Server Configuration Error: Missing RESEND_API_KEY or an owner-scoped SMTP channel in production mode.',
        }),
        {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    dbPort = injectedOptions?.db || new SupabaseDatabasePort(supabase);
    const resend = new ResendMailAdapter({
      apiKey: resendApiKey,
      dryRun: isExplicitDryRun,
      fromDefault: resendFromEmail,
    });
    mailPort = injectedOptions?.mailer ?? {
      send(payload, options) {
        const transport = smtp && options?.userId === smtp.ownerId ? smtp.mailer : resend;
        return transport.send(payload, options);
      },
    };
  }

  // 4. 超时熔断保护与取消信号贯穿 (默认 25 秒，防止超过 Edge Function 504 阈值)
  // 核心安全铁律：超时发生时不仅提前返回 HTTP 500，必须通过 AbortController 严格取消后台任务，
  // 杜绝“Worker 超时返回后后台孤儿 Promise 继续发信”的重大隐患！
  const timeoutMs = injectedOptions?.timeoutMs || 25000;
  let timeoutTimer: any = null;
  const abortController = new AbortController();

  if (req.signal) {
    if (req.signal.aborted) {
      abortController.abort(req.signal.reason || new Error('Request already aborted by client'));
    } else {
      req.signal.addEventListener(
        'abort',
        () => {
          abortController.abort(req.signal.reason || new Error('Request aborted by client'));
        },
        { once: true }
      );
    }
  }

  try {
    const dispatcher = new AutomationDispatcher({
      db: dbPort,
      mailer: mailPort,
      clock: injectedOptions?.clock,
      dryRun: isExplicitDryRun,
      defaultFromEmail: resendFromEmail,
      fromEmailForUser: (userId) => smtp && userId === smtp.ownerId ? smtp.from : undefined,
    });

    const tickPromise = dispatcher.tick({ signal: abortController.signal });
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutTimer = setTimeout(() => {
        const timeoutErr = new Error(`Worker 执行超时 (超过 ${timeoutMs}ms 熔断阈值)`);
        abortController.abort(timeoutErr);
        reject(timeoutErr);
      }, timeoutMs);
    });

    const stats = await Promise.race([tickPromise, timeoutPromise]);
    const durationMs = Date.now() - startTime;

    // 核心安全防线：调度器内部收集到任何数据库或业务故障时，坚决返回 HTTP 500 并传递错误
    if (stats.errors && stats.errors.length > 0) {
      return new Response(
        JSON.stringify({
          success: false,
          error: '调度执行过程中发生数据库或数据处理故障，已阻断部分或全部任务执行',
          errors: stats.errors,
          durationMs,
          stats,
        }),
        {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }

    return new Response(
      JSON.stringify({
        success: true,
        timestamp: new Date().toISOString(),
        durationMs,
        isDryRun: isExplicitDryRun,
        stats,
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  } catch (err: any) {
    const durationMs = Date.now() - startTime;
    console.error('[dispatch-automation-digest] 执行异常:', err);
    return new Response(
      JSON.stringify({
        success: false,
        error: err.message || '内部调度执行异常',
        durationMs,
      }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
  }
}

// Deno / Supabase Edge Functions 入口监听
if (typeof Deno !== 'undefined' && (Deno as any).serve) {
  (Deno as any).serve(handleDispatchCronRequest);
}
