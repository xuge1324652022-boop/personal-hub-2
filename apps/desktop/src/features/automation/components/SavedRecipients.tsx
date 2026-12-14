/** 管理保存在本机的常用收件地址和手动写邮件入口。 */

import { useId, useState, type FormEvent } from 'react';
import { Mail, Plus, X } from 'lucide-react';
import { buildMailDraft, loadSavedRecipients, savedRecipientSchema, saveRecipients } from '../recipientEmails';

interface SavedRecipientsProps {
  userId: string | null;
  digest: { subject: string; bodyText: string } | null;
}

export function SavedRecipients({ userId, digest }: SavedRecipientsProps) {
  const titleId = useId();
  const [recipients, setRecipients] = useState(() => loadSavedRecipients(userId));
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [copyNotice, setCopyNotice] = useState('');
  const drafts = recipients.map((email) => ({ email, ...buildMailDraft(email, digest) }));

  const replaceRecipients = (next: string[]) => {
    try {
      saveRecipients(userId, next);
      setRecipients(next);
      setError('');
      return true;
    } catch {
      setError('暂时无法保存常用邮箱，请重试。');
      return false;
    }
  };

  const addRecipient = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = savedRecipientSchema.safeParse(input);
    if (!parsed.success) {
      setError('请输入有效的邮箱地址。');
      return;
    }
    const email = parsed.data;
    if (recipients.some((address) => address.toLowerCase() === email.toLowerCase())) {
      setError('这个邮箱已经添加。');
      return;
    }
    if (replaceRecipients([...recipients, email])) setInput('');
  };

  const copyDigestBody = async () => {
    if (!digest) return;
    try {
      await navigator.clipboard.writeText(digest.bodyText);
      setCopyNotice('晨报正文已复制。');
    } catch {
      setCopyNotice('复制失败，可从晨报的纯文本预览中复制。');
    }
  };

  return (
    <section aria-labelledby={titleId} className="pt-3.5 border-t border-border/60 space-y-2.5 text-xs">
      <div>
        <h4 id={titleId} className="font-semibold text-foreground">常用邮箱</h4>
        <p className="mt-1 text-muted-foreground">地址保存在本机。发件账号在邮件应用中选择。</p>
      </div>
      {drafts.length > 0 && (
        <ul aria-label="已添加的邮箱" className="divide-y divide-border/60 rounded-[10px] border border-border/60">
          {drafts.map(({ email, href, needsBodyCopy }) => (
            <li key={email} className="flex min-w-0 items-center gap-2 px-2.5 py-1.5">
              <span className="min-w-0 flex-1 break-all text-foreground">{email}</span>
              <a
                href={href}
                aria-label={`写邮件给 ${email}`}
                title={digest && !needsBodyCopy ? '用当前晨报打开邮件草稿' : '打开邮件草稿'}
                className="shrink-0 inline-flex h-7 items-center gap-1 rounded-[7px] px-2 font-medium text-primary hover:bg-primary/10"
              >
                <Mail className="w-3.5 h-3.5" aria-hidden="true" />
                写邮件
              </a>
              <button
                type="button"
                aria-label={`移除邮箱 ${email}`}
                title="移除邮箱"
                onClick={() => replaceRecipients(recipients.filter((address) => address !== email))}
                className="shrink-0 inline-grid size-7 place-items-center rounded-[7px] text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form noValidate onSubmit={addRecipient} className="flex items-center gap-2">
        <input
          aria-label="添加常用邮箱地址"
          type="email"
          autoComplete="off"
          maxLength={254}
          value={input}
          onChange={(event) => {
            setInput(event.target.value);
            setError('');
          }}
          placeholder="name@example.com"
          className="min-w-0 flex-1 px-3 py-2 rounded-[10px] bg-background border border-border focus:ring-2 focus:ring-primary/35"
        />
        <button type="submit" className="apple-pressable shrink-0 inline-flex h-8 items-center gap-1.5 rounded-[10px] border border-border px-3 font-medium hover:bg-surface-subtle">
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          添加
        </button>
      </form>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {drafts.some((draft) => draft.needsBodyCopy) && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
          <span>晨报较长，可复制正文后粘贴到邮件。</span>
          <button type="button" className="font-medium text-primary hover:underline" onClick={copyDigestBody}>
            复制晨报正文
          </button>
          {copyNotice && <span role="status">{copyNotice}</span>}
        </div>
      )}
    </section>
  );
}
