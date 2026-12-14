/** 提供主题与桌面应用行为的偏好设置。 */

import React from 'react';
import {
  Activity,
  Check,
  Database,
  Download,
  ExternalLink,
  HardDrive,
  Monitor,
  Palette,
  ShieldCheck,
  Terminal,
  Upload,
} from 'lucide-react';
import { AppleBentoCard, AppleIconBadge, AppleSwitch } from '@/design-system';
import { AgentPathSettings } from '@/features/agentWorkbench/components/AgentPathSettings';
import { isTauriEnvironment } from '@/shared/tauriEnvironment';

interface SettingsSystemPreferencesSectionProps {
  theme: 'light' | 'dark';
  setTheme: (next: 'light' | 'dark') => void;
  autoStart: boolean;
  setAutoStart: (next: boolean) => void;
  minimizeToTray: boolean;
  setMinimizeToTray: (next: boolean) => void;
  aiHealthSharingEnabled: boolean;
  suuntoIsConnected: boolean;
  healthPrivacyError: string | null;
  localPersistError: string | null;
  onToggleAiHealthSharing: (next: boolean) => void;
  onRetryHealthLocalPersist: () => void;
  agentEnvironmentOpen: boolean;
  setAgentEnvironmentOpen: (next: boolean) => void;
  isRestoringBackup: boolean;
  backupNotice: { type: 'success' | 'error'; message: string } | null;
  onExportLocalBackup: () => void;
  onRestoreLocalBackupFile: (e: React.ChangeEvent<HTMLInputElement>) => Promise<void>;
  currentUserId: string | null;
  tasksCount: number;
}

/**
 * 系统设置 · 外观主题、桌面窗口行为、隐私安全、Agent 环境与本地快照备份卡片组
 */
export const SettingsSystemPreferencesSection: React.FC<SettingsSystemPreferencesSectionProps> = ({
  theme,
  setTheme,
  autoStart,
  setAutoStart,
  minimizeToTray,
  setMinimizeToTray,
  aiHealthSharingEnabled,
  suuntoIsConnected,
  healthPrivacyError,
  localPersistError,
  onToggleAiHealthSharing,
  onRetryHealthLocalPersist,
  agentEnvironmentOpen,
  setAgentEnvironmentOpen,
  isRestoringBackup,
  backupNotice,
  onExportLocalBackup,
  onRestoreLocalBackupFile,
  currentUserId,
  tasksCount,
}) => {
  return (
    <>
      {/* 外观与主题 */}
      <AppleBentoCard padding="md" className="space-y-4 min-w-0" testId="settings-appearance-card">
        <div className="flex items-center gap-3 pb-3 border-b border-border/70">
          <AppleIconBadge
            icon={Palette}
            gradient="linear-gradient(180deg, #5AC8FA 0%, #007AFF 100%)"
            size="md"
          />
          <div>
            <h3
              id="settings-appearance"
              tabIndex={-1}
              className="text-sm font-semibold text-foreground"
            >
              外观
            </h3>
            <p className="text-[11.5px] text-muted-foreground">
              切换 macOS Sequoia 浅色玻璃与深色沉浸模式
            </p>
          </div>
        </div>

        <div className="space-y-3 text-xs">
          <p className="font-medium text-foreground">颜色模式</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" data-testid="settings-theme-selector">
            <button
              type="button"
              data-testid="settings-theme-light"
              onClick={() => setTheme('light')}
              className={`p-3.5 rounded-xl border text-left transition flex items-center justify-between apple-pressable ${
                theme === 'light'
                  ? 'border-primary bg-primary/5 text-foreground font-semibold shadow-sm ring-1 ring-primary'
                  : 'border-border bg-background hover:bg-surface-subtle text-muted-foreground'
              }`}
            >
              <div>
                <p className="text-xs font-medium text-foreground">浅色模式 (Light)</p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  通透磨砂白，适合日间高对比度阅读
                </p>
              </div>
              {theme === 'light' && <Check className="w-4 h-4 text-primary shrink-0" />}
            </button>

            <button
              type="button"
              data-testid="settings-theme-dark"
              onClick={() => setTheme('dark')}
              className={`p-3.5 rounded-xl border text-left transition flex items-center justify-between apple-pressable ${
                theme === 'dark'
                  ? 'border-primary bg-primary/5 text-foreground font-semibold shadow-sm ring-1 ring-primary'
                  : 'border-border bg-background hover:bg-surface-subtle text-muted-foreground'
              }`}
            >
              <div>
                <p className="text-xs font-medium text-foreground">深色模式 (Dark)</p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  深邃暗色高光，夜间护眼与专注沉浸
                </p>
              </div>
              {theme === 'dark' && <Check className="w-4 h-4 text-primary shrink-0" />}
            </button>
          </div>
          <p className="text-[11px] text-muted-foreground" data-testid="settings-theme-status">
            当前生效主题：
            <span className="font-medium text-foreground ml-1">
              {theme === 'dark' ? '深色模式' : '浅色模式'}
            </span>
            （数据已实时持久化到本机设置）。
          </p>
        </div>
      </AppleBentoCard>

      {/* 桌面窗口行为 */}
      <AppleBentoCard padding="md" className="space-y-4 min-w-0">
        <div className="flex items-center gap-3 pb-3 border-b border-border/70">
          <AppleIconBadge
            icon={Monitor}
            gradient="linear-gradient(180deg, #34C759 0%, #248A3D 100%)"
            size="md"
          />
          <div>
            <h3
              id="settings-window"
              tabIndex={-1}
              className="text-sm font-semibold text-foreground"
            >
              桌面窗口
            </h3>
            <p className="text-[11.5px] text-muted-foreground">
              控制系统开机启动与窗口关闭时的后台驻留策略
            </p>
          </div>
        </div>

        <div className="divide-y divide-border/70 text-xs">
          <div className="pb-3 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="font-medium text-foreground">开机自动启动</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                规格书决策：默认关闭，不强制常驻后台（界面配置项，待 Tauri autostart 插件联动）。
              </p>
            </div>
            <AppleSwitch
              checked={autoStart}
              onChange={setAutoStart}
              ariaLabel="开机自动启动"
            />
          </div>

          <div className="pt-3 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="font-medium text-foreground">关闭窗口时最小化到系统托盘</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                规格书决策：<strong>默认关闭即退出</strong>，开启后关闭窗口保留托盘图标（待 Tauri 窗口事件拦截联动）。
              </p>
            </div>
            <AppleSwitch
              checked={minimizeToTray}
              onChange={setMinimizeToTray}
              ariaLabel="关闭窗口时最小化到系统托盘"
            />
          </div>
        </div>
      </AppleBentoCard>

      {/* 密码库安全与健康隐私双列网格 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 min-w-0">
        <AppleBentoCard padding="md" className="space-y-3 min-w-0">
          <div className="flex items-center gap-3 pb-2.5 border-b border-border/70">
            <AppleIconBadge
              icon={ShieldCheck}
              gradient="linear-gradient(180deg, #FFCC00 0%, #FF9500 100%)"
              size="md"
            />
            <h3
              id="settings-vault"
              tabIndex={-1}
              className="text-sm font-semibold text-foreground"
            >
              密码库安全边界
            </h3>
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            架构决策 6：绝不向大模型或外部明文数据库开放密码。本机凭据均采用强加密托管，并支持通过原生协议唤起独立密码客户端。
          </p>
          <div className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
            <ExternalLink className="w-3.5 h-3.5 shrink-0" />
            <span>联动协议：bitwarden:// · 依赖本机已安装官方客户端</span>
          </div>
        </AppleBentoCard>

        <AppleBentoCard padding="md" className="space-y-3 min-w-0">
          <div className="flex items-center justify-between gap-3 pb-2.5 border-b border-border/70">
            <div className="flex items-center gap-3 min-w-0">
              <AppleIconBadge
                icon={Activity}
                gradient="linear-gradient(180deg, #FF5E7E 0%, #FF2D55 100%)"
                size="md"
              />
              <h3
                id="settings-health"
                tabIndex={-1}
                className="text-sm font-semibold text-foreground"
              >
                健康数据与设备隐私
              </h3>
            </div>
            <AppleSwitch
              checked={aiHealthSharingEnabled}
              onChange={onToggleAiHealthSharing}
              ariaLabel="允许 AI 助手读取只读健康摘要"
            />
          </div>
          <div className="text-xs space-y-1">
            <p className="font-medium text-foreground">
              允许 AI 助手读取只读健康摘要 (<code>health.summary</code>)
            </p>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              严格默认关闭。仅手动开启后，AI 助手才可通过只读工具读取近期运动、睡眠、体重聚合统计（当前 Suunto 连接：
              {suuntoIsConnected ? '已授权' : '未连接'}）。
            </p>
          </div>
          {(healthPrivacyError || localPersistError) && (
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 dark:bg-red-500/10 dark:border-red-500/30 dark:text-red-400 text-xs flex flex-wrap items-center justify-between gap-2">
              <span>{healthPrivacyError || localPersistError}</span>
              <button
                type="button"
                onClick={onRetryHealthLocalPersist}
                className="px-2.5 py-1 rounded-full border border-red-300 dark:border-red-500/40 hover:bg-red-100 dark:hover:bg-red-500/15 font-medium"
              >
                重试本地保存
              </button>
            </div>
          )}
        </AppleBentoCard>
      </div>

      {isTauriEnvironment() && (
        <AppleBentoCard
          as="section"
          padding="md"
          className="space-y-3"
          testId="settings-agent-environment"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <AppleIconBadge
                icon={Terminal}
                gradient="linear-gradient(180deg, #3A3A3C 0%, #1C1C1E 100%)"
                size="md"
              />
              <div>
                <h3 className="text-sm font-semibold text-foreground">Agent 环境</h3>
                <p className="text-xs text-muted-foreground">
                  检查电脑上已安装的工具和 Token 采集器，换机后可以重新探测。
                </p>
              </div>
            </div>
            <button
              type="button"
              className="rounded-full border border-border bg-card px-3.5 py-1.5 text-xs font-medium hover:bg-surface-subtle transition apple-pressable"
              onClick={() => setAgentEnvironmentOpen(true)}
            >
              检查 Agent 环境
            </button>
          </div>
          <AgentPathSettings
            open={agentEnvironmentOpen}
            onClose={() => setAgentEnvironmentOpen(false)}
          />
        </AppleBentoCard>
      )}

      {/* 本地数据快照备份与恢复 */}
      <AppleBentoCard
        padding="md"
        className="space-y-3 text-xs min-w-0"
        testId="settings-backup-card"
      >
        <div className="flex items-center gap-3 pb-2.5 border-b border-border/70">
          <AppleIconBadge
            icon={HardDrive}
            gradient="linear-gradient(180deg, #64D2FF 0%, #0A84FF 100%)"
            size="md"
          />
          <div>
            <h3
              id="settings-backup"
              tabIndex={-1}
              className="text-sm font-semibold text-foreground"
            >
              备份与恢复
            </h3>
            <p className="text-[11.5px] text-muted-foreground">
              导出非涉密工作台 JSON 快照或从备份文件一键还原
            </p>
          </div>
        </div>
        <p className="text-muted-foreground leading-relaxed">
          支持一键导出当前账号的非涉密本地工作台数据（含待办、课表/学期、健康、自动化规则、对话历史与界面偏好）为 JSON 快照，并可在覆盖升级或重装后从备份文件完整恢复。出于安全隔离规范，导出文件
          <strong>绝不包含 API 密钥、OAuth 令牌或登录密码</strong>。
        </p>
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="button"
            data-testid="settings-export-backup-btn"
            onClick={onExportLocalBackup}
            className="h-8 inline-flex items-center gap-1.5 px-3.5 rounded-full border border-border bg-surface-subtle text-foreground text-xs font-medium hover:bg-accent transition apple-pressable"
          >
            <Download className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>导出本地数据备份 (JSON)</span>
          </button>

          <label className="h-8 inline-flex items-center gap-1.5 px-4 rounded-full bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition cursor-pointer apple-pressable">
            <Upload className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>{isRestoringBackup ? '正在恢复...' : '从备份文件恢复'}</span>
            <input
              type="file"
              accept=".json,application/json"
              data-testid="settings-restore-backup-input"
              disabled={isRestoringBackup}
              onChange={(e) => void onRestoreLocalBackupFile(e)}
              className="hidden"
            />
          </label>
        </div>

        {backupNotice && (
          <div
            data-testid="settings-backup-notice"
            className={`p-3 rounded-xl border text-xs leading-relaxed ${
              backupNotice.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-700 dark:text-emerald-400'
                : 'bg-red-500/10 border-red-500/20 text-red-700 dark:text-red-400'
            }`}
          >
            {backupNotice.message}
          </div>
        )}
      </AppleBentoCard>

      {/* 存储状态摘要 */}
      <AppleBentoCard padding="md" className="space-y-2 text-xs min-w-0">
        <div className="flex items-center gap-2.5">
          <Database className="w-4 h-4 text-primary" />
          <h3 id="settings-storage" tabIndex={-1} className="text-sm font-semibold text-foreground">
            存储状态
          </h3>
        </div>
        <p className="text-muted-foreground leading-relaxed">
          本地存储适配层：
          <code className="bg-surface-subtle border border-border px-1.5 py-0.5 rounded-md ml-1 font-mono text-[11px]">
            {currentUserId
              ? `localStorage (key: personal-hub:tasks-v2:${currentUserId}) · 多用户物理隔离生效`
              : 'localStorage (key: personal-hub:tasks-v2) · 游客/单机草稿'}
          </code>
        </p>
        <p className="text-emerald-600 dark:text-emerald-400 leading-relaxed font-medium">
          M1 阶段口径：已接通 Supabase 账号认证、权威拉取与本地草稿双向协调；已支持多账号物理隔离（任务总量:{' '}
          {tasksCount} 项）。
        </p>
      </AppleBentoCard>
    </>
  );
};
