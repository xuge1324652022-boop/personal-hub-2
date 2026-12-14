// 凭据管理器适配层：在 Windows 平台直接集成 Windows 凭据管理器 (Advapi32 CredWriteW/CredReadW/CredDeleteW)
// 遵循规格书安全基线：API 密钥不以明文存储在应用 localStorage 中，而是交由系统级凭据保管箱加密托管。

#[cfg(target_os = "windows")]
pub mod wincred {
    use crate::windows_string::to_wide;
    use std::ffi::c_void;
    use std::ptr::null_mut;

    const CRED_TYPE_GENERIC: u32 = 1;
    const CRED_PERSIST_LOCAL_MACHINE: u32 = 2;

    #[repr(C)]
    struct CredentialW {
        flags: u32,
        r#type: u32,
        target_name: *mut u16,
        comment: *mut u16,
        last_written: [u32; 2],
        credential_blob_size: u32,
        credential_blob: *mut u8,
        persist: u32,
        attribute_count: u32,
        attributes: *mut c_void,
        target_alias: *mut u16,
        user_name: *mut u16,
    }

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn CredWriteW(credential: *const CredentialW, flags: u32) -> i32;
        fn CredReadW(
            target_name: *const u16,
            r#type: u32,
            flags: u32,
            credential: *mut *mut CredentialW,
        ) -> i32;
        fn CredFree(buffer: *mut c_void);
        fn CredDeleteW(target_name: *const u16, r#type: u32, flags: u32) -> i32;
    }

    pub fn write_credential(target: &str, secret: &str) -> Result<(), String> {
        let mut wide_target = to_wide(target);
        let mut user_name = to_wide("PersonalHubUser");
        let secret_bytes = secret.as_bytes();

        let cred = CredentialW {
            flags: 0,
            r#type: CRED_TYPE_GENERIC,
            target_name: wide_target.as_mut_ptr(),
            comment: null_mut(),
            last_written: [0, 0],
            credential_blob_size: secret_bytes.len() as u32,
            credential_blob: secret_bytes.as_ptr() as *mut u8,
            persist: CRED_PERSIST_LOCAL_MACHINE,
            attribute_count: 0,
            attributes: null_mut(),
            target_alias: null_mut(),
            user_name: user_name.as_mut_ptr(),
        };

        let res = unsafe { CredWriteW(&cred, 0) };
        if res == 0 {
            let err = std::io::Error::last_os_error();
            return Err(format!("Windows 凭据写入失败 (CredWriteW): {}", err));
        }
        Ok(())
    }

    pub fn read_credential(target: &str) -> Result<Option<String>, String> {
        let wide_target = to_wide(target);
        let mut cred_ptr: *mut CredentialW = null_mut();

        let res = unsafe { CredReadW(wide_target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut cred_ptr) };
        if res == 0 {
            let err = std::io::Error::last_os_error();
            // 1168 = ERROR_NOT_FOUND (未找到该凭据)
            if err.raw_os_error() == Some(1168) {
                return Ok(None);
            }
            return Err(format!("Windows 凭据读取失败 (CredReadW): {}", err));
        }

        if cred_ptr.is_null() {
            return Ok(None);
        }

        let secret = unsafe {
            let blob_ptr = (*cred_ptr).credential_blob;
            let blob_len = (*cred_ptr).credential_blob_size as usize;
            let s = if blob_ptr.is_null() || blob_len == 0 {
                String::new()
            } else {
                let slice = std::slice::from_raw_parts(blob_ptr, blob_len);
                let decoded = String::from_utf8_lossy(slice).to_string();
                // 释放 Win32 凭据堆缓冲前先安全擦除明文，避免凭据残留
                for offset in 0..blob_len {
                    std::ptr::write_volatile(blob_ptr.add(offset), 0);
                }
                std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
                decoded
            };
            CredFree(cred_ptr as *mut c_void);
            s
        };

        Ok(Some(secret))
    }

    pub fn delete_credential(target: &str) -> Result<(), String> {
        let wide_target = to_wide(target);
        let res = unsafe { CredDeleteW(wide_target.as_ptr(), CRED_TYPE_GENERIC, 0) };
        if res == 0 {
            let err = std::io::Error::last_os_error();
            // 凭据本身不存在时，视为清理成功
            if err.raw_os_error() == Some(1168) {
                return Ok(());
            }
            return Err(format!("Windows 凭据删除失败 (CredDeleteW): {}", err));
        }
        Ok(())
    }
}

#[cfg(not(target_os = "windows"))]
pub mod wincred {
    const UNSUPPORTED: &str = "当前平台未接入系统级安全凭据存储（仅支持 Windows 凭据管理器）";

    pub fn write_credential(_target: &str, _secret: &str) -> Result<(), String> {
        // 明确失败而非静默丢弃：调用方应向用户呈现真实的存储不可用状态。
        Err(UNSUPPORTED.to_string())
    }

    pub fn read_credential(_target: &str) -> Result<Option<String>, String> {
        Err(UNSUPPORTED.to_string())
    }

    pub fn delete_credential(_target: &str) -> Result<(), String> {
        Err(UNSUPPORTED.to_string())
    }
}

// ================= Tauri 命令导出 =================

fn save_secure_api_key_inner(key_id: String, api_key: String) -> Result<bool, String> {
    let target = crate::cloud_server::credential(&format!("PersonalHub:ApiKey:{}", key_id.trim()));
    if api_key.trim().is_empty() {
        wincred::delete_credential(&target)?;
    } else {
        wincred::write_credential(&target, api_key.trim())?;
    }
    Ok(true)
}

fn get_secure_api_key_inner(key_id: String) -> Result<Option<String>, String> {
    let target = crate::cloud_server::credential(&format!("PersonalHub:ApiKey:{}", key_id.trim()));
    wincred::read_credential(&target)
}

fn delete_secure_api_key_inner(key_id: String) -> Result<bool, String> {
    let target = crate::cloud_server::credential(&format!("PersonalHub:ApiKey:{}", key_id.trim()));
    wincred::delete_credential(&target)?;
    Ok(true)
}

#[tauri::command]
pub fn save_secure_api_key(
    window: tauri::WebviewWindow,
    key_id: String,
    api_key: String,
) -> Result<bool, String> {
    crate::ensure_main_window_origin(&window)?;
    save_secure_api_key_inner(key_id, api_key)
}

#[tauri::command]
pub fn get_secure_api_key(
    window: tauri::WebviewWindow,
    key_id: String,
) -> Result<Option<String>, String> {
    crate::ensure_main_window_origin(&window)?;
    get_secure_api_key_inner(key_id)
}

#[tauri::command]
pub fn delete_secure_api_key(
    window: tauri::WebviewWindow,
    key_id: String,
) -> Result<bool, String> {
    crate::ensure_main_window_origin(&window)?;
    delete_secure_api_key_inner(key_id)
}

#[tauri::command]
pub fn get_secure_storage_info() -> Result<serde_json::Value, String> {
    let is_windows = cfg!(target_os = "windows");
    Ok(serde_json::json!({
        "available": is_windows,
        "backend": if is_windows { "windows_credential_manager" } else { "unsupported" },
        "name": if is_windows { "Windows 凭据管理器" } else { "不受支持的平台" }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_windows_credential_manager_roundtrip() {
        let test_key_id = "test-provider-test-roundtrip-key";
        let secret = "sk-test-secret-value-1234567890";

        // 1. 写入凭据
        let save_res = save_secure_api_key_inner(test_key_id.to_string(), secret.to_string());
        assert!(save_res.is_ok(), "写入凭据应当成功: {:?}", save_res.err());

        // 2. 读取凭据
        let read_res = get_secure_api_key_inner(test_key_id.to_string());
        assert!(read_res.is_ok(), "读取凭据应当成功: {:?}", read_res.err());
        assert_eq!(read_res.unwrap(), Some(secret.to_string()), "读取出的凭据应当与写入内容完全一致");

        // 3. 删除凭据
        let del_res = delete_secure_api_key_inner(test_key_id.to_string());
        assert!(del_res.is_ok(), "删除凭据应当成功: {:?}", del_res.err());

        // 4. 再次读取凭据应当为 None
        let read_after_del = get_secure_api_key_inner(test_key_id.to_string());
        assert!(read_after_del.is_ok(), "删除后读取不应报错: {:?}", read_after_del.err());
        assert_eq!(read_after_del.unwrap(), None, "删除后读取应当返回 None");
    }
}
