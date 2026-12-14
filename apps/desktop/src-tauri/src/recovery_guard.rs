//! ============================================================================
//! Personal Hub - 安全升级器恢复期业务库门禁与启动就绪回执模块
//!
//! 职责：
//! 1. 在桌面端启动最早期及所有 SQLite 业务库打开前，检查是否存在未完成的升级/回滚锁
//!    (`.safe-updater-recovery.lock`、`rollback-state.json`、`upgrade-manifest.json`)；
//! 2. 若处于 `rolling_back` / `applying` 或存在回滚日志，坚决拒绝启动与打开任何业务库，
//!    防止回滚移走旧库中断后用户提前打开应用创建空库，挡住后续 `--recover` 恢复；
//! 3. 仅在升级器受控启动验证阶段 (`mode == "verifying_launch"`) 且环境变量
//!    `PH_UPDATER_LAUNCH_TOKEN` 与锁/清单中一次性令牌恒定时间匹配时，放行该次启动，
//!    并在应用核心初始化完成后原子写出启动就绪回执 (`PH_UPDATER_READY_FILE`)。
//!
//! ============================================================================

use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use subtle::ConstantTimeEq;

pub const RECOVERY_LOCK_FILE: &str = ".safe-updater-recovery.lock";
pub const ROLLBACK_JOURNAL_FILE: &str = "rollback-state.json";
pub const UPGRADE_MANIFEST_FILE: &str = "upgrade-manifest.json";
pub const EXIT_CODE_RECOVERY_BLOCKED: i32 = 73;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecoveryLockPayload {
    mode: String,
    #[serde(default)]
    launch_token: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpgradeManifestGuardPayload {
    #[serde(default)]
    phase: Option<String>,
    #[serde(default)]
    launch_token: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct StartupReadyReceipt {
    status: &'static str,
    launch_token: String,
    pid: u32,
    exe_path: String,
    ready_at: String,
}

fn tokens_match(expected: Option<&str>, provided: Option<&str>) -> bool {
    let (Some(exp), Some(got)) = (
        expected.map(str::trim).filter(|s| !s.is_empty()),
        provided.map(str::trim).filter(|s| !s.is_empty()),
    ) else {
        return false;
    };
    if exp.len() != got.len() {
        return false;
    }
    exp.as_bytes().ct_eq(got.as_bytes()).into()
}

fn provided_launch_token() -> Option<String> {
    std::env::var("PH_UPDATER_LAUNCH_TOKEN")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// 由业务数据库目录反推同级升级器目录（`<localAppData>/Personal Hub`）
fn infer_app_dir_from_db_dir(db_dir: &Path) -> Option<PathBuf> {
    let dir_name = db_dir.file_name()?.to_string_lossy();
    if dir_name.eq_ignore_ascii_case("com.personalhub.desktop") {
        return Some(db_dir.parent()?.join("Personal Hub"));
    }
    None
}

/// 推导当前进程启动时对应的 `(db_dir, app_dir)`，支持正式环境与隔离沙箱测试环境变量
pub fn resolve_runtime_guard_dirs() -> (Option<PathBuf>, Option<PathBuf>) {
    if let Some(isolated) = std::env::var_os("PH_ISOLATED_DATA_DIR")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("PERSONAL_HUB_DATA_DIR").filter(|v| !v.is_empty()))
    {
        let db_dir = PathBuf::from(isolated);
        let app_dir = infer_app_dir_from_db_dir(&db_dir).or_else(|| {
            std::env::var_os("PH_LOCALAPPDATA")
                .filter(|v| !v.is_empty())
                .map(|base| PathBuf::from(base).join("Personal Hub"))
        });
        return (Some(db_dir), app_dir);
    }

    let local_app_data = std::env::var_os("PH_LOCALAPPDATA")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()))
        .map(PathBuf::from);

    if let Some(base) = local_app_data {
        let db_dir = std::env::var_os("PH_AGENT_DB_DIR")
            .filter(|v| !v.is_empty())
            .or_else(|| std::env::var_os("PH_GAMING_DB_DIR").filter(|v| !v.is_empty()))
            .or_else(|| std::env::var_os("PH_VAULT_DB_DIR").filter(|v| !v.is_empty()))
            .map(PathBuf::from)
            .unwrap_or_else(|| base.join("com.personalhub.desktop"));
        let app_dir = base.join("Personal Hub");
        return (Some(db_dir), Some(app_dir));
    }

    (None, None)
}

/// 核心门禁判定（纯路径逻辑，便于单元测试与运行时复用）
pub fn check_recovery_guard(
    db_dir: Option<&Path>,
    app_dir: Option<&Path>,
    launch_token: Option<&str>,
) -> Result<(), String> {
    let derived_app_dir = app_dir
        .map(PathBuf::from)
        .or_else(|| db_dir.and_then(infer_app_dir_from_db_dir));

    // 1. 回滚状态日志存在时，无论是否带 token 一律阻断业务库访问，直到 `--recover` 完成清理
    if let Some(ref adir) = derived_app_dir {
        let journal = adir.join(ROLLBACK_JOURNAL_FILE);
        if journal.exists() {
            return Err(
                "检测到未完成的升级回滚任务 (rollback-state.json)，已阻止访问本地业务数据库。请先运行升级器恢复命令 (`node scripts/safe-updater.mjs --recover`) 完成恢复。".to_string()
            );
        }
    }

    // 2. 检查数据库目录恢复锁文件：默认 fail-closed，仅放行携带匹配一次性令牌的 verifying_launch 验证进程
    if let Some(ddir) = db_dir {
        let lock_path = ddir.join(RECOVERY_LOCK_FILE);
        if lock_path.exists() {
            let raw = std::fs::read_to_string(&lock_path).map_err(|_| {
                "检测到升级/回滚保护锁但无法读取内容，已阻止访问本地业务数据库。请先执行升级器恢复命令。".to_string()
            })?;
            let payload: RecoveryLockPayload = serde_json::from_str(&raw).map_err(|_| {
                "检测到损坏的升级/回滚保护锁，已阻止访问本地业务数据库。请先执行升级器恢复命令。".to_string()
            })?;
            let allowed = payload.mode == "verifying_launch"
                && tokens_match(payload.launch_token.as_deref(), launch_token);
            if !allowed {
                return Err(format!(
                    "检测到本地数据库处于升级/恢复保护中（mode={}），已阻止打开业务库以防创建空库覆盖备份。请先运行 `node scripts/safe-updater.mjs --recover` 完成恢复。",
                    payload.mode
                ));
            }
        }
    }

    // 3. 检查持久化升级恢复清单：若替换后首次启动尚未确认就绪且当前非授权验证进程，同样拒绝打开业务库
    if let Some(ref adir) = derived_app_dir {
        let manifest_path = adir.join(UPGRADE_MANIFEST_FILE);
        if manifest_path.exists() {
            let raw = std::fs::read_to_string(&manifest_path).map_err(|_| {
                "检测到未完成的升级恢复清单但无法读取，已阻止访问本地业务数据库。请先运行 `node scripts/safe-updater.mjs --recover`。".to_string()
            })?;
            let manifest: UpgradeManifestGuardPayload = serde_json::from_str(&raw).map_err(|_| {
                "检测到损坏的升级恢复清单，已阻止访问本地业务数据库。请先运行 `node scripts/safe-updater.mjs --recover`。".to_string()
            })?;
            let allowed = manifest.phase.as_deref() == Some("verifying_launch")
                && tokens_match(manifest.launch_token.as_deref(), launch_token);
            if !allowed {
                return Err(
                    "检测到上次升级尚未通过首次启动校验，已阻止打开业务库。请先运行 `node scripts/safe-updater.mjs --recover` 回滚或完成恢复。".to_string()
                );
            }
        }
    }

    Ok(())
}

/// 进程启动最早期门禁：若检测到未完成恢复，禁止继续初始化应用和业务库
pub fn assert_startup_allowed() -> Result<(), String> {
    let (db_dir, app_dir) = resolve_runtime_guard_dirs();
    let token = provided_launch_token();
    check_recovery_guard(db_dir.as_deref(), app_dir.as_deref(), token.as_deref())
}

/// 业务库打开前门禁：在任何 `Connection::open` 创建或打开数据库文件之前强制检查
pub fn assert_db_access_allowed(db_dir: &Path) -> Result<(), String> {
    let app_dir = infer_app_dir_from_db_dir(db_dir);
    let token = provided_launch_token();
    check_recovery_guard(Some(db_dir), app_dir.as_deref(), token.as_deref())
}

/// 若本次由安全升级器拉起做首次启动就绪验收，则原子写入启动就绪回执 JSON；
/// 返回 `true` 表示调用方设置了测试专用 `PH_UPDATER_EXIT_AFTER_READY=1` 需在写回执后干净退出。
pub fn emit_updater_ready_receipt_if_requested() -> Result<bool, String> {
    let Some(ready_path_raw) = std::env::var_os("PH_UPDATER_READY_FILE").filter(|v| !v.is_empty())
    else {
        return Ok(false);
    };
    let Some(token) = provided_launch_token() else {
        return Err("缺少 PH_UPDATER_LAUNCH_TOKEN，无法签发升级启动就绪回执".to_string());
    };

    let ready_path = PathBuf::from(ready_path_raw);
    if let Some(parent) = ready_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("创建升级启动回执目录失败: {}", e))?;
    }

    let exe_path = std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let receipt = StartupReadyReceipt {
        status: "ready",
        launch_token: token,
        pid: std::process::id(),
        exe_path,
        ready_at: Utc::now().to_rfc3339(),
    };
    let serialized = serde_json::to_string_pretty(&receipt).map_err(|e| e.to_string())?;

    let tmp_path = ready_path.with_extension(format!("tmp.{}", std::process::id()));
    std::fs::write(&tmp_path, serialized)
        .map_err(|e| format!("写入临时启动就绪回执失败: {}", e))?;
    if let Err(err) = std::fs::rename(&tmp_path, &ready_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("原子落盘启动就绪回执失败: {}", err));
    }

    let exit_after_ready = std::env::var("PH_UPDATER_EXIT_AFTER_READY")
        .map(|v| v.trim() == "1")
        .unwrap_or(false);
    Ok(exit_after_ready)
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn make_sandbox(tag: &str) -> (PathBuf, PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("ph_guard_{}_{}", tag, Uuid::new_v4()));
        let db_dir = root.join("com.personalhub.desktop");
        let app_dir = root.join("Personal Hub");
        std::fs::create_dir_all(&db_dir).unwrap();
        std::fs::create_dir_all(&app_dir).unwrap();
        (root, db_dir, app_dir)
    }

    #[test]
    fn guard_allows_clean_state_and_blocks_rollback_or_applying_locks() {
        let (root, db_dir, app_dir) = make_sandbox("states");

        // 1. 无锁无清单：放行
        assert!(check_recovery_guard(Some(&db_dir), Some(&app_dir), None).is_ok());

        // 2. rolling_back 锁存在：无条件拒绝，防止回滚中断后打开应用建空库
        let lock_path = db_dir.join(RECOVERY_LOCK_FILE);
        std::fs::write(
            &lock_path,
            r#"{"version":1,"id":"id-1","mode":"rolling_back"}"#,
        )
        .unwrap();
        assert!(check_recovery_guard(Some(&db_dir), Some(&app_dir), None).is_err());
        assert!(check_recovery_guard(Some(&db_dir), Some(&app_dir), Some("any-token")).is_err());

        // 3. 损坏的锁文件：fail-closed 拒绝
        std::fs::write(&lock_path, "{broken-json").unwrap();
        assert!(check_recovery_guard(Some(&db_dir), Some(&app_dir), None).is_err());

        // 4. verifying_launch 仅对持有匹配 launchToken 的受控验证进程放行，普通启动仍拒绝
        let token = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4";
        std::fs::write(
            &lock_path,
            format!(r#"{{"version":1,"id":"id-2","mode":"verifying_launch","launchToken":"{}"}}"#, token),
        )
        .unwrap();
        std::fs::write(
            app_dir.join(UPGRADE_MANIFEST_FILE),
            format!(r#"{{"version":1,"phase":"verifying_launch","launchToken":"{}"}}"#, token),
        )
        .unwrap();
        assert!(check_recovery_guard(Some(&db_dir), Some(&app_dir), None).is_err());
        assert!(check_recovery_guard(Some(&db_dir), Some(&app_dir), Some("wrong-token")).is_err());
        assert!(check_recovery_guard(Some(&db_dir), Some(&app_dir), Some(token)).is_ok());

        // 5. 一旦进入 rollback-state.json，即使带有原 token 也必须一律阻断
        std::fs::write(app_dir.join(ROLLBACK_JOURNAL_FILE), r#"{"id":"id-2"}"#).unwrap();
        assert!(check_recovery_guard(Some(&db_dir), Some(&app_dir), Some(token)).is_err());

        // 6. 清理全部恢复文件后恢复放行
        std::fs::remove_file(app_dir.join(ROLLBACK_JOURNAL_FILE)).unwrap();
        std::fs::remove_file(app_dir.join(UPGRADE_MANIFEST_FILE)).unwrap();
        std::fs::remove_file(&lock_path).unwrap();
        assert!(check_recovery_guard(Some(&db_dir), Some(&app_dir), None).is_ok());

        let _ = std::fs::remove_dir_all(&root);
    }
}
