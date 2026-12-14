import { useShallow } from 'zustand/react/shallow';
/** 在全局入口展示重置密码流程，并把提交与错误状态交给认证 Store。 */

import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from './authStore';
import {
  KeyRound,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Eye,
  EyeOff,
  X,
  Info,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';

export const GlobalPasswordRecoveryModal: React.FC = () => {
  const navigate = useNavigate();
  const {
    user,
    isPasswordRecoveryMode,
    recoveryEmail,
    recoveryError,
    recoveryDiagnostics,
    updatePasswordAndFinalize,
    exitPasswordRecovery,
    clearRecoveryError,
  } = useAuthStore(useShallow(state => ({
    user: state.user,
    isPasswordRecoveryMode: state.isPasswordRecoveryMode,
    recoveryEmail: state.recoveryEmail,
    recoveryError: state.recoveryError,
    recoveryDiagnostics: state.recoveryDiagnostics,
    updatePasswordAndFinalize: state.updatePasswordAndFinalize,
    exitPasswordRecovery: state.exitPasswordRecovery,
    clearRecoveryError: state.clearRecoveryError,
  })));

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [localError, setLocalError] = useState('');
  const [successNotice, setSuccessNotice] = useState('');
  const [showDiagnostics, setShowDiagnostics] = useState(false);

  const resetKey = `${isPasswordRecoveryMode ? 1 : 0}|${recoveryEmail ?? ''}|${user?.id ?? ''}`;
  const [prevResetKey, setPrevResetKey] = useState(resetKey);

  // 【核心安全防线】：当退出恢复、切换恢复目标邮箱或切换登录账号时，无条件彻底抹除密码输入与提示
  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey);
    setNewPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setLocalError('');
    setSuccessNotice('');
  }

  // 若既非恢复模式，也没有错误需要展示，则安全静默
  if (!isPasswordRecoveryMode && !recoveryError) {
    return null;
  }

  // -------------------------------------------------------------
  // 场景 A：全局显示密码恢复失败原因 (解决失败静默、用户界面无感缺陷)
  // -------------------------------------------------------------
  if (!isPasswordRecoveryMode && recoveryError) {
    const handleDismissError = () => {
      clearRecoveryError();
    };

    const handleGoToSettings = () => {
      clearRecoveryError();
      navigate('/settings');
    };

    const sourceLabel =
      recoveryDiagnostics?.source === 'cold_start'
        ? '应用冷启动协议唤起'
        : recoveryDiagnostics?.source === 'runtime_listener'
        ? '已运行实例外部浏览器唤起'
        : '测试或手动调用';

    return (
      <div
        data-testid="recovery-failure-modal"
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4 animate-in fade-in duration-200"
      >
        <div
          data-testid="recovery-failure-card"
          className="w-full max-w-md bg-card border border-red-300 dark:border-destructive/40 rounded-xl shadow-lg overflow-hidden p-6 text-card-foreground"
        >
          <div className="flex items-center justify-between pb-3 border-b border-border mb-4">
            <div className="flex items-center gap-2 text-destructive font-semibold text-lg">
              <XCircle className="w-5 h-5" />
              <span>密码恢复链接失效</span>
            </div>
            <button
              data-testid="recovery-failure-close"
              onClick={handleDismissError}
              className="text-muted-foreground hover:text-foreground transition-colors"
              title="关闭"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="space-y-4 py-1">
            <div
              data-testid="recovery-failure-message"
              className="p-3.5 bg-destructive/10 border border-destructive/20 rounded-lg text-sm text-destructive flex items-start gap-2.5"
            >
              <AlertTriangle className="w-5 h-5 mt-0.5 shrink-0" />
              <div className="leading-relaxed font-medium">
                {recoveryError}
              </div>
            </div>

            <p className="text-xs text-muted-foreground leading-normal">
              为保障账号安全，重置密码链接具有时效性且仅限单次使用。若链接已过期或失效，请前往设置重新获取最新重置邮件。
            </p>

            {/* 脱敏诊断详情 (供用户或技术支持核实回调状态) */}
            {recoveryDiagnostics && (
              <div
                data-testid="recovery-diagnostics-info"
                className="border border-border/80 rounded-lg p-3 bg-muted/40 text-xs space-y-1.5"
              >
                <div
                  className="flex items-center justify-between cursor-pointer select-none text-muted-foreground hover:text-foreground"
                  onClick={() => setShowDiagnostics(!showDiagnostics)}
                >
                  <span className="flex items-center gap-1 font-medium">
                    <Info className="w-3.5 h-3.5" />
                    诊断与回调详情 (已脱敏)
                  </span>
                  {showDiagnostics ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </div>

                {showDiagnostics && (
                  <div className="pt-2 border-t border-border/50 space-y-1 font-mono text-[11px] text-muted-foreground break-all">
                    <div>
                      <span className="text-foreground/70 font-semibold">阶段：</span>
                      <span className="text-amber-700 dark:text-amber-400 font-bold">{recoveryDiagnostics.stage}</span>
                    </div>
                    <div>
                      <span className="text-foreground/70 font-semibold">触发路径：</span>
                      <span>{sourceLabel}</span>
                    </div>
                    {recoveryDiagnostics.errorCode && (
                      <div>
                        <span className="text-foreground/70 font-semibold">错误代码：</span>
                        <span>{recoveryDiagnostics.errorCode}</span>
                      </div>
                    )}
                    <div>
                      <span className="text-foreground/70 font-semibold">凭证状态：</span>
                      <span>
                        Access Token: {recoveryDiagnostics.hasAccessToken ? '已接收(脱敏)' : '无'} | 
                        OTP Hash: {recoveryDiagnostics.hasTokenHash ? '已接收' : '无'} | 
                        Code: {recoveryDiagnostics.hasCode ? '已接收' : '无'}
                      </span>
                    </div>
                    {recoveryDiagnostics.sanitizedUrl && (
                      <div className="text-[10px] text-muted-foreground/80">
                        <span className="text-foreground/70 font-semibold">回调结构：</span>
                        <span>{recoveryDiagnostics.sanitizedUrl}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                data-testid="recovery-failure-dismiss-btn"
                onClick={handleDismissError}
                className="flex-1 py-2 px-4 border border-input rounded-lg text-sm font-medium text-muted-foreground hover:bg-muted transition-colors"
              >
                我知道了
              </button>
              <button
                type="button"
                data-testid="recovery-failure-resend-btn"
                onClick={handleGoToSettings}
                className="flex-1 py-2 px-4 bg-primary text-primary-foreground text-sm font-medium rounded-lg hover:bg-primary/90 transition-colors flex items-center justify-center gap-1.5"
              >
                重新申请链接
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // -------------------------------------------------------------
  // 场景 B：有效密码恢复流程 (输入新密码)
  // -------------------------------------------------------------
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError('');
    clearRecoveryError();

    if (!newPassword || newPassword.length < 8) {
      setLocalError('新密码长度至少需要 8 个字符');
      return;
    }

    if (newPassword !== confirmPassword) {
      setLocalError('两次输入的新密码不一致，请重新输入');
      return;
    }

    try {
      setIsSubmitting(true);
      const res = await updatePasswordAndFinalize(newPassword);
      if (res.success) {
        setSuccessNotice('密码已成功重置！请使用新密码重新登录');
        setNewPassword('');
        setConfirmPassword('');
      } else {
        setLocalError(res.error || '密码重置失败，请重试');
      }
    } catch (err: any) {
      setLocalError(err.message || '更新密码异常，请稍后重试');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClose = () => {
    setNewPassword('');
    setConfirmPassword('');
    setLocalError('');
    setSuccessNotice('');
    exitPasswordRecovery();
  };

  return (
    <div
      data-testid="recovery-modal-overlay"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4 animate-in fade-in duration-200"
    >
      <div
        data-testid="recovery-modal-card"
        className="w-full max-w-md bg-card border border-border rounded-xl shadow-lg overflow-hidden p-6 text-card-foreground"
      >
        <div className="flex items-center justify-between pb-3 border-b border-border mb-4">
          <div className="flex items-center gap-2 text-primary font-semibold text-lg">
            <KeyRound className="w-5 h-5" />
            <span>设置新密码 (密码重置)</span>
          </div>
          <button
            data-testid="recovery-modal-close"
            onClick={handleClose}
            className="text-muted-foreground hover:text-foreground transition-colors"
            title="关闭并取消恢复"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {successNotice ? (
          <div className="space-y-4 py-3">
            <div className="p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-lg text-emerald-600 dark:text-emerald-400 text-sm flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 mt-0.5 shrink-0" />
              <div>
                <p className="font-medium text-base mb-1">重置成功</p>
                <p>{successNotice}</p>
              </div>
            </div>
            <button
              onClick={handleClose}
              className="w-full py-2.5 px-4 bg-primary text-primary-foreground font-medium rounded-lg hover:bg-primary/90 transition-colors"
            >
              前往登录
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="p-3 bg-muted/50 rounded-lg text-xs text-muted-foreground">
              已通过安全链接验证，正在为账号{' '}
              <span className="font-semibold text-foreground">{recoveryEmail || '当前用户'}</span>{' '}
              重置登录密码。
            </div>

            {localError && (
              <div
                data-testid="recovery-error-notice"
                className="p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{localError}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-sm font-medium text-foreground">新密码</label>
              <div className="relative">
                <input
                  data-testid="recovery-new-password-input"
                  type={showPassword ? 'text' : 'password'}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="至少 8 位新密码"
                  autoComplete="new-password"
                  disabled={isSubmitting}
                  className="w-full px-3 py-2 pr-10 bg-background border border-input rounded-lg text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/50"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium text-foreground">确认新密码</label>
              <input
                data-testid="recovery-confirm-password-input"
                type={showPassword ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="再次输入新密码"
                autoComplete="new-password"
                disabled={isSubmitting}
                className="w-full px-3 py-2 bg-background border border-input rounded-lg text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/50"
              />
            </div>

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                data-testid="recovery-modal-cancel"
                onClick={handleClose}
                disabled={isSubmitting}
                className="flex-1 py-2 px-4 border border-input bg-background rounded-lg text-sm font-medium text-foreground hover:bg-muted transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                取消
              </button>
              <button
                type="submit"
                data-testid="recovery-modal-submit"
                disabled={isSubmitting}
                className="flex-1 py-2 px-4 bg-primary text-primary-foreground text-sm font-medium rounded-lg hover:bg-primary/90 transition-colors disabled:bg-muted disabled:text-muted-foreground disabled:border disabled:border-border disabled:cursor-not-allowed flex items-center justify-center gap-2"
              >
                {isSubmitting ? '正在更新...' : '确认更新密码'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
