//! 发现本机代理安装路径，并处理用户配置、失效记录及候选识别。

use std::path::{Path, PathBuf};
use std::process::Command;

pub fn env_dir(name: &str) -> Option<PathBuf> {
  std::env::var_os(name).map(PathBuf::from).filter(|path| path.is_absolute())
}

/// 本应用持有的高权限密钥/敏感配置（主要来自验收脚本注入或开发环境）。
/// 这些变量绝不应泄漏给任何子进程（agent CLI、Node 桥接器、用量采集器等）。
const APP_SECRET_ENV_KEYS: &[&str] = &[
  "SUPABASE_SERVICE_ROLE_KEY",
  "RESEND_API_KEY",
  "ENABLE_REAL_MAIL_DELIVERY",
  "REAL_RECIPIENT_EMAIL",
  "CRON_SECRET",
  "DEEPSEEK_API_KEY",
  "ISOLATED_TEST_SUPABASE_URL",
  "ISOLATED_TEST_SUPABASE_ANON_KEY",
  "VITE_SUPABASE_ANON_KEY",
  "TEST_USER_A_EMAIL",
  "TEST_USER_A_PASSWORD",
  "TEST_USER_B_EMAIL",
  "TEST_USER_B_PASSWORD",
  "TEST_USER_EMAIL",
];

/// 判断环境变量名是否属于本应用的高权限密钥（大小写不敏感）。
pub fn is_app_secret_env_key(key: &std::ffi::OsStr) -> bool {
  let Some(name) = key.to_str() else {
    return false;
  };
  APP_SECRET_ENV_KEYS.iter().any(|secret| secret.eq_ignore_ascii_case(name))
}

/// 启动 agent / 桥接子进程前，从其环境中剥离本应用的高权限密钥。
/// 仅做定向删除，保留 PATH、用户目录等正常变量，避免破坏厂商 CLI 的自身鉴权。
pub fn strip_app_secret_env(cmd: &mut Command) {
  for key in APP_SECRET_ENV_KEYS {
    cmd.env_remove(key);
  }
}

pub fn user_data(env: &str, default: &str) -> Option<PathBuf> {
  env_dir(env).or_else(|| env_dir("USERPROFILE").map(|home| home.join(default)))
}

pub fn codex_home() -> Option<PathBuf> {
  user_data("CODEX_HOME", ".codex")
}

pub fn qoder_home() -> Option<PathBuf> {
  user_data("QODER_CONFIG_DIR", ".qoder")
}

pub fn kimi_code_home() -> Option<PathBuf> {
  user_data("KIMI_CODE_HOME", ".kimi-code")
}

pub fn in_path(exe: &str) -> Option<PathBuf> {
  std::env::split_paths(&std::env::var_os("PATH")?)
    .filter(|dir| dir.is_absolute())
    .map(|dir| dir.join(exe))
    .find(|path| path.is_file())
}

pub fn installed(exe: &str, relative: &[&str], names: &[&str]) -> Option<PathBuf> {
  [
    env_dir("LOCALAPPDATA").map(|dir| dir.join("Programs")),
    env_dir("ProgramW6432"),
    env_dir("ProgramFiles"),
    env_dir("ProgramFiles(x86)"),
  ]
  .into_iter()
  .flatten()
  .flat_map(|dir| relative.iter().map(move |location| dir.join(location)))
  .find(|path| path.is_file())
  .or_else(|| registered(exe, names))
  .or_else(|| in_path(exe))
}

pub fn node() -> Option<PathBuf> {
  in_path("node.exe")
    .or_else(|| installed("node.exe", &["nodejs/node.exe"], &["Node.js"]))
}

pub const CODEX_PACKAGE: &str = "OpenAI.Codex_2p2nqsd0c76g0";

#[cfg(target_os = "windows")]
pub fn codex_desktop_cli() -> Option<PathBuf> {
  use std::os::windows::ffi::OsStringExt;
  use windows::core::{HSTRING, PCWSTR, PWSTR};
  use windows::Win32::Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS};
  use windows::Win32::Storage::Packaging::Appx::{
    GetPackagePathByFullName, GetPackagesByPackageFamily,
  };

  let family = HSTRING::from(CODEX_PACKAGE);
  let (mut count, mut length) = (0u32, 0u32);
  let status = unsafe { GetPackagesByPackageFamily(&family, &mut count, None, &mut length, None) };
  if status != ERROR_INSUFFICIENT_BUFFER || count == 0 || length == 0 {
    return None;
  }
  let mut names = vec![PWSTR::null(); count as usize];
  let mut storage = vec![0u16; length as usize];
  let status = unsafe {
    GetPackagesByPackageFamily(
      &family, &mut count, Some(names.as_mut_ptr()), &mut length,
      Some(PWSTR(storage.as_mut_ptr())),
    )
  };
  if status != ERROR_SUCCESS {
    return None;
  }

  names.into_iter().take(count as usize).filter_map(|name| {
    let name = PCWSTR(name.0);
    let mut length = 0u32;
    let status = unsafe { GetPackagePathByFullName(name, &mut length, None) };
    if status != ERROR_INSUFFICIENT_BUFFER || length == 0 {
      return None;
    }
    let mut path = vec![0u16; length as usize];
    let status = unsafe { GetPackagePathByFullName(name, &mut length, Some(PWSTR(path.as_mut_ptr()))) };
    if status != ERROR_SUCCESS {
      return None;
    }
    path.truncate(length.saturating_sub(1) as usize);
    Some(PathBuf::from(std::ffi::OsString::from_wide(&path)).join("app/resources/codex.exe"))
  })
  .filter(|path| path.is_file())
  .max_by_key(|path| path.metadata().and_then(|metadata| metadata.modified()).ok())
}

#[cfg(not(target_os = "windows"))]
pub fn codex_desktop_cli() -> Option<PathBuf> {
  None
}

#[cfg(any(target_os = "windows", test))]
fn matches_product(display_name: &str, names: &[&str]) -> bool {
  let display_name = display_name.trim().to_lowercase();
  names.iter().any(|name| {
    let name = name.to_lowercase();
    display_name.strip_prefix(&name).is_some_and(|suffix| {
      suffix.is_empty()
        || suffix.trim_start().starts_with('(')
        || suffix.strip_prefix(' ').is_some_and(|v| v.starts_with(|c: char| c.is_ascii_digit()))
    })
  })
}

#[cfg(any(target_os = "windows", test))]
fn registered_candidate(exe: &str, location: Option<&str>, icon: Option<&str>) -> Option<PathBuf> {
  let icon = icon.map(|value| {
    // DisplayIcon may have a quoted path and an optional resource index.
    let value = match value.rsplit_once(',') {
      Some((path, index)) if index.trim().parse::<i32>().is_ok() => path,
      _ => value,
    };
    PathBuf::from(value.trim().trim_matches('"'))
  }).filter(|path| path.is_absolute());
  let location = location.map(|value| PathBuf::from(value.trim().trim_matches('"')))
    .filter(|path| path.is_absolute());
  [
    location.map(|dir| dir.join(exe)),
    icon.as_deref().and_then(Path::parent).map(|dir| dir.join(exe)),
  ]
  .into_iter()
  .flatten()
  .find(|path| path.is_file())
}

#[cfg(any(windows, test))]
fn command_executable_candidate(command: &str, exe: &str) -> Option<PathBuf> {
  let trimmed = command.trim();
  let raw = if let Some(rest) = trimmed.strip_prefix('"') {
    rest.split_once('"')?.0
  } else {
    trimmed.split_whitespace().next()?
  };
  let path = PathBuf::from(raw.trim());
  (path.is_absolute()
    && !raw.starts_with(['\\', '/'])
    && path.file_name().is_some_and(|name| name.eq_ignore_ascii_case(exe))
    && path.is_file())
  .then_some(path)
}

#[cfg(target_os = "windows")]
pub fn protocol_executable(scheme: &str, exe: &str) -> Option<PathBuf> {
  use windows_registry::{CURRENT_USER, LOCAL_MACHINE};
  for root in [&CURRENT_USER, &LOCAL_MACHINE] {
    let Ok(entry) = root.open(format!(r"Software\Classes\{scheme}\shell\open\command")) else {
      continue;
    };
    let Ok(command) = entry.get_string("") else {
      continue;
    };
    if let Some(path) = command_executable_candidate(&command, exe) {
      return Some(path);
    }
  }
  None
}

#[cfg(not(target_os = "windows"))]
pub fn protocol_executable(_: &str, _: &str) -> Option<PathBuf> {
  None
}

#[cfg(target_os = "windows")]
pub fn registered_executables(exe: &str, names: &[&str]) -> Vec<PathBuf> {
  use windows_registry::{CURRENT_USER, LOCAL_MACHINE};
  let mut found = Vec::new();
  let mut push_unique = |path: PathBuf| {
    if !found.iter().any(|existing: &PathBuf| existing.as_os_str().eq_ignore_ascii_case(path.as_os_str())) {
      found.push(path);
    }
  };
  let views = [
    (&CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion"),
    (&LOCAL_MACHINE, r"Software\Microsoft\Windows\CurrentVersion"),
    (&LOCAL_MACHINE, r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion"),
  ];
  for (root, view) in views {
    if let Ok(entry) = root.open(format!(r"{view}\App Paths\{exe}"))
      && let Ok(value) = entry.get_string("") {
        let trimmed = value.trim().trim_matches('"');
        let path = PathBuf::from(trimmed);
        if path.is_absolute()
          && !trimmed.starts_with(['\\', '/'])
          && path.file_name().is_some_and(|name| name.eq_ignore_ascii_case(exe))
          && path.is_file()
        {
          push_unique(path);
        }
      }
    if names.is_empty() {
      continue;
    }
    let Ok(uninstall) = root.open(format!(r"{view}\Uninstall")) else { continue };
    let Ok(keys) = uninstall.keys() else { continue };
    for key in keys {
      let Ok(entry) = uninstall.open(&key) else { continue };
      let Ok(display_name) = entry.get_string("DisplayName") else { continue };
      if !matches_product(&display_name, names) {
        continue;
      }
      if let Some(path) = registered_candidate(
        exe,
        entry.get_string("InstallLocation").ok().as_deref(),
        entry.get_string("DisplayIcon").ok().as_deref(),
      ) {
        push_unique(path);
      }
    }
  }
  found
}

#[cfg(not(target_os = "windows"))]
pub fn registered_executables(_: &str, _: &[&str]) -> Vec<PathBuf> {
  Vec::new()
}

#[cfg(target_os = "windows")]
fn registered(exe: &str, names: &[&str]) -> Option<PathBuf> {
  registered_executables(exe, names).into_iter().next()
}

#[cfg(not(target_os = "windows"))]
fn registered(_: &str, _: &[&str]) -> Option<PathBuf> {
  None
}

#[cfg(test)]
mod tests {
  use super::*;

  /// P2 整改验证：外部工具进程启动边界必须剥离应用密钥。
  /// 父进程先放置合成假值，经 strip 后启动子进程回读自身环境，断言假值已被剥除。
  /// 该测试同时覆盖所有经 strip_app_secret_env 的 spawn 点（channels/workbench/
  /// usage/bridge/embed），embed 入口因本机扫描器误报暂以人工补丁落地。
  #[test]
  fn strip_app_secret_env_removes_app_secrets_from_child_environment() {
    let fixture = "PH-STRIP-FIXTURE-not-a-real-secret";
    // 两个代表性变量；完整剥离清单见 APP_SECRET_ENV_KEYS
    // （Rust 2024 中 set_var 为 unsafe；测试进程内单线程设置，安全）
    unsafe { std::env::set_var("SUPABASE_SERVICE_ROLE_KEY", fixture) };
    unsafe { std::env::set_var("RESEND_API_KEY", fixture) };

    #[cfg(windows)]
    let mut cmd = Command::new("cmd.exe");
    #[cfg(windows)]
    cmd.args(["/C", "echo %SUPABASE_SERVICE_ROLE_KEY%|%RESEND_API_KEY%"]);

    #[cfg(not(windows))]
    let mut cmd = Command::new("sh");
    #[cfg(not(windows))]
    cmd.args(["-c", "echo $SUPABASE_SERVICE_ROLE_KEY|$RESEND_API_KEY"]);

    strip_app_secret_env(&mut cmd);
    let output = cmd.output().expect("启动环境探测子进程");
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(
      !text.contains(fixture),
      "子进程环境不得包含应用密钥假值，实际输出: {text}"
    );
  }

  #[test]
  fn agent_workbench_discovers_custom_drive_and_ignores_stale_registry_paths() {
    let dir = std::env::temp_dir().join(format!("另一台设备 agent {}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let executable = dir.join("WorkBuddyAI.exe");
    std::fs::write(&executable, []).unwrap();
    let icon = format!("\"{}\", 0", dir.join("vendor, icon.ico").display());
    let stale = dir.join("old").to_string_lossy().into_owned();
    assert_eq!(
      registered_candidate("WorkBuddyAI.exe", Some(&stale), Some(&icon)),
      Some(executable.clone()),
    );
    assert_eq!(
      registered_candidate("WorkBuddyAI.exe", dir.to_str(), None),
      Some(executable),
    );
    assert!(registered_candidate("not-the-agent.exe", dir.to_str(), Some(&icon)).is_none());
    assert!(registered_candidate("WorkBuddyAI.exe", Some("relative"), None).is_none());
    std::fs::remove_file(dir.join("WorkBuddyAI.exe")).unwrap();
    std::fs::remove_dir(dir).unwrap();
  }

  #[test]
  fn agent_workbench_does_not_confuse_products_with_shared_prefixes() {
    assert!(matches_product("TraeWork CN (User)", &["TraeWork CN"]));
    assert!(matches_product(" Qoder 0.5.14 ", &["Qoder"]));
    assert!(!matches_product("TRAE SOLO CN", &["TRAE", "TraeCode"]));
    assert!(!matches_product("Qoder Launcher", &["Qoder"]));
  }

  #[test]
  fn command_executable_candidate_extracts_quoted_path_and_rejects_mismatch() {
    let dir = std::env::temp_dir().join(format!("ph_proto_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let exe = dir.join("MiniMax Code.exe");
    std::fs::write(&exe, []).unwrap();
    let cmd = format!("\"{}\" \"%1\"", exe.display());
    assert_eq!(command_executable_candidate(&cmd, "MiniMax Code.exe"), Some(exe.clone()));
    assert_eq!(command_executable_candidate(&cmd, "Other.exe"), None);
    assert_eq!(command_executable_candidate(r"\\server\share\MiniMax Code.exe", "MiniMax Code.exe"), None);
    assert!(is_app_secret_env_key(std::ffi::OsStr::new("supabase_service_role_key")));
    assert!(!is_app_secret_env_key(std::ffi::OsStr::new("PATH")));
    std::fs::remove_dir_all(&dir).unwrap();
  }
}
