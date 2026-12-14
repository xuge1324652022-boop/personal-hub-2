/**
 * Supabase Edge Functions / Worker 共享日报渲染器
 * 文件：supabase/functions/_shared/digestRenderer.ts
 */

import {
  Course,
  SemesterConfig,
  Task,
  DigestData,
  DigestCourseItem,
  DigestTaskItem,
} from './types.ts';
import {
  getDayOfWeekFromIsoDate,
  DAY_OF_WEEK_NAMES,
} from './timezoneService.ts';

export interface RenderedDigest {
  subject: string;
  bodyText: string;
  bodyHtml: string;
}

export function escapeHtml(str: string | undefined | null): string {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function calculateWeekNumberForDate(
  firstWeekMondayDate: string,
  targetDateStr: string
): number {
  try {
    const [startYear, startMonth, startDay] = firstWeekMondayDate
      .split('-')
      .map(Number);
    const [targetYear, targetMonth, targetDay] = targetDateStr
      .split('-')
      .map(Number);

    const firstMonday = Date.UTC(startYear, startMonth - 1, startDay);
    const target = Date.UTC(targetYear, targetMonth - 1, targetDay);

    const diffDays = Math.floor((target - firstMonday) / (24 * 60 * 60 * 1000));
    if (diffDays < 0) {
      return 0;
    }

    return Math.floor(diffDays / 7) + 1;
  } catch {
    return 0;
  }
}

export interface AggregationParams {
  courses: Course[];
  tasks: Task[];
  localDate: string; // YYYY-MM-DD
  timezone?: string;
  semester?: SemesterConfig | null;
  includeSchedule?: boolean;
  includeTasks?: boolean;
  nickname?: string;
  healthSummaryLines?: string[];
}

export function aggregateDigestData(params: AggregationParams): DigestData {
  const {
    courses = [],
    tasks = [],
    localDate,
    timezone: _timezone = 'Asia/Shanghai',
    semester,
    includeSchedule = true,
    includeTasks = true,
    nickname,
  } = params;

  const dayOfWeek = getDayOfWeekFromIsoDate(localDate);
  const dayOfWeekName = DAY_OF_WEEK_NAMES[dayOfWeek] || '周一';

  let weekNumber: number | undefined;
  let weekType: 'odd' | 'even' | undefined;

  if (semester?.startDate) {
    const calculatedWeek = calculateWeekNumberForDate(semester.startDate, localDate);
    if (calculatedWeek > 0) {
      weekNumber = calculatedWeek;
      weekType = weekNumber % 2 === 0 ? 'even' : 'odd';
    } else {
      weekNumber = undefined;
      weekType = undefined;
    }
  }

  const digestCourses: DigestCourseItem[] = [];
  if (includeSchedule && courses.length > 0) {
    const matchedCourses = courses.filter((c: any) => {
      if (semester?.id && semester?.startDate) {
        if (!c.semesterId || c.semesterId !== semester.id) {
          return false;
        }

        if (c.dayOfWeek !== dayOfWeek) return false;

        if (weekNumber === undefined) {
          if (c.weeks && c.weeks.length > 0) return false;
        } else {
          if (c.weeks && !c.weeks.includes(weekNumber)) return false;

          const isEven = weekNumber % 2 === 0;
          if (c.weekType === 'odd' && isEven) return false;
          if (c.weekType === 'even' && !isEven) return false;
        }

        return true;
      }

      if (c.semesterId) return false;
      if (c.weeks && c.weeks.length > 0) return false;
      if (!c.weekType || c.weekType !== 'all') return false;

      if (c.dayOfWeek !== dayOfWeek) return false;
      return true;
    });

    matchedCourses.sort((a: any, b: any) =>
      (a.timeSlot?.startTime || a.startTime || '').localeCompare(
        b.timeSlot?.startTime || b.startTime || ''
      )
    );

    for (const c of matchedCourses) {
      digestCourses.push({
        name: c.name,
        teacher: c.teacher || undefined,
        classroom: c.classroom || undefined,
        startTime: c.timeSlot?.startTime || c.startTime || '08:00',
        endTime: c.timeSlot?.endTime || c.endTime || '09:40',
        description: c.description || undefined,
      });
    }
  }

  const digestTasks: DigestTaskItem[] = [];
  if (includeTasks && tasks.length > 0) {
    // 数据库状态仅允许 todo / doing / done / cancelled；保留 doing，不再兼容 in_progress。
    const activeTasks = tasks.filter((t) => t.status === 'todo' || t.status === 'doing');

    const relevantTasks = activeTasks.filter((t) => {
      if (t.dueDate) {
        if (t.dueDate.startsWith(localDate)) return true;
        if (t.dueDate.substring(0, 10) <= localDate) return true;
      }
      if (!t.dueDate && (t.priority === 'urgent' || t.priority === 'high')) {
        return true;
      }
      return false;
    });

    const priorityWeight: Record<string, number> = {
      urgent: 4,
      high: 3,
      medium: 2,
      low: 1,
    };

    relevantTasks.sort((a, b) => {
      const weightDiff = (priorityWeight[b.priority || 'medium'] || 1) - (priorityWeight[a.priority || 'medium'] || 1);
      if (weightDiff !== 0) return weightDiff;
      if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
      return 0;
    });

    for (const t of relevantTasks) {
      digestTasks.push({
        id: t.id,
        title: t.title,
        priority: t.priority || 'medium',
        dueDate: t.dueDate,
        status: t.status === 'doing' ? 'doing' : 'todo',
      });
    }
  }

  return {
    userNickname: nickname,
    localDate,
    dayOfWeekName,
    weekNumber,
    weekType,
    courses: digestCourses,
    tasks: digestTasks,
    healthSummaryLines: params.healthSummaryLines,
    generatedAt: new Date().toISOString(),
  };
}

export function renderDeterministicDigest(data: DigestData): RenderedDigest {
  const {
    userNickname,
    localDate,
    dayOfWeekName,
    weekNumber,
    weekType,
    courses,
    tasks,
    aiSummary,
    healthSummaryLines,
  } = data;

  const weekInfoStr = weekNumber
    ? `（第 ${weekNumber} 周 · ${weekType === 'even' ? '双周' : '单周'}）`
    : '';
  const subject = `Personal Hub｜${localDate} ${dayOfWeekName} 今日安排`;

  const textLines: string[] = [];
  textLines.push(subject);
  if (weekInfoStr) {
    textLines.push(`当前学期进度：${weekInfoStr}`);
  }
  textLines.push('');

  if (aiSummary && aiSummary.trim()) {
    textLines.push(`【今日速览】\n${aiSummary.trim()}`);
    textLines.push('');
  }

  textLines.push('【今日课程】');
  if (courses.length === 0) {
    textLines.push('今日暂无排课安排，享受自主学习时光。');
  } else {
    for (const c of courses) {
      const loc = c.classroom ? ` — ${c.classroom}` : '';
      const teacher = c.teacher ? ` (${c.teacher})` : '';
      textLines.push(`${c.startTime}–${c.endTime}  ${c.name}${loc}${teacher}`);
    }
  }
  textLines.push('');

  textLines.push('【今日待办】');
  if (tasks.length === 0) {
    textLines.push('今日无紧急或到期任务，暂无待办事项。');
  } else {
    for (const t of tasks) {
      const pTag =
        t.priority === 'urgent'
          ? ' [紧急]'
          : t.priority === 'high'
          ? ' [高优]'
          : '';
      const due = t.dueDate ? ` (截止: ${t.dueDate.substring(11, 16) || t.dueDate.substring(0, 10)})` : '';
      textLines.push(`- ${t.title}${pTag}${due}`);
    }
  }
  textLines.push('');

  if (healthSummaryLines && healthSummaryLines.length > 0) {
    textLines.push('【个人健康与运动摘要】');
    for (const line of healthSummaryLines) {
      textLines.push(`- ${line}`);
    }
    textLines.push('');
  }

  textLines.push('──────────────────────────────');
  textLines.push(`由 Personal Hub 自动生成。可在桌面端「自动化与每日邮件」设置中关闭或修改提醒。`);
  const bodyText = textLines.join('\n');

  const safeTitle = escapeHtml(subject);
  const safeNickname = userNickname ? escapeHtml(userNickname) : '同学';

  let coursesHtml = '';
  if (courses.length === 0) {
    coursesHtml = `
      <div style="padding: 16px; background-color: #f8fafc; border-radius: 8px; color: #64748b; font-size: 13px; text-align: center;">
        今日暂无排课安排，享受自主学习时光。
      </div>`;
  } else {
    coursesHtml = courses
      .map((c) => {
        const safeName = escapeHtml(c.name);
        const safeLoc = c.classroom ? escapeHtml(c.classroom) : '未指定教室';
        const safeTeacher = c.teacher ? ` · ${escapeHtml(c.teacher)}` : '';
        return `
        <div style="margin-bottom: 10px; padding: 12px 14px; background: #ffffff; border: 1px solid #e2e8f0; border-left: 4px solid #3b82f6; border-radius: 6px;">
          <div style="display: flex; justify-content: space-between; align-items: baseline;">
            <span style="font-size: 14px; font-weight: 600; color: #1e293b;">${safeName}</span>
            <span style="font-size: 12px; font-family: monospace; color: #3b82f6; font-weight: 600;">${escapeHtml(c.startTime)}–${escapeHtml(c.endTime)}</span>
          </div>
          <div style="margin-top: 4px; font-size: 12px; color: #64748b;">
            <span>📍 ${safeLoc}</span>
            <span>${safeTeacher}</span>
          </div>
        </div>`;
      })
      .join('');
  }

  let tasksHtml = '';
  if (tasks.length === 0) {
    tasksHtml = `
      <div style="padding: 16px; background-color: #f8fafc; border-radius: 8px; color: #64748b; font-size: 13px; text-align: center;">
        今日无紧急或到期任务，暂无待办事项。
      </div>`;
  } else {
    tasksHtml = tasks
      .map((t) => {
        const safeTaskTitle = escapeHtml(t.title);
        let badgeColor = '#64748b';
        let badgeBg = '#f1f5f9';
        let badgeText = '常规';

        if (t.priority === 'urgent') {
          badgeColor = '#ef4444';
          badgeBg = '#fee2e2';
          badgeText = '紧急';
        } else if (t.priority === 'high') {
          badgeColor = '#f97316';
          badgeBg = '#ffedd5';
          badgeText = '高优';
        }

        const dueStr = t.dueDate
          ? `<span style="font-size: 11px; color: #94a3b8; margin-left: 8px;">截止: ${escapeHtml(
              t.dueDate.substring(11, 16) || t.dueDate.substring(0, 10)
            )}</span>`
          : '';

        return `
        <div style="margin-bottom: 8px; padding: 10px 12px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px; display: flex; align-items: center; justify-content: space-between;">
          <div style="display: flex; align-items: center; gap: 8px;">
            <span style="display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: #3b82f6;"></span>
            <span style="font-size: 13px; color: #1e293b;">${safeTaskTitle}</span>
            ${dueStr}
          </div>
          <span style="font-size: 10px; font-weight: 600; padding: 2px 6px; border-radius: 4px; color: ${badgeColor}; background: ${badgeBg};">
            ${badgeText}
          </span>
        </div>`;
      })
      .join('');
  }

  let aiBannerHtml = '';
  if (aiSummary && aiSummary.trim()) {
    aiBannerHtml = `
      <div style="margin-bottom: 20px; padding: 14px 16px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px;">
        <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 4px;">
          <span style="font-size: 14px;">✨</span>
          <span style="font-size: 12px; font-weight: 600; color: #1d4ed8;">今日日程速览</span>
        </div>
        <p style="margin: 0; font-size: 13px; line-height: 1.5; color: #1e3a8a;">
          ${escapeHtml(aiSummary.trim())}
        </p>
      </div>`;
  }

  let healthHtml = '';
  if (healthSummaryLines && healthSummaryLines.length > 0) {
    const bullets = healthSummaryLines
      .map(
        (line) =>
          `<li style="margin-bottom: 4px; font-size: 13px; color: #334155;">${escapeHtml(line)}</li>`
      )
      .join('');
    healthHtml = `
      <div style="margin-bottom: 16px;">
        <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 12px; border-bottom: 1px solid #f1f5f9; padding-bottom: 6px;">
          <span style="font-size: 15px;">🏃</span>
          <h2 style="margin: 0; font-size: 14px; font-weight: 700; color: #0f172a;">个人健康与运动摘要</h2>
        </div>
        <div style="padding: 12px 14px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px;">
          <ul style="margin: 0; padding-left: 18px;">${bullets}</ul>
        </div>
      </div>`;
  }

  const bodyHtml = `
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle}</title>
</head>
<body style="margin: 0; padding: 20px; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #0f172a;">
  <div style="max-width: 580px; margin: 0 auto; background: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 2px 6px rgba(0,0,0,0.04);">
    
    <div style="background: linear-gradient(135deg, #2563eb, #1d4ed8); padding: 24px 20px; color: #ffffff;">
      <h1 style="margin: 0; font-size: 20px; font-weight: 700; letter-spacing: -0.5px;">Personal Hub 晨报</h1>
      <p style="margin: 6px 0 0 0; font-size: 13px; opacity: 0.9;">
        ${safeNickname}，早上好！${escapeHtml(localDate)} · ${escapeHtml(dayOfWeekName)} ${escapeHtml(weekInfoStr)}
      </p>
    </div>

    <div style="padding: 24px 20px;">
      ${aiBannerHtml}

      <div style="margin-bottom: 24px;">
        <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 12px; border-bottom: 1px solid #f1f5f9; padding-bottom: 6px;">
          <span style="font-size: 15px;">📚</span>
          <h2 style="margin: 0; font-size: 14px; font-weight: 700; color: #0f172a;">今日课程</h2>
        </div>
        ${coursesHtml}
      </div>

      <div style="margin-bottom: 16px;">
        <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 12px; border-bottom: 1px solid #f1f5f9; padding-bottom: 6px;">
          <span style="font-size: 15px;">✅</span>
          <h2 style="margin: 0; font-size: 14px; font-weight: 700; color: #0f172a;">重点待办</h2>
        </div>
        ${tasksHtml}
      </div>

      ${healthHtml}
    </div>

    <div style="padding: 16px 20px; background-color: #f8fafc; border-top: 1px solid #e2e8f0; text-align: center; font-size: 11px; color: #94a3b8; line-height: 1.4;">
      <p style="margin: 0;">此邮件由 Personal Hub 云端无人值守定时调度自动发送。</p>
      <p style="margin: 4px 0 0 0;">如需调整发送时间或关闭邮件摘要，请在 Personal Hub 桌面软件中修改规则。</p>
    </div>

  </div>
</body>
</html>`.trim();

  return {
    subject,
    bodyText,
    bodyHtml,
  };
}
