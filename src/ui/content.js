// QSurf Lightweight Content Helper
// Zero layout overrides, zero MutationObserver scroll jank: only media/curtain/URL sync.
(function () {
  if (window !== window.top) return;
  if (location.hostname === "minisurf.localhost") return;
  if (window.__MINI_SURF_LOADED) return;
  window.__MINI_SURF_LOADED = true;

  const init = window.__MINI_SURF_INIT || {};
  const state = {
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
    loading: false,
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

  // Loading screen while a newly opened site warms up (not restarted by navigation inside the same site)
  const LOADING_MS = 5000;
  function siteName() {
    const h = location.hostname;
    if (h.includes("tiktok.com")) return "TikTok";
    if (h.includes("youtube.com")) return location.pathname.startsWith("/shorts") ? "Shorts" : "YouTube";
    if (h.includes("facebook.com")) return location.pathname.startsWith("/reel") ? "Reels" : "Facebook";
    if (h.includes("threads.")) return "Threads";
    return "trang";
  }

  function startLoading() {
    let sameSite = false;
    try {
      sameSite = !!document.referrer && new URL(document.referrer).hostname === location.hostname;
    } catch (_) {}
    // Sites like Shorts redirect to themselves mid-load: carry the remaining time over
    let remaining = LOADING_MS;
    try {
      if (sameSite) remaining = Number(sessionStorage.getItem("mini-surf-loading-until")) - Date.now();
      else sessionStorage.setItem("mini-surf-loading-until", String(Date.now() + LOADING_MS));
    } catch (_) {
      if (sameSite) remaining = 0;
    }
    state.loading = remaining > 0;
    postIpc({ cmd: "loading", active: state.loading });
    if (!state.loading) return;

    const host = document.createElement("div");
    host.style.cssText =
      "position:fixed!important;inset:0!important;z-index:2147483646!important;background:#0f1116!important;display:flex!important;flex-direction:column!important;align-items:center!important;justify-content:center!important;gap:14px!important;margin:0!important;";
    const ring = document.createElement("div");
    ring.style.cssText =
      "width:36px;height:36px;box-sizing:border-box;border-radius:50%;border:3px solid #2b3244;border-top-color:#3b82f6;";
    const label = document.createElement("div");
    label.textContent = "Đang tải " + siteName() + "...";
    label.style.cssText = "color:#98a2b3;font:500 13px 'Segoe UI',system-ui,sans-serif;";
    host.append(ring, label);

    // Sites may rebuild <html> while booting, so keep the overlay attached
    let done = false;
    const nativeClearInterval = window.clearInterval; // Facebook replaces it with its own
    const attach = () => {
      if (done || !document.documentElement || host.isConnected) return;
      document.documentElement.appendChild(host);
      ring.animate([{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }], {
        duration: 800,
        iterations: Infinity,
      });
    };
    attach();
    const obs = new MutationObserver(attach);
    obs.observe(document, { childList: true });
    const keepAlive = setInterval(attach, 100);

    setTimeout(() => {
      done = true;
      host.remove();
      obs.disconnect();
      nativeClearInterval.call(window, keepAlive);
      state.loading = false;
      document.querySelectorAll("video").forEach((v) => {
        try {
          if (!v.paused && v.currentTime < LOADING_MS / 1000 + 1) v.currentTime = 0;
        } catch (_) {}
      });
      postIpc({ cmd: "loading", active: false });
    }, remaining);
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
    if (state.loading || Date.now() - state.lastUserScrollAt < 3000) {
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

  startLoading();

  function boot() {
    applyLowColorCss();
    syncAutoScroll();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
