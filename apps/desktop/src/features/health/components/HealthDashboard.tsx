/** 把健康看板数据模型组合成时间窗口、指标卡和趋势图。 */


import React, { useEffect, useId, useRef, useState } from 'react';
import { Activity, Bike, ChevronDown, ChevronLeft, ChevronRight, Dumbbell, Footprints, HeartPulse, Moon, Mountain, Route, Timer, Waves, Zap } from 'lucide-react';
import type { HealthGoals, SleepRecord, WorkoutRecord } from '@personal-hub/contracts';
import { addDaysIso } from '../healthAnalytics';
import { formatDistanceKm, formatDurationSeconds, formatSleepMinutes } from '../healthAnalytics';
import { calendarMonthDays, type HealthDashboardData, type Measurement, sleepStageValues, type TrendPoint } from '../healthDashboardModel';
import { getWorkoutDisplayTitle, getWorkoutDurationAnalysis, HEALTH_EMPTY_TEXT, SPORT_LABELS } from './healthUiUtils';
import './health-dashboard.css';

export type HealthView = 'overview' | 'sleep' | 'recovery' | 'activity' | 'progress';
export const healthViews: { key: HealthView; label: string }[] = [
  { key: 'overview', label: '总览' }, { key: 'sleep', label: '睡眠' },
  { key: 'recovery', label: '恢复' }, { key: 'activity', label: '活动' }, { key: 'progress', label: '训练' },
];

export function HealthDisclosure({ title, children }: {
  title: string;
  children: React.ReactNode | (() => React.ReactNode);
}) {
  const [hasOpened, setHasOpened] = useState(false);
  return <details className="health-panel health-disclosure" onToggle={(event) => {
    if (event.currentTarget.open && !hasOpened) setHasOpened(true);
  }}>
    <summary>{title}<ChevronDown size={17} aria-hidden="true" /></summary>
    {hasOpened && (
      <div className="health-disclosure-body">{typeof children === 'function' ? children() : children}</div>
    )}
  </details>;
}

const num = (value: number, digits = 0) => value.toLocaleString('zh-CN', { maximumFractionDigits: digits });
const measured = (value: number | null | undefined, unit: string, digits = 0) =>
  value == null ? '—' : num(value, digits) + (unit ? ' ' + unit : '');
const sourceLabel = (value?: string) => value === 'manual' ? '手动记录' : value === 'suunto_mcp' ? 'Suunto' : value === 'strava' ? 'Strava' : '导入记录';
const duration = (value: number | null | undefined) => value == null ? null : formatDurationSeconds(value);
const dayLabel = (date: string) => date.slice(5).replace('-', '/');
const hasPoints = (points: TrendPoint[]) => points.some(point => point.value != null);

function seriesArea(points: { x: number; y: number }[]) {
  if (points.length < 2) return undefined;
  return 'M ' + points[0].x + ' 100 L ' + points.map(point => point.x + ' ' + point.y).join(' L ')
    + ' L ' + points[points.length - 1].x + ' 100 Z';
}

function AnimatedPlot({ children }: React.PropsWithChildren) {
  const plot = useRef<SVGSVGElement>(null);
  const [reveal, setReveal] = useState(false);
  const gradientId = 'health-area-' + useId().replace(/[^a-zA-Z0-9-]/g, '');
  useEffect(() => {
    const element = plot.current;
    if (!element || typeof IntersectionObserver === 'undefined') {
      setReveal(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      setReveal(true);
      observer.disconnect();
    }, { threshold: 0.2 });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <svg ref={plot} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"
    className="health-plot-lines health-animated-plot" data-reveal={reveal}
    style={{ '--area-fill': `url(#${gradientId})` } as React.CSSProperties}>
    <defs>
      <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" style={{ stopColor: 'var(--health-tone)', stopOpacity: 0.24 }} />
        <stop offset="100%" style={{ stopColor: 'var(--health-tone)', stopOpacity: 0.02 }} />
      </linearGradient>
    </defs>
    {children}
  </svg>;
}

function sleepTime(value: string | null | undefined) {
  if (!value) return null;
  if (/^\d{2}:\d{2}$/.test(value)) return value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null :
    parsed.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function timeRange(night: SleepRecord | null) {
  const bed = sleepTime(night?.bedtime);
  const wake = sleepTime(night?.wakeTime);
  return bed && wake ? '入睡 ' + bed + ' · 醒来 ' + wake : bed ? '入睡 ' + bed : wake ? '醒来 ' + wake : null;
}

function Progress({ label, value, goal, unit }: { label: string; value: number; goal: number; unit: string }) {
  return <div className="health-goal">
    <span>{label} {num(goal)} {unit}</span>
    <progress aria-label={label} value={Math.min(value, goal)} max={goal} />
  </div>;
}

function Snapshot({ name, value }: { name: string; value: string }) {
  return <div><dt>{name}</dt><dd>{value}</dd></div>;
}

/** 睡眠评分圆环：仅在存在设备/手动记录的真实评分时渲染 */
function ScoreRing({ score }: { score: number }) {
  const circumference = 2 * Math.PI * 15.5;
  const clamped = Math.max(0, Math.min(100, score));
  const dash = clamped / 100 * circumference;
  return <div className="health-score-ring" role="img" aria-label={'睡眠评分 ' + num(clamped, 0) + ' / 100'}>
    <svg viewBox="0 0 36 36" aria-hidden="true">
      <circle className="health-score-ring-track" cx="18" cy="18" r="15.5" />
      <circle className="health-score-ring-value" cx="18" cy="18" r="15.5"
        strokeDasharray={dash.toFixed(1) + ' ' + circumference.toFixed(1)} />
    </svg>
    <b>{num(clamped, 0)}</b>
  </div>;
}

/* ================= V2 睡眠详情（有区间 → Hypnogram；无区间 → 统计回退） ================= */

function StageTotalsBlock({ night }: { night: SleepRecord | null }) {
  const stages = sleepStageValues(night);
  const total = stages.reduce((sum, stage) => sum + (stage.minutes ?? 0), 0);
  if (total === 0) return null;
  const durationMinutes = night?.durationMinutes ?? null;
  const diff = durationMinutes != null ? total - durationMinutes : null;
  return <div className="health-stage-summary">
    <div className="health-stage-strip" aria-label="睡眠阶段占比">
      {stages.map(stage => stage.minutes
        ? <span key={stage.label} style={{ flex: stage.minutes, background: stage.color }}
          title={stage.label + ' ' + formatSleepMinutes(stage.minutes)} />
        : null)}
    </div>
    <dl className="health-stage-legend">
      {stages.filter(stage => stage.minutes != null).map(stage => <div key={stage.label}>
        <dt><span style={{ background: stage.color }} />{stage.label}</dt>
        <dd>{formatSleepMinutes(stage.minutes!)}</dd>
        <small>{num(stage.minutes! / total * 100)}%</small>
      </div>)}
    </dl>
    {diff != null && Math.abs(diff) >= 1 && Math.abs(diff) <= 3 &&
      <p className="health-chart-caption">阶段合计 {formatSleepMinutes(total)}，与记录总时长相差 {Math.abs(diff)} 分钟，属来源端各字段独立舍入。</p>}
  </div>;
}

function SleepView({ data, goals }: { data: HealthDashboardData; goals: HealthGoals }) {
  const [picked, setPicked] = useState<string | null>(null);
  const date = picked ?? data.latestNight?.date ?? data.today;
  const night = data.nightAt(date);
  const timeline = data.sleepTimeline(night);
  const stages = sleepStageValues(night);
  const total = stages.reduce((sum, stage) => sum + (stage.minutes ?? 0), 0);
  const step = (offset: number) => {
    const next = addDaysIso(date, offset);
    if (next > data.today) return;
    setPicked(next);
  };
  return <section className="health-panel health-section health-tone-sleep" aria-label="睡眠详情">
    <div className="health-section-heading">
      <div>
        <h2>睡眠详情</h2>
        <p>{night ? date + ' · ' + sourceLabel(night.source) : date + ' · 无主睡眠记录'}</p>
      </div>
      <div className="health-night-picker">
        <button type="button" className="health-button" aria-label="上一晚" onClick={() => step(-1)}><ChevronLeft size={16} /></button>
        <label className="health-date-picker">记录日期 <input aria-label="睡眠记录日期" type="date" value={date} max={data.today}
          onChange={event => { if (event.target.value) setPicked(event.target.value); }} /></label>
        <button type="button" className="health-button" aria-label="下一晚" disabled={date >= data.today} onClick={() => step(1)}><ChevronRight size={16} /></button>
      </div>
    </div>
    {!night ? <p className="health-empty">当日暂无主睡眠记录，可选择其他日期或补录。</p> : <>
      <div className="health-night-summary">
        <strong>{night.durationMinutes == null ? '时长未提供' : formatSleepMinutes(night.durationMinutes)}</strong>
        <dl className="health-facts">
          {timeRange(night) && <Snapshot name="入睡 / 醒来" value={timeRange(night)!} />}
          {night.sleepScore != null && <Snapshot name="睡眠评分" value={num(night.sleepScore, 1)} />}
          {night.avgHrBpm != null && <Snapshot name="夜间平均心率" value={measured(night.avgHrBpm, 'bpm', 1)} />}
          {night.minHrBpm != null && <Snapshot name="夜间最低心率" value={measured(night.minHrBpm, 'bpm', 1)} />}
          {night.hrvMs != null && <Snapshot name="本晚 HRV" value={measured(night.hrvMs, 'ms', 1)} />}
        </dl>
      </div>
      {goals.sleepTargetMinutes != null && goals.sleepTargetMinutes > 0 && night.durationMinutes != null &&
        <Progress label="睡眠目标" value={night.durationMinutes} goal={goals.sleepTargetMinutes} unit="分钟" />}
      {timeline.length > 0 ? <>
        <SleepTimeline data={data} night={night} />
        <StageTotalsBlock night={night} />
      </> : <>
        <h3 className="health-subheading">阶段总量</h3>
        <StageTotalsBlock night={night} />
        {total === 0 && <p className="health-empty">本夜未提供睡眠阶段数据。</p>}
        <p className="health-data-note">源端未提供各阶段的开始 / 结束时间戳，因此不绘制阶段时间轴（Hypnogram）；以上为真实阶段总量。</p>
      </>}
    </>}
  </section>;
}

function SleepTimeline({ data, night }: { data: HealthDashboardData; night: SleepRecord | null }) {
  const title = useId();
  const timeline = data.sleepTimeline(night);
  const heart = data.sleepHeart(night);
  const [showHeart, setShowHeart] = useState(true);
  const [stageDetail, setStageDetail] = useState<string | null>(null);
  const names = { awake: '清醒', rem: '快速眼动', light: '浅睡', deep: '深睡' } as const;
  const stages = ['awake', 'rem', 'light', 'deep'] as const;
  const bed = Date.parse(night?.bedtime ?? '');
  const wake = Date.parse(night?.wakeTime ?? '');
  const start = wake > bed ? bed : timeline[0]?.from ?? NaN;
  const end = wake > bed ? wake : timeline.at(-1)?.to ?? NaN;
  const x = (time: number) => (time - start) / (end - start) * 100;
  const low = Math.floor((Math.min(...heart.map(point => point.bpm)) - 2) / 5) * 5;
  const high = Math.ceil((Math.max(...heart.map(point => point.bpm)) + 2) / 5) * 5;
  const y = (bpm: number) => (high - bpm) / (high - low) * 100;
  const label = (time: number) => sleepTime(new Date(time).toISOString());
  // Hypnogram 整点刻度：在入睡-醒来区间内的每个整点画一条参考线
  const hourTicks: number[] = [];
  if (Number.isFinite(start) && Number.isFinite(end)) {
    for (let time = Math.ceil(start / 3600000) * 3600000; time <= end; time += 3600000) {
      if (time > start) hourTicks.push(time);
    }
  }
  return <div className="health-timeline" aria-labelledby={title}>
    <div className="health-timeline-heading">
      <h3 id={title}>睡眠阶段时序</h3>
      {heart.length > 0 && <label><input type="checkbox" checked={showHeart}
        onChange={event => setShowHeart(event.target.checked)} />显示夜间心率</label>}
    </div>
    {timeline.length === 0 && <p className="health-empty">暂无带时间戳的睡眠阶段记录。</p>}
    {(timeline.length > 0 || (showHeart && heart.length > 0)) && <>
      {timeline.length > 0 && <div className="health-timeline-row health-stage-chart">
        <div className="health-stage-axis">{stages.map(stage => <span key={stage}>{names[stage]}</span>)}</div>
        <div className="health-stage-plot">
          {stages.map((stage, index) => <i key={stage} aria-hidden="true" style={{ top: (index + .5) * 25 + '%' }} />)}
          {hourTicks.map(time => <span key={time} aria-hidden="true" className="health-stage-tick" style={{ left: x(time) + '%' }} />)}
          {timeline.map((point, index) => {
            const previous = timeline[index - 1];
            const level = stages.indexOf(point.stage);
            const previousLevel = previous ? stages.indexOf(previous.stage) : level;
            const detail = names[point.stage] + ' ' + label(point.from) + '–' + label(point.to) + ' · ' + num((point.to - point.from) / 60000, 1) + ' 分钟';
            return <React.Fragment key={point.from}>
              {previous?.to === point.from && level !== previousLevel && <b className="health-stage-connector"
                aria-hidden="true" style={{
                  left: x(point.from) + '%',
                  top: (Math.min(level, previousLevel) + .5) * 25 + '%',
                  height: Math.abs(level - previousLevel) * 25 + '%',
                }} />}
              <button type="button" aria-label={detail} title={detail} onFocus={() => setStageDetail(detail)} onMouseEnter={() => setStageDetail(detail)} onClick={() => setStageDetail(detail)}
                className={'health-stage-block health-stage-' + point.stage} style={{
                  left: x(point.from) + '%', width: (x(point.to) - x(point.from)) + '%',
                  top: (level + .5) * 25 + '%',
                }} />
            </React.Fragment>;
          })}
        </div>
      </div>}
      {showHeart && heart.length > 0 && <div className="health-timeline-row health-timeline-heart health-tone-heart">
        <span>夜间心率<br /><small>{low}–{high} 次/分</small></span>
        <div aria-label="与睡眠阶段共用时间轴的夜间心率">
          <AnimatedPlot key={start + ':' + end}>
            {heart.slice(1).map((point, index) => {
              const previous = heart[index];
              return point.time - previous.time <= 3600000 ? <line key={point.time}
                x1={x(previous.time)} y1={y(previous.bpm)} x2={x(point.time)} y2={y(point.bpm)}
                vectorEffect="non-scaling-stroke" /> : null;
            })}
          </AnimatedPlot>
          {heart.map(point => <button type="button" key={point.time} className="health-heart-sample"
            style={{ left: x(point.time) + '%', top: y(point.bpm) + '%' }}
            aria-label={label(point.time) + ' ' + point.bpm + ' 次/分'}
            title={label(point.time) + ' · ' + point.bpm + ' 次/分'} />)}
        </div>
      </div>}
      <div className="health-timeline-row"><span /><div className="health-timeline-labels">
        {[0, 1 / 3, 2 / 3, 1].map(fraction => <time key={fraction}>{label(start + (end - start) * fraction)}</time>)}
      </div></div>
    </>}
    {stageDetail && <p className="health-muted" role="status">{stageDetail}</p>}
  </div>;
}

/* ================= V2 恢复摘要（基线条件渲染，无空右栏） ================= */

function HrvSummary({ data, days }: { data: HealthDashboardData; days: 7 | 30 }) {
  const hrv = data.latestHrv;
  const baseline = data.baseline;
  const official = data.recordedRecovery;
  const count = data.hrvSeries(days).filter(point => point.value != null).length;
  if (!hrv) {
    return <section className="health-panel health-section health-tone-recovery" aria-label="当前 HRV">
      <div className="health-section-heading">
        <div><h2>当前 HRV</h2><p>暂无 HRV 测量</p></div>
        <HeartPulse size={20} aria-hidden="true" />
      </div>
      <p className="health-empty">{HEALTH_EMPTY_TEXT.waitingForSync}</p>
    </section>;
  }
  return <section className="health-panel health-section health-tone-recovery" aria-label="当前 HRV">
    <div className="health-section-heading">
      <div><h2>当前 HRV</h2><p>{hrv.date} · {sourceLabel(hrv.source)} · 本窗口 {count} / {days} 天有记录</p></div>
      <HeartPulse size={20} aria-hidden="true" />
    </div>
    <div className="health-inline-metrics">
      <div><strong>{measured(hrv.value, 'ms', 1)}</strong><span>最新读数</span></div>
      {baseline
        ? <div><strong>{measured(baseline.value, 'ms', 1)}</strong><span>设备个人基线 · {sourceLabel(baseline.source)}</span></div>
        : <div className="health-inline-note"><strong>—</strong><span>历史记录不足以建立个人参照</span></div>}
      {official?.recoveryScore != null && <div><strong>{num(official.recoveryScore, 0)}</strong><span>设备恢复评分</span></div>}
      {official?.readinessLabel && <div><strong>{official.readinessLabel}</strong><span>设备状态</span></div>}
    </div>
  </section>;
}

/* ================= 通用趋势图（标题/单位/时间范围/图例/悬停读数） ================= */

type ChartProps = {
  embedded?: boolean;
  title: string; subtitle: string; data: TrendPoint[]; kind?: 'line' | 'bar'; tone: string; unit: string;
  baseline?: Measurement | null; actions?: React.ReactNode;
  ranges?: ReadonlyMap<string, { low: number; high: number }>;
  comparison?: { label: string; points: TrendPoint[] };
  primaryLabel?: string;
  period?: '天' | '周';
  stats?: { name: string; value: string }[];
};

function TrendChart({ title, subtitle, data, kind = 'bar', tone, unit, baseline, actions, ranges,
  comparison, primaryLabel, period = '天', stats, embedded = false }: ChartProps) {
  const titleId = useId();
  const [active, setActive] = useState<number | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const values = [...data, ...(comparison?.points ?? [])].flatMap(point => point.value == null ? [] : [point.value]);
  const bounds = data.flatMap(point => {
    const range = ranges?.get(point.date);
    return range ? [range.low, range.high] : [];
  });
  const domainValues = baseline ? [...values, ...bounds, baseline.value] : [...values, ...bounds];
  const minimum = Math.min(...domainValues);
  const maximum = Math.max(...domainValues);
  const padding = Math.max(1, (maximum - minimum) * 0.12);
  const min = period === '周' ? 0 : kind === 'line' ? Math.floor(minimum - padding) : 0;
  const max = kind === 'line' ? Math.max(min + 1, Math.ceil(maximum + padding)) : Math.max(1, Math.ceil(maximum * 1.1));
  const y = (value: number) => (1 - (value - min) / (max - min)) * 100;
  const x = (index: number) => (index + 0.5) * 100 / data.length;
  const selectedIndex = active ?? data.findIndex(point => point.date === picked);
  const cursor = selectedIndex >= 0 ? selectedIndex : data.reduce((last, point, index) =>
    !point.forecast && (point.value != null || comparison?.points[index]?.value != null) ? index : last, -1);
  const highlighted = data[cursor];
  const compared = comparison?.points[cursor];
  const hasForecast = [...data, ...(comparison?.points ?? [])].some(point => point.forecast && point.value != null);
  const recordedCount = data.filter((point, index) => !point.forecast &&
    (point.value != null || comparison?.points[index]?.value != null)).length;
  const describe = (point?: TrendPoint | null) => point?.value == null ? '暂无记录' :
    measured(point.value, unit, 2) + ' · ' + (point.detail ?? (point.forecast ? 'Suunto 预测' : sourceLabel(point.source)));
  const pointText = (point?: TrendPoint | null, other?: TrendPoint | null) => point == null ? '' : point.date + ' · '
    + (comparison ? (primaryLabel ?? title) + ' ' + describe(point) + ' / ' + comparison.label + ' ' + describe(other)
      : describe(point));
  const underlay: { x: number; y: number }[][] = [];
  if (kind === 'line' && !comparison && (tone === 'recovery' || tone === 'heart')) {
    let group: { x: number; y: number }[] = [];
    data.forEach((point, index) => {
      if (point.forecast || point.value == null) {
        if (group.length) underlay.push(group);
        group = [];
      } else {
        group.push({ x: x(index), y: y(point.value) });
      }
    });
    if (group.length) underlay.push(group);
  }
  const outsideRange = (point: TrendPoint) => {
    const range = ranges?.get(point.date);
    return range && point.value !== null && (point.value < range.low || point.value > range.high);
  };
  return <section className={(embedded ? 'health-inline-trend health-tone-' : 'health-panel health-section health-tone-') + tone} aria-labelledby={titleId}>
    <div className="health-section-heading">
      <div><h2 id={titleId}>{title}</h2><p>{subtitle}</p></div>{actions}
    </div>
    {stats && stats.length > 0 && <dl className="health-facts">
      {stats.map(stat => <Snapshot key={stat.name} {...stat} />)}
    </dl>}
    {values.length === 0 ? <p className="health-empty health-chart-empty">{HEALTH_EMPTY_TEXT.noRecordInPeriod}</p> : <>
      {(comparison || hasForecast) && <div className="health-chart-legend">
        {comparison && <><span>{primaryLabel}</span><span className="health-compare-key">{comparison.label}</span></>}
        {hasForecast && <span className="health-forecast-key">Suunto 预测</span>}
      </div>}
      {highlighted && <div className="health-chart-readout">
        <time dateTime={highlighted.date}>{highlighted.date}{period === '周' ? ' 起的一周' : ''}</time>
        <strong>{comparison ? (primaryLabel ?? title) + ' ' : ''}{measured(highlighted.value, unit, 2)}</strong>
        {comparison && <strong className="health-readout-comparison">{comparison.label} {measured(compared?.value, unit, 2)}</strong>}
        {highlighted.forecast && <span>Suunto 预测</span>}
      </div>}
      <div className={'health-chart' + (kind === 'line' ? ' health-line-chart' : '')}>
        <div className="health-axis" aria-hidden="true">
          {[max, (max + min) / 2, min].map((value, index) => <span key={index}>{num(value, 1)}{index === 0 && unit ? ' ' + unit : ''}</span>)}
        </div>
        <div className="health-plot">
          <div className="health-chart-grid" aria-hidden="true" />
          {kind === 'line' && highlighted && <div className="health-chart-cursor" aria-hidden="true" style={{ left: x(cursor) + '%' }} />}
          {kind === 'line' && <AnimatedPlot key={unit + ':' + data[0]?.date + ':' + data[data.length - 1]?.date}>
            {underlay.map(points => <path key={points[0].x} d={seriesArea(points)} className="health-line-area" />)}
            {data.map((point, index) => {
              const range = ranges?.get(point.date);
              return range ? <rect key={point.date} x={100 * index / data.length} y={y(range.high)}
                width={100 / data.length} height={y(range.low) - y(range.high)} className="health-hrv-band" /> : null;
            })}
            {baseline && <line x1="0" x2="100" y1={y(baseline.value)} y2={y(baseline.value)} vectorEffect="non-scaling-stroke" className="health-baseline" />}
            {[data, ...(comparison ? [comparison.points] : [])].map((points, series) =>
              <g key={series} className={series === 1 ? 'health-compare-line' : undefined}>
                {points.map((point, index) => {
                  const previous = points[index - 1]?.value;
                  if (point.value == null) return null;
                  if (period === '周' && previous != null) {
                    const middle = (x(index - 1) + x(index)) / 2;
                    const path = `M ${x(index - 1)} ${y(previous)} C ${middle} ${y(previous)}, ${middle} ${y(point.value)}, ${x(index)} ${y(point.value)}`;
                    return <path key={point.date} d={path} fill="none" vectorEffect="non-scaling-stroke" />;
                  }
                  return previous == null ? null : <line key={point.date}
                    x1={x(index - 1)} y1={y(previous)} x2={x(index)} y2={y(point.value)}
                    className={point.forecast ? 'health-forecast-line' : outsideRange(point) ? 'health-range-outside' : undefined}
                    vectorEffect="non-scaling-stroke" />;
                })}
              </g>)}
          </AnimatedPlot>}
          <div className="health-plot-columns" style={{ gridTemplateColumns: 'repeat(' + data.length + ', minmax(0, 1fr))' }}>
            {data.map((point, index) => <button type="button" key={point.date}
              title={pointText(point, comparison?.points[index])} aria-label={pointText(point, comparison?.points[index])}
              aria-pressed={picked === point.date}
              onMouseEnter={() => setActive(index)} onMouseLeave={() => setActive(null)}
              onFocus={() => setActive(index)} onBlur={() => setActive(null)} onClick={() => setPicked(point.date)}
              className="health-plot-column" data-selected={index === cursor || undefined}>
              {point.value != null && <span className={kind === 'line' ? 'health-plot-point' : 'health-plot-bar'}
                data-forecast={point.forecast || undefined} data-outside={outsideRange(point) || undefined}
                style={kind === 'line' ? { top: y(point.value) + '%' } : { height: (point.value === 0 ? 1 : 100 - y(point.value)) + '%' }} />}
              {comparison?.points[index]?.value != null && <span className="health-plot-point health-compare-point"
                data-forecast={comparison.points[index].forecast || undefined}
                style={{ top: y(comparison.points[index].value!) + '%' }} />}
            </button>)}
          </div>
        </div>
        <div />
        <div className="health-chart-dates" aria-hidden="true">
          {data.map((point, index) => {
            const final = index === data.length - 1;
            const interval = data.length > 10 ? 7 : period === '周' ? 1 : 2;
            if (index !== 0 && !final && (index % interval !== 0 || data.length - 1 - index < interval / 2)) return null;
            return <span key={point.date} data-edge={index === 0 ? 'first' : final ? 'last' : undefined}
              style={{ left: x(index) + '%' }}>{dayLabel(point.date)}</span>;
          })}
        </div>
      </div>
      <div className="health-chart-caption">{(active !== null || picked) && highlighted
        ? pointText(highlighted, compared)
        : baseline ? '虚线为个人基线 ' + measured(baseline.value, unit, 1) : recordedCount + ' ' + period + '有记录' + (bounds.length ? ' · 绿色为当日设备参照区间' : '')}</div>
    </>}
  </section>;
}

function Range({ days, setDays }: { days: 7 | 30; setDays: (value: 7 | 30) => void }) {
  return <div className="health-segment" role="group" aria-label="趋势日期范围">
    {([7, 30] as const).map(value => <button key={value} type="button" aria-pressed={value === days}
      onClick={() => setDays(value)}>{value} 天</button>)}
  </div>;
}

/* ================= V2 总览：单夜报告 + 共轴双指标趋势 ================= */

function LastNightReport({ data, goals, onOpen }: {
  data: HealthDashboardData; goals: HealthGoals; onOpen: (view: HealthView) => void;
}) {
  const night = data.latestNight;
  const sameHrv = data.latestNightHrv;
  const stages = sleepStageValues(night);
  const stageTotal = stages.reduce((sum, stage) => sum + (stage.minutes ?? 0), 0);
  if (!night) {
    return <section className="health-report health-panel health-tone-sleep" aria-label="最近一夜">
      <header className="health-report-head">
        <p className="health-report-kicker">最近一夜</p>
        <h2>暂无主睡眠记录</h2>
        <p className="health-muted">完成一次 Suunto 同步，或手动补录一条睡眠记录后显示。</p>
      </header>
      <div className="health-report-links">
        <button type="button" className="health-text-link" onClick={() => onOpen('sleep')}>进入睡眠详情<ChevronRight size={15} aria-hidden="true" /></button>
      </div>
    </section>;
  }
  return <section className="health-report health-panel health-tone-sleep" aria-label="最近一夜">
    <header className="health-report-head">
      <p className="health-report-kicker">最近一夜 · <time dateTime={night.date}>{night.date}</time> · {sourceLabel(night.source)}</p>
      <div className="health-report-main">
        <div className="health-report-primary">
          <strong>{night.durationMinutes == null ? '时长未提供' : formatSleepMinutes(night.durationMinutes)}</strong>
          <span>睡眠时长</span>
          {timeRange(night) && <p>{timeRange(night)}</p>}
        </div>
        <div className="health-report-aside">
          {sameHrv
            ? <div><strong>{measured(sameHrv.value, 'ms', 1)}</strong><span>同夜 HRV</span></div>
            : <p className="health-muted">本夜未记录 HRV</p>}
          {night.sleepScore != null && (
            <div className="health-score-block">
              <ScoreRing score={night.sleepScore} />
              <span>睡眠评分</span>
            </div>
          )}
        </div>
      </div>
    </header>
    {goals.sleepTargetMinutes != null && goals.sleepTargetMinutes > 0 && night.durationMinutes != null &&
      <Progress label="睡眠目标" value={night.durationMinutes} goal={goals.sleepTargetMinutes} unit="分钟" />}
    {stageTotal > 0 && <>
      <div className="health-stage-strip" aria-label="睡眠阶段占比">
        {stages.map(stage => stage.minutes
          ? <span key={stage.label} style={{ flex: stage.minutes, background: stage.color }}
            title={stage.label + ' ' + formatSleepMinutes(stage.minutes)} />
          : null)}
      </div>
      <p className="health-chart-caption">
        {stages.filter(stage => stage.minutes != null).map(stage => stage.label + ' ' + formatSleepMinutes(stage.minutes!)).join(' · ')}
        {night.durationMinutes != null && Math.abs(stageTotal - night.durationMinutes) >= 1 && Math.abs(stageTotal - night.durationMinutes) <= 3 &&
          '（阶段合计 ' + formatSleepMinutes(stageTotal) + '，与总时长相差 ' + Math.abs(stageTotal - night.durationMinutes) + ' 分钟，来源端独立舍入）'}
      </p>
    </>}
  </section>;
}

type SharedTrendRowProps = {
  label: string; unit: string; tone: string; points: TrendPoint[]; decimals?: number;
  selected: string; onSelect: (date: string) => void;
};

function SharedTrendRow({ label, unit, tone, points, decimals = 1, selected, onSelect }: SharedTrendRowProps) {
  const values = points.flatMap(point => point.value == null ? [] : [point.value]);
  const last = [...points].reverse().find(point => point.value != null);
  const minimum = values.length ? Math.min(...values) : 0;
  const maximum = values.length ? Math.max(...values) : 0;
  const padding = Math.max(0.5, (maximum - minimum) * 0.18);
  const low = minimum - padding;
  const high = maximum + padding;
  const span = Math.max(0.001, high - low);
  const y = (value: number) => (1 - (value - low) / span) * 100;
  const x = (index: number) => (index + 0.5) * 100 / Math.max(1, points.length);
  const selectedIndex = points.findIndex(point => point.date === selected);
  const segments: string[] = [];
  let current: string[] = [];
  points.forEach((point, index) => {
    if (point.value == null) {
      if (current.length > 1) segments.push(current.join(' '));
      else if (current.length === 1) segments.push(current[0] + ' ' + current[0]);
      current = [];
      return;
    }
    current.push(x(index).toFixed(2) + ',' + y(point.value).toFixed(2));
  });
  if (current.length > 1) segments.push(current.join(' '));
  else if (current.length === 1) segments.push(current[0] + ' ' + current[0]);
  return <div className={'health-trend-row health-tone-' + tone}>
    <div className="health-trend-label">
      <span>{label} · 最新</span>
      <strong>{last ? measured(last.value, unit, decimals) : '—'}</strong>
      <small>{values.length} / {points.length} 天 · {num(minimum, decimals)}–{num(maximum, decimals)} {unit}</small>
    </div>
    <div className="health-trend-plot">
      {values.length === 0
        ? <p className="health-empty health-trend-empty">本窗口没有记录</p>
        : <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" className="health-trend-svg">
          {segments.map(segment => <polyline key={segment} points={segment} vectorEffect="non-scaling-stroke" />)}
          {(() => {
            const lastIndex = points.reduce((found, point, index) => point.value == null ? found : index, -1);
            if (lastIndex < 0) return null;
            return <circle className="health-trend-dot" cx={x(lastIndex)} cy={y(points[lastIndex].value!)} r="1.5" />;
          })()}
          {selectedIndex >= 0 && <line className="health-trend-cursor" x1={x(selectedIndex)} x2={x(selectedIndex)} y1="0" y2="100" vectorEffect="non-scaling-stroke" />}
        </svg>}
      <div className="health-trend-columns" style={{ gridTemplateColumns: 'repeat(' + points.length + ', minmax(0, 1fr))' }}>
        {points.map(point => <button type="button" key={point.date}
          aria-pressed={selected === point.date}
          aria-label={point.date + ' ' + label + ' ' + (point.value == null ? '暂无记录' : measured(point.value, unit, decimals))}
          onMouseEnter={() => onSelect(point.date)} onFocus={() => onSelect(point.date)} onClick={() => onSelect(point.date)} />)}
      </div>
    </div>
  </div>;
}

function SharedDateTrend({ data, days, setDays }: { data: HealthDashboardData; days: 7 | 30; setDays: (days: 7 | 30) => void }) {
  const sleepPoints = data.sleepSeries(days).map(point => ({ ...point, value: point.value == null ? null : point.value / 60 }));
  const hrvPoints = data.hrvSeries(days);
  const latestSleep = [...sleepPoints].reverse().find(point => point.value != null);
  const latestHrv = [...hrvPoints].reverse().find(point => point.value != null);
  const [picked, setPicked] = useState<string | null>(null);
  const selected = picked ?? latestSleep?.date ?? latestHrv?.date ?? data.today;
  const sleepAt = sleepPoints.find(point => point.date === selected);
  const hrvAt = hrvPoints.find(point => point.date === selected);
  return <section className="health-panel health-section health-shared-trend" aria-label={'最近 ' + days + ' 天睡眠与 HRV 变化'}>
    <div className="health-section-heading">
      <div><h2>最近 {days} 天变化</h2><p>睡眠与 HRV 共用日期轴，各自独立纵轴与单位</p></div>
      <Range days={days} setDays={setDays} />
    </div>
    <div className="health-trend-readout" role="status">
      <span className="health-trend-selected">选中 {selected}</span>
      <span>睡眠 <strong>{sleepAt?.value == null ? '暂无记录' : formatSleepMinutes(Math.round(sleepAt.value * 60))}</strong></span>
      <span>HRV <strong>{hrvAt?.value == null ? '暂无记录' : measured(hrvAt.value, 'ms', 1)}</strong></span>
    </div>
    <div className="health-trend-rows">
      <SharedTrendRow label="睡眠时长" unit="小时" tone="sleep" points={sleepPoints} selected={selected} onSelect={setPicked} />
      <SharedTrendRow label="HRV" unit="ms" tone="recovery" points={hrvPoints} selected={selected} onSelect={setPicked} />
    </div>
    <div className="health-trend-dates-wrap" aria-hidden="true">
      <span />
      <div className="health-trend-dates">
        {sleepPoints.map((point, index) => {
          const last = index === sleepPoints.length - 1;
          const interval = days > 10 ? 7 : 1;
          if (index !== 0 && !last && index % interval !== 0) return null;
          return <span key={point.date} style={{ left: ((index + .5) * 100 / sleepPoints.length) + '%' }}>{dayLabel(point.date)}</span>;
        })}
      </div>
    </div>
    <p className="health-chart-caption">{days} 天窗口固定 {days} 个日历日；无记录的日子留空，不连线、不补值。</p>
  </section>;
}

function RecentActivityBrief({ data, onOpen, onViewTrack }: {
  data: HealthDashboardData; onOpen: (view: HealthView) => void; onViewTrack: (workout: WorkoutRecord) => void;
}) {
  const today = data.getDay(data.today);
  const hasToday = Boolean(today.steps || today.energy);
  let lastActivityDate: string | null = null;
  for (let offset = 1; offset <= 30 && !lastActivityDate; offset += 1) {
    const date = addDaysIso(data.today, -offset);
    const day = data.getDay(date);
    if (day.steps || day.energy) lastActivityDate = date;
  }
  const latest = data.latestWorkout;
  const LatestIcon = latest ? (sportIconMap[latest.sportType] ?? Activity) : Activity;
  return <section className="health-panel health-section" aria-label="今日活动与最近运动">
    <div className="health-section-heading">
      <div><h2>今日活动</h2><p><time dateTime={data.today}>{data.today}</time> · 按天查看，不用历史值补今天</p></div>
      <Footprints size={19} aria-hidden="true" />
    </div>
    {hasToday ? <dl className="health-facts">
      {today.steps && <Snapshot name="步数" value={measured(today.steps.value, '步') + ' · ' + sourceLabel(today.steps.source)} />}
      {today.energy && <Snapshot name="活动消耗" value={measured(today.energy.value, 'kcal') + ' · ' + sourceLabel(today.energy.source)} />}
    </dl> : <p className="health-empty">今日尚未同步活动数据{lastActivityDate ? ' · 最近有记录 ' + lastActivityDate : ''}。</p>}
    <div className="health-recent-workout">
      {latest ? <>
        <span className="health-workout-icon" style={{ background: sportIconColors[latest.sportType] ?? '#5b6b7d' }} aria-hidden="true">
          <LatestIcon size={18} />
        </span>
        <div className="health-workout-main">
          <strong>{getWorkoutDisplayTitle(latest)}</strong>
          <span>{[latest.localDate, duration(latest.durationSec) ?? '时长未提供',
            latest.distanceMeters != null ? formatDistanceKm(latest.distanceMeters) : null].filter(Boolean).join(' · ')}</span>
        </div>
        {latest.gpsTrack && <button type="button" className="health-button" onClick={() => onViewTrack(latest)}>轨迹</button>}
      </> : <p className="health-empty">暂无运动记录。</p>}
    </div>
    {!data.weekWorkouts.length && latest &&
      <p className="health-chart-caption">本周尚无已同步运动记录；上方为最近一条历史记录（{latest.localDate}）。</p>}
    <button type="button" className="health-text-link" onClick={() => onOpen('activity')}>活动与运动记录<ChevronRight size={15} aria-hidden="true" /></button>
  </section>;
}

const sportIconMap = {
  running: Footprints, trail_running: Mountain, treadmill: Footprints, cycling: Bike,
  swimming: Waves, walking: Footprints, hiking: Route, mountaineering: Mountain, strength: Dumbbell, other: Activity,
} as const;
const sportIconColors: Record<string, string> = {
  running: '#3e9b6f', trail_running: '#c07830', treadmill: '#4f8fbd', cycling: '#3e7bbf',
  swimming: '#3aa6b0', walking: '#8fae5c', hiking: '#0d9488', mountaineering: '#5856d6', strength: '#8f6bc4', other: '#5b6b7d',
};

/* ================= V2 活动：日粒度状态提示（今日未同步 ≠ 0） ================= */

function ActivityTodayStatus({ data }: { data: HealthDashboardData }) {
  const today = data.getDay(data.today);
  if (today.steps || today.energy) return null;
  let lastDate: string | null = null;
  for (let offset = 1; offset <= 30 && !lastDate; offset += 1) {
    const date = addDaysIso(data.today, -offset);
    const day = data.getDay(date);
    if (day.steps || day.energy) lastDate = date;
  }
  return <p className="health-inline-note" role="status">
    今日暂无步数和活动消耗记录{lastDate ? '，最近记录于 ' + lastDate : ''}。
  </p>;
}

/* ================= 活动摘要与日历 ================= */

function ActivityCalendar({
  data,
  goals,
  onViewTrack,
  onOpenWorkoutDetail,
}: {
  data: HealthDashboardData;
  goals?: HealthGoals;
  onViewTrack: (workout: WorkoutRecord) => void;
  onOpenWorkoutDetail?: (workout: WorkoutRecord) => void;
}) {
  const currentMonth = data.today.slice(0, 7);
  const [month, setMonth] = useState(currentMonth);
  const [selected, setSelected] = useState(data.today);
  const changeMonth = (step: number) => {
    const date = new Date(month + '-01T12:00:00Z');
    date.setUTCMonth(date.getUTCMonth() + step);
    const next = date.toISOString().slice(0, 7);
    setMonth(next);
    setSelected(next === currentMonth ? data.today : next + '-01');
  };
  const day = data.getDay(selected);

  return <div className="health-grid health-grid-calendar">
    <section className="health-panel health-section health-calendar">
      <div className="health-section-heading">
        <div><h2>活动日历</h2><p><time dateTime={month}>{month.slice(0, 4)} 年 {Number(month.slice(5))} 月</time></p></div>
        <div className="health-segment">
          <button type="button" aria-label="上个月" onClick={() => changeMonth(-1)}><ChevronLeft size={17} /></button>
          <button type="button" aria-label="下个月" disabled={month === currentMonth} onClick={() => changeMonth(1)}><ChevronRight size={17} /></button>
        </div>
      </div>
      <div className="health-calendar-grid">
        {['一', '二', '三', '四', '五', '六', '日'].map(dayName => <span className="health-weekday" key={dayName}>{dayName}</span>)}
        {calendarMonthDays(month).map(({ date, inMonth }) => {
          if (!inMonth || date > data.today) {
            return <button type="button" key={date} disabled className="health-calendar-cell-disabled" aria-hidden="true">{Number(date.slice(-2))}</button>;
          }
          const dayData = data.getDay(date);
          const marked = data.activeDates.has(date);
          const sports = dayData.workouts.map(w => w.sportType);
          const hasRun = sports.some(s => s === 'running' || s === 'trail_running' || s === 'treadmill');
          const hasBike = sports.some(s => s === 'cycling');
          const hasWalk = sports.some(s => s === 'walking');
          const hasStrength = sports.some(s => s === 'strength');
          const hasOther = sports.some(s => !['running', 'trail_running', 'treadmill', 'cycling', 'walking', 'strength'].includes(s));
          const hasActivityOnly = !dayData.workouts.length && Boolean(dayData.steps || dayData.energy || dayData.sleep);

          // 活跃度等级 0 ~ 4：综合运动时长与步数
          let level = 0;
          const totalWorkoutSec = dayData.workouts.reduce((acc, w) => acc + (w.durationSec || 0), 0);
          const steps = dayData.steps?.value || 0;
          if (totalWorkoutSec >= 5400 || steps >= 15000) level = 4;
          else if (totalWorkoutSec >= 3600 || steps >= 10000) level = 3;
          else if (totalWorkoutSec >= 1800 || steps >= 6000) level = 2;
          else if (totalWorkoutSec > 0 || steps > 0 || dayData.sleep) level = 1;

          return (
            <button
              type="button"
              key={date}
              data-level={level}
              className={`health-calendar-cell ${marked ? 'health-calendar-marked' : ''}`}
              aria-label={`${date}${marked ? ` ${level}级活跃` : ' 无记录'}`}
              aria-pressed={date === selected}
              aria-current={date === data.today ? 'date' : undefined}
              onClick={() => setSelected(date)}
            >
              <span className="health-calendar-cell-date">{Number(date.slice(-2))}</span>
              <span className="health-calendar-cell-dots" aria-hidden="true">
                {hasRun && <span className="health-cal-dot dot-running" title="跑步" />}
                {hasBike && <span className="health-cal-dot dot-cycling" title="骑行" />}
                {hasWalk && <span className="health-cal-dot dot-walking" title="步行" />}
                {hasStrength && <span className="health-cal-dot dot-strength" title="力量" />}
                {hasOther && <span className="health-cal-dot dot-other" title="其他运动" />}
                {hasActivityOnly && <span className="health-cal-dot dot-activity" title="日常活动/睡眠" />}
              </span>
            </button>
          );
        })}
      </div>
      <div className="health-calendar-legend-bar" aria-label="图例">
        <span className="health-cal-legend-item"><span className="health-cal-dot dot-running" /> 跑步</span>
        <span className="health-cal-legend-item"><span className="health-cal-dot dot-cycling" /> 骑行</span>
        <span className="health-cal-legend-item"><span className="health-cal-dot dot-walking" /> 步行</span>
        <span className="health-cal-legend-item"><span className="health-cal-dot dot-strength" /> 力量</span>
        <span className="health-cal-legend-item"><span className="health-cal-dot dot-activity" /> 日常/睡眠</span>
        <span className="health-cal-legend-level">深浅：活跃度</span>
      </div>
    </section>

    <section className="health-panel health-section">
      <div className="health-section-heading"><div><h2>当日详情</h2><p>{selected}</p></div></div>
      {!day.steps && !day.energy && !day.sleep && day.workouts.length === 0 && day.activities.length === 0
        ? <p className="health-empty">这天没有健康或运动记录</p> : <>
          {day.steps && goals?.dailyStepsGoal ? (
            <div className="health-goal-metric-card">
              <div className="health-goal-metric-header">
                <span>步数目标达成</span>
                <strong>{num(day.steps.value)} / {num(goals.dailyStepsGoal)} 步 ({Math.round(day.steps.value / goals.dailyStepsGoal * 100)}%)</strong>
              </div>
              <progress value={Math.min(day.steps.value, goals.dailyStepsGoal)} max={goals.dailyStepsGoal} aria-label="当日步数目标进度" />
            </div>
          ) : null}

          <dl className="health-facts">
            {day.steps && <Snapshot name="步数" value={measured(day.steps.value, '步') + ' · ' + sourceLabel(day.steps.source)} />}
            {day.energy && <Snapshot name="活动消耗" value={measured(day.energy.value, 'kcal') + ' · ' + sourceLabel(day.energy.source)} />}
            {day.sleep?.durationMinutes != null && <Snapshot name="睡眠" value={formatSleepMinutes(day.sleep.durationMinutes)} />}
            <Snapshot name="运动记录" value={day.workouts.length ? day.workouts.length + ' 次' : '暂无运动'} />
          </dl>

          {day.workouts.length > 0 && (
            <div className="health-day-workout-list">
              <h3 className="health-subheading">当天运动</h3>
              <ul className="health-day-workouts">
                {day.workouts.map(workout => {
                  const analysis = getWorkoutDurationAnalysis(workout);
                  const SportIcon = sportIconMap[workout.sportType] ?? Activity;
                  const iconBg = sportIconColors[workout.sportType] ?? '#5b6b7d';
                  return (
                    <li
                      key={workout.id}
                      className="cursor-pointer hover:border-primary/50 transition-colors"
                      onClick={() => onOpenWorkoutDetail ? onOpenWorkoutDetail(workout) : onViewTrack(workout)}
                      role="button"
                      tabIndex={0}
                    >
                      <span className="health-workout-icon" style={{ background: iconBg }} aria-hidden="true">
                        <SportIcon size={16} />
                      </span>
                      <div className="health-workout-main">
                        <strong>{getWorkoutDisplayTitle(workout)}</strong>
                        <span>
                          {analysis.movingDurationSec ? formatDurationSeconds(analysis.movingDurationSec) : (duration(workout.durationSec) ?? '时长未提供')}
                          {workout.distanceMeters != null ? ' · ' + formatDistanceKm(workout.distanceMeters) : ''}
                          {analysis.speedKmPerHour != null ? ` · ${num(analysis.speedKmPerHour, 1)} km/h` : ''}
                          {' · ' + sourceLabel(workout.source)}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {analysis.hasLongPause && (
                          <span className="health-badge-pause-hint text-[10px]" title="含长暂停">长暂停</span>
                        )}
                        <button
                          type="button"
                          className="health-button health-button-sm"
                          onClick={e => {
                            e.stopPropagation();
                            if (onOpenWorkoutDetail) onOpenWorkoutDetail(workout);
                            else onViewTrack(workout);
                          }}
                        >
                          详情
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </>}
    </section>
  </div>;
}

/* ================= Suunto 式睡眠阶段堆叠柱 ================= */

function SleepStageBars({ data, days }: { data: HealthDashboardData; days: 7 | 30 }) {
  const nights = Array.from({ length: days }, (_, index) => {
    const date = addDaysIso(data.today, -(days - 1 - index));
    const night = data.nightAt(date);
    const stages = sleepStageValues(night);
    const total = stages.reduce((sum, stage) => sum + (stage.minutes ?? 0), 0);
    return { date, night, stages, total };
  });
  const recordedTotals = nights.flatMap(entry => entry.total > 0 ? [entry.total] : []);
  if (recordedTotals.length === 0) return null;
  const maxTotal = Math.max(...recordedTotals);
  const maxHours = Math.ceil(maxTotal / 60);
  const latestRecorded = [...nights].reverse().find(entry => entry.total > 0)!;
  const interval = days > 10 ? 7 : 2;
  return <section className="health-panel health-section health-tone-sleep" aria-label="睡眠阶段结构">
    <div className="health-section-heading">
      <div><h2>睡眠阶段结构</h2><p>最近 {days} 天 · 每夜按深睡/快速眼动/浅睡/清醒堆叠 · 缺失夜不绘制</p></div>
      <Moon size={19} aria-hidden="true" />
    </div>
    <div className="health-chart">
      <div className="health-axis" aria-hidden="true">
        {[maxHours, Math.round(maxHours / 2), 0].map((hours, index) => <span key={index}>{hours} 时</span>)}
      </div>
      <div className="health-stage-columns">
        {nights.map(({ date, stages, total }) => total > 0
          ? <div key={date} className="health-stage-column" title={date + ' · ' + formatSleepMinutes(total)}>
              {[...stages].reverse().map(stage => stage.minutes
                ? <span key={stage.label} aria-hidden="true"
                    style={{ height: (stage.minutes / maxTotal * 100) + '%', background: stage.color }} />
                : null)}
            </div>
          : <div key={date} className="health-stage-column" aria-hidden="true" />)}
      </div>
      <div />
      <div className="health-chart-dates" aria-hidden="true">
        {nights.map(({ date }, index) => {
          const final = index === nights.length - 1;
          if (index !== 0 && !final && index % interval !== 0) return null;
          return <span key={date} data-edge={index === 0 ? 'first' : final ? 'last' : undefined}
            style={{ left: ((index + .5) * 100 / nights.length) + '%' }}>{dayLabel(date)}</span>;
        })}
      </div>
    </div>
    <div className="health-chart-legend">
      {latestRecorded.stages.map(stage => <span key={stage.label} className="health-stage-key">
        <i style={{ background: stage.color }} aria-hidden="true" />{stage.label}
      </span>)}
    </div>
    <p className="health-chart-caption">{recordedTotals.length} / {days} 晚有记录 · 各阶段仅统计已记录时长</p>
  </section>;
}

/* ================= 主视图路由（V2：总览 / 睡眠 / 恢复 / 活动 / 训练） ================= */


/* ================= 无数据引导态（文档 §6：空状态必须可操作，不造数据） ================= */

function HealthOnboarding({ onOpenDataStatus, onOpenRecordMenu }: {
  onOpenDataStatus?: () => void; onOpenRecordMenu?: () => void;
}) {
  const capabilities = [
    { icon: <Moon size={17} />, tone: 'sleep', title: '睡眠分析', desc: '同步后呈现每晚总时长、入睡/起床时间、深睡与快速眼动阶段结构、评分与 7/30 天趋势。' },
    { icon: <HeartPulse size={17} />, tone: 'recovery', title: '恢复追踪', desc: 'HRV、静息心率与设备个人基线对照——仅展示设备真实返回的数据，缺失不补零。' },
    { icon: <Footprints size={17} />, tone: 'activity', title: '活动与训练', desc: '步数、活动消耗、运动时长与每周训练负荷，运动记录支持 GPX/TCX 轨迹回看。' },
  ];
  return <>
    <section className="health-onboarding" aria-label="开始使用健康模块">
      <h2>开始构建你的健康档案</h2>
      <p>连接 Suunto 同步真实设备数据，或先手动记录一条睡眠、活动或运动。首次出现记录后，这里会自动生成核心指标、趋势分析与阶段结构。</p>
      <div className="health-onboarding-actions">
        {onOpenDataStatus && <button type="button" className="health-primary" onClick={onOpenDataStatus}>连接设备同步</button>}
        {onOpenRecordMenu && <button type="button" className="health-onboarding-secondary" onClick={onOpenRecordMenu}>手动记录一条数据</button>}
      </div>
    </section>
    <div className="health-metrics" role="list" aria-label="模块能力预览">
      {capabilities.map(item => <div key={item.title} role="listitem" className={'health-capability health-tone-' + item.tone}>
        <span className="health-metric-icon" aria-hidden="true">{item.icon}</span>
        <h3>{item.title}</h3>
        <p>{item.desc}</p>
      </div>)}
    </div>
  </>;
}

/* ================= 趋势卡片 ================= */

type DateTrendProps = { data: HealthDashboardData; days: 7 | 30; setDays: (days: 7 | 30) => void };

function SleepScoreTrend({ data, days }: Pick<DateTrendProps, 'data' | 'days'>) {
  const scores = data.sleepMetricSeries(days, 'sleepScore');
  return hasPoints(scores) ? <TrendChart title="睡眠评分趋势" subtitle={'最近 ' + days + ' 天 · 主睡眠记录'}
    tone="sleep" unit="分" kind="line" data={scores} /> : null;
}

function SleepTrend({ data, days }: DateTrendProps) {
  const points = data.sleepSeries(days);
  const durations = points.flatMap(point => point.value == null ? [] : [point.value]);
  const average = durations.length > 0 ? durations.reduce((sum, value) => sum + value, 0) / durations.length : null;
  return <TrendChart title="睡眠时长趋势" subtitle="主睡眠时长，按记录日期" tone="sleep" unit="小时"
    data={points.map(point => ({ ...point, value: point.value == null ? null : point.value / 60 }))}
    stats={[
      { name: days + ' 天平均时长', value: average == null ? HEALTH_EMPTY_TEXT.insufficientHistory : formatSleepMinutes(Math.round(average)) },
      { name: '有记录的夜晚', value: durations.length + ' / ' + days },
    ]} />;
}

function HrvTrend({ data, days }: DateTrendProps) {
  const points = data.hrvSeries(days);
  const readings = points.flatMap(point => point.value == null ? [] : [point.value]);
  const average = readings.length > 0 ? readings.reduce((sum, value) => sum + value, 0) / readings.length : null;
  const min = readings.length ? Math.min(...readings) : null;
  const max = readings.length ? Math.max(...readings) : null;
  return <TrendChart title="HRV 趋势" subtitle="按记录日期" tone="recovery" unit="ms" kind="line"
    data={points} baseline={data.baseline} ranges={data.hrvRanges}
    stats={[
      { name: days + ' 天平均 HRV', value: average == null ? HEALTH_EMPTY_TEXT.insufficientHistory : measured(average, 'ms', 1) },
      { name: '实测范围', value: min == null || max == null ? '—' : num(min, 1) + '–' + num(max, 1) + ' ms' },
    ]} />;
}

/* ================= 心率详情 ================= */

function HeartDetails({ data, days, setDays }: { data: HealthDashboardData; days: 7 | 30; setDays: (days: 7 | 30) => void }) {
  const [date, setDate] = useState(data.today);
  const readings = data.heartAt(date);
  const [active, setActive] = useState<number | null>(null);
  const samples = readings.samples;
  const selectedSample = samples[active ?? samples.length - 1];
  const min = Math.min(...samples.map(sample => sample.bpm));
  const max = Math.max(...samples.map(sample => sample.bpm));
  const average = readings.average?.value;
  const daytime = data.heartSeries(days);
  const nightAverage = data.sleepMetricSeries(days, 'avgHrBpm');
  const nightMinimum = data.sleepMetricSeries(days, 'minHrBpm');
  const summaryEntries = ([['全天最低', readings.min], ['全天平均', readings.average], ['全天最高', readings.max],
    ['最低白天心率', readings.daytimeMin], ['夜间最低心率', readings.nightMin], ['静息心率', readings.resting]] as const)
    .flatMap(([label, item]) => item ? [[label, item] as const] : []);
  const hasDayHistory = hasPoints(daytime);
  const hasNightHistory = hasPoints(nightAverage) || hasPoints(nightMinimum);
  const minAxis = Math.floor((Math.min(min, average ?? min) - 3) / 5) * 5;
  const maxAxis = Math.ceil((Math.max(max, average ?? max) + 3) / 5) * 5;
  const y = (bpm: number) => (maxAxis - bpm) / (maxAxis - minAxis) * 100;
  const x = (minute: number) => minute / 1440 * 100;
  const areas: { x: number; y: number }[][] = [];
  samples.forEach((sample, index) => {
    if (index === 0 || sample.minute - samples[index - 1].minute > 60) areas.push([]);
    areas[areas.length - 1].push({ x: x(sample.minute), y: y(sample.bpm) });
  });
  const history = data.hrvSeries(days).map(point => ({
    ...point, daytime: data.heartAt(point.date).daytimeMin, nighttime: data.heartAt(point.date).nightMin,
  })).filter(row => row.value !== null || row.daytime !== null || row.nighttime !== null).reverse();
  const cell = (item: Measurement | null) => item ? num(item.value, 1) + ' · ' + sourceLabel(item.source) : '—';
  return <>
    <section className="health-panel health-section health-tone-heart health-heart-overview" aria-label="心率概览">
      <div className="health-section-heading">
        <h2>心率概览</h2>
        <label className="health-date-picker">记录日期 <input aria-label="心率记录日期" type="date" value={date} max={data.today}
          onChange={event => { if (event.target.value) { setDate(event.target.value); setActive(null); } }} /></label>
      </div>
      {summaryEntries.length > 0 ? <dl className="health-facts">
        {summaryEntries.map(([label, item]) => <Snapshot key={label} name={label}
          value={measured(item.value, '次/分') + ' · ' + sourceLabel(item.source)} />)}
      </dl> : null}
      {samples.length === 0 ? <p className="health-chart-caption">所选日期暂无日内心率采样。</p> :
        <div className="health-day-chart">
            {selectedSample && <div className="health-chart-readout">
              <span>{selectedSample.timeLabel}</span><strong>{measured(selectedSample.bpm, '次/分')}</strong>
            </div>}
            <div className="health-chart health-line-chart">
            <div className="health-axis" aria-hidden="true">{[maxAxis, (minAxis + maxAxis) / 2, minAxis].map(value =>
              <span key={value}>{value}</span>)}</div>
            <div className="health-plot">
              <div className="health-chart-grid" aria-hidden="true" />
                {selectedSample && <div className="health-chart-cursor" aria-hidden="true"
                  style={{ left: x(selectedSample.minute) + '%' }} />}
              <AnimatedPlot key={date}>
                  {areas.map(points => <path key={points[0].x} d={seriesArea(points)} className="health-line-area" />)}
                  {average != null && <line x1="0" x2="100" y1={y(average)} y2={y(average)}
                    className="health-baseline" vectorEffect="non-scaling-stroke" />}
                {samples.slice(1).map((point, index) => {
                  const previous = samples[index];
                  return point.minute - previous.minute > 60 ? null : <line key={point.minute}
                    x1={x(previous.minute)} x2={x(point.minute)} y1={y(previous.bpm)} y2={y(point.bpm)} vectorEffect="non-scaling-stroke" />;
                })}
              </AnimatedPlot>
              {samples.map((point, index) => <button type="button" key={point.minute} className="health-heart-sample"
                  data-selected={selectedSample === point || undefined}
                style={{ left: x(point.minute) + '%', top: y(point.bpm) + '%' }}
                aria-label={point.timeLabel + ' ' + point.bpm + ' 次/分'}
                onFocus={() => setActive(index)} onBlur={() => setActive(null)}
                onMouseEnter={() => setActive(index)} onMouseLeave={() => setActive(null)} />)}
            </div>
            <div />
            <div className="health-hours" aria-hidden="true">{['00:00', '06:00', '12:00', '18:00', '24:00'].map(time => <span key={time}>{time}</span>)}</div>
          </div>
            <p className="health-chart-caption">{samples.length + ' 个采样点 · ' + sourceLabel(readings.sampleSource)}
              {average != null && ' · 虚线为全天平均心率'}</p>
        </div>}
    <div className="health-section-heading health-heart-period">
      <h3>近 {days} 天心率趋势</h3><Range days={days} setDays={setDays} />
    </div>
    {!hasDayHistory && !hasNightHistory && <p className="health-chart-caption">这段时间暂无心率趋势记录。</p>}
    {hasDayHistory && <TrendChart title="最低白天心率趋势" subtitle="设备记录的每日白天最低心率" data={daytime}
      tone="heart" unit="次/分" kind="line" embedded />}
    {hasNightHistory && <TrendChart title="夜间心率趋势" subtitle="主睡眠期间的实测心率" data={nightAverage}
      primaryLabel="平均心率" comparison={{ label: '最低心率', points: nightMinimum }}
      tone="heart" unit="次/分" kind="line" embedded />}
    </section>
    {history.length > 0 && <HealthDisclosure title="心率与 HRV 明细">
      <div className="health-data-table"><table>
        <thead><tr><th scope="col">日期</th><th scope="col">HRV（ms）</th><th scope="col">最低白天心率（次/分）</th>
          <th scope="col">夜间最低心率（次/分）</th></tr></thead>
        <tbody>{history.map(row => <tr key={row.date}>
          <th scope="row">{row.date}</th><td>{row.value == null ? '—' : num(row.value, 1) + ' · ' + sourceLabel(row.source)}</td>
          <td>{cell(row.daytime)}</td><td>{cell(row.nighttime)}</td>
        </tr>)}</tbody>
      </table></div>
    </HealthDisclosure>}
  </>;
}

/* ================= 训练进展 ================= */

const loadMetrics = [
  { key: 'ctl', label: '长期负荷（CTL）' }, { key: 'atl', label: '短期负荷（ATL）' }, { key: 'tsb', label: '负荷平衡（TSB）' },
] as const;

const weeklyMetrics = [
  { key: 'trainingLoad', label: '训练压力', unit: 'TSS', divisor: 1, icon: Zap },
  { key: 'distanceMeters', label: '距离', unit: 'km', divisor: 1000, icon: Route },
  { key: 'durationSec', label: '时长', unit: '小时', divisor: 3600, icon: Timer },
  { key: 'ascentMeters', label: '爬升', unit: '米', divisor: 1, icon: Mountain },
] as const;

function WeeklyTraining({ data }: { data: HealthDashboardData }) {
  const [selected, setSelected] = useState(0);
  const available = weeklyMetrics.filter(metric =>
    data.weeklyWorkoutSeries(metric.key).some(point => point.value != null));
  const options = available.length > 0 ? available : weeklyMetrics.slice(0, 1);
  const metric = options[Math.min(selected, options.length - 1)];
  const points = data.weeklyWorkoutSeries(metric.key).map(point => ({
    ...point, value: point.value == null ? null : point.value / metric.divisor,
  }));
  return <div className="health-weekly" data-metric={metric.key}>
    <TrendChart title="每周训练趋势" subtitle="近 6 周 · 按周一汇总运动记录" data={points}
      period="周" kind="line" tone="weekly" unit={metric.unit} actions={
        <div className="health-weekly-switch" role="group" aria-label="每周训练指标">
          {options.map(({ key, label, icon: Icon }, index) =>
            <button type="button" key={key} aria-pressed={index === Math.min(selected, options.length - 1)} onClick={() => setSelected(index)}>
              <Icon size={17} aria-hidden="true" />{label}
            </button>)}
        </div>
      } />
  </div>;
}

function TrainingProgress({ data }: { data: HealthDashboardData }) {
  const [days, setDays] = useState<7 | 30 | 42>(42);
  const load = loadMetrics.map(metric => ({ ...metric, points: data.loadSeries(days, metric.key) }));
  const anyLoad = load.some(metric => metric.points.some(point => point.value != null));
  const ctl = data.loadWithForecast(days, 'ctl');
  const atl = data.loadWithForecast(days, 'atl');
  const tsb = data.loadWithForecast(days, 'tsb');
  const hasForecast = [ctl, atl, tsb].some(points => points.some(point => point.forecast && point.value != null));
  const hasLoadTrend = [ctl, atl, tsb].some(hasPoints);
  const loadAvailable = hasLoadTrend || loadMetrics.some(metric => hasPoints(data.loadSeries(42, metric.key)));
  const vo2 = data.vo2Series(days);
  const hasFitness = Boolean(data.fitness.vo2Max || data.fitness.fitnessAge);
  const distance = data.weekWorkouts.flatMap(record => record.distanceMeters == null ? [] : [record.distanceMeters]);
  const times = data.weekWorkouts.flatMap(record => record.durationSec == null ? [] : [record.durationSec]);
  const typeCounts = new Map<string, number>();
  for (const record of data.weekWorkouts) {
    const label = SPORT_LABELS[record.sportType] ?? record.sportType;
    typeCounts.set(label, (typeCounts.get(label) ?? 0) + 1);
  }
  const loadEntries = loadMetrics.flatMap(metric => {
    const item = data.fitness[metric.key];
    return item ? [[metric.label, item] as const] : [];
  });
  return <>
    <div className="health-grid health-grid-split">
      {loadAvailable && <section className="health-panel health-section health-tone-training">
        <div className="health-section-heading"><div><h2>训练负荷</h2><p>最近一条可用记录</p></div>
          <div className="health-segment" role="group" aria-label="训练趋势日期范围">
            {([7, 30, 42] as const).map(value => <button type="button" key={value} aria-pressed={days === value}
              onClick={() => setDays(value)}>{value === 42 ? '6 周' : value + ' 天'}</button>)}
          </div>
        </div>
        {loadEntries.length > 0 ? <dl className="health-facts">
          {loadEntries.map(([label, item]) => <Snapshot key={label} name={label}
            value={measured(item.value, '', 1) + ' · ' + dayLabel(item.date) + ' · ' + sourceLabel(item.source)} />)}
        </dl> : <p className="health-empty">{HEALTH_EMPTY_TEXT.metricNotSupported}</p>}
        {!hasLoadTrend ? <p className="health-muted">所选范围没有训练负荷记录。</p>
          : !hasForecast && <p className="health-muted">所选范围暂无 Suunto 预测数据。</p>}
      </section>}
      <section className="health-panel health-section">
        <div className="health-section-heading"><div><h2>本周运动</h2><p>{data.weekStart} 至 {data.today}</p></div></div>
        <dl className="health-facts">
          <Snapshot name="已记录运动" value={data.weekWorkouts.length + ' 次'} />
          {times.length > 0 && <Snapshot name="已记录时长" value={formatDurationSeconds(times.reduce((a, b) => a + b, 0))} />}
          {distance.length > 0 && <Snapshot name="已记录距离" value={formatDistanceKm(distance.reduce((a, b) => a + b, 0))} />}
          {data.weeklyAscent != null && <Snapshot name="已记录爬升" value={measured(data.weeklyAscent, '米')} />}
        </dl>
        {typeCounts.size > 0 && <dl className="health-facts">{[...typeCounts].map(([label, count]) =>
          <Snapshot key={label} name={label} value={count + ' 次'} />)}</dl>}
      </section>
    </div>
    {hasLoadTrend && <div className="health-grid health-grid-split">
      {(hasPoints(ctl) || hasPoints(atl)) && <TrendChart title="长期与短期训练负荷" subtitle="按日期对比 CTL 与 ATL" data={ctl}
        primaryLabel="CTL" comparison={{ label: 'ATL', points: atl }}
        tone="training" unit="" kind="line" />}
      {hasPoints(tsb) && <TrendChart title="负荷平衡（TSB）" subtitle="按日期显示设备记录" data={tsb} tone="training" unit="" kind="line" />}
    </div>}
    {hasFitness && <div className="health-grid health-grid-split">
      <section className="health-panel health-section health-tone-recovery">
        <div className="health-section-heading"><div><h2>最大摄氧量与身体年龄</h2><p>设备返回的最近数据</p></div></div>
        <dl className="health-facts">
          {data.fitness.vo2Max && <Snapshot name="最大摄氧量" value={measured(data.fitness.vo2Max.value, 'mL/kg/min', 1)
            + ' · ' + dayLabel(data.fitness.vo2Max.date)} />}
          {data.fitness.fitnessAge && <Snapshot name="身体年龄" value={measured(data.fitness.fitnessAge.value, '岁', 1)
            + ' · ' + dayLabel(data.fitness.fitnessAge.date)} />}
        </dl>
      </section>
      {hasPoints(vo2) && <TrendChart title="最大摄氧量趋势" subtitle="按训练或恢复记录日期显示" data={vo2}
        tone="recovery" unit="mL/kg/min" kind="line" />}
    </div>}
    {(!loadAvailable || !hasFitness) && <p className="health-data-note">当前同步缺少
      {!loadAvailable ? ' CTL、ATL、TSB 和训练预测' : ''}{!loadAvailable && !hasFitness ? '、' : ''}
      {!hasFitness ? '最大摄氧量和身体年龄' : ''}。</p>}
    {anyLoad && <HealthDisclosure title="训练负荷明细">
      <div className="health-data-table"><table>
        <thead><tr><th scope="col">日期</th>{load.map(metric => <th key={metric.key} scope="col">{metric.key.toUpperCase()}</th>)}</tr></thead>
        <tbody>{load[0].points.map((point, index) => ({ point, values: load.map(metric => metric.points[index]) }))
          .filter(row => row.values.some(value => value.value != null)).reverse().map(row =>
            <tr key={row.point.date}><th scope="row">{row.point.date}</th>{row.values.map((value, index) =>
              <td key={load[index].key}>{value.value == null ? '—' : measured(value.value, '', 1) + ' · ' + sourceLabel(value.source)}</td>)}</tr>)}</tbody>
      </table></div>
    </HealthDisclosure>}
  </>;
}


/* ================= 训练首屏本周成果与合并周记录 ================= */

function WeekTrainingHero({
  data,
  goals,
  onEditGoals,
  onQuickRecordWeight,
  onQuickRecordHabit,
}: {
  data: HealthDashboardData;
  goals: HealthGoals;
  onEditGoals?: () => void;
  onQuickRecordWeight?: () => void;
  onQuickRecordHabit?: () => void;
}) {
  const weekWorkouts = data.weekWorkouts;
  const count = weekWorkouts.length;
  // 计算实际运动用时累加，避免长暂停异常拉高周统计
  const totalMovingSec = weekWorkouts.reduce((sum, w) => {
    const analysis = getWorkoutDurationAnalysis(w);
    return sum + (analysis.movingDurationSec ?? w.durationSec ?? 0);
  }, 0);
  const totalDistanceM = weekWorkouts.reduce((sum, w) => sum + (w.distanceMeters ?? 0), 0);
  const totalHours = totalMovingSec / 3600;

  // 目标完成度
  const targetHours = goals.weeklyWorkoutMinutesGoal ? goals.weeklyWorkoutMinutesGoal / 60 : 3.5;
  const progressRatio = Math.min(1, totalHours / targetHours);
  const percent = Math.round(progressRatio * 100);

  return (
    <section className="health-panel health-section health-hero-card" aria-label="本周训练成果">
      <div className="health-hero-top">
        <div className="health-hero-title-group">
          <h2>本周运动成果</h2>
          <p>{data.weekStart} 至 {data.today} · 基于实际运动耗时统计</p>
        </div>
        <div className="health-hero-actions">
          {onEditGoals && (
            <button type="button" className="health-button health-button-sm" onClick={onEditGoals}>
              修改本周目标
            </button>
          )}
          {onQuickRecordWeight && (
            <button type="button" className="health-button health-button-sm" onClick={onQuickRecordWeight}>
              记体重
            </button>
          )}
          {onQuickRecordHabit && (
            <button type="button" className="health-button health-button-sm" onClick={onQuickRecordHabit}>
              打卡习惯
            </button>
          )}
        </div>
      </div>

      <div className="health-hero-metrics">
        <div className="health-hero-metric">
          <span className="health-hero-label">运动次数</span>
          <div className="health-hero-value">
            <strong>{count}</strong>
            <span className="health-hero-unit">次</span>
          </div>
          <small className="health-hero-sub">本周累计记录</small>
        </div>

        <div className="health-hero-metric">
          <span className="health-hero-label">运动时长</span>
          <div className="health-hero-value">
            <strong>{totalMovingSec > 0 ? formatDurationSeconds(totalMovingSec) : '0 分钟'}</strong>
          </div>
          <small className="health-hero-sub">实际运动用时</small>
        </div>

        <div className="health-hero-metric">
          <span className="health-hero-label">累计距离</span>
          <div className="health-hero-value">
            <strong>{totalDistanceM > 0 ? formatDistanceKm(totalDistanceM) : '0.00 km'}</strong>
          </div>
          <small className="health-hero-sub">跑步/骑行/步行</small>
        </div>

        <div className="health-hero-metric">
          <span className="health-hero-label">目标达成率</span>
          <div className="health-hero-value">
            <strong>{percent}%</strong>
          </div>
          <small className="health-hero-sub">目标 {targetHours} 小时</small>
        </div>
      </div>

      <div className="health-hero-progress-bar">
        <div className="health-hero-progress-track">
          <div className="health-hero-progress-fill" style={{ width: `${Math.min(100, percent)}%` }} />
        </div>
      </div>
    </section>
  );
}

function MergedWeekWorkoutsSection({
  data,
  onOpenWorkoutDetail,
  onViewTrack,
}: {
  data: HealthDashboardData;
  onOpenWorkoutDetail?: (workout: WorkoutRecord) => void;
  onViewTrack: (workout: WorkoutRecord) => void;
}) {
  const weekWorkouts = data.weekWorkouts;
  const typeCounts = new Map<string, number>();
  for (const record of weekWorkouts) {
    const label = SPORT_LABELS[record.sportType] ?? record.sportType;
    typeCounts.set(label, (typeCounts.get(label) ?? 0) + 1);
  }

  return (
    <section className="health-panel health-section" aria-label="本周运动列表与明细">
      <div className="health-section-heading">
        <div>
          <h2>本周运动明细</h2>
          <p>{data.weekStart} 至 {data.today} · 共 {weekWorkouts.length} 次运动</p>
        </div>
        {typeCounts.size > 0 && (
          <div className="health-sport-tags" aria-label="运动类型分布">
            {[...typeCounts].map(([label, count]) => (
              <span key={label} className="health-sport-tag">
                {label} {count} 次
              </span>
            ))}
          </div>
        )}
      </div>

      {weekWorkouts.length === 0 ? (
        <div className="health-empty-tip">
          <p className="health-empty">本周尚无已同步运动记录。</p>
          <p className="health-chart-caption">若有手表新产生运动，请点击右上角「同步 Suunto 数据」获取最新动态。</p>
        </div>
      ) : (
        <div className="health-week-workout-cards">
          {weekWorkouts.map(w => {
            const analysis = getWorkoutDurationAnalysis(w);
            const SportIcon = sportIconMap[w.sportType] ?? Activity;
            const iconBg = sportIconColors[w.sportType] ?? '#5b6b7d';
            return (
              <div
                key={w.id}
                role="button"
                tabIndex={0}
                className="health-workout-summary-card cursor-pointer"
                onClick={() => onOpenWorkoutDetail ? onOpenWorkoutDetail(w) : onViewTrack(w)}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    if (onOpenWorkoutDetail) onOpenWorkoutDetail(w);
                    else onViewTrack(w);
                  }
                }}
              >
                <div className="health-workout-summary-left">
                  <span className="health-workout-icon" style={{ background: iconBg }} aria-hidden="true">
                    <SportIcon size={18} />
                  </span>
                  <div className="health-workout-summary-info">
                    <strong>{getWorkoutDisplayTitle(w)}</strong>
                    <div className="health-workout-summary-meta">
                      <span>{dayLabel(w.localDate)}</span>
                      <span>{analysis.movingDurationSec ? formatDurationSeconds(analysis.movingDurationSec) : (duration(w.durationSec) ?? '—')}</span>
                      {w.distanceMeters != null && <span>{formatDistanceKm(w.distanceMeters)}</span>}
                      {analysis.speedKmPerHour != null && <span>{num(analysis.speedKmPerHour, 1)} km/h</span>}
                      {w.isCommute && <span className="health-badge-commute">通勤</span>}
                    </div>
                  </div>
                </div>

                <div className="health-workout-summary-right">
                  {analysis.hasLongPause && (
                    <span className="health-badge-pause-hint" title="检测到长暂停，平均速度已按实际运动时间校准">
                      含长暂停
                    </span>
                  )}
                  {w.trainingLoad != null && (
                    <span className="health-tss-badge">
                      {num(w.trainingLoad, 1)} TSS
                    </span>
                  )}
                  <button
                    type="button"
                    className="health-button health-button-sm"
                    onClick={e => {
                      e.stopPropagation();
                      if (onOpenWorkoutDetail) onOpenWorkoutDetail(w);
                      else onViewTrack(w);
                    }}
                  >
                    详情
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function LatestWorkout({
  data,
  onViewTrack,
  onOpenWorkoutDetail,
}: {
  data: HealthDashboardData;
  onViewTrack: (workout: WorkoutRecord) => void;
  onOpenWorkoutDetail?: (workout: WorkoutRecord) => void;
}) {
  const workout = data.latestWorkout;
  if (!workout) return null;
  const analysis = getWorkoutDurationAnalysis(workout);
  const SportIcon = sportIconMap[workout.sportType] ?? Activity;
  const iconBg = sportIconColors[workout.sportType] ?? '#5b6b7d';

  return (
    <section
      className="health-panel health-section health-tone-training health-latest-workout-card cursor-pointer"
      aria-label="最新运动"
      onClick={() => onOpenWorkoutDetail ? onOpenWorkoutDetail(workout) : onViewTrack(workout)}
    >
      <div className="health-section-heading">
        <div className="flex items-center gap-3">
          <span className="health-workout-icon" style={{ background: iconBg }} aria-hidden="true">
            <SportIcon size={20} />
          </span>
          <div>
            <h2>最新运动 · {getWorkoutDisplayTitle(workout)}</h2>
            <p>{workout.localDate} · {sourceLabel(workout.source)}{workout.isCommute ? ' · 通勤' : ''}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {workout.gpsTrack && (
            <button
              type="button"
              className="health-button"
              onClick={e => {
                e.stopPropagation();
                onViewTrack(workout);
              }}
            >
              轨迹地图
            </button>
          )}
          <button
            type="button"
            className="health-button health-primary"
            onClick={e => {
              e.stopPropagation();
              if (onOpenWorkoutDetail) onOpenWorkoutDetail(workout);
              else onViewTrack(workout);
            }}
          >
            打开完整详情
          </button>
        </div>
      </div>

      {analysis.hasLongPause && (
        <div className="health-pause-alert-inline">
          <Zap size={16} className="text-amber-500 shrink-0" />
          <span>
            检测到较长暂停：实际运动用时 {analysis.movingDurationSec ? formatDurationSeconds(analysis.movingDurationSec) : '—'}
            {analysis.elapsedDurationSec ? `，总历时 ${formatDurationSeconds(analysis.elapsedDurationSec)}` : ''}
            {analysis.pauseDurationSec ? `（暂停 ${formatDurationSeconds(analysis.pauseDurationSec)}` : ''}）。
            平均速度按实际运动时间计算，不影响周训练统计。
          </span>
        </div>
      )}

      <dl className="health-facts">
        <Snapshot
          name="实际运动用时"
          value={analysis.movingDurationSec ? formatDurationSeconds(analysis.movingDurationSec) : (duration(workout.durationSec) ?? '—')}
        />
        {analysis.elapsedDurationSec && analysis.elapsedDurationSec !== analysis.movingDurationSec && (
          <Snapshot name="总历时" value={formatDurationSeconds(analysis.elapsedDurationSec)} />
        )}
        {analysis.pauseDurationSec && analysis.pauseDurationSec > 0 ? (
          <Snapshot name="暂停时间" value={formatDurationSeconds(analysis.pauseDurationSec)} />
        ) : null}
        {workout.distanceMeters != null && <Snapshot name="距离" value={formatDistanceKm(workout.distanceMeters)} />}
        {analysis.speedKmPerHour != null && (
          <Snapshot
            name="平均速度"
            value={`${num(analysis.speedKmPerHour, 1)} 公里/小时 · ${analysis.speedBasisText}`}
          />
        )}
        {workout.ascentMeters != null && <Snapshot name="爬升" value={measured(workout.ascentMeters, '米')} />}
        {workout.avgHrBpm != null && <Snapshot name="平均心率" value={measured(workout.avgHrBpm, '次/分')} />}
        {workout.source === 'suunto_mcp' && workout.trainingLoad != null && (
          <Snapshot name="训练压力" value={measured(workout.trainingLoad, 'TSS', 1)} />
        )}
      </dl>
    </section>
  );
}




/* ================= 主视图路由（V2：总览 / 睡眠 / 恢复 / 活动 / 训练） ================= */

export function HealthDashboard({
  view,
  data,
  goals,
  days,
  setDays,
  onViewTrack,
  onView,
  onOpenDataStatus,
  onOpenRecordMenu,
  onOpenWorkoutDetail,
  onEditGoals,
  onQuickRecordWeight,
  onQuickRecordHabit,
}: {
  view: HealthView;
  data: HealthDashboardData;
  goals: HealthGoals;
  days: 7 | 30;
  setDays: (days: 7 | 30) => void;
  onViewTrack: (workout: WorkoutRecord) => void;
  onView: (view: HealthView) => void;
  onOpenDataStatus?: () => void;
  onOpenRecordMenu?: () => void;
  onOpenWorkoutDetail?: (workout: WorkoutRecord) => void;
  onEditGoals?: () => void;
  onQuickRecordWeight?: () => void;
  onQuickRecordHabit?: () => void;
}) {
  const trendProps = { data, days, setDays };
  const range = <Range days={days} setDays={setDays} />;

  if (view === 'overview') {
    if (data.activeDates.size === 0 && !data.latestHrv) return <div className="health-stack">
      <HealthOnboarding onOpenDataStatus={onOpenDataStatus} onOpenRecordMenu={onOpenRecordMenu} />
    </div>;
    return <div className="health-stack">
      <LastNightReport data={data} goals={goals} onOpen={onView} />
      <SharedDateTrend data={data} days={days} setDays={setDays} />
      <RecentActivityBrief
        data={data}
        onOpen={onView}
        onViewTrack={workout => onOpenWorkoutDetail ? onOpenWorkoutDetail(workout) : onViewTrack(workout)}
      />
    </div>;
  }

  if (view === 'sleep') return <div className="health-stack">
    <SleepView data={data} goals={goals} />
    <div className="health-flow-heading"><h2>睡眠历史</h2>{range}</div>
    <SleepStageBars data={data} days={days} />
    <SleepTrend {...trendProps} />
    <SleepScoreTrend data={data} days={days} />
  </div>;

  if (view === 'recovery') {
    const resting = data.hrvSeries(days).map(({ date }) => {
      const hr = data.heartAt(date).resting;
      return { date, value: hr?.value ?? null, source: hr?.source };
    });
    return <div className="health-stack">
      <div className="health-flow-heading"><h2>HRV 与心率</h2>{range}</div>
      <HrvSummary data={data} days={days} />
      <HrvTrend {...trendProps} />
      {hasPoints(resting) && <TrendChart title="静息心率趋势" subtitle={'最近 ' + days + ' 天 · 仅设备记录的静息心率，不用夜间心率冒充'}
        data={resting} tone="recovery" unit="bpm" kind="line" />}
      <HeartDetails {...trendProps} />
    </div>;
  }

  if (view === 'activity') return <div className="health-stack">
    <ActivityTodayStatus data={data} />
    <ActivityCalendar data={data} goals={goals} onViewTrack={onViewTrack} onOpenWorkoutDetail={onOpenWorkoutDetail} />
    <LatestWorkout data={data} onViewTrack={onViewTrack} onOpenWorkoutDetail={onOpenWorkoutDetail} />
  </div>;

  // view === 'progress' 训练视图：首屏本周成果 -> 趋势 -> 合并周运动 -> 进阶负荷 -> 最新运动
  return <div className="health-stack">
    <WeekTrainingHero
      data={data}
      goals={goals}
      onEditGoals={onEditGoals}
      onQuickRecordWeight={onQuickRecordWeight}
      onQuickRecordHabit={onQuickRecordHabit}
    />
    <WeeklyTraining data={data} />
    <MergedWeekWorkoutsSection
      data={data}
      onOpenWorkoutDetail={onOpenWorkoutDetail}
      onViewTrack={onViewTrack}
    />
    <TrainingProgress data={data} />
    <LatestWorkout data={data} onViewTrack={onViewTrack} onOpenWorkoutDetail={onOpenWorkoutDetail} />
  </div>;
}
