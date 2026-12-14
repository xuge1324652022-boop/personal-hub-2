//! 为 Tauri 构建读取必要配置，并由命令注册表生成桌面 IPC 权限。

include!("src/desktop_commands.rs");

macro_rules! command_names {
    ($($($module:ident)::+ => $command:ident),* $(,)?) => {
        [$(stringify!($command)),*]
    };
}

fn main() {
    // Match Vite's workspace configuration. Only public Auth configuration is embedded.
    let env_file = std::path::Path::new("../../../.env");
    println!("cargo:rerun-if-changed={}", env_file.display());
    let dotenv = std::fs::read_to_string(env_file).unwrap_or_default();
    for key in ["VITE_SUPABASE_URL", "VITE_SUPABASE_ANON_KEY"] {
        println!("cargo:rerun-if-env-changed={key}");
        let value = std::env::var(key).ok().or_else(|| {
            dotenv.lines().find_map(|line| {
                let (name, value) = line.split_once('=')?;
                (name.trim() == key).then(|| value.trim().trim_matches(['"', '\'']).to_string())
            })
        });
        if let Some(value) = value.filter(|value| !value.is_empty() && !value.contains(['\r', '\n'])) {
            println!("cargo:rustc-env={key}={value}");
        }
    }
    println!("cargo:rerun-if-changed=src/desktop_commands.rs");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    let permission_file = std::path::PathBuf::from(
        std::env::var_os("OUT_DIR").expect("Cargo build output directory"),
    )
    .join("desktop-commands.toml");
    let commands = desktop_commands!(command_names);
    std::fs::write(
        &permission_file,
        format!(
            "[[permission]]\nidentifier = \"desktop-commands\"\ndescription = \"Application IPC available to the main WebView\"\ncommands.allow = {commands:?}\n"
        ),
    )
    .expect("write the desktop IPC permission manifest");

    let permission_pattern = permission_file.to_string_lossy().replace('\\', "/");
    let manifest = tauri_build::AppManifest::new()
        .permissions_path_pattern(Box::leak(permission_pattern.into_boxed_str()));
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to run tauri-build")
}
