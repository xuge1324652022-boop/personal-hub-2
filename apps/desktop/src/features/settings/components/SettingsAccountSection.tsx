/** 呈现账号及认证相关设置表单。 */

import React from 'react';
import { ServerSettings } from './ServerSettings';
import { customCloud } from '../../auth/cloudProfile';
import { defaultCloud } from '../../auth/supabaseClient';
import { loginGoogle, probeGoogle } from '../../auth/googleLogin';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle,
  Cloud,
  KeyRound,
  Lock,
  LogIn,
  LogOut,
  Mail,
  RefreshCw,
  User,
} from 'lucide-react';
import { AppleBentoCard, AppleIconBadge } from '@/design-system';

interface SettingsAccountSectionProps {
  user: { id: string; email?: string | null } | null;
  authStatus: string;
  authError: string | null;
  isConfigured: boolean;
  isPasswordRecoveryMode: boolean;
  recoveryEmail: string | null;
  recoveryError: string | null;
  isSyncing: boolean;
  lastSyncError: string | null;
  authMode: 'signin' | 'signup' | 'forgot_password';
  setAuthMode: (mode: 'signin' | 'signup' | 'forgot_password') => void;
  emailInput: string;
  setEmailInput: (v: string) => void;
  passwordInput: string;
  setPasswordInput: (v: string) => void;
  authSubmitting: boolean;
  authFormNotice: string;
  setAuthFormNotice: (v: string) => void;
  resetEmailInput: string;
  setResetEmailInput: (v: string) => void;
  isSendingReset: boolean;
  resetNotice: string;
  setResetNotice: (v: string) => void;
  resetError: string;
  setResetError: (v: string) => void;
  resetCooldown: number;
  manualRecoveryInput: string;
  setManualRecoveryInput: (v: string) => void;
  isVerifyingManual: boolean;
  newPasswordInput: string;
  setNewPasswordInput: (v: string) => void;
  confirmPasswordInput: string;
  setConfirmPasswordInput: (v: string) => void;
  isUpdatingPassword: boolean;
  newPasswordError: string;
  isLoggedInChangingPassword: boolean;
  setIsLoggedInChangingPassword: React.Dispatch<React.SetStateAction<boolean>>;
  loggedInResetNotice: string;
  setLoggedInResetNotice: (v: string) => void;
  isSendingLoggedInReset: boolean;
  onSyncWithCloud: () => void;
  onSignOut: () => Promise<void>;
  onAuthSubmit: (e: React.FormEvent) => Promise<void>;
  onRequestPasswordReset: (e: React.FormEvent) => Promise<void>;
  onVerifyManualRecovery: () => Promise<void>;
  onUpdatePassword: (e: React.FormEvent) => Promise<void>;
  onExitPasswordRecovery: () => void;
  onLoggedInSendReset: () => Promise<void>;
}

/**
 * 系统设置 · Supabase 云端认证、多设备同步与安全密码恢复卡片
 */
export const SettingsAccountSection: React.FC<SettingsAccountSectionProps> = ({
  user,
  authStatus,
  authError,
  isConfigured,
  isPasswordRecoveryMode,
  recoveryEmail,
  recoveryError,
  isSyncing,
  lastSyncError,
  authMode,
  setAuthMode,
  emailInput,
  setEmailInput,
  passwordInput,
  setPasswordInput,
  authSubmitting,
  authFormNotice,
  setAuthFormNotice,
  resetEmailInput,
  setResetEmailInput,
  isSendingReset,
  resetNotice,
  setResetNotice,
  resetError,
  setResetError,
  resetCooldown,
  manualRecoveryInput,
  setManualRecoveryInput,
  isVerifyingManual,
  newPasswordInput,
  setNewPasswordInput,
  confirmPasswordInput,
  setConfirmPasswordInput,
  isUpdatingPassword,
  newPasswordError,
  isLoggedInChangingPassword,
  setIsLoggedInChangingPassword,
  loggedInResetNotice,
  setLoggedInResetNotice,
  isSendingLoggedInReset,
  onSyncWithCloud,
  onSignOut,
  onAuthSubmit,
  onRequestPasswordReset,
  onVerifyManualRecovery,
  onUpdatePassword,
  onExitPasswordRecovery,
  onLoggedInSendReset,
}) => {
  const [provider, setProvider] = React.useState<'checking'|'enabled'|'disabled'|'offline'>('checking');
  const [attempt, retry] = React.useReducer(n => n+1, 0);
  const [pending, setPending] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  const active = React.useRef<AbortController | null>(null);
  const eligible = isConfigured && !user && !isPasswordRecoveryMode;
  React.useEffect(() => {
    const cloud = defaultCloud();
    if (!eligible || !cloud) return;
    const controller = new AbortController();
    let alive = true;

    const timer = window.setTimeout(() => controller.abort(),8000);
    probeGoogle(cloud,controller.signal)
      .then(ok => { if (alive) setProvider(ok ? 'enabled':'disabled'); })
      .catch(() => { if (alive) setProvider('offline'); })
      .finally(() => window.clearTimeout(timer));
    return () => {
      alive = false;
      controller.abort();
      window.clearTimeout(timer);
      active.current?.abort();
    };
  }, [eligible,attempt]);

  async function startGoogle() {
    if (active.current || authSubmitting || provider !== 'enabled') return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setAuthFormNotice('');
    setNotice('');
    try {
      await loginGoogle(controller.signal);
    } catch {
      if (!controller.signal.aborted) setNotice('Google 登录未完成，请重试或使用邮箱。');
    } finally {
      active.current = null;
      setPending(false);
    }
  }
  return (
    <AppleBentoCard padding="md" className="space-y-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border/70">
        <div className="flex items-center gap-3 min-w-0">
          <AppleIconBadge
            icon={Cloud}
            gradient="linear-gradient(180deg, #32ADE6 0%, #007AFF 100%)"
            size="md"
          />
          <div>
            <h3
              id="settings-account"
              tabIndex={-1}
              className="text-sm font-semibold text-foreground"
            >
              账号与同步
            </h3>
            <p className="text-[11.5px] text-muted-foreground">
              {isConfigured ? (customCloud ? '自定义云服务 · 登录后自动同步' : 'Personal Hub 默认云服务 · 登录后自动同步，无需填写 API') : '当前使用本地存储'}
            </p>
          </div>
        </div>
        <span
          className={`text-[11px] px-2.5 py-0.5 rounded-full border font-medium ${
            user
              ? 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20 dark:text-emerald-400'
              : isConfigured
              ? 'bg-amber-500/10 text-amber-700 border-amber-500/20 dark:text-amber-400'
              : 'bg-surface-subtle text-muted-foreground border-border'
          }`}
        >
          {user
            ? (customCloud ? '已登录自定义服务器' : '已登录默认云服务')
            : isConfigured
            ? '未登录 (单机草稿)'
            : '凭据未配置 (单机草稿)'}
        </span>
      </div>

      <ServerSettings locked={pending || authSubmitting || isPasswordRecoveryMode || authStatus === 'loading'} />
      <div className="space-y-4 text-xs">
        {isPasswordRecoveryMode ? (
          <div className="p-4 rounded-xl border border-primary/30 bg-primary/5 space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-primary/20">
              <div className="flex items-center gap-2 text-foreground font-semibold">
                <Lock className="w-4 h-4 text-primary" />
                <span>设置新密码 (账号安全恢复模式)</span>
              </div>
              <button
                type="button"
                onClick={onExitPasswordRecovery}
                className="text-[11px] text-muted-foreground hover:text-foreground"
              >
                放弃重置
              </button>
            </div>

            <p className="text-muted-foreground leading-relaxed">
              已安全核验密码重置凭据。当前正在为账号{' '}
              <strong className="text-foreground">{recoveryEmail || '当前用户'}</strong>{' '}
              设置新密码。请在下方输入新密码（长度至少需 8 个字符）。
            </p>

            <form onSubmit={(e) => void onUpdatePassword(e)} className="space-y-3 max-w-sm">
              <div>
                <label className="block text-[11px] font-semibold text-foreground mb-1">
                  新密码 (至少 8 位)
                </label>
                <input
                  type="password"
                  required
                  value={newPasswordInput}
                  onChange={(e) => setNewPasswordInput(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3 py-1.5 rounded-lg bg-background border border-border text-xs focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-foreground mb-1">
                  确认新密码
                </label>
                <input
                  type="password"
                  required
                  value={confirmPasswordInput}
                  onChange={(e) => setConfirmPasswordInput(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3 py-1.5 rounded-lg bg-background border border-border text-xs focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>

              {(newPasswordError || recoveryError) && (
                <p className="text-xs text-red-600 dark:text-red-400 font-medium leading-relaxed">
                  {newPasswordError || recoveryError}
                </p>
              )}

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={isUpdatingPassword}
                  className="flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition disabled:bg-muted disabled:text-muted-foreground disabled:border disabled:border-border disabled:cursor-not-allowed apple-pressable"
                >
                  <CheckCircle className="w-3.5 h-3.5" />
                  <span>{isUpdatingPassword ? '正在安全更新...' : '确认并更新密码'}</span>
                </button>
                <button
                  type="button"
                  onClick={onExitPasswordRecovery}
                  disabled={isUpdatingPassword}
                  className="px-3.5 py-1.5 rounded-full border border-border bg-background text-xs hover:bg-accent transition disabled:opacity-50 disabled:cursor-not-allowed apple-pressable"
                >
                  取消
                </button>
              </div>
            </form>
          </div>
        ) : !isConfigured ? (
          <div className="p-3.5 rounded-xl border border-border bg-surface-subtle space-y-2">
            <div className="flex items-center gap-2 text-foreground font-semibold">
              <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400" />
              <span>当前环境未配置有效 Supabase 云端凭据</span>
            </div>
            <p className="text-muted-foreground leading-relaxed">
              暂时使用本地存储。此版本未配置默认云服务，请联系应用维护者。
            </p>
          </div>
        ) : user ? (
          <div className="space-y-3">
            <div className="p-3.5 rounded-xl border border-emerald-200 bg-emerald-50/70 dark:border-emerald-500/20 dark:bg-emerald-500/5 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-medium text-foreground">
                  <User className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                  <span>已登录账号：{user.email}</span>
                </div>
                <span className="text-[10px] text-muted-foreground font-mono">
                  ID: {user.id.slice(0, 8)}...
                </span>
              </div>
              <p className="text-muted-foreground text-[11px] leading-relaxed">
                云端会话自动续期。已启用同步的模块按当前账号加载，切换账号后分别保存。
                {lastSyncError && (
                  <span className="block text-red-600 dark:text-red-400 mt-1">
                    最近同步异常: {lastSyncError}
                  </span>
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={onSyncWithCloud}
                disabled={isSyncing}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-border bg-surface-subtle text-foreground text-xs hover:bg-accent transition disabled:opacity-50 disabled:cursor-not-allowed apple-pressable"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                <span>{isSyncing ? '正在与云端同步...' : '立即同步待办'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setIsLoggedInChangingPassword((prev) => !prev);
                  setLoggedInResetNotice('');
                }}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-border bg-background text-foreground text-xs hover:bg-accent transition apple-pressable"
              >
                <KeyRound className="w-3.5 h-3.5 text-muted-foreground" />
                <span>{isLoggedInChangingPassword ? '收起改密' : '修改密码 / 申请重置'}</span>
              </button>

              <button
                type="button"
                onClick={() => void onSignOut()}
                disabled={authSubmitting}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-red-200 dark:border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 text-xs transition ml-auto disabled:opacity-50 disabled:cursor-not-allowed apple-pressable"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{authSubmitting ? '正在退出...' : '退出登录'}</span>
              </button>
            </div>

            {isLoggedInChangingPassword && (
              <div className="mt-3 p-3.5 rounded-xl border border-border bg-surface-subtle space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-foreground">账号密码管理</span>
                  <button
                    type="button"
                    onClick={() => setIsLoggedInChangingPassword(false)}
                    className="text-[11px] text-muted-foreground hover:text-foreground"
                  >
                    关闭
                  </button>
                </div>
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  您可以向当前登录邮箱（<code>{user.email}</code>
                  ）发送密码重置安全链接，在任何设备或本客户端完成密码修改。
                </p>
                {loggedInResetNotice && (
                  <div className="p-2.5 rounded-lg bg-accent/60 text-foreground text-[11px]">
                    {loggedInResetNotice}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => void onLoggedInSendReset()}
                  disabled={isSendingLoggedInReset}
                  className="h-7 flex items-center gap-1.5 px-3.5 rounded-full bg-primary text-primary-foreground text-[12px] font-medium hover:bg-primary/90 transition disabled:opacity-50 apple-pressable"
                >
                  <Mail className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>
                    {isSendingLoggedInReset ? '正在发送...' : '发送密码重置邮件至本邮箱'}
                  </span>
                </button>
              </div>
            )}
          </div>
        ) : authMode === 'forgot_password' ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between border-b border-border pb-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('signin');
                    setResetError('');
                    setResetNotice('');
                  }}
                  className="p-1 rounded-full hover:bg-accent text-muted-foreground hover:text-foreground transition"
                  title="返回登录"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <span className="text-xs font-semibold text-foreground">找回密码</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('signin');
                  setResetError('');
                  setResetNotice('');
                }}
                className="text-[11px] text-primary hover:underline"
              >
                想起密码？去登录
              </button>
            </div>

            <form
              onSubmit={(e) => void onRequestPasswordReset(e)}
              className="space-y-3 max-w-sm"
            >
              <div>
                <label className="block text-[11px] font-semibold text-foreground mb-1">
                  注册邮箱地址
                </label>
                <input
                  type="email"
                  required
                  value={resetEmailInput}
                  onChange={(e) => setResetEmailInput(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full px-3 py-1.5 rounded-lg bg-background border border-border text-xs focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>

              {resetNotice && (
                <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-[11px] leading-relaxed">
                  {resetNotice}
                </div>
              )}

              {resetError && (
                <p className="text-xs text-red-600 dark:text-red-400 font-medium leading-relaxed">
                  {resetError}
                </p>
              )}

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={isSendingReset || resetCooldown > 0}
                  className="flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition disabled:bg-muted disabled:text-muted-foreground disabled:border disabled:border-border disabled:cursor-not-allowed apple-pressable"
                >
                  <Mail className="w-3.5 h-3.5" />
                  <span>
                    {isSendingReset
                      ? '发送中...'
                      : resetCooldown > 0
                      ? `重新发送 (${resetCooldown}s)`
                      : '发送重置密码邮件'}
                  </span>
                </button>
              </div>
            </form>

            {/* 手动输入保底折叠区 */}
            <div className="mt-4 pt-3 border-t border-border">
              <details className="text-[11px] text-muted-foreground group">
                <summary className="cursor-pointer font-medium hover:text-foreground select-none">
                  点击邮件未自动唤起桌面应用？手动输入链接或凭据
                </summary>
                <div className="mt-2.5 space-y-2 p-3 rounded-xl bg-surface-subtle border border-border">
                  <p className="text-[11px] leading-relaxed">
                    如浏览器安全设置阻止了 <code>personalhub://</code>{' '}
                    协议自启动，可复制浏览器跳转后地址栏中的完整链接或凭据：
                  </p>
                  <input
                    type="text"
                    value={manualRecoveryInput}
                    onChange={(e) => setManualRecoveryInput(e.target.value)}
                    placeholder="粘贴包含 access_token 或 token_hash 的链接"
                    className="w-full px-2.5 py-1.5 rounded-lg bg-background border border-border text-[11px] focus:ring-1 focus:ring-primary focus:outline-none font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => void onVerifyManualRecovery()}
                    disabled={isVerifyingManual || !manualRecoveryInput.trim()}
                    className="px-3 py-1 rounded-full border border-border bg-background text-foreground text-xs hover:bg-accent transition disabled:bg-muted disabled:text-muted-foreground disabled:cursor-not-allowed"
                  >
                    {isVerifyingManual ? '验证中...' : '立即验证凭据'}
                  </button>
                </div>
              </details>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="space-y-2 max-w-sm" data-testid="google-cloud-login">
              <button type="button" onClick={() => void startGoogle()}
                disabled={provider !== 'enabled' || pending || authSubmitting || authStatus === 'loading'}
                className="flex items-center justify-center gap-2 w-full py-2 rounded-xl border border-border bg-card text-foreground font-semibold hover:bg-surface-subtle disabled:opacity-60">
                <LogIn size={15} />{pending ? '等待浏览器授权…' : '使用 Google 账号登录'}
              </button>
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span role="status">{notice || (pending ? '请在系统浏览器中选择账号，完成后请返回应用。'
                  : provider === 'checking' ? '正在检测云服务…'
                  : provider === 'disabled' ? (customCloud ? '自定义服务器尚未开启 Google 登录，可先使用邮箱。' : '默认云服务尚未开启 Google 登录，可先使用邮箱。')
                  : provider === 'offline' ? '暂时无法检测登录方式，请检查网络。'
                  : '已有账号请使用相同的邮箱，避免创建第二个账号。')}</span>
                {pending ? <button type="button" className="shrink-0 text-primary" onClick={() => active.current?.abort()}>取消</button>
                  : provider !== 'checking' && provider !== 'enabled' &&
                    <button type="button" className="shrink-0 text-primary" onClick={() => { setProvider('checking'); retry(); }}>重新检测</button>}
              </div>
            </div>
            <fieldset disabled={pending} className="min-w-0 space-y-3">
            <div className="inline-flex p-0.5 rounded-full border border-border bg-surface-subtle">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('signin');
                  setAuthFormNotice('');
                }}
                className={`px-3.5 py-1 rounded-full text-xs font-medium transition ${
                  authMode === 'signin'
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                登录已有账号
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('signup');
                  setAuthFormNotice('');
                }}
                className={`px-3.5 py-1 rounded-full text-xs font-medium transition ${
                  authMode === 'signup'
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                注册新账号
              </button>
            </div>

            <form onSubmit={(e) => void onAuthSubmit(e)} className="space-y-3 max-w-sm">
              <div>
                <label className="block text-[11px] font-semibold text-foreground mb-1">
                  邮箱地址
                </label>
                <input
                  type="email"
                  required
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full px-3 py-1.5 rounded-lg bg-background border border-border text-xs focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-[11px] font-semibold text-foreground">密码</label>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('forgot_password');
                      setResetEmailInput(emailInput || '');
                      setResetNotice('');
                      setResetError('');
                    }}
                    className="text-[11px] text-primary hover:underline"
                  >
                    忘记密码？
                  </button>
                </div>
                <input
                  type="password"
                  required
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3 py-1.5 rounded-lg bg-background border border-border text-xs focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>

              {(authFormNotice || authError) && (
                <p className="text-xs text-red-600 dark:text-red-400 font-medium leading-relaxed">
                  {authFormNotice || authError}
                </p>
              )}

              <button
                type="submit"
                disabled={authSubmitting || authStatus === 'loading'}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition disabled:bg-muted disabled:text-muted-foreground disabled:border disabled:border-border disabled:cursor-not-allowed apple-pressable"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>
                  {authSubmitting ? '处理中...' : authMode === 'signin' ? '登 录' : '注 册'}
                </span>
              </button>
            </form>
            </fieldset>
          </div>
        )}
      </div>
    </AppleBentoCard>
  );
};
