/** 显示密码库安全检查结果并提供相关入口。 */

import React from 'react';
import { ChevronDown, ChevronUp, Clock, Copy, ShieldAlert } from 'lucide-react';
import { AppleAnimatedNumber } from '@/design-system';
import type { VaultItemSummary, VaultSecurityAudit } from '../passwordVaultService';

interface VaultSecurityAuditBannerProps {
  securityAudit: VaultSecurityAudit;
  items: VaultItemSummary[];
  showDetails: boolean;
  onToggleDetails: () => void;
  onFixItem: (item: VaultItemSummary) => void;
}

function getAuditGradeInfo(grade: VaultSecurityAudit['health_grade']) {
  switch (grade) {
    case 'A':
      return {
        label: '极佳 · 坚如磐石',
        badgeBg: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400',
      };
    case 'B':
      return {
        label: '良好 · 整体安全',
        badgeBg: 'bg-primary/12 text-primary',
      };
    case 'C':
      return {
        label: '警告 · 存在隐患',
        badgeBg: 'bg-amber-500/12 text-amber-700 dark:text-amber-400',
      };
    case 'D':
    default:
      return {
        label: '高危 · 急需加固',
        badgeBg: 'bg-destructive/12 text-destructive',
      };
  }
}

/**
 * 密码库安全健康审计面板（评分、弱密码/复用/超期统计与可展开修复清单）
 */
export const VaultSecurityAuditBanner: React.FC<VaultSecurityAuditBannerProps> = ({
  securityAudit,
  items,
  showDetails,
  onToggleDetails,
  onFixItem,
}) => {
  const gradeInfo = getAuditGradeInfo(securityAudit.health_grade);

  return (
    <div data-gsap-item className="apple-bento-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="flex items-center justify-center w-14 h-14 rounded-[16px] bg-foreground/[0.04] border border-border/60 font-bold text-2xl font-mono">
            <span
              className={
                securityAudit.health_score >= 80
                  ? 'text-emerald-500'
                  : securityAudit.health_score >= 60
                  ? 'text-primary'
                  : 'text-destructive'
              }
            >
              <AppleAnimatedNumber value={securityAudit.health_score} />
            </span>
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-semibold text-[15px] text-foreground">密码安全健康评分</h3>
              <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${gradeInfo.badgeBg}`}>
                {securityAudit.health_grade} 级 · {gradeInfo.label}
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              全盘审计 {securityAudit.total_items} 条凭据 · Windows 凭据哈希离线比对 · 绝不泄露明文
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] bg-foreground/[0.035] border border-border/50">
            <ShieldAlert
              className={`w-3.5 h-3.5 ${
                securityAudit.weak_password_count > 0 ? 'text-destructive' : 'text-emerald-500'
              }`}
            />
            <span>
              弱密码: <strong>{securityAudit.weak_password_count}</strong>
            </span>
          </div>
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] bg-foreground/[0.035] border border-border/50">
            <Copy
              className={`w-3.5 h-3.5 ${
                securityAudit.reused_password_count > 0 ? 'text-amber-500' : 'text-emerald-500'
              }`}
            />
            <span>
              重复使用: <strong>{securityAudit.reused_password_count}</strong>
            </span>
          </div>
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] bg-foreground/[0.035] border border-border/50">
            <Clock className="w-3.5 h-3.5 text-muted-foreground" />
            <span>
              长期未改: <strong>{securityAudit.stale_password_count}</strong>
            </span>
          </div>

          {securityAudit.issues.length > 0 && (
            <button
              type="button"
              onClick={onToggleDetails}
              className="inline-flex items-center gap-1 text-primary hover:underline font-medium text-xs ml-1"
            >
              {showDetails ? '收起详情' : `查看 ${securityAudit.issues.length} 项风险`}
              {showDetails ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {showDetails && securityAudit.issues.length > 0 && (
        <div className="mt-4 pt-4 border-t border-border/60 space-y-2">
          <div className="text-xs font-semibold text-muted-foreground mb-2">
            检测到的潜在安全风险清单：
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-56 overflow-y-auto pr-1">
            {securityAudit.issues.map((issue, idx) => {
              const targetItem = items.find((it) => it.id === issue.item_id);
              return (
                <div
                  key={idx}
                  className="p-3 rounded-[12px] border border-border/60 bg-foreground/[0.025] flex items-start justify-between gap-3 text-xs"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-semibold text-foreground truncate flex items-center gap-1.5">
                      <span
                        className={`w-2 h-2 rounded-full ${
                          issue.issue_type === 'weak' ? 'bg-destructive' : 'bg-amber-500'
                        }`}
                      />
                      {issue.title}
                    </div>
                    <div className="text-muted-foreground text-[11px] leading-tight">
                      {issue.description}
                    </div>
                  </div>
                  {targetItem && (
                    <button
                      type="button"
                      onClick={() => onFixItem(targetItem)}
                      className="apple-pressable px-2.5 py-1 rounded-[8px] bg-card border border-border text-primary text-[11px] font-semibold shrink-0 transition"
                    >
                      立即修改
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
