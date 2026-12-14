/** 在聊天消息旁呈现办公工具执行阶段和结果。 */

import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Database,
  Lock,
  type LucideIcon,
} from 'lucide-react';
import type { OfficeToolTraceItem, ToolDataStatus } from '../office/officeTypes';

interface OfficeToolTraceBarProps {
  traces: OfficeToolTraceItem[];
}

function getStatusBadgeMeta(status: ToolDataStatus): {
  badgeText: string;
  badgeClass: string;
  Icon: LucideIcon;
} {
  switch (status) {
    case 'ok':
      return {
        badgeText: '已读取',
        badgeClass:
          'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300',
        Icon: CheckCircle2,
      };
    case 'empty':
      return {
        badgeText: '确无记录',
        badgeClass:
          'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-500/30 dark:bg-slate-500/10 dark:text-slate-300',
        Icon: Database,
      };
    case 'stale_cache':
      return {
        badgeText: '旧缓存',
        badgeClass:
          'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-300',
        Icon: Clock,
      };
    case 'no_permission':
      return {
        badgeText: '无权限',
        badgeClass:
          'border-purple-200 bg-purple-50 text-purple-700 dark:border-purple-500/30 dark:bg-purple-500/10 dark:text-purple-300',
        Icon: Lock,
      };
    case 'query_error':
    default:
      return {
        badgeText: '查询失败',
        badgeClass:
          'border-red-200 bg-red-50 text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300',
        Icon: AlertCircle,
      };
  }
}

/**
 * 轻量数据读取与来源状态栏（只向用户展示查了什么、结果来自哪里、真实状态如何）
 */
export const OfficeToolTraceBar: React.FC<OfficeToolTraceBarProps> = ({ traces }) => {
  if (!traces || traces.length === 0) return null;

  return (
    <div
      data-testid="office-tool-traces"
      className="mb-2.5 rounded-xl border border-border/80 bg-surface-subtle/60 px-3 py-2 space-y-1.5"
    >
      <div className="text-[11px] font-medium text-muted-foreground flex items-center justify-between">
        <span>已核验本机数据源</span>
        <span className="font-mono text-[10px]">{traces.length} 步</span>
      </div>
      <div className="space-y-1">
        {traces.map((tr) => {
          const { badgeText, badgeClass, Icon } = getStatusBadgeMeta(tr.status);
          return (
            <div
              key={tr.id}
              data-testid={`office-trace-${tr.toolName}`}
              data-trace-status={tr.status}
              className="flex flex-wrap items-start gap-1.5 text-xs leading-snug"
            >
              <span
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10.5px] font-medium shrink-0 ${badgeClass}`}
              >
                <Icon className="w-3 h-3 shrink-0" strokeWidth={1.85} />
                <span>{badgeText}</span>
              </span>
              <span className="font-medium text-foreground">{tr.label}</span>
              <span className="text-muted-foreground">· 来源：{tr.sourceLabel}</span>
              {tr.summary && (
                <span className="text-muted-foreground basis-full pl-1 text-[11px]">
                  {tr.summary}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
