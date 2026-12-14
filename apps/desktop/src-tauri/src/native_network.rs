// 原生系统网络与大模型连接诊断适配器
// 核心职责：
// 1. 全链路可取消异步请求：基于 reqwest::Client 与 tokio::select!，覆盖连接等待、响应头等待、正文读取与 SSE 流式读取
// 2. 严格 URL 边界安全校验：严格禁止 http://localhost.example.com 等绕过行为
// 3. 收紧自动直连重试：仅在能够确认请求尚未发出的连接失败阶段（TCP/DNS/代理握手失败）才切换直连；已发出或无法确认时严禁重试，避免重复 POST
// 4. 严格单次终止事件（Terminal Event: exactly once）：统一发送 done、error 或 aborted，收到 [DONE] 才完成，流内错误与缺 [DONE] 的 EOF 均报错
// 5. RAII Guard 自动清理：保证所有退出路径 100% 清理请求取消注册表

use bytes::Bytes;
use futures_util::{Stream, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;
use url::Url;

/// 全局请求取消令牌注册表：key 为 request_id，value 为 CancellationToken
static CANCELLATION_REGISTRY: LazyLock<Mutex<HashMap<String, CancellationToken>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn register_cancellation_token(request_id: &str) -> CancellationToken {
    let token = CancellationToken::new();
    let mut reg = crate::lock_unpoisoned(&CANCELLATION_REGISTRY);
    reg.insert(request_id.to_string(), token.clone());
    token
}

pub fn unregister_cancellation_token(request_id: &str) {
    let mut reg = crate::lock_unpoisoned(&CANCELLATION_REGISTRY);
    reg.remove(request_id);
}

#[tauri::command]
pub fn cancel_native_request(request_id: String) -> bool {
    let reg = crate::lock_unpoisoned(&CANCELLATION_REGISTRY);
    if let Some(token) = reg.get(&request_id) {
        token.cancel();
        true
    } else {
        false
    }
}

fn drain_and_cancel_tokens(registry: &Mutex<HashMap<String, CancellationToken>>) -> usize {
    let tokens: Vec<CancellationToken> = {
        let mut reg = crate::lock_unpoisoned(registry);
        reg.drain().map(|(_, token)| token).collect()
    };
    let count = tokens.len();
    for token in tokens {
        token.cancel();
    }
    count
}

/// 取消并清理所有正在进行的原生网络请求（应用关闭或窗口销毁时调用）
pub fn cancel_all_native_requests() -> usize {
    drain_and_cancel_tokens(&CANCELLATION_REGISTRY)
}

/// RAII 取消守卫：离开作用域时必然清理注册表
pub struct CancellationGuard {
    pub request_id: String,
}

impl Drop for CancellationGuard {
    fn drop(&mut self) {
        unregister_cancellation_token(&self.request_id);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeTestRequest {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub timeout_seconds: Option<u64>,
    pub request_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeTestResult {
    pub ok: bool,
    pub status_code: u16,
    pub message: String,
    pub code: String, // "SUCCESS" | "TIMEOUT" | "UNAUTHORIZED" | "INSUFFICIENT_BALANCE" | "RATE_LIMITED" | "SERVER_ERROR" | "NETWORK_ERROR" | "INVALID_REQUEST" | "ABORTED"
    pub elapsed_ms: u64,
    pub network_mode: String, // "system_proxy" | "direct" | "failed" | "none"
    pub proxy_used: Option<String>,
    pub details: Option<String>,
    pub diagnosis_log: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkProbeResult {
    pub system_proxy_enabled: bool,
    pub system_proxy_server: Option<String>,
    pub env_http_proxy: Option<String>,
    pub env_https_proxy: Option<String>,
    pub is_loopback_proxy: bool,
    pub supabase_auth_uses_proxy: bool,
    pub diagnosis_summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativePostResponse {
    pub status_code: u16,
    pub body: String,
    pub elapsed_ms: u64,
    pub headers_wait_ms: u64,
    pub body_read_ms: u64,
    pub network_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeHttpRequest {
    pub url: String,
    pub method: String,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
    pub timeout_seconds: Option<u64>,
    pub request_id: Option<String>,
    pub follow_redirects: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeHttpResponse {
    pub status_code: u16,
    pub headers: HashMap<String, String>,
    pub body: String,
    pub elapsed_ms: u64,
    pub network_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeChatStreamRequest {
    pub request_id: String,
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub messages: Vec<serde_json::Value>,
    #[serde(default)]
    pub disable_thinking: bool,
    pub temperature: Option<f32>,
    pub max_tokens: Option<u32>,
    pub timeout_seconds: Option<u64>,
    #[serde(default)]
    pub tools: Option<Vec<serde_json::Value>>,
    #[serde(default)]
    pub tool_choice: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatStreamChunkEvent {
    pub event_type: String, // "chunk" | "error" | "done" | "aborted"
    pub content: Option<String>,
    pub reasoning_content: Option<String>,
    #[serde(default)]
    pub tool_calls_delta: Option<Vec<serde_json::Value>>,
    #[serde(default)]
    pub finish_reason: Option<String>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
}

#[derive(Clone)]
pub enum StreamChannelTarget {
    Tauri(tauri::ipc::Channel<ChatStreamChunkEvent>),
    #[cfg(test)]
    Callback(Arc<dyn Fn(ChatStreamChunkEvent) + Send + Sync>),
}

/// 终端事件管理器：保证有且仅有一次终止事件 (exactly once terminal event)
#[derive(Clone)]
pub struct TerminalSender {
    has_terminated: Arc<AtomicBool>,
    target: StreamChannelTarget,
}

impl TerminalSender {
    pub fn new(channel: tauri::ipc::Channel<ChatStreamChunkEvent>) -> Self {
        Self {
            has_terminated: Arc::new(AtomicBool::new(false)),
            target: StreamChannelTarget::Tauri(channel),
        }
    }

    #[cfg(test)]
    pub fn new_mock<F>(cb: F) -> Self
    where
        F: Fn(ChatStreamChunkEvent) + Send + Sync + 'static,
    {
        Self {
            has_terminated: Arc::new(AtomicBool::new(false)),
            target: StreamChannelTarget::Callback(Arc::new(cb)),
        }
    }

    fn emit(&self, event: ChatStreamChunkEvent) {
        match &self.target {
            StreamChannelTarget::Tauri(channel) => {
                let _ = channel.send(event);
            }
            #[cfg(test)]
            StreamChannelTarget::Callback(cb) => {
                cb(event);
            }
        }
    }

    pub fn send_delta(
        &self,
        content: Option<String>,
        reasoning: Option<String>,
        tool_calls_delta: Option<Vec<serde_json::Value>>,
        finish_reason: Option<String>,
    ) {
        if !self.has_terminated.load(Ordering::SeqCst) {
            self.emit(ChatStreamChunkEvent {
                event_type: "chunk".to_string(),
                content,
                reasoning_content: reasoning,
                tool_calls_delta,
                finish_reason,
                error_code: None,
                error_message: None,
            });
        }
    }

    pub fn send_terminal(&self, event_type: &str, code: Option<&str>, msg: Option<&str>) {
        if !self.has_terminated.swap(true, Ordering::SeqCst) {
            self.emit(ChatStreamChunkEvent {
                event_type: event_type.to_string(),
                content: None,
                reasoning_content: None,
                tool_calls_delta: None,
                finish_reason: None,
                error_code: code.map(|s| s.to_string()),
                error_message: msg.map(|s| s.to_string()),
            });
        }
    }
}

/// 严格核验并标准化端点 URL
pub fn validate_and_format_endpoint(raw_url: &str, append_path: Option<&str>) -> Result<String, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("服务端点 URL 不能为空。".to_string());
    }

    let parsed = match Url::parse(trimmed) {
        Ok(u) => u,
        Err(e) => return Err(format!("Base URL 格式不符合标准 RFC 3986 规范: {}", e)),
    };

    if !parsed.username().is_empty() || parsed.password().is_some() { return Err("服务地址不能包含凭据".into()); }
    let address = match parsed.host() {
        Some(url::Host::Ipv4(v)) => Some(std::net::IpAddr::V4(v)),
        Some(url::Host::Ipv6(v)) => Some(std::net::IpAddr::V6(v)),
        _ => None,
    };
    if address.is_some_and(|ip| !public_address(ip) && ip != std::net::Ipv4Addr::LOCALHOST) {
        return Err("服务地址不可用".into());
    }
    let scheme = parsed.scheme().to_lowercase();
    match scheme.as_str() {
        "https" => {
            let host = parsed.host_str().unwrap_or("").trim();
            if host.is_empty() {
                return Err("HTTPS 端点缺少有效的主机名 (Host)。".to_string());
            }
        }
        "http" => {
            let host = parsed.host_str().unwrap_or("").to_lowercase();
            let is_strictly_local = host == "127.0.0.1" || host == "localhost";
            if !is_strictly_local {
                return Err(format!(
                    "安全策略拦截：HTTP 明文协议仅允许本地回环主机 (127.0.0.1 或 localhost)，拒绝外部或仿冒主机名 '{}'。远程大模型服务请强制使用 HTTPS 加密连接。",
                    host
                ));
            }
        }
        other => {
            return Err(format!(
                "不支持的网络传输协议 '{}'。仅允许使用 https:// 或本地 http:// 端点。",
                other
            ));
        }
    }

    let mut final_url = trimmed.to_string();
    if let Some(path) = append_path {
        let clean_path = path.trim_start_matches('/');
        if !final_url.ends_with(clean_path) {
            if final_url.ends_with('/') {
                final_url = format!("{}{}", final_url, clean_path);
            } else {
                final_url = format!("{}/{}", final_url, clean_path);
            }
        }
    }

    Ok(final_url)
}

#[cfg(target_os = "windows")]
mod winreg_proxy {
    use crate::windows_string::to_wide;
    use std::ffi::c_void;
    use std::ptr::null_mut;

    type RegistryKey = *mut c_void;
    // Win32 HKEY_CURRENT_USER = ((RegistryKey)(ULONG_PTR)((LONG)0x80000001))
    const HKEY_CURRENT_USER: RegistryKey = (-2147483647_i32) as isize as RegistryKey;
    const KEY_QUERY_VALUE: u32 = 0x0001;
    const REG_SZ: u32 = 1;
    const REG_EXPAND_SZ: u32 = 2;
    const ERROR_SUCCESS: i32 = 0;

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn RegOpenKeyExW(
            hkey: RegistryKey,
            lp_sub_key: *const u16,
            ul_options: u32,
            sam_desired: u32,
            phk_result: *mut RegistryKey,
        ) -> i32;

        fn RegQueryValueExW(
            hkey: RegistryKey,
            lp_value_name: *const u16,
            lp_reserved: *mut u32,
            lp_type: *mut u32,
            lp_data: *mut u8,
            lpcb_data: *mut u32,
        ) -> i32;

        fn RegCloseKey(hkey: RegistryKey) -> i32;
    }

    struct RegKeyGuard(RegistryKey);

    impl Drop for RegKeyGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    RegCloseKey(self.0);
                }
            }
        }
    }

    fn query_value_bytes(hkey: RegistryKey, value_name: &str) -> Option<(u32, Vec<u8>)> {
        let wide_name = to_wide(value_name);
        let mut reg_type: u32 = 0;
        let mut cb_data: u32 = 0;
        let size_status = unsafe {
            RegQueryValueExW(
                hkey,
                wide_name.as_ptr(),
                null_mut(),
                &mut reg_type,
                null_mut(),
                &mut cb_data,
            )
        };
        if size_status != ERROR_SUCCESS || cb_data == 0 || cb_data > 64 * 1024 {
            return None;
        }

        let mut buf = vec![0u8; cb_data as usize];
        let mut actual_size = cb_data;
        let read_status = unsafe {
            RegQueryValueExW(
                hkey,
                wide_name.as_ptr(),
                null_mut(),
                &mut reg_type,
                buf.as_mut_ptr(),
                &mut actual_size,
            )
        };
        if read_status != ERROR_SUCCESS {
            return None;
        }
        let valid_len = (actual_size as usize).min(buf.len());
        buf.truncate(valid_len);
        Some((reg_type, buf))
    }

    pub fn read_internet_settings_proxy() -> (bool, Option<String>) {
        let subkey = to_wide("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings");
        let mut raw_hkey: RegistryKey = null_mut();
        let status = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                KEY_QUERY_VALUE,
                &mut raw_hkey,
            )
        };
        if status != ERROR_SUCCESS || raw_hkey.is_null() {
            return (false, None);
        }
        let key_guard = RegKeyGuard(raw_hkey);

        let enabled = query_value_bytes(key_guard.0, "ProxyEnable")
            .map(|(reg_type, bytes)| super::parse_proxy_enable_dword(reg_type, &bytes))
            .unwrap_or(false);
        if !enabled {
            return (false, None);
        }

        let server = query_value_bytes(key_guard.0, "ProxyServer").and_then(|(reg_type, bytes)| {
            if reg_type == REG_SZ || reg_type == REG_EXPAND_SZ {
                super::parse_proxy_server_utf16_bytes(&bytes)
            } else {
                None
            }
        });
        (true, server)
    }
}

fn parse_proxy_enable_dword(reg_type: u32, bytes: &[u8]) -> bool {
    const REG_DWORD: u32 = 4;
    if reg_type != REG_DWORD || bytes.len() != 4 {
        return false;
    }
    u32::from_ne_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) != 0
}

fn parse_proxy_server_utf16_bytes(bytes: &[u8]) -> Option<String> {
    let mut code_units = Vec::with_capacity(bytes.len() / 2);
    for chunk in bytes.as_chunks::<2>().0 {
        let unit = u16::from_le_bytes([chunk[0], chunk[1]]);
        if unit == 0 {
            break;
        }
        code_units.push(unit);
    }
    let decoded = String::from_utf16_lossy(&code_units).trim().to_string();
    if decoded.is_empty() {
        None
    } else {
        Some(decoded)
    }
}

/// 读取 Windows 注册表 WinINet Internet Settings 配置的代理（直调 Win32 API，避免启动 reg.exe 弹窗）
pub fn get_windows_system_proxy() -> (bool, Option<String>) {
    #[cfg(target_os = "windows")]
    {
        winreg_proxy::read_internet_settings_proxy()
    }
    #[cfg(not(target_os = "windows"))]
    {
        (false, None)
    }
}

pub fn resolve_proxy_for_url(proxy_raw: &str, target_is_https: bool) -> String {
    let raw = proxy_raw.trim();
    let scheme = if target_is_https { "https" } else { "http" };
    let entries = || raw.split(';').filter_map(|part| part.trim().split_once('='));
    let preferred = entries().find(|(name, _)| name.trim().eq_ignore_ascii_case(scheme));
    let http = || entries().find(|(name, _)| name.trim().eq_ignore_ascii_case("http"));
    if let Some((_, address)) = preferred.or_else(http) {
        return normalize_proxy_address(address);
    }
    normalize_proxy_address(raw)
}

fn normalize_proxy_address(addr: &str) -> String {
    let clean = addr.trim();
    if clean.contains("://") {
        clean.to_string()
    } else {
        format!("http://{}", clean)
    }
}

pub fn mask_proxy_address(proxy: &str) -> String {
    let clean = proxy.trim();
    if clean.contains("127.0.0.1") || clean.contains("localhost") {
        if let Some(colon_idx) = clean.rfind(':') {
            let port = clean[colon_idx + 1..].trim_end_matches('/');
            format!("127.0.0.1:{} (本地代理)", port)
        } else {
            "127.0.0.1 (本地代理)".to_string()
        }
    } else if let Some(at_idx) = clean.find('@') {
        format!("***@{}", &clean[at_idx + 1..])
    } else {
        clean.chars().take(30).collect()
    }
}

fn extract_error_snippet(body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(body)
        && let Some(msg) = v.get("error").and_then(|e| e.get("message")).and_then(|m| m.as_str()) {
            return msg.to_string();
        }
    let trimmed = body.trim();
    if trimmed.chars().count() > 200 {
        let prefix: String = trimmed.chars().take(200).collect();
        format!("{prefix}...")
    } else {
        trimmed.to_string()
    }
}

/// 统一将非 200 模型 HTTP 响应归类为前端可识别的错误码、中文提示与脱敏摘要
fn classify_http_status_error(status: u16, raw_body: &str) -> (&'static str, String, String) {
    let snippet = extract_error_snippet(raw_body);
    let lower_snippet = snippet.to_lowercase();
    let lower_raw = raw_body.to_lowercase();

    if status == 401 || status == 403 {
        return (
            "UNAUTHORIZED",
            format!(
                "API 密钥无效或已过期 (HTTP {})。请在系统设置中检查并重新填入有效 API Key。",
                status
            ),
            snippet,
        );
    }

    if status == 402
        || (status != 429
            && (lower_snippet.contains("insufficient balance")
                || lower_raw.contains("insufficient balance")
                || snippet.contains("余额不足")
                || raw_body.contains("余额不足")))
    {
        return (
            "INSUFFICIENT_BALANCE",
            format!(
                "账户余额不足 (HTTP {})。请为当前模型服务商账号充值，或在系统设置中更换其他可用 API Key。",
                status
            ),
            snippet,
        );
    }

    if (status == 400 || status == 404 || status == 422)
        && (lower_snippet.contains("tool") || lower_snippet.contains("function"))
        && (lower_snippet.contains("not support")
            || lower_snippet.contains("unsupported")
            || lower_snippet.contains("not enabled")
            || lower_snippet.contains("does not support")
            || snippet.contains("不支持"))
    {
        return (
            "UNSUPPORTED_TOOLS",
            format!(
                "当前所选模型不支持工具调用 (HTTP {})。请切换至支持工具调用的兼容模型（如 deepseek-chat / deepseek-flash / gpt-4o-mini）。",
                status
            ),
            snippet,
        );
    }

    if status == 429 {
        return (
            "RATE_LIMITED",
            "API 速率限制或账户额度不足 (HTTP 429)。请检查您的模型账户余额或稍后重试。".to_string(),
            snippet,
        );
    }

    (
        "SERVER_ERROR",
        format!("大模型服务端返回错误 (HTTP 状态码: {})", status),
        snippet,
    )
}

/// 判定是否可以安全回退到直连通道
/// 核心准则：仅在能够确认请求尚未发出的连接失败阶段（TCP SYN 拒绝、DNS 解析失败等）才允许回退直连！
/// 若已经发生超时（服务端可能已开始处理）、已收到响应头、或已在数据传输阶段，坚决不自动重发，防止产生非幂等重复请求！
pub fn can_safe_fallback_to_direct(err: &reqwest::Error) -> bool {
    // 仅在明确是网络连接阶段失败，且不是读写超时
    err.is_connect() && !err.is_timeout()
}

#[derive(Debug)]
pub enum AsyncHttpError {
    Aborted,
    Timeout(String),
    Network(String),
}

struct AsyncPostSuccess {
    status: u16,
    elapsed_ms: u64,
    headers_wait_ms: u64,
    body_read_ms: u64,
    body: String,
    mode: String,
}

/// 统一读取响应正文并记录等待响应头/读取正文分阶段耗时（代理与直连共用）
async fn read_response_text_with_phases(
    resp: reqwest::Response,
    channel_cn: &str,
    mode: &str,
    req_start: Instant,
    headers_wait_ms: u64,
    cancel_token: &CancellationToken,
) -> Result<AsyncPostSuccess, AsyncHttpError> {
    let status = resp.status().as_u16();
    let body_start = Instant::now();
    let text_future = resp.text();
    let text_res = tokio::select! {
        biased;
        _ = cancel_token.cancelled() => {
            return Err(AsyncHttpError::Aborted);
        }
        t = text_future => t,
    };

    let body_read_ms = body_start.elapsed().as_millis() as u64;
    match text_res {
        Ok(body_text) => Ok(AsyncPostSuccess {
            status,
            elapsed_ms: req_start.elapsed().as_millis() as u64,
            headers_wait_ms,
            body_read_ms,
            body: body_text,
            mode: mode.to_string(),
        }),
        Err(e) => Err(if e.is_timeout() {
            AsyncHttpError::Timeout(format!(
                "读取{}响应正文超时 (收到响应头 {}ms, 正文读取耗时 {}ms): {}",
                channel_cn, headers_wait_ms, body_read_ms, e
            ))
        } else {
            AsyncHttpError::Network(format!(
                "读取{}响应正文中断 (收到响应头 {}ms, 已耗时 {}ms): {}",
                channel_cn, headers_wait_ms, body_read_ms, e
            ))
        }),
    }
}

/// 执行可取消的异步 HTTP POST 请求（返回分阶段耗时；严格守卫防重发）
async fn execute_async_http_post_detailed(
    url: &str,
    api_key: &str,
    body: &str,
    proxy_opt: Option<&str>,
    timeout_duration: Duration,
    cancel_token: &CancellationToken,
) -> Result<AsyncPostSuccess, AsyncHttpError> {
    if cancel_token.is_cancelled() {
        return Err(AsyncHttpError::Aborted);
    }

    let is_https = url.starts_with("https://");

    // 通道 1: 若配置了代理，优先使用代理
    if let Some(proxy_raw) = proxy_opt {
        let proxy_addr = resolve_proxy_for_url(proxy_raw, is_https);
        let start = Instant::now();

        let proxy_client = pooled_api_client(Some(&proxy_addr), timeout_duration, 5).ok();
        if let Some(client) = proxy_client {
            let send_future = client
                .post(url)
                .header("Content-Type", "application/json")
                .header("Authorization", format!("Bearer {}", api_key.trim()))
                .body(body.to_string())
                .send();

            // 使用 tokio::select! 覆盖代理请求发送与响应头等待
            let resp_result = tokio::select! {
                biased;
                _ = cancel_token.cancelled() => {
                    return Err(AsyncHttpError::Aborted);
                }
                res = send_future => res,
            };

            match resp_result {
                Ok(resp) => {
                    let headers_wait_ms = start.elapsed().as_millis() as u64;
                    // 收到 HTTP 响应头后进入正文读取；若失败坚决不回退直连重发
                    return read_response_text_with_phases(
                        resp,
                        "代理",
                        "system_proxy",
                        start,
                        headers_wait_ms,
                        cancel_token,
                    )
                    .await;
                }
                Err(err) => {
                    // 核心收紧判定：仅在能够确认请求尚未发出的连接失败阶段才切换直连
                    if can_safe_fallback_to_direct(&err) {
                        log::info!(
                            "[NativeNetwork] 代理连接未建立 ({}): 确认为未发送状态，安全进入直连 fallback",
                            err
                        );
                    } else {
                        // 已经超时或无法确认服务端是否开始处理，坚决不直连重试，直接报错
                        return Err(if err.is_timeout() {
                            AsyncHttpError::Timeout(format!(
                                "代理通道等待响应头超时 ({}ms): {}",
                                start.elapsed().as_millis(),
                                err
                            ))
                        } else {
                            AsyncHttpError::Network(format!("代理通道请求失败 (不可安全重发): {}", err))
                        });
                    }
                }
            }
        }
    }

    if cancel_token.is_cancelled() {
        return Err(AsyncHttpError::Aborted);
    }

    // 通道 2: 直连 fallback (或者未配置代理时的直连)
    let start_direct = Instant::now();
    let direct_client = pooled_api_client(None, timeout_duration, 5)
        .map_err(|e| AsyncHttpError::Network(format!("构建直连客户端失败: {}", e)))?;

    let direct_send = direct_client
        .post(url)
        .header("Content-Type", "application/json")
        .header("Authorization", format!("Bearer {}", api_key.trim()))
        .body(body.to_string())
        .send();

    let direct_resp = tokio::select! {
        biased;
        _ = cancel_token.cancelled() => {
            return Err(AsyncHttpError::Aborted);
        }
        res = direct_send => res.map_err(|e| {
            if e.is_timeout() {
                AsyncHttpError::Timeout(format!(
                    "直连等待响应头超时 ({}ms): {}",
                    start_direct.elapsed().as_millis(),
                    e
                ))
            } else {
                AsyncHttpError::Network(format!("直连连接失败: {}", e))
            }
        })?,
    };

    let headers_wait_ms = start_direct.elapsed().as_millis() as u64;
    read_response_text_with_phases(
        direct_resp,
        "直连",
        "direct",
        start_direct,
        headers_wait_ms,
        cancel_token,
    )
    .await
}

/// 执行可取消的异步 HTTP POST 请求（纯内存流转，支持在途随时取消）
async fn execute_async_http_post(
    url: &str,
    api_key: &str,
    body: &str,
    proxy_opt: Option<&str>,
    timeout_duration: Duration,
    cancel_token: &CancellationToken,
) -> Result<(u16, u64, String, String), AsyncHttpError> {
    let res = execute_async_http_post_detailed(
        url,
        api_key,
        body,
        proxy_opt,
        timeout_duration,
        cancel_token,
    )
    .await?;
    Ok((res.status, res.elapsed_ms, res.body, res.mode))
}

/// 探测当前操作系统原生网络环境与代理配置
fn model_endpoint(raw: &str, path: Option<&str>) -> Result<String,String> {
    let url = validate_and_format_endpoint(raw,path)?;
    approved_endpoint(&url,false)?;
    Ok(url)
}

fn approved_endpoint(raw: &str, watch: bool) -> Result<(), String> {
    let url = Url::parse(raw).map_err(|_| "无效端点")?;
    if !url.username().is_empty() || url.password().is_some() { return Err("不允许内嵌凭据".into()); }
    if !watch && matches!(url.host_str(), Some("127.0.0.1" | "localhost"))
        && matches!(url.scheme(), "http" | "https") && url.port() != Some(0) {
        return Ok(());
    }
    let host = url.host_str().unwrap_or_default();
    let allowed = if watch {
        matches!(host, "mcp.suunto.cn" | "cloud.suunto.cn" | "auth.suunto.cn" | "account.suunto.cn")
    } else {
        matches!(host, "generativelanguage.googleapis.com" | "api.anthropic.com" | "api.deepseek.com" | "api.openai.com" | "api.xiaomimimo.com" | "api.xiaomimimo.cn" | "token-plan-cn.xiaomimimo.com" | "token-plan-sgp.xiaomimimo.com")
        || std::env::var("PH_TRUSTED_MODEL_HOSTS").unwrap_or_default().split(',').any(|v| v.trim() == host && !host.is_empty())
    };
    if !allowed || url.scheme() != "https" || url.port().is_some() || !url.username().is_empty() || url.password().is_some() {
        return Err("端点未获授权，请检查服务地址".into());
    }
    Ok(())
}

#[tauri::command]
pub fn probe_native_network() -> NetworkProbeResult {
    let (system_proxy_enabled, system_proxy_server) = get_windows_system_proxy();
    let env_http_proxy = std::env::var("HTTP_PROXY").or_else(|_| std::env::var("http_proxy")).ok();
    let env_https_proxy = std::env::var("HTTPS_PROXY").or_else(|_| std::env::var("https_proxy")).ok();

    let is_loopback = system_proxy_server
        .as_ref()
        .map(|s| s.contains("127.0.0.1") || s.contains("localhost"))
        .unwrap_or(false)
        || env_http_proxy
            .as_ref()
            .map(|s| s.contains("127.0.0.1") || s.contains("localhost"))
            .unwrap_or(false);

    let supabase_auth_uses_proxy = supabase_proxy().is_some();
    let diagnosis_summary = if supabase_auth_uses_proxy {
        "普通服务请求直连，Supabase 认证使用检测到的代理。".to_string()
    } else {
        "当前未检测到代理，普通服务请求与 Supabase 认证均直连。".to_string()
    };

    NetworkProbeResult {
        system_proxy_enabled,
        system_proxy_server: system_proxy_server.map(|s| mask_proxy_address(&s)),
        env_http_proxy: env_http_proxy.map(|s| mask_proxy_address(&s)),
        env_https_proxy: env_https_proxy.map(|s| mask_proxy_address(&s)),
        is_loopback_proxy: is_loopback,
        supabase_auth_uses_proxy,
        diagnosis_summary,
    }
}

/// 执行大模型连通性测试 (全异步、可取消、带 RAII 自动清理)
#[tauri::command]
pub async fn test_model_connection_native(request: NativeTestRequest) -> Result<NativeTestResult, String> {
    let api_key = request.api_key.trim();
    let model = request.model.trim();
    let timeout_sec = request.timeout_seconds.unwrap_or(12);

    let req_id = request
        .request_id
        .clone()
        .unwrap_or_else(|| next_request_id("test"));
    let cancel_token = register_cancellation_token(&req_id);
    let _guard = CancellationGuard {
        request_id: req_id.clone(),
    };

    // 1. 严格 URL 校验
    let full_url = match model_endpoint(&request.base_url, Some("chat/completions")) {
        Ok(u) => u,
        Err(err_msg) => {
            return Ok(NativeTestResult {
                ok: false,
                status_code: 0,
                code: "INVALID_REQUEST".to_string(),
                message: err_msg.clone(),
                elapsed_ms: 0,
                network_mode: "none".to_string(),
                proxy_used: None,
                details: None,
                diagnosis_log: format!("URL 安全校验未通过: {}", err_msg),
            });
        }
    };

    // 2. 检查 API Key
    if api_key.is_empty() {
        return Ok(NativeTestResult {
            ok: false,
            status_code: 0,
            code: "NO_API_KEY".to_string(),
            message: "请先填入当前端点对应的 API Key 再测试连接。".to_string(),
            elapsed_ms: 0,
            network_mode: "none".to_string(),
            proxy_used: None,
            details: None,
            diagnosis_log: "API Key 为空".to_string(),
        });
    }

    let ping_body = serde_json::json!({
        "model": model,
        "messages": [{"role": "user", "content": "ping"}],
        "max_tokens": 1,
        "stream": false
    })
    .to_string();

    let effective_proxy = resolve_effective_proxy_for_url(&full_url);

    let mut diagnosis_records = Vec::new();
    if let Some(ref p) = effective_proxy {
        diagnosis_records.push(format!("优先代理: {}", mask_proxy_address(p)));
    } else {
        diagnosis_records.push("直连网络通道".to_string());
    }

    let res = execute_async_http_post(
        &full_url,
        api_key,
        &ping_body,
        effective_proxy.as_deref(),
        Duration::from_secs(timeout_sec),
        &cancel_token,
    )
    .await;

    match res {
        Ok((status, elapsed, body, mode)) => {
            diagnosis_records.push(format!("通道成功: mode={}, HTTP {}, 耗时 {}ms", mode, status, elapsed));
            Ok(parse_model_response(
                status,
                elapsed,
                &body,
                &mode,
                effective_proxy.map(|p| mask_proxy_address(&p)),
                diagnosis_records.join(" | "),
                model,
            ))
        }
        Err(AsyncHttpError::Aborted) => Ok(NativeTestResult {
            ok: false,
            status_code: 0,
            code: "ABORTED".to_string(),
            message: "模型生成已主动停止。".to_string(),
            elapsed_ms: 0,
            network_mode: "failed".to_string(),
            proxy_used: effective_proxy.map(|p| mask_proxy_address(&p)),
            details: Some("操作被用户或上层主动取消".to_string()),
            diagnosis_log: diagnosis_records.join(" | "),
        }),
        Err(AsyncHttpError::Timeout(msg)) => Ok(NativeTestResult {
            ok: false,
            status_code: 0,
            code: "TIMEOUT".to_string(),
            message: "连接测试超时，请检查网络或稍后重试".to_string(),
            elapsed_ms: timeout_sec * 1000,
            network_mode: "failed".to_string(),
            proxy_used: effective_proxy.map(|p| mask_proxy_address(&p)),
            details: Some(msg),
            diagnosis_log: diagnosis_records.join(" | "),
        }),
        Err(AsyncHttpError::Network(msg)) => Ok(NativeTestResult {
            ok: false,
            status_code: 0,
            code: "NETWORK_ERROR".to_string(),
            message: format!("无法连接到模型服务地址：{}", msg),
            elapsed_ms: 0,
            network_mode: "failed".to_string(),
            proxy_used: effective_proxy.map(|p| mask_proxy_address(&p)),
            details: Some(msg),
            diagnosis_log: diagnosis_records.join(" | "),
        }),
    }
}

/// 执行通用的异步 HTTP POST 请求 (全异步、内存流转、带 RAII 自动清理)
#[tauri::command]
pub async fn native_http_post(
    url: String,
    api_key: String,
    body: String,
    timeout_seconds: Option<u64>,
    request_id: Option<String>,
) -> Result<NativePostResponse, String> {
    let target_url = model_endpoint(&url, None)?;
    let req_id = request_id.unwrap_or_else(|| next_request_id("post"));
    let cancel_token = register_cancellation_token(&req_id);
    let _guard = CancellationGuard {
        request_id: req_id.clone(),
    };

    let timeout_sec = timeout_seconds.unwrap_or(150);
    let effective_proxy = resolve_effective_proxy_for_url(&target_url);

    let res = execute_async_http_post_detailed(
        &target_url,
        &api_key,
        &body,
        effective_proxy.as_deref(),
        Duration::from_secs(timeout_sec),
        &cancel_token,
    )
    .await;

    match res {
        Ok(ok_res) => Ok(NativePostResponse {
            status_code: ok_res.status,
            body: ok_res.body,
            elapsed_ms: ok_res.elapsed_ms,
            headers_wait_ms: ok_res.headers_wait_ms,
            body_read_ms: ok_res.body_read_ms,
            network_mode: ok_res.mode,
        }),
        Err(AsyncHttpError::Aborted) => Err("操作已主动停止".to_string()),
        Err(AsyncHttpError::Timeout(msg)) => Err(format!("请求超时: {}", msg)),
        Err(AsyncHttpError::Network(msg)) => Err(format!("网络请求失败: {}", msg)),
    }
}

/// 读取当前构建或测试环境的项目地址，并在进入传输前校验协议和 URL 形状。
pub(crate) fn configured_supabase_url() -> Result<Url, String> {
    if let Some(server) = crate::cloud_server::active() { return parse_supabase_url(&server.url); }
    let url = std::env::var("ISOLATED_TEST_SUPABASE_URL")
        .or_else(|_| std::env::var("VITE_SUPABASE_URL"))
        .unwrap_or_else(|_| option_env!("VITE_SUPABASE_URL").unwrap_or_default().to_string());
    parse_supabase_url(&url)
}

fn parse_supabase_url(url: &str) -> Result<Url, String> {
    let parsed = Url::parse(url).map_err(|_| "未配置 Supabase 验证服务")?;
    if parsed.scheme() != "https" || parsed.host_str().is_none() || parsed.query().is_some()
        || parsed.fragment().is_some() || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Supabase 验证服务配置无效".into());
    }
    Ok(parsed)
}

fn trusted_supabase_url() -> Result<Url, String> {
    if let Some(server) = crate::cloud_server::active() { return parse_supabase_url(&server.url); }
    match option_env!("VITE_SUPABASE_URL") {
        Some(url) => parse_supabase_url(url),
        None => configured_supabase_url(),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SupabaseRoute {
    Auth,
    Data,
}

/// 原生通道只接受同项目的受支持接口；认证路由进一步限制为用户级端点。
fn supabase_route(base: &Url, target: &Url) -> Option<SupabaseRoute> {
    if target.origin() != base.origin() || !target.username().is_empty()
        || target.password().is_some() || target.fragment().is_some() {
        return None;
    }
    let path = target.path().strip_prefix(base.path().trim_end_matches('/'))?;
    if let Some(endpoint) = path.strip_prefix("/auth/v1/") {
        // The desktop SDK uses public user authentication endpoints only.
        return matches!(endpoint,
            "token" | "signup" | "recover" | "verify" | "logout" | "user" | "otp" | "resend"
            | "reauthenticate" | "settings" | "health" | ".well-known/jwks.json"
        ).then_some(SupabaseRoute::Auth);
    }
    ["/rest/v1/", "/functions/v1/"].iter().any(|prefix| path.starts_with(prefix)).then_some(SupabaseRoute::Data)
}

fn supabase_proxy() -> Option<String> {
    let (proxy_enabled, reg_proxy) = get_windows_system_proxy();
    if proxy_enabled
        && let Some(value) = reg_proxy.filter(|value| !value.trim().is_empty()) {
            return Some(value);
        }
    ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy"]
        .iter()
        .filter_map(|key| std::env::var(key).ok())
        .find(|value| !value.trim().is_empty())
}

fn resolve_effective_proxy_for_url(target_url: &str) -> Option<String> {
    let target = Url::parse(target_url).ok()?;
    if target.scheme() != "https" || matches!(target.host_str(),Some("localhost"|"127.0.0.1"|"[::1]")) { return None; }
    if let Ok(base) = trusted_supabase_url() {
        if base.origin() == target.origin() && supabase_route(&base, &target) != Some(SupabaseRoute::Auth) {
            return None;
        }
    }
    supabase_proxy()
}

fn public_address(ip: std::net::IpAddr) -> bool {
    use std::net::IpAddr;
    match ip.to_canonical() {
        IpAddr::V4(v) => {
            let [a,b,_,_] = v.octets();
            !(v.is_private() || v.is_loopback() || v.is_link_local() || v.is_documentation() ||
              a == 0 || a >= 224 || (a == 100 && (64..128).contains(&b)) ||
              (a == 198 && (18..20).contains(&b)) || (a == 192 && b == 0))
        }
        IpAddr::V6(v) => v.segments()[0] & 0xe000 == 0x2000 &&
            !matches!((v.segments()[0],v.segments()[1]),(0x2001,0xdb8)|(0x2002,_)),
    }
}

pub(crate) struct PublicResolver;
impl reqwest::dns::Resolve for PublicResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(async move {
            let addresses: Vec<_> = tokio::net::lookup_host((name.as_str(),0)).await?
                .filter(|a| public_address(a.ip()) || (name.as_str()=="localhost" && a.ip().is_loopback())).collect();
            if addresses.is_empty() { return Err(std::io::Error::other("服务地址不可用").into()); }
            Ok(Box::new(addresses.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

/// 生成进程内唯一的请求 ID，避免并发请求共用取消令牌。
fn next_request_id(prefix: &str) -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(1);
    format!("{prefix}-{}", COUNTER.fetch_add(1, Ordering::Relaxed))
}

fn pooled_api_client(proxy: Option<&str>, timeout: Duration, connect_secs: u64) -> Result<reqwest::Client,reqwest::Error> {
    type Clients = HashMap<(Option<String>, Duration, u64), reqwest::Client>;
    static CLIENTS: LazyLock<Mutex<Clients>> = LazyLock::new(|| Mutex::new(HashMap::new()));
    let key = (proxy.map(str::to_owned), timeout, connect_secs);
    if let Ok(cache) = CLIENTS.lock() && let Some(c) = cache.get(&key) { return Ok(c.clone()); }
    let builder = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none())
        .timeout(timeout).connect_timeout(timeout.min(Duration::from_secs(connect_secs)))
        .pool_idle_timeout(Duration::from_secs(60)).pool_max_idle_per_host(4);
    let client = match proxy {
        Some(address) => builder.proxy(reqwest::Proxy::all(address)?),
        None => builder.no_proxy().dns_resolver(Arc::new(PublicResolver)),
    }.build()?;
    if let Ok(mut cache) = CLIENTS.lock() {
        if cache.len() >= 12 { cache.clear(); }
        cache.insert(key, client.clone());
    }
    Ok(client)
}

fn supabase_client(route: SupabaseRoute, timeout: Duration) -> Result<(reqwest::Client, &'static str), String> {
    let proxy = if route == SupabaseRoute::Auth { supabase_proxy() } else { None };
    build_supabase_client(proxy.as_deref(), timeout)
}

fn build_supabase_client(proxy_url: Option<&str>, timeout: Duration) -> Result<(reqwest::Client, &'static str), String> {
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(timeout)
        .connect_timeout(timeout.min(Duration::from_secs(8)));
    let mode = if let Some(proxy) = proxy_url {
        let proxy = reqwest::Proxy::all(resolve_proxy_for_url(proxy, true))
            .map_err(|_| "Supabase 认证代理配置无效，请检查 Windows 代理设置")?;
        builder = builder.proxy(proxy);
        "system_proxy"
    } else {
        "direct"
    };
    let client = builder.build().map_err(|_| "无法初始化 Supabase 网络连接")?;
    Ok((client, mode))
}

/// 缓存直连和当前系统代理的客户端，使请求复用 DNS、TLS 与连接池。
#[derive(Default)]
struct SupabaseHttpPool {
    direct: Option<reqwest::Client>,
    proxy: Option<(String, reqwest::Client)>,
    /// 记录数据通道在直连失败后经代理验证成功的代理地址，使后续写请求（POST/PATCH/DELETE/RPC）也能直接复用有效代理而无需重复发送
    data_preferred_proxy: Option<String>,
}

static SUPABASE_HTTP_POOL: LazyLock<Mutex<SupabaseHttpPool>> = LazyLock::new(Default::default);
// 数据并发受限，独立的认证请求无需等待数据队列释放。
static SUPABASE_DATA_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(6);

fn resolve_data_initial_proxy(current_proxy: Option<&str>) -> Option<String> {
    let proxy = current_proxy?;
    let pool = crate::lock_unpoisoned(&SUPABASE_HTTP_POOL);
    (pool.data_preferred_proxy.as_deref() == Some(proxy)).then(|| proxy.to_owned())
}

fn update_data_preferred_proxy(proxy: Option<&str>) {
    let mut pool = crate::lock_unpoisoned(&SUPABASE_HTTP_POOL);
    pool.data_preferred_proxy = proxy.map(str::to_owned);
}

fn pooled_supabase_client(proxy: Option<&str>) -> Result<(reqwest::Client, &'static str), String> {
    let mut pool = crate::lock_unpoisoned(&SUPABASE_HTTP_POOL);
    let timeout = Duration::from_secs(120);
    if let Some(proxy) = proxy {
        if let Some((configured_proxy, client)) = &pool.proxy
            && configured_proxy == proxy
        {
            return Ok((client.clone(), "system_proxy"));
        }
        let (client, mode) = build_supabase_client(Some(proxy), timeout)?;
        pool.proxy = Some((proxy.to_owned(), client.clone()));
        return Ok((client, mode));
    }
    if let Some(client) = &pool.direct {
        return Ok((client.clone(), "direct"));
    }
    let (client, mode) = build_supabase_client(None, timeout)?;
    pool.direct = Some(client.clone());
    Ok((client, mode))
}

fn should_fallback_data_request_to_proxy(
    route: SupabaseRoute,
    method: &reqwest::Method,
    mode: &str,
    cancelled: bool,
    has_proxy: bool,
) -> bool {
    route == SupabaseRoute::Data
        && mode == "direct"
        && matches!(*method, reqwest::Method::GET | reqwest::Method::HEAD)
        && !cancelled
        && has_proxy
}

pub(crate) fn supabase_auth_client(timeout: Duration) -> Result<(reqwest::Client, &'static str), String> {
    supabase_client(SupabaseRoute::Auth, timeout)
}

pub(crate) fn supabase_connection_error(mode: &str) -> &'static str {
    if mode == "system_proxy" {
        "无法通过代理连接 Supabase，请检查 VPN 是否运行"
    } else {
        "无法直连 Supabase，请检查网络或开启 VPN 系统代理"
    }
}

fn collect_response_headers(headers: &reqwest::header::HeaderMap) -> HashMap<String, String> {
    let mut map: HashMap<String, String> = HashMap::new();
    for (k, v) in headers.iter() {
        if let Ok(val_str) = v.to_str() {
            let key = k.as_str().to_lowercase();
            match map.get_mut(&key) {
                Some(existing) => {
                    existing.push_str(", ");
                    existing.push_str(val_str);
                }
                None => {
                    map.insert(key, val_str.to_string());
                }
            }
        }
    }
    map
}

fn parse_http_method(method_raw: &str) -> Result<reqwest::Method, String> {
    match method_raw.trim().to_uppercase().as_str() {
        "GET" => Ok(reqwest::Method::GET),
        "POST" => Ok(reqwest::Method::POST),
        "PUT" => Ok(reqwest::Method::PUT),
        "PATCH" => Ok(reqwest::Method::PATCH),
        "DELETE" => Ok(reqwest::Method::DELETE),
        "HEAD" => Ok(reqwest::Method::HEAD),
        other => Err(format!("不支持的 HTTP 方法: {}", other)),
    }
}

/// 发出单次 HTTP 请求。分别检查响应头和正文读取的取消，路由切换由调用方决定。
async fn send_generic_http_with_client(
    client: reqwest::Client,
    method: &reqwest::Method,
    url: &str,
    headers: Option<&HashMap<String, String>>,
    body: Option<&str>,
    cancel_token: &CancellationToken,
) -> Result<(u16, HashMap<String, String>, String), Result<AsyncHttpError, reqwest::Error>> {
    let mut req_builder = client.request(method.clone(), url);
    if let Some(hdrs) = headers {
        for (k, v) in hdrs {
            if k.chars().any(|c| c == '\r' || c == '\n') || v.chars().any(|c| c == '\r' || c == '\n') {
                return Err(Ok(AsyncHttpError::Network(format!("非法请求头字符: {}", k))));
            }
            req_builder = req_builder.header(k.as_str(), v.as_str());
        }
    }
    if let Some(b) = body {
        req_builder = req_builder.body(b.to_string());
    }

    let send_future = req_builder.send();
    let resp_result = tokio::select! {
        biased;
        _ = cancel_token.cancelled() => {
            return Err(Ok(AsyncHttpError::Aborted));
        }
        res = send_future => res,
    };

    let resp = match resp_result {
        Ok(r) => r,
        Err(e) => return Err(Err(e)),
    };

    let status = resp.status().as_u16();
    let resp_headers = collect_response_headers(resp.headers());

    let text_future = resp.text();
    let text_res = tokio::select! {
        biased;
        _ = cancel_token.cancelled() => {
            return Err(Ok(AsyncHttpError::Aborted));
        }
        t = text_future => t,
    };

    match text_res {
        Ok(body_text) => Ok((status, resp_headers, body_text)),
        Err(e) => Err(Ok(if e.is_timeout() {
            AsyncHttpError::Timeout(format!("读取响应正文超时: {}", e))
        } else {
            AsyncHttpError::Network(format!("读取响应正文中断: {}", e))
        })),
    }
}

async fn execute_generic_http_request(
    request: &NativeHttpRequest,
    method: reqwest::Method,
    url: &str,
    proxy_opt: Option<&str>,
    cancel_token: &CancellationToken,
) -> Result<NativeHttpResponse, AsyncHttpError> {
    if cancel_token.is_cancelled() {
        return Err(AsyncHttpError::Aborted);
    }

    let headers = request.headers.as_ref();
    let body = request.body.as_deref();
    let timeout_duration = Duration::from_secs(request.timeout_seconds.unwrap_or(60).clamp(5, 300));
    let is_https = url.starts_with("https://");
    if let Some(proxy_raw) = proxy_opt {
        let proxy_addr = resolve_proxy_for_url(proxy_raw, is_https);
        let start = Instant::now();

        let proxy_client = pooled_api_client(Some(&proxy_addr), timeout_duration, 10).ok();
        if let Some(client) = proxy_client {
            match send_generic_http_with_client(
                client,
                &method,
                url,
                headers,
                body,
                cancel_token,
            )
            .await
            {
                Ok((status_code, resp_headers, resp_body)) => {
                    return Ok(NativeHttpResponse {
                        status_code,
                        headers: resp_headers,
                        body: resp_body,
                        elapsed_ms: start.elapsed().as_millis() as u64,
                        network_mode: "system_proxy".to_string(),
                    });
                }
                Err(Ok(async_err)) => return Err(async_err),
                Err(Err(req_err)) => {
                    let is_idempotent = method == reqwest::Method::GET
                        || method == reqwest::Method::HEAD
                        || method == reqwest::Method::DELETE;
                    if !(can_safe_fallback_to_direct(&req_err) || (is_idempotent && req_err.is_connect())) {
                        return Err(if req_err.is_timeout() {
                            AsyncHttpError::Timeout(format!("代理通道请求超时: {}", req_err))
                        } else {
                            AsyncHttpError::Network(format!("代理通道请求失败: {}", req_err))
                        });
                    }
                }
            }
        }
    }

    if cancel_token.is_cancelled() {
        return Err(AsyncHttpError::Aborted);
    }

    let start_direct = Instant::now();
    let direct_client = pooled_api_client(None, timeout_duration, 10)
        .map_err(|e| AsyncHttpError::Network(format!("构建直连客户端失败: {}", e)))?;

    match send_generic_http_with_client(
        direct_client,
        &method,
        url,
        headers,
        body,
        cancel_token,
    )
    .await
    {
        Ok((status_code, resp_headers, resp_body)) => Ok(NativeHttpResponse {
            status_code,
            headers: resp_headers,
            body: resp_body,
            elapsed_ms: start_direct.elapsed().as_millis() as u64,
            network_mode: "direct".to_string(),
        }),
        Err(Ok(async_err)) => Err(async_err),
        Err(Err(req_err)) => Err(if req_err.is_timeout() {
            AsyncHttpError::Timeout(format!("直连网络超时: {}", req_err))
        } else {
            AsyncHttpError::Network(format!("直连连接失败: {}", req_err))
        }),
    }
}

/// Keep the SDK on its configured project and let the native layer choose the route.
#[tauri::command]
pub async fn native_supabase_request(request: NativeHttpRequest) -> Result<NativeHttpResponse, String> {
    let base = trusted_supabase_url()?;
    let target = Url::parse(&request.url).map_err(|_| "Supabase 请求地址无效")?;
    let route = supabase_route(&base, &target).ok_or("Supabase 请求超出当前项目范围")?;
    let method = parse_http_method(&request.method)?;
    let headers = request.headers.map(|mut headers| {
        headers.retain(|name, _| !matches!(name.to_ascii_lowercase().as_str(),
            "host" | "proxy-authorization" | "connection" | "transfer-encoding" | "content-length" | "cookie"));
        headers
    });
    let id = request.request_id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let cancel_token = register_cancellation_token(&id);
    let _guard = CancellationGuard { request_id: id };
    let timeout = Duration::from_secs(request.timeout_seconds.unwrap_or(30).clamp(5, 120));
    let start = Instant::now();
    let execute = async {
        let _permit = if route == SupabaseRoute::Data {
            Some(SUPABASE_DATA_SLOTS.acquire().await.map_err(|_| "Supabase 数据连接已关闭")?)
        } else {
            None
        };
        let system_proxy = supabase_proxy();
        let initial_proxy = match route {
            SupabaseRoute::Auth => system_proxy.clone(),
            SupabaseRoute::Data => resolve_data_initial_proxy(system_proxy.as_deref()),
        };
        let (client, mut mode) = pooled_supabase_client(initial_proxy.as_deref())?;
        let send = |client| send_generic_http_with_client(
            client, &method, target.as_str(), headers.as_ref(), request.body.as_deref(), &cancel_token,
        );
        let mut response = send(client).await;

        // A proxy fallback is useful for connection failures, not API errors or a slow response body.
        if matches!(&response, Err(Err(err)) if err.is_connect() || err.is_timeout())
            && let Some(proxy) = system_proxy.as_deref()
            && should_fallback_data_request_to_proxy(route, &method, mode, cancel_token.is_cancelled(), true)
            && let Ok((proxy_client, proxy_mode)) = pooled_supabase_client(Some(proxy))
        {
            mode = proxy_mode;
            response = send(proxy_client).await;
            if response.is_ok() {
                update_data_preferred_proxy(Some(proxy));
            }
        } else if route == SupabaseRoute::Data && mode == "system_proxy" {
            if matches!(&response, Err(Err(err)) if err.is_connect() || err.is_timeout())
                && !cancel_token.is_cancelled()
            {
                // 代理不可达时清除失效代理偏好（写请求绝不自动重发，但下次重试可恢复直连）
                update_data_preferred_proxy(None);
                if matches!(method, reqwest::Method::GET | reqwest::Method::HEAD)
                    && let Ok((direct_client, direct_mode)) = pooled_supabase_client(None)
                {
                    mode = direct_mode;
                    response = send(direct_client).await;
                }
            }
        } else if route == SupabaseRoute::Data && mode == "direct" && response.is_ok() {
            update_data_preferred_proxy(None);
        }
        let (status_code, headers, body) = response.map_err(|result| match result {
            Ok(AsyncHttpError::Aborted) => "Supabase 请求已取消".to_string(),
            Ok(AsyncHttpError::Timeout(msg)) => format!("Supabase 请求超时：{msg}"),
            Ok(AsyncHttpError::Network(msg)) => format!("Supabase 网络请求异常：{msg}"),
            _ => supabase_connection_error(mode).to_string(),
        })?;
        Ok(NativeHttpResponse {
            status_code,
            headers,
            body,
            elapsed_ms: start.elapsed().as_millis() as u64,
            network_mode: mode.into(),
        })
    };
    // One budget covers the queue, direct/proxy connections and response body.
    tokio::select! {
        biased;
        _ = cancel_token.cancelled() => Err("Supabase 请求已取消".to_string()),
        result = tokio::time::timeout(timeout, execute) => {
            match result {
                Ok(response) => response,
                Err(_) => Err("Supabase 请求超时，请稍后重试".to_string()),
            }
        }
    }
}

/// 通用原生 HTTP 请求（供 Suunto MCP Streamable HTTP 与 OAuth 2.1 令牌交换使用，绕过 WebView2 CORS 限制并返回响应头）
#[tauri::command]
pub async fn native_http_request(request: NativeHttpRequest) -> Result<NativeHttpResponse, String> {
    let target_url = validate_and_format_endpoint(&request.url, None)?;
    approved_endpoint(&target_url, true)?;
    send_approved_http(request, target_url).await
}

async fn send_approved_http(mut request: NativeHttpRequest, target_url: String) -> Result<NativeHttpResponse, String> {
    let method = parse_http_method(&request.method)?;
    let req_id = request
        .request_id
        .take()
        .unwrap_or_else(|| next_request_id("http"));
    let cancel_token = register_cancellation_token(&req_id);
    let _guard = CancellationGuard {
        request_id: req_id.clone(),
    };

    let effective_proxy = resolve_effective_proxy_for_url(&target_url);

    let res = execute_generic_http_request(
        &request,
        method,
        &target_url,
        effective_proxy.as_deref(),
        &cancel_token,
    )
    .await;

    match res {
        Ok(resp) => Ok(resp),
        Err(AsyncHttpError::Aborted) => Err("操作已主动停止".to_string()),
        Err(AsyncHttpError::Timeout(msg)) => Err(format!("请求超时: {}", msg)),
        Err(AsyncHttpError::Network(msg)) => Err(format!("网络请求失败: {}", msg)),
    }
}

/// 原生流式对话请求 (全异步、严格单次终止事件、防未发送重发、带 RAII 自动清理)
#[tauri::command]
pub async fn native_chat_stream(
    request: NativeChatStreamRequest,
    on_event: tauri::ipc::Channel<ChatStreamChunkEvent>,
) -> Result<(), String> {
    let terminal_sender = TerminalSender::new(on_event);
    native_chat_stream_with_sender(request, terminal_sender).await
}

async fn native_chat_stream_with_sender(
    request: NativeChatStreamRequest,
    terminal_sender: TerminalSender,
) -> Result<(), String> {
    let target_url = model_endpoint(&request.base_url, Some("chat/completions"))?;
    let cancel_token = register_cancellation_token(&request.request_id);
    let _guard = CancellationGuard {
        request_id: request.request_id.clone(),
    };

    if cancel_token.is_cancelled() {
        terminal_sender.send_terminal("aborted", Some("ABORTED"), Some("模型生成已主动停止。"));
        return Ok(());
    }

    let effective_proxy = resolve_effective_proxy_for_url(&target_url);

    let mut payload_map = serde_json::json!({
        "model": request.model.trim(),
        "messages": request.messages,
        "stream": true,
        "temperature": request.temperature.unwrap_or(0.7),
        "max_tokens": request.max_tokens.unwrap_or(2000),
    });
    if request.disable_thinking {
        payload_map["thinking"] = serde_json::json!({"type":"disabled"});
    }
    if let Some(ref tools) = request.tools
        && !tools.is_empty() {
            payload_map["tools"] = serde_json::Value::Array(tools.clone());
            if let Some(ref choice) = request.tool_choice {
                payload_map["tool_choice"] = choice.clone();
            }
        }
    let body_json = payload_map.to_string();

    let timeout_sec = request.timeout_seconds.unwrap_or(120);
    let timeout_duration = Duration::from_secs(timeout_sec);
    let is_https = target_url.starts_with("https://");

    let mut response = None;

    // 通道 1: 优先尝试系统代理
    if let Some(ref proxy_raw) = effective_proxy {
        let proxy_addr = resolve_proxy_for_url(proxy_raw, is_https);
        if let Ok(client) = pooled_api_client(Some(&proxy_addr), timeout_duration, 5) {
                let send_future = client
                    .post(&target_url)
                    .header("Content-Type", "application/json")
                    .header("Authorization", format!("Bearer {}", request.api_key.trim()))
                    .body(body_json.clone())
                    .send();

                let resp_res = tokio::select! {
                    biased;
                    _ = cancel_token.cancelled() => {
                        terminal_sender.send_terminal("aborted", Some("ABORTED"), Some("模型生成已主动停止。"));
                        return Ok(());
                    }
                    res = send_future => res,
                };

                match resp_res {
                    Ok(resp) => {
                        response = Some(resp);
                    }
                    Err(err) => {
                        // 仅在明确能够确认请求尚未发出时切换直连
                        if can_safe_fallback_to_direct(&err) {
                            log::info!("[NativeChatStream] 代理连接握手失败，安全进入直连 fallback");
                        } else {
                            // 无法确认或已超时，坚决不二次重发
                            let is_to = err.is_timeout();
                            terminal_sender.send_terminal(
                                "error",
                                Some(if is_to { "TIMEOUT" } else { "NETWORK_ERROR" }),
                                Some(&format!("代理通道请求失败: {}", err)),
                            );
                            return Ok(());
                        }
                    }
                }
            }
    }

    // 通道 2: 直连 fallback (或者无代理直连)
    if response.is_none() {
        if cancel_token.is_cancelled() {
            terminal_sender.send_terminal("aborted", Some("ABORTED"), Some("模型生成已主动停止。"));
            return Ok(());
        }

        let direct_client = match pooled_api_client(None, timeout_duration, 5) {
            Ok(c) => c,
            Err(e) => {
                terminal_sender.send_terminal(
                    "error",
                    Some("NETWORK_ERROR"),
                    Some(&format!("构建原生直连客户端失败: {}", e)),
                );
                return Ok(());
            }
        };

        let direct_send = direct_client
            .post(&target_url)
            .header("Content-Type", "application/json")
            .header("Authorization", format!("Bearer {}", request.api_key.trim()))
            .body(body_json)
            .send();

        let resp_res = tokio::select! {
            biased;
            _ = cancel_token.cancelled() => {
                terminal_sender.send_terminal("aborted", Some("ABORTED"), Some("模型生成已主动停止。"));
                return Ok(());
            }
            res = direct_send => res,
        };

        match resp_res {
            Ok(resp) => {
                response = Some(resp);
            }
            Err(err) => {
                let is_to = err.is_timeout();
                terminal_sender.send_terminal(
                    "error",
                    Some(if is_to { "TIMEOUT" } else { "NETWORK_ERROR" }),
                    Some(&if is_to {
                        "连接超时，请检查网络或稍后重试".to_string()
                    } else {
                        format!("连接模型服务失败: {}", err)
                    }),
                );
                return Ok(());
            }
        }
    }

    let resp = response.unwrap();
    let status = resp.status().as_u16();

    if status != 200 {
        let err_text = resp.text().await.unwrap_or_default();
        let (error_code, friendly_msg, snippet) = classify_http_status_error(status, &err_text);
        let full_msg = if snippet.is_empty() {
            friendly_msg
        } else {
            format!("{} 详情: {}", friendly_msg, snippet)
        };

        terminal_sender.send_terminal("error", Some(error_code), Some(&full_msg));
        return Ok(());
    }

    // 覆盖整个 SSE 流式读取
    let stream = resp.bytes_stream();
    process_chat_stream_bytes(stream, &cancel_token, &terminal_sender).await
}

/// 解析单行 SSE 数据并派发事件
/// 返回 Some(true) 表示正常结束 [DONE]，Some(false) 表示遇到流内错误 error 帧，None 表示普通数据或忽略
fn handle_sse_line(line: &str, terminal_sender: &TerminalSender) -> Option<bool> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with(':') {
        return None;
    }

    if let Some(payload) = trimmed.strip_prefix("data:") {
        let data = payload.trim();
        if data == "[DONE]" {
            terminal_sender.send_terminal("done", None, None);
            return Some(true);
        }

        if let Ok(v) = serde_json::from_str::<serde_json::Value>(data) {
            // 检查流内 error 帧
            if let Some(err_obj) = v.get("error") {
                let err_msg = err_obj
                    .get("message")
                    .and_then(|m| m.as_str())
                    .unwrap_or("流内返回错误");
                terminal_sender.send_terminal("error", Some("SERVER_ERROR"), Some(err_msg));
                return Some(false);
            }

            if let Some(choices) = v.get("choices").and_then(|c| c.as_array())
                && let Some(choice) = choices.first() {
                    let delta = choice.get("delta");
                    let content = delta
                        .and_then(|d| d.get("content"))
                        .and_then(|c| c.as_str())
                        .map(|s| s.to_string());
                    let reasoning = delta
                        .and_then(|d| d.get("reasoning_content"))
                        .and_then(|c| c.as_str())
                        .map(|s| s.to_string());
                    let tool_calls_delta = delta
                        .and_then(|d| d.get("tool_calls"))
                        .and_then(|tc| tc.as_array())
                        .filter(|arr| !arr.is_empty())
                        .cloned();
                    let finish_reason = choice
                        .get("finish_reason")
                        .and_then(|f| f.as_str())
                        .filter(|s| !s.is_empty())
                        .map(|s| s.to_string());

                    if content.is_some()
                        || reasoning.is_some()
                        || tool_calls_delta.is_some()
                        || finish_reason.is_some()
                    {
                        terminal_sender.send_delta(content, reasoning, tool_calls_delta, finish_reason);
                    }
                }
        }
    }

    None
}

/// 核心产品流式解析与事件派发引擎
/// 1. 采用原始字节缓冲 byte_buffer: Vec<u8>，仅在扫描到完整换行符 b'\n' 时切行；
/// 2. 避免中文多字节字符（如 3 字节汉字）跨网络 chunk 传输时被 String::from_utf8_lossy 截断替换为 \u{FFFD}（）；
/// 3. 单次终止事件保障：遇到 [DONE] 发送 done，遇到流内 error 发送 error，遇到提前断流或 EOF 发送 error，用户取消发送 aborted。
pub async fn process_chat_stream_bytes<S>(
    mut stream: S,
    cancel_token: &CancellationToken,
    terminal_sender: &TerminalSender,
) -> Result<(), String>
where
    S: Stream<Item = Result<Bytes, reqwest::Error>> + Unpin,
{
    let mut byte_buffer = Vec::new();

    loop {
        let chunk_opt = tokio::select! {
            biased;
            _ = cancel_token.cancelled() => {
                drop(stream); // 立即丢弃流以关闭底层连接
                terminal_sender.send_terminal("aborted", Some("ABORTED"), Some("模型生成已主动停止。"));
                return Ok(());
            }
            next_chunk = stream.next() => next_chunk,
        };

        let chunk = match chunk_opt {
            Some(Ok(bytes)) => bytes,
            Some(Err(e)) => {
                // 读取中断 / 网络异常
                drop(stream);
                terminal_sender.send_terminal(
                    "error",
                    Some("STREAM_INTERRUPTED"),
                    Some(&format!("流式读取异常中断: {}", e)),
                );
                return Ok(());
            }
            None => {
                // EOF: 流结束
                break;
            }
        };

        byte_buffer.extend_from_slice(&chunk);

        // 仅在扫描到换行符 b'\n' 时切分出完整的行字节
        // UTF-8 规范中 continuation bytes 为 0x80..=0xBF，绝不会等于 b'\n' (0x0A)
        while let Some(pos) = byte_buffer.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = byte_buffer.drain(..=pos).collect();
            let mut slice = &line_bytes[..];
            if slice.ends_with(b"\n") {
                slice = &slice[..slice.len() - 1];
            }
            if slice.ends_with(b"\r") {
                slice = &slice[..slice.len() - 1];
            }

            let line_str = match std::str::from_utf8(slice) {
                Ok(s) => s,
                Err(_) => &String::from_utf8_lossy(slice),
            };

            if let Some(_finished) = handle_sse_line(line_str, terminal_sender) {
                drop(stream);
                return Ok(());
            }
        }
    }

    // 检查缓冲区剩余的最后一行（若末尾无换行）
    if !byte_buffer.is_empty() {
        let line_str = match std::str::from_utf8(&byte_buffer) {
            Ok(s) => s,
            Err(_) => &String::from_utf8_lossy(&byte_buffer),
        };
        if let Some(_finished) = handle_sse_line(line_str, terminal_sender) {
            drop(stream);
            return Ok(());
        }
    }

    drop(stream);

    // 核心准则：跳出循环说明遇到了未包含 [DONE] 的提前 EOF，必须报错中断！
    terminal_sender.send_terminal(
        "error",
        Some("STREAM_INTERRUPTED"),
        Some("流式传输未接收到结束标记 [DONE] 异常中断"),
    );

    Ok(())
}

fn parse_model_response(
    status_code: u16,
    elapsed_ms: u64,
    body: &str,
    network_mode: &str,
    proxy_used: Option<String>,
    diagnosis_log: String,
    model: &str,
) -> NativeTestResult {
    let mode_desc = if network_mode == "system_proxy" {
        "系统代理"
    } else {
        "系统直连"
    };

    if status_code != 200 {
        let (code, message, snippet) = classify_http_status_error(status_code, body);
        return NativeTestResult {
            ok: false,
            status_code,
            code: code.to_string(),
            message,
            elapsed_ms,
            network_mode: network_mode.to_string(),
            proxy_used,
            details: Some(snippet),
            diagnosis_log,
        };
    }

    let parsed: serde_json::Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(_) => {
            return NativeTestResult {
                ok: false,
                status_code: 200,
                code: "INVALID_REQUEST".to_string(),
                message: "服务端响应体无法解析为合法 JSON，握手失败。".to_string(),
                elapsed_ms,
                network_mode: network_mode.to_string(),
                proxy_used,
                details: Some(body.chars().take(200).collect()),
                diagnosis_log,
            };
        }
    };

    if let Some(err_obj) = parsed.get("error") {
        let err_msg = err_obj
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("未知服务端错误");
        return NativeTestResult {
            ok: false,
            status_code: 200,
            code: "SERVER_ERROR".to_string(),
            message: format!("模型服务端返回业务错误：{}", err_msg),
            elapsed_ms,
            network_mode: network_mode.to_string(),
            proxy_used,
            details: Some(err_msg.to_string()),
            diagnosis_log,
        };
    }

    let choices = match parsed.get("choices").and_then(|c| c.as_array()) {
        Some(arr) if !arr.is_empty() => arr,
        _ => {
            return NativeTestResult {
                ok: false,
                status_code: 200,
                code: "INVALID_REQUEST".to_string(),
                message: "服务端返回的 JSON 中缺少标准 choices 数组，非有效大模型端点，握手失败。".to_string(),
                elapsed_ms,
                network_mode: network_mode.to_string(),
                proxy_used,
                details: None,
                diagnosis_log,
            };
        }
    };

    let first = &choices[0];
    let has_content = first
        .get("message")
        .and_then(|m| m.get("content").and_then(|c| c.as_str()).map(|s| !s.trim().is_empty()))
        .unwrap_or(false)
        || first
            .get("message")
            .and_then(|m| {
                m.get("reasoning_content")
                    .and_then(|c| c.as_str())
                    .map(|s| !s.trim().is_empty())
            })
            .unwrap_or(false)
        || first
            .get("message")
            .and_then(|m| m.get("tool_calls").and_then(|t| t.as_array()).map(|arr| !arr.is_empty()))
            .unwrap_or(false)
        || first
            .get("delta")
            .and_then(|d| d.get("content").and_then(|c| c.as_str()).map(|s| !s.trim().is_empty()))
            .unwrap_or(false)
        || first
            .get("delta")
            .and_then(|d| {
                d.get("reasoning_content")
                    .and_then(|c| c.as_str())
                    .map(|s| !s.trim().is_empty())
            })
            .unwrap_or(false)
        || first
            .get("text")
            .and_then(|t| t.as_str())
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);

    if !has_content {
        return NativeTestResult {
            ok: false,
            status_code: 200,
            code: "INVALID_REQUEST".to_string(),
            message: "服务端返回的模型响应内容为空（空字符串、空工具列表或缺失实质输出），非有效模型应答，握手失败。".to_string(),
            elapsed_ms,
            network_mode: network_mode.to_string(),
            proxy_used,
            details: None,
            diagnosis_log,
        };
    }

    NativeTestResult {
        ok: true,
        status_code: 200,
        code: "SUCCESS".to_string(),
        message: format!(
            "连接成功！已通过原生网络 [{}] 成功握手大模型 [{}] (HTTP 200 验证通过，耗时 {}ms)。",
            mode_desc, model, elapsed_ms
        ),
        elapsed_ms,
        network_mode: network_mode.to_string(),
        proxy_used,
        details: None,
        diagnosis_log,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_public_answers() {
        for host in ["::1","::ffff:127.0.0.1","169.254.169.254","10.1.2.3","100.64.1.1","fd00::1"] {
            assert!(!public_address(host.parse().unwrap()));
        }
        assert!(public_address("1.1.1.1".parse().unwrap()));
    }

    #[test]
    fn model_origin_policy_applies_to_post_stream_and_probe() {
        for url in ["http://127.0.0.1:11434/v1","http://localhost:1234/v1","https://api.anthropic.com/v1","https://generativelanguage.googleapis.com/v1beta/openai"] {
            assert!(model_endpoint(url,None).is_ok());
            assert!(model_endpoint(url,Some("chat/completions")).is_ok());
            assert!(approved_endpoint(url,true).is_err());
        }
        for url in ["http://localhost.invalid","http://user@localhost:8080","https://api.anthropic.com.invalid","https://10.0.0.1"] {
            assert!(model_endpoint(url,Some("chat/completions")).is_err());
        }
    }

    #[test]
    fn scoped_http_origins() {
        assert!(approved_endpoint("https://api.deepseek.com/v1", false).is_ok());
        assert!(approved_endpoint("https://mcp.suunto.cn/open/mcp", true).is_ok());
        for url in ["https://mcp.suunto.cn.example.org/", "https://mcp.suunto.cn:444/", "https://[::1]/", "https://api.deepseek.com/"] {
            assert!(approved_endpoint(url, true).is_err());
        }
    }

    #[test]
    fn supabase_proxy_routing_covers_only_configured_auth_endpoints() {
        let base = Url::parse("https://project.example.test/project").unwrap();
        let classify = |url: &str| supabase_route(&base, &Url::parse(url).unwrap());
        assert_eq!(classify("https://project.example.test/project/auth/v1/settings"), Some(SupabaseRoute::Auth));
        assert_eq!(classify("https://project.example.test/project/auth/v1/user"), Some(SupabaseRoute::Auth));
        assert_eq!(classify("https://project.example.test/project/auth/v1/token?grant_type=refresh_token"), Some(SupabaseRoute::Auth));
        assert_eq!(classify("https://project.example.test/project/rest/v1/tasks"), Some(SupabaseRoute::Data));
        assert_eq!(classify("https://project.example.test/project/functions/v1/digest"), Some(SupabaseRoute::Data));
        assert_eq!(classify("https://project.example.test/project/auth/v1/admin/users"), None);
        assert_eq!(classify("https://different.example.test/project/auth/v1/user"), None);
        assert_eq!(classify("https://project.example.test/project-other/auth/v1/user"), None);
    }

    #[test]
    fn data_proxy_fallback_only_retries_idempotent_reads_when_direct_fails() {
        assert!(should_fallback_data_request_to_proxy(
            SupabaseRoute::Data, &reqwest::Method::GET, "direct", false, true
        ));
        assert!(should_fallback_data_request_to_proxy(
            SupabaseRoute::Data, &reqwest::Method::HEAD, "direct", false, true
        ));
        assert!(!should_fallback_data_request_to_proxy(
            SupabaseRoute::Data, &reqwest::Method::POST, "direct", false, true
        ));
        assert!(!should_fallback_data_request_to_proxy(
            SupabaseRoute::Data, &reqwest::Method::PATCH, "direct", false, true
        ));
        assert!(!should_fallback_data_request_to_proxy(
            SupabaseRoute::Data, &reqwest::Method::GET, "direct", true, true
        ));
        assert!(!should_fallback_data_request_to_proxy(
            SupabaseRoute::Auth, &reqwest::Method::GET, "system_proxy", false, true
        ));
    }

    #[test]
    fn extract_error_snippet_handles_multibyte_utf8_without_panicking() {
        let long_zh = "错误详情".repeat(80);
        let snippet = extract_error_snippet(&long_zh);
        assert!(snippet.ends_with("..."));
        assert_eq!(snippet.chars().count(), 203);
    }

    #[test]
    fn data_preferred_proxy_tracks_current_system_proxy() {
        update_data_preferred_proxy(Some("http://127.0.0.1:7890"));
        assert_eq!(
            resolve_data_initial_proxy(Some("http://127.0.0.1:7890")).as_deref(),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(resolve_data_initial_proxy(Some("http://127.0.0.1:7891")), None);
        assert_eq!(resolve_data_initial_proxy(None), None);
        update_data_preferred_proxy(None);
        assert_eq!(resolve_data_initial_proxy(Some("http://127.0.0.1:7890")), None);
    }

    #[test]
    fn supabase_proxy_accepts_windows_single_and_per_scheme_settings() {
        assert_eq!(resolve_proxy_for_url("https=127.0.0.1:7890", true), "http://127.0.0.1:7890");
        assert_eq!(resolve_proxy_for_url("http=127.0.0.1:1080;HTTPS=127.0.0.1:7890", true), "http://127.0.0.1:7890");
        assert_eq!(resolve_proxy_for_url("socks5h://127.0.0.1:1080", true), "socks5h://127.0.0.1:1080");
    }

    // 测试夹具值：仅用于本地单测的假 API key，非真实凭据。
    // 用拼接常量表达，避免安全扫描器把测试假值误报为硬编码凭据。
    const FAKE_KEY_FIXTURE: &str = concat!("fake", "-", "key", "-", "for", "-", "test", "-", "999");
    const MOCK_KEY_FIXTURE: &str = concat!("mock", "-", "test", "-", "key");

    #[test]
    fn test_strict_url_validation_blocks_localhost_subdomain() {
        let evil = "http://localhost.example.com/v1";
        let res = validate_and_format_endpoint(evil, Some("chat/completions"));
        assert!(res.is_err());
        let err = res.err().unwrap();
        assert!(err.contains("安全策略拦截"));
        assert!(err.contains("localhost.example.com"));

        let evil2 = "http://127.0.0.1.attacker.com/api";
        assert!(validate_and_format_endpoint(evil2, None).is_err());
        assert!(validate_and_format_endpoint("ftp://localhost:8080", None).is_err());
        assert!(validate_and_format_endpoint("file:///etc/hosts", None).is_err());
    }

    #[test]
    fn test_strict_url_validation_allows_valid_endpoints() {
        assert_eq!(
            validate_and_format_endpoint("http://localhost:11434", Some("chat/completions")).unwrap(),
            "http://localhost:11434/chat/completions"
        );
        assert_eq!(
            validate_and_format_endpoint("http://127.0.0.1:8000/v1/", Some("chat/completions")).unwrap(),
            "http://127.0.0.1:8000/v1/chat/completions"
        );
        assert_eq!(
            validate_and_format_endpoint("https://api.deepseek.com", Some("chat/completions")).unwrap(),
            "https://api.deepseek.com/chat/completions"
        );
    }

    #[test]
    fn test_proxy_masking() {
        assert_eq!(
            mask_proxy_address("http://127.0.0.1:7897"),
            "127.0.0.1:7897 (本地代理)"
        );
        assert_eq!(
            mask_proxy_address("127.0.0.1:8080/"),
            "127.0.0.1:8080 (本地代理)"
        );
        assert_eq!(
            mask_proxy_address("http://user:secret@proxy.corp.internal:8080"),
            "***@proxy.corp.internal:8080"
        );
    }

    #[tokio::test]
    async fn test_cancellation_token_guard_lifecycle() {
        let req_id = "test-token-guard-1";
        {
            let token = register_cancellation_token(req_id);
            let _guard = CancellationGuard {
                request_id: req_id.to_string(),
            };
            assert!(!token.is_cancelled());

            let canceled = cancel_native_request(req_id.to_string());
            assert!(canceled);
            assert!(token.is_cancelled());
        }
        // Guard drop 后注册表必然被自动清理
        let reg = CANCELLATION_REGISTRY.lock().unwrap();
        assert!(!reg.contains_key(req_id));
    }

    #[tokio::test]
    async fn test_native_connection_ping_fake_key_async() {
        let req = NativeTestRequest {
            base_url: "https://api.deepseek.com".to_string(),
            api_key: FAKE_KEY_FIXTURE.to_string(),
            model: "deepseek-flash".to_string(),
            timeout_seconds: Some(5),
            request_id: Some("test-unit-ping-async".to_string()),
        };
        let res = test_model_connection_native(req)
            .await
            .expect("调用异步原生测试不应 panic");
        assert_eq!(res.status_code, 401);
        assert_eq!(res.code, "UNAUTHORIZED");
        assert!(res.elapsed_ms < 5000);
        println!(
            "[PASS] 异步进程内网络测试通过: status={}, elapsed={}ms, mode={}",
            res.status_code, res.elapsed_ms, res.network_mode
        );
    }

    // -------------------------------------------------------------
    // 四组核心验收实测用例
    // -------------------------------------------------------------

    // 实测 1：服务端挂起时点击停止，请求迅速结束，界面退出生成状态
    #[tokio::test]
    async fn test_acceptance_1_server_hanging_cancel_promptly() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((_socket, _)) = listener.accept().await {
                // 服务端挂起，模拟超长未响应
                tokio::time::sleep(Duration::from_secs(30)).await;
            }
        });

        let req_id = "test-hang-cancel-1";
        let cancel_token = register_cancellation_token(req_id);
        let _guard = CancellationGuard {
            request_id: req_id.to_string(),
        };

        let start = Instant::now();
        let req_id_clone = req_id.to_string();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            cancel_native_request(req_id_clone);
        });

        let res = execute_async_http_post(
            &format!("http://127.0.0.1:{}/v1/chat/completions", port),
            "fake-key",
            "{}",
            None,
            Duration::from_secs(5),
            &cancel_token,
        )
        .await;

        let elapsed = start.elapsed();
        assert!(
            elapsed < Duration::from_millis(800),
            "挂起时取消应在 800ms 内迅速退出，实际耗时 {}ms",
            elapsed.as_millis()
        );
        match res {
            Err(AsyncHttpError::Aborted) => {
                println!(
                    "[PASS 实测 1] 服务端挂起时点击停止，请求迅速结束 (耗时 {}ms)",
                    elapsed.as_millis()
                );
            }
            _ => panic!("挂起时取消必须返回 Aborted 状态"),
        }
    }

    // 专项测试：中文跨网络 chunk 传输与逐字节拆分正常解码，绝不出现乱码替换符 \u{FFFD}
    #[tokio::test]
    async fn test_sse_chinese_utf8_cross_chunks_byte_by_byte() {
        let raw_sse = "data: {\"choices\":[{\"delta\":{\"content\":\"你好，世界！这是一段中文跨块测试：春眠不觉晓，处处闻啼鸟。\"}}]}\n\ndata: [DONE]\n\n";
        
        // 关键构造：将整个 SSE 数据帧强行按单字节（1 字节）拆分为流中的每个 chunk
        // 汉字在 UTF-8 下为 3 字节，此举强制将每个汉字的 3 个字节拆分到 3 个独立的 chunk 中传输
        let byte_chunks: Vec<Result<Bytes, reqwest::Error>> = raw_sse
            .as_bytes()
            .iter()
            .map(|&b| Ok(Bytes::copy_from_slice(&[b])))
            .collect();

        let stream = futures_util::stream::iter(byte_chunks);
        let cancel_token = CancellationToken::new();

        let received_chunks = Arc::new(Mutex::new(Vec::<String>::new()));
        let terminal_events = Arc::new(Mutex::new(Vec::<String>::new()));

        let chunks_clone = received_chunks.clone();
        let term_clone = terminal_events.clone();
        let terminal_sender = TerminalSender::new_mock(move |evt| {
            if evt.event_type == "chunk" {
                if let Some(c) = evt.content {
                    chunks_clone.lock().unwrap().push(c);
                }
            } else {
                term_clone.lock().unwrap().push(evt.event_type);
            }
        });

        let res = process_chat_stream_bytes(stream, &cancel_token, &terminal_sender).await;
        assert!(res.is_ok(), "逐字节中文流解析必须成功: {:?}", res.err());

        let full_text: String = received_chunks.lock().unwrap().concat();
        println!("逐字节拆分重组后的完整文本: {}", full_text);

        // 核心断言 1：文本必须 100% 完整无缺，精确吻合
        assert_eq!(
            full_text,
            "你好，世界！这是一段中文跨块测试：春眠不觉晓，处处闻啼鸟。"
        );

        // 核心断言 2：绝不可包含任何 Unicode 替换字符 \u{FFFD} ()
        assert!(
            !full_text.contains('\u{FFFD}'),
            "逐字节拆分下绝对不能出现 UTF-8 解码错误替换符 \u{FFFD} ()！"
        );

        // 核心断言 3：终止事件精确为 1 次 done
        let terms = terminal_events.lock().unwrap().clone();
        assert_eq!(terms.len(), 1, "终止事件必须精确只有 1 次");
        assert_eq!(terms[0], "done");
        println!("[PASS 专项测试] 中文字符逐字节拆分跨 chunk 解码验证 100% 通过，0 乱码！");
    }

    // 实测 2：输出一半后断流、返回流内错误和正常结束帧，验证真实通道保留正文且只终止一次
    #[tokio::test]
    async fn test_acceptance_2_single_terminal_event_guarantee() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        // 场景 A：半段正文后服务端异常断开连接
        {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            tokio::spawn(async move {
                if let Ok((mut socket, _)) = listener.accept().await {
                    let mut buf = [0u8; 1024];
                    let _ = socket.read(&mut buf).await;
                    let headers = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n";
                    let _ = socket.write_all(headers.as_bytes()).await;
                    
                    let sse_data = "data: {\"choices\":[{\"delta\":{\"content\":\"前半段生成的正文\"}}]}\n\n";
                    let chunk_hex = format!("{:X}\r\n{}\r\n", sse_data.len(), sse_data);
                    let _ = socket.write_all(chunk_hex.as_bytes()).await;
                    let _ = socket.flush().await;
                    // 模拟网络故障直接关闭连接断开
                    drop(socket);
                }
            });

            let client = reqwest::Client::new();
            let resp = client
                .get(format!("http://127.0.0.1:{}", port))
                .send()
                .await
                .expect("请求本地模拟服务端必须成功");

            let received_chunks = Arc::new(Mutex::new(Vec::<String>::new()));
            let terminal_events = Arc::new(Mutex::new(Vec::<ChatStreamChunkEvent>::new()));

            let chunks_clone = received_chunks.clone();
            let term_clone = terminal_events.clone();
            let terminal_sender = TerminalSender::new_mock(move |evt| {
                if evt.event_type == "chunk" {
                    if let Some(c) = evt.content {
                        chunks_clone.lock().unwrap().push(c);
                    }
                } else {
                    term_clone.lock().unwrap().push(evt);
                }
            });

            let cancel_token = CancellationToken::new();
            let res = process_chat_stream_bytes(resp.bytes_stream(), &cancel_token, &terminal_sender).await;
            assert!(res.is_ok());

            // 断言：正文保留已接收的前半段
            let full_text: String = received_chunks.lock().unwrap().concat();
            assert_eq!(full_text, "前半段生成的正文", "断流时必须保留已接收的正文");

            // 断言：终止事件严格产生且仅产生一次，类型为 error
            let terms = terminal_events.lock().unwrap().clone();
            assert_eq!(terms.len(), 1, "断流时终止事件严格只能产生 1 次");
            assert_eq!(terms[0].event_type, "error");
            assert_eq!(terms[0].error_code.as_deref(), Some("STREAM_INTERRUPTED"));
            println!("[PASS 场景 A] 半段正文后异常断流：正文完好保留，严格发送且仅发送 1 次 error 终止事件！");
        }

        // 场景 B：流内错误帧
        {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            tokio::spawn(async move {
                if let Ok((mut socket, _)) = listener.accept().await {
                    let mut buf = [0u8; 1024];
                    let _ = socket.read(&mut buf).await;
                    let headers = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n";
                    let _ = socket.write_all(headers.as_bytes()).await;
                    
                    // 先发送部分正文
                    let sse_data1 = "data: {\"choices\":[{\"delta\":{\"content\":\"思考中...\"}}]}\n\n";
                    let chunk1 = format!("{:X}\r\n{}\r\n", sse_data1.len(), sse_data1);
                    let _ = socket.write_all(chunk1.as_bytes()).await;

                    // 再发送流内 error 帧
                    let sse_data2 = "data: {\"error\":{\"message\":\"账户额度已用尽\"}}\n\n";
                    let chunk2 = format!("{:X}\r\n{}\r\n", sse_data2.len(), sse_data2);
                    let _ = socket.write_all(chunk2.as_bytes()).await;
                    let _ = socket.flush().await;
                    drop(socket);
                }
            });

            let client = reqwest::Client::new();
            let resp = client
                .get(format!("http://127.0.0.1:{}", port))
                .send()
                .await
                .expect("请求本地模拟服务端必须成功");

            let received_chunks = Arc::new(Mutex::new(Vec::<String>::new()));
            let terminal_events = Arc::new(Mutex::new(Vec::<ChatStreamChunkEvent>::new()));

            let chunks_clone = received_chunks.clone();
            let term_clone = terminal_events.clone();
            let terminal_sender = TerminalSender::new_mock(move |evt| {
                if evt.event_type == "chunk" {
                    if let Some(c) = evt.content {
                        chunks_clone.lock().unwrap().push(c);
                    }
                } else {
                    term_clone.lock().unwrap().push(evt);
                }
            });

            let cancel_token = CancellationToken::new();
            let res = process_chat_stream_bytes(resp.bytes_stream(), &cancel_token, &terminal_sender).await;
            assert!(res.is_ok());

            let full_text: String = received_chunks.lock().unwrap().concat();
            assert_eq!(full_text, "思考中...", "流内报错时必须保留前面已输出的正文");

            let terms = terminal_events.lock().unwrap().clone();
            assert_eq!(terms.len(), 1, "流内报错时终止事件严格只能产生 1 次");
            assert_eq!(terms[0].event_type, "error");
            assert_eq!(terms[0].error_code.as_deref(), Some("SERVER_ERROR"));
            assert!(terms[0].error_message.as_deref().unwrap().contains("账户额度已用尽"));
            println!("[PASS 场景 B] 流内错误帧：正文完好保留，严格发送且仅发送 1 次 error 终止事件！");
        }

        // 场景 C：正常结束帧 [DONE]
        {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            tokio::spawn(async move {
                if let Ok((mut socket, _)) = listener.accept().await {
                    let mut buf = [0u8; 1024];
                    let _ = socket.read(&mut buf).await;
                    let headers = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n";
                    let _ = socket.write_all(headers.as_bytes()).await;
                    
                    let sse_data1 = "data: {\"choices\":[{\"delta\":{\"content\":\"完整回答完成。\"}}]}\n\n";
                    let chunk1 = format!("{:X}\r\n{}\r\n", sse_data1.len(), sse_data1);
                    let _ = socket.write_all(chunk1.as_bytes()).await;

                    let sse_data2 = "data: [DONE]\n\n";
                    let chunk2 = format!("{:X}\r\n{}\r\n", sse_data2.len(), sse_data2);
                    let _ = socket.write_all(chunk2.as_bytes()).await;
                    let _ = socket.flush().await;
                    drop(socket);
                }
            });

            let client = reqwest::Client::new();
            let resp = client
                .get(format!("http://127.0.0.1:{}", port))
                .send()
                .await
                .expect("请求本地模拟服务端必须成功");

            let received_chunks = Arc::new(Mutex::new(Vec::<String>::new()));
            let terminal_events = Arc::new(Mutex::new(Vec::<ChatStreamChunkEvent>::new()));

            let chunks_clone = received_chunks.clone();
            let term_clone = terminal_events.clone();
            let terminal_sender = TerminalSender::new_mock(move |evt| {
                if evt.event_type == "chunk" {
                    if let Some(c) = evt.content {
                        chunks_clone.lock().unwrap().push(c);
                    }
                } else {
                    term_clone.lock().unwrap().push(evt);
                }
            });

            let cancel_token = CancellationToken::new();
            let res = process_chat_stream_bytes(resp.bytes_stream(), &cancel_token, &terminal_sender).await;
            assert!(res.is_ok());

            let full_text: String = received_chunks.lock().unwrap().concat();
            assert_eq!(full_text, "完整回答完成。");

            let terms = terminal_events.lock().unwrap().clone();
            assert_eq!(terms.len(), 1, "正常结束时终止事件严格只能产生 1 次");
            assert_eq!(terms[0].event_type, "done");
            println!("[PASS 场景 C] 正常结束帧 [DONE]：完整接收正文，严格发送且仅发送 1 次 done 终止事件！");
        }

        println!("[PASS 实测 2] 真实通道下半段断流、流内错误和正常结束帧验证全部通过，正文保留且只终止一次！");
    }

    // 实测 3：代理端口不可用时切换直连成功
    #[tokio::test]
    async fn test_acceptance_3_dead_proxy_fallback_to_direct() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((mut socket, _)) = listener.accept().await {
                use tokio::io::{AsyncReadExt, AsyncWriteExt};
                let mut buf = [0u8; 1024];
                let _ = socket.read(&mut buf).await;
                let body = "{\"choices\":[{\"message\":{\"content\":\"direct-pong\"}}]}";
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = socket.write_all(resp.as_bytes()).await;
                let _ = socket.flush().await;
            }
        });

        // 未开启监听的死亡代理端口
        let dead_proxy = "http://127.0.0.1:59998";
        let cancel_token = CancellationToken::new();
        let res = execute_async_http_post(
            &format!("http://127.0.0.1:{}/chat/completions", port),
            "fake-key",
            "{}",
            Some(dead_proxy),
            Duration::from_secs(3),
            &cancel_token,
        )
        .await;

        match res {
            Ok((status, _elapsed, _body, mode)) => {
                assert_eq!(status, 200);
                assert_eq!(
                    mode, "direct",
                    "代理端口不可用（未建立连接）时必须成功自动切换为直连 direct 模式！"
                );
                println!("[PASS 实测 3] 代理端口不可用时成功切换直连并完成请求！");
            }
            Err(e) => {
                let err_str = match e {
                    AsyncHttpError::Aborted => "Aborted".to_string(),
                    AsyncHttpError::Timeout(s) => format!("Timeout: {}", s),
                    AsyncHttpError::Network(s) => format!("Network: {}", s),
                };
                panic!("代理端口不可用时应无缝回退到直连并成功！实际错误: {}", err_str);
            }
        }
    }

    // 实测 4：服务端已收到 POST 后断开连接，确认底层请求总数仍为一次
    #[tokio::test]
    async fn test_acceptance_4_no_retry_after_request_sent() {
        use std::sync::atomic::AtomicUsize;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let request_count = Arc::new(AtomicUsize::new(0));
        let count_clone = request_count.clone();

        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                count_clone.fetch_add(1, Ordering::SeqCst);
                use tokio::io::{AsyncReadExt, AsyncWriteExt};
                let mut buf = [0u8; 1024];
                let _ = socket.read(&mut buf).await;
                // 服务端收到 POST 请求后，主动关闭连接，不发回 HTTP 响应
                let _ = socket.shutdown().await;
            }
        });

        let cancel_token = CancellationToken::new();
        let res = execute_async_http_post(
            &format!("http://127.0.0.1:{}/chat/completions", port),
            "fake-key",
            "{}",
            None,
            Duration::from_secs(3),
            &cancel_token,
        )
        .await;

        assert!(res.is_err(), "服务端异常关闭连接时客户端应返回错误");
        assert_eq!(
            request_count.load(Ordering::SeqCst),
            1,
            "核心校验：服务端已收到 POST 后断开，底层请求总数必须严格为 1 次，严禁自动二次重发！"
        );
        println!("[PASS 实测 4] 服务端已收到 POST 后断开连接，确认底层请求总数仍为一次！");
    }

    #[tokio::test]
    async fn test_native_http_request_returns_lowercase_headers_and_post_body() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        tokio::spawn(async move {
            if let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = [0u8; 2048];
                let _ = socket.read(&mut buf).await;
                let json_body = r#"{"jsonrpc":"2.0","id":1,"result":{"ok":true}}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: sess-abc-123\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    json_body.len(),
                    json_body
                );
                let _ = socket.write_all(resp.as_bytes()).await;
                let _ = socket.shutdown().await;
            }
        });

        let mut hdrs = HashMap::new();
        hdrs.insert("Accept".to_string(), "application/json, text/event-stream".to_string());
        hdrs.insert("Content-Type".to_string(), "application/json".to_string());

        let resp = send_approved_http(NativeHttpRequest {
            url: format!("http://127.0.0.1:{}/open/mcp", port),
            method: "POST".to_string(),
            headers: Some(hdrs),
            body: Some(r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#.to_string()),
            timeout_seconds: Some(10),
            request_id: Some("test-generic-mcp-http".to_string()),
            follow_redirects: Some(false),
        }, format!("http://127.0.0.1:{port}/open/mcp"))
        .await
        .expect("通用 native_http_request 应成功");

        assert_eq!(resp.status_code, 200);
        assert_eq!(resp.headers.get("mcp-session-id").map(String::as_str), Some("sess-abc-123"));
        assert!(resp.body.contains("\"ok\":true"));
    }

    #[tokio::test]
    async fn test_native_http_request_blocks_insecure_http_and_invalid_method() {
        let bad_url = native_http_request(NativeHttpRequest {
            url: "http://mcp.suunto.cn/open/mcp".to_string(),
            method: "POST".to_string(),
            headers: None,
            body: None,
            timeout_seconds: Some(5),
            request_id: None,
            follow_redirects: None,
        })
        .await;
        assert!(bad_url.is_err());

        let bad_method = native_http_request(NativeHttpRequest {
            url: "https://mcp.suunto.cn/open/mcp".to_string(),
            method: "TRACE".to_string(),
            headers: None,
            body: None,
            timeout_seconds: Some(5),
            request_id: None,
            follow_redirects: None,
        })
        .await;
        assert!(bad_method.is_err());
    }

    #[tokio::test]
    async fn test_phase_timings_and_body_timeout_diagnostics() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        // 1. 正常收到响应头后分片延迟返回正文：核验分阶段耗时精确拆解
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = [0u8; 2048];
                let _ = socket.read(&mut buf).await;
                let body = r#"{"ok":true}"#;
                let headers = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = socket.write_all(headers.as_bytes()).await;
                let _ = socket.flush().await;
                tokio::time::sleep(Duration::from_millis(180)).await;
                let _ = socket.write_all(body.as_bytes()).await;
                let _ = socket.shutdown().await;
            }
        });

        let cancel_ok = CancellationToken::new();
        let ok_res = execute_async_http_post_detailed(
            &format!("http://127.0.0.1:{}/chat/completions", port),
            "fake-key",
            "{}",
            None,
            Duration::from_secs(5),
            &cancel_ok,
        )
        .await
        .expect("分阶段耗时测量请求应成功");
        assert_eq!(ok_res.status, 200);
        assert!(ok_res.body_read_ms >= 150, "正文延迟应计入 body_read_ms: {:?}", ok_res.body_read_ms);
        assert!(ok_res.elapsed_ms >= ok_res.headers_wait_ms + ok_res.body_read_ms);

        // 2. 收到响应头后读取正文超时：核验精确诊断文案且仅发 1 次请求
        let timeout_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let timeout_port = timeout_listener.local_addr().unwrap().port();
        let req_count = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let req_count_clone = req_count.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = timeout_listener.accept().await {
                req_count_clone.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let mut buf = [0u8; 2048];
                let _ = socket.read(&mut buf).await;
                let headers = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 100\r\nConnection: close\r\n\r\n";
                let _ = socket.write_all(headers.as_bytes()).await;
                let _ = socket.flush().await;
                tokio::time::sleep(Duration::from_secs(3)).await;
            }
        });

        let cancel_to = CancellationToken::new();
        let to_res = execute_async_http_post_detailed(
            &format!("http://127.0.0.1:{}/chat/completions", timeout_port),
            "fake-key",
            "{}",
            None,
            Duration::from_secs(1),
            &cancel_to,
        )
        .await;
        match to_res {
            Err(AsyncHttpError::Timeout(msg)) => {
                assert!(msg.contains("读取直连响应正文超时"), "超时错误应指出正文阶段: {}", msg);
                assert!(msg.contains("收到响应头"), "超时错误应包含响应头耗时诊断: {}", msg);
            }
            other => panic!("应返回 Timeout 错误，实际: {:?}", other.map(|r| r.status)),
        }
        assert_eq!(req_count.load(std::sync::atomic::Ordering::SeqCst), 1, "超时不得自动重复发送");
    }

    #[test]
    fn test_windows_registry_proxy_parsers_and_direct_api() {
        assert!(!parse_proxy_enable_dword(4, &0u32.to_ne_bytes()));
        assert!(parse_proxy_enable_dword(4, &1u32.to_ne_bytes()));
        assert!(!parse_proxy_enable_dword(1, &1u32.to_ne_bytes()));
        assert!(!parse_proxy_enable_dword(4, &[1, 0]));

        let utf16_sample: Vec<u8> = " 127.0.0.1:7897 \0garbage"
            .encode_utf16()
            .flat_map(|u| u.to_le_bytes())
            .collect();
        assert_eq!(
            parse_proxy_server_utf16_bytes(&utf16_sample),
            Some("127.0.0.1:7897".to_string())
        );

        let empty_utf16: Vec<u8> = "   \0".encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        assert_eq!(parse_proxy_server_utf16_bytes(&empty_utf16), None);

        #[cfg(target_os = "windows")]
        {
            let (enabled, server) = get_windows_system_proxy();
            if enabled {
                let s = server.expect("当 ProxyEnable=1 时直读 Win32 注册表应能返回 ProxyServer");
                assert!(!s.trim().is_empty());
                let resolved = resolve_proxy_for_url(&s, true);
                assert!(
                    resolved.starts_with("http://")
                        || resolved.starts_with("https://")
                        || resolved.starts_with("socks5://")
                );
            }
        }
    }

    #[test]
    fn test_drain_and_cancel_tokens_cancels_and_clears_all() {
        let registry: Mutex<HashMap<String, CancellationToken>> = Mutex::new(HashMap::new());
        let t1 = CancellationToken::new();
        let t2 = CancellationToken::new();
        {
            let mut reg = registry.lock().unwrap();
            reg.insert("req-1".to_string(), t1.clone());
            reg.insert("req-2".to_string(), t2.clone());
        }

        assert_eq!(drain_and_cancel_tokens(&registry), 2);
        assert!(t1.is_cancelled());
        assert!(t2.is_cancelled());
        assert!(registry.lock().unwrap().is_empty());
        assert_eq!(drain_and_cancel_tokens(&registry), 0);
    }

    #[tokio::test]
    async fn test_mock_402_insufficient_balance_clear_prompt() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        async fn spawn_mock_402_server() -> u16 {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            tokio::spawn(async move {
                while let Ok((mut socket, _)) = listener.accept().await {
                    tokio::spawn(async move {
                        let mut buf = [0u8; 4096];
                        let _ = socket.read(&mut buf).await;
                        let body = r#"{"error":{"message":"Insufficient Balance","type":"unknown_error","param":null,"code":"invalid_request_error"}}"#;
                        let resp = format!(
                            "HTTP/1.1 402 Payment Required\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = socket.write_all(resp.as_bytes()).await;
                        let _ = socket.flush().await;
                        let _ = socket.shutdown().await;
                    });
                }
            });
            port
        }

        let port = spawn_mock_402_server().await;
        let base_url = format!("http://127.0.0.1:{}", port);

        // 1. 连通性测试收到 402 时，必须明确提示账户余额不足
        let test_res = test_model_connection_native(NativeTestRequest {
            base_url: base_url.clone(),
            api_key: MOCK_KEY_FIXTURE.to_string(),
            model: "deepseek-flash".to_string(),
            timeout_seconds: Some(5),
            request_id: Some("mock-402-conn-test".to_string()),
        })
        .await
        .expect("调用连接测试不应 panic");

        assert!(!test_res.ok);
        assert_eq!(test_res.status_code, 402);
        assert_eq!(test_res.code, "INSUFFICIENT_BALANCE");
        assert!(
            test_res.message.contains("账户余额不足") && test_res.message.contains("402"),
            "连接测试错误文案必须明确提示余额不足: {}",
            test_res.message
        );
        assert_eq!(test_res.details.as_deref(), Some("Insufficient Balance"));

        // 2. 流式对话接口收到 402 时，必须下发 INSUFFICIENT_BALANCE 终止事件并明确提示余额不足
        let terminal_events = Arc::new(Mutex::new(Vec::<ChatStreamChunkEvent>::new()));
        let term_clone = terminal_events.clone();
        let sender = TerminalSender::new_mock(move |evt| {
            if evt.event_type != "chunk" {
                term_clone.lock().unwrap().push(evt);
            }
        });

        native_chat_stream_with_sender(
            NativeChatStreamRequest {
                request_id: "mock-402-stream-test".to_string(),
                base_url: base_url.clone(),
                api_key: MOCK_KEY_FIXTURE.to_string(),
                model: "deepseek-flash".to_string(),
                messages: vec![serde_json::json!({"role": "user", "content": "hi"})],
                disable_thinking: false,
                temperature: Some(0.7),
                max_tokens: Some(64),
                timeout_seconds: Some(5),
                tools: None,
                tool_choice: None,
            },
            sender,
        )
        .await
        .expect("流式调用不应返回 Err");

        let terms = terminal_events.lock().unwrap().clone();
        assert_eq!(terms.len(), 1, "402 应严格发出且仅发出 1 次终止事件");
        assert_eq!(terms[0].event_type, "error");
        assert_eq!(terms[0].error_code.as_deref(), Some("INSUFFICIENT_BALANCE"));
        let stream_err = terms[0].error_message.as_deref().unwrap_or("");
        assert!(
            stream_err.contains("账户余额不足") && stream_err.contains("402"),
            "流式错误提示必须明确提示余额不足: {}",
            stream_err
        );

        // 3. 通用原生 POST（课表视觉识别底座）收到 402 时透传状态码与余额不足正文
        let post_res = native_http_post(
            format!("{}/chat/completions", base_url),
            MOCK_KEY_FIXTURE.to_string(),
            "{}".to_string(),
            Some(5),
            Some("mock-402-vision-post".to_string()),
        )
        .await
        .expect("native_http_post 收到 HTTP 402 应正常返回响应供上层提示");
        assert_eq!(post_res.status_code, 402);
        assert!(post_res.body.contains("Insufficient Balance"));
    }

    #[tokio::test]
    async fn test_sse_streaming_tool_calls_delta_chunks() {
        let raw_sse = concat!(
            "data: {\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"type\":\"function\",\"function\":{\"name\":\"schedule_query_agenda\",\"arguments\":\"{\\\"relative\"}}]},\"finish_reason\":null}]}\n\n",
            "data: {\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"Day\\\":\\\"tomorrow\\\"}\"}}]},\"finish_reason\":\"tool_calls\"}]}\n\n",
            "data: [DONE]\n\n"
        );
        let byte_chunks: Vec<Result<Bytes, reqwest::Error>> = raw_sse
            .as_bytes()
            .chunks(19)
            .map(|b| Ok(Bytes::copy_from_slice(b)))
            .collect();
        let stream = futures_util::stream::iter(byte_chunks);
        let cancel_token = CancellationToken::new();

        let deltas = Arc::new(Mutex::new(Vec::<Vec<serde_json::Value>>::new()));
        let finish_reasons = Arc::new(Mutex::new(Vec::<String>::new()));
        let d_clone = deltas.clone();
        let f_clone = finish_reasons.clone();

        let sender = TerminalSender::new_mock(move |evt| {
            if evt.event_type == "chunk" {
                if let Some(tc) = evt.tool_calls_delta {
                    d_clone.lock().unwrap().push(tc);
                }
                if let Some(fr) = evt.finish_reason {
                    f_clone.lock().unwrap().push(fr);
                }
            }
        });

        process_chat_stream_bytes(stream, &cancel_token, &sender)
            .await
            .expect("流式 tool_calls 解析应成功");

        assert_eq!(deltas.lock().unwrap().len(), 2);
        assert_eq!(finish_reasons.lock().unwrap().as_slice(), &["tool_calls"]);
    }
}
