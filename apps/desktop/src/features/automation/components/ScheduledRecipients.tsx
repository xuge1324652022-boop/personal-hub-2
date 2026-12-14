/** 提供新增定时收件人的地址验证和订阅管理。 */

import { useEffect, useId, useRef, useState } from 'react';
import { MailPlus, X } from 'lucide-react';
import { loadSavedRecipients, savedRecipientSchema } from '../recipientEmails';
import { manageScheduledRecipient } from '../scheduledRecipients';

interface ScheduledRecipientsProps {
  userId: string;
  accessToken: string;
}

export function ScheduledRecipients({ userId, accessToken }: ScheduledRecipientsProps) {
  const suggestionId = 'scheduled-recipient-suggestions-' + useId().replace(/:/g, '');
  const [recipients, setRecipients] = useState<string[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [email, setEmail] = useState('');
  const emailRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState('');
  const [pending, setPending] = useState<'request' | 'confirm' | 'disable' | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let current = true;
    void manageScheduledRecipient(accessToken, { action: 'list' }).then(
      (data) => {
        if (!current) return;
        setRecipients(data.recipients ?? []);
        setLoaded(true);
        setError('');
      },
      (failure: Error) => {
        if (!current) return;
        setLoaded(false);
        setError(failure.message);
      },
    );
    return () => { current = false; };
  }, [accessToken, reload]);

  const submit = async (action: 'request' | 'confirm') => {
    if (pending) return;
    setError('');
    setNotice('');
    const parsedEmail = savedRecipientSchema.safeParse(email);
    if (!parsedEmail.success) {
      setError('请在上方填写有效的新增收件邮箱地址。');
      emailRef.current?.focus();
      return;
    }
    const normalizedCode = code.normalize('NFKC').replace(/[\s-]/g, '');
    if (action === 'confirm' && !/^\d{6}$/.test(normalizedCode)) {
      setError('请输入邮件里的六位数字验证码。');
      codeRef.current?.focus();
      return;
    }
    setPending(action);
    try {
      const normalizedEmail = parsedEmail.data.toLowerCase();
      if (action === 'confirm') {
        await manageScheduledRecipient(accessToken, { action: 'confirm', email: normalizedEmail, code: normalizedCode });
        setRecipients((previous) => Array.from(new Set([...previous, normalizedEmail])).sort());
        setEmail('');
        setCode('');
        setNotice('邮箱已加入定时晨报。');
      } else {
        await manageScheduledRecipient(accessToken, { action: 'request', email: normalizedEmail });
        setCode('');
        setNotice('验证码已发送，10 分钟内有效。');
        codeRef.current?.focus();
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '暂时无法更新定时收件邮箱。');
    } finally {
      setPending(null);
    }
  };

  const disable = async (address: string) => {
    setPending('disable');
    setError('');
    setNotice('');
    try {
      await manageScheduledRecipient(accessToken, { action: 'disable', email: address });
      setRecipients((previous) => previous.filter((recipient) => recipient !== address));
      setNotice('已停用该邮箱的定时晨报。');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '暂时无法停用此邮箱。');
    } finally {
      setPending(null);
    }
  };

  return (
    <section className="border-t border-border/60 pt-3.5 space-y-2.5">
      <div>
        <h4 className="font-semibold text-foreground">同时接收晨报</h4>
        <p className="mt-1 text-muted-foreground">验证过的邮箱会和主邮箱一起接收定时晨报。</p>
      </div>
      {recipients.length > 0 && (
        <ul aria-label="已启用的额外收件邮箱" className="divide-y divide-border/60 rounded-[10px] border border-border/60">
          {recipients.map((address) => (
            <li key={address} className="flex min-w-0 items-center gap-2 px-2.5 py-1.5">
              <span className="min-w-0 flex-1 break-all text-foreground">{address}</span>
              <button
                type="button"
                disabled={Boolean(pending) || !loaded}
                aria-label={'停用 ' + address + ' 的定时晨报'}
                title="停用定时晨报"
                onClick={() => void disable(address)}
                className="shrink-0 inline-grid size-7 place-items-center rounded-[7px] text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {loaded && (
        <form noValidate onSubmit={(event) => {
          event.preventDefault();
          void submit('confirm');
        }} className="space-y-2">
          <div className="flex items-center gap-2">
            <input
              ref={emailRef}
              aria-label="添加定时收件邮箱"
              type="email"
              list={suggestionId}
              maxLength={254}
              value={email}
              disabled={Boolean(pending)}
              onFocus={() => setSuggestions(loadSavedRecipients(userId))}
              onChange={(event) => {
                setEmail(event.target.value);
                setNotice('');
                setError('');
              }}
              placeholder="新增收件邮箱"
              className="min-w-0 flex-1 rounded-[10px] border border-border bg-background px-3 py-2"
            />
            <datalist id={suggestionId}>
              {suggestions.map((address) => <option key={address} value={address} />)}
            </datalist>
            <button
              type="button"
              disabled={Boolean(pending)}
              onClick={() => void submit('request')}
              className="apple-pressable inline-flex shrink-0 items-center gap-1.5 rounded-[10px] border border-border px-2.5 py-2 font-medium hover:bg-surface-subtle disabled:opacity-50"
            >
              <MailPlus className="size-3.5" aria-hidden="true" />
              {pending === 'request' ? '正在发送…' : '发送验证码'}
            </button>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={codeRef}
              aria-label="邮箱验证码"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              readOnly={Boolean(pending)}
              onChange={(event) => {
                setCode(event.target.value);
                setError('');
              }}
              placeholder="六位验证码"
              className="min-w-0 flex-1 rounded-[10px] border border-border bg-background px-3 py-2"
            />
            <button
              type="submit"
              disabled={Boolean(pending)}
              className="apple-pressable shrink-0 rounded-[10px] bg-primary px-2.5 py-2 font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {pending === 'confirm' ? '正在验证…' : '验证并启用'}
            </button>
          </div>
        </form>
      )}
      {notice && <p role="status" className="text-muted-foreground">{notice}</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {!loaded && !error && <p className="text-muted-foreground">正在加载定时收件邮箱…</p>}
      {!loaded && error && (
        <button type="button" className="text-primary hover:underline" onClick={() => {
          setError('');
          setReload((previous) => previous + 1);
        }}>重试</button>
      )}
    </section>
  );
}
