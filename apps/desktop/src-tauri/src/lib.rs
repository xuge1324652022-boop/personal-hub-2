//! 组装 Tauri 模块、桌面命令及窗口和应用生命周期。

pub mod credentials;
mod gaming_db;
mod gaming_steam;
mod gaming_xbox;
pub mod gaming_scanner;
pub mod gaming_tracker;
mod native_network;
mod cloud_server;
mod window_appearance;
mod oauth_loopback;
pub mod computer_use;
mod agent_installation;
pub mod agent_workbench;
pub mod password_vault;
mod local_data;
mod db_support;
mod dpapi;
mod process_support;
#[cfg(windows)]
mod windows_string;
pub mod portfolio_sync;
pub mod recovery_guard;
pub mod travel_db;
pub mod office_brief;
pub mod docx_extract;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{
  AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_window_state::{AppHandleExt, StateFlags, WindowExt};

const MAIN_WINDOW_LABEL: &str = "main";
const EXIT_WAKE_DELAY: Duration = Duration::from_millis(250);
const EXIT_FORCE_DELAY: Duration = Duration::from_millis(1500);
const RESPAWN_FORCE_DELAY: Duration = Duration::from_millis(1000);

/// 安全获取 std::sync::Mutex 守卫并在检测到锁中毒时自动恢复内部数据，
/// 杜绝任一后台线程 panic 后导致全局注册表永久瘫痪（P0-2 锁中毒 DoS 防护）。
pub fn lock_unpoisoned<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
  match mutex.lock() {
    Ok(guard) => guard,
    Err(poisoned) => {
      log::warn!("[mutex-recovery] 检测到 Mutex 锁中毒，已自动恢复底层状态以避免服务瘫痪");
      poisoned.into_inner()
    }
  }
}

/// 校验 Tauri 命令调用来源是否为应用主窗口（P1-3 敏感命令权限收紧）。
///
/// 与构建时注册的主窗口命令权限一起校验调用方 WebView 和应用来源。
fn trusted_origin(url: &tauri::Url) -> bool {
  url.username().is_empty() && url.password().is_none() && match (url.scheme(), url.host_str(), url.port()) {
    ("tauri", Some("localhost"), None) | ("http", Some("tauri.localhost"), None) => true,
    ("http", Some("localhost"), Some(5173)) => cfg!(debug_assertions),
    _ => false,
  }
}

pub fn ensure_main_window_origin(window: &tauri::WebviewWindow) -> Result<(), String> {
  if window.label() != MAIN_WINDOW_LABEL {
    return Err(format!(
      "敏感命令来源校验失败：调用方 webview '{}' 不是主窗口",
      window.label()
    ));
  }
  let url = window
    .url()
    .map_err(|_| "敏感命令来源校验失败：无法读取调用方 URL".to_string())?;
  let allowed_origin = trusted_origin(&url);
  if !allowed_origin {
    return Err(format!("敏感命令来源校验失败：不允许的来源 {}", url));
  }
  Ok(())
}

#[cfg(target_os = "windows")]
#[link(name = "user32")]
unsafe extern "system" {
  fn PostQuitMessage(n_exit_code: i32);
}

fn post_quit_message_on_current_thread() {
  #[cfg(target_os = "windows")]
  unsafe {
    PostQuitMessage(0);
  }
}

/// 协调主窗口关闭退出、异步资源清理与单实例二次唤起恢复
#[derive(Default)]
struct LifecycleCoordinator {
  shutdown_generation: AtomicU64,
  shutdown_armed: AtomicBool,
  recovering: AtomicBool,
  exit_committed: AtomicBool,
  respawn_initiated: AtomicBool,
}

impl LifecycleCoordinator {
  fn arm_shutdown(&self) -> u64 {
    self.recovering.store(false, Ordering::SeqCst);
    let generation = self.shutdown_generation.fetch_add(1, Ordering::SeqCst) + 1;
    self.shutdown_armed.store(true, Ordering::SeqCst);
    generation
  }

  fn disarm_and_begin_recovery(&self) {
    self.recovering.store(true, Ordering::SeqCst);
    self.shutdown_armed.store(false, Ordering::SeqCst);
    self.shutdown_generation.fetch_add(1, Ordering::SeqCst);
  }

  fn finish_recovery(&self) {
    self.recovering.store(false, Ordering::SeqCst);
  }

  fn is_shutdown_active(&self, generation: u64) -> bool {
    self.shutdown_armed.load(Ordering::SeqCst)
      && !self.recovering.load(Ordering::SeqCst)
      && self.shutdown_generation.load(Ordering::SeqCst) == generation
  }

  fn mark_exit_committed(&self) {
    self.exit_committed.store(true, Ordering::SeqCst);
  }

  fn is_exit_committed(&self) -> bool {
    self.exit_committed.load(Ordering::SeqCst)
  }

  fn is_recovering(&self) -> bool {
    self.recovering.load(Ordering::SeqCst)
  }

  fn try_begin_respawn(&self) -> bool {
    self
      .respawn_initiated
      .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
      .is_ok()
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RelaunchAction {
  /// 主窗口仍在且可正常操作，直接取消最小化/显示/聚焦
  FocusExistingWindow,
  /// 主窗口已销毁或句柄失效，且事件循环尚未锁定退出，原地重建主窗口
  RecreateMainWindow,
  /// 主窗口已销毁且事件循环已锁定退出，释放单实例锁并拉起新进程后退出残留进程
  SpawnFreshAfterClosingLock,
}

fn decide_relaunch_action(
  main_exists: bool,
  focus_succeeded: bool,
  exit_committed: bool,
) -> RelaunchAction {
  if main_exists && focus_succeeded {
    RelaunchAction::FocusExistingWindow
  } else if !exit_committed {
    RelaunchAction::RecreateMainWindow
  } else {
    RelaunchAction::SpawnFreshAfterClosingLock
  }
}

fn should_prevent_exit(
  exit_code: Option<i32>,
  is_recovering: bool,
  has_remaining_windows: bool,
) -> bool {
  exit_code.is_none() && (is_recovering || has_remaining_windows)
}

fn cancel_background_operations() {
  let cancelled_net = native_network::cancel_all_native_requests();
  let cancelled_oauth = oauth_loopback::cancel_all_loopback_listeners();
  let cancelled_cu = computer_use::cancel_all_computer_use_tasks();
  if cancelled_net > 0 || cancelled_oauth > 0 || cancelled_cu > 0 {
    log::info!(
      "[lifecycle] 已清理后台任务: network={}, oauth_loopback={}, computer_use={}",
      cancelled_net,
      cancelled_oauth,
      cancelled_cu
    );
  }
}

fn ensure_window_visible_and_focused(window: &WebviewWindow, focus: bool) -> bool {
  let mut ok = true;
  if window.is_minimized().unwrap_or(false) && window.unminimize().is_err() {
    ok = false;
  }
  if window.show().is_err() {
    ok = false;
  }
  if focus && window.set_focus().is_err() {
    ok = false;
  }
  ok
}

fn focus_existing_window(window: &WebviewWindow) -> bool {
  ensure_window_visible_and_focused(window, true)
}

fn window_state_restore_flags() -> StateFlags {
  StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED
}

fn restore_and_show_main_window(window: &WebviewWindow) {
  if let Err(error) = window.restore_state(window_state_restore_flags()) {
    log::warn!("[lifecycle] 恢复主窗口位置或尺寸失败: {error}");
  }
  if !ensure_window_visible_and_focused(window, true) {
    log::warn!("[lifecycle] 未能显示或聚焦主窗口");
  }
}

fn build_main_window_from_app(app: &AppHandle) -> Result<WebviewWindow, tauri::Error> {
  if let Some(cfg) = app
    .config()
    .app
    .windows
    .iter()
    .find(|w| w.label == MAIN_WINDOW_LABEL)
    .cloned()
  {
    let mut builder = WebviewWindowBuilder::from_config(app, &cfg)?.visible(false)
      // 外部页面只能经 open_external_https_url 打开，禁止应用内弹出新窗口。
      .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
    if let Some(dir) = cloud_server::data_dir() {
      let profile = serde_json::to_string(cloud_server::active().unwrap()).unwrap();
      builder = builder.data_directory(dir.join("webview")).initialization_script(format!(
        "Object.defineProperty(window,'__PH_SERVER__',{{value:Object.freeze({profile})}});"
      ));
    }
    builder.build()
  } else {
    WebviewWindowBuilder::new(app, MAIN_WINDOW_LABEL, WebviewUrl::App("index.html".into()))
      .title("Personal Hub")
      .inner_size(1200.0, 800.0)
      .min_inner_size(900.0, 600.0)
      .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
      .visible(false)
      .disable_drag_drop_handler()
      .build()
  }
}

fn spawn_detached_current_exe(forward_args: &[String]) -> std::io::Result<()> {
  let exe_path = std::env::current_exe()?;
  let mut cmd = std::process::Command::new(exe_path);
  if !forward_args.is_empty() {
    cmd.args(forward_args);
  }
  cmd.spawn().map(|_| ())
}

fn spawn_fresh_after_releasing_lock(
  app: &AppHandle,
  lifecycle: &Arc<LifecycleCoordinator>,
  forward_args: Vec<String>,
) {
  if !lifecycle.try_begin_respawn() {
    return;
  }

  let spawned = Arc::new(AtomicBool::new(false));
  let spawned_main = Arc::clone(&spawned);
  let args_main = forward_args.clone();
  let app_main = app.clone();

  let _ = app.run_on_main_thread(move || {
    if spawned_main
      .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
      .is_ok()
    {
      cancel_background_operations();
      tauri_plugin_single_instance::destroy(&app_main);
      if let Err(err) = spawn_detached_current_exe(&args_main) {
        log::error!("[lifecycle] 单实例退出恢复时重启新进程失败: {}", err);
      }
      app_main.exit(0);
      post_quit_message_on_current_thread();
    }
  });

  // 兜底线程：若主线程未能在 1s 内释放锁并拉起新进程，强制清理退出并发起重启
  let app_fb = app.clone();
  std::thread::spawn(move || {
    std::thread::sleep(RESPAWN_FORCE_DELAY);
    cancel_background_operations();
    if spawned
      .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
      .is_ok()
    {
      tauri_plugin_single_instance::destroy(&app_fb);
      let _ = spawn_detached_current_exe(&forward_args);
    }
    app_fb.cleanup_before_exit();
    std::process::exit(0);
  });
}

fn handle_second_instance(
  app: &AppHandle,
  lifecycle: &Arc<LifecycleCoordinator>,
  argv: Vec<String>,
) {
  let forward_args: Vec<String> = argv.into_iter().skip(1).collect();

  if let Some(existing) = app.get_webview_window(MAIN_WINDOW_LABEL)
    && focus_existing_window(&existing) {
      lifecycle.disarm_and_begin_recovery();
      lifecycle.finish_recovery();
      return;
    }

  let action = decide_relaunch_action(false, false, lifecycle.is_exit_committed());
  match action {
    RelaunchAction::FocusExistingWindow => {}
    RelaunchAction::RecreateMainWindow => {
      lifecycle.disarm_and_begin_recovery();
      let app_main = app.clone();
      let lifecycle_main = Arc::clone(lifecycle);
      let args_for_fallback = forward_args.clone();

      let schedule_res = app.run_on_main_thread(move || {
        if let Some(existing) = app_main.get_webview_window(MAIN_WINDOW_LABEL) {
          if focus_existing_window(&existing) {
            lifecycle_main.finish_recovery();
            return;
          }
          // 处于半销毁状态的旧句柄先请求彻底关闭，避免标签冲突
          let _ = existing.destroy();
        }

        if lifecycle_main.is_exit_committed() {
          spawn_fresh_after_releasing_lock(&app_main, &lifecycle_main, args_for_fallback);
          return;
        }

        match build_main_window_from_app(&app_main) {
          Ok(new_window) => {
            restore_and_show_main_window(&new_window);
            lifecycle_main.finish_recovery();
          }
          Err(err) => {
            log::warn!("[lifecycle] 原地重建 main 窗口失败，降级为重启新实例: {}", err);
            lifecycle_main.finish_recovery();
            spawn_fresh_after_releasing_lock(&app_main, &lifecycle_main, args_for_fallback);
          }
        }
      });

      if schedule_res.is_err() {
        lifecycle.finish_recovery();
        spawn_fresh_after_releasing_lock(app, lifecycle, forward_args);
      }
    }
    RelaunchAction::SpawnFreshAfterClosingLock => {
      spawn_fresh_after_releasing_lock(app, lifecycle, forward_args);
    }
  }
}

fn spawn_shutdown_watchdog(app: &AppHandle, lifecycle: &Arc<LifecycleCoordinator>) {
  let generation = lifecycle.arm_shutdown();
  let app_watch = app.clone();
  let lifecycle_watch = Arc::clone(lifecycle);

  std::thread::spawn(move || {
    std::thread::sleep(EXIT_WAKE_DELAY);
    if !lifecycle_watch.is_shutdown_active(generation) || !app_watch.webview_windows().is_empty() {
      return;
    }

    // 通过队列消息唤醒 Win32 GetMessageW 循环并投递 WM_QUIT，避免 RDW_INTERNALPAINT 丢失导致残留
    let app_wake = app_watch.clone();
    let _ = app_watch.run_on_main_thread(move || {
      app_wake.exit(0);
      post_quit_message_on_current_thread();
    });

    let remaining = EXIT_FORCE_DELAY.saturating_sub(EXIT_WAKE_DELAY);
    let step = Duration::from_millis(100);
    let mut waited = Duration::ZERO;
    while waited < remaining {
      std::thread::sleep(step);
      waited += step;
      if !lifecycle_watch.is_shutdown_active(generation) || !app_watch.webview_windows().is_empty() {
        return;
      }
    }

    // 兜底：若事件循环仍未正常退出，清理异步任务与单实例锁后结束进程
    cancel_background_operations();
    app_watch.cleanup_before_exit();
    std::process::exit(0);
  });
}

/// 解析路径的实际物理落盘目录，能够穿透 Windows 目录别名、8.3 短文件名、软链接与 NTFS 重解析点（Junction）。
/// 若自身或其存在的祖先目录无法成功被 canonicalize 解析真实物理设备路径，返回 None（无法确认落盘位置）。
pub fn resolve_canonical_path(path: &std::path::Path) -> Option<std::path::PathBuf> {
  if let Ok(canonical) = std::fs::canonicalize(path) {
    return Some(canonical);
  }

  // 若目标路径自身尚不存在，逐级向上寻找最近的存在祖先，解析真实落盘物理路径后再拼接相对路径
  let mut stack = Vec::new();
  let mut curr = path;
  while !curr.exists() {
    if let Some(name) = curr.file_name() {
      stack.push(name);
    }
    match curr.parent() {
      Some(p) if p != curr => curr = p,
      _ => break,
    }
  }

  // 必须能成功 canonicalize 存在的物理祖先，否则无法确认真实物理落盘路径，直接返回 None，绝不回退至未解析的原路径
  let mut base = std::fs::canonicalize(curr).ok()?;
  while let Some(segment) = stack.pop() {
    base.push(segment);
  }
  Some(base)
}

/// 将 canonical 路径剥离 \\?\ 前缀并归一化为小写 Windows 路径字符串
pub fn normalize_canonical_path_str(p: &std::path::Path) -> String {
  let s = p.to_string_lossy();
  let stripped = s.strip_prefix(r"\\?\").unwrap_or(&s);
  stripped.replace('/', "\\").trim_end_matches('\\').to_lowercase()
}

/// 仅在显式配置了多实例且指定了非生产隔离数据库目录时，才允许跳过单实例锁进行沙箱隔离测试；
/// 正式版与常规运行路径坚决保留单实例约束，防止绕过单实例锁导致多实例并发写库。
/// 关键防护：
/// 1. PH_ALLOW_MULTIPLE_INSTANCES 严格只接受 "1"，其它如 "true"/空串一律拒绝；
/// 2. 穿透 Windows 目录别名、8.3 短路径与重解析点（Junction）解析实际物理落盘路径；
/// 3. 若物理路径解析失败无法确认落盘位置，坚决保留单实例锁！
pub fn check_isolated_test_environment(
  allow_multi: Option<&str>,
  db_dir: Option<&str>,
  user_profile: Option<&str>,
) -> bool {
  // 严格只接受 "1"，不再接受 "true" 或其他模糊布尔值
  let is_multi = match allow_multi {
    Some(v) => v.trim() == "1",
    None => false,
  };
  if !is_multi {
    return false;
  }

  let target_dir_str = match db_dir {
    Some(v) if !v.trim().is_empty() => v.trim(),
    _ => return false,
  };

  let target_path = std::path::PathBuf::from(target_dir_str);
  let norm_target = target_dir_str.replace('/', "\\").trim_end_matches('\\').to_lowercase();

  // 1. 基础字符串快速匹配防护
  if let Some(profile) = user_profile {
    let prod_dir = std::path::PathBuf::from(profile)
      .join("AppData")
      .join("Local")
      .join("com.personalhub.desktop");
    let norm_prod = prod_dir
      .to_string_lossy()
      .replace('/', "\\")
      .trim_end_matches('\\')
      .to_lowercase();
    if norm_target == norm_prod {
      return false;
    }
  }

  if norm_target.ends_with(r"\appdata\local\com.personalhub.desktop") {
    let is_temp_or_sandbox = norm_target.contains("temp")
      || norm_target.contains("test")
      || norm_target.contains("sandbox");
    if !is_temp_or_sandbox {
      return false;
    }
  }

  // 2. 物理实际落盘目录解析与穿透校验（防止目录别名、8.3 短文件名与 NTFS Junction 重解析点）
  // 若目标路径无法成功解析出物理落盘设备路径，说明无法确认隔离安全性，坚决保留单实例锁！
  let canonical_target = match resolve_canonical_path(&target_path) {
    Some(p) => p,
    None => return false,
  };
  let norm_canonical_target = normalize_canonical_path_str(&canonical_target);

  if let Some(profile) = user_profile {
    let prod_dir = std::path::PathBuf::from(profile)
      .join("AppData")
      .join("Local")
      .join("com.personalhub.desktop");
    let canonical_prod = match resolve_canonical_path(&prod_dir) {
      Some(p) => p,
      None => return false, // 无法确认生产环境落盘位置时，亦坚决保留单实例约束
    };
    let norm_canonical_prod = normalize_canonical_path_str(&canonical_prod);

    // 物理落盘路径完全一致：坚决拒绝
    if norm_canonical_target == norm_canonical_prod {
      return false;
    }

    // 物理落盘路径位于生产目录内部：坚决拒绝
    let prod_prefix = format!("{norm_canonical_prod}\\");
    if norm_canonical_target.starts_with(&prod_prefix) {
      return false;
    }

    // 生产目录位于目标目录内部：坚决拒绝
    let target_prefix = format!("{norm_canonical_target}\\");
    if norm_canonical_prod.starts_with(&target_prefix) {
      return false;
    }
  }

  // 再次校验实际落盘物理路径是否直接指向标准 AppData\Local\com.personalhub.desktop
  if norm_canonical_target.ends_with(r"\appdata\local\com.personalhub.desktop") {
    let is_temp_or_sandbox = norm_canonical_target.contains("temp")
      || norm_canonical_target.contains("test")
      || norm_canonical_target.contains("sandbox");
    if !is_temp_or_sandbox {
      return false;
    }
  }

  true
}

fn is_isolated_test_environment() -> bool {
  let allow_multi = std::env::var("PH_ALLOW_MULTIPLE_INSTANCES").ok();
  let db_dir = std::env::var("PH_AGENT_DB_DIR").or_else(|_| std::env::var("PH_GAMING_DB_DIR")).ok();
  let user_profile = std::env::var("USERPROFILE").ok();

  check_isolated_test_environment(
    allow_multi.as_deref(),
    db_dir.as_deref(),
    user_profile.as_deref(),
  )
}

include!("desktop_commands.rs");

macro_rules! register_commands {
  ($($($module:ident)::+ => $command:ident),* $(,)?) => {
    tauri::generate_handler![$($($module)::+::$command),*]
  };
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  // 第一道门禁：在创建窗口、初始化插件或打开任何业务数据库前，核查是否存在未完成的升级/回滚锁
  if let Err(reason) = recovery_guard::assert_startup_allowed() {
    eprintln!("[recovery-guard] {reason}");
    std::process::exit(recovery_guard::EXIT_CODE_RECOVERY_BLOCKED);
  }

  let lifecycle = Arc::new(LifecycleCoordinator::default());
  let lifecycle_events = Arc::clone(&lifecycle);

  let mut context = tauri::generate_context!();
  if cloud_server::active().is_some() {
    for window in &mut context.config_mut().app.windows {
      if window.label == MAIN_WINDOW_LABEL { window.create = false; }
    }
  }
  let mut builder = tauri::Builder::default();

  if !is_isolated_test_environment() {
    let lifecycle_single_instance = Arc::clone(&lifecycle);
    builder = builder.plugin(tauri_plugin_single_instance::init(move |app, argv, _cwd| {
      handle_second_instance(app, &lifecycle_single_instance, argv);
    }));
  }

  let app = builder
    .plugin(tauri_plugin_deep_link::init())
    .plugin(
      tauri_plugin_window_state::Builder::default()
        .with_state_flags(window_state_restore_flags())
        .skip_initial_state(MAIN_WINDOW_LABEL)
        .build(),
    )
    .invoke_handler({
      let dispatch: Box<dyn Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync> = Box::new(desktop_commands!(register_commands));
      move |invoke| {
        let view = invoke.message.webview_ref();
        if view.label() != MAIN_WINDOW_LABEL || !view.url().is_ok_and(|url| trusted_origin(&url)) {
          invoke.resolver.reject("拒绝非主窗口或非本地来源的调用");
          return true;
        }
        dispatch(invoke)
      }
    })
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }

      // 初始化密码库 (Password Vault) 状态机与本地数据仓储
      if let Ok(vault_repo) = password_vault::VaultRepository::open_for_app(app.handle()) {
        let vault_mgr = password_vault::VaultManager::new(vault_repo);
        app.manage(password_vault::VaultState::new(vault_mgr));
      }

      // 初始化旅行足迹与证件后端权威账号会话鉴权状态
      app.manage(travel_db::TravelSessionState::new());


      if cloud_server::active().is_some() {
        build_main_window_from_app(app.handle())?;
      }
      if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        if is_isolated_test_environment() && std::env::var("PH_VERIFY_HIDDEN").as_deref() == Ok("1") {
          let _ = window.hide();
        } else {
          restore_and_show_main_window(&window);
        }
      }

      // 启动时恢复未正常结算的活跃会话（崩溃可恢复心跳机制）
      if let Ok(repo) = gaming_db::GamingRepository::open_for_app(app.handle()) {
        let _ = repo.recover_orphaned_process_sessions();
      }

      // 若本次由安全升级器拉起做首次启动就绪验收，则在此（所有核心初始化完成后）原子写入就绪回执
      match recovery_guard::emit_updater_ready_receipt_if_requested() {
        Ok(true) => {
          let exit_app = app.handle().clone();
          std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(80));
            exit_app.exit(0);
            std::process::exit(0);
          });
        }
        Ok(false) => {}
        Err(err) => {
          log::error!("[recovery-guard] 写入升级启动就绪回执失败: {}", err);
        }
      }

      // 启动 Windows 进程追踪后台循环（1.5 秒心跳，用户开启后检测完整路径）
      let tracker_app = app.handle().clone();
      std::thread::spawn(move || {
        let mut repository = None;
        loop {
          std::thread::sleep(Duration::from_millis(1500));
          if repository.is_none() {
            repository = gaming_db::GamingRepository::open_for_app(&tracker_app).ok();
          }
          let user_opt = gaming_db::get_current_tracking_user();
          let profile_id = gaming_db::normalize_profile_id(user_opt.as_deref());
          if let Some(repo) = repository.as_ref() {
            let now = std::time::SystemTime::now()
              .duration_since(std::time::UNIX_EPOCH)
              .map(|d| d.as_secs() as i64)
              .unwrap_or(0);
            let _ = repo.tick_process_tracking(&profile_id, now);
          }
        }
      });

      Ok(())
    })
    .build(context)
    .expect("error while building tauri application");

  app.run(move |app_handle, event| match event {
    RunEvent::WindowEvent { label, event, .. } => match event {
      WindowEvent::CloseRequested { .. } => {
        if label == MAIN_WINDOW_LABEL {
          password_vault::clear_vault_clipboard();
          let is_visible = app_handle
            .get_webview_window(MAIN_WINDOW_LABEL)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
          if is_visible {
            let _ = app_handle.save_window_state(window_state_restore_flags());
          }
        }
        cancel_background_operations();
      }
      WindowEvent::Destroyed => {
        cancel_background_operations();
        let no_other_windows = app_handle
          .webview_windows()
          .keys()
          .all(|existing| existing == &label);
        if label == MAIN_WINDOW_LABEL && no_other_windows && !lifecycle_events.is_recovering() {
          spawn_shutdown_watchdog(app_handle, &lifecycle_events);
        }
      }
      _ => {}
    },
    RunEvent::ExitRequested { code, api, .. } => {
      let has_remaining_windows = !app_handle.webview_windows().is_empty();
      if should_prevent_exit(code, lifecycle_events.is_recovering(), has_remaining_windows) {
        api.prevent_exit();
      } else {
        lifecycle_events.mark_exit_committed();
        cancel_background_operations();
        spawn_shutdown_watchdog(app_handle, &lifecycle_events);
      }
    }
    RunEvent::Exit => {
      password_vault::clear_vault_clipboard();
      cancel_background_operations();
      if let Ok(repo) = gaming_db::GamingRepository::open_for_app(app_handle)
        && let Ok(conn) = repo.open_connection() {
          let user_opt = gaming_db::get_current_tracking_user();
          let profile_id = gaming_db::normalize_profile_id(user_opt.as_deref());
          let _ = repo.settle_active_sessions_for_profile(&conn, &profile_id);
        }
    }
    _ => {}
  });
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn test_decide_relaunch_action_covers_existing_recreate_and_respawn() {
    // 1. 已有主窗口且句柄有效：直接唤起聚焦，保持单实例
    assert_eq!(
      decide_relaunch_action(true, true, false),
      RelaunchAction::FocusExistingWindow
    );
    assert_eq!(
      decide_relaunch_action(true, true, true),
      RelaunchAction::FocusExistingWindow
    );

    // 2. 进程仍在但主窗口已销毁（或句柄失效），尚未进入不可逆退出：原地重建主窗口
    assert_eq!(
      decide_relaunch_action(false, false, false),
      RelaunchAction::RecreateMainWindow
    );
    assert_eq!(
      decide_relaunch_action(true, false, false),
      RelaunchAction::RecreateMainWindow
    );

    // 3. 主窗口已销毁且事件循环已提交退出：释放单实例锁并拉起新实例
    assert_eq!(
      decide_relaunch_action(false, false, true),
      RelaunchAction::SpawnFreshAfterClosingLock
    );
    assert_eq!(
      decide_relaunch_action(true, false, true),
      RelaunchAction::SpawnFreshAfterClosingLock
    );
  }

  #[test]
  fn test_lifecycle_coordinator_disarm_invalidates_stale_shutdown_generation() {
    let coordinator = LifecycleCoordinator::default();
    let gen1 = coordinator.arm_shutdown();
    assert!(coordinator.is_shutdown_active(gen1));
    assert!(!coordinator.is_recovering());

    // 二次启动恢复窗口时撤销待执行的关闭看门狗
    coordinator.disarm_and_begin_recovery();
    assert!(!coordinator.is_shutdown_active(gen1));
    assert!(coordinator.is_recovering());

    coordinator.finish_recovery();
    assert!(!coordinator.is_recovering());
    assert!(!coordinator.is_shutdown_active(gen1));

    // 再次关闭会生成递增代次，互不干扰
    let gen2 = coordinator.arm_shutdown();
    assert!(gen2 > gen1);
    assert!(!coordinator.is_shutdown_active(gen1));
    assert!(coordinator.is_shutdown_active(gen2));
  }

  #[test]
  fn test_should_prevent_exit_and_respawn_guard() {
    assert!(should_prevent_exit(None, true, false));
    assert!(should_prevent_exit(None, false, true));
    assert!(!should_prevent_exit(None, false, false));
    assert!(!should_prevent_exit(Some(0), true, true));

    let coordinator = LifecycleCoordinator::default();
    assert!(coordinator.try_begin_respawn());
    assert!(!coordinator.try_begin_respawn());
  }

  #[test]
  fn test_check_isolated_test_environment_guard() {
    let prod_profile = r"C:\Users\tester";
    let prod_db_dir = r"C:\Users\tester\AppData\Local\com.personalhub.desktop";
    let other_prod_db_dir = r"D:\OtherUser\AppData\Local\com.personalhub.desktop";
    let isolated_db_dir = r"C:\Users\tester\AppData\Local\Temp\isolated_test_dir\com.personalhub.desktop";

    // 1. 常规运行（未配置多实例开关）：必须保留单实例锁
    assert!(!check_isolated_test_environment(None, None, Some(prod_profile)));
    assert!(!check_isolated_test_environment(Some("0"), None, Some(prod_profile)));
    assert!(!check_isolated_test_environment(Some("false"), None, Some(prod_profile)));

    // 2. 仅配置多实例但未指定隔离数据库：坚决保留单实例约束，防止生产多实例并发写库
    assert!(!check_isolated_test_environment(Some("1"), None, Some(prod_profile)));
    assert!(!check_isolated_test_environment(Some("1"), Some("   "), Some(prod_profile)));

    // 3. 配置了多实例，但隔离数据库指向生产目录（含正反斜杠差异）：坚决保留单实例约束
    assert!(!check_isolated_test_environment(Some("1"), Some(prod_db_dir), Some(prod_profile)));
    assert!(!check_isolated_test_environment(
      Some("1"),
      Some("C:/Users/tester/AppData/Local/com.personalhub.desktop/"),
      Some(prod_profile)
    ));
    assert!(!check_isolated_test_environment(
      Some("1"),
      Some(other_prod_db_dir),
      Some(prod_profile)
    ));

    // 4. 正确配置多实例（严格 "1"）且指定了真正隔离的沙箱目录：允许跳过单实例锁进行安全验收
    assert!(check_isolated_test_environment(
      Some("1"),
      Some(isolated_db_dir),
      Some(prod_profile)
    ));

    // 5. 严格只接受 "1"，传递 "true"、"TRUE"、"yes" 等模糊值一律拒绝并保留单实例锁
    assert!(!check_isolated_test_environment(
      Some("true"),
      Some(isolated_db_dir),
      Some(prod_profile)
    ));
    assert!(!check_isolated_test_environment(
      Some("TRUE"),
      Some(isolated_db_dir),
      Some(prod_profile)
    ));
    assert!(!check_isolated_test_environment(
      Some("yes"),
      Some(isolated_db_dir),
      Some(prod_profile)
    ));

    // 6. 无法确认隔离路径真实物理落盘位置（例如驱动器不存在或非法不可解析路径）：坚决保留单实例锁
    assert!(!check_isolated_test_environment(
      Some("1"),
      Some(r"Z:\nonexistent_unresolvable_drive\com.personalhub.desktop"),
      Some(prod_profile)
    ));
  }

  #[test]
  fn test_check_isolated_test_environment_reparse_point_detection() {
    let temp_root = std::env::temp_dir().join(format!("ph_test_rp_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&temp_root);
    std::fs::create_dir_all(&temp_root).unwrap();

    let fake_user_profile = temp_root.join("fake_user");
    let fake_prod_dir = fake_user_profile.join("AppData").join("Local").join("com.personalhub.desktop");
    std::fs::create_dir_all(&fake_prod_dir).unwrap();

    let junction_dir = temp_root.join("innocent_looking_junction");

    // 在 Windows 下使用 cmd /C mklink /J 创建实际 NTFS 重解析点（普通用户权限可用）
    let mklink_status = std::process::Command::new("cmd")
      .args(["/C", "mklink", "/J"])
      .arg(&junction_dir)
      .arg(&fake_prod_dir)
      .status();

    if mklink_status.is_ok_and(|status| status.success()) {
      let junction_str = junction_dir.to_str().unwrap();
      let fake_profile_str = fake_user_profile.to_str().unwrap();

      // 核心测试：路径看起来完全不包含生产特征，但实际落盘物理目录指向生产目录，必须被坚决拦截！
      assert!(
        !check_isolated_test_environment(Some("1"), Some(junction_str), Some(fake_profile_str)),
        "致命缺口：指向生产目录的 NTFS 重解析点/目录别名未被拦截！"
      );

      // 核心测试：指向该重解析点下未建子目录，亦必须被坚决拦截！
      let sub_under_junction = junction_dir.join("sub_not_created");
      let sub_str = sub_under_junction.to_str().unwrap();
      assert!(
        !check_isolated_test_environment(Some("1"), Some(sub_str), Some(fake_profile_str)),
        "致命缺口：指向生产重解析点下的子路径未被拦截！"
      );
    }

    let _ = std::fs::remove_dir_all(&temp_root);
  }

  #[test]
  fn test_lock_unpoisoned_recovers_after_thread_panic() {
    let shared = Arc::new(std::sync::Mutex::new(vec!["initial".to_string()]));
    let worker_ref = Arc::clone(&shared);
    let join_res = std::thread::spawn(move || {
      let mut guard = worker_ref.lock().unwrap();
      guard.push("before_panic".to_string());
      panic!("simulated thread panic while holding mutex");
    })
    .join();
    assert!(join_res.is_err(), "子线程应真实触发 panic 使 Mutex 中毒");
    assert!(shared.is_poisoned(), "此时标准 Mutex 应处于 poisoned 状态");

    // 使用 lock_unpoisoned 不应再次 panic，应平滑恢复并允许后续继续读写
    let mut recovered = lock_unpoisoned(&shared);
    recovered.push("after_recovery".to_string());
    assert_eq!(
      recovered.as_slice(),
      &["initial", "before_panic", "after_recovery"]
    );
  }
}
