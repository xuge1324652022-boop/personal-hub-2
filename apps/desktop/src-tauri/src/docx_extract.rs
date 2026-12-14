//! 聊天附件 · 本地 DOCX 文本提取服务
//!
//! 目标：把用户拖入 / 选中的 `.docx` 说明书在本机解析成「标题 + 正文 + 表格」的有序纯文本，
//! 供内置 AI 作为**普通资料**阅读，从而支持「总结这份文件」「找出设计风险」「列出第三章的接口和参数」。
//!
//! 安全边界：
//! - 全程只读解析，不执行宏、不解析外部关系（`word/_rels` 中的远程链接一律忽略）、不联网；
//! - 不接受路径参数，只接受调用方读入内存的字节，因此不存在目录穿越面；
//! - 对损坏 / 加密 / 旧版 `.doc` / 纯图片文档分别给出可区分的错误码，便于前端给出准确提示。

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use serde::Serialize;
use std::io::{Cursor, Read};
use std::sync::{Arc, LazyLock};
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::time::timeout;

/// 单个 DOCX 允许的最大字节数（压缩后）。正文说明书通常在数百 KB 量级，16 MB 已很宽裕。
pub const MAX_DOCX_FILE_BYTES: usize = 16 * 1024 * 1024;

/// 正文 XML 解压后的最大字节数。压缩比可达 20:1，必须在解压前就设防，否则一次
/// `read_to_end` 就可能把几十 MB 甚至上百 MB 的 XML 读进内存。
pub const MAX_DOCX_XML_BYTES: usize = 32 * 1024 * 1024;

const _: () = assert!(MAX_DOCX_XML_BYTES >= MAX_DOCX_FILE_BYTES);

/// 解析阶段保留的最大字符数。发送时还会再按更小的预算裁剪一次，
/// 这里留出余量是为了让同会话追问还能命中靠后的章节。
pub const MAX_DOCX_PARSE_CHARS: usize = 200_000;

/// 解析阶段保留的最大块数，防止用海量空段落撑爆内存。
pub const MAX_DOCX_BLOCKS: usize = 4_000;

/// 单个表格最多保留的行数，避免超大表格挤占正文预算。
pub const MAX_TABLE_ROWS: usize = 200;

const CFB_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

/// 同时解析的 Word 文档上限。大文档解析会占满一个阻塞线程，
/// 必须限流，否则连续拖入多份文档会把工作线程池耗尽并拖慢整个应用。
pub const MAX_CONCURRENT_DOCX_TASKS: usize = 2;
const DOCX_QUEUE_WAIT_MS: u64 = 800;

static DOCX_CONCURRENCY_SEMAPHORE: LazyLock<Arc<Semaphore>> =
  LazyLock::new(|| Arc::new(Semaphore::new(MAX_CONCURRENT_DOCX_TASKS)));

async fn acquire_docx_permit() -> Result<OwnedSemaphorePermit, DocxExtractError> {
  match timeout(
    Duration::from_millis(DOCX_QUEUE_WAIT_MS),
    Arc::clone(&DOCX_CONCURRENCY_SEMAPHORE).acquire_owned(),
  )
  .await
  {
    Ok(Ok(permit)) => Ok(permit),
    Ok(Err(_)) => Err(DocxExtractError::new(
      "internal",
      "本地文档解析调度器不可用，请稍后重试。",
    )),
    Err(_) => Err(DocxExtractError::new(
      "busy",
      "同时解析的 Word 文档过多，请等当前文档解析完成后再导入。",
    )),
  }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxBlock {
  /// heading | paragraph | table
  pub kind: String,
  /// 标题层级（仅 heading 有值，1 起）
  pub level: Option<u8>,
  /// 渲染后的文本；表格为 Markdown 管道表
  pub text: String,
  pub row_count: Option<usize>,
  pub col_count: Option<usize>,
  /// 表格被裁剪掉的行数（其余块为 0）
  pub dropped_rows: usize,
  /// 在文档中的 1 起顺序号
  pub order: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxExtractResult {
  pub file_name: String,
  /// 按文档顺序排列、且在预算内的块
  pub blocks: Vec<DocxBlock>,
  /// 由 blocks 拼出的纯文本正文（不含文件头与范围说明，由前端组装）
  pub plain_text: String,
  pub char_count: usize,
  /// 截断前的完整字符数
  pub total_char_count: usize,
  pub block_count: usize,
  pub total_block_count: usize,
  pub heading_count: usize,
  pub table_count: usize,
  pub truncated: bool,
  /// 触发截断的原因，便于界面与模型准确描述读取范围：
  /// `chars`（字符预算）/ `blocks`（块数上限）/ `table_rows`（表格行裁剪）
  pub truncation_reasons: Vec<String>,
  /// 截断时最后一个已覆盖标题的路径（从一级到当前级）
  pub last_heading_path: Vec<String>,
  /// 文档中检测到的图片/绘图对象数量（用于「只有图片」判定）
  pub drawing_count: usize,
  /// 没有任何文字、但存在图片
  pub image_only: bool,
  /// 表格因超长被裁掉的行数
  pub dropped_table_rows: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxExtractError {
  /// encrypted | legacy_doc | corrupt | invalid_xml | unsupported | too_large | empty | image_only | busy | internal
  pub code: String,
  pub message: String,
}

impl DocxExtractError {
  fn new(code: &str, message: impl Into<String>) -> Self {
    Self {
      code: code.to_string(),
      message: message.into(),
    }
  }
}

/// 容器类型判定结果
#[derive(Debug, PartialEq, Eq)]
enum ContainerKind {
  /// 标准 OOXML（zip）
  Zip,
  /// OLE 复合文档，且含 EncryptedPackage —— 加密的 docx
  EncryptedOoxml,
  /// OLE 复合文档，Word 97-2003 的 .doc
  LegacyDoc,
  Unknown,
}

fn detect_container(bytes: &[u8]) -> ContainerKind {
  if bytes.len() >= 4 && (&bytes[0..2] == b"PK") {
    return ContainerKind::Zip;
  }
  if bytes.len() >= 8 && bytes[0..8] == CFB_MAGIC {
    // 加密的 OOXML 会被包成 OLE 容器，其中目录项名为 EncryptedPackage（UTF-16LE）。
    if contains_utf16le(bytes, "EncryptedPackage") {
      return ContainerKind::EncryptedOoxml;
    }
    return ContainerKind::LegacyDoc;
  }
  ContainerKind::Unknown
}

/// 在字节流中按 UTF-16LE 查找 ASCII 字面量（OLE 目录项名以 UTF-16LE 存储）
fn contains_utf16le(haystack: &[u8], needle: &str) -> bool {
  let pattern: Vec<u8> = needle
    .encode_utf16()
    .flat_map(|u| u.to_le_bytes())
    .collect();
  if pattern.is_empty() || haystack.len() < pattern.len() {
    return false;
  }
  haystack
    .windows(pattern.len())
    .any(|window| window == pattern.as_slice())
}

// ---------------------------------------------------------------------------
// XML 解析
// ---------------------------------------------------------------------------

/// 段落/单元格内累积的文本
#[derive(Debug, Default)]
struct TextAcc {
  text: String,
  style: Option<String>,
  outline_level: Option<u8>,
}

impl TextAcc {
  fn push_str(&mut self, value: &str) {
    self.text.push_str(value);
  }
}

#[derive(Debug, Default)]
struct TableAcc {
  rows: Vec<Vec<String>>,
  current_row: Vec<String>,
  current_cell: String,
  dropped_rows: usize,
}

/// 从 `word/document.xml` 中提取有序块。
///
/// 采用单遍流式状态机，避免为整篇文档建树：DOCX 的正文层级很浅（body > p/tbl > tr > tc > p），
/// 只需跟踪「表格深度 / 段落栈 / 当前单元格」三类状态即可保证文档顺序。
struct DocumentParse {
  blocks: Vec<DocxBlock>,
  drawing_count: usize,
  dropped_table_rows: usize,
  block_budget_exceeded: bool,
}

/// 结构异常统一带上此前缀，便于命令层映射为 `invalid_xml` 而不是笼统的 `corrupt`
const INVALID_XML_PREFIX: &str = "INVALID_XML|";

fn invalid_xml(message: impl Into<String>) -> String {
  format!("{}{}", INVALID_XML_PREFIX, message.into())
}

/// 从 `word/document.xml` 中提取有序块。
///
/// 采用单遍流式状态机，避免为整篇文档建树：DOCX 的正文层级很浅（body > p/tbl > tr > tc > p），
/// 只需跟踪「表格深度 / 段落栈 / 当前单元格」三类状态即可保证文档顺序。
fn extract_blocks_from_document_xml(xml: &str) -> Result<DocumentParse, String> {
  use quick_xml::events::Event;
  use quick_xml::Reader;

  let mut reader = Reader::from_str(xml);
  // 截断的 XML、错配的结束标签、悬空实体都必须报错，不能静默当成「解析成功但内容较少」
  reader.config_mut().allow_dangling_amp = false;
  reader.config_mut().check_end_names = true;

  let mut blocks: Vec<DocxBlock> = Vec::new();
  let mut drawing_count = 0usize;
  let mut dropped_table_rows = 0usize;
  let mut block_budget_exceeded = false;
  // 结构完整性：截断 / 错根 / 未闭合都必须报错，不能返回「看似成功」的半篇文档
  let mut root_seen = false;
  let mut root_closed = false;
  let mut body_seen = false;
  let mut body_closed = false;

  let mut para_stack: Vec<TextAcc> = Vec::new();
  let mut table_stack: Vec<TableAcc> = Vec::new();
  // 需要在文本事件中忽略内容的深度（`w:instrText` / `w:delText`）
  let mut skip_text_depth = 0usize;
  // 当前正在读取 `w:t` 文本
  let mut in_text_run = false;

  loop {
    let event = reader
      .read_event()
      .map_err(|err| invalid_xml(format!("文档 XML 结构损坏或已被截断：{err}")))?;

    match event {
      Event::Start(ref e) | Event::Empty(ref e) => {
        let is_empty_tag = matches!(event, Event::Empty(_));
        let name = e.local_name();
        let local = name.as_ref();

        if !is_empty_tag {
          if !root_seen {
            if local != "document" {
              return Err(invalid_xml(format!(
                "正文 XML 根节点异常（期望 w:document，实际 {local}）。"
              )));
            }
            root_seen = true;
          } else if local == "body" {
            body_seen = true;
          }
        }

        match local {
          "instrText" | "delText" => {
            if !is_empty_tag {
              skip_text_depth += 1;
            }
          }
          "drawing" | "pict" | "object" => {
            drawing_count += 1;
          }
          "p" => {
            if !is_empty_tag {
              para_stack.push(TextAcc::default());
            }
          }
          "pStyle" => {
            apply_attr(e, "val", |val| {
              if let Some(cur) = para_stack.last_mut() {
                cur.style = Some(val.to_string());
              }
            });
          }
          "outlineLvl" => {
            apply_attr(e, "val", |val| {
              if let Some(cur) = para_stack.last_mut()
                && let Ok(level) = val.parse::<u8>() {
                  cur.outline_level = Some(level.saturating_add(1));
                }
            });
          }
          "t" => {
            if skip_text_depth == 0 {
              in_text_run = true;
            }
          }
          "tab" => {
            if let Some(cur) = para_stack.last_mut() {
              cur.push_str("\t");
            }
          }
          "br" | "cr" => {
            if let Some(cur) = para_stack.last_mut() {
              cur.push_str("\n");
            }
          }
          "tbl" => {
            if !is_empty_tag {
              table_stack.push(TableAcc::default());
            }
          }
          "tr" => {
            if let Some(table) = table_stack.last_mut() {
              table.current_row.clear();
            }
          }
          "tc" => {
            if let Some(table) = table_stack.last_mut() {
              table.current_cell.clear();
            }
          }
          _ => {}
        }
      }

      Event::End(ref e) => {
        let name = e.local_name();
        match name.as_ref() {
          "body" => body_closed = true,
          "document" => root_closed = true,
          "instrText" | "delText" => {
            skip_text_depth = skip_text_depth.saturating_sub(1);
          }
          "t" => {
            in_text_run = false;
          }
          "p" => {
            let acc = para_stack.pop().unwrap_or_default();
            let text = normalize_inline(&acc.text);
            let heading_level = resolve_heading_level(&acc);
            if let Some(table) = table_stack.last_mut() {
              // 单元格内的段落：按行拼接
              if !text.is_empty() {
                if !table.current_cell.is_empty() {
                  table.current_cell.push('\n');
                }
                table.current_cell.push_str(&text);
              }
            } else if !text.is_empty() {
              if blocks.len() >= MAX_DOCX_BLOCKS {
                block_budget_exceeded = true;
              } else {
                blocks.push(DocxBlock {
                  kind: if heading_level.is_some() {
                    "heading".to_string()
                  } else {
                    "paragraph".to_string()
                  },
                  level: heading_level,
                  text,
                  row_count: None,
                  col_count: None,
                  dropped_rows: 0,
                  order: blocks.len() + 1,
                });
              }
            }
          }
          "tc" => {
            if let Some(table) = table_stack.last_mut() {
              let cell = normalize_cell(&table.current_cell);
              table.current_row.push(cell);
              table.current_cell.clear();
            }
          }
          "tr" => {
            if let Some(table) = table_stack.last_mut() {
              let row = std::mem::take(&mut table.current_row);
              if row.iter().any(|cell| !cell.trim().is_empty()) {
                if table.rows.len() < MAX_TABLE_ROWS {
                  table.rows.push(row);
                } else {
                  table.dropped_rows += 1;
                }
              }
            }
          }
          "tbl" => {
            if let Some(table) = table_stack.pop() {
              dropped_table_rows += table.dropped_rows;
              if !table.rows.is_empty() {
                let rendered = render_table(&table.rows);
                let col_count = table.rows.iter().map(|row| row.len()).max().unwrap_or(0);
                if blocks.len() >= MAX_DOCX_BLOCKS {
                  block_budget_exceeded = true;
                } else {
                  blocks.push(DocxBlock {
                    kind: "table".to_string(),
                    level: None,
                    text: rendered,
                    row_count: Some(table.rows.len()),
                    col_count: Some(col_count),
                    dropped_rows: table.dropped_rows,
                    order: blocks.len() + 1,
                  });
                }
              }
            }
          }
          _ => {}
        }
      }

      Event::Text(ref e) => {
        if in_text_run && skip_text_depth == 0
          && let Some(cur) = para_stack.last_mut() {
            cur.push_str(&e.xml10_content());
          }
      }

      Event::CData(ref e) => {
        if in_text_run && skip_text_depth == 0
          && let Some(cur) = para_stack.last_mut() {
            cur.push_str(&e.xml10_content());
          }
      }

      // quick-xml 0.42 把实体引用拆成独立事件，需要手动还原，否则 `&amp;` 会丢失
      Event::GeneralRef(ref e) => {
        if in_text_run && skip_text_depth == 0
          && let Some(cur) = para_stack.last_mut()
            && let Some(ch) = resolve_entity(e.xml10_content().as_ref()) {
              cur.push_str(&ch.to_string());
            }
      }

      Event::Eof => break,
      _ => {}
    }
  }

  if !root_seen || !root_closed || !body_seen || !body_closed {
    return Err(invalid_xml(
      "正文 XML 结构不完整（缺少 w:document / w:body 或未正常闭合），文件可能被截断或已损坏。",
    ));
  }
  if !para_stack.is_empty() || !table_stack.is_empty() || skip_text_depth > 0 || in_text_run {
    return Err(invalid_xml(
      "正文 XML 存在未闭合的段落、表格或文本节点，无法保证按文档顺序完整提取。",
    ));
  }

  Ok(DocumentParse {
    blocks,
    drawing_count,
    dropped_table_rows,
    block_budget_exceeded,
  })
}

#[allow(deprecated)]
fn apply_attr<F: FnOnce(&str)>(element: &quick_xml::events::BytesStart<'_>, local: &str, f: F) {
  for attr in element.attributes().flatten() {
    if attr.key.local_name().as_ref() == local {
      if let Ok(value) = attr.unescape_value() {
        f(value.as_ref());
      }
      return;
    }
  }
}

fn resolve_entity(raw: &str) -> Option<char> {
  if let Some(rest) = raw.strip_prefix('#') {
    let code = if let Some(hex) = rest.strip_prefix('x').or_else(|| rest.strip_prefix('X')) {
      u32::from_str_radix(hex, 16).ok()?
    } else {
      rest.parse::<u32>().ok()?
    };
    return char::from_u32(code);
  }
  match raw {
    "amp" => Some('&'),
    "lt" => Some('<'),
    "gt" => Some('>'),
    "quot" => Some('"'),
    "apos" => Some('\''),
    "nbsp" => Some('\u{00A0}'),
    _ => None,
  }
}

/// 段落内文本规整：合并多余空白、去掉行首尾空白，但保留显式换行。
fn normalize_inline(raw: &str) -> String {
  let mut out = String::with_capacity(raw.len());
  let mut last_was_space = false;
  for ch in raw.chars() {
    match ch {
      '\n' | '\t' => {
        out.push(ch);
        last_was_space = false;
      }
      ' ' | '\u{00A0}' | '\u{3000}' => {
        if !last_was_space {
          out.push(' ');
          last_was_space = true;
        }
      }
      _ => {
        out.push(ch);
        last_was_space = false;
      }
    }
  }
  out
    .lines()
    .map(|line| line.trim_end())
    .collect::<Vec<_>>()
    .join("\n")
    .trim()
    .to_string()
}

fn normalize_cell(raw: &str) -> String {
  normalize_inline(raw)
}

/// 依据 pStyle 名称或 outlineLvl 推断标题层级。
fn resolve_heading_level(acc: &TextAcc) -> Option<u8> {
  if let Some(style) = acc.style.as_deref() {
    let lowered = style.trim().to_ascii_lowercase().replace(' ', "");
    if lowered == "title" {
      return Some(1);
    }
    for prefix in ["heading", "标题"] {
      if let Some(rest) = lowered.strip_prefix(prefix)
        && let Ok(level) = rest.trim().parse::<u8>()
          && (1..=6).contains(&level) {
            return Some(level);
          }
    }
    // Word 内置样式名可能带连字符，如 heading-2
    if let Some(rest) = lowered.strip_prefix("heading-")
      && let Ok(level) = rest.trim().parse::<u8>()
        && (1..=6).contains(&level) {
          return Some(level);
        }
  }
  acc.outline_level.filter(|level| (1..=6).contains(level))
}

/// 把二维表格渲染成 Markdown 管道表，便于模型稳定理解列结构。
fn render_table(rows: &[Vec<String>]) -> String {
  let col_count = rows.iter().map(|row| row.len()).max().unwrap_or(0);
  if col_count == 0 {
    return String::new();
  }
  let mut lines: Vec<String> = Vec::with_capacity(rows.len() + 2);
  for (index, row) in rows.iter().enumerate() {
    let mut cells: Vec<String> = Vec::with_capacity(col_count);
    for col in 0..col_count {
      let raw = row.get(col).map(|s| s.as_str()).unwrap_or("");
      cells.push(escape_cell(raw));
    }
    lines.push(format!("| {} |", cells.join(" | ")));
    if index == 0 {
      lines.push(format!("| {} |", vec!["---"; col_count].join(" | ")));
    }
  }
  lines.join("\n")
}

fn escape_cell(raw: &str) -> String {
  raw.replace('\\', "\\\\")
    .replace('|', "\\|")
    .replace("\r\n", "\n")
    .replace('\n', "<br>")
    .trim()
    .to_string()
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

fn decode_base64_payload(payload: &str) -> Result<Vec<u8>, DocxExtractError> {
  let trimmed = payload.trim();
  // 兼容 `data:...;base64,xxx` 形式
  let pure = match trimmed.find(',') {
    Some(pos) if trimmed[..pos].contains("base64") => &trimmed[pos + 1..],
    _ => trimmed,
  };
  BASE64
    .decode(pure.as_bytes())
    .map_err(|_| DocxExtractError::new("corrupt", "文件内容不是有效的二进制数据，可能已损坏。"))
}

fn read_document_xml(reader: impl Read, declared: u64) -> Result<String, DocxExtractError> {
  if declared > MAX_DOCX_XML_BYTES as u64 {
    return Err(DocxExtractError::new(
      "too_large",
      format!(
        "文档正文解压后约 {:.1} MB，超过 {} MB 解析上限。请拆分文档后分次导入。",
        declared as f64 / (1024.0 * 1024.0),
        MAX_DOCX_XML_BYTES / (1024 * 1024)
      ),
    ));
  }

  // 即便声明值造假，读取也硬性截断在同一个上限，杜绝无界分配
  let mut raw: Vec<u8> = Vec::new();
  reader
    .take(MAX_DOCX_XML_BYTES as u64 + 1)
    .read_to_end(&mut raw)
    .map_err(|err| DocxExtractError::new("corrupt", format!("读取正文部件失败（{err}）。")))?;
  if raw.len() > MAX_DOCX_XML_BYTES {
    return Err(DocxExtractError::new(
      "too_large",
      format!(
        "文档正文解压后超过 {} MB 解析上限。请拆分文档后分次导入。",
        MAX_DOCX_XML_BYTES / (1024 * 1024)
      ),
    ));
  }

  String::from_utf8(raw).map_err(|_| {
    DocxExtractError::new("corrupt", "正文部件不是有效的 UTF-8 文本，文件可能已损坏。")
  })
}

/// 核心解析入口（纯函数，便于单元测试）
pub fn extract_docx_bytes(
  file_name: &str,
  bytes: &[u8],
) -> Result<DocxExtractResult, DocxExtractError> {
  let display_name = if file_name.trim().is_empty() {
    "document.docx".to_string()
  } else {
    file_name.trim().to_string()
  };

  if bytes.is_empty() {
    return Err(DocxExtractError::new("empty", "文件内容为空，无法解析。"));
  }
  if bytes.len() > MAX_DOCX_FILE_BYTES {
    return Err(DocxExtractError::new(
      "too_large",
      format!(
        "文件体积超过 {} MB 上限，请拆分后再导入。",
        MAX_DOCX_FILE_BYTES / (1024 * 1024)
      ),
    ));
  }

  let lower_name = display_name.to_ascii_lowercase();
  let declared_legacy = lower_name.ends_with(".doc") && !lower_name.ends_with(".docx");

  match detect_container(bytes) {
    ContainerKind::EncryptedOoxml => {
      return Err(DocxExtractError::new(
        "encrypted",
        "该文档已加密（设置了打开密码），本机无法读取。请先在 Word 中取消密码保护后再导入。",
      ));
    }
    ContainerKind::LegacyDoc => {
      return Err(DocxExtractError::new(
        "legacy_doc",
        "这是 Word 97-2003 的旧版 .doc 格式，暂不支持。请在 Word 中「另存为」.docx 后重新导入。",
      ));
    }
    ContainerKind::Unknown => {
      if declared_legacy {
        return Err(DocxExtractError::new(
          "legacy_doc",
          "这是 Word 97-2003 的旧版 .doc 格式，暂不支持。请在 Word 中「另存为」.docx 后重新导入。",
        ));
      }
      return Err(DocxExtractError::new(
        "corrupt",
        "无法识别该文件的内部结构，可能已损坏或不是真正的 Word 文档。",
      ));
    }
    ContainerKind::Zip => {}
  }

  let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|err| {
    DocxExtractError::new(
      "corrupt",
      format!("压缩包结构损坏，无法读取（{err}）。请尝试在 Word 中重新保存该文件。"),
    )
  })?;

  let document_xml = {
    let entry = archive.by_name("word/document.xml").map_err(|_| {
      DocxExtractError::new(
        "unsupported",
        "文件里没有正文部件（word/document.xml），可能不是 Word 文档，或属于其他 Office 格式。",
      )
    })?;

    let declared = entry.size();
    read_document_xml(entry, declared)?
  };

  let parsed = extract_blocks_from_document_xml(&document_xml).map_err(|err| {
    if let Some(message) = err.strip_prefix(INVALID_XML_PREFIX) {
      DocxExtractError::new("invalid_xml", message.to_string())
    } else {
      DocxExtractError::new("corrupt", err)
    }
  })?;
  let drawing_count = parsed.drawing_count;
  let dropped_table_rows = parsed.dropped_table_rows;
  let block_budget_exceeded = parsed.block_budget_exceeded;
  let all_blocks = parsed.blocks;

  let total_block_count = all_blocks.len();
  let total_char_count: usize = all_blocks.iter().map(|b| b.text.chars().count()).sum();

  // 按块边界裁剪；若单个块本身就超预算，就地按字符截断而不是整块放行
  let mut kept: Vec<DocxBlock> = Vec::new();
  let mut used = 0usize;
  let mut reasons: Vec<String> = Vec::new();
  if block_budget_exceeded {
    reasons.push("blocks".to_string());
  }
  for mut block in all_blocks.into_iter() {
    let block_chars = block.text.chars().count();
    if used + block_chars <= MAX_DOCX_PARSE_CHARS {
      used += block_chars;
      kept.push(block);
      continue;
    }
    let remaining = MAX_DOCX_PARSE_CHARS.saturating_sub(used);
    if remaining > 0 {
      block.text = truncate_chars(&block.text, remaining);
      used += remaining;
      kept.push(block);
    }
    if !reasons.iter().any(|r| r == "chars") {
      reasons.push("chars".to_string());
    }
    break;
  }
  if dropped_table_rows > 0 && !reasons.iter().any(|r| r == "table_rows") {
    reasons.push("table_rows".to_string());
  }

  let truncated = !reasons.is_empty();
  let plain_text = kept
    .iter()
    .map(render_block)
    .collect::<Vec<_>>()
    .join("\n\n");

  let heading_count = kept.iter().filter(|b| b.kind == "heading").count();
  let table_count = kept.iter().filter(|b| b.kind == "table").count();
  let last_heading_path = last_heading_path(&kept);

  let image_only = kept.is_empty() && drawing_count > 0;

  if kept.is_empty() && !image_only {
    return Err(DocxExtractError::new(
      "empty",
      "文档里没有可提取的文字内容。",
    ));
  }
  if image_only {
    return Err(DocxExtractError::new(
      "image_only",
      "该文档只包含图片，没有可提取的文字。请把文字版内容另存为 .docx，或直接把关键页截图作为图片附件发送。",
    ));
  }

  Ok(DocxExtractResult {
    file_name: display_name,
    char_count: used,
    total_char_count,
    block_count: kept.len(),
    total_block_count,
    heading_count,
    table_count,
    truncated,
    truncation_reasons: reasons,
    last_heading_path,
    drawing_count,
    image_only,
    dropped_table_rows,
    plain_text,
    blocks: kept,
  })
}

/// 按字符（非字节）截断，避免切碎多字节中文
fn truncate_chars(text: &str, limit: usize) -> String {
  if text.chars().count() <= limit {
    return text.to_string();
  }
  text.chars().take(limit).collect()
}

fn render_block(block: &DocxBlock) -> String {
  match block.kind.as_str() {
    "heading" => {
      let level = block.level.unwrap_or(1).clamp(1, 6) as usize;
      format!("{} {}", "#".repeat(level), block.text)
    }
    "table" => {
      let rows = block.row_count.unwrap_or(0);
      let cols = block.col_count.unwrap_or(0);
      format!("[表格 {} 行 × {} 列]\n{}", rows, cols, block.text)
    }
    _ => block.text.clone(),
  }
}

/// 取最后一个标题到根的路径，用于「提取到第几章」的范围说明
fn last_heading_path(blocks: &[DocxBlock]) -> Vec<String> {
  let mut stack: Vec<(u8, String)> = Vec::new();
  for block in blocks {
    if block.kind != "heading" {
      continue;
    }
    let level = block.level.unwrap_or(1).max(1);
    while let Some((last_level, _)) = stack.last() {
      if *last_level >= level {
        stack.pop();
      } else {
        break;
      }
    }
    stack.push((level, block.text.clone()));
  }
  stack.into_iter().map(|(_, text)| text).collect()
}

// ---------------------------------------------------------------------------
// Tauri 命令
// ---------------------------------------------------------------------------

/// 从调用方读入内存的 DOCX 字节解析正文。
///
/// 只接受字节而非路径：前端通过 `<input type=file>` 或拖放拿到 `File` 后读成 ArrayBuffer，
/// 因此渲染层无法借此命令读取磁盘上的任意文件。
///
/// base64 解码与 XML 解析都是 CPU 密集操作，放到 `spawn_blocking` 的受限后台任务里，
/// 避免阻塞 Tauri 的异步运行时（大文档解析期间界面仍可交互）。
#[tauri::command]
pub async fn docx_extract_attachment(
  file_name: String,
  file_bytes_base64: String,
) -> Result<DocxExtractResult, DocxExtractError> {
  // permit 在排队阶段获取后移入阻塞任务，任务真正结束才释放，确保后台并发有硬上限
  let permit = acquire_docx_permit().await?;
  tauri::async_runtime::spawn_blocking(move || {
    let _permit = permit;
    let bytes = decode_base64_payload(&file_bytes_base64)?;
    extract_docx_bytes(&file_name, &bytes)
  })
  .await
  .map_err(|err| DocxExtractError::new("internal", format!("解析任务异常终止：{err}")))?
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::Write;
  use zip::write::SimpleFileOptions;

  /// 构造一份最小可用的 DOCX（仅含 word/document.xml）
  fn build_docx(document_xml: &str) -> Vec<u8> {
    let mut buffer = Cursor::new(Vec::new());
    {
      let mut writer = zip::ZipWriter::new(&mut buffer);
      let options = SimpleFileOptions::default();
      writer.start_file("[Content_Types].xml", options).unwrap();
      writer
        .write_all(br#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#)
        .unwrap();
      writer.start_file("word/document.xml", options).unwrap();
      writer.write_all(document_xml.as_bytes()).unwrap();
      writer.finish().unwrap();
    }
    buffer.into_inner()
  }

  fn doc(body: &str) -> String {
    format!(
      r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{body}</w:body></w:document>"#
    )
  }

  #[test]
  fn extracts_headings_paragraphs_and_tables_in_document_order() {
    let xml = doc(concat!(
      r#"<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 概述</w:t></w:r></w:p>"#,
      r#"<w:p><w:r><w:t>这是正文第一段。</w:t></w:r></w:p>"#,
      r#"<w:tbl>"#,
      r#"<w:tr><w:tc><w:p><w:r><w:t>参数</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>类型</w:t></w:r></w:p></w:tc></w:tr>"#,
      r#"<w:tr><w:tc><w:p><w:r><w:t>timeout</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>number</w:t></w:r></w:p></w:tc></w:tr>"#,
      r#"</w:tbl>"#,
      r#"<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>1.1 背景</w:t></w:r></w:p>"#,
      r#"<w:p><w:r><w:t>第二段，含 &amp; 符号。</w:t></w:r></w:p>"#,
    ));

    let result = extract_docx_bytes("说明书.docx", &build_docx(&xml)).unwrap();
    let kinds: Vec<&str> = result.blocks.iter().map(|b| b.kind.as_str()).collect();
    assert_eq!(kinds, vec!["heading", "paragraph", "table", "heading", "paragraph"]);
    assert_eq!(result.blocks[0].level, Some(1));
    assert_eq!(result.blocks[3].level, Some(2));
    assert_eq!(result.blocks[2].row_count, Some(2));
    assert_eq!(result.blocks[2].col_count, Some(2));
    assert!(result.blocks[2].text.contains("| timeout | number |"));
    assert!(result.plain_text.contains("第一章 概述"));
    assert!(result.plain_text.contains("第二段，含 & 符号。"));
    assert_eq!(result.heading_count, 2);
    assert_eq!(result.table_count, 1);
    assert!(!result.truncated);
    assert_eq!(result.last_heading_path, vec!["第一章 概述", "1.1 背景"]);
  }

  #[test]
  fn table_cells_merge_multiple_paragraphs() {
    let xml = doc(concat!(
      r#"<w:tbl><w:tr><w:tc>"#,
      r#"<w:p><w:r><w:t>第一行</w:t></w:r></w:p>"#,
      r#"<w:p><w:r><w:t>第二行</w:t></w:r></w:p>"#,
      r#"</w:tc></w:tr></w:tbl>"#,
    ));
    let result = extract_docx_bytes("a.docx", &build_docx(&xml)).unwrap();
    assert_eq!(result.blocks[0].kind, "table");
    assert!(result.blocks[0].text.contains("第一行<br>第二行"));
  }

  #[test]
  fn ignores_deleted_text_and_field_instructions() {
    let xml = doc(concat!(
      r#"<w:p><w:r><w:t>保留</w:t></w:r>"#,
      r#"<w:del><w:r><w:delText>删除</w:delText></w:r></w:del>"#,
      r#"<w:r><w:instrText>PAGE</w:instrText></w:r></w:p>"#,
    ));
    let result = extract_docx_bytes("a.docx", &build_docx(&xml)).unwrap();
    assert_eq!(result.blocks[0].text, "保留");
  }

  #[test]
  fn truncates_on_block_boundary_and_reports_range() {
    let mut body = String::new();
    for index in 0..200 {
      body.push_str(&format!(
        r#"<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>小节 {index}</w:t></w:r></w:p>"#
      ));
      let filler = "内".repeat(2000);
      body.push_str(&format!(r#"<w:p><w:r><w:t>{filler}</w:t></w:r></w:p>"#));
    }
    let result = extract_docx_bytes("长文.docx", &build_docx(&doc(&body))).unwrap();
    assert!(result.truncated, "超长文档应标记截断");
    assert!(result.truncation_reasons.iter().any(|r| r == "chars"));
    assert!(result.block_count < result.total_block_count);
    assert!(result.char_count <= MAX_DOCX_PARSE_CHARS);
    assert!(!result.last_heading_path.is_empty());
  }

  #[test]
  fn oversized_single_paragraph_is_truncated_not_passed_through() {
    // 单个 30 万字的段落：旧实现会整块放行，绕过字符上限
    let huge = "巨".repeat(MAX_DOCX_PARSE_CHARS + 50_000);
    let xml = doc(&format!(r#"<w:p><w:r><w:t>{huge}</w:t></w:r></w:p>"#));
    let result = extract_docx_bytes("单段超长.docx", &build_docx(&xml)).unwrap();
    assert!(result.truncated);
    assert!(result.truncation_reasons.iter().any(|r| r == "chars"));
    assert!(result.char_count <= MAX_DOCX_PARSE_CHARS);
    assert_eq!(result.block_count, 1);
  }

  #[test]
  fn dropped_table_rows_are_counted_as_truncation() {
    let mut rows = String::new();
    for index in 0..(MAX_TABLE_ROWS + 25) {
      rows.push_str(&format!(
        r#"<w:tr><w:tc><w:p><w:r><w:t>行{index}</w:t></w:r></w:p></w:tc></w:tr>"#
      ));
    }
    let xml = doc(&format!(r#"<w:tbl>{rows}</w:tbl>"#));
    let result = extract_docx_bytes("大表格.docx", &build_docx(&xml)).unwrap();
    assert_eq!(result.dropped_table_rows, 25);
    assert!(result.truncated, "丢弃表格行必须计入截断状态");
    assert!(result.truncation_reasons.iter().any(|r| r == "table_rows"));
    assert_eq!(result.blocks[0].row_count, Some(MAX_TABLE_ROWS));
    assert_eq!(result.blocks[0].dropped_rows, 25);
  }

  #[test]
  fn rejects_oversized_declared_xml_before_reading() {
    struct Unreadable;
    impl Read for Unreadable {
      fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
        panic!("读取超限的正文部件前应先拒绝");
      }
    }

    let limit = MAX_DOCX_XML_BYTES as u64;
    let xml = "<w:document/>";
    assert_eq!(read_document_xml(xml.as_bytes(), limit).unwrap(), xml);
    assert_eq!(read_document_xml(Unreadable, limit + 1).unwrap_err().code, "too_large");
  }

  #[test]
  fn rejects_document_without_body() {
    let bytes = build_docx("<w:document/>");
    let result = extract_docx_bytes("小.docx", &bytes);
    assert!(result.is_err(), "缺少 body 的极简文档应报错而非 panic");
  }

  #[test]
  fn rejects_encrypted_ooxml_container() {
    let mut bytes = vec![0u8; 4096];
    bytes[..8].copy_from_slice(&CFB_MAGIC);
    let needle: Vec<u8> = "EncryptedPackage"
      .encode_utf16()
      .flat_map(|u| u.to_le_bytes())
      .collect();
    bytes[512..512 + needle.len()].copy_from_slice(&needle);
    let err = extract_docx_bytes("加密.docx", &bytes).unwrap_err();
    assert_eq!(err.code, "encrypted");
  }

  #[test]
  fn rejects_legacy_doc_container() {
    let mut bytes = vec![0u8; 2048];
    bytes[..8].copy_from_slice(&CFB_MAGIC);
    let needle: Vec<u8> = "WordDocument"
      .encode_utf16()
      .flat_map(|u| u.to_le_bytes())
      .collect();
    bytes[256..256 + needle.len()].copy_from_slice(&needle);
    let err = extract_docx_bytes("旧版.doc", &bytes).unwrap_err();
    assert_eq!(err.code, "legacy_doc");
  }

  #[test]
  fn rejects_corrupt_zip() {
    let err = extract_docx_bytes("坏.docx", b"PK\x03\x04not-a-real-zip").unwrap_err();
    assert_eq!(err.code, "corrupt");
  }

  #[test]
  fn rejects_zip_without_document_part() {
    let mut buffer = Cursor::new(Vec::new());
    {
      let mut writer = zip::ZipWriter::new(&mut buffer);
      writer
        .start_file("word/styles.xml", SimpleFileOptions::default())
        .unwrap();
      writer.write_all(b"<styles/>").unwrap();
      writer.finish().unwrap();
    }
    let err = extract_docx_bytes("其他.docx", &buffer.into_inner()).unwrap_err();
    assert_eq!(err.code, "unsupported");
  }

  #[test]
  fn rejects_image_only_document() {
    let xml = doc(r#"<w:p><w:r><w:drawing/></w:r></w:p>"#);
    let err = extract_docx_bytes("纯图.docx", &build_docx(&xml)).unwrap_err();
    assert_eq!(err.code, "image_only");
  }

  #[test]
  fn rejects_empty_document() {
    let xml = doc("");
    let err = extract_docx_bytes("空.docx", &build_docx(&xml)).unwrap_err();
    assert_eq!(err.code, "empty");
  }

  #[test]
  fn rejects_oversized_payload() {
    let bytes = vec![0u8; MAX_DOCX_FILE_BYTES + 1];
    let err = extract_docx_bytes("大.docx", &bytes).unwrap_err();
    assert_eq!(err.code, "too_large");
  }

  #[test]
  fn accepts_data_url_prefixed_base64() {
    let payload = format!("data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,{}", BASE64.encode(b"hello"));
    let decoded = decode_base64_payload(&payload).unwrap();
    assert_eq!(decoded, b"hello");
  }

  #[test]
  fn rejects_truncated_document_xml_instead_of_partial_success() {
    let full = doc(r#"<w:p><w:r><w:t>还没写完的文档</w:t></w:r></w:p>"#);
    let truncated = full
      .split("</w:body>")
      .next()
      .unwrap()
      .trim_end_matches('>')
      .to_string();
    let err = extract_docx_bytes("截断.docx", &build_docx(&truncated)).unwrap_err();
    assert_eq!(err.code, "invalid_xml");
    assert!(err.message.contains("截断") || err.message.contains("不完整"));
  }

  #[test]
  fn rejects_wrong_document_root() {
    let xml = r#"<?xml version="1.0"?><w:root xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>错根</w:t></w:r></w:p></w:body></w:root>"#;
    let err = extract_docx_bytes("错根.docx", &build_docx(xml)).unwrap_err();
    assert_eq!(err.code, "invalid_xml");
    assert!(err.message.contains("根节点"));
  }

  #[test]
  fn rejects_unclosed_paragraph() {
    let xml = r#"<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>未闭合</w:t></w:r></w:body></w:document>"#;
    let err = extract_docx_bytes("未闭合.docx", &build_docx(xml)).unwrap_err();
    assert_eq!(err.code, "invalid_xml");
  }

  #[tokio::test]
  async fn limits_concurrent_docx_parsing_slots() {
    let semaphore = Arc::clone(&DOCX_CONCURRENCY_SEMAPHORE);
    let first = Arc::clone(&semaphore).acquire_owned().await.unwrap();
    let second = Arc::clone(&semaphore).acquire_owned().await.unwrap();
    assert!(
      timeout(Duration::from_millis(80), Arc::clone(&semaphore).acquire_owned())
        .await
        .is_err(),
      "超过并发上限的第三个解析任务应被限流"
    );
    drop(first);
    let third = timeout(Duration::from_millis(300), semaphore.acquire_owned())
      .await
      .unwrap()
      .unwrap();
    assert_eq!(MAX_CONCURRENT_DOCX_TASKS, 2);
    drop(second);
    drop(third);
  }
}
