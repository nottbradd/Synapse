// WebView2 can move keyboard focus between child HWNDs without changing which
// application is in front. Use top-level activation for the return accent.
#[tauri::command]
pub fn workspace_is_foreground(window: tauri::WebviewWindow) -> bool {
    #[cfg(windows)]
    {
        window.hwnd().is_ok_and(|own| unsafe {
            windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() == own
        })
    }
    #[cfg(not(windows))]
    {
        window.is_focused().unwrap_or(false)
    }
}

#[cfg(windows)]
pub fn watch(window: tauri::WebviewWindow) {
    use std::cell::RefCell;
    use tauri::Emitter;
    use windows::Win32::{
        Foundation::HWND,
        UI::{
            Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK},
            WindowsAndMessaging::{EVENT_SYSTEM_FOREGROUND, WINEVENT_OUTOFCONTEXT},
        },
    };
    struct Watch {
        window: tauri::WebviewWindow,
        own: HWND,
        hook: HWINEVENTHOOK,
        last: Option<bool>,
    }
    impl Drop for Watch {
        fn drop(&mut self) {
            unsafe {
                let _ = UnhookWinEvent(self.hook);
            }
        }
    }
    thread_local! { static WATCH: RefCell<Option<Watch>> = const { RefCell::new(None) }; }
    unsafe extern "system" fn changed(
        _: HWINEVENTHOOK,
        _: u32,
        hwnd: HWND,
        _: i32,
        _: i32,
        _: u32,
        _: u32,
    ) {
        WATCH.with(|slot| {
            if let Some(watch) = slot.borrow_mut().as_mut() {
                let active = hwnd == watch.own;
                if watch.last != Some(active) {
                    watch.last = Some(active);
                    let _ = watch.window.emit("synapse-foreground", active);
                }
            }
        });
    }
    let owner = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(own) = owner.hwnd() else { return };
        // The UI thread's message loop owns the hook and its callback's lifetime.
        let hook = unsafe {
            SetWinEventHook(
                EVENT_SYSTEM_FOREGROUND,
                EVENT_SYSTEM_FOREGROUND,
                None,
                Some(changed),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            )
        };
        if !hook.is_invalid() {
            WATCH.with(|slot| {
                *slot.borrow_mut() = Some(Watch {
                    window: owner,
                    own,
                    hook,
                    last: None,
                })
            });
        }
    });
}
