/** 显示运动数据来源及个人最佳成绩的详情。 */

import React, { useRef, useState } from 'react';
import {
  CheckCircle2,
  Database,
  History,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Watch,
  X,
} from 'lucide-react';
import {
  APPLE_MOTION,
  AppleSlidingSegmented,
  gsap,
  shouldSkipMotion,
  useGSAP,
} from '@/design-system';
import type { LifetimeMovementSummary } from '@/features/health/healthAnalytics';
import {
  createDefaultSportArchives,
  type ExternalSportArchives,
} from '@/features/health/sportArchiveConfig';

interface SportSourcesAndPbsModalProps {
  isOpen: boolean;
  onClose: () => void;
  summary: LifetimeMovementSummary;
  sportArchives: ExternalSportArchives;
  isSyncingSuunto: boolean;
  isSuuntoConnected: boolean;
  suuntoSyncMessage: string | null;
  onSyncAllHistory: () => Promise<void>;
  onSaveArchives: (patch: {
    keep?: Partial<ExternalSportArchives['keep']>;
    suuntoBaseline?: Partial<ExternalSportArchives['suuntoBaseline']>;
  }) => { success: boolean; error?: string };
}

function formatHoursMinutes(seconds: number): string {
  const totalMin = Math.max(0, Math.round(seconds / 60));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h} 小时 ${m} 分钟` : `${m} 分钟`;
}

/**
 * 个人主页 · 多平台运动台账对账、Suunto 历年全量回溯与 Keep 归档校准模态框
 */
export const SportSourcesAndPbsModal: React.FC<SportSourcesAndPbsModalProps> = ({
  isOpen,
  onClose,
  summary,
  sportArchives,
  isSyncingSuunto,
  isSuuntoConnected,
  suuntoSyncMessage,
  onSyncAllHistory,
  onSaveArchives,
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<'overview' | 'calibrate'>('overview');
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Keep 校准表单状态
  const [keepEnabled, setKeepEnabled] = useState(sportArchives.keep.enabled);
  const [keepWalkKm, setKeepWalkKm] = useState(String(sportArchives.keep.walkingKm));
  const [keepHikeKm, setKeepHikeKm] = useState(String(sportArchives.keep.hikingKm));
  const [keepRunKm, setKeepRunKm] = useState(String(sportArchives.keep.runningKm));
  const [keepMountKm, setKeepMountKm] = useState(String(sportArchives.keep.mountaineeringKm));
  const [keepTotalMin, setKeepTotalMin] = useState(String(sportArchives.keep.totalDurationMinutes));
  const [keepJumpRope, setKeepJumpRope] = useState(String(sportArchives.keep.jumpRopeCount));
  const [keepFreeMin, setKeepFreeMin] = useState(String(sportArchives.keep.freeTrainingMinutes));
  const [keepBadmintonMin, setKeepBadmintonMin] = useState(
    String(sportArchives.keep.badmintonMinutes)
  );

  // Suunto 水位线校准表单状态
  const [suuntoBaselineEnabled, setSuuntoBaselineEnabled] = useState(
    sportArchives.suuntoBaseline.enabled
  );
  const [suuntoCutoffDate, setSuuntoCutoffDate] = useState(
    sportArchives.suuntoBaseline.asOfDate
  );

  const [prevOpen, setPrevOpen] = useState(false);
  const [prevSportArchives, setPrevSportArchives] = useState(sportArchives);

  if (prevOpen !== isOpen || prevSportArchives !== sportArchives) {
    setPrevOpen(isOpen);
    setPrevSportArchives(sportArchives);
    if (isOpen) {
      setKeepEnabled(sportArchives.keep.enabled);
      setKeepWalkKm(String(sportArchives.keep.walkingKm));
      setKeepHikeKm(String(sportArchives.keep.hikingKm));
      setKeepRunKm(String(sportArchives.keep.runningKm));
      setKeepMountKm(String(sportArchives.keep.mountaineeringKm));
      setKeepTotalMin(String(sportArchives.keep.totalDurationMinutes));
      setKeepJumpRope(String(sportArchives.keep.jumpRopeCount));
      setKeepFreeMin(String(sportArchives.keep.freeTrainingMinutes));
      setKeepBadmintonMin(String(sportArchives.keep.badmintonMinutes));
      setSuuntoBaselineEnabled(sportArchives.suuntoBaseline.enabled);
      setSuuntoCutoffDate(sportArchives.suuntoBaseline.asOfDate);
      setNotice(null);
    }
  }

  useGSAP(
    () => {
      if (!isOpen || !panelRef.current || shouldSkipMotion()) return;
      gsap.fromTo(
        panelRef.current,
        { opacity: 0, scale: 0.96, y: 12 },
        {
          opacity: 1,
          scale: 1,
          y: 0,
          duration: 0.28,
          ease: APPLE_MOTION.easeOut,
          clearProps: 'transform,opacity',
        }
      );
    },
    { dependencies: [isOpen] }
  );

  if (!isOpen) return null;

  const parseNonNeg = (v: string, fallback: number) => {
    const n = Number(v.trim());
    return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(2)) : fallback;
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const res = onSaveArchives({
      keep: {
        enabled: keepEnabled,
        walkingKm: parseNonNeg(keepWalkKm, sportArchives.keep.walkingKm),
        hikingKm: parseNonNeg(keepHikeKm, sportArchives.keep.hikingKm),
        runningKm: parseNonNeg(keepRunKm, sportArchives.keep.runningKm),
        mountaineeringKm: parseNonNeg(keepMountKm, sportArchives.keep.mountaineeringKm),
        totalDurationMinutes: Math.round(
          parseNonNeg(keepTotalMin, sportArchives.keep.totalDurationMinutes)
        ),
        jumpRopeCount: Math.round(parseNonNeg(keepJumpRope, sportArchives.keep.jumpRopeCount)),
        freeTrainingMinutes: Math.round(
          parseNonNeg(keepFreeMin, sportArchives.keep.freeTrainingMinutes)
        ),
        badmintonMinutes: Math.round(
          parseNonNeg(keepBadmintonMin, sportArchives.keep.badmintonMinutes)
        ),
      },
      suuntoBaseline: {
        enabled: suuntoBaselineEnabled,
        asOfDate: /^\d{4}-\d{2}-\d{2}$/.test(suuntoCutoffDate)
          ? suuntoCutoffDate
          : sportArchives.suuntoBaseline.asOfDate,
      },
    });
    if (res.success) {
      setNotice({ type: 'ok', text: '多源运动归档与防重校准参数已保存并实时生效。' });
    } else {
      setNotice({ type: 'err', text: res.error || '保存失败' });
    }
  };

  const handleRestoreDefault = () => {
    const defaults = createDefaultSportArchives();
    const res = onSaveArchives({
      keep: defaults.keep,
      suuntoBaseline: defaults.suuntoBaseline,
    });
    if (res.success) {
      setKeepEnabled(defaults.keep.enabled);
      setKeepWalkKm(String(defaults.keep.walkingKm));
      setKeepHikeKm(String(defaults.keep.hikingKm));
      setKeepRunKm(String(defaults.keep.runningKm));
      setKeepMountKm(String(defaults.keep.mountaineeringKm));
      setKeepTotalMin(String(defaults.keep.totalDurationMinutes));
      setKeepJumpRope(String(defaults.keep.jumpRopeCount));
      setKeepFreeMin(String(defaults.keep.freeTrainingMinutes));
      setKeepBadmintonMin(String(defaults.keep.badmintonMinutes));
      setSuuntoBaselineEnabled(defaults.suuntoBaseline.enabled);
      setSuuntoCutoffDate(defaults.suuntoBaseline.asOfDate);
      setNotice({ type: 'ok', text: '已恢复 Suunto + Keep 初始校验基线快照。' });
    }
  };

  const sb = summary.sourceBreakdown;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sport-sources-modal-title"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[88vh] overflow-y-auto rounded-3xl border border-border/80 bg-background/95 backdrop-blur-xl shadow-2xl p-6 space-y-5"
      >
        {/* 顶部栏 */}
        <div className="flex items-start justify-between gap-4 border-b border-border/70 pb-4">
          <div>
            <h3
              id="sport-sources-modal-title"
              className="text-base font-semibold text-foreground tracking-tight"
            >
              多平台运动量台账与精准抓取管理
            </h3>
            <p className="text-xs text-muted-foreground mt-1">
              融合 Suunto 颂拓全量活动、Keep 历史运动归档与本机增量记录，采用日期水位线严格防重
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="h-8 w-8 rounded-full inline-flex items-center justify-center border border-border bg-surface-subtle/70 hover:bg-surface-subtle text-muted-foreground hover:text-foreground transition"
          >
            <X size={15} />
          </button>
        </div>

        <div className="flex items-center justify-between gap-3 flex-wrap">
          <AppleSlidingSegmented
            size="sm"
            ariaLabel="运动台账管理标签页"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'overview', label: '多源对账与历年回溯' },
              { value: 'calibrate', label: '归档数据校准' },
            ]}
          />
          <span className="inline-flex items-center gap-1.5 text-[11px] text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-full">
            <ShieldCheck size={13} />
            自动增量抓取已启用（启动与唤醒自适应回溯）
          </span>
        </div>

        {notice && (
          <div
            className={`rounded-xl px-3.5 py-2.5 text-xs flex items-center gap-2 border ${
              notice.type === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-400'
                : 'bg-red-500/10 border-red-500/25 text-red-600 dark:text-red-400'
            }`}
          >
            <CheckCircle2 size={14} className="shrink-0" />
            <span>{notice.text}</span>
          </div>
        )}

        {tab === 'overview' ? (
          <div className="space-y-4">
            {/* 三大来源卡片 */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-2xl border border-border/80 bg-surface-subtle/45 p-4 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <Watch size={14} className="text-rose-500" />
                    Suunto 颂拓
                  </span>
                  <span className="text-[10.5px] text-muted-foreground">Suunto Run</span>
                </div>
                <div className="text-xl font-bold tabular-nums text-foreground">
                  {sb.suuntoDistanceKm.toFixed(2)}{' '}
                  <span className="text-xs font-normal text-muted-foreground">km</span>
                </div>
                <div className="text-[11px] text-muted-foreground space-y-0.5 tabular-nums">
                  <div>累计 {sb.suuntoWorkoutCount} 项活动 · {formatHoursMinutes(sb.suuntoDurationSec)}</div>
                  <div>
                    步行 {summary.walking.suuntoDistanceKm.toFixed(2)} · 跑步{' '}
                    {summary.running.suuntoDistanceKm.toFixed(2)} · 登山{' '}
                    {summary.mountaineering.suuntoDistanceKm.toFixed(2)} km
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-border/80 bg-surface-subtle/45 p-4 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <Database size={14} className="text-emerald-500" />
                    Keep 历史归档
                  </span>
                  <span className="text-[10.5px] text-muted-foreground">
                    {sportArchives.keep.enabled ? '已并入' : '已停用'}
                  </span>
                </div>
                <div className="text-xl font-bold tabular-nums text-foreground">
                  {sb.keepDistanceKm.toFixed(2)}{' '}
                  <span className="text-xs font-normal text-muted-foreground">km</span>
                </div>
                <div className="text-[11px] text-muted-foreground space-y-0.5 tabular-nums">
                  <div>总运动 {sportArchives.keep.totalDurationMinutes.toLocaleString('zh-CN')} 分钟</div>
                  <div>
                    行走 {summary.walking.keepDistanceKm.toFixed(2)} · 徒步{' '}
                    {summary.hiking.keepDistanceKm.toFixed(2)} · 跑步{' '}
                    {summary.running.keepDistanceKm.toFixed(2)} km
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-border/80 bg-surface-subtle/45 p-4 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <SlidersHorizontal size={14} className="text-indigo-500" />
                    水位线后新增
                  </span>
                  <span className="text-[10.5px] text-muted-foreground">
                    &gt; {sportArchives.suuntoBaseline.asOfDate}
                  </span>
                </div>
                <div className="text-xl font-bold tabular-nums text-foreground">
                  +{sb.postBaselineNewDistanceKm.toFixed(2)}{' '}
                  <span className="text-xs font-normal text-muted-foreground">km</span>
                </div>
                <div className="text-[11px] text-muted-foreground space-y-0.5 tabular-nums">
                  <div>新增入账 {sb.postBaselineNewWorkoutCount} 次活动</div>
                  <div>本机手动录入 {sb.manualWorkoutCount} 次（{sb.manualDistanceKm.toFixed(2)} km）</div>
                </div>
              </div>
            </div>

            {/* 全量历年回溯同步卡片 */}
            <div className="rounded-2xl border border-border/80 bg-surface-subtle/60 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                    <History size={14} className="text-primary" />
                    Suunto 历年运动明细全量回溯（突破 30 天窗口）
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    已解除早期“仅同步最近 30 天”与“activityId 同类覆盖”限制。点击右侧按钮可按 28 天分片回溯拉取过去 5 年全部单次运动记录以点亮全年热力图；截止日（
                    {sportArchives.suuntoBaseline.asOfDate}）前的记录自动按水位线防重，绝不翻倍虚增。
                  </p>
                  {sportArchives.lastFullSuuntoBackfillAt && (
                    <p className="text-[11px] text-emerald-600 dark:text-emerald-400">
                      上次全量回溯完成时间：
                      {new Date(sportArchives.lastFullSuuntoBackfillAt).toLocaleString('zh-CN')}
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  disabled={!isSuuntoConnected || isSyncingSuunto}
                  onClick={() => void onSyncAllHistory()}
                  className="h-9 px-4 rounded-full text-xs font-medium bg-primary text-primary-foreground hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground transition inline-flex items-center gap-1.5 shrink-0 apple-pressable"
                >
                  <RefreshCw size={13} className={isSyncingSuunto ? 'animate-spin' : ''} />
                  {!isSuuntoConnected
                    ? '请先在健康模块连接 Suunto'
                    : isSyncingSuunto
                    ? '正在全量回溯同步...'
                    : '回溯拉取 5 年全部运动'}
                </button>
              </div>

              {suuntoSyncMessage && (
                <div className="text-[11px] text-muted-foreground border-t border-border/60 pt-2">
                  最新同步状态：{suuntoSyncMessage}
                </div>
              )}
            </div>
          </div>
        ) : (
          <form onSubmit={handleSave} className="space-y-4 text-xs">
            <div className="rounded-2xl border border-border/80 bg-surface-subtle/40 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground">Keep 历史积累数据校准</span>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={keepEnabled}
                    onChange={(e) => setKeepEnabled(e.target.checked)}
                    className="rounded border-border"
                  />
                  <span>计入个人总里程</span>
                </label>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <label className="space-y-1">
                  <span className="text-[11px] text-muted-foreground">户外行走 (km)</span>
                  <input
                    type="number"
                    step="0.01"
                    value={keepWalkKm}
                    onChange={(e) => setKeepWalkKm(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-lg border border-border bg-background text-foreground tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-muted-foreground">徒步 (km)</span>
                  <input
                    type="number"
                    step="0.01"
                    value={keepHikeKm}
                    onChange={(e) => setKeepHikeKm(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-lg border border-border bg-background text-foreground tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-muted-foreground">户外跑步 (km)</span>
                  <input
                    type="number"
                    step="0.01"
                    value={keepRunKm}
                    onChange={(e) => setKeepRunKm(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-lg border border-border bg-background text-foreground tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-muted-foreground">登山 (km)</span>
                  <input
                    type="number"
                    step="0.01"
                    value={keepMountKm}
                    onChange={(e) => setKeepMountKm(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-lg border border-border bg-background text-foreground tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-muted-foreground">总运动时长 (分钟)</span>
                  <input
                    type="number"
                    step="1"
                    value={keepTotalMin}
                    onChange={(e) => setKeepTotalMin(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-lg border border-border bg-background text-foreground tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-muted-foreground">跳绳累计 (个)</span>
                  <input
                    type="number"
                    step="1"
                    value={keepJumpRope}
                    onChange={(e) => setKeepJumpRope(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-lg border border-border bg-background text-foreground tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-muted-foreground">自由训练 (分钟)</span>
                  <input
                    type="number"
                    step="1"
                    value={keepFreeMin}
                    onChange={(e) => setKeepFreeMin(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-lg border border-border bg-background text-foreground tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-muted-foreground">羽毛球 (分钟)</span>
                  <input
                    type="number"
                    step="1"
                    value={keepBadmintonMin}
                    onChange={(e) => setKeepBadmintonMin(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-lg border border-border bg-background text-foreground tabular-nums"
                  />
                </label>
              </div>
            </div>

            <div className="rounded-2xl border border-border/80 bg-surface-subtle/40 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-semibold text-foreground">Suunto 历史总览水位线锚点</span>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={suuntoBaselineEnabled}
                    onChange={(e) => setSuuntoBaselineEnabled(e.target.checked)}
                    className="rounded border-border"
                  />
                  <span>启用 1632.43 km 历史基线保底与防重</span>
                </label>
              </div>
              <div className="flex items-center gap-3 flex-wrap">
                <label className="inline-flex items-center gap-2">
                  <span className="text-[11px] text-muted-foreground">基线截止日：</span>
                  <input
                    type="date"
                    value={suuntoCutoffDate}
                    onChange={(e) => setSuuntoCutoffDate(e.target.value)}
                    className="h-8 px-2.5 rounded-lg border border-border bg-background text-foreground tabular-nums"
                  />
                </label>
                <span className="text-[11px] text-muted-foreground">
                  该日期之后通过 Suunto 同步的每一笔新活动都将 100% 增量叠加到总里程之上。
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <button
                type="button"
                onClick={handleRestoreDefault}
                className="h-8 px-3 rounded-full border border-border bg-surface-subtle/70 hover:bg-surface-subtle text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 transition"
              >
                <RotateCcw size={13} />
                恢复默认实拍快照
              </button>
              <button
                type="submit"
                className="h-8 px-4 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 font-medium transition apple-pressable"
              >
                保存校准配置
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
