#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod adblock;
mod config;
mod icon;
#[cfg(windows)]
mod win32;

use config::{data_dir, extensions_dir, load_config, save_config, AppConfig};
use global_hotkey::hotkey::{Code, HotKey, Modifiers};
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use serde::Deserialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tao::dpi::{LogicalPosition, LogicalSize, PhysicalPosition};
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::WindowBuilder;
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use wry::{NewWindowResponse, WebContext, WebView, WebViewBuilder};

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
}

#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum WebCommand {
    Ready,
    Drag,
    Navigate { url: String },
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
    ToggleCurtain,
    SetCurtain { active: bool },
    SetScrollSpeed { value: u8 },
    Opacity { value: u8 },
    DimOpacity { value: u8 },
    SetZoom { value: f64 },
    Hide,
    Quit,
}

fn sync_webview(
    webview: &WebView,
    cfg: &AppConfig,
    ad_count: u64,
    curtain_active: bool,
    dimmed: bool,
) {
    let payload = serde_json::json!({
        "url": cfg.last_url,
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
        "zoom": cfg.zoom_for_url(&cfg.last_url),
        "curtain_active": curtain_active,
        "dimmed": dimmed,
    });
    let js = format!(
        "window.__MINI_SURF_SET && window.__MINI_SURF_SET({payload});\nwindow.__MINI_SURF_HUD_SYNC && window.__MINI_SURF_HUD_SYNC({payload});"
    );
    let _ = webview.evaluate_script(&js);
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
        let should_mute = cfg.muted || cfg.volume == 0 || hidden || curtain_active || dimmed_invisible;
        win32::set_webview_muted(&webview.controller(), should_mute);
    }
    #[cfg(not(windows))]
    let _ = (webview, cfg, hidden, curtain_active, dimmed_invisible);
}

fn main() {
    let mut cfg = load_config();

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
        .with_min_inner_size(LogicalSize::new(260.0, 240.0))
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

    // Single WebView2 filling 100% of the window (half RAM, zero layout jump!)
    let mut web_ctx = WebContext::new(Some(data_dir().join("browser-profile")));
    let init_script = adblock::build_init_script(&cfg);

    let ipc_proxy = proxy.clone();
    let new_win_proxy = proxy.clone();
    let webview = {
        let builder = WebViewBuilder::new_with_web_context(&mut web_ctx)
            .with_url(&cfg.last_url)
            .with_initialization_script(&init_script)
            .with_ipc_handler(move |req| {
                let _ = ipc_proxy.send_event(UserEvent::Ipc(req.body().clone()));
            })
            .with_new_window_req_handler(move |url, _features| {
                if url.starts_with("http://") || url.starts_with("https://") {
                    let _ = new_win_proxy.send_event(UserEvent::Navigate(url));
                }
                NewWindowResponse::Deny
            });

        #[cfg(windows)]
        let builder = builder
            .with_theme(Theme::Dark)
            .with_scroll_bar_style(ScrollBarStyle::FluentOverlay)
            .with_browser_extensions_enabled(true);

        builder.build(&window).expect("create webview")
    };

    let initial_zoom = cfg.zoom_for_url(&cfg.last_url);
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

        win32::load_unpacked_extensions(&controller, &extensions_dir());
    }

    // Global hotkeys
    let hotkey_manager = GlobalHotKeyManager::new().ok();
    let hk_boss = HotKey::new(Some(Modifiers::ALT), Code::KeyQ);
    let hk_sheet = HotKey::new(Some(Modifiers::ALT), Code::KeyC);
    let hk_auto_scroll = HotKey::new(Some(Modifiers::ALT), Code::KeyS);
    let hk_curtain = HotKey::new(Some(Modifiers::ALT), Code::KeyW);
    let hk_mute = HotKey::new(Some(Modifiers::ALT), Code::KeyM);
    let hk_low_color = HotKey::new(Some(Modifiers::ALT), Code::KeyG);
    let hk_dim_down = HotKey::new(Some(Modifiers::ALT), Code::BracketLeft);
    let hk_dim_up = HotKey::new(Some(Modifiers::ALT), Code::BracketRight);
    let hk_vol_down = HotKey::new(Some(Modifiers::ALT), Code::Minus);
    let hk_vol_up = HotKey::new(Some(Modifiers::ALT), Code::Equal);
    let hk_tab1 = HotKey::new(Some(Modifiers::ALT), Code::Digit1);
    let hk_tab2 = HotKey::new(Some(Modifiers::ALT), Code::Digit2);
    let hk_tab3 = HotKey::new(Some(Modifiers::ALT), Code::Digit3);
    let hk_tab4 = HotKey::new(Some(Modifiers::ALT), Code::Digit4);
    let hk_tab5 = HotKey::new(Some(Modifiers::ALT), Code::Digit5);

    if let Some(ref mgr) = hotkey_manager {
        for hk in [
            hk_boss,
            hk_sheet,
            hk_auto_scroll,
            hk_curtain,
            hk_mute,
            hk_low_color,
            hk_dim_down,
            hk_dim_up,
            hk_vol_down,
            hk_vol_up,
            hk_tab1,
            hk_tab2,
            hk_tab3,
            hk_tab4,
            hk_tab5,
        ] {
            let _ = mgr.register(hk);
        }
    }

    // System tray menu
    let tray_menu = Menu::new();
    let item_toggle = MenuItem::new("Hiện / Ẩn (Alt+Q)", true, None);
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
        &item_toggle,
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
                std::thread::sleep(Duration::from_millis(90));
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
    let mut cursor_inside = true;
    let mut manual_curtain = false;

    let effective_curtain =
        |cfg: &AppConfig, manual: bool, inside: bool| -> bool { manual || (cfg.stealth_peek && !inside) };
    let effective_dimmed =
        |cfg: &AppConfig, inside: bool| -> bool { cfg.auto_dim && !inside };
    let effective_dim_invisible =
        |cfg: &AppConfig, inside: bool| -> bool { cfg.auto_dim && !inside && cfg.dim_opacity == 0 };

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

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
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
                if phys_size.width > 0 && phys_size.height > 0 {
                    let logical: LogicalSize<f64> = phys_size.to_logical(window.scale_factor());
                    cfg.width = logical.width;
                    cfg.height = logical.height;
                }
            }

            Event::WindowEvent {
                event: WindowEvent::Moved(pos),
                ..
            } => {
                if pos.x > -30000 && pos.y > -30000 {
                    cfg.x = Some(pos.x);
                    cfg.y = Some(pos.y);
                }
            }

            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                toggle_visibility(&mut is_visible, &visible_flag, &window, &webview, &cfg, c_on, d_inv);
            }

            Event::UserEvent(user_event) => match user_event {
                UserEvent::Ipc(raw) => {
                    if let Ok(cmd) = serde_json::from_str::<WebCommand>(&raw) {
                        match cmd {
                            WebCommand::Ready => {
                                sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                            }
                            WebCommand::Drag => {
                                let _ = window.drag_window();
                            }
                            WebCommand::Navigate { url } => {
                                cfg.last_url = url.clone();
                                let z = cfg.zoom_for_url(&url);
                                desired_zoom.store(z.to_bits(), Ordering::Relaxed);
                                let _ = webview.load_url(&url);
                                let _ = webview.zoom(z);
                                save_config(&cfg);
                            }
                            WebCommand::UrlChanged { url } => {
                                if url.starts_with("http://") || url.starts_with("https://") {
                                    cfg.last_url = url;
                                    let z = cfg.zoom_for_url(&cfg.last_url);
                                    desired_zoom.store(z.to_bits(), Ordering::Relaxed);
                                    let _ = webview.zoom(z);
                                    save_config(&cfg);
                                    sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                                }
                            }
                            WebCommand::AdBlocked { delta } => {
                                let total = ad_count.fetch_add(delta, Ordering::Relaxed) + delta;
                                sync_webview(&webview, &cfg, total, c_on, d_on);
                            }
                            WebCommand::ToggleAdblock => {
                                cfg.adblock_enabled = !cfg.adblock_enabled;
                                adblock_flag.store(cfg.adblock_enabled, Ordering::Relaxed);
                                save_config(&cfg);
                                sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                            }
                            WebCommand::ToggleMute => {
                                cfg.muted = !cfg.muted;
                                apply_effective_mute(&webview, &cfg, !is_visible, c_on, d_inv);
                                save_config(&cfg);
                                sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                            }
                            WebCommand::SetMute { muted } => {
                                if cfg.muted != muted {
                                    cfg.muted = muted;
                                    apply_effective_mute(&webview, &cfg, !is_visible, c_on, d_inv);
                                    save_config(&cfg);
                                    sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                                }
                            }
                            WebCommand::SetVolume { value } => {
                                cfg.volume = value.clamp(0, 100);
                                if cfg.volume > 0 && cfg.muted {
                                    cfg.muted = false;
                                }
                                apply_effective_mute(&webview, &cfg, !is_visible, c_on, d_inv);
                                save_config(&cfg);
                                sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                            }
                            WebCommand::TogglePin => {
                                cfg.always_on_top = !cfg.always_on_top;
                                window.set_always_on_top(cfg.always_on_top);
                                save_config(&cfg);
                                sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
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
                                sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, new_d_on);
                            }
                            WebCommand::ToggleLowColor => {
                                cfg.low_color = !cfg.low_color;
                                save_config(&cfg);
                                sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                            }
                            WebCommand::ToggleCompact => {
                                cfg.compact_mode = !cfg.compact_mode;
                                save_config(&cfg);
                                sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                            }
                            WebCommand::ToggleAutoScroll => {
                                cfg.auto_scroll = !cfg.auto_scroll;
                                save_config(&cfg);
                                sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                            }
                            WebCommand::ToggleStealthPeek => {
                                cfg.stealth_peek = !cfg.stealth_peek;
                                watch_cursor_flag
                                    .store(cfg.auto_dim || cfg.stealth_peek, Ordering::Relaxed);
                                save_config(&cfg);
                                let new_c_on = effective_curtain(&cfg, manual_curtain, cursor_inside);
                                apply_effective_mute(&webview, &cfg, !is_visible, new_c_on, d_inv);
                                sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), new_c_on, d_on);
                            }
                            WebCommand::ToggleCurtain => {
                                manual_curtain = !manual_curtain;
                                let new_c_on = effective_curtain(&cfg, manual_curtain, cursor_inside);
                                apply_effective_mute(&webview, &cfg, !is_visible, new_c_on, d_inv);
                                sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), new_c_on, d_on);
                            }
                            WebCommand::SetCurtain { active } => {
                                manual_curtain = active;
                                let new_c_on = effective_curtain(&cfg, manual_curtain, cursor_inside);
                                apply_effective_mute(&webview, &cfg, !is_visible, new_c_on, d_inv);
                                sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), new_c_on, d_on);
                            }
                            WebCommand::SetScrollSpeed { value } => {
                                cfg.feed_scroll_speed = value.clamp(1, 3);
                                save_config(&cfg);
                                sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                            }
                            WebCommand::Opacity { value } => {
                                cfg.opacity = value.clamp(25, 100);
                                apply_effective_opacity(hwnd_raw, &cfg, true);
                                save_config(&cfg);
                            }
                            WebCommand::DimOpacity { value } => {
                                cfg.dim_opacity = value.clamp(0, 50);
                                apply_effective_opacity(hwnd_raw, &cfg, cursor_inside);
                                save_config(&cfg);
                            }
                            WebCommand::SetZoom { value } => {
                                cfg.set_zoom_for_url(&cfg.last_url.clone(), value);
                                let z = cfg.zoom_for_url(&cfg.last_url);
                                desired_zoom.store(z.to_bits(), Ordering::Relaxed);
                                let _ = webview.zoom(z);
                                save_config(&cfg);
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
                            }
                            WebCommand::Quit => {
                                save_config(&cfg);
                                tray_icon.take();
                                *control_flow = ControlFlow::Exit;
                            }
                        }
                    }
                }

                UserEvent::Navigate(url) => {
                    cfg.last_url = url.clone();
                    let _ = webview.load_url(&url);
                    save_config(&cfg);
                }

                UserEvent::AdBlocked(delta) => {
                    let total = ad_count.fetch_add(delta, Ordering::Relaxed) + delta;
                    sync_webview(&webview, &cfg, total, c_on, d_on);
                }

                UserEvent::HoverChanged(inside) => {
                    cursor_inside = inside;
                    let new_c_on = effective_curtain(&cfg, manual_curtain, cursor_inside);
                    let new_d_on = effective_dimmed(&cfg, cursor_inside);
                    let new_d_inv = effective_dim_invisible(&cfg, cursor_inside);
                    apply_effective_opacity(hwnd_raw, &cfg, cursor_inside);
                    apply_effective_mute(&webview, &cfg, !is_visible, new_c_on, new_d_inv);
                    sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), new_c_on, new_d_on);
                }

                UserEvent::HotKey(hk_ev) => {
                    if hk_ev.state != HotKeyState::Pressed {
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
                    } else if hk_ev.id == hk_sheet.id() {
                        let _ = webview.evaluate_script(
                            "window.__MINI_SURF_TOGGLE_SHEET && window.__MINI_SURF_TOGGLE_SHEET();",
                        );
                    } else if hk_ev.id == hk_tab1.id() {
                        let url = "https://www.facebook.com/reel";
                        let _ = webview.evaluate_script(&format!(
                            "window.__MINI_SURF_SHOW_LOADER && window.__MINI_SURF_SHOW_LOADER({:?});",
                            url
                        ));
                        cfg.last_url = url.to_string();
                        let z = cfg.zoom_for_url(&cfg.last_url);
                        desired_zoom.store(z.to_bits(), Ordering::Relaxed);
                        let _ = webview.load_url(&cfg.last_url);
                        let _ = webview.zoom(z);
                        save_config(&cfg);
                    } else if hk_ev.id == hk_tab2.id() {
                        let url = "https://www.facebook.com/";
                        let _ = webview.evaluate_script(&format!(
                            "window.__MINI_SURF_SHOW_LOADER && window.__MINI_SURF_SHOW_LOADER({:?});",
                            url
                        ));
                        cfg.last_url = url.to_string();
                        let z = cfg.zoom_for_url(&cfg.last_url);
                        desired_zoom.store(z.to_bits(), Ordering::Relaxed);
                        let _ = webview.load_url(&cfg.last_url);
                        let _ = webview.zoom(z);
                        save_config(&cfg);
                    } else if hk_ev.id == hk_tab3.id() {
                        let url = "https://www.threads.com/";
                        let _ = webview.evaluate_script(&format!(
                            "window.__MINI_SURF_SHOW_LOADER && window.__MINI_SURF_SHOW_LOADER({:?});",
                            url
                        ));
                        cfg.last_url = url.to_string();
                        let z = cfg.zoom_for_url(&cfg.last_url);
                        desired_zoom.store(z.to_bits(), Ordering::Relaxed);
                        let _ = webview.load_url(&cfg.last_url);
                        let _ = webview.zoom(z);
                        save_config(&cfg);
                    } else if hk_ev.id == hk_tab4.id() {
                        let url = "https://www.youtube.com/shorts";
                        let _ = webview.evaluate_script(&format!(
                            "window.__MINI_SURF_SHOW_LOADER && window.__MINI_SURF_SHOW_LOADER({:?});",
                            url
                        ));
                        cfg.last_url = url.to_string();
                        let z = cfg.zoom_for_url(&cfg.last_url);
                        desired_zoom.store(z.to_bits(), Ordering::Relaxed);
                        let _ = webview.load_url(&cfg.last_url);
                        let _ = webview.zoom(z);
                        save_config(&cfg);
                    } else if hk_ev.id == hk_tab5.id() {
                        let url = "https://www.tiktok.com/foryou";
                        let _ = webview.evaluate_script(&format!(
                            "window.__MINI_SURF_SHOW_LOADER && window.__MINI_SURF_SHOW_LOADER({:?});",
                            url
                        ));
                        cfg.last_url = url.to_string();
                        let z = cfg.zoom_for_url(&cfg.last_url);
                        desired_zoom.store(z.to_bits(), Ordering::Relaxed);
                        let _ = webview.load_url(&cfg.last_url);
                        let _ = webview.zoom(z);
                        save_config(&cfg);
                    } else if hk_ev.id == hk_auto_scroll.id() {
                        cfg.auto_scroll = !cfg.auto_scroll;
                        save_config(&cfg);
                        sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                    } else if hk_ev.id == hk_curtain.id() {
                        manual_curtain = !manual_curtain;
                        let new_c_on = effective_curtain(&cfg, manual_curtain, cursor_inside);
                        apply_effective_mute(&webview, &cfg, !is_visible, new_c_on, d_inv);
                        sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), new_c_on, d_on);
                    } else if hk_ev.id == hk_mute.id() {
                        cfg.muted = !cfg.muted;
                        apply_effective_mute(&webview, &cfg, !is_visible, c_on, d_inv);
                        save_config(&cfg);
                        sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                    } else if hk_ev.id == hk_low_color.id() {
                        cfg.low_color = !cfg.low_color;
                        save_config(&cfg);
                        sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                    } else if hk_ev.id == hk_dim_down.id() {
                        cfg.opacity = cfg.opacity.saturating_sub(10).max(25);
                        apply_effective_opacity(hwnd_raw, &cfg, true);
                        save_config(&cfg);
                        sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                    } else if hk_ev.id == hk_dim_up.id() {
                        cfg.opacity = (cfg.opacity + 10).min(100);
                        apply_effective_opacity(hwnd_raw, &cfg, true);
                        save_config(&cfg);
                        sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                    } else if hk_ev.id == hk_vol_down.id() {
                        cfg.volume = cfg.volume.saturating_sub(10);
                        apply_effective_mute(&webview, &cfg, !is_visible, c_on, d_inv);
                        save_config(&cfg);
                        sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                    } else if hk_ev.id == hk_vol_up.id() {
                        cfg.volume = (cfg.volume + 10).min(100);
                        if cfg.volume > 0 && cfg.muted {
                            cfg.muted = false;
                        }
                        apply_effective_mute(&webview, &cfg, !is_visible, c_on, d_inv);
                        save_config(&cfg);
                        sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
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
                    } else if menu_ev.id == item_curtain.id() {
                        manual_curtain = !manual_curtain;
                        let new_c_on = effective_curtain(&cfg, manual_curtain, cursor_inside);
                        apply_effective_mute(&webview, &cfg, !is_visible, new_c_on, d_inv);
                        sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), new_c_on, d_on);
                    } else if menu_ev.id == item_auto.id() {
                        cfg.auto_scroll = !cfg.auto_scroll;
                        save_config(&cfg);
                        sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                    } else if menu_ev.id == item_mute.id() {
                        cfg.muted = !cfg.muted;
                        apply_effective_mute(&webview, &cfg, !is_visible, c_on, d_inv);
                        save_config(&cfg);
                        sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                    } else if menu_ev.id == item_low_color.id() {
                        cfg.low_color = !cfg.low_color;
                        save_config(&cfg);
                        sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                    } else if menu_ev.id == item_pin.id() {
                        cfg.always_on_top = !cfg.always_on_top;
                        window.set_always_on_top(cfg.always_on_top);
                        save_config(&cfg);
                        sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                    } else if menu_ev.id == item_adblock.id() {
                        cfg.adblock_enabled = !cfg.adblock_enabled;
                        adblock_flag.store(cfg.adblock_enabled, Ordering::Relaxed);
                        save_config(&cfg);
                        sync_webview(&webview, &cfg, ad_count.load(Ordering::Relaxed), c_on, d_on);
                    } else if menu_ev.id == item_taskbar.id() {
                        cfg.skip_taskbar = !cfg.skip_taskbar;
                        #[cfg(windows)]
                        let _ = window.set_skip_taskbar(cfg.skip_taskbar);
                        save_config(&cfg);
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
                    } else if menu_ev.id == item_quit.id() {
                        save_config(&cfg);
                        tray_icon.take();
                        *control_flow = ControlFlow::Exit;
                    }
                }
            },

            _ => {}
        }
    });
}
