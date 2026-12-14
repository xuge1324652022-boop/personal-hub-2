import { useShallow } from 'zustand/react/shallow';
/** 装配晨报规则、收件人与历史视图，调用自动化 Store 完成配置。 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Mail,
  Clock,
  Globe,
  Sparkles,
  BookOpen,
  CheckSquare,
  ShieldCheck,
  AlertCircle,
  RefreshCw,
  Eye,
  CheckCircle2,
  Send,
  Activity,
} from 'lucide-react';
import { useAutomationStore } from '@/features/automation/automationStore';
import { COMMON_TIMEZONES } from '@/features/automation/timezoneService';
import { useAuthStore } from '@/features/auth/authStore';
import {
  APPLE_MOTION,
  AppleIconBadge,
  ApplePageHeader,
  AppleSlidingSegmented,
  gsap,
  shouldSkipMotion,
} from '@/design-system';
import { AutomationHistoryTable } from '@/features/automation/components/AutomationHistoryTable';
import { SavedRecipients } from '@/features/automation/components/SavedRecipients';
import { ScheduledRecipients } from '@/features/automation/components/ScheduledRecipients';

/**
 * M11 自动化规则板块（模块化编排 + Apple Sequoia Bento 升级）
 */
export const AutomationsPage: React.FC = () => {
  const { user, session } = useAuthStore(useShallow(({ user, session }) => ({ user, session })));
  const {
    rule,
    isLoading,
    isSaving,
    syncStatus,
    activeUserId,
    lastError,
    previewDigest,
    historyRuns,
    isLoadingHistory,
    isTestSending,
    initializeForUser,
    updateRuleFields,
    saveRule,
    generatePreview,
    loadExecutionHistory,
    triggerTestSendNow,
  } = useAutomationStore(useShallow(state => ({
    rule: state.rule,
    isLoading: state.isLoading,
    isSaving: state.isSaving,
    syncStatus: state.syncStatus,
    activeUserId: state.activeUserId,
    lastError: state.lastError,
    previewDigest: state.previewDigest,
    historyRuns: state.historyRuns,
    isLoadingHistory: state.isLoadingHistory,
    isTestSending: state.isTestSending,
    initializeForUser: state.initializeForUser,
    updateRuleFields: state.updateRuleFields,
    saveRule: state.saveRule,
    generatePreview: state.generatePreview,
    loadExecutionHistory: state.loadExecutionHistory,
    triggerTestSendNow: state.triggerTestSendNow,
  })));

  const [previewMode, setPreviewMode] = useState<'html' | 'text'>('html');
  const [saveSuccessNotice, setSaveSuccessNotice] = useState<string | null>(null);
  const [testSendNotice, setTestSendNotice] = useState<{
    success: boolean;
    message: string;
  } | null>(null);
  const previewBodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    initializeForUser(user?.id || null);
  }, [user?.id, initializeForUser]);

  // 切换预览模式或更新摘要时 GSAP 柔和过渡
  useEffect(() => {
    if (!previewBodyRef.current || shouldSkipMotion()) return;
    gsap.fromTo(
      previewBodyRef.current,
      { opacity: 0, y: 6 },
      { opacity: 1, y: 0, duration: 0.26, ease: APPLE_MOTION.easeOut, clearProps: 'transform' }
    );
  }, [previewMode, previewDigest?.subject]);

  const updatePrimaryRecipient = () => {
    if (user?.email && rule?.recipientEmail !== user.email) {
      updateRuleFields({ recipientEmail: user.email });
    }
  };

  const handleSave = async () => {
    setSaveSuccessNotice(null);
    updatePrimaryRecipient();
    const result = await saveRule();
    if (result.success) {
      setSaveSuccessNotice(result.message);
      setTimeout(() => setSaveSuccessNotice(null), 4000);
    }
  };

  const handleTestSend = async () => {
    setTestSendNotice(null);
    updatePrimaryRecipient();
    const result = await triggerTestSendNow();
    setTestSendNotice(result);
    setTimeout(() => setTestSendNotice(null), 6000);
  };

  if (isLoading || !rule || activeUserId !== (user?.id ?? null)) {
    return (
      <div className="flex items-center justify-center py-20 text-muted-foreground text-sm">
        <RefreshCw className="w-5 h-5 animate-spin mr-2" />
        <span>正在载入自动化规则...</span>
      </div>
    );
  }

  return (
    <div className="v3-page max-w-5xl mx-auto space-y-5 pb-10 min-w-0">
      <ApplePageHeader
        title="自动化规则"
        subtitle="关机执行设计 · 云端 Cron 与 Worker 定时调度 · 前端零明文发信密钥"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`text-[11px] px-2.5 py-0.5 rounded-full font-semibold ${
                syncStatus === 'synced'
                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                  : syncStatus === 'error'
                  ? 'bg-red-500/12 text-red-700 dark:text-red-400'
                  : syncStatus === 'has_drafts'
                  ? 'bg-amber-500/12 text-amber-700 dark:text-amber-400'
                  : 'bg-foreground/[0.06] text-muted-foreground'
              }`}
            >
              {syncStatus === 'synced'
                ? '● 云端规则已同步'
                : syncStatus === 'error'
                ? '● 同步异常'
                : syncStatus === 'has_drafts'
                ? '● 本地修改待同步'
                : '● 本地草稿已保存'}
            </span>

            <span
              data-testid="automations-rule-status-badge"
              className={`text-[11px] px-2.5 py-0.5 rounded-full font-semibold ${
                !rule.enabled
                  ? 'bg-foreground/[0.06] text-muted-foreground'
                  : 'bg-amber-500/12 text-amber-700 dark:text-amber-400'
              }`}
            >
              {!rule.enabled ? '○ 定时调度已停用' : '▲ 云端调度器待部署 (M3 第二单元)'}
            </span>
          </div>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 min-w-0">
        {/* 左侧：规则配置 Apple Bento 卡 */}
        <div className="lg:col-span-5 space-y-5 min-w-0">
          <div data-gsap-item className="apple-bento-card p-5 sm:p-6 space-y-5">
            <div className="flex items-center justify-between pb-3.5 border-b border-border/60">
              <div className="flex items-center gap-2.5 min-w-0">
                <AppleIconBadge
                  icon={Mail}
                  gradient="linear-gradient(180deg, #5AC8FA 0%, #007AFF 100%)"
                  size="sm"
                />
                <div className="min-w-0">
                  <h3 className="text-[14.5px] font-semibold text-foreground">每日晨报调度规则</h3>
                  <p className="text-[11.5px] text-muted-foreground">定时汇总当日课表与重点待办</p>
                </div>
              </div>

              <label className="relative inline-flex items-center cursor-pointer shrink-0">
                <input
                  data-testid="automations-enabled-toggle"
                  type="checkbox"
                  checked={rule.enabled}
                  onChange={(e) => updateRuleFields({ enabled: e.target.checked })}
                  className="sr-only peer"
                />
                <div className="w-[42px] h-[25px] bg-foreground/20 rounded-full peer peer-checked:after:translate-x-[17px] after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-[21px] after:w-[21px] after:shadow-sm after:transition-transform peer-checked:bg-[#34c759]" />
              </label>
            </div>

            <div className="space-y-4 text-xs">
              <div className="space-y-1.5">
                <label className="font-semibold text-foreground flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-muted-foreground" />
                  <span>触发时间 (当地时间)</span>
                </label>
                <input
                  data-testid="automations-send-time-input"
                  type="time"
                  value={rule.sendTime}
                  onChange={(e) => updateRuleFields({ sendTime: e.target.value })}
                  className="w-full px-3 py-2 rounded-[10px] bg-background border border-border focus:ring-2 focus:ring-primary/35 font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold text-foreground flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-muted-foreground" />
                  <span>所属时区 (IANA 时区标准)</span>
                </label>
                <select
                  value={rule.timezone}
                  onChange={(e) => updateRuleFields({ timezone: e.target.value })}
                  className="w-full px-3 py-2 rounded-[10px] bg-background border border-border focus:ring-2 focus:ring-primary/35 text-xs"
                >
                  {COMMON_TIMEZONES.map((tz) => (
                    <option key={tz.value} value={tz.value}>
                      {tz.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="automation-scheduled-recipient" className="font-semibold text-foreground flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-muted-foreground" />
                  <span>定时收件邮箱</span>
                </label>
                <input
                  id="automation-scheduled-recipient"
                  data-testid="automations-email-input"
                  aria-describedby="automation-scheduled-recipient-note"
                  type="email"
                  readOnly={Boolean(user?.email)}
                  value={user?.email ?? rule.recipientEmail}
                  onChange={(e) => updateRuleFields({ recipientEmail: e.target.value })}
                  placeholder="yourname@domain.com"
                  className="w-full px-3 py-2 rounded-[10px] bg-background border border-border focus:ring-2 focus:ring-primary/35"
                />
                <p id="automation-scheduled-recipient-note" className="text-muted-foreground">
                  已验证的登录主邮箱默认接收。
                </p>
              </div>

              {user && session?.access_token && (
                <ScheduledRecipients key={user.id} userId={user.id} accessToken={session.access_token} />
              )}

              <SavedRecipients key={activeUserId ?? 'guest'} userId={activeUserId} digest={previewDigest} />

              <div className="pt-2.5 border-t border-border/60 space-y-2.5">
                <span className="font-semibold text-foreground block">晨报内容包含项</span>

                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rule.includeSchedule}
                    onChange={(e) => updateRuleFields({ includeSchedule: e.target.checked })}
                    className="rounded border-border text-primary focus:ring-primary"
                  />
                  <span className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
                    <BookOpen className="w-3.5 h-3.5 text-blue-500" />
                    <span>今日排课汇总 (含单双周与教室)</span>
                  </span>
                </label>

                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rule.includeTasks}
                    onChange={(e) => updateRuleFields({ includeTasks: e.target.checked })}
                    className="rounded border-border text-primary focus:ring-primary"
                  />
                  <span className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
                    <CheckSquare className="w-3.5 h-3.5 text-emerald-500" />
                    <span>今日截止与高优待办任务</span>
                  </span>
                </label>

                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rule.aiSummaryEnabled}
                    onChange={(e) => updateRuleFields({ aiSummaryEnabled: e.target.checked })}
                    className="rounded border-border text-primary focus:ring-primary"
                  />
                  <span className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
                    <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                    <span>AI 晨间智能导语润色 (带超时降级防护)</span>
                  </span>
                </label>

                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(rule.includeHealthSummary)}
                    onChange={(e) => updateRuleFields({ includeHealthSummary: e.target.checked })}
                    className="rounded border-border text-primary focus:ring-primary"
                  />
                  <span className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
                    <Activity className="w-3.5 h-3.5 text-rose-500" />
                    <span>附带个人健康与运动摘要 (默认关闭 · 隐私保护)</span>
                  </span>
                </label>
              </div>
            </div>

            {lastError && (
              <div className="p-3 rounded-[12px] bg-red-500/10 border border-red-500/25 text-red-700 dark:text-red-400 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{lastError}</span>
              </div>
            )}

            {saveSuccessNotice && (
              <div className="p-3 rounded-[12px] bg-emerald-500/10 border border-emerald-500/25 text-emerald-700 dark:text-emerald-400 text-xs flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{saveSuccessNotice}</span>
              </div>
            )}

            {testSendNotice && (
              <div
                className={`p-3 rounded-[12px] border text-xs flex items-start gap-2 ${
                  testSendNotice.success
                    ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-400'
                    : 'bg-red-500/10 border-red-500/25 text-red-700 dark:text-red-400'
                }`}
              >
                {testSendNotice.success ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span>{testSendNotice.message}</span>
              </div>
            )}

            <div className="pt-3.5 border-t border-border/60 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleTestSend}
                disabled={isTestSending || isSaving}
                className="apple-pressable h-8 flex items-center gap-1.5 px-3 rounded-[10px] border border-border bg-background/70 hover:bg-surface-subtle text-foreground text-xs font-medium disabled:opacity-50 transition"
                title="即刻使用当前数据与配置演练渲染发信 (安全演练模式)"
              >
                {isTestSending ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-primary" strokeWidth={1.8} />
                ) : (
                  <Send className="w-3.5 h-3.5 text-primary" strokeWidth={1.8} />
                )}
                <span>{isTestSending ? '正在演练…' : '测试投递（演练）'}</span>
              </button>

              <button
                data-testid="automations-save-btn"
                onClick={handleSave}
                disabled={isSaving}
                className="apple-pressable h-8 flex items-center gap-1.5 px-3.5 rounded-[10px] bg-primary text-primary-foreground text-xs font-semibold shadow-sm disabled:opacity-50 transition"
              >
                {isSaving ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" strokeWidth={1.8} />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.8} />
                )}
                <span>{isSaving ? '正在保存...' : '保存规则配置'}</span>
              </button>
            </div>
          </div>
        </div>

        {/* 右侧：实时渲染预览 Bento 卡（带 GSAP 胶囊滑块） */}
        <div className="lg:col-span-7 space-y-4 min-w-0">
          <div data-gsap-item className="apple-bento-card p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3.5 border-b border-border/60">
              <div className="flex items-center gap-2 min-w-0">
                <Eye className="w-4 h-4 text-primary shrink-0" strokeWidth={1.9} />
                <h3 className="text-[14.5px] font-semibold text-foreground">
                  每日邮件实时预览
                </h3>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <AppleSlidingSegmented
                  size="sm"
                  ariaLabel="预览格式"
                  value={previewMode}
                  onChange={setPreviewMode}
                  options={[
                    { value: 'html', label: 'HTML 视觉' },
                    { value: 'text', label: '纯文本' },
                  ]}
                />

                <button
                  data-testid="automations-preview-btn"
                  onClick={generatePreview}
                  title="重新计算今日聚合数据"
                  className="apple-pressable h-7 w-7 inline-flex items-center justify-center rounded-[8px] border border-border bg-background/70 hover:bg-surface-subtle text-muted-foreground hover:text-foreground transition"
                >
                  <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.8} />
                </button>
              </div>
            </div>

            {previewDigest ? (
              <div
                ref={previewBodyRef}
                data-testid="automations-preview-content"
                className="space-y-3"
              >
                <div className="px-3.5 py-2.5 rounded-[12px] bg-foreground/[0.03] border border-border/60 text-xs flex items-center justify-between">
                  <span className="font-semibold text-foreground truncate">
                    主题：{previewDigest.subject}
                  </span>
                  <span className="text-[11px] text-muted-foreground font-mono shrink-0 ml-2">
                    时区: {rule.timezone}
                  </span>
                </div>

                {previewMode === 'html' ? (
                  <div className="border border-border/70 rounded-[14px] overflow-hidden bg-white max-h-[500px] overflow-y-auto shadow-inner">
                    <iframe
                      title="Digest HTML Preview"
                      srcDoc={previewDigest.bodyHtml}
                      className="w-full h-[480px] border-0"
                      sandbox="allow-same-origin"
                    />
                  </div>
                ) : (
                  <div className="p-4 rounded-[14px] bg-foreground/[0.03] border border-border/70 max-h-[500px] overflow-y-auto font-mono text-xs whitespace-pre-wrap leading-relaxed text-foreground">
                    {previewDigest.bodyText}
                  </div>
                )}
              </div>
            ) : (
              <div className="py-16 text-center text-xs text-muted-foreground space-y-1.5">
                <p>暂无预览数据（当前账号暂无已同步的排课与待办数据，或存储分区正在对齐）</p>
                <p className="text-[11px] text-muted-foreground/80">
                  点击右上角刷新按钮可重新触发当前账号的排课与待办聚合计算
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      <AutomationHistoryTable
        historyRuns={historyRuns}
        isLoadingHistory={isLoadingHistory}
        onRefresh={() => void loadExecutionHistory()}
      />
    </div>
  );
};
