/** 展示个人运动与移动数据的统计摘要。 */

import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  ArrowUpRight,
  Award,
  ChevronDown,
  ChevronUp,
  Compass,
  Database,
  Flame,
  Footprints,
  Mountain,
  SlidersHorizontal,
  Timer,
  TrendingUp,
  Zap,
} from 'lucide-react';
import {
  APPLE_MOTION,
  AppleAnimatedNumber,
  AppleBentoCard,
  AppleIconBadge,
  gsap,
  shouldSkipMotion,
  useGSAP,
} from '@/design-system';
import type {
  LifetimeMovementSummary,
  MovementCategoryStat,
} from '@/features/health/healthAnalytics';

interface ProfileMovementStatsCardProps {
  summary: LifetimeMovementSummary;
  sectionRef?: React.RefObject<HTMLDivElement>;
  onOpenSourcesModal?: () => void;
}

function formatCompactDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return '0 分钟';
  const totalMinutes = Math.round(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours === 0) return `${mins} 分钟`;
  return mins > 0 ? `${hours} 小时 ${mins} 分` : `${hours} 小时`;
}

function formatSourceHint(stat: MovementCategoryStat): string | null {
  const parts: string[] = [];
  if (stat.suuntoDistanceKm > 0) parts.push(`颂拓 ${stat.suuntoDistanceKm.toFixed(2)}`);
  if (stat.keepDistanceKm > 0) parts.push(`Keep ${stat.keepDistanceKm.toFixed(2)}`);
  if (stat.manualDistanceKm > 0) parts.push(`本机 ${stat.manualDistanceKm.toFixed(2)}`);
  return parts.length > 0 ? `${parts.join(' · ')} km` : null;
}

/**
 * 个人主页 · 模块化运动量、四大里程（步行 / 跑步 / 徒步 / 登山）、多源对账与户外跑步 PB 荣誉榜面板
 */
export const ProfileMovementStatsCard: React.FC<ProfileMovementStatsCardProps> = ({
  summary,
  sectionRef,
  onOpenSourcesModal,
}) => {
  const gridRef = useRef<HTMLDivElement>(null);
  const pbGridRef = useRef<HTMLDivElement>(null);
  const [pbExpanded, setPbExpanded] = useState(true);

  const cards = [
    {
      key: 'walking',
      testId: 'profile-walking-km',
      title: '步行里程',
      subtitle: '日常健走 · 户外行走',
      icon: Footprints,
      gradient: 'linear-gradient(180deg, #34C759 0%, #248A3D 100%)',
      barColor: 'bg-emerald-500',
      stat: summary.walking,
      detail: formatCompactDuration(summary.walking.durationSec),
    },
    {
      key: 'running',
      testId: 'profile-running-km',
      title: '跑步里程',
      subtitle: '户外跑 · 越野跑 · 跑步机',
      icon: Flame,
      gradient: 'linear-gradient(180deg, #FF6482 0%, #FF2D55 100%)',
      barColor: 'bg-rose-500',
      stat: summary.running,
      detail: formatCompactDuration(summary.running.durationSec),
    },
    {
      key: 'hiking',
      testId: 'profile-hiking-km',
      title: '徒步里程',
      subtitle: '野外徒步 · 远足穿越',
      icon: Compass,
      gradient: 'linear-gradient(180deg, #30D5C8 0%, #0D9488 100%)',
      barColor: 'bg-teal-500',
      stat: summary.hiking,
      detail:
        summary.hiking.ascentMeters > 0
          ? `累计爬升 ${summary.hiking.ascentMeters.toLocaleString('zh-CN')} m`
          : summary.hiking.durationSec > 0
          ? formatCompactDuration(summary.hiking.durationSec)
          : 'Keep 徒步累计',
    },
    {
      key: 'mountaineering',
      testId: 'profile-mountaineering-km',
      title: '登山里程',
      subtitle: '山地攀登 · 高海拔爬升',
      icon: Mountain,
      gradient: 'linear-gradient(180deg, #7A7AFF 0%, #5856D6 100%)',
      barColor: 'bg-indigo-500',
      stat: summary.mountaineering,
      detail:
        summary.mountaineering.ascentMeters > 0
          ? `累计爬升 ${summary.mountaineering.ascentMeters.toLocaleString('zh-CN')} m`
          : formatCompactDuration(summary.mountaineering.durationSec),
    },
  ] as const;

  const maxCardKm = Math.max(1, ...cards.map((c) => c.stat.distanceKm));

  const pbs = summary.runningPbs;
  const hasAnyPb = pbs.longestDistanceKm.value > 0 || pbs.pb5kSec.value > 0;
  const pbItems = [
    { key: 'half', label: '半程马拉松 PB', item: pbs.pbHalfMarathonSec },
    { key: '10k', label: '10 公里 PB', item: pbs.pb10kSec },
    { key: '5k', label: '5 公里 PB', item: pbs.pb5kSec },
    { key: 'pace', label: '最快配速', item: pbs.fastestPaceSecPerKm },
    { key: 'dist', label: '单次最远距离', item: pbs.longestDistanceKm },
    { key: 'dur', label: '单次最长时间', item: pbs.longestDurationSec },
    { key: 'cal', label: '最大单次消耗', item: pbs.maxCaloriesKcal },
    { key: 'asc', label: '最大单次爬升', item: pbs.maxAscentMeters },
  ].filter((x) => x.item.value > 0);

  const hasKeepExtras =
    summary.keepExtras.jumpRopeCount > 0 ||
    summary.keepExtras.freeTrainingMinutes > 0 ||
    summary.keepExtras.badmintonMinutes > 0;

  useGSAP(
    () => {
      if (!gridRef.current || shouldSkipMotion()) return;
      const items = gridRef.current.querySelectorAll<HTMLElement>('[data-gsap-sport-card]');
      const bars = gridRef.current.querySelectorAll<HTMLElement>('[data-gsap-sport-bar]');
      if (items.length > 0) {
        gsap.fromTo(
          items,
          { opacity: 0, y: 12 },
          {
            opacity: 1,
            y: 0,
            duration: 0.36,
            stagger: 0.048,
            ease: APPLE_MOTION.easeOut,
            clearProps: 'transform,opacity',
          }
        );
      }
      if (bars.length > 0) {
        gsap.fromTo(
          bars,
          { scaleX: 0 },
          {
            scaleX: 1,
            duration: 0.55,
            stagger: 0.05,
            ease: APPLE_MOTION.easePill,
            transformOrigin: 'left center',
            clearProps: 'transform',
          }
        );
      }
    },
    {
      scope: gridRef,
      dependencies: [
        summary.walking.distanceKm,
        summary.running.distanceKm,
        summary.hiking.distanceKm,
        summary.mountaineering.distanceKm,
      ],
    }
  );

  useGSAP(
    () => {
      if (!pbExpanded || !pbGridRef.current || shouldSkipMotion()) return;
      const badges = pbGridRef.current.querySelectorAll<HTMLElement>('[data-gsap-pb-badge]');
      if (!badges.length) return;
      gsap.fromTo(
        badges,
        { opacity: 0, y: 8, scale: 0.98 },
        {
          opacity: 1,
          y: 0,
          scale: 1,
          duration: 0.28,
          stagger: 0.03,
          ease: APPLE_MOTION.easeOut,
          clearProps: 'transform,opacity',
        }
      );
    },
    { scope: pbGridRef, dependencies: [pbExpanded, pbItems.length] }
  );

  return (
    <div ref={sectionRef} id="profile-movement-section" tabIndex={-1} className="mt-8 outline-none">
      <AppleBentoCard
        as="section"
        padding="md"
        testId="profile-movement-card"
        aria-labelledby="profile-movement-heading"
        className="space-y-4"
      >
        {/* 头部标题、多源台账入口与健康模块跳转 */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-border/70">
          <div className="flex items-center gap-3 min-w-0">
            <AppleIconBadge
              icon={Activity}
              gradient="linear-gradient(180deg, #32D74B 0%, #248A3D 100%)"
              size="md"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="profile-movement-heading"
                  className="text-sm font-semibold text-foreground tracking-tight"
                >
                  运动量与里程统计
                </h2>
                {summary.sourceBreakdown.suuntoDistanceKm > 0 && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/20 tabular-nums">
                    Suunto {summary.sourceBreakdown.suuntoDistanceKm.toFixed(2)} km
                  </span>
                )}
                {summary.sourceBreakdown.keepDistanceKm > 0 && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 tabular-nums">
                    Keep {summary.sourceBreakdown.keepDistanceKm.toFixed(2)} km
                  </span>
                )}
              </div>
              <p className="text-[11.5px] text-muted-foreground mt-0.5">
                融合 Suunto 颂拓全量活动、Keep 历史积累与新增运动记录（自动按日期水位线防重并对账）
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onOpenSourcesModal && (
              <button
                type="button"
                onClick={onOpenSourcesModal}
                data-testid="profile-open-sport-sources"
                className="h-8 inline-flex items-center gap-1.5 px-3 rounded-full border border-border bg-surface-subtle/80 hover:bg-surface-subtle text-xs font-medium text-foreground transition apple-pressable"
              >
                <SlidersHorizontal size={13} />
                <span>多源台账与回溯</span>
              </button>
            )}
            <Link
              to="/health"
              className="h-8 inline-flex items-center gap-1 px-3.5 rounded-full border border-border bg-surface-subtle/80 hover:bg-surface-subtle text-xs font-medium text-foreground transition apple-pressable"
            >
              <span>记录或同步运动</span>
              <ArrowUpRight size={13} />
            </Link>
          </div>
        </div>

        {/* 四大运动里程 Bento 子卡片 */}
        <div ref={gridRef} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {cards.map((item) => {
            const distKm = item.stat.distanceKm;
            const shareRatio = distKm > 0 ? Math.max(0.06, Math.min(1, distKm / maxCardKm)) : 0;
            const sourceHint = formatSourceHint(item.stat);
            return (
              <div
                key={item.key}
                data-gsap-sport-card
                data-testid={item.testId}
                className="rounded-2xl border border-border/80 bg-surface-subtle/45 hover:bg-surface-subtle/80 p-4 space-y-2.5 transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-foreground">{item.title}</div>
                    <div className="text-[10.5px] text-muted-foreground truncate">
                      {item.subtitle}
                    </div>
                  </div>
                  <AppleIconBadge icon={item.icon} gradient={item.gradient} size="sm" />
                </div>

                <div className="flex items-baseline gap-1 pt-0.5">
                  <span className="text-2xl font-bold tracking-tight text-foreground tabular-nums">
                    <AppleAnimatedNumber value={distKm} decimals={2} />
                  </span>
                  <span className="text-xs font-semibold text-muted-foreground">km</span>
                </div>

                {/* 里程相对占比条 */}
                <div className="h-1.5 w-full rounded-full bg-foreground/[0.06] overflow-hidden">
                  <div
                    data-gsap-sport-bar
                    className={`h-full rounded-full ${item.barColor}`}
                    style={{ width: `${Math.round(shareRatio * 100)}%` }}
                  />
                </div>

                <div className="space-y-1 pt-0.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
                    <span>
                      {item.stat.workoutCount > 0 ? `${item.stat.workoutCount} 次明细` : '多平台汇总'}
                    </span>
                    <span className="truncate">{item.detail}</span>
                  </div>
                  {sourceHint && (
                    <div className="text-[10.5px] text-muted-foreground/85 truncate tabular-nums">
                      {sourceHint}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Keep 专项运动积累（跳绳 / 自由训练 / 羽毛球） */}
        {hasKeepExtras && (
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1 font-medium text-foreground/85">
              <Database size={12} className="text-emerald-500" />
              专项训练积累：
            </span>
            {summary.keepExtras.jumpRopeCount > 0 && (
              <span className="px-2.5 py-1 rounded-full bg-surface-subtle/80 border border-border/70 tabular-nums">
                跳绳 <strong className="text-foreground">{summary.keepExtras.jumpRopeCount.toLocaleString('zh-CN')}</strong> 个
              </span>
            )}
            {summary.keepExtras.freeTrainingMinutes > 0 && (
              <span className="px-2.5 py-1 rounded-full bg-surface-subtle/80 border border-border/70 tabular-nums">
                自由训练 <strong className="text-foreground">{summary.keepExtras.freeTrainingMinutes}</strong> 分钟
              </span>
            )}
            {summary.keepExtras.badmintonMinutes > 0 && (
              <span className="px-2.5 py-1 rounded-full bg-surface-subtle/80 border border-border/70 tabular-nums">
                羽毛球 <strong className="text-foreground">{summary.keepExtras.badmintonMinutes}</strong> 分钟
              </span>
            )}
          </div>
        )}

        {/* 户外跑步个人最佳纪录（PB 荣誉榜） */}
        {hasAnyPb && (
          <div
            data-testid="profile-running-pbs"
            className="rounded-2xl border border-amber-500/20 bg-gradient-to-br from-amber-500/[0.06] via-surface-subtle/50 to-rose-500/[0.04] p-3.5 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-6 h-6 rounded-lg bg-gradient-to-b from-amber-400 to-amber-600 text-white inline-flex items-center justify-center shadow-sm shrink-0">
                  <Award size={14} />
                </span>
                <div className="min-w-0">
                  <span className="text-xs font-semibold text-foreground">
                    户外跑步个人最佳纪录（PB 荣誉榜）
                  </span>
                  <span className="hidden sm:inline text-[11px] text-muted-foreground ml-2">
                    新同步或录入跑步突破纪录时自动刷新奖牌
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPbExpanded((v) => !v)}
                className="h-7 px-2.5 rounded-full text-[11px] text-muted-foreground hover:text-foreground border border-border/70 bg-background/70 inline-flex items-center gap-1 transition"
              >
                <span>{pbExpanded ? '收起' : `展开 ${pbItems.length} 项`}</span>
                {pbExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              </button>
            </div>

            {pbExpanded && (
              <div
                ref={pbGridRef}
                className="grid grid-cols-2 sm:grid-cols-4 gap-2.5"
              >
                {pbItems.map((pb) => (
                  <div
                    key={pb.key}
                    data-gsap-pb-badge
                    className="rounded-xl border border-border/70 bg-background/75 px-3 py-2.5 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-1 text-[10.5px] text-muted-foreground">
                      <span className="truncate">{pb.label}</span>
                      <span className="px-1.5 py-0.2 rounded text-[9.5px] font-medium bg-amber-500/12 text-amber-700 dark:text-amber-300 shrink-0">
                        {pb.item.source}
                      </span>
                    </div>
                    <div className="text-sm font-bold tracking-tight text-foreground tabular-nums">
                      {pb.item.displayText}
                    </div>
                    {pb.item.achievedDate && (
                      <div className="text-[10px] text-muted-foreground/80 tabular-nums">
                        {pb.item.achievedDate} 达成
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 底部综合运动量汇总条 */}
        <div className="rounded-xl bg-surface-subtle/65 border border-border/60 px-4 py-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-muted-foreground tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <TrendingUp className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>
                四项里程合计{' '}
                <strong className="text-foreground font-semibold" data-testid="profile-foot-total-km">
                  {summary.footTotalDistanceKm.toFixed(2)} km
                </strong>
              </span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 text-amber-500" />
              <span>
                全平台总里程{' '}
                <strong className="text-foreground font-semibold" data-testid="profile-all-sports-km">
                  {summary.allSportsDistanceKm.toFixed(2)} km
                </strong>
              </span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Timer className="w-3.5 h-3.5 text-primary" />
              <span>
                总运动时长{' '}
                <strong className="text-foreground font-semibold">
                  {formatCompactDuration(summary.totalDurationSec)}
                </strong>
                （颂拓+本机 {summary.totalWorkoutCount} 项活动）
              </span>
            </span>
            {summary.totalAscentMeters > 0 && (
              <span>
                已采集单次爬升累计{' '}
                <strong className="text-foreground font-semibold">
                  {summary.totalAscentMeters.toLocaleString('zh-CN')} m
                </strong>
              </span>
            )}
            {summary.totalSteps > 0 && (
              <span>
                已记录步数{' '}
                <strong className="text-foreground font-semibold">
                  {summary.totalSteps.toLocaleString('zh-CN')} 步
                </strong>
              </span>
            )}
          </div>

          <span className="text-[11px] text-muted-foreground tabular-nums">
            {summary.otherSportsDistanceKm > 0
              ? `另含其他运动 ${summary.otherSportsDistanceKm.toFixed(2)} km · `
              : ''}
            累计运动活跃 {summary.reconciledActiveDaysCount} 天
          </span>
        </div>
      </AppleBentoCard>
    </div>
  );
};
