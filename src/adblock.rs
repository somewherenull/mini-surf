use crate::config::{app_dir, AppConfig};
use std::fs;
use std::path::PathBuf;

pub const DEFAULT_ADBLOCK_JS: &str = include_str!("../adblock.js");
pub const HUD_JS: &str = include_str!("ui/hud.js");
pub const WELCOME_HTML: &str = include_str!("ui/welcome.html");
pub const ACTIVATE_HTML: &str = include_str!("ui/activate.html");

/// Domains blocked at WebView2 network layer (third-party ad networks & trackers).
/// Carefully curated to avoid breaking Facebook, YouTube, or TikTok core playback.
const BLOCKED_HOST_SUFFIXES: &[&str] = &[
    "doubleclick.net",
    "googlesyndication.com",
    "googleadservices.com",
    "adservice.google.com",
    "adservice.google.com.vn",
    "pagead2.googlesyndication.com",
    "tpc.googlesyndication.com",
    "google-analytics.com",
    "googletagmanager.com",
    "taboola.com",
    "outbrain.com",
    "amazon-adsystem.com",
    "adnxs.com",
    "adsrvr.org",
    "criteo.com",
    "criteo.net",
    "rubiconproject.com",
    "pubmatic.com",
    "openx.net",
    "casalemedia.com",
    "moatads.com",
    "scorecardresearch.com",
    "quantserve.com",
    "mgid.com",
    "revcontent.com",
    "admicro.vn",
    "ants.vn",
    "eclick.vn",
    "ambient-platform.com",
    "an.facebook.com",
];

/// URL path fragments blocked on specific major platforms.
const BLOCKED_URL_PATTERNS: &[(&str, &str)] = &[
    ("youtube.com", "/api/stats/ads"),
    ("youtube.com", "/pagead/"),
    ("youtube.com", "/ptracking"),
    ("facebook.com", "/tr/?"),
];

#[inline]
fn host_matches_suffix(host: &str, suffix: &str) -> bool {
    if host.len() < suffix.len() {
        return false;
    }
    if host.len() == suffix.len() {
        return host.eq_ignore_ascii_case(suffix);
    }
    let split = host.len() - suffix.len();
    host.as_bytes()[split - 1] == b'.' && host[split..].eq_ignore_ascii_case(suffix)
}

pub fn should_block_url(url: &str) -> bool {
    let after_scheme = match url.split_once("://") {
        Some((_, rest)) => rest,
        None => return false,
    };
    let host_port = after_scheme.split('/').next().unwrap_or("");
    let host = host_port.split(':').next().unwrap_or("");

    if host.is_empty() || host.eq_ignore_ascii_case("minisurf.localhost") {
        return false;
    }

    for suffix in BLOCKED_HOST_SUFFIXES {
        if host_matches_suffix(host, suffix) {
            return true;
        }
    }

    for (domain, needle) in BLOCKED_URL_PATTERNS {
        if host_matches_suffix(host, domain) {
            let path = after_scheme.get(host_port.len()..).unwrap_or("");
            if path.to_ascii_lowercase().contains(needle) {
                return true;
            }
        }
    }

    false
}

/// Build combined initialization script (config seed + adblock/autoscroll + lightweight HUD).
pub fn build_init_script(cfg: &AppConfig) -> String {
    let candidates = [app_dir().join("adblock.js"), PathBuf::from("adblock.js")];

    let adblock_body = candidates
        .iter()
        .find_map(|p| fs::read_to_string(p).ok())
        .unwrap_or_else(|| DEFAULT_ADBLOCK_JS.to_string());

    let seed = serde_json::json!({
        "adblock": cfg.adblock_enabled,
        "compact": cfg.compact_mode,
        "low_color": cfg.low_color,
        "auto_scroll": cfg.auto_scroll,
        "stealth_peek": cfg.stealth_peek,
        "feed_scroll_speed": cfg.feed_scroll_speed,
        "muted": cfg.muted,
        "volume": cfg.volume,
        "pinned": cfg.always_on_top,
        "opacity": cfg.opacity,
        "dim_opacity": cfg.dim_opacity,
        "auto_dim": cfg.auto_dim,
        "skip_taskbar": cfg.skip_taskbar,
        "open_welcome_on_start": cfg.open_welcome_on_start,
        "last_url": cfg.last_url,
        "zoom": cfg.zoom_for_url(&cfg.last_url),
    });

    format!("window.__MINI_SURF_INIT = {seed};\n{adblock_body}\n{HUD_JS}")
}
