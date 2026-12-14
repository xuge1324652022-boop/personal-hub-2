/** 通过原生接口写入、打开办公简报并整理失败反馈。 */

import { invoke } from '@tauri-apps/api/core';
import { isTauriEnvironment } from '@/shared/tauriEnvironment';
import type { MinutesActionItemDraft, OfficePreviewState } from './officeTypes';

export interface BriefWriteResponse {
  filePath: string;
  fileName: string;
  bytesWritten: number;
  savedAt: string;
}

export interface BriefOpenResponse {
  opened: boolean;
  launchedExternal: boolean;
  filePath: string;
  bytes: number;
  preview: string;
}

// 非 Tauri（单测 / Web 模拟环境）内存虚拟简报存储与单次故障注入开关
const memoryBriefFiles = new Map<string, string>();
let mockExportFaultOnce = false;

export function _setMockBriefExportFaultOnce(failNext: boolean): void {
  mockExportFaultOnce = failNext;
}

export function _getMemoryBriefContent(filePath: string): string | undefined {
  return memoryBriefFiles.get(filePath);
}

export function _clearMemoryBriefFiles(): void {
  memoryBriefFiles.clear();
  mockExportFaultOnce = false;
}

function sanitizeFileNameJs(rawName: string): string {
  const cleaned = rawName
    .trim()
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\.+$/g, '')
    .trim();
  const base = cleaned || 'meeting-action-brief';
  return base.toLowerCase().endsWith('.md') ? base : `${base}.md`;
}

const PRIORITY_CN: Record<string, string> = {
  urgent: '紧急',
  high: '高',
  medium: '中',
  low: '低',
};

/**
 * 根据确认后的行动清单与保存结果渲染结构化 Markdown 简报
 */
export function renderMinutesActionBriefMarkdown(
  preview: OfficePreviewState,
  savedItems: MinutesActionItemDraft[],
  generatedAtIso = new Date().toISOString()
): string {
  const lines: string[] = [];
  lines.push(`# ${preview.briefTitle || '会议行动清单简报'}`);
  lines.push('');
  lines.push(`- **生成时间**：${new Date(generatedAtIso).toLocaleString('zh-CN', { hour12: false })}`);
  lines.push(`- **已落盘待办数**：${savedItems.length} 项`);
  lines.push('');

  if (preview.minutesSummary.trim()) {
    lines.push('## 一、纪要核心摘要');
    lines.push('');
    lines.push(preview.minutesSummary.trim());
    lines.push('');
  }

  lines.push('## 二、已确认行动项清单');
  lines.push('');
  lines.push('| 序号 | 行动事项 | 责任人 | 优先级 | 截止日期 / 时间段 | 冲突与备注 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');

  savedItems.forEach((item, idx) => {
    const owner = item.owner.trim() || '本人（默认）';
    const prio = PRIORITY_CN[item.priority] || item.priority;
    const dueStr = [item.dueDate || '未设截止日', item.timeSlot].filter(Boolean).join(' ');
    const noteParts: string[] = [];
    if (item.scheduleConflicts.length > 0) {
      noteParts.push(`⚠️ ${item.scheduleConflicts.join('；')}`);
    }
    if (item.notes.trim()) {
      noteParts.push(item.notes.trim());
    }
    const safeCell = (val: string) => val.replace(/\|/g, '｜').replace(/\r?\n/g, ' ');
    lines.push(
      `| ${idx + 1} | ${safeCell(item.title)} | ${safeCell(owner)} | ${prio} | ${safeCell(dueStr)} | ${safeCell(noteParts.join(' · ') || '—')} |`
    );
  });

  lines.push('');
  lines.push('---');
  lines.push('*由 Personal Hub 内置办公助手生成并经用户确认落盘。*');
  return lines.join('\n');
}

/**
 * 将 Markdown 简报写入本地应用受管 `office-briefs` 目录
 */
export async function writeOfficeBriefMarkdown(
  fileName: string,
  content: string
): Promise<BriefWriteResponse> {
  if (mockExportFaultOnce) {
    mockExportFaultOnce = false;
    throw new Error('模拟导出故障：目标简报目录暂不可写，请点击重试导出简报');
  }

  if (isTauriEnvironment()) {
    if (typeof window !== 'undefined' && (window as any).__PH_FORCE_BRIEF_EXPORT_FAIL_ONCE__) {
      (window as any).__PH_FORCE_BRIEF_EXPORT_FAIL_ONCE__ = false;
      await invoke('assistant_set_brief_export_fault', { failNext: true });
    }
    return invoke<BriefWriteResponse>('assistant_write_markdown_brief', {
      fileName,
      content,
    });
  }

  const safeName = sanitizeFileNameJs(fileName);
  const virtualPath = `memory://office-briefs/${safeName}`;
  memoryBriefFiles.set(virtualPath, content);
  return {
    filePath: virtualPath,
    fileName: safeName,
    bytesWritten: new TextEncoder().encode(content).length,
    savedAt: new Date().toISOString(),
  };
}

/**
 * 打开已导出的本地 Markdown 简报并校验文件存在可读
 */
export async function openOfficeBriefMarkdown(
  filePath: string,
  options?: { verifyOnly?: boolean }
): Promise<BriefOpenResponse> {
  if (isTauriEnvironment() && !filePath.startsWith('memory://')) {
    return invoke<BriefOpenResponse>('assistant_open_markdown_brief', {
      filePath,
      verifyOnly: options?.verifyOnly,
    });
  }

  const stored = memoryBriefFiles.get(filePath);
  if (stored === undefined) {
    throw new Error(`未找到简报文件：${filePath}`);
  }
  return {
    opened: true,
    launchedExternal: false,
    filePath,
    bytes: new TextEncoder().encode(stored).length,
    preview: stored.slice(0, 240),
  };
}
