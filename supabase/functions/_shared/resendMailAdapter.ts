/**
 * Supabase Edge Functions / Worker 共享邮件适配器
 * 文件：supabase/functions/_shared/resendMailAdapter.ts
 */

import { ImmutableDigestPayload, MailPort, MailSendOptions, MailSendResult } from './types.ts';

declare const Deno: any;

export interface ResendMailAdapterOptions {
  apiKey?: string;
  apiUrl?: string;
  fromDefault?: string;
  fetchFn?: typeof fetch;
  dryRun?: boolean;
  requestTimeoutMs?: number;
}

export class ResendMailAdapter implements MailPort {
  #apiKey: string;
  private apiUrl: string;
  private fromDefault: string;
  private fetchFn: typeof fetch;
  public dryRun: boolean;
  private requestTimeoutMs: number;

  public sentCalls = 0;
  public lastCapturedPayload: ImmutableDigestPayload | null = null;
  public lastCapturedHeaders: Record<string, string> | null = null;

  constructor(options: ResendMailAdapterOptions = {}) {
    const envKey =
      typeof Deno !== 'undefined'
        ? Deno.env?.get?.('RESEND_API_KEY')
        : typeof process !== 'undefined'
        ? process.env?.RESEND_API_KEY
        : '';

    const envFrom =
      typeof Deno !== 'undefined'
        ? Deno.env?.get?.('RESEND_FROM_EMAIL')
        : typeof process !== 'undefined'
        ? process.env?.RESEND_FROM_EMAIL
        : '';

    this.#apiKey = options.apiKey || envKey || '';
    this.apiUrl = options.apiUrl || 'https://api.resend.com/emails';
    this.fromDefault = options.fromDefault || envFrom || 'Personal Hub <onboarding@resend.dev>';
    this.fetchFn = options.fetchFn || (typeof globalThis !== 'undefined' ? globalThis.fetch : (fetch as any));
    this.dryRun = options.dryRun ?? true;
    this.requestTimeoutMs = options.requestTimeoutMs || 10000;
  }

  async send(payload: ImmutableDigestPayload, options?: MailSendOptions): Promise<MailSendResult> {
    this.sentCalls++;
    this.lastCapturedPayload = null;

    if (this.dryRun) {
      const mockId = `resend_dryrun_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      return {
        success: true,
        status: 'accepted',
        providerMessageId: mockId,
        errorMessage: '[DryRun] 生产邮件通道处于安全演练模式，已拦截真实外部发信',
      };
    }

    if (!this.#apiKey || !this.#apiKey.trim()) {
      return {
        success: false,
        status: 'failed_terminal',
        errorMessage: '未配置有效 RESEND_API_KEY，且未处于安全演练模式 (dryRun: false)，严禁发起外部发信',
      };
    }

    // 核心安全防线：如果在发起请求前外部取消信号已触发，绝对不发起网络请求，原子返回 uncertain
    if (options?.signal?.aborted) {
      return {
        success: false,
        status: 'uncertain',
        statusCode: 504,
        errorMessage: '发信请求在调用前已被取消或超时，为防重复外发，置为 uncertain 保护态',
      };
    }

    const requestHeaders: Record<string, string> = {
      'Authorization': `Bearer ${this.#apiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': payload.idempotencyKey,
      'User-Agent': 'PersonalHub-AutomationDispatcher/2.0',
    };
    this.lastCapturedHeaders = null;

    const requestBody = {
      from: payload.from || this.fromDefault,
      to: [payload.to],
      subject: payload.subject,
      text: payload.bodyText,
      html: payload.bodyHtml,
    };

    const internalController = new AbortController();
    const timer = setTimeout(() => {
      internalController.abort(new Error(`Resend 请求超时 (超过 ${this.requestTimeoutMs}ms)`));
    }, this.requestTimeoutMs);

    const onExternalAbort = () => {
      internalController.abort(options?.signal?.reason || new Error('外部取消信号触发'));
    };

    if (options?.signal) {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const res = await this.fetchFn(this.apiUrl, {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify(requestBody),
        signal: internalController.signal,
      });

      if (res.ok) {
        let resData: any = null;
        try {
          resData = await res.json();
        } catch {
          // JSON 解析失败
        }

        if (!resData || typeof resData.id !== 'string' || !resData.id.trim()) {
          return {
            success: false,
            status: 'uncertain',
            statusCode: res.status,
            errorMessage: 'Resend 服务商响应状态 200 但未返回有效消息 ID (id)，受理结果不确定，转入 uncertain 防重复发信',
          };
        }

        return {
          success: true,
          status: 'accepted',
          providerMessageId: resData.id,
          statusCode: res.status,
        };
      }

      let errBody: any = {};
      try {
        errBody = await res.json();
      } catch {
        errBody = { message: await res.text().catch(() => '未知服务商响应') };
      }
      const errMsg = errBody?.message || errBody?.error || `HTTP ${res.status}`;

      if (res.status === 409) {
        return {
          success: false,
          status: 'failed_terminal',
          statusCode: 409,
          errorMessage: `Resend 幂等键冲突 (409 Conflict): ${errMsg}`,
        };
      }

      if (res.status === 403 || res.status === 422) {
        return {
          success: false,
          status: 'failed_terminal',
          statusCode: res.status,
          errorMessage: `Resend 授权或格式终态拒绝 (${res.status}): ${errMsg}`,
        };
      }

      if (res.status === 429) {
        return {
          success: false,
          status: 'retryable_failed',
          statusCode: 429,
          errorMessage: `Resend 发信频次限制 (429 Rate Limit): ${errMsg}`,
        };
      }

      if (res.status >= 500 && res.status < 504) {
        return {
          success: false,
          status: 'retryable_failed',
          statusCode: res.status,
          errorMessage: `Resend 服务端临时异常 (${res.status}): ${errMsg}`,
        };
      }

      return {
        success: false,
        status: 'uncertain',
        statusCode: res.status,
        errorMessage: `Resend 服务商网关超时或未知状态 (${res.status}): ${errMsg}`,
      };
    } catch (err: any) {
      const errName = err?.name || '';
      const errMsg = (err?.message || '').toLowerCase();
      const isNetworkOrTimeout =
        errName === 'AbortError' ||
        err instanceof TypeError ||
        errMsg.includes('fetch failed') ||
        errMsg.includes('failed to fetch') ||
        errMsg.includes('network') ||
        errMsg.includes('timeout') ||
        errMsg.includes('econnreset') ||
        errMsg.includes('econnrefused') ||
        errMsg.includes('enotfound') ||
        errMsg.includes('etimedout');

      if (isNetworkOrTimeout) {
        return {
          success: false,
          status: 'uncertain',
          statusCode: 504,
          errorMessage: `发信网络超时或连接重置 (${err.message})，受理状态未知，标记 uncertain 防重复发信`,
        };
      }

      return {
        success: false,
        status: 'retryable_failed',
        errorMessage: `发信请求底层异常: ${err.message || '未知错误'}`,
      };
    } finally {
      clearTimeout(timer);
      if (options?.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }
}
