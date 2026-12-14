/** 展示密码库锁定界面并提供授权、解锁入口。 */

import React from 'react';
import { AlertCircle, RefreshCw, ShieldCheck, Unlock } from 'lucide-react';
import { AppleIconBadge } from '@/design-system';
import { VaultEmailForm } from './VaultEmailForm';

interface VaultLockScreenProps {
  useEmailUnlock: boolean;
  hasMasterPassword: boolean;
  masterPasswordInput: string;
  confirmMasterPasswordInput: string;
  unlockError: string | null;
  isUnlocking: boolean;
  onChangeMasterPassword: (value: string) => void;
  onChangeConfirmPassword: (value: string) => void;
  onSubmitMasterPassword: (e: React.FormEvent) => void;
  onEmailVerified: () => Promise<void>;
}

/**
 * 密码库锁定与初始化独立界面（邮箱验证解锁 / 本机主密码初始化与解锁）
 */
export const VaultLockScreen: React.FC<VaultLockScreenProps> = ({
  useEmailUnlock,
  hasMasterPassword,
  masterPasswordInput,
  confirmMasterPasswordInput,
  unlockError,
  isUnlocking,
  onChangeMasterPassword,
  onChangeConfirmPassword,
  onSubmitMasterPassword,
  onEmailVerified,
}) => {
  return (
    <div data-gsap-item className="flex flex-col items-center justify-center py-10 px-4">
      <div className="apple-bento-card w-full max-w-md p-8 flex flex-col items-center text-center">
        <AppleIconBadge
          icon={ShieldCheck}
          gradient="linear-gradient(180deg, #64D2FF 0%, #007AFF 100%)"
          size="lg"
          className="w-14 h-14 mb-4"
        />

        <h2 className="text-[20px] font-bold tracking-tight mb-1">
          {useEmailUnlock
            ? '用邮箱验证解锁'
            : hasMasterPassword
            ? '密码库已锁定'
            : '设置本机主密码'}
        </h2>
        <p className="text-xs text-muted-foreground mb-6 max-w-sm leading-relaxed">
          {useEmailUnlock
            ? '验证邮件会发到当前账号绑定的邮箱。解锁时需要联网。'
            : hasMasterPassword
            ? '请输入原主密码解锁。解锁后可切换为邮箱验证。'
            : '访客模式使用本机主密码。登录 Personal Hub 后可使用邮箱验证。'}
        </p>

        {useEmailUnlock ? (
          <VaultEmailForm onVerified={onEmailVerified} />
        ) : (
          <form onSubmit={onSubmitMasterPassword} className="w-full space-y-4 text-left">
            <div>
              <label className="block text-xs font-semibold text-foreground mb-1.5">
                {hasMasterPassword
                  ? '主密码 (Master Password)'
                  : '设置主密码（至少 15 个字符）'}
              </label>
              <input
                type="password"
                autoFocus
                value={masterPasswordInput}
                onChange={(e) => onChangeMasterPassword(e.target.value)}
                placeholder={hasMasterPassword ? '请输入主密码' : '设置您的密码库主密码'}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary/35 transition"
              />
            </div>

            {!hasMasterPassword && (
              <div>
                <label className="block text-xs font-semibold text-foreground mb-1.5">
                  确认主密码
                </label>
                <input
                  type="password"
                  value={confirmMasterPasswordInput}
                  onChange={(e) => onChangeConfirmPassword(e.target.value)}
                  placeholder="请再次输入主密码确认"
                  className="w-full px-3.5 py-2.5 rounded-[12px] border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary/35 transition"
                />
              </div>
            )}

            {unlockError && (
              <div className="p-3 rounded-[10px] bg-destructive/10 border border-destructive/25 text-destructive text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{unlockError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={isUnlocking}
              className="apple-pressable w-full h-9 rounded-[11px] font-semibold text-[13px] bg-primary text-primary-foreground shadow-sm transition flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {isUnlocking ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <Unlock className="w-4 h-4" />
              )}
              {hasMasterPassword ? '验证并解锁密码库' : '完成初始化并开启密码库'}
            </button>
          </form>
        )}

        <div className="mt-6 pt-5 border-t border-border/60 text-xs text-muted-foreground space-y-1">
          <p>• 真实凭据仅保存在当前 Windows 机器的凭据管理器中</p>
          <p>• 切换账号时自动锁定，账号间凭据完全隔离</p>
        </div>
      </div>
    </div>
  );
};
