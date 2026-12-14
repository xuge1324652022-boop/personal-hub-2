/** 展示证件和签证台账，并提供查看、筛选及编辑入口。 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookMarked,
  Check,
  Copy,
  Edit2,
  Eye,
  EyeOff,
  Lock,
  Plane,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Stamp,
  Trash2,
} from 'lucide-react';
import type {
  PassportDocumentType,
  PassportRecord,
  SavePassportInput,
  SaveVisaInput,
  TravelBackupScanStatus,
  TravelEncryptionProvider,
  TravelLegacyBackupItem,
  TravelSessionAuthMode,
  VisaRecord,
} from '@personal-hub/contracts';
import { AppleBentoCard, AppleSlidingSegmented, type SegmentedOption } from '@/design-system';
import {
  computePassportValidity,
  computeVisaValidity,
  PASSPORT_DOC_TYPE_LABELS,
  VISA_CATEGORY_LABELS,
  VISA_ENTRY_TYPE_LABELS,
  type EffectiveVisaStatus,
} from '../travelAnalytics';
import { getTravelClientSessionEpoch } from '../travelRepository';
import { PassportEditorModal, VisaEditorModal } from './PassportVisaEditorModal';
import './ProfilePassportVisaSection.css';

type VisaFilterKey = 'all' | 'active' | 'not_yet_active' | 'expiring_soon' | 'expired';

const VISA_FILTER_OPTIONS: SegmentedOption<VisaFilterKey>[] = [
  { value: 'all', label: '全部' },
  { value: 'active', label: '有效中' },
  { value: 'not_yet_active', label: '未生效' },
  { value: 'expiring_soon', label: '即将到期' },
  { value: 'expired', label: '已过期' },
];

const PASSPORT_BAND_COLORS: Record<PassportDocumentType, string> = {
  ordinary_passport: '#511e28',
  hk_macao_pass: '#203952',
  taiwan_pass: '#483255',
  other: '#294238',
};

const AUTO_REMASK_MS = 30_000;

interface ProfilePassportVisaSectionProps {
  profileId: string;
  authMode: TravelSessionAuthMode;
  sessionEpoch?: number;
  passports: PassportRecord[];
  visas: VisaRecord[];
  encryptionProvider: TravelEncryptionProvider;
  documentsWritable: boolean;
  legacyScrubPending?: boolean;
  legacyScrubError?: string | null;
  legacyBackupScanStatus?: TravelBackupScanStatus;
  legacyBackupScanMessage?: string | null;
  legacyBackups?: TravelLegacyBackupItem[];
  sessionAuthError?: string | null;
  defaultHolderZh: string;
  defaultHolderEn: string;
  onSavePassport: (input: SavePassportInput) => Promise<void>;
  onRevealPassportNumber: (id: string) => Promise<string>;
  onDeletePassport: (id: string) => Promise<void>;
  onSaveVisa: (input: SaveVisaInput) => Promise<void>;
  onRevealVisaNumber: (id: string) => Promise<string | null>;
  onDeleteVisa: (id: string) => Promise<void>;
  onRetryLegacyScrub?: () => Promise<void>;
  onShredLegacyBackup?: (fileName: string, expectedSha256: string) => Promise<void>;
  onRetryAuth?: () => Promise<void>;
}

/**
 * 个人主页 · 护照与签证全生命周期安全记录模块
 * - Windows DPAPI 加密存储，列表数据不含任何明文证件号；
 * - 账号分区由 Rust 后端独立向固定受信任服务验签绑定，切号/退出按世代立即撤销并丢弃迟到结果；
 * - 显隐/复制按需向后端单条解密，且 30 秒自动重新遮挡、切号立即清空内存明文；
 * - 旧明文迁移/无标记库清理未实证完成时阻断证件录入；历史备份显式区分三态并仅作文件级清理。
 */
export const ProfilePassportVisaSection: React.FC<ProfilePassportVisaSectionProps> = ({
  profileId,
  authMode,
  sessionEpoch = 0,
  passports,
  visas,
  encryptionProvider,
  documentsWritable,
  legacyScrubPending = false,
  legacyScrubError = null,
  legacyBackupScanStatus = 'none_found',
  legacyBackupScanMessage = null,
  legacyBackups = [],
  sessionAuthError = null,
  defaultHolderZh,
  defaultHolderEn,
  onSavePassport,
  onRevealPassportNumber,
  onDeletePassport,
  onSaveVisa,
  onRevealVisaNumber,
  onDeleteVisa,
  onRetryLegacyScrub,
  onShredLegacyBackup,
  onRetryAuth,
}) => {
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, string>>({});
  const [busyRevealId, setBusyRevealId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [retryingScrub, setRetryingScrub] = useState(false);
  const [confirmShredFile, setConfirmShredFile] = useState<string | null>(null);
  const [shreddingFile, setShreddingFile] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [visaFilter, setVisaFilter] = useState<VisaFilterKey>('all');
  const timersRef = useRef<Map<string, number>>(new Map());
  const sessionVersionRef = useRef(0);

  const [passportModalOpen, setPassportModalOpen] = useState(false);
  const [editingPassport, setEditingPassport] = useState<PassportRecord | null>(null);
  const [visaModalOpen, setVisaModalOpen] = useState(false);
  const [editingVisa, setEditingVisa] = useState<VisaRecord | null>(null);

  const sessionKey = `${profileId ?? ''}|${authMode}|${sessionEpoch}`;
  const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);

  // 切换账号、会话世代变更时，立即在同一帧擦除全部内存明文与弹窗状态
  if (prevSessionKey !== sessionKey) {
    setPrevSessionKey(sessionKey);
    setRevealedSecrets({});
    setCopiedId(null);
    setActionError(null);
    setConfirmShredFile(null);
    setPassportModalOpen(false);
    setVisaModalOpen(false);
  }

  // 切换账号、会话世代变更或组件卸载时，立即递增本地世代并清理定时器，丢弃所有在途异步回执
  useEffect(() => {
    const timers = timersRef.current;
    sessionVersionRef.current += 1;
    for (const timer of timers.values()) {
      window.clearTimeout(timer);
    }
    timers.clear();

    return () => {
      sessionVersionRef.current += 1;
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, [profileId, authMode, sessionEpoch]);

  const scheduleAutoRemask = (key: string) => {
    const prev = timersRef.current.get(key);
    if (prev !== undefined) window.clearTimeout(prev);
    const handle = window.setTimeout(() => {
      setRevealedSecrets((cur) => {
        if (!(key in cur)) return cur;
        const next = { ...cur };
        delete next[key];
        return next;
      });
      timersRef.current.delete(key);
    }, AUTO_REMASK_MS);
    timersRef.current.set(key, handle);
  };

  const clearRevealedKey = (key: string) => {
    const prev = timersRef.current.get(key);
    if (prev !== undefined) {
      window.clearTimeout(prev);
      timersRef.current.delete(key);
    }
    setRevealedSecrets((cur) => {
      if (!(key in cur)) return cur;
      const next = { ...cur };
      delete next[key];
      return next;
    });
  };

  const handleToggleRevealPassport = async (id: string) => {
    if (sessionAuthError) return;
    const key = `passport:${id}`;
    if (key in revealedSecrets) {
      clearRevealedKey(key);
      return;
    }
    const capturedVersion = sessionVersionRef.current;
    const capturedClientEpoch = getTravelClientSessionEpoch();
    setBusyRevealId(key);
    setActionError(null);
    try {
      const plain = await onRevealPassportNumber(id);
      if (
        capturedVersion !== sessionVersionRef.current ||
        capturedClientEpoch !== getTravelClientSessionEpoch()
      ) {
        return;
      }
      setRevealedSecrets((cur) => ({ ...cur, [key]: plain }));
      scheduleAutoRemask(key);
    } catch (err) {
      if (capturedVersion === sessionVersionRef.current) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (capturedVersion === sessionVersionRef.current) {
        setBusyRevealId(null);
      }
    }
  };

  const handleCopyPassport = async (id: string) => {
    if (sessionAuthError) return;
    const key = `passport:${id}`;
    const capturedVersion = sessionVersionRef.current;
    const capturedClientEpoch = getTravelClientSessionEpoch();
    setActionError(null);
    try {
      const plain = await onRevealPassportNumber(id);
      if (
        capturedVersion !== sessionVersionRef.current ||
        capturedClientEpoch !== getTravelClientSessionEpoch()
      ) {
        return;
      }
      await navigator.clipboard.writeText(plain);
      if (capturedVersion !== sessionVersionRef.current) return;
      setCopiedId(key);
      window.setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1800);
    } catch (err) {
      if (capturedVersion === sessionVersionRef.current) {
        setActionError(err instanceof Error ? err.message : '复制护照号失败');
      }
    }
  };

  const handleToggleRevealVisa = async (id: string) => {
    if (sessionAuthError) return;
    const key = `visa:${id}`;
    if (key in revealedSecrets) {
      clearRevealedKey(key);
      return;
    }
    const capturedVersion = sessionVersionRef.current;
    const capturedClientEpoch = getTravelClientSessionEpoch();
    setBusyRevealId(key);
    setActionError(null);
    try {
      const plain = await onRevealVisaNumber(id);
      if (
        capturedVersion !== sessionVersionRef.current ||
        capturedClientEpoch !== getTravelClientSessionEpoch()
      ) {
        return;
      }
      if (plain) {
        setRevealedSecrets((cur) => ({ ...cur, [key]: plain }));
        scheduleAutoRemask(key);
      }
    } catch (err) {
      if (capturedVersion === sessionVersionRef.current) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (capturedVersion === sessionVersionRef.current) {
        setBusyRevealId(null);
      }
    }
  };

  const handleCopyVisa = async (id: string) => {
    if (sessionAuthError) return;
    const key = `visa:${id}`;
    const capturedVersion = sessionVersionRef.current;
    const capturedClientEpoch = getTravelClientSessionEpoch();
    setActionError(null);
    try {
      const plain = await onRevealVisaNumber(id);
      if (
        !plain ||
        capturedVersion !== sessionVersionRef.current ||
        capturedClientEpoch !== getTravelClientSessionEpoch()
      ) {
        return;
      }
      await navigator.clipboard.writeText(plain);
      if (capturedVersion !== sessionVersionRef.current) return;
      setCopiedId(key);
      window.setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1800);
    } catch (err) {
      if (capturedVersion === sessionVersionRef.current) {
        setActionError(err instanceof Error ? err.message : '复制签证号失败');
      }
    }
  };

  const passportMap = useMemo(() => {
    const m = new Map<string, PassportRecord>();
    for (const p of passports) m.set(p.id, p);
    return m;
  }, [passports]);

  const enrichedVisas = useMemo(
    () =>
      visas.map((v) => ({
        visa: v,
        validity: computeVisaValidity(v),
      })),
    [visas]
  );

  const filteredVisas = useMemo(() => {
    if (visaFilter === 'all') return enrichedVisas;
    return enrichedVisas.filter(({ validity }) => {
      if (visaFilter === 'active') {
        return validity.effectiveStatus === 'active' || validity.effectiveStatus === 'expiring_soon';
      }
      if (visaFilter === 'not_yet_active') {
        return validity.effectiveStatus === 'not_yet_active';
      }
      if (visaFilter === 'expiring_soon') {
        return validity.effectiveStatus === 'expiring_soon';
      }
      return validity.effectiveStatus === 'expired' || validity.effectiveStatus === 'cancelled';
    });
  }, [enrichedVisas, visaFilter]);

  const activeVisaCount = useMemo(
    () =>
      enrichedVisas.filter(
        ({ validity }) =>
          validity.effectiveStatus === 'active' || validity.effectiveStatus === 'expiring_soon'
      ).length,
    [enrichedVisas]
  );

  const statusBadgeClass = (st: EffectiveVisaStatus): string => {
    switch (st) {
      case 'active':
        return 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/25';
      case 'expiring_soon':
        return 'bg-amber-500/14 text-amber-800 dark:text-amber-300 border-amber-500/30';
      case 'not_yet_active':
        return 'bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/25';
      case 'pending':
        return 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border-indigo-500/25';
      default:
        return 'bg-foreground/[0.06] text-muted-foreground border-border';
    }
  };

  return (
    <section
      data-gsap-item
      data-testid="profile-passport-visa-section"
      aria-labelledby="profile-passport-visa-heading"
      className="mt-6 travel-document-register"
    >
      <AppleBentoCard padding="md" className="space-y-6">
        {/* 头部总览与新建按钮 */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-border/70">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <BookMarked className="w-4 h-4 text-rose-700 dark:text-rose-400" />
              <h2
                id="profile-passport-visa-heading"
                className="text-[16px] font-semibold tracking-tight text-foreground"
              >
                旅行证件
              </h2>
              <span
                data-testid="travel-encryption-badge"
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium border ${
                  encryptionProvider === 'windows_dpapi' && !legacyScrubPending && !sessionAuthError
                    ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-400'
                    : 'bg-amber-500/10 border-amber-500/25 text-amber-700 dark:text-amber-300'
                }`}
              >
                <Lock className="w-2.5 h-2.5" />
                {sessionAuthError
                  ? '账号验证失败'
                  : legacyScrubPending
                  ? '正在保护旧版数据'
                  : encryptionProvider !== 'windows_dpapi'
                  ? '只读预览'
                  : authMode === 'verified_account'
                  ? '本机加密'
                  : '离线加密'}
              </span>
            </div>
            <p className="travel-document-summary">
              {authMode === 'local_offline' && '离线档案 · '}
              {passports.length} 本证件 · {activeVisaCount} 份有效签证
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="travel-add-passport-btn"
              disabled={!documentsWritable || Boolean(sessionAuthError) || legacyScrubPending}
              onClick={() => {
                setEditingPassport(null);
                setPassportModalOpen(true);
              }}
              className="apple-pressable h-8 inline-flex items-center gap-1.5 px-3 rounded-[10px] border border-border bg-card hover:bg-surface-subtle text-foreground text-xs font-medium transition disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Plus className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
              <span>添加证件</span>
            </button>

            <button
              type="button"
              data-testid="travel-add-visa-btn"
              disabled={!documentsWritable || Boolean(sessionAuthError) || legacyScrubPending}
              onClick={() => {
                setEditingVisa(null);
                setVisaModalOpen(true);
              }}
              className="apple-pressable h-8 inline-flex items-center gap-1.5 px-3.5 rounded-[10px] bg-primary text-primary-foreground text-xs font-semibold shadow-xs transition disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>添加签证</span>
            </button>
          </div>
        </div>

        {sessionAuthError && (
          <div
            data-testid="travel-auth-blocked-guard"
            className="rounded-[13px] px-3.5 py-3 bg-rose-500/10 border border-rose-500/30 text-rose-800 dark:text-rose-300 text-xs flex flex-wrap items-start justify-between gap-2.5"
          >
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-semibold">后端账号身份校验未通过，已阻断证件访问与解密</div>
                <div className="text-[11.5px] opacity-90">{sessionAuthError}</div>
              </div>
            </div>
            {onRetryAuth && (
              <button
                type="button"
                data-testid="travel-retry-auth-btn"
                onClick={() => {
                  setActionError(null);
                  void onRetryAuth();
                }}
                className="apple-pressable h-7 px-2.5 rounded-[8px] border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 text-xs font-medium"
              >
                重新校验登录态
              </button>
            )}
          </div>
        )}

        {legacyScrubPending && (
          <div
            data-testid="travel-legacy-scrub-guard"
            className="rounded-[13px] px-3.5 py-3 bg-rose-500/10 border border-rose-500/30 text-rose-800 dark:text-rose-300 text-xs flex flex-wrap items-start justify-between gap-2.5"
          >
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-semibold">旧版明文数据页清理尚未实证完成，已暂停新增/编辑证件</div>
                <div className="text-[11.5px] opacity-90">
                  {legacyScrubError || '数据库整理（VACUUM）或 WAL 截断被并发锁阻塞，请关闭占用后重试清理。'}
                </div>
              </div>
            </div>
            {onRetryLegacyScrub && (
              <button
                type="button"
                data-testid="travel-retry-scrub-btn"
                disabled={retryingScrub}
                onClick={async () => {
                  setRetryingScrub(true);
                  setActionError(null);
                  try {
                    await onRetryLegacyScrub();
                  } catch (err) {
                    setActionError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setRetryingScrub(false);
                  }
                }}
                className="apple-pressable h-7 px-2.5 rounded-[8px] border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 text-xs font-medium disabled:opacity-50"
              >
                {retryingScrub ? '正在重试清理…' : '重试清理旧明文'}
              </button>
            )}
          </div>
        )}

        {!documentsWritable && !sessionAuthError && !legacyScrubPending && (
          <div
            data-testid="travel-browser-security-guard"
            className="rounded-[13px] px-3.5 py-2.5 bg-amber-500/10 border border-amber-500/25 text-amber-800 dark:text-amber-300 text-xs flex items-start gap-2"
          >
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              为避免敏感证件号以明文写入浏览器 localStorage，护照与签证录入仅在 Windows 桌面客户端（启用系统级 DPAPI 加密与后端账号校验）中开放。
            </span>
          </div>
        )}

        {(legacyBackupScanStatus !== 'none_found' || legacyBackups.length > 0) && (
          <details
            data-testid="travel-legacy-backups-banner"
            data-backup-scan-status={legacyBackupScanStatus}
            className="rounded-[10px] px-3 py-2 border border-border text-xs"
          >
            <summary className="cursor-pointer font-medium">
              历史备份 <span className="ml-1.5 text-muted-foreground">{legacyBackups.length ? legacyBackups.length + ' 项待核查' : '检查未完成'}</span>
            </summary>
            <p className="my-2 text-muted-foreground">
              {legacyBackupScanMessage || '删除前请确认当前数据完整。文件覆写无法保证 SSD 上的数据被彻底擦除。'}
            </p>
            {legacyBackups.length > 0 && (
              <div className="space-y-1.5 pl-6">
                {legacyBackups.map((bak) => {
                  const isConfirmed = bak.classification === 'confirmed_legacy' && Boolean(bak.sha256);
                  const isConfirming = confirmShredFile === bak.fileName;
                  const isBusy = shreddingFile === bak.fileName;
                  return (
                    <div
                      key={bak.fileName}
                      data-testid={`travel-backup-row-${bak.fileName}`}
                      data-backup-classification={bak.classification}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[9px] bg-background/60 border border-amber-500/20 px-2.5 py-1.5"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-sans font-semibold ${
                              isConfirmed
                                ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                : 'bg-amber-500/20 text-amber-800 dark:text-amber-200'
                            }`}
                          >
                            {isConfirmed ? '已确认旧版' : '无法判断'}
                          </span>
                          <span className="truncate">{bak.fileName}</span>
                          <span className="text-muted-foreground">
                            ({(bak.sizeBytes / 1024).toFixed(1)} KB)
                          </span>
                          {bak.sha256 && (
                            <span className="text-[10px] text-muted-foreground">
                              SHA256:{bak.sha256.slice(0, 12)}
                            </span>
                          )}
                        </div>
                        {bak.diagnosticReason && (
                          <div className="text-[11px] text-amber-800/90 dark:text-amber-300/90">
                            {bak.diagnosticReason}
                          </div>
                        )}
                      </div>
                      {isConfirmed && onShredLegacyBackup && bak.sha256 ? (
                        <div className="flex items-center gap-1.5">
                          {isConfirming ? (
                            <>
                              <button
                                type="button"
                                data-testid={`travel-confirm-shred-${bak.fileName}`}
                                disabled={isBusy}
                                onClick={async () => {
                                  setShreddingFile(bak.fileName);
                                  setActionError(null);
                                  try {
                                    await onShredLegacyBackup(bak.fileName, bak.sha256!);
                                    setConfirmShredFile(null);
                                  } catch (err) {
                                    setActionError(
                                      err instanceof Error ? err.message : String(err)
                                    );
                                  } finally {
                                    setShreddingFile(null);
                                  }
                                }}
                                className="apple-pressable h-6 px-2 rounded bg-rose-600 text-white text-[11px] font-medium disabled:opacity-50"
                              >
                                {isBusy ? '处理中…' : '确认文件级覆写删除'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmShredFile(null)}
                                className="h-6 px-2 rounded border border-border text-[11px]"
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              data-testid={`travel-shred-backup-${bak.fileName}`}
                              onClick={() => setConfirmShredFile(bak.fileName)}
                              className="apple-pressable h-6 px-2 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-[11px] font-medium"
                            >
                              文件级覆写并删除
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">
                          需手动核查（未开放自动删除）
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </details>
        )}

        {actionError && (
          <div className="rounded-[12px] px-3 py-2 bg-destructive/10 border border-destructive/25 text-destructive text-xs">
            {actionError}
          </div>
        )}

        {/* 一、护照与出入境证件卡片区 */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="travel-document-group-title">护照与通行证</h3>
            <span className="text-[11px] text-muted-foreground">
              查看号码后，30 秒自动遮挡
            </span>
          </div>

          {passports.length === 0 ? (
            <div
              data-testid="travel-passports-empty"
              className="rounded-[15px] border border-dashed border-border/90 bg-surface-subtle/35 px-5 py-7 flex flex-col sm:flex-row items-center justify-between gap-3"
            >
              <div className="space-y-1 text-center sm:text-left">
                <p className="text-[13px] font-medium text-foreground">还没有护照或通行证记录</p>
                <p className="text-[11.5px] text-muted-foreground">
                  添加证件后，可查看有效期和到期提醒。
                </p>
              </div>
              {documentsWritable && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingPassport(null);
                    setPassportModalOpen(true);
                  }}
                  className="apple-pressable h-8 px-3.5 rounded-[10px] bg-foreground text-background text-xs font-semibold shrink-0"
                >
                  添加证件
                </button>
              )}
            </div>
          ) : (
            <div className="travel-document-list">
              {passports.map((passport) => {
                const validity = computePassportValidity(passport.issueDate, passport.expiryDate);
                const secretKey = `passport:${passport.id}`;
                const revealedPlain = revealedSecrets[secretKey];
                const isRevealed = Boolean(revealedPlain);
                const displayNumber = revealedPlain ?? passport.documentNumberMasked;

                return (
                  <article
                    key={passport.id}
                    data-testid={`passport-card-${passport.id}`}
                    className="travel-document-row travel-document-passport"
                  >
                    <div
                      className="travel-passport-band"
                      style={{ backgroundColor: PASSPORT_BAND_COLORS[passport.documentType] }}
                    >
                      <div className="travel-passport-country">
                        {passport.issuingCountry} <span>{passport.issuingCountryCode}</span>
                      </div>
                      <h4>{PASSPORT_DOC_TYPE_LABELS[passport.documentType]}</h4>
                      {passport.isPrimary && <span className="travel-passport-primary">主要证件</span>}
                    </div>

                    <div className="travel-document-content">
                      <dl className="travel-passport-fields">
                        <div>
                          <dt>证件号码</dt>
                          <dd className="travel-document-number" data-testid={`passport-display-number-${passport.id}`}>
                            {displayNumber}
                          </dd>
                        </div>
                        <div>
                          <dt>持证人</dt>
                          <dd className="travel-passport-holder">
                            {passport.holderNameZh}
                            {passport.holderNameEn && <span>{passport.holderNameEn}</span>}
                          </dd>
                        </div>
                        <div>
                          <dt>有效期{passport.issuePlace ? ` · 签发地 ${passport.issuePlace}` : ''}</dt>
                          <dd className="travel-document-date">
                            <time dateTime={passport.issueDate}>{passport.issueDate}</time>
                            <span aria-hidden="true">—</span>
                            <time dateTime={passport.expiryDate}>{passport.expiryDate}</time>
                          </dd>
                        </div>
                      </dl>
                      <div className="travel-passport-validity">
                        <span
                          data-testid={`passport-validity-badge-${passport.id}`}
                          className={`travel-document-validity ${
                            validity.severity === 'expired' || validity.severity === 'invalid_dates'
                              ? 'bg-rose-500/12 text-rose-700 dark:text-rose-400'
                              : validity.severity === 'warn_6m'
                              ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                              : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {validity.severity === 'ok' ? (
                            <ShieldCheck size={13} aria-hidden="true" />
                          ) : (
                            <AlertTriangle size={13} aria-hidden="true" />
                          )}
                          <span>{validity.label}</span>
                        </span>
                        <div className="travel-passport-validity-track" aria-hidden="true">
                          <div
                            className={
                              validity.severity === 'expired' || validity.severity === 'invalid_dates'
                                ? 'bg-rose-500'
                                : validity.severity === 'warn_6m' ? 'bg-amber-500' : 'bg-emerald-500'
                            }
                            style={{ width: `${validity.progressPercent}%` }}
                          />
                        </div>
                      </div>
                      {passport.needsRecovery && (
                        <p data-testid={`passport-needs-recovery-${passport.id}`} className="travel-document-warning text-rose-700 dark:text-rose-300">
                          证件号码无法解密。请编辑证件并重新输入号码。
                        </p>
                      )}
                      {validity.thresholdNote && (
                        <p className="travel-document-warning text-amber-800 dark:text-amber-300">{validity.thresholdNote}</p>
                      )}
                      {passport.notes && <p className="travel-document-note">{passport.notes}</p>}
                    </div>

                    <div className="travel-document-actions">
                      <button
                        type="button"
                        data-testid={`passport-toggle-reveal-${passport.id}`}
                        disabled={busyRevealId === secretKey || Boolean(passport.needsRecovery)}
                        onClick={() => void handleToggleRevealPassport(passport.id)}
                        className="travel-document-action"
                        title={
                          passport.needsRecovery
                            ? '该证件密文已损坏，请点击编辑重新录入证件号码以恢复'
                            : isRevealed
                              ? '重新遮挡号码'
                              : '查看号码（30 秒后自动遮挡）'
                        }
                      >
                        {isRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        data-testid={`passport-copy-${passport.id}`}
                        disabled={Boolean(passport.needsRecovery)}
                        onClick={() => void handleCopyPassport(passport.id)}
                        className="travel-document-action"
                        title={
                          passport.needsRecovery
                            ? '该证件密文已损坏，请点击编辑重新录入证件号码以恢复'
                            : '复制证件号码'
                        }
                      >
                        {copiedId === secretKey ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        data-testid={`passport-edit-${passport.id}`}
                        onClick={() => {
                          setEditingPassport(passport);
                          setPassportModalOpen(true);
                        }}
                        className="travel-document-action"
                        title="编辑证件"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        data-testid={`passport-delete-${passport.id}`}
                        onClick={() => {
                          clearRevealedKey(secretKey);
                          void onDeletePassport(passport.id);
                        }}
                        className="travel-document-action travel-document-action--danger"
                        title="删除证件"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {/* 签证与签注 */}
        <div className="space-y-3 pt-2 border-t border-border/60">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              <Stamp className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <h3 className="travel-document-group-title">签证与签注</h3>
              <span className="travel-document-count">{visas.length} 份</span>
            </div>
            <AppleSlidingSegmented
              size="sm"
              ariaLabel="按签证状态筛选"
              value={visaFilter}
              onChange={setVisaFilter}
              options={VISA_FILTER_OPTIONS}
            />
          </div>

          {filteredVisas.length === 0 ? (
            <div
              data-testid="travel-visas-empty"
              className="rounded-[14px] border border-dashed border-border/80 bg-surface-subtle/30 px-5 py-6 text-center text-xs text-muted-foreground"
            >
              {visas.length === 0
                ? '还没有签证记录。点击「添加签证」录入第一份。'
                : '没有符合此状态的签证。'}
            </div>
          ) : (
            <div className="travel-document-list">
              {filteredVisas.map(({ visa, validity }) => {
                const secretKey = `visa:${visa.id}`;
                const revealedPlain = revealedSecrets[secretKey];
                const isRevealed = Boolean(revealedPlain);
                const linkedPassport = visa.passportId ? passportMap.get(visa.passportId) : null;
                return (
                  <article
                    key={visa.id}
                    data-testid={`visa-row-${visa.id}`}
                    data-visa-effective-status={validity.effectiveStatus}
                    className="travel-document-row travel-document-visa"
                  >
                    <div className="travel-visa-stamp" aria-hidden="true">
                      <Plane size={34} strokeWidth={1.4} />
                    </div>
                    <div className="travel-visa-heading">
                      <h4>{visa.countryName} <span>{visa.countryIsoCode}</span></h4>
                      <p>{VISA_CATEGORY_LABELS[visa.visaCategory]} · {VISA_ENTRY_TYPE_LABELS[visa.entryType]}</p>
                    </div>
                    <div className="travel-document-content travel-visa-content">
                      <div className="travel-visa-status">
                        {Boolean(visa.maxStayDays) && <span className="travel-visa-stay">单次最多停留 {visa.maxStayDays} 天</span>}
                        <span
                          data-testid={`visa-status-badge-${visa.id}`}
                          className={`travel-document-validity border ${statusBadgeClass(
                            validity.effectiveStatus
                          )}`}
                        >
                          {validity.label}
                        </span>
                      </div>

                      <div className="travel-visa-details">
                        <span className="travel-document-date">
                          <span className="travel-visa-label">有效期</span>
                          <time dateTime={visa.issueDate}>{visa.issueDate}</time>
                          <span aria-hidden="true">—</span>
                          <time dateTime={visa.expiryDate}>{visa.expiryDate}</time>
                        </span>
                        {visa.hasVisaNumber && (
                          <span className="travel-visa-number">
                            <span className="travel-visa-label">签证号</span>
                            {visa.needsRecovery ? (
                              <span
                                data-testid={`visa-needs-recovery-${visa.id}`}
                                className="font-sans px-1.5 py-0.5 rounded bg-rose-500/12 text-rose-700 dark:text-rose-300 text-[10.5px] font-medium"
                              >
                                请重新输入号码
                              </span>
                            ) : (
                              <>
                                <span data-testid={`visa-display-number-${visa.id}`}>
                                  {revealedPlain ?? visa.visaNumberMasked}
                                </span>
                                <button
                                  type="button"
                                  data-testid={`visa-toggle-reveal-${visa.id}`}
                                  disabled={busyRevealId === secretKey}
                                  onClick={() => void handleToggleRevealVisa(visa.id)}
                                  className="p-0.5 hover:text-foreground disabled:opacity-50"
                                  title={isRevealed ? '重新遮挡签证号' : '查看签证号（30 秒后自动遮挡）'}
                                >
                                  {isRevealed ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                                </button>
                                <button
                                  type="button"
                                  data-testid={`visa-copy-${visa.id}`}
                                  onClick={() => void handleCopyVisa(visa.id)}
                                  className="p-0.5 hover:text-foreground"
                                  title="复制签证号"
                                >
                                  {copiedId === secretKey ? (
                                    <Check className="w-3 h-3 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                </button>
                              </>
                            )}
                          </span>
                        )}
                        {linkedPassport && (
                          <span>
                            <span className="travel-visa-label">关联证件</span>
                            {PASSPORT_DOC_TYPE_LABELS[linkedPassport.documentType]} · {linkedPassport.documentNumberMasked}
                          </span>
                        )}
                      </div>

                      {visa.notes && (
                        <p className="travel-document-note">{visa.notes}</p>
                      )}
                    </div>

                    <div className="travel-document-actions">
                      <button
                        type="button"
                        data-testid={`visa-edit-${visa.id}`}
                        onClick={() => {
                          setEditingVisa(visa);
                          setVisaModalOpen(true);
                        }}
                        className="travel-document-action"
                        title="编辑签证"
                      >
                        <Edit2 className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        data-testid={`visa-delete-${visa.id}`}
                        onClick={() => {
                          clearRevealedKey(secretKey);
                          void onDeleteVisa(visa.id);
                        }}
                        className="travel-document-action travel-document-action--danger"
                        title="删除签证记录"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </AppleBentoCard>

      <PassportEditorModal
        isOpen={passportModalOpen}
        editing={editingPassport}
        defaultHolderZh={defaultHolderZh}
        defaultHolderEn={defaultHolderEn}
        onClose={() => setPassportModalOpen(false)}
        onSave={async (input) => {
          await onSavePassport(input);
          if (input.id) clearRevealedKey(`passport:${input.id}`);
        }}
      />

      <VisaEditorModal
        isOpen={visaModalOpen}
        editing={editingVisa}
        passports={passports}
        onClose={() => setVisaModalOpen(false)}
        onSave={async (input) => {
          await onSaveVisa(input);
          if (input.id) clearRevealedKey(`visa:${input.id}`);
        }}
      />
    </section>
  );
};
