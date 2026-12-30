#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod adblock;
mod config;
mod icon;
#[cfg(windows)]
mod win32;

use config::{
    data_dir, extensions_dir, is_internal_url, license_path, load_config, save_config, AppConfig,
    SETTINGS_URL, TOPBAR_URL, WELCOME_URL,
};
use global_hotkey::hotkey::{Code, HotKey, Modifiers};
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use serde::Deserialize;
use std::borrow::Cow;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tao::dpi::{LogicalPosition, LogicalSize, PhysicalPosition};
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::{Fullscreen, WindowBuilder};
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use wry::http::Response;
use wry::{NewWindowResponse, Rect, WebContext, WebView, WebViewBuilder};

const TOPBAR_HEIGHT: f64 = 40.0;

#[cfg(windows)]
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
#[cfg(windows)]
use wry::{ScrollBarStyle, Theme, WebViewBuilderExtWindows, WebViewExtWindows};

#[derive(Debug)]
enum UserEvent {
    Ipc(String),
    Navigate(String),
    AdBlocked(u64),
    HotKey(GlobalHotKeyEvent),
    Tray(TrayIconEvent),
    TrayMenu(MenuEvent),
    HoverChanged(bool),
    LicenseResult {
        ok: bool,
        status: q_license::LicenseStatus,
        error: Option<String>,
    },
    LicenseRevoked,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum WebCommand {
    Ready,
    TopbarReady,
    LicenseReady,
    ActivateLicense { key: String },
    Drag,
    Navigate { url: String },
    GoHome { settings: Option<bool> },
    GoBack,
    Reload,
    UrlChanged { url: String },
    AdBlocked { delta: u64 },
    ToggleAdblock,
    ToggleMute,
    SetMute { muted: bool },
    SetVolume { value: u8 },
    TogglePin,
    ToggleAutoDim,
    ToggleLowColor,
    ToggleCompact,
    ToggleAutoScroll,
    ToggleStealthPeek,
    ToggleTaskbar,
    ToggleOpenWelcome,
    ToggleCurtain,
    ToggleFullscreen,
    SetCurtain { active: bool },
    SetScrollSpeed { value: u8 },
    Opacity { value: u8 },
    DimOpacity { value: u8 },
    SetZoom { value: f64 },
    ResetZoom,
    CenterWindow,
    Hide,
    Quit,
}

fn topbar_rect(width: f64) -> Rect {
    Rect {
        position: dpi::LogicalPosition::new(0.0, 0.0).into(),
        size: dpi::LogicalSize::new(width.max(1.0), TOPBAR_HEIGHT).into(),
    }
}

fn content_rect(width: f64, height: f64) -> Rect {
    Rect {
        position: dpi::LogicalPosition::new(0.0, TOPBAR_HEIGHT).into(),
        size: dpi::LogicalSize::new(width.max(1.0), (height - TOPBAR_HEIGHT).max(1.0)).into(),
    }
}

fn layout_webviews(window: &tao::window::Window, topbar: &WebView, content: &WebView) {
    let logical: LogicalSize<f64> = window.inner_size().to_logical(window.scale_factor());
    if logical.width > 0.0 && logical.height > 0.0 {
        let _ = topbar.set_bounds(topbar_rect(logical.width));
        let _ = content.set_bounds(content_rect(logical.width, logical.height));
    }
}

fn sync_all(
    topbar: &WebView,
    webview: &WebView,
    cfg: &AppConfig,
    current_url: &str,
    ad_count: u64,
    curtain_active: bool,
    dimmed: bool,
    fullscreen: bool,
    licensed: bool,
) {
    let payload = serde_json::json!({
        "url": current_url,
        "last_url": cfg.last_url,
        "is_home": is_internal_url(current_url),
        "adblock": cfg.adblock_enabled,
        "ad_count": ad_count,
        "muted": cfg.muted,
        "volume": cfg.volume,
        "pinned": cfg.always_on_top,
        "opacity": cfg.opacity,
        "dim_opacity": cfg.dim_opacity,
        "auto_dim": cfg.auto_dim,
        "low_color": cfg.low_color,
        "compact": cfg.compact_mode,
        "auto_scroll": cfg.auto_scroll,
        "stealth_peek": cfg.stealth_peek,
        "feed_scroll_speed": cfg.feed_scroll_speed,
        "skip_taskbar": cfg.skip_taskbar,
        "open_welcome_on_start": cfg.open_welcome_on_start,
        "zoom": cfg.zoom_for_url(current_url),
        "default_zoom": cfg.zoom,
        "curtain_active": curtain_active,
        "dimmed": dimmed,
        "fullscreen": fullscreen,
        "licensed": licensed,
    });
    let js_content = format!(
        "window.__MINI_SURF_SET && window.__MINI_SURF_SET({payload});\n\
         window.__MINI_SURF_WELCOME_SYNC && window.__MINI_SURF_WELCOME_SYNC({payload});"
    );
    let _ = webview.evaluate_script(&js_content);

    let js_topbar = format!(
        "window.__MINI_SURF_TOPBAR_SYNC && window.__MINI_SURF_TOPBAR_SYNC({payload});"
    );
    let _ = topbar.evaluate_script(&js_topbar);
}

fn apply_effective_opacity(hwnd_raw: isize, cfg: &AppConfig, cursor_inside: bool) {
    #[cfg(windows)]
    {
        let target = if cfg.auto_dim && !cursor_inside {
            cfg.dim_opacity.min(cfg.opacity)
        } else {
            cfg.opacity
        };
        win32::set_window_opacity(hwnd_raw, target);
    }
    #[cfg(not(windows))]
    let _ = (hwnd_raw, cfg, cursor_inside);
}

fn apply_effective_mute(
    webview: &WebView,
    cfg: &AppConfig,
    hidden: bool,
    curtain_active: bool,
    dimmed_invisible: bool,
) {
    #[cfg(windows)]
    {
        let should_mute =
            cfg.muted || cfg.volume == 0 || hidden || curtain_active || dimmed_invisible;
        win32::set_webview_muted(&webview.controller(), should_mute);
    }
    #[cfg(not(windows))]
    let _ = (webview, cfg, hidden, curtain_active, dimmed_invisible);
}

fn sync_license_view(webview: &WebView, status: &q_license::LicenseStatus, error: Option<&str>) {
    let payload = serde_json::json!({
        "valid": status.valid,
        "hwid_short": status.hwid_short,
        "reason": status.reason,
        "error": error,
    });
    let js = format!("window.__MINI_SURF_LICENSE_SYNC && window.__MINI_SURF_LICENSE_SYNC({payload});");
    let _ = webview.evaluate_script(&js);
}

fn main() {
    let mut cfg = load_config();
    let license = Arc::new(q_license::LicenseManager::new(
        q_license::LicenseConfig::for_app("mini-surf", env!("CARGO_PKG_VERSION"), license_path()),
    ));

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let hk_proxy = proxy.clone();
    GlobalHotKeyEvent::set_event_handler(Some(move |event| {
        let _ = hk_proxy.send_event(UserEvent::HotKey(event));
    }));

    let tray_proxy = proxy.clone();
    TrayIconEvent::set_event_handler(Some(move |event| {
        let _ = tray_proxy.send_event(UserEvent::Tray(event));
    }));

    let menu_proxy = proxy.clone();
    MenuEvent::set_event_handler(Some(Arc::new(move |event| {
        let _ = menu_proxy.send_event(UserEvent::TrayMenu(event));
    })));

    let mut win_builder = WindowBuilder::new()
        .with_title("Terminal")
        .with_window_icon(Some(icon::build_window_icon()))
        .with_decorations(false)
        .with_resizable(true)
        .with_min_inner_size(LogicalSize::new(280.0, 260.0))
        .with_always_on_top(cfg.always_on_top)
        .with_inner_size(LogicalSize::new(cfg.width, cfg.height));

    if let (Some(x), Some(y)) = (cfg.x, cfg.y) {
        win_builder = win_builder.with_position(PhysicalPosition::new(x, y));
    }

    #[cfg(windows)]
    {
        win_builder = win_builder.with_skip_taskbar(cfg.skip_taskbar);
    }

    let window = win_builder.build(&event_loop).expect("create window");

    #[cfg(windows)]
    let hwnd_raw: isize = window.hwnd();
    #[cfg(not(windows))]
    let hwnd_raw: isize = 0;

    #[cfg(windows)]
    win32::apply_win11_style(hwnd_raw);

    let initial_url = if !license.is_valid() || cfg.open_welcome_on_start {
        WELCOME_URL.to_string()
    } else {
        cfg.last_url.clone()
    };

    // Background license refresh so revoked keys lock out automatically when online
    {
        let lic_bg = Arc::clone(&license);
        let bg_proxy = proxy.clone();
        std::thread::spawn(move || {
            if lic_bg.needs_background_refresh() && lic_bg.refresh(false).is_err() && !lic_bg.is_valid() {
                let _ = bg_proxy.send_event(UserEvent::LicenseRevoked);
            }
        });
    }

    // Two child WebViews sharing one WebContext:
    // 1) Fixed 40px native app Top Bar (always on top, never overlaps websites)
    // 2) Clean Content WebView below y=40 (websites render untouched from top bar downward!)
    let mut web_ctx = WebContext::new(Some(data_dir().join("browser-profile")));
    let init_script = adblock::build_init_script(&cfg);

    let init_logical: LogicalSize<f64> = window.inner_size().to_logical(window.scale_factor());

    let topbar_ipc_proxy = proxy.clone();
    let topbar_wv = {
        let builder = WebViewBuilder::new_with_web_context(&mut web_ctx)
            .with_custom_protocol("minisurf".to_string(), move |_webview_id, request| {
                let path = request.uri().path();
                let html = if path.starts_with("/topbar") {
                    adblock::TOPBAR_HTML
                } else {
                    adblock::WELCOME_HTML
                };
                Response::builder()
                    .status(200)
                    .header("Content-Type", "text/html; charset=utf-8")
                    .header("Cache-Control", "no-store")
                    .body(Cow::Borrowed(html.as_bytes()))
                    .unwrap()
            })
            .with_bounds(topbar_rect(init_logical.width))
            .with_url(TOPBAR_URL)
            .with_ipc_handler(move |req| {
                let _ = topbar_ipc_proxy.send_event(UserEvent::Ipc(req.body().clone()));
            });

        #[cfg(windows)]
        let builder = builder
            .with_theme(Theme::Dark)
            .with_scroll_bar_style(ScrollBarStyle::FluentOverlay);

        builder.build_as_child(&window).expect("create topbar webview")
    };

    let ipc_proxy = proxy.clone();
    let new_win_proxy = proxy.clone();
    let license_newwin = Arc::clone(&license);
    let webview = {
        let builder = WebViewBuilder::new_with_web_context(&mut web_ctx)
            .with_custom_protocol("minisurf".to_string(), move |_webview_id, request| {
                let path = request.uri().path();
                let html = if path.starts_with("/topbar") {
                    adblock::TOPBAR_HTML
                } else {
                    adblock::WELCOME_HTML
                };
                Response::builder()
                    .status(200)
                    .header("Content-Type", "text/html; charset=utf-8")
                    .header("Cache-Control", "no-store")
                    .body(Cow::Borrowed(html.as_bytes()))
                    .unwrap()
            })
            .with_bounds(content_rect(init_logical.width, init_logical.height))
            .with_url(&initial_url)
            .with_initialization_script(&init_script)
            .with_ipc_handler(move |req| {
                let _ = ipc_proxy.send_event(UserEvent::Ipc(req.body().clone()));
            })
            .with_new_window_req_handler(move |url, _features| {
                if license_newwin.is_valid()
                    && (url.starts_with("http://") || url.starts_with("https://"))
                {
                    let _ = new_win_proxy.send_event(UserEvent::Navigate(url));
                }
                NewWindowResponse::Deny
            });

        #[cfg(windows)]
        let builder = builder
            .with_theme(Theme::Dark)
            .with_scroll_bar_style(ScrollBarStyle::FluentOverlay)
            .with_browser_extensions_enabled(true);

        builder.build_as_child(&window).expect("create content webview")
    };

    #[cfg(windows)]
    win32::set_webview_dark_background(&topbar_wv.controller());

    let initial_zoom = cfg.zoom_for_url(&initial_url);
    let _ = webview.zoom(initial_zoom);
    apply_effective_opacity(hwnd_raw, &cfg, true);

    let adblock_flag = Arc::new(AtomicBool::new(cfg.adblock_enabled));
    let ad_count = Arc::new(AtomicU64::new(0));
    let desired_zoom = Arc::new(AtomicU64::new(initial_zoom.to_bits()));

    #[cfg(windows)]
    {
        let controller = webview.controller();
        win32::set_webview_dark_background(&controller);
        win32::attach_zoom_lock(&controller, Arc::clone(&desired_zoom));
        win32::set_webview_muted(&controller, cfg.muted);

        let net_proxy = proxy.clone();
        win32::attach_network_adblocker(&controller, Arc::clone(&adblock_flag), move || {
            let _ = net_proxy.send_event(UserEvent::AdBlocked(1));
        });

        if license.is_valid() {
            win32::load_unpacked_extensions(&controller, &extensions_dir());
        }
    }
    let mut extensions_loaded = license.is_valid();

    // Global hotkeys
    let hotkey_manager = GlobalHotKeyManager::new().ok();
    let hk_boss = HotKey::new(Some(Modifiers::ALT), Code::KeyQ);
    let hk_home = HotKey::new(Some(Modifiers::ALT), Code::KeyH);
    let hk_sheet = HotKey::new(Some(Modifiers::ALT), Code::KeyC);
    let hk_auto_scroll = HotKey::new(Some(Modifiers::ALT), Code::KeyS);
    let hk_curtain = HotKey::new(Some(Modifiers::ALT), Code::KeyW);
    let hk_mute = HotKey::new(Some(Modifiers::ALT), Code::KeyM);
    let hk_low_color = HotKey::new(Some(Modifiers::ALT), Code::KeyG);
    let hk_fullscreen = HotKey::new(Some(Modifiers::ALT), Code::KeyF);
    let hk_dim_down = HotKey::new(Some(Modifiers::ALT), Code::BracketLeft);
    let hk_dim_up = HotKey::new(Some(Modifiers::ALT), Code::BracketRight);
    let hk_vol_down = HotKey::new(Some(Modifiers::ALT), Code::Minus);
    let hk_vol_up = HotKey::new(Some(Modifiers::ALT), Code::Equal);
    let hk_tab1 = HotKey::new(Some(Modifiers::ALT), Code::Digit1);
    let hk_tab2 = HotKey::new(Some(Modifiers::ALT), Code::Digit2);
    let hk_tab3 = HotKey::new(Some(Modifiers::ALT), Code::Digit3);
    let hk_tab4 = HotKey::new(Some(Modifiers::ALT), Code::Digit4);
    let hk_tab5 = HotKey::new(Some(Modifiers::ALT), Code::Digit5);
    let hk_tab6 = HotKey::new(Some(Modifiers::ALT), Code::Digit6);

    if let Some(ref mgr) = hotkey_manager {
        for hk in [
            hk_boss,
            hk_home,
            hk_sheet,
            hk_auto_scroll,
            hk_curtain,
            hk_mute,
            hk_low_color,
            hk_fullscreen,
            hk_dim_down,
            hk_dim_up,
            hk_vol_down,
            hk_vol_up,
            hk_tab1,
            hk_tab2,
            hk_tab3,
            hk_tab4,
            hk_tab5,
            hk_tab6,
        ] {
            let _ = mgr.register(hk);
        }
    }

    // System tray menu
    let tray_menu = Menu::new();
    let item_home = MenuItem::new("Trang chủ / Thoát xem (Alt+H)", true, None);
    let item_settings = MenuItem::new("Cài đặt", true, None);
    let item_toggle = MenuItem::new("Hiện / Ẩn (Alt+Q)", true, None);
    let item_fullscreen = MenuItem::new("Toàn màn hình / Thu gọn (Alt+F)", true, None);
    let item_curtain = MenuItem::new("Màn che Terminal (Alt+W)", true, None);
    let item_auto = MenuItem::new("Bật / Tắt tự cuộn (Alt+S)", true, None);
    let item_mute = MenuItem::new("Tắt / Bật tiếng (Alt+M)", true, None);
    let item_low_color = MenuItem::new("Bật / Tắt dịu màu (Alt+G)", true, None);
    let item_pin = MenuItem::new("Bật / Tắt ghim trên cùng", true, None);
    let item_adblock = MenuItem::new("Bật / Tắt chặn quảng cáo", true, None);
    let item_taskbar = MenuItem::new("Ẩn / Hiện icon Taskbar", true, None);
    let item_center = MenuItem::new("Đưa cửa sổ về giữa màn hình", true, None);
    let item_quit = MenuItem::new("Thoát", true, None);

    let _ = tray_menu.append_items(&[
        &item_home,
        &item_settings,
        &PredefinedMenuItem::separator(),
        &item_toggle,
        &item_fullscreen,
        &item_curtain,
        &item_auto,
        &item_mute,
        &item_low_color,
        &item_pin,
        &item_adblock,
        &item_taskbar,
        &PredefinedMenuItem::separator(),
        &item_center,
        &PredefinedMenuItem::separator(),
        &item_quit,
    ]);

    // Lightweight cursor watcher for Auto-Dim & Stealth Auto-Peek Curtain
    let watch_cursor_flag = Arc::new(AtomicBool::new(cfg.auto_dim || cfg.stealth_peek));
    let visible_flag = Arc::new(AtomicBool::new(true));
    {
        let watch_ref = Arc::clone(&watch_cursor_flag);
        let visible_ref = Arc::clone(&visible_flag);
        let hover_proxy = proxy.clone();

        std::thread::spawn(move || {
            let mut last_inside = true;
            loop {
                std::thread::sleep(Duration::from_millis(100));
                if !visible_ref.load(Ordering::Relaxed) || !watch_ref.load(Ordering::Relaxed) {
                    if !last_inside {
                        last_inside = true;
                        let _ = hover_proxy.send_event(UserEvent::HoverChanged(true));
                    }
                    continue;
                }

                #[cfg(windows)]
                let (inside, _) = win32::cursor_window_state(hwnd_raw);
                #[cfg(not(windows))]
                let inside = true;

                if inside != last_inside {
                    last_inside = inside;
                    let _ = hover_proxy.send_event(UserEvent::HoverChanged(inside));
                }
            }
        });
    }

    let mut tray_icon = None;
    let mut is_visible = true;
    let mut is_fullscreen = false;
    let mut cursor_inside = true;
    let mut manual_curtain = false;
    let mut current_url = initial_url;
    let mut config_dirty_since: Option<Instant> = None;
    let mut last_ad_sync = Instant::now() - Duration::from_secs(10);

    let effective_curtain = |cfg: &AppConfig, manual: bool, inside: bool| -> bool {
        manual || (cfg.stealth_peek && !inside)
    };
    let effective_dimmed =
        |cfg: &AppConfig, inside: bool| -> bool { cfg.auto_dim && !inside };
    let effective_dim_invisible = |cfg: &AppConfig, inside: bool| -> bool {
        cfg.auto_dim && !inside && cfg.dim_opacity == 0
    };

    let navigate_external = |url: &str,
                             show_loader: bool,
                             cfg: &mut AppConfig,
                             current_url: &mut String,
                             desired_zoom: &Arc<AtomicU64>,
                             webview: &WebView| {
        if show_loader && !is_internal_url(current_url) {
            let _ = webview.evaluate_script(&format!(
                "window.__MINI_SURF_SHOW_LOADER && window.__MINI_SURF_SHOW_LOADER({:?});",
                url
            ));
        }
        *current_url = url.to_string();
        cfg.last_url = url.to_string();
        let z = cfg.zoom_for_url(url);
        desired_zoom.store(z.to_bits(), Ordering::Relaxed);
        let _ = webview.load_url(url);
        let _ = webview.zoom(z);
        let _ = webview.focus();
        save_config(cfg);
    };

    let navigate_home = |open_settings: bool,
                         current_url: &mut String,
                         desired_zoom: &Arc<AtomicU64>,
                         webview: &WebView| {
        let target = if open_settings {
            SETTINGS_URL
        } else {
            WELCOME_URL
        };
        if is_internal_url(current_url) {
            *current_url = target.to_string();
            let tab = if open_settings { "settings" } else { "home" };
            let _ = webview.evaluate_script(&format!(
                "window.__MINI_SURF_SET_TAB && window.__MINI_SURF_SET_TAB({tab:?});"
            ));
            return;
        }
        let _ = webview
            .evaluate_script("window.__MINI_SURF_PAUSE_ALL && window.__MINI_SURF_PAUSE_ALL();");
        *current_url = target.to_string();
        desired_zoom.store(1.0f64.to_bits(), Ordering::Relaxed);
        let _ = webview.load_url(target);
        let _ = webview.zoom(1.0);
    };

    let toggle_visibility = |visible: &mut bool,
                             visible_flag: &Arc<AtomicBool>,
                             window: &tao::window::Window,
                             webview: &WebView,
                             cfg: &AppConfig,
                             curtain_on: bool,
                             dim_inv: bool| {
        if *visible {
            *visible = false;
            visible_flag.store(false, Ordering::Relaxed);
            let _ = webview
                .evaluate_script("window.__MINI_SURF_PAUSE_ALL && window.__MINI_SURF_PAUSE_ALL();");
            apply_effective_mute(webview, cfg, true, curtain_on, dim_inv);
            window.set_visible(false);
        } else {
            *visible = true;
            visible_flag.store(true, Ordering::Relaxed);
            window.set_visible(true);
            window.set_focus();
            apply_effective_mute(webview, cfg, false, curtain_on, dim_inv);
        }
    };

    let toggle_fullscreen = |fullscreen: &mut bool,
                             window: &tao::window::Window,
                             topbar: &WebView,
                             content: &WebView,
                             cfg: &AppConfig| {
        if *fullscreen {
            window.set_fullscreen(None);
            *fullscreen = false;
            window.set_inner_size(LogicalSize::new(cfg.width, cfg.height));
            if let (Some(x), Some(y)) = (cfg.x, cfg.y) {
                window.set_outer_position(PhysicalPosition::new(x, y));
            }
        } else {
            *fullscreen = true;
            window.set_fullscreen(Some(Fullscreen::Borderless(None)));
        }
        layout_webviews(window, topbar, content);
    };

    event_loop.run(move |event, _, control_flow| {
        let _ = &hotkey_manager;

        let c_on = effective_curtain(&cfg, manual_curtain, cursor_inside);
        let d_on = effective_dimmed(&cfg, cursor_inside);
        let d_inv = effective_dim_invisible(&cfg, cursor_inside);

        match event {
            Event::NewEvents(StartCause::Init) => {
                tray_icon = TrayIconBuilder::new()
                    .with_menu(Box::new(tray_menu.clone()))
                    .with_tooltip("Terminal (Alt+Q)")
                    .with_icon(icon::build_tray_icon())
                    .build()
                    .ok();
            }

            Event::WindowEvent {
                event: WindowEvent::Resized(phys_size),
                ..
            } => {
                layout_webviews(&window, &topbar_wv, &webview);
                if !is_fullscreen && phys_size.width > 0 && phys_size.height > 0 {
                    let logical: LogicalSize<f64> = phys_size.to_logical(window.scale_factor());
                    cfg.width = logical.width;
                    cfg.height = logical.height;
                    config_dirty_since.get_or_insert_with(Instant::now);
                }
            }

            Event::WindowEvent {
                event: WindowEvent::ScaleFactorChanged { .. },
                ..
            } => {
                layout_webviews(&window, &topbar_wv, &webview);
            }

            Event::WindowEvent {
                event: WindowEvent::Moved(pos),
                ..
            } => {
                if !is_fullscreen && pos.x > -30000 && pos.y > -30000 {
                    cfg.x = Some(pos.x);
                    cfg.y = Some(pos.y);
                    config_dirty_since.get_or_insert_with(Instant::now);
                }
            }

            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                toggle_visibility(
                    &mut is_visible,
                    &visible_flag,
                    &window,
                    &webview,
                    &cfg,
                    c_on,
                    d_inv,
                );
            }

            Event::UserEvent(user_event) => match user_event {
                UserEvent::LicenseResult { ok, status, error } => {
                    if ok && license.is_valid() {
                        if !extensions_loaded {
                            #[cfg(windows)]
                            win32::load_unpacked_extensions(&webview.controller(), &extensions_dir());
                            extensions_loaded = true;
                        }
                        sync_license_view(&webview, &status, None);
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                        if !cfg.open_welcome_on_start {
                            let target = cfg.last_url.clone();
                            navigate_external(
                                &target,
                                false,
                                &mut cfg,
                                &mut current_url,
                                &desired_zoom,
                                &webview,
                            );
                        }
                    } else {
                        sync_license_view(&webview, &status, error.as_deref());
                    }
                }

                UserEvent::LicenseRevoked => {
                    let _ = webview.evaluate_script(
                        "window.__MINI_SURF_PAUSE_ALL && window.__MINI_SURF_PAUSE_ALL();",
                    );
                    current_url = WELCOME_URL.to_string();
                    desired_zoom.store(1.0f64.to_bits(), Ordering::Relaxed);
                    let _ = webview.load_url(WELCOME_URL);
                    let _ = webview.zoom(1.0);
                    let status = license.status();
                    sync_license_view(&webview, &status, None);
                }

                UserEvent::Ipc(raw) => {
                    if let Ok(cmd) = serde_json::from_str::<WebCommand>(&raw) {
                        match cmd {
                            WebCommand::TopbarReady => {
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                                return;
                            }
                            WebCommand::LicenseReady => {
                                let status = license.status();
                                sync_license_view(&webview, &status, None);
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    status.valid,
                                );
                                return;
                            }
                            WebCommand::ActivateLicense { key } => {
                                let lic = Arc::clone(&license);
                                let res_proxy = proxy.clone();
                                std::thread::spawn(move || match lic.activate(&key) {
                                    Ok(status) => {
                                        let _ = res_proxy.send_event(UserEvent::LicenseResult {
                                            ok: status.valid,
                                            status,
                                            error: None,
                                        });
                                    }
                                    Err(err) => {
                                        let status = lic.status();
                                        let _ = res_proxy.send_event(UserEvent::LicenseResult {
                                            ok: false,
                                            status,
                                            error: Some(err.message),
                                        });
                                    }
                                });
                                return;
                            }
                            WebCommand::ToggleFullscreen => {
                                toggle_fullscreen(
                                    &mut is_fullscreen,
                                    &window,
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                );
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                                return;
                            }
                            WebCommand::Drag => {
                                if !is_fullscreen {
                                    let _ = window.drag_window();
                                }
                                return;
                            }
                            WebCommand::Quit => {
                                save_config(&cfg);
                                tray_icon.take();
                                *control_flow = ControlFlow::Exit;
                                return;
                            }
                            WebCommand::Hide => {
                                if is_visible {
                                    toggle_visibility(
                                        &mut is_visible,
                                        &visible_flag,
                                        &window,
                                        &webview,
                                        &cfg,
                                        c_on,
                                        d_inv,
                                    );
                                }
                                return;
                            }
                            _ => {}
                        }

                        if !license.is_valid() {
                            return;
                        }

                        match cmd {
                            WebCommand::TopbarReady
                            | WebCommand::LicenseReady
                            | WebCommand::ActivateLicense { .. }
                            | WebCommand::ToggleFullscreen
                            | WebCommand::Drag
                            | WebCommand::Hide
                            | WebCommand::Quit => {}
                            WebCommand::Ready => {
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::Navigate { url } => {
                                if is_internal_url(&url) {
                                    navigate_home(
                                        url.contains("#settings"),
                                        &mut current_url,
                                        &desired_zoom,
                                        &webview,
                                    );
                                } else {
                                    navigate_external(
                                        &url,
                                        false,
                                        &mut cfg,
                                        &mut current_url,
                                        &desired_zoom,
                                        &webview,
                                    );
                                }
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::GoHome { settings } => {
                                navigate_home(
                                    settings.unwrap_or(false),
                                    &mut current_url,
                                    &desired_zoom,
                                    &webview,
                                );
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::GoBack => {
                                if !is_internal_url(&current_url) {
                                    let _ = webview.evaluate_script("history.back();");
                                }
                            }
                            WebCommand::Reload => {
                                if !is_internal_url(&current_url) {
                                    let _ = webview.evaluate_script("location.reload();");
                                }
                            }
                            WebCommand::UrlChanged { url } => {
                                if (url.starts_with("http://") || url.starts_with("https://"))
                                    && !is_internal_url(&url)
                                {
                                    current_url = url.clone();
                                    cfg.last_url = url;
                                    let z = cfg.zoom_for_url(&current_url);
                                    desired_zoom.store(z.to_bits(), Ordering::Relaxed);
                                    let _ = webview.zoom(z);
                                    config_dirty_since.get_or_insert_with(Instant::now);
                                    sync_all(
                                        &topbar_wv,
                                        &webview,
                                        &cfg,
                                        &current_url,
                                        ad_count.load(Ordering::Relaxed),
                                        c_on,
                                        d_on,
                                        is_fullscreen,
                                        license.is_valid(),
                                    );
                                }
                            }
                            WebCommand::AdBlocked { delta } => {
                                let total = ad_count.fetch_add(delta, Ordering::Relaxed) + delta;
                                if last_ad_sync.elapsed() >= Duration::from_millis(1500) {
                                    last_ad_sync = Instant::now();
                                    sync_all(&topbar_wv, &webview, &cfg, &current_url, total, c_on, d_on, is_fullscreen, license.is_valid());
                                }
                            }
                            WebCommand::ToggleAdblock => {
                                cfg.adblock_enabled = !cfg.adblock_enabled;
                                adblock_flag.store(cfg.adblock_enabled, Ordering::Relaxed);
                                save_config(&cfg);
                                config_dirty_since = None;
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::ToggleMute => {
                                cfg.muted = !cfg.muted;
                                apply_effective_mute(&webview, &cfg, !is_visible, c_on, d_inv);
                                save_config(&cfg);
                                config_dirty_since = None;
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::SetMute { muted } => {
                                if cfg.muted != muted {
                                    cfg.muted = muted;
                                    apply_effective_mute(&webview, &cfg, !is_visible, c_on, d_inv);
                                    config_dirty_since.get_or_insert_with(Instant::now);
                                    sync_all(
                                        &topbar_wv,
                                        &webview,
                                        &cfg,
                                        &current_url,
                                        ad_count.load(Ordering::Relaxed),
                                        c_on,
                                        d_on,
                                        is_fullscreen,
                                        license.is_valid(),
                                    );
                                }
                            }
                            WebCommand::SetVolume { value } => {
                                let clamped = value.clamp(0, 100);
                                let prev_muted = cfg.muted;
                                cfg.volume = clamped;
                                if cfg.volume > 0 && cfg.muted {
                                    cfg.muted = false;
                                }
                                apply_effective_mute(&webview, &cfg, !is_visible, c_on, d_inv);
                                config_dirty_since.get_or_insert_with(Instant::now);
                                // Avoid expensive round-trip JS eval on every slider tick; only sync if mute toggled.
                                if cfg.muted != prev_muted {
                                    sync_all(
                                        &topbar_wv,
                                        &webview,
                                        &cfg,
                                        &current_url,
                                        ad_count.load(Ordering::Relaxed),
                                        c_on,
                                        d_on,
                                        is_fullscreen,
                                        license.is_valid(),
                                    );
                                }
                            }
                            WebCommand::TogglePin => {
                                cfg.always_on_top = !cfg.always_on_top;
                                window.set_always_on_top(cfg.always_on_top);
                                save_config(&cfg);
                                config_dirty_since = None;
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::ToggleAutoDim => {
                                cfg.auto_dim = !cfg.auto_dim;
                                watch_cursor_flag
                                    .store(cfg.auto_dim || cfg.stealth_peek, Ordering::Relaxed);
                                let new_d_on = effective_dimmed(&cfg, cursor_inside);
                                let new_d_inv = effective_dim_invisible(&cfg, cursor_inside);
                                apply_effective_opacity(hwnd_raw, &cfg, cursor_inside);
                                apply_effective_mute(&webview, &cfg, !is_visible, c_on, new_d_inv);
                                save_config(&cfg);
                                config_dirty_since = None;
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    new_d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::ToggleLowColor => {
                                cfg.low_color = !cfg.low_color;
                                save_config(&cfg);
                                config_dirty_since = None;
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::ToggleCompact => {
                                cfg.compact_mode = !cfg.compact_mode;
                                save_config(&cfg);
                                config_dirty_since = None;
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::ToggleAutoScroll => {
                                cfg.auto_scroll = !cfg.auto_scroll;
                                save_config(&cfg);
                                config_dirty_since = None;
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::ToggleStealthPeek => {
                                cfg.stealth_peek = !cfg.stealth_peek;
                                watch_cursor_flag
                                    .store(cfg.auto_dim || cfg.stealth_peek, Ordering::Relaxed);
                                save_config(&cfg);
                                config_dirty_since = None;
                                let new_c_on =
                                    effective_curtain(&cfg, manual_curtain, cursor_inside);
                                apply_effective_mute(&webview, &cfg, !is_visible, new_c_on, d_inv);
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    new_c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::ToggleTaskbar => {
                                cfg.skip_taskbar = !cfg.skip_taskbar;
                                #[cfg(windows)]
                                let _ = window.set_skip_taskbar(cfg.skip_taskbar);
                                save_config(&cfg);
                                config_dirty_since = None;
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::ToggleOpenWelcome => {
                                cfg.open_welcome_on_start = !cfg.open_welcome_on_start;
                                save_config(&cfg);
                                config_dirty_since = None;
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::ToggleCurtain => {
                                manual_curtain = !manual_curtain;
                                let new_c_on =
                                    effective_curtain(&cfg, manual_curtain, cursor_inside);
                                apply_effective_mute(&webview, &cfg, !is_visible, new_c_on, d_inv);
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    new_c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::SetCurtain { active } => {
                                manual_curtain = active;
                                let new_c_on =
                                    effective_curtain(&cfg, manual_curtain, cursor_inside);
                                apply_effective_mute(&webview, &cfg, !is_visible, new_c_on, d_inv);
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    new_c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::SetScrollSpeed { value } => {
                                cfg.feed_scroll_speed = value.clamp(1, 3);
                                save_config(&cfg);
                                config_dirty_since = None;
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::Opacity { value } => {
                                cfg.opacity = value.clamp(25, 100);
                                apply_effective_opacity(hwnd_raw, &cfg, true);
                                config_dirty_since.get_or_insert_with(Instant::now);
                            }
                            WebCommand::DimOpacity { value } => {
                                cfg.dim_opacity = value.clamp(0, 50);
                                apply_effective_opacity(hwnd_raw, &cfg, cursor_inside);
                                config_dirty_since.get_or_insert_with(Instant::now);
                            }
                            WebCommand::SetZoom { value } => {
                                let target_url = if is_internal_url(&current_url) {
                                    cfg.last_url.clone()
                                } else {
                                    current_url.clone()
                                };
                                cfg.set_zoom_for_url(&target_url, value);
                                if !is_internal_url(&current_url) {
                                    let z = cfg.zoom_for_url(&current_url);
                                    desired_zoom.store(z.to_bits(), Ordering::Relaxed);
                                    let _ = webview.zoom(z);
                                }
                                config_dirty_since.get_or_insert_with(Instant::now);
                            }
                            WebCommand::ResetZoom => {
                                cfg.reset_zooms();
                                if !is_internal_url(&current_url) {
                                    let z = cfg.zoom_for_url(&current_url);
                                    desired_zoom.store(z.to_bits(), Ordering::Relaxed);
                                    let _ = webview.zoom(z);
                                }
                                save_config(&cfg);
                                config_dirty_since = None;
                                sync_all(
                                    &topbar_wv,
                                    &webview,
                                    &cfg,
                                    &current_url,
                                    ad_count.load(Ordering::Relaxed),
                                    c_on,
                                    d_on,
                                    is_fullscreen,
                                    license.is_valid(),
                                );
                            }
                            WebCommand::CenterWindow => {
                                if is_fullscreen {
                                    toggle_fullscreen(&mut is_fullscreen, &window, &topbar_wv, &webview, &cfg);
                                }
                                window.set_outer_position(LogicalPosition::new(100.0, 80.0));
                                cfg.x = None;
                                cfg.y = None;
                                save_config(&cfg);
                                config_dirty_since = None;
                            }
                        }
                    }
                }

                UserEvent::Navigate(url) => {
                    if !license.is_valid() {
                        return;
                    }
                    navigate_external(
                        &url,
                        false,
                        &mut cfg,
                        &mut current_url,
                        &desired_zoom,
                        &webview,
                    );
                }

                UserEvent::AdBlocked(delta) => {
                    let total = ad_count.fetch_add(delta, Ordering::Relaxed) + delta;
                    if last_ad_sync.elapsed() >= Duration::from_millis(1500) {
                        last_ad_sync = Instant::now();
                        sync_all(&topbar_wv, &webview, &cfg, &current_url, total, c_on, d_on, is_fullscreen, license.is_valid());
                    }
                }

                UserEvent::HoverChanged(inside) => {
                    cursor_inside = inside;
                    let new_c_on = effective_curtain(&cfg, manual_curtain, cursor_inside);
                    let new_d_on = effective_dimmed(&cfg, cursor_inside);
                    let new_d_inv = effective_dim_invisible(&cfg, cursor_inside);
                    apply_effective_opacity(hwnd_raw, &cfg, cursor_inside);
                    apply_effective_mute(&webview, &cfg, !is_visible, new_c_on, new_d_inv);
                    sync_all(
                        &topbar_wv,
                        &webview,
                        &cfg,
                        &current_url,
                        ad_count.load(Ordering::Relaxed),
                        new_c_on,
                        new_d_on,
                        is_fullscreen,
                        license.is_valid(),
                    );
                }

                UserEvent::HotKey(hk_ev) => {
                    if hk_ev.state != HotKeyState::Pressed {
                        return;
                    }
                    if !license.is_valid() {
                        if hk_ev.id == hk_boss.id() {
                            toggle_visibility(
                                &mut is_visible,
                                &visible_flag,
                                &window,
                                &webview,
                                &cfg,
                                c_on,
                                d_inv,
                            );
                        }
                        return;
                    }
                    if hk_ev.id == hk_boss.id() {
                        toggle_visibility(
                            &mut is_visible,
                            &visible_flag,
                            &window,
                            &webview,
                            &cfg,
                            c_on,
                            d_inv,
                        );
                    } else if hk_ev.id == hk_home.id() {
                        if !is_visible {
                            toggle_visibility(
                                &mut is_visible,
                                &visible_flag,
                                &window,
                                &webview,
                                &cfg,
                                c_on,
                                d_inv,
                            );
                        }
                        navigate_home(false, &mut current_url, &desired_zoom, &webview);
                        sync_all(&topbar_wv, &webview, &cfg, &current_url, ad_count.load(Ordering::Relaxed), c_on, d_on, is_fullscreen, license.is_valid());
                    } else if hk_ev.id == hk_sheet.id() {
                        if is_internal_url(&current_url) {
                            let _ = webview.evaluate_script(
                                "window.__MINI_SURF_TOGGLE_SETTINGS_TAB && window.__MINI_SURF_TOGGLE_SETTINGS_TAB();",
                            );
                        } else {
                            navigate_home(true, &mut current_url, &desired_zoom, &webview);
                            sync_all(&topbar_wv, &webview, &cfg, &current_url, ad_count.load(Ordering::Relaxed), c_on, d_on, is_fullscreen, license.is_valid());
                        }
                    } else if hk_ev.id == hk_tab1.id() {
                        navigate_external("https://www.facebook.com/reel", false, &mut cfg, &mut current_url, &desired_zoom, &webview);
                        sync_all(&topbar_wv, &webview, &cfg, &current_url, ad_count.load(Ordering::Relaxed), c_on, d_on, is_fullscreen, license.is_valid());
                    } else if hk_ev.id == hk_tab2.id() {
                        navigate_external("https://www.facebook.com/", false, &mut cfg, &mut current_url, &desired_zoom, &webview);
                        sync_all(&topbar_wv, &webview, &cfg, &current_url, ad_count.load(Ordering::Relaxed), c_on, d_on, is_fullscreen, license.is_valid());
                    } else if hk_ev.id == hk_tab3.id() {
                        navigate_external("https://www.threads.com/", false, &mut cfg, &mut current_url, &desired_zoom, &webview);
                        sync_all(&topbar_wv, &webview, &cfg, &current_url, ad_count.load(Ordering::Relaxed), c_on, d_on, is_fullscreen, license.is_valid());
                    } else if hk_ev.id == hk_tab4.id() {
                        navigate_external("https://www.youtube.com/shorts", false, &mut cfg, &mut current_url, &desired_zoom, &webview);
                        sync_all(&topbar_wv, &webview, &cfg, &current_url, ad_count.load(Ordering::Relaxed), c_on, d_on, is_fullscreen, license.is_valid());
                    } else if hk_ev.id == hk_tab5.id() {
                        navigate_external("https://www.youtube.com/", false, &mut cfg, &mut current_url, &desired_zoom, &webview);
                        sync_all(&topbar_wv, &webview, &cfg, &current_url, ad_count.load(Ordering::Relaxed), c_on, d_on, is_fullscreen, license.is_valid());
                    } else if hk_ev.id == hk_tab6.id() {
                        navigate_external("https://www.tiktok.com/foryou", false, &mut cfg, &mut current_url, &desired_zoom, &webview);
                        sync_all(&topbar_wv, &webview, &cfg, &current_url, ad_count.load(Ordering::Relaxed), c_on, d_on, is_fullscreen, license.is_valid());
                    } else if hk_ev.id == hk_auto_scroll.id() {
                        cfg.auto_scroll = !cfg.auto_scroll;
                        save_config(&cfg);
                        config_dirty_since = None;
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if hk_ev.id == hk_curtain.id() {
                        manual_curtain = !manual_curtain;
                        let new_c_on = effective_curtain(&cfg, manual_curtain, cursor_inside);
                        apply_effective_mute(&webview, &cfg, !is_visible, new_c_on, d_inv);
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            new_c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if hk_ev.id == hk_mute.id() {
                        cfg.muted = !cfg.muted;
                        apply_effective_mute(&webview, &cfg, !is_visible, c_on, d_inv);
                        save_config(&cfg);
                        config_dirty_since = None;
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if hk_ev.id == hk_low_color.id() {
                        cfg.low_color = !cfg.low_color;
                        save_config(&cfg);
                        config_dirty_since = None;
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if hk_ev.id == hk_fullscreen.id() {
                        if !is_visible {
                            toggle_visibility(
                                &mut is_visible,
                                &visible_flag,
                                &window,
                                &webview,
                                &cfg,
                                c_on,
                                d_inv,
                            );
                        }
                        toggle_fullscreen(&mut is_fullscreen, &window, &topbar_wv, &webview, &cfg);
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if hk_ev.id == hk_dim_down.id() {
                        cfg.opacity = cfg.opacity.saturating_sub(10).max(25);
                        apply_effective_opacity(hwnd_raw, &cfg, true);
                        config_dirty_since.get_or_insert_with(Instant::now);
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if hk_ev.id == hk_dim_up.id() {
                        cfg.opacity = (cfg.opacity + 10).min(100);
                        apply_effective_opacity(hwnd_raw, &cfg, true);
                        config_dirty_since.get_or_insert_with(Instant::now);
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if hk_ev.id == hk_vol_down.id() {
                        cfg.volume = cfg.volume.saturating_sub(10);
                        apply_effective_mute(&webview, &cfg, !is_visible, c_on, d_inv);
                        config_dirty_since.get_or_insert_with(Instant::now);
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if hk_ev.id == hk_vol_up.id() {
                        cfg.volume = (cfg.volume + 10).min(100);
                        if cfg.volume > 0 && cfg.muted {
                            cfg.muted = false;
                        }
                        apply_effective_mute(&webview, &cfg, !is_visible, c_on, d_inv);
                        config_dirty_since.get_or_insert_with(Instant::now);
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    }
                }

                UserEvent::Tray(tray_ev) => {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = tray_ev
                    {
                        toggle_visibility(
                            &mut is_visible,
                            &visible_flag,
                            &window,
                            &webview,
                            &cfg,
                            c_on,
                            d_inv,
                        );
                    }
                }

                UserEvent::TrayMenu(menu_ev) => {
                    if menu_ev.id == item_quit.id() {
                        save_config(&cfg);
                        tray_icon.take();
                        *control_flow = ControlFlow::Exit;
                        return;
                    }
                    if !license.is_valid() {
                        if menu_ev.id == item_toggle.id() {
                            toggle_visibility(
                                &mut is_visible,
                                &visible_flag,
                                &window,
                                &webview,
                                &cfg,
                                c_on,
                                d_inv,
                            );
                        } else if menu_ev.id == item_center.id() {
                            window.set_outer_position(LogicalPosition::new(100.0, 80.0));
                        }
                        return;
                    }
                    if menu_ev.id == item_home.id() {
                        if !is_visible {
                            toggle_visibility(
                                &mut is_visible,
                                &visible_flag,
                                &window,
                                &webview,
                                &cfg,
                                c_on,
                                d_inv,
                            );
                        }
                        navigate_home(false, &mut current_url, &desired_zoom, &webview);
                    } else if menu_ev.id == item_settings.id() {
                        if !is_visible {
                            toggle_visibility(
                                &mut is_visible,
                                &visible_flag,
                                &window,
                                &webview,
                                &cfg,
                                c_on,
                                d_inv,
                            );
                        }
                        navigate_home(true, &mut current_url, &desired_zoom, &webview);
                    } else if menu_ev.id == item_toggle.id() {
                        toggle_visibility(
                            &mut is_visible,
                            &visible_flag,
                            &window,
                            &webview,
                            &cfg,
                            c_on,
                            d_inv,
                        );
                    } else if menu_ev.id == item_fullscreen.id() {
                        if !is_visible {
                            toggle_visibility(
                                &mut is_visible,
                                &visible_flag,
                                &window,
                                &webview,
                                &cfg,
                                c_on,
                                d_inv,
                            );
                        }
                        toggle_fullscreen(&mut is_fullscreen, &window, &topbar_wv, &webview, &cfg);
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if menu_ev.id == item_curtain.id() {
                        manual_curtain = !manual_curtain;
                        let new_c_on = effective_curtain(&cfg, manual_curtain, cursor_inside);
                        apply_effective_mute(&webview, &cfg, !is_visible, new_c_on, d_inv);
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            new_c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if menu_ev.id == item_auto.id() {
                        cfg.auto_scroll = !cfg.auto_scroll;
                        save_config(&cfg);
                        config_dirty_since = None;
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if menu_ev.id == item_mute.id() {
                        cfg.muted = !cfg.muted;
                        apply_effective_mute(&webview, &cfg, !is_visible, c_on, d_inv);
                        save_config(&cfg);
                        config_dirty_since = None;
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if menu_ev.id == item_low_color.id() {
                        cfg.low_color = !cfg.low_color;
                        save_config(&cfg);
                        config_dirty_since = None;
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if menu_ev.id == item_pin.id() {
                        cfg.always_on_top = !cfg.always_on_top;
                        window.set_always_on_top(cfg.always_on_top);
                        save_config(&cfg);
                        config_dirty_since = None;
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if menu_ev.id == item_adblock.id() {
                        cfg.adblock_enabled = !cfg.adblock_enabled;
                        adblock_flag.store(cfg.adblock_enabled, Ordering::Relaxed);
                        save_config(&cfg);
                        config_dirty_since = None;
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if menu_ev.id == item_taskbar.id() {
                        cfg.skip_taskbar = !cfg.skip_taskbar;
                        #[cfg(windows)]
                        let _ = window.set_skip_taskbar(cfg.skip_taskbar);
                        save_config(&cfg);
                        config_dirty_since = None;
                        sync_all(
                            &topbar_wv,
                            &webview,
                            &cfg,
                            &current_url,
                            ad_count.load(Ordering::Relaxed),
                            c_on,
                            d_on,
                            is_fullscreen,
                            license.is_valid(),
                        );
                    } else if menu_ev.id == item_center.id() {
                        window.set_outer_position(LogicalPosition::new(100.0, 80.0));
                        cfg.x = None;
                        cfg.y = None;
                        if !is_visible {
                            toggle_visibility(
                                &mut is_visible,
                                &visible_flag,
                                &window,
                                &webview,
                                &cfg,
                                c_on,
                                d_inv,
                            );
                        }
                        save_config(&cfg);
                        config_dirty_since = None;
                    } else if menu_ev.id == item_quit.id() {
                        save_config(&cfg);
                        tray_icon.take();
                        *control_flow = ControlFlow::Exit;
                    }
                }
            },

            Event::MainEventsCleared => {
                if let Some(dirty_at) = config_dirty_since {
                    if dirty_at.elapsed() >= Duration::from_millis(450) {
                        save_config(&cfg);
                        config_dirty_since = None;
                    }
                }
            }

            _ => {}
        }

        if *control_flow != ControlFlow::Exit {
            if let Some(dirty_at) = config_dirty_since {
                *control_flow = ControlFlow::WaitUntil(dirty_at + Duration::from_millis(450));
            } else {
                *control_flow = ControlFlow::Wait;
            }
        }
    });
}
