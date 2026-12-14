/** 按平台显示 Token 用量统计。 */

import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronRight, ExternalLink, RefreshCw } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { AgentUsageIdSchema, type AgentUsageId, type AgentPlatformTokenStats as PlatformTokenStats } from '@personal-hub/contracts';
import { agentWorkbenchRepository } from '../agentWorkbenchRepository';
import { useAgentWorkbenchStore } from '../agentWorkbenchStore';
import { AgentLogo } from './AgentLogo';
import { agentCreditsKey, updateAgentCreditCache } from './AgentCreditUsage';

interface AgentPlatformTokenStatsProps {
  platformStats?: PlatformTokenStats[];
  loading: boolean;
  failed: boolean;
  peak: number | null;
  onSyncToken: () => Promise<void>;
  onOpenAuditModal: (agentId?: AgentUsageId) => void;
  children: ReactNode;
}

const formatTokens = new Intl.NumberFormat('zh-CN');
const formatHundredMillionTokens = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatTokenEquivalent(tokens: number): string {
  return `（${formatHundredMillionTokens.format(tokens / 100_000_000)} 亿 Token）`;
}

const fallbackNames: Record<string, string> = {
  antigravity: 'Antigravity',
  codex: 'Codex',
  zcode: '智谱 ZCode',
  qoder: 'Qoder',
  traecode: 'TraeCode',
  'deepseek-harness': 'DeepSeek Harness',
  workbuddy: 'WorkBuddy AI',
  'kimi-code': 'Kimi Code',
  doubao: '豆包 Doubao',
  'trae-work-cn': 'TRAE Work CN',
  codebuddy: 'CodeBuddy CLI',
  'minimax-code': 'MiniMax Code',
  'codebuddy-ide': 'CodeBuddy IDE',
};

type SyncStatus = {
  profile?: string;
  phase: 'idle' | 'syncing' | 'success' | 'unchanged' | 'error';
  message?: string;
};

const idle: SyncStatus = { phase: 'idle' };

export function AgentPlatformTokenStats({
  platformStats, loading, failed, peak, onSyncToken, onOpenAuditModal, children,
}: AgentPlatformTokenStatsProps) {
  const { agents, usageSync, usageSyncError, isSyncingUsage, activeProfileId } =
    useAgentWorkbenchStore(useShallow((state) => ({
      agents: state.agents,
      usageSync: state.usageSync,
      usageSyncError: state.usageSyncError,
      isSyncingUsage: state.isSyncingUsage,
      activeProfileId: state.activeProfileId,
    })));
  const queryClient = useQueryClient();
  const [creditState, setCreditState] = useState<SyncStatus>(idle);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const visibleCreditState = creditState.profile === activeProfileId ? creditState : idle;

  const statsList = useMemo(
    () => (platformStats ?? []).filter((stat) => stat.totalTokens > 0)
      .sort((left, right) => right.totalTokens - left.totalTokens),
    [platformStats]
  );
  const grandTotal = statsList.reduce((total, stat) => total + stat.totalTokens, 0);
  const unavailable = usageSync?.coverage.filter((source) => source.records === 0) ?? [];
  const displayName = (agentId: string) =>
    agents.find((agent) => agent.id === agentId)?.name ?? fallbackNames[agentId] ?? agentId;

  const profileUnchanged = (profile: string) =>
    useAgentWorkbenchStore.getState().activeProfileId === profile;

  const handleCreditSync = async () => {
    const profile = activeProfileId;
    setCreditState({ profile, phase: 'syncing' });
    try {
      const usage = await queryClient.fetchQuery({
        queryKey: agentCreditsKey(profile),
        queryFn: () => agentWorkbenchRepository.getCreditUsage(profile, true),
        staleTime: 0,
      });
      if (!profileUnchanged(profile)) return;
      const count = [usage.trae.records || usage.trae.balance, usage.qoder, usage.minimaxUsedMinor != null].filter(Boolean).length;
      setCreditState({ profile, phase: usage.traeSyncError ? 'error' : 'success',
        message: usage.traeSyncError ? '部分 TRAE 明细读取失败，已保留历史数据' :
          `已检查本机记录 · ${count}/3 个平台有数据 · ${new Date().toLocaleTimeString('zh-CN')}` });
    } catch {
      if (profileUnchanged(profile)) setCreditState({ profile, phase: 'error', message: '读取失败，已保留上次记录' });
    }
  };

  const handleCsvImport = async (file: File | undefined) => {
    if (!file) return;
    const profile = activeProfileId;
    setCreditState({ profile, phase: 'syncing' });
    try {
      const result = await agentWorkbenchRepository.importTraeCsv(
        profile,
        new Uint8Array(await file.arrayBuffer())
      );
      if (!profileUnchanged(profile)) return;
      await updateAgentCreditCache(queryClient, profile, result.usage, 'trae');
      setCreditState({
        profile,
        phase: result.imported > 0 ? 'success' : 'unchanged',
        message: result.message ?? `已导入 ${result.imported} 笔明细`,
      });
    } catch {
      if (!profileUnchanged(profile)) return;
      setCreditState({ profile, phase: 'error', message: '导入失败，请检查 CSV' });
    } finally {
      if (csvInputRef.current) csvInputRef.current.value = '';
    }
  };

  return (
    <section className="profile-surface profile-agent-panel" aria-label="各 Agent 平台 Token 消耗分布">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2>Agent 用量</h2>
          <p className="profile-agent-total" data-testid="profile-agent-token-total">
            <strong>{platformStats ? formatTokens.format(grandTotal) : '—'}</strong>
            {platformStats && (
              <span className="profile-agent-token-compact">{formatTokenEquivalent(grandTotal)}</span>
            )}
            <span>Token 总用量</span>
          </p>
          {peak !== null && (
            <p className="mt-1 text-xs text-muted-foreground">单日峰值 {formatTokens.format(peak)} Token</p>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => void onSyncToken()}
            disabled={isSyncingUsage}
            data-testid="sync-token-button"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition disabled:opacity-50 text-neutral-700 dark:text-neutral-300"
            title="检查账号累计并同步本机日志"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncingUsage ? 'animate-spin' : ''}`} />
            {isSyncingUsage ? '正在同步…' : '同步 Token'}
          </button>
          <button
            type="button"
            onClick={handleCreditSync}
            disabled={visibleCreditState.phase === 'syncing'}
            data-testid="sync-credits-button"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition disabled:opacity-50 text-neutral-700 dark:text-neutral-300"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${visibleCreditState.phase === 'syncing' ? 'animate-spin' : ''}`} />
            {visibleCreditState.phase === 'syncing' ? '同步中…' : '同步平台积分'}
          </button>
          <button
            type="button"
            onClick={() => csvInputRef.current?.click()}
            disabled={visibleCreditState.phase === 'syncing'}
            data-testid="import-trae-csv-button"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-dashed border-neutral-300 dark:border-neutral-700 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition text-neutral-600 dark:text-neutral-400"
            title="TRAE Work CN 官方导出明细 CSV 手动导入入口"
          >
            手动导入 TRAE CSV
          </button>
          <input
            ref={csvInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            data-testid="trae-csv-input"
            onChange={(event) => void handleCsvImport(event.target.files?.[0])}
          />
                      <button
              type="button"
              onClick={() => onOpenAuditModal()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-900 dark:bg-neutral-100 hover:bg-neutral-800 dark:hover:bg-white text-white dark:text-neutral-900 transition shadow-sm"
            >
              用量审计明细
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
        </div>
      </div>
      <div className="profile-sync-status" aria-live="polite">
        {visibleCreditState.message && (
          <span data-testid="credit-sync-status" className={visibleCreditState.phase === 'error' ? 'text-red-500' : 'text-neutral-500 dark:text-neutral-400'}>
            {visibleCreditState.message}
          </span>
        )}
      </div>


      {(failed || usageSyncError) && (
        <p role="status" className="my-2 text-xs text-amber-700 dark:text-amber-400">
          {platformStats ? '更新失败，显示上次记录。' : '无法读取 Token，请重试同步。'}
        </p>
      )}

      {children}

      <div className="profile-agent-ledger">
        <div className="profile-ledger-heading">
          <h3>各工具 Token</h3>
        </div>
        {loading && <p className="profile-panel-status" role="status">正在读取用量…</p>}
        {!loading && !failed && statsList.length === 0 && (
          <p className="profile-panel-status">暂无 Token 记录</p>
        )}
        {statsList.length > 0 && (
          <ul className="profile-agent-rows">
            {statsList.map((stat) => {
              const name = displayName(stat.agentId);
              const { data: agentId } = AgentUsageIdSchema.safeParse(stat.agentId);
              const ratio = stat.totalTokens / grandTotal;
              const provenance = stat.accountObservedAt
                ? '账号累计 · ' + new Date(stat.accountObservedAt).toLocaleDateString('zh-CN')
                : stat.officialBilledDays
                  ? '已核对 ' + stat.officialBilledDays + ' 个账单日'
                  : formatTokens.format(stat.recordsCount) + ' 笔本机记录';
              return (
                <li key={stat.agentId}>
                  <button
                    type="button"
                    className="profile-agent-row"
                    aria-label={'查看 ' + name + ' Token 明细'}
                    onClick={() => onOpenAuditModal(agentId)}
                  >
                    <span className="profile-agent-logo"><AgentLogo agentId={stat.agentId} name={name} /></span>
                    <span className="profile-agent-row-name"><strong>{name}</strong><small>{provenance}</small></span>
                    <span className="profile-agent-share" aria-hidden="true"><i style={{ width: ratio * 100 + '%' }} /></span>
                    <span className="profile-agent-row-number">
                      <span className="profile-agent-row-values">
                        <strong>{formatTokens.format(stat.totalTokens)}</strong>
                        <span className="profile-agent-token-compact">{formatTokenEquivalent(stat.totalTokens)}</span>
                      </span>
                      <small>{(ratio * 100).toFixed(1)}%</small>
                    </span>
                    <ChevronRight size={15} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {unavailable.length > 0 && (
          <details className="profile-agent-coverage">
            <summary>{unavailable.length} 个工具暂无可核对的记录</summary>
            <ul>
              {unavailable.map((source) => (
                <li key={source.agentId}><strong>{displayName(source.agentId)}</strong> {source.detail}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}
