/** 校验和持久化本机常用收件地址，供手动邮件操作使用。 */

import { z } from 'zod';
import { readStorageJson, writeStorageJsonStrict } from '../../shared/safeStorage';

export const savedRecipientSchema = z.string().trim().max(254).email('请输入有效的邮箱地址');

function recipientStorageKey(userId: string | null): string {
  return `personal-hub.automation-recipients.${userId ?? 'guest'}`;
}

export function loadSavedRecipients(userId: string | null): string[] {
  const raw = readStorageJson<unknown>(recipientStorageKey(userId), []);
  if (!Array.isArray(raw)) return [];

  const recipients = new Map<string, string>();
  for (const value of raw) {
    const result = savedRecipientSchema.safeParse(value);
    if (!result.success) continue;
    const key = result.data.toLowerCase();
    if (!recipients.has(key)) recipients.set(key, result.data);
  }
  return [...recipients.values()];
}

export function saveRecipients(userId: string | null, recipients: string[]): void {
  writeStorageJsonStrict(recipientStorageKey(userId), recipients);
}

// Some desktop mail handlers limit the length of the launch URI.
const MAIL_DRAFT_URI_LIMIT = 1800;

export function buildMailDraft(address: string, digest: { subject: string; bodyText: string } | null) {
  const [localPart, domain] = savedRecipientSchema.parse(address).split('@');
  const recipient = `mailto:${encodeURIComponent(localPart)}@${encodeURIComponent(domain)}`;
  if (!digest) return { href: recipient, needsBodyCopy: false };

  const subject = encodeURIComponent(digest.subject.replace(/[\r\n]+/g, ' '));
  const subjectOnly = `${recipient}?subject=${subject}`;
  const body = encodeURIComponent(digest.bodyText.replace(/\r\n?|\n/g, '\r\n'));
  const href = `${subjectOnly}&body=${body}`;
  if (href.length <= MAIL_DRAFT_URI_LIMIT) return { href, needsBodyCopy: false };

  return {
    href: subjectOnly.length <= MAIL_DRAFT_URI_LIMIT ? subjectOnly : recipient,
    needsBodyCopy: true,
  };
}
