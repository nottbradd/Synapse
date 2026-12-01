use std::cell::Cell;
use tauri::{image::Image, tray::TrayIcon, Manager, WebviewWindow, WindowEvent, Wry};
use windows::{
    core::{Owned, PCWSTR},
    Win32::{
        Foundation::{LPARAM, WPARAM},
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::{
            LoadImageW, SendMessageW, HICON, ICON_BIG, IMAGE_ICON, LR_DEFAULTCOLOR, WM_SETICON,
        },
    },
};

// Windows requests small caption and notification-area icons in physical pixels.
// Supplying a whole frame keeps the 16 and 24 px drawings intact on scaled displays.
pub fn small_icon(scale: f64) -> Image<'static> {
    match (16.0 * scale).round() as u32 {
        0..=18 => tauri::include_image!("icons/16x16.png"),
        19..=22 => tauri::include_image!("icons/20x20.png"),
        23..=26 => tauri::include_image!("icons/24x24.png"),
        27..=30 => tauri::include_image!("icons/28x28.png"),
        31..=36 => tauri::include_image!("icons/32x32.png"),
        37..=44 => tauri::include_image!("icons/40x40.png"),
        45..=56 => tauri::include_image!("icons/48x48.png"),
        _ => tauri::include_image!("icons/64x64.png"),
    }
}

fn set_window_icons(window: &WebviewWindow, scale: f64) -> tauri::Result<()> {
    window.set_icon(small_icon(scale))?;
    let owner = window.clone();
    window.run_on_main_thread(move || {
        // Tauri sets ICON_SMALL only. Without ICON_BIG the taskbar stretches
        // the caption icon, losing the dedicated 24 px drawing at 100% DPI.
        thread_local! {
            static TASKBAR: Cell<Option<Owned<HICON>>> = const { Cell::new(None) };
        }
        let Ok(hwnd) = owner.hwnd() else { return };
        let size = (24.0 * scale).round() as i32;
        let resource = PCWSTR(tauri::utils::platform::WINDOWS_APP_ICON_RESOURCE_ID as usize as _);
        unsafe {
            let Ok(module) = GetModuleHandleW(None) else {
                return;
            };
            let Ok(image) = LoadImageW(
                Some(module.into()),
                resource,
                IMAGE_ICON,
                size,
                size,
                LR_DEFAULTCOLOR,
            ) else {
                return;
            };
            // LoadImageW allocated an icon that must outlive the message. Only
            // release our previous handle after Windows has adopted the new one.
            let icon = Owned::new(HICON(image.0));
            SendMessageW(
                hwnd,
                WM_SETICON,
                Some(WPARAM(ICON_BIG as usize)),
                Some(LPARAM(icon.0 as isize)),
            );
            TASKBAR.set(Some(icon));
        }
    })
}

pub fn follow_scale(window: &WebviewWindow, tray: TrayIcon<Wry>) -> tauri::Result<()> {
    set_window_icons(window, window.scale_factor()?)?;
    let app = window.app_handle().clone();
    let label = window.label().to_owned();
    window.on_window_event(move |event| {
        if let WindowEvent::ScaleFactorChanged { scale_factor, .. } = event {
            if let Some(window) = app.get_webview_window(&label) {
                let _ = set_window_icons(&window, *scale_factor);
            }
            if let Ok(Some(primary)) = app.primary_monitor() {
                let _ = tray.set_icon(Some(small_icon(primary.scale_factor())));
            }
        }
    });
    Ok(())
}
