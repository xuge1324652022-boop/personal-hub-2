/** 呈现首页的次要模块摘要和详情入口。 */

import React, { useEffect, useRef } from 'react';
import { Activity, ArrowRight, X } from 'lucide-react';
import { APPLE_MOTION, gsap, shouldSkipMotion } from '@/design-system';
import { formatPaceSecPerKm, formatSleepMinutes } from '@/features/health/healthAnalytics';
import type { DashboardHealthSummaries, OverviewInspectItem } from './DashboardHeroHeader';

interface DashboardSecondarySummariesProps extends DashboardHealthSummaries {
  suuntoConnected: boolean;
  latestWorkout: {
    title: string;
    localDate: string;
    distanceMeters?: number | null;
    durationSec?: number | null;
  } | null;
  onNavigate: (path: string) => void;
}

export const DashboardSecondarySummaries: React.FC<DashboardSecondarySummariesProps> = ({
  suuntoConnected,
  healthWorkout7,
  healthSleep7,
  latestWorkout,
  onNavigate,
}) => {
  return (
    <section className="grid grid-cols-1 gap-5 items-stretch">
      {/* 健康与运动 Bento 卡 */}
      <div
        data-gsap-item
        className="apple-bento-card p-5 sm:p-6 space-y-4"
        data-testid="overview-health-section"
      >
        <div className="flex items-center justify-between pb-2 border-b border-border/60">
          <div className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-foreground">
            <Activity size={15} className="text-rose-500" strokeWidth={1.9} aria-hidden="true" />
            <span>健康与运动</span>
            <span className="rounded-full bg-foreground/[0.05] px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              {suuntoConnected ? 'Suunto 已连接' : '本地记录'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('/health')}
            className="apple-pressable inline-flex items-center gap-1 text-[12.5px] font-medium text-primary hover:opacity-80 transition"
          >
            健康中心
            <ArrowRight size={13} strokeWidth={1.85} aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-3 gap-4 pt-1">
          <div className="min-w-0 space-y-1 p-3 rounded-[13px] bg-foreground/[0.025]">
            <div className="text-[11.5px] text-muted-foreground">近 7 天运动</div>
            <div className="text-[14px] font-semibold text-foreground truncate tabular-nums">
              {healthWorkout7.runningWorkouts > 0
                ? `${healthWorkout7.runningDistanceKm.toFixed(1)} km · ${healthWorkout7.runningWorkouts} 次`
                : healthWorkout7.totalWorkouts > 0
                ? `${healthWorkout7.totalWorkouts} 次训练`
                : '暂无记录'}
            </div>
            <div className="text-[11px] text-muted-foreground truncate">
              配速 {formatPaceSecPerKm(healthWorkout7.avgRunningPaceSecPerKm)}
            </div>
          </div>

          <div className="min-w-0 space-y-1 p-3 rounded-[13px] bg-foreground/[0.025]">
            <div className="text-[11.5px] text-muted-foreground">最近一次</div>
            <div className="text-[14px] font-semibold text-foreground truncate">
              {latestWorkout ? latestWorkout.title : '待同步'}
            </div>
            <div className="text-[11px] text-muted-foreground truncate tabular-nums">
              {latestWorkout
                ? `${latestWorkout.localDate}${
                    latestWorkout.distanceMeters != null
                      ? ` · ${(latestWorkout.distanceMeters / 1000).toFixed(2)} km`
                      : latestWorkout.durationSec != null
                      ? ` · ${Math.round(latestWorkout.durationSec / 60)} 分钟`
                      : ''
                  }`
                : '连接 Suunto 同步'}
            </div>
          </div>

          <div className="min-w-0 space-y-1 p-3 rounded-[13px] bg-foreground/[0.025]">
            <div className="text-[11.5px] text-muted-foreground">睡眠与恢复</div>
            <div className="text-[14px] font-semibold text-foreground truncate tabular-nums">
              {healthSleep7.avgDurationMinutes !== null
                ? formatSleepMinutes(healthSleep7.avgDurationMinutes)
                : healthSleep7.avgRecoveryScore !== null
                ? `恢复 ${healthSleep7.avgRecoveryScore}%`
                : '未提供'}
            </div>
            <div className="text-[11px] text-muted-foreground truncate tabular-nums">
              评分 {healthSleep7.avgSleepScore ?? '--'} · HRV{' '}
              {healthSleep7.avgHrvMs !== null ? `${healthSleep7.avgHrvMs} ms` : '--'}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export const DashboardInspectModal: React.FC<{
  item: OverviewInspectItem | null;
  onClose: () => void;
}> = ({ item, onClose }) => {
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!item || !cardRef.current || shouldSkipMotion()) return;
    gsap.fromTo(
      cardRef.current,
      { opacity: 0, scale: 0.95, y: 8 },
      { opacity: 1, scale: 1, y: 0, duration: 0.24, ease: APPLE_MOTION.easePill }
    );
  }, [item]);

  if (!item) return null;

  return (
    <div
      data-testid="overview-item-detail-modal"
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        ref={cardRef}
        className="apple-vibrancy-popover w-full max-w-md rounded-[20px] overflow-hidden p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-border/60 pb-3">
          <div>
            <span className="text-[11px] font-semibold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-primary/12 text-primary">
              {item.type === 'course' ? '课程详情' : '待办详情'}
            </span>
            <h3
              className="text-[16px] font-semibold text-foreground mt-2"
              data-testid="overview-detail-title"
            >
              {item.title}
            </h3>
            <p
              className="text-xs text-muted-foreground mt-0.5"
              data-testid="overview-detail-subtitle"
            >
              {item.subtitle}
            </p>
          </div>
          <button
            type="button"
            data-testid="overview-detail-close-btn"
            onClick={onClose}
            className="apple-pressable text-muted-foreground hover:text-foreground p-1.5 rounded-full hover:bg-foreground/[0.06] transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-2 text-xs" data-testid="overview-detail-fields">
          {item.details.map((d, idx) => (
            <div key={idx} className="flex justify-between py-1.5 border-b border-border/40 last:border-0">
              <span className="text-muted-foreground">{d.label}</span>
              <span className="font-medium text-foreground text-right">{d.value}</span>
            </div>
          ))}
        </div>

        <div className="pt-1 flex justify-end">
          <button
            type="button"
            data-testid="overview-detail-done-btn"
            onClick={onClose}
            className="apple-pressable px-4 py-1.5 text-xs font-semibold rounded-[10px] bg-primary text-primary-foreground shadow-sm transition"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};
