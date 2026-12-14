//! ============================================================================
//! Personal Hub - 个人旅行打卡点亮地图与护照/签证安全本地 SQLite 存储模块 (v2)
//!
//! 核心安全与工程基线：
//! 1. 严格账号分区 (`profile_id`)：所有足迹、护照、签证记录按当前 Personal Hub 账号物理分区，
//!    所有查询、更新、删除与按需解密均校验 `profile_id` 归属，杜绝跨账号泄露；
//! 2. Windows 系统级 DPAPI 加密落盘 (`CryptProtectData` / `CryptUnprotectData`)：
//!    - 护照号与签证号绑定 `(kind, profile_id, record_id)` 独立熵加密为 `dpapi:v2:<base64>` 存入密文列；
//!    - SQLite 文件、WAL 日志、备份文件绝不留存任何明文证件号；
//!    - 自动检测旧版 v1 明文表，事务内迁移到 `local` 分区并就地 DPAPI 加密，删除旧表并执行 `VACUUM` 擦除残片；
//! 3. 列表接口物理绝缘 + 按需解密：
//!    - `travel_get_workspace` 仅返回服务端脱敏值，结构体中不存在明文字段；
//!    - 仅当用户主动点击显隐/复制时通过 `travel_reveal_*` 按需解密单条记录；
//! 4. 零静默预填：新账号/全新安装默认干净起步（0 省 0 市 / 0 国家），仅在用户显式确认导入时批量写入。
//!
//! ============================================================================

use base64::engine::general_purpose::{STANDARD as BASE64, URL_SAFE_NO_PAD as BASE64_URL};
use base64::Engine as _;
use chrono::{DateTime, NaiveDate, Utc};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Read;
#[cfg(windows)]
use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, State};

use crate::db_support::utc_now_iso as now_iso;
use crate::local_data::{app_data_dir, isolated_data_dir, nonempty_env_path};
use tokio::sync::{Mutex as AsyncMutex, RwLock};
use uuid::Uuid;

const DEFAULT_PROFILE_ID: &str = "local";
const SYSTEM_PROFILE_ID: &str = "_system";
const DPAPI_PREFIX: &str = "dpapi:v2:";
const META_LEGACY_SCRUB_PENDING: &str = "legacy_plaintext_scrub_pending";
const META_LEGACY_SCRUB_ERROR: &str = "legacy_plaintext_scrub_last_error";
const META_LEGACY_SCRUBBED_AT: &str = "legacy_plaintext_scrubbed_at";
const META_SCRUB_VERIFIED_VERSION: &str = "plaintext_scrub_verified_version";
const CURRENT_SCRUB_VERIFIED_VERSION: &str = "v4";
const MASK_NEEDS_RECOVERY: &str = "需恢复";
const REVEAL_REVERIFY_WINDOW: Duration = Duration::from_secs(300);
const SESSION_REVERIFY_WINDOW: Duration = Duration::from_secs(900);

// ============================================================================
// Windows DPAPI 系统级静态加密适配层 (crypt32.dll)
// ============================================================================

mod dpapi {
    use super::{BASE64, DPAPI_PREFIX};
    use base64::Engine as _;

    pub fn is_supported() -> bool {
        cfg!(windows)
    }

    fn build_entropy(kind: &str, profile_id: &str, record_id: &str) -> Vec<u8> {
        format!("PersonalHub:TravelDoc:v2:{kind}:{profile_id}:{record_id}").into_bytes()
    }

    pub fn encrypt_secret(
        plaintext: &str,
        kind: &str,
        profile_id: &str,
        record_id: &str,
    ) -> Result<String, String> {
        if !is_supported() {
            return Err("当前操作系统未接入系统级证件加密能力（仅 Windows DPAPI 受支持）。".into());
        }
        let entropy = build_entropy(kind, profile_id, record_id);
        let ciphertext = crate::dpapi::protect(plaintext.as_bytes(), Some(&entropy))?;
        Ok(format!("{DPAPI_PREFIX}{}", BASE64.encode(ciphertext)))
    }

    pub fn decrypt_secret(
        ciphertext: &str,
        kind: &str,
        profile_id: &str,
        record_id: &str,
    ) -> Result<String, String> {
        if !is_supported() {
            return Err("当前操作系统未接入系统级证件解密能力（仅 Windows DPAPI 受支持）。".into());
        }
        let payload = ciphertext.strip_prefix(DPAPI_PREFIX)
            .ok_or("证件密文格式不受支持或已损坏。")?;
        let cipher_bytes = BASE64.decode(payload).map_err(|_| "证件密文 Base64 解码失败。")?;
        let entropy = build_entropy(kind, profile_id, record_id);
        let plaintext = crate::dpapi::unprotect(&cipher_bytes, Some(&entropy))
            .map_err(|_| "系统级 DPAPI 解密失败（账号不匹配或密文已被篡改）。")?;
        String::from_utf8(plaintext).map_err(|_| "解密后的证件号 UTF-8 格式无效。".into())
    }
}

// ============================================================================
// DTO 定义（列表对象物理隔离明文证件号）
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChinaCityCheckinDto {
    pub adcode: String,
    pub city_name: String,
    pub province_code: String,
    pub province_name: String,
    pub status: String,
    pub visit_count: i64,
    pub first_visited_on: Option<String>,
    pub last_visited_on: Option<String>,
    pub notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertChinaCityCheckinInput {
    pub adcode: String,
    pub city_name: String,
    pub province_code: String,
    pub province_name: String,
    pub status: String,
    pub visit_count: Option<i64>,
    pub first_visited_on: Option<String>,
    pub last_visited_on: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorldCountryCheckinDto {
    pub iso_code: String,
    pub name_zh: String,
    pub name_en: String,
    pub continent: String,
    pub status: String,
    pub visit_count: i64,
    pub visited_cities: Option<String>,
    pub first_visited_on: Option<String>,
    pub last_visited_on: Option<String>,
    pub notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertWorldCountryCheckinInput {
    pub iso_code: String,
    pub name_zh: String,
    pub name_en: String,
    pub continent: String,
    pub status: String,
    pub visit_count: Option<i64>,
    pub visited_cities: Option<String>,
    pub first_visited_on: Option<String>,
    pub last_visited_on: Option<String>,
    pub notes: Option<String>,
}

/// 护照安全摘要 DTO：绝不包含明文 `document_number`
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PassportRecordDto {
    pub id: String,
    pub profile_id: String,
    pub document_type: String,
    pub issuing_country: String,
    pub issuing_country_code: String,
    pub document_number_masked: String,
    pub is_encrypted_at_rest: bool,
    pub needs_recovery: bool,
    pub holder_name_zh: String,
    pub holder_name_en: Option<String>,
    pub issue_date: String,
    pub expiry_date: String,
    pub issue_place: Option<String>,
    pub is_primary: bool,
    pub notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavePassportInput {
    pub id: Option<String>,
    pub document_type: String,
    pub issuing_country: String,
    pub issuing_country_code: String,
    pub document_number: Option<String>,
    pub holder_name_zh: String,
    pub holder_name_en: Option<String>,
    pub issue_date: String,
    pub expiry_date: String,
    pub issue_place: Option<String>,
    pub is_primary: Option<bool>,
    pub notes: Option<String>,
}

/// 签证安全摘要 DTO：绝不包含明文 `visa_number`
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VisaRecordDto {
    pub id: String,
    pub profile_id: String,
    pub passport_id: Option<String>,
    pub country_name: String,
    pub country_iso_code: String,
    pub visa_category: String,
    pub entry_type: String,
    pub visa_number_masked: Option<String>,
    pub has_visa_number: bool,
    pub is_encrypted_at_rest: bool,
    pub needs_recovery: bool,
    pub issue_date: String,
    pub expiry_date: String,
    pub max_stay_days: Option<i64>,
    pub status: String,
    pub notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveVisaInput {
    pub id: Option<String>,
    pub passport_id: Option<String>,
    pub country_name: String,
    pub country_iso_code: String,
    pub visa_category: String,
    pub entry_type: String,
    pub visa_number: Option<String>,
    pub clear_visa_number: Option<bool>,
    pub issue_date: String,
    pub expiry_date: String,
    pub max_stay_days: Option<i64>,
    pub status: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TravelSessionBindingDto {
    pub active_profile_id: String,
    pub auth_mode: String,
    pub session_epoch: u64,
    pub verified_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TravelLegacyBackupItemDto {
    pub file_name: String,
    pub size_bytes: u64,
    pub modified_at: Option<String>,
    pub classification: String, // "confirmed_legacy" | "indeterminate"
    pub sha256: Option<String>,
    pub diagnostic_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TravelWorkspaceSnapshotDto {
    pub profile_id: String,
    pub auth_mode: String,
    pub session_epoch: u64,
    pub china_checkins: Vec<ChinaCityCheckinDto>,
    pub world_checkins: Vec<WorldCountryCheckinDto>,
    pub passports: Vec<PassportRecordDto>,
    pub visas: Vec<VisaRecordDto>,
    pub encryption_provider: String,
    pub documents_writable: bool,
    pub legacy_scrub_pending: bool,
    pub legacy_scrub_error: Option<String>,
    pub scrub_verified_version: Option<String>,
    pub legacy_backup_scan_status: String,
    pub legacy_backup_scan_message: Option<String>,
    pub legacy_backups: Vec<TravelLegacyBackupItemDto>,
}

// ============================================================================
// 后端权威账号身份校验与会话世代状态机（绝不信任前端自报 profileId）
// ============================================================================

#[derive(Debug, Deserialize)]
struct TravelAuthUserResponse {
    id: String,
}

#[cfg(any(test, feature = "travel-auth-test-override"))]
#[derive(Debug, Clone)]
struct AuthEndpointConfig {
    base_auth_url: String,
    api_key: String,
}

#[derive(Debug, Clone)]
struct AuthorizedSession {
    profile_id: String,
    auth_mode: &'static str,
    session_epoch: u64,
}

#[derive(Debug, Clone)]
enum TravelAuthSession {
    /// 离线本地模式：固定仅对应 `local` 分区，绝不可访问任何云端账号分区
    LocalOffline { epoch: u64 },
    /// 切号或新会话正在等待服务端鉴权：已立即撤销旧会话，过渡期拒绝一切访问
    AuthPending,
    /// 已由 Rust 后端独立向受信任 Supabase Auth `/auth/v1/user` 校验通过的权威账号身份
    VerifiedAccount {
        epoch: u64,
        user_id: String,
        token_sha256: [u8; 32],
        verified_at: Instant,
        verified_at_iso: String,
        /// 仅用于提前收紧令牌有效上限，绝不用于确定身份
        token_exp_unix: Option<i64>,
    },
    /// 云端令牌校验失败后的显式阻断态，绝不静默降级或放行任何分区
    AuthBlocked { reason: String },
}

pub struct TravelSessionState {
    epoch: AtomicU64,
    inner: RwLock<TravelAuthSession>,
    /// 进程内数据库操作串行锁：避免首屏加载与并发 IPC 同时触发旧库迁移 / VACUUM 导致自锁 `database is locked`
    db_lock: AsyncMutex<()>,
    #[cfg(any(test, feature = "travel-auth-test-override"))]
    endpoint_override: Option<AuthEndpointConfig>,
}

impl Default for TravelSessionState {
    fn default() -> Self {
        Self::new()
    }
}

/// 仅从已由服务端验签的 JWT 中提取 `exp` 作为额外提前失效上限（绝不信任其中的 `sub` 或其他身份声明）
fn extract_jwt_exp_unix(token: &str) -> Option<i64> {
    let mut parts = token.split('.');
    let _header = parts.next()?;
    let payload_b64 = parts.next()?;
    let _sig = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    let decoded = BASE64_URL.decode(payload_b64.as_bytes()).ok()?;
    let val: serde_json::Value = serde_json::from_slice(&decoded).ok()?;
    val.get("exp").and_then(|v| v.as_i64())
}

fn is_verified_session_valid(
    verified_at: Instant,
    token_exp_unix: Option<i64>,
    max_age: Duration,
) -> bool {
    if verified_at.elapsed() > max_age {
        return false;
    }
    if let Some(exp) = token_exp_unix
        && Utc::now().timestamp() >= exp {
            return false;
        }
    true
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum RemoteVerifyError {
    /// 鉴权服务明确拒绝凭据（401/403/非法令牌或非法身份标识），必须立即按世代撤销对应缓存会话
    InvalidCredentials(String),
    /// 临时网络故障、超时、限流或 5xx 服务端异常，仅拒绝本次复验而不误撤已绑定会话缓存
    Transient(String),
}

impl RemoteVerifyError {
    fn into_message(self) -> String {
        match self {
            Self::InvalidCredentials(msg) | Self::Transient(msg) => msg,
        }
    }
}

fn validate_trusted_https_supabase_url(url_raw: &str) -> Result<String, String> {
    let trimmed = url_raw.trim();
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| "未配置受信任的账号身份校验服务，无法验证云端登录身份".to_string())?;
    let path_clean = parsed.path();
    let path_ok = path_clean.is_empty() || path_clean == "/";
    if parsed.scheme() != "https"
        || parsed.host_str().is_none()
        || !path_ok
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("受信任的账号身份校验服务地址配置无效".to_string());
    }
    Ok(format!("{}/auth/v1", trimmed.trim_end_matches('/')))
}

impl TravelSessionState {
    pub fn new() -> Self {
        Self {
            epoch: AtomicU64::new(1),
            inner: RwLock::new(TravelAuthSession::LocalOffline { epoch: 1 }),
            db_lock: AsyncMutex::new(()),
            #[cfg(any(test, feature = "travel-auth-test-override"))]
            endpoint_override: None,
        }
    }

    #[cfg(any(test, feature = "travel-auth-test-override"))]
    fn with_endpoint_override(base_auth_url: String, api_key: String) -> Self {
        Self {
            epoch: AtomicU64::new(1),
            inner: RwLock::new(TravelAuthSession::LocalOffline { epoch: 1 }),
            db_lock: AsyncMutex::new(()),
            endpoint_override: Some(AuthEndpointConfig {
                base_auth_url,
                api_key,
            }),
        }
    }

    async fn lock_db(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.db_lock.lock().await
    }

    pub fn current_epoch(&self) -> u64 {
        self.epoch.load(Ordering::SeqCst)
    }

    pub fn assert_epoch_current(&self, expected_epoch: u64) -> Result<(), String> {
        if self.epoch.load(Ordering::SeqCst) != expected_epoch {
            return Err("账号会话已切换或退出，本次操作结果已作废".to_string());
        }
        Ok(())
    }

    /// 启动时锁定已选项目或内置默认项目，忽略运行时环境变量覆盖。
    /// 本地模拟服务仅在 `#[cfg(any(test, feature = "travel-auth-test-override"))]` 专用测试构建中编译。
    #[cfg(not(any(test, feature = "travel-auth-test-override")))]
    fn resolve_auth_endpoint(&self) -> Result<(reqwest::Client, String, String), String> {
        let url_embedded = option_env!("VITE_SUPABASE_URL").unwrap_or_default().trim();
        let key_embedded = option_env!("VITE_SUPABASE_ANON_KEY").unwrap_or_default().trim();
        let (url_embedded, key_embedded) = crate::cloud_server::active()
            .map(|p| (p.url.as_str(), p.anon_key.as_str())).unwrap_or((url_embedded,key_embedded));
        let base_url = validate_trusted_https_supabase_url(url_embedded)?;
        if key_embedded.is_empty() {
            return Err("未配置受信任账号身份校验服务的公开密钥".to_string());
        }
        let (client, _) = crate::native_network::supabase_auth_client(Duration::from_secs(15))?;
        Ok((client, base_url, key_embedded.to_string()))
    }

    #[cfg(any(test, feature = "travel-auth-test-override"))]
    fn resolve_auth_endpoint(&self) -> Result<(reqwest::Client, String, String), String> {
        let (base_url, api_key) = if let Some(ref cfg) = self.endpoint_override {
            (cfg.base_auth_url.clone(), cfg.api_key.clone())
        } else if let Some(mock_url) = std::env::var("TRAVEL_TEST_MOCK_AUTH_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            let parsed = reqwest::Url::parse(&mock_url)
                .map_err(|_| "测试模拟鉴权地址无效".to_string())?;
            let is_local_http = parsed.scheme() == "http"
                && matches!(parsed.host_str(), Some("127.0.0.1") | Some("localhost"));
            if parsed.scheme() != "https" && !is_local_http {
                return Err("测试模拟鉴权地址仅允许 https 或本地 127.0.0.1/localhost".to_string());
            }
            let key = std::env::var("TRAVEL_TEST_MOCK_ANON_KEY")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "缺少测试模拟鉴权公钥".to_string())?;
            (format!("{}/auth/v1", mock_url.trim_end_matches('/')), key)
        } else {
            let url_embedded = option_env!("VITE_SUPABASE_URL").unwrap_or_default().trim();
            let key_embedded = option_env!("VITE_SUPABASE_ANON_KEY").unwrap_or_default().trim();
            let base = validate_trusted_https_supabase_url(url_embedded)?;
            if key_embedded.is_empty() {
                return Err("未配置受信任账号身份校验服务的公开密钥".to_string());
            }
            (base, key_embedded.to_string())
        };

        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "无法初始化账号身份校验连接".to_string())?;
        Ok((client, base_url, api_key))
    }

    async fn verify_access_token_remotely(
        &self,
        access_token: &str,
    ) -> Result<String, RemoteVerifyError> {
        let trimmed = access_token.trim();
        if trimmed.is_empty() {
            return Err(RemoteVerifyError::InvalidCredentials(
                "缺少账号访问令牌，无法完成后端身份校验".to_string(),
            ));
        }
        let (client, base_url, api_key) = self
            .resolve_auth_endpoint()
            .map_err(RemoteVerifyError::Transient)?;
        let resp = client
            .get(format!("{}/user", base_url.trim_end_matches('/')))
            .header("apikey", &api_key)
            .bearer_auth(trimmed)
            .send()
            .await
            .map_err(|_| {
                RemoteVerifyError::Transient(
                    "无法连接受信任的账号身份校验服务，请检查网络后重试".to_string(),
                )
            })?;

        let status = resp.status();
        if !status.is_success() {
            let code = status.as_u16();
            if code == 401 || code == 403 || (status.is_client_error() && code != 408 && code != 429) {
                return Err(RemoteVerifyError::InvalidCredentials(
                    "账号登录状态已失效或令牌无效，请重新登录后再访问证件".to_string(),
                ));
            }
            return Err(RemoteVerifyError::Transient(format!(
                "账号身份校验服务暂时不可用（HTTP {}），请稍后重试",
                code
            )));
        }

        let user = resp.json::<TravelAuthUserResponse>().await.map_err(|_| {
            RemoteVerifyError::Transient("无法解析账号身份校验结果，请稍后重试".to_string())
        })?;
        let user_id = user.id.trim().to_string();
        if user_id.is_empty()
            || user_id.eq_ignore_ascii_case(DEFAULT_PROFILE_ID)
            || user_id.eq_ignore_ascii_case(SYSTEM_PROFILE_ID)
        {
            return Err(RemoteVerifyError::InvalidCredentials(
                "账号身份标识非法，已拒绝访问".to_string(),
            ));
        }
        Ok(user_id)
    }

    /// 仅当当前会话世代仍等于 `expected_epoch` 时撤销对应会话进入 `AuthBlocked`，
    /// 既防止普通读写继续沿用已失效缓存，又避免迟到的旧复验结果误撤销刚切换的新账号。
    async fn invalidate_session_if_epoch_matches(&self, expected_epoch: u64, reason: String) {
        let mut guard = self.inner.write().await;
        if self.epoch.load(Ordering::SeqCst) != expected_epoch {
            return;
        }
        self.epoch.fetch_add(1, Ordering::SeqCst);
        *guard = TravelAuthSession::AuthBlocked { reason };
    }

    #[cfg(test)]
    async fn rewind_verified_at_for_test(&self, age: Duration) {
        let mut guard = self.inner.write().await;
        if let TravelAuthSession::VerifiedAccount { verified_at, .. } = &mut *guard
            && let Some(earlier) = Instant::now().checked_sub(age)
        {
            *verified_at = earlier;
        }
    }

    /// 供其他模块（如 Agent 工作台）复用的后端权威身份校验。
    /// 前端自报的 profileId 只作为「请求分区声明」，必须与 Rust 侧已远程验签的会话身份一致；
    /// 本地离线态只允许游客分区，绝不因前端伪造字符串而读取任何账号分区。
    pub async fn check_account_partition(&self, id: Option<&str>) -> Result<(), String> {
        let Some(id) = id else { return Ok(()); }; // Local guest partition only.
        uuid::Uuid::parse_str(id).map_err(|_| "无效账号标识")?;
        for _ in 0..50 {
            if !matches!(*self.inner.read().await, TravelAuthSession::AuthPending) { break; }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        self.require_authorized_profile(id).await.map(|_| ())
    }

    pub async fn require_authorized_profile(&self, claimed: &str) -> Result<String, String> {
        let claimed = claimed.trim();
        let guard = self.inner.read().await;
        match &*guard {
            TravelAuthSession::LocalOffline { .. } => {
                if claimed.is_empty() || claimed == "user:current" {
                    Ok("user:current".to_string())
                } else {
                    Err("当前处于本地离线会话，不能访问账号分区数据".to_string())
                }
            }
            TravelAuthSession::VerifiedAccount {
                user_id,
                token_exp_unix,
                ..
            } => {
                if token_exp_unix.is_some_and(|exp| Utc::now().timestamp() >= exp) {
                    return Err("账号访问令牌已过期，请重新登录".to_string());
                }
                let prefixed = format!("user:{user_id}");
                if claimed == user_id || claimed == prefixed {
                    Ok(claimed.to_string())
                } else {
                    Err("请求访问的账号分区与当前已登录账号不一致".to_string())
                }
            }
            TravelAuthSession::AuthPending => {
                Err("账号会话正在切换校验中，请稍候重试".to_string())
            }
            TravelAuthSession::AuthBlocked { reason } => Err(reason.clone()),
        }
    }

    /// 退出或切号前立即递增世代并撤销旧会话，使所有在途异步验证/解密结果自动作废
    pub async fn revoke_session(&self) -> TravelSessionBindingDto {
        let _db_guard = self.lock_db().await;
        let mut guard = self.inner.write().await;
        let new_epoch = self.epoch.fetch_add(1, Ordering::SeqCst) + 1;
        *guard = TravelAuthSession::LocalOffline { epoch: new_epoch };
        TravelSessionBindingDto {
            active_profile_id: DEFAULT_PROFILE_ID.to_string(),
            auth_mode: "local_offline".to_string(),
            session_epoch: new_epoch,
            verified_at: None,
        }
    }

    /// 显式绑定后端当前活动账号会话（带会话世代防慢响应竞态覆盖）：
    /// - `None` / 空串：立即递增世代并撤销云端会话，回到本地离线分区 (`local`)
    /// - `Some(token)`：若与当前已验签会话不一致或已过期，立即递增世代置 `AuthPending` 撤销旧会话，
    ///   向受信任 Supabase Auth 校验后仅当世代仍匹配时才生效，否则无条件丢弃迟到回执
    pub async fn bind_session(
        &self,
        access_token: Option<String>,
    ) -> Result<TravelSessionBindingDto, String> {
        let token_opt = clean_opt(access_token);
        let Some(token) = token_opt else {
            return Ok(self.revoke_session().await);
        };

        let token_hash = sha256_bytes(token.as_bytes());
        // 同世代内同一有效未过期令牌可安全复用；切号/退出/过期均必须递增世代重验
        let req_epoch = {
            let _db_guard = self.lock_db().await;
            let mut guard = self.inner.write().await;
            if let TravelAuthSession::VerifiedAccount {
                epoch,
                user_id,
                token_sha256,
                verified_at,
                verified_at_iso,
                token_exp_unix,
            } = &*guard
                && *epoch == self.epoch.load(Ordering::SeqCst)
                    && *token_sha256 == token_hash
                    && is_verified_session_valid(*verified_at, *token_exp_unix, REVEAL_REVERIFY_WINDOW)
                {
                    return Ok(TravelSessionBindingDto {
                        active_profile_id: user_id.clone(),
                        auth_mode: "verified_account".to_string(),
                        session_epoch: *epoch,
                        verified_at: Some(verified_at_iso.clone()),
                    });
                }
            let next_epoch = self.epoch.fetch_add(1, Ordering::SeqCst) + 1;
            *guard = TravelAuthSession::AuthPending;
            next_epoch
        };

        let remote_res = self.verify_access_token_remotely(&token).await;

        let mut guard = self.inner.write().await;
        if self.epoch.load(Ordering::SeqCst) != req_epoch {
            return Err("账号会话已切换或退出，迟到的鉴权回执已被丢弃".to_string());
        }

        match remote_res {
            Ok(user_id) => {
                let verified_at_iso = now_iso();
                let token_exp_unix = extract_jwt_exp_unix(&token);
                if let Some(exp) = token_exp_unix
                    && Utc::now().timestamp() >= exp {
                        let reason = "账号访问令牌已过期，请重新登录".to_string();
                        *guard = TravelAuthSession::AuthBlocked {
                            reason: reason.clone(),
                        };
                        return Err(reason);
                    }
                *guard = TravelAuthSession::VerifiedAccount {
                    epoch: req_epoch,
                    user_id: user_id.clone(),
                    token_sha256: token_hash,
                    verified_at: Instant::now(),
                    verified_at_iso: verified_at_iso.clone(),
                    token_exp_unix,
                };
                Ok(TravelSessionBindingDto {
                    active_profile_id: user_id,
                    auth_mode: "verified_account".to_string(),
                    session_epoch: req_epoch,
                    verified_at: Some(verified_at_iso),
                })
            }
            Err(err) => {
                let reason = err.into_message();
                *guard = TravelAuthSession::AuthBlocked {
                    reason: reason.clone(),
                };
                Err(reason)
            }
        }
    }

    /// 业务命令只能使用已绑定的身份。续验只更新当前世代的验证时间；
    /// 复验若收到明确凭据失效（401/403）或本地发现令牌过期，核对世代后立即撤销对应缓存会话。
    async fn resolve_authorized_profile(
        &self,
        expected_profile_id: Option<&str>,
        access_token: Option<&str>,
        expected_session_epoch: Option<u64>,
        require_fresh_for_reveal: bool,
    ) -> Result<AuthorizedSession, String> {
        let token = access_token.map(str::trim).filter(|s| !s.is_empty());
        let (authorized, needs_reverify, expired_epoch) = {
            let guard = self.inner.read().await;
            match &*guard {
                TravelAuthSession::LocalOffline { epoch }
                    if token.is_none() && expected_session_epoch.is_none_or(|value| value == *epoch) =>
                {
                    (
                        AuthorizedSession {
                            profile_id: DEFAULT_PROFILE_ID.to_string(),
                            auth_mode: "local_offline",
                            session_epoch: *epoch,
                        },
                        false,
                        None,
                    )
                }
                TravelAuthSession::VerifiedAccount {
                    epoch, user_id, token_sha256, verified_at, token_exp_unix, ..
                } if expected_session_epoch == Some(*epoch)
                    && token.is_some_and(|value| sha256_bytes(value.as_bytes()) == *token_sha256) =>
                {
                    if token_exp_unix.is_some_and(|exp| Utc::now().timestamp() >= exp) {
                        (
                            AuthorizedSession {
                                profile_id: user_id.clone(),
                                auth_mode: "verified_account",
                                session_epoch: *epoch,
                            },
                            false,
                            Some(*epoch),
                        )
                    } else {
                        let max_age = if require_fresh_for_reveal {
                            REVEAL_REVERIFY_WINDOW
                        } else {
                            SESSION_REVERIFY_WINDOW
                        };
                        (
                            AuthorizedSession {
                                profile_id: user_id.clone(),
                                auth_mode: "verified_account",
                                session_epoch: *epoch,
                            },
                            verified_at.elapsed() > max_age,
                            None,
                        )
                    }
                }
                TravelAuthSession::AuthPending => {
                    return Err("账号会话正在切换校验中，请稍候重试".to_string());
                }
                TravelAuthSession::AuthBlocked { reason } => return Err(reason.clone()),
                _ => return Err("请求与当前已绑定的旅行会话不一致，请刷新登录状态".to_string()),
            }
        };

        if let Some(exp_epoch) = expired_epoch {
            let reason = "账号访问令牌已过期，请重新登录".to_string();
            self.invalidate_session_if_epoch_matches(exp_epoch, reason.clone())
                .await;
            return Err(reason);
        }

        if expected_profile_id.map(str::trim).is_some_and(|expected| expected != authorized.profile_id) {
            return Err("请求访问的分区与当前旅行会话不一致".to_string());
        }
        if needs_reverify {
            let token = token.ok_or_else(|| "缺少账号访问令牌".to_string())?;
            let verified_profile = match self.verify_access_token_remotely(token).await {
                Ok(profile) => profile,
                Err(RemoteVerifyError::InvalidCredentials(reason)) => {
                    // 仅当世代未变更时立即撤销缓存会话，阻断后续普通读写沿用已失效凭据
                    self.invalidate_session_if_epoch_matches(
                        authorized.session_epoch,
                        reason.clone(),
                    )
                    .await;
                    return Err(reason);
                }
                Err(RemoteVerifyError::Transient(reason)) => {
                    // 临时网络或 5xx 故障不误撤缓存会话，仅拒绝本次需要强复验的请求
                    return Err(reason);
                }
            };
            let mut guard = self.inner.write().await;
            self.assert_epoch_current(authorized.session_epoch)?;
            match &mut *guard {
                TravelAuthSession::VerifiedAccount {
                    user_id, verified_at, verified_at_iso, token_exp_unix, ..
                } if *user_id == verified_profile
                    && token_exp_unix.is_none_or(|exp| Utc::now().timestamp() < exp) =>
                {
                    *verified_at = Instant::now();
                    *verified_at_iso = now_iso();
                }
                _ => {
                    let reason = "账号会话已变更或过期，请重新登录".to_string();
                    self.epoch.fetch_add(1, Ordering::SeqCst);
                    *guard = TravelAuthSession::AuthBlocked {
                        reason: reason.clone(),
                    };
                    return Err(reason);
                }
            }
        }
        self.assert_epoch_current(authorized.session_epoch)?;
        Ok(authorized)
    }
}

fn sha256_bytes(input: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(input);
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

fn clean_opt(input: Option<String>) -> Option<String> {
    input
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn mask_document_number(raw: &str) -> String {
    let chars: Vec<char> = raw.trim().chars().collect();
    let len = chars.len();
    if len == 0 {
        return "—".to_string();
    }
    if len <= 5 {
        return "*".repeat(len);
    }
    if len <= 6 {
        let head: String = chars[..2].iter().collect();
        let tail = chars[len - 1];
        let stars = "*".repeat(len - 3);
        return format!("{}{}{}", head, stars, tail);
    }
    let head: String = chars[..3].iter().collect();
    let tail: String = chars[len - 2..].iter().collect();
    let stars = "*".repeat((len - 5).clamp(3, 6));
    format!("{}{}{}", head, stars, tail)
}

fn validate_document_dates(start: &str, end: &str) -> Result<(), String> {
    fn parse_date(value: &str) -> Option<NaiveDate> {
        let date = NaiveDate::parse_from_str(value, "%Y-%m-%d").ok()?;
        (value.len() == 10 && !value.starts_with("0000") && date.format("%Y-%m-%d").to_string() == value)
            .then_some(date)
    }
    let start = parse_date(start).ok_or_else(|| "开始日期无效，请填写有效日期".to_string())?;
    let end = parse_date(end).ok_or_else(|| "到期日期无效，请填写有效日期".to_string())?;
    if end < start {
        return Err("到期日期不能早于开始日期".to_string());
    }
    Ok(())
}

fn validate_status(status: &str) -> Result<String, String> {
    match status.trim() {
        "visited" => Ok("visited".to_string()),
        "wishlist" => Ok("wishlist".to_string()),
        other => Err(format!("不支持的打卡状态: {}", other)),
    }
}

fn validate_doc_type(doc_type: &str) -> Result<String, String> {
    match doc_type.trim() {
        "ordinary_passport" | "hk_macao_pass" | "taiwan_pass" | "other" => {
            Ok(doc_type.trim().to_string())
        }
        other => Err(format!("不支持的证件类型: {}", other)),
    }
}

fn validate_visa_category(category: &str) -> Result<String, String> {
    match category.trim() {
        "tourist" | "business" | "student" | "family" | "transit" | "evisa" | "endorsement"
        | "other" => Ok(category.trim().to_string()),
        other => Err(format!("不支持的签证类型: {}", other)),
    }
}

fn validate_entry_type(entry_type: &str) -> Result<String, String> {
    match entry_type.trim() {
        "single" | "double" | "multiple" => Ok(entry_type.trim().to_string()),
        other => Err(format!("不支持的入境次数类型: {}", other)),
    }
}

fn validate_visa_status(status: &str) -> Result<String, String> {
    match status.trim() {
        "active" | "pending" | "expired" | "cancelled" => Ok(status.trim().to_string()),
        other => Err(format!("不支持的签证状态: {}", other)),
    }
}

fn database_path(app: &AppHandle) -> Result<PathBuf, String> {
    let override_dir = isolated_data_dir()
        .or_else(|| nonempty_env_path("PERSONAL_HUB_DATA_DIR"))
        .or_else(|| nonempty_env_path("PH_LOCALAPPDATA").map(|base| base.join("com.personalhub.desktop")));
    let dir = crate::cloud_server::data_dir().or(override_dir).map_or_else(|| app_data_dir(app), Ok)?;
    crate::db_support::prepare_database_directory(&dir, "旅行")?;
    Ok(dir.join("travel-footprint.sqlite3"))
}

fn table_exists(conn: &Connection, name: &str) -> Result<bool, String> {
    let found: Option<String> = conn
        .query_row(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?1",
            params![name],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(found.is_some())
}

fn ensure_column_exists(
    conn: &Connection,
    table: &str,
    column: &str,
    alter_sql: &str,
) -> Result<(), String> {
    let pragma_sql = format!("PRAGMA table_info({})", table);
    let mut stmt = conn.prepare(&pragma_sql).map_err(|e| e.to_string())?;
    let cols = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    if !cols.iter().any(|c| c == column) {
        conn.execute(alter_sql, []).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Debug, Clone, Default)]
struct LegacyScrubStatus {
    pending: bool,
    last_error: Option<String>,
    verified_version: Option<String>,
}

fn read_system_meta(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT value FROM travel_meta_v2 WHERE profile_id = ?1 AND key = ?2",
        params![SYSTEM_PROFILE_ID, key],
        |r| r.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

fn write_system_meta(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO travel_meta_v2 (profile_id, key, value)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(profile_id, key) DO UPDATE SET value = excluded.value",
        params![SYSTEM_PROFILE_ID, key, value],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn delete_system_meta(conn: &Connection, key: &str) -> Result<(), String> {
    conn.execute(
        "DELETE FROM travel_meta_v2 WHERE profile_id = ?1 AND key = ?2",
        params![SYSTEM_PROFILE_ID, key],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn open_connection_with_mode(
    path: &Path,
    fail_on_scrub_error: bool,
) -> Result<(Connection, LegacyScrubStatus), String> {
    // 区分全新创建的数据库与已有历史数据库：已有库若缺少当前版本号的清理完成标记，须补跑一次强清理
    let is_brand_new_db = !path.exists()
        || std::fs::metadata(path)
            .map(|m| m.len() == 0)
            .unwrap_or(false);

    let mut conn = crate::db_support::open_database_connection(path, "旅行足迹", false)?;
    conn.execute_batch(
        "
        PRAGMA secure_delete = ON;

        CREATE TABLE IF NOT EXISTS travel_meta_v2 (
            profile_id TEXT NOT NULL,
            key TEXT NOT NULL,
            value TEXT NOT NULL,
            PRIMARY KEY (profile_id, key)
        );

        CREATE TABLE IF NOT EXISTS travel_china_checkins_v2 (
            profile_id TEXT NOT NULL,
            adcode TEXT NOT NULL,
            city_name TEXT NOT NULL,
            province_code TEXT NOT NULL,
            province_name TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'visited',
            visit_count INTEGER NOT NULL DEFAULT 1,
            first_visited_on TEXT,
            last_visited_on TEXT,
            notes TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (profile_id, adcode)
        );

        CREATE TABLE IF NOT EXISTS travel_world_checkins_v2 (
            profile_id TEXT NOT NULL,
            iso_code TEXT NOT NULL,
            name_zh TEXT NOT NULL,
            name_en TEXT NOT NULL,
            continent TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'visited',
            visit_count INTEGER NOT NULL DEFAULT 1,
            visited_cities TEXT,
            first_visited_on TEXT,
            last_visited_on TEXT,
            notes TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (profile_id, iso_code)
        );

        CREATE TABLE IF NOT EXISTS travel_passports_v2 (
            id TEXT PRIMARY KEY,
            profile_id TEXT NOT NULL,
            document_type TEXT NOT NULL,
            issuing_country TEXT NOT NULL,
            issuing_country_code TEXT NOT NULL,
            document_number_enc TEXT NOT NULL,
            document_number_masked TEXT NOT NULL,
            document_number_tail TEXT NOT NULL,
            needs_recovery INTEGER NOT NULL DEFAULT 0,
            holder_name_zh TEXT NOT NULL,
            holder_name_en TEXT,
            issue_date TEXT NOT NULL,
            expiry_date TEXT NOT NULL,
            issue_place TEXT,
            is_primary INTEGER NOT NULL DEFAULT 0,
            notes TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_travel_passports_v2_profile ON travel_passports_v2(profile_id);

        CREATE TABLE IF NOT EXISTS travel_visas_v2 (
            id TEXT PRIMARY KEY,
            profile_id TEXT NOT NULL,
            passport_id TEXT,
            country_name TEXT NOT NULL,
            country_iso_code TEXT NOT NULL,
            visa_category TEXT NOT NULL,
            entry_type TEXT NOT NULL,
            visa_number_enc TEXT,
            visa_number_masked TEXT,
            needs_recovery INTEGER NOT NULL DEFAULT 0,
            issue_date TEXT NOT NULL,
            expiry_date TEXT NOT NULL,
            max_stay_days INTEGER,
            status TEXT NOT NULL DEFAULT 'active',
            notes TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_travel_visas_v2_profile ON travel_visas_v2(profile_id);
        ",
    )
    .map_err(|e| format!("初始化旅行足迹 v2 加密表失败: {}", e))?;

    // 向后兼容已有 v2 数据库：补齐单条坏密文隔离标记列
    ensure_column_exists(
        &conn,
        "travel_passports_v2",
        "needs_recovery",
        "ALTER TABLE travel_passports_v2 ADD COLUMN needs_recovery INTEGER NOT NULL DEFAULT 0",
    )?;
    ensure_column_exists(
        &conn,
        "travel_visas_v2",
        "needs_recovery",
        "ALTER TABLE travel_visas_v2 ADD COLUMN needs_recovery INTEGER NOT NULL DEFAULT 0",
    )?;

    if is_brand_new_db {
        write_system_meta(&conn, META_LEGACY_SCRUB_PENDING, "0")?;
        write_system_meta(&conn, META_SCRUB_VERIFIED_VERSION, CURRENT_SCRUB_VERIFIED_VERSION)?;
        return Ok((
            conn,
            LegacyScrubStatus {
                pending: false,
                last_error: None,
                verified_version: Some(CURRENT_SCRUB_VERIFIED_VERSION.to_string()),
            },
        ));
    }

    migrate_legacy_v1_tables_if_present(&mut conn)?;

    // 补查历史已迁移旧库：哪怕旧表已被早期版本删掉，只要缺少当前版本号的有效清理完成标记，即补跑一次强清理
    let current_verified = read_system_meta(&conn, META_SCRUB_VERIFIED_VERSION)?;
    if current_verified.as_deref() != Some(CURRENT_SCRUB_VERIFIED_VERSION) {
        write_system_meta(&conn, META_LEGACY_SCRUB_PENDING, "1")?;
    }

    match enforce_legacy_plaintext_scrub(&conn, path) {
        Ok(()) => Ok((
            conn,
            LegacyScrubStatus {
                pending: false,
                last_error: None,
                verified_version: Some(CURRENT_SCRUB_VERIFIED_VERSION.to_string()),
            },
        )),
        Err(err) => {
            if fail_on_scrub_error {
                Err(err)
            } else {
                let verified_version =
                    read_system_meta(&conn, META_SCRUB_VERIFIED_VERSION).unwrap_or(None);
                Ok((
                    conn,
                    LegacyScrubStatus {
                        pending: true,
                        last_error: Some(err),
                        verified_version,
                    },
                ))
            }
        }
    }
}

fn open_connection(path: &Path) -> Result<Connection, String> {
    let (conn, _) = open_connection_with_mode(path, true)?;
    Ok(conn)
}

/// 若存在旧版 v1 未分区明文表，则事务内迁移到 `local` 分区、就地 DPAPI 加密抹除明文并 VACUUM 擦除残片
fn migrate_legacy_v1_tables_if_present(conn: &mut Connection) -> Result<(), String> {
    let has_legacy_china = table_exists(conn, "travel_china_checkins")?;
    let has_legacy_world = table_exists(conn, "travel_world_checkins")?;
    let has_legacy_passports = table_exists(conn, "travel_passports")?;
    let has_legacy_visas = table_exists(conn, "travel_visas")?;
    let has_legacy_meta = table_exists(conn, "travel_meta")?;

    if !has_legacy_china
        && !has_legacy_world
        && !has_legacy_passports
        && !has_legacy_visas
        && !has_legacy_meta
    {
        return Ok(());
    }

    let tx = conn.transaction().map_err(|e| e.to_string())?;

    if has_legacy_china {
        tx.execute(
            "INSERT INTO travel_china_checkins_v2
             (profile_id, adcode, city_name, province_code, province_name, status, visit_count,
              first_visited_on, last_visited_on, notes, created_at, updated_at)
             SELECT ?1, adcode, city_name, province_code, province_name, status, visit_count,
                    first_visited_on, last_visited_on, notes, created_at, updated_at
             FROM travel_china_checkins",
            params![DEFAULT_PROFILE_ID],
        )
        .map_err(|e| e.to_string())?;
    }

    if has_legacy_world {
        tx.execute(
            "INSERT INTO travel_world_checkins_v2
             (profile_id, iso_code, name_zh, name_en, continent, status, visit_count,
              visited_cities, first_visited_on, last_visited_on, notes, created_at, updated_at)
             SELECT ?1, iso_code, name_zh, name_en, continent, status, visit_count,
                    visited_cities, first_visited_on, last_visited_on, notes, created_at, updated_at
             FROM travel_world_checkins",
            params![DEFAULT_PROFILE_ID],
        )
        .map_err(|e| e.to_string())?;
    }

    if has_legacy_passports {
        type LegacyPassportRow = (
    String,
    String,
    String,
    String,
    String,
    String,
    Option<String>,
    String,
    String,
    Option<String>,
    i64,
    Option<String>,
    String,
    String,
);
        let legacy_rows: Vec<LegacyPassportRow> = {
            let mut stmt = tx
                .prepare(
                    "SELECT id, document_type, issuing_country, issuing_country_code, document_number,
                            holder_name_zh, holder_name_en, issue_date, expiry_date, issue_place,
                            is_primary, notes, created_at, updated_at
                     FROM travel_passports",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                        r.get(9)?,
                        r.get(10)?,
                        r.get(11)?,
                        r.get(12)?,
                        r.get(13)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };

        for row in legacy_rows {
            let plain = row.4.trim().to_uppercase();
            let enc = dpapi::encrypt_secret(&plain, "passport", DEFAULT_PROFILE_ID, &row.0)?;
            let masked = mask_document_number(&plain);
            tx.execute(
                "INSERT INTO travel_passports_v2
                 (id, profile_id, document_type, issuing_country, issuing_country_code,
                  document_number_enc, document_number_masked, document_number_tail,
                  holder_name_zh, holder_name_en, issue_date, expiry_date, issue_place,
                  is_primary, notes, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
                params![
                    row.0,
                    DEFAULT_PROFILE_ID,
                    row.1,
                    row.2,
                    row.3,
                    enc,
                    masked,
                    "",
                    row.5,
                    row.6,
                    row.7,
                    row.8,
                    row.9,
                    row.10,
                    row.11,
                    row.12,
                    row.13
                ],
            )
            .map_err(|e| format!("旧版证件记录迁移失败，已保留旧数据: {e}"))?;
        }
    }

    if has_legacy_visas {
        type LegacyVisaRow = (
    String,
    Option<String>,
    String,
    String,
    String,
    String,
    Option<String>,
    String,
    String,
    Option<i64>,
    String,
    Option<String>,
    String,
    String,
);
        let legacy_visas: Vec<LegacyVisaRow> = {
            let mut stmt = tx
                .prepare(
                    "SELECT id, passport_id, country_name, country_iso_code, visa_category, entry_type,
                            visa_number, issue_date, expiry_date, max_stay_days, status, notes, created_at, updated_at
                     FROM travel_visas",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                        r.get(9)?,
                        r.get(10)?,
                        r.get(11)?,
                        r.get(12)?,
                        r.get(13)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };

        for row in legacy_visas {
            let (enc_opt, masked_opt) = match clean_opt(row.6) {
                Some(v) => {
                    let upper = v.to_uppercase();
                    (
                        Some(dpapi::encrypt_secret(
                            &upper,
                            "visa",
                            DEFAULT_PROFILE_ID,
                            &row.0,
                        )?),
                        Some(mask_document_number(&upper)),
                    )
                }
                None => (None, None),
            };
            tx.execute(
                "INSERT INTO travel_visas_v2
                 (id, profile_id, passport_id, country_name, country_iso_code, visa_category, entry_type,
                  visa_number_enc, visa_number_masked, issue_date, expiry_date, max_stay_days, status, notes, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
                params![
                    row.0,
                    DEFAULT_PROFILE_ID,
                    row.1,
                    row.2,
                    row.3,
                    row.4,
                    row.5,
                    enc_opt,
                    masked_opt,
                    row.7,
                    row.8,
                    row.9,
                    row.10,
                    row.11,
                    row.12,
                    row.13
                ],
            )
            .map_err(|e| format!("旧版证件记录迁移失败，已保留旧数据: {e}"))?;
        }
    }

    // 删除旧版明文表，并在同一事务中持久化待物理擦除标记（即使后续 VACUUM 中断也可在下一次打开时自愈重做）
    tx.execute_batch(
        "
        DROP TABLE IF EXISTS travel_china_checkins;
        DROP TABLE IF EXISTS travel_world_checkins;
        DROP TABLE IF EXISTS travel_passports;
        DROP TABLE IF EXISTS travel_visas;
        DROP TABLE IF EXISTS travel_meta;
        ",
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO travel_meta_v2 (profile_id, key, value)
         VALUES (?1, ?2, '1')
         ON CONFLICT(profile_id, key) DO UPDATE SET value = '1'",
        params![SYSTEM_PROFILE_ID, META_LEGACY_SCRUB_PENDING],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;

    Ok(())
}

fn refresh_masked_document_numbers(conn: &Connection) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

    // 1. 护照遮罩重算：单条坏密文单独标记 needs_recovery=1、清掉旧遮罩与尾号但保留原密文，绝不回滚阻塞其他账号与正常证件
    let passports = {
        let mut stmt = tx
            .prepare("SELECT id, profile_id, document_number_enc FROM travel_passports_v2")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    for (id, profile, ciphertext) in passports {
        match dpapi::decrypt_secret(&ciphertext, "passport", &profile, &id) {
            Ok(plain) => {
                tx.execute(
                    "UPDATE travel_passports_v2
                     SET document_number_masked = ?1, document_number_tail = '', needs_recovery = 0
                     WHERE id = ?2 AND profile_id = ?3",
                    params![mask_document_number(&plain), id, profile],
                )
                .map_err(|e| e.to_string())?;
            }
            Err(_) => {
                tx.execute(
                    "UPDATE travel_passports_v2
                     SET document_number_masked = ?1, document_number_tail = '', needs_recovery = 1
                     WHERE id = ?2 AND profile_id = ?3",
                    params![MASK_NEEDS_RECOVERY, id, profile],
                )
                .map_err(|e| e.to_string())?;
            }
        }
    }

    // 2. 签证遮罩重算：同上，单条坏密文保留原密文、清掉旧遮罩并标记 needs_recovery=1
    let visas = {
        let mut stmt = tx
            .prepare("SELECT id, profile_id, visa_number_enc FROM travel_visas_v2 WHERE visa_number_enc IS NOT NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    for (id, profile, ciphertext) in visas {
        match dpapi::decrypt_secret(&ciphertext, "visa", &profile, &id) {
            Ok(plain) => {
                tx.execute(
                    "UPDATE travel_visas_v2
                     SET visa_number_masked = ?1, needs_recovery = 0
                     WHERE id = ?2 AND profile_id = ?3",
                    params![mask_document_number(&plain), id, profile],
                )
                .map_err(|e| e.to_string())?;
            }
            Err(_) => {
                tx.execute(
                    "UPDATE travel_visas_v2
                     SET visa_number_masked = NULL, needs_recovery = 1
                     WHERE id = ?1 AND profile_id = ?2",
                    params![id, profile],
                )
                .map_err(|e| e.to_string())?;
            }
        }
    }

    tx.execute(
        "UPDATE travel_visas_v2
         SET visa_number_masked = NULL, needs_recovery = 0
         WHERE visa_number_enc IS NULL AND (visa_number_masked IS NOT NULL OR needs_recovery != 0)",
        [],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

/// 严格校验旧明文物理擦除（绝不静默吞错）：
/// 1. 执行 `VACUUM` 物理重写数据页；
/// 2. 显式检查 `PRAGMA wal_checkpoint(TRUNCATE)` 返回的 `(busy, log, checkpointed)`（按 SQLite 文档，`-1` 表示非 WAL / 检查点不可用，亦须拒绝）；
/// 3. 核实磁盘 `-wal` 文件字节长度已归零；
///
/// 全部实证完成后才清除 `legacy_plaintext_scrub_pending` 并写入带版本号的当前清理版本标记。
fn enforce_legacy_plaintext_scrub(conn: &Connection, db_path: &Path) -> Result<(), String> {
    let pending = read_system_meta(conn, META_LEGACY_SCRUB_PENDING)?;
    let verified_ver = read_system_meta(conn, META_SCRUB_VERIFIED_VERSION)?;
    if pending.as_deref() != Some("1")
        && verified_ver.as_deref() == Some(CURRENT_SCRUB_VERIFIED_VERSION)
    {
        return Ok(());
    }

    let scrub_res: Result<(), String> = (|| {
        if verified_ver.as_deref() != Some(CURRENT_SCRUB_VERIFIED_VERSION) {
            refresh_masked_document_numbers(conn)?;
        }
        conn.execute_batch("PRAGMA secure_delete = ON; VACUUM;")
            .map_err(|e| format!("旧版明文迁移后执行 VACUUM 重写数据库页失败: {}", e))?;

        let (busy, log_frames, checkpointed): (i64, i64, i64) = conn
            .query_row("PRAGMA wal_checkpoint(TRUNCATE);", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .map_err(|e| format!("旧版明文迁移后执行 WAL 截断检查点失败: {}", e))?;

        if busy != 0 || log_frames < 0 || checkpointed < 0 || checkpointed < log_frames {
            return Err(format!(
                "旧版明文 WAL 截断检查点未实证完成（busy={}, log={}, checkpointed={}），可能存在并发连接占用或 WAL 状态异常",
                busy, log_frames, checkpointed
            ));
        }

        let wal_path = PathBuf::from(format!("{}-wal", db_path.display()));
        if wal_path.exists() {
            let wal_len = std::fs::metadata(&wal_path)
                .map_err(|e| format!("无法核验 WAL 文件截断长度: {}", e))?
                .len();
            if wal_len > 0 {
                return Err(format!(
                    "旧版明文 WAL 截断后仍残留 {} 字节，已阻止继续录入证件",
                    wal_len
                ));
            }
        }

        Ok(())
    })();

    match scrub_res {
        Ok(()) => {
            write_system_meta(conn, META_LEGACY_SCRUB_PENDING, "0")?;
            write_system_meta(conn, META_SCRUB_VERIFIED_VERSION, CURRENT_SCRUB_VERIFIED_VERSION)?;
            delete_system_meta(conn, META_LEGACY_SCRUB_ERROR)?;
            write_system_meta(conn, META_LEGACY_SCRUBBED_AT, &now_iso())?;
            let _ = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE);", [], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?))
            });
            Ok(())
        }
        Err(err) => {
            let _ = write_system_meta(conn, META_LEGACY_SCRUB_ERROR, &err);
            Err(err)
        }
    }
}

// ============================================================================
// 历史升级备份三态只读检测（已确认旧版 / 无法判断 / 未发现）与删除前身份复核
// ============================================================================

#[derive(Debug, Clone)]
struct BackupScanReport {
    status: &'static str, // "confirmed_legacy" | "indeterminate" | "none_found"
    message: Option<String>,
    items: Vec<TravelLegacyBackupItemDto>,
}

#[derive(Debug, Clone)]
enum BackupFileInspection {
    ConfirmedLegacy { sha256: String },
    ConfirmedV2Only,
    Indeterminate { sha256: Option<String>, reason: String },
}

fn resolve_backups_dir() -> Option<PathBuf> {
    if let Some(dir) = crate::cloud_server::data_dir() { return Some(dir.join("backups")); }
    let isolated_data = std::env::var_os("PH_ISOLATED_DATA_DIR")
        .filter(|p| !p.is_empty())
        .or_else(|| std::env::var_os("PERSONAL_HUB_DATA_DIR").filter(|p| !p.is_empty()));

    if isolated_data.is_some() {
        // 隔离验收模式下仅接受显式指定的隔离备份目录，绝不误扫用户真实备份目录
        return std::env::var_os("PH_TRAVEL_BACKUPS_DIR")
            .filter(|p| !p.is_empty())
            .map(PathBuf::from);
    }

    std::env::var_os("LOCALAPPDATA")
        .filter(|p| !p.is_empty())
        .map(|base| PathBuf::from(base).join("Personal Hub").join("backups"))
}

fn is_valid_travel_backup_filename(name: &str) -> bool {
    !name.is_empty()
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && name.starts_with("travel-footprint.sqlite3.")
        && name.ends_with(".bak")
}

fn compute_file_sha256_hex(path: &Path) -> Result<String, String> {
    let file = std::fs::File::open(path).map_err(|e| format!("无法打开文件计算摘要: {}", e))?;
    compute_sha256_hex(file)
}

fn compute_sha256_hex(mut file: impl Read) -> Result<String, String> {
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 8192];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("读取文件计算摘要失败: {}", e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{:02X}", b);
    }
    Ok(hex)
}

fn build_sqlite_immutable_ro_uri(path: &Path) -> Result<String, String> {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    };
    let mut uri = url::Url::from_file_path(&abs)
        .map_err(|_| "无法构造备份文件的只读 URI".to_string())?;
    uri.set_query(Some("mode=ro&immutable=1"));
    Ok(uri.to_string())
}

/// 仅以不可变纯只读模式核验备份文件表结构（绝不读取任何证件记录，也不会为 WAL 备份生成 -wal/-shm 副文件）
fn inspect_backup_file(path: &Path) -> BackupFileInspection {
    let sha256_res = compute_file_sha256_hex(path);
    let sha256_opt = sha256_res.as_ref().ok().cloned();
    let Ok(sha256) = sha256_res else {
        return BackupFileInspection::Indeterminate {
            sha256: None,
            reason: sha256_res.unwrap_err(),
        };
    };

    let uri = match build_sqlite_immutable_ro_uri(path) {
        Ok(u) => u,
        Err(reason) => {
            return BackupFileInspection::Indeterminate {
                sha256: sha256_opt,
                reason,
            };
        }
    };

    let conn = match Connection::open_with_flags(
        &uri,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) {
        Ok(c) => c,
        Err(e) => {
            return BackupFileInspection::Indeterminate {
                sha256: sha256_opt,
                reason: format!("无法以不可变只读模式打开 SQLite 备份文件: {}", e),
            };
        }
    };

    let table_names: Result<Vec<String>, String> = (|| {
        let mut stmt = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
            .map_err(|e| format!("读取 sqlite_master 失败（文件可能损坏或被占用）: {}", e))?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| format!("查询表结构失败: {}", e))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("解析表结构失败: {}", e))
    })();

    let names = match table_names {
        Ok(v) => v,
        Err(reason) => {
            return BackupFileInspection::Indeterminate {
                sha256: Some(sha256),
                reason,
            };
        }
    };

    let has_legacy_table = names
        .iter()
        .any(|n| n == "travel_passports" || n == "travel_visas");
    if has_legacy_table {
        return BackupFileInspection::ConfirmedLegacy { sha256 };
    }

    let has_v2_table = names
        .iter()
        .any(|n| n == "travel_passports_v2" || n == "travel_visas_v2" || n == "travel_meta_v2");
    if has_v2_table {
        let verified = read_system_meta(&conn, META_SCRUB_VERIFIED_VERSION);
        let pending = read_system_meta(&conn, META_LEGACY_SCRUB_PENDING);
        if matches!(verified, Ok(Some(ref value)) if value == CURRENT_SCRUB_VERIFIED_VERSION)
            && pending.is_ok_and(|value| value.as_deref().is_none_or(|marker| marker == "0"))
        {
            return BackupFileInspection::ConfirmedV2Only;
        }
        return BackupFileInspection::Indeterminate {
            sha256: Some(sha256),
            reason: "新版表结构缺少有效的旧明文清理证明，请先在隔离副本中核验".to_string(),
        };
    }

    BackupFileInspection::Indeterminate {
        sha256: Some(sha256),
        reason: "文件中既未发现旧版证件表也未发现新版旅行表，无法判断其来源与敏感度".to_string(),
    }
}

fn scan_legacy_backups_in_dir(dir: &Path) -> BackupScanReport {
    if !dir.exists() {
        return BackupScanReport {
            status: "none_found",
            message: None,
            items: Vec::new(),
        };
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(e) => {
            return BackupScanReport {
                status: "indeterminate",
                message: Some(format!("无法读取本机备份目录，无法判断是否残留旧版明文备份: {}", e)),
                items: Vec::new(),
            };
        }
    };

    let mut items = Vec::new();
    for entry_res in entries {
        let Ok(entry) = entry_res else {
            items.push(TravelLegacyBackupItemDto {
                file_name: "<无法读取目录项>".to_string(),
                size_bytes: 0,
                modified_at: None,
                classification: "indeterminate".to_string(),
                sha256: None,
                diagnostic_reason: Some("枚举备份目录条目时出现 I/O 错误".to_string()),
            });
            continue;
        };
        let file_name = entry.file_name().to_string_lossy().to_string();
        if !is_valid_travel_backup_filename(&file_name) {
            continue;
        }
        let path = entry.path();
        let meta = match std::fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(e) => {
                items.push(TravelLegacyBackupItemDto {
                    file_name,
                    size_bytes: 0,
                    modified_at: None,
                    classification: "indeterminate".to_string(),
                    sha256: None,
                    diagnostic_reason: Some(format!("读取备份文件元信息失败: {}", e)),
                });
                continue;
            }
        };
        let modified_at = meta.modified().ok().map(|st: SystemTime| {
            let dt: DateTime<Utc> = st.into();
            dt.to_rfc3339()
        });
        if !meta.file_type().is_file() {
            items.push(TravelLegacyBackupItemDto {
                file_name,
                size_bytes: meta.len(),
                modified_at,
                classification: "indeterminate".to_string(),
                sha256: None,
                diagnostic_reason: Some("该条目不是普通文件（可能是符号链接或目录），已禁止自动处置".to_string()),
            });
            continue;
        }

        match inspect_backup_file(&path) {
            BackupFileInspection::ConfirmedLegacy { sha256 } => {
                items.push(TravelLegacyBackupItemDto {
                    file_name,
                    size_bytes: meta.len(),
                    modified_at,
                    classification: "confirmed_legacy".to_string(),
                    sha256: Some(sha256),
                    diagnostic_reason: None,
                });
            }
            BackupFileInspection::Indeterminate { sha256, reason } => {
                items.push(TravelLegacyBackupItemDto {
                    file_name,
                    size_bytes: meta.len(),
                    modified_at,
                    classification: "indeterminate".to_string(),
                    sha256,
                    diagnostic_reason: Some(reason),
                });
            }
            BackupFileInspection::ConfirmedV2Only => {}
        }
    }

    items.sort_by(|a, b| b.file_name.cmp(&a.file_name));

    let has_confirmed = items.iter().any(|i| i.classification == "confirmed_legacy");
    let has_indeterminate = items.iter().any(|i| i.classification == "indeterminate");
    let status = if has_confirmed {
        "confirmed_legacy"
    } else if has_indeterminate {
        "indeterminate"
    } else {
        "none_found"
    };

    BackupScanReport {
        status,
        message: None,
        items,
    }
}

/// 删除前由后端再次独立复核文件身份（文件名 + 非符号链接 + SHA-256 一致 + 确属 confirmed_legacy 旧版备份）
fn shred_legacy_backup_in_dir(
    dir: &Path,
    file_name: &str,
    expected_sha256: &str,
) -> Result<bool, String> {
    if !is_valid_travel_backup_filename(file_name) {
        return Err("备份文件名不合法，已拒绝操作".to_string());
    }
    let expected_upper = expected_sha256.trim().to_uppercase();
    if expected_upper.len() != 64 || !expected_upper.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("缺少有效的备份文件 SHA-256 身份摘要，已拒绝删除".to_string());
    }

    let path = dir.join(file_name);
    let meta = std::fs::symlink_metadata(&path)
        .map_err(|_| "未找到指定的历史备份文件".to_string())?;
    if !meta.file_type().is_file() {
        return Err("目标路径不是普通备份文件，已拒绝操作".to_string());
    }

    // 后端二次复核：必须确认为含旧版明文表的备份且摘要未发生变化，拒绝误删新版加密备份或无法判断的文件
    match inspect_backup_file(&path) {
        BackupFileInspection::ConfirmedLegacy { sha256 } => {
            if sha256 != expected_upper {
                return Err("目标备份文件内容已发生变化（SHA-256 不匹配），请刷新列表重新核对".to_string());
            }
        }
        BackupFileInspection::ConfirmedV2Only => {
            return Err("目标文件已确认为新版加密备份而非旧版明文备份，已拒绝删除".to_string());
        }
        BackupFileInspection::Indeterminate { reason, .. } => {
            return Err(format!("无法确认目标文件属于旧版明文备份（{}），已拒绝删除", reason));
        }
    }

    overwrite_and_delete_backup(&path, &expected_upper)
}

#[cfg(windows)]
fn overwrite_and_delete_backup(path: &Path, expected_sha256: &str) -> Result<bool, String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_DISPOSITION_INFO,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_GENERIC_WRITE, FileDispositionInfo,
        GetFileInformationByHandle, SetFileInformationByHandle,
    };

    // 禁止并发打开和替换，且不跟随末端重解析点。
    let mut file = std::fs::OpenOptions::new()
        .access_mode(FILE_GENERIC_READ.0 | FILE_GENERIC_WRITE.0 | DELETE.0)
        .share_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
        .map_err(|e| format!("无法独占打开备份: {e}"))?;
    let handle = HANDLE(file.as_raw_handle());
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // file 在整个核验、覆写和删除期间持有该句柄。
    unsafe { GetFileInformationByHandle(handle, &mut info) }
        .map_err(|e| format!("读取备份句柄信息失败: {e}"))?;
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 || info.nNumberOfLinks != 1 {
        return Err("备份是重解析点或存在其他硬链接，已拒绝删除".to_string());
    }
    if compute_sha256_hex(&mut file)? != expected_sha256 {
        return Err("备份内容在核验后已变化，请刷新后重试".to_string());
    }
    let mut remaining = (u64::from(info.nFileSizeHigh) << 32) | u64::from(info.nFileSizeLow);
    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let zero_chunk = [0u8; 8192];
    while remaining > 0 {
        let to_write = remaining.min(zero_chunk.len() as u64) as usize;
        file.write_all(&zero_chunk[..to_write])
            .map_err(|e| format!("覆写历史备份文件失败: {e}"))?;
        remaining -= to_write as u64;
    }
    file.sync_all().map_err(|e| format!("刷盘失败: {e}"))?;
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // 由 Windows 在关闭这个句柄时删除同一文件，不再按路径重新打开。
    unsafe {
        SetFileInformationByHandle(
            handle,
            FileDispositionInfo,
            (&disposition as *const FILE_DISPOSITION_INFO).cast(),
            std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
    }.map_err(|e| format!("删除已覆写备份失败: {e}"))?;
    Ok(true)
}

#[cfg(not(windows))]
fn overwrite_and_delete_backup(_path: &Path, _expected_sha256: &str) -> Result<bool, String> {
    Err("当前平台不支持绑定文件句柄的备份删除".to_string())
}

fn list_china_checkins(
    conn: &Connection,
    profile_id: &str,
) -> Result<Vec<ChinaCityCheckinDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT adcode, city_name, province_code, province_name, status, visit_count,
                    first_visited_on, last_visited_on, notes, created_at, updated_at
             FROM travel_china_checkins_v2
             WHERE profile_id = ?1
             ORDER BY updated_at DESC, adcode ASC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![profile_id], |r| {
            Ok(ChinaCityCheckinDto {
                adcode: r.get(0)?,
                city_name: r.get(1)?,
                province_code: r.get(2)?,
                province_name: r.get(3)?,
                status: r.get(4)?,
                visit_count: r.get(5)?,
                first_visited_on: r.get(6)?,
                last_visited_on: r.get(7)?,
                notes: r.get(8)?,
                created_at: r.get(9)?,
                updated_at: r.get(10)?,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

fn list_world_checkins(
    conn: &Connection,
    profile_id: &str,
) -> Result<Vec<WorldCountryCheckinDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT iso_code, name_zh, name_en, continent, status, visit_count,
                    visited_cities, first_visited_on, last_visited_on, notes, created_at, updated_at
             FROM travel_world_checkins_v2
             WHERE profile_id = ?1
             ORDER BY updated_at DESC, iso_code ASC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![profile_id], |r| {
            Ok(WorldCountryCheckinDto {
                iso_code: r.get(0)?,
                name_zh: r.get(1)?,
                name_en: r.get(2)?,
                continent: r.get(3)?,
                status: r.get(4)?,
                visit_count: r.get(5)?,
                visited_cities: r.get(6)?,
                first_visited_on: r.get(7)?,
                last_visited_on: r.get(8)?,
                notes: r.get(9)?,
                created_at: r.get(10)?,
                updated_at: r.get(11)?,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

fn list_passports(conn: &Connection, profile_id: &str) -> Result<Vec<PassportRecordDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, profile_id, document_type, issuing_country, issuing_country_code,
                    document_number_masked, needs_recovery, holder_name_zh, holder_name_en,
                    issue_date, expiry_date, issue_place, is_primary, notes, created_at, updated_at
             FROM travel_passports_v2
             WHERE profile_id = ?1
             ORDER BY is_primary DESC, expiry_date DESC, created_at DESC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![profile_id], |r| {
            Ok(PassportRecordDto {
                id: r.get(0)?,
                profile_id: r.get(1)?,
                document_type: r.get(2)?,
                issuing_country: r.get(3)?,
                issuing_country_code: r.get(4)?,
                document_number_masked: r.get(5)?,
                is_encrypted_at_rest: true,
                needs_recovery: r.get::<_, i64>(6)? != 0,
                holder_name_zh: r.get(7)?,
                holder_name_en: r.get(8)?,
                issue_date: r.get(9)?,
                expiry_date: r.get(10)?,
                issue_place: r.get(11)?,
                is_primary: r.get::<_, i64>(12)? != 0,
                notes: r.get(13)?,
                created_at: r.get(14)?,
                updated_at: r.get(15)?,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

fn list_visas(conn: &Connection, profile_id: &str) -> Result<Vec<VisaRecordDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, profile_id, passport_id, country_name, country_iso_code, visa_category, entry_type,
                    visa_number_enc, visa_number_masked, needs_recovery, issue_date, expiry_date, max_stay_days,
                    status, notes, created_at, updated_at
             FROM travel_visas_v2
             WHERE profile_id = ?1
             ORDER BY expiry_date ASC, created_at DESC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![profile_id], |r| {
            let enc: Option<String> = r.get(7)?;
            Ok(VisaRecordDto {
                id: r.get(0)?,
                profile_id: r.get(1)?,
                passport_id: r.get(2)?,
                country_name: r.get(3)?,
                country_iso_code: r.get(4)?,
                visa_category: r.get(5)?,
                entry_type: r.get(6)?,
                visa_number_masked: r.get(8)?,
                has_visa_number: enc.as_deref().map(|s| !s.is_empty()).unwrap_or(false),
                is_encrypted_at_rest: true,
                needs_recovery: r.get::<_, i64>(9)? != 0,
                issue_date: r.get(10)?,
                expiry_date: r.get(11)?,
                max_stay_days: r.get(12)?,
                status: r.get(13)?,
                notes: r.get(14)?,
                created_at: r.get(15)?,
                updated_at: r.get(16)?,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

fn upsert_china_checkin_in_conn(
    conn: &Connection,
    profile_id: &str,
    input: UpsertChinaCityCheckinInput,
) -> Result<ChinaCityCheckinDto, String> {
    let adcode = input.adcode.trim().to_string();
    let city_name = input.city_name.trim().to_string();
    let province_code = input.province_code.trim().to_string();
    let province_name = input.province_name.trim().to_string();
    if adcode.is_empty() || city_name.is_empty() {
        return Err("城市代码与城市名称不能为空。".to_string());
    }
    let status = validate_status(&input.status)?;
    let visit_count = input.visit_count.unwrap_or(1).max(1);
    let first_visited = clean_opt(input.first_visited_on);
    let last_visited = clean_opt(input.last_visited_on).or_else(|| first_visited.clone());
    let notes = clean_opt(input.notes);
    let now = now_iso();

    let existing_created: Option<String> = conn
        .query_row(
            "SELECT created_at FROM travel_china_checkins_v2 WHERE profile_id = ?1 AND adcode = ?2",
            params![profile_id, adcode],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let created_at = existing_created.unwrap_or_else(|| now.clone());

    conn.execute(
        "INSERT OR REPLACE INTO travel_china_checkins_v2
         (profile_id, adcode, city_name, province_code, province_name, status, visit_count,
          first_visited_on, last_visited_on, notes, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            profile_id,
            adcode,
            city_name,
            province_code,
            province_name,
            status,
            visit_count,
            first_visited,
            last_visited,
            notes,
            created_at,
            now
        ],
    )
    .map_err(|e| e.to_string())?;

    Ok(ChinaCityCheckinDto {
        adcode,
        city_name,
        province_code,
        province_name,
        status,
        visit_count,
        first_visited_on: first_visited,
        last_visited_on: last_visited,
        notes,
        created_at,
        updated_at: now,
    })
}

fn upsert_world_checkin_in_conn(
    conn: &Connection,
    profile_id: &str,
    input: UpsertWorldCountryCheckinInput,
) -> Result<WorldCountryCheckinDto, String> {
    let iso_code = input.iso_code.trim().to_uppercase();
    let name_zh = input.name_zh.trim().to_string();
    let name_en = input.name_en.trim().to_string();
    let continent = input.continent.trim().to_string();
    if iso_code.len() < 2 || name_zh.is_empty() {
        return Err("国家/地区 ISO 代码与名称不能为空。".to_string());
    }
    let status = validate_status(&input.status)?;
    let visit_count = input.visit_count.unwrap_or(1).max(1);
    let visited_cities = clean_opt(input.visited_cities);
    let first_visited = clean_opt(input.first_visited_on);
    let last_visited = clean_opt(input.last_visited_on).or_else(|| first_visited.clone());
    let notes = clean_opt(input.notes);
    let now = now_iso();

    let existing_created: Option<String> = conn
        .query_row(
            "SELECT created_at FROM travel_world_checkins_v2 WHERE profile_id = ?1 AND iso_code = ?2",
            params![profile_id, iso_code],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let created_at = existing_created.unwrap_or_else(|| now.clone());

    conn.execute(
        "INSERT OR REPLACE INTO travel_world_checkins_v2
         (profile_id, iso_code, name_zh, name_en, continent, status, visit_count,
          visited_cities, first_visited_on, last_visited_on, notes, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            profile_id,
            iso_code,
            name_zh,
            name_en,
            continent,
            status,
            visit_count,
            visited_cities,
            first_visited,
            last_visited,
            notes,
            created_at,
            now
        ],
    )
    .map_err(|e| e.to_string())?;

    Ok(WorldCountryCheckinDto {
        iso_code,
        name_zh,
        name_en,
        continent,
        status,
        visit_count,
        visited_cities,
        first_visited_on: first_visited,
        last_visited_on: last_visited,
        notes,
        created_at,
        updated_at: now,
    })
}

fn save_passport_in_conn(
    conn: &mut Connection,
    profile_id: &str,
    input: SavePassportInput,
) -> Result<PassportRecordDto, String> {
    if !dpapi::is_supported() {
        return Err("当前环境缺少系统级加密保护，拒绝明文保存护照记录。".to_string());
    }

    let document_type = validate_doc_type(&input.document_type)?;
    let issuing_country = input.issuing_country.trim().to_string();
    let issuing_country_code = input.issuing_country_code.trim().to_uppercase();
    let holder_name_zh = input.holder_name_zh.trim().to_string();
    let holder_name_en = clean_opt(input.holder_name_en);
    let issue_date = input.issue_date.trim().to_string();
    let expiry_date = input.expiry_date.trim().to_string();
    let issue_place = clean_opt(input.issue_place);
    let notes = clean_opt(input.notes);
    let is_primary = input.is_primary.unwrap_or(false);

    if issuing_country.is_empty() || holder_name_zh.is_empty() {
        return Err("签发国与持证人姓名不能为空。".to_string());
    }
    validate_document_dates(&issue_date, &expiry_date)?;

    let requested_id = clean_opt(input.id);
    let id = requested_id
        .clone()
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let now = now_iso();

    let tx = conn.transaction().map_err(|e| e.to_string())?;

    let existing: Option<(String, String, i64, String)> = tx
        .query_row(
            "SELECT document_number_enc, document_number_masked, needs_recovery, created_at
             FROM travel_passports_v2
             WHERE id = ?1 AND profile_id = ?2",
            params![id, profile_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    // 若指定了 ID 但不属于当前账号，严禁覆盖他人记录
    if requested_id.is_some() && existing.is_none() {
        let belongs_to_other: Option<String> = tx
            .query_row(
                "SELECT profile_id FROM travel_passports_v2 WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if belongs_to_other.is_some() {
            return Err("安全策略拦截：无权修改其他账号的护照记录。".to_string());
        }
    }

    let (enc, masked, needs_recovery, created_at) = match clean_opt(input.document_number) {
        Some(raw_num) => {
            let upper = raw_num.to_uppercase();
            let encrypted = dpapi::encrypt_secret(&upper, "passport", profile_id, &id)?;
            let m = mask_document_number(&upper);
            let created = existing
                .as_ref()
                .map(|e| e.3.clone())
                .unwrap_or_else(|| now.clone());
            (encrypted, m, false, created)
        }
        None => match existing {
            Some((prev_enc, prev_masked, prev_needs_recovery, prev_created)) => {
                (prev_enc, prev_masked, prev_needs_recovery != 0, prev_created)
            }
            None => return Err("新建护照时必须填写证件号码。".to_string()),
        },
    };

    if is_primary {
        tx.execute(
            "UPDATE travel_passports_v2 SET is_primary = 0 WHERE profile_id = ?1 AND id != ?2",
            params![profile_id, id],
        )
        .map_err(|e| e.to_string())?;
    }

    tx.execute(
        "INSERT OR REPLACE INTO travel_passports_v2
         (id, profile_id, document_type, issuing_country, issuing_country_code,
          document_number_enc, document_number_masked, document_number_tail, needs_recovery,
          holder_name_zh, holder_name_en, issue_date, expiry_date, issue_place,
          is_primary, notes, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
        params![
            id,
            profile_id,
            document_type,
            issuing_country,
            issuing_country_code,
            enc,
            masked,
            "",
            if needs_recovery { 1 } else { 0 },
            holder_name_zh,
            holder_name_en,
            issue_date,
            expiry_date,
            issue_place,
            if is_primary { 1 } else { 0 },
            notes,
            created_at,
            now
        ],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;

    Ok(PassportRecordDto {
        id,
        profile_id: profile_id.to_string(),
        document_type,
        issuing_country,
        issuing_country_code,
        document_number_masked: masked,
        is_encrypted_at_rest: true,
        needs_recovery,
        holder_name_zh,
        holder_name_en,
        issue_date,
        expiry_date,
        issue_place,
        is_primary,
        notes,
        created_at,
        updated_at: now,
    })
}

fn reveal_passport_number_in_conn(
    conn: &Connection,
    profile_id: &str,
    id: &str,
) -> Result<String, String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err("护照 ID 不能为空。".to_string());
    }
    let row: Option<(String, i64)> = conn
        .query_row(
            "SELECT document_number_enc, needs_recovery FROM travel_passports_v2 WHERE id = ?1 AND profile_id = ?2",
            params![trimmed, profile_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let (ciphertext, needs_recovery) =
        row.ok_or_else(|| "未找到属于当前账号的护照记录。".to_string())?;
    if needs_recovery != 0 {
        return Err("该护照密文已损坏或无法在当前系统解密，请点击编辑重新录入证件号码以恢复。".to_string());
    }
    dpapi::decrypt_secret(&ciphertext, "passport", profile_id, trimmed)
}

fn delete_passport_in_conn(
    conn: &mut Connection,
    profile_id: &str,
    id: &str,
) -> Result<bool, String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err("护照 ID 不能为空。".to_string());
    }
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE travel_visas_v2 SET passport_id = NULL WHERE profile_id = ?1 AND passport_id = ?2",
        params![profile_id, trimmed],
    )
    .map_err(|e| e.to_string())?;
    let affected = tx
        .execute(
            "DELETE FROM travel_passports_v2 WHERE id = ?1 AND profile_id = ?2",
            params![trimmed, profile_id],
        )
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(affected > 0)
}

fn save_visa_in_conn(
    conn: &Connection,
    profile_id: &str,
    input: SaveVisaInput,
) -> Result<VisaRecordDto, String> {
    if !dpapi::is_supported() {
        return Err("当前环境缺少系统级加密保护，拒绝明文保存签证记录。".to_string());
    }

    let country_name = input.country_name.trim().to_string();
    let country_iso_code = input.country_iso_code.trim().to_uppercase();
    let visa_category = validate_visa_category(&input.visa_category)?;
    let entry_type = validate_entry_type(&input.entry_type)?;
    let status = validate_visa_status(input.status.as_deref().unwrap_or("active"))?;
    let passport_id = clean_opt(input.passport_id);
    let issue_date = input.issue_date.trim().to_string();
    let expiry_date = input.expiry_date.trim().to_string();
    let max_stay_days = input.max_stay_days.filter(|d| *d > 0);
    let notes = clean_opt(input.notes);
    let clear_visa_number = input.clear_visa_number.unwrap_or(false);

    if country_name.is_empty() || country_iso_code.len() < 2 {
        return Err("签证国家/地区名称与 ISO 代码不能为空。".to_string());
    }
    validate_document_dates(&issue_date, &expiry_date)?;

    // 校验关联护照归属当前账号
    if let Some(ref pid) = passport_id {
        let owns_passport: Option<String> = conn
            .query_row(
                "SELECT id FROM travel_passports_v2 WHERE id = ?1 AND profile_id = ?2",
                params![pid, profile_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if owns_passport.is_none() {
            return Err("安全策略拦截：无法关联不属于当前账号的护照。".to_string());
        }
    }

    let requested_id = clean_opt(input.id);
    let id = requested_id
        .clone()
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let now = now_iso();

    let existing: Option<(Option<String>, Option<String>, i64, String)> = conn
        .query_row(
            "SELECT visa_number_enc, visa_number_masked, needs_recovery, created_at
             FROM travel_visas_v2
             WHERE id = ?1 AND profile_id = ?2",
            params![id, profile_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    if requested_id.is_some() && existing.is_none() {
        let belongs_to_other: Option<String> = conn
            .query_row(
                "SELECT profile_id FROM travel_visas_v2 WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if belongs_to_other.is_some() {
            return Err("安全策略拦截：无权修改其他账号的签证记录。".to_string());
        }
    }

    let created_at = existing
        .as_ref()
        .map(|e| e.3.clone())
        .unwrap_or_else(|| now.clone());

    let (enc_opt, masked_opt, needs_recovery) = if clear_visa_number {
        (None, None, false)
    } else if let Some(raw_num) = clean_opt(input.visa_number) {
        let upper = raw_num.to_uppercase();
        (
            Some(dpapi::encrypt_secret(&upper, "visa", profile_id, &id)?),
            Some(mask_document_number(&upper)),
            false,
        )
    } else if let Some((prev_enc, prev_masked, prev_needs_recovery, _)) = existing {
        (prev_enc, prev_masked, prev_needs_recovery != 0)
    } else {
        (None, None, false)
    };

    conn.execute(
        "INSERT OR REPLACE INTO travel_visas_v2
         (id, profile_id, passport_id, country_name, country_iso_code, visa_category, entry_type,
          visa_number_enc, visa_number_masked, needs_recovery, issue_date, expiry_date, max_stay_days,
          status, notes, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        params![
            id,
            profile_id,
            passport_id,
            country_name,
            country_iso_code,
            visa_category,
            entry_type,
            enc_opt,
            masked_opt,
            if needs_recovery { 1 } else { 0 },
            issue_date,
            expiry_date,
            max_stay_days,
            status,
            notes,
            created_at,
            now
        ],
    )
    .map_err(|e| e.to_string())?;

    Ok(VisaRecordDto {
        id,
        profile_id: profile_id.to_string(),
        passport_id,
        country_name,
        country_iso_code,
        visa_category,
        entry_type,
        visa_number_masked: masked_opt,
        has_visa_number: enc_opt.is_some(),
        is_encrypted_at_rest: true,
        needs_recovery,
        issue_date,
        expiry_date,
        max_stay_days,
        status,
        notes,
        created_at,
        updated_at: now,
    })
}

fn reveal_visa_number_in_conn(
    conn: &Connection,
    profile_id: &str,
    id: &str,
) -> Result<Option<String>, String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err("签证 ID 不能为空。".to_string());
    }
    let row: Option<(Option<String>, i64)> = conn
        .query_row(
            "SELECT visa_number_enc, needs_recovery FROM travel_visas_v2 WHERE id = ?1 AND profile_id = ?2",
            params![trimmed, profile_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let (enc_opt, needs_recovery) =
        row.ok_or_else(|| "未找到属于当前账号的签证记录。".to_string())?;
    if needs_recovery != 0 {
        return Err("该签证密文已损坏或无法在当前系统解密，请点击编辑重新录入或清空签证号以恢复。".to_string());
    }
    match enc_opt {
        Some(cipher) if !cipher.is_empty() => {
            Ok(Some(dpapi::decrypt_secret(&cipher, "visa", profile_id, trimmed)?))
        }
        _ => Ok(None),
    }
}

fn batch_import_china_in_conn(
    conn: &mut Connection,
    profile_id: &str,
    items: Vec<UpsertChinaCityCheckinInput>,
    also_light_china_world: bool,
) -> Result<usize, String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut inserted_count = 0usize;
    let mut imported_city_names = Vec::new();
    let total_items = items.len();

    for item in items {
        let adcode = item.adcode.trim().to_string();
        let city_name = item.city_name.trim().to_string();
        if adcode.is_empty() || city_name.is_empty() {
            return Err("城市代码与城市名称不能为空。".to_string());
        }
        // 仅新增缺失城市，保留用户已手填的次数、日期与备注
        let exists: Option<i64> = tx
            .query_row(
                "SELECT 1 FROM travel_china_checkins_v2 WHERE profile_id = ?1 AND adcode = ?2",
                params![profile_id, adcode],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if exists.is_some() {
            continue;
        }
        let saved = upsert_china_checkin_in_conn(&tx, profile_id, item)?;
        imported_city_names.push(saved.city_name);
        inserted_count += 1;
    }

    if also_light_china_world && total_items > 0 {
        let existing_china_status: Option<String> = tx
            .query_row(
                "SELECT status FROM travel_world_checkins_v2 WHERE profile_id = ?1 AND iso_code = 'CN'",
                params![profile_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        match existing_china_status {
            Some(status) => {
                // 已有中国记录时只更新点亮状态，完整保留用户的次数、日期、城市名单与备注
                if status != "visited" {
                    tx.execute(
                        "UPDATE travel_world_checkins_v2
                         SET status = 'visited', updated_at = ?1
                         WHERE profile_id = ?2 AND iso_code = 'CN'",
                        params![now_iso(), profile_id],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
            None => {
                let summary_cities = if imported_city_names.is_empty() {
                    None
                } else {
                    Some(imported_city_names.join("、"))
                };
                upsert_world_checkin_in_conn(
                    &tx,
                    profile_id,
                    UpsertWorldCountryCheckinInput {
                        iso_code: "CN".to_string(),
                        name_zh: "中国".to_string(),
                        name_en: "CN".to_string(),
                        continent: "亚洲".to_string(),
                        status: "visited".to_string(),
                        visit_count: Some(inserted_count.max(1) as i64),
                        visited_cities: summary_cities,
                        first_visited_on: None,
                        last_visited_on: None,
                        notes: Some("由用户确认导入的国内足迹".to_string()),
                    },
                )?;
            }
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(inserted_count)
}

// ============================================================================
// Tauri 命令导出（全量经后端 TravelSessionState 权威账号与世代校验）
// ============================================================================

fn build_workspace_snapshot(
    conn: &Connection,
    auth: &AuthorizedSession,
    scrub: &LegacyScrubStatus,
) -> Result<TravelWorkspaceSnapshotDto, String> {
    let backup_report = resolve_backups_dir()
        .map(|dir| scan_legacy_backups_in_dir(&dir))
        .unwrap_or(BackupScanReport {
            status: "none_found",
            message: None,
            items: Vec::new(),
        });
    let dpapi_ok = dpapi::is_supported();
    Ok(TravelWorkspaceSnapshotDto {
        profile_id: auth.profile_id.clone(),
        auth_mode: auth.auth_mode.to_string(),
        session_epoch: auth.session_epoch,
        china_checkins: list_china_checkins(conn, &auth.profile_id)?,
        world_checkins: list_world_checkins(conn, &auth.profile_id)?,
        passports: if scrub.pending { Vec::new() } else { list_passports(conn, &auth.profile_id)? },
        visas: if scrub.pending { Vec::new() } else { list_visas(conn, &auth.profile_id)? },
        encryption_provider: if dpapi_ok {
            "windows_dpapi".to_string()
        } else {
            "unavailable".to_string()
        },
        documents_writable: dpapi_ok && !scrub.pending,
        legacy_scrub_pending: scrub.pending,
        legacy_scrub_error: scrub.last_error.clone(),
        scrub_verified_version: scrub.verified_version.clone(),
        legacy_backup_scan_status: backup_report.status.to_string(),
        legacy_backup_scan_message: backup_report.message,
        legacy_backups: backup_report.items,
    })
}

#[tauri::command]
pub async fn travel_bind_session(
    access_token: Option<String>,
    state: State<'_, TravelSessionState>,
) -> Result<TravelSessionBindingDto, String> {
    state.bind_session(access_token).await
}

#[tauri::command]
pub async fn travel_revoke_session(
    state: State<'_, TravelSessionState>,
) -> Result<TravelSessionBindingDto, String> {
    Ok(state.revoke_session().await)
}

#[tauri::command]
pub async fn travel_get_workspace(
    app: AppHandle,
    expected_profile_id: Option<String>,
    access_token: Option<String>,
    expected_session_epoch: Option<u64>,
    state: State<'_, TravelSessionState>,
) -> Result<TravelWorkspaceSnapshotDto, String> {
    let auth = state
        .resolve_authorized_profile(expected_profile_id.as_deref(), access_token.as_deref(), expected_session_epoch, false)
        .await?;
    let _db_guard = state.lock_db().await;
    state.assert_epoch_current(auth.session_epoch)?;
    let (conn, scrub) = open_connection_with_mode(&database_path(&app)?, false)?;
    let snapshot = build_workspace_snapshot(&conn, &auth, &scrub)?;
    state.assert_epoch_current(auth.session_epoch)?;
    Ok(snapshot)
}

#[tauri::command]
pub async fn travel_retry_legacy_scrub(
    app: AppHandle,
    expected_profile_id: Option<String>,
    access_token: Option<String>,
    expected_session_epoch: Option<u64>,
    state: State<'_, TravelSessionState>,
) -> Result<TravelWorkspaceSnapshotDto, String> {
    let auth = state
        .resolve_authorized_profile(expected_profile_id.as_deref(), access_token.as_deref(), expected_session_epoch, false)
        .await?;
    let _db_guard = state.lock_db().await;
    state.assert_epoch_current(auth.session_epoch)?;
    let (conn, scrub) = open_connection_with_mode(&database_path(&app)?, true)?;
    let snapshot = build_workspace_snapshot(&conn, &auth, &scrub)?;
    state.assert_epoch_current(auth.session_epoch)?;
    Ok(snapshot)
}

#[tauri::command]
pub async fn travel_shred_legacy_backup(
    file_name: String,
    expected_sha256: String,
    expected_profile_id: Option<String>,
    access_token: Option<String>,
    expected_session_epoch: Option<u64>,
    state: State<'_, TravelSessionState>,
) -> Result<bool, String> {
    let auth = state
        .resolve_authorized_profile(expected_profile_id.as_deref(), access_token.as_deref(), expected_session_epoch, false)
        .await?;
    let _db_guard = state.lock_db().await;
    state.assert_epoch_current(auth.session_epoch)?;
    let dir = resolve_backups_dir().ok_or_else(|| "未定位到本机备份目录".to_string())?;
    shred_legacy_backup_in_dir(&dir, &file_name, &expected_sha256)
}

#[tauri::command]
pub async fn travel_upsert_china_checkin(
    app: AppHandle,
    expected_profile_id: Option<String>,
    access_token: Option<String>,
    expected_session_epoch: Option<u64>,
    input: UpsertChinaCityCheckinInput,
    state: State<'_, TravelSessionState>,
) -> Result<ChinaCityCheckinDto, String> {
    let auth = state
        .resolve_authorized_profile(expected_profile_id.as_deref(), access_token.as_deref(), expected_session_epoch, false)
        .await?;
    let _db_guard = state.lock_db().await;
    state.assert_epoch_current(auth.session_epoch)?;
    let (conn, _) = open_connection_with_mode(&database_path(&app)?, false)?;
    let res = upsert_china_checkin_in_conn(&conn, &auth.profile_id, input)?;
    state.assert_epoch_current(auth.session_epoch)?;
    Ok(res)
}

#[tauri::command]
pub async fn travel_batch_import_china_checkins(
    app: AppHandle,
    expected_profile_id: Option<String>,
    access_token: Option<String>,
    expected_session_epoch: Option<u64>,
    items: Vec<UpsertChinaCityCheckinInput>,
    also_light_china_world: Option<bool>,
    state: State<'_, TravelSessionState>,
) -> Result<usize, String> {
    let auth = state
        .resolve_authorized_profile(expected_profile_id.as_deref(), access_token.as_deref(), expected_session_epoch, false)
        .await?;
    let _db_guard = state.lock_db().await;
    state.assert_epoch_current(auth.session_epoch)?;
    let (mut conn, _) = open_connection_with_mode(&database_path(&app)?, false)?;
    let count = batch_import_china_in_conn(
        &mut conn,
        &auth.profile_id,
        items,
        also_light_china_world.unwrap_or(true),
    )?;
    state.assert_epoch_current(auth.session_epoch)?;
    Ok(count)
}

#[tauri::command]
pub async fn travel_delete_china_checkin(
    app: AppHandle,
    expected_profile_id: Option<String>,
    access_token: Option<String>,
    expected_session_epoch: Option<u64>,
    adcode: String,
    state: State<'_, TravelSessionState>,
) -> Result<bool, String> {
    let auth = state
        .resolve_authorized_profile(expected_profile_id.as_deref(), access_token.as_deref(), expected_session_epoch, false)
        .await?;
    let _db_guard = state.lock_db().await;
    state.assert_epoch_current(auth.session_epoch)?;
    let (conn, _) = open_connection_with_mode(&database_path(&app)?, false)?;
    let affected = conn
        .execute(
            "DELETE FROM travel_china_checkins_v2 WHERE profile_id = ?1 AND adcode = ?2",
            params![auth.profile_id, adcode.trim()],
        )
        .map_err(|e| e.to_string())?;
    state.assert_epoch_current(auth.session_epoch)?;
    Ok(affected > 0)
}

#[tauri::command]
pub async fn travel_upsert_world_checkin(
    app: AppHandle,
    expected_profile_id: Option<String>,
    access_token: Option<String>,
    expected_session_epoch: Option<u64>,
    input: UpsertWorldCountryCheckinInput,
    state: State<'_, TravelSessionState>,
) -> Result<WorldCountryCheckinDto, String> {
    let auth = state
        .resolve_authorized_profile(expected_profile_id.as_deref(), access_token.as_deref(), expected_session_epoch, false)
        .await?;
    let _db_guard = state.lock_db().await;
    state.assert_epoch_current(auth.session_epoch)?;
    let (conn, _) = open_connection_with_mode(&database_path(&app)?, false)?;
    let res = upsert_world_checkin_in_conn(&conn, &auth.profile_id, input)?;
    state.assert_epoch_current(auth.session_epoch)?;
    Ok(res)
}

#[tauri::command]
pub async fn travel_delete_world_checkin(
    app: AppHandle,
    expected_profile_id: Option<String>,
    access_token: Option<String>,
    expected_session_epoch: Option<u64>,
    iso_code: String,
    state: State<'_, TravelSessionState>,
) -> Result<bool, String> {
    let auth = state
        .resolve_authorized_profile(expected_profile_id.as_deref(), access_token.as_deref(), expected_session_epoch, false)
        .await?;
    let _db_guard = state.lock_db().await;
    state.assert_epoch_current(auth.session_epoch)?;
    let (conn, _) = open_connection_with_mode(&database_path(&app)?, false)?;
    let affected = conn
        .execute(
            "DELETE FROM travel_world_checkins_v2 WHERE profile_id = ?1 AND iso_code = ?2",
            params![auth.profile_id, iso_code.trim().to_uppercase()],
        )
        .map_err(|e| e.to_string())?;
    state.assert_epoch_current(auth.session_epoch)?;
    Ok(affected > 0)
}

#[tauri::command]
pub async fn travel_save_passport(
    app: AppHandle,
    expected_profile_id: Option<String>,
    access_token: Option<String>,
    expected_session_epoch: Option<u64>,
    input: SavePassportInput,
    state: State<'_, TravelSessionState>,
) -> Result<PassportRecordDto, String> {
    let auth = state
        .resolve_authorized_profile(expected_profile_id.as_deref(), access_token.as_deref(), expected_session_epoch, false)
        .await?;
    let _db_guard = state.lock_db().await;
    state.assert_epoch_current(auth.session_epoch)?;
    // 写入敏感证件前强制保证旧明文物理擦除已完成，否则硬阻断
    let mut conn = open_connection(&database_path(&app)?)?;
    state.assert_epoch_current(auth.session_epoch)?;
    let saved = save_passport_in_conn(&mut conn, &auth.profile_id, input)?;
    state.assert_epoch_current(auth.session_epoch)?;
    Ok(saved)
}

#[tauri::command]
pub async fn travel_reveal_passport_number(
    app: AppHandle,
    expected_profile_id: Option<String>,
    access_token: Option<String>,
    expected_session_epoch: Option<u64>,
    id: String,
    state: State<'_, TravelSessionState>,
) -> Result<String, String> {
    let auth = state
        .resolve_authorized_profile(expected_profile_id.as_deref(), access_token.as_deref(), expected_session_epoch, true)
        .await?;
    let _db_guard = state.lock_db().await;
    state.assert_epoch_current(auth.session_epoch)?;
    let (conn, _) = open_connection_with_mode(&database_path(&app)?, false)?;
    let plain = reveal_passport_number_in_conn(&conn, &auth.profile_id, &id)?;
    // 返回明文前二次校验世代：若解密期间发生切号或退出，立即丢弃明文
    state.assert_epoch_current(auth.session_epoch)?;
    Ok(plain)
}

#[tauri::command]
pub async fn travel_delete_passport(
    app: AppHandle,
    expected_profile_id: Option<String>,
    access_token: Option<String>,
    expected_session_epoch: Option<u64>,
    id: String,
    state: State<'_, TravelSessionState>,
) -> Result<bool, String> {
    let auth = state
        .resolve_authorized_profile(expected_profile_id.as_deref(), access_token.as_deref(), expected_session_epoch, false)
        .await?;
    let _db_guard = state.lock_db().await;
    state.assert_epoch_current(auth.session_epoch)?;
    let (mut conn, _) = open_connection_with_mode(&database_path(&app)?, false)?;
    let deleted = delete_passport_in_conn(&mut conn, &auth.profile_id, &id)?;
    state.assert_epoch_current(auth.session_epoch)?;
    Ok(deleted)
}

#[tauri::command]
pub async fn travel_save_visa(
    app: AppHandle,
    expected_profile_id: Option<String>,
    access_token: Option<String>,
    expected_session_epoch: Option<u64>,
    input: SaveVisaInput,
    state: State<'_, TravelSessionState>,
) -> Result<VisaRecordDto, String> {
    let auth = state
        .resolve_authorized_profile(expected_profile_id.as_deref(), access_token.as_deref(), expected_session_epoch, false)
        .await?;
    let _db_guard = state.lock_db().await;
    state.assert_epoch_current(auth.session_epoch)?;
    // 写入敏感证件前强制保证旧明文物理擦除已完成，否则硬阻断
    let conn = open_connection(&database_path(&app)?)?;
    state.assert_epoch_current(auth.session_epoch)?;
    let saved = save_visa_in_conn(&conn, &auth.profile_id, input)?;
    state.assert_epoch_current(auth.session_epoch)?;
    Ok(saved)
}

#[tauri::command]
pub async fn travel_reveal_visa_number(
    app: AppHandle,
    expected_profile_id: Option<String>,
    access_token: Option<String>,
    expected_session_epoch: Option<u64>,
    id: String,
    state: State<'_, TravelSessionState>,
) -> Result<Option<String>, String> {
    let auth = state
        .resolve_authorized_profile(expected_profile_id.as_deref(), access_token.as_deref(), expected_session_epoch, true)
        .await?;
    let _db_guard = state.lock_db().await;
    state.assert_epoch_current(auth.session_epoch)?;
    let (conn, _) = open_connection_with_mode(&database_path(&app)?, false)?;
    let plain = reveal_visa_number_in_conn(&conn, &auth.profile_id, &id)?;
    // 返回明文前二次校验世代：若解密期间发生切号或退出，立即丢弃明文
    state.assert_epoch_current(auth.session_epoch)?;
    Ok(plain)
}

#[tauri::command]
pub async fn travel_delete_visa(
    app: AppHandle,
    expected_profile_id: Option<String>,
    access_token: Option<String>,
    expected_session_epoch: Option<u64>,
    id: String,
    state: State<'_, TravelSessionState>,
) -> Result<bool, String> {
    let auth = state
        .resolve_authorized_profile(expected_profile_id.as_deref(), access_token.as_deref(), expected_session_epoch, false)
        .await?;
    let _db_guard = state.lock_db().await;
    state.assert_epoch_current(auth.session_epoch)?;
    let (conn, _) = open_connection_with_mode(&database_path(&app)?, false)?;
    let affected = conn
        .execute(
            "DELETE FROM travel_visas_v2 WHERE id = ?1 AND profile_id = ?2",
            params![id.trim(), auth.profile_id],
        )
        .map_err(|e| e.to_string())?;
    state.assert_epoch_current(auth.session_epoch)?;
    Ok(affected > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db_path(name: &str) -> PathBuf {
    crate::db_support::temp_db_path(&format!("travel-{name}"), "travel-footprint.sqlite3")
    }

    fn contains_subslice(haystack: &[u8], needle: &[u8]) -> bool {
        haystack.windows(needle.len()).any(|w| w == needle)
    }

    #[test]
    fn starts_empty_without_silent_seed_and_supports_explicit_batch_import() {
        let db = temp_db_path("empty_start");
        let mut conn = open_connection(&db).unwrap();
        assert_eq!(list_china_checkins(&conn, "user-a").unwrap().len(), 0);
        assert_eq!(list_world_checkins(&conn, "user-a").unwrap().len(), 0);

        let imported = batch_import_china_in_conn(
            &mut conn,
            "user-a",
            vec![UpsertChinaCityCheckinInput {
                adcode: "440300".into(),
                city_name: "深圳市".into(),
                province_code: "440000".into(),
                province_name: "广东省".into(),
                status: "visited".into(),
                visit_count: Some(2),
                first_visited_on: Some("2026-03-01".into()),
                last_visited_on: None,
                notes: None,
            }],
            true,
        )
        .unwrap();
        assert_eq!(imported, 1);
        assert_eq!(list_china_checkins(&conn, "user-a").unwrap().len(), 1);
        assert_eq!(list_world_checkins(&conn, "user-a").unwrap().len(), 1);
        assert_eq!(list_china_checkins(&conn, "user-b").unwrap().len(), 0);

        let _ = std::fs::remove_dir_all(db.parent().unwrap());
    }

    #[test]
    fn dpapi_encryption_zero_plaintext_on_disk_and_strict_account_isolation() {
        let db = temp_db_path("dpapi_isolation");
        let passport_secret = "EJ9876543";
        let visa_secret = "JP20269988";

        let (passport_id, visa_id) = {
            let mut conn = open_connection(&db).unwrap();
            let p = save_passport_in_conn(
                &mut conn,
                "user-alpha",
                SavePassportInput {
                    id: None,
                    document_type: "ordinary_passport".into(),
                    issuing_country: "中国".into(),
                    issuing_country_code: "CN".into(),
                    document_number: Some(passport_secret.into()),
                    holder_name_zh: "示例用户".into(),
                    holder_name_en: Some("DEMO USER".into()),
                    issue_date: "2024-01-10".into(),
                    expiry_date: "2034-01-09".into(),
                    issue_place: Some("湖南".into()),
                    is_primary: Some(true),
                    notes: None,
                },
            )
            .unwrap();
            assert_eq!(p.document_number_masked, "EJ9****43");

            // 编辑护照时不重新传号码，应保留原加密密文
            let p_edited = save_passport_in_conn(
                &mut conn,
                "user-alpha",
                SavePassportInput {
                    id: Some(p.id.clone()),
                    document_type: "ordinary_passport".into(),
                    issuing_country: "中国".into(),
                    issuing_country_code: "CN".into(),
                    document_number: None,
                    holder_name_zh: "示例用户".into(),
                    holder_name_en: Some("DEMO USER".into()),
                    issue_date: "2024-01-10".into(),
                    expiry_date: "2034-01-09".into(),
                    issue_place: Some("深圳".into()),
                    is_primary: Some(true),
                    notes: Some("编辑仅改备注".into()),
                },
            )
            .unwrap();
            assert_eq!(p_edited.document_number_masked, "EJ9****43");
            assert_eq!(
                reveal_passport_number_in_conn(&conn, "user-alpha", &p.id).unwrap(),
                passport_secret
            );

            let v = save_visa_in_conn(
                &conn,
                "user-alpha",
                SaveVisaInput {
                    id: None,
                    passport_id: Some(p.id.clone()),
                    country_name: "日本".into(),
                    country_iso_code: "jp".into(),
                    visa_category: "tourist".into(),
                    entry_type: "multiple".into(),
                    visa_number: Some(visa_secret.into()),
                    clear_visa_number: None,
                    issue_date: "2026-03-01".into(),
                    expiry_date: "2029-03-01".into(),
                    max_stay_days: Some(30),
                    status: Some("active".into()),
                    notes: None,
                },
            )
            .unwrap();
            assert_eq!(v.visa_number_masked.as_deref(), Some("JP2*****88"));
            assert_eq!(
                reveal_visa_number_in_conn(&conn, "user-alpha", &v.id).unwrap().as_deref(),
                Some(visa_secret)
            );

            // 账号隔离验证：user-beta 既看不到，也无法解密或覆盖 user-alpha 的证件
            assert_eq!(list_passports(&conn, "user-beta").unwrap().len(), 0);
            assert_eq!(list_visas(&conn, "user-beta").unwrap().len(), 0);
            assert!(reveal_passport_number_in_conn(&conn, "user-beta", &p.id).is_err());
            assert!(reveal_visa_number_in_conn(&conn, "user-beta", &v.id).is_err());
            assert!(!delete_passport_in_conn(&mut conn, "user-beta", &p.id).unwrap());

            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);").unwrap();
            (p.id, v.id)
        };

        // 磁盘物理审计：整个 SQLite 文件字节流中绝不允许出现任何明文证件号
        let raw_bytes = std::fs::read(&db).unwrap();
        assert!(
            !contains_subslice(&raw_bytes, passport_secret.as_bytes()),
            "检测到 SQLite 物理文件中残留明文护照号！"
        );
        assert!(
            !contains_subslice(&raw_bytes, visa_secret.as_bytes()),
            "检测到 SQLite 物理文件中残留明文签证号！"
        );

        // 重开连接确认持久化可读且删除级联解绑正常
        {
            let mut conn = open_connection(&db).unwrap();
            assert_eq!(
                reveal_passport_number_in_conn(&conn, "user-alpha", &passport_id).unwrap(),
                passport_secret
            );
            assert!(delete_passport_in_conn(&mut conn, "user-alpha", &passport_id).unwrap());
            let visas = list_visas(&conn, "user-alpha").unwrap();
            assert_eq!(visas.len(), 1);
            assert_eq!(visas[0].id, visa_id);
            assert_eq!(visas[0].passport_id, None);
        }

        let _ = std::fs::remove_dir_all(db.parent().unwrap());
    }

    #[test]
    fn legacy_v1_plaintext_tables_auto_migrate_to_dpapi_and_scrub_plaintext() {
        let db = temp_db_path("legacy_migration");
        let legacy_passport_num = "G77889900";
        let legacy_visa_num = "US20265544";

        // 模拟旧版 v1 明文数据库
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute_batch(
                "
                CREATE TABLE travel_passports (
                    id TEXT PRIMARY KEY,
                    document_type TEXT NOT NULL,
                    issuing_country TEXT NOT NULL,
                    issuing_country_code TEXT NOT NULL,
                    document_number TEXT NOT NULL,
                    holder_name_zh TEXT NOT NULL,
                    holder_name_en TEXT,
                    issue_date TEXT NOT NULL,
                    expiry_date TEXT NOT NULL,
                    issue_place TEXT,
                    is_primary INTEGER NOT NULL DEFAULT 0,
                    notes TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE travel_visas (
                    id TEXT PRIMARY KEY,
                    passport_id TEXT,
                    country_name TEXT NOT NULL,
                    country_iso_code TEXT NOT NULL,
                    visa_category TEXT NOT NULL,
                    entry_type TEXT NOT NULL,
                    visa_number TEXT,
                    issue_date TEXT NOT NULL,
                    expiry_date TEXT NOT NULL,
                    max_stay_days INTEGER,
                    status TEXT NOT NULL DEFAULT 'active',
                    notes TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                ",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO travel_passports VALUES ('p-old','ordinary_passport','中国','CN',?1,'示例用户','DEMO USER','2024-01-01','2034-01-01','湖南',1,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                params![legacy_passport_num],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO travel_visas VALUES ('v-old','p-old','美国','US','tourist','multiple',?1,'2026-01-01','2036-01-01',90,'active',NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                params![legacy_visa_num],
            )
            .unwrap();
        }

        let old_fixture = db.with_file_name("legacy-fixture.sqlite3");
        std::fs::copy(&db, &old_fixture).unwrap();

        // 打开时迁移，并清理旧明文页。
        {
            let conn = open_connection(&db).unwrap();
            assert!(!table_exists(&conn, "travel_passports").unwrap());
            assert!(!table_exists(&conn, "travel_visas").unwrap());
            let passports = list_passports(&conn, DEFAULT_PROFILE_ID).unwrap();
            assert_eq!(passports.len(), 1);
            assert_eq!(passports[0].document_number_masked, "G77****00");
            assert_eq!(
                reveal_passport_number_in_conn(&conn, DEFAULT_PROFILE_ID, "p-old").unwrap(),
                legacy_passport_num
            );
            assert_eq!(
                reveal_visa_number_in_conn(&conn, DEFAULT_PROFILE_ID, "v-old")
                    .unwrap()
                    .as_deref(),
                Some(legacy_visa_num)
            );
        }

        let raw_bytes = std::fs::read(&db).unwrap();
        assert!(
            !contains_subslice(&raw_bytes, legacy_passport_num.as_bytes()),
            "旧库迁移后 SQLite 文件中不得再残留旧明文护照号！"
        );
        assert!(
            !contains_subslice(&raw_bytes, legacy_visa_num.as_bytes()),
            "旧库迁移后 SQLite 文件中不得再残留旧明文签证号！"
        );
        let wal_path = PathBuf::from(format!("{}-wal", db.display()));
        if wal_path.exists() {
            let wal_bytes = std::fs::read(&wal_path).unwrap();
            assert!(
                !contains_subslice(&wal_bytes, legacy_passport_num.as_bytes())
                    && !contains_subslice(&wal_bytes, legacy_visa_num.as_bytes()),
                "旧库迁移后 WAL 中不得残留明文！"
            );
        }

        // 模拟同时携带新旧表的库。冲突必须保留旧表和现有记录。
        let conn = Connection::open(&db).unwrap();
        conn.execute("ATTACH DATABASE ?1 AS old_fixture", [old_fixture.to_string_lossy().as_ref()]).unwrap();
        conn.execute_batch(
            "CREATE TABLE travel_passports AS SELECT * FROM old_fixture.travel_passports;
             CREATE TABLE travel_visas AS SELECT * FROM old_fixture.travel_visas;
             UPDATE travel_passports_v2 SET notes = '现有记录' WHERE id = 'p-old';
             DETACH DATABASE old_fixture;"
        ).unwrap();
        drop(conn);
        assert!(open_connection(&db).is_err());
        let conn = Connection::open(&db).unwrap();
        assert!(table_exists(&conn, "travel_passports").unwrap());
        assert!(table_exists(&conn, "travel_visas").unwrap());
        assert_eq!(list_passports(&conn, DEFAULT_PROFILE_ID).unwrap()[0].notes.as_deref(), Some("现有记录"));
        drop(conn);
        let _ = std::fs::remove_dir_all(db.parent().unwrap());
    }

    #[test]
    fn document_dates_require_real_calendar_days_in_order() {
        assert!(validate_document_dates("2024-02-29", "2024-02-29").is_ok());
        assert!(validate_document_dates("2026-02-29", "2026-03-01").is_err());
        assert!(validate_document_dates("2026-02-3", "2026-03-01").is_err());
        assert!(validate_document_dates("2026-02-02", "2026-01-31").is_err());
    }

    fn make_mock_jwt_with_exp(exp_unix: i64) -> String {
        let header = BASE64_URL.encode(br#"{"alg":"HS256","typ":"JWT"}"#);
        let payload = BASE64_URL.encode(format!(r#"{{"exp":{}}}"#, exp_unix).as_bytes());
        format!("{}.{}.mock-signature", header, payload)
    }

    #[test]
    fn trusted_https_url_validation_rejects_untrusted_endpoints() {
        assert_eq!(
            validate_trusted_https_supabase_url("https://demo.supabase.co").unwrap(),
            "https://demo.supabase.co/auth/v1"
        );
        assert_eq!(
            validate_trusted_https_supabase_url("https://demo.supabase.co/").unwrap(),
            "https://demo.supabase.co/auth/v1"
        );
        for bad in [
            "",
            "http://127.0.0.1:54321",
            "http://demo.supabase.co",
            "https://demo.supabase.co/custom/path",
            "https://demo.supabase.co?x=1",
            "https://demo.supabase.co#frag",
            "https://user:pass@demo.supabase.co",
        ] {
            assert!(
                validate_trusted_https_supabase_url(bad).is_err(),
                "不可信或畸形鉴权地址应被拒绝: {}",
                bad
            );
        }
    }

    #[tokio::test]
    async fn backend_session_auth_blocks_forged_profile_id_missing_and_expired_tokens() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let expired_token = make_mock_jwt_with_exp(Utc::now().timestamp() - 60);
        let expired_token_for_server = expired_token.clone();

        // 启动本地 Mock Supabase `/auth/v1/user` 鉴权服务，真实走 HTTP Bearer + apikey 验签流程
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let expired_cmp = expired_token_for_server.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let has_apikey = req.to_ascii_lowercase().contains("apikey: test-anon-key");
                    let (status, body) = if !has_apikey {
                        ("401 Unauthorized", r#"{"error":"missing apikey"}"#)
                    } else if req.contains("Bearer token-alpha") {
                        ("200 OK", r#"{"id":"user-alpha-uuid"}"#)
                    } else if req.contains("Bearer token-beta") {
                        ("200 OK", r#"{"id":"user-beta-uuid"}"#)
                    } else if req.contains(&format!("Bearer {}", expired_cmp)) {
                        // 即使远端因时钟偏差暂未拒绝，后端本地 exp 上限也必须拒绝已过期 JWT
                        ("200 OK", r#"{"id":"user-alpha-uuid"}"#)
                    } else {
                        ("401 Unauthorized", r#"{"error":"invalid token"}"#)
                    };
                    let resp = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                });
            }
        });

        let state = TravelSessionState::with_endpoint_override(
            format!("http://{}/auth/v1", addr),
            "test-anon-key".to_string(),
        );
        let db = temp_db_path("backend_auth");

        // 1. 离线状态下前端伪造云端 profileId 必须被后端直接拦截
        assert!(state
            .resolve_authorized_profile(Some("user-alpha-uuid"), None, None, true)
            .await
            .is_err());

        // 2. 使用合法 token-alpha 绑定，后端独立从鉴权服务得出权威 ID `user-alpha-uuid`
        let bound_a = state.bind_session(Some("token-alpha".into())).await.unwrap();
        assert_eq!(bound_a.active_profile_id, "user-alpha-uuid");
        assert_eq!(bound_a.auth_mode, "verified_account");
        assert!(bound_a.session_epoch >= 2);

        // 3. 已绑定云端账号后，请求缺失 access_token 严禁沿用缓存身份！
        assert!(
            state
                .resolve_authorized_profile(Some("user-alpha-uuid"), None, None, false)
                .await
                .is_err(),
            "已绑定云端账号时缺少访问凭据必须直接拒绝，严禁沿用缓存身份！"
        );
        assert!(
            state
                .resolve_authorized_profile(None, None, None, true)
                .await
                .is_err(),
            "已绑定云端账号时无令牌解密必须直接拒绝！"
        );

        // 携带有效 token-alpha 写入护照
        let auth_a = state
            .resolve_authorized_profile(Some("user-alpha-uuid"), Some("token-alpha"), Some(bound_a.session_epoch), true)
            .await
            .unwrap();
        assert_eq!(auth_a.profile_id, "user-alpha-uuid");
        assert_eq!(auth_a.auth_mode, "verified_account");

        let passport_a = {
            let mut conn = open_connection(&db).unwrap();
            save_passport_in_conn(
                &mut conn,
                &auth_a.profile_id,
                SavePassportInput {
                    id: None,
                    document_type: "ordinary_passport".into(),
                    issuing_country: "中国".into(),
                    issuing_country_code: "CN".into(),
                    document_number: Some("EA1122334".into()),
                    holder_name_zh: "账号A".into(),
                    holder_name_en: None,
                    issue_date: "2024-01-01".into(),
                    expiry_date: "2034-01-01".into(),
                    issue_place: None,
                    is_primary: Some(true),
                    notes: None,
                },
            )
            .unwrap()
        };

        // 4. 已登录账号 A 尝试伪造目标分区访问账号 B 或 local，后端直接拒绝
        assert!(state
            .resolve_authorized_profile(Some("user-beta-uuid"), Some("token-alpha"), Some(bound_a.session_epoch), true)
            .await
            .is_err());
        assert!(state
            .resolve_authorized_profile(Some("local"), Some("token-alpha"), Some(bound_a.session_epoch), true)
            .await
            .is_err());

        // 5. 传入已过期的 JWT 必须被拒绝并置入 AuthBlocked
        assert!(
            state.bind_session(Some(expired_token)).await.is_err(),
            "已过期的 JWT 必须被拒绝"
        );

        // 6. 传入伪造令牌必须失败并进入 AuthBlocked（绝不降级放行）
        assert!(state
            .resolve_authorized_profile(Some("user-alpha-uuid"), Some("forged-token"), Some(bound_a.session_epoch), true)
            .await
            .is_err());
        assert!(
            state
                .resolve_authorized_profile(None, None, None, false)
                .await
                .is_err(),
            "鉴权失败进入 AuthBlocked 后不得静默降级回 local"
        );

        // 7. 显式立即撤销回到 local，绝对不可解密账号 A 的护照
        let revoked = state.revoke_session().await;
        assert_eq!(revoked.active_profile_id, "local");
        assert!(revoked.session_epoch > bound_a.session_epoch);
        assert!(state.resolve_authorized_profile(
            Some("user-alpha-uuid"), Some("token-alpha"), Some(bound_a.session_epoch), true
        ).await.is_err());
        assert_eq!(state.current_epoch(), revoked.session_epoch);
        let auth_local = state
            .resolve_authorized_profile(Some("local"), None, None, true)
            .await
            .unwrap();
        {
            let conn = open_connection(&db).unwrap();
            assert!(reveal_passport_number_in_conn(&conn, &auth_local.profile_id, &passport_a.id).is_err());
        }

        // 8. 账号 B 用合法 token-beta 绑定后，同样绝对不可读取或解密账号 A 的护照
        let bound_b = state.bind_session(Some("token-beta".into())).await.unwrap();
        assert_eq!(bound_b.active_profile_id, "user-beta-uuid");
        assert!(state.resolve_authorized_profile(
            Some("user-beta-uuid"), Some("token-beta"), Some(bound_a.session_epoch), true
        ).await.is_err());
        assert!(state.resolve_authorized_profile(
            Some("user-alpha-uuid"), Some("token-alpha"), Some(bound_a.session_epoch), true
        ).await.is_err());
        assert_eq!(state.current_epoch(), bound_b.session_epoch);
        let auth_b = state
            .resolve_authorized_profile(Some("user-beta-uuid"), Some("token-beta"), Some(bound_b.session_epoch), true)
            .await
            .unwrap();
        {
            let conn = open_connection(&db).unwrap();
            assert_eq!(list_passports(&conn, &auth_b.profile_id).unwrap().len(), 0);
            assert!(reveal_passport_number_in_conn(&conn, &auth_b.profile_id, &passport_a.id).is_err());
        }

        server_handle.abort();
        let _ = std::fs::remove_dir_all(db.parent().unwrap());
    }

    #[tokio::test]
    async fn slow_auth_response_cannot_override_switch_or_logout_epoch() {
        use std::sync::Arc;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        // 构造慢响应 Mock 服务：token-slow-alpha 故意延迟 320ms 返回，token-fast-beta 立即返回
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let (delay_ms, status, body) = if req.contains("Bearer token-slow-alpha") {
                        (320u64, "200 OK", r#"{"id":"user-alpha-uuid"}"#)
                    } else if req.contains("Bearer token-fast-beta") {
                        (0u64, "200 OK", r#"{"id":"user-beta-uuid"}"#)
                    } else {
                        (0u64, "401 Unauthorized", r#"{"error":"invalid"}"#)
                    };
                    if delay_ms > 0 {
                        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    }
                    let resp = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                });
            }
        });

        let state = Arc::new(TravelSessionState::with_endpoint_override(
            format!("http://{}/auth/v1", addr),
            "test-anon-key".to_string(),
        ));

        // 场景 A：先发起慢速绑定账号 A，60ms 后迅速切号绑定账号 B -> 慢响应 A 返回时必须被丢弃，绝不可覆盖账号 B
        let state_slow = Arc::clone(&state);
        let slow_task = tokio::spawn(async move {
            state_slow.bind_session(Some("token-slow-alpha".into())).await
        });
        tokio::time::sleep(Duration::from_millis(60)).await;

        let bound_b = state
            .bind_session(Some("token-fast-beta".into()))
            .await
            .unwrap();
        assert_eq!(bound_b.active_profile_id, "user-beta-uuid");

        let slow_res = slow_task.await.unwrap();
        assert!(
            slow_res.is_err(),
            "迟到的慢速账号 A 鉴权回执必须被会话世代机丢弃！"
        );
        // 验证后端当前活动身份仍牢牢是账号 B
        let still_b = state
            .resolve_authorized_profile(Some("user-beta-uuid"), Some("token-fast-beta"), Some(bound_b.session_epoch), true)
            .await
            .unwrap();
        assert_eq!(still_b.profile_id, "user-beta-uuid");
        assert_eq!(still_b.session_epoch, bound_b.session_epoch);

        // 场景 B：先发起慢速绑定账号 A，60ms 后立刻退出登录（revoke_session）-> 慢响应 A 必须被丢弃且后端保持 local
        let state_slow2 = Arc::clone(&state);
        let slow_task2 = tokio::spawn(async move {
            state_slow2.bind_session(Some("token-slow-alpha".into())).await
        });
        tokio::time::sleep(Duration::from_millis(60)).await;

        let revoked = state.revoke_session().await;
        assert_eq!(revoked.active_profile_id, "local");
        assert_eq!(revoked.auth_mode, "local_offline");

        let slow_res2 = slow_task2.await.unwrap();
        assert!(
            slow_res2.is_err(),
            "退出登录后迟到的慢速鉴权回执必须被丢弃，绝不可把已退出态覆写回旧账号！"
        );
        let still_local = state
            .resolve_authorized_profile(Some("local"), None, None, false)
            .await
            .unwrap();
        assert_eq!(still_local.profile_id, "local");
        assert_eq!(still_local.session_epoch, revoked.session_epoch);

        server_handle.abort();
    }

    #[test]
    fn already_migrated_db_without_current_scrub_marker_auto_backfills_scrub() {
        let db = temp_db_path("no_marker_backfill");
        let residual_secret = "RESIDUAL_OLD_8899";
        let short_number = "ID92";

        // 模拟早期版本：写入明文表后删掉旧表、写入 v2 加密表，但未执行 VACUUM 且没有 当前清理版本标记
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute_batch(
                "
                PRAGMA journal_mode = DELETE;
                PRAGMA secure_delete = OFF;
                CREATE TABLE travel_passports (id TEXT PRIMARY KEY, document_number TEXT NOT NULL);
                CREATE TABLE travel_meta_v2 (profile_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (profile_id, key));
                CREATE TABLE travel_passports_v2 (
                    id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, document_type TEXT NOT NULL,
                    issuing_country TEXT NOT NULL, issuing_country_code TEXT NOT NULL,
                    document_number_enc TEXT NOT NULL, document_number_masked TEXT NOT NULL,
                    document_number_tail TEXT NOT NULL, holder_name_zh TEXT NOT NULL, holder_name_en TEXT,
                    issue_date TEXT NOT NULL, expiry_date TEXT NOT NULL, issue_place TEXT,
                    is_primary INTEGER NOT NULL DEFAULT 0, notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                ",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO travel_passports VALUES ('p-res', ?1)",
                params![residual_secret],
            )
            .unwrap();
            let enc = dpapi::encrypt_secret(short_number, "passport", DEFAULT_PROFILE_ID, "p-res")
                .unwrap();
            conn.execute(
                "INSERT INTO travel_passports_v2 VALUES ('p-res','local','ordinary_passport','中国','CN',?1,'I***','D92','补清测试',NULL,'2024-01-01','2034-01-01',NULL,1,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                params![enc],
            )
            .unwrap();
            // 仅 DROP 旧表但不做 VACUUM，模拟早期忽略清理失败后的残片状态
            conn.execute_batch("DROP TABLE travel_passports;").unwrap();
        }

        // 先证实现场确实旧表已消失但磁盘空闲页仍残留明文
        let before_bytes = std::fs::read(&db).unwrap();
        assert!(
            contains_subslice(&before_bytes, residual_secret.as_bytes()),
            "前置条件：未 VACUUM 的旧库空闲页应真实残留明文字节"
        );

        // 用新版打开：虽已无旧表，但缺少 当前清理版本标记 -> 必须自动补跑强清理并写入当前标记
        {
            let (conn, scrub) = open_connection_with_mode(&db, true).unwrap();
            assert!(!scrub.pending);
            assert_eq!(scrub.verified_version.as_deref(), Some(CURRENT_SCRUB_VERIFIED_VERSION));
            assert_eq!(
                reveal_passport_number_in_conn(&conn, DEFAULT_PROFILE_ID, "p-res").unwrap(),
                short_number
            );
            let dto = &list_passports(&conn, DEFAULT_PROFILE_ID).unwrap()[0];
            assert_eq!(dto.document_number_masked, "****");
            assert!(dto.is_primary);
            assert!(serde_json::to_value(dto).unwrap().get("documentNumberTail").is_none());
            let tail: String = conn.query_row("SELECT document_number_tail FROM travel_passports_v2", [], |row| row.get(0)).unwrap();
            assert!(tail.is_empty());
        }

        // 验证补清理后磁盘与 WAL 彻底无明文残片
        let after_bytes = std::fs::read(&db).unwrap();
        assert!(
            !contains_subslice(&after_bytes, residual_secret.as_bytes()),
            "缺少当前清理标记的历史库补清理后不得再残留任何明文字节！"
        );
        let wal_path = PathBuf::from(format!("{}-wal", db.display()));
        if wal_path.exists() {
            let wal_bytes = std::fs::read(&wal_path).unwrap();
            assert!(!contains_subslice(&wal_bytes, residual_secret.as_bytes()));
        }

        let _ = std::fs::remove_dir_all(db.parent().unwrap());
    }

    #[test]
    fn legacy_scrub_does_not_swallow_busy_lock_and_recovers_after_release() {
        let db = temp_db_path("legacy_scrub_lock");
        let legacy_secret = "L99887766";

        // 1. 建立旧版 v1 明文表并写入测试数据
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute_batch(
                "
                PRAGMA journal_mode = WAL;
                CREATE TABLE travel_passports (
                    id TEXT PRIMARY KEY,
                    document_type TEXT NOT NULL,
                    issuing_country TEXT NOT NULL,
                    issuing_country_code TEXT NOT NULL,
                    document_number TEXT NOT NULL,
                    holder_name_zh TEXT NOT NULL,
                    holder_name_en TEXT,
                    issue_date TEXT NOT NULL,
                    expiry_date TEXT NOT NULL,
                    issue_place TEXT,
                    is_primary INTEGER NOT NULL DEFAULT 0,
                    notes TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                ",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO travel_passports VALUES ('p-lock','ordinary_passport','中国','CN',?1,'锁测试','LOCK TEST','2024-01-01','2034-01-01','湖南',1,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                params![legacy_secret],
            )
            .unwrap();
        }

        // 2. 先完成迁移事务本身，然后用另一个并发读连接占用锁，模拟 VACUUM / WAL 截断失败
        {
            let mut conn = Connection::open(&db).unwrap();
            conn.busy_timeout(Duration::from_millis(120)).unwrap();
            conn.execute_batch(
                "
                PRAGMA journal_mode = WAL;
                PRAGMA foreign_keys = ON;
                PRAGMA secure_delete = ON;
                CREATE TABLE IF NOT EXISTS travel_meta_v2 (
                    profile_id TEXT NOT NULL,
                    key TEXT NOT NULL,
                    value TEXT NOT NULL,
                    PRIMARY KEY (profile_id, key)
                );
                CREATE TABLE IF NOT EXISTS travel_china_checkins_v2 (
                    profile_id TEXT NOT NULL, adcode TEXT NOT NULL, city_name TEXT NOT NULL,
                    province_code TEXT NOT NULL, province_name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'visited',
                    visit_count INTEGER NOT NULL DEFAULT 1, first_visited_on TEXT, last_visited_on TEXT,
                    notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (profile_id, adcode)
                );
                CREATE TABLE IF NOT EXISTS travel_world_checkins_v2 (
                    profile_id TEXT NOT NULL, iso_code TEXT NOT NULL, name_zh TEXT NOT NULL,
                    name_en TEXT NOT NULL, continent TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'visited',
                    visit_count INTEGER NOT NULL DEFAULT 1, visited_cities TEXT, first_visited_on TEXT,
                    last_visited_on TEXT, notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    PRIMARY KEY (profile_id, iso_code)
                );
                CREATE TABLE IF NOT EXISTS travel_passports_v2 (
                    id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, document_type TEXT NOT NULL,
                    issuing_country TEXT NOT NULL, issuing_country_code TEXT NOT NULL,
                    document_number_enc TEXT NOT NULL, document_number_masked TEXT NOT NULL,
                    document_number_tail TEXT NOT NULL, holder_name_zh TEXT NOT NULL, holder_name_en TEXT,
                    issue_date TEXT NOT NULL, expiry_date TEXT NOT NULL, issue_place TEXT,
                    is_primary INTEGER NOT NULL DEFAULT 0, notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS travel_visas_v2 (
                    id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, passport_id TEXT, country_name TEXT NOT NULL,
                    country_iso_code TEXT NOT NULL, visa_category TEXT NOT NULL, entry_type TEXT NOT NULL,
                    visa_number_enc TEXT, visa_number_masked TEXT, issue_date TEXT NOT NULL, expiry_date TEXT NOT NULL,
                    max_stay_days INTEGER, status TEXT NOT NULL DEFAULT 'active', notes TEXT,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                ",
            )
            .unwrap();
            migrate_legacy_v1_tables_if_present(&mut conn).unwrap();
            assert_eq!(
                read_system_meta(&conn, META_LEGACY_SCRUB_PENDING).unwrap().as_deref(),
                Some("1")
            );

            // 开启竞争连接并持有活动读事务，使 VACUUM / wal_checkpoint(TRUNCATE) 必然受阻
            let blocker = Connection::open(&db).unwrap();
            blocker.execute_batch("BEGIN TRANSACTION;").unwrap();
            let _: i64 = blocker
                .query_row("SELECT COUNT(*) FROM travel_passports_v2", [], |r| r.get(0))
                .unwrap();

            let err = enforce_legacy_plaintext_scrub(&conn, &db);
            assert!(
                err.is_err(),
                "存在并发锁导致 VACUUM / WAL 截断失败时严禁静默忽略！"
            );
            assert_eq!(
                read_system_meta(&conn, META_LEGACY_SCRUB_PENDING).unwrap().as_deref(),
                Some("1"),
                "清理失败后必须保留待清理标记，以便下次自愈"
            );
            assert_ne!(
                read_system_meta(&conn, META_SCRUB_VERIFIED_VERSION).unwrap().as_deref(),
                Some(CURRENT_SCRUB_VERIFIED_VERSION),
                "清理失败绝不得提前写入 v3 完成标记"
            );

            blocker.execute_batch("COMMIT;").unwrap();
            drop(blocker);
        }

        // 3. 锁释放后再次打开数据库：应自动完成自愈清理，写入 v3 标记且全盘零明文
        {
            let (conn, scrub) = open_connection_with_mode(&db, true).unwrap();
            assert!(!scrub.pending);
            assert!(scrub.last_error.is_none());
            assert_eq!(
                scrub.verified_version.as_deref(),
                Some(CURRENT_SCRUB_VERIFIED_VERSION)
            );
            assert_eq!(
                reveal_passport_number_in_conn(&conn, DEFAULT_PROFILE_ID, "p-lock").unwrap(),
                legacy_secret
            );
        }

        let db_bytes = std::fs::read(&db).unwrap();
        assert!(!contains_subslice(&db_bytes, legacy_secret.as_bytes()));
        let wal_path = PathBuf::from(format!("{}-wal", db.display()));
        if wal_path.exists() {
            let wal_bytes = std::fs::read(&wal_path).unwrap();
            assert!(!contains_subslice(&wal_bytes, legacy_secret.as_bytes()));
        }

        let _ = std::fs::remove_dir_all(db.parent().unwrap());
    }

    #[test]
    fn backup_three_state_classification_identity_check_and_isolated_restore() {
        let dir = std::env::temp_dir().join(format!("ph_travel_bak_v3_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        let legacy_name = "travel-footprint.sqlite3.2026-11-28T17-29-29-504Z.bak";
        let broken_name = "travel-footprint.sqlite3.2026-11-29T01-00-00-000Z.bak";
        let v2_name = "travel-footprint.sqlite3.2026-12-01T00-00-00-000Z.bak";

        let legacy_bak = dir.join(legacy_name);
        let broken_bak = dir.join(broken_name);
        let v2_bak = dir.join(v2_name);

        // 1. 构造 3 类样本：已确认旧版（含真实旧版证件用于隔离恢复验收）、无法判断（损坏文件）、新版 v2 加密备份
        {
            let c1 = Connection::open(&legacy_bak).unwrap();
            c1.execute_batch(
                "
                PRAGMA journal_mode = WAL;
                CREATE TABLE travel_passports (
                    id TEXT PRIMARY KEY, document_type TEXT NOT NULL, issuing_country TEXT NOT NULL,
                    issuing_country_code TEXT NOT NULL, document_number TEXT NOT NULL,
                    holder_name_zh TEXT NOT NULL, holder_name_en TEXT, issue_date TEXT NOT NULL,
                    expiry_date TEXT NOT NULL, issue_place TEXT, is_primary INTEGER NOT NULL DEFAULT 0,
                    notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                ",
            )
            .unwrap();
            c1.execute(
                "INSERT INTO travel_passports VALUES ('p-bak-restore','ordinary_passport','中国','CN','BK20267788','恢复测试','RESTORE TEST','2024-01-01','2034-01-01','湖南',1,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();

            std::fs::write(&broken_bak, b"NOT_A_VALID_SQLITE_HEADER_BYTES").unwrap();

            let c3 = open_connection(&v2_bak).unwrap();
            delete_system_meta(&c3, META_SCRUB_VERIFIED_VERSION).unwrap();
        }

        // 2. 先执行隔离恢复验收：复制旧版备份到独立恢复库，确认可无损迁移加密并按需解密还原
        let restore_db = dir.join("isolated-restored.sqlite3");
        std::fs::copy(&legacy_bak, &restore_db).unwrap();
        {
            let (conn, scrub) = open_connection_with_mode(&restore_db, true).unwrap();
            assert!(!scrub.pending);
            assert_eq!(scrub.verified_version.as_deref(), Some(CURRENT_SCRUB_VERIFIED_VERSION));
            assert_eq!(
                reveal_passport_number_in_conn(&conn, DEFAULT_PROFILE_ID, "p-bak-restore").unwrap(),
                "BK20267788"
            );
        }

        // 3. 验证扫描三态分类（绝不把损坏文件静默当成未发现，且不可变只读扫描不会产生 -wal/-shm 副文件）
        let legacy_wal = PathBuf::from(format!("{}-wal", legacy_bak.display()));
        let legacy_shm = PathBuf::from(format!("{}-shm", legacy_bak.display()));
        let _ = std::fs::remove_file(&legacy_wal);
        let _ = std::fs::remove_file(&legacy_shm);
        let report = scan_legacy_backups_in_dir(&dir);
        assert!(
            !legacy_wal.exists() && !legacy_shm.exists(),
            "不可变只读扫描备份文件不得产生 -wal/-shm 副文件！"
        );
        assert_eq!(report.status, "confirmed_legacy");
        assert_eq!(report.items.len(), 3);
        assert_eq!(report.items.iter().find(|i| i.file_name == v2_name).unwrap().classification, "indeterminate");
        let confirmed = report.items.iter().find(|i| i.file_name == legacy_name).unwrap();
        let indeterminate = report.items.iter().find(|i| i.file_name == broken_name).unwrap();
        assert_eq!(confirmed.classification, "confirmed_legacy");
        let confirmed_sha = confirmed.sha256.clone().unwrap();
        assert_eq!(confirmed_sha.len(), 64);
        assert_eq!(indeterminate.classification, "indeterminate");
        assert!(indeterminate.diagnostic_reason.is_some());

        // 4. 删除端身份复核：错误哈希、损坏文件、v2 备份、路径穿越一律拒绝
        let v2_sha = compute_file_sha256_hex(&v2_bak).unwrap();
        let broken_sha = compute_file_sha256_hex(&broken_bak).unwrap();
        assert!(shred_legacy_backup_in_dir(&dir, "../evil.bak", &confirmed_sha).is_err());
        assert!(shred_legacy_backup_in_dir(&dir, legacy_name, &"0".repeat(64)).is_err());
        assert!(shred_legacy_backup_in_dir(&dir, broken_name, &broken_sha).is_err());
        assert!(shred_legacy_backup_in_dir(&dir, v2_name, &v2_sha).is_err());
        assert!(v2_bak.exists() && broken_bak.exists());

        // 5. 仅已确认旧版且哈希匹配时允许执行文件级覆写删除
        assert!(shred_legacy_backup_in_dir(&dir, legacy_name, &confirmed_sha).unwrap());
        assert!(!legacy_bak.exists());

        // 此时仅剩无法判断文件 -> 整体状态应转为 indeterminate（绝不报 none_found）
        let report2 = scan_legacy_backups_in_dir(&dir);
        assert_eq!(report2.status, "indeterminate");

        // 无清理证明的 v2 备份仍应提示待核验。
        std::fs::remove_file(&broken_bak).unwrap();
        let report3 = scan_legacy_backups_in_dir(&dir);
        assert_eq!(report3.status, "indeterminate");
        assert_eq!(report3.items.len(), 1);

        // 只有已完成清理并记录版本的备份才从待核验列表移除。
        let verified = dir.join(v2_name);
        let conn = open_connection(&verified).unwrap();
        drop(conn);
        let report4 = scan_legacy_backups_in_dir(&dir);
        assert_eq!(report4.status, "none_found");
        assert!(report4.items.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn batch_import_preserves_manual_china_world_and_existing_cities() {
        let db = temp_db_path("import_preserve");
        let mut conn = open_connection(&db).unwrap();

        // 1. 预置手填的全球「中国」记录（状态为 wishlist，带完整手填次数、日期、城市与备注）
        upsert_world_checkin_in_conn(
            &conn,
            DEFAULT_PROFILE_ID,
            UpsertWorldCountryCheckinInput {
                iso_code: "CN".into(),
                name_zh: "中国".into(),
                name_en: "China".into(),
                continent: "亚洲".into(),
                status: "wishlist".into(),
                visit_count: Some(7),
                visited_cities: Some("北京、成都".into()),
                first_visited_on: Some("2020-01-01".into()),
                last_visited_on: Some("2025-10-01".into()),
                notes: Some("手填中国资料不可被覆盖".into()),
            },
        )
        .unwrap();

        // 2. 预置一条已手填的国内城市（深圳市）
        upsert_china_checkin_in_conn(
            &conn,
            DEFAULT_PROFILE_ID,
            UpsertChinaCityCheckinInput {
                adcode: "440300".into(),
                city_name: "深圳市".into(),
                province_code: "440000".into(),
                province_name: "广东省".into(),
                status: "visited".into(),
                visit_count: Some(5),
                first_visited_on: Some("2023-06-01".into()),
                last_visited_on: Some("2026-03-01".into()),
                notes: Some("手填深圳备注不可被覆盖".into()),
            },
        )
        .unwrap();

        let template_items = vec![
            UpsertChinaCityCheckinInput {
                adcode: "440300".into(),
                city_name: "深圳市".into(),
                province_code: "440000".into(),
                province_name: "广东省".into(),
                status: "visited".into(),
                visit_count: Some(1),
                first_visited_on: Some("2026-03-01".into()),
                last_visited_on: None,
                notes: Some("模板默认深圳备注".into()),
            },
            UpsertChinaCityCheckinInput {
                adcode: "310000".into(),
                city_name: "上海市".into(),
                province_code: "310000".into(),
                province_name: "上海市".into(),
                status: "visited".into(),
                visit_count: Some(1),
                first_visited_on: Some("2025-12-01".into()),
                last_visited_on: None,
                notes: Some("模板默认上海备注".into()),
            },
        ];

        // 首次导入：只新增缺失的上海市，深圳市与全球中国记录均保留手填资料，中国状态升级为 visited
        let inserted = batch_import_china_in_conn(&mut conn, DEFAULT_PROFILE_ID, template_items.clone(), true).unwrap();
        assert_eq!(inserted, 1, "只应新增缺失的上海市，不应覆盖已有深圳市");

        let china_list = list_china_checkins(&conn, DEFAULT_PROFILE_ID).unwrap();
        assert_eq!(china_list.len(), 2);
        let sz = china_list.iter().find(|c| c.adcode == "440300").unwrap();
        assert_eq!(sz.visit_count, 5);
        assert_eq!(sz.first_visited_on.as_deref(), Some("2023-06-01"));
        assert_eq!(sz.notes.as_deref(), Some("手填深圳备注不可被覆盖"));
        let sh = china_list.iter().find(|c| c.adcode == "310000").unwrap();
        assert_eq!(sh.notes.as_deref(), Some("模板默认上海备注"));

        let world_list = list_world_checkins(&conn, DEFAULT_PROFILE_ID).unwrap();
        let cn = world_list.iter().find(|w| w.iso_code == "CN").unwrap();
        assert_eq!(cn.status, "visited", "已有中国记录应仅更新点亮状态为 visited");
        assert_eq!(cn.visit_count, 7, "手填中国访问次数不得被覆盖");
        assert_eq!(cn.visited_cities.as_deref(), Some("北京、成都"), "手填城市名单不得被覆盖");
        assert_eq!(cn.first_visited_on.as_deref(), Some("2020-01-01"));
        assert_eq!(cn.last_visited_on.as_deref(), Some("2025-10-01"));
        assert_eq!(cn.notes.as_deref(), Some("手填中国资料不可被覆盖"));

        // 重复导入：新增 0 条，用户所有手填资料仍完好无损
        let inserted_again = batch_import_china_in_conn(&mut conn, DEFAULT_PROFILE_ID, template_items, true).unwrap();
        assert_eq!(inserted_again, 0);
        let cn_after = list_world_checkins(&conn, DEFAULT_PROFILE_ID)
            .unwrap()
            .into_iter()
            .find(|w| w.iso_code == "CN")
            .unwrap();
        assert_eq!(cn_after.visit_count, 7);
        assert_eq!(cn_after.notes.as_deref(), Some("手填中国资料不可被覆盖"));

        drop(conn);
        let _ = std::fs::remove_dir_all(db.parent().unwrap());
    }

    #[test]
    fn corrupted_single_document_isolated_during_v4_migration_without_blocking_others() {
        let db = temp_db_path("bad_cipher_isolated");
        let bad_passport_cipher = "dpapi:v2:CORRUPTED_PASSPORT_CIPHER_BYTES";
        let bad_visa_cipher = "dpapi:v2:CORRUPTED_VISA_CIPHER_BYTES";
        let residual_secret = "OLD_RESIDUAL_PLAINTEXT_9182";

        // 1. 构造旧版无 v4 标记且不含 needs_recovery 列的数据库：
        //    账号 A 有 1 条坏密文护照 + 1 条正常护照 + 1 条坏密文签证；账号 B 有 1 条正常护照 + 1 条正常签证
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute_batch(
                "
                PRAGMA journal_mode = DELETE;
                PRAGMA secure_delete = OFF;
                CREATE TABLE travel_passports (id TEXT PRIMARY KEY, document_number TEXT NOT NULL);
                CREATE TABLE travel_meta_v2 (profile_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (profile_id, key));
                CREATE TABLE travel_passports_v2 (
                    id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, document_type TEXT NOT NULL,
                    issuing_country TEXT NOT NULL, issuing_country_code TEXT NOT NULL,
                    document_number_enc TEXT NOT NULL, document_number_masked TEXT NOT NULL,
                    document_number_tail TEXT NOT NULL, holder_name_zh TEXT NOT NULL, holder_name_en TEXT,
                    issue_date TEXT NOT NULL, expiry_date TEXT NOT NULL, issue_place TEXT,
                    is_primary INTEGER NOT NULL DEFAULT 0, notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                CREATE TABLE travel_visas_v2 (
                    id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, passport_id TEXT,
                    country_name TEXT NOT NULL, country_iso_code TEXT NOT NULL, visa_category TEXT NOT NULL,
                    entry_type TEXT NOT NULL, visa_number_enc TEXT, visa_number_masked TEXT,
                    issue_date TEXT NOT NULL, expiry_date TEXT NOT NULL, max_stay_days INTEGER,
                    status TEXT NOT NULL DEFAULT 'active', notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                ",
            )
            .unwrap();
            conn.execute("INSERT INTO travel_passports VALUES ('legacy-row', ?1)", params![residual_secret]).unwrap();
            conn.execute_batch("DROP TABLE travel_passports;").unwrap();

            let good_a_enc = dpapi::encrypt_secret("EA8899001", "passport", DEFAULT_PROFILE_ID, "p-good-a").unwrap();
            let good_b_enc = dpapi::encrypt_secret("EB7766554", "passport", "user-b", "p-good-b").unwrap();
            let good_visa_b_enc = dpapi::encrypt_secret("JP66554433", "visa", "user-b", "v-good-b").unwrap();

            // 坏密文护照（带旧遮罩与旧尾号）
            conn.execute(
                "INSERT INTO travel_passports_v2 VALUES ('p-bad-a','local','ordinary_passport','中国','CN',?1,'BAD***99','999','坏密文护照',NULL,'2024-01-01','2034-01-01',NULL,0,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                params![bad_passport_cipher],
            ).unwrap();
            // 账号 A 正常护照
            conn.execute(
                "INSERT INTO travel_passports_v2 VALUES ('p-good-a','local','ordinary_passport','中国','CN',?1,'EA8***01','001','正常护照A',NULL,'2024-01-01','2034-01-01',NULL,1,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                params![good_a_enc],
            ).unwrap();
            // 账号 B 正常护照
            conn.execute(
                "INSERT INTO travel_passports_v2 VALUES ('p-good-b','user-b','ordinary_passport','中国','CN',?1,'EB7***54','554','正常护照B',NULL,'2024-01-01','2034-01-01',NULL,1,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                params![good_b_enc],
            ).unwrap();
            // 账号 A 坏密文签证
            conn.execute(
                "INSERT INTO travel_visas_v2 VALUES ('v-bad-a','local',NULL,'日本','JP','tourist','multiple',?1,'VS1***88','2026-01-01','2029-01-01',30,'active',NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                params![bad_visa_cipher],
            ).unwrap();
            // 账号 B 正常签证
            conn.execute(
                "INSERT INTO travel_visas_v2 VALUES ('v-good-b','user-b','p-good-b','新加坡','SG','tourist','multiple',?1,'JP6***33','2026-01-01','2029-01-01',30,'active',NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                params![good_visa_b_enc],
            ).unwrap();
        }

        // 2. 打开数据库触发 v4 迁移：单条坏密文不得中断迁移与全库清理
        let (mut conn, scrub) = open_connection_with_mode(&db, true).unwrap();
        assert!(!scrub.pending, "单条坏密文不得导致全库卡在 legacy_scrub_pending");
        assert_eq!(scrub.verified_version.as_deref(), Some(CURRENT_SCRUB_VERIFIED_VERSION));

        // 3. 核对坏密文条目：原密文保留、旧遮罩与尾号已清掉、单独标记 needs_recovery=true
        let stored_bad_p: (String, String, String, i64) = conn
            .query_row(
                "SELECT document_number_enc, document_number_masked, document_number_tail, needs_recovery
                 FROM travel_passports_v2 WHERE id = 'p-bad-a'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(stored_bad_p.0, bad_passport_cipher, "问题条目的原密文必须保留");
        assert_eq!(stored_bad_p.1, MASK_NEEDS_RECOVERY, "旧遮罩必须清除");
        assert_eq!(stored_bad_p.2, "", "旧尾号必须清空");
        assert_eq!(stored_bad_p.3, 1, "问题条目必须单独标记 needs_recovery=1");

        let stored_bad_v: (Option<String>, Option<String>, i64) = conn
            .query_row(
                "SELECT visa_number_enc, visa_number_masked, needs_recovery
                 FROM travel_visas_v2 WHERE id = 'v-bad-a'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(stored_bad_v.0.as_deref(), Some(bad_visa_cipher));
        assert_eq!(stored_bad_v.1, None);
        assert_eq!(stored_bad_v.2, 1);

        // 4. 账号 A 与账号 B 的其他正常证件均恢复正常读写、解密与新增
        let list_a = list_passports(&conn, DEFAULT_PROFILE_ID).unwrap();
        assert_eq!(list_a.len(), 2);
        assert!(list_a.iter().find(|p| p.id == "p-bad-a").unwrap().needs_recovery);
        assert!(!list_a.iter().find(|p| p.id == "p-good-a").unwrap().needs_recovery);
        assert_eq!(reveal_passport_number_in_conn(&conn, DEFAULT_PROFILE_ID, "p-good-a").unwrap(), "EA8899001");
        assert!(reveal_passport_number_in_conn(&conn, DEFAULT_PROFILE_ID, "p-bad-a").is_err());

        let list_b = list_passports(&conn, "user-b").unwrap();
        assert_eq!(list_b.len(), 1);
        assert!(!list_b[0].needs_recovery);
        assert_eq!(reveal_passport_number_in_conn(&conn, "user-b", "p-good-b").unwrap(), "EB7766554");
        assert_eq!(reveal_visa_number_in_conn(&conn, "user-b", "v-good-b").unwrap().as_deref(), Some("JP66554433"));

        // 新增正常证件不被阻断
        let newly_added = save_passport_in_conn(
            &mut conn,
            "user-b",
            SavePassportInput {
                id: None,
                document_type: "hk_macao_pass".into(),
                issuing_country: "中国".into(),
                issuing_country_code: "CN".into(),
                document_number: Some("C99887766".into()),
                holder_name_zh: "账号B新增".into(),
                holder_name_en: None,
                issue_date: "2024-01-01".into(),
                expiry_date: "2034-01-01".into(),
                issue_place: None,
                is_primary: Some(false),
                notes: None,
            },
        )
        .unwrap();
        assert!(!newly_added.needs_recovery);

        // 编辑问题条目重填新号码后恢复正常
        let recovered = save_passport_in_conn(
            &mut conn,
            DEFAULT_PROFILE_ID,
            SavePassportInput {
                id: Some("p-bad-a".into()),
                document_type: "ordinary_passport".into(),
                issuing_country: "中国".into(),
                issuing_country_code: "CN".into(),
                document_number: Some("ER1234567".into()),
                holder_name_zh: "已恢复护照".into(),
                holder_name_en: None,
                issue_date: "2024-01-01".into(),
                expiry_date: "2034-01-01".into(),
                issue_place: None,
                is_primary: Some(false),
                notes: None,
            },
        )
        .unwrap();
        assert!(!recovered.needs_recovery);
        assert_eq!(reveal_passport_number_in_conn(&conn, DEFAULT_PROFILE_ID, "p-bad-a").unwrap(), "ER1234567");

        // 5. 确认 VACUUM + WAL 清理已实证擦除旧页残片
        drop(conn);
        let db_bytes = std::fs::read(&db).unwrap();
        assert!(!contains_subslice(&db_bytes, residual_secret.as_bytes()));
        let _ = std::fs::remove_dir_all(db.parent().unwrap());
    }

    #[tokio::test]
    async fn reverify_rejection_immediately_revokes_cache_without_revoking_switched_account() {
        use std::sync::{Arc, Mutex};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        // 可控响应模式：支持按令牌动态切换 200 / 401 / 503 与延迟
        let alpha_behavior: Arc<Mutex<(u64, &'static str, &'static str)>> =
            Arc::new(Mutex::new((0, "200 OK", r#"{"id":"user-alpha-uuid"}"#)));
        let alpha_for_server = Arc::clone(&alpha_behavior);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let alpha_cfg = Arc::clone(&alpha_for_server);
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let (delay_ms, status, body) = if req.contains("Bearer token-alpha") {
                        *alpha_cfg.lock().unwrap()
                    } else if req.contains("Bearer token-beta") {
                        (0u64, "200 OK", r#"{"id":"user-beta-uuid"}"#)
                    } else {
                        (0u64, "401 Unauthorized", r#"{"error":"invalid"}"#)
                    };
                    if delay_ms > 0 {
                        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    }
                    let resp = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                });
            }
        });

        let state = Arc::new(TravelSessionState::with_endpoint_override(
            format!("http://{}/auth/v1", addr),
            "test-anon-key".to_string(),
        ));

        // 场景 1：解密复验收到明确 401 拒绝后，必须立即撤销缓存，普通读写不得继续沿用 900s 缓存
        let bound_a = state.bind_session(Some("token-alpha".into())).await.unwrap();
        state.rewind_verified_at_for_test(Duration::from_secs(350)).await; // >300s (解密复验), <900s (普通读写)
        *alpha_behavior.lock().unwrap() = (0, "401 Unauthorized", r#"{"error":"revoked"}"#);

        assert!(
            state
                .resolve_authorized_profile(Some("user-alpha-uuid"), Some("token-alpha"), Some(bound_a.session_epoch), true)
                .await
                .is_err(),
            "解密复验收到 401 必须拒绝"
        );
        assert!(
            state
                .resolve_authorized_profile(Some("user-alpha-uuid"), Some("token-alpha"), Some(bound_a.session_epoch), false)
                .await
                .is_err(),
            "明确拒绝凭据后，普通读写严禁继续沿用缓存会话！"
        );
        assert!(
            state.current_epoch() > bound_a.session_epoch,
            "明确拒绝凭据撤销缓存时必须递增会话世代"
        );

        // 场景 2：临时 503 服务故障仅拒绝本次强复验，不误撤销处于普通读写缓存窗口内的有效会话
        *alpha_behavior.lock().unwrap() = (0, "200 OK", r#"{"id":"user-alpha-uuid"}"#);
        let bound_a2 = state.bind_session(Some("token-alpha".into())).await.unwrap();
        state.rewind_verified_at_for_test(Duration::from_secs(350)).await;
        *alpha_behavior.lock().unwrap() = (0, "503 Service Unavailable", r#"{"error":"temporary outage"}"#);

        assert!(
            state
                .resolve_authorized_profile(Some("user-alpha-uuid"), Some("token-alpha"), Some(bound_a2.session_epoch), true)
                .await
                .is_err(),
            "临时 503 时强复验应报错"
        );
        let regular_ok = state
            .resolve_authorized_profile(Some("user-alpha-uuid"), Some("token-alpha"), Some(bound_a2.session_epoch), false)
            .await;
        assert!(
            regular_ok.is_ok(),
            "临时 503 故障不得误撤缓存中的已验签会话"
        );

        // 场景 3：慢速 401 复验返回前已切号到账号 B，迟到的 401 绝不可撤销刚切换的新账号 B！
        *alpha_behavior.lock().unwrap() = (0, "200 OK", r#"{"id":"user-alpha-uuid"}"#);
        let bound_a3 = state.bind_session(Some("token-alpha".into())).await.unwrap();
        state.rewind_verified_at_for_test(Duration::from_secs(350)).await;
        *alpha_behavior.lock().unwrap() = (260, "401 Unauthorized", r#"{"error":"revoked"}"#);

        let state_slow = Arc::clone(&state);
        let slow_epoch = bound_a3.session_epoch;
        let slow_reverify = tokio::spawn(async move {
            state_slow
                .resolve_authorized_profile(Some("user-alpha-uuid"), Some("token-alpha"), Some(slow_epoch), true)
                .await
        });
        tokio::time::sleep(Duration::from_millis(50)).await;

        let bound_b = state.bind_session(Some("token-beta".into())).await.unwrap();
        assert_eq!(bound_b.active_profile_id, "user-beta-uuid");

        // 等待旧账号 A 的慢 401 返回
        assert!(slow_reverify.await.unwrap().is_err());

        // 核验新账号 B 的会话与世代完全未受污染
        assert_eq!(state.current_epoch(), bound_b.session_epoch);
        let b_regular = state
            .resolve_authorized_profile(Some("user-beta-uuid"), Some("token-beta"), Some(bound_b.session_epoch), false)
            .await
            .unwrap();
        assert_eq!(b_regular.profile_id, "user-beta-uuid");
        let b_reveal = state
            .resolve_authorized_profile(Some("user-beta-uuid"), Some("token-beta"), Some(bound_b.session_epoch), true)
            .await
            .unwrap();
        assert_eq!(b_reveal.profile_id, "user-beta-uuid");

        server_handle.abort();
    }

    #[test]
    fn travel_db_open_refuses_creating_empty_db_during_recovery_lock() {
        let root = std::env::temp_dir().join(format!("ph_travel_lock_guard_{}", Uuid::new_v4()));
        let db_dir = root.join("com.personalhub.desktop");
        let app_dir = root.join("Personal Hub");
        std::fs::create_dir_all(&db_dir).unwrap();
        std::fs::create_dir_all(&app_dir).unwrap();

        let db_file = db_dir.join("travel-footprint.sqlite3");
        // 模拟回滚移走旧库后中断：原库暂不存在，但 recovery lock 与 rollback-state.json 均存在
        std::fs::write(
            db_dir.join(crate::recovery_guard::RECOVERY_LOCK_FILE),
            r#"{"version":1,"id":"test-rollback","mode":"rolling_back"}"#,
        )
        .unwrap();
        std::fs::write(
            app_dir.join(crate::recovery_guard::ROLLBACK_JOURNAL_FILE),
            r#"{"id":"test-rollback"}"#,
        )
        .unwrap();

        let err = open_connection(&db_file);
        assert!(err.is_err(), "恢复锁存在期间必须拒绝打开旅行数据库");
        assert!(
            !db_file.exists(),
            "被恢复锁拦截时绝不能创建空 travel-footprint.sqlite3 挡住后续恢复！"
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
