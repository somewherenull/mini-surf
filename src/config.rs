use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

pub const WELCOME_URL: &str = "http://minisurf.localhost/welcome";
pub const SETTINGS_URL: &str = "http://minisurf.localhost/welcome#settings";
pub const ACTIVATE_URL: &str = "http://minisurf.localhost/activate";

pub fn is_internal_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.starts_with("http://minisurf.localhost")
        || lower.starts_with("https://minisurf.localhost")
        || lower.starts_with("minisurf://")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppConfig {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: f64,
    pub height: f64,
    pub always_on_top: bool,
    pub opacity: u8,          // 25..=100
    pub auto_dim: bool,
    pub dim_opacity: u8,      // 0..=50 (0 = fully invisible when cursor leaves!)
    pub zoom: f64,            // fallback zoom 0.5..=1.5
    pub site_zooms: HashMap<String, f64>,
    pub compact_mode: bool,
    pub adblock_enabled: bool,
    pub muted: bool,
    pub volume: u8,           // 0..=100
    pub low_color: bool,
    pub auto_scroll: bool,
    pub stealth_peek: bool,
    pub feed_scroll_speed: u8, // 1 = slow, 2 = medium, 3 = fast
    pub skip_taskbar: bool,
    pub open_welcome_on_start: bool,
    pub last_url: String,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            x: None,
            y: None,
            width: 380.0,
            height: 680.0,
            always_on_top: true,
            opacity: 100,
            auto_dim: false,
            dim_opacity: 0,
            zoom: 0.85,
            site_zooms: HashMap::new(),
            compact_mode: true,
            adblock_enabled: true,
            muted: false,
            volume: 70,
            low_color: false,
            auto_scroll: false,
            stealth_peek: false,
            feed_scroll_speed: 2,
            skip_taskbar: true,
            open_welcome_on_start: true,
            last_url: "https://www.facebook.com/reel".to_string(),
        }
    }
}

pub fn app_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn data_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            let dir = PathBuf::from(appdata).join("mini-surf");
            let _ = fs::create_dir_all(&dir);
            return dir;
        }
    }
    let dir = app_dir().join("data");
    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn config_path() -> PathBuf {
    data_dir().join("config.json")
}

pub fn license_path() -> PathBuf {
    data_dir().join("license.dat")
}

pub fn extensions_dir() -> PathBuf {
    // Check next to exe first, fallback to current working dir (useful during `cargo run`)
    let beside_exe = app_dir().join("extensions");
    if beside_exe.exists() {
        return beside_exe;
    }
    PathBuf::from("extensions")
}

pub fn site_key_for_url(url: &str) -> &'static str {
    let lower = url.to_ascii_lowercase();
    if lower.contains("facebook.com/reel") {
        "reels"
    } else if lower.contains("facebook.com") {
        "fb"
    } else if lower.contains("threads.com") || lower.contains("threads.net") {
        "threads"
    } else if lower.contains("youtube.com/shorts") {
        "shorts"
    } else if lower.contains("youtube.com") {
        "youtube"
    } else if lower.contains("tiktok.com") {
        "tiktok"
    } else {
        "other"
    }
}

pub fn default_zoom_for_key(key: &str, fallback: f64) -> f64 {
    match key {
        "reels" => 1.0,
        "shorts" => 1.0,
        "tiktok" => 0.90,
        "threads" => 0.85,
        "fb" => 0.78,
        "youtube" => 0.78,
        _ => fallback,
    }
}

impl AppConfig {
    pub fn zoom_for_url(&self, url: &str) -> f64 {
        if is_internal_url(url) {
            return 1.0;
        }
        let key = site_key_for_url(url);
        self.site_zooms
            .get(key)
            .copied()
            .unwrap_or_else(|| default_zoom_for_key(key, self.zoom))
            .clamp(0.55, 1.3)
    }

    pub fn set_zoom_for_url(&mut self, url: &str, value: f64) {
        let v = value.clamp(0.55, 1.3);
        if is_internal_url(url) {
            self.zoom = v;
            return;
        }
        let key = site_key_for_url(url);
        self.site_zooms.insert(key.to_string(), v);
        self.zoom = v;
    }

    pub fn reset_zooms(&mut self) {
        self.site_zooms.clear();
        self.zoom = 0.85;
    }
}

pub fn load_config() -> AppConfig {
    let path = config_path();
    fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<AppConfig>(&raw).ok())
        .map(|mut c| {
            c.width = c.width.clamp(300.0, 1920.0);
            c.height = c.height.clamp(360.0, 1440.0);
            c.opacity = c.opacity.clamp(25, 100);
            c.dim_opacity = c.dim_opacity.clamp(0, 50);
            c.volume = c.volume.clamp(0, 100);
            c.zoom = c.zoom.clamp(0.5, 1.5);
            if c.last_url.trim().is_empty() || is_internal_url(&c.last_url) {
                c.last_url = AppConfig::default().last_url;
            }
            c
        })
        .unwrap_or_default()
}

pub fn save_config(cfg: &AppConfig) {
    if let Ok(json) = serde_json::to_string_pretty(cfg) {
        let _ = fs::write(config_path(), json);
    }
}
