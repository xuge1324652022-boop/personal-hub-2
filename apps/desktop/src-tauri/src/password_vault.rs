// Personal Hub 2.0 - 密码库 (Password Vault) 模块
// 安全基线准则：
// 1. 新凭据经 AES-GCM 加密后写入 Windows 凭据管理器，旧条目在验证后迁移；
// 2. 密码明文绝不进入 SQLite 数据库、云同步载荷、本地备份文件、运行日志、AI 对话或 Agent 上下文；
// 3. 读取和复制密码必须由后端严格验证解锁状态与超时滑动窗口；
// 4. 支持启动、切换账号和空闲超时后自动锁定；
// 5. 支持原子更新：写入系统凭据失败时旧值与旧元数据完整保留；

use aes_gcm::{Aes256Gcm, Nonce, KeyInit, aead::{Aead, Payload, OsRng, rand_core::RngCore}};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use zeroize::Zeroizing;
#[cfg(not(test))]
use crate::credentials::wincred;

#[cfg(test)]
mod wincred {
  use std::{cell::RefCell, collections::HashMap};
  thread_local! { static STORE: RefCell<HashMap<String,String>> = RefCell::new(HashMap::new()); }
  pub fn write_credential(id:&str, value:&str) -> Result<(),String> {
    if value.len() > 2560 { return Err("credential limit".into()); }
    STORE.with(|s| s.borrow_mut().insert(id.into(),value.into()));
    Ok(())
  }
  pub fn read_credential(id:&str) -> Result<Option<String>,String> {
    Ok(STORE.with(|s| s.borrow().get(id).cloned()))
  }
  pub fn delete_credential(id:&str) -> Result<(),String> {
    STORE.with(|s| s.borrow_mut().remove(id));
    Ok(())
  }
}
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use argon2::{password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString}, Argon2};
use subtle::ConstantTimeEq;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, State};
use tokio::sync::RwLock;

const EMAIL_UNLOCK_MARKER: &str = "email-otp-v1";
const EMAIL_CODE_TIMEOUT: Duration = Duration::from_secs(300);
const EMAIL_RESEND_DELAY: Duration = Duration::from_secs(60);
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct EmailUnlockSession {
  profile_id: String,
  verified_at: i64,
  lock_at: i64,
}

impl EmailUnlockSession {
  fn new(profile_id: String, now: i64) -> Self {
    let offset = (uuid::Uuid::new_v4().as_u128() as u64 % (DAY_MS as u64 + 1)) as i64;
    Self { profile_id, verified_at: now, lock_at: now + 6 * DAY_MS + offset }
  }

  fn is_valid(&self, now: i64) -> bool {
    let duration = self.lock_at.checked_sub(self.verified_at);
    duration.is_some_and(|ms| (6 * DAY_MS..=7 * DAY_MS).contains(&ms))
      && (self.verified_at..self.lock_at).contains(&now)
  }
}

const VAULT_DB_FILENAME: &str = "password-vault.sqlite3";
const DEFAULT_AUTO_LOCK_TIMEOUT_SECS: u64 = 300; // 默认 5 分钟空闲自动锁定

fn current_time_millis() -> i64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .unwrap_or_default()
    .as_millis() as i64
}

// ================= 数据结构定义 =================

fn default_category() -> String {
  "web".to_string()
}

struct VaultItemMetadata<'a> {
  title: &'a str,
  url: &'a str,
  username: &'a str,
  notes: &'a str,
  category: &'a str,
  is_favorite: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultItemSummary {
  pub id: String,
  pub profile_id: String,
  pub title: String,
  pub url: String,
  pub username: String,
  pub notes: String,
  #[serde(default = "default_category")]
  pub category: String,
  #[serde(default)]
  pub is_favorite: bool,
  pub created_at: i64,
  pub updated_at: i64,
  // 显式声明：绝无 password 字段，物理绝缘！
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultSecurityIssue {
  pub item_id: String,
  pub title: String,
  pub issue_type: String, // "weak", "reused", "stale"
  pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultSecurityAudit {
  pub total_items: usize,
  pub weak_password_count: usize,
  pub reused_password_count: usize,
  pub stale_password_count: usize,
  pub health_score: u32,
  pub health_grade: String,
  pub issues: Vec<VaultSecurityIssue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultStatus {
  pub is_locked: bool,
  pub has_master_password: bool,
  pub uses_email_verification: bool,
  pub item_count: usize,
  pub active_profile_id: String,
  pub auto_lock_timeout_secs: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveVaultItemRequest {
  pub id: Option<String>,
  pub title: String,
  pub url: Option<String>,
  pub username: String,
  pub password: String,
  pub notes: Option<String>,
  pub category: Option<String>,
  pub is_favorite: Option<bool>,
}

#[derive(Default, Serialize)]
pub struct VaultImportResult {
  pub added: usize,
  pub skipped: usize,
  pub failed_rows: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PasswordGeneratorOptions {
  pub length: Option<usize>,
  pub include_uppercase: Option<bool>,
  pub include_lowercase: Option<bool>,
  pub include_numbers: Option<bool>,
  pub include_symbols: Option<bool>,
  pub exclude_similar: Option<bool>,
}

// ================= Windows 剪贴板安全适配 =================

#[cfg(target_os = "windows")]
mod clipboard {
  use std::{ffi::c_void, ptr::null_mut, sync::Mutex, time::Duration};

  static LAST_COPY: Mutex<Option<[u8; 16]>> = Mutex::new(None);

  #[link(name = "user32")]
  unsafe extern "system" {
    fn OpenClipboard(hwnd: *mut c_void) -> i32;
    fn CloseClipboard() -> i32;
    fn EmptyClipboard() -> i32;
    fn SetClipboardData(format: u32, h_mem: *mut c_void) -> *mut c_void;
    fn GetClipboardData(format: u32) -> *mut c_void;
    fn RegisterClipboardFormatW(name: *const u16) -> u32;
  }

  #[link(name = "kernel32")]
  unsafe extern "system" {
    fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
    fn GlobalLock(h_mem: *mut c_void) -> *mut c_void;
    fn GlobalUnlock(h_mem: *mut c_void) -> i32;
    fn GlobalFree(h_mem: *mut c_void) -> *mut c_void;
    fn GlobalSize(h_mem: *mut c_void) -> usize;
  }

  fn set_data(format: u32, bytes: &[u8]) -> Result<(), String> {
    unsafe {
      let mem = GlobalAlloc(0x0002, bytes.len());
      if mem.is_null() {
        return Err("无法分配剪贴板内存".into());
      }
      let ptr = GlobalLock(mem);
      if ptr.is_null() {
        GlobalFree(mem);
        return Err("无法锁定剪贴板内存".into());
      }
      std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr.cast(), bytes.len());
      GlobalUnlock(mem);
      if SetClipboardData(format, mem).is_null() {
        GlobalFree(mem);
        return Err("写入系统剪贴板失败".into());
      }
    }
    Ok(())
  }

  fn token_format() -> u32 {
    let name = "PersonalHubVaultCopyId".encode_utf16().chain([0]).collect::<Vec<_>>();
    unsafe { RegisterClipboardFormatW(name.as_ptr()) }
  }

  pub fn copy(text: &str, owner: usize) -> Result<(), String> {
    if text.contains('\0') {
      return Err("此密码包含系统剪贴板不支持的空字符".into());
    }
    let utf16 = text.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect::<Vec<_>>();
    let token = *uuid::Uuid::new_v4().as_bytes();
    unsafe {
      if OpenClipboard(owner as *mut c_void) == 0 {
        return Err("系统剪贴板暂不可用，请重试".into());
      }
      let result: Result<(), String> = (|| {
        if EmptyClipboard() == 0 {
          return Err("无法清空系统剪贴板".into());
        }
        for name in ["CanIncludeInClipboardHistory", "CanUploadToCloudClipboard"] {
          let wide = name.encode_utf16().chain([0]).collect::<Vec<_>>();
          let format = RegisterClipboardFormatW(wide.as_ptr());
          if format == 0 {
            return Err("无法设置密码的剪贴板保护标记".into());
          }
          set_data(format, &0u32.to_le_bytes())?;
        }
        let format = token_format();
        if format == 0 {
          return Err("无法设置密码的复制标记".into());
        }
        set_data(format, &token)?;
        set_data(13, &utf16)

      })();
      CloseClipboard();
      result?
    }
    *crate::lock_unpoisoned(&LAST_COPY) = Some(token);
    tauri::async_runtime::spawn(async move {
      tokio::time::sleep(Duration::from_secs(20)).await;
      for _ in 0..20 {
        if clear_if_current(token) {
          break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
      }
    });
    Ok(())
  }

  fn clear_if_current(token: [u8; 16]) -> bool {
    let format = token_format();
    if format == 0 {
      return false;
    }
    let done = unsafe {
      if OpenClipboard(null_mut()) == 0 {
        return false;
      }
      // Verification and clearing share one clipboard lock.
      let handle = GetClipboardData(format);
      let is_owned = if !handle.is_null() && GlobalSize(handle) >= token.len() {
        let ptr = GlobalLock(handle);
        if ptr.is_null() {
          CloseClipboard();
          return false;
        }
        let matches = std::slice::from_raw_parts(ptr.cast::<u8>(), token.len()) == token;
        GlobalUnlock(handle);
        matches
      } else {
        false
      };
      let cleared = !is_owned || EmptyClipboard() != 0;
      CloseClipboard();
      cleared
    };
    if done {
      let mut last_copy = crate::lock_unpoisoned(&LAST_COPY);
      if *last_copy == Some(token) {
        *last_copy = None;
      }
    }
    done
  }

  pub fn clear_owned() {
    let token = *crate::lock_unpoisoned(&LAST_COPY);
    if let Some(token) = token {
      clear_if_current(token);
    }
  }
}

pub fn clear_vault_clipboard() {
  #[cfg(target_os = "windows")]
  clipboard::clear_owned();
}

// The legacy verifier is retained only to upgrade existing vaults after successful authentication.
fn legacy_master_hash(password: &str, salt: &str) -> String {
  let mut hasher = Sha256::new();
  hasher.update(b"PersonalHub:Vault:Master:");
  hasher.update(salt.as_bytes());
  hasher.update(b":");
  hasher.update(password.as_bytes());
  let result = hasher.finalize();
  format!("{:x}", result)
}

fn hash_master_password(password: &str) -> Result<String, String> {
  let salt = SaltString::encode_b64(uuid::Uuid::new_v4().as_bytes())
    .map_err(|_| "无法生成主密码盐".to_string())?;
  Argon2::default()
    .hash_password(password.as_bytes(), &salt)
    .map(|hash| hash.to_string())
    .map_err(|_| "无法派生主密码校验值".to_string())
}

// ================= SQLite 本地元数据仓储 =================

type VaultKey = Zeroizing<[u8; 32]>;

fn master_key(password: &str, profile: &str, hash: &str) -> Result<VaultKey, String> {
  // Domain separation: the stored verifier is never the encryption key.
  let parsed = PasswordHash::new(hash).map_err(|_| "无效主密码参数")?;
  let salt = parsed.salt.ok_or("缺少密码盐")?;
  let context = Sha256::digest(format!("PersonalHub/v2/{profile}/{salt}").as_bytes());
  let mut key = Zeroizing::new([0u8;32]);
  Argon2::default().hash_password_into(password.as_bytes(), &context, &mut *key)
    .map_err(|_| "主密码密钥派生失败")?;
  Ok(key)
}

fn email_key(profile: &str, allow_new: bool) -> Result<VaultKey, String> {
  let target = crate::cloud_server::credential(&format!("PersonalHub:EmailVaultKey:v2:{profile}"));
  let mut key = Zeroizing::new([0u8;32]);
  if let Some(raw) = wincred::read_credential(&target)? {
    let decoded = Zeroizing::new(B64.decode(Zeroizing::new(raw).as_bytes()).map_err(|_| "无效的设备密钥")?);
    if decoded.len() != 32 { return Err("设备密钥无效".into()); }
    key.copy_from_slice(&decoded);
  } else {
    if !allow_new { return Err("本机密钥缺失，已保留原凭据，请恢复系统凭据备份".into()); }
    OsRng.try_fill_bytes(&mut *key).map_err(|_| "无法生成设备密钥")?;
    wincred::write_credential(&target, &Zeroizing::new(B64.encode(&*key)))?;
  }
  Ok(key)
}

const MAX_SECRET_BYTES: usize = 2560;

// Keep V2 single-blob targets readable. A long ciphertext is split only after
// encryption, so both fragments are authenticated by the same GCM tag.
fn erase_secret(target: &str) -> Result<(),String> {
  wincred::delete_credential(target)?;
  if target.starts_with("PersonalHub:VaultV2:") {
    wincred::delete_credential(&format!("{target}:part2"))?;
  }
  Ok(())
}

fn write_ciphertext(target:&str, value:&str) -> Result<(),String> {
  if value.len() <= 2560 { return wincred::write_credential(target,value); }
  let (head,tail) = value.split_at(2400);
  let suffix = format!("{target}:part2");
  wincred::write_credential(&suffix,tail)?;
  if let Err(err) = wincred::write_credential(target,&format!("split:{head}")) {
    let _ = wincred::delete_credential(&suffix);
    return Err(err);
  }
  Ok(())
}

fn open_secret(key: &VaultKey, profile: &str, id: &str, target: &str) -> Result<String,String> {
  if !target.starts_with(&format!("PersonalHub:VaultV2:{profile}:{id}:")) {
    return Err("凭据与当前条目不匹配".into());
  }
  let value = wincred::read_credential(target)?.ok_or("本机缺少密码条目")?;
  let value = match value.strip_prefix("split:") {
    Some(head) => {
      let tail = wincred::read_credential(&format!("{target}:part2"))?.ok_or("凭据分片缺失")?;
      format!("{head}{tail}")
    }
    None => value,
  };
  let bytes = B64.decode(value).map_err(|_| "凭据编码无效")?;
  if bytes.len() < 28 { return Err("凭据不完整".into()); }
  let plain = Aes256Gcm::new((&**key).into()).decrypt(Nonce::from_slice(&bytes[..12]),
    Payload { msg: &bytes[12..], aad: target.as_bytes() }).map_err(|_| "凭据认证失败")?;
  String::from_utf8(plain).map_err(|_| "密码编码无效".into())
}

fn stage_secret(key: &VaultKey, profile: &str, id: &str, secret: &str) -> Result<String,String> {
  if secret.len() > MAX_SECRET_BYTES { return Err("密码不得超过 2560 个 UTF-8 字节".into()); }
  let target = format!("PersonalHub:VaultV2:{profile}:{id}:{}", uuid::Uuid::new_v4());
  let mut nonce = [0u8;12];
  OsRng.try_fill_bytes(&mut nonce).map_err(|_| "无法生成随机数")?;
  let encrypted = Aes256Gcm::new((&**key).into()).encrypt(Nonce::from_slice(&nonce),
    Payload { msg: secret.as_bytes(), aad: target.as_bytes() }).map_err(|_| "凭据加密失败")?;
  let value = B64.encode([nonce.as_slice(), &encrypted].concat());
  write_ciphertext(&target, &value)?;
  if !open_secret(key, profile, id, &target).map(Zeroizing::new).is_ok_and(|v| v.as_str() == secret) {
    let _ = erase_secret(&target);
    return Err("加密写入回读失败，未更换原凭据".into());
  }
  Ok(target)
}

const VAULT_MIGRATIONS: &[(i64, &str, &str)] = &[
      (
        1,
        "0001_init_vault",
        "CREATE TABLE IF NOT EXISTS vault_settings (
           profile_id TEXT PRIMARY KEY NOT NULL,
           master_key_hash TEXT NOT NULL,
           master_key_salt TEXT NOT NULL,
           auto_lock_timeout_secs INTEGER NOT NULL DEFAULT 300,
           updated_at INTEGER NOT NULL
         );

         CREATE TABLE IF NOT EXISTS vault_items (
           id TEXT PRIMARY KEY NOT NULL,
           profile_id TEXT NOT NULL,
           title TEXT NOT NULL,
           url TEXT NOT NULL DEFAULT '',
           username TEXT NOT NULL DEFAULT '',
           notes TEXT NOT NULL DEFAULT '',
           credential_target TEXT NOT NULL,
           created_at INTEGER NOT NULL,
           updated_at INTEGER NOT NULL
         );

         CREATE INDEX IF NOT EXISTS idx_vault_items_profile ON vault_items(profile_id, updated_at DESC);
         CREATE INDEX IF NOT EXISTS idx_vault_items_search ON vault_items(profile_id, title, username, url);",
      ),
      (
        2,
        "0002_categories_and_favorites",
        "ALTER TABLE vault_items ADD COLUMN category TEXT NOT NULL DEFAULT 'web';
         ALTER TABLE vault_items ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0;
         CREATE INDEX IF NOT EXISTS idx_vault_items_category ON vault_items(profile_id, category);
         CREATE INDEX IF NOT EXISTS idx_vault_items_fav ON vault_items(profile_id, is_favorite);",
      ),
    ];

pub struct VaultRepository {
  db_path: PathBuf,
}

impl VaultRepository {
  pub fn open(db_path: PathBuf) -> Result<Self, String> {
    let repo = Self { db_path };
    let mut conn = repo.open_connection()?;
    Self::run_migrations(&mut conn)?;
    Ok(repo)
  }

  pub fn open_for_app(app: &AppHandle) -> Result<Self, String> {
    Self::open(crate::db_support::workbench_database_path(app, "PH_VAULT_DB_DIR", VAULT_DB_FILENAME)?)
  }

  pub fn open_connection(&self) -> Result<Connection, String> {
    crate::db_support::open_database_connection(&self.db_path, "密码库", true)
  }

  fn run_migrations(conn: &mut Connection) -> Result<(), String> {
    crate::db_support::apply_recorded_migrations(conn, "_vault_migrations", VAULT_MIGRATIONS, current_time_millis)
  }

  pub fn get_settings(&self, profile_id: &str) -> Result<Option<(String, String, u64)>, String> {
    let conn = self.open_connection()?;
    let row = conn
      .query_row(
        "SELECT master_key_hash, master_key_salt, auto_lock_timeout_secs FROM vault_settings WHERE profile_id = ?1",
        params![profile_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? as u64)),
      )
      .optional()
      .map_err(|e| format!("查询密码库配置失败：{e}"))?;
    Ok(row)
  }

  fn initialize_settings(&self, profile_id: &str, hash: &str) -> Result<(), String> {
    let inserted = self.open_connection()?.execute(
      "INSERT INTO vault_settings (profile_id, master_key_hash, master_key_salt, auto_lock_timeout_secs, updated_at)
       VALUES (?1, ?2, '', ?3, ?4) ON CONFLICT(profile_id) DO NOTHING",
      params![profile_id, hash, DEFAULT_AUTO_LOCK_TIMEOUT_SECS, current_time_millis()],
    ).map_err(|e| format!("初始化密码库失败：{e}"))?;
    if inserted != 1 {
      return Err("此密码库已有主密码，请使用原主密码解锁".into());
    }
    Ok(())
  }

  fn upgrade_legacy_hash(&self, profile_id: &str, old_hash: &str, hash: &str) -> Result<(), String> {
    let changed = self.open_connection()?.execute(
      "UPDATE vault_settings SET master_key_hash = ?1, master_key_salt = '', updated_at = ?2
       WHERE profile_id = ?3 AND master_key_hash = ?4",
      params![hash, current_time_millis(), profile_id, old_hash],
    ).map_err(|e| format!("升级主密码校验值失败：{e}"))?;
    if changed != 1 {
      return Err("密码库设置已经变更，请重新解锁".into());
    }
    Ok(())
  }

  pub fn list_items(&self, profile_id: &str, query: Option<&str>) -> Result<Vec<VaultItemSummary>, String> {
    let conn = self.open_connection()?;
    let query_trimmed = query.map(|q| q.trim()).unwrap_or("");

    let mut sql = "SELECT id, profile_id, title, url, username, notes, category, is_favorite, created_at, updated_at
                   FROM vault_items WHERE profile_id = ?1".to_string();

    let mut params_vec: Vec<rusqlite::types::Value> = vec![profile_id.to_string().into()];

    if !query_trimmed.is_empty() {
      sql.push_str(" AND (title LIKE ?2 OR username LIKE ?2 OR url LIKE ?2 OR notes LIKE ?2 OR category LIKE ?2)");
      params_vec.push(format!("%{}%", query_trimmed).into());
    }

    sql.push_str(" ORDER BY is_favorite DESC, updated_at DESC");

    let mut stmt = conn.prepare(&sql).map_err(|e| format!("准备查询失败：{e}"))?;
    let rows = stmt
      .query_map(rusqlite::params_from_iter(params_vec), |r| {
        Ok(VaultItemSummary {
          id: r.get(0)?,
          profile_id: r.get(1)?,
          title: r.get(2)?,
          url: r.get(3)?,
          username: r.get(4)?,
          notes: r.get(5)?,
          category: r.get::<_, Option<String>>(6)?.unwrap_or_else(|| "web".to_string()),
          is_favorite: r.get::<_, Option<i64>>(7)?.map(|v| v == 1).unwrap_or(false),
          created_at: r.get(8)?,
          updated_at: r.get(9)?,
        })
      })
      .map_err(|e| format!("执行密码条目查询失败：{e}"))?;

    let mut items = Vec::new();
    for r in rows {
      items.push(r.map_err(|e| format!("解析条目失败：{e}"))?);
    }
    Ok(items)
  }

  pub fn toggle_favorite(&self, profile_id: &str, item_id: &str) -> Result<bool, String> {
    let conn = self.open_connection()?;
    let current: Option<bool> = conn
      .query_row(
        "SELECT is_favorite FROM vault_items WHERE profile_id = ?1 AND id = ?2",
        params![profile_id, item_id],
        |r| Ok(r.get::<_, Option<i64>>(0)?.map(|v| v == 1).unwrap_or(false)),
      )
      .optional()
      .map_err(|e| format!("查询收藏状态失败：{e}"))?;

    let Some(is_fav) = current else {
      return Err("未找到指定的密码条目".into());
    };

    let next = !is_fav;
    let next_int = if next { 1 } else { 0 };
    conn.execute(
      "UPDATE vault_items SET is_favorite = ?3, updated_at = ?4 WHERE profile_id = ?1 AND id = ?2",
      params![profile_id, item_id, next_int, current_time_millis()],
    ).map_err(|e| format!("更新收藏状态失败：{e}"))?;
    Ok(next)
  }

  pub fn get_item_target(&self, profile_id: &str, item_id: &str) -> Result<Option<String>, String> {
    let conn = self.open_connection()?;
    let target = conn
      .query_row(
        "SELECT credential_target FROM vault_items WHERE profile_id = ?1 AND id = ?2",
        params![profile_id, item_id],
        |r| r.get(0),
      )
      .optional()
      .map_err(|e| format!("查询条目凭据目标标识失败：{e}"))?;
    Ok(target)
  }

  fn save_item(
    &self,
    item_id: &str,
    profile_id: &str,
    metadata: VaultItemMetadata<'_>,
    credential_target: &str,
  ) -> Result<VaultItemSummary, String> {
    let VaultItemMetadata { title, url, username, notes, category, is_favorite } = metadata;
    let mut conn = self.open_connection()?;
    let tx = conn.transaction().map_err(|e| format!("无法开始密码库事务：{e}"))?;
    let now = current_time_millis();
    let fav_int = if is_favorite { 1 } else { 0 };
    let summary = tx.query_row(
      "INSERT INTO vault_items (id, profile_id, title, url, username, notes, category, is_favorite, credential_target, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title, url = excluded.url, username = excluded.username,
         notes = excluded.notes, category = excluded.category, is_favorite = excluded.is_favorite,
         credential_target = excluded.credential_target, updated_at = excluded.updated_at
       WHERE profile_id = excluded.profile_id
       RETURNING created_at",
      params![item_id, profile_id, title, url, username, notes, category, fav_int, credential_target, now],
      |row| Ok(VaultItemSummary {
        id: item_id.into(), profile_id: profile_id.into(), title: title.into(), url: url.into(),
        username: username.into(), notes: notes.into(), category: category.into(), is_favorite,
        created_at: row.get(0)?, updated_at: now,
      }),
    ).map_err(|e| format!("写入密码条目元数据失败：{e}"))?;
    tx.commit().map_err(|e| format!("提交密码库事务失败：{e}"))?;
    Ok(summary)
  }

  pub fn delete_item(&self, profile_id: &str, item_id: &str) -> Result<bool, String> {
    let conn = self.open_connection()?;
    let changes = conn
      .execute(
        "DELETE FROM vault_items WHERE profile_id = ?1 AND id = ?2",
        params![profile_id, item_id],
      )
      .map_err(|e| format!("删除密码条目元数据失败：{e}"))?;
    Ok(changes > 0)
  }

  pub fn count_items(&self, profile_id: &str) -> Result<usize, String> {
    let conn = self.open_connection()?;
    let count: i64 = conn
      .query_row(
        "SELECT count(*) FROM vault_items WHERE profile_id = ?1",
        params![profile_id],
        |r| r.get(0),
      )
      .unwrap_or(0);
    Ok(count as usize)
  }
}

// ================= 密码库状态机与后端安全检查 =================

struct EmailChallenge {
  id: uuid::Uuid,
  requested_at: Instant,
  email: Option<String>,
  verifying: bool,
  attempts_left: u8,
}

pub struct VaultManager {
  repo: VaultRepository,
  active_profile_id: String,
  is_unlocked: bool,
  email_challenge: Option<EmailChallenge>,
  email_session: Option<EmailUnlockSession>,
  session_credential: String,
  failed_unlocks: Vec<Instant>,
  key: Option<VaultKey>,
  last_active_at: Instant,
  auto_lock_timeout_secs: u64,
}

impl VaultManager {
  pub fn new(repo: VaultRepository) -> Self {
    let scope = Sha256::digest(repo.db_path.as_os_str().as_encoded_bytes());
    Self {
      repo,
      active_profile_id: "default".to_string(),
      email_challenge: None,
      is_unlocked: false, // 启动时强制锁定
      email_session: None,
      failed_unlocks: Vec::new(),
      key: None,
      session_credential: format!("PersonalHub:VaultEmailSession:{scope:x}"),
      last_active_at: Instant::now(),
      auto_lock_timeout_secs: DEFAULT_AUTO_LOCK_TIMEOUT_SECS,
    }
  }

  fn prepare_email_key(&mut self, old_hash: Option<&str>) -> Result<(), String> {
    let encrypted: bool = self.repo.open_connection()?.query_row(
      "SELECT EXISTS(SELECT 1 FROM vault_items WHERE profile_id=?1 AND credential_target LIKE 'PersonalHub:VaultV2:%')",
      [&self.active_profile_id], |row| row.get(0)).map_err(|e| e.to_string())?;
    let key = email_key(&self.active_profile_id, !encrypted || old_hash.is_some())?;
    self.activate_key(key, old_hash)
  }

  // A single SQLite commit switches all verified targets and the unlock method together.
  fn activate_key(&mut self, key: VaultKey, switch_hash: Option<&str>) -> Result<(), String> {
    let profile = &self.active_profile_id;
    let mut staged: Vec<(String,String)> = Vec::new();
    let result = (|| -> Result<(), String> {
      let mut conn = self.repo.open_connection()?;
      let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
      let items = {
        let mut q = tx.prepare("SELECT id, credential_target FROM vault_items WHERE profile_id=?1")
          .map_err(|e| e.to_string())?;
        q.query_map([profile], |r| Ok((r.get::<_,String>(0)?, r.get::<_,String>(1)?)))
          .map_err(|e| e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e| e.to_string())?
      };
      for (id, old) in items {
        let secret = if old.starts_with("PersonalHub:VaultV2:") {
          if switch_hash.is_none() { continue; }
          Zeroizing::new(open_secret(self.key.as_ref().ok_or("原密码库未解锁")?, profile, &id, &old)?)
        } else {
          let prefix = format!("PersonalHub:Vault:{profile}:{id}");
          if old != prefix && !old.starts_with(&(prefix + ":")) { return Err("旧凭据归属未知，迁移已取消".into()); }
          Zeroizing::new(wincred::read_credential(&old)?.ok_or("缺少旧凭据，迁移已取消")?)
        };
        let next = stage_secret(&key, profile, &id, &secret)?;
        staged.push((old.clone(), next.clone()));
        let n = tx.execute("UPDATE vault_items SET credential_target=?1 WHERE profile_id=?2 AND id=?3 AND credential_target=?4",
          params![next, profile, id, old]).map_err(|e| e.to_string())?;
        if n != 1 { return Err("条目已变化，已中止迁移".into()); }
      }
      if let Some(hash) = switch_hash {
        if tx.execute("UPDATE vault_settings SET master_key_hash=?1,master_key_salt='',updated_at=?2 WHERE profile_id=?3 AND master_key_hash=?4",
          params![EMAIL_UNLOCK_MARKER,current_time_millis(),profile,hash]).map_err(|e| e.to_string())? != 1 {
          return Err("解锁方式已变化".into());
        }
      }
      tx.commit().map_err(|e| e.to_string())
    })();
    for (old, next) in staged {
      if erase_secret(if result.is_ok() { &old } else { &next }).is_err() {
        log::warn!("未能清理无引用的旧凭据");
      }
    }
    result?;
    self.key = Some(key);
    Ok(())
  }

  pub fn check_unlocked(&mut self) -> bool {
    if !self.is_unlocked {
      return false;
    }
    let expired = match &self.email_session {
      Some(session) => !session.is_valid(current_time_millis()),
      None => self.last_active_at.elapsed() >= Duration::from_secs(self.auto_lock_timeout_secs),
    };
    if expired {
      if self.email_session.is_some() {
        let _ = self.lock();
      } else {
        self.key = None;
    self.is_unlocked = false;
        self.email_challenge = None;
      }
      return false;
    }
    true
  }

  pub fn touch(&mut self) {
    if self.check_unlocked() {
      self.last_active_at = Instant::now();
    }
  }

  pub fn lock(&mut self) -> Result<(), String> {
    self.key = None;
    self.is_unlocked = false;
    self.email_challenge = None;
    self.email_session = None;
    wincred::delete_credential(&self.session_credential)
  }

  fn stored_email_session(&self) -> Result<Option<EmailUnlockSession>, String> {
    Ok(wincred::read_credential(&self.session_credential)?
      .and_then(|value| serde_json::from_str(&value).ok()))
  }

  pub fn set_active_profile(&mut self, profile_id: String) -> Result<(), String> {
    let target_profile = if profile_id.trim().is_empty() {
      "default".to_string()
    } else {
      profile_id.trim().to_string()
    };

    if self.active_profile_id != target_profile {
      let revoke = self.active_profile_id != "default" || self.is_unlocked
        || self.stored_email_session()?.is_some_and(|session| session.profile_id != target_profile);
      let result = if revoke { self.lock() } else { Ok(()) };
      self.active_profile_id = target_profile;
      self.auto_lock_timeout_secs = DEFAULT_AUTO_LOCK_TIMEOUT_SECS;
      result?;
    }
    Ok(())
  }

  pub fn get_status(&mut self) -> Result<VaultStatus, String> {
    let unlocked = self.check_unlocked();
    let settings = self.repo.get_settings(&self.active_profile_id)?;
    let uses_email = settings.as_ref().is_some_and(|(hash, _, _)| hash == EMAIL_UNLOCK_MARKER);
    let has_master = settings.is_some() && !uses_email;
    if let Some((_, _, timeout)) = settings {
      self.auto_lock_timeout_secs = timeout.clamp(1, DEFAULT_AUTO_LOCK_TIMEOUT_SECS);
    }
    let item_count = self.repo.count_items(&self.active_profile_id)?;

    Ok(VaultStatus {
      is_locked: !unlocked,
      has_master_password: has_master,
      uses_email_verification: uses_email,
      item_count,
      active_profile_id: self.active_profile_id.clone(),
      auto_lock_timeout_secs: self.auto_lock_timeout_secs,
    })
  }

  pub fn setup_master_password(&mut self, master_password: &str) -> Result<bool, String> {
    if self.repo.get_settings(&self.active_profile_id)?.is_some() {
      return Err("此密码库已配置，请使用原有方式解锁".into());
    }
    if self.active_profile_id != "default" {
      return Err("登录账号请用邮箱验证码开通密码库".into());
    }
    if master_password.len() > 4096 || master_password.trim().chars().count() < 15 {
      return Err("请设置至少 15 个字符的主密码（首尾空格不计入长度）".into());
    }
    let hash = hash_master_password(master_password)?;
    let key = master_key(master_password, &self.active_profile_id, &hash)?;
    self.repo.initialize_settings(&self.active_profile_id, &hash)?;
    self.key = Some(key);
    self.is_unlocked = true;
    self.last_active_at = Instant::now();
    Ok(true)
  }

  pub fn unlock(&mut self, master_password: &str) -> Result<bool, String> {
    self.failed_unlocks.retain(|when| when.elapsed().as_secs() < 60);
    if self.failed_unlocks.len() >= 5 {
      return Err("尝试次数过多，请稍后再试".into());
    }
    self.failed_unlocks.push(Instant::now());
    if master_password.len() > 4096 {
      return Err("主密码校验失败，请重试".into());
    }
    let (stored_hash, salt, timeout_secs) = self.repo.get_settings(&self.active_profile_id)?
      .ok_or_else(|| "当前账号尚未设置密码库主密码，请先初始化设置".to_string())?;

    if stored_hash == EMAIL_UNLOCK_MARKER {
      return Err("此密码库使用邮箱验证码解锁".into());
    }
    if stored_hash.starts_with("$argon2id$") {
      let parsed = PasswordHash::new(&stored_hash).map_err(|_| "主密码校验值无效".to_string())?;
      Argon2::default().verify_password(master_password.as_bytes(), &parsed)
        .map_err(|_| "主密码校验失败，请重试".to_string())?;
    } else {
      let legacy_password = master_password.trim();
      let computed = legacy_master_hash(legacy_password, &salt);
      if !bool::from(computed.as_bytes().ct_eq(stored_hash.as_bytes())) {
        return Err("主密码校验失败，请重试".into());
      }
      let hash = hash_master_password(legacy_password)?;
      self.repo.upgrade_legacy_hash(&self.active_profile_id, &stored_hash, &hash)?;
    }
    let key = if stored_hash.starts_with("$argon2id$") {
      master_key(master_password, &self.active_profile_id, &stored_hash)?
    } else {
      let (hash,_,_) = self.repo.get_settings(&self.active_profile_id)?.ok_or("密码库配置缺失")?;
      master_key(master_password.trim(), &self.active_profile_id, &hash)?
    };
    self.activate_key(key, None)?;
    self.failed_unlocks.clear();
    self.auto_lock_timeout_secs = timeout_secs.clamp(1, DEFAULT_AUTO_LOCK_TIMEOUT_SECS);
    self.is_unlocked = true;
    self.last_active_at = Instant::now();
    Ok(true)
  }

  fn reserve_email_challenge(&mut self) -> Result<(String, uuid::Uuid), String> {
    let profile = self.active_profile_id.clone();
    if uuid::Uuid::parse_str(&profile).is_err() {
      return Err("请先登录 Personal Hub 账号".into());
    }
    if self.repo.get_settings(&profile)?.is_some_and(|(hash, _, _)| hash != EMAIL_UNLOCK_MARKER)
        && !self.check_unlocked() {
      return Err("请先使用原主密码解锁一次，再切换验证方式".into());
    }
    if self.email_challenge.as_ref().is_some_and(|challenge|
        challenge.verifying || challenge.requested_at.elapsed() < EMAIL_RESEND_DELAY) {
      return Err("请等待 60 秒后再发送验证码".into());
    }
    let id = uuid::Uuid::new_v4();
    self.email_challenge = Some(EmailChallenge {
      id,
      requested_at: Instant::now(),
      email: None,
      verifying: false,
      attempts_left: 5,
    });
    Ok((profile, id))
  }

  fn email_challenge_mut(&mut self, id: uuid::Uuid) -> Result<&mut EmailChallenge, String> {
    self.email_challenge.as_mut().filter(|challenge|
      challenge.id == id && challenge.requested_at.elapsed() < EMAIL_CODE_TIMEOUT
    ).ok_or_else(|| "验证码已过期，请重新发送".into())
  }

  fn finish_email_unlock(&mut self, id: uuid::Uuid) -> Result<(), String> {
    let challenge = self.email_challenge_mut(id)?;
    if !challenge.verifying {
      return Err("请先验证邮箱验证码".into());
    }
    match self.repo.get_settings(&self.active_profile_id)? {
      None => {
        self.repo.initialize_settings(&self.active_profile_id, EMAIL_UNLOCK_MARKER)?;
        self.prepare_email_key(None)?;
      }
      Some((hash, _, _)) if hash != EMAIL_UNLOCK_MARKER => {
        if !self.check_unlocked() {
          return Err("请先使用原主密码解锁一次，再切换验证方式".into());
        }
        self.prepare_email_key(Some(&hash))?;
      }
      _ => self.prepare_email_key(None)?,
    }
    self.email_challenge = None;
    let session = EmailUnlockSession::new(self.active_profile_id.clone(), current_time_millis());
    let value = serde_json::to_string(&session).map_err(|_| "无法创建本机解锁期限")?;
    wincred::write_credential(&self.session_credential, &value)?;
    self.email_session = Some(session);
    self.is_unlocked = true;
    self.last_active_at = Instant::now();
    Ok(())
  }

  pub fn list_items(&mut self, query: Option<String>) -> Result<Vec<VaultItemSummary>, String> {
    if !self.check_unlocked() {
      return Err("密码库已锁定，请先解锁".into());
    }
    self.last_active_at = Instant::now();
    self.repo.list_items(&self.active_profile_id, query.as_deref())
  }

  pub fn get_password(&mut self, item_id: &str) -> Result<String, String> {
    // 【核心防御】：读取密码必须由后端检查解锁状态！
    if !self.check_unlocked() {
      return Err("密码库已锁定，必须先解锁方可读取密码".into());
    }

    self.last_active_at = Instant::now();
    let target = self
      .repo
      .get_item_target(&self.active_profile_id, item_id)?
      .ok_or_else(|| "未找到对应的密码条目或该条目不属于当前账号".to_string())?;

    open_secret(self.key.as_ref().ok_or("密码库密钥未加载")?, &self.active_profile_id, item_id, &target)
  }

  pub fn save_item(&mut self, req: SaveVaultItemRequest) -> Result<VaultItemSummary, String> {
    // 【核心防御】：保存必须处于解锁状态
    if !self.check_unlocked() {
      return Err("密码库已锁定，必须先解锁方可保存密码".into());
    }

    let title = req.title.trim();
    if title.is_empty() {
      return Err("网站或应用名称不能为空".into());
    }
    let username = req.username.trim();
    if username.is_empty() {
      return Err("账号不能为空".into());
    }
    let password = &req.password;
    if password.is_empty() {
      return Err("密码不能为空".into());
    }
    let url = req.url.as_deref().unwrap_or("").trim();
    let notes = req.notes.as_deref().unwrap_or("").trim();
    let category = req.category.as_deref().unwrap_or("web").trim();
    let is_favorite = req.is_favorite.unwrap_or(false);

    self.last_active_at = Instant::now();
    let (item_id, previous_target) = if let Some(existing_id) = req.id {
      let id = existing_id.trim().to_string();
      let target = self.repo.get_item_target(&self.active_profile_id, &id)?
        .ok_or_else(|| "待编辑条目不存在或不属于当前账号".to_string())?;
      (id, Some(target))
    } else {
      (uuid::Uuid::new_v4().to_string(), None)
    };

    // Stage the new secret under a fresh target, then atomically switch the SQLite pointer.
    let target = stage_secret(self.key.as_ref().ok_or("密码库密钥未加载")?, &self.active_profile_id, &item_id, password)?;

    let metadata = VaultItemMetadata { title, url, username, notes, category, is_favorite };
    let saved = self.repo.save_item(&item_id, &self.active_profile_id, metadata, &target);
    let obsolete_target = if saved.is_ok() { previous_target.as_deref() } else { Some(target.as_str()) };
    if let Some(obsolete_target) = obsolete_target
      && erase_secret(obsolete_target).is_err() {
        log::warn!("密码库暂未能清除不再引用的系统凭据");
      }
    saved
  }

  pub fn toggle_favorite(&mut self, item_id: &str) -> Result<bool, String> {
    if !self.check_unlocked() {
      return Err("密码库已锁定，必须先解锁方可切换收藏状态".into());
    }
    self.last_active_at = Instant::now();
    self.repo.toggle_favorite(&self.active_profile_id, item_id)
  }

  pub fn get_security_audit(&mut self) -> Result<VaultSecurityAudit, String> {
    if !self.check_unlocked() {
      return Err("密码库已锁定，必须先解锁方可进行安全健康审计".into());
    }
    self.last_active_at = Instant::now();
    let items = self.repo.list_items(&self.active_profile_id, None)?;
    let conn = self.repo.open_connection()?;
    let mut statement = conn.prepare("SELECT id,credential_target FROM vault_items WHERE profile_id=?1").map_err(|e| e.to_string())?;
    let targets = statement.query_map([&self.active_profile_id], |r| Ok((r.get::<_, String>(0)?,r.get::<_,String>(1)?)))
      .map_err(|e| e.to_string())?.collect::<Result<std::collections::HashMap<_,_>,_>>().map_err(|e| e.to_string())?;
    let total_items = items.len();

    let mut issues = Vec::new();
    let mut weak_count = 0;
    let mut reused_count = 0;
    let mut stale_count = 0;
    let mut password_hashes: std::collections::HashMap<String, Vec<String>> = std::collections::HashMap::new();

    let now_ms = current_time_millis();
    let stale_threshold = 180 * 24 * 60 * 60 * 1000; // 180 天

    for item in &items {
      if now_ms - item.updated_at > stale_threshold {
        stale_count += 1;
        issues.push(VaultSecurityIssue {
          item_id: item.id.clone(),
          title: item.title.clone(),
          issue_type: "stale".into(),
          description: "该密码已超过 180 天未更新，建议定期更换以防潜在泄露".into(),
        });
      }

      {
          let target = targets.get(&item.id).ok_or("条目已变化")?;
          let pwd = Zeroizing::new(open_secret(self.key.as_ref().ok_or("未解锁")?, &self.active_profile_id, &item.id, target)?);
          let len = pwd.chars().count();
          let has_upper = pwd.chars().any(|c| c.is_ascii_uppercase());
          let has_lower = pwd.chars().any(|c| c.is_ascii_lowercase());
          let has_digit = pwd.chars().any(|c| c.is_ascii_digit());
          let has_symbol = pwd.chars().any(|c| !c.is_alphanumeric());

          let mut is_weak = false;
          let mut reason = Vec::new();
          if len < 10 {
            is_weak = true;
            reason.push(format!("长度仅有 {} 位（建议 ≥ 12 位）", len));
          }
          let types_count = (has_upper as usize) + (has_lower as usize) + (has_digit as usize) + (has_symbol as usize);
          if types_count < 3 {
            is_weak = true;
            reason.push("字符种类单一，未包含大小写字母、数字或符号组合".into());
          }

          if is_weak {
            weak_count += 1;
            issues.push(VaultSecurityIssue {
              item_id: item.id.clone(),
              title: item.title.clone(),
              issue_type: "weak".into(),
              description: format!("弱密码警告：{}", reason.join("；")),
            });
          }

          let mut hasher = sha2::Sha256::new();
          hasher.update(pwd.as_bytes());
          let hash_hex = format!("{:x}", hasher.finalize());
          password_hashes.entry(hash_hex).or_default().push(item.title.clone());
        }
    }

    for (_hash, titles) in password_hashes {
      if titles.len() > 1 {
        reused_count += titles.len();
        issues.push(VaultSecurityIssue {
          item_id: String::new(),
          title: titles.join("、"),
          issue_type: "reused".into(),
          description: format!("密码复用风险：{} 个条目复用了完全相同的密码，一旦一处泄露其他账号同遭沦陷", titles.len()),
        });
      }
    }

    let mut score: i32 = 100;
    if total_items > 0 {
      score -= (weak_count as i32 * 25).min(50);
      score -= (reused_count as i32 * 20).min(40);
      score -= (stale_count as i32 * 5).min(15);
    }
    let health_score = score.clamp(10, 100) as u32;
    let health_grade = match health_score {
      90..=100 => "A",
      75..=89 => "B",
      60..=74 => "C",
      _ => "D",
    }.to_string();

    Ok(VaultSecurityAudit {
      total_items,
      weak_password_count: weak_count,
      reused_password_count: reused_count,
      stale_password_count: stale_count,
      health_score,
      health_grade,
      issues,
    })
  }

  pub fn delete_item(&mut self, item_id: &str) -> Result<bool, String> {
    if !self.check_unlocked() {
      return Err("密码库已锁定，必须先解锁方可删除条目".into());
    }

    self.last_active_at = Instant::now();
    let target = self
      .repo
      .get_item_target(&self.active_profile_id, item_id)?
      .ok_or_else(|| "待删除条目不存在或不属于当前账号".to_string())?;

    // 1. 先删除本地 SQLite 元数据，保证不会留下“元数据仍在、密码已丢失”的僵尸条目；
    //    若后续凭据删除失败，仅残留一条无引用的系统凭据（不可经 UI 访问），可安全重试。
    self.repo.delete_item(&self.active_profile_id, item_id)?;

    // 2. 再清除 Windows 凭据管理器中的密码本体
    if let Err(err) = erase_secret(&target) {
      log::warn!("密码库条目元数据已删除，但系统凭据清除失败（可稍后重试或忽略）：{err}");
    }
    Ok(true)
  }
}

// ================= 密码生成算法 =================

/// 拒绝采样：从操作系统熵源 (uuid v4 -> getrandom) 取 [0, n) 内的均匀随机数，
/// 避免 `byte % n` 在 n 不整除 256 时的模偏差。
fn rand_below(n: usize) -> usize {
  debug_assert!(n > 0 && n <= 256);
  loop {
    let bytes = uuid::Uuid::new_v4().as_bytes().to_owned();
    for &b in &bytes {
      let limit = 256 - (256 % n); // 最大的可接受采样上界
      if (b as usize) < limit {
        return b as usize % n;
      }
    }
  }
}

pub fn generate_strong_password(opts: PasswordGeneratorOptions) -> String {
  let length = opts.length.unwrap_or(16).clamp(8, 64);
  let include_upper = opts.include_uppercase.unwrap_or(true);
  let include_lower = opts.include_lowercase.unwrap_or(true);
  let include_nums = opts.include_numbers.unwrap_or(true);
  let include_syms = opts.include_symbols.unwrap_or(true);
  let exclude_sim = opts.exclude_similar.unwrap_or(false);

  let mut upper_chars: Vec<char> = "ABCDEFGHJKLMNPQRSTUVWXYZ".chars().collect();
  let mut lower_chars: Vec<char> = "abcdefghijkmnopqrstuvwxyz".chars().collect();
  let mut number_chars: Vec<char> = "23456789".chars().collect();
  let symbol_chars: Vec<char> = "!@#$%^&*()_+-=[]{}|;:,.<>?".chars().collect();

  if !exclude_sim {
    upper_chars.extend(['I', 'O']);
    lower_chars.extend(['l']);
    number_chars.extend(['0', '1']);
  }

  let mut pool = Vec::new();
  let mut required = Vec::new();

  if include_upper && !upper_chars.is_empty() {
    pool.extend(&upper_chars);
    required.push(upper_chars[rand_below(upper_chars.len())]);
  }
  if include_lower && !lower_chars.is_empty() {
    pool.extend(&lower_chars);
    required.push(lower_chars[rand_below(lower_chars.len())]);
  }
  if include_nums && !number_chars.is_empty() {
    pool.extend(&number_chars);
    required.push(number_chars[rand_below(number_chars.len())]);
  }
  if include_syms && !symbol_chars.is_empty() {
    pool.extend(&symbol_chars);
    required.push(symbol_chars[rand_below(symbol_chars.len())]);
  }

  if pool.is_empty() {
    pool = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".chars().collect();
  }

  let mut password = required;
  while password.len() < length {
    password.push(pool[rand_below(pool.len())]);
  }

  // Fisher-Yates 洗牌：每一步都取独立均匀随机数
  for i in (1..password.len()).rev() {
    let j = rand_below(i + 1);
    password.swap(i, j);
  }

  password.into_iter().collect()
}

// ================= Tauri 命令导出 =================

pub struct VaultState {
  pub inner: Arc<RwLock<VaultManager>>,
}

impl VaultState {
  pub fn new(manager: VaultManager) -> Self {
    Self {
      inner: Arc::new(RwLock::new(manager)),
    }
  }
}

#[tauri::command]
pub async fn vault_get_status(auth: State<'_, crate::travel_db::TravelSessionState>, state: State<'_, VaultState>) -> Result<VaultStatus, String> {
  let mut mgr = state.inner.write().await;
  if mgr.active_profile_id != "default" {
    auth.check_account_partition(Some(&mgr.active_profile_id)).await?;
  }
  mgr.get_status()
}

#[tauri::command]
pub async fn vault_setup_master_password(
  password: String,
  auth: State<'_, crate::travel_db::TravelSessionState>, state: State<'_, VaultState>,
) -> Result<bool, String> {
  let mut mgr = state.inner.write().await;
  if mgr.active_profile_id != "default" {
    auth.check_account_partition(Some(&mgr.active_profile_id)).await?;
  }
  mgr.setup_master_password(&zeroize::Zeroizing::new(password))
}

#[tauri::command]
pub async fn vault_unlock(password: String, auth: State<'_, crate::travel_db::TravelSessionState>, state: State<'_, VaultState>) -> Result<bool, String> {
  let mut mgr = state.inner.write().await;
  if mgr.active_profile_id != "default" {
    auth.check_account_partition(Some(&mgr.active_profile_id)).await?;
  }
  mgr.unlock(&zeroize::Zeroizing::new(password))
}

#[derive(Deserialize)]
struct VaultAuthUser {
  id: String,
  email: Option<String>,
  email_confirmed_at: Option<String>,
}

#[derive(Deserialize)]
struct VaultOtpResponse {
  user: VaultAuthUser,
}

#[derive(Serialize)]
pub struct VaultEmailRequest {
  challenge_id: uuid::Uuid,
  masked_email: String,
}

fn vault_auth_endpoint() -> Result<(reqwest::Client, String, String, &'static str), String> {
  let url = crate::native_network::configured_supabase_url()?;
  let key_owned = std::env::var("ISOLATED_TEST_SUPABASE_ANON_KEY")
    .or_else(|_| std::env::var("VITE_SUPABASE_ANON_KEY"))
    .unwrap_or_else(|_| option_env!("VITE_SUPABASE_ANON_KEY").unwrap_or_default().to_string());

  let key_owned = crate::cloud_server::active().map(|p| p.anon_key.clone()).unwrap_or(key_owned);
  if key_owned.is_empty() {
    return Err("未配置密码库邮箱验证服务".into());
  }
  let (client, mode) = crate::native_network::supabase_auth_client(Duration::from_secs(15))?;
  Ok((client, format!("{}/auth/v1", url.as_str().trim_end_matches('/')), key_owned, mode))
}

fn vault_auth_user_response(response: reqwest::Response) -> Result<reqwest::Response, String> {
  match response.status() {
    reqwest::StatusCode::UNAUTHORIZED | reqwest::StatusCode::FORBIDDEN => Err("账号登录已失效，请重新登录".into()),
    status if status.is_success() => Ok(response),
    _ => Err("邮箱验证服务暂时无法确认登录状态，请稍后再试".into()),
  }
}

#[tauri::command]
pub async fn vault_request_email_code(
  access_token: String,
  state: State<'_, VaultState>,
) -> Result<VaultEmailRequest, String> {
  let (client, base, api_key, mode) = vault_auth_endpoint()?;
  let (profile, id) = state.inner.write().await.reserve_email_challenge()?;
  let result: Result<VaultEmailRequest, String> = async {
    let response = client.get(format!("{base}/user")).header("apikey", &api_key)
      .bearer_auth(access_token).send().await.map_err(|_| crate::native_network::supabase_connection_error(mode))?;
    let user = vault_auth_user_response(response)?
      .json::<VaultAuthUser>().await.map_err(|_| "无法确认当前账号")?;
    if user.id != profile || user.email_confirmed_at.is_none() {
      return Err("请登录当前密码库所属账号，并先验证账号邮箱".into());
    }
    let email = user.email.filter(|e| !e.is_empty()).ok_or("当前账号未绑定邮箱")?;
    let (local, domain) = email.rsplit_once('@').ok_or("当前账号邮箱无效")?;
    let initial = local.chars().next().ok_or("当前账号邮箱无效")?;
    let masked_email = format!("{initial}***@{domain}");
    {
      let mut manager = state.inner.write().await;
      manager.email_challenge_mut(id)?;
    }
    let response = client.post(format!("{base}/otp")).header("apikey", &api_key)
      .json(&serde_json::json!({ "email": &email, "create_user": false }))
      .send().await.map_err(|_| crate::native_network::supabase_connection_error(mode))?;
    // 安全边界：验证码发送只走 Supabase Auth 的匿名钥公开接口。
    // 生产二进制绝不读取 SUPABASE_SERVICE_ROLE_KEY / RESEND_API_KEY 等高权限密钥，
    // 也不从客户端直接调用 admin 接口或第三方发信服务；限流时如实提示用户稍后重试。
    if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS || response.status().as_u16() == 429 {
      return Err("发送过于频繁，请稍后重试".into());
    } else if !response.status().is_success() {
      let err_text = response.text().await.unwrap_or_default();
      if err_text.contains("rate_limit") {
        return Err("发送过于频繁，请稍后重试".into());
      } else if err_text.contains("email_address_invalid") {
        return Err("当前账号绑定的邮箱地址无法接收验证邮件，请检查邮箱设置".into());
      } else {
        return Err("邮箱验证码发送失败，请稍后重试".into());
      }
    }
    state.inner.write().await.email_challenge_mut(id)?.email = Some(email);
    Ok(VaultEmailRequest { challenge_id: id, masked_email })
  }.await;
  if result.is_err() {
    let mut manager = state.inner.write().await;
    if manager.email_challenge.as_ref().is_some_and(|challenge| challenge.id == id) {
      manager.email_challenge = None;
    }
  }
  result
}

fn vault_email_verify_payload(
  endpoint: &reqwest::Url,
  email: &str,
  proof: &str,
) -> Result<serde_json::Value, &'static str> {
  let proof = proof.trim();
  if (6..=10).contains(&proof.len()) && proof.bytes().all(|byte| byte.is_ascii_digit()) {
    return Ok(serde_json::json!({ "type": "email", "email": email, "token": proof }));
  }
  let invalid = "请输入邮件中的 6 位数字验证码，或粘贴原始验证链接";
  if proof.len() > 4096 {
    return Err(invalid);
  }
  let link = reqwest::Url::parse(proof).map_err(|_| invalid)?;
  if link.origin() != endpoint.origin() || link.path() != endpoint.path()
    || !link.username().is_empty() || link.password().is_some() || link.fragment().is_some()
  {
    return Err(invalid);
  }
  let params = link.query_pairs().collect::<Vec<_>>();
  let single_param = |name: &str| {
    let mut values = params.iter().filter(|(key, _)| key.as_ref() == name);
    let value = values.next().map(|(_, value)| value.as_ref());
    value.filter(|_| values.next().is_none())
  };
  let token = single_param("token").filter(|token| {
    !token.is_empty() && token.len() <= 256
      && token.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
  }).ok_or(invalid)?;
  if single_param("type") != Some("magiclink") {
    return Err(invalid);
  }
  // Redeem only the proof. The email's browser redirect is never used.
  Ok(serde_json::json!({ "type": "magiclink", "token_hash": token }))
}

#[tauri::command]
pub async fn vault_verify_email_code(
  challenge_id: uuid::Uuid,
  code: String,
  state: State<'_, VaultState>,
) -> Result<(), String> {
  let (client, base, api_key, mode) = vault_auth_endpoint()?;
  let endpoint = reqwest::Url::parse(&format!("{base}/verify")).map_err(|_| "邮箱验证地址无效")?;
  let (profile, email, payload) = {
    let mut manager = state.inner.write().await;
    let profile = manager.active_profile_id.clone();
    let challenge = manager.email_challenge_mut(challenge_id)?;
    if challenge.verifying {
      return Err("验证码正在校验".into());
    }
    let email = challenge.email.clone().ok_or("请先发送验证码")?;
    if challenge.attempts_left == 0 {
      return Err("验证码尝试次数已用完，请重新发送".into());
    }
    let payload = vault_email_verify_payload(&endpoint, &email, &code)?;
    challenge.attempts_left -= 1;
    challenge.verifying = true;
    (profile, email, payload)
  };
  let verification: Result<(), String> = async {
    let result = client.post(endpoint).header("apikey", &api_key)
      .json(&payload)
      .send().await.map_err(|_| crate::native_network::supabase_connection_error(mode))?;
    let is_numeric = {
      let trimmed = code.trim();
      (6..=10).contains(&trimmed.len()) && trimmed.bytes().all(|byte| byte.is_ascii_digit())
    };
    if !result.status().is_success() {
      if is_numeric {
        return Err("验证码错误、已过期或已被使用，请重新获取最新 6 位验证码".into());
      } else {
        return Err("验证链接已失效或已被点击使用，请重新发送验证邮件".into());
      }
    }
    let response = result.json::<VaultOtpResponse>().await.map_err(|_| "无法确认验证码结果")?;
    if response.user.id != profile || response.user.email.as_deref() != Some(email.as_str()) {
      return Err("验证码与当前账号不匹配".into());
    }
    Ok(())
  }.await;
  let mut manager = state.inner.write().await;
  match verification {
    Ok(()) => {
      let result = manager.finish_email_unlock(challenge_id);
      if result.is_err() && manager.email_challenge_mut(challenge_id).is_ok() {
        manager.email_challenge = None;
      }
      result
    },
    Err(error) => {
      if let Ok(challenge) = manager.email_challenge_mut(challenge_id) {
        challenge.verifying = false;
      }
      Err(error)
    }
  }
}

#[tauri::command]
pub async fn vault_lock(state: State<'_, VaultState>) -> Result<bool, String> {
  let mut mgr = state.inner.write().await;
  mgr.lock()?;
  Ok(true)
}

#[tauri::command]
pub async fn vault_heartbeat(auth: State<'_, crate::travel_db::TravelSessionState>, state: State<'_, VaultState>) -> Result<bool, String> {
  let mut mgr = state.inner.write().await;
  if mgr.active_profile_id != "default" {
    auth.check_account_partition(Some(&mgr.active_profile_id)).await?;
  }
  mgr.touch();
  Ok(true)
}

#[tauri::command]
pub async fn vault_set_active_profile(
  profile_id: String,
  auth: State<'_, crate::travel_db::TravelSessionState>, state: State<'_, VaultState>,
) -> Result<VaultStatus, String> {
  if profile_id != "default" { auth.check_account_partition(Some(&profile_id)).await?; }
  let mut mgr = state.inner.write().await;
  mgr.set_active_profile(profile_id)?;
  mgr.get_status()
}

#[tauri::command]
pub async fn vault_restore_email_session(
  profile_id: String,
  access_token: String,
  auth: State<'_, crate::travel_db::TravelSessionState>, state: State<'_, VaultState>,
) -> Result<VaultStatus, String> {
  let session = {
    let mut mgr = state.inner.write().await;
  if mgr.active_profile_id != "default" {
    auth.check_account_partition(Some(&mgr.active_profile_id)).await?;
  }
    let status = mgr.get_status()?;
    if !status.is_locked || !status.uses_email_verification || status.active_profile_id != profile_id {
      return Ok(status);
    }
    match mgr.stored_email_session()? {
      Some(session) if session.profile_id == profile_id && session.is_valid(current_time_millis()) => session,
      Some(_) => {
        mgr.lock()?;
        return Ok(status);
      }
      None => return Ok(status),
    }
  };
  let (client, base, api_key, mode) = vault_auth_endpoint()?;
  let response = client.get(format!("{base}/user")).header("apikey", api_key)
    .bearer_auth(access_token).send().await.map_err(|_| crate::native_network::supabase_connection_error(mode))?;
  let user = vault_auth_user_response(response)?
    .json::<VaultAuthUser>().await.map_err(|_| "无法确认当前账号")?;

  let mut mgr = state.inner.write().await;
  if mgr.active_profile_id != "default" {
    auth.check_account_partition(Some(&mgr.active_profile_id)).await?;
  }
  let status = mgr.get_status()?;
  if status.is_locked && status.uses_email_verification && status.active_profile_id == profile_id
    && user.id == profile_id && user.email_confirmed_at.is_some()
    && session.is_valid(current_time_millis()) && mgr.stored_email_session()?.as_ref() == Some(&session) {
    mgr.prepare_email_key(None)?;
    mgr.email_session = Some(session);
    mgr.email_challenge = None;
    mgr.is_unlocked = true;
    // 恢复成功视为一次活跃，重新开始计算空闲自动锁定窗口
    mgr.last_active_at = std::time::Instant::now();
  }
  mgr.get_status()
}

#[tauri::command]
pub async fn vault_get_items(
  query: Option<String>,
  auth: State<'_, crate::travel_db::TravelSessionState>, state: State<'_, VaultState>,
) -> Result<Vec<VaultItemSummary>, String> {
  let mut mgr = state.inner.write().await;
  if mgr.active_profile_id != "default" {
    auth.check_account_partition(Some(&mgr.active_profile_id)).await?;
  }
  mgr.list_items(query)
}

#[tauri::command]
pub async fn vault_get_password(
  window: tauri::WebviewWindow,
  item_id: String,
  auth: State<'_, crate::travel_db::TravelSessionState>, state: State<'_, VaultState>,
) -> Result<String, String> {
  crate::ensure_main_window_origin(&window)?;
  let mut mgr = state.inner.write().await;
  if mgr.active_profile_id != "default" {
    auth.check_account_partition(Some(&mgr.active_profile_id)).await?;
  }
  mgr.get_password(&item_id)
}

#[tauri::command]
pub async fn vault_copy_password(
  window: tauri::WebviewWindow,
  item_id: String,
  auth: State<'_, crate::travel_db::TravelSessionState>, state: State<'_, VaultState>,
) -> Result<(), String> {
  crate::ensure_main_window_origin(&window)?;
  let mut mgr = state.inner.write().await;
  if mgr.active_profile_id != "default" {
    auth.check_account_partition(Some(&mgr.active_profile_id)).await?;
  }
  let secret = Zeroizing::new(mgr.get_password(&item_id)?);
  #[cfg(target_os = "windows")]
  {
    let owner = window
      .hwnd()
      .map_err(|_| "无法获取剪贴板窗口句柄".to_string())?;
    clipboard::copy(&secret, owner.0 as usize)
  }
  #[cfg(not(target_os = "windows"))]
  {
    let _ = (window, secret);
    Err("当前系统不支持安全复制密码".into())
  }
}

#[tauri::command]
pub async fn vault_save_item(
  window: tauri::WebviewWindow,
  request: SaveVaultItemRequest,
  auth: State<'_, crate::travel_db::TravelSessionState>, state: State<'_, VaultState>,
) -> Result<VaultItemSummary, String> {
  crate::ensure_main_window_origin(&window)?;
  let mut mgr = state.inner.write().await;
  if mgr.active_profile_id != "default" {
    auth.check_account_partition(Some(&mgr.active_profile_id)).await?;
  }
  mgr.save_item(request)
}

#[tauri::command]
pub async fn vault_import_items(
  window: tauri::WebviewWindow,
  profile_id: String,
  requests: Vec<SaveVaultItemRequest>,
  auth: State<'_, crate::travel_db::TravelSessionState>, state: State<'_, VaultState>,
) -> Result<VaultImportResult, String> {
  crate::ensure_main_window_origin(&window)?;
  if requests.is_empty() || requests.len() > 250 {
    return Err("每次可导入 1 至 250 条凭据".into());
  }
  for (index, request) in requests.iter().enumerate() {
    let category = request.category.as_deref().unwrap_or("web");
    if request.id.is_some() || request.title.trim().is_empty()
      || request.username.trim().is_empty() || request.password.is_empty()
      || request.password.len() > MAX_SECRET_BYTES
      || !matches!(category, "web" | "app" | "dev" | "finance" | "other") {
      return Err(format!("第 {} 条凭据格式无效", index + 1));
    }
  }

  let mut mgr = state.inner.write().await;
  if mgr.active_profile_id != "default" {
    auth.check_account_partition(Some(&mgr.active_profile_id)).await?;
  }
  if mgr.active_profile_id != profile_id {
    return Err("当前账号已切换，请重新打开导入窗口".into());
  }

  let mut identities: HashSet<_> = mgr.list_items(None)?.into_iter()
    .map(|item| (item.title.trim().to_lowercase(), item.username.trim().to_owned()))
    .collect();
  let mut result = VaultImportResult::default();
  for (index, request) in requests.into_iter().enumerate() {
    let identity = (request.title.trim().to_lowercase(), request.username.trim().to_owned());
    if identities.contains(&identity) {
      result.skipped += 1;
      continue;
    }
    if mgr.save_item(request).is_ok() {
      identities.insert(identity);
      result.added += 1;
    } else {
      result.failed_rows.push(index + 1);
    }
  }
  Ok(result)
}

#[tauri::command]
pub async fn vault_delete_item(
  window: tauri::WebviewWindow,
  item_id: String,
  auth: State<'_, crate::travel_db::TravelSessionState>, state: State<'_, VaultState>,
) -> Result<bool, String> {
  crate::ensure_main_window_origin(&window)?;
  let mut mgr = state.inner.write().await;
  if mgr.active_profile_id != "default" {
    auth.check_account_partition(Some(&mgr.active_profile_id)).await?;
  }
  mgr.delete_item(&item_id)
}

#[tauri::command]
pub async fn vault_toggle_favorite(
  item_id: String,
  auth: State<'_, crate::travel_db::TravelSessionState>, state: State<'_, VaultState>,
) -> Result<bool, String> {
  let mut mgr = state.inner.write().await;
  if mgr.active_profile_id != "default" {
    auth.check_account_partition(Some(&mgr.active_profile_id)).await?;
  }
  mgr.toggle_favorite(&item_id)
}

#[tauri::command]
pub async fn vault_get_security_audit(
  auth: State<'_, crate::travel_db::TravelSessionState>, state: State<'_, VaultState>,
) -> Result<VaultSecurityAudit, String> {
  let mut mgr = state.inner.write().await;
  if mgr.active_profile_id != "default" {
    auth.check_account_partition(Some(&mgr.active_profile_id)).await?;
  }
  mgr.get_security_audit()
}

#[tauri::command]
pub async fn vault_generate_password(
  options: Option<PasswordGeneratorOptions>,
) -> Result<String, String> {
  Ok(generate_strong_password(options.unwrap_or(PasswordGeneratorOptions {
    length: Some(16),
    include_uppercase: Some(true),
    include_lowercase: Some(true),
    include_numbers: Some(true),
    include_symbols: Some(true),
    exclude_similar: Some(false),
  })))
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::env;

  #[test]
  fn upgrades_recorded_v1_vault_database_without_reapplying_migrations() {
    let path = crate::db_support::temp_db_path("vault-upgrade", "vault.sqlite");
    let original = Connection::open(&path).unwrap();
    let (version, name, sql) = VAULT_MIGRATIONS[0];
    original.execute_batch(sql).unwrap();
    original.execute_batch(
      "CREATE TABLE _vault_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL);",
    ).unwrap();
    original.execute("INSERT INTO _vault_migrations VALUES (?1, ?2, 42)", rusqlite::params![version, name]).unwrap();
    original.execute_batch(
      "INSERT INTO vault_items (id, profile_id, title, credential_target, created_at, updated_at)
       VALUES ('existing', 'legacy', 'Legacy item', 'credential-target', 1, 1);",
    ).unwrap();
    drop(original);

    for _ in 0..2 {
      let repo = VaultRepository::open(path.clone()).unwrap();
      let db = repo.open_connection().unwrap();
      let recorded: (usize, i64) = db.query_row(
        "SELECT COUNT(*), MIN(applied_at) FROM _vault_migrations", [],
        |row| Ok((row.get(0)?, row.get(1)?)),
      ).unwrap();
      assert_eq!(recorded, (VAULT_MIGRATIONS.len(), 42));
      let preserved: (String, String, bool) = db.query_row(
        "SELECT title, category, is_favorite FROM vault_items WHERE id = 'existing'", [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
      ).unwrap();
      assert_eq!(preserved, ("Legacy item".into(), "web".into(), false));
    }
  }

  #[test]
  fn test_password_generator_length_and_charset() {
    let pwd = generate_strong_password(PasswordGeneratorOptions {
      length: Some(20),
      include_uppercase: Some(true),
      include_lowercase: Some(true),
      include_numbers: Some(true),
      include_symbols: Some(true),
      exclude_similar: Some(false),
    });
    assert_eq!(pwd.len(), 20);
    assert!(pwd.chars().any(|c| c.is_ascii_uppercase()));
    assert!(pwd.chars().any(|c| c.is_ascii_lowercase()));
    assert!(pwd.chars().any(|c| c.is_ascii_digit()));
  }

  #[test]
  fn unlock_attempts_are_bounded_across_relocks() {
    let path = crate::db_support::temp_db_path("vault-throttle", "vault.db");
    let mut manager = VaultManager::new(VaultRepository::open(path).unwrap());
    for _ in 0..5 { assert!(manager.unlock("wrong").is_err()); }
    assert!(manager.unlock("wrong").unwrap_err().contains("次数过多"));
    manager.failed_unlocks.fill(Instant::now() - std::time::Duration::from_secs(61));
    assert!(!manager.unlock("wrong").unwrap_err().contains("次数过多"));
  }

  #[test]
  fn long_ciphertexts_are_complete_and_authenticated() {
    let key = Zeroizing::new([9u8;32]);
    for value in ["a".repeat(1892),"b".repeat(1893),"密".repeat(853)+"a"] {
      let target = stage_secret(&key,"profile","id",&value).unwrap();
      assert_eq!(open_secret(&key,"profile","id",&target).unwrap(),value);
      let suffix = format!("{target}:part2");
      if value.len()>1892 {
        wincred::write_credential(&suffix,"AAAA").unwrap();
        assert!(open_secret(&key,"profile","id",&target).is_err());
      }
      erase_secret(&target).unwrap();
      assert!(wincred::read_credential(&suffix).unwrap().is_none());
    }
    assert!(stage_secret(&key,"profile","id",&"a".repeat(2561)).is_err());
  }

  #[test]
  fn encrypted_master_migration_rolls_back_and_reopens() {
    let path = crate::db_support::temp_db_path("vault-migration","vault.db");
    let mut manager = VaultManager::new(VaultRepository::open(path.clone()).unwrap());
    let pass = "isolated migration test only";
    manager.setup_master_password(pass).unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let old = format!("PersonalHub:Vault:default:{id}");
    wincred::write_credential(&old,"migration-test").unwrap();
    let conn = manager.repo.open_connection().unwrap();
    conn.execute("INSERT INTO vault_items (id,profile_id,title,credential_target,created_at,updated_at) VALUES (?1,'default','sample',?2,0,0)",params![id,old]).unwrap();
    conn.execute_batch("CREATE TRIGGER deny_test BEFORE UPDATE ON vault_items BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
    manager.lock().unwrap();
    assert!(manager.key.is_none());
    assert!(manager.unlock(pass).is_err());
    assert_eq!(manager.repo.get_item_target("default",&id).unwrap().unwrap(),old);
    assert_eq!(wincred::read_credential(&old).unwrap().unwrap(),"migration-test");
    conn.execute_batch("DROP TRIGGER deny_test").unwrap();
    manager.unlock(pass).unwrap();
    assert!(wincred::read_credential(&old).unwrap().is_none());
    manager.lock().unwrap();
    let mut reopened = VaultManager::new(VaultRepository::open(path).unwrap());
    reopened.unlock(pass).unwrap();
    assert_eq!(reopened.get_password(&id).unwrap(),"migration-test");
    reopened.delete_item(&id).unwrap();
  }

  #[test]
  fn test_master_setup_is_single_use_and_legacy_is_upgraded() {
    let path = env::temp_dir().join(format!("vault-test-{}.sqlite3", uuid::Uuid::new_v4()));
    let repo = VaultRepository::open(path).unwrap();
    let mut manager = VaultManager::new(repo);
    let pass = "first correct master password";
    manager.setup_master_password(pass).unwrap();
    manager.lock().unwrap();
    assert!(manager.setup_master_password("other unrelated password").is_err());
    assert!(!manager.check_unlocked());
    assert!(manager.unlock("other unrelated password").is_err());
    manager.unlock(pass).unwrap();
    manager.last_active_at -= Duration::from_secs(301);
    manager.touch();
    assert!(!manager.check_unlocked());

    manager.set_active_profile("legacy".into()).unwrap();
    let salt = "legacy-salt";
    let hash = legacy_master_hash("old password", salt);
    manager.repo.open_connection().unwrap().execute(
      "INSERT INTO vault_settings VALUES (?1, ?2, ?3, 300, 0)", params!["legacy", hash, salt],
    ).unwrap();
    manager.unlock("old password").unwrap();
    let (stored, new_salt, _) = manager.repo.get_settings("legacy").unwrap().unwrap();
    assert!(stored.starts_with("$argon2id$"));
    assert!(new_salt.is_empty());
    manager.lock().unwrap();
    manager.unlock("old password").unwrap();
  }

  #[test]
  fn test_vault_email_requires_live_challenge_and_preserves_existing_entries() {
    let path = env::temp_dir().join(format!("vault-email-test-{}.sqlite3", uuid::Uuid::new_v4()));
    let repo = VaultRepository::open(path.clone()).unwrap();
    let mut manager = VaultManager::new(repo);
    let profile = uuid::Uuid::new_v4().to_string();
    manager.set_active_profile(profile.clone()).unwrap();
    assert!(manager.setup_master_password("local password is disabled here").is_err());

    let (owner, id) = manager.reserve_email_challenge().unwrap();
    assert_eq!(owner, profile);
    assert!(manager.reserve_email_challenge().is_err());
    assert!(manager.finish_email_unlock(id).is_err());
    assert!(!manager.check_unlocked());
    manager.set_active_profile(uuid::Uuid::new_v4().to_string()).unwrap();
    manager.set_active_profile(profile.clone()).unwrap();
    assert!(manager.finish_email_unlock(id).is_err());

    let (_, expired) = manager.reserve_email_challenge().unwrap();
    manager.email_challenge.as_mut().unwrap().requested_at -= EMAIL_CODE_TIMEOUT;
    assert!(manager.finish_email_unlock(expired).is_err());

    let (_, valid_id) = manager.reserve_email_challenge().unwrap();
    manager.email_challenge_mut(valid_id).unwrap().verifying = true;
    manager.finish_email_unlock(valid_id).unwrap();
    assert!(manager.get_status().unwrap().uses_email_verification);
    manager.last_active_at -= Duration::from_secs(301);
    assert!(manager.check_unlocked());
    let session = manager.stored_email_session().unwrap().unwrap();
    assert!(session.is_valid(session.verified_at));
    assert!(!session.is_valid(session.lock_at));
    assert!(!session.is_valid(session.verified_at - 1));
    let mut reopened = VaultManager::new(VaultRepository::open(path.clone()).unwrap());
    reopened.set_active_profile(profile.clone()).unwrap();
    assert!(!reopened.check_unlocked());
    assert!(reopened.stored_email_session().unwrap().as_ref() == Some(&session));
    drop(reopened);
    assert!(manager.finish_email_unlock(valid_id).is_err());
    manager.lock().unwrap();
    assert!(manager.stored_email_session().unwrap().is_none());
    assert!(manager.unlock(EMAIL_UNLOCK_MARKER).is_err());
    assert!(!manager.check_unlocked());

    let legacy_profile = uuid::Uuid::new_v4().to_string();
    let old_password = "existing local master password";
    let hash = hash_master_password(old_password).unwrap();
    manager.repo.initialize_settings(&legacy_profile, &hash).unwrap();
    let metadata = VaultItemMetadata {
      title: "test entry",
      url: "",
      username: "test",
      notes: "",
      category: "web",
      is_favorite: false,
    };
    let old = format!("PersonalHub:Vault:{legacy_profile}:legacy-id");
    wincred::write_credential(&old,"test-secret").unwrap();
    manager.repo.save_item("legacy-id", &legacy_profile, metadata, &old).unwrap();
    manager.set_active_profile(legacy_profile.clone()).unwrap();
    assert!(manager.reserve_email_challenge().is_err());
    manager.unlock(old_password).unwrap();
    let (_, migration_id) = manager.reserve_email_challenge().unwrap();
    manager.email_challenge_mut(migration_id).unwrap().verifying = true;
    manager.finish_email_unlock(migration_id).unwrap();
    assert!(manager.get_status().unwrap().uses_email_verification);
    assert_eq!(manager.get_password("legacy-id").unwrap(), "test-secret");
    let target = manager.repo.get_item_target(&legacy_profile, "legacy-id").unwrap().unwrap();
    assert!(wincred::read_credential(&old).unwrap().is_none());
    assert!(!wincred::read_credential(&target).unwrap().unwrap().contains("test-secret"));
    assert!(open_secret(manager.key.as_ref().unwrap(), &legacy_profile, "wrong", &target).is_err());
    manager.delete_item("legacy-id").unwrap();
    for id in [&profile, &legacy_profile] {
      wincred::delete_credential(&format!("PersonalHub:EmailVaultKey:v2:{id}")).unwrap();
    }
    manager.set_active_profile(profile).unwrap();
    assert!(manager.stored_email_session().unwrap().is_none());
    manager.set_active_profile(legacy_profile).unwrap();
    assert!(manager.unlock(old_password).is_err());
    drop(manager);
    std::fs::remove_file(path).unwrap();
  }

  #[test]
  fn test_vault_repository_no_password_column() {
    let temp_dir = env::temp_dir().join(format!("vault_test_{}", uuid::Uuid::new_v4()));
    let repo = VaultRepository::open(temp_dir.join(VAULT_DB_FILENAME)).unwrap();
    let conn = repo.open_connection().unwrap();

    let mut stmt = conn.prepare("PRAGMA table_info(vault_items)").unwrap();
    let cols: Vec<String> = stmt
      .query_map([], |r| r.get::<_, String>(1))
      .unwrap()
      .map(|c| c.unwrap().to_lowercase())
      .collect();

    assert!(cols.contains(&"id".to_string()));
    assert!(cols.contains(&"title".to_string()));
    assert!(cols.contains(&"username".to_string()));
    assert!(cols.contains(&"credential_target".to_string()));
    // 绝无 password 列！
    assert!(!cols.contains(&"password".to_string()));
    assert!(!cols.contains(&"secret".to_string()));
  }

  #[test]
  fn email_verification_accepts_only_codes_and_same_project_magic_links() {
    let endpoint = reqwest::Url::parse("https://project.supabase.co/auth/v1/verify").unwrap();
    let email = "vault@example.com";
    let payload = |proof| vault_email_verify_payload(&endpoint, email, proof);
    assert_eq!(payload(" 012345 ").unwrap(), serde_json::json!({
      "type": "email", "email": email, "token": "012345"
    }));
    assert_eq!(payload("https://project.supabase.co/auth/v1/verify?token=demo_token&type=magiclink&redirect_to=personalhub%3A%2F%2Fauth%2Fcallback").unwrap(),
      serde_json::json!({ "type": "magiclink", "token_hash": "demo_token" }));
    for rejected in [
      "https://example.com/auth/v1/verify?token=demo&type=magiclink",
      "https://project.supabase.co.evil.test/auth/v1/verify?token=demo&type=magiclink",
      "https://project.supabase.co:444/auth/v1/verify?token=demo&type=magiclink",
      "https://user@project.supabase.co/auth/v1/verify?token=demo&type=magiclink",
      "http://project.supabase.co/auth/v1/verify?token=demo&type=magiclink",
      "https://project.supabase.co/other?token=demo&type=magiclink",
      "https://project.supabase.co/auth/v1/verify?token=demo&type=recovery",
      "https://project.supabase.co/auth/v1/verify?token=demo&type=magiclink&type=recovery",
      "https://project.supabase.co/auth/v1/verify?token=demo&token=other&type=magiclink",
      "https://project.supabase.co/auth/v1/verify?token=demo&type=magiclink#access_token=other",
      "personalhub://auth/callback#access_token=demo&type=magiclink",
    ] {
      assert!(payload(rejected).is_err());
    }
  }
}
