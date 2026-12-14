/** 展示当天健康打卡项目并提交手动录入。 */

import { useId, useState, type CSSProperties, type FormEvent } from 'react';
import { Activity, Check, ChevronDown, Droplet, Footprints, RefreshCw, Watch, X } from 'lucide-react';
import type { WorkoutRecord } from '@personal-hub/contracts';
import { getLocalIsoDate } from '@/shared/dateTime';
import {
  DAILY_RUN_METERS,
  DAILY_WALK_METERS,
  DAILY_WATER_ML,
  readWaterEntries,
  summarizeSuuntoDistances,
  waterTotalForDate,
  writeWaterEntries,
  type WaterEntry,
} from '../healthDailyCheckIns';

const quantityFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });
const timeFormatter = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });

function GoalProgress({ label, amount, goal, unit }: {
  label: string;
  amount: number;
  goal: number;
  unit: '升' | '公里';
}) {
  const reached = amount >= goal;
  const actual = quantityFormatter.format(Math.floor(amount) / 1000);
  const target = quantityFormatter.format(goal / 1000);
  return <div className="health-goal-progress">
    <div className="health-goal-readout" aria-live="polite">
      <span><strong>{actual}</strong> <span className="health-goal-target">/ {target} {unit}</span></span>
      {reached && <span className="health-goal-reached"><Check size={14} aria-hidden="true" /> 已达标</span>}
    </div>
    <div
      className="health-goal-track"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={goal}
      aria-valuenow={Math.min(goal, amount)}
      aria-valuetext={`${actual} / ${target} ${unit}${reached ? '，已达标' : ''}`}
    >
      <span style={{ '--health-goal-ratio': Math.min(1, amount / goal) } as CSSProperties} />
    </div>
  </div>;
}

export function HealthWaterCheckIn({ userId, today }: { userId: string | null; today: string }) {
  const headingId = useId();
  const customId = useId();
  const [entries, setEntries] = useState<WaterEntry[] | null>(() => {
    try {
      return readWaterEntries(localStorage, userId);
    } catch {
      return null;
    }
  });
  const [isCustomOpen, setCustomOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [historyDate, setHistoryDate] = useState<string | null>(null);
  const [error, setError] = useState('');
  const selectedDate = historyDate ?? today;
  const todayEntries = entries?.filter((entry) => entry.date === today) ?? [];
  const historyEntries = selectedDate === today ? todayEntries : entries?.filter((entry) => entry.date === selectedDate) ?? [];

  const changeLog = (change: (current: WaterEntry[]) => WaterEntry[]) => {
    try {
      const next = change(readWaterEntries(localStorage, userId));
      writeWaterEntries(localStorage, userId, next);
      setEntries(next);
      setError('');
      return true;
    } catch {
      setError('无法保存饮水记录，请重试。');
      return false;
    }
  };

  const record = (milliliters: number) => changeLog((current) => [{
    id: crypto.randomUUID(),
    date: getLocalIsoDate(),
    recordedAt: new Date().toISOString(),
    milliliters,
  }, ...current]);

  const submitCustom = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const milliliters = Number(amount);
    if (!Number.isSafeInteger(milliliters) || milliliters < 1) {
      setError('请输入大于 0 的整毫升数。');
      return;
    }
    if (record(milliliters)) {
      setAmount('');
      setCustomOpen(false);
    }
  };

  return <section className="health-panel health-section health-check-in health-water-check-in" aria-labelledby={headingId}>
    <div className="health-water-row">
      <div className="health-check-in-title">
        <span className="health-check-in-icon"><Droplet size={21} aria-hidden="true" /></span>
        <div><h2 id={headingId}>饮水打卡</h2><p>今日手动记录</p></div>
      </div>
      {entries && <GoalProgress label="今日饮水进度" amount={waterTotalForDate(todayEntries, today)} goal={DAILY_WATER_ML} unit="升" />}
      <div className="health-water-actions">
        <button type="button" className="health-button health-water-add" disabled={!entries} onClick={() => record(250)}>+ 250 mL</button>
        <button type="button" className="health-button health-water-add" disabled={!entries} onClick={() => record(500)}>+ 500 mL</button>
        <button
          type="button" className="health-button" aria-controls={isCustomOpen ? customId : undefined}
          aria-expanded={isCustomOpen} disabled={!entries} onClick={() => { setCustomOpen(!isCustomOpen); setError(''); }}
        >自定义</button>
      </div>
    </div>
    {isCustomOpen && <form id={customId} className="health-water-custom" noValidate onSubmit={submitCustom}>
      <label htmlFor={`${customId}-amount`}>饮水量（毫升）</label>
      <input
        id={`${customId}-amount`} type="number" inputMode="numeric" min={1} step={1}
        value={amount} onChange={(event) => { setAmount(event.target.value); setError(''); }}
      />
      <button className="health-button health-water-add" type="submit">记录</button>
    </form>}
    {(error || !entries) && <p className="health-check-in-error" role="alert">{error || '无法读取本机饮水记录。'}</p>}
    {entries && <details className="health-water-history">
      <summary>饮水记录 <span>{todayEntries.length} 笔</span><ChevronDown size={15} aria-hidden="true" /></summary>
      <div className="health-water-history-date">
        <label htmlFor={`${headingId}-date`}>记录日期</label>
        <input
          id={`${headingId}-date`} type="date" value={selectedDate} max={today}
          onChange={(event) => setHistoryDate(event.target.value && event.target.value < today ? event.target.value : null)}
        />
        <span>共 {quantityFormatter.format(waterTotalForDate(historyEntries, selectedDate))} mL</span>
      </div>
      {historyEntries.length === 0 ? <p className="health-empty">当天还没有饮水记录。</p> :
        <ul>{historyEntries.map((entry) => {
          const time = timeFormatter.format(new Date(entry.recordedAt));
          return <li key={entry.id}>
            <time dateTime={entry.recordedAt}>{time}</time>
            <strong>{quantityFormatter.format(entry.milliliters)} mL</strong>
            <button type="button" className="health-water-remove"
              aria-label={`删除 ${time} 的 ${entry.milliliters} 毫升饮水记录`}
              onClick={() => changeLog((current) => current.filter((item) => item.id !== entry.id))}
            ><X size={16} aria-hidden="true" /></button>
          </li>;
        })}</ul>}
    </details>}
  </section>;
}

export function HealthMovementCheckIn({ workouts, isConnected, isSyncing, onSync }: {
  workouts: readonly WorkoutRecord[];
  isConnected: boolean;
  isSyncing: boolean;
  onSync: () => void;
}) {
  const headingId = useId();
  const { walking, running } = summarizeSuuntoDistances(workouts);
  return <section className="health-panel health-section health-check-in health-movement-check-in" aria-labelledby={headingId}>
    <div className="health-check-in-title">
      <span className="health-check-in-icon"><Watch size={20} aria-hidden="true" /></span>
      <div><h2 id={headingId}>步行与跑步打卡</h2><p>今日 Suunto 运动记录</p></div>
    </div>
    <div className="health-movement-goals">
      <div className="health-movement-goal health-walking-goal">
        <h3><Footprints size={16} aria-hidden="true" />步行</h3>
        <GoalProgress label="今日步行进度" amount={walking} goal={DAILY_WALK_METERS} unit="公里" />
      </div>
      <div className="health-movement-goal health-running-goal">
        <h3><Activity size={16} aria-hidden="true" />跑步</h3>
        <GoalProgress label="今日跑步进度" amount={running} goal={DAILY_RUN_METERS} unit="公里" />
      </div>
    </div>
    <button type="button" className="health-button health-movement-sync" aria-busy={isSyncing} disabled={isSyncing} onClick={onSync}>
      {isConnected ? <RefreshCw size={15} className={isSyncing ? 'animate-spin' : undefined} aria-hidden="true" /> : <Watch size={15} aria-hidden="true" />}
      {isSyncing ? '同步中…' : isConnected ? '同步手表' : '连接 Suunto'}
    </button>
  </section>;
}
