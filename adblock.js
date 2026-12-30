// Mini-Surf Lightweight Content Helper
// Zero layout overrides, zero MutationObserver scroll jank.
// Network-level adblock runs natively in WebView2; here we only hide pure ad slots and handle media/curtain/URL sync.
(function () {
  if (window !== window.top) return;
  if (location.hostname === "minisurf.localhost") return;
  if (window.__MINI_SURF_LOADED) return;
  window.__MINI_SURF_LOADED = true;

  const init = window.__MINI_SURF_INIT || {};
  const state = {
    adblock: init.adblock !== false,
    lowColor: !!init.low_color,
    volume: typeof init.volume === "number" ? Math.max(0, Math.min(1, init.volume / 100)) : 0.7,
    appMuted: !!init.muted,
    autoScroll: !!init.auto_scroll,
    feedSpeed: init.feed_scroll_speed || 2,
    dimOpacity: typeof init.dim_opacity === "number" ? init.dim_opacity : 0,
    curtainActive: false,
    dimmed: false,
    lastUserScrollAt: 0,
    lastHref: location.href,
  };

  function postIpc(payload) {
    try {
      if (window.ipc && typeof window.ipc.postMessage === "function") {
        window.ipc.postMessage(JSON.stringify(payload));
      }
    } catch (_) {}
  }

  function injectStyle(id, cssText) {
    let style = document.getElementById(id);
    if (!cssText) {
      if (style) style.remove();
      return;
    }
    if (!style) {
      style = document.createElement("style");
      style.id = id;
      const nonce =
        document.querySelector("style[nonce], script[nonce]")?.nonce ||
        document.querySelector("[nonce]")?.getAttribute("nonce") ||
        "";
      if (nonce) style.setAttribute("nonce", nonce);
      (document.head || document.documentElement).appendChild(style);
    }
    if (style.textContent !== cssText) {
      style.textContent = cssText;
    }
  }

  // Minimal non-intrusive ad-only CSS (never touches scroll, overflow, navbars, or video sizing)
  function applyAdHideCss() {
    if (!state.adblock) {
      injectStyle("mini-surf-adhide-css", "");
      return;
    }
    let css = "";
    if (location.hostname.includes("youtube.com")) {
      css = `
        ytd-ad-slot-renderer,
        ytd-promoted-sparkles-web-renderer,
        ytd-display-ad-renderer,
        ytd-in-feed-ad-layout-renderer,
        ytd-banner-promo-renderer,
        #masthead-ad,
        #player-ads,
        .ytp-ad-overlay-container,
        .ytp-ad-text-overlay {
          display: none !important;
        }
      `;
    }
    injectStyle("mini-surf-adhide-css", css);
  }

  function applyLowColorCss() {
    let css = "";
    if (state.dimmed && state.dimOpacity > 0) {
      css = "body { filter: grayscale(100%) blur(10px) brightness(0.45) !important; }";
    } else if (state.lowColor) {
      css = "body { filter: grayscale(78%) brightness(0.80) contrast(0.92) !important; }";
    }
    injectStyle("mini-surf-lowcolor-css", css);
  }

  // Lightweight Stealth Terminal Curtain (mounted on demand only when Alt+W is active)
  function updateCurtain() {
    let host = document.getElementById("mini-surf-curtain-host");
    if (!state.curtainActive) {
      if (host) host.remove();
      return;
    }
    if (host) return;
    host = document.createElement("div");
    host.id = "mini-surf-curtain-host";
    host.style.cssText =
      "position:fixed!important;inset:0!important;z-index:2147483647!important;background:#0d1017!important;color:#a1a1aa!important;font-family:Consolas,ui-monospace,monospace!important;font-size:12px!important;line-height:1.7!important;padding:16px!important;cursor:pointer!important;";
    const lines = [
      "[13:40:12] cargo check --workspace",
      "   Finished `dev` profile [unoptimized + debuginfo] target(s) in 1.42s",
      "[13:40:15] watching for file changes... (click or press Alt+W to resume)",
    ];
    lines.forEach((txt) => {
      const div = document.createElement("div");
      div.textContent = txt;
      host.appendChild(div);
    });
    host.addEventListener("click", () => postIpc({ cmd: "set_curtain", active: false }));
    (document.documentElement || document.body).appendChild(host);
  }

  // Media pause/resume on hide or curtain
  let pausedByCurtain = [];
  window.__MINI_SURF_PAUSE_ALL = function () {
    pausedByCurtain = [];
    document.querySelectorAll("video, audio").forEach((m) => {
      try {
        if (!m.paused) {
          m.pause();
          pausedByCurtain.push(m);
        }
      } catch (_) {}
    });
  };
  window.__MINI_SURF_RESUME_CURTAIN = function () {
    pausedByCurtain.forEach((m) => {
      try {
        if (m.isConnected && m.paused) {
          const p = m.play();
          if (p && p.catch) p.catch(() => {});
        }
      } catch (_) {}
    });
    pausedByCurtain = [];
  };

  // Volume sync
  let suppressVolSyncUntil = 0;
  function applyVolumeToMedia(forceUnmute) {
    const vol = Math.max(0, Math.min(1, state.volume));
    suppressVolSyncUntil = Date.now() + 300;
    document.querySelectorAll("video, audio").forEach((m) => {
      try {
        if (Math.abs(m.volume - vol) > 0.01) m.volume = vol;
        if (forceUnmute && vol > 0 && !state.appMuted && m.muted) m.muted = false;
      } catch (_) {}
    });
  }

  const volInitialized = new WeakSet();
  document.addEventListener(
    "play",
    (e) => {
      const m = e.target;
      if (m && (m.tagName === "VIDEO" || m.tagName === "AUDIO") && !volInitialized.has(m)) {
        volInitialized.add(m);
        suppressVolSyncUntil = Date.now() + 300;
        try {
          if (Math.abs(m.volume - state.volume) > 0.01) m.volume = state.volume;
        } catch (_) {}
      }
    },
    true
  );

  // SPA URL sync so the fixed Top Bar highlights the active platform
  function notifyUrlIfChanged() {
    if (location.href !== state.lastHref) {
      state.lastHref = location.href;
      postIpc({ cmd: "url_changed", url: location.href });
      applyAdHideCss();
    }
  }
  const origPush = history.pushState;
  history.pushState = function () {
    const r = origPush.apply(this, arguments);
    notifyUrlIfChanged();
    return r;
  };
  const origReplace = history.replaceState;
  history.replaceState = function () {
    const r = origReplace.apply(this, arguments);
    notifyUrlIfChanged();
    return r;
  };
  window.addEventListener("popstate", notifyUrlIfChanged);

  // Alt + Left-click drag anywhere on the page
  window.addEventListener(
    "mousedown",
    (e) => {
      if (e.button === 0 && e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        postIpc({ cmd: "drag" });
      }
    },
    true
  );

  // Optional gentle auto-scroll (only runs when explicitly turned ON by user)
  let feedRafId = 0;
  let lastFrameTs = 0;
  window.addEventListener("wheel", () => { state.lastUserScrollAt = Date.now(); }, { passive: true });
  window.addEventListener("pointerdown", () => { state.lastUserScrollAt = Date.now(); }, { passive: true });

  function tickFeedAutoScroll(ts) {
    feedRafId = 0;
    if (!state.autoScroll || state.curtainActive) {
      lastFrameTs = 0;
      return;
    }
    feedRafId = requestAnimationFrame(tickFeedAutoScroll);
    if (Date.now() - state.lastUserScrollAt < 3000) {
      lastFrameTs = ts;
      return;
    }
    if (!lastFrameTs) {
      lastFrameTs = ts;
      return;
    }
    const dt = Math.min(0.08, (ts - lastFrameTs) / 1000);
    lastFrameTs = ts;
    const speedMap = { 1: 32, 2: 58, 3: 95 };
    window.scrollBy(0, (speedMap[state.feedSpeed] || 58) * dt);
  }

  function syncAutoScroll() {
    if (state.autoScroll && !state.curtainActive) {
      if (!feedRafId) {
        lastFrameTs = 0;
        feedRafId = requestAnimationFrame(tickFeedAutoScroll);
      }
    } else if (feedRafId) {
      cancelAnimationFrame(feedRafId);
      feedRafId = 0;
      lastFrameTs = 0;
    }
  }

  window.__MINI_SURF_SET = function (next) {
    if (typeof next.volume === "number") {
      const nextVol = Math.max(0, Math.min(1, next.volume / 100));
      if (Math.abs(nextVol - state.volume) > 0.015) {
        state.volume = nextVol;
        applyVolumeToMedia(state.volume > 0);
      }
    }
    if (typeof next.muted === "boolean") state.appMuted = next.muted;
    if (typeof next.adblock === "boolean") {
      state.adblock = next.adblock;
      applyAdHideCss();
    }
    if (typeof next.low_color === "boolean") {
      state.lowColor = next.low_color;
      applyLowColorCss();
    }
    if (typeof next.auto_scroll === "boolean") {
      state.autoScroll = next.auto_scroll;
      syncAutoScroll();
    }
    if (typeof next.feed_scroll_speed === "number") state.feedSpeed = next.feed_scroll_speed;
    if (typeof next.dim_opacity === "number") state.dimOpacity = next.dim_opacity;

    const wasHiddenMedia = state.curtainActive || (state.dimmed && state.dimOpacity === 0);
    if (typeof next.curtain_active === "boolean") {
      state.curtainActive = next.curtain_active;
      updateCurtain();
      syncAutoScroll();
    }
    if (typeof next.dimmed === "boolean") {
      state.dimmed = next.dimmed;
      applyLowColorCss();
    }
    const nowHiddenMedia = state.curtainActive || (state.dimmed && state.dimOpacity === 0);
    if (nowHiddenMedia && !wasHiddenMedia) window.__MINI_SURF_PAUSE_ALL();
    else if (!nowHiddenMedia && wasHiddenMedia) window.__MINI_SURF_RESUME_CURTAIN();
  };

  function boot() {
    applyAdHideCss();
    applyLowColorCss();
    syncAutoScroll();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
