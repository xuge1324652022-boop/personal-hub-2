use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{path::PathBuf, sync::{Arc, OnceLock}, time::Duration};
use url::Url;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub url: String,
    pub anon_key: String,
}

fn root() -> Result<PathBuf, String> {
    crate::local_data::isolated_data_dir()
        .or_else(|| {
            crate::local_data::nonempty_env_path("PH_LOCALAPPDATA")
                .or_else(|| crate::local_data::nonempty_env_path("LOCALAPPDATA"))
                .map(|base| base.join("com.personalhub.desktop"))
        })
        .ok_or_else(|| "无法定位本机配置目录".to_string())
}
fn endpoint(input: &str) -> Result<String, String> {
    let u = Url::parse(input.trim()).map_err(|_| "请输入完整的 HTTPS 服务地址")?;
    if u.scheme() != "https"
        || u.path() != "/"
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
        || !matches!(u.host(),Some(url::Host::Domain(h)) if h.contains('.') && !h.ends_with(".localhost") && !h.ends_with('.'))
    {
        return Err("仅允许 HTTPS 域名，可含端口，请勿填写路径、账号或数据库连接串".into());
    }
    Ok(u.origin().ascii_serialization())
}
fn public_key(key: &str) -> bool {
    if key.len() > 4096 || !key.is_ascii() {
        return false;
    }
    if let Some(s) = key.strip_prefix("sb_publishable_") {
        return s.len() >= 16
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    }
    let parts: Vec<_> = key.split('.').collect();
    parts.len() == 3
        && !parts[0].is_empty()
        && !parts[2].is_empty()
        && URL_SAFE_NO_PAD
            .decode(parts[1])
            .ok()
            .and_then(|v| serde_json::from_slice::<Value>(&v).ok())
            .is_some_and(|v| v["role"] == "anon")
}
pub fn active() -> Option<&'static Profile> {
    static ACTIVE: OnceLock<Option<Profile>> = OnceLock::new();
    ACTIVE
        .get_or_init(|| {
            let bytes = std::fs::read(root().ok()?.join("cloud-server.json")).ok()?;
            let p: Profile = serde_json::from_slice(&bytes).ok()?;
            (endpoint(&p.url).ok()? == p.url && public_key(&p.anon_key)).then_some(p)
        })
        .as_ref()
}
pub fn scope() -> Option<String> {
    active().map(|p| format!("{:x}", Sha256::digest(p.url.as_bytes())))
}
pub fn data_dir() -> Option<PathBuf> {
    scope().map(|s| root().expect("active profile root").join("servers").join(s))
}
pub fn credential(key: &str) -> String {
    scope().map_or_else(|| key.to_string(), |s| format!("Server:{s}:{key}"))
}

async fn read_json(response: reqwest::Response) -> Result<Value, String> {
    let mut r = response
        .error_for_status()
        .map_err(|_| "服务器拒绝请求，请检查公开密钥和服务路由")?;
    let mut bytes = Vec::new();
    while let Some(chunk) = r.chunk().await.map_err(|_| "读取服务响应失败")? {
        if bytes.len() + chunk.len() > 65536 {
            return Err("服务响应过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "服务器未返回有效 JSON".into())
}

async fn verify(mut p: Profile) -> Result<(Profile, bool), String> {
    p.url = endpoint(&p.url)?;
    p.anon_key = p.anon_key.trim().into();
    let client = reqwest::Client::builder()
        .no_proxy()
        .dns_resolver(Arc::new(crate::native_network::PublicResolver))
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "网络组件初始化失败")?;
    if p.anon_key.is_empty() {
        let response = client
            .get(format!("{}/.well-known/personal-hub.json", p.url))
            .send()
            .await
            .map_err(|_| "无法连接服务器，请检查域名和 HTTPS 证书")?;
        let v = read_json(response)
            .await
            .map_err(|_| "未找到自动配置，请展开高级设置填写公开密钥")?;
        p.anon_key = v["anonKey"].as_str().unwrap_or_default().into();
    }
    if !public_key(&p.anon_key) {
        return Err("只接受 Supabase publishable 或 anon 公钥，请勿输入管理密钥".into());
    }
    let get = |path: &str| {
        client
            .get(format!("{}{path}", p.url))
            .header("apikey", &p.anon_key)
    };
    let auth = read_json(
        get("/auth/v1/settings")
            .send()
            .await
            .map_err(|_| "认证服务不可达，请检查 HTTPS 证书")?,
    )
    .await?;
    let google = auth["external"]["google"]
        .as_bool()
        .ok_or("不是兼容的 Supabase Auth 服务")?;
    let db = read_json(
        get("/rest/v1/tasks?select=id&limit=0")
            .send()
            .await
            .map_err(|_| "数据服务不可达")?,
    )
    .await
    .map_err(|_| "请检查 REST 服务、公开角色访问权限和 Personal Hub 数据库迁移")?;
    if !db.as_array().is_some_and(Vec::is_empty) {
        return Err("待办接口不兼容".into());
    }
    Ok((p, google))
}

#[tauri::command]
pub async fn check_cloud_server(profile: Profile) -> Result<Value, String> {
    let (p, google) = verify(profile).await?;
    Ok(serde_json::json!({"url":p.url,"google":google}))
}

#[tauri::command]
pub async fn select_cloud_server(profile: Option<Profile>) -> Result<(), String> {
    let dir = root()?;
    let path = dir.join("cloud-server.json");
    if let Some(candidate) = profile {
        let (p, _) = verify(candidate).await?;
        std::fs::create_dir_all(&dir).map_err(|_| "无法创建本机配置目录")?;
        let tmp = dir.join(format!("cloud-{}.tmp", uuid::Uuid::new_v4()));
        let encoded = serde_json::to_vec(&p).map_err(|_| "配置编码失败")?;
        if std::fs::write(&tmp, encoded).is_err() {
            let _ = std::fs::remove_file(&tmp);
            return Err("无法写入配置".into());
        }
        if std::fs::rename(&tmp, path).is_err() {
            let _ = std::fs::remove_file(&tmp);
            return Err("无法保存服务器配置".into());
        }
    } else if path.exists() {
        std::fs::remove_file(path).map_err(|_| "无法恢复默认服务器")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn server_policy() {
        for bad in [
            "http://hub.example.org",
            "https://user@hub.example.org",
            "https://hub.example.org/path",
            "https://localhost",
            "https://127.0.0.1",
            "https://hub.example.org?q=1",
        ] {
            assert!(endpoint(bad).is_err())
        }
        assert_eq!(
            endpoint("https://Hub.example.org:8443/").unwrap(),
            "https://hub.example.org:8443"
        );
        assert!(!public_key("sb_secret_abcdefghijklmnopqrst"));
        for role in ["anon", "service_role", "authenticated"] {
            let payload = URL_SAFE_NO_PAD.encode(serde_json::json!({"role":role}).to_string());
            assert_eq!(public_key(&format!("a.{payload}.c")), role == "anon");
        }
    }
}
