//! 将 Rust 字符串转换为 Win32 API 需要的以空字符结尾的 UTF-16。

pub(crate) fn to_wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}
