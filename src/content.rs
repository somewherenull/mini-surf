use crate::config::AppConfig;

pub const WELCOME_HTML: &str = include_str!("ui/welcome.html");
pub const TOPBAR_HTML: &str = include_str!("ui/topbar.html");
const CONTENT_JS: &str = include_str!("ui/content.js");

pub fn build_init_script(cfg: &AppConfig) -> String {
    let seed = serde_json::json!({
        "low_color": cfg.low_color,
        "auto_scroll": cfg.auto_scroll,
        "feed_scroll_speed": cfg.feed_scroll_speed,
        "muted": cfg.muted,
        "volume": cfg.volume,
        "dim_opacity": cfg.dim_opacity,
    });

    format!("window.__MINI_SURF_INIT = {seed};\n{CONTENT_JS}\n")
}
