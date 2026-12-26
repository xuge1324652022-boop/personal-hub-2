/** 按代理平台展示积分、余额、真实来源时间及同步状态。 */

import { useAuthStore } from '../../auth/authStore';
import { isTauriEnvironment } from '@/shared/tauriEnvironment';
import { useContext, useState } from 'react';
import { useQuery, QueryClient, QueryClientContext, useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { openExternalHttpsUrl } from '@/features/mcp/mcpTransport';
import { AgentLogo } from './AgentLogo';
import { agentWorkbenchRepository } from '../agentWorkbenchRepository';
import type {
  CreditUsagePayload,
  MiniMaxExpiryPayload,
  PlatformCreditSyncStatus,
  PlatformSyncPhase,
} from '../agentWorkbenchRepository';
import { useAgentWorkbenchStore } from '../agentWorkbenchStore';

const amount = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const localDate = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRY_URGENT_DAYS = 7;
const MAX_ESTIMATE_DAYS = 999;
const fallbackClient = new QueryClient();
const TRAE_USAGE_URL = 'https://www.trae.cn/account-setting#usage';

type CreditPlatformKey = 'qoder' | 'minimax' | 'trae';

const staleLabelByPlatform: Record<CreditPlatformKey, string> = {
  qoder: '待刷新',
  minimax: '待更新',
  trae: '待导出',
};

export interface CreditSyncBannerState {
  profile?: string;
  phase: 'idle' | 'syncing' | 'success' | 'unchanged' | 'warning' | 'error';
  message?: string;
}

export const agentCreditsKey = (profileId: string) => ['personal-profile', 'agent-credits', profileId] as const;

export interface CreditProgress {
  usedPercent: number;
  expiredPercent: number;
}

export function computeCreditProgress(
  used: number | null | undefined,
  total: number | null | undefined,
  remaining?: number | null
): CreditProgress | null {
  if (
    used == null ||
    total == null ||
    !Number.isFinite(used) ||
    !Number.isFinite(total) ||
    total <= 0 ||
    used < 0
  ) {
    return null;
  }
  const usedPercent = Math.min(100, Math.max(0, (used / total) * 100));
  if (remaining == null || !Number.isFinite(remaining) || remaining < 0) {
    return { usedPercent, expiredPercent: 0 };
  }
  const expiredUnused = Math.max(0, total - used - remaining);
  const expiredPercent = Math.min(100 - usedPercent, (expiredUnused / total) * 100);
  return { usedPercent, expiredPercent };
}

function formatCalendarDay(timestampMs: number, referenceMs: number): string {
  const target = new Date(timestampMs);
  const ref = new Date(referenceMs);
  const month = String(target.getMonth() + 1).padStart(2, '0');
  const day = String(target.getDate()).padStart(2, '0');
  return target.getFullYear() === ref.getFullYear()
    ? `${month}/${day}`
    : `${target.getFullYear()}/${month}/${day}`;
}

export function formatExpiryReminder(
  expiry: MiniMaxExpiryPayload | null | undefined,
  nowMs: number
): { text: string; urgent: boolean } | null {
  if (
    !expiry ||
    !Number.isFinite(expiry.expiresAt) ||
    !Number.isFinite(expiry.remainingMinor) ||
    !Number.isFinite(nowMs) ||
    expiry.remainingMinor <= 0 ||
    expiry.expiresAt <= nowMs
  ) {
    return null;
  }
  const daysLeft = Math.max(1, Math.ceil((expiry.expiresAt - nowMs) / DAY_MS));
  const dateText = formatCalendarDay(expiry.expiresAt, nowMs);
  return {
    text: `${amount.format(expiry.remainingMinor / 100)} 积分于 ${dateText} 到期（约 ${daysLeft} 天）`,
    urgent: daysLeft <= EXPIRY_URGENT_DAYS,
  };
}

export function summarizeTraeBurnRate(
  trae: CreditUsagePayload['trae'] | undefined
): { rateText: string; estimateText?: string } | null {
  if (!trae || trae.records <= 0) return null;
  if (trae.recent7dUsedMinor == null && trae.recent30dUsedMinor == null) return null;
  const used7 = Math.max(0, trae.recent7dUsedMinor ?? 0);
  const used30 = Math.max(0, trae.recent30dUsedMinor ?? 0);
  if (used7 === 0 && used30 === 0) {
    return { rateText: '近 30 天暂无导入消耗' };
  }
  const avg7 = used7 / 700;
  const avg30 = used30 / 3000;
  const rateText =
    used7 > 0
      ? `近 7 天日均 ${amount.format(avg7)} · 近 30 天日均 ${amount.format(avg30)}`
      : `近 7 天 0 · 近 30 天日均 ${amount.format(avg30)}`;

  const available = trae.balance?.availableMinor ?? 0;
  if (available <= 0) {
    return { rateText };
  }
  const windowDays = used7 > 0 ? 7 : 30;
  const rateMinorPerDay = (used7 > 0 ? used7 : used30) / windowDays;
  const estimatedDays = available / rateMinorPerDay;
  const estimateText =
    estimatedDays < 1
      ? `按近 ${windowDays} 天约可用不足 1 天（估算）`
      : estimatedDays > MAX_ESTIMATE_DAYS
        ? `按近 ${windowDays} 天预计可用 > ${MAX_ESTIMATE_DAYS} 天（估算）`
        : `按近 ${windowDays} 天约可用 ${Math.round(estimatedDays)} 天（估算）`;
  return { rateText, estimateText };
}

function CreditProgressBar({
  label,
  progress,
  testId,
}: {
  label: string;
  progress: CreditProgress;
  testId: string;
}) {
  const occupied = Math.min(100, progress.usedPercent + progress.expiredPercent);
  const fillClass =
    occupied >= 95
      ? 'bg-rose-500/85 dark:bg-rose-400/85'
      : occupied >= 80
        ? 'bg-amber-500/90 dark:bg-amber-400/90'
        : 'bg-emerald-500/85 dark:bg-emerald-400/85';
  const showExpired = progress.expiredPercent >= 0.1;
  return (
    <div className="mt-2 space-y-1" data-testid={testId}>
      <div
        className="flex h-1.5 w-full overflow-hidden rounded-full bg-neutral-200/80 dark:bg-neutral-700/70"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(progress.usedPercent)}
      >
        <span className={`h-full transition-all ${fillClass}`} style={{ width: `${progress.usedPercent}%` }} />
        {showExpired && (
          <span
            className="h-full bg-neutral-400/70 dark:bg-neutral-500/70"
            style={{ width: `${progress.expiredPercent}%` }}
          />
        )}
      </div>
      <p className="text-[11px] tabular-nums text-muted-foreground">
        已用 {percent.format(progress.usedPercent)}%
        {showExpired ? ` · 过期 ${percent.format(progress.expiredPercent)}%` : ''}
      </p>
    </div>
  );
}

export function formatErrorMessage(error: unknown, fallback: string): string {
  const raw =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : String(error ?? '');
  const cleaned = raw.replace(/^Error:\s*/i, '').trim();
  if (!cleaned) return fallback;
  return cleaned.length > 140 ? `${cleaned.slice(0, 140)}…` : cleaned;
}

export function summarizeCreditSync(
  usage: CreditUsagePayload,
  timeText: string
): Pick<CreditSyncBannerState, 'phase' | 'message'> {
  const platforms = usage.platforms;
  if (!platforms) {
    return usage.traeSyncError
      ? { phase: 'error', message: `部分 TRAE 明细读取失败 · ${timeText}` }
      : { phase: 'unchanged', message: `已完成本机检查 · ${timeText}` };
  }
  const entries: Array<[CreditPlatformKey, string, PlatformCreditSyncStatus]> = [
    ['qoder', 'Qoder', platforms.qoder],
    ['minimax', 'MiniMax', platforms.minimax],
    ['trae', 'TRAE', platforms.trae],
  ];
  const byPhase = (phase: PlatformSyncPhase) =>
    entries.filter(([, , item]) => item.status === phase);

  const updated = byPhase('updated').map(([, name]) => name);
  const errored = byPhase('error').map(([, name]) => name);
  const stale = byPhase('stale').map(([key, name]) => `${name} ${staleLabelByPlatform[key]}`);
  const running = byPhase('already_running').map(([, name]) => name);
  const missing = byPhase('missing').map(([, name]) => name);

  const parts: string[] = [];
  if (updated.length > 0) parts.push(`已更新 ${updated.join('、')}`);
  if (running.length > 0) parts.push(`${running.join('、')} 运行中未重启`);
  if (stale.length > 0) parts.push(...stale);
  if (errored.length > 0) parts.push(`${errored.join('、')} 读取失败`);
  if (missing.length > 0 && parts.length === 0) parts.push(`${missing.join('、')} 暂无记录`);
  if (parts.length === 0) parts.push('暂无更新');

  const phase: CreditSyncBannerState['phase'] =
    errored.length > 0
      ? 'error'
      : updated.length > 0
        ? 'success'
        : stale.length > 0 || running.length > 0
          ? 'warning'
          : 'unchanged';

  return { phase, message: `${parts.join(' · ')} · ${timeText}` };
}

export async function updateAgentCreditCache(
  client: QueryClient,
  profileId: string,
  usage: CreditUsagePayload,
  updated: 'trae' | 'balance'
) {
  const queryKey = agentCreditsKey(profileId);
  await client.cancelQueries({ queryKey, exact: true });
  client.setQueryData<CreditUsagePayload>(queryKey, (previous) => {
    if (!previous) return usage;
    return {
      ...previous,
      trae: usage.trae,
      traeSyncError: updated === 'trae' ? usage.traeSyncError : previous.traeSyncError,
      checkedAt: usage.checkedAt ?? previous.checkedAt,
      platforms:
        previous.platforms && usage.platforms
          ? { ...previous.platforms, trae: usage.platforms.trae }
          : usage.platforms ?? previous.platforms,
    };
  });
}

export function useAgentCredits(background = false) {
  const authProfile = useAuthStore(
    (s) => s.user?.id || (s.status === 'idle' || s.status === 'loading' ? null : 'user:current')
  );
  const contextClient = useContext(QueryClientContext);
  const client = contextClient || fallbackClient;
  const profileId = useAgentWorkbenchStore((s) => s.activeProfileId);

  return useQuery(
    {
      queryKey: agentCreditsKey(profileId),
      queryFn: () => agentWorkbenchRepository.getCreditUsage(profileId, true),
      enabled:
        authProfile === profileId && Boolean(contextClient) && isTauriEnvironment('internal-marker'),
      staleTime: 30000,
      refetchInterval: background ? 60000 : false,
      refetchIntervalInBackground: background,
    },
    client
  );
}

const badgeStyles: Record<PlatformSyncPhase, { label: string; className: string }> = {
  updated: {
    label: '已更新',
    className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  },
  stale: {
    label: '待刷新',
    className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
  },
  already_running: {
    label: '运行中',
    className: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
  },
  error: {
    label: '失败',
    className: 'bg-red-500/10 text-red-700 dark:text-red-300',
  },
  missing: {
    label: '暂无记录',
    className: 'bg-neutral-500/10 text-neutral-600 dark:text-neutral-400',
  },
  unchanged: {
    label: '无变化',
    className: 'bg-neutral-500/10 text-neutral-600 dark:text-neutral-400',
  },
};

function StatusBadge({
  platform,
  status,
}: {
  platform: CreditPlatformKey;
  status?: PlatformCreditSyncStatus;
}) {
  if (!status || status.detail === '未检查') return null;
  const style = badgeStyles[status.status];
  const label = status.status === 'stale' ? staleLabelByPlatform[platform] : style.label;
  return (
    <span className={`ml-auto rounded-full px-2 py-0.5 text-[10px] font-medium ${style.className}`}>
      {label}
    </span>
  );
}

function StatusNote({ status }: { status?: PlatformCreditSyncStatus }) {
  if (!status || status.detail === '未检查') return null;
  const hideDetail = status.status === 'unchanged' ||
    (status.status === 'updated' && status.detail === 'Qoder 已刷新并关闭');
  if (hideDetail && !status.hint) return null;
  const detailClass =
    status.status === 'error'
      ? 'text-red-600 dark:text-red-400'
      : status.status === 'stale'
        ? 'text-amber-700 dark:text-amber-300'
        : status.status === 'updated'
          ? 'text-emerald-700 dark:text-emerald-300'
          : 'text-muted-foreground';
  return (
    <div className="mt-2 space-y-0.5 text-[11px] leading-snug">
      {!hideDetail && <p className={detailClass}>{status.detail}</p>}
      {status.hint && <p className="text-muted-foreground">{status.hint}</p>}
    </div>
  );
}

export function AgentCreditUsage({
  data,
  failed,
  loading = false,
  syncBanner,
}: {
  data?: CreditUsagePayload;
  failed: boolean;
  loading?: boolean;
  syncBanner?: CreditSyncBannerState;
}) {
  const trae = data?.trae;
  const qoder = data?.qoder;
  const traeStatus = data?.platforms?.trae;
  const qoderStatus = data?.platforms?.qoder;
  const minimaxStatus = data?.platforms?.minimax;
  const profileId = useAgentWorkbenchStore((s) => s.activeProfileId);
  const queryClient = useQueryClient();
  const [balanceInput, setBalanceInput] = useState('');
  const [balanceState, setBalanceState] = useState<{ phase: string; message?: string }>({
    phase: 'idle',
  });
  const [launchError, setLaunchError] = useState<
    Partial<Record<'qoder' | 'minimax-code' | 'trae-portal', string>>
  >({});

  const visibleBanner =
    syncBanner && (!syncBanner.profile || syncBanner.profile === profileId) ? syncBanner : undefined;

  const saveBalance = async () => {
    const rawBalance = balanceInput.trim();
    const minor = Math.round(Number(rawBalance) * 100);
    if (!/^\d+(?:\.\d{1,2})?$/.test(rawBalance) || !Number.isSafeInteger(minor)) {
      setBalanceState({ phase: 'error', message: '请输入非负余额，最多两位小数' });
      return;
    }
    setBalanceState({ phase: 'syncing' });
    try {
      const usage = await agentWorkbenchRepository.setTraeBalance(profileId, minor);
      if (useAgentWorkbenchStore.getState().activeProfileId !== profileId) return;
      await updateAgentCreditCache(queryClient, profileId, usage, 'balance');
      setBalanceState({ phase: 'success', message: '余额已记录' });
      setBalanceInput('');
    } catch (error) {
      setBalanceState({ phase: 'error', message: formatErrorMessage(error, '保存失败') });
    }
  };

  const openClient = async (agentId: 'qoder' | 'minimax-code') => {
    setLaunchError((prev) => ({ ...prev, [agentId]: undefined }));
    try {
      await agentWorkbenchRepository.launchApp(agentId);
    } catch (error) {
      setLaunchError((prev) => ({ ...prev, [agentId]: formatErrorMessage(error, '启动客户端失败') }));
    }
  };

  const openTraePortal = async () => {
    setLaunchError((prev) => ({ ...prev, 'trae-portal': undefined }));
    try {
      const ok = await openExternalHttpsUrl(TRAE_USAGE_URL);
      if (!ok) {
        setLaunchError((prev) => ({
          ...prev,
          'trae-portal': `无法唤起浏览器，请手动打开 ${TRAE_USAGE_URL}`,
        }));
      }
    } catch (error) {
      setLaunchError((prev) => ({
        ...prev,
        'trae-portal': formatErrorMessage(error, `请手动打开 ${TRAE_USAGE_URL}`),
      }));
    }
  };

  const bannerClass =
    visibleBanner?.phase === 'error'
      ? 'text-red-600 dark:text-red-400'
      : visibleBanner?.phase === 'warning'
        ? 'text-amber-700 dark:text-amber-300'
        : visibleBanner?.phase === 'success'
          ? 'text-emerald-700 dark:text-emerald-300'
          : 'text-neutral-600 dark:text-neutral-300';

  const minimaxTimeLabel = data?.minimaxObservedAt
    ? '更新于 ' + localDate.format(data.minimaxObservedAt)
    : data?.minimaxUpdatedAt
      ? '入库于 ' + localDate.format(data.minimaxUpdatedAt)
      : '待同步';
  // 失效快照只展示历史用量，隐藏旧额度进度和余额。
  const qoderProgress = qoder && !qoder.planInactive ? computeCreditProgress(qoder.used, qoder.total) : null;
  const minimaxProgress = computeCreditProgress(
    data?.minimaxUsedMinor,
    data?.minimaxGrantedMinor,
    data?.minimaxRemainingMinor
  );
  const minimaxExpiryReminder =
    data?.minimaxNextExpiry && data?.checkedAt != null
      ? formatExpiryReminder(data.minimaxNextExpiry, data.checkedAt)
      : null;
  const traeBurnRate = summarizeTraeBurnRate(trae);

  return (
    <section
      className="profile-agent-credits"
      aria-label="Agent 积分用量"
      data-testid="agent-credit-usage"
      id="profile-agent-credits"
    >
      <h3 className="mb-1 text-sm font-semibold">平台积分</h3>
      <div className="mb-2 min-h-[1rem] text-xs" aria-live="polite">
        {visibleBanner?.phase === 'syncing' && (
          <p data-testid="credit-sync-status" className="text-neutral-600 dark:text-neutral-300">
            {visibleBanner.message ?? '同步中，请勿打开 Qoder…'}
          </p>
        )}
        {visibleBanner?.phase !== 'syncing' && visibleBanner?.message && (
          <p data-testid="credit-sync-status" className={bannerClass}>
            {visibleBanner.message}
          </p>
        )}
      </div>
      {loading && <p className="mb-2 text-xs text-muted-foreground" role="status">正在读取本机积分…</p>}
      {(failed || data?.traeSyncError) && !visibleBanner?.message && (
        <p className="mb-2 text-xs text-amber-700 dark:text-amber-300" role="status">
          {failed ? '更新失败，已保留上次记录。' : traeStatus?.detail ?? '部分 TRAE Work 明细暂时无法读取。'}
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <article className="rounded-xl border border-neutral-200/70 bg-neutral-50/60 p-3.5 dark:border-neutral-800 dark:bg-neutral-800/30">
          <h4 className="flex items-center gap-2 text-xs font-medium">
            <span className="h-5 w-5">
              <AgentLogo agentId="trae-work-cn" name="TRAE Work CN" />
            </span>
            TRAE Work CN
            <StatusBadge platform="trae" status={traeStatus} />
          </h4>
          <p className="mt-2 text-lg font-semibold tabular-nums" data-testid="trae-credit-amount">
            {trae?.records ? '已用 ' + amount.format(trae.usedMinor / 100) + ' 积分' : '—'}
          </p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400" data-testid="trae-credit-detail">
            {trae?.balance ? '可用 ' + amount.format(trae.balance.availableMinor / 100) + ' 积分' : '余额未知'}
          </p>
          {trae?.lastDay && (
            <p className="mt-2 text-xs text-muted-foreground">
              {trae.records} 笔 · 截至 {trae.lastDay}
            </p>
          )}
          {traeBurnRate && (
            <div className="mt-1 space-y-0.5 text-[11px] tabular-nums text-muted-foreground" data-testid="trae-burn-rate">
              <p>{traeBurnRate.rateText}</p>
              {traeBurnRate.estimateText && <p>{traeBurnRate.estimateText}</p>}
            </div>
          )}
          <StatusNote status={traeStatus} />
          <div className="mt-2">
            <button
              type="button"
              onClick={() => void openTraePortal()}
              className="inline-flex items-center gap-1 rounded-md border border-neutral-200 px-2 py-1 text-[11px] text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              TRAE 用量
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </button>
            {launchError['trae-portal'] && (
              <p className="mt-1 select-text break-all text-[11px] text-red-500">
                {launchError['trae-portal']}
              </p>
            )}
          </div>
          {(Boolean(trae?.records) || trae?.balance) && (
            <details className="mt-2 text-xs text-muted-foreground">
              <summary className="cursor-pointer">数据来源</summary>
              {Boolean(trae?.records) && (
                <p>
                  {trae?.records} 笔官方导出明细 · {trae?.firstDay} 至 {trae?.lastDay}
                </p>
              )}
              {trae?.balance && (
                <p>
                  {trae.balance.source === 'official_client'
                    ? '历史客户端快照'
                    : trae.balance.source === 'export_csv'
                      ? '官方导出余额'
                      : '手动录入余额'}
                  {' · '}
                  {localDate.format(trae.balance.observedAt)}
                </p>
              )}
              {trae?.lastSyncedAt && <p>最近记录 {localDate.format(trae.lastSyncedAt)}</p>}
            </details>
          )}
          <details className="mt-2 text-xs">
            <summary className="cursor-pointer">录入余额</summary>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                aria-label="手动录入 TRAE 可用余额"
                inputMode="decimal"
                placeholder="手动录入可用余额"
                value={balanceInput}
                onChange={(event) => setBalanceInput(event.target.value)}
                className="w-32 rounded-md border border-neutral-200 bg-white px-2 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-900"
              />
              <button
                type="button"
                onClick={() => void saveBalance()}
                disabled={balanceState.phase === 'syncing'}
                className="rounded-md border border-neutral-200 px-2 py-1 text-xs dark:border-neutral-700"
                data-testid="save-trae-balance"
              >
                {balanceState.phase === 'syncing' ? '保存中…' : '记录余额'}
              </button>
              {balanceState.message && (
                <span
                  className={`text-[11px] ${balanceState.phase === 'error' ? 'text-red-500' : 'text-neutral-500'}`}
                >
                  {balanceState.message}
                </span>
              )}
            </div>
          </details>
        </article>

        <article className="rounded-xl border border-neutral-200/70 bg-neutral-50/60 p-3.5 dark:border-neutral-800 dark:bg-neutral-800/30">
          <h4 className="flex items-center gap-2 text-xs font-medium">
            <span className="h-5 w-5">
              <AgentLogo agentId="qoder" name="Qoder" />
            </span>
            Qoder
            <StatusBadge platform="qoder" status={qoderStatus} />
          </h4>
          <p className="mt-2 text-lg font-semibold tabular-nums" data-testid="qoder-credit-amount">
            {qoder ? (qoder.planInactive ? '历史已用 ' : '已用 ') + amount.format(qoder.used) + ' Credits' : '—'}
          </p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400" data-testid="qoder-credit-detail">
            {qoder?.planInactive ? '暂无有效额度' : qoder
              ? `总额 ${amount.format(qoder.total)} · 剩余 ${amount.format(qoder.remaining)}`
              : '暂无额度'}
          </p>
          {qoderProgress && (
            <CreditProgressBar label="Qoder 额度使用进度" progress={qoderProgress} testId="qoder-credit-progress" />
          )}
          {qoder && (
            <p className="mt-2 text-xs text-muted-foreground">
              更新于 {localDate.format(qoder.observedAt)}
            </p>
          )}
          <StatusNote status={qoderStatus} />
          {(qoderStatus?.status === 'missing' || qoderStatus?.status === 'error') && (
            <div className="mt-2">
              <button
                type="button"
                onClick={() => void openClient('qoder')}
                className="inline-flex items-center gap-1 rounded-md border border-neutral-200 px-2 py-1 text-[11px] text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
              >
                打开 Qoder
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </button>
              {launchError.qoder && <p className="mt-1 text-[11px] text-red-500">{launchError.qoder}</p>}
            </div>
          )}
        </article>

        <article className="rounded-xl border border-neutral-200/70 bg-neutral-50/60 p-3.5 dark:border-neutral-800 dark:bg-neutral-800/30">
          <h4 className="flex items-center gap-2 text-xs font-medium">
            <span className="h-5 w-5">
              <AgentLogo agentId="minimax-code" name="MiniMax Code" />
            </span>
            MiniMax Code
            <StatusBadge platform="minimax" status={minimaxStatus} />
          </h4>
          <p className="mt-2 text-lg font-semibold tabular-nums">
            {data?.minimaxUsedMinor == null
              ? '—'
              : '已用 ' + amount.format(data.minimaxUsedMinor / 100) + ' 积分'}
          </p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            {data?.minimaxGrantedMinor != null && data.minimaxRemainingMinor != null
              ? `累计 ${amount.format(data.minimaxGrantedMinor / 100)} · 可用 ${amount.format(data.minimaxRemainingMinor / 100)}`
              : '暂无明细'}
          </p>
          {minimaxProgress && (
            <CreditProgressBar label="MiniMax 积分使用进度" progress={minimaxProgress} testId="minimax-credit-progress" />
          )}
          {minimaxExpiryReminder && (
            <p
              data-testid="minimax-expiry-reminder"
              className={`mt-1 text-[11px] tabular-nums ${
                minimaxExpiryReminder.urgent ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'
              }`}
            >
              {minimaxExpiryReminder.text}
            </p>
          )}
          <p className="mt-2 text-xs text-muted-foreground">{minimaxTimeLabel}</p>
          <StatusNote status={minimaxStatus} />
          {(minimaxStatus?.status === 'stale' ||
            minimaxStatus?.status === 'missing' ||
            minimaxStatus?.status === 'error') && (
            <div className="mt-2">
              <button
                type="button"
                onClick={() => void openClient('minimax-code')}
                className="inline-flex items-center gap-1 rounded-md border border-neutral-200 px-2 py-1 text-[11px] text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
              >
                打开 MiniMax
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </button>
              {launchError['minimax-code'] && (
                <p className="mt-1 text-[11px] text-red-500">{launchError['minimax-code']}</p>
              )}
            </div>
          )}
          <details className="mt-2 text-xs text-muted-foreground">
            <summary className="cursor-pointer">数据来源</summary>
            <p>本机积分明细</p>
            {data?.minimaxObservedAt &&
              data?.minimaxUpdatedAt &&
              data.minimaxObservedAt !== data.minimaxUpdatedAt && (
                <p>最近入库 {localDate.format(data.minimaxUpdatedAt)}</p>
              )}
          </details>
        </article>
      </div>
    </section>
  );
}
