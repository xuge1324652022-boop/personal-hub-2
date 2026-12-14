/**
 * 聊天附件正文库
 *
 * 设计要点：
 * 1. **正文与消息分离**：消息里只保留 `{id, name, charCount, parseSummary, rangeNote}` 这类元数据，
 *    附件正文单独存在本模块管理的键里。这样聊天历史与本地备份导出都不会带上附件原文。
 * 2. **本机保留、可删除**：正文按账号隔离存放在 `personal-hub:chat-attachments-v1:<userId>`，
 *    不进入 `localBackupService` 的备份槽位；切换账号不会串读，清空对话时一并清理。
 * 3. **同会话追问**：`selectRelevantSections` 按问题关键词在已解析的章节里检索，
 *    在预算内拼出带出处的引用片段，供「刚才那份文档第三章有哪些接口」这类追问使用。
 */

import { getSafeStorage } from '@/shared/safeStorage';

export const CHAT_ATTACHMENT_STORAGE_PREFIX = 'personal-hub:chat-attachments-v1:';

/** 单个账号在本机最多保留的附件正文字符总量，超出按最早写入淘汰 */
export const MAX_STORED_ATTACHMENT_CHARS = 600_000;

/** 首轮发送时，全部附件正文合计的字符预算 */
export const MAX_ATTACHMENT_SEND_CHARS = 24_000;

/** 追问检索时，引用片段合计的字符预算 */
export const MAX_ATTACHMENT_FOLLOWUP_CHARS = 8_000;

export interface DocSection {
  /** 章节路径，如 ['第三章 接口与参数', '3.2 请求参数'] */
  headingPath: string[];
  text: string;
}

export interface StoredAttachment {
  id: string;
  userId: string | null;
  name: string;
  kind: 'text' | 'docx';
  /** 解析出的完整正文（受解析上限约束） */
  content: string;
  sections: DocSection[];
  charCount: number;
  sizeBytes: number;
  parseSummary?: string;
  rangeNote?: string;
  truncated: boolean;
  createdAt: number;
}

interface PersistedShape {
  version: 1;
  items: StoredAttachment[];
}

export function getChatAttachmentStorageKey(userId: string | null): string {
  return `${CHAT_ATTACHMENT_STORAGE_PREFIX}${userId || 'guest'}`;
}

function readAll(userId: string | null): StoredAttachment[] {
  try {
    const raw = getSafeStorage().getItem(getChatAttachmentStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as PersistedShape;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.items)) return [];
    return parsed.items.filter(
      (item) => item && typeof item.id === 'string' && typeof item.content === 'string'
    );
  } catch {
    return [];
  }
}

function writeAll(userId: string | null, items: StoredAttachment[]): void {
  const key = getChatAttachmentStorageKey(userId);
  try {
    if (items.length === 0) {
      getSafeStorage().removeItem(key);
      return;
    }
    // 超预算时从最早的开始淘汰，保证不会因为历史附件把 localStorage 撑爆
    let total = items.reduce((sum, item) => sum + item.content.length, 0);
    const kept = [...items].sort((a, b) => a.createdAt - b.createdAt);
    while (kept.length > 0 && total > MAX_STORED_ATTACHMENT_CHARS) {
      const evicted = kept.shift();
      total -= evicted ? evicted.content.length : 0;
    }
    getSafeStorage().setItem(key, JSON.stringify({ version: 1, items: kept }));
  } catch {
    // 存储不可用（隐私模式 / 配额耗尽）时静默降级：正文仍保留在内存中的待发送附件里
  }
}

export function saveAttachments(userId: string | null, items: StoredAttachment[]): void {
  if (items.length === 0) return;
  const existing = readAll(userId).filter(
    (item) => !items.some((incoming) => incoming.id === item.id)
  );
  writeAll(userId, [...existing, ...items]);
}

export function getAttachment(userId: string | null, id: string): StoredAttachment | undefined {
  return readAll(userId).find((item) => item.id === id);
}

export function getAttachments(
  userId: string | null,
  ids: readonly string[]
): StoredAttachment[] {
  const wanted = new Set(ids);
  return readAll(userId).filter((item) => wanted.has(item.id));
}

export function removeAttachments(userId: string | null, ids: readonly string[]): void {
  if (ids.length === 0) return;
  const drop = new Set(ids);
  writeAll(
    userId,
    readAll(userId).filter((item) => !drop.has(item.id))
  );
}

export function clearUserAttachments(userId: string | null): void {
  try {
    getSafeStorage().removeItem(getChatAttachmentStorageKey(userId));
  } catch {
    // 忽略：清理失败不影响后续写入
  }
}

export function listAttachments(userId: string | null): StoredAttachment[] {
  return readAll(userId);
}

/**
 * 把 DOCX 的块序列切成「章节」：
 * 遇到标题就开一个新章节，正文与表格累积到当前章节；首个标题之前的内容归入「文档开头」。
 */
export function buildSectionsFromBlocks(
  blocks: readonly { kind: string; level?: number | null; text: string }[]
): DocSection[] {
  const sections: DocSection[] = [];
  let currentPath: string[] = [];
  let buffer: string[] = [];

  const flush = () => {
    const text = buffer.join('\n').trim();
    if (text) {
      sections.push({ headingPath: [...currentPath], text });
    }
    buffer = [];
  };

  for (const block of blocks) {
    if (block.kind === 'heading') {
      flush();
      const level = Math.max(1, Math.min(6, block.level ?? 1));
      currentPath = [...currentPath.slice(0, level - 1), block.text.trim()];
      continue;
    }
    if (block.kind === 'table') {
      buffer.push(`[表格]\n${block.text}`);
      continue;
    }
    buffer.push(block.text);
  }
  flush();
  return sections;
}

/** 从 Markdown / 纯文本里按 `#` 标题切章节，保持与 DOCX 一致的结构 */
export function buildSectionsFromText(text: string): DocSection[] {
  const lines = text.split(/\r?\n/);
  const sections: DocSection[] = [];
  let currentPath: string[] = [];
  let buffer: string[] = [];
  let sawHeading = false;

  const flush = () => {
    const body = buffer.join('\n').trim();
    if (body) sections.push({ headingPath: [...currentPath], text: body });
    buffer = [];
  };

  for (const line of lines) {
    const match = /^(#{1,6})\s+(.*)$/.exec(line);
    if (match) {
      flush();
      sawHeading = true;
      const level = match[1].length;
      currentPath = [...currentPath.slice(0, level - 1), match[2].trim()];
      continue;
    }
    buffer.push(line);
  }
  flush();

  if (!sawHeading && sections.length === 0 && text.trim()) {
    return [{ headingPath: [], text: text.trim() }];
  }
  return sections;
}

const STOP_WORDS = new Set([
  '的',
  '了',
  '和',
  '与',
  '及',
  '在',
  '是',
  '有',
  '请',
  '帮',
  '我',
  '这份',
  '那份',
  '这个',
  '那个',
  '文档',
  '文件',
  '一下',
  '哪些',
  '什么',
  '怎么',
  '如何',
  '列出',
  '总结',
  '找出',
  '看看',
  '关于',
  '里面',
  '其中',
]);

/** 中英混排的粗粒度分词：英文按词，中文按二元组，够用于章节召回 */
export function tokenizeQuery(query: string): string[] {
  const normalized = query.toLowerCase();
  const tokens = new Set<string>();

  for (const word of normalized.match(/[a-z0-9_]{2,}/g) || []) {
    tokens.add(word);
  }
  const cjkChunks = normalized.match(/[\u4e00-\u9fa5]+/g) || [];
  for (const chunk of cjkChunks) {
    if (chunk.length <= 2) {
      if (!STOP_WORDS.has(chunk)) tokens.add(chunk);
      continue;
    }
    for (let i = 0; i < chunk.length - 1; i += 1) {
      const gram = chunk.slice(i, i + 2);
      if (!STOP_WORDS.has(gram)) tokens.add(gram);
    }
  }
  return [...tokens];
}

export interface RetrievedExcerpt {
  attachmentId: string;
  attachmentName: string;
  headingPath: string[];
  text: string;
  score: number;
}

export interface RetrievalResult {
  excerpts: RetrievedExcerpt[];
  usedChars: number;
  /** 是否因为预算不足丢弃了命中片段 */
  trimmedByBudget: boolean;
  /** 被检索的附件里是否存在解析阶段就截断的文档 */
  truncatedAttachments: string[];
}

/**
 * 在附件章节中检索与问题最相关的内容。
 * 无任何命中时退化为「文档开头」，并让调用方在提示里说明这是首段而不是精确匹配。
 */
export function selectRelevantSections(
  attachments: readonly StoredAttachment[],
  query: string,
  budget: number = MAX_ATTACHMENT_FOLLOWUP_CHARS
): RetrievalResult {
  const tokens = tokenizeQuery(query);
  const scored: RetrievedExcerpt[] = [];

  for (const attachment of attachments) {
    for (const section of attachment.sections) {
      const heading = section.headingPath.join(' ');
      const haystack = `${heading}\n${section.text}`.toLowerCase();
      let score = 0;
      for (const token of tokens) {
        if (!token) continue;
        let index = haystack.indexOf(token);
        while (index !== -1) {
          score += 1;
          index = haystack.indexOf(token, index + token.length);
        }
        if (heading.toLowerCase().includes(token)) score += 3;
      }
      if (score > 0) {
        scored.push({
          attachmentId: attachment.id,
          attachmentName: attachment.name,
          headingPath: section.headingPath,
          text: section.text,
          score,
        });
      }
    }
  }

  const truncatedAttachments = attachments.filter((a) => a.truncated).map((a) => a.name);

  if (scored.length === 0) {
    const fallback: RetrievedExcerpt[] = [];
    let used = 0;
    for (const attachment of attachments) {
      for (const section of attachment.sections) {
        if (used + section.text.length > budget) break;
        used += section.text.length;
        fallback.push({
          attachmentId: attachment.id,
          attachmentName: attachment.name,
          headingPath: section.headingPath,
          text: section.text,
          score: 0,
        });
        if (used >= budget) break;
      }
      if (used >= budget) break;
    }
    return {
      excerpts: fallback,
      usedChars: used,
      trimmedByBudget: false,
      truncatedAttachments,
    };
  }

  // 高分优先，但最终按文档顺序输出，读起来更连贯
  const ranked = scored.sort((a, b) => b.score - a.score);
  const picked: RetrievedExcerpt[] = [];
  let used = 0;
  let trimmedByBudget = false;
  for (const item of ranked) {
    if (used + item.text.length > budget) {
      trimmedByBudget = true;
      continue;
    }
    used += item.text.length;
    picked.push(item);
  }
  const order = new Map(attachments.map((a, index) => [a.id, index]));
  picked.sort((a, b) => {
    const byDoc = (order.get(a.attachmentId) ?? 0) - (order.get(b.attachmentId) ?? 0);
    if (byDoc !== 0) return byDoc;
    return 0;
  });

  return { excerpts: picked, usedChars: used, trimmedByBudget, truncatedAttachments };
}

/** 把检索结果渲染成带出处的引用块 */
export function renderExcerpts(excerpts: readonly RetrievedExcerpt[]): string {
  return excerpts
    .map((excerpt) => {
      const path = excerpt.headingPath.length
        ? excerpt.headingPath.join(' > ')
        : '文档开头（无章节标题）';
      return `[出处：${excerpt.attachmentName} > ${path}]\n${excerpt.text}`;
    })
    .join('\n\n');
}
