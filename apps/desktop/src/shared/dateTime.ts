/** 提供与业务无关的本地日历、时分转换和时间戳工具。 */

/** 取设备时区的日历日，供用户界面与本机记录使用。 */
export function getLocalIsoDate(date = new Date()): string {
  return formatIsoCalendarDate(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

export function formatIsoCalendarDate(year: number, month: number, day: number): string {
  return [String(year).padStart(4, '0'), String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
}

/** 在日历日期上加减整天，避免夏令时令一天的实际小时数变化。 */
export function addDaysIso(baseIsoDate: string, deltaDays: number): string {
  const [year, month, day] = baseIsoDate.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + deltaDays)).toISOString().slice(0, 10);
}

export function formatClockMinutes(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60) % 24;
  const minutes = totalMinutes % 60;
  return [hours, minutes].map((value) => String(value).padStart(2, '0')).join(':');
}

/** 校验 24 小时时分格式，返回距午夜的分钟数；非法输入返回 -1。 */
export function timeToMinutes(value: unknown): number {
  if (typeof value !== 'string') return -1;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return -1;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : -1;
}

/** 比较同一天的有效时段，首尾相接视为无重叠。 */
export function clockRangesOverlap(start: string, end: string, otherStart: string, otherEnd: string): boolean {
  const aStart = timeToMinutes(start);
  const aEnd = timeToMinutes(end);
  const bStart = timeToMinutes(otherStart);
  const bEnd = timeToMinutes(otherEnd);
  return aStart >= 0 && bStart >= 0 && aEnd > aStart && bEnd > bStart && aStart < bEnd && bStart < aEnd;
}

/** 生成可跨时区比较的当前 UTC 时间戳。 */
export function nowIso(): string {
  return new Date().toISOString();
}
