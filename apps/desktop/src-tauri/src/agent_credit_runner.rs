//! Windows 独立隐藏桌面与 Job Object 后台运行器。
//!
//! 用于在不向用户当前交互桌面弹出窗口、不抢占焦点、不遗留后台驻留子进程的前提下，
//! 启动经签名校验的官方客户端并等待其自动刷新本机记录，随后彻底关闭并销毁桌面。

use std::path::Path;
use std::time::Duration;

/// 判断同名或同路径进程当前是否已在运行。
/// 任一匹配即返回 true，避免干扰用户已打开的客户端或触发单实例锁弹窗。
#[cfg(windows)]
pub(super) fn is_executable_running(target: &Path) -> Result<bool, String> {
  use windows::core::PWSTR;
  use windows::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
  use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
  };
  use windows::Win32::System::Threading::{
    GetExitCodeProcess, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT,
    PROCESS_QUERY_LIMITED_INFORMATION,
  };

  let target_name = target
    .file_name()
    .and_then(|name| name.to_str())
    .map(|name| name.to_ascii_lowercase())
    .ok_or_else(|| "无法解析目标程序文件名".to_string())?;
  let target_norm = target
    .canonicalize()
    .unwrap_or_else(|_| target.to_path_buf())
    .to_string_lossy()
    .trim_start_matches(r"\\?\")
    .to_ascii_lowercase();

  let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }
    .map_err(|e| format!("无法枚举本机进程：{e}"))?;
  struct HandleGuard(windows::Win32::Foundation::HANDLE);
  impl Drop for HandleGuard {
    fn drop(&mut self) {
      unsafe {
        let _ = CloseHandle(self.0);
      }
    }
  }
  let _guard = HandleGuard(snapshot);

  let mut entry = PROCESSENTRY32W {
    dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
    ..Default::default()
  };
  if unsafe { Process32FirstW(snapshot, &mut entry) }.is_err() {
    return Ok(false);
  }
  loop {
    let end = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
    let exe_name = String::from_utf16_lossy(&entry.szExeFile[..end]).to_ascii_lowercase();
    let name_matched = exe_name == target_name;
    match unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, entry.th32ProcessID) } {
      Ok(proc_handle) => {
        let _proc_guard = HandleGuard(proc_handle);
        let mut code = 0u32;
        // 忽略已退出但尚未从系统进程快照中摘除的瞬态僵尸条目。
        let still_active = unsafe { GetExitCodeProcess(proc_handle, &mut code) }
          .map(|_| code == STILL_ACTIVE.0 as u32)
          .unwrap_or(true);
        if still_active {
          if name_matched {
            return Ok(true);
          }
          let mut buf = [0u16; 1024];
          let mut size = buf.len() as u32;
          if unsafe {
            QueryFullProcessImageNameW(
              proc_handle,
              PROCESS_NAME_FORMAT(0),
              PWSTR(buf.as_mut_ptr()),
              &mut size,
            )
          }
          .is_ok()
            && size > 0
          {
            let full = String::from_utf16_lossy(&buf[..size as usize])
              .trim_start_matches(r"\\?\")
              .to_ascii_lowercase();
            if full == target_norm {
              return Ok(true);
            }
          }
        }
      }
      Err(_) if name_matched => return Ok(true), // 无法打开同名进程时保守视为运行中，保护用户会话。
      Err(_) => {}
    }
    if unsafe { Process32NextW(snapshot, &mut entry) }.is_err() {
      break;
    }
  }
  Ok(false)
}

#[cfg(windows)]
pub(super) fn wait_until_executable_exited(target: &Path, timeout: Duration) -> bool {
  let deadline = std::time::Instant::now() + timeout;
  loop {
    if !is_executable_running(target).unwrap_or(false) {
      return true;
    }
    if std::time::Instant::now() >= deadline {
      return false;
    }
    std::thread::sleep(Duration::from_millis(120));
  }
}

#[cfg(not(windows))]
pub(super) fn is_executable_running(_: &Path) -> Result<bool, String> {
  Ok(false)
}

#[cfg(any(windows, test))]
pub(super) fn build_sanitized_env_block<I, K, V>(vars: I) -> Vec<u16>
where
  I: IntoIterator<Item = (K, V)>,
  K: AsRef<std::ffi::OsStr>,
  V: AsRef<std::ffi::OsStr>,
{
  let mut pairs: Vec<(String, String)> = vars
    .into_iter()
    .filter(|(k, _)| !crate::agent_installation::is_app_secret_env_key(k.as_ref()))
    .map(|(k, v)| (k.as_ref().to_string_lossy().into_owned(), v.as_ref().to_string_lossy().into_owned()))
    .filter(|(k, v)| !k.is_empty() && !k.contains(['\0', '=']) && !v.contains('\0'))
    .collect();
  // Windows CREATE_UNICODE_ENVIRONMENT 要求按变量名 ASCII 大小写不敏感升序排列。
  pairs.sort_by(|a, b| a.0.to_ascii_uppercase().cmp(&b.0.to_ascii_uppercase()));
  let mut block = Vec::new();
  for (k, v) in pairs {
    block.extend(k.encode_utf16());
    block.push(b'=' as u16);
    block.extend(v.encode_utf16());
    block.push(0);
  }
  if block.is_empty() {
    block.push(0);
  }
  block.push(0);
  block
}

#[cfg(windows)]
fn to_wide_null(text: &str) -> Vec<u16> {
  text.encode_utf16().chain(Some(0)).collect()
}

#[cfg(windows)]
fn quote_command_line(exe: &Path) -> String {
  let clean = exe.to_string_lossy();
  let clean = clean.strip_prefix(r"\\?\").unwrap_or(&clean);
  format!("\"{clean}\"")
}

#[cfg(windows)]
pub(super) struct ShutdownReport {
  pub clean_exit: bool,
  pub remaining_processes: u32,
}

#[cfg(windows)]
pub(super) struct HiddenDesktopProcess {
  desktop: windows::Win32::System::StationsAndDesktops::HDESK,
  job: windows::Win32::Foundation::HANDLE,
  process: windows::Win32::Foundation::HANDLE,
  thread: windows::Win32::Foundation::HANDLE,
  closed: bool,
}

// 句柄均由本结构体独占并在后台同步任务中单线程持有与释放。
#[cfg(windows)]
unsafe impl Send for HiddenDesktopProcess {}

#[cfg(windows)]
impl HiddenDesktopProcess {
  pub(super) fn spawn(exe: &Path) -> Result<Self, String> {
    use std::ffi::c_void;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
      AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
      SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
      JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::StationsAndDesktops::{
      CloseDesktop, CreateDesktopW, DESKTOP_CONTROL_FLAGS, HDESK,
    };
    use windows::Win32::System::Threading::{
      CreateProcessW, ResumeThread, TerminateProcess, CREATE_SUSPENDED,
      CREATE_UNICODE_ENVIRONMENT, PROCESS_INFORMATION, STARTF_USESHOWWINDOW, STARTUPINFOW,
    };
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    let clean_exe_str = exe.to_string_lossy();
    let clean_exe_str = clean_exe_str.strip_prefix(r"\\?\").unwrap_or(&clean_exe_str);
    let clean_exe = Path::new(clean_exe_str);

    let desktop_name = format!("PH_CreditSync_{}", uuid::Uuid::new_v4().simple());
    let mut desktop_name_w = to_wide_null(&desktop_name);
    // 标准桌面访问掩码（DESKTOP_READOBJECTS..DESKTOP_SWITCHDESKTOP | STANDARD_RIGHTS_REQUIRED），绝不调用 SwitchDesktop。
    const DESKTOP_ALL: u32 = 0x000F_01FF;
    let desktop: HDESK = unsafe {
      CreateDesktopW(
        PCWSTR(desktop_name_w.as_ptr()),
        PCWSTR::null(),
        None,
        DESKTOP_CONTROL_FLAGS(0),
        DESKTOP_ALL,
        None,
      )
    }
    .map_err(|e| format!("创建独立隐藏桌面失败：{e}"))?;

    let job: HANDLE = match unsafe { CreateJobObjectW(None, PCWSTR::null()) } {
      Ok(handle) => handle,
      Err(e) => {
        unsafe {
          let _ = CloseDesktop(desktop);
        }
        return Err(format!("创建进程管控 Job 对象失败：{e}"));
      }
    };

    let mut limit = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if let Err(e) = unsafe {
      SetInformationJobObject(
        job,
        JobObjectExtendedLimitInformation,
        (&limit as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast::<c_void>(),
        std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
      )
    } {
      unsafe {
        let _ = CloseHandle(job);
        let _ = CloseDesktop(desktop);
      }
      return Err(format!("配置进程管控策略失败：{e}"));
    }

    let app_w = to_wide_null(clean_exe_str);
    let mut cmd_w = to_wide_null(&quote_command_line(clean_exe));
    let work_dir_w = clean_exe
      .parent()
      .map(|dir| to_wide_null(&dir.to_string_lossy()));
    let env_block = build_sanitized_env_block(std::env::vars_os());

    let mut startup = STARTUPINFOW {
      cb: std::mem::size_of::<STARTUPINFOW>() as u32,
      lpDesktop: PWSTR(desktop_name_w.as_mut_ptr()),
      dwFlags: STARTF_USESHOWWINDOW,
      wShowWindow: SW_HIDE.0 as u16,
      ..Default::default()
    };
    let mut proc_info = PROCESS_INFORMATION::default();

    let created = unsafe {
      CreateProcessW(
        PCWSTR(app_w.as_ptr()),
        Some(PWSTR(cmd_w.as_mut_ptr())),
        None,
        None,
        false,
        CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT,
        Some(env_block.as_ptr().cast::<c_void>()),
        work_dir_w
          .as_ref()
          .map_or(PCWSTR::null(), |dir| PCWSTR(dir.as_ptr())),
        &mut startup,
        &mut proc_info,
      )
    };
    if let Err(e) = created {
      unsafe {
        let _ = CloseHandle(job);
        let _ = CloseDesktop(desktop);
      }
      return Err(format!("后台启动官方客户端失败：{e}"));
    }

    if let Err(e) = unsafe { AssignProcessToJobObject(job, proc_info.hProcess) } {
      unsafe {
        let _ = TerminateProcess(proc_info.hProcess, 1);
        let _ = CloseHandle(proc_info.hThread);
        let _ = CloseHandle(proc_info.hProcess);
        let _ = CloseHandle(job);
        let _ = CloseDesktop(desktop);
      }
      return Err(format!("绑定进程管控 Job 失败（已中止启动）：{e}"));
    }

    let resume = unsafe { ResumeThread(proc_info.hThread) };
    if resume == u32::MAX {
      let err = windows::core::Error::from_thread();
      unsafe {
        let _ = TerminateProcess(proc_info.hProcess, 1);
        let _ = CloseHandle(proc_info.hThread);
        let _ = CloseHandle(proc_info.hProcess);
        let _ = CloseHandle(job);
        let _ = CloseDesktop(desktop);
      }
      return Err(format!("恢复后台进程执行失败：{err}"));
    }

    Ok(Self {
      desktop,
      job,
      process: proc_info.hProcess,
      thread: proc_info.hThread,
      closed: false,
    })
  }

  pub(super) fn active_process_count(&self) -> u32 {
    if self.closed {
      return 0;
    }
    query_active_processes(self.job)
  }

  pub(super) fn is_alive(&self) -> bool {
    self.active_process_count() > 0
  }

  pub(super) fn exit_code(&self) -> Option<u32> {
    use windows::Win32::Foundation::STILL_ACTIVE;
    use windows::Win32::System::Threading::GetExitCodeProcess;
    if self.closed {
      return None;
    }
    let mut code = 0u32;
    if unsafe { GetExitCodeProcess(self.process, &mut code) }.is_ok()
      && code != STILL_ACTIVE.0 as u32
    {
      Some(code)
    } else {
      None
    }
  }

  pub(super) fn shutdown(&mut self) -> ShutdownReport {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, WPARAM};
    use windows::Win32::System::JobObjects::TerminateJobObject;
    use windows::Win32::System::StationsAndDesktops::{CloseDesktop, EnumDesktopWindows};
    use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};

    if self.closed {
      return ShutdownReport {
        clean_exit: true,
        remaining_processes: 0,
      };
    }

    unsafe extern "system" fn post_close(hwnd: HWND, _: LPARAM) -> BOOL {
      unsafe {
        let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
      }
      BOOL(1)
    }

    // 1. 先向专属隐藏桌面内窗口发 WM_CLOSE，给客户端 3 秒优雅落盘并退出。
    unsafe {
      let _ = EnumDesktopWindows(Some(self.desktop), Some(post_close), LPARAM(0));
    }
    let mut exited = wait_until_job_empty(self.job, Duration::from_secs(3));

    // 2. 若仍有窗口最小化驻留或子进程未退，强制终止整个 Job 进程树。
    if !exited {
      unsafe {
        let _ = TerminateJobObject(self.job, 0);
      }
      exited = wait_until_job_empty(self.job, Duration::from_secs(4));
    }
    let remaining = if exited { 0 } else { query_active_processes(self.job) };
    self.closed = true;

    unsafe {
      let _ = CloseHandle(self.thread);
      let _ = CloseHandle(self.process);
      let _ = CloseHandle(self.job);
    }

    // 等待内核回收进程桌面引用后销毁临时桌面。
    for _ in 0..10 {
      if unsafe { CloseDesktop(self.desktop) }.is_ok() {
        break;
      }
      std::thread::sleep(Duration::from_millis(100));
    }

    ShutdownReport {
      clean_exit: remaining == 0,
      remaining_processes: remaining,
    }
  }
}

#[cfg(windows)]
fn query_active_processes(job: windows::Win32::Foundation::HANDLE) -> u32 {
  use std::ffi::c_void;
  use windows::Win32::System::JobObjects::{
    JobObjectBasicAccountingInformation, QueryInformationJobObject,
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
  };
  let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
  let ok = unsafe {
    QueryInformationJobObject(
      Some(job),
      JobObjectBasicAccountingInformation,
      (&mut info as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast::<c_void>(),
      std::mem::size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
      None,
    )
  };
  if ok.is_ok() {
    info.ActiveProcesses
  } else {
    0
  }
}

#[cfg(windows)]
fn wait_until_job_empty(job: windows::Win32::Foundation::HANDLE, timeout: Duration) -> bool {
  let deadline = std::time::Instant::now() + timeout;
  loop {
    if query_active_processes(job) == 0 {
      return true;
    }
    if std::time::Instant::now() >= deadline {
      return false;
    }
    std::thread::sleep(Duration::from_millis(120));
  }
}

#[cfg(windows)]
impl Drop for HiddenDesktopProcess {
  fn drop(&mut self) {
    if !self.closed {
      let _ = self.shutdown();
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn sanitized_env_block_strips_app_secrets_and_is_sorted() {
    let block = build_sanitized_env_block([
      ("z_key", "1"),
      ("SUPABASE_SERVICE_ROLE_KEY", "secret-val"),
      ("resend_api_key", "secret-2"),
      ("A_KEY", "2"),
      ("BAD=NAME", "3"),
    ]);
    assert!(block.ends_with(&[0, 0]));
    let text = String::from_utf16_lossy(&block[..block.len() - 2]);
    let entries: Vec<&str> = text.split('\0').collect();
    assert_eq!(entries, vec!["A_KEY=2", "z_key=1"]);
  }

  #[cfg(windows)]
  #[test]
  fn detects_current_running_executable_and_ignores_missing() {
    let current = std::env::current_exe().unwrap();
    assert!(is_executable_running(&current).unwrap());
    let missing = Path::new(r"C:\nonexistent\ph-definitely-not-running-9999.exe");
    assert!(!is_executable_running(missing).unwrap());
    assert!(wait_until_executable_exited(missing, Duration::from_millis(200)));
  }
}
