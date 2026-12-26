import { useShallow } from 'zustand/react/shallow';
/** 集中展示平台代理用量及手动同步操作。 */

import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Coins,
  ArrowDownCircle,
  ArrowUpCircle,
  Database,
  RefreshCw,
  FolderDown,
  CheckCircle2,
} from 'lucide-react';
import { useAgentWorkbenchStore } from '../agentWorkbenchStore';
import { agentWorkbenchRepository } from '../agentWorkbenchRepository';
import { AgentUsageIdSchema } from '@personal-hub/contracts';

interface TokenDashboardModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const TokenDashboardModal: React.FC<TokenDashboardModalProps> = ({
  isOpen,
  onClose,
}) => {
  const {
    usageSync, usageSyncError, usageRevision, isManualSyncingUsage, syncUsage,
    tokenStats,
    tokenRecords,
    tokenFilter,
    isLoadingStats,
    loadTokenStats,
    loadTokenRecords,
    loadAgents,
    setTokenFilter,
    importCodexHistory,
    agents,
    activeProfileId,
  } = useAgentWorkbenchStore(useShallow(state => ({
    usageSync: state.usageSync,
    usageSyncError: state.usageSyncError,
    usageRevision: state.usageRevision,
    isManualSyncingUsage: state.isManualSyncingUsage,
    syncUsage: state.syncUsage,
    tokenStats: state.tokenStats,
    tokenRecords: state.tokenRecords,
    tokenFilter: state.tokenFilter,
    isLoadingStats: state.isLoadingStats,
    loadTokenStats: state.loadTokenStats,
    loadTokenRecords: state.loadTokenRecords,
    loadAgents: state.loadAgents,
    setTokenFilter: state.setTokenFilter,
    importCodexHistory: state.importCodexHistory,
    agents: state.agents,
    activeProfileId: state.activeProfileId,
  })));

  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const billingInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      void loadAgents();
      void loadTokenStats();
    }
  }, [isOpen, loadAgents, loadTokenStats]);

  useEffect(() => {
    // 同步完成后 store 已刷新汇总，这里只取当前筛选下的明细。
    if (isOpen) void loadTokenRecords();
  }, [isOpen, usageRevision, loadTokenRecords]);

  if (!isOpen) return null;

  const handleImportCodex = async () => {
    setIsImporting(true);
    setImportStatus(null);
    try {
      const res = await importCodexHistory();
      setImportStatus(
        `导入完成：已新增 ${res.importedCount} 条历史，跳过重复 ${res.skippedCount} 条，累计总量未重复累加。`
      );
    } catch (err: any) {
      setImportStatus(`导入失败：${err?.message || '未知错误'}`);
    } finally {
      setIsImporting(false);
    }
  };

  const handleImportDeepSeek = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setImportStatus(null);
    setIsImporting(true);
    try {
      if (file.size > 8 * 1024 * 1024) throw new Error('导出文件超出 8 MB');
      const result = await agentWorkbenchRepository.importDeepSeekBilling(
        activeProfileId,
        new Uint8Array(await file.arrayBuffer()),
      );
      setImportStatus(`已读取 ${result.days} 个账单日，更新 ${result.changedDays} 天。DeepSeek Harness 累计 ${result.toolTotal.toLocaleString()} Token。`);
      await Promise.all([loadTokenStats(), loadTokenRecords(), syncUsage()]);
    } catch (error) {
      setImportStatus(`导入失败 · ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setIsImporting(false);
    }
  };

  const formatTokens = (val: number | undefined) => {
    if (val === undefined || val === null) return '0';
    return val.toLocaleString();
  };

  const displayAgent = (id: string) =>
    id === 'minimax-code' ? 'MiniMax Code' : id === 'codebuddy-ide' ? 'CodeBuddy IDE' : agents.find((agent) => agent.id === id)?.name ?? id;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm" data-testid="token-dashboard-modal">
      <div className="bg-neutral-900 border border-neutral-800 rounded-2xl w-full max-w-4xl max-h-[85vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-neutral-800 bg-neutral-900/80">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-amber-500/10 text-amber-400">
              <Coins className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-neutral-100">
                Token 统计与用量审计
              </h2>
              <p className="text-xs text-neutral-400">
                记录新任务实际返回用量，支持官方导出与本地历史去重导入
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          <section className="rounded-xl border border-neutral-700 p-3 space-y-2" data-testid="agent-usage-coverage">
            <div className="flex justify-between text-xs"><span>同步状态</span><button disabled={isManualSyncingUsage} onClick={() => void syncUsage(true)}>{isManualSyncingUsage ? '采集中…' : '立即同步'}</button></div>
            {usageSyncError && <p role="alert" className="text-xs text-amber-400">{usageSyncError}</p>}
            {usageSync && (
              <details className="text-[11px] text-neutral-400">
                <summary className="cursor-pointer">
                  {usageSync.coverage.filter(c => c.status === 'synced').length} 个工具已同步
                  {usageSync.coverage.some(c => c.status === 'error' || c.status === 'partial') && ' · 部分未同步'}
                  {' · 查看详情'}
                </summary>
                {usageSync.coverage.map(c => <div key={c.agentId} className="text-[11px] text-neutral-400"><strong className="text-neutral-200">{displayAgent(c.agentId)}</strong> · {({ synced: '已同步', partial: '部分可读', unavailable: '用量暂不可获取', error: '采集失败' })[c.status]}<span className="ml-2">{c.detail}</span></div>)}
              </details>
            )}
          </section>
          {/* Summary Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-neutral-800/40 border border-neutral-800 p-4 rounded-xl">
              <div className="text-xs text-neutral-400 mb-1 flex items-center justify-between">
                <span>已记录 Token</span>
                <Coins className="w-4 h-4 text-amber-400" />
              </div>
              <div className="text-2xl font-bold text-neutral-100 font-mono" data-testid="token-stat-total">
                {formatTokens(tokenStats?.totalTokens)}
              </div>
              <div className="text-[11px] text-neutral-500 mt-1">
                共 {tokenStats?.recordsCount ?? 0} 条记录
              </div>
              <div className="text-[10px] text-neutral-500 mt-0.5" data-testid="token-provenance">
                实际 {Math.max(0, (tokenStats?.recordsCount ?? 0) - (tokenStats?.estimatedCount ?? 0) - (tokenStats?.unknownUsageCount ?? 0))} ·
                估算 {tokenStats?.estimatedCount ?? 0} ·
                缺失 {tokenStats?.unknownUsageCount ?? 0}
              </div>
            </div>

            <div className="bg-neutral-800/40 border border-neutral-800 p-4 rounded-xl">
              <div className="text-xs text-neutral-400 mb-1 flex items-center justify-between">
                <span>输入 Token</span>
                <ArrowDownCircle className="w-4 h-4 text-blue-400" />
              </div>
              <div className="text-2xl font-bold text-neutral-100 font-mono" data-testid="token-stat-input">
                {formatTokens(tokenStats?.totalInputTokens)}
              </div>
            </div>

            <div className="bg-neutral-800/40 border border-neutral-800 p-4 rounded-xl">
              <div className="text-xs text-neutral-400 mb-1 flex items-center justify-between">
                <span>缓存命中 Token</span>
                <Database className="w-4 h-4 text-purple-400" />
              </div>
              <div className="text-2xl font-bold text-neutral-100 font-mono" data-testid="token-stat-cached">
                {formatTokens(tokenStats?.totalCachedTokens)}
              </div>
            </div>

            <div className="bg-neutral-800/40 border border-neutral-800 p-4 rounded-xl">
              <div className="text-xs text-neutral-400 mb-1 flex items-center justify-between">
                <span>输出 Token</span>
                <ArrowUpCircle className="w-4 h-4 text-emerald-400" />
              </div>
              <div className="text-2xl font-bold text-neutral-100 font-mono" data-testid="token-stat-output">
                {formatTokens(tokenStats?.totalOutputTokens)}
              </div>
            </div>
          </div>

          {/* Action and Import Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-3 bg-neutral-800/30 border border-neutral-800 rounded-xl">
            <div className="flex items-center gap-2">
              <button
                onClick={handleImportCodex}
                disabled={isImporting}
                data-testid="import-codex-history-btn"
                className="flex items-center gap-1.5 px-3 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-medium rounded-lg border border-neutral-700 transition-colors disabled:opacity-50"
              >
                <FolderDown className="w-3.5 h-3.5 text-blue-400" />
                {isImporting ? '正在解析导入...' : '导入 Codex 本地历史用量'}
              </button>
              <input type="file" ref={billingInput} accept=".zip,.csv" hidden onChange={handleImportDeepSeek} />
              <button
                type="button"
                onClick={() => billingInput.current?.click()}
                disabled={isImporting}
                title="选择 DeepSeek 开放平台的用量 ZIP 或 amount CSV"
                className="flex items-center gap-1.5 px-3 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-medium rounded-lg border border-neutral-700 transition-colors disabled:opacity-50"
              >
                <FolderDown className="w-3.5 h-3.5 text-blue-400" />
                导入 DeepSeek 账单
              </button>
              <button
                onClick={() => {
                  loadTokenStats();
                  loadTokenRecords();
                }}
                disabled={isLoadingStats}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-medium rounded-lg border border-neutral-700 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingStats ? 'animate-spin' : ''}`} />
                刷新
              </button>
            </div>

            {/* Filter */}
            <div className="flex items-center gap-2">
              <select
                aria-label="筛选 Agent"
                value={tokenFilter.agentId || ''}
                onChange={(e) =>
                  setTokenFilter({ agentId: AgentUsageIdSchema.safeParse(e.target.value).data })
                }
                className="bg-neutral-900 border border-neutral-700 text-neutral-200 text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-blue-500"
              >
                <option value="">全部 Agent</option>
                <option value="minimax-code">MiniMax Code</option>
                <option value="codebuddy-ide">CodeBuddy IDE</option>
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {importStatus && (
            <div className="flex items-center gap-2 p-3 bg-blue-950/40 border border-blue-800/60 rounded-xl text-xs text-blue-300">
              <CheckCircle2 className="w-4 h-4 text-blue-400 shrink-0" />
              <span>{importStatus}</span>
            </div>
          )}

          {/* Records Table */}
          <div className="border border-neutral-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-neutral-300">
                <thead className="bg-neutral-800/60 text-neutral-400 border-b border-neutral-800 font-medium">
                  <tr>
                    <th className="px-3 py-2.5">记录时间</th>
                    <th className="px-3 py-2.5">Agent</th>
                    <th className="px-3 py-2.5">模型</th>
                    <th className="px-3 py-2.5 text-right">输入</th>
                    <th className="px-3 py-2.5 text-right">缓存</th>
                    <th className="px-3 py-2.5 text-right">输出</th>
                    <th className="px-3 py-2.5 text-right">总计</th>
                    <th className="px-3 py-2.5">来源</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-800/60 font-mono">
                  {tokenRecords.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-neutral-500 font-sans">
                        暂无符合条件的 Token 用量记录
                      </td>
                    </tr>
                  ) : (
                    tokenRecords.map((r) => (
                      <tr key={r.id} className="hover:bg-neutral-800/30">
                        <td className="px-3 py-2 text-neutral-400 font-sans whitespace-nowrap">
                          {new Date(r.recordedAt).toLocaleString('zh-CN', {
                            month: '2-digit',
                            day: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                            hour12: false,
                          })}
                        </td>
                        <td className="px-3 py-2 font-sans font-medium text-neutral-200">
                          {displayAgent(r.agentId)}
                        </td>
                        <td className="px-3 py-2 text-neutral-300 truncate max-w-[120px]">
                          {r.model}
                        </td>
                        <td className="px-3 py-2 text-right text-blue-400">
                          {r.source === 'usage_unavailable' ? '未知' : formatTokens(r.inputTokens)}
                        </td>
                        <td className="px-3 py-2 text-right text-purple-400">
                          {r.source === 'usage_unavailable' ? '未知' : formatTokens(r.cachedTokens)}
                        </td>
                        <td className="px-3 py-2 text-right text-emerald-400">
                          {r.source === 'usage_unavailable' ? '未知' : formatTokens(r.outputTokens)}
                        </td>
                        <td className="px-3 py-2 text-right text-neutral-100 font-semibold">
                          {r.source === 'usage_unavailable' ? '未知' : formatTokens(r.totalTokens)}
                        </td>
                        <td className="px-3 py-2 font-sans">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] ${
                              r.source === 'actual_tool_output'
                                ? 'bg-emerald-950/60 text-emerald-400 border border-emerald-800/40'
                                : r.source === 'official_export'
                                ? 'bg-blue-950/60 text-blue-400 border border-blue-800/40'
                                : 'bg-neutral-800 text-neutral-400'
                            }`}
                          >
                            {r.source === 'actual_tool_output'
                              ? '实时回传'
                              : r.source === 'usage_unavailable' ? '工具未提供'
                              : r.source === 'ccusage_snapshot' ? 'ccusage 会话快照'
                              : r.source === 'official_export'
                              ? '官方记录'
                              : '历史导入'}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end px-6 py-3 border-t border-neutral-800 bg-neutral-900/80 text-xs text-neutral-400">
          <button
            onClick={onClose}
            className="px-4 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 rounded-lg transition-colors"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};
