// OAuth 2.1 桌面端原生回环回调与外部 HTTPS 浏览器唤起适配层
// 安全基线：
// 1. 仅允许唤起经过严格 RFC 3986 解析且协议为 https:// 的外部授权页（禁止 file://、http://、命令行注入）
// 2. 回环监听严格绑定 127.0.0.1，忽略浏览器探活请求 (/favicon.ico) 与无参空请求
// 3. 回环页面返回严格转义 HTML，杜绝 XSS，且不在日志中打印原始 authorization code

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Mutex as AsyncMutex};
use tokio_util::sync::CancellationToken;
use url::Url;

static LISTENER_SEQ: AtomicU64 = AtomicU64::new(1);

type CallbackReceiver = oneshot::Receiver<Result<OAuthLoopbackCallback, String>>;

struct LoopbackEntry {
    receiver: Arc<AsyncMutex<Option<CallbackReceiver>>>,
    cancel_token: CancellationToken,
}

static LOOPBACK_REGISTRY: LazyLock<Mutex<HashMap<String, LoopbackEntry>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OAuthLoopbackSession {
    pub listener_id: String,
    pub port: u16,
    pub redirect_uri: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OAuthLoopbackCallback {
    pub raw_query: String,
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

/// 严格校验外部 HTTPS 授权链接
pub fn validate_external_https_url(raw_url: &str) -> Result<String, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("外部授权链接不能为空。".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("外部授权链接包含非法控制字符。".to_string());
    }

    let parsed = Url::parse(trimmed).map_err(|e| format!("授权链接格式无效: {}", e))?;
    if parsed.scheme().to_lowercase() != "https" {
        return Err(format!(
            "安全策略拦截：外部授权页必须使用 https:// 协议，拒绝 '{}'",
            parsed.scheme()
        ));
    }
    let host = parsed.host_str().unwrap_or("").trim();
    if host.is_empty() {
        return Err("授权链接缺少有效的主机名。".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("安全策略拦截：授权链接不允许包含内嵌认证信息。".to_string());
    }

    Ok(parsed.to_string())
}

#[cfg(target_os = "windows")]
mod platform_opener {
    use crate::windows_string::to_wide;
    use std::ffi::c_void;
    use std::ptr::null_mut;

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

    pub fn open_https(url: &str) -> Result<(), String> {
        let op = to_wide("open");
        let target = to_wide(url);
        let hinst = unsafe {
            ShellExecuteW(
                null_mut(),
                op.as_ptr(),
                target.as_ptr(),
                null_mut(),
                null_mut(),
                SW_SHOWNORMAL,
            )
        };
        if hinst <= 32 {
            return Err(format!("唤起系统默认浏览器失败 (ShellExecuteW 返回码: {})", hinst));
        }
        Ok(())
    }
}

#[cfg(not(target_os = "windows"))]
mod platform_opener {
    use std::process::Command;

    pub fn open_https(url: &str) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        let status = Command::new("open").arg(url).status();
        #[cfg(not(target_os = "macos"))]
        let status = Command::new("xdg-open").arg(url).status();

        match status {
            Ok(s) if s.success() => Ok(()),
            Ok(s) => Err(format!("系统浏览器退出异常: {:?}", s.code())),
            Err(e) => Err(format!("唤起系统浏览器失败: {}", e)),
        }
    }
}

/// 唤起系统默认浏览器打开经过校验的 HTTPS OAuth 授权页
#[tauri::command]
pub fn open_external_https_url(url: String) -> Result<bool, String> {
    let validated = validate_external_https_url(&url)?;
    platform_opener::open_https(&validated)?;
    Ok(true)
}

fn escape_html(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn normalize_callback_path(expected_path: Option<String>) -> String {
    let raw = expected_path.unwrap_or_else(|| "/oauth/callback".to_string());
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "/" {
        "/oauth/callback".to_string()
    } else if trimmed.starts_with('/') {
        trimmed.trim_end_matches('/').to_string()
    } else {
        format!("/{}", trimmed.trim_end_matches('/'))
    }
}

fn build_http_html_response(status_code: u16, status_text: &str, title: &str, body_msg: &str) -> Vec<u8> {
    let html = format!(
        r#"<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{}</title>
  <style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f172a; color: #f8fafc; display: flex; min-height: 100vh; align-items: center; justify-content: center; margin: 0; }}
    .card {{ background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 28px 32px; max-width: 440px; text-align: center; box-shadow: 0 20px 50px rgba(0,0,0,0.4); }}
    h1 {{ font-size: 20px; margin: 0 0 10px; }}
    p {{ font-size: 14px; color: #cbd5e1; line-height: 1.6; margin: 0; }}
  </style>
</head>
<body>
  <div class="card">
    <h1>{}</h1>
    <p>{}</p>
  </div>
</body>
</html>"#,
        escape_html(title),
        escape_html(title),
        escape_html(body_msg)
    );
    let body_bytes = html.as_bytes();
    format!(
        "HTTP/1.1 {} {}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{}",
        status_code,
        status_text,
        body_bytes.len(),
        html
    )
    .into_bytes()
}

fn build_http_plain_response(status_code: u16, status_text: &str, body: &str) -> Vec<u8> {
    format!(
        "HTTP/1.1 {} {}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        status_code,
        status_text,
        body.len(),
        body
    )
    .into_bytes()
}

async fn bind_loopback_listener(preferred_ports: Vec<u16>) -> Result<(TcpListener, u16), String> {
    for port in preferred_ports {
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", port)).await {
            let actual_port = listener
                .local_addr()
                .map_err(|e| format!("获取本地监听端口失败: {}", e))?
                .port();
            return Ok((listener, actual_port));
        }
    }

    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|e| format!("绑定本地 OAuth 回环端口失败: {}", e))?;
    let actual_port = listener
        .local_addr()
        .map_err(|e| format!("获取动态回环端口失败: {}", e))?
        .port();
    Ok((listener, actual_port))
}

async fn accept_until_callback(
    listener: TcpListener,
    expected_path: String,
    cancel_token: CancellationToken,
    timeout: Duration,
    tx: oneshot::Sender<Result<OAuthLoopbackCallback, String>>,
) {
    let deadline = tokio::time::sleep(timeout);
    tokio::pin!(deadline);

    loop {
        let accepted = tokio::select! {
            biased;
            _ = cancel_token.cancelled() => {
                let _ = tx.send(Err("已取消 OAuth 授权监听。".to_string()));
                return;
            }
            _ = &mut deadline => {
                let _ = tx.send(Err("等待浏览器 OAuth 授权回环超时，请重新点击授权或在弹窗粘贴回调链接。".to_string()));
                return;
            }
            res = listener.accept() => res,
        };

        let (mut stream, _) = match accepted {
            Ok(pair) => pair,
            Err(e) => {
                let _ = tx.send(Err(format!("监听 OAuth 回环请求失败: {}", e)));
                return;
            }
        };

        let mut buf = vec![0u8; 16 * 1024];
        let read_res = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf)).await;
        let n = match read_res {
            Ok(Ok(n)) if n > 0 => n,
            _ => continue,
        };

        let req_str = String::from_utf8_lossy(&buf[..n]);
        let first_line = req_str.lines().next().unwrap_or("");
        let mut parts = first_line.split_whitespace();
        let method = parts.next().unwrap_or("");
        let target = parts.next().unwrap_or("");

        if method != "GET" {
            let _ = stream
                .write_all(&build_http_plain_response(405, "Method Not Allowed", "Method Not Allowed"))
                .await;
            let _ = stream.flush().await;
            continue;
        }

        let parsed = match Url::parse(&format!("http://127.0.0.1{}", target)) {
            Ok(u) => u,
            Err(_) => {
                let _ = stream
                    .write_all(&build_http_plain_response(400, "Bad Request", "Bad Request"))
                    .await;
                let _ = stream.flush().await;
                continue;
            }
        };

        let req_path = parsed.path().trim_end_matches('/');
        let normalized_req_path = if req_path.is_empty() { "/" } else { req_path };
        if normalized_req_path != expected_path {
            let _ = stream
                .write_all(&build_http_plain_response(404, "Not Found", "Not Found"))
                .await;
            let _ = stream.flush().await;
            continue;
        }

        let mut code: Option<String> = None;
        let mut state: Option<String> = None;
        let mut error: Option<String> = None;
        let mut error_description: Option<String> = None;

        for (k, v) in parsed.query_pairs() {
            match k.as_ref() {
                "code" if !v.is_empty() => code = Some(v.into_owned()),
                "state" if !v.is_empty() => state = Some(v.into_owned()),
                "error" if !v.is_empty() => error = Some(v.into_owned()),
                "error_description" if !v.is_empty() => error_description = Some(v.into_owned()),
                _ => {}
            }
        }

        if code.is_none() && error.is_none() {
            let resp = build_http_html_response(
                400,
                "Bad Request",
                "未检测到 OAuth 授权参数",
                "请通过 Personal Hub 发起 授权流程，不要直接打开该回调地址。",
            );
            let _ = stream.write_all(&resp).await;
            let _ = stream.flush().await;
            continue;
        }

        if let Some(ref err_code) = error {
            let detail = error_description
                .as_deref()
                .unwrap_or("账号未完成授权");
            let resp = build_http_html_response(
                400,
                "Bad Request",
                "授权未完成",
                &format!("错误码: {} · {}。您可以返回 Personal Hub 重试。", err_code, detail),
            );
            let _ = stream.write_all(&resp).await;
            let _ = stream.flush().await;
        } else {
            let resp = build_http_html_response(
                200,
                "OK",
                "已收到账号授权回调",
                "Personal Hub 已安全收到授权回执，您可以关闭当前浏览器标签页并返回桌面应用。",
            );
            let _ = stream.write_all(&resp).await;
            let _ = stream.flush().await;
        }

        let callback = OAuthLoopbackCallback {
            raw_query: parsed.query().unwrap_or("").to_string(),
            code,
            state,
            error,
            error_description,
        };
        let _ = tx.send(Ok(callback));
        return;
    }
}

/// 启动本地 OAuth 2.1 回环 HTTP 监听，并返回精确绑定的端口与 redirect_uri
#[tauri::command]
pub async fn start_oauth_loopback_listener(
    preferred_ports: Option<Vec<u16>>,
    expected_path: Option<String>,
    timeout_seconds: Option<u64>,
) -> Result<OAuthLoopbackSession, String> {
    let ports = preferred_ports.unwrap_or_else(|| vec![18923, 18924, 18925, 0]);
    let callback_path = normalize_callback_path(expected_path);
    let timeout = Duration::from_secs(timeout_seconds.unwrap_or(300).clamp(15, 600));

    let (listener, port) = bind_loopback_listener(ports).await?;
    let seq = LISTENER_SEQ.fetch_add(1, Ordering::Relaxed);
    let listener_id = format!("oauth-loopback-{}-{}", port, seq);
    let redirect_uri = format!("http://127.0.0.1:{}{}", port, callback_path);

    let (tx, rx) = oneshot::channel();
    let cancel_token = CancellationToken::new();

    {
        let mut reg = crate::lock_unpoisoned(&LOOPBACK_REGISTRY);
        reg.insert(
            listener_id.clone(),
            LoopbackEntry {
                receiver: Arc::new(AsyncMutex::new(Some(rx))),
                cancel_token: cancel_token.clone(),
            },
        );
    }

    tokio::spawn(accept_until_callback(
        listener,
        callback_path,
        cancel_token,
        timeout,
        tx,
    ));

    Ok(OAuthLoopbackSession {
        listener_id,
        port,
        redirect_uri,
    })
}

/// 等待指定回环监听接收授权回调并清理注册表条目
#[tauri::command]
pub async fn wait_oauth_loopback_callback(
    listener_id: String,
    timeout_seconds: Option<u64>,
) -> Result<OAuthLoopbackCallback, String> {
    let entry_opt = {
        let reg = crate::lock_unpoisoned(&LOOPBACK_REGISTRY);
        reg.get(&listener_id).map(|e| (e.receiver.clone(), e.cancel_token.clone()))
    };

    let (receiver_mutex, cancel_token) =
        entry_opt.ok_or_else(|| "未找到对应的 OAuth 回环监听会话，可能已超时或被取消。".to_string())?;

    let rx = {
        let mut guard = receiver_mutex.lock().await;
        guard.take()
    }
    .ok_or_else(|| "该 OAuth 回环监听已在等待中或已完成。".to_string())?;

    let wait_dur = Duration::from_secs(timeout_seconds.unwrap_or(300).clamp(15, 600));
    let res = match tokio::time::timeout(wait_dur, rx).await {
        Ok(Ok(inner)) => inner,
        Ok(Err(_)) => Err("OAuth 回环监听通道已意外关闭。".to_string()),
        Err(_) => {
            cancel_token.cancel();
            Err("等待 授权回调超时，请重新发起授权。".to_string())
        }
    };

    let mut reg = crate::lock_unpoisoned(&LOOPBACK_REGISTRY);
    reg.remove(&listener_id);

    res
}

/// 取消指定 OAuth 回环监听并释放端口资源
#[tauri::command]
pub fn cancel_oauth_loopback_listener(listener_id: String) -> bool {
    let mut reg = crate::lock_unpoisoned(&LOOPBACK_REGISTRY);
    if let Some(entry) = reg.remove(&listener_id) {
        entry.cancel_token.cancel();
        true
    } else {
        false
    }
}

fn drain_and_cancel_loopback_entries(registry: &Mutex<HashMap<String, LoopbackEntry>>) -> usize {
    let entries: Vec<LoopbackEntry> = {
        let mut reg = crate::lock_unpoisoned(registry);
        reg.drain().map(|(_, entry)| entry).collect()
    };
    let count = entries.len();
    for entry in entries {
        entry.cancel_token.cancel();
    }
    count
}

/// 取消并清理所有活动的 OAuth 回环监听，释放本地监听端口
pub fn cancel_all_loopback_listeners() -> usize {
    drain_and_cancel_loopback_entries(&LOOPBACK_REGISTRY)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_validate_external_https_url_blocks_unsafe_schemes() {
        assert!(validate_external_https_url("https://mcp.suunto.cn/oauth2/authorize?state=abc").is_ok());
        assert!(validate_external_https_url("http://mcp.suunto.cn/oauth2/authorize").is_err());
        assert!(validate_external_https_url("file:///C:/Windows/win.ini").is_err());
        assert!(validate_external_https_url("javascript:alert(1)").is_err());
        assert!(validate_external_https_url("https://user:pass@mcp.suunto.cn/auth").is_err());
        assert!(validate_external_https_url("https://mcp.suunto.cn/auth\nmalicious").is_err());
    }

    #[tokio::test]
    async fn test_loopback_listener_ignores_favicon_and_returns_escaped_callback() {
        let session = start_oauth_loopback_listener(Some(vec![0]), Some("/oauth/callback".to_string()), Some(30))
            .await
            .expect("启动本地回环监听应成功");

        assert!(session.redirect_uri.starts_with(&format!("http://127.0.0.1:{}/oauth/callback", session.port)));

        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        // 1. 请求 /favicon.ico 应返回 404 且不结束监听
        let fav_resp = client
            .get(format!("http://127.0.0.1:{}/favicon.ico", session.port))
            .send()
            .await
            .unwrap();
        assert_eq!(fav_resp.status().as_u16(), 404);

        // 2. 请求无参数 /oauth/callback 应返回 400 且不结束监听
        let blank_resp = client
            .get(&session.redirect_uri)
            .send()
            .await
            .unwrap();
        assert_eq!(blank_resp.status().as_u16(), 400);

        // 3. 发送真实授权回调（带 code 与 state）
        let cb_resp = client
            .get(format!("{}?code=auth_code_xyz&state=csrf_state_123", session.redirect_uri))
            .send()
            .await
            .unwrap();
        assert_eq!(cb_resp.status().as_u16(), 200);
        let html = cb_resp.text().await.unwrap();
        assert!(html.contains("已收到账号授权回调"));

        let cb = wait_oauth_loopback_callback(session.listener_id, Some(15))
            .await
            .expect("应成功接收到回环回调参数");
        assert_eq!(cb.code.as_deref(), Some("auth_code_xyz"));
        assert_eq!(cb.state.as_deref(), Some("csrf_state_123"));
        assert_eq!(cb.error, None);
    }

    #[tokio::test]
    async fn test_loopback_listener_escapes_error_html_xss() {
        let session = start_oauth_loopback_listener(Some(vec![0]), None, Some(30))
            .await
            .unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        let cb_resp = client
            .get(format!(
                "{}?error=access_denied&error_description=%3Cscript%3Ealert(1)%3C/script%3E",
                session.redirect_uri
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(cb_resp.status().as_u16(), 400);
        let html = cb_resp.text().await.unwrap();
        assert!(!html.contains("<script>alert(1)</script>"));
        assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));

        let cb = wait_oauth_loopback_callback(session.listener_id, Some(15))
            .await
            .unwrap();
        assert_eq!(cb.error.as_deref(), Some("access_denied"));
    }

    #[tokio::test]
    async fn test_loopback_listener_cancellation() {
        let session = start_oauth_loopback_listener(Some(vec![0]), None, Some(30))
            .await
            .unwrap();
        let id = session.listener_id.clone();
        assert!(cancel_oauth_loopback_listener(id.clone()));
        let wait_res = wait_oauth_loopback_callback(id, Some(15)).await;
        assert!(wait_res.is_err());
    }

    #[test]
    fn test_drain_and_cancel_loopback_entries_clears_all() {
        let registry: Mutex<HashMap<String, LoopbackEntry>> = Mutex::new(HashMap::new());
        let token1 = CancellationToken::new();
        let token2 = CancellationToken::new();
        let (_tx1, rx1) = tokio::sync::oneshot::channel();
        let (_tx2, rx2) = tokio::sync::oneshot::channel();
        {
            let mut reg = registry.lock().unwrap();
            reg.insert(
                "listener-1".to_string(),
                LoopbackEntry {
                    receiver: Arc::new(AsyncMutex::new(Some(rx1))),
                    cancel_token: token1.clone(),
                },
            );
            reg.insert(
                "listener-2".to_string(),
                LoopbackEntry {
                    receiver: Arc::new(AsyncMutex::new(Some(rx2))),
                    cancel_token: token2.clone(),
                },
            );
        }

        assert_eq!(drain_and_cancel_loopback_entries(&registry), 2);
        assert!(token1.is_cancelled());
        assert!(token2.is_cancelled());
        assert!(registry.lock().unwrap().is_empty());
        assert_eq!(drain_and_cancel_loopback_entries(&registry), 0);
    }
}
