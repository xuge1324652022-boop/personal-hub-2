//! 内置 AI 办公助手 · 本地 Markdown 简报安全导出与打开服务
//! 严格限制在当前应用隔离数据目录下的 `office-briefs` 子目录内读写，杜绝目录穿越。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};



/// 单份简报最大字节数（2 MiB），防止异常输出写爆磁盘或回读 OOM。
pub const MAX_BRIEF_CONTENT_BYTES: usize = 2 * 1024 * 1024;

/// 仅在隔离测试环境下使用的单次导出故障注入开关（用于端到端验证“待办成功但简报导出失败 -> 单独重试导出”）
static FAIL_NEXT_BRIEF_EXPORT: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteBriefResult {
  pub file_path: String,
  pub file_name: String,
  pub bytes_written: usize,
  pub saved_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenBriefResult {
  pub opened: bool,
  pub launched_external: bool,
  pub file_path: String,
  pub bytes: usize,
  pub preview: String,
}

pub fn resolve_office_brief_dir_from_env(
  ph_local_app_data: Option<&str>,
  fallback_base: Option<PathBuf>,
) -> Result<PathBuf, String> {
  let root = if let Some(custom) = ph_local_app_data.map(str::trim).filter(|s| !s.is_empty()) {
    let custom_path = PathBuf::from(custom);
    let ends_with_pkg = custom_path
      .file_name()
      .and_then(|n| n.to_str())
      .is_some_and(|n| n.eq_ignore_ascii_case("com.personalhub.desktop"));
    if ends_with_pkg {
      custom_path
    } else {
      custom_path.join("com.personalhub.desktop")
    }
  } else if let Some(base) = fallback_base {
    base
  } else if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
    PathBuf::from(local_app).join("com.personalhub.desktop")
  } else {
    return Err("无法解析本地应用数据目录".to_string());
  };

  Ok(root.join("office-briefs"))
}

pub fn resolve_office_brief_dir(app: &AppHandle) -> Result<PathBuf, String> {
  if let Some(server_dir) = crate::cloud_server::data_dir() {
    return Ok(server_dir.join("office-briefs"));
  }
  let ph_env = std::env::var("PH_LOCALAPPDATA").ok();
  let app_dir = app.path().app_local_data_dir().ok();
  resolve_office_brief_dir_from_env(ph_env.as_deref(), app_dir)
}

fn is_windows_reserved_name(stem: &str) -> bool {
  matches!(
    stem.to_ascii_uppercase().as_str(),
    "CON" | "PRN" | "AUX" | "NUL"
      | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
      | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
  )
}

pub fn sanitize_brief_filename(raw_name: &str) -> Result<String, String> {
  let trimmed = raw_name.trim();
  if trimmed.is_empty() {
    return Err("简报文件名不能为空".to_string());
  }
  if trimmed.contains("..") || trimmed.contains('/') || trimmed.contains('\\') {
    return Err("非法简报文件名：禁止包含路径分隔符或上级目录引用".to_string());
  }

  let mut cleaned: String = trimmed
    .chars()
    .map(|ch| match ch {
      '<' | '>' | ':' | '"' | '|' | '?' | '*' | '&' | '%' | '^' | '!' | ';' | '\'' | '`' => '-',
      c if c.is_control() => '_',
      c => c,
    })
    .collect();

  cleaned = cleaned.trim_matches(|c: char| c == '.' || c.is_whitespace()).to_string();
  if cleaned.is_empty() {
    cleaned = "action-brief".to_string();
  }
  if !cleaned.to_lowercase().ends_with(".md") {
    cleaned.push_str(".md");
  }
  let stem = cleaned.split('.').next().unwrap_or("");
  if is_windows_reserved_name(stem) {
    return Err("非法简报文件名：禁止使用系统保留名称".to_string());
  }
  Ok(cleaned)
}

pub fn write_brief_to_dir(
  brief_dir: &Path,
  raw_file_name: &str,
  content: &str,
) -> Result<WriteBriefResult, String> {
  if FAIL_NEXT_BRIEF_EXPORT.swap(false, Ordering::SeqCst) {
    return Err("导出简报文件失败：目标目录写入受阻或磁盘暂不可写（请点击重试导出）".to_string());
  }

  if content.trim().is_empty() {
    return Err("简报正文不能为空".to_string());
  }
  if content.len() > MAX_BRIEF_CONTENT_BYTES {
    return Err(format!(
      "简报正文超出大小限制（最大 {} MB）",
      MAX_BRIEF_CONTENT_BYTES / (1024 * 1024)
    ));
  }

  let safe_name = sanitize_brief_filename(raw_file_name)?;
  std::fs::create_dir_all(brief_dir)
    .map_err(|e| format!("创建简报保存目录失败: {e}"))?;

  let target_path = brief_dir.join(&safe_name);
  let tmp_path = brief_dir.join(format!(
    "{}.tmp.{}.{}",
    safe_name,
    std::process::id(),
    uuid::Uuid::new_v4()
  ));

  if let Err(e) = std::fs::write(&tmp_path, content.as_bytes()) {
    let _ = std::fs::remove_file(&tmp_path);
    return Err(format!("写入简报临时文件失败: {e}"));
  }

  if let Err(rename_err) = std::fs::rename(&tmp_path, &target_path) {
    // Windows 下若目标已存在且句柄竞争，回退覆盖写后清理临时文件
    if std::fs::copy(&tmp_path, &target_path).is_err() {
      let _ = std::fs::remove_file(&tmp_path);
      return Err(format!("落盘简报文件失败: {rename_err}"));
    }
    let _ = std::fs::remove_file(&tmp_path);
  }

  let verify_bytes = std::fs::read(&target_path)
    .map_err(|e| format!("回读核验简报文件失败: {e}"))?;

  let canonical = std::fs::canonicalize(&target_path).unwrap_or(target_path);
  let clean_display = canonical
    .to_string_lossy()
    .strip_prefix(r"\\?\")
    .unwrap_or(&canonical.to_string_lossy())
    .to_string();

  Ok(WriteBriefResult {
    file_path: clean_display,
    file_name: safe_name,
    bytes_written: verify_bytes.len(),
    saved_at: chrono::Utc::now().to_rfc3339(),
  })
}

pub fn validate_and_read_brief(brief_dir: &Path, raw_file_path: &str) -> Result<(PathBuf, String, usize), String> {
  let candidate = PathBuf::from(raw_file_path.trim());
  if !candidate.exists() || !candidate.is_file() {
    return Err(format!("简报文件不存在或已被移除: {}", raw_file_path));
  }
  let is_md = candidate
    .extension()
    .and_then(|e| e.to_str())
    .is_some_and(|ext| ext.eq_ignore_ascii_case("md"));
  if !is_md {
    return Err("安全拦截：仅允许打开 .md 格式的行动简报文件".to_string());
  }

  std::fs::create_dir_all(brief_dir)
    .map_err(|e| format!("访问简报受管目录失败: {e}"))?;
  let canon_dir = std::fs::canonicalize(brief_dir)
    .map_err(|e| format!("规范化简报目录失败: {e}"))?;
  let canon_file = std::fs::canonicalize(&candidate)
    .map_err(|e| format!("规范化简报文件路径失败: {e}"))?;

  if !canon_file.starts_with(&canon_dir) {
    return Err("安全拦截：禁止打开受管简报目录之外的任意系统文件".to_string());
  }

  let content = std::fs::read_to_string(&canon_file)
    .map_err(|e| format!("读取简报文件失败: {e}"))?;
  let bytes = content.len();
  let preview: String = content.chars().take(240).collect();

  Ok((canon_file, preview, bytes))
}

fn is_brief_fault_injection_allowed() -> bool {
  cfg!(debug_assertions)
    || cfg!(test)
    || std::env::var("PH_HEADLESS_BRIEF_OPEN").as_deref() == Ok("1")
    || std::env::var("PH_ENABLE_BRIEF_FAULT_INJECTION").as_deref() == Ok("1")
}

#[tauri::command]
pub fn assistant_set_brief_export_fault(fail_next: bool) -> bool {
  if fail_next && !is_brief_fault_injection_allowed() {
    return false;
  }
  FAIL_NEXT_BRIEF_EXPORT.store(fail_next, Ordering::SeqCst);
  fail_next
}

#[tauri::command]
pub fn assistant_write_markdown_brief(
  app: AppHandle,
  file_name: String,
  content: String,
) -> Result<WriteBriefResult, String> {
  let brief_dir = resolve_office_brief_dir(&app)?;
  write_brief_to_dir(&brief_dir, &file_name, &content)
}

#[cfg(target_os = "windows")]
fn open_file_via_shell_execute(file_path: &str) -> Result<(), String> {
  use std::ffi::c_void;
  use std::ptr::{null, null_mut};

  #[link(name = "shell32")]
  unsafe extern "system" {
    fn ShellExecuteW(
      hwnd: *mut c_void,
      lp_operation: *const u16,
      lp_file: *const u16,
      lp_parameters: *const u16,
      lp_directory: *const u16,
      n_show_cmd: i32,
    ) -> isize;
  }

  const SW_SHOWNORMAL: i32 = 1;
  let verb: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
  let target: Vec<u16> = file_path.encode_utf16().chain(std::iter::once(0)).collect();
  let handle = unsafe {
    ShellExecuteW(
      null_mut(),
      verb.as_ptr(),
      target.as_ptr(),
      null(),
      null(),
      SW_SHOWNORMAL,
    )
  };
  if handle <= 32 {
    return Err(format!("调用系统程序打开简报失败（错误码 {handle}）"));
  }
  Ok(())
}

#[tauri::command]
pub fn assistant_open_markdown_brief(
  app: AppHandle,
  file_path: String,
  verify_only: Option<bool>,
) -> Result<OpenBriefResult, String> {
  let brief_dir = resolve_office_brief_dir(&app)?;
  let (canon_file, preview, bytes) = validate_and_read_brief(&brief_dir, &file_path)?;
  let clean_path = canon_file
    .to_string_lossy()
    .strip_prefix(r"\\?\")
    .unwrap_or(&canon_file.to_string_lossy())
    .to_string();

  let headless = verify_only.unwrap_or(false)
    || std::env::var("PH_HEADLESS_BRIEF_OPEN").as_deref() == Ok("1");

  let mut launched_external = false;
  if !headless {
    #[cfg(target_os = "windows")]
    {
      open_file_via_shell_execute(&clean_path)?;
      launched_external = true;
    }
    #[cfg(not(target_os = "windows"))]
    {
      std::process::Command::new("xdg-open")
        .arg(&clean_path)
        .spawn()
        .map_err(|e| format!("打开简报失败: {e}"))?;
      launched_external = true;
    }
  }

  Ok(OpenBriefResult {
    opened: true,
    launched_external,
    file_path: clean_path,
    bytes,
    preview,
  })
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn test_brief_write_fault_injection_and_path_traversal_guard() {
    let tmp = std::env::temp_dir().join(format!("ph_brief_test_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let dir = resolve_office_brief_dir_from_env(tmp.to_str(), None).unwrap();

    // 1. 拒绝目录穿越文件名并清洗 shell 特殊元字符
    assert!(sanitize_brief_filename("../evil.md").is_err());
    assert!(sanitize_brief_filename(r"sub\evil.md").is_err());
    let sanitized_meta = sanitize_brief_filename("note&calc%PATH%^!;.md").unwrap();
    assert!(!sanitized_meta.contains('&') && !sanitized_meta.contains('%') && !sanitized_meta.contains('^') && !sanitized_meta.contains('!'));

    // 2. 模拟单次导出失败后重试成功
    assistant_set_brief_export_fault(true);
    let fail_res = write_brief_to_dir(&dir, "weekly-sync-brief", "# 会议行动简报\n- 待办 1");
    assert!(fail_res.is_err());

    let ok_res = write_brief_to_dir(&dir, "weekly-sync-brief", "# 会议行动简报\n- 待办 1")
      .expect("重试导出简报应当成功");
    assert_eq!(ok_res.file_name, "weekly-sync-brief.md");
    assert!(ok_res.bytes_written > 10);

    // 3. 校验可读回且拦截外部路径
    let (_, preview, _) = validate_and_read_brief(&dir, &ok_res.file_path).unwrap();
    assert!(preview.contains("会议行动简报"));

    let outside = tmp.join("outside.md");
    std::fs::write(&outside, "outside").unwrap();
    assert!(validate_and_read_brief(&dir, outside.to_str().unwrap()).is_err());

    let _ = std::fs::remove_dir_all(&tmp);
  }
}
