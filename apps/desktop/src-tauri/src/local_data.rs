//! 协调本机数据库和应用数据的导入、备份及恢复流程。

use std::path::PathBuf;
use tauri::{AppHandle, Manager};

pub(crate) fn isolated_data_dir() -> Option<PathBuf> {
    nonempty_env_path("PH_ISOLATED_DATA_DIR")
}

pub(crate) fn nonempty_env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
}

pub(crate) fn app_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_local_data_dir().map_err(|err| err.to_string())
}
