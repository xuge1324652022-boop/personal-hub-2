/** 把助手的只读请求映射到本机业务查询，并整理模型可读的结果。 */

import { useAuthStore } from '@/features/auth/authStore';
import { useAutomationStore } from '@/features/automation/automationStore';
import { resolveGamingProfileId } from '@/features/gaming/gamingRepository';
import { useModuleRegistryStore } from '@/modules/moduleRegistryStore';
import { useGamingStore } from '@/features/gaming/gamingStore';
import { summarizePlatformAwareLifetime } from '@/features/gaming/playtimeStats';
import { useSettingsStore } from '@/features/settings/settingsStore';

function hours(seconds: number) {
  return (seconds / 3600).toLocaleString('zh-CN', { maximumFractionDigits: 1 });
}

async function gamingAnswer(raw: string): Promise<string | null> {
  if (!/(游戏|游玩|steam|xbox|时长|生涯)/i.test(raw)) return null;
  if (!useModuleRegistryStore.getState().isModuleEnabled('gaming')) return '游戏生涯模块已停用。';
  const profile = resolveGamingProfileId(useAuthStore.getState().user?.id ?? null);
  let data = useGamingStore.getState().activeProfileId === profile ? useGamingStore.getState().data : null;
  if (!data) {
    try {
      await useGamingStore.getState().loadForUser(useAuthStore.getState().user?.id ?? null);
    } catch {
      /* 读取失败时退回空态文案 */
    }
    data = useGamingStore.getState().data;
  }
  if (useGamingStore.getState().activeProfileId !== profile || !data) return '游戏库尚未就绪，请稍后重试。';
  if (data.entries.length === 0) return '本机还没有游戏库记录，可以先到「游戏生涯」页扫描或导入。';
  const summary = summarizePlatformAwareLifetime(data.entries, data.snapshots);
  const titleById = new Map(data.entries.map((entry) => [entry.gameId, entry.title]));
  const top = [...summary.byGame.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([gameId, seconds]) => `• ${titleById.get(gameId) ?? gameId} · ${hours(seconds)} 小时`);
  return `游戏生涯（本机统计）：\n• 已统计 ${summary.gameCount} 款游戏和 ${summary.timedSteamAppCount} 项 Steam 应用，累计 ${hours(summary.lifetimeSeconds)} 小时\n\n时长排行：\n${top.join('\n')}`;
}

async function automationAnswer(raw: string): Promise<string | null> {
  if (!/(自动化|日报|规则|邮件|定时)/.test(raw)) return null;
  if (!useModuleRegistryStore.getState().isModuleEnabled('automations')) return '自动化模块已停用。';
  const owner = useAuthStore.getState().user?.id ?? null;
  if (useAutomationStore.getState().activeUserId !== owner) return '当前账号的自动化规则尚未就绪。';
  let rule = useAutomationStore.getState().rule;
  if (!rule) {
    try {
      await useAutomationStore.getState().initializeForUser(useAuthStore.getState().user?.id ?? null);
    } catch {
      /* ignore */
    }
    rule = useAutomationStore.getState().rule;
  }
  if (useAutomationStore.getState().activeUserId !== owner) return '账号已切换，请重试。';
  if (!rule) return '还没有配置自动化规则，可以到「自动化规则」页开启每日晨报。';
  return [
    '自动化规则（本机配置）：',
    '• 类型：每日晨报',
    `• 状态：${rule.enabled ? '已启用' : '已关闭'}`,
    `• 发送时间：${rule.sendTime}（${rule.timezone || '跟随系统'}）`,
    `• 收件邮箱：${rule.recipientEmail || '未填写'}`,
  ].join('\n');
}

function systemAnswer(raw: string): string | null {
  if (!/(几点|当前时间|今日日期|账号|主题|系统状态)/.test(raw)) return null;
  const now = new Date();
  const user = useAuthStore.getState().user;
  const theme = useSettingsStore.getState().theme;
  return [
    '当前状态：',
    `• 时间：${now.toLocaleString('zh-CN', { hour12: false })}`,
    `• 账号：${user?.email ?? '未登录（本地模式）'}`,
    `• 主题：${theme === 'dark' ? '深色' : '浅色'}`,
  ].join('\n');
}

/**
 * 本地只读问答：游戏 / 自动化 / 系统状态。
 * 课表与待办由各自专属的权威工具（scheduleToolsService / taskToolsService）统一分发，
 * 避免职责重叠或相互拦截。
 */
export async function answerAssistantQuery(raw: string): Promise<string | null> {
  const text = raw.trim();
  if (!text) return null;
  return (
    (await gamingAnswer(text)) ??
    (await automationAnswer(text)) ??
    systemAnswer(text)
  );
}
