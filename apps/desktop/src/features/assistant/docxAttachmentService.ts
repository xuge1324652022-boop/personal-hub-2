/** 识别并处理聊天中的 DOCX 附件，连接原生文本提取及可用内容校验。 */

import { isTauriEnvironment } from '@/shared/tauriEnvironment';
/**
 * 聊天附件 · DOCX 本地解析前端适配层
 *
 * 解析工作由 Rust 侧 `docx_extract_attachment` 完成（只读、不联网、不执行宏），
 * 这里只负责：文件类型判定、字节读取与 base64 传输、结果到聊天附件结构的组装、
 * 以及把结构化错误码翻译成准确的中文提示。
 */

import { invoke } from '@tauri-apps/api/core';
import { MAX_DOCX_ATTACHMENT_BYTES } from './office/officeTypes';
import { buildSectionsFromBlocks, type DocSection } from './chatAttachmentStore';

export { MAX_DOCX_ATTACHMENT_BYTES };

export type ChatAttachmentClass =
  | 'image'
  | 'text'
  | 'docx'
  | 'legacy_doc'
  | 'unsupported';

export type DocxExtractErrorCode =
  | 'encrypted'
  | 'legacy_doc'
  | 'corrupt'
  | 'invalid_xml'
  | 'unsupported'
  | 'too_large'
  | 'empty'
  | 'image_only'
  | 'busy'
  | 'internal';

const DOCX_ERROR_CODES: ReadonlySet<string> = new Set<DocxExtractErrorCode>([
  'encrypted',
  'legacy_doc',
  'corrupt',
  'invalid_xml',
  'unsupported',
  'too_large',
  'empty',
  'image_only',
  'busy',
  'internal',
]);

export interface DocxBlock {
  kind: 'heading' | 'paragraph' | 'table';
  level?: number | null;
  text: string;
  rowCount?: number | null;
  colCount?: number | null;
  droppedRows?: number;
  order: number;
}

export interface DocxExtractResult {
  fileName: string;
  blocks: DocxBlock[];
  plainText: string;
  charCount: number;
  totalCharCount: number;
  blockCount: number;
  totalBlockCount: number;
  headingCount: number;
  tableCount: number;
  truncated: boolean;
  truncationReasons: string[];
  lastHeadingPath: string[];
  drawingCount: number;
  imageOnly: boolean;
  droppedTableRows: number;
}

/** 已组装好、可直接入队的 DOCX 附件 */
export interface DocxAttachmentDraft {
  name: string;
  mimeType: string;
  content: string;
  sizeBytes: number;
  charCount: number;
  parseSummary: string;
  rangeNote?: string;
  truncated: boolean;
  sections: DocSection[];
}

export class DocxAttachmentError extends Error {
  readonly code: DocxExtractErrorCode;

  constructor(code: DocxExtractErrorCode, message: string) {
    super(message);
    this.name = 'DocxAttachmentError';
    this.code = code;
  }
}

const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'];
const TEXT_EXTENSIONS = ['.txt', '.md', '.markdown'];

function lowerName(file: { name?: string }): string {
  return (file?.name || '').trim().toLowerCase();
}

export function isDocxFileName(name: string | undefined | null): boolean {
  return lowerName({ name: name ?? '' }).endsWith('.docx');
}

export function isLegacyDocFileName(name: string | undefined | null): boolean {
  const lower = lowerName({ name: name ?? '' });
  return lower.endsWith('.doc') && !lower.endsWith('.docx');
}

export function isDocxFile(file: { name?: string; type?: string }): boolean {
  const mime = (file?.type || '').toLowerCase();
  if (mime === DOCX_MIME) return true;
  // Word 在部分系统上给出的 MIME 为空或为 octet-stream，此时以扩展名为准
  return isDocxFileName(file?.name);
}

export function isTextAttachmentFile(file: { name?: string; type?: string }): boolean {
  const lower = lowerName(file);
  if (TEXT_EXTENSIONS.some((ext) => lower.endsWith(ext))) return true;
  const mime = (file?.type || '').toLowerCase();
  return mime === 'text/plain' || mime === 'text/markdown';
}

export function isImageAttachmentFile(file: { name?: string; type?: string }): boolean {
  const mime = (file?.type || '').toLowerCase();
  if (mime.startsWith('image/')) return true;
  const lower = lowerName(file);
  return IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/**
 * 判定拖入 / 选中的文件应该走哪条附件流水线。
 * 顺序很重要：`.docx` 必须在 `.doc` 之前判定。
 */
export function classifyChatAttachmentFile(file: {
  name?: string;
  type?: string;
}): ChatAttachmentClass {
  if (isImageAttachmentFile(file)) return 'image';
  if (isDocxFile(file)) return 'docx';
  if (isLegacyDocFileName(file?.name)) return 'legacy_doc';
  if (isTextAttachmentFile(file)) return 'text';
  return 'unsupported';
}

/** 前端侧统一的不支持提示（不进入解析流程） */
export function describeUnsupportedAttachment(file: { name?: string }): string {
  const name = file?.name || '未知文件';
  const lower = name.toLowerCase();
  if (lower.endsWith('.pdf')) {
    return `不支持的文件格式「${name}」：PDF 暂未支持。请先在原工具中另存为 .docx 再导入；图片请使用 PNG、JPG、JPEG 或 WEBP。`;
  }
  if (lower.endsWith('.doc')) {
    return `不支持的文件格式「${name}」：这是 Word 97-2003 旧版 .doc，请在 Word 中「另存为」.docx 后重新导入。`;
  }
  return `不支持的文件格式「${name}」，当前支持 DOCX / TXT / Markdown 文档与 PNG、JPG、JPEG、WEBP 图片。`;
}

/** 分块转换，避免大文件触发 `String.fromCharCode(...)` 的参数上限 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...Array.from(slice));
  }
  return btoa(binary);
}

async function readFileAsBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  return bytesToBase64(new Uint8Array(buffer));
}

interface ExtractDeps {
  /** 便于测试注入；缺省走 Tauri invoke */
  invokeFn?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  readBase64?: (file: File) => Promise<string>;
}

/** 把截断原因翻译成人类可读的范围说明 */
export function describeTruncation(result: DocxExtractResult): string | undefined {
  if (!result.truncated) return undefined;
  const parts: string[] = [];
  if (result.truncationReasons.includes('chars')) {
    parts.push(`正文超过解析上限，仅保留约 ${result.charCount} 字`);
  }
  if (result.truncationReasons.includes('blocks')) {
    parts.push(`段落数量超过上限，仅保留前 ${result.blockCount} 块`);
  }
  if (result.truncationReasons.includes('table_rows')) {
    parts.push(`部分表格行被裁剪（共丢弃 ${result.droppedTableRows} 行）`);
  }
  if (parts.length === 0) parts.push('内容未完整提取');
  const chapter = result.lastHeadingPath.length
    ? `，截至章节「${result.lastHeadingPath.join(' > ')}」`
    : '';
  return `${parts.join('；')}${chapter}`;
}

/**
 * 把提取结果组装成附件正文。
 * 头部信息让模型明确「这是什么文件、覆盖了多少内容」，截断时给出确切范围。
 */
export function composeDocxAttachmentContent(result: DocxExtractResult): string {
  const header: string[] = [];
  header.push(`文件：${result.fileName}`);
  header.push('格式：DOCX（本机解析，按文档顺序提取）');
  header.push(
    `结构：标题 ${result.headingCount} 个 / 表格 ${result.tableCount} 个 / 文本块 ${result.totalBlockCount} 个`
  );
  const truncation = describeTruncation(result);
  if (truncation) {
    header.push(`提取范围：${truncation}。后续内容未包含在本附件中。`);
  }
  return `${header.join('\n')}\n\n---\n\n${result.plainText}`;
}

function toDraft(result: DocxExtractResult, sizeBytes: number): DocxAttachmentDraft {
  const content = composeDocxAttachmentContent(result);
  const summaryParts = ['DOCX', `${result.blockCount} 块`];
  if (result.headingCount > 0) summaryParts.push(`${result.headingCount} 标题`);
  if (result.tableCount > 0) summaryParts.push(`${result.tableCount} 表`);
  return {
    name: result.fileName,
    mimeType: DOCX_MIME,
    content,
    sizeBytes,
    charCount: content.length,
    parseSummary: summaryParts.join(' · '),
    rangeNote: describeTruncation(result),
    truncated: result.truncated,
    sections: buildSectionsFromBlocks(result.blocks),
  };
}

function normalizeInvokeError(err: unknown): DocxAttachmentError {
  if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
    const rawCode = String((err as { code: unknown }).code);
    const code: DocxExtractErrorCode = DOCX_ERROR_CODES.has(rawCode)
      ? (rawCode as DocxExtractErrorCode)
      : 'internal';
    const message = String((err as { message: unknown }).message);
    return new DocxAttachmentError(code, message);
  }
  if (typeof err === 'string' && err.trim()) {
    return new DocxAttachmentError('internal', err.trim());
  }
  if (err instanceof Error && err.message.trim()) {
    return new DocxAttachmentError('internal', err.message.trim());
  }
  return new DocxAttachmentError('internal', '解析 Word 文档失败，请重试。');
}

/** 在错误信息前补上文件名，便于多条附件并存时定位 */
export function describeDocxAttachmentError(fileName: string, err: unknown): string {
  const normalized = err instanceof DocxAttachmentError ? err : normalizeInvokeError(err);
  return `「${fileName}」${normalized.message}`;
}

/**
 * 解析单个 DOCX 文件。体积与格式问题在进入 IPC 之前就拦下，避免无谓的大文件传输。
 */
export async function extractDocxAttachment(
  file: File,
  deps: ExtractDeps = {}
): Promise<DocxAttachmentDraft> {
  const name = file?.name || 'document.docx';

  if (!isDocxFile(file)) {
    if (isLegacyDocFileName(name)) {
      throw new DocxAttachmentError(
        'legacy_doc',
        '是 Word 97-2003 旧版 .doc 格式，暂不支持。请在 Word 中「另存为」.docx 后重新导入。'
      );
    }
    throw new DocxAttachmentError('unsupported', '不是 Word (.docx) 文档。');
  }

  if (file.size > MAX_DOCX_ATTACHMENT_BYTES) {
    throw new DocxAttachmentError(
      'too_large',
      `体积 ${(file.size / (1024 * 1024)).toFixed(1)} MB 超过 ${
        MAX_DOCX_ATTACHMENT_BYTES / (1024 * 1024)
      } MB 上限，请拆分后再导入。`
    );
  }

  const readBase64 = deps.readBase64 ?? readFileAsBase64;
  const invokeFn = deps.invokeFn ?? (isTauriEnvironment('global-runtime') ? invoke : null);
  if (!invokeFn) {
    throw new DocxAttachmentError(
      'internal',
      '需要在 Personal Hub 桌面客户端中才能解析 Word 文档。'
    );
  }

  let payload: string;
  try {
    payload = await readBase64(file);
  } catch (err) {
    throw new DocxAttachmentError(
      'internal',
      `读取文件内容失败（${err instanceof Error ? err.message : '未知错误'}）。`
    );
  }

  try {
    const result = (await invokeFn('docx_extract_attachment', {
      fileName: name,
      fileBytesBase64: payload,
    })) as DocxExtractResult;
    return toDraft(result, file.size);
  } catch (err) {
    throw normalizeInvokeError(err);
  }
}
