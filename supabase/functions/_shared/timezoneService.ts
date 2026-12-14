/**
 * Supabase Edge Functions / Worker 共享时区服务
 * 文件：supabase/functions/_shared/timezoneService.ts
 */

export const COMMON_TIMEZONES = [
  { value: 'Asia/Shanghai', label: '北京时间 (UTC+8, Asia/Shanghai)' },
  { value: 'Asia/Hong_Kong', label: '香港时间 (UTC+8, Asia/Hong_Kong)' },
  { value: 'Asia/Tokyo', label: '东京时间 (UTC+9, Asia/Tokyo)' },
  { value: 'Asia/Singapore', label: '新加坡时间 (UTC+8, Asia/Singapore)' },
  { value: 'Europe/London', label: '伦敦时间 (UTC+0/+1, Europe/London)' },
  { value: 'Europe/Paris', label: '巴黎时间 (UTC+1/+2, Europe/Paris)' },
  { value: 'America/New_York', label: '纽约时间 (UTC-5/-4, America/New_York)' },
  { value: 'America/Los_Angeles', label: '洛杉矶时间 (UTC-8/-7, America/Los_Angeles)' },
  { value: 'UTC', label: '标准零时区 (UTC)' },
];

export function isValidIanaTimezone(timezone: string): boolean {
  if (!timezone || typeof timezone !== 'string') return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function getLocalIsoDate(date: Date, timezone: string): string {
  const safeTimezone = isValidIanaTimezone(timezone) ? timezone : 'Asia/Shanghai';
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTimezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date);
}

export function getLocalTimeString(date: Date, timezone: string): string {
  const safeTimezone = isValidIanaTimezone(timezone) ? timezone : 'Asia/Shanghai';
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: safeTimezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return formatter.format(date);
}

export function getDayOfWeekFromIsoDate(isoDate: string): number {
  if (!isoDate || typeof isoDate !== 'string') return 1;
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return 1;
  const [y, m, d] = parts;
  const utcDate = new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
  const day = utcDate.getUTCDay();
  return day === 0 ? 7 : day;
}

export function getDayOfWeekInTimezone(date: Date, timezone: string): number {
  const localIsoDate = getLocalIsoDate(date, timezone);
  return getDayOfWeekFromIsoDate(localIsoDate);
}

export const DAY_OF_WEEK_NAMES: Record<number, string> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '周日',
};

export function isTimeInSendWindow(
  currentTime: string,
  sendTime: string,
  windowMinutes: number = 5
): boolean {
  const [curH, curM] = currentTime.split(':').map(Number);
  const [targetH, targetM] = sendTime.split(':').map(Number);

  if (
    isNaN(curH) ||
    isNaN(curM) ||
    isNaN(targetH) ||
    isNaN(targetM) ||
    curH < 0 ||
    curH > 23 ||
    targetH < 0 ||
    targetH > 23
  ) {
    return false;
  }

  const curTotalMinutes = curH * 60 + curM;
  const targetTotalMinutes = targetH * 60 + targetM;

  const forwardDiff = (curTotalMinutes - targetTotalMinutes + 1440) % 1440;
  return forwardDiff >= 0 && forwardDiff < windowMinutes;
}

export interface ScheduleWindowEvaluation {
  inWindow: boolean;
  targetLocalDate: string;
  currentLocalDate: string;
  currentLocalTime: string;
}

export function evaluateScheduleWindow(
  now: Date,
  sendTime: string,
  timezone: string,
  windowMinutes: number = 5
): ScheduleWindowEvaluation {
  const currentLocalDate = getLocalIsoDate(now, timezone);
  const currentLocalTime = getLocalTimeString(now, timezone);

  const inWindow = isTimeInSendWindow(currentLocalTime, sendTime, windowMinutes);
  if (!inWindow) {
    return {
      inWindow: false,
      targetLocalDate: currentLocalDate,
      currentLocalDate,
      currentLocalTime,
    };
  }

  const [curH] = currentLocalTime.split(':').map(Number);
  const [targetH] = sendTime.split(':').map(Number);

  let targetLocalDate = currentLocalDate;
  if (targetH >= 20 && curH < 4) {
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    targetLocalDate = getLocalIsoDate(yesterday, timezone);
  }

  return {
    inWindow: true,
    targetLocalDate,
    currentLocalDate,
    currentLocalTime,
  };
}
