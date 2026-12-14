/** 处理密码库邮箱验证码的申请及提交状态。 */

import React, { useState } from 'react';
import { useAuthStore } from '@/features/auth/authStore';
import { passwordVaultService } from '../passwordVaultService';

export const VaultEmailForm: React.FC<{ onVerified: () => Promise<void> }> = ({ onVerified }) => {
  const accessToken = useAuthStore((state) => state.session?.access_token);
  const [challenge, setChallenge] = useState<{
    challenge_id: string;
    masked_email: string;
  } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sendCode = async () => {
    if (!accessToken) {
      setError('请重新登录 Personal Hub 后再试。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setChallenge(await passwordVaultService.requestEmailCode(accessToken));
      setCode('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法发送验证邮件，请稍后重试。');
    } finally {
      setBusy(false);
    }
  };

  const verifyCode = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!challenge) return;
    setBusy(true);
    setError(null);
    try {
      await passwordVaultService.verifyEmailCode(challenge.challenge_id, code);
      setCode('');
      await onVerified();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '邮箱验证失败，请重试。');
    } finally {
      setBusy(false);
    }
  };

  const primaryButton =
    'apple-pressable w-full rounded-[11px] bg-primary py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-50 transition shadow-sm';

  return (
    <form onSubmit={verifyCode} className="w-full max-w-sm space-y-3.5 text-left">
      {challenge ? (
        <>
          <div className="p-3 bg-primary/10 border border-primary/25 rounded-[12px]">
            <p role="status" className="text-xs text-primary font-medium">
              验证邮件已发送至 <span className="font-mono font-semibold">{challenge.masked_email}</span>
            </p>
          </div>
          <label className="block space-y-1.5 text-sm">
            <span className="font-semibold text-foreground">输入邮件里的 6 位验证码</span>
            <input
              data-testid="vault-email-code-input"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder="例如 123456"
              autoComplete="one-time-code"
              spellCheck={false}
              autoFocus
              maxLength={4096}
              aria-describedby="vault-email-proof-help"
              className="block w-full rounded-[12px] border border-border bg-background px-3.5 py-2.5 text-center font-mono text-lg tracking-widest text-foreground placeholder:text-muted-foreground placeholder:tracking-normal placeholder:font-sans placeholder:text-sm focus:ring-2 focus:ring-primary/35 transition outline-none"
            />
          </label>
          <p id="vault-email-proof-help" className="text-xs text-muted-foreground leading-relaxed">
            请在上方输入邮件中显示的 6 位验证码（请在 5 分钟内完成本次解锁）。若使用旧邮件，也可粘贴邮件中的原始登录链接地址。
          </p>
          <button
            type="submit"
            data-testid="vault-verify-email-btn"
            disabled={busy || !code.trim()}
            className={primaryButton}
          >
            {busy ? '正在校验…' : '验证并解锁'}
          </button>
          <div className="text-center pt-1">
            <button
              type="button"
              data-testid="vault-resend-email-btn"
              onClick={sendCode}
              disabled={busy}
              className="text-xs text-primary hover:underline disabled:opacity-50"
            >
              未收到邮件？重新发送验证邮件
            </button>
          </div>
        </>
      ) : (
        <button
          type="button"
          data-testid="vault-send-email-btn"
          onClick={sendCode}
          disabled={busy}
          className={primaryButton}
        >
          {busy ? '正在发送…' : '发送验证邮件'}
        </button>
      )}
      {error && (
        <div
          data-testid="vault-email-error-alert"
          role="alert"
          className="p-3 bg-destructive/10 border border-destructive/25 rounded-[12px] text-xs text-destructive leading-relaxed"
        >
          {error}
        </div>
      )}
    </form>
  );
};
