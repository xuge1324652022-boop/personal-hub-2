/** 把课表 CSV 文本转换为课程记录并报告格式错误。 */

import { ParsedCourseCandidate, WeekType } from './types';

/**
 * 严格精确解析星期几
 * P1 防线：只接受能明确映射到唯一一天的完整值！
 * 包含“或”、“至”、“/”、“-”等模糊范围、复合表述或混杂字符（如 unknown1、星期一或三、Monday or Wednesday）一律判定为非法，
 * 返回 isValid: false, dayOfWeek: 0，保留原始文本待人工确认。
 */
export function parseExactDayOfWeek(input: unknown): {
  dayOfWeek: number;
  rawDay: string;
  isValid: boolean;
} {
  if (input === null || input === undefined) {
    return { dayOfWeek: 0, rawDay: '', isValid: false };
  }

  // 纯数字校验
  if (typeof input === 'number') {
    if (Number.isInteger(input) && input >= 1 && input <= 7) {
      return { dayOfWeek: input, rawDay: String(input), isValid: true };
    }
    return { dayOfWeek: 0, rawDay: String(input), isValid: false };
  }

  const rawDay = String(input).trim();
  if (!rawDay) {
    return { dayOfWeek: 0, rawDay: '', isValid: false };
  }

  const cleaned = rawDay.toLowerCase();

  // 独立纯数字 1-7
  if (/^[1-7]$/.test(cleaned)) {
    return { dayOfWeek: parseInt(cleaned, 10), rawDay, isValid: true };
  }

  // 中文精确完整匹配 (整串必须唯一定位一天)
  if (/^(周一|星期一|礼拜一|一)$/.test(cleaned)) return { dayOfWeek: 1, rawDay, isValid: true };
  if (/^(周二|星期二|礼拜二|二)$/.test(cleaned)) return { dayOfWeek: 2, rawDay, isValid: true };
  if (/^(周三|星期三|礼拜三|三)$/.test(cleaned)) return { dayOfWeek: 3, rawDay, isValid: true };
  if (/^(周四|星期四|礼拜四|四)$/.test(cleaned)) return { dayOfWeek: 4, rawDay, isValid: true };
  if (/^(周五|星期五|礼拜五|五)$/.test(cleaned)) return { dayOfWeek: 5, rawDay, isValid: true };
  if (/^(周六|星期六|礼拜六|六)$/.test(cleaned)) return { dayOfWeek: 6, rawDay, isValid: true };
  if (/^(周日|周天|星期日|星期天|礼拜日|礼拜天|日|天)$/.test(cleaned)) return { dayOfWeek: 7, rawDay, isValid: true };

  // 英文精确完整匹配
  if (/^(mon|monday)$/.test(cleaned)) return { dayOfWeek: 1, rawDay, isValid: true };
  if (/^(tue|tues|tuesday)$/.test(cleaned)) return { dayOfWeek: 2, rawDay, isValid: true };
  if (/^(wed|wednesday)$/.test(cleaned)) return { dayOfWeek: 3, rawDay, isValid: true };
  if (/^(thu|thur|thurs|thursday)$/.test(cleaned)) return { dayOfWeek: 4, rawDay, isValid: true };
  if (/^(fri|friday)$/.test(cleaned)) return { dayOfWeek: 5, rawDay, isValid: true };
  if (/^(sat|saturday)$/.test(cleaned)) return { dayOfWeek: 6, rawDay, isValid: true };
  if (/^(sun|sunday)$/.test(cleaned)) return { dayOfWeek: 7, rawDay, isValid: true };

  // 包含复合词、或、连接符、未知字符，一律判定为无法明确映射
  return { dayOfWeek: 0, rawDay, isValid: false };
}

// 星期几文本映射（向后兼容，但严格基于 parseExactDayOfWeek）
export function parseDayOfWeek(dayText: string): number {
  const res = parseExactDayOfWeek(dayText);
  return res.isValid ? res.dayOfWeek : 0;
}

// 标准化时间格式为 HH:mm
export function normalizeTimeSlot(timeStr: string): string {
  const cleaned = timeStr.trim().replace('：', ':');
  const parts = cleaned.split(':');
  if (parts.length >= 2) {
    const hh = String(Number(parts[0])).padStart(2, '0');
    const mm = String(Number(parts[1])).padStart(2, '0');
    if (Number(hh) >= 0 && Number(hh) <= 23 && Number(mm) >= 0 && Number(mm) <= 59) {
      return `${hh}:${mm}`;
    }
  }
  return '08:00';
}

/**
 * 解析周数与单双周规则
 * P2 整改：若无法解析出有效周数，绝对不默认 1-16 周，返回空数组并标记 isValid: false，保留原始字符串
 */
export function parseWeeksRule(
  weeksStr: string,
  weekTypeHint?: string
): { weeks: number[]; weekType: WeekType; rawWeeks: string; isValid: boolean } {
  const cleaned = (weeksStr || '').trim();
  let weekType: WeekType = 'all';

  if (weekTypeHint) {
    const hint = weekTypeHint.trim().toLowerCase();
    if (hint.includes('单') || hint === 'odd') weekType = 'odd';
    else if (hint.includes('双') || hint === 'even') weekType = 'even';
  }

  if (cleaned.includes('单') || cleaned.includes('(单)')) {
    weekType = 'odd';
  } else if (cleaned.includes('双') || cleaned.includes('(双)')) {
    weekType = 'even';
  }

  // 提取数字列表或范围 (剥离括号中文字符)
  const rawNumPart = cleaned.replace(/[(（].*?[)）]/g, '').trim();
  const weeks: number[] = [];
  let parsedAny = false;

  if (rawNumPart.includes('-')) {
    const [startStr, endStr] = rawNumPart.split('-');
    const start = parseInt(startStr, 10);
    const end = parseInt(endStr, 10);
    if (!isNaN(start) && !isNaN(end) && start <= end && start >= 1 && end <= 30) {
      for (let w = start; w <= end; w++) {
        weeks.push(w);
      }
      parsedAny = true;
    }
  } else if (rawNumPart.includes(',') || rawNumPart.includes('，')) {
    const parts = rawNumPart.split(/[,，]/);
    for (const p of parts) {
      const num = parseInt(p.trim(), 10);
      if (!isNaN(num) && num >= 1 && num <= 30) {
        weeks.push(num);
        parsedAny = true;
      }
    }
  } else {
    const single = parseInt(rawNumPart, 10);
    if (!isNaN(single) && single >= 1 && single <= 30) {
      weeks.push(single);
      parsedAny = true;
    }
  }

  // 去重且升序
  const uniqueWeeks = Array.from(new Set(weeks)).sort((a, b) => a - b);
  const isValid = parsedAny && uniqueWeeks.length > 0;

  return {
    weeks: uniqueWeeks,
    weekType,
    rawWeeks: cleaned,
    isValid,
  };
}

/**
 * 解析课程 CSV 文本为候选列表
 */
export function parseScheduleCsv(csvContent: string): ParsedCourseCandidate[] {
  const lines = csvContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length <= 1) {
    return [];
  }

  const headerLine = lines[0];
  const headers = headerLine.split(',').map((h) => h.trim());

  // 寻找列索引
  const nameIdx = headers.findIndex((h) => h.includes('课程') || h.includes('名称') || h.toLowerCase() === 'name');
  const teacherIdx = headers.findIndex((h) => h.includes('老师') || h.includes('教师') || h.toLowerCase() === 'teacher');
  const classroomIdx = headers.findIndex((h) => h.includes('教室') || h.includes('地点') || h.toLowerCase() === 'classroom' || h.toLowerCase() === 'location');
  const dayIdx = headers.findIndex((h) => h.includes('星期') || h.includes('周') && !h.includes('周数') || h.toLowerCase() === 'day');
  const startIdx = headers.findIndex((h) => h.includes('开始') || h.toLowerCase().includes('start'));
  const endIdx = headers.findIndex((h) => h.includes('结束') || h.toLowerCase().includes('end'));
  const weeksIdx = headers.findIndex((h) => h.includes('周数') || h.includes('起止周') || h.toLowerCase() === 'weeks');
  const weekTypeIdx = headers.findIndex((h) => h.includes('单双') || h.toLowerCase().includes('type'));
  const descIdx = headers.findIndex((h) => h.includes('备注') || h.toLowerCase().includes('desc') || h.toLowerCase().includes('remark'));

  const candidates: ParsedCourseCandidate[] = [];

  for (let i = 1; i < lines.length; i++) {
    const row = lines[i].split(',').map((col) => col.trim());
    if (row.length < 2) continue;

    const name = nameIdx !== -1 && row[nameIdx] ? row[nameIdx] : row[0] || `课程_${i}`;
    const teacher = teacherIdx !== -1 ? row[teacherIdx] : undefined;
    const classroom = classroomIdx !== -1 ? row[classroomIdx] : undefined;
    const dayStr = dayIdx !== -1 ? row[dayIdx] : '周一';
    const dayOfWeek = parseDayOfWeek(dayStr);

    const rawStartTime = startIdx !== -1 && row[startIdx] ? row[startIdx] : '08:00';
    const rawEndTime = endIdx !== -1 && row[endIdx] ? row[endIdx] : '09:35';
    const startTime = normalizeTimeSlot(rawStartTime);
    const endTime = normalizeTimeSlot(rawEndTime);

    const rawWeeks = weeksIdx !== -1 && row[weeksIdx] ? row[weeksIdx] : '';
    const rawWeekType = weekTypeIdx !== -1 && row[weekTypeIdx] ? row[weekTypeIdx] : undefined;
    const { weeks, weekType, isValid: isWeeksValid } = parseWeeksRule(rawWeeks, rawWeekType);

    const description = descIdx !== -1 ? row[descIdx] : undefined;

    // 校验与警告分析
    const warnings: string[] = [];
    if (!isWeeksValid || weeks.length === 0) {
      warnings.push(`周次无法解析 (原值: "${rawWeeks || '未填写'}")，必须人工指定周数`);
    }
    if (!classroom) {
      warnings.push('教室信息缺失，需核对地点');
    }
    if (startTime >= endTime) {
      warnings.push(`时间逻辑异常：结束时间 ${endTime} 未晚于开始时间 ${startTime}`);
    }
    if (!teacher) {
      warnings.push('任课教师未填写');
    }

    const confidence =
      warnings.length === 0
        ? 'high'
        : warnings.some((w) => w.includes('周次'))
        ? 'low'
        : warnings.length === 1
        ? 'medium'
        : 'low';

    candidates.push({
      tempId: `candidate-${i}-${Date.now()}`,
      name,
      teacher: teacher || undefined,
      classroom: classroom || undefined,
      dayOfWeek,
      startTime,
      endTime,
      weeks,
      weekType,
      rawWeeks: rawWeeks || undefined,
      description: description || undefined,
      confidence,
      warnings,
    });
  }

  return candidates;
}
