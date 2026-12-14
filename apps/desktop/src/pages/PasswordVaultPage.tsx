/** 管理密码库页面的锁定、解锁、条目显示和编辑流程。 */

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  KeyRound,
  ShieldCheck,
  Plus,
  Search,
  Lock,
  AlertCircle,
  X,
  Star,
  Globe,
  AppWindow,
  Terminal,
  CreditCard,
  Folder,
  FileArchive,
  ChevronDown,
  Timer,
} from 'lucide-react';
import {
  passwordVaultService,
  VaultItemSummary,
  VaultStatus,
  SaveVaultItemRequest,
  VaultCategory,
  VaultItemCategory,
  VaultSecurityAudit,
} from '@/features/vault/passwordVaultService';
import {
  generatePassword,
  PasswordGeneratorOptions,
  DEFAULT_GENERATOR_OPTIONS,
} from '@/features/vault/passwordGenerator';
import { useAuthStore } from '@/features/auth/authStore';
import { VaultImportDialog } from '@/features/vault/VaultImportDialog';
import { VaultEmailForm } from '@/features/vault/components/VaultEmailForm';
import { VaultLockScreen } from '@/features/vault/components/VaultLockScreen';
import { VaultSecurityAuditBanner } from '@/features/vault/components/VaultSecurityAuditBanner';
import { VaultCredentialRow } from '@/features/vault/components/VaultCredentialRow';
import { resolveVaultBrands } from '@/features/vault/components/VaultPlatformIcon';
import { canSuggestVaultEmail, findVaultBackupEmails, getVaultArchiveKind, getVaultEmailSuggestions, isMissingVaultUsername } from '@/features/vault/vaultEntryDetails';
import {
  VAULT_ITEM_CATEGORY_MAP,
  VaultItemFormData,
  VaultItemModal,
} from '@/features/vault/components/VaultItemModal';
import {
  AppleIconBadge,
  ApplePageHeader,
  AppleSlidingSegmented,
} from '@/design-system';

const CATEGORY_TABS: { id: VaultCategory; label: string; icon: React.ElementType }[] = [
  { id: 'all', label: '全部', icon: KeyRound },
  { id: 'favorites', label: '收藏', icon: Star },
  { id: 'web', label: '网站', icon: Globe },
  { id: 'app', label: '桌面', icon: AppWindow },
  { id: 'dev', label: '开发', icon: Terminal },
  { id: 'finance', label: '金融', icon: CreditCard },
  { id: 'other', label: '其他', icon: Folder },
];

/**
 * M8 密码库板块（macOS Sequoia Passwords App 质感 + 模块化拆分）
 */
export const PasswordVaultPage: React.FC = () => {
  const activeProfileId = useAuthStore((state) => state.user?.id || 'default');
  return <VaultProfilePage key={activeProfileId} activeProfileId={activeProfileId} />;
};

const VaultProfilePage: React.FC<{ activeProfileId: string }> = ({ activeProfileId }) => {
  const [status, setStatus] = useState<VaultStatus>({
    is_locked: true,
    has_master_password: false,
    uses_email_verification: false,
    item_count: 0,
    active_profile_id: activeProfileId,
    auto_lock_timeout_secs: 300,
  });
  const [items, setItems] = useState<VaultItemSummary[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<VaultCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [securityAudit, setSecurityAudit] = useState<VaultSecurityAudit | null>(null);
  const [showAuditDetails, setShowAuditDetails] = useState(false);

  const [masterPasswordInput, setMasterPasswordInput] = useState('');
  const [confirmMasterPasswordInput, setConfirmMasterPasswordInput] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [isSwitchingToEmail, setIsSwitchingToEmail] = useState(false);
  const [profileReady, setProfileReady] = useState(false);
  const useEmailUnlock =
    status.uses_email_verification ||
    (activeProfileId !== 'default' && !status.has_master_password);

  const [revealedPasswords, setRevealedPasswords] = useState<Record<string, string>>({});
  const [loadingPasswordId, setLoadingPasswordId] = useState<string | null>(null);

  const [copiedItemId, setCopiedItemId] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<'username' | 'password' | null>(null);

  const [clipboardCountdown, setClipboardCountdown] = useState<number | null>(null);
  const clipboardTimerRef = useRef<NodeJS.Timeout | null>(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const archiveOpenRef = useRef(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const signedInEmail = useAuthStore(state => state.user?.email);
  const [archiveEmails, setArchiveEmails] = useState<string[]>([]);
  const [archiveEmailStatus, setArchiveEmailStatus] = useState('');
  const archiveEmailRequest = useRef(0);
  const [isReadingArchiveEmails, setIsReadingArchiveEmails] = useState(false);
  const [editingItem, setEditingItem] = useState<VaultItemSummary | null>(null);
  const [formData, setFormData] = useState<VaultItemFormData>({
    title: '',
    url: '',
    username: '',
    password: '',
    notes: '',
    category: 'web',
    is_favorite: false,
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [showPasswordInForm, setShowPasswordInForm] = useState(false);

  const [showGeneratorPanel, setShowGeneratorPanel] = useState(false);
  const [generatorOpts, setGeneratorOpts] =
    useState<PasswordGeneratorOptions>(DEFAULT_GENERATOR_OPTIONS);

  const lastActiveRef = useRef<number>(0);

  const resetArchiveEmails = useCallback(() => {
    archiveEmailRequest.current += 1;
    setArchiveEmails([]);
    setArchiveEmailStatus('');
    setIsReadingArchiveEmails(false);
  }, []);

  const clearClipboardTimer = useCallback(() => {
    if (clipboardTimerRef.current) {
      clearInterval(clipboardTimerRef.current);
      clipboardTimerRef.current = null;
    }
  }, []);

  const purgeClipboard = useCallback(async () => {
    clearClipboardTimer();
    setClipboardCountdown(null);
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText('');
      }
    } catch {
      // ignore
    }
  }, [clearClipboardTimer]);

  const loadSecurityAudit = useCallback(async () => {
    try {
      const audit = await passwordVaultService.getSecurityAudit();
      setSecurityAudit(audit);
    } catch {
      // ignore
    }
  }, []);

  const loadItems = useCallback(async () => {
    try {
      const list = await passwordVaultService.getItems();
      setItems(list);
      setErrorMsg(null);
      void loadSecurityAudit();
    } catch (err: any) {
      setErrorMsg(err.message || '加载密码列表失败');
    }
  }, [loadSecurityAudit]);

  const refreshStatus = useCallback(async (knownStatus?: VaultStatus) => {
    try {
      const s = knownStatus ?? (await passwordVaultService.getStatus());
      setStatus(s);
      if (!s.is_locked) {
        await loadItems();
      } else {
        setItems([]);
        setRevealedPasswords({});
        setSecurityAudit(null);
        archiveOpenRef.current = false;
        setArchiveOpen(false);
        resetArchiveEmails();
        setIsImportOpen(false);
        setIsModalOpen(false);
        setEditingItem(null);
        setFormData((data) => ({ ...data, password: '' }));
        await purgeClipboard();
      }
    } catch (err: any) {
      setErrorMsg(err.message);
    }
  }, [loadItems, purgeClipboard, resetArchiveEmails]);

  const handleLock = useCallback(async () => {
    try {
      await purgeClipboard();
      await passwordVaultService.lock();
      setRevealedPasswords({});
      setIsSwitchingToEmail(false);
      setIsModalOpen(false);
      setFormData({
        title: '',
        url: '',
        username: '',
        password: '',
        notes: '',
        category: 'web',
        is_favorite: false,
      });
      await refreshStatus();
    } catch (err: any) {
      setErrorMsg(err.message);
    }
  }, [purgeClipboard, refreshStatus]);

  useEffect(() => {
    // 初始化空闲计时起点（0 会被空闲判定立即视为超时，必须在挂载时先赋当前时间）
    lastActiveRef.current = Date.now();
    return () => {
      clearClipboardTimer();
    };
  }, [clearClipboardTimer]);

  useEffect(() => {
    let mounted = true;
    const syncProfile = async () => {
      try {
        let s = await passwordVaultService.setActiveProfile(activeProfileId);
        const token = useAuthStore.getState().session?.access_token;
        if (mounted && s.is_locked && s.uses_email_verification && token) {
          s = await passwordVaultService
            .restoreEmailSession(activeProfileId, token)
            .catch(() => s);
        }
        if (mounted) {
          setStatus(s);
          setProfileReady(true);
          setRevealedPasswords({});
          if (!s.is_locked) {
            void loadItems();
          } else {
            setItems([]);
            setSecurityAudit(null);
          }
        }
      } catch (err: any) {
        if (mounted) setErrorMsg(err.message || '切换账号失败');
      }
    };
    void syncProfile();
    return () => {
      mounted = false;
    };
  }, [activeProfileId, loadItems]);

  useEffect(() => {
    if (status.is_locked) return;
    if (status.uses_email_verification) {
      let active = true;
      const checkDeadline = async () => {
        const current = await passwordVaultService.getStatus().catch(() => null);
        if (active && current?.is_locked) await refreshStatus(current);
      };
      const interval = window.setInterval(checkDeadline, 15000);
      window.addEventListener('focus', checkDeadline);
      return () => {
        active = false;
        window.clearInterval(interval);
        window.removeEventListener('focus', checkDeadline);
      };
    }
    let lastHeartbeat = 0;
    const handleActivity = () => {
      const now = Date.now();
      if (status.is_locked) return;
      if (now - lastActiveRef.current >= status.auto_lock_timeout_secs * 1000) {
        void handleLock();
        return;
      }
      lastActiveRef.current = now;
      if (now - lastHeartbeat >= 1000) {
        lastHeartbeat = now;
        passwordVaultService.heartbeat().catch(() => {});
      }
    };

    window.addEventListener('mousemove', handleActivity);
    window.addEventListener('keydown', handleActivity);
    window.addEventListener('click', handleActivity);

    const interval = setInterval(() => {
      if (!status.is_locked && status.auto_lock_timeout_secs > 0) {
        const idleSecs = (Date.now() - lastActiveRef.current) / 1000;
        if (idleSecs >= status.auto_lock_timeout_secs) {
          void handleLock();
        }
      }
    }, 15000);

    return () => {
      window.removeEventListener('mousemove', handleActivity);
      window.removeEventListener('keydown', handleActivity);
      window.removeEventListener('click', handleActivity);
      clearInterval(interval);
    };
  }, [status.is_locked, status.uses_email_verification, status.auto_lock_timeout_secs, handleLock, refreshStatus]);

  const handleUnlockOrSetup = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setUnlockError(null);
    setIsUnlocking(true);

    try {
      if (!status.has_master_password) {
        if (Array.from(masterPasswordInput.trim()).length < 15) {
          setUnlockError('请设置至少 15 个字符的主密码（首尾空格不计入长度）');
          setIsUnlocking(false);
          return;
        }
        if (masterPasswordInput !== confirmMasterPasswordInput) {
          setUnlockError('两次输入的密码不一致，请仔细核对');
          setIsUnlocking(false);
          return;
        }
        await passwordVaultService.setupMasterPassword(masterPasswordInput);
      } else {
        if (!masterPasswordInput.trim()) {
          setUnlockError('请输入密码库主密码');
          setIsUnlocking(false);
          return;
        }
        await passwordVaultService.unlock(masterPasswordInput);
      }

      setMasterPasswordInput('');
      setConfirmMasterPasswordInput('');
      lastActiveRef.current = Date.now();
      await refreshStatus();
    } catch (err: any) {
      setUnlockError(err.message || '操作失败，请重试');
    } finally {
      setIsUnlocking(false);
    }
  };

  const handleOpenAddModal = () => {
    setEditingItem(null);
    setFormData({
      title: '',
      url: '',
      username: '',
      password: '',
      notes: '',
      category: (selectedCategory !== 'all' && selectedCategory !== 'favorites'
        ? selectedCategory
        : 'web') as VaultItemCategory,
      is_favorite: selectedCategory === 'favorites',
    });
    setFormError(null);
    setShowPasswordInForm(false);
    setShowGeneratorPanel(false);
    setIsModalOpen(true);
  };

  const handleOpenEditModal = async (item: VaultItemSummary) => {
    resetArchiveEmails();
    setEditingItem(item);
    setFormError(null);
    setShowPasswordInForm(false);
    setShowGeneratorPanel(false);

    try {
      const existingPassword = await passwordVaultService.getPassword(item.id);
      setFormData({
        title: item.title,
        url: item.url,
        username: isMissingVaultUsername(item.username) ? '' : item.username,
        password: existingPassword,
        notes: item.notes,
        category: (item.category || 'web') as VaultItemCategory,
        is_favorite: Boolean(item.is_favorite),
      });
      setIsModalOpen(true);
    } catch (err: any) {
      setErrorMsg(`读取条目密码失败：${err.message}`);
    }
  };

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!formData.title.trim()) {
      setFormError('请输入网站或应用名称');
      return;
    }
    if (!formData.password) {
      setFormError('请输入或生成密码');
      return;
    }

    setIsSaving(true);
    try {
      const payload: SaveVaultItemRequest = {
        id: editingItem?.id,
        title: formData.title.trim(),
        url: formData.url.trim(),
        username: formData.username.trim() || '备录未注明账号',
        password: formData.password,
        notes: formData.notes.trim(),
        category: formData.category,
        is_favorite: formData.is_favorite,
      };

      await passwordVaultService.saveItem(payload);
      setIsModalOpen(false);
      resetArchiveEmails();
      await loadItems();
      await refreshStatus();
    } catch (err: any) {
      setFormError(err.message || '保存失败，请检查后重试');
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleFavorite = async (itemId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    try {
      const updated = await passwordVaultService.toggleFavorite(itemId);
      setItems((prev) =>
        prev.map((it) => (it.id === itemId ? { ...it, is_favorite: updated } : it))
      );
    } catch (err: any) {
      setErrorMsg(`更新收藏状态失败: ${err.message}`);
    }
  };

  const handleDeleteItem = async (item: VaultItemSummary) => {
    if (
      !window.confirm(
        `确定要删除「${item.title}」的密码凭据吗？删除后将同时从系统凭据管理器中清除，无法撤销。`
      )
    ) {
      return;
    }

    try {
      await passwordVaultService.deleteItem(item.id);
      await loadItems();
      await refreshStatus();
    } catch (err: any) {
      setErrorMsg(`删除失败：${err.message}`);
    }
  };

  const handleToggleReveal = async (itemId: string) => {
    const item = items.find(entry => entry.id === itemId);
    const fromArchive = !!item && !!getVaultArchiveKind(item);
    if (revealedPasswords[itemId]) {
      setRevealedPasswords((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
      return;
    }

    setLoadingPasswordId(itemId);
    try {
      const pwd = await passwordVaultService.getPassword(itemId);
      if (!fromArchive || archiveOpenRef.current) setRevealedPasswords((prev) => ({ ...prev, [itemId]: pwd }));
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setLoadingPasswordId(null);
    }
  };

  const handleCopyPassword = async (itemId: string) => {
    try {
      await passwordVaultService.copyPassword(itemId);
      setCopiedItemId(itemId);
      setCopiedField('password');
      setTimeout(() => {
        setCopiedItemId(null);
        setCopiedField(null);
      }, 2500);

      clearClipboardTimer();
      setClipboardCountdown(30);

      clipboardTimerRef.current = setInterval(() => {
        setClipboardCountdown((prev) => {
          if (prev === null || prev <= 1) {
            clearClipboardTimer();
            if (typeof navigator !== 'undefined' && navigator.clipboard) {
              navigator.clipboard.writeText('').catch(() => {});
            }
            return null;
          }
          return prev - 1;
        });
      }, 1000);
    } catch (err: any) {
      setErrorMsg(`复制密码失败：${err.message}`);
    }
  };

  const handleCopyUsername = async (itemId: string, username: string) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(username);
      }
      setCopiedItemId(itemId);
      setCopiedField('username');
      setTimeout(() => {
        setCopiedItemId(null);
        setCopiedField(null);
      }, 2000);
    } catch (err: any) {
      setErrorMsg(`复制账号失败：${err.message}`);
    }
  };

  const handleQuickGeneratePassword = () => {
    const pwd = generatePassword(generatorOpts);
    setFormData((prev) => ({ ...prev, password: pwd }));
    setShowPasswordInForm(true);
  };

  const { archiveItems, credentialItems } = useMemo(() => {
    const archives: VaultItemSummary[] = [];
    const credentials: VaultItemSummary[] = [];
    for (const item of items) (getVaultArchiveKind(item) ? archives : credentials).push(item);
    return { archiveItems: archives, credentialItems: credentials };
  }, [items]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {
      all: credentialItems.length,
      favorites: credentialItems.filter((it) => it.is_favorite).length,
      web: 0,
      app: 0,
      dev: 0,
      finance: 0,
      other: 0,
    };
    credentialItems.forEach((it) => {
      const cat = it.category || 'web';
      counts[cat] = (counts[cat] || 0) + 1;
    });
    return counts;
  }, [credentialItems]);

  const query = searchQuery.trim().toLowerCase();
  const { filteredArchiveItems, filteredItems } = useMemo(() => {
    function matchesSearch(item: VaultItemSummary) {
      return !query || [item.title, item.username, item.url, item.notes, ...resolveVaultBrands(item).map(brand => brand.name)]
        .some(field => field.toLowerCase().includes(query));
    }

    return {
      filteredArchiveItems: archiveItems.filter(matchesSearch),
      filteredItems: credentialItems
        .filter(item => {
          if (selectedCategory === 'favorites') return item.is_favorite;
          return selectedCategory === 'all' || (item.category || 'web') === selectedCategory;
        })
        .filter(matchesSearch)
        .sort((a, b) => Number(b.is_favorite) - Number(a.is_favorite) || b.updated_at - a.updated_at),
    };
  }, [archiveItems, credentialItems, query, selectedCategory]);

  const emailSuggestions = useMemo(
    () => getVaultEmailSuggestions(editingItem, [signedInEmail, ...credentialItems.map(item => item.username), ...archiveEmails]),
    [editingItem, credentialItems, signedInEmail, archiveEmails],
  );

  const documentArchives = archiveItems.filter(item => getVaultArchiveKind(item) === 'document');
  async function readArchiveEmails() {
    const request = ++archiveEmailRequest.current;
    setIsReadingArchiveEmails(true);
    setArchiveEmailStatus('');
    try {
      const addresses: string[] = [];
      for (const archive of documentArchives) {
        addresses.push(...findVaultBackupEmails(await passwordVaultService.getPassword(archive.id)));
        if (archiveEmailRequest.current !== request) return;
      }
      setArchiveEmails(addresses);
      if (addresses.length === 0) setArchiveEmailStatus('原文里未找到 163 或 Gmail 地址');
    } catch {
      if (archiveEmailRequest.current === request) setArchiveEmailStatus('暂时无法读取原文备录');
    } finally {
      if (archiveEmailRequest.current === request) setIsReadingArchiveEmails(false);
    }
  }

  const archiveGroups = [
    { label: '原文', items: filteredArchiveItems.filter(item => getVaultArchiveKind(item) === 'document') },
    { label: '图片识别', items: filteredArchiveItems.filter(item => getVaultArchiveKind(item) === 'image') },
  ];

  function toggleArchive() {
    const nextOpen = !archiveOpenRef.current;
    archiveOpenRef.current = nextOpen;
    setArchiveOpen(nextOpen);
    if (!nextOpen) {
      const archiveIds = new Set(archiveItems.map(item => item.id));
      setRevealedPasswords(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => !archiveIds.has(id))));
    }
  }

  function renderCredentialRow(item: VaultItemSummary) {
    return (
      <VaultCredentialRow
        key={item.id}
        item={item}
        copiedField={copiedItemId === item.id ? copiedField : null}
        revealedSecret={revealedPasswords[item.id]}
        isLoadingSecret={loadingPasswordId === item.id}
        onToggleFavorite={handleToggleFavorite}
        onEdit={handleOpenEditModal}
        onDelete={handleDeleteItem}
        onCopyUsername={handleCopyUsername}
        onToggleReveal={handleToggleReveal}
        onCopyPassword={handleCopyPassword}
      />
    );
  }

  return (
    <div className="v3-page max-w-6xl mx-auto space-y-5 pb-10 text-foreground min-w-0">
      <ApplePageHeader
        title="密码库"
        eyebrow={
          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/12 text-emerald-700 dark:text-emerald-400">
            Windows 凭据保护 · 本机物理隔离
          </span>
        }
        subtitle="密码仅加密存储于 Windows 系统级安全凭据库中，绝不进入 SQLite、云端、日志或 AI 上下文"
        actions={
          !status.is_locked ? (
            <>
              <button
                type="button"
                onClick={() => setIsImportOpen(true)}
                className="apple-pressable h-8 rounded-[10px] border border-border bg-card px-3 text-xs font-medium hover:bg-surface-subtle transition"
              >
                批量导入
              </button>
              <button
                type="button"
                onClick={handleOpenAddModal}
                className="apple-pressable inline-flex items-center gap-1.5 h-8 px-3.5 rounded-[10px] font-semibold text-[12.5px] bg-primary text-primary-foreground shadow-sm transition"
              >
                <Plus className="w-4 h-4" />
                新增密码
              </button>
              <button
                type="button"
                onClick={() => void handleLock()}
                className="apple-pressable inline-flex items-center gap-1.5 h-8 px-3 rounded-[10px] text-xs font-medium border border-border bg-card hover:bg-surface-subtle transition"
                title="立即锁定密码库"
              >
                <Lock className="w-3.5 h-3.5 text-muted-foreground" />
                锁定
              </button>
            </>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400 font-semibold px-3 py-1 bg-amber-500/12 rounded-full">
              <Lock className="w-3.5 h-3.5" />
              已锁定状态
            </span>
          )
        }
      />

      {clipboardCountdown !== null && (
        <div className="p-3 rounded-[14px] bg-amber-500/12 border border-amber-500/30 flex items-center justify-between text-xs text-amber-800 dark:text-amber-300">
          <div className="flex items-center gap-2">
            <Timer className="w-4 h-4 animate-pulse text-amber-600 dark:text-amber-400" />
            <span>
              <strong>安全防泄露：</strong>密码已复制，将在 <strong>{clipboardCountdown} 秒</strong>{' '}
              后自动从系统剪贴板彻底清空
            </span>
          </div>
          <button
            type="button"
            onClick={() => void purgeClipboard()}
            className="apple-pressable px-2.5 py-1 rounded-[8px] font-semibold text-[11px] bg-amber-500/20 hover:bg-amber-500/30 text-amber-900 dark:text-amber-200 transition"
          >
            立即清空剪贴板
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="p-4 rounded-[14px] bg-destructive/10 border border-destructive/25 text-destructive flex items-start justify-between gap-3 text-xs">
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button onClick={() => setErrorMsg(null)} className="opacity-70 hover:opacity-100">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {!profileReady ? (
        <p role="status" className="py-12 text-center text-sm text-muted-foreground">
          正在加载密码库…
        </p>
      ) : status.is_locked ? (
        <VaultLockScreen
          useEmailUnlock={useEmailUnlock}
          hasMasterPassword={status.has_master_password}
          masterPasswordInput={masterPasswordInput}
          confirmMasterPasswordInput={confirmMasterPasswordInput}
          unlockError={unlockError}
          isUnlocking={isUnlocking}
          onChangeMasterPassword={setMasterPasswordInput}
          onChangeConfirmPassword={setConfirmMasterPasswordInput}
          onSubmitMasterPassword={handleUnlockOrSetup}
          onEmailVerified={() => refreshStatus()}
        />
      ) : (
        <div className="flex flex-col gap-5">
          {securityAudit && items.length > 0 && (
            <VaultSecurityAuditBanner
              securityAudit={securityAudit}
              items={items}
              showDetails={showAuditDetails}
              onToggleDetails={() => setShowAuditDetails(!showAuditDetails)}
              onFixItem={(item) => void handleOpenEditModal(item)}
            />
          )}

          {filteredArchiveItems.length > 0 && (
            <section aria-label="导入备录" className="rounded-xl border border-border/65 bg-card">
              <button
                type="button"
                aria-expanded={archiveOpen}
                aria-controls="vault-imported-archives"
                onClick={toggleArchive}
                className="flex min-h-16 w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-foreground/[0.025]"
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-[10px] bg-primary/10 text-primary">
                  <FileArchive className="size-5" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-semibold leading-[22px]">导入备录</span>
                  <span className="block text-[13px] leading-5 text-muted-foreground">
                    {archiveGroups.map(group => group.items.length ? group.label + ' ' + group.items.length : '').filter(Boolean).join(' · ')}
                  </span>
                </span>
                <ChevronDown className={'size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ' + (archiveOpen ? 'rotate-180' : '')} aria-hidden="true" />
              </button>
              <div id="vault-imported-archives" hidden={!archiveOpen}>
                {archiveOpen && archiveGroups.filter(group => group.items.length > 0).map(group => (
                  <div key={group.label} className="border-t border-border/60">
                    <h3 className="px-4 pb-1 pt-3 text-[13px] font-medium text-muted-foreground">{group.label}</h3>
                    <ul aria-label={group.label + '备录'} className="divide-y divide-border/60">
                      {group.items.map(renderCredentialRow)}
                    </ul>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Apple GSAP 弹性滑块分类栏 */}
          <div data-gsap-item className="overflow-x-auto pb-1">
            <AppleSlidingSegmented
              ariaLabel="凭据分类筛选"
              value={selectedCategory}
              onChange={setSelectedCategory}
              options={CATEGORY_TABS.map((tab) => ({
                value: tab.id,
                label: tab.label,
                icon: tab.icon,
                badge: categoryCounts[tab.id] ?? 0,
              }))}
            />
          </div>

          <div
            data-gsap-item
            className="apple-bento-card flex flex-wrap items-center justify-between gap-4 p-4"
          >
            <div className="relative flex-1 min-w-[240px]">
              <Search className="w-4 h-4 text-muted-foreground absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索网站名称、登录地址、账号或备注..."
                className="w-full pl-9 pr-4 py-2 rounded-[10px] border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary/35 transition"
              />
            </div>

            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span>
                共 <strong className="text-foreground">{filteredItems.length}</strong> 条安全凭据
              </span>
              <span className="w-1 h-1 rounded-full bg-border" />
              <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                <ShieldCheck className="w-3.5 h-3.5" />
                {status.uses_email_verification ? '已解锁 · 一周内随机重新验证' : '已解锁 · 空闲保护生效中'}
              </span>
            </div>
          </div>

          {activeProfileId !== 'default' && status.has_master_password && (
            <div className="apple-bento-card p-4 space-y-3">
              <button
                type="button"
                className="text-xs font-semibold text-primary hover:underline"
                aria-expanded={isSwitchingToEmail}
                onClick={() => setIsSwitchingToEmail((open) => !open)}
              >
                {isSwitchingToEmail ? '收起' : '改用邮箱验证解锁'}
              </button>
              {isSwitchingToEmail && (
                <VaultEmailForm
                  onVerified={async () => {
                    setIsSwitchingToEmail(false);
                    await refreshStatus();
                  }}
                />
              )}
            </div>
          )}

          {filteredItems.length === 0 ? (
            <div className="apple-bento-card p-12 text-center flex flex-col items-center justify-center">
              <AppleIconBadge
                icon={KeyRound}
                gradient="linear-gradient(180deg, #8E8E93 0%, #636366 100%)"
                size="lg"
                className="mb-3"
              />
              <h3 className="font-semibold text-foreground mb-1">
                {searchQuery || selectedCategory !== 'all' ? '未找到匹配的密码条目' : '密码库目前为空'}
              </h3>
              <p className="text-xs text-muted-foreground max-w-sm mb-4">
                {searchQuery || selectedCategory !== 'all'
                  ? '请尝试更换分类或关键词查看其他条目'
                  : '您可以点击下方按钮录入第一个安全凭据，密码将加密存储于 Windows 凭据管理器中。'}
              </p>
              {!searchQuery && selectedCategory === 'all' && (
                <button
                  type="button"
                  onClick={handleOpenAddModal}
                  className="apple-pressable inline-flex items-center gap-1.5 h-8 px-3.5 rounded-[10px] font-semibold text-xs bg-primary text-primary-foreground shadow-sm transition"
                >
                  <Plus className="w-4 h-4" />
                  新增第一个密码
                </button>
              )}
            </div>
          ) : (
            <ul aria-label="密码条目" className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/65 bg-card">
              {filteredItems.map(renderCredentialRow)}
            </ul>
          )}
        </div>
      )}

      {isImportOpen && !status.is_locked && (
        <VaultImportDialog
          profileId={activeProfileId}
          categoryLabels={VAULT_ITEM_CATEGORY_MAP}
          onClose={() => setIsImportOpen(false)}
          onImported={() => refreshStatus()}
          onPasteConsumed={purgeClipboard}
        />
      )}

      <VaultItemModal
        isOpen={isModalOpen}
        editingItem={editingItem}
        emailSuggestions={emailSuggestions}
        archiveEmailStatus={archiveEmailStatus}
        isReadingArchiveEmails={isReadingArchiveEmails}
        onReadArchiveEmails={canSuggestVaultEmail(editingItem) && documentArchives.length > 0 ? readArchiveEmails : undefined}
        formData={formData}
        formError={formError}
        isSaving={isSaving}
        showPasswordInForm={showPasswordInForm}
        showGeneratorPanel={showGeneratorPanel}
        generatorOpts={generatorOpts}
        onClose={() => {
          setIsModalOpen(false);
          resetArchiveEmails();
        }}
        onSave={handleSaveItem}
        onChangeForm={setFormData}
        onToggleShowPassword={() => setShowPasswordInForm(!showPasswordInForm)}
        onToggleGenerator={() => setShowGeneratorPanel(!showGeneratorPanel)}
        onChangeGeneratorOpts={setGeneratorOpts}
        onQuickGenerate={handleQuickGeneratePassword}
      />
    </div>
  );
};

export default PasswordVaultPage;
