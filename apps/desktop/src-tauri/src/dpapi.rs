//! 封装 Windows DPAPI 并负责系统返回缓冲区的清零和释放。

pub(crate) fn protect(data: &[u8], entropy: Option<&[u8]>) -> Result<Vec<u8>, String> {
    transform(data, entropy, true)
}

pub(crate) fn unprotect(data: &[u8], entropy: Option<&[u8]>) -> Result<Vec<u8>, String> {
    transform(data, entropy, false)
}

#[cfg(windows)]
fn transform(data: &[u8], entropy: Option<&[u8]>, protect: bool) -> Result<Vec<u8>, String> {
    use std::{ffi::c_void, ptr::{null, null_mut}};

    #[repr(C)]
    struct Blob {
        len: u32,
        data: *mut u8,
    }

    impl Blob {
        fn from_bytes(bytes: &[u8]) -> Result<Self, String> {
            let len = u32::try_from(bytes.len()).map_err(|_| "DPAPI 输入过大")?;
            let data = if bytes.is_empty() {
                null_mut()
            } else {
                bytes.as_ptr().cast_mut()
            };
            Ok(Self { len, data })
        }
    }

    struct Output(Blob);
    impl Drop for Output {
        fn drop(&mut self) {
            if !self.0.data.is_null() {
                let len = self.0.len as usize;
                // 在释放 Win32 堆内存前安全擦除明文/输出缓冲区，避免凭据残留在进程堆中
                unsafe {
                    for offset in 0..len {
                        std::ptr::write_volatile(self.0.data.add(offset), 0);
                    }
                    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
                    LocalFree(self.0.data.cast());
                }
                self.0.data = null_mut();
                self.0.len = 0;
            }
        }
    }

    #[link(name = "crypt32")]
    unsafe extern "system" {
        fn CryptProtectData(
            input: *const Blob, description: *const u16, entropy: *const Blob,
            reserved: *mut c_void, prompt: *mut c_void, flags: u32, output: *mut Blob,
        ) -> i32;
        fn CryptUnprotectData(
            input: *const Blob, description: *mut *mut u16, entropy: *const Blob,
            reserved: *mut c_void, prompt: *mut c_void, flags: u32, output: *mut Blob,
        ) -> i32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn LocalFree(memory: *mut c_void) -> *mut c_void;
    }

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 1;
    if !protect && data.is_empty() {
        return Err("Windows DPAPI 密文不能为空".into());
    }
    let input = Blob::from_bytes(data)?;
    let entropy = entropy.map(Blob::from_bytes).transpose()?;
    let entropy = entropy.as_ref().map_or(null(), std::ptr::from_ref);
    let mut output = Output(Blob { len: 0, data: null_mut() });
    // DPAPI reads the input blobs and allocates the output with LocalAlloc.
    let ok = unsafe {
        if protect {
            CryptProtectData(&input, null(), entropy, null_mut(), null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN, &mut output.0)
        } else {
            CryptUnprotectData(&input, null_mut(), entropy, null_mut(), null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN, &mut output.0)
        }
    };
    if ok == 0 {
        output.0.data = null_mut();
        output.0.len = 0;
        return Err(format!("Windows DPAPI 操作失败：{}", std::io::Error::last_os_error()));
    }
    if output.0.len == 0 {
        if protect {
            return Err("Windows DPAPI 未返回有效密文".into());
        }
        return Ok(Vec::new());
    }
    if output.0.data.is_null() {
        return Err("Windows DPAPI 未返回有效数据".into());
    }
    Ok(unsafe { std::slice::from_raw_parts(output.0.data, output.0.len as usize) }.to_vec())
}

#[cfg(not(windows))]
fn transform(_: &[u8], _: Option<&[u8]>, _: bool) -> Result<Vec<u8>, String> {
    Err("当前系统不支持 Windows DPAPI".into())
}
