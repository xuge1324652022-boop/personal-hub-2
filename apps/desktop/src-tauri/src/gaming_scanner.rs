//! 读取本机游戏平台安装信息并归一化为候选游戏条目。

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScannedGameCandidate {
  pub title: String,
  pub platform_id: String,
  pub external_game_id: Option<String>,
  pub install_dir: Option<String>,
  pub executable_path: Option<String>,
  pub manifest_source: String,
  pub already_in_library: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanLocalGamesResult {
  pub scanned_at: i64,
  pub items: Vec<ScannedGameCandidate>,
  pub total_found: usize,
  pub new_found: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportInstalledGameInput {
  pub title: String,
  pub platform_id: String,
  pub external_game_id: Option<String>,
  pub install_dir: Option<String>,
  pub executable_path: Option<String>,
  pub category: Option<String>,
  pub excluded: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchImportInstalledResult {
  pub imported_at: i64,
  pub inserted_count: usize,
  pub duplicate_count: usize,
}

#[derive(Deserialize)]
struct EpicItemManifest {
  #[serde(rename = "DisplayName")]
  display_name: Option<String>,
  #[serde(rename = "AppName")]
  app_name: Option<String>,
  #[serde(rename = "CatalogItemId")]
  catalog_item_id: Option<String>,
  #[serde(rename = "InstallLocation")]
  install_location: Option<String>,
  #[serde(rename = "LaunchExecutable")]
  launch_executable: Option<String>,
}

/// 扫描 Epic Games Launcher 本机已安装清单（C:\ProgramData\Epic\EpicGamesLauncher\Data\Manifests\*.item）
pub fn scan_epic_manifests_from_dir(dir: &Path) -> Vec<ScannedGameCandidate> {
  let mut items = Vec::new();
  let Ok(entries) = fs::read_dir(dir) else {
    return items;
  };

  for entry in entries.flatten() {
    let path = entry.path();
    if path.extension().and_then(|ext| ext.to_str()) != Some("item") {
      continue;
    }
    let Ok(content) = fs::read_to_string(&path) else {
      continue;
    };
    let Ok(manifest) = serde_json::from_str::<EpicItemManifest>(&content) else {
      continue;
    };

    let Some(title) = manifest.display_name.map(|s| s.trim().to_string()) else {
      continue;
    };
    if title.is_empty() {
      continue;
    }

    // 排除编辑器、运行时组件
    let lower_title = title.to_lowercase();
    if lower_title.contains("unreal engine")
      || lower_title.contains("epic online services")
      || lower_title.contains("prerequisites")
    {
      continue;
    }

    let external_game_id = manifest
      .catalog_item_id
      .or(manifest.app_name)
      .map(|s| s.trim().to_string())
      .filter(|s| !s.is_empty());

    let install_dir = manifest.install_location.map(|s| s.trim().to_string());
    let executable_path = match (&install_dir, &manifest.launch_executable) {
      (Some(base), Some(exe)) if !exe.trim().is_empty() => {
        let p = PathBuf::from(base).join(exe.trim());
        Some(p.to_string_lossy().to_string())
      }
      _ => None,
    };

    items.push(ScannedGameCandidate {
      title,
      platform_id: "epic".to_string(),
      external_game_id,
      install_dir,
      executable_path,
      manifest_source: "epic_manifest".to_string(),
      already_in_library: false,
    });
  }

  items
}

/// 获取当前系统的 ProgramData 目录
fn get_program_data_dir() -> PathBuf {
  if let Ok(pd) = std::env::var("ProgramData") {
    PathBuf::from(pd)
  } else if let Ok(all_users) = std::env::var("ALLUSERSPROFILE") {
    PathBuf::from(all_users)
  } else {
    PathBuf::from(r"C:\ProgramData")
  }
}

/// 扫描默认路径下的 Epic 游戏清单
pub fn scan_epic_manifests() -> Vec<ScannedGameCandidate> {
  let manifests_dir = get_program_data_dir()
    .join("Epic")
    .join("EpicGamesLauncher")
    .join("Data")
    .join("Manifests");
  scan_epic_manifests_from_dir(&manifests_dir)
}

#[cfg(windows)]
mod win_scanner {
  use super::*;
  use std::path::PathBuf;
  use windows_registry::{CURRENT_USER, LOCAL_MACHINE};

  /// 扫描 GOG 注册表条目
  pub fn scan_gog_registry() -> Vec<ScannedGameCandidate> {
    let mut items = Vec::new();
    let roots = [
      (LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\GOG.com\Games"),
      (LOCAL_MACHINE, r"SOFTWARE\GOG.com\Games"),
    ];

    for (hkey, subkey_path) in roots {
      let Ok(key) = hkey.open(subkey_path) else {
        continue;
      };
      let Ok(subkeys) = key.keys() else {
        continue;
      };
      for subkey_name in subkeys {
        let Ok(game_key) = key.open(&subkey_name) else {
          continue;
        };

        let title_opt: Option<String> = game_key
          .get_string("GAMENAME")
          .or_else(|_| game_key.get_string("gameName"))
          .ok()
          .map(|s| s.to_string())
          .map(|s| s.trim().to_string())
          .filter(|s| !s.is_empty());

        let Some(title) = title_opt else {
          continue;
        };

        let external_game_id: Option<String> = game_key
          .get_string("GAMEID")
          .or_else(|_| game_key.get_string("gameID"))
          .ok()
          .map(|s| s.to_string())
          .map(|s| s.trim().to_string())
          .filter(|s| !s.is_empty())
          .or_else(|| Some(subkey_name.clone()));

        let install_dir: Option<String> = game_key
          .get_string("PATH")
          .or_else(|_| game_key.get_string("path"))
          .ok()
          .map(|s| s.to_string())
          .map(|s| s.trim().to_string());

        let exe_name: Option<String> = game_key
          .get_string("EXE")
          .or_else(|_| game_key.get_string("exe"))
          .ok()
          .map(|s| s.to_string());

        let executable_path = match (&install_dir, &exe_name) {
          (Some(base), Some(exe)) if !exe.trim().is_empty() => {
            Some(PathBuf::from(base).join(exe.trim()).to_string_lossy().to_string())
          }
          _ => None,
        };

        items.push(ScannedGameCandidate {
          title,
          platform_id: "gog".to_string(),
          external_game_id,
          install_dir,
          executable_path,
          manifest_source: "gog_registry".to_string(),
          already_in_library: false,
        });
      }
    }

    items
  }

  fn is_noise_software(title: &str, publisher: Option<&str>) -> bool {
    let lower_title = title.to_lowercase();
    let lower_pub = publisher.unwrap_or("").to_lowercase();

    // 过滤 Windows 更新与运行库
    if lower_title.starts_with("kb") && lower_title.chars().skip(2).all(|c| c.is_ascii_digit()) {
      return true;
    }
    let noise_keywords = [
      "microsoft visual c++",
      ".net runtime",
      ".net framework",
      "directx",
      "windows driver",
      "nvidia graphics",
      "intel(r)",
      "amd software",
      "realtek audio",
      "google chrome",
      "mozilla firefox",
      "microsoft edge",
      "node.js",
      "python ",
      "git version",
      "visual studio",
      "personal hub",
      "antigravity",
    ];

    for kw in noise_keywords {
      if lower_title.contains(kw) || lower_pub.contains(kw) {
        return true;
      }
    }
    false
  }

  /// 扫描 Windows 系统 Uninstall 注册表项
  pub fn scan_windows_uninstall() -> Vec<ScannedGameCandidate> {
    let mut items = Vec::new();
    let paths = [
      (LOCAL_MACHINE, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
      (LOCAL_MACHINE, r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
      (CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
    ];

    let mut seen_titles = HashSet::new();

    for (hkey, subkey_path) in paths {
      let Ok(key) = hkey.open(subkey_path) else {
        continue;
      };
      let Ok(subkeys) = key.keys() else {
        continue;
      };
      for subkey_name in subkeys {
        let Ok(item_key) = key.open(&subkey_name) else {
          continue;
        };

        let title_opt: Option<String> = item_key
          .get_string("DisplayName")
          .ok()
          .map(|s| s.to_string())
          .map(|s| s.trim().to_string())
          .filter(|s| !s.is_empty());

        let Some(title) = title_opt else {
          continue;
        };

        let publisher: Option<String> = item_key
          .get_string("Publisher")
          .ok()
          .map(|s| s.to_string());
        if is_noise_software(&title, publisher.as_deref()) {
          continue;
        }

        let normalized = title.to_lowercase();
        if !seen_titles.insert(normalized) {
          continue;
        }

        let install_dir: Option<String> = item_key
          .get_string("InstallLocation")
          .ok()
          .map(|s| s.to_string())
          .map(|s| s.trim().to_string())
          .filter(|s| !s.is_empty());

        let display_icon: Option<String> = item_key
          .get_string("DisplayIcon")
          .ok()
          .map(|s| s.to_string())
          .map(|s| s.trim().to_string())
          .filter(|s| !s.is_empty());

        let executable_path = display_icon.and_then(|icon| {
          let clean = icon.split(',').next().unwrap_or(&icon).trim().trim_matches('"');
          if clean.to_lowercase().ends_with(".exe") {
            Some(clean.to_string())
          } else {
            None
          }
        });

        items.push(ScannedGameCandidate {
          title,
          platform_id: "windows".to_string(),
          external_game_id: Some(subkey_name),
          install_dir,
          executable_path,
          manifest_source: "windows_uninstall".to_string(),
          already_in_library: false,
        });
      }
    }

    items
  }
}

#[cfg(not(windows))]
mod win_scanner {
  use super::*;

  pub fn scan_gog_registry() -> Vec<ScannedGameCandidate> {
    Vec::new()
  }

  pub fn scan_windows_uninstall() -> Vec<ScannedGameCandidate> {
    Vec::new()
  }
}

/// 扫描本机所有可用清单（Epic、GOG、Windows PC）
pub fn scan_all_local_installed_manifests() -> Vec<ScannedGameCandidate> {
  let mut all = Vec::new();

  // 1. Epic Games Manifests
  all.extend(scan_epic_manifests());

  // 2. GOG Registry
  all.extend(win_scanner::scan_gog_registry());

  // 3. Windows PC Uninstall
  let mut epic_and_gog_titles = HashSet::new();
  for item in &all {
    epic_and_gog_titles.insert(item.title.trim().to_lowercase());
  }

  let win_items = win_scanner::scan_windows_uninstall();
  for item in win_items {
    // 避免 Windows Uninstall 重复收录已被 Epic / GOG 识别的游戏
    if !epic_and_gog_titles.contains(&item.title.trim().to_lowercase()) {
      all.push(item);
    }
  }

  all
}
