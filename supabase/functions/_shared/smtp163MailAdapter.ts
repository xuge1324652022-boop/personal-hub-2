/** 将晨报信件转换成 163 SMTP 投递请求，返回分发器所需的回执。 */

import type { ImmutableDigestPayload, MailPort, MailSendOptions, MailSendResult } from './types.ts';

export interface SmtpConnection {
  read(buffer: Uint8Array): Promise<number | null>;
  write(buffer: Uint8Array): Promise<number>;
  close(): void;
}

type ConnectTls = (options: { hostname: string; port: number }) => Promise<SmtpConnection>;
declare const Deno: { connectTls?: ConnectTls } | undefined;

interface Smtp163Options {
  email: string;
  authCode: string;
  connect?: ConnectTls;
  timeoutMs?: number;
}

const emailPattern = /^(?!\.)(?!.*\.\.)[A-Za-z0-9_'+.\-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;
const encoder = new TextEncoder();

function encodeBase64(value: string): string {
  const bytes = encoder.encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function encodeSubject(subject: string): string {
  const lines: string[] = [];
  let part = '';
  for (const character of subject.replace(/[\r\n]+/g, ' ')) {
    if (encoder.encode(part + character).length > 42) {
      lines.push('=?UTF-8?B?' + encodeBase64(part) + '?=');
      part = '';
    }
    part += character;
  }
  if (part) lines.push('=?UTF-8?B?' + encodeBase64(part) + '?=');
  return lines.join('\r\n ');
}

function formatMessage(payload: ImmutableDigestPayload, email: string, messageId: string): string {
  const boundary = 'PersonalHub-' + messageId;
  const body = (type: string, content: string) => [
    '--' + boundary,
    'Content-Type: text/' + type + '; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    (encodeBase64(content).match(/.{1,76}/g) ?? []).join('\r\n'),
  ];
  return [
    'From: Personal Hub <' + email + '>',
    'To: <' + payload.to + '>',
    'Date: ' + new Date().toUTCString(),
    'Message-ID: <' + messageId + '@163.com>',
    'Subject: ' + encodeSubject(payload.subject),
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="' + boundary + '"',
    '',
    ...body('plain', payload.bodyText),
    ...body('html', payload.bodyHtml),
    '--' + boundary + '--',
    '.',
    '',
  ].join('\r\n');
}

class SmtpReplyError extends Error {
  constructor(readonly code: number, readonly stage: string) {
    super('网易 SMTP 在' + stage + '阶段拒绝请求（' + code + '）');
  }
}

function closeConnection(connection: SmtpConnection | undefined): void {
  try {
    connection?.close();
  } catch {
    // The socket can already be closed after a timeout or remote disconnect.
  }
}

export class Smtp163MailAdapter implements MailPort {
  constructor(private readonly options: Smtp163Options) {}

  async send(payload: ImmutableDigestPayload, options?: MailSendOptions): Promise<MailSendResult> {
    const connectTls = this.options.connect ?? (
      typeof Deno !== 'undefined' ? Deno?.connectTls?.bind(Deno) : undefined
    );
    const email = this.options.email.trim().toLowerCase();
    const recipient = payload.to.trim();
    const authCode = this.options.authCode;
    if (!connectTls || !email.endsWith('@163.com') || !emailPattern.test(email) ||
      !authCode || recipient.length > 254 || !emailPattern.test(recipient)) {
      return { success: false, status: 'failed_terminal', errorMessage: '网易 SMTP 发信配置或收件地址无效' };
    }
    if (options?.signal?.aborted) {
      return { success: false, status: 'retryable_failed', errorMessage: '发信任务已取消' };
    }

    let connection: SmtpConnection | undefined;
    let stopped = false;
    let bodyStarted = false;
    let stop: (() => void) | undefined;
    const cancelled = new Promise<never>((_, reject) => {
      stop = () => {
        stopped = true;
        closeConnection(connection);
        reject(new Error('SMTP request stopped'));
      };
    });
    const timeout = setTimeout(() => stop?.(), this.options.timeoutMs ?? 8000);
    const onAbort = () => stop?.();
    options?.signal?.addEventListener('abort', onAbort, { once: true });

    const deliver = async (): Promise<MailSendResult> => {
      const socket = await connectTls({ hostname: 'smtp.163.com', port: 465 });
      if (stopped) {
        closeConnection(socket);
        throw new Error('SMTP connection cancelled');
      }
      connection = socket;
      const decoder = new TextDecoder();
      const buffer = new Uint8Array(4096);
      let nextReply = '';

      const readReply = async (stage: string, expected: number[]) => {
        while (!stopped) {
          const lineEnd = nextReply.indexOf('\r\n');
          if (lineEnd === -1) {
            const read = await socket.read(buffer);
            if (read === null) throw new Error('SMTP socket closed');
            nextReply += decoder.decode(buffer.subarray(0, read), { stream: true });
            if (nextReply.length > 16384) throw new Error('SMTP reply too long');
            continue;
          }
          const line = nextReply.slice(0, lineEnd);
          nextReply = nextReply.slice(lineEnd + 2);
          const reply = /^(\d{3})([ -]|$)/.exec(line);
          if (!reply) throw new Error('Invalid SMTP reply');
          if (reply[2] === '-') continue;
          const code = Number(reply[1]);
          if (!expected.includes(code)) throw new SmtpReplyError(code, stage);
          return;
        }
        throw new Error('SMTP request stopped');
      };

      const write = async (text: string) => {
        const bytes = encoder.encode(text);
        let offset = 0;
        while (offset < bytes.length) {
          if (stopped) throw new Error('SMTP request stopped');
          const written = await socket.write(bytes.subarray(offset));
          if (written === 0) throw new Error('SMTP socket closed');
          offset += written;
        }
      };

      const command = async (value: string, stage: string, ...expected: number[]) => {
        await write(value + '\r\n');
        await readReply(stage, expected);
      };

      await readReply('连接', [220]);
      await command('EHLO personalhub.local', '会话', 250);
      await command('AUTH LOGIN', '认证', 334);
      await command(encodeBase64(email), '认证', 334);
      await command(encodeBase64(authCode), '认证', 235);
      await command('MAIL FROM:<' + email + '>', '发件地址', 250);
      await command('RCPT TO:<' + recipient + '>', '收件地址', 250, 251);
      await command('DATA', '数据准备', 354);

      const messageId = payload.idempotencyKey.replace(/[^a-zA-Z0-9-]/g, '-').slice(0, 96);
      const message = formatMessage({ ...payload, to: recipient }, email, messageId);
      bodyStarted = true;
      await write(message);
      await readReply('邮件受理', [250]);
      return { success: true, status: 'accepted', providerMessageId: messageId };
    };

    try {
      return await Promise.race([deliver(), cancelled]);
    } catch (error) {
      const explicitlyRejected = error instanceof SmtpReplyError && error.code >= 400 && error.code < 600;
      const status = explicitlyRejected
        ? (error.code < 500 ? 'retryable_failed' : 'failed_terminal')
        : (bodyStarted ? 'uncertain' : 'retryable_failed');
      return {
        success: false,
        status,
        statusCode: explicitlyRejected ? error.code : undefined,
        errorMessage: explicitlyRejected
          ? error.message
          : (bodyStarted ? '网易 SMTP 受理结果未知，已阻止自动重发' : '无法完成到网易 SMTP 的连接'),
      };
    } finally {
      clearTimeout(timeout);
      options?.signal?.removeEventListener('abort', onAbort);
      closeConnection(connection);
    }
  }
}

export function getSmtp163Sender(getEnv: (key: string) => string | undefined) {
  const ownerId = getEnv('SMTP_163_OWNER_ID')?.trim();
  const from = getEnv('SMTP_163_EMAIL')?.trim().toLowerCase();
  const authCode = getEnv('SMTP_163_AUTH_CODE')?.trim();
  if (!ownerId || !from || !authCode || !from.endsWith('@163.com') || !emailPattern.test(from)) return null;
  return { ownerId, from, mailer: new Smtp163MailAdapter({ email: from, authCode }) };
}
