const ICON_32_RGBA: &[u8] = include_bytes!("../assets/icon-32.rgba");
const ICON_64_RGBA: &[u8] = include_bytes!("../assets/icon-64.rgba");

pub fn build_tray_icon() -> tray_icon::Icon {
    tray_icon::Icon::from_rgba(ICON_32_RGBA.to_vec(), 32, 32).expect("valid tray icon")
}

pub fn build_window_icon() -> tao::window::Icon {
    tao::window::Icon::from_rgba(ICON_64_RGBA.to_vec(), 64, 64).expect("valid window icon")
}
