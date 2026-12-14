//! 处理桌面窗口外观，并向 WebView 同步主题相关配置。

use serde::Deserialize;
use tauri::{Theme, WebviewWindow};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowTheme {
    Light,
    Dark,
}

#[tauri::command]
pub fn set_main_window_appearance(window: WebviewWindow, theme: WindowTheme) -> Result<(), String> {
    if window.label() != "main" {
        return Err("只能调整主窗口外观".into());
    }
    let native_theme = match theme {
        WindowTheme::Light => Theme::Light,
        WindowTheme::Dark => Theme::Dark,
    };

    #[cfg(target_os = "windows")]
    {
        use std::mem::size_of;
        use windows::Win32::{
            Foundation::{COLORREF, HWND},
            Graphics::Dwm::{
                DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR,
                DWMWA_COLOR_DEFAULT, DWMWA_TEXT_COLOR,
            },
            UI::{
                Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW},
                WindowsAndMessaging::{
                    SystemParametersInfoW, SPI_GETHIGHCONTRAST, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
                },
            },
        };

        let mut contrast = HIGHCONTRASTW {
            cbSize: size_of::<HIGHCONTRASTW>() as u32,
            ..Default::default()
        };
        let high_contrast = unsafe {
            SystemParametersInfoW(
                SPI_GETHIGHCONTRAST,
                contrast.cbSize,
                Some((&mut contrast as *mut HIGHCONTRASTW).cast()),
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
            )
        }
        .is_ok()
            && (contrast.dwFlags.0 & HCF_HIGHCONTRASTON.0) != 0;

        let hwnd = HWND(window.hwnd().map_err(|error| error.to_string())?.0);
        window
            .set_theme((!high_contrast).then_some(native_theme))
            .map_err(|error| error.to_string())?;

        let rgb = |r: u32, g: u32, b: u32| COLORREF(r | (g << 8) | (b << 16));
        let (caption, text, border) = if high_contrast {
            let default = COLORREF(DWMWA_COLOR_DEFAULT);
            (default, default, default)
        } else {
            match theme {
                WindowTheme::Light => (rgb(247, 247, 250), rgb(35, 35, 40), rgb(220, 220, 227)),
                WindowTheme::Dark => (rgb(30, 30, 30), rgb(235, 235, 238), rgb(54, 54, 57)),
            }
        };
        for (attribute, color) in [
            (DWMWA_CAPTION_COLOR, caption),
            (DWMWA_TEXT_COLOR, text),
            (DWMWA_BORDER_COLOR, border),
        ] {
            // Earlier Windows builds can still use the native light/dark title-bar theme above.
            let _ = unsafe {
                DwmSetWindowAttribute(
                    hwnd,
                    attribute,
                    (&color as *const COLORREF).cast(),
                    size_of::<COLORREF>() as u32,
                )
            };
        }
    }

    #[cfg(not(target_os = "windows"))]
    window
        .set_theme(Some(native_theme))
        .map_err(|error| error.to_string())?;

    Ok(())
}
