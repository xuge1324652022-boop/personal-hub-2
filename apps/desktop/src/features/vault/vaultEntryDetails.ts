/** 将密码库条目整理为详情需要的字段和平台信息。 */

import type { VaultItemSummary } from './passwordVaultService';

type VaultEntryName = Pick<VaultItemSummary, 'title'> & Partial<Pick<VaultItemSummary, 'username'>>;

export function getVaultArchiveKind(item: VaultEntryName): 'document' | 'image' | undefined {
  const title = item.title.trim();
  if (/^密码备录\s*[·•-]\s*原文\s*\d+$/u.test(title)) return 'document';
  if (/^密码备录\s*[·•-]\s*图片识别\s*\d+$/u.test(title)) return 'image';
  if (item.username === '原图识别备份' && /图片备录\s*\d+/u.test(title)) return 'image';
  return undefined;
}

export function isMissingVaultUsername(username: string): boolean {
  const value = username.trim();
  return !value || value === '备录未注明账号';
}

export function canSuggestVaultEmail(item: VaultItemSummary | null): item is VaultItemSummary {
  return !!item && isMissingVaultUsername(item.username) && !getVaultArchiveKind(item) &&
    !/^电脑|开机|系统登录|支付|银行卡|数据库|恢复码|恢复密钥|口令|\b(?:windows|ubuntu|ssh|pin)\b/i.test(item.title);
}

export function findVaultBackupEmails(text: string): string[] {
  return text.match(/[\w.+%-]+[ \t]*@[ \t]*(?:163\.com|gmail\.com)\b/gi)
    ?.map(email => email.replace(/[ \t]/g, '')) ?? [];
}

export function getVaultEmailSuggestions(
  item: VaultItemSummary | null,
  candidates: Array<string | undefined>,
): string[] {
  if (!canSuggestVaultEmail(item)) return [];

  const context = item.title + ' ' + item.notes;
  const explicitGmail = /(?:谷歌|gmail).{0,8}(?:账号|账户|邮箱|登录)|@gmail\.com/i.test(context);
  const explicit163 = /网易\s*(?:163)?\s*邮箱|@163\.com/i.test(context);
  const addresses = new Map<string, string>();
  for (const username of candidates) {
    const email = username?.trim();
    if (!email || !/^[^\s@]+@(?:163\.com|gmail\.com)$/i.test(email)) continue;
    const key = email.toLowerCase();
    if (explicitGmail && !explicit163 && !key.endsWith('@gmail.com')) continue;
    if (explicit163 && !explicitGmail && !key.endsWith('@163.com')) continue;
    addresses.set(key, email);
  }
  return [...addresses.entries()]
    .sort(([a], [b]) => Number(a.endsWith('@gmail.com')) - Number(b.endsWith('@gmail.com')))
    .map(([, address]) => address);
}
