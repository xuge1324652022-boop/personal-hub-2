/** 将个人活动按本地日历组织为热力图。 */

import { getLocalIsoDate } from '@/shared/dateTime';
import { memo, useMemo, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AppleSlidingSegmented } from '@/design-system';
const dayFormat = new Intl.DateTimeFormat('zh-CN');

export const ProfileActivityHeatmap = memo(function ProfileActivityHeatmap({
  domain, values,
}: {
  domain: 'token' | 'movement';
  values: ReadonlyMap<string, number>;
}) {
  const isMovement = domain === 'movement';
  const headingId = 'profile-' + domain + '-activity-heading';
  const [activityMode, setActivityMode] = useState<'daily' | 'weekly' | 'cumulative'>('daily');
  const todayKey = getLocalIsoDate(new Date());
  const { today, weeks, weekly, cumulative, max } = useMemo(() => {
    const today = new Date(todayKey + 'T00:00:00');
    const first = new Date(today);
    first.setDate(first.getDate() - 364 - today.getDay());
    const days = Array.from({ length: 371 }, (_, index) => {
      const date = new Date(first);
      date.setDate(date.getDate() + index);
      const key = getLocalIsoDate(date);
      return { date, total: values.get(key) ?? 0 };
    });
    const weeks = Array.from({ length: 53 }, (_, index) => days.slice(index * 7, index * 7 + 7));
    const weekly = weeks.map((week) =>
      Number(week.reduce((sum, day) => sum + day.total, 0).toFixed(2))
    );
    let accumulated = 0;
    const cumulative = days.map((day) => {
      accumulated += day.total;
      return Number(accumulated.toFixed(2));
    });
    const scaleValues =
      activityMode === 'weekly'
        ? weekly
        : activityMode === 'cumulative'
        ? cumulative
        : days.map((day) => day.total);
    const max = Math.max(isMovement ? 0.1 : 1, ...scaleValues);

    return { today, weeks, weekly, cumulative, max };
  }, [todayKey, values, isMovement, activityMode]);

  return (
    <section
      className="profile-surface profile-activity"
      aria-labelledby={headingId}
      data-testid={'profile-heatmap-' + domain}
    >
      <div className="profile-section-heading">
        <h2 id={headingId}>{isMovement ? '运动里程' : 'Token 活动'}</h2>

        <AppleSlidingSegmented
          size="sm"
          ariaLabel="活动统计方式"
          value={activityMode}
          onChange={setActivityMode}
          options={[
            { value: 'daily', label: '每天' },
            { value: 'weekly', label: '每周' },
            { value: 'cumulative', label: '累计' },
          ]}
        />
      </div>

      <div className="profile-heatmap-scroll">
        <div
          className="profile-heatmap"
          aria-label={
            isMovement ? '过去一年运动里程记录' : '过去一年 Token 使用记录'
          }
        >
          {weeks.map((week, wi) => (
            <div className="profile-heatmap-week" key={wi}>
              {week.map((day, di) => {
                const value =
                  activityMode === 'weekly'
                    ? weekly[wi]
                    : activityMode === 'cumulative'
                    ? cumulative[wi * 7 + di]
                    : day.total;
                const level = value > 0 ? Math.min(4, Math.ceil((value / max) * 4)) : 0;
                const levelClass =
                  level === 0
                    ? 'level-0'
                    : isMovement
                    ? `sport-level-${level}`
                    : `level-${level}`;
                const unitText =
                  isMovement
                    ? `${value.toFixed(2)} km`
                    : `${value.toLocaleString()} Token`;
                const label = `${dayFormat.format(day.date)}，${unitText}`;
                return (
                  <div
                    key={di}
                    className={'profile-heatmap-day ' + levelClass}
                    style={{ visibility: day.date > today ? 'hidden' : 'visible' }}
                    role="img"
                    aria-label={label}
                    title={label}
                  />
                );
              })}
            </div>
          ))}
        </div>
        <div className="profile-heatmap-months">
          {weeks.map((week, index) => {
            const start = week.find((day) => day.date.getDate() === 1);
            return (
              <span key={index}>
                {start
                  ? start.date.getMonth() + 1 + '月'
                  : index === 0
                  ? week[0].date.getMonth() + 1 + '月'
                  : ''}
              </span>
            );
          })}
        </div>
      </div>

      {isMovement && (
        <div className="profile-activity-footer">
          <Link className="apple-pressable" to="/health">
            健康训练明细
            <ArrowUpRight size={13} />
          </Link>
        </div>
      )}
    </section>
  );
});
