/** 渲染凭据摘要和对应操作，敏感值按解锁状态展示。 */

import { Check, Copy, Edit2, ExternalLink, Eye, EyeOff, Star, Trash2 } from 'lucide-react';
import type { VaultItemSummary } from '../passwordVaultService';
import { VaultPlatformIcon, vaultWebsite } from './VaultPlatformIcon';
import { getVaultArchiveKind, isMissingVaultUsername } from '../vaultEntryDetails';
import { openExternalHttpsUrl } from '@/features/mcp/mcpTransport';

interface VaultCredentialRowProps {
  item: VaultItemSummary;
  copiedField: 'username' | 'password' | null;
  revealedSecret: string | undefined;
  isLoadingSecret: boolean;
  onToggleFavorite: (itemId: string) => void;
  onEdit: (item: VaultItemSummary) => void;
  onDelete: (item: VaultItemSummary) => void;
  onCopyUsername: (itemId: string, username: string) => void;
  onToggleReveal: (itemId: string) => void;
  onCopyPassword: (itemId: string) => void;
}

const iconButton = 'apple-pressable grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary';
const iconSize = 'size-4';

export function VaultCredentialRow({
  item, copiedField, revealedSecret, isLoadingSecret, onToggleFavorite,
  onEdit, onDelete, onCopyUsername, onToggleReveal, onCopyPassword,
}: VaultCredentialRowProps) {
  const website = vaultWebsite(item.url);
  const isArchive = !!getVaultArchiveKind(item);
  const hasUsername = !isMissingVaultUsername(item.username);
  const CopyAccountIcon = copiedField === 'username' ? Check : Copy;
  const CopySecretIcon = copiedField === 'password' ? Check : Copy;
  const RevealIcon = revealedSecret === undefined ? Eye : EyeOff;
  const revealLabel = revealedSecret === undefined ? '显示密码' : '隐藏密码';
  const favoriteLabel = item.is_favorite ? '取消收藏' : '加入常用收藏';
  const copySecretLabel = '复制密码（30 秒后自动清空剪贴板）';

  return (
    <li data-vault-row className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-3 py-[13px] transition-colors hover:bg-foreground/[0.025] sm:px-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
      <div className="flex min-w-0 items-center gap-3">
        <VaultPlatformIcon item={item} />
        <div className="min-w-0">
          <h3 className="truncate text-[15px] font-semibold leading-[22px] text-foreground" title={item.title}>{item.title}</h3>
          {website && (
            <a
              href={website.href}
              onClick={(event) => {
                // 只经后端校验过的系统浏览器通道打开，禁止应用内弹出外部网页窗口。
                event.preventDefault();
                if (website.protocol === 'https:') void openExternalHttpsUrl(website.href).catch(() => undefined);
              }}
              title={website.protocol === 'https:' ? undefined : '仅支持用 HTTPS 链接打开网站'}
              rel="noreferrer"
              className="mt-0.5 inline-flex max-w-full items-center gap-1.5 text-[13px] leading-[18px] text-muted-foreground hover:text-primary"
            >
              <span className="truncate">{website.hostname}</span>
              <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
            </a>
          )}
        </div>
      </div>

      <div className="col-start-1 row-start-2 flex min-w-0 items-center gap-1 pl-[52px] lg:col-auto lg:row-auto lg:pl-0">
        {!isArchive && (hasUsername ? (
          <>
            <span className="truncate text-[13px] leading-5 text-foreground/85" title={item.username}>{item.username}</span>
            <button type="button" onClick={() => onCopyUsername(item.id, item.username)} className={iconButton} title="复制账号" aria-label="复制账号">
              <CopyAccountIcon className={copiedField === 'username' ? iconSize + ' text-emerald-500' : iconSize} />
            </button>
          </>
        ) : (
          <button type="button" onClick={() => onEdit(item)} className="text-[13px] leading-5 text-muted-foreground hover:text-primary">
            补填账号
          </button>
        ))}
      </div>

      <div className="col-span-2 row-start-3 flex min-w-0 items-center gap-1 pl-[52px] sm:col-span-1 sm:col-start-2 sm:row-start-2 sm:pl-0 lg:col-auto lg:row-auto">
        <span className="min-w-0 w-[72px] truncate text-[13px] leading-5 text-muted-foreground">
          {isLoadingSecret ? '读取中…' : revealedSecret === undefined ? '••••••••' : '已显示'}
        </span>
        <button type="button" onClick={() => onToggleReveal(item.id)} className={iconButton} title={revealLabel} aria-label={revealLabel}>
          <RevealIcon className={iconSize} />
        </button>
        <button type="button" onClick={() => onCopyPassword(item.id)} className={iconButton} title={copySecretLabel} aria-label={copySecretLabel}>
          <CopySecretIcon className={copiedField === 'password' ? iconSize + ' text-emerald-500' : iconSize} />
        </button>
      </div>

      <div className="col-start-2 row-start-1 flex items-center justify-end lg:col-auto lg:row-auto">
        <button type="button" onClick={() => onToggleFavorite(item.id)} className={iconButton} title={favoriteLabel} aria-label={favoriteLabel} aria-pressed={item.is_favorite}>
          <Star className={item.is_favorite ? iconSize + ' fill-amber-400 text-amber-500' : iconSize} />
        </button>
        <button type="button" onClick={() => onEdit(item)} className={iconButton} title="编辑条目" aria-label="编辑条目">
          <Edit2 className={iconSize} />
        </button>
        <button type="button" onClick={() => onDelete(item)} className={iconButton + ' hover:bg-destructive/10 hover:text-destructive'} title="删除条目" aria-label="删除条目">
          <Trash2 className={iconSize} />
        </button>
      </div>

      {revealedSecret !== undefined && (
        <pre className="col-span-full row-start-4 m-0 whitespace-pre-wrap break-all rounded-lg bg-foreground/[0.04] px-3 py-3 font-mono text-[13px] leading-[21px] text-foreground select-all lg:row-start-2">
          {revealedSecret}
        </pre>
      )}
    </li>
  );
}
