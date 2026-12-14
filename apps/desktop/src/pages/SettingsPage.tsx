import { useShallow } from 'zustand/react/shallow';
/** 装配账号、模型、网络、系统偏好和模块管理配置区。 */

import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Blocks,
  CheckCircle,
  Cloud,
  HardDrive,
  KeyRound,
  Palette,
  RefreshCw,
  Settings,
  Sparkles,
} from 'lucide-react';
import {
  AppleIconBadge,
  AppleSlidingSegmented,
  type SegmentedOption,
} from '@/design-system';
import { useHealthStore } from '@/features/health/healthStore';
import { useSettingsStore } from '@/features/settings/settingsStore';
import {
  exportLocalBackup,
  restoreLocalBackup,
} from '@/features/settings/localBackupService';
import { useAuthStore } from '@/features/auth/authStore';
import { parseRecoveryUrl } from '@/features/auth/deepLinkService';
import { useTaskStore } from '@/features/tasks/taskStore';
import {
  type AiProvider,
  type ConfiguredChatModel,
  doesModelSupportImages,
  getConfiguredModelId,
  getEndpointKey,
  PROVIDER_DEFAULTS,
  useAiConfigStore,
  validateBaseUrlSecurity,
} from '@/features/assistant/aiConfigStore';
import { testModelConnection } from '@/features/assistant/aiChatService';
import { ModuleManagerPanel } from '@/features/settings/components/ModuleManagerPanel';
import { SettingsAccountSection } from '@/features/settings/components/SettingsAccountSection';
import { SettingsNetworkCard } from '@/features/settings/components/SettingsNetworkCard';
import { SettingsModelServiceSection } from '@/features/settings/components/SettingsModelServiceSection';
import { SettingsSystemPreferencesSection } from '@/features/settings/components/SettingsSystemPreferencesSection';

type SettingsSectionAnchor =
  | 'settings-modules'
  | 'settings-account'
  | 'settings-models'
  | 'settings-appearance'
  | 'settings-backup';

const JUMP_OPTIONS: SegmentedOption<SettingsSectionAnchor>[] = [
  { value: 'settings-modules', label: '模块管理', icon: Blocks },
  { value: 'settings-account', label: '账号与同步', icon: Cloud },
  { value: 'settings-models', label: '模型服务', icon: Sparkles },
  { value: 'settings-appearance', label: '外观与窗口', icon: Palette },
  { value: 'settings-backup', label: '备份与安全', icon: HardDrive },
];

export const SettingsPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const [activeAnchor, setActiveAnchor] = useState<SettingsSectionAnchor>(() =>
    searchParams.get('section') === 'modules' ? 'settings-modules' : 'settings-account'
  );

  const {
    theme,
    setTheme,
    autoStart,
    minimizeToTray,
    setDeepseekModel,
    setAutoStart,
    setMinimizeToTray,
  } = useSettingsStore(useShallow(state => ({
    theme: state.theme,
    setTheme: state.setTheme,
    autoStart: state.autoStart,
    minimizeToTray: state.minimizeToTray,
    setDeepseekModel: state.setDeepseekModel,
    setAutoStart: state.setAutoStart,
    setMinimizeToTray: state.setMinimizeToTray,
  })));

  const {
    user,
    status: authStatus,
    error: authError,
    isConfigured,
    isPasswordRecoveryMode,
    recoveryEmail,
    recoveryError,
    signIn,
    signUp,
    signOut,
    clearError,
    requestPasswordReset,
    enterPasswordRecovery,
    updatePasswordAndFinalize,
    exitPasswordRecovery,
  } = useAuthStore(useShallow(state => ({
    user: state.user,
    status: state.status,
    error: state.error,
    isConfigured: state.isConfigured,
    isPasswordRecoveryMode: state.isPasswordRecoveryMode,
    recoveryEmail: state.recoveryEmail,
    recoveryError: state.recoveryError,
    signIn: state.signIn,
    signUp: state.signUp,
    signOut: state.signOut,
    clearError: state.clearError,
    requestPasswordReset: state.requestPasswordReset,
    enterPasswordRecovery: state.enterPasswordRecovery,
    updatePasswordAndFinalize: state.updatePasswordAndFinalize,
    exitPasswordRecovery: state.exitPasswordRecovery,
  })));

  const { tasks, isSyncing, lastSyncError, syncWithCloud, currentUserId } = useTaskStore(useShallow(({ tasks, isSyncing, lastSyncError, syncWithCloud, currentUserId }) => ({ tasks, isSyncing, lastSyncError, syncWithCloud, currentUserId })));

  const {
    provider: currentProvider,
    baseUrl: currentBaseUrl,
    model: currentAiModel,
    configuredModels,
    sessionKeys,
    persistedKeyMap,
    storageInfo,
    isKeyLoading,
    setProvider,
    setBaseUrl,
    setModel,
    upsertConfiguredModel,
    removeConfiguredModel,
    selectConfiguredModel,
    getActiveConfiguredModel,
    setApiKey,
    persistApiKey,
    deletePersistedApiKey,
    loadPersistedApiKey,
    refreshStorageInfo,
  } = useAiConfigStore(useShallow(state => ({
    provider: state.provider,
    baseUrl: state.baseUrl,
    model: state.model,
    configuredModels: state.configuredModels,
    sessionKeys: state.sessionKeys,
    persistedKeyMap: state.persistedKeyMap,
    storageInfo: state.storageInfo,
    isKeyLoading: state.isKeyLoading,
    setProvider: state.setProvider,
    setBaseUrl: state.setBaseUrl,
    setModel: state.setModel,
    upsertConfiguredModel: state.upsertConfiguredModel,
    removeConfiguredModel: state.removeConfiguredModel,
    selectConfiguredModel: state.selectConfiguredModel,
    getActiveConfiguredModel: state.getActiveConfiguredModel,
    setApiKey: state.setApiKey,
    persistApiKey: state.persistApiKey,
    deletePersistedApiKey: state.deletePersistedApiKey,
    loadPersistedApiKey: state.loadPersistedApiKey,
    refreshStorageInfo: state.refreshStorageInfo,
  })));

  const {
    aiHealthSharingEnabled,
    setAiHealthSharingEnabled,
    suuntoConnection,
    localPersistError,
    retryLocalPersist,
  } = useHealthStore(useShallow(state => ({
    aiHealthSharingEnabled: state.aiHealthSharingEnabled,
    setAiHealthSharingEnabled: state.setAiHealthSharingEnabled,
    suuntoConnection: state.suuntoConnection,
    localPersistError: state.localPersistError,
    retryLocalPersist: state.retryLocalPersist,
  })));

  const [agentEnvironmentOpen, setAgentEnvironmentOpen] = useState(false);
  const [healthPrivacyError, setHealthPrivacyError] = useState<string | null>(null);

  const [savedNotice, setSavedNotice] = useState(false);
  const [saveMessage, setSaveMessage] = useState('保存模型配置');
  const [isSaving, setIsSaving] = useState(false);

  // 大模型表单本地可编辑状态
  const [formProvider, setFormProvider] = useState<AiProvider>(currentProvider);
  const [formBaseUrl, setFormBaseUrl] = useState(currentBaseUrl);
  const [formModel, setFormModel] = useState(currentAiModel);
  const [formSupportsImages, setFormSupportsImages] = useState<boolean>(() =>
    doesModelSupportImages(getActiveConfiguredModel())
  );

  const [endpointKeys, setEndpointKeys] = useState<Record<string, string>>({
    ...sessionKeys,
  });
  const currentEndpointKey = getEndpointKey(formProvider, formBaseUrl);
  const formApiKey = endpointKeys[currentEndpointKey] || '';
  const isKeyPersisted = Boolean(persistedKeyMap[currentEndpointKey]);

  const sectionParam = searchParams.get('section');
  const [prevSectionParam, setPrevSectionParam] = useState<string | null>(null);
  if (prevSectionParam !== sectionParam) {
    setPrevSectionParam(sectionParam);
    if (sectionParam === 'modules') {
      setActiveAnchor('settings-modules');
    }
  }

  // 支持 ?section=modules 锚点自动跳转
  useEffect(() => {
    if (sectionParam === 'modules') {
      const el = document.getElementById('settings-modules');
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [sectionParam]);

  useEffect(() => {
    refreshStorageInfo().catch(() => {});
    loadPersistedApiKey(formProvider, formBaseUrl).catch(() => {});
  }, [refreshStorageInfo, loadPersistedApiKey, formProvider, formBaseUrl]);

  useEffect(() => {
    useAiConfigStore.getState().preloadConfiguredEndpointKeys().catch(() => {});
  }, []);

  const [prevSessionKeys, setPrevSessionKeys] = useState(sessionKeys);
  if (prevSessionKeys !== sessionKeys) {
    setPrevSessionKeys(sessionKeys);
    setEndpointKeys((prev) => ({
      ...prev,
      ...sessionKeys,
    }));
  }

  const [showApiKey, setShowApiKey] = useState(false);
  const [customModelMode, setCustomModelMode] = useState(
    !['deepseek-flash', 'deepseek-v4-pro', 'gpt-4o', 'gpt-4o-mini'].includes(currentAiModel)
  );

  // 连接测试状态
  const [testingConnection, setTestingConnection] = useState(false);
  const [connectionResult, setConnectionResult] = useState<{
    ok: boolean;
    message: string;
    details?: string;
  } | null>(null);

  // 认证表单状态
  const [authMode, setAuthMode] = useState<'signin' | 'signup' | 'forgot_password'>('signin');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authFormNotice, setAuthFormNotice] = useState('');

  // 找回密码状态
  const [resetEmailInput, setResetEmailInput] = useState('');
  const [isSendingReset, setIsSendingReset] = useState(false);
  const [resetNotice, setResetNotice] = useState('');
  const [resetError, setResetError] = useState('');
  const [resetCooldown, setResetCooldown] = useState(0);

  // 手动输入恢复凭据状态
  const [manualRecoveryInput, setManualRecoveryInput] = useState('');
  const [isVerifyingManual, setIsVerifyingManual] = useState(false);

  // 设置新密码状态
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);
  const [newPasswordError, setNewPasswordError] = useState('');

  // 已登录修改密码状态
  const [isLoggedInChangingPassword, setIsLoggedInChangingPassword] = useState(false);
  const [loggedInResetNotice, setLoggedInResetNotice] = useState('');
  const [isSendingLoggedInReset, setIsSendingLoggedInReset] = useState(false);

  // 本地数据导出与恢复状态
  const [backupNotice, setBackupNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [isRestoringBackup, setIsRestoringBackup] = useState(false);

  const handleJump = (anchor: SettingsSectionAnchor) => {
    setActiveAnchor(anchor);
    const heading = document.getElementById(anchor);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleExportLocalBackup = () => {
    try {
      const activeUid = user?.id ?? currentUserId ?? null;
      const result = exportLocalBackup(activeUid);
      const blob = new Blob([result.jsonString], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = result.suggestedFileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setBackupNotice({
        type: 'success',
        message: `已导出本地数据备份「${result.suggestedFileName}」（包含 ${result.summary.moduleCount} 项存储模块，任务 ${result.summary.tasksCount} 条，课程 ${result.summary.coursesCount} 条，不含 API 密钥与登录凭据）。`,
      });
    } catch (err: any) {
      setBackupNotice({
        type: 'error',
        message: `导出本地备份失败：${err?.message || String(err)}`,
      });
    }
  };

  const handleRestoreLocalBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setIsRestoringBackup(true);
    setBackupNotice(null);
    try {
      const text = await file.text();
      const activeUid = user?.id ?? currentUserId ?? null;
      const res = await restoreLocalBackup(text, activeUid);
      if (res.success) {
        setBackupNotice({
          type: 'success',
          message: `已成功从「${file.name}」恢复 ${res.restoredSlots.length} 项本地数据模块（任务 ${res.summary?.tasksCount ?? 0} 条，课程 ${res.summary?.coursesCount ?? 0} 条），界面状态已刷新。`,
        });
      } else {
        setBackupNotice({
          type: 'error',
          message: res.error || '恢复失败：备份文件校验未通过。',
        });
      }
    } catch (err: any) {
      setBackupNotice({
        type: 'error',
        message: `读取备份文件失败：${err?.message || String(err)}`,
      });
    } finally {
      setIsRestoringBackup(false);
    }
  };

  useEffect(() => {
    if (resetCooldown <= 0) return;
    const timer = setInterval(() => {
      setResetCooldown((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [resetCooldown]);

  const syncModelSupportFromExistingOrInfer = (
    nextProvider: AiProvider,
    nextBaseUrl: string,
    nextModel: string
  ) => {
    const candidateId = getConfiguredModelId(nextProvider, nextBaseUrl, nextModel);
    const matched = configuredModels.find((item) => item.id === candidateId);
    setFormSupportsImages(doesModelSupportImages(matched ?? { baseUrl: nextBaseUrl, model: nextModel }));
  };

  const handleProviderChange = (newProvider: AiProvider) => {
    setFormProvider(newProvider);
    const defaults = PROVIDER_DEFAULTS[newProvider];
    setFormBaseUrl(defaults.baseUrl);
    setFormModel(defaults.model);
    syncModelSupportFromExistingOrInfer(newProvider, defaults.baseUrl, defaults.model);
    setCustomModelMode(false);
    setSavedNotice(false);
    setConnectionResult(null);
  };

  const handleBaseUrlChange = (newUrl: string) => {
    setFormBaseUrl(newUrl);
    setSavedNotice(false);
    setConnectionResult(null);
  };

  const handleModelValueChange = (nextModel: string) => {
    setFormModel(nextModel);
    syncModelSupportFromExistingOrInfer(formProvider, formBaseUrl, nextModel);
    setSavedNotice(false);
    setConnectionResult(null);
  };

  const handleLoadConfiguredModel = (entry: ConfiguredChatModel) => {
    setFormProvider(entry.provider);
    setFormBaseUrl(entry.baseUrl);
    setFormModel(entry.model);
    setFormSupportsImages(doesModelSupportImages(entry));
    setCustomModelMode(
      !['deepseek-flash', 'deepseek-v4-pro', 'gpt-4o', 'gpt-4o-mini'].includes(entry.model)
    );
    selectConfiguredModel(entry.id, user?.id ?? null);
    setDeepseekModel(entry.model);
    setSavedNotice(false);
    setConnectionResult(null);
  };

  const handleApiKeyChange = (val: string) => {
    setEndpointKeys((prev) => ({
      ...prev,
      [currentEndpointKey]: val,
    }));
    setApiKey(val, formProvider, formBaseUrl);
    setSavedNotice(false);
    setConnectionResult(null);
  };

  const handleClearApiKey = async () => {
    setEndpointKeys((prev) => ({
      ...prev,
      [currentEndpointKey]: '',
    }));
    setIsSaving(true);
    try {
      await deletePersistedApiKey(formProvider, formBaseUrl);
      setSaveMessage('密钥已从凭据管理器中安全删除');
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } catch (err: any) {
      setConnectionResult({
        ok: false,
        message: `从凭据管理器删除失败: ${err?.message || err}`,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleTestConnection = async () => {
    const urlSec = validateBaseUrlSecurity(formBaseUrl);
    if (!urlSec.valid) {
      setConnectionResult({
        ok: false,
        message: urlSec.error || 'Base URL 协议不合规',
      });
      return;
    }

    setTestingConnection(true);
    setConnectionResult(null);
    try {
      const res = await testModelConnection({
        baseUrl: formBaseUrl,
        apiKey: formApiKey,
        model: formModel,
      });
      setConnectionResult(res);
    } finally {
      setTestingConnection(false);
    }
  };

  const handleSave = async () => {
    const urlSec = validateBaseUrlSecurity(formBaseUrl);
    if (!urlSec.valid) {
      setConnectionResult({
        ok: false,
        message: urlSec.error || 'Base URL 协议不合规',
      });
      return;
    }

    if (!formModel.trim()) {
      setConnectionResult({
        ok: false,
        message: '请输入或选择对话模型名称',
      });
      return;
    }

    setIsSaving(true);
    try {
      setProvider(formProvider);
      setBaseUrl(formBaseUrl);
      setModel(formModel);
      const savedEntry = upsertConfiguredModel(
        {
          provider: formProvider,
          baseUrl: formBaseUrl,
          model: formModel,
          supportsImages: formSupportsImages,
        },
        {
          activate: true,
          userId: user?.id ?? null,
        }
      );
      setFormBaseUrl(savedEntry.baseUrl);
      setFormModel(savedEntry.model);
      const saveRes = await persistApiKey(formApiKey, savedEntry.provider, savedEntry.baseUrl);
      setDeepseekModel(savedEntry.model);

      let msg = '偏好设置已更新';
      if (formApiKey.trim()) {
        if (saveRes.persistedAcrossRestarts) {
          msg = `已安全持久化至 ${saveRes.name} (重启自动拉取)`;
        } else {
          msg = '已保存至当前浏览器会话内存 (关闭/刷新后失效)';
        }
      }
      setSaveMessage(msg);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3000);
    } catch (err: any) {
      setConnectionResult({
        ok: false,
        message: `保存失败: ${err?.message || err}`,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearError();
    setAuthFormNotice('');

    if (!emailInput.trim() || !passwordInput.trim()) {
      setAuthFormNotice('请输入完整邮箱与密码');
      return;
    }

    setAuthSubmitting(true);
    try {
      if (authMode === 'signin') {
        const res = await signIn(emailInput.trim(), passwordInput);
        if (!res.success) {
          setAuthFormNotice(res.error || '登录失败，请核对凭据');
        } else {
          setEmailInput('');
          setPasswordInput('');
        }
      } else {
        const res = await signUp(emailInput.trim(), passwordInput);
        if (!res.success) {
          setAuthFormNotice(res.error || '注册失败');
        } else {
          setAuthFormNotice('注册成功！若开启了邮箱验证，请查收验证邮件');
          setEmailInput('');
          setPasswordInput('');
        }
      }
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    setAuthSubmitting(true);
    try {
      await signOut();
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleRequestPasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    clearError();
    setResetNotice('');
    setResetError('');

    const targetEmail = resetEmailInput.trim();
    if (!targetEmail) {
      setResetError('请输入邮箱地址');
      return;
    }

    if (resetCooldown > 0) {
      setResetError(`请等待 ${resetCooldown} 秒后再次发送`);
      return;
    }

    setIsSendingReset(true);
    try {
      const res = await requestPasswordReset(targetEmail);
      if (res.success) {
        setResetNotice('如果该邮箱已注册，重置密码邮件已发送。请查收邮件并按照提示操作。');
        setResetCooldown(60);
      } else {
        setResetError(res.error || '发送重置邮件失败，请稍后重试');
      }
    } finally {
      setIsSendingReset(false);
    }
  };

  const handleVerifyManualRecovery = async () => {
    if (!manualRecoveryInput.trim()) {
      setResetError('请输入重置链接或令牌');
      return;
    }
    const parsed = parseRecoveryUrl(manualRecoveryInput.trim());
    if (!parsed.isValid) {
      setResetError(parsed.errorDescription || '重置凭证无效或已损坏');
      return;
    }
    setIsVerifyingManual(true);
    try {
      const res = await enterPasswordRecovery(parsed);
      if (!res.success) {
        setResetError(res.error || '验证重置链接失败');
      } else {
        setManualRecoveryInput('');
        setResetError('');
      }
    } finally {
      setIsVerifyingManual(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setNewPasswordError('');

    if (!newPasswordInput) {
      setNewPasswordError('请输入新密码');
      return;
    }
    if (newPasswordInput.length < 8) {
      setNewPasswordError('新密码长度不能少于 8 个字符');
      return;
    }
    if (newPasswordInput !== confirmPasswordInput) {
      setNewPasswordError('两次输入的密码不一致，请重新核对');
      return;
    }

    setIsUpdatingPassword(true);
    try {
      const res = await updatePasswordAndFinalize(newPasswordInput);
      if (res.success) {
        setNewPasswordInput('');
        setConfirmPasswordInput('');
        setAuthFormNotice('密码重置成功！请使用新密码重新登录。');
        setAuthMode('signin');
      } else {
        setNewPasswordError(res.error || '更新密码失败');
      }
    } finally {
      setIsUpdatingPassword(false);
    }
  };

  const handleLoggedInSendReset = async () => {
    if (!user?.email) return;
    setIsSendingLoggedInReset(true);
    setLoggedInResetNotice('');
    try {
      const res = await requestPasswordReset(user.email);
      if (res.success) {
        setLoggedInResetNotice(`重置邮件已发送至 ${user.email}，请查收邮件链接完成改密。`);
      } else {
        setLoggedInResetNotice(`发送失败: ${res.error || '请稍后重试'}`);
      }
    } finally {
      setIsSendingLoggedInReset(false);
    }
  };

  return (
    <div className="v3-page max-w-5xl mx-auto space-y-5 pb-12 min-w-0">
      {/* Apple Sequoia 顶部标题栏 */}
      <div
        data-gsap-item
        className="reader-masthead flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-border/60"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <AppleIconBadge
            icon={Settings}
            gradient="linear-gradient(180deg, #8E8E93 0%, #636366 100%)"
            size="lg"
          />
          <div className="min-w-0">
            <h1 className="reader-title">系统设置</h1>
            <p className="text-xs text-muted-foreground mt-1">
              管理模块化功能插件、云端账号、大模型密钥、Sequoia 外观与本机备份。
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={isSaving}
          className="h-8 flex items-center gap-1.5 px-4 rounded-full bg-primary text-primary-foreground text-[12px] font-medium hover:bg-primary/90 transition disabled:bg-muted disabled:text-muted-foreground disabled:border disabled:border-border disabled:cursor-not-allowed shrink-0 apple-pressable"
        >
          {isSaving ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" strokeWidth={1.75} />
          ) : savedNotice ? (
            <CheckCircle className="w-3.5 h-3.5" strokeWidth={1.75} />
          ) : (
            <KeyRound className="w-3.5 h-3.5" strokeWidth={1.75} />
          )}
          <span>{isSaving ? '正在保存…' : savedNotice ? saveMessage : '保存偏好设置'}</span>
        </button>
      </div>

      {/* 顶部快速跳转滑块 */}
      <div data-gsap-item>
        <AppleSlidingSegmented
          options={JUMP_OPTIONS}
          value={activeAnchor}
          onChange={handleJump}
          ariaLabel="设置分组导航"
        />
      </div>

      {/* 1. 可视化功能模块与插件化中心 */}
      <ModuleManagerPanel />

      {/* 2. Supabase 账号与同步 */}
      <SettingsAccountSection
        user={user}
        authStatus={authStatus}
        authError={authError}
        isConfigured={isConfigured}
        isPasswordRecoveryMode={isPasswordRecoveryMode}
        recoveryEmail={recoveryEmail}
        recoveryError={recoveryError}
        isSyncing={isSyncing}
        lastSyncError={lastSyncError}
        authMode={authMode}
        setAuthMode={setAuthMode}
        emailInput={emailInput}
        setEmailInput={setEmailInput}
        passwordInput={passwordInput}
        setPasswordInput={setPasswordInput}
        authSubmitting={authSubmitting}
        authFormNotice={authFormNotice}
        setAuthFormNotice={setAuthFormNotice}
        resetEmailInput={resetEmailInput}
        setResetEmailInput={setResetEmailInput}
        isSendingReset={isSendingReset}
        resetNotice={resetNotice}
        setResetNotice={setResetNotice}
        resetError={resetError}
        setResetError={setResetError}
        resetCooldown={resetCooldown}
        manualRecoveryInput={manualRecoveryInput}
        setManualRecoveryInput={setManualRecoveryInput}
        isVerifyingManual={isVerifyingManual}
        newPasswordInput={newPasswordInput}
        setNewPasswordInput={setNewPasswordInput}
        confirmPasswordInput={confirmPasswordInput}
        setConfirmPasswordInput={setConfirmPasswordInput}
        isUpdatingPassword={isUpdatingPassword}
        newPasswordError={newPasswordError}
        isLoggedInChangingPassword={isLoggedInChangingPassword}
        setIsLoggedInChangingPassword={setIsLoggedInChangingPassword}
        loggedInResetNotice={loggedInResetNotice}
        setLoggedInResetNotice={setLoggedInResetNotice}
        isSendingLoggedInReset={isSendingLoggedInReset}
        onSyncWithCloud={() => void syncWithCloud()}
        onSignOut={handleSignOut}
        onAuthSubmit={handleAuthSubmit}
        onRequestPasswordReset={handleRequestPasswordReset}
        onVerifyManualRecovery={handleVerifyManualRecovery}
        onUpdatePassword={handleUpdatePassword}
        onExitPasswordRecovery={exitPasswordRecovery}
        onLoggedInSendReset={handleLoggedInSendReset}
      />

      <SettingsNetworkCard />

      {/* 3. 模型服务与系统凭据管理 */}
      <SettingsModelServiceSection
        currentProvider={currentProvider}
        currentBaseUrl={currentBaseUrl}
        currentAiModel={currentAiModel}
        configuredModels={configuredModels}
        endpointKeys={endpointKeys}
        storageName={storageInfo?.name}
        isKeyLoading={isKeyLoading}
        isKeyPersisted={isKeyPersisted}
        formProvider={formProvider}
        formBaseUrl={formBaseUrl}
        formModel={formModel}
        formApiKey={formApiKey}
        formSupportsImages={formSupportsImages}
        setFormSupportsImages={setFormSupportsImages}
        showApiKey={showApiKey}
        setShowApiKey={setShowApiKey}
        customModelMode={customModelMode}
        setCustomModelMode={setCustomModelMode}
        isSaving={isSaving}
        savedNotice={savedNotice}
        saveMessage={saveMessage}
        testingConnection={testingConnection}
        connectionResult={connectionResult}
        onProviderChange={handleProviderChange}
        onBaseUrlChange={handleBaseUrlChange}
        onApiKeyChange={handleApiKeyChange}
        onClearApiKey={handleClearApiKey}
        onModelValueChange={handleModelValueChange}
        onTestConnection={handleTestConnection}
        onSave={handleSave}
        onLoadConfiguredModel={handleLoadConfiguredModel}
        onRemoveConfiguredModel={removeConfiguredModel}
      />

      {/* 4. 外观、窗口、安全边界、Agent 环境与备份恢复 */}
      <SettingsSystemPreferencesSection
        theme={theme}
        setTheme={setTheme}
        autoStart={autoStart}
        setAutoStart={setAutoStart}
        minimizeToTray={minimizeToTray}
        setMinimizeToTray={setMinimizeToTray}
        aiHealthSharingEnabled={aiHealthSharingEnabled}
        suuntoIsConnected={suuntoConnection.isConnected}
        healthPrivacyError={healthPrivacyError}
        localPersistError={localPersistError}
        onToggleAiHealthSharing={(checked) => {
          const res = setAiHealthSharingEnabled(checked);
          setHealthPrivacyError(res.success ? null : res.error || '保存隐私开关至本机失败');
        }}
        onRetryHealthLocalPersist={() => {
          const res = retryLocalPersist();
          setHealthPrivacyError(res.success ? null : res.error || '重试本地保存失败');
        }}
        agentEnvironmentOpen={agentEnvironmentOpen}
        setAgentEnvironmentOpen={setAgentEnvironmentOpen}
        isRestoringBackup={isRestoringBackup}
        backupNotice={backupNotice}
        onExportLocalBackup={handleExportLocalBackup}
        onRestoreLocalBackupFile={handleRestoreLocalBackupFile}
        currentUserId={currentUserId}
        tasksCount={tasks.length}
      />
    </div>
  );
};
