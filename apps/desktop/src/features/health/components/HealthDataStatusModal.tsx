/** 显示健康数据来源、同步状态及每日活动版本冲突的处理入口。 */

import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Link2,
  Lock,
  RefreshCw,
  Terminal,
  Unlink,
  Watch,
} from 'lucide-react';
import type { DailyActivityPendingChange, useHealthStore } from '@/features/health/healthStore';
import { HealthModal } from './HealthModal';

type HealthStateSnapshot = ReturnType<typeof useHealthStore.getState>;

interface HealthDataStatusModalProps {
  watch: ReturnType<typeof import('../useWatchSync').useWatchSync>;
  close: () => void;
  suuntoConnection: HealthStateSnapshot['suuntoConnection'];
  isAuthorizingSuunto: boolean;
  isSyncingSuunto: boolean;
  lastSuuntoSyncAt: string | null;
  cloudSyncStatus: string;
  lastSyncError: string | null;
  localPersistError: string | null;
  suuntoAuthError: string | null;
  suuntoSyncMessage: string | null;
  lastDiagnostics: HealthStateSnapshot['lastDiagnostics'];
  showManualCallback: boolean;
  setShowManualCallback: (next: boolean) => void;
  showAdvancedClientId: boolean;
  setShowAdvancedClientId: (next: boolean) => void;
  manualClientId: string;
  setManualClientId: (next: string) => void;
  manualCallbackUrl: string;
  setManualCallbackUrl: (next: string) => void;
  showDiagnostics: boolean;
  setShowDiagnostics: (next: boolean) => void;
  onConnectAndSync: () => void;
  onCancelSuuntoAuth: () => void;
  onDisconnectSuunto: () => void;
  onSyncNow: () => Promise<void>;
  onSyncFullHistory?: () => Promise<void>;
  onRetryLocalPersist: () => void;
  onManualCallbackSubmit: (e: React.FormEvent) => Promise<void>;
  dailyActivityConflicts?: DailyActivityPendingChange[];
  onResolveDailyActivityConflict?: (
    key: string,
    strategy: 'keep_local' | 'accept_remote'
  ) => Promise<void>;
}

/**
 * 健康模块 · Suunto MCP 连接、OAuth 授权回调与云端诊断模态框
 */
export const HealthDataStatusModal: React.FC<HealthDataStatusModalProps> = ({
  watch,
  close,
  suuntoConnection,
  isAuthorizingSuunto,
  isSyncingSuunto,
  lastSuuntoSyncAt,
  cloudSyncStatus,
  lastSyncError,
  localPersistError,
  suuntoAuthError,
  suuntoSyncMessage,
  lastDiagnostics,
  showManualCallback,
  setShowManualCallback,
  showAdvancedClientId,
  setShowAdvancedClientId,
  manualClientId,
  setManualClientId,
  manualCallbackUrl,
  setManualCallbackUrl,
  showDiagnostics,
  setShowDiagnostics,
  onConnectAndSync,
  onCancelSuuntoAuth,
  onDisconnectSuunto,
  onSyncNow,
  onSyncFullHistory,
  onRetryLocalPersist,
  onManualCallbackSubmit,
  dailyActivityConflicts = [],
  onResolveDailyActivityConflict,
}) => {
  const [resolvingConflictKey, setResolvingConflictKey] = React.useState<string | null>(null);
  return (
    <HealthModal title="健康数据状态" close={close}>
      <section className="health-panel health-section space-y-2 mb-3" aria-label="多品牌运动手表">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Watch size={16} className="text-orange-500" /> 多品牌手表 · Strava
          {watch.connected && <span className="text-xs text-emerald-600">已连接</span>}
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed">
          佳明 Garmin、COROS 高驰、Polar、华为运动健康、Amazfit、Apple Watch 等。
          请先将运动上传至 Strava，部分地区或机型可能不支持。授权后自动导入近 30 天运动，健康页打开期间每小时更新。
          不含睡眠和全天心率。授权令牌保存在云端，断开后保留已导入记录。
        </p>
        <div className="flex items-center flex-wrap gap-3 text-xs">
          <button type="button" className="rounded-lg bg-orange-600 px-3 py-2 text-white disabled:opacity-50"
            disabled={watch.busy || !watch.ready} onClick={() => void watch.run(watch.connected ? 'sync' : 'connect')}>
            {watch.connected ? '同步 Strava' : '登录 Strava 并同步'}
          </button>
          {watch.connected && <button type="button" disabled={watch.busy} onClick={() => void watch.run('disconnect')}>断开连接</button>}
          {!watch.ready && !watch.busy && <button type="button" onClick={() => void watch.run('status')}>重新检查</button>}
          <span role="status" className="text-muted-foreground">{watch.message}</span>
        </div>
      </section>
      <div className="health-panel health-section space-y-3.5 min-w-0 overflow-hidden">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 min-w-0">
          <div className="space-y-1.5 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Watch className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" strokeWidth={1.75} />
              <span className="text-sm font-semibold text-foreground">
                Suunto MCP 官方服务（中国区）
              </span>
              {suuntoConnection.isConnected ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                  <CheckCircle2 className="w-3 h-3" strokeWidth={1.75} />
                  已授权连接
                </span>
              ) : isAuthorizingSuunto || suuntoConnection.awaitingBrowserCallback ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20">
                  <RefreshCw className="w-3 h-3 animate-spin" strokeWidth={1.75} />
                  等待浏览器完成 Suunto 账号授权...
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-surface-subtle text-muted-foreground border border-border">
                  未连接
                </span>
              )}

              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-surface-subtle text-muted-foreground border border-border">
                <Lock className="w-2.5 h-2.5" strokeWidth={1.75} />
                令牌托管：系统安全凭据库
              </span>
            </div>

            <p className="text-[11px] text-muted-foreground break-words">
              数据链路：Suunto Run 手表 -&gt; Suunto App -&gt; Suunto MCP ({suuntoConnection.endpointUrl}) -&gt; Personal Hub
              {suuntoConnection.clientIdPreview ? ` · Client: ${suuntoConnection.clientIdPreview}` : ''}
              {lastSuuntoSyncAt
                ? ` · 上次同步: ${new Date(lastSuuntoSyncAt).toLocaleString('zh-CN')}`
                : ''}
            </p>
            <p className="text-[11px] text-muted-foreground break-words">
              云端数据状态：
              {cloudSyncStatus === 'synced'
                ? '已同步至 Supabase 账号库（每日活动与个人健康目标目前仅保存在本机，云端迁移待审）'
                : cloudSyncStatus === 'schema_pending'
                ? '本地安全库生效（待远端应用 00005_health_module.sql 迁移；每日活动与个人健康目标目前仅保存在本机）'
                : cloudSyncStatus === 'error'
                ? `云端同步异常（已保留本地记录）: ${lastSyncError || ''}`
                : '本地安全隔离保存（每日活动与个人健康目标目前仅保存在本机，云端迁移待审）'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!suuntoConnection.isConnected ? (
              isAuthorizingSuunto ? (
                <button
                  type="button"
                  onClick={onCancelSuuntoAuth}
                  className="h-8 px-3 rounded-lg text-xs font-medium border border-border bg-background hover:bg-surface-subtle text-foreground transition"
                >
                  取消当前授权
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onConnectAndSync}
                  className="h-8 inline-flex items-center gap-1.5 px-3.5 rounded-lg text-xs font-medium bg-primary text-primary-foreground hover:bg-primary/90 transition"
                >
                  <Link2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                  授权连接 Suunto 账号
                </button>
              )
            ) : (
              <>
                <button
                  type="button"
                  disabled={isSyncingSuunto}
                  onClick={() => void onSyncNow()}
                  className="h-8 inline-flex items-center gap-1.5 px-3.5 rounded-lg text-xs font-medium bg-primary text-primary-foreground hover:bg-primary/90 transition disabled:bg-muted disabled:text-muted-foreground disabled:border disabled:border-border disabled:cursor-not-allowed"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isSyncingSuunto ? 'animate-spin' : ''}`} strokeWidth={1.75} />
                  {isSyncingSuunto ? '正在同步数据...' : '同步近期数据'}
                </button>
                {onSyncFullHistory && (
                  <button
                    type="button"
                    disabled={isSyncingSuunto}
                    onClick={() => void onSyncFullHistory()}
                    className="h-8 inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-primary/30 bg-primary/10 hover:bg-primary/15 text-primary transition disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isSyncingSuunto ? 'animate-spin' : ''}`} strokeWidth={1.75} />
                    回溯 5 年全部运动
                  </button>
                )}
                <button
                  type="button"
                  onClick={onConnectAndSync}
                  className="h-8 inline-flex items-center gap-1 px-3 rounded-lg text-xs font-medium border border-border bg-background hover:bg-surface-subtle text-foreground transition"
                >
                  重新授权
                </button>
                <button
                  type="button"
                  onClick={onDisconnectSuunto}
                  className="h-8 inline-flex items-center gap-1 px-3 rounded-lg text-xs font-medium border border-red-200 dark:border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 transition"
                >
                  <Unlink className="w-3.5 h-3.5" strokeWidth={1.75} />
                  断开
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setShowManualCallback(!showManualCallback)}
              className="h-8 px-2.5 rounded-lg text-xs border border-border bg-background hover:bg-surface-subtle text-muted-foreground hover:text-foreground transition"
            >
              回调粘贴备选
            </button>
            <button
              type="button"
              onClick={() => setShowDiagnostics(!showDiagnostics)}
              className="h-8 inline-flex items-center gap-1 px-2.5 rounded-lg text-xs border border-border bg-background hover:bg-surface-subtle text-muted-foreground hover:text-foreground transition"
            >
              <Terminal className="w-3.5 h-3.5" strokeWidth={1.75} />
              MCP 诊断
            </button>
          </div>
        </div>

        {/* 提示与错误信息 */}
        {localPersistError && (
          <div
            data-testid="health-error-message"
            className="p-3 rounded-lg bg-red-500/10 border border-red-500/40 text-red-600 dark:text-red-400 text-xs flex flex-wrap items-center justify-between gap-2"
          >
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{localPersistError}</span>
            </div>
            <button
              type="button"
              onClick={onRetryLocalPersist}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-red-500/40 bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 font-medium shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              重试本地保存
            </button>
          </div>
        )}
        {suuntoAuthError && (
          <div
            data-testid="health-error-message"
            className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 text-xs flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{suuntoAuthError}</span>
          </div>
        )}
        {suuntoSyncMessage && (
          <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-400 text-xs flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{suuntoSyncMessage}</span>
          </div>
        )}
        {dailyActivityConflicts.length > 0 && onResolveDailyActivityConflict && (
          <div
            data-testid="daily-activity-conflict-panel"
            className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/35 text-xs space-y-2.5"
          >
            <div className="flex items-start gap-2 text-amber-800 dark:text-amber-300 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>检测到 {dailyActivityConflicts.length} 条每日活动存在多设备版本冲突，请选择处理方式：</span>
            </div>
            <div className="space-y-2">
              {dailyActivityConflicts.map((item) => {
                const busy = resolvingConflictKey === item.key;
                const localSteps = item.record?.steps ?? '—';
                const remoteSteps = item.remoteConflictSnapshot?.steps ?? '未知（点击后按云端最新处理）';
                return (
                  <div
                    key={item.key}
                    className="p-2.5 rounded-md border border-amber-500/25 bg-background/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="font-mono font-semibold text-foreground">{item.key}</div>
                      <div className="text-[11px] text-muted-foreground">
                        本机步数：{localSteps} · 云端新版步数：{remoteSteps}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          setResolvingConflictKey(item.key);
                          try {
                            await onResolveDailyActivityConflict(item.key, 'keep_local');
                          } finally {
                            setResolvingConflictKey(null);
                          }
                        }}
                        className="h-7 px-2.5 rounded-md bg-primary text-primary-foreground text-[11px] font-medium hover:bg-primary/90 disabled:opacity-50 transition"
                      >
                        {busy ? '处理中…' : '保留本机覆盖云端'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          setResolvingConflictKey(item.key);
                          try {
                            await onResolveDailyActivityConflict(item.key, 'accept_remote');
                          } finally {
                            setResolvingConflictKey(null);
                          }
                        }}
                        className="h-7 px-2.5 rounded-md border border-border bg-background hover:bg-surface-subtle text-foreground text-[11px] font-medium disabled:opacity-50 transition"
                      >
                        采用云端新版
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 备选手动粘贴回调链接 & 高级 Client ID */}
        {showManualCallback && (
          <div className="pt-3 border-t border-border space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium text-foreground">备选授权回调与客户端选项</span>
              <button
                type="button"
                onClick={() => setShowAdvancedClientId(!showAdvancedClientId)}
                className="text-[11px] text-primary hover:underline"
              >
                {showAdvancedClientId ? '收起自定义 Client ID' : '使用自定义 Client ID'}
              </button>
            </div>
            {showAdvancedClientId && (
              <input
                type="text"
                value={manualClientId}
                onChange={(e) => setManualClientId(e.target.value)}
                placeholder="留空则通过 RFC 7591 自动向 mcp.suunto.cn 注册桌面客户端"
                className="w-full px-3 py-1.5 rounded-lg border border-border bg-background text-xs"
              />
            )}
            <form onSubmit={(e) => void onManualCallbackSubmit(e)} className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={manualCallbackUrl}
                onChange={(e) => setManualCallbackUrl(e.target.value)}
                placeholder="若浏览器未能自动跳回桌面端，请粘贴完整回调 URL（如 http://127.0.0.1:18923/oauth/callback?code=...&state=...）"
                className="flex-1 px-3 py-1.5 rounded-lg border border-border bg-background text-xs font-mono"
              />
              <button
                type="submit"
                className="px-3.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium"
              >
                完成回调验证
              </button>
            </form>
          </div>
        )}

        {/* MCP 工具清单与原始诊断面板 */}
        {showDiagnostics && (
          <div className="pt-3 border-t border-border space-y-3 text-xs">
            <div className="font-semibold text-foreground">
              Suunto MCP 真实能力探测与工具调用明细
            </div>
            {!lastDiagnostics ? (
              <p className="text-muted-foreground">
                尚未执行同步。连接并同步 Suunto 账号后，将展示服务端实际开放的工具列表、入参结构及可读字段对照。
              </p>
            ) : (
              <div className="space-y-3">
                {lastDiagnostics.endpoints && lastDiagnostics.endpoints.length > 0 && (
                  <div>
                    <p className="text-[11px] font-medium text-foreground mb-1">
                      分类接口同步状态（时区 {lastDiagnostics.timezoneOffset || '本地'} · 睡眠原始{' '}
                      {lastDiagnostics.sleepStats?.rawRowCount ?? 0} 条 / 唯一 SleepId{' '}
                      {lastDiagnostics.sleepStats?.uniqueSleepIdCount ?? 0} 个 → 归并主睡眠{' '}
                      {lastDiagnostics.sleepStats?.mergedMainCount ?? 0} 晚 + 小睡{' '}
                      {lastDiagnostics.sleepStats?.mergedNapCount ?? 0} 条）：
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                      {lastDiagnostics.endpoints.map((ep) => (
                        <div
                          key={ep.category}
                          className="p-2.5 rounded-lg border border-border bg-surface-subtle space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-foreground">{ep.label}</span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                ep.status === 'ok'
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                                  : ep.status === 'call_error'
                                  ? 'bg-red-500/15 text-red-600 dark:text-red-400'
                                  : ep.status === 'parse_error'
                                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                                  : 'bg-muted text-muted-foreground'
                              }`}
                            >
                              {ep.status === 'ok'
                                ? '同步成功'
                                : ep.status === 'call_error'
                                ? '调用失败'
                                : ep.status === 'parse_error'
                                ? '解析失败'
                                : ep.status === 'not_supported'
                                ? '接口未暴露'
                                : '接口无数据'}
                            </span>
                          </div>
                          <div className="text-[10px] text-muted-foreground font-mono truncate">
                            工具: {ep.toolNames.join(', ') || '无'}
                          </div>
                          <div className="text-[11px] text-muted-foreground">{ep.message}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <p className="text-[11px] font-medium text-foreground mb-1">
                    已发现 MCP 工具（{lastDiagnostics.discoveredTools.length} 个）：
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {lastDiagnostics.discoveredTools.map((tool) => (
                      <div
                        key={tool.name}
                        className="p-2.5 rounded-lg border border-border bg-surface-subtle"
                      >
                        <div className="font-mono font-semibold text-foreground">{tool.name}</div>
                        {tool.description && (
                          <div className="text-[11px] text-muted-foreground mt-0.5 line-clamp-2">
                            {tool.description}
                          </div>
                        )}
                        <div className="text-[10px] text-muted-foreground mt-1 font-mono">
                          参数: {tool.inputSchemaKeys.join(', ') || '无'}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="text-[11px] font-medium text-foreground mb-1">
                    工具调用记录（{lastDiagnostics.toolCalls.length} 次）：
                  </p>
                  <div className="space-y-1.5 max-h-56 overflow-y-auto">
                    {lastDiagnostics.toolCalls.map((call, idx) => (
                      <div
                        key={`${call.toolName}-${idx}`}
                        className="p-2 rounded-lg border border-border bg-surface-subtle text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold">
                            {call.toolName} [{call.category}]
                          </span>
                          <span
                            className={
                              call.error
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }
                          >
                            {call.error ? `失败: ${call.error}` : `解析 ${call.itemCount} 条`}
                          </span>
                        </div>
                        <div className="font-mono text-[10px] text-muted-foreground mt-0.5">
                          args: {JSON.stringify(call.argsUsed)}
                        </div>
                        {call.rawPreview && (
                          <div className="font-mono text-[10px] text-muted-foreground mt-1 truncate">
                            raw: {call.rawPreview}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </HealthModal>
  );
};
