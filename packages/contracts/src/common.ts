/** 提供跨业务的日期、标识和基础数据校验。 */

import { z } from 'zod';

// 严格 UUIDv4 正则 (第 13 位必须为 4，第 17 位必须为 8/9/a/b)
export const UUIDv4Regex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const UUIDv4Schema = z.string().regex(UUIDv4Regex, '必须为合法的 RFC 4122 UUIDv4');

// Supabase 的 TIMESTAMPTZ 可返回六位小数，保留原始微秒精度。
export const IsoDateRegex =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|([+-])(\d{2}):(\d{2})))?$/;

/**
 * 严格校验实际公历日历有效性及时间戳/时区偏移合法性：
 * 1. 拦截 2026-99-99、非闰年 2026-02-29、4 月 31 日等日历非法日期；
 * 2. 拦截时分秒越界（如 25:00:00）；
 * 3. 严格校验时区偏移量（拦截 +99:99、+25:00、+08:99 等非法偏移量）。
 */
export function isValidCalendarDate(dateStr: string): boolean {
  if (typeof dateStr !== 'string') return false;

  const match = dateStr.match(IsoDateRegex);
  if (!match) return false;

  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);

  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return false;

  if (match[4] !== undefined) {
    const hours = parseInt(match[4], 10);
    const minutes = parseInt(match[5], 10);
    const seconds = parseInt(match[6], 10);
    if (hours > 23 || minutes > 59 || seconds > 59) return false;

    if (match[7] !== undefined && match[8] !== undefined && match[9] !== undefined) {
      const tzHours = parseInt(match[8], 10);
      const tzMinutes = parseInt(match[9], 10);
      if (tzHours > 14 || tzMinutes > 59) return false;
      if (tzHours === 14 && tzMinutes > 0) return false;
    }

    if (Number.isNaN(Date.parse(dateStr))) {
      return false;
    }
  }

  return true;
}

export const IsoDateSchema = z.string().refine(isValidCalendarDate, {
  message: '必须为合法的实际公历日期 (格式 YYYY-MM-DD 或 ISO 8601)',
});
