/** 呈现晨报执行时间、状态和失败原因。 */

import React from 'react';
import { History, RefreshCw } from 'lucide-react';
import type { AutomationHistoryItem } from '@/features/automation/types';
import { AppleAnimatedNumber } from '@/design-system';

interface AutomationHistoryTableProps {
  historyRuns: AutomationHistoryItem[];
  isLoadingHistory: boolean;
  onRefresh: () => void;
}

export const AutomationHistoryTable: React.FC<AutomationHistoryTableProps> = ({
  historyRuns,
  isLoadingHistory,
  onRefresh,
}) => {
  return (
    <div data-gsap-item className="apple-bento-card p-5 sm:p-6 space-y-4 min-w-0">
      <div className="flex items-center justify-between pb-3.5 border-b border-border/60">
        <div className="flex items-center gap-2 min-w-0">
          <History className="w-4 h-4 text-amber-500 shrink-0" strokeWidth={1.9} />
          <h3 className="text-[15px] font-semibold tracking-tight text-foreground truncate">
            执行历史与投递日志
          </h3>
          <span className="rounded-full bg-foreground/[0.06] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-muted-foreground shrink-0">
            <AppleAnimatedNumber value={historyRuns.length} suffix=" 条" />
          </span>
        </div>

        <button
          onClick={onRefresh}
          disabled={isLoadingHistory}
          className="apple-pressable h-7 flex items-center gap-1.5 px-2.5 rounded-[8px] border border-border bg-background/70 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-surface-subtle transition disabled:opacity-50 shrink-0"
          title="刷新历史日志"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${isLoadingHistory ? 'animate-spin' : ''}`}
            strokeWidth={1.8}
          />
          <span>刷新</span>
        </button>
      </div>

      {historyRuns.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="border-b border-border/60 text-muted-foreground font-medium">
                <th className="py-2.5 px-3">执行时间</th>
                <th className="py-2.5 px-3">类型</th>
                <th className="py-2.5 px-3">投递状态</th>
                <th className="py-2.5 px-3">收件邮箱</th>
                <th className="py-2.5 px-3">邮件主题 / Message ID</th>
                <th className="py-2.5 px-3">尝试次数</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/40 font-mono text-[11px]">
              {historyRuns.map((item) => (
                <tr key={item.id} className="hover:bg-foreground/[0.025] transition-colors">
                  <td className="py-2.5 px-3 text-muted-foreground whitespace-nowrap">
                    {new Date(item.executedAt).toLocaleString()}
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    <span className="px-2 py-0.5 rounded-full bg-foreground/[0.06] text-[10.5px] text-muted-foreground font-sans">
                      {item.kind === 'test_send' ? '演练测试' : '定时调度'}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    {(() => {
                      const isDryRun =
                        item.status === 'dry_run_success' ||
                        item.kind === 'test_send' ||
                        Boolean(item.isDryRun) ||
                        (typeof item.providerMessageId === 'string' &&
                          item.providerMessageId.startsWith('resend_dryrun_'));

                      if (isDryRun) {
                        if (item.status === 'failed_terminal') {
                          return (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-sans font-medium bg-red-500/12 text-red-600 dark:text-red-400">
                              ✕ 演练失败
                            </span>
                          );
                        }
                        return (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-sans font-medium bg-purple-500/12 text-purple-600 dark:text-purple-400">
                            ◎ 演练成功 (未外发)
                          </span>
                        );
                      }

                      if (item.status === 'sent') {
                        return (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-sans font-medium bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
                            ● 服务商已受理
                          </span>
                        );
                      }

                      if (item.status === 'retryable_failed') {
                        return (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-sans font-medium bg-amber-500/12 text-amber-600 dark:text-amber-400">
                            ▲ 投递失败 (待重试)
                          </span>
                        );
                      }

                      if (item.status === 'uncertain') {
                        return (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-sans font-medium bg-purple-500/12 text-purple-600 dark:text-purple-400">
                            ◆ 状态未知 (待对账)
                          </span>
                        );
                      }

                      if (item.status === 'missed') {
                        return (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-sans font-medium bg-foreground/[0.06] text-muted-foreground">
                            ○ 超期已弃发
                          </span>
                        );
                      }

                      if (item.status === 'sending') {
                        return (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-sans font-medium bg-sky-500/12 text-sky-600 dark:text-sky-400">
                            ◐ 发送中
                          </span>
                        );
                      }

                      return (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-sans font-medium bg-red-500/12 text-red-600 dark:text-red-400">
                          ✕ 投递失败
                        </span>
                      );
                    })()}
                  </td>
                  <td className="py-2.5 px-3 font-sans truncate max-w-[160px] text-foreground">
                    {item.recipientEmail || '-'}
                  </td>
                  <td className="py-2.5 px-3 max-w-[260px]">
                    <div className="font-sans font-medium text-foreground truncate">
                      {item.subject || '-'}
                    </div>
                    {item.providerMessageId && (
                      <div className="text-[10px] text-muted-foreground truncate font-mono">
                        {item.providerMessageId.startsWith('resend_dryrun_')
                          ? `演练模拟 ID: ${item.providerMessageId}`
                          : `Resend 消息 ID: ${item.providerMessageId}`}
                      </div>
                    )}
                    {item.errorMessage && (
                      <div
                        className="text-[10px] text-red-600 dark:text-red-400 truncate"
                        title={item.errorMessage}
                      >
                        错误: {item.errorMessage}
                      </div>
                    )}
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap text-muted-foreground">
                    {item.attemptCount} / 3
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="py-12 text-center text-xs text-muted-foreground space-y-1.5">
          <p>暂无历史投递记录</p>
          <p className="text-[11px] text-muted-foreground/75">
            点击上方“立即测试发送”可随时体验一次晨报数据聚合与演练投递
          </p>
        </div>
      )}
    </div>
  );
};
