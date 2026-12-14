/** 按代理平台展示积分、余额及统计来源。 */

import { useAuthStore } from '../../auth/authStore';
import { isTauriEnvironment } from '@/shared/tauriEnvironment';
import { useContext, useState } from 'react';
import { useQuery, QueryClient, QueryClientContext, useQueryClient } from '@tanstack/react-query';
import { AgentLogo } from './AgentLogo';
import { agentWorkbenchRepository } from '../agentWorkbenchRepository';
import type { CreditUsagePayload } from '../agentWorkbenchRepository';
import { useAgentWorkbenchStore } from '../agentWorkbenchStore';

const amount = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const localDate = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const fallbackClient = new QueryClient();

export const agentCreditsKey = (profileId: string) => ['personal-profile', 'agent-credits', profileId] as const;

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
    };
  });
}

export function useAgentCredits(background = false) {
  const authProfile = useAuthStore(s => s.user?.id || (s.status === 'idle' || s.status === 'loading' ? null : 'user:current'));
  const contextClient = useContext(QueryClientContext);
  const client = contextClient || fallbackClient;
  const profileId = useAgentWorkbenchStore((s) => s.activeProfileId);

  return useQuery(
    {
      queryKey: agentCreditsKey(profileId),
      queryFn: () => agentWorkbenchRepository.getCreditUsage(profileId),
      enabled:
        authProfile === profileId && Boolean(contextClient) && isTauriEnvironment('internal-marker'),
      staleTime: 30000,
      refetchInterval: background ? 60000 : false,
      refetchIntervalInBackground: background,
    },
    client
  );
}

export function AgentCreditUsage({
  data,
  failed,
  loading = false,
}: {
  data?: CreditUsagePayload;
  failed: boolean;
  loading?: boolean;
}) {
  const trae = data?.trae;
  const qoder = data?.qoder;
  const profileId = useAgentWorkbenchStore((s) => s.activeProfileId);
  const queryClient = useQueryClient();
  const [balanceInput, setBalanceInput] = useState('');
  const [balanceState, setBalanceState] = useState<{ phase: string; message?: string }>({
    phase: 'idle',
  });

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
      setBalanceState({ phase: 'error', message: String(error) });
    }
  };

  return (
    <section className="profile-agent-credits" aria-label="Agent 积分用量" data-testid="agent-credit-usage" id="profile-agent-credits">
      <h3 className="mb-2 text-sm font-semibold">平台积分</h3>
      <p className="mb-3 text-xs text-muted-foreground">每分钟检查本机记录 · 各平台独立计量，数据时间以各卡片为准</p>
      {loading && <p className="mb-2 text-xs text-muted-foreground" role="status">正在读取本机积分…</p>}
      {(failed || data?.traeSyncError) && (
        <p className="mb-2 text-xs" role="status">
          {failed ? '暂时无法更新积分用量。' : '部分 TRAE Work 明细暂时无法读取。'}
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <article className="rounded-xl border border-neutral-200/70 bg-neutral-50/60 p-3.5 dark:border-neutral-800 dark:bg-neutral-800/30">
          <h4 className="flex items-center gap-2 text-xs font-medium">
            <span className="h-5 w-5">
              <AgentLogo agentId="trae-work-cn" name="TRAE Work CN" />
            </span>
            TRAE Work CN
          </h4>
          <p className="mt-2 text-lg font-semibold tabular-nums" data-testid="trae-credit-amount">
            {trae?.records ? '已用 ' + amount.format(trae.usedMinor / 100) + ' 积分' : '—'}
          </p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400" data-testid="trae-credit-detail">
            {trae?.balance ? '可用 ' + amount.format(trae.balance.availableMinor / 100) + ' 积分' : '可用余额未取得'}
          </p>
          {trae?.lastDay && <p className="mt-2 text-xs text-muted-foreground">{trae.records} 笔 · 明细截至 {trae.lastDay}</p>}
          {(Boolean(trae?.records) || trae?.balance) && (
            <details className="mt-2 text-xs text-muted-foreground">
              <summary className="cursor-pointer">数据来源</summary>
              {Boolean(trae?.records) && (
                <p>{trae?.records} 笔官方导出明细 · {trae?.firstDay} 至 {trae?.lastDay}</p>
              )}
              {trae?.balance && (
                <p>
                  {trae.balance.source === 'official_client'
                    ? 'TRAE 用量管理'
                    : trae.balance.source === 'export_csv' ? '官方导出余额' : '手动录入余额'}
                  {' · '}{localDate.format(trae.balance.observedAt)}
                </p>
              )}
              {trae?.lastSyncedAt && <p>最近同步 {localDate.format(trae.lastSyncedAt)}</p>}
            </details>
          )}
          <details className="mt-2 text-xs">
            <summary className="cursor-pointer">手动录入 TRAE 余额</summary>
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
          </h4>
          <p className="mt-2 text-lg font-semibold tabular-nums" data-testid="qoder-credit-amount">
            {qoder ? '已用 ' + amount.format(qoder.used) + ' Credits' : '—'}
          </p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400" data-testid="qoder-credit-detail">
            {qoder
              ? `总额 ${amount.format(qoder.total)} · 剩余 ${amount.format(qoder.remaining)}`
              : '未取得额度快照'}
          </p>
          {qoder && <p className="mt-2 text-xs text-muted-foreground">额度快照 · {localDate.format(qoder.observedAt)}</p>}
        </article>
        <article className="rounded-xl border border-neutral-200/70 bg-neutral-50/60 p-3.5 dark:border-neutral-800 dark:bg-neutral-800/30">
          <h4 className="flex items-center gap-2 text-xs font-medium">
            <span className="h-5 w-5"><AgentLogo agentId="minimax-code" name="MiniMax Code" /></span>
            MiniMax Code
          </h4>
          <p className="mt-2 text-lg font-semibold tabular-nums">
            {data?.minimaxUsedMinor == null ? '—' : '累计已用 ' + amount.format(data.minimaxUsedMinor / 100) + ' 积分'}
          </p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            {data?.minimaxGrantedMinor != null && data.minimaxRemainingMinor != null
              ? `累计获得 ${amount.format(data.minimaxGrantedMinor / 100)} · 未过期剩余 ${amount.format(data.minimaxRemainingMinor / 100)}`
              : '暂无完整积分明细'}
          </p>
          <p className="mt-2 text-xs text-muted-foreground">账户共享 · {data?.minimaxUpdatedAt ? '记录更新 ' + localDate.format(data.minimaxUpdatedAt) : '等待本地缓存'}</p>
          <details className="mt-2 text-xs text-muted-foreground">
            <summary className="cursor-pointer">数据来源</summary>
            <p>按 MiniMax 本机缓存中的发放批次累计，可能滞后于账户实际消费。</p>
          </details>
        </article>
      </div>
    </section>
  );
}
