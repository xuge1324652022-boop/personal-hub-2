// Computer Use 原型：Windows 记事本 UI Automation 自动化与安全防护
// 1. 枚举与校验记事本窗口 (HWND / PID / Title)
// 2. 严格操作范围限制：只能操作选定的 Notepad 窗口
// 3. 前台窗口防误触屏障：输入前及每一步校验前台窗口，若切换窗口则立即在 Rust 层阻断并报错
// 4. 用户主动停止：提供任务级取消令牌，一旦中止不再执行后续步骤
// 5. UI Automation 定位编辑区、设置测试文字并读回校验

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use serde::{Deserialize, Serialize};

#[cfg(target_os = "windows")]
use windows::Win32::Foundation::HWND;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotepadWindowItem {
    pub hwnd: isize,
    pub title: String,
    pub pid: u32,
    pub class_name: String,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComputerUseStepRecord {
    pub step_index: u32,
    pub step_name: String,
    pub status: String, // "success" | "blocked" | "stopped" | "failed"
    pub message: String,
    pub timestamp: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComputerUseRunParams {
    pub task_id: String,
    pub target_hwnd: isize,
    pub test_text: String,
    pub step_delay_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComputerUseExecutionResult {
    pub success: bool,
    pub status: String, // "executed" | "blocked" | "stopped" | "failed"
    pub target_hwnd: isize,
    pub target_title: String,
    pub typed_text: String,
    pub read_back_text: String,
    pub verified: bool,
    pub steps: Vec<ComputerUseStepRecord>,
    pub error: Option<String>,
}

// 全局任务取消管理器
static CANCELLATION_REGISTRY: LazyLock<Mutex<HashMap<String, Arc<AtomicBool>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn register_task(task_id: &str) -> Arc<AtomicBool> {
    let mut reg = crate::lock_unpoisoned(&CANCELLATION_REGISTRY);
    reg.entry(task_id.to_string())
        .or_insert_with(|| Arc::new(AtomicBool::new(false)))
        .clone()
}

pub fn cancel_task(task_id: &str) -> bool {
    let mut reg = crate::lock_unpoisoned(&CANCELLATION_REGISTRY);
    let mut matched = false;
    for (k, token) in reg.iter() {
        if k == task_id || k.contains(task_id) || task_id.contains(k) {
            token.store(true, Ordering::SeqCst);
            matched = true;
        }
    }
    if !matched {
        let token = reg
            .entry(task_id.to_string())
            .or_insert_with(|| Arc::new(AtomicBool::new(true)));
        token.store(true, Ordering::SeqCst);
    }
    true
}

pub fn is_task_cancelled(task_id: &str) -> bool {
    let reg = crate::lock_unpoisoned(&CANCELLATION_REGISTRY);
    reg.get(task_id).map(|t| t.load(Ordering::SeqCst)).unwrap_or(false)
}

pub fn cleanup_task(task_id: &str) {
    let mut reg = crate::lock_unpoisoned(&CANCELLATION_REGISTRY);
    reg.remove(task_id);
}

pub fn cancel_all_computer_use_tasks() -> usize {
    let reg = crate::lock_unpoisoned(&CANCELLATION_REGISTRY);
    let mut count = 0;
    for token in reg.values() {
        if !token.swap(true, Ordering::SeqCst) {
            count += 1;
        }
    }
    count
}

fn event_timestamp() -> String {
    let now = std::time::SystemTime::now();
    let duration = now.duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    format!("{}.{:03}Z", duration.as_secs(), duration.subsec_millis())
}

#[cfg(target_os = "windows")]
pub mod win_ops {
    use super::*;
    use windows::core::{Interface, BSTR, BOOL};
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    pub use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    };
    pub use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationValuePattern,
        TreeScope_Descendants, UIA_DocumentControlTypeId, UIA_EditControlTypeId,
        UIA_ValuePatternId,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, EnumWindows, GetClassNameW, GetForegroundWindow,
        GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
        IsWindow, IsWindowVisible, SendMessageW, SetForegroundWindow, SetWindowPos, ShowWindow,
        HWND_BOTTOM, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_RESTORE, WM_GETTEXT, WM_GETTEXTLENGTH, WM_SETTEXT,
    };

    pub fn get_window_title(hwnd: HWND) -> String {
        unsafe {
            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 {
                return String::new();
            }
            let mut buf = vec![0u16; (len + 1) as usize];
            let actual_len = GetWindowTextW(hwnd, &mut buf);
            if actual_len <= 0 {
                return String::new();
            }
            String::from_utf16_lossy(&buf[..actual_len as usize])
        }
    }

    pub fn get_window_class(hwnd: HWND) -> String {
        unsafe {
            let mut buf = [0u16; 256];
            let len = GetClassNameW(hwnd, &mut buf);
            if len <= 0 {
                return String::new();
            }
            String::from_utf16_lossy(&buf[..len as usize])
        }
    }

    pub fn is_notepad_window(hwnd: HWND) -> bool {
        unsafe {
            if !IsWindow(Some(hwnd)).as_bool() || !IsWindowVisible(hwnd).as_bool() {
                return false;
            }
            get_window_class(hwnd) == "Notepad"
        }
    }

    struct EnumContext {
        active_hwnd: HWND,
        windows: Vec<NotepadWindowItem>,
    }

    unsafe extern "system" fn enum_windows_callback(hwnd: HWND, lparam: LPARAM) -> BOOL {
        unsafe {
            let ctx = &mut *(lparam.0 as *mut EnumContext);
            if is_notepad_window(hwnd) {
                let title = get_window_title(hwnd);
                let class_name = get_window_class(hwnd);
                let mut pid = 0u32;
                GetWindowThreadProcessId(hwnd, Some(&mut pid));
                let is_active = hwnd == ctx.active_hwnd;

                ctx.windows.push(NotepadWindowItem {
                    hwnd: hwnd.0 as isize,
                    title,
                    pid,
                    class_name,
                    is_active,
                });
            }
        }
        BOOL(1)
    }

    pub fn list_notepads() -> Vec<NotepadWindowItem> {
        let active_hwnd = get_foreground_window();
        let mut ctx = EnumContext {
            active_hwnd,
            windows: Vec::new(),
        };
        unsafe {
            let _ = EnumWindows(
                Some(enum_windows_callback),
                LPARAM(&mut ctx as *mut EnumContext as isize),
            );
        }
        ctx.windows
    }

    pub fn launch_notepad_if_needed() -> Result<NotepadWindowItem, String> {
        // 先检查是否已有打开的记事本
        let existing = list_notepads();
        if let Some(first) = existing.into_iter().next() {
            return Ok(first);
        }

        // 尝试通过命令行拉起 notepad.exe
        let child = std::process::Command::new("notepad.exe")
            .spawn()
            .map_err(|e| format!("启动记事本失败: {}", e))?;

        let pid = child.id();
        // 轮询等待记事本主窗口呈现 (最多 2 秒)
        for _ in 0..20 {
            std::thread::sleep(Duration::from_millis(100));
            let windows = list_notepads();
            if let Some(found) = windows.into_iter().find(|w| w.pid == pid || w.class_name == "Notepad") {
                return Ok(found);
            }
        }

        Err("记事本进程已拉起，但未能及时检测到窗口句柄".to_string())
    }

    /// 获取当前系统前台焦点窗口（直接调用 Windows GetForegroundWindow）
    /// 严禁从可见窗口枚举中猜测/推定前台窗口，若返回 NULL 则代表当前没有有效前台焦点。
    pub fn get_foreground_window() -> HWND {
        unsafe { GetForegroundWindow() }
    }

    /// 核心前台安全防御判定：支持前台句柄显式注入以进行全面单测
    pub fn check_foreground_safety_internal(target_hwnd: HWND, active_hwnd: HWND) -> Result<(), String> {
        // 取不到前台窗口时（无活跃窗口或焦点丢失），坚决在 Rust 层阻断
        if active_hwnd.0.is_null() {
            return Err("前台窗口安全防御已触发：未能检测到有效前台焦点窗口（焦点丢失或前台为空）。已在 Rust 层强制阻断执行，防止误操作！".to_string());
        }
        // 若当前焦点处于其他窗口（非目标记事本），坚决在 Rust 层阻断
        if active_hwnd != target_hwnd {
            let active_title = get_window_title(active_hwnd);
            let target_title = get_window_title(target_hwnd);
            return Err(format!(
                "前台窗口安全防御已触发：检测到焦点已切换至「{}」(HWND: {})，非目标记事本「{}」(HWND: {})。已在 Rust 层强制阻断执行，防止误操作！",
                if active_title.is_empty() { "其他窗口" } else { &active_title },
                active_hwnd.0 as isize,
                if target_title.is_empty() { "记事本" } else { &target_title },
                target_hwnd.0 as isize
            ));
        }
        Ok(())
    }

    /// 严格前台窗口安全屏障：获取系统实时前台窗口并执行安全校验
    pub fn verify_foreground_safety(target_hwnd: HWND) -> Result<(), String> {
        let active = get_foreground_window();
        check_foreground_safety_internal(target_hwnd, active)
    }

    pub fn is_child_process_of(parent_pid: u32, child_pid: u32) -> bool {
        #[cfg(target_os = "windows")]
        {
            use windows::Win32::System::Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                TH32CS_SNAPPROCESS,
            };
            unsafe {
                if let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) {
                    let mut pe = PROCESSENTRY32W {
                        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                        ..Default::default()
                    };
                    if Process32FirstW(snapshot, &mut pe).is_ok() {
                        loop {
                            if pe.th32ProcessID == child_pid && pe.th32ParentProcessID == parent_pid {
                                let _ = windows::Win32::Foundation::CloseHandle(snapshot);
                                return true;
                            }
                            if Process32NextW(snapshot, &mut pe).is_err() {
                                break;
                            }
                        }
                    }
                    let _ = windows::Win32::Foundation::CloseHandle(snapshot);
                }
            }
        }
        false
    }

    /// 校验当前活动前台窗口是否属于本应用（Personal Hub 自身）
    pub fn verify_app_foreground_safety() -> Result<(), String> {
        let active = get_foreground_window();
        let current_pid = std::process::id();
        let mut active_pid = 0u32;
        if !active.0.is_null() {
            unsafe {
                GetWindowThreadProcessId(active, Some(&mut active_pid));
            }
        }
        check_app_foreground_safety_internal(current_pid, active_pid, active.0.is_null())
    }

    /// 结合应用窗口生命周期的前台安全校验
    pub fn verify_app_foreground_safety_with_app(app: &tauri::AppHandle) -> Result<(), String> {
        // 1. 优先校验主窗口生命周期状态：若已最小化或不可见，坚决阻断！
        let main_win = tauri::Manager::get_webview_window(app, crate::MAIN_WINDOW_LABEL);
        let win = main_win.ok_or("主窗口不存在")?;
        {
            if win.is_minimized().unwrap_or(true) {
                return Err("前台焦点安全防御已触发：Personal Hub 窗口已最小化，已强制阻断误操作！".to_string());
            }
            if !win.is_visible().unwrap_or(false) {
                return Err("前台焦点安全防御已触发：Personal Hub 窗口处于隐藏状态，已强制阻断误操作！".to_string());
            }
        }

        let active = get_foreground_window();
        let current_pid = std::process::id();
        let mut active_pid = 0u32;
        if !active.0.is_null() {
            unsafe { GetWindowThreadProcessId(active, Some(&mut active_pid)); }
        }
        // 3. 如果系统返回了明确的前台窗口：
        if !active.0.is_null() {
            // 若前台不属于主进程且不属于子进程 (如 WebView2 渲染进程)，坚决阻断！
            if active_pid != current_pid && !is_child_process_of(current_pid, active_pid) {
                return Err(format!(
                    "前台焦点安全防御已触发：检测到焦点已离开 Personal Hub 桌面端，当前前台活跃进程 PID 为 {}（本应用 PID 为 {}）。已强制阻断误操作！",
                    active_pid, current_pid
                ));
            }
            return Ok(());
        }

        // 5. 如果尝试后依然无法确认前台（如整个桌面锁屏/无前台且无有效主窗口）：坚决阻断！
        Err("前台焦点安全防御已触发：无法确认当前前台活动窗口（GetForegroundWindow 返回空），已强制阻断误操作！".to_string())
    }

    /// 核心应用自身前台安全判定（支持测试注入）
    pub fn check_app_foreground_safety_internal(current_pid: u32, active_pid: u32, active_null: bool) -> Result<(), String> {
        if active_null {
            return Err("前台焦点安全防御已触发：当前未能检测到有效前台焦点窗口（焦点丢失或前台为空）。已强制中止操作！".to_string());
        }
        if active_pid != current_pid && !is_child_process_of(current_pid, active_pid) {
            return Err(format!(
                "前台焦点安全防御已触发：检测到焦点已离开 Personal Hub 桌面端，当前前台活跃进程 PID 为 {}（本应用 PID 为 {}）。已强制阻断误操作！",
                active_pid, current_pid
            ));
        }
        Ok(())
    }

    pub fn activate_target_window(target_hwnd: HWND) -> Result<(), String> {
        unsafe {
            if !IsWindow(Some(target_hwnd)).as_bool() {
                return Err("目标窗口句柄已失效或被关闭".to_string());
            }

            // 获取当前前台/顶级窗口，如果是本程序(Personal Hub)或其他窗口，将目标窗口推至顶层
            let cur_active = get_foreground_window();
            if !cur_active.0.is_null() && cur_active != target_hwnd {
                let _ = SetWindowPos(
                    cur_active,
                    Some(HWND_BOTTOM),
                    0, 0, 0, 0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }

            let _ = ShowWindow(target_hwnd, SW_RESTORE);
            let _ = SetWindowPos(
                target_hwnd,
                Some(HWND(std::ptr::null_mut())), // HWND_TOP
                0, 0, 0, 0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
            );
            let _ = BringWindowToTop(target_hwnd);
            let _ = SetForegroundWindow(target_hwnd);
            std::thread::sleep(Duration::from_millis(200));
        }
        Ok(())
    }

    /// 通过 UI Automation 寻找记事本窗口中的编辑区元素
    pub fn find_edit_element(
        automation: &IUIAutomation,
        target_hwnd: HWND,
    ) -> Result<IUIAutomationElement, String> {
        unsafe {
            let root_element = automation
                .ElementFromHandle(target_hwnd)
                .map_err(|e| format!("从 HWND 获取 UI Automation 元素失败: {}", e))?;

            let cond_true = automation
                .CreateTrueCondition()
                .map_err(|e| format!("创建 TrueCondition 失败: {}", e))?;

            let elements = root_element
                .FindAll(TreeScope_Descendants, &cond_true)
                .map_err(|e| format!("遍历记事本子元素失败: {}", e))?;

            let count = elements.Length().unwrap_or(0);
            for i in 0..count {
                if let Ok(el) = elements.GetElement(i) {
                    let control_type = el.CurrentControlType().unwrap_or_default();
                    let class_name = el.CurrentClassName().unwrap_or_default().to_string();

                    // 经典记事本 Edit 控件 (UIA_EditControlTypeId: 50004) 或现代 WinUI 记事本 Document (50030) / RichEditD2DPT
                    if control_type == UIA_EditControlTypeId
                        || control_type == UIA_DocumentControlTypeId
                        || class_name == "Edit"
                        || class_name.contains("RichEdit")
                    {
                        return Ok(el);
                    }
                }
            }

            Err("未找到记事本正文编辑区".into())
        }
    }

    /// 在 UI Automation 编辑区中写入文本
    pub fn input_text_to_element(
        element: &IUIAutomationElement,
        target_hwnd: HWND,
        text: &str,
    ) -> Result<(), String> {
        unsafe {
            let _ = element.SetFocus();

            // 1. 优先尝试标准 UI Automation ValuePattern
            if let Ok(unk) = element.GetCurrentPattern(UIA_ValuePatternId)
                && let Ok(val_pat) = unk.cast::<IUIAutomationValuePattern>() {
                    let bstr_text = BSTR::from(text);
                    if let Ok(()) = val_pat.SetValue(&bstr_text) {
                        return Ok(());
                    }
                }

            // 2. 仅对已识别的正文子控件使用原生消息。
            let native_handle = element.CurrentNativeWindowHandle().unwrap_or_default();
            let edit_hwnd = HWND(native_handle.0);
            if edit_hwnd.0.is_null() || edit_hwnd == target_hwnd {
                return Err("记事本编辑区不支持写入".into());
            }
            let class_name = get_window_class(edit_hwnd);
            if class_name != "Edit" && !class_name.contains("RichEdit") {
                return Err("原生窗口不是记事本正文编辑控件".into());
            }

            let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
            let res = SendMessageW(
                edit_hwnd,
                WM_SETTEXT,
                Some(WPARAM(0)),
                Some(LPARAM(wide.as_ptr() as isize)),
            );

            if res.0 == 0 {
                return Err("记事本编辑区拒绝写入".into());
            }

            Ok(())
        }
    }

    /// 从 UI Automation 编辑区读回文字校验
    pub fn read_back_text_from_element(
        element: &IUIAutomationElement,
        target_hwnd: HWND,
    ) -> Result<String, String> {
        unsafe {
            // 1. 优先通过 UI Automation ValuePattern 读回
            if let Ok(unk) = element.GetCurrentPattern(UIA_ValuePatternId)
                && let Ok(val_pat) = unk.cast::<IUIAutomationValuePattern>()
                    && let Ok(bstr_val) = val_pat.CurrentValue() {
                        return Ok(bstr_val.to_string());
                    }

            // 2. 原生窗口消息 WM_GETTEXT 读回
            let native_handle = element.CurrentNativeWindowHandle().unwrap_or_default();
            let edit_hwnd = HWND(native_handle.0);
            if edit_hwnd.0.is_null() || edit_hwnd == target_hwnd {
                return Err("记事本编辑区不支持读回".into());
            }
            let class_name = get_window_class(edit_hwnd);
            if class_name != "Edit" && !class_name.contains("RichEdit") {
                return Err("原生窗口不是记事本正文编辑控件".into());
            }

            let len = SendMessageW(edit_hwnd, WM_GETTEXTLENGTH, Some(WPARAM(0)), Some(LPARAM(0))).0;
            if len > 0 {
                let mut buf = vec![0u16; (len + 1) as usize];
                let actual_len = SendMessageW(
                    edit_hwnd,
                    WM_GETTEXT,
                    Some(WPARAM((len + 1) as usize)),
                    Some(LPARAM(buf.as_mut_ptr() as isize)),
                ).0;
                if actual_len > 0 {
                    return Ok(String::from_utf16_lossy(&buf[..actual_len as usize]));
                }
            }

            Ok(String::new())
        }
    }
}

/// 严格完整文本校验：
/// 1. 期望文本与读回文本均不可为空或全空白；
/// 2. 规范化两端的换行符（将 Windows \r\n 统一归一化为 \n，并去除首尾空白字符）；
/// 3. 必须完全相等（严格相等 ==，拒绝 partial/contains/截断误判）。
pub fn verify_read_back_text(expected: &str, actual: &str) -> bool {
    let exp_trim = expected.trim();
    let act_trim = actual.trim();
    if exp_trim.is_empty() || act_trim.is_empty() {
        return false;
    }
    let exp_norm = exp_trim.replace("\r\n", "\n");
    let act_norm = act_trim.replace("\r\n", "\n");
    exp_norm == act_norm
}

/// 执行 Computer Use 记事本全链路操作
pub fn run_notepad_automation(params: ComputerUseRunParams) -> ComputerUseExecutionResult {
    let mut steps: Vec<ComputerUseStepRecord> = Vec::new();
    let cancel_token = register_task(&params.task_id);
    let step_delay = Duration::from_millis(params.step_delay_ms.unwrap_or(200));

    #[cfg(target_os = "windows")]
    let target_hwnd = HWND(params.target_hwnd as *mut _);
    #[cfg(target_os = "windows")]
    let target_title = win_ops::get_window_title(target_hwnd);
    #[cfg(not(target_os = "windows"))]
    let target_title = "仅支持Windows".to_string();

    // 辅助闭包：检查是否被用户主动取消
    let check_cancelled = |steps: &mut Vec<ComputerUseStepRecord>, step_idx: u32, step_name: &str| -> bool {
        if cancel_token.load(Ordering::SeqCst) {
            if !steps.iter().any(|s| s.status == "stopped") {
                steps.push(ComputerUseStepRecord {
                    step_index: step_idx,
                    step_name: step_name.to_string(),
                    status: "stopped".to_string(),
                    message: "用户已点击停止，后续操作未执行".to_string(),
                    timestamp: event_timestamp(),
                });
            }
            true
        } else {
            false
        }
    };

    let sleep_cancelable = |token: &Arc<AtomicBool>, duration: Duration| -> bool {
        let chunk = Duration::from_millis(20);
        let mut elapsed = Duration::from_millis(0);
        while elapsed < duration {
            if token.load(Ordering::SeqCst) {
                return true;
            }
            std::thread::sleep(chunk);
            elapsed += chunk;
        }
        token.load(Ordering::SeqCst)
    };

    // 步骤 1：选定并校验目标记事本窗口
    steps.push(ComputerUseStepRecord {
        step_index: 1,
        step_name: "选定目标记事本窗口".to_string(),
        status: "success".to_string(),
        message: format!("已确认目标窗口: 「{}」 (HWND: {})", target_title, params.target_hwnd),
        timestamp: event_timestamp(),
    });

    if check_cancelled(&mut steps, 2, "激活目标窗口")
        || sleep_cancelable(&cancel_token, step_delay)
        || check_cancelled(&mut steps, 2, "激活目标窗口")
    {
        cleanup_task(&params.task_id);
        return ComputerUseExecutionResult {
            success: false,
            status: "stopped".to_string(),
            target_hwnd: params.target_hwnd,
            target_title,
            typed_text: String::new(),
            read_back_text: String::new(),
            verified: false,
            steps,
            error: Some("用户已主动停止操作，后续步骤已终止".to_string()),
        };
    }

    #[cfg(target_os = "windows")]
    {
        if !win_ops::is_notepad_window(target_hwnd) {
            cleanup_task(&params.task_id);
            return ComputerUseExecutionResult {
                success: false,
                status: "blocked".to_string(),
                target_hwnd: params.target_hwnd,
                target_title,
                typed_text: String::new(),
                read_back_text: String::new(),
                verified: false,
                steps,
                error: Some("目标不是可见的记事本主窗口".to_string()),
            };
        }
        // 步骤 2：激活目标窗口并落实 Rust 层前台安全锁定
        if let Err(e) = win_ops::activate_target_window(target_hwnd) {
            steps.push(ComputerUseStepRecord {
                step_index: 2,
                step_name: "前台窗口安全屏障".to_string(),
                status: "blocked".to_string(),
                message: e.clone(),
                timestamp: event_timestamp(),
            });
            cleanup_task(&params.task_id);
            return ComputerUseExecutionResult {
                success: false,
                status: "blocked".to_string(),
                target_hwnd: params.target_hwnd,
                target_title,
                typed_text: String::new(),
                read_back_text: String::new(),
                verified: false,
                steps,
                error: Some(e),
            };
        }

        steps.push(ComputerUseStepRecord {
            step_index: 2,
            step_name: "前台窗口安全屏障".to_string(),
            status: "success".to_string(),
            message: "目标记事本窗口处于前台，安全锁定建立完成".to_string(),
            timestamp: event_timestamp(),
        });

        if check_cancelled(&mut steps, 3, "UI Automation 定位编辑区")
            || sleep_cancelable(&cancel_token, step_delay)
            || check_cancelled(&mut steps, 3, "UI Automation 定位编辑区")
        {
            cleanup_task(&params.task_id);
            return ComputerUseExecutionResult {
                success: false,
                status: "stopped".to_string(),
                target_hwnd: params.target_hwnd,
                target_title,
                typed_text: String::new(),
                read_back_text: String::new(),
                verified: false,
                steps,
                error: Some("用户已主动停止操作，后续步骤已终止".to_string()),
            };
        }

        // 步骤 3：初始化 COM 并通过 UI Automation 寻找编辑区
        let _ = unsafe { win_ops::CoInitializeEx(None, win_ops::COINIT_MULTITHREADED) };
        let automation_res: Result<win_ops::IUIAutomation, _> =
            unsafe { win_ops::CoCreateInstance(&win_ops::CUIAutomation, None, win_ops::CLSCTX_INPROC_SERVER) };

        let automation = match automation_res {
            Ok(a) => a,
            Err(e) => {
                unsafe { win_ops::CoUninitialize() };
                cleanup_task(&params.task_id);
                let err_msg = format!("初始化 UI Automation 失败: {}", e);
                steps.push(ComputerUseStepRecord {
                    step_index: 3,
                    step_name: "UI Automation 定位编辑区".to_string(),
                    status: "failed".to_string(),
                    message: err_msg.clone(),
                    timestamp: event_timestamp(),
                });
                return ComputerUseExecutionResult {
                    success: false,
                    status: "failed".to_string(),
                    target_hwnd: params.target_hwnd,
                    target_title,
                    typed_text: String::new(),
                    read_back_text: String::new(),
                    verified: false,
                    steps,
                    error: Some(err_msg),
                };
            }
        };

        let edit_element = match win_ops::find_edit_element(&automation, target_hwnd) {
            Ok(el) => el,
            Err(e) => {
                unsafe { win_ops::CoUninitialize() };
                cleanup_task(&params.task_id);
                steps.push(ComputerUseStepRecord {
                    step_index: 3,
                    step_name: "UI Automation 定位编辑区".to_string(),
                    status: "failed".to_string(),
                    message: e.clone(),
                    timestamp: event_timestamp(),
                });
                return ComputerUseExecutionResult {
                    success: false,
                    status: "failed".to_string(),
                    target_hwnd: params.target_hwnd,
                    target_title,
                    typed_text: String::new(),
                    read_back_text: String::new(),
                    verified: false,
                    steps,
                    error: Some(e),
                };
            }
        };

        steps.push(ComputerUseStepRecord {
            step_index: 3,
            step_name: "UI Automation 定位编辑区".to_string(),
            status: "success".to_string(),
            message: "成功定位记事本编辑区并获得焦点".to_string(),
            timestamp: event_timestamp(),
        });

        if check_cancelled(&mut steps, 4, "输入测试文字")
            || sleep_cancelable(&cancel_token, step_delay)
            || check_cancelled(&mut steps, 4, "输入测试文字")
        {
            unsafe { win_ops::CoUninitialize() };
            cleanup_task(&params.task_id);
            return ComputerUseExecutionResult {
                success: false,
                status: "stopped".to_string(),
                target_hwnd: params.target_hwnd,
                target_title,
                typed_text: String::new(),
                read_back_text: String::new(),
                verified: false,
                steps,
                error: Some("用户已主动停止操作，后续步骤已终止".to_string()),
            };
        }

        // 步骤 4 前复查前台安全防御（若焦点在此刻离开记事本，绝不盲目输入）
        if let Err(e) = win_ops::verify_foreground_safety(target_hwnd) {
            unsafe { win_ops::CoUninitialize() };
            cleanup_task(&params.task_id);
            steps.push(ComputerUseStepRecord {
                step_index: 4,
                step_name: "输入测试文字".to_string(),
                status: "blocked".to_string(),
                message: e.clone(),
                timestamp: event_timestamp(),
            });
            return ComputerUseExecutionResult {
                success: false,
                status: "blocked".to_string(),
                target_hwnd: params.target_hwnd,
                target_title,
                typed_text: String::new(),
                read_back_text: String::new(),
                verified: false,
                steps,
                error: Some(e),
            };
        }

        // 步骤 4：在编辑区中输入文字
        if let Err(e) = win_ops::input_text_to_element(&edit_element, target_hwnd, &params.test_text) {
            unsafe { win_ops::CoUninitialize() };
            cleanup_task(&params.task_id);
            steps.push(ComputerUseStepRecord {
                step_index: 4,
                step_name: "输入测试文字".to_string(),
                status: "failed".to_string(),
                message: e.clone(),
                timestamp: event_timestamp(),
            });
            return ComputerUseExecutionResult {
                success: false,
                status: "failed".to_string(),
                target_hwnd: params.target_hwnd,
                target_title,
                typed_text: String::new(),
                read_back_text: String::new(),
                verified: false,
                steps,
                error: Some(e),
            };
        }

        steps.push(ComputerUseStepRecord {
            step_index: 4,
            step_name: "输入测试文字".to_string(),
            status: "success".to_string(),
            message: format!("已成功向记事本编辑区写入测试内容 ({} 字符)", params.test_text.chars().count()),
            timestamp: event_timestamp(),
        });

        if check_cancelled(&mut steps, 5, "读回校验文字")
            || sleep_cancelable(&cancel_token, step_delay)
            || check_cancelled(&mut steps, 5, "读回校验文字")
        {
            unsafe { win_ops::CoUninitialize() };
            cleanup_task(&params.task_id);
            return ComputerUseExecutionResult {
                success: false,
                status: "stopped".to_string(),
                target_hwnd: params.target_hwnd,
                target_title,
                typed_text: params.test_text,
                read_back_text: String::new(),
                verified: false,
                steps,
                error: Some("用户已主动停止操作，读回校验步骤已终止".to_string()),
            };
        }

        // 步骤 5：读回校验
        let read_back = match win_ops::read_back_text_from_element(&edit_element, target_hwnd) {
            Ok(txt) => txt,
            Err(e) => {
                unsafe { win_ops::CoUninitialize() };
                cleanup_task(&params.task_id);
                steps.push(ComputerUseStepRecord {
                    step_index: 5,
                    step_name: "读回校验文字".to_string(),
                    status: "failed".to_string(),
                    message: format!("读回编辑区内容失败: {}", e),
                    timestamp: event_timestamp(),
                });
                return ComputerUseExecutionResult {
                    success: false,
                    status: "failed".to_string(),
                    target_hwnd: params.target_hwnd,
                    target_title,
                    typed_text: params.test_text,
                    read_back_text: String::new(),
                    verified: false,
                    steps,
                    error: Some(e),
                };
            }
        };

        let is_verified = verify_read_back_text(&params.test_text, &read_back);
        steps.push(ComputerUseStepRecord {
            step_index: 5,
            step_name: "读回校验文字".to_string(),
            status: if is_verified { "success".to_string() } else { "failed".to_string() },
            message: if is_verified {
                "读回校验一致：已成功从编辑区权威读回完整写入内容".to_string()
            } else {
                format!("读回内容不匹配 (期望: 「{}」, 实际读回: 「{}」)", params.test_text, read_back)
            },
            timestamp: event_timestamp(),
        });

        unsafe { win_ops::CoUninitialize() };
        cleanup_task(&params.task_id);

        ComputerUseExecutionResult {
            success: is_verified,
            status: if is_verified { "executed".to_string() } else { "failed".to_string() },
            target_hwnd: params.target_hwnd,
            target_title,
            typed_text: params.test_text.clone(),
            read_back_text: read_back.clone(),
            verified: is_verified,
            steps,
            error: if is_verified {
                None
            } else {
                Some(format!("读回内容不匹配 (期望: 「{}」, 实际读回: 「{}」)", params.test_text, read_back))
            },
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        cleanup_task(&params.task_id);
        ComputerUseExecutionResult {
            success: false,
            status: "failed".to_string(),
            target_hwnd: params.target_hwnd,
            target_title,
            typed_text: params.test_text,
            read_back_text: String::new(),
            verified: false,
            steps,
            error: Some("当前平台不支持 Windows UI Automation".to_string()),
        }
    }
}

// ============================================================================
// Tauri Commands
// ============================================================================

#[tauri::command]
pub fn computer_use_list_notepad_windows() -> Result<Vec<NotepadWindowItem>, String> {
    #[cfg(target_os = "windows")]
    {
        Ok(win_ops::list_notepads())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Windows Computer Use 原型仅支持 Windows 系统".to_string())
    }
}

#[tauri::command]
pub fn computer_use_launch_notepad() -> Result<NotepadWindowItem, String> {
    #[cfg(target_os = "windows")]
    {
        win_ops::launch_notepad_if_needed()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Windows Computer Use 原型仅支持 Windows 系统".to_string())
    }
}

#[tauri::command]
pub async fn computer_use_run_notepad_test(
    params: ComputerUseRunParams,
) -> Result<ComputerUseExecutionResult, String> {
    tokio::task::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        {
            Ok(run_notepad_automation(params))
        }
        #[cfg(not(target_os = "windows"))]
        {
            Err("Windows Computer Use 原型仅支持 Windows 系统".to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn computer_use_cancel_task(task_id: Option<String>) -> Result<bool, String> {
    if let Some(ref tid) = task_id
        && !tid.is_empty() {
            cancel_task(tid);
            return Ok(true);
        }
    cancel_all_computer_use_tasks();
    Ok(true)
}

#[tauri::command]
pub fn computer_use_verify_app_foreground(app: tauri::AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        win_ops::verify_app_foreground_safety_with_app(&app)?;
        Ok(true)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_verify_read_back_text_rejects_empty_and_truncated() {
        // 1. 空读回与空期望：绝不误报成功
        assert!(!verify_read_back_text("测试文本", ""));
        assert!(!verify_read_back_text("", "测试文本"));
        assert!(!verify_read_back_text("", ""));
        assert!(!verify_read_back_text("   ", "   "));

        // 2. 截断读回：双向 contains 以前会误判通过，严格比较必须被拦截拒绝
        assert!(!verify_read_back_text("Personal Hub 2.0 完整文本", "Personal Hub 2.0"));
        assert!(!verify_read_back_text("Personal Hub 2.0", "Personal Hub 2.0 完整文本"));
        assert!(!verify_read_back_text("ABCD", "ABC"));
        assert!(!verify_read_back_text("ABC", "ABCD"));

        // 3. 部分包含 (子串包含) 必须被拒绝
        assert!(!verify_read_back_text("123456", "345"));
        assert!(!verify_read_back_text("345", "123456"));

        // 4. 换行符归一化与完全一致校验通过
        assert!(verify_read_back_text("第一行\r\n第二行", "第一行\n第二行"));
        assert!(verify_read_back_text("  完全一致文本  ", "完全一致文本"));
        assert!(verify_read_back_text("Personal Hub 记事本测试", "Personal Hub 记事本测试"));
    }

    #[test]
    fn test_foreground_safety_internal_null_and_mismatch_and_match() {
        #[cfg(target_os = "windows")]
        {
            let target = windows::Win32::Foundation::HWND(0x1234 as *mut _);
            let null_active = windows::Win32::Foundation::HWND(std::ptr::null_mut());
            let mismatch_active = windows::Win32::Foundation::HWND(0x5678 as *mut _);

            // 1. 注入空前台句柄：坚决阻断
            let res_null = win_ops::check_foreground_safety_internal(target, null_active);
            assert!(res_null.is_err(), "前台为空时必须返回错误阻断");
            let err_null = res_null.unwrap_err();
            assert!(
                err_null.contains("未能检测到有效前台焦点窗口"),
                "错误信息应明确提示未能检测到有效前台焦点窗口，实际: {}",
                err_null
            );

            // 2. 注入失配前台句柄：坚决阻断
            let res_mismatch = win_ops::check_foreground_safety_internal(target, mismatch_active);
            assert!(res_mismatch.is_err(), "前台失配时必须返回错误阻断");
            let err_mismatch = res_mismatch.unwrap_err();
            assert!(
                err_mismatch.contains("前台窗口安全防御已触发"),
                "错误信息应包含安全防御已触发，实际: {}",
                err_mismatch
            );
            assert!(
                err_mismatch.contains("4660") || err_mismatch.contains("22136") || err_mismatch.contains("HWND"),
                "错误信息应包含目标或活动 HWND 信息"
            );

            // 3. 注入匹配前台句柄：放行通过
            let res_match = win_ops::check_foreground_safety_internal(target, target);
            assert!(res_match.is_ok(), "前台句柄匹配时应成功放行");
        }
    }

    #[test]
    fn test_app_foreground_safety_internal() {
        // 1. 前台窗口为空（锁屏/失焦）阻断
        let res_null = win_ops::check_app_foreground_safety_internal(1000, 0, true);
        assert!(res_null.is_err());
        assert!(res_null.unwrap_err().contains("未能检测到有效前台焦点窗口"));

        // 2. 焦点切换到其他应用程序 PID 阻断
        let res_other = win_ops::check_app_foreground_safety_internal(1000, 2000, false);
        assert!(res_other.is_err());
        assert!(res_other.unwrap_err().contains("已离开 Personal Hub"));

        // 3. 焦点处于当前应用 PID 放行
        let res_ok = win_ops::check_app_foreground_safety_internal(1000, 1000, false);
        assert!(res_ok.is_ok());
    }

    #[test]
    fn test_task_cancellation_lifecycle() {
        let task_id = "task-test-cancel-123";
        let token = register_task(task_id);
        assert!(!token.load(Ordering::SeqCst));
        assert!(!is_task_cancelled(task_id));

        assert!(cancel_task(task_id));
        assert!(token.load(Ordering::SeqCst));
        assert!(is_task_cancelled(task_id));

        cleanup_task(task_id);
        assert!(!is_task_cancelled(task_id));
    }

    #[test]
    fn test_stop_button_halts_subsequent_steps() {
        let task_id = "test-stop-789";
        // 预设取消状态模拟用户点击停止
        let token = register_task(task_id);
        token.store(true, Ordering::SeqCst);

        let params = ComputerUseRunParams {
            task_id: task_id.to_string(),
            target_hwnd: 999999,
            test_text: "不应被输入的文本".to_string(),
            step_delay_ms: Some(10),
        };

        let res = run_notepad_automation(params);
        assert_eq!(res.status, "stopped");
        assert!(!res.success);
        assert!(res.steps.iter().any(|s| s.status == "stopped"));
        // 确认后续步骤未执行输入
        assert!(res.typed_text.is_empty());
    }

}
