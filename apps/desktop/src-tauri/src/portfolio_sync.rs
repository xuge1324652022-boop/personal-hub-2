// 个人求职作品集本机只读同步与白名单目录打开模块
// 安全边界：
// 1. 仅允许访问显式登记的 3 个本机白名单目标 ID（禁止任意路径传入与目录穿越）
// 2. 仅执行只读 JSON 解析与系统文件管理器定位，绝不写入、覆盖或删除原作品集目录内任何文件

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

// P1-2：不再写死开发机用户名。默认指向当前用户主目录下的同名目录，
// 也可通过环境变量覆盖，便于在其他机器或自定义目录结构中定位作品集资料。
const MAIN_PROJECT_ENV: &str = "PH_PORTFOLIO_MAIN_PROJECT";
const GITHUB_PREVIEW_ENV: &str = "PH_PORTFOLIO_GITHUB_PREVIEW";
const CONTENT_JSON_ENV: &str = "PH_PORTFOLIO_CONTENT_JSON";

fn portfolio_home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
}

fn configured_portfolio_path(key: &str) -> Result<Option<PathBuf>, String> {
    let path = std::env::var_os(key).filter(|value| !value.is_empty()).map(PathBuf::from);
    if path.as_ref().is_some_and(|path| !path.is_absolute()) {
        return Err(format!("{key} 必须配置为本机绝对路径"));
    }
    Ok(path)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WhitelistedPortfolioTarget {
    MainProject,
    GithubPreview,
    ContentJson,
}

impl WhitelistedPortfolioTarget {
    pub fn from_id(target_id: &str) -> Result<Self, String> {
        match target_id.trim() {
            "main_project" => Ok(Self::MainProject),
            "github_preview" => Ok(Self::GithubPreview),
            "content_json" => Ok(Self::ContentJson),
            other => Err(format!("安全策略拦截：不允许访问未登记的本机作品集目标 '{}'", other)),
        }
    }

    pub fn path(self) -> Result<PathBuf, String> {
        let override_key = match self {
            Self::MainProject => MAIN_PROJECT_ENV,
            Self::GithubPreview => GITHUB_PREVIEW_ENV,
            Self::ContentJson => CONTENT_JSON_ENV,
        };
        if let Some(path) = configured_portfolio_path(override_key)? {
            return Ok(path);
        }
        if self == Self::ContentJson {
            return Ok(Self::MainProject.path()?.join("portfolio-素材归档")
                .join("本机私有资料").join("个人网站").join("content.json"));
        }
        let home = portfolio_home().filter(|path| path.is_absolute())
            .ok_or("无法定位当前用户的主目录，请设置本机作品集路径")?;
        Ok(home.join("Desktop").join(match self {
            Self::MainProject => "portfolio-vue",
            Self::GithubPreview => "portfolio-github-preview",
            Self::ContentJson => unreachable!(),
        }))
    }

    fn existing_path(self) -> Result<PathBuf, String> {
        let path = self.path()?;
        let exists = if self.is_file() { path.is_file() } else { path.is_dir() };
        if !exists {
            return Err("本机作品集路径不存在，请检查路径配置。".into());
        }
        Ok(path)
    }

    pub fn is_file(self) -> bool {
        matches!(self, Self::ContentJson)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalPortfolioSelectedWork {
    pub id: String,
    pub title_zh: String,
    pub title_en: String,
    pub thumb: Option<String>,
    pub src: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalPortfolioPathStatus {
    pub main_project_exists: bool,
    pub github_preview_exists: bool,
    pub content_json_exists: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalPortfolioSnapshot {
    pub source_path: String,
    pub modified_at_ms: Option<u64>,
    pub file_size_bytes: u64,
    pub name_zh: Option<String>,
    pub name_en: Option<String>,
    pub initials: Option<String>,
    pub tagline_zh: Option<String>,
    pub tagline_en: Option<String>,
    pub role_line_zh: Option<String>,
    pub email: Option<String>,
    pub phones: Vec<String>,
    pub resume_path: Option<String>,
    pub portrait_thumb: Option<String>,
    pub selected_works: Vec<LocalPortfolioSelectedWork>,
    pub color_clip_count: Option<u32>,
    pub experience_count: Option<u32>,
    pub path_status: LocalPortfolioPathStatus,
}

fn read_str(value: Option<&Value>) -> Option<String> {
    value
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

pub fn parse_portfolio_snapshot_value(
    root: &Value,
    source_path: String,
    modified_at_ms: Option<u64>,
    file_size_bytes: u64,
    path_status: LocalPortfolioPathStatus,
) -> LocalPortfolioSnapshot {
    let profile = root.get("profile");
    let identity = profile.and_then(|p| p.get("IDENTITY"));
    let tagline = profile.and_then(|p| p.get("TAGLINE"));
    let role_line = profile.and_then(|p| p.get("ROLE_LINE"));
    let contact = profile.and_then(|p| p.get("CONTACT"));

    let phones = contact
        .and_then(|c| c.get("phones"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| read_str(Some(v)))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let selected_works = root
        .get("selectedWorks")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let id = read_str(item.get("id"))?;
                    let title_zh = read_str(item.get("title").and_then(|t| t.get("zh")))
                        .or_else(|| read_str(item.get("title")))?;
                    let title_en = read_str(item.get("title").and_then(|t| t.get("en")))
                        .unwrap_or_else(|| title_zh.clone());
                    Some(LocalPortfolioSelectedWork {
                        id,
                        title_zh,
                        title_en,
                        thumb: read_str(item.get("thumb")),
                        src: read_str(item.get("src")),
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let color_clip_count = root
        .get("site")
        .and_then(|s| s.get("colorPage"))
        .and_then(|cp| {
            cp.get("CLIP_COUNT")
                .and_then(|v| v.as_u64())
                .or_else(|| cp.get("CLIPS").and_then(|v| v.as_array()).map(|a| a.len() as u64))
        })
        .map(|n| n as u32);

    let experience_count = profile
        .and_then(|p| p.get("EXPERIENCE"))
        .and_then(|v| v.as_array())
        .map(|a| a.len() as u32);

    LocalPortfolioSnapshot {
        source_path,
        modified_at_ms,
        file_size_bytes,
        name_zh: read_str(identity.and_then(|i| i.get("nameZh"))),
        name_en: read_str(identity.and_then(|i| i.get("nameEn"))),
        initials: read_str(identity.and_then(|i| i.get("initials"))),
        tagline_zh: read_str(tagline.and_then(|t| t.get("zh"))),
        tagline_en: read_str(tagline.and_then(|t| t.get("en"))),
        role_line_zh: read_str(role_line.and_then(|r| r.get("zh"))),
        email: read_str(contact.and_then(|c| c.get("email"))),
        phones,
        resume_path: read_str(contact.and_then(|c| c.get("resume"))),
        portrait_thumb: read_str(root.get("portrait").and_then(|p| p.get("thumb")))
            .or_else(|| read_str(root.get("portrait").and_then(|p| p.get("src")))),
        selected_works,
        color_clip_count,
        experience_count,
        path_status,
    }
}

fn read_snapshot_from_path(path: &Path, path_status: LocalPortfolioPathStatus) -> Result<LocalPortfolioSnapshot, String> {
    if !path.exists() {
        return Err(format!("未找到本机作品集配置文件：{}", path.display()));
    }
    let meta = std::fs::metadata(path).map_err(|e| format!("读取配置文件元信息失败: {}", e))?;
    let modified_at_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64);
    let raw = std::fs::read_to_string(path).map_err(|e| format!("读取 content.json 失败: {}", e))?;
    let parsed: Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析 content.json JSON 格式失败: {}", e))?;

    Ok(parse_portfolio_snapshot_value(
        &parsed,
        path.to_string_lossy().to_string(),
        modified_at_ms,
        meta.len(),
        path_status,
    ))
}

#[cfg(target_os = "windows")]
fn open_in_file_manager(path: &Path, is_file: bool) -> Result<(), String> {
    use std::process::Command;

    let path_str = path.to_string_lossy().to_string();
    let mut cmd = Command::new("explorer.exe");
    if is_file {
        cmd.arg(format!("/select,{}", path_str));
    } else {
        cmd.arg(path_str);
    }
    cmd.spawn()
        .map_err(|e| format!("打开系统资源管理器失败: {}", e))?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn open_in_file_manager(path: &Path, is_file: bool) -> Result<(), String> {
    use std::process::Command;
    let target = if is_file {
        path.parent().unwrap_or(path)
    } else {
        path
    };
    Command::new("xdg-open")
        .arg(target)
        .spawn()
        .map_err(|e| format!("打开目录失败: {}", e))?;
    Ok(())
}

/// 返回当前用户存在的作品集目录和文件。检查路径时无需解析 content.json。
#[tauri::command]
pub fn portfolio_read_local_paths() -> std::collections::BTreeMap<&'static str, String> {
    [
        ("main_project", WhitelistedPortfolioTarget::MainProject),
        ("github_preview", WhitelistedPortfolioTarget::GithubPreview),
        ("content_json", WhitelistedPortfolioTarget::ContentJson),
    ]
    .into_iter()
    .filter_map(|(id, target)| {
        let path = target.existing_path().ok()?;
        Some((id, path.to_string_lossy().into_owned()))
    })
    .collect()
}

/// 只读同步本机作品集 content.json 快照（仅限白名单固定路径）
#[tauri::command]
pub fn portfolio_read_local_snapshot() -> Result<LocalPortfolioSnapshot, String> {
    let status = LocalPortfolioPathStatus {
        main_project_exists: WhitelistedPortfolioTarget::MainProject.existing_path().is_ok(),
        github_preview_exists: WhitelistedPortfolioTarget::GithubPreview.existing_path().is_ok(),
        content_json_exists: WhitelistedPortfolioTarget::ContentJson.existing_path().is_ok(),
    };
    let path = WhitelistedPortfolioTarget::ContentJson.existing_path()?;
    read_snapshot_from_path(&path, status)
}

/// 仅允许通过白名单 ID 在系统文件管理器中打开本机作品集目录或定位 content.json
#[tauri::command]
pub fn portfolio_open_local_target(target_id: String) -> Result<bool, String> {
    let target = WhitelistedPortfolioTarget::from_id(&target_id)?;
    let path = target.existing_path()?;
    open_in_file_manager(&path, target.is_file())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn whitelist_rejects_arbitrary_paths() {
        assert!(WhitelistedPortfolioTarget::from_id("main_project").is_ok());
        assert!(WhitelistedPortfolioTarget::from_id("github_preview").is_ok());
        assert!(WhitelistedPortfolioTarget::from_id("content_json").is_ok());
        assert!(WhitelistedPortfolioTarget::from_id("../secret").is_err());
        assert!(WhitelistedPortfolioTarget::from_id(r"C:\Windows\System32").is_err());
        assert!(WhitelistedPortfolioTarget::from_id("").is_err());
    }

    #[test]
    fn parses_portfolio_content_snapshot_accurately() {
        let sample = json!({
            "profile": {
                "IDENTITY": { "nameZh": "示例用户", "nameEn": "Demo User", "initials": "DEMO" },
                "TAGLINE": {
                    "zh": "把想法做成影像，让内容被看见。",
                    "en": "From ideas to images. Making content seen."
                },
                "ROLE_LINE": { "zh": "内容策划 · 影像制作 · AIGC 创作" },
                "CONTACT": {
                    "email": "profile@example.invalid",
                    "phones": ["00000000001", "00000000002"],
                    "resume": "/personal/resume-operations-00000000.pdf"
                },
                "EXPERIENCE": [{}, {}, {}, {}]
            },
            "portrait": { "thumb": "/personal/portrait-400.webp" },
            "selectedWorks": [
                {
                    "id": "personal-sample",
                    "title": { "zh": "示例作品", "en": "Example" },
                    "thumb": "/personal/sample-01-400.webp",
                    "src": "/personal/sample-01-1600.webp"
                }
            ],
            "site": {
                "colorPage": {
                    "CLIP_COUNT": 15,
                    "CLIPS": [1, 2, 3]
                }
            }
        });

        let snap = parse_portfolio_snapshot_value(
            &sample,
            "content.json".to_string(),
            Some(1700000000000),
            4096,
            LocalPortfolioPathStatus {
                main_project_exists: true,
                github_preview_exists: true,
                content_json_exists: true,
            },
        );

        assert_eq!(snap.name_zh.as_deref(), Some("示例用户"));
        assert_eq!(snap.name_en.as_deref(), Some("Demo User"));
        assert_eq!(snap.initials.as_deref(), Some("DEMO"));
        assert_eq!(snap.phones, vec!["00000000001", "00000000002"]);
        assert_eq!(snap.color_clip_count, Some(15));
        assert_eq!(snap.experience_count, Some(4));
        assert_eq!(snap.selected_works.len(), 1);
        assert_eq!(snap.selected_works[0].id, "personal-sample");
    }
}
