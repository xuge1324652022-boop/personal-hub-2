//! 识别游戏进程并计算游玩会话的开始、进行和结束状态。

use serde::{Deserialize, Serialize};

/// 格式化/标准化 Windows 文件路径（处理斜杠、引号、大小写与扩展路径前缀）
pub fn normalize_windows_path(p: &str) -> String {
  let clean = p.trim().trim_matches('"').trim().replace('/', "\\");
  let without_prefix = if let Some(stripped) = clean.strip_prefix(r"\\?\") {
    stripped.to_string()
  } else {
    clean
  };
  without_prefix.to_lowercase()
}

/// 核心检查：指定完整可执行文件路径的目标程序是否正在运行
/// 严格要求：
/// 1. 只有完整路径完全一致的进程才计为运行；
/// 2. 其他目录下的同名程序绝不得计入；
/// 3. 若拿不到真实进程路径（如权限不足或路径缺失），坚决返回 false（拿不到路径就不计）；
/// 4. 多个同路径进程同时运行只返回 true（调用方去重为单一会话）。
#[cfg(test)]
pub fn is_executable_running(target: Option<&str>) -> bool {
  let Some(target) = target else { return false; };
  running_paths(&[target]).contains(&normalize_windows_path(target))
}

#[cfg(windows)]
pub fn running_paths(paths: &[&str]) -> std::collections::HashSet<String> {
  let names: std::collections::HashSet<_> = paths.iter()
    .filter_map(|p| p.rsplit('\\').next()).filter(|p| !p.is_empty())
    .map(str::to_lowercase).collect();
  let mut matched = std::collections::HashSet::new();
  if names.is_empty() { return matched; }
  use windows::core::PWSTR;
  use windows::Win32::Foundation::CloseHandle;
  use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
    TH32CS_SNAPPROCESS,
  };
  use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT,
    PROCESS_QUERY_LIMITED_INFORMATION,
  };

  let Ok(snapshot) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
    return matched;
  };

  let mut entry = PROCESSENTRY32W {
    dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
    ..Default::default()
  };


  unsafe {
    if Process32FirstW(snapshot, &mut entry).is_ok() {
      loop {
        let exe_file = String::from_utf16_lossy(&entry.szExeFile);
        let trimmed_exe = exe_file.trim_matches('\0').trim().to_lowercase();

        // 仅当文件名一致时，才尝试深入查询完整路径
        if names.contains(&trimmed_exe)
          && let Ok(h_proc) =
            OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, entry.th32ProcessID)
          {
            let mut buf = [0u16; 1024];
            let mut size = buf.len() as u32;
            if QueryFullProcessImageNameW(
              h_proc,
              PROCESS_NAME_FORMAT(0),
              PWSTR(buf.as_mut_ptr()),
              &mut size,
            )
            .is_ok()
              && size > 0
            {
              let full_proc_path = String::from_utf16_lossy(&buf[..size as usize]);
              let clean_proc_path = normalize_windows_path(&full_proc_path);
              matched.insert(clean_proc_path);
            }
            let _ = CloseHandle(h_proc);
          }

        if Process32NextW(snapshot, &mut entry).is_err() {
          break;
        }
      }
    }
    let _ = CloseHandle(snapshot);
  }

  matched
}

#[cfg(not(windows))]
pub fn running_paths(_: &[&str]) -> std::collections::HashSet<String> { Default::default() }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveTrackingState {
  pub entry_id: String,
  pub process_name: String,
  pub executable_path: Option<String>,
  pub started_at: i64,
  pub last_heartbeat: i64,
  pub is_running: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletedTrackingSession {
  pub entry_id: String,
  pub started_at: i64,
  pub ended_at: i64,
  pub duration_seconds: i64,
}
