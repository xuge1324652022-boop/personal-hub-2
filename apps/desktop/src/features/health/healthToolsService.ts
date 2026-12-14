/** 把助手的健康查询映射为当前账号可读取的本机健康摘要。 */

import type {
  HabitDefinition,
  HabitLog,
  RecoveryRecord,
  SleepRecord,
  WeightRecord,
  WorkoutRecord,
} from '@personal-hub/contracts';
import {
  computeHabitStats,
  computeSleepRecoveryTrends,
  computeWeightTrends,
  computeWorkoutTrends,
  formatPaceSecPerKm,
  formatSleepMinutes,
  generateWeeklyHealthReport,
  HealthWindowDays,
} from './healthAnalytics';

export interface HealthToolExecutionContext {
  activeUserId: string | null;
  storeUserId: string | null;
  aiHealthSharingEnabled: boolean;
  workouts: WorkoutRecord[];
  sleepRecords: SleepRecord[];
  recoveryRecords: RecoveryRecord[];
  weightRecords: WeightRecord[];
  habits: HabitDefinition[];
  habitLogs: HabitLog[];
  todayDate?: string;
}

export interface HealthSummaryToolResult {
  success: boolean;
  blockedReason?: 'PRIVACY_OPT_OUT' | 'ACCOUNT_MISMATCH';
  message: string;
  data?: {
    days: HealthWindowDays;
    workoutSummary: ReturnType<typeof computeWorkoutTrends>;
    sleepRecoverySummary: ReturnType<typeof computeSleepRecoveryTrends>;
    weightSummary: ReturnType<typeof computeWeightTrends>;
    habitSummary: ReturnType<typeof computeHabitStats>;
    weeklyReport: ReturnType<typeof generateWeeklyHealthReport>;
  };
}

/**
 * 识别用户在 AI 助手中发起的只读健康总结查询意图
 */
export function parseHealthSummaryIntent(userText: string): {
  matched: boolean;
  days: HealthWindowDays;
} {
  const text = userText.trim();
  const isHealthQuery =
    /(跑步|配速|心率|运动记录|锻炼|suunto|颂拓|睡眠|恢复|hrv|体重|习惯打卡|健康总结|健康数据|训练量|跑量)/i.test(
      text
    ) &&
    /(查看|查询|看看|分析|总结|汇报|统计|情况|怎么样|如何|多少|最近|本周|这周|30天|一个月|7天)/i.test(
      text
    );

  const days: HealthWindowDays = /(30\s*天|一个月|近一月|本月)/.test(text) ? 30 : 7;
  return { matched: isHealthQuery, days };
}

/**
 * 执行严格只读且受隐私开关保护的 `health.summary` 工具调用
 * 规则：
 * 1. aiHealthSharingEnabled 必须显式为 true（默认 false 时坚决阻断，绝不向模型暴露任何健康指标）
 * 2. 严格校验当前登录账号隔离，防跨账号数据串用
 */
export function executeHealthSummaryTool(
  days: HealthWindowDays,
  ctx: HealthToolExecutionContext
): HealthSummaryToolResult {
  if ((ctx.activeUserId || null) !== (ctx.storeUserId || null)) {
    return {
      success: false,
      blockedReason: 'ACCOUNT_MISMATCH',
      message: `账号上下文正在切换或未就绪（当前登录: ${ctx.activeUserId || '访客'}，健康库: ${ctx.storeUserId || '未初始化'}），已拦截 health.summary 查询以防跨账号泄漏。`,
    };
  }

  if (!ctx.aiHealthSharingEnabled) {
    return {
      success: false,
      blockedReason: 'PRIVACY_OPT_OUT',
      message:
        '隐私保护拦截：当前账号尚未开启“允许 AI 助手读取健康摘要 (`health.summary`)”（默认关闭）。如需使用 AI 分析运动/睡眠/体重数据，请前往「健康记录」或「设置」页面手动授权开启。',
    };
  }

  const workoutSummary = computeWorkoutTrends(ctx.workouts, days, ctx.todayDate);
  const sleepRecoverySummary = computeSleepRecoveryTrends(
    ctx.sleepRecords,
    ctx.recoveryRecords,
    days,
    ctx.todayDate
  );
  const weightSummary = computeWeightTrends(ctx.weightRecords, days, ctx.todayDate);
  const habitSummary = computeHabitStats(ctx.habits, ctx.habitLogs, days, ctx.todayDate);
  const weeklyReport = generateWeeklyHealthReport({
    workouts: ctx.workouts,
    sleepRecords: ctx.sleepRecords,
    recoveryRecords: ctx.recoveryRecords,
    weightRecords: ctx.weightRecords,
    habits: ctx.habits,
    habitLogs: ctx.habitLogs,
    todayDate: ctx.todayDate,
  });

  const lines: string[] = [];
  lines.push(`已通过只读工具 \`health.summary\` 聚合您近 ${days} 天的客观健康与运动摘要：`);
  lines.push('');
  lines.push(
    `- **运动与跑步**：共 ${workoutSummary.totalWorkouts} 次训练（跑步 ${workoutSummary.runningWorkouts} 次），累计 ${workoutSummary.totalDistanceKm.toFixed(2)} km，总时长 ${workoutSummary.totalDurationMinutes} 分钟，平均跑步配速 ${formatPaceSecPerKm(workoutSummary.avgRunningPaceSecPerKm)}，平均心率 ${workoutSummary.avgHrBpm !== null ? `${workoutSummary.avgHrBpm} bpm` : '--'}。`
  );
  lines.push(
    `- **睡眠与恢复**：记录到 ${sleepRecoverySummary.trackedSleepDays} 天睡眠，平均时长 ${formatSleepMinutes(sleepRecoverySummary.avgDurationMinutes)}，平均评分 ${sleepRecoverySummary.avgSleepScore ?? '--'}，恢复度 ${sleepRecoverySummary.avgRecoveryScore !== null ? `${sleepRecoverySummary.avgRecoveryScore}%` : '--'}，HRV ${sleepRecoverySummary.avgHrvMs !== null ? `${sleepRecoverySummary.avgHrvMs} ms` : '--'}。`
  );
  lines.push(
    `- **体重追踪**：近 ${days} 天记录 ${weightSummary.entryCount} 次，最新体重 ${weightSummary.latestWeightKg !== null ? `${weightSummary.latestWeightKg.toFixed(2)} kg` : '暂无'}。`
  );
  lines.push(
    `- **习惯打卡**：共 ${habitSummary.activeHabitCount} 项习惯，综合完成度 ${habitSummary.overallCompletionRate}%，最高连续 ${habitSummary.bestCurrentStreak} 天。`
  );
  lines.push('');
  lines.push(`> ${weeklyReport.disclaimer}`);

  return {
    success: true,
    message: lines.join('\n'),
    data: {
      days,
      workoutSummary,
      sleepRecoverySummary,
      weightSummary,
      habitSummary,
      weeklyReport,
    },
  };
}
