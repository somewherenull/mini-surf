#![cfg(windows)]

use crate::adblock::should_block_url;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2BrowserExtension, ICoreWebView2ContentLoadingEventArgs,
    ICoreWebView2Controller, ICoreWebView2Controller2, ICoreWebView2Environment,
    ICoreWebView2Profile7, ICoreWebView2ProfileAddBrowserExtensionCompletedHandler,
    ICoreWebView2ProfileAddBrowserExtensionCompletedHandler_Impl,
    ICoreWebView2WebResourceRequestedEventArgs, ICoreWebView2_13, ICoreWebView2_8,
    COREWEBVIEW2_COLOR, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
};
use webview2_com::{
    take_pwstr, ContentLoadingEventHandler, WebResourceRequestedEventHandler,
    ZoomFactorChangedEventHandler,
};
use windows::Win32::Foundation::{COLORREF, HWND, POINT, RECT};
use windows::Win32::Graphics::Dwm::{
    DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE,
    DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetWindowLongW, GetWindowRect, SetLayeredWindowAttributes, SetWindowLongW,
    GWL_EXSTYLE, LWA_ALPHA, WS_EX_LAYERED,
};
use windows_core::{implement, w, Interface, PCWSTR, PWSTR};

/// Apply Windows 11 native rounded corners, dark frame, and crisp subtle border (#27272a).
pub fn apply_win11_style(hwnd_raw: isize) {
    unsafe {
        let hwnd = HWND(hwnd_raw as *mut _);
        let corner = DWMWCP_ROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner as *const _ as *const _,
            std::mem::size_of_val(&corner) as u32,
        );

        let dark: i32 = 1;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            &dark as *const _ as *const _,
            std::mem::size_of_val(&dark) as u32,
        );

        // COLORREF is 0x00BBGGRR -> #27272a => 0x002a2727
        let border_color: u32 = 0x002a_2727;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            &border_color as *const _ as *const _,
            std::mem::size_of_val(&border_color) as u32,
        );
    }
}

/// Cursor position relative to the window: (inside_window, y_offset_from_top_in_physical_px).
pub fn cursor_window_state(hwnd_raw: isize) -> (bool, i32) {
    unsafe {
        let hwnd = HWND(hwnd_raw as *mut _);
        let mut pt = POINT::default();
        let mut rect = RECT::default();
        if GetCursorPos(&mut pt).is_ok() && GetWindowRect(hwnd, &mut rect).is_ok() {
            let inside = pt.x >= rect.left
                && pt.x <= rect.right
                && pt.y >= rect.top
                && pt.y <= rect.bottom;
            return (inside, pt.y - rect.top);
        }
    }
    (false, 9999)
}

/// Apply whole-window opacity (percent 0..=100).
/// Removes WS_EX_LAYERED at 100% to preserve full DirectComposition GPU performance.
pub fn set_window_opacity(hwnd_raw: isize, percent: u8) {
    let pct = percent.clamp(0, 100);
    unsafe {
        let hwnd = HWND(hwnd_raw as *mut _);
        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE);
        let layered = WS_EX_LAYERED.0 as i32;

        if pct >= 100 {
            if (ex_style & layered) != 0 {
                SetWindowLongW(hwnd, GWL_EXSTYLE, ex_style & !layered);
            }
        } else {
            if (ex_style & layered) == 0 {
                SetWindowLongW(hwnd, GWL_EXSTYLE, ex_style | layered);
            }
            let alpha = ((pct as u16 * 255) / 100) as u8;
            let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), alpha, LWA_ALPHA);
        }
    }
}

/// Set WebView2 default background color to dark zinc (#121215) to eliminate white flashes on navigation.
pub fn set_webview_dark_background(controller: &ICoreWebView2Controller) {
    unsafe {
        if let Ok(ctrl2) = controller.cast::<ICoreWebView2Controller2>() {
            let color = COREWEBVIEW2_COLOR {
                A: 255,
                R: 18,
                G: 18,
                B: 21,
            };
            let _ = ctrl2.SetDefaultBackgroundColor(color);
        }
    }
}

/// Keep WebView2 ZoomFactor locked across cross-origin navigations so switching tabs
/// never flashes back to 100% before re-applying zoom.
pub fn attach_zoom_lock(controller: &ICoreWebView2Controller, desired_zoom: Arc<AtomicU64>) {
    unsafe {
        let initial = f64::from_bits(desired_zoom.load(Ordering::Relaxed)).clamp(0.5, 1.5);
        let _ = controller.SetZoomFactor(initial);

        // 1. Re-enforce zoom immediately if WebView2 resets it on cross-origin commit
        let zoom_for_changed = Arc::clone(&desired_zoom);
        let zoom_handler = ZoomFactorChangedEventHandler::create(Box::new(
            move |ctrl: Option<ICoreWebView2Controller>, _args| {
                if let Some(ctrl) = ctrl {
                    let target =
                        f64::from_bits(zoom_for_changed.load(Ordering::Relaxed)).clamp(0.5, 1.5);
                    let mut current = 1.0f64;
                    if ctrl.ZoomFactor(&mut current).is_ok() && (current - target).abs() > 0.005 {
                        let _ = ctrl.SetZoomFactor(target);
                    }
                }
                Ok(())
            },
        ));
        let mut token_z = 0i64;
        let _ = controller.add_ZoomFactorChanged(&zoom_handler, &mut token_z);

        // 2. Also apply right at ContentLoading before first paint of new document
        if let Ok(core) = controller.CoreWebView2() {
            let ctrl_clone = controller.clone();
            let zoom_for_load = Arc::clone(&desired_zoom);
            let load_handler = ContentLoadingEventHandler::create(Box::new(
                move |_wv: Option<ICoreWebView2>,
                      _args: Option<ICoreWebView2ContentLoadingEventArgs>| {
                    let target =
                        f64::from_bits(zoom_for_load.load(Ordering::Relaxed)).clamp(0.5, 1.5);
                    let _ = ctrl_clone.SetZoomFactor(target);
                    Ok(())
                },
            ));
            let mut token_c = 0i64;
            let _ = core.add_ContentLoading(&load_handler, &mut token_c);
        }
    }
}

/// Toggle native WebView2 audio mute via ICoreWebView2_8::SetIsMuted.
pub fn set_webview_muted(controller: &ICoreWebView2Controller, muted: bool) {
    unsafe {
        if let Ok(core) = controller.CoreWebView2() {
            if let Ok(core8) = core.cast::<ICoreWebView2_8>() {
                let _ = core8.SetIsMuted(muted);
            }
        }
    }
}

/// Attach WebView2 network-level ad/tracker request blocker.
pub fn attach_network_adblocker<F>(
    controller: &ICoreWebView2Controller,
    adblock_flag: Arc<AtomicBool>,
    on_blocked: F,
) where
    F: Fn() + Send + Sync + 'static,
{
    let on_blocked = Arc::new(on_blocked);
    unsafe {
        let Ok(core) = controller.CoreWebView2() else {
            return;
        };
        let env: Option<ICoreWebView2Environment> = core
            .cast::<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_2>()
            .ok()
            .and_then(|c2| c2.Environment().ok());

        let _ = core.AddWebResourceRequestedFilter(w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);

        let handler = WebResourceRequestedEventHandler::create(Box::new(
            move |_webview: Option<ICoreWebView2>,
                  args: Option<ICoreWebView2WebResourceRequestedEventArgs>| {
                if !adblock_flag.load(Ordering::Relaxed) {
                    return Ok(());
                }
                let Some(args) = args else { return Ok(()) };
                let Ok(req) = args.Request() else {
                    return Ok(());
                };
                let mut uri_ptr = PWSTR::null();
                if req.Uri(&mut uri_ptr).is_ok() {
                    let uri = take_pwstr(uri_ptr);
                    if should_block_url(&uri) {
                        if let Some(ref env) = env {
                            if let Ok(resp) = env.CreateWebResourceResponse(
                                None,
                                204,
                                w!("No Content"),
                                w!("Content-Type: text/plain"),
                            ) {
                                let _ = args.SetResponse(&resp);
                                on_blocked();
                            }
                        }
                    }
                }
                Ok(())
            },
        ));

        let mut token = 0i64;
        let _ = core.add_WebResourceRequested(&handler, &mut token);
    }
}

#[implement(ICoreWebView2ProfileAddBrowserExtensionCompletedHandler)]
struct ExtensionAddedHandler;

#[allow(non_snake_case)]
impl ICoreWebView2ProfileAddBrowserExtensionCompletedHandler_Impl for ExtensionAddedHandler_Impl {
    fn Invoke(
        &self,
        _error_code: windows_core::HRESULT,
        _extension: windows_core::Ref<'_, ICoreWebView2BrowserExtension>,
    ) -> windows_core::Result<()> {
        Ok(())
    }
}

/// Automatically side-load any unpacked MV3 extension folders (containing manifest.json)
/// found in `extensions_root` (e.g. `extensions/ublock-lite/manifest.json`).
pub fn load_unpacked_extensions(controller: &ICoreWebView2Controller, extensions_root: &Path) {
    if !extensions_root.exists() {
        return;
    }

    let mut ext_dirs = Vec::new();
    if extensions_root.join("manifest.json").is_file() {
        ext_dirs.push(extensions_root.to_path_buf());
    } else if let Ok(entries) = std::fs::read_dir(extensions_root) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() && p.join("manifest.json").is_file() {
                ext_dirs.push(p);
            }
        }
    }

    if ext_dirs.is_empty() {
        return;
    }

    unsafe {
        let Ok(core) = controller.CoreWebView2() else {
            return;
        };
        let Ok(core13) = core.cast::<ICoreWebView2_13>() else {
            return;
        };
        let Ok(profile) = core13.Profile() else {
            return;
        };
        let Ok(profile7) = profile.cast::<ICoreWebView2Profile7>() else {
            return;
        };

        for dir in ext_dirs {
            let abs = dir.canonicalize().unwrap_or(dir);
            // Strip \\?\ prefix from canonicalize() on Windows because WebView2 expects standard Win32 path
            let clean = abs
                .to_string_lossy()
                .trim_start_matches(r"\\?\")
                .to_string();
            let wide: Vec<u16> = clean.encode_utf16().chain(std::iter::once(0)).collect();
            let handler: ICoreWebView2ProfileAddBrowserExtensionCompletedHandler =
                ExtensionAddedHandler.into();
            let _ = profile7.AddBrowserExtension(PCWSTR(wide.as_ptr()), &handler);
        }
    }
}
