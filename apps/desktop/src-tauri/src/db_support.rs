//! 为业务 SQLite 库提供路径解析、恢复门禁、连接初始化和事务迁移。

use rusqlite::{Connection, TransactionBehavior, params};
use std::path::{Path, PathBuf};
use tauri::AppHandle;

use crate::local_data::app_data_dir;

pub(crate) fn workbench_database_path(
    app: &AppHandle,
    override_env: &str,
    filename: &str,
) -> Result<PathBuf, String> {
    let base = if let Some(path) = std::env::var(override_env).ok().filter(|v| !v.trim().is_empty()) {
        PathBuf::from(path)
    } else if let Some(path) = std::env::var("PH_LOCALAPPDATA")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .or_else(|| std::env::var("LOCALAPPDATA").ok().filter(|v| !v.trim().is_empty()))
    {
        PathBuf::from(path).join("com.personalhub.desktop")
    } else {
        app_data_dir(app).map_err(|error| format!("无法解析本地应用数据目录：{error}"))?
    };
    Ok(crate::cloud_server::data_dir().unwrap_or(base).join(filename))
}

pub(crate) fn prepare_database_directory(directory: &Path, label: &str) -> Result<(), String> {
    crate::recovery_guard::assert_db_access_allowed(directory)?;
    std::fs::create_dir_all(directory).map_err(|error| format!("创建{label}数据库目录失败：{error}"))
}

/// 先检查恢复锁，再打开仓库并设置 SQLite 的连接约束。
pub(crate) fn open_database_connection(
    path: &Path,
    label: &str,
    synchronous_normal: bool,
) -> Result<Connection, String> {
    let parent = path
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .ok_or_else(|| format!("无法定位{label}数据库目录"))?;
    prepare_database_directory(parent, label)?;
    let conn = Connection::open(path).map_err(|error| format!("打开{label}本地数据库失败：{error}"))?;
    conn.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(|error| format!("设置 SQLite 等待时限失败：{error}"))?;
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")
        .map_err(|error| format!("初始化 SQLite 连接参数失败：{error}"))?;
    if synchronous_normal {
        conn.execute_batch("PRAGMA synchronous = NORMAL;")
            .map_err(|error| format!("初始化 SQLite 连接参数失败：{error}"))?;
    }
    Ok(conn)
}

/// 迁移 SQL 与版本登记在同一事务中提交，失败后可从同一版本重试。
pub(crate) fn apply_recorded_migrations(
    conn: &mut Connection,
    table: &str,
    migrations: &[(i64, &str, &str)],
    now_ms: fn() -> i64,
) -> Result<(), String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("开启迁移事务失败：{error}"))?;
    tx.execute_batch(&format!("CREATE TABLE IF NOT EXISTS {table} (
        version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL
    )"))
    .map_err(|error| format!("初始化迁移版本表失败：{error}"))?;

    // 表名由各仓库以固定字符串传入，迁移数据通过参数绑定。
    let exists = format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE version = ?1)");
    let insert = format!("INSERT INTO {table} (version, name, applied_at) VALUES (?1, ?2, ?3)");
    for (version, name, sql) in migrations {
        let applied: bool = tx.query_row(&exists, [version], |row| row.get(0))
            .map_err(|error| format!("检查迁移状态失败：{error}"))?;
        if !applied {
            tx.execute_batch(sql).map_err(|error| format!("执行迁移 {name} 失败：{error}"))?;
            tx.execute(&insert, params![version, name, now_ms()])
                .map_err(|error| format!("记录迁移版本 {name} 失败：{error}"))?;
        }
    }
    tx.commit().map_err(|error| format!("提交迁移事务失败：{error}"))
}

pub(crate) fn utc_now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

#[cfg(test)]
pub(crate) fn temp_db_path(label: &str, filename: &str) -> PathBuf {
    let directory = std::env::temp_dir().join(format!("personal-hub-test-{label}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&directory).expect("create isolated database test directory");
    directory.join(filename)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recorded_migrations_rollback_on_failure_and_can_be_retried() {
        let mut conn = Connection::open_in_memory().unwrap();
        let first = (1, "fixture", "CREATE TABLE fixture (id INTEGER)");
        let broken = (2, "broken", "INSERT INTO missing_table VALUES (1)");
        assert!(apply_recorded_migrations(&mut conn, "_migrations", &[first, broken], || 1).is_err());
        assert!(!conn.table_exists(None, "fixture").unwrap());

        for _ in 0..2 {
            apply_recorded_migrations(&mut conn, "_migrations", &[first], || 1).unwrap();
        }
        let count: i64 = conn.query_row("SELECT count(*) FROM _migrations", [], |row| row.get(0)).unwrap();
        assert_eq!(count, 1);
    }
}
