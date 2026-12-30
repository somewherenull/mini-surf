// Mini-Surf Engine: AdBlock (FB/Reels/Shorts/TikTok) + Smart Auto-Scroll + Clean Compact CSS
// Bạn có thể chỉnh sửa trực tiếp file này cạnh mini-surf.exe mà không cần build lại!
(function () {
  if (window !== window.top) return;
  if (location.hostname === "minisurf.localhost") return;
  if (window.__MINI_SURF_LOADED) return;
  window.__MINI_SURF_LOADED = true;

  const init = window.__MINI_SURF_INIT || {};
  const state = {
    adblock: init.adblock !== false,
    compact: init.compact !== false,
    lowColor: !!init.low_color,
    volume: typeof init.volume === "number" ? Math.max(0, Math.min(1, init.volume / 100)) : 0.7,
    appMuted: !!init.muted,
    autoScroll: !!init.auto_scroll,
    feedSpeed: init.feed_scroll_speed || 2,
    dimOpacity: typeof init.dim_opacity === "number" ? init.dim_opacity : 0,
    curtainActive: false,
    dimmed: false,
    lastReelSkipAt: 0,
    lastAutoAdvanceAt: 0,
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

  function reportBlocked(delta = 1) {
    postIpc({ cmd: "ad_blocked", delta });
  }

  function getPageNonce() {
    return (
      document.querySelector("style[nonce], script[nonce]")?.nonce ||
      document.querySelector("[nonce]")?.getAttribute("nonce") ||
      ""
    );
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
      const nonce = getPageNonce();
      if (nonce) style.setAttribute("nonce", nonce);
      (document.head || document.documentElement).appendChild(style);
    }
    if (style.textContent !== cssText) {
      style.textContent = cssText;
    }
  }

  // Track videos paused by curtain so we can resume cleanly when curtain lifts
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

  let suppressVolSyncUntil = 0;

  function applyVolumeToMedia(forceUnmute = false) {
    const vol = Math.max(0, Math.min(1, state.volume));
    suppressVolSyncUntil = Date.now() + 300;
    document.querySelectorAll("video, audio").forEach((m) => {
      try {
        if (Math.abs(m.volume - vol) > 0.01) {
          m.volume = vol;
        }
        if (forceUnmute && vol > 0 && !state.appMuted && m.muted) {
          m.muted = false;
        }
      } catch (_) {}
    });
  }

  window.__MINI_SURF_APPLY_VOLUME = function (percent, forceUnmute) {
    state.volume = Math.max(0, Math.min(1, Number(percent) / 100));
    if (state.volume > 0) state.appMuted = false;
    applyVolumeToMedia(!!forceUnmute);
  };

  window.__MINI_SURF_SET = function (next) {
    if (typeof next.volume === "number") {
      const nextVol = Math.max(0, Math.min(1, next.volume / 100));
      if (Math.abs(nextVol - state.volume) > 0.015) {
        state.volume = nextVol;
        applyVolumeToMedia(state.volume > 0);
      }
    }
    if (typeof next.muted === "boolean") {
      state.appMuted = next.muted;
    }
    if (typeof next.adblock === "boolean") {
      state.adblock = next.adblock;
      if (!state.adblock) {
        document.querySelectorAll("[data-ms-ad-hidden='1']").forEach((el) => {
          el.style.removeProperty("display");
          el.removeAttribute("data-ms-ad-hidden");
        });
      } else {
        sweep();
      }
    }
    if (typeof next.compact === "boolean") {
      state.compact = next.compact;
      applyCompactCss();
    }
    if (typeof next.low_color === "boolean") {
      state.lowColor = next.low_color;
      applyLowColorCss();
    }
    if (typeof next.auto_scroll === "boolean") {
      state.autoScroll = next.auto_scroll;
      syncAutoScrollLoops();
    }
    if (typeof next.feed_scroll_speed === "number") {
      state.feedSpeed = next.feed_scroll_speed;
    }
    if (typeof next.dim_opacity === "number") {
      state.dimOpacity = next.dim_opacity;
    }
    const wasHiddenMedia = state.curtainActive || (state.dimmed && state.dimOpacity === 0);
    if (typeof next.curtain_active === "boolean") {
      state.curtainActive = next.curtain_active;
      syncAutoScrollLoops();
    }
    if (typeof next.dimmed === "boolean") {
      state.dimmed = next.dimmed;
      applyLowColorCss();
    }
    const nowHiddenMedia = state.curtainActive || (state.dimmed && state.dimOpacity === 0);
    if (nowHiddenMedia && !wasHiddenMedia) {
      window.__MINI_SURF_PAUSE_ALL();
    } else if (!nowHiddenMedia && wasHiddenMedia) {
      window.__MINI_SURF_RESUME_CURTAIN();
    }
  };

  // --- SPA URL sync ---
  function notifyUrlIfChanged() {
    if (location.href !== state.lastHref) {
      state.lastHref = location.href;
      postIpc({ cmd: "url_changed", url: location.href });
      applyCompactCss();
      syncAutoScrollLoops();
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

  // --- Low-Color / Subtle Mode (Alt+G) + Blur when Dimmed ---
  function applyLowColorCss() {
    let css = "";
    if (state.dimmed && state.dimOpacity > 0) {
      css = "body { filter: grayscale(100%) blur(10px) brightness(0.45) !important; }";
    } else if (state.lowColor) {
      css = "body { filter: grayscale(78%) brightness(0.80) contrast(0.92) !important; }";
    }
    injectStyle("mini-surf-lowcolor-css", css);
  }

  // --- Clean Full-Bleed Compact CSS (strips Facebook blue banner & YouTube chrome) ---
  let lastCompactKey = "";
  function applyCompactCss() {
    const compactKey =
      (state.compact ? "1" : "0") +
      "|" +
      location.hostname +
      "|" +
      (location.pathname.startsWith("/reel")
        ? "reel"
        : location.pathname.startsWith("/shorts")
          ? "shorts"
          : location.pathname.startsWith("/explore")
            ? "explore"
            : location.pathname.startsWith("/login")
              ? "login"
              : "other") +
      "|" +
      (window.innerWidth <= 560 ? "narrow" : "wide");
    if (compactKey === lastCompactKey) return;
    lastCompactKey = compactKey;

    if (!state.compact) {
      injectStyle("mini-surf-compact-css", "");
      return;
    }

    const host = location.hostname;
    let css = `
      ::-webkit-scrollbar { width: 3px !important; height: 3px !important; }
      ::-webkit-scrollbar-track { background: transparent !important; }
      ::-webkit-scrollbar-thumb { background: rgba(161, 161, 170, 0.22) !important; border-radius: 4px !important; }
    `;

    if (host.includes("facebook.com")) {
      const isReelsOrLogin =
        location.pathname.startsWith("/reel") || location.pathname.startsWith("/login");
      if (!isReelsOrLogin) {
        css += `
          /* Hide Facebook top banner/logo, right rail & noisy sidebars on Feed only */
          [role="banner"],
          [data-pagelet="RightRail"],
          [role="complementary"] {
            display: none !important;
            height: 0 !important;
            min-height: 0 !important;
          }
          body {
            overflow-x: hidden !important;
          }
          @media (max-width: 820px) {
            [role="navigation"][aria-label*="Shortcuts" i],
            [role="navigation"][aria-label*="Lối tắt" i] {
              display: none !important;
            }
            [role="main"] {
              max-width: 100vw !important;
              margin-top: 0 !important;
              padding-top: 0 !important;
              padding-left: 0 !important;
              padding-right: 0 !important;
              overflow-x: hidden !important;
            }
            [role="main"] > div {
              max-width: 100vw !important;
              box-sizing: border-box !important;
            }
          }
        `;
      } else if (location.pathname.startsWith("/reel")) {
        css += `
          html, body {
            overflow: hidden !important;
            background: #000 !important;
            margin: 0 !important;
            padding: 0 !important;
          }
          /* Hide top Facebook blue logo navbar */
          [role="banner"] {
            display: none !important;
            height: 0 !important;
            min-height: 0 !important;
          }
          /* Hide redundant desktop left Reels icon rail and giant Up/Down arrows IMMEDIATELY via pure CSS */
          [role="navigation"],
          [data-ms-reels-header="1"] {
            display: none !important;
            width: 0 !important;
          }
          a[aria-label*="Đóng chế độ xem" i] {
            opacity: 0 !important;
            pointer-events: none !important;
          }
          [role="button"][aria-label*="Thẻ trước" i],
          [role="button"][aria-label*="Thẻ tiếp" i],
          [role="button"][aria-label*="Previous Card" i],
          [role="button"][aria-label*="Next Card" i],
          [role="button"][aria-label*="Video trước" i],
          [role="button"][aria-label*="Video tiếp" i],
          [role="button"][aria-label*="Previous video" i],
          [role="button"][aria-label*="Next video" i],
          [data-ms-reels-arrows="1"] {
            position: fixed !important;
            left: -9999px !important;
            width: 0 !important;
            height: 0 !important;
            margin: 0 !important;
            padding: 0 !important;
            overflow: hidden !important;
            opacity: 0 !important;
            pointer-events: none !important;
          }
          /* Pure watch mode: hide entire sibling action column + Like/Comment/Share/Save & Search buttons */
          [data-ms-reels-actions="1"] {
            display: none !important;
            width: 0 !important;
            min-width: 0 !important;
            max-width: 0 !important;
            flex: 0 0 0 !important;
            margin: 0 !important;
            padding: 0 !important;
          }
          [role="button"][aria-label*="Tìm kiếm thước phim" i],
          [role="button"][aria-label*="Search reels" i],
          [role="button"][aria-label^="Thích" i],
          [role="button"][aria-label^="Bỏ thích" i],
          [role="button"][aria-label^="Bày tỏ cảm xúc" i],
          [role="button"][aria-label^="Bình luận" i],
          [role="button"][aria-label^="Chia sẻ" i],
          [role="button"][aria-label^="Lưu" i],
          [role="button"][aria-label="Lựa chọn khác" i],
          [role="button"][aria-label^="Like" i],
          [role="button"][aria-label^="Unlike" i],
          [role="button"][aria-label^="Comment" i],
          [role="button"][aria-label^="Share" i],
          [role="button"][aria-label^="Save" i] {
            display: none !important;
          }
          /* Auto-hide giant bottom author/caption block while watching; hover bottom to read */
          [data-ms-reels-caption="1"] {
            opacity: 0 !important;
            transition: opacity 180ms ease !important;
          }
          [data-ms-reels-caption="1"]:hover {
            opacity: 1 !important;
          }
          /* Fix Facebook Reels hover volume slider collapsing to 0px track width in narrow windows */
          [role="slider"][aria-label*="âm lượng" i],
          [role="slider"][aria-label*="volume" i] {
            min-width: 92px !important;
            width: 92px !important;
            cursor: pointer !important;
            pointer-events: auto !important;
          }
          [role="slider"][aria-label*="âm lượng" i] > div,
          [role="slider"][aria-label*="volume" i] > div {
            min-width: 76px !important;
          }
          /* Zero-FOUC: keep Reels stage dark until initial layout optimization finishes */
          html:not([data-ms-reels-ready="1"]) [role="main"] {
            opacity: 0 !important;
          }
          [role="main"] {
            position: fixed !important;
            inset: 0 !important;
            width: 100vw !important;
            height: 100vh !important;
            max-width: 100vw !important;
            max-height: 100vh !important;
            margin: 0 !important;
            padding: 0 !important;
            background: #000 !important;
            transition: opacity 140ms ease !important;
          }
          [data-ms-reels-root="1"] {
            top: 0 !important;
            margin-top: 0 !important;
            padding-top: 0 !important;
            min-height: 100vh !important;
            height: 100vh !important;
          }
          [data-ms-reels-pad="1"] {
            padding: 0 !important;
            margin: 0 !important;
            width: 100vw !important;
            max-width: 100vw !important;
            height: 100vh !important;
            max-height: 100vh !important;
            align-items: stretch !important;
            justify-content: center !important;
          }
          /* Override Facebook's own Reels layout CSS variables on ALL slides & scroll list! */
          [style*="--x-height"] {
            --x-height: 100vh !important;
            height: 100vh !important;
            min-height: 100vh !important;
            max-height: 100vh !important;
          }
          [style*="--x-paddingInlineStart"] {
            --x-paddingTop: 0px !important;
            --x-paddingBottom: 0px !important;
            --x-paddingInlineStart: 0px !important;
            --x-paddingInlineEnd: 0px !important;
            padding: 0 !important;
            margin: 0 !important;
            width: 100vw !important;
            max-width: 100vw !important;
            height: 100vh !important;
            min-height: 100vh !important;
            max-height: 100vh !important;
            overflow: hidden !important;
            scroll-snap-align: start !important;
          }
          [style*="--fb-unified-video-player-width"],
          [data-ms-reels-slide="1"],
          [data-video-id],
          [data-video-id] > div,
          [data-video-id] [aria-label="Video player"] {
            --fb-unified-video-player-width: 100vw !important;
            width: 100vw !important;
            max-width: 100vw !important;
            min-height: 100vh !important;
            height: 100vh !important;
            max-height: 100vh !important;
            margin: 0 !important;
            padding: 0 !important;
            border-radius: 0 !important;
            overflow: hidden !important;
          }
          [data-video-id] video {
            width: 100vw !important;
            height: 100vh !important;
            max-width: 100vw !important;
            max-height: 100vh !important;
            object-fit: contain !important;
            background: #000 !important;
          }
        `;
      } else {
        css += `
          body { overflow-x: hidden !important; }
        `;
      }
    } else if (host.includes("youtube.com")) {
      css += `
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
      if (location.pathname.startsWith("/shorts")) {
        css += `
          html, body {
            overflow-x: hidden !important;
            background: #000 !important;
            margin: 0 !important;
            padding: 0 !important;
          }
          #masthead-container,
          ytd-masthead,
          ytd-mini-guide-renderer,
          #guide,
          ytd-reel-player-overlay-renderer #actions,
          reel-action-bar-view-model,
          .action-container.ytd-reel-player-overlay-renderer,
          #navigation-button-up,
          #navigation-button-down,
          .navigation-container.ytd-shorts {
            display: none !important;
            height: 0 !important;
          }
          ytd-page-manager {
            margin-top: 0 !important;
            margin-left: 0 !important;
            padding: 0 !important;
            max-width: 100vw !important;
            overflow-x: hidden !important;
          }
          /* Cinema full-viewport Shorts: immune to narrow portrait (<315px) & wide-short (<460px) clipping! */
          ytd-shorts,
          #shorts-container,
          #shorts-inner-container {
            margin: 0 !important;
            padding: 0 !important;
            width: 100vw !important;
            max-width: 100vw !important;
            height: 100vh !important;
            max-height: 100vh !important;
            background: #000 !important;
            left: 0 !important;
            top: 0 !important;
          }
          .reel-video-in-sequence-new,
          .reel-video-in-sequence,
          ytd-reel-video-renderer,
          #reel-overlay-container,
          #short-video-container,
          .player-wrapper.ytd-reel-video-renderer,
          #player-container.ytd-reel-video-renderer,
          ytd-player#player,
          #shorts-player,
          #shorts-player .html5-video-container {
            min-width: 0 !important;
            min-height: 0 !important;
            width: 100vw !important;
            max-width: 100vw !important;
            height: 100vh !important;
            max-height: 100vh !important;
            margin: 0 !important;
            padding: 0 !important;
            border-radius: 0 !important;
            left: 0 !important;
            top: 0 !important;
            box-sizing: border-box !important;
          }
          #shorts-player video.html5-main-video {
            position: absolute !important;
            inset: 0 !important;
            width: 100vw !important;
            height: 100vh !important;
            max-width: 100vw !important;
            max-height: 100vh !important;
            left: 0 !important;
            top: 0 !important;
            object-fit: contain !important;
            background: #000 !important;
          }
          /* Auto-hide Shorts bottom title/channel caption until hovered */
          yt-reel-metapanel-view-model,
          .metadata-container.ytd-reel-player-overlay-renderer,
          ytd-reel-player-header-renderer {
            opacity: 0 !important;
            transition: opacity 180ms ease !important;
          }
          yt-reel-metapanel-view-model:hover,
          .metadata-container.ytd-reel-player-overlay-renderer:hover,
          ytd-reel-player-header-renderer:hover {
            opacity: 1 !important;
          }
        `;
      } else {
        css += `
          html, body {
            overflow-x: hidden !important;
            background: #0f0f0f !important;
          }
          /* Reserve clean 38px top strip for Mini-Surf floating HUD pill so it never overlaps YouTube header/search */
          body::before {
            content: "" !important;
            position: fixed !important;
            top: 0 !important;
            left: 0 !important;
            right: 0 !important;
            height: 38px !important;
            background: #0f0f0f !important;
            z-index: 2021 !important;
            pointer-events: none !important;
          }
          #masthead-container.ytd-app,
          ytd-masthead#masthead {
            top: 38px !important;
          }
          ytd-page-manager#page-manager {
            margin-top: calc(var(--ytd-masthead-height, 56px) + 38px) !important;
          }
          ytd-mini-guide-renderer.ytd-app,
          #guide-content.ytd-app {
            top: calc(var(--ytd-masthead-height, 56px) + 38px) !important;
          }
          @media (max-width: 680px) {
            ytd-mini-guide-renderer {
              display: none !important;
              width: 0 !important;
            }
            ytd-page-manager {
              margin-left: 0 !important;
              max-width: 100vw !important;
              overflow-x: hidden !important;
            }
          }
        `;
      }
    } else if (host.includes("tiktok.com")) {
      const isTikTokGrid = location.pathname.startsWith("/explore");
      css += `
        html, body {
          overflow-x: hidden !important;
          max-width: 100vw !important;
          background: #000 !important;
        }
        /* Hide TikTok left navigation rail & chrome at ALL window sizes (mini & fullscreen) */
        [data-ms-tiktok-sidenav="1"],
        [data-e2e="nav-side-bar"],
        [data-e2e="sidebar"],
        header[id*="header" i],
        [id="app-header"],
        div[class*="DivSideNav" i],
        div[class*="SideNavContainer" i],
        div[class*="SideNavWrapper" i],
        div[class*="FixedLeft" i],
        div[class*="DivTopNav" i],
        div[class*="DivFixedBottom" i],
        div[class*="DivDownloadApp" i] {
          display: none !important;
          width: 0 !important;
          min-width: 0 !important;
          max-width: 0 !important;
          flex: 0 0 0 !important;
          padding: 0 !important;
          margin: 0 !important;
          overflow: hidden !important;
        }
        [data-e2e="feed-navigation-prev"],
        [data-e2e="feed-navigation-next"] {
          position: fixed !important;
          left: -9999px !important;
          opacity: 0 !important;
          pointer-events: none !important;
        }
        [data-ms-tiktok-main="1"],
        main,
        #main-content-homepage_hot,
        [id^="main-content"],
        div[class*="DivBodyContainer" i],
        div[class*="DivMainContainer" i],
        div[class*="DivColumnListContainer" i],
        div[class*="DivFeedContainer" i] {
          margin-left: 0 !important;
          margin-right: 0 !important;
          padding-left: 0 !important;
          padding-right: 0 !important;
          width: 100% !important;
          max-width: 100vw !important;
          min-width: 0 !important;
          left: 0 !important;
        }
        article,
        [data-e2e="recommend-list-item-container"] {
          max-width: 100vw !important;
          min-width: 0 !important;
          margin-left: auto !important;
          margin-right: auto !important;
          box-sizing: border-box !important;
        }
        ${
          !isTikTokGrid
            ? `
        [data-ms-tiktok-stage="1"] {
          min-width: 0 !important;
          min-height: 0 !important;
          width: 100vw !important;
          max-width: 100vw !important;
          height: 100vh !important;
          max-height: 100vh !important;
          margin: 0 !important;
          padding: 0 !important;
          border-radius: 0 !important;
        }
        [data-ms-tiktok-stage="1"] video {
          width: 100vw !important;
          height: 100vh !important;
          max-width: 100vw !important;
          max-height: 100vh !important;
          object-fit: contain !important;
          background: #000 !important;
        }
        `
            : `
        video {
          max-width: 100% !important;
          max-height: 100vh !important;
          object-fit: contain !important;
        }
        `
        }
        /* Auto-hide TikTok bottom author/caption & playback controls until hovered */
        [data-ms-tiktok-overlay="1"],
        [data-ms-tiktok-controls="1"],
        div[class*="DivVideoInfoContainer" i],
        div[class*="DivAuthorContainer" i],
        [data-e2e="video-desc"] {
          opacity: 0 !important;
          transition: opacity 180ms ease !important;
        }
        [data-ms-tiktok-overlay="1"]:hover,
        [data-ms-tiktok-controls="1"]:hover,
        div[class*="DivVideoInfoContainer" i]:hover,
        div[class*="DivAuthorContainer" i]:hover,
        [data-e2e="video-desc"]:hover {
          opacity: 1 !important;
        }
      `;
    } else if (host.includes("threads.com") || host.includes("threads.net")) {
      css += `
        :root, html, body {
          overflow-x: hidden !important;
          --barcelona-desktop-header-height: 40px !important;
          --barcelona-mobile-header-height: 40px !important;
          --barcelona-mobile-logged-out-header-height: 40px !important;
          --barcelona-small-screen-nav-height: 38px !important;
          --barcelona-small-screen-nav-height-short: 38px !important;
          --screen-main-header-height: 40px !important;
        }
        header {
          height: 40px !important;
          min-height: 40px !important;
          max-height: 40px !important;
          padding-top: 0 !important;
          padding-bottom: 0 !important;
          display: flex !important;
          align-items: center !important;
        }
        header > div {
          top: 0 !important;
          bottom: 0 !important;
          height: 40px !important;
          min-height: 0 !important;
          padding-top: 0 !important;
          padding-bottom: 0 !important;
          transform: none !important;
          display: flex !important;
          align-items: center !important;
        }
        header svg {
          max-height: 20px !important;
          max-width: 20px !important;
        }
        header a[href*="login" i],
        header [role="button"] {
          height: 26px !important;
          min-height: 26px !important;
          padding: 0 12px !important;
          font-size: 12px !important;
          display: inline-flex !important;
          align-items: center !important;
        }
        nav {
          height: 38px !important;
          min-height: 38px !important;
          max-height: 38px !important;
          padding-top: 0 !important;
          padding-bottom: 0 !important;
        }
        nav a, nav [role="button"] {
          height: 34px !important;
          min-height: 34px !important;
          padding-top: 0 !important;
          padding-bottom: 0 !important;
        }
        nav svg {
          width: 19px !important;
          height: 19px !important;
        }
      `;
    }

    injectStyle("mini-surf-compact-css", css);
  }

  // --- Shared Next-Video helper (used by BOTH Ad-Skip and Auto-Scroll) ---
  function advanceShortVideo(nextSelectors, isAdSkip) {
    const now = Date.now();
    if (isAdSkip) {
      if (now - state.lastReelSkipAt < 1200) return false;
      state.lastReelSkipAt = now;
    } else {
      if (now - state.lastAutoAdvanceAt < 1600) return false;
      state.lastAutoAdvanceAt = now;
    }

    for (const sel of nextSelectors) {
      const btn = document.querySelector(sel);
      if (btn && btn.offsetParent !== null) {
        btn.click();
        if (isAdSkip) reportBlocked(1);
        return true;
      }
    }

    // On TikTok narrow viewports, scroll-into-view the next feed article directly if buttons are hidden
    if (location.hostname.includes("tiktok.com")) {
      const items = Array.from(
        document.querySelectorAll('article, [data-e2e="recommend-list-item-container"]')
      );
      if (items.length > 1) {
        const activeVideo = findActiveViewportVideo();
        const curIdx = activeVideo
          ? items.findIndex((it) => it.contains(activeVideo))
          : items.findIndex((it) => {
              const r = it.getBoundingClientRect();
              return r.top >= -r.height * 0.4 && r.top <= window.innerHeight * 0.5;
            });
        if (curIdx >= 0 && curIdx + 1 < items.length) {
          items[curIdx + 1].scrollIntoView({ behavior: "smooth", block: "center" });
          if (isAdSkip) reportBlocked(1);
          return true;
        }
      }
    }

    // Fallback: ArrowDown works on FB Reels, YT Shorts & TikTok
    const target = document.activeElement || document.body || document;
    ["keydown", "keyup"].forEach((evType) => {
      target.dispatchEvent(
        new KeyboardEvent(evType, {
          key: "ArrowDown",
          code: "ArrowDown",
          keyCode: 40,
          which: 40,
          bubbles: true,
          cancelable: true,
        })
      );
    });

    if (isAdSkip) reportBlocked(1);
    return true;
  }

  function getPlatformNextSelectors() {
    const host = location.hostname;
    if (host.includes("facebook.com")) {
      return [
        '[aria-label="Next Card" i]',
        '[aria-label="Next video" i]',
        '[aria-label="Thẻ tiếp theo" i]',
        '[aria-label="Video tiếp theo" i]',
        '[aria-label*="Next" i][role="button"]',
      ];
    }
    if (host.includes("youtube.com")) {
      return [
        "#navigation-button-down button",
        'button[aria-label*="Next video" i]',
        'button[aria-label*="Video tiếp theo" i]',
      ];
    }
    if (host.includes("tiktok.com")) {
      return [
        'button[data-e2e="arrow-down"]',
        'div[data-e2e="arrow-down"]',
        'button[data-e2e="arrow-right"]',
        'button[aria-label*="Go to next video" i]',
        'button[aria-label*="Next" i]',
      ];
    }
    return [];
  }

  // --- Smart Auto-Scroll Engine (Reels / Shorts / TikTok + FB Feed) ---
  function isShortVideoMode() {
    const host = location.hostname;
    const p = location.pathname;
    if (host.includes("facebook.com") && p.startsWith("/reel")) return true;
    if (host.includes("youtube.com") && p.startsWith("/shorts")) return true;
    if (host.includes("tiktok.com")) return true;
    return false;
  }

  function findActiveViewportVideo() {
    const videos = Array.from(document.querySelectorAll("video"));
    let best = null;
    let bestArea = 0;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    for (const v of videos) {
      const r = v.getBoundingClientRect();
      if (r.width < 100 || r.height < 100) continue;
      const ix = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      const iy = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      const area = ix * iy;
      if (area > bestArea) {
        bestArea = area;
        best = v;
      }
    }
    return best;
  }

  let trackedVideo = null;
  let trackedMaxTime = 0;

  function tickShortAutoScroll() {
    if (!state.autoScroll || state.curtainActive || !isShortVideoMode()) return;

    const v = findActiveViewportVideo();
    if (!v) return;

    if (v !== trackedVideo) {
      trackedVideo = v;
      trackedMaxTime = 0;
    }

    const dur = v.duration;
    const cur = v.currentTime;
    if (!isFinite(dur) || dur < 2.0) return;

    // Respect user manual pause (unless video actually ended)
    if (v.paused && !v.ended) return;

    // Detect finish OR seamless loop wrap-around (FB Reels & TikTok set loop=true)
    const reachedEnd = v.ended || cur >= dur - 0.32;
    const loopedAround = trackedMaxTime >= Math.max(dur - 1.2, dur * 0.72) && cur < 0.85;

    if (cur > trackedMaxTime) {
      trackedMaxTime = cur;
    }

    if (reachedEnd || loopedAround) {
      trackedMaxTime = 0;
      advanceShortVideo(getPlatformNextSelectors(), false);
    }
  }

  // Keep Reels & TikTok layout rock-solid on every window resize!
  let resizeSnapTimer = null;
  window.addEventListener(
    "resize",
    () => {
      const isFbReels =
        location.hostname.includes("facebook.com") && location.pathname.startsWith("/reel");
      if (isFbReels) {
        optimizeFacebookReelsLayout();
      }
      if (!isFbReels && !location.hostname.includes("tiktok.com")) return;
      if (resizeSnapTimer) clearTimeout(resizeSnapTimer);
      resizeSnapTimer = setTimeout(() => {
        resizeSnapTimer = null;
        if (isFbReels) {
          optimizeFacebookReelsLayout();
          const list = document.querySelector('[style*="--x-height"]:not([style*="--x-paddingInlineStart"])');
          if (list && window.innerHeight > 0) {
            const idx = Math.round(list.scrollTop / window.innerHeight);
            list.scrollTop = idx * window.innerHeight;
          }
        } else {
          const v = findActiveViewportVideo();
          const card = v?.closest('article, [data-e2e="recommend-list-item-container"]');
          if (card) {
            card.scrollIntoView({ behavior: "instant", block: "center" });
          }
        }
      }, 90);
    },
    { passive: true }
  );

  // Gentle reading auto-scroll for Facebook Feed (pauses cleanly when user interacts)
  window.addEventListener(
    "wheel",
    () => {
      state.lastUserScrollAt = Date.now();
    },
    { passive: true }
  );
  window.addEventListener(
    "pointerdown",
    () => {
      state.lastUserScrollAt = Date.now();
    },
    { passive: true }
  );

  let lastFrameTs = 0;
  let feedRafId = 0;
  let shortTimerId = 0;

  function tickFeedAutoScroll(ts) {
    feedRafId = 0;
    if (!state.autoScroll || state.curtainActive || isShortVideoMode()) {
      lastFrameTs = 0;
      return;
    }
    feedRafId = requestAnimationFrame(tickFeedAutoScroll);
    if (Date.now() - state.lastUserScrollAt < 3200) {
      lastFrameTs = ts;
      return;
    }
    // Pause if user is typing in a comment/search input
    const ae = document.activeElement;
    if (
      ae &&
      (ae.tagName === "INPUT" ||
        ae.tagName === "TEXTAREA" ||
        ae.isContentEditable)
    ) {
      lastFrameTs = ts;
      return;
    }

    if (lastFrameTs > 0) {
      const dt = Math.min((ts - lastFrameTs) / 1000, 0.1);
      const pxPerSec = state.feedSpeed === 1 ? 34 : state.feedSpeed === 3 ? 96 : 60;
      window.scrollBy(0, pxPerSec * dt);
    }
    lastFrameTs = ts;
  }

  function syncAutoScrollLoops() {
    const active = state.autoScroll && !state.curtainActive;
    const shortMode = isShortVideoMode();

    if (active && shortMode) {
      if (!shortTimerId) {
        shortTimerId = setInterval(tickShortAutoScroll, 320);
      }
    } else if (shortTimerId) {
      clearInterval(shortTimerId);
      shortTimerId = 0;
    }

    if (active && !shortMode) {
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

  // --- AdBlock Helpers ---
  function getVisibleText(node) {
    if (!node) return "";
    let out = "";
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let cur;
    while ((cur = walker.nextNode())) {
      const parent = cur.parentElement;
      if (!parent) continue;
      const st = getComputedStyle(parent);
      if (
        st.display === "none" ||
        st.visibility === "hidden" ||
        st.opacity === "0" ||
        parseFloat(st.fontSize) === 0 ||
        (st.position === "absolute" && (parent.offsetWidth === 0 || parent.offsetHeight === 0))
      ) {
        continue;
      }
      out += cur.nodeValue;
    }
    return out.replace(/[\u200B-\u200D\uFEFF\s]+/g, " ").trim();
  }

  function hasReactSponsoredSignal(el) {
    const keys = Object.keys(el);
    const fiberKey = keys.find(
      (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactProps$")
    );
    if (!fiberKey) return false;

    const visited = new Set();
    const queue = [{ obj: el[fiberKey], depth: 0 }];
    let steps = 0;

    while (queue.length > 0 && steps < 180) {
      steps++;
      const { obj, depth } = queue.shift();
      if (!obj || typeof obj !== "object" || depth > 7 || visited.has(obj)) continue;
      visited.add(obj);

      try {
        if (
          obj.is_sponsored === true ||
          obj.category === "SPONSORED" ||
          obj.sponsored_data != null ||
          (typeof obj.ad_id === "string" && obj.ad_id.length > 0) ||
          obj.sponsoredData != null
        ) {
          return true;
        }
        if (obj.memoizedProps) queue.push({ obj: obj.memoizedProps, depth: depth + 1 });
        if (obj.return && depth < 3) queue.push({ obj: obj.return, depth: depth + 1 });
        if (obj.child && depth < 3) queue.push({ obj: obj.child, depth: depth + 1 });
        if (obj.story) queue.push({ obj: obj.story, depth: depth + 1 });
        if (obj.node) queue.push({ obj: obj.node, depth: depth + 1 });
        if (obj.feedUnit) queue.push({ obj: obj.feedUnit, depth: depth + 1 });
      } catch (_) {}
    }
    return false;
  }

  const SPONSORED_RE = /^(sponsored|được tài trợ|quảng cáo|paid partnership)$/i;

  function isFacebookAdContainer(el) {
    if (!el || el.getAttribute("data-ms-ad-hidden") === "1") return false;

    if (
      el.querySelector(
        'a[href*="/ads/about"], a[href*="ad_id="], a[aria-label="Sponsored"], a[aria-label="Được tài trợ"]'
      )
    ) {
      return true;
    }

    const candidates = el.querySelectorAll('a[role="link"] span, span > a[href="#"], span[dir="auto"]');
    const limit = Math.min(candidates.length, 35);
    for (let i = 0; i < limit; i++) {
      const c = candidates[i];
      if (c.innerText && c.innerText.length > 40) continue;
      if (SPONSORED_RE.test(getVisibleText(c))) return true;
    }

    return hasReactSponsoredSignal(el);
  }

  // --- Full-Bleed Facebook Reels Mini-Player Layout Optimizer ---
  function optimizeFacebookReelsLayout() {
    if (!state.compact) return;
    if (!location.hostname.includes("facebook.com") || !location.pathname.startsWith("/reel")) return;

    // Dynamically scale the floating right action column so it NEVER clips on short windows!
    const actScale = Math.min(0.84, Math.max(0.45, (window.innerHeight - 28) / 360));
    document.documentElement.style.setProperty("--ms-act-scale", actScale.toFixed(3));

    // 0. Hide top-left "X Reels" title overlay (walks up to the header bar containing "Reels")
    const closeEls = document.querySelectorAll(
      'a[aria-label*="Đóng" i], a[aria-label*="Close" i], [role="button"][aria-label*="Đóng" i], [role="button"][aria-label*="Close" i]'
    );
    for (const cb of closeEls) {
      let box = cb;
      for (let d = 0; d < 5 && box.parentElement; d++) {
        const parent = box.parentElement;
        if (parent.querySelector("video") || parent.getAttribute("role") === "main") break;
        const txt = (parent.textContent || "").trim();
        const pr = parent.getBoundingClientRect();
        if (pr.height <= 96 && (txt === "" || /^reels$/i.test(txt))) {
          box = parent;
        } else {
          break;
        }
      }
      if (box.getAttribute("data-ms-reels-header") !== "1") {
        box.setAttribute("data-ms-reels-header", "1");
      }
    }

    // 1. Move desktop Up/Down arrow column off-flow (supports Vietnamese & English aria-labels)
    const arrowBtns = document.querySelectorAll('[role="button"][aria-label], button[aria-label]');
    for (const btn of arrowBtns) {
      const label = btn.getAttribute("aria-label") || "";
      if (/^(previous|next)\s*(card|video|reel)?$|^thẻ\s*(trước|tiếp)|^(video|reel)\s*(trước|tiếp)/i.test(label)) {
        let col = btn;
        for (let d = 0; d < 4 && col.parentElement; d++) {
          const pr = col.parentElement.getBoundingClientRect();
          if (pr.width > 0 && pr.width <= 110 && !col.parentElement.querySelector("video")) {
            col = col.parentElement;
          } else {
            break;
          }
        }
        if (col.getAttribute("data-ms-reels-arrows") !== "1") {
          col.setAttribute("data-ms-reels-arrows", "1");
        }
      }
    }

    // 2. Hide the ENTIRE 72px right-side flex sibling column beside [data-video-id] so it never clips the video!
    const vidHolderForCol = findActiveViewportVideo()?.closest("[data-video-id]");
    if (vidHolderForCol) {
      let cur = vidHolderForCol;
      for (let d = 0; d < 5 && cur && cur.parentElement; d++) {
        const parent = cur.parentElement;
        if (parent.getAttribute("role") === "main") break;
        const st = getComputedStyle(parent);
        if (st.display.includes("flex") && parent.childElementCount >= 2 && parent.childElementCount <= 4) {
          for (const sib of Array.from(parent.children)) {
            if (sib === cur || sib.contains(vidHolderForCol) || sib.querySelector("video")) continue;
            // Only hide the side action column (contains Like/Comment/Share buttons or narrow <= 110px bar)
            const hasSocialBtn = !!sib.querySelector(
              '[aria-label^="Thích" i], [aria-label^="Bình luận" i], [aria-label^="Chia sẻ" i], [aria-label^="Like" i], [aria-label^="Comment" i]'
            );
            const sr = sib.getBoundingClientRect();
            if (hasSocialBtn || (sr.width > 0 && sr.width <= 110 && sr.height >= 120)) {
              sib.setAttribute("data-ms-reels-actions", "1");
            }
          }
        }
        cur = parent;
      }
    }

    // 3. Remove the 56px top offset & 16px 72px padding around the Reels stage, and expand video cleanly
    const mainEl = document.querySelector('[role="main"]');
    if (mainEl) {
      let cur = mainEl;
      for (let d = 0; d < 6 && cur && cur !== document.body; d++) {
        const st = getComputedStyle(cur);
        const topVal = parseFloat(st.top) || 0;
        const pt = parseFloat(st.paddingTop) || 0;
        const mt = parseFloat(st.marginTop) || 0;
        if (topVal > 10 || pt > 10 || mt > 10 || cur === mainEl) {
          cur.setAttribute("data-ms-reels-root", "1");
        }
        cur = cur.parentElement;
      }
    }

    const vid = findActiveViewportVideo();
    if (vid) {
      // Mark ALL direct slide wrappers from [data-video-id] up to [role="main"] so NO slide stays at calc(100vh - 56px)!
      const activeChain = new Set();
      let cur = vid.parentElement;
      for (let d = 0; d < 14 && cur && cur !== document.body; d++) {
        if (cur.getAttribute("role") === "main") break;
        const st = getComputedStyle(cur);
        const pl = parseFloat(st.paddingLeft) || 0;
        const pr = parseFloat(st.paddingRight) || 0;
        if (pl >= 24 || pr >= 24) {
          cur.setAttribute("data-ms-reels-pad", "1");
        }
        // Only mark single-slide containers (skip the multi-slide list container that holds >1 videos)
        if (cur.querySelectorAll("video").length <= 1) {
          activeChain.add(cur);
          cur.setAttribute("data-ms-reels-slide", "1");
        } else {
          cur.setAttribute("data-ms-reels-root", "1");
        }
        cur = cur.parentElement;
      }
      document.querySelectorAll('[data-ms-reels-slide="1"]').forEach((old) => {
        if (!activeChain.has(old)) old.removeAttribute("data-ms-reels-slide");
      });

      // 4. Mark the bottom author/caption overlay inside the active Reel so it hides cleanly until hovered
      const reelScope = vid.closest('[style*="--x-paddingInlineStart"]') || vid.closest("[data-video-id]");
      if (reelScope) {
        const anchor = reelScope.querySelector(
          'svg[aria-label="Ảnh đại diện" i], svg[aria-label="Profile picture" i], [role="button"][aria-label^="Theo dõi" i], [role="button"][aria-label^="Follow" i]'
        );
        if (anchor) {
          let cap = anchor.parentElement;
          let bestCap = null;
          for (let d = 0; d < 8 && cap && cap !== reelScope; d++) {
            // Stop before hitting the video or progress slider or mute button
            if (
              cap.querySelector("video") ||
              cap.querySelector('[role="slider"]') ||
              cap.querySelector('[role="button"][aria-label*="tiếng" i], [role="button"][aria-label*="mute" i]')
            ) {
              break;
            }
            const r = cap.getBoundingClientRect();
            if (r.height > 20 && r.height < window.innerHeight * 0.92) {
              bestCap = cap;
            }
            cap = cap.parentElement;
          }
          if (bestCap && bestCap.getAttribute("data-ms-reels-caption") !== "1") {
            bestCap.setAttribute("data-ms-reels-caption", "1");
          }
        }
      }

      // Reveal cleanly once video stage is laid out!
      if (document.documentElement.getAttribute("data-ms-reels-ready") !== "1") {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            document.documentElement.setAttribute("data-ms-reels-ready", "1");
            if (window.__MINI_SURF_HIDE_LOADER) window.__MINI_SURF_HIDE_LOADER();
          });
        });
      }
    }
  }

  let lastCheckedReelUrl = "";
  let lastReelCheckAt = 0;

  function sweepFacebook() {
    if (location.pathname.startsWith("/reel")) {
      optimizeFacebookReelsLayout();
      const now = Date.now();
      // Only scan Reels ad badge when reel URL changes or once every 1.8s (zero React lag)
      if (location.href === lastCheckedReelUrl && now - lastReelCheckAt < 1800) {
        return;
      }
      lastCheckedReelUrl = location.href;
      lastReelCheckAt = now;

      // 1. Fast link/aria check
      const adLinks = document.querySelectorAll(
        'a[href*="/ads/about"], a[aria-label="Sponsored"], a[aria-label="Được tài trợ"]'
      );
      for (const el of adLinks) {
        if (!el.offsetParent) continue;
        const rect = el.getBoundingClientRect();
        if (rect.top >= 0 && rect.top <= window.innerHeight) {
          advanceShortVideo(getPlatformNextSelectors(), true);
          return;
        }
      }

      // 2. Fast text-only check for visible "Được tài trợ" / "Sponsored" badge (no getComputedStyle!)
      const leafSpans = document.querySelectorAll("span, a");
      const limit = Math.min(leafSpans.length, 240);
      for (let i = 0; i < limit; i++) {
        const el = leafSpans[i];
        if (el.childElementCount > 2 || !el.offsetParent) continue;
        const txt = (el.textContent || "").replace(/[\u200B-\u200D\uFEFF\s]+/g, " ").trim();
        if (txt.length < 7 || txt.length > 24) continue;
        if (SPONSORED_RE.test(txt)) {
          const rect = el.getBoundingClientRect();
          if (rect.top >= 0 && rect.bottom <= window.innerHeight + 40) {
            advanceShortVideo(getPlatformNextSelectors(), true);
            return;
          }
        }
      }
      return;
    }

    const units = document.querySelectorAll(
      'div[role="feed"] > div, div[data-pagelet^="FeedUnit"]'
    );
    units.forEach((unit) => {
      if (unit.getAttribute("data-ms-ad-hidden") === "1") return;
      if (isFacebookAdContainer(unit)) {
        unit.style.setProperty("display", "none", "important");
        unit.setAttribute("data-ms-ad-hidden", "1");
        reportBlocked(1);
      }
    });
  }

  function sweepYouTube() {
    const adSlots = document.querySelectorAll(
      "ytd-ad-slot-renderer, ytd-promoted-sparkles-web-renderer, ytd-display-ad-renderer, ytd-in-feed-ad-layout-renderer, #masthead-ad, #player-ads"
    );
    adSlots.forEach((el) => {
      if (el.getAttribute("data-ms-ad-hidden") === "1") return;
      el.style.setProperty("display", "none", "important");
      el.setAttribute("data-ms-ad-hidden", "1");
      reportBlocked(1);
    });

    const skipBtn = document.querySelector(
      ".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern"
    );
    if (skipBtn && skipBtn.offsetParent !== null) {
      skipBtn.click();
      reportBlocked(1);
    }

    const adShowing = document.querySelector(".ad-showing");
    if (adShowing) {
      const video = adShowing.querySelector("video");
      if (video && isFinite(video.duration) && video.duration > 0) {
        video.muted = true;
        if (video.currentTime < video.duration - 0.2) {
          video.currentTime = video.duration;
          reportBlocked(1);
        }
      }
    }

    if (location.pathname.startsWith("/shorts")) {
      const activeShort = document.querySelector("ytd-reel-video-renderer[is-active]");
      if (
        activeShort &&
        (activeShort.querySelector("ytd-ad-slot-renderer, ad-badge-view-model") ||
          /\b(Sponsored|Quảng cáo)\b/i.test(
            activeShort.querySelector("reel-player-overlay-renderer")?.innerText || ""
          ))
      ) {
        advanceShortVideo(getPlatformNextSelectors(), true);
      }
    }
  }

  function optimizeTikTokLayout() {
    if (!state.compact || !location.hostname.includes("tiktok.com")) return;

    // 0. Tag TikTok's left navigation rail regardless of hashed CSS class names
    const navAnchors = document.querySelectorAll(
      '[data-e2e="nav-foryou"], [data-e2e="nav-explore"], [data-e2e="nav-following"], [data-e2e="tiktok-logo"], a[href="/foryou"], a[href="/explore"], a[href="/following"], a[href="/live"], nav, [role="navigation"], aside'
    );
    navAnchors.forEach((anchor) => {
      if (anchor.closest('[data-ms-tiktok-sidenav="1"]')) return;
      const ar = anchor.getBoundingClientRect();
      if (ar.width === 0 || ar.height === 0 || ar.left > 160) return;
      let el = anchor;
      let best = null;
      for (let d = 0; d < 8 && el && el !== document.body && el !== document.documentElement; d++) {
        if (el.querySelector("video")) break;
        const r = el.getBoundingClientRect();
        if (r.left <= 16 && r.width > 24 && r.width <= 260 && r.height >= window.innerHeight * 0.45) {
          best = el;
        }
        el = el.parentElement;
      }
      if (best) {
        best.setAttribute("data-ms-tiktok-sidenav", "1");
        const parent = best.parentElement;
        if (parent) {
          Array.from(parent.children).forEach((sib) => {
            if (sib !== best && sib.querySelector && sib.querySelector("video")) {
              sib.setAttribute("data-ms-tiktok-main", "1");
            }
          });
        }
      }
    });

    if (location.pathname.startsWith("/explore")) return;

    // 1. Tag single-video stage chain on /foryou so wide-short & narrow resizes stay 100% full-height & unclipped
    const vid = findActiveViewportVideo() || document.querySelector("video");
    if (vid) {
      let cur = vid.parentElement;
      const chain = new Set();
      for (let d = 0; d < 10 && cur && cur !== document.body; d++) {
        if (cur.querySelectorAll("video").length <= 1) {
          chain.add(cur);
          if (cur.getAttribute("data-ms-tiktok-stage") !== "1") {
            cur.setAttribute("data-ms-tiktok-stage", "1");
          }
          if (cur.tagName === "ARTICLE") break;
        } else {
          break;
        }
        cur = cur.parentElement;
      }
      document.querySelectorAll('[data-ms-tiktok-stage="1"]').forEach((old) => {
        if (!chain.has(old)) old.removeAttribute("data-ms-tiktok-stage");
      });
    }

    // 2. Tag bottom author/Follow/caption block for auto-hide until hover
    document.querySelectorAll('[data-e2e="cinema-video-info-follow"]').forEach((anchor) => {
      let el = anchor.parentElement;
      let best = null;
      for (let d = 0; d < 6 && el && el !== document.body; d++) {
        if (el.querySelector("video") || el.querySelector('[data-e2e="anchoring-playback-control-play"]')) {
          break;
        }
        const r = el.getBoundingClientRect();
        if (r.height > 20 && r.height < window.innerHeight * 0.75) {
          best = el;
        }
        el = el.parentElement;
      }
      if (best && best.getAttribute("data-ms-tiktok-overlay") !== "1") {
        best.setAttribute("data-ms-tiktok-overlay", "1");
      }
    });

    // 3. Tag bottom playback control bar (play/speed/cc/vol) for auto-hide until hover
    document.querySelectorAll('[data-e2e="anchoring-playback-control-play"]').forEach((btn) => {
      let el = btn.parentElement;
      let best = null;
      for (let d = 0; d < 4 && el && el !== document.body; d++) {
        if (el.querySelector("video") || el.querySelector('[data-e2e="cinema-video-info-follow"]')) {
          break;
        }
        const r = el.getBoundingClientRect();
        if (r.height > 20 && r.height <= 90) {
          best = el;
        }
        el = el.parentElement;
      }
      if (best && best.getAttribute("data-ms-tiktok-controls") !== "1") {
        best.setAttribute("data-ms-tiktok-controls", "1");
      }
    });
  }

  function sweepTikTok() {
    const activeVideo = document.querySelector('[data-e2e="recommend-list-item-container"]');
    if (!activeVideo) return;
    if (/\b(Sponsored|Được tài trợ)\b/i.test(activeVideo.innerText || "")) {
      advanceShortVideo(getPlatformNextSelectors(), true);
    }
  }

  function sweepThreads() {
    const cards = document.querySelectorAll('div[data-pressable-container="true"], article');
    cards.forEach((card) => {
      if (card.getAttribute("data-ms-ad-hidden") === "1") return;
      const spans = card.querySelectorAll("span");
      const limit = Math.min(spans.length, 25);
      for (let i = 0; i < limit; i++) {
        const txt = (spans[i].textContent || "").trim();
        if (SPONSORED_RE.test(txt)) {
          card.style.setProperty("display", "none", "important");
          card.setAttribute("data-ms-ad-hidden", "1");
          reportBlocked(1);
          break;
        }
      }
    });
  }

  function sweep() {
    if (document.hidden || state.curtainActive || state.dimmed) return;
    notifyUrlIfChanged();
    applyCompactCss();
    const host = location.hostname;
    if (host.includes("facebook.com")) {
      if (state.adblock) sweepFacebook();
      else optimizeFacebookReelsLayout();
      return;
    }
    if (host.includes("tiktok.com")) {
      optimizeTikTokLayout();
    }
    if (!state.adblock) return;

    if (host.includes("threads.com") || host.includes("threads.net")) sweepThreads();
    else if (host.includes("youtube.com")) sweepYouTube();
    else if (host.includes("tiktok.com")) sweepTikTok();
  }

  let timer = null;
  let reelsRafId = 0;
  let lastReelsOptAt = 0;

  function scheduleSweep(mutations) {
    if (document.hidden || state.curtainActive || state.dimmed) return;

    // Ignore mutations with no newly added elements or mutations inside our own HUD
    if (Array.isArray(mutations)) {
      let hasRelevantAdd = false;
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        if (!m.addedNodes || m.addedNodes.length === 0) continue;
        const t = m.target;
        if (t && (t.id === "mini-surf-hud-host" || (t.closest && t.closest("#mini-surf-hud-host")))) {
          continue;
        }
        hasRelevantAdd = true;
        break;
      }
      if (!hasRelevantAdd) return;
    }

    // Throttle Reels layout optimization so it NEVER thrashes layout synchronously on every DOM mutation
    if (location.hostname.includes("facebook.com") && location.pathname.startsWith("/reel")) {
      const ready = document.documentElement.getAttribute("data-ms-reels-ready") === "1";
      const now = Date.now();
      if (!ready) {
        if (!reelsRafId) {
          reelsRafId = requestAnimationFrame(() => {
            reelsRafId = 0;
            lastReelsOptAt = Date.now();
            optimizeFacebookReelsLayout();
          });
        }
      } else if (now - lastReelsOptAt >= 420 && !reelsRafId) {
        reelsRafId = requestAnimationFrame(() => {
          reelsRafId = 0;
          lastReelsOptAt = Date.now();
          optimizeFacebookReelsLayout();
        });
      }
    }

    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      sweep();
    }, 450);
  }

  // Apply saved volume once when a new <video>/<audio> starts playing, and sync two-way when user drags page slider!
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

  document.addEventListener(
    "volumechange",
    (e) => {
      if (Date.now() < suppressVolSyncUntil) return;
      const m = e.target;
      if (m && (m.tagName === "VIDEO" || m.tagName === "AUDIO")) {
        const pct = Math.round(m.volume * 100);
        if (Math.abs(m.volume - state.volume) > 0.02) {
          state.volume = m.volume;
          postIpc({ cmd: "set_volume", value: pct });
        }
        if (!m.muted && state.appMuted) {
          state.appMuted = false;
          postIpc({ cmd: "set_mute", muted: false });
        }
      }
    },
    true
  );

  // If user clicks an in-page "Bật tiếng / Unmute" button, also unmute WebView2 so sound works immediately!
  window.addEventListener(
    "click",
    (e) => {
      const target = e.target && e.target.closest
        ? e.target.closest('[aria-label], button')
        : null;
      if (!target) return;
      const label = (target.getAttribute("aria-label") || target.textContent || "").trim();
      if (/^(bật tiếng|unmute|mở tiếng)/i.test(label)) {
        postIpc({ cmd: "set_mute", muted: false });
      }
    },
    true
  );

  // Apply CSS synchronously the exact microsecond <html> is created (BEFORE <body> paints!)
  function earlyInit() {
    if (document.documentElement) {
      applyCompactCss();
      applyLowColorCss();
      setTimeout(() => {
        if (document.documentElement) {
          document.documentElement.setAttribute("data-ms-reels-ready", "1");
        }
        if (window.__MINI_SURF_HIDE_LOADER) window.__MINI_SURF_HIDE_LOADER();
      }, 2200);
    } else {
      const earlyObs = new MutationObserver(() => {
        if (document.documentElement) {
          earlyObs.disconnect();
          earlyInit();
        }
      });
      earlyObs.observe(document, { childList: true });
    }
  }
  earlyInit();

  function boot() {
    applyCompactCss();
    applyLowColorCss();
    optimizeFacebookReelsLayout();
    sweep();

    // For non-Reels pages, hide the app loader cleanly once DOM + compact CSS are ready
    if (!(location.hostname.includes("facebook.com") && location.pathname.startsWith("/reel"))) {
      setTimeout(() => {
        if (window.__MINI_SURF_HIDE_LOADER) window.__MINI_SURF_HIDE_LOADER();
      }, 220);
    }

    const target = document.body || document.documentElement;
    if (target) {
      const obs = new MutationObserver(scheduleSweep);
      obs.observe(target, { childList: true, subtree: true });
    }
    setInterval(sweep, 3200);
    syncAutoScrollLoops();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
