// Mini-Surf Lightweight In-Watch HUD (Top Floating Pill + Fast Zero-Blur Quick Sheet + Terminal Curtain)
// 100% DOM/SVG API (zero innerHTML -> Trusted Types safe) + zero backdrop-filter lag.
(function () {
  if (window !== window.top) return;
  if (location.hostname === "minisurf.localhost") return;
  if (window.__MINI_SURF_HUD_LOADED) return;
  window.__MINI_SURF_HUD_LOADED = true;

  const SVG_NS = "http://www.w3.org/2000/svg";

  const init = window.__MINI_SURF_INIT || {};
  const state = {
    url: location.href,
    adblock: init.adblock !== false,
    ad_count: 0,
    muted: !!init.muted,
    volume: typeof init.volume === "number" ? init.volume : 70,
    pinned: init.pinned !== false,
    opacity: init.opacity || 100,
    dim_opacity: typeof init.dim_opacity === "number" ? init.dim_opacity : 0,
    auto_dim: !!init.auto_dim,
    low_color: !!init.low_color,
    compact: init.compact !== false,
    auto_scroll: !!init.auto_scroll,
    stealth_peek: !!init.stealth_peek,
    feed_scroll_speed: init.feed_scroll_speed || 2,
    zoom: init.zoom || 0.85,
    curtain_active: false,
    dimmed: false,
    fullscreen: false,
    sheet_open: false,
  };

  function send(payload) {
    try {
      if (window.ipc && typeof window.ipc.postMessage === "function") {
        window.ipc.postMessage(JSON.stringify(payload));
      }
    } catch (_) {}
  }

  function formatCount(n) {
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "k";
    return String(n);
  }

  // Alt + Left-Click drag anywhere moves the frameless window effortlessly
  window.addEventListener(
    "mousedown",
    (e) => {
      if (e.button === 0 && e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        send({ cmd: "drag" });
      }
    },
    true
  );

  function el(tag, className, attrs) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === "text") node.textContent = v;
        else node.setAttribute(k, v);
      }
    }
    return node;
  }

  function svgStroke(paths, size = 15, strokeWidth = 1.85) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", String(strokeWidth));
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");

    for (const def of paths) {
      const shape = document.createElementNS(SVG_NS, def[0]);
      for (const [k, v] of Object.entries(def[1])) {
        shape.setAttribute(k, v);
      }
      svg.appendChild(shape);
    }
    return svg;
  }

  function svgFill(pathD, size = 16, viewBox = "0 0 24 24") {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("fill", "currentColor");
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", pathD);
    svg.appendChild(p);
    return svg;
  }

  const ICONS = {
    home: () =>
      svgStroke(
        [
          ["path", { d: "M3 10.5 12 3l9 7.5" }],
          ["path", { d: "M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5" }],
          ["path", { d: "M9 21v-6h6v6" }],
        ],
        14.5
      ),
    sliders: () =>
      svgStroke(
        [
          ["line", { x1: "4", y1: "6", x2: "20", y2: "6" }],
          ["circle", { cx: "9", cy: "6", r: "2" }],
          ["line", { x1: "4", y1: "12", x2: "20", y2: "12" }],
          ["circle", { cx: "15", cy: "12", r: "2" }],
          ["line", { x1: "4", y1: "18", x2: "20", y2: "18" }],
          ["circle", { cx: "11", cy: "18", r: "2" }],
        ],
        14.5
      ),
    grip: () =>
      svgStroke(
        [
          ["circle", { cx: "9", cy: "9", r: "1", fill: "currentColor" }],
          ["circle", { cx: "15", cy: "9", r: "1", fill: "currentColor" }],
          ["circle", { cx: "9", cy: "15", r: "1", fill: "currentColor" }],
          ["circle", { cx: "15", cy: "15", r: "1", fill: "currentColor" }],
        ],
        13.5,
        1.5
      ),
    reels: () =>
      svgStroke(
        [
          ["rect", { x: "3", y: "3", width: "18", height: "18", rx: "4.5" }],
          ["line", { x1: "3.5", y1: "8.5", x2: "20.5", y2: "8.5" }],
          ["line", { x1: "9", y1: "3.2", x2: "11", y2: "8.5" }],
          ["line", { x1: "14.5", y1: "3.2", x2: "16.5", y2: "8.5" }],
          ["polygon", { points: "10 11.5 16 14.8 10 18", fill: "currentColor", stroke: "none" }],
        ],
        17
      ),
    facebook: () =>
      svgFill(
        "M14 13.5h2.5l1-4H14v-2c0-1.03 0-2 2-2h1.5V2.14c-.326-.043-1.557-.14-2.857-.14C11.928 2 10 3.657 10 6.7v2.8H7v4h3V22h4v-8.5Z",
        17
      ),
    threads: () =>
      svgFill(
        "M12.186 24h-.007c-3.581-.024-6.334-1.205-8.184-3.509C2.35 18.44 1.5 15.586 1.472 12.01v-.017c.03-3.579.879-6.43 2.525-8.482C5.845 1.205 8.6.024 12.18 0h.014c2.746.02 5.043.725 6.826 2.098 1.677 1.29 2.858 3.13 3.509 5.467l-2.04.569c-1.104-3.96-3.898-5.984-8.304-6.015-2.91.022-5.11.936-6.54 2.717C4.307 6.504 3.616 8.914 3.59 12c.025 3.086.718 5.496 2.057 7.164 1.43 1.783 3.631 2.698 6.54 2.717 2.623-.02 4.358-.631 5.8-2.045 1.647-1.613 1.618-3.593 1.09-4.798-.31-.71-.873-1.3-1.634-1.75-.192 1.352-.622 2.446-1.284 3.272-.886 1.102-2.14 1.704-3.73 1.79-1.202.065-2.361-.218-3.259-.801-1.063-.689-1.685-1.74-1.752-2.964-.065-1.19.408-2.285 1.33-3.082.88-.76 2.119-1.207 3.583-1.291a13.853 13.853 0 0 1 3.028.196c-.12-.795-.36-1.425-.717-1.878-.47-.595-1.2-.9-2.168-.906h-.036c-.856 0-1.925.252-2.617 1.314l-1.76-1.194C8.404 6.135 10.014 5.5 11.79 5.5h.054c1.618.01 2.915.563 3.857 1.644.892 1.026 1.38 2.482 1.45 4.33.896.462 1.653 1.076 2.244 1.84.88 1.137 1.396 2.627 1.24 4.287-.194 2.066-1.186 3.742-2.948 4.983-1.65 1.163-3.68 1.779-5.501 1.416Zm-.57-8.084c.892-.048 1.56-.343 2.037-.898.488-.568.789-1.404.901-2.502a11.33 11.33 0 0 0-2.356-.176c-1.01.058-1.773.337-2.27.829-.396.392-.587.878-.554 1.408.05.788.786 1.418 2.242 1.339Z",
        16
      ),
    shorts: () =>
      svgFill(
        "M17.77 10.32c-.77-.32-1.2-.5-1.2-.5L18 9.06c1.84-.96 2.53-3.23 1.56-5.06s-3.24-2.53-5.07-1.56L6 6.94c-1.29.68-2.07 2.04-2 3.49.07 1.42.93 2.67 2.22 3.25.03.01 1.2.5 1.2.5L6 14.93c-1.83.97-2.53 3.24-1.56 5.07.97 1.83 3.24 2.53 5.07 1.56l8.5-4.5c1.29-.68 2.06-2.04 1.99-3.49-.07-1.42-.94-2.68-2.23-3.25ZM10 14.65v-5.3L15 12l-5 2.65Z",
        17
      ),
    youtube: () =>
      svgFill(
        "M23.5 6.2a3.01 3.01 0 0 0-2.12-2.14C19.5 3.55 12 3.55 12 3.55s-7.5 0-9.38.51A3.01 3.01 0 0 0 .5 6.2C0 8.08 0 12 0 12s0 3.92.5 5.8a3.01 3.01 0 0 0 2.12 2.14c1.88.51 9.38.51 9.38.51s7.5 0 9.38-.51a3.01 3.01 0 0 0 2.12-2.14C24 15.92 24 12 24 12s0-3.92-.5-5.8ZM9.6 15.58V8.42L15.84 12 9.6 15.58Z",
        17.5
      ),
    tiktok: () =>
      svgFill(
        "M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64 2.93 2.93 0 0 1 .88.13V9.4a6.84 6.84 0 0 0-1-.05A6.33 6.33 0 0 0 5 20.1a6.34 6.34 0 0 0 10.86-4.43v-7a8.16 8.16 0 0 0 4.77 1.52v-3.4a4.85 4.85 0 0 1-1-.1Z",
        16.5
      ),
    autoScroll: () =>
      svgStroke(
        [
          ["path", { d: "m7 6 5 5 5-5" }],
          ["path", { d: "m7 13 5 5 5-5" }],
        ],
        15
      ),
    expand: () =>
      svgStroke(
        [
          ["polyline", { points: "15 3 21 3 21 9" }],
          ["polyline", { points: "9 21 3 21 3 15" }],
          ["line", { x1: "21", y1: "3", x2: "14", y2: "10" }],
          ["line", { x1: "3", y1: "21", x2: "10", y2: "14" }],
        ],
        13.5
      ),
    shrink: () =>
      svgStroke(
        [
          ["polyline", { points: "4 14 10 14 10 20" }],
          ["polyline", { points: "20 10 14 10 14 4" }],
          ["line", { x1: "14", y1: "10", x2: "21", y2: "3" }],
          ["line", { x1: "3", y1: "21", x2: "10", y2: "14" }],
        ],
        13.5
      ),
    terminal: () =>
      svgStroke(
        [
          ["polyline", { points: "4 17 10 11 4 5" }],
          ["line", { x1: "12", y1: "19", x2: "20", y2: "19" }],
        ],
        14.5
      ),
    shield: () =>
      svgStroke(
        [
          ["path", { d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" }],
          ["path", { d: "m9 12 2 2 4-4" }],
        ],
        15
      ),
    volOn: () =>
      svgStroke(
        [
          ["polygon", { points: "11 5 6 9 2 9 2 15 6 15 11 19 11 5" }],
          ["path", { d: "M15.54 8.46a5 5 0 0 1 0 7.07" }],
        ],
        14.5
      ),
    volOff: () =>
      svgStroke(
        [
          ["polygon", { points: "11 5 6 9 2 9 2 15 6 15 11 19 11 5" }],
          ["line", { x1: "22", y1: "9", x2: "16", y2: "15" }],
          ["line", { x1: "16", y1: "9", x2: "22", y2: "15" }],
        ],
        14.5
      ),
    back: () => svgStroke([["polyline", { points: "15 18 9 12 15 6" }]], 15),
    reload: () =>
      svgStroke(
        [
          ["path", { d: "M21 12a9 9 0 1 1-2.64-6.36L21 8" }],
          ["polyline", { points: "21 3 21 8 16 8" }],
        ],
        14
      ),
    close: () =>
      svgStroke(
        [
          ["line", { x1: "18", y1: "6", x2: "6", y2: "18" }],
          ["line", { x1: "6", y1: "6", x2: "18", y2: "18" }],
        ],
        14.5
      ),
    eyeOff: () =>
      svgStroke([["path", { d: "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" }]], 14.5),
    dim: () =>
      svgStroke(
        [
          ["circle", { cx: "12", cy: "12", r: "4" }],
          ["path", { d: "M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" }],
        ],
        14.5
      ),
    pin: () =>
      svgStroke(
        [
          ["line", { x1: "12", y1: "17", x2: "12", y2: "22" }],
          ["path", { d: "M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" }],
        ],
        14.5
      ),
  };

  const HUD_CSS = `
    :host {
      all: initial;
      font-family: "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif;
    }
    * {
      box-sizing: border-box;
      user-select: none;
      -webkit-user-select: none;
    }

    .hud-root {
      position: fixed;
      top: 0;
      left: 0;
      pointer-events: none;
      overflow: visible;
    }

    .hud-stage {
      position: fixed;
      top: 0;
      left: 0;
      pointer-events: none;
      overflow: visible;
    }

    /* Auto-hide Top-Center Edge Pill: collapses to a tiny 3px handle so it NEVER overlaps web headers! */
    .pill-zone {
      position: absolute;
      top: 0;
      left: 50%;
      transform: translateX(-50%);
      display: flex;
      flex-direction: column;
      align-items: center;
      pointer-events: none;
      z-index: 2147483646;
    }
    .pill-zone.hidden {
      opacity: 0;
      pointer-events: none;
    }
    .pill-handle {
      width: 84px;
      height: 10px;
      display: flex;
      align-items: flex-start;
      justify-content: center;
      padding-top: 3px;
      pointer-events: auto;
      cursor: pointer;
    }
    .pill-handle::after {
      content: "";
      width: 34px;
      height: 3px;
      border-radius: 99px;
      background: rgba(255, 255, 255, 0.34);
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.7);
      transition: background 140ms ease, width 140ms ease, opacity 140ms ease;
    }
    .pill-zone.expanded .pill-handle::after {
      opacity: 0;
    }

    .pill {
      position: absolute;
      top: 4px;
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 3px 4px;
      border-radius: 999px;
      background: rgba(18, 20, 28, 0.96);
      border: 1px solid rgba(255, 255, 255, 0.18);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.65);
      opacity: 0;
      transform: translateY(-130%);
      pointer-events: none;
      transition: transform 150ms cubic-bezier(0.2, 0.9, 0.3, 1), opacity 130ms ease;
    }
    .pill-zone.expanded .pill,
    .pill.active {
      opacity: 1;
      transform: translateY(0);
      pointer-events: auto;
      border-color: rgba(255, 255, 255, 0.24);
    }

    .pill-drag {
      width: 22px;
      height: 26px;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: #71717a;
      cursor: grab;
      flex-shrink: 0;
    }
    .pill-drag:hover { color: #d4d4d8; }
    .pill-drag:active { cursor: grabbing; }

    .pill-btn {
      position: relative;
      height: 26px;
      padding: 0 8px;
      border: 0;
      border-radius: 999px;
      background: transparent;
      color: #d4d4d8;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      transition: background 120ms ease, color 120ms ease;
    }
    .pill-btn:hover {
      background: rgba(255, 255, 255, 0.12);
      color: #ffffff;
    }
    .pill-btn.home-btn {
      color: #e4e4e7;
    }
    .pill-btn.home-btn:hover {
      background: rgba(59, 130, 246, 0.26);
      color: #ffffff;
    }
    .pill-btn.icon-only {
      width: 26px;
      padding: 0;
    }
    .pill-btn.muted {
      color: #fbbf24;
      background: rgba(251, 191, 36, 0.14);
    }
    .pill-dot {
      position: absolute;
      top: 3px;
      right: 3px;
      width: 5px;
      height: 5px;
      border-radius: 99px;
      display: none;
    }
    .pill-dot.sky { display: block; background: #38bdf8; }
    .pill-dot.amber { display: block; background: #fbbf24; }

    .pill-sep {
      width: 1px;
      height: 14px;
      background: rgba(255, 255, 255, 0.10);
      margin: 0 2px;
    }

    /* Fast Zero-Blur Quick Control Sheet */
    .sheet {
      position: absolute;
      top: 42px;
      left: 50%;
      width: 304px;
      max-width: calc(100% - 16px);
      max-height: 440px;
      overflow-y: auto;
      overflow-x: hidden;
      overscroll-behavior: contain;
      padding: 10px;
      border-radius: 12px;
      background: #141720;
      border: 1px solid #2b3244;
      box-shadow: 0 18px 42px rgba(0, 0, 0, 0.72);
      color: #e4e4e7;
      display: none;
      flex-direction: column;
      gap: 9px;
      font-size: 12.5px;
      transform: translateX(-50%);
      pointer-events: auto;
      z-index: 2147483647;
    }
    .sheet.open {
      display: flex;
    }
    .sheet::-webkit-scrollbar { width: 5px; }
    .sheet::-webkit-scrollbar-track { background: transparent; margin: 8px 0; }
    .sheet::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.22); border-radius: 99px; }

    /* Sheet Top Exit & Full Settings Row */
    .sheet-head {
      display: flex;
      align-items: center;
      gap: 6px;
      cursor: grab;
    }
    .sheet-head:active { cursor: grabbing; }

    .head-btn {
      flex: 1;
      height: 32px;
      padding: 0 9px;
      border-radius: 8px;
      border: 1px solid #2b3244;
      background: #1c202c;
      color: #eef1f7;
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      cursor: pointer;
      white-space: nowrap;
      transition: background 120ms ease, border-color 120ms ease;
    }
    .head-btn:hover {
      background: #252b3b;
      border-color: #3a445c;
    }
    .head-btn.primary {
      background: #2563eb;
      border-color: #2563eb;
      color: #ffffff;
    }
    .head-btn.primary:hover {
      background: #1d4ed8;
      border-color: #1d4ed8;
    }

    .close-btn {
      width: 30px;
      height: 32px;
      border: 1px solid transparent;
      border-radius: 8px;
      background: transparent;
      color: #98a2b3;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
    }
    .close-btn:hover {
      background: #222736;
      color: #ffffff;
    }

    /* Platform Quick Dock */
    .dock-row {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 3px;
      border-radius: 9px;
      background: #0f1116;
      border: 1px solid #242a38;
    }
    .plat-btn {
      flex: 1;
      height: 32px;
      border: 0;
      border-radius: 7px;
      background: transparent;
      color: #98a2b3;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background 120ms, color 120ms;
    }
    .plat-btn:hover { background: #1e2330; color: #ffffff; }
    .plat-btn.active { background: #2563eb; color: #ffffff; }

    /* URL row */
    .url-row {
      display: flex;
      align-items: center;
      gap: 5px;
    }
    .nav-btn {
      width: 30px;
      height: 30px;
      border: 1px solid #262c3a;
      border-radius: 8px;
      background: #1a1e29;
      color: #a1a1aa;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
    }
    .nav-btn:hover { background: #242a39; color: #ffffff; }
    .nav-btn.muted {
      color: #fbbf24;
      background: rgba(245, 158, 11, 0.14);
      border-color: rgba(245, 158, 11, 0.35);
    }

    .url-input {
      flex: 1;
      min-width: 0;
      height: 30px;
      padding: 0 9px;
      border-radius: 8px;
      border: 1px solid #262c3a;
      background: #0f1116;
      color: #f4f4f5;
      font-family: "Cascadia Mono", Consolas, ui-monospace, monospace;
      font-size: 11.5px;
      outline: none;
      user-select: text;
      -webkit-user-select: text;
    }
    .url-input:focus { border-color: #3b82f6; }

    /* Precision sliders */
    .sliders-box {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 9px 10px;
      border-radius: 10px;
      background: #181c26;
      border: 1px solid #242a38;
    }
    .slider-row {
      display: grid;
      grid-template-columns: 64px 1fr 38px;
      align-items: center;
      gap: 8px;
      color: #98a2b3;
      font-size: 12px;
    }
    .slider-row input[type="range"] {
      -webkit-appearance: none;
      appearance: none;
      width: 100%;
      height: 5px;
      border-radius: 99px;
      background: #2b3244;
      outline: none;
      cursor: pointer;
    }
    .slider-row input[type="range"]::-webkit-slider-thumb {
      -webkit-appearance: none;
      appearance: none;
      width: 14px;
      height: 14px;
      border-radius: 99px;
      background: #ffffff;
      border: 2px solid #3b82f6;
      cursor: pointer;
    }
    .mono-val {
      font-family: "Cascadia Mono", Consolas, ui-monospace, monospace;
      font-size: 11.5px;
      text-align: right;
      color: #e4e4e7;
    }

    /* Conditional Feed Speed row */
    .speed-row {
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 0 2px;
      color: #98a2b3;
      font-size: 12px;
    }
    .speed-row.show { display: flex; }
    .seg {
      display: inline-flex;
      background: #0f1116;
      border: 1px solid #242a38;
      border-radius: 8px;
      padding: 2px;
      gap: 2px;
    }
    .seg-btn {
      border: 0;
      background: transparent;
      color: #98a2b3;
      padding: 4px 10px;
      border-radius: 6px;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
    }
    .seg-btn.active { background: #2563eb; color: #ffffff; }

    /* 2x3 Toggle Grid */
    .grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }
    .tile {
      height: 34px;
      padding: 0 9px;
      border-radius: 8px;
      border: 1px solid #242a38;
      background: #1a1e29;
      color: #98a2b3;
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .tile:hover { background: #222736; color: #f4f4f5; }
    .tile.on {
      background: rgba(59, 130, 246, 0.18);
      border-color: rgba(59, 130, 246, 0.45);
      color: #ffffff;
    }
    .tile .ad-badge {
      font-family: "Cascadia Mono", Consolas, ui-monospace, monospace;
      font-size: 11px;
      color: #4ade80;
      margin-left: auto;
    }
    .tile .dot {
      margin-left: auto;
      width: 6px;
      height: 6px;
      border-radius: 99px;
      background: #475569;
      flex-shrink: 0;
    }
    .tile.on .dot { background: #4ade80; }

    /* Footer */
    .footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding-top: 8px;
      border-top: 1px solid #242a38;
    }
    .fbtn {
      flex: 1;
      height: 30px;
      border: 1px solid #262c3a;
      background: #1a1e29;
      color: #d4d4d8;
      border-radius: 8px;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
    }
    .fbtn:hover { background: #252b3b; color: #ffffff; }
    .fbtn.danger:hover {
      background: rgba(239, 68, 68, 0.22);
      border-color: rgba(239, 68, 68, 0.42);
      color: #fca5a5;
    }

    /* Native App Loading Overlay */
    .loader {
      position: absolute;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      z-index: 2147483635;
      background: #0f1116;
      color: #98a2b3;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      opacity: 1;
      pointer-events: auto;
      transition: opacity 180ms ease;
    }
    .loader.done {
      opacity: 0;
      pointer-events: none;
    }
    .loader-ring-wrap {
      position: relative;
      width: 44px;
      height: 44px;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #e4e4e7;
    }
    .loader-ring {
      position: absolute;
      inset: 0;
      border-radius: 999px;
      border: 2px solid rgba(255, 255, 255, 0.10);
      border-top-color: #3b82f6;
      animation: ms-spin 720ms linear infinite;
    }
    .loader-label {
      font-size: 12.5px;
      font-weight: 500;
      color: #98a2b3;
    }
    .loader-cancel {
      margin-top: 4px;
      height: 28px;
      padding: 0 12px;
      border-radius: 7px;
      border: 1px solid #2b3244;
      background: #181c26;
      color: #cbd5e1;
      font-size: 12px;
      cursor: pointer;
    }
    .loader-cancel:hover { background: #222736; color: #ffffff; }
    @keyframes ms-spin { to { transform: rotate(360deg); } }

    /* Stealth Terminal Curtain */
    .curtain {
      position: absolute;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      z-index: 2147483640;
      background: #18181b;
      color: #d4d4d8;
      display: none;
      flex-direction: column;
      pointer-events: auto;
      font-family: "Cascadia Mono", "Consolas", ui-monospace, monospace;
    }
    .curtain.active { display: flex; }
    .c-tabs {
      height: 34px;
      padding: 0 14px;
      display: flex;
      align-items: center;
      gap: 16px;
      border-bottom: 1px solid #27272a;
      font-family: "Segoe UI Variable", "Segoe UI", sans-serif;
      font-size: 11px;
      letter-spacing: 0.04em;
      color: #71717a;
      background: #141417;
    }
    .c-tab-active {
      color: #e4e4e7;
      border-bottom: 1.5px solid #3b82f6;
      height: 34px;
      display: inline-flex;
      align-items: center;
    }
    .c-body {
      flex: 1;
      padding: 14px 16px;
      font-size: 12px;
      line-height: 1.7;
      overflow: hidden;
      color: #a1a1aa;
    }
    .c-line { white-space: pre-wrap; word-break: break-all; }
    .c-dim { color: #52525b; }
    .c-ok { color: #4ade80; }
    .c-info { color: #60a5fa; }
    .c-cmd { color: #e4e4e7; }
    .c-cursor {
      display: inline-block;
      width: 7px;
      height: 14px;
      background: #a1a1aa;
      vertical-align: -2px;
      animation: ms-blink 1.1s steps(1) infinite;
    }
    @keyframes ms-blink { 50% { opacity: 0; } }
  `;

  function mountHud() {
    if (document.getElementById("mini-surf-hud-host")) return;
    const parent = document.documentElement;
    if (!parent) return;

    const host = el("div", null, { id: "mini-surf-hud-host" });
    host.style.cssText =
      "position:fixed!important;top:0!important;left:0!important;width:0!important;height:0!important;overflow:visible!important;pointer-events:none!important;z-index:2147483647!important;display:block!important;";
    const shadow = host.attachShadow({ mode: "open" });

    let styled = false;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(HUD_CSS);
      shadow.adoptedStyleSheets = [sheet];
      styled = true;
    } catch (_) {}

    if (!styled) {
      const styleEl = document.createElement("style");
      const pageNonce =
        document.querySelector("style[nonce], script[nonce]")?.nonce ||
        document.querySelector("[nonce]")?.getAttribute("nonce");
      if (pageNonce) styleEl.setAttribute("nonce", pageNonce);
      styleEl.textContent = HUD_CSS;
      shadow.appendChild(styleEl);
    }

    const root = el("div", "hud-root");
    const stage = el("div", "hud-stage");

    // 0. Loading overlay (includes "Về trang chủ" button so user is never trapped on slow load!)
    const loader = el("div", "loader");
    const loaderRingWrap = el("div", "loader-ring-wrap");
    const loaderRing = el("div", "loader-ring");
    const loaderIconSlot = el("div");
    loaderIconSlot.style.cssText = "display:flex;align-items:center;justify-content:center;";
    loaderRingWrap.append(loaderRing, loaderIconSlot);
    const loaderLabel = el("div", "loader-label", { text: "Đang tải..." });
    const loaderBackBtn = el("button", "loader-cancel", {
      type: "button",
      text: "Về trang chủ",
    });
    loaderBackBtn.addEventListener("click", () => send({ cmd: "go_home", settings: false }));
    loader.append(loaderRingWrap, loaderLabel, loaderBackBtn);

    function setLoaderForUrl(url) {
      const u = (url || location.href || "").toLowerCase();
      while (loaderIconSlot.firstChild) loaderIconSlot.removeChild(loaderIconSlot.firstChild);
      if (u.includes("facebook.com/reel")) {
        loaderIconSlot.appendChild(ICONS.reels());
        loaderLabel.textContent = "Đang tải Reels...";
      } else if (u.includes("facebook.com")) {
        loaderIconSlot.appendChild(ICONS.facebook());
        loaderLabel.textContent = "Đang tải Facebook...";
      } else if (u.includes("threads.com") || u.includes("threads.net")) {
        loaderIconSlot.appendChild(ICONS.threads());
        loaderLabel.textContent = "Đang tải Threads...";
      } else if (u.includes("youtube.com/shorts")) {
        loaderIconSlot.appendChild(ICONS.shorts());
        loaderLabel.textContent = "Đang tải Shorts...";
      } else if (u.includes("youtube.com")) {
        loaderIconSlot.appendChild(ICONS.youtube());
        loaderLabel.textContent = "Đang tải YouTube...";
      } else if (u.includes("tiktok.com")) {
        loaderIconSlot.appendChild(ICONS.tiktok());
        loaderLabel.textContent = "Đang tải TikTok...";
      } else {
        loaderIconSlot.appendChild(ICONS.home());
        loaderLabel.textContent = "Đang tải...";
      }
    }
    setLoaderForUrl(location.href);

    let loaderHidden = false;
    function showLoader(targetUrl) {
      loaderHidden = false;
      setLoaderForUrl(targetUrl || location.href);
      loader.style.display = "flex";
      loader.classList.remove("done");
      pillZone.classList.add("hidden");
    }
    function hideLoader() {
      if (loaderHidden) return;
      loaderHidden = true;
      loader.classList.add("done");
      render();
      setTimeout(() => {
        if (loaderHidden) loader.style.display = "none";
      }, 200);
    }

    window.__MINI_SURF_SHOW_LOADER = showLoader;
    window.__MINI_SURF_HIDE_LOADER = hideLoader;
    setTimeout(hideLoader, 2800);

    // 1. Stealth Terminal Curtain
    const curtain = el("div", "curtain");
    const cTabs = el("div", "c-tabs");
    cTabs.append(
      el("span", null, { text: "PROBLEMS" }),
      el("span", null, { text: "OUTPUT" }),
      el("span", "c-tab-active", { text: "TERMINAL" }),
      el("span", null, { text: "PORTS" })
    );
    const cBody = el("div", "c-body");
    const fakeLogs = [
      ["c-cmd", "PS D:\\workspace\\app> npm run dev"],
      ["c-dim", ""],
      ["c-info", "  VITE v6.2.4  ready in 264 ms"],
      ["c-dim", "  ➜  Local:   http://localhost:5173/"],
      ["c-dim", "  ➜  Network: use --host to expose"],
      ["c-dim", ""],
      ["c-ok", "10:42:11 [vite] hmr update /src/components/TableView.tsx"],
      ["c-ok", "10:44:03 [vite] hmr update /src/hooks/useQueryCache.ts"],
      ["c-dim", "10:46:19 [tsc]  Found 0 errors. Watching for file changes..."],
      ["c-ok", "10:49:52 [vite] page reload src/routes/dashboard.tsx"],
      ["c-dim", "10:52:08 [api]  GET /v2/metrics 200 18ms"],
      ["c-dim", "10:54:41 [api]  GET /v2/health  200  4ms"],
      ["c-dim", ""],
      ["c-cmd", "watching for file changes... "],
    ];
    fakeLogs.forEach(([cls, txt], i) => {
      const line = el("div", "c-line " + cls);
      line.textContent = txt;
      if (i === fakeLogs.length - 1) line.appendChild(el("span", "c-cursor"));
      cBody.appendChild(line);
    });
    curtain.append(cTabs, cBody);
    curtain.addEventListener("click", () => {
      if (state.curtain_active) send({ cmd: "set_curtain", active: false });
    });

    // 2. Auto-hide Top-Center Edge Pill (reveals on hover over tiny top handle)
    const pillZone = el("div", "pill-zone");
    const pillHandle = el("div", "pill-handle", {
      title: "Rê chuột vào đây để mở thanh điều khiển Mini-Surf (Alt+C)",
    });
    const pill = el("div", "pill");

    let pillHideTimer = null;
    let pillHovered = false;
    function expandPill() {
      pillHovered = true;
      if (pillHideTimer) {
        clearTimeout(pillHideTimer);
        pillHideTimer = null;
      }
      pillZone.classList.add("expanded");
    }
    function scheduleHidePill() {
      pillHovered = false;
      if (state.sheet_open) return;
      if (pillHideTimer) clearTimeout(pillHideTimer);
      pillHideTimer = setTimeout(() => {
        if (!state.sheet_open && !pillHovered) {
          pillZone.classList.remove("expanded");
        }
      }, 240);
    }
    pillHandle.addEventListener("mouseenter", expandPill);
    pill.addEventListener("mouseenter", expandPill);
    pillHandle.addEventListener("mouseleave", scheduleHidePill);
    pill.addEventListener("mouseleave", scheduleHidePill);

    const pillDrag = el("div", "pill-drag", { title: "Kéo để di chuyển cửa sổ (hoặc Alt + kéo)" });
    pillDrag.appendChild(ICONS.grip());
    pillDrag.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      send({ cmd: "drag" });
    });

    const pillHome = el("button", "pill-btn icon-only home-btn", {
      type: "button",
      title: "Thoát đang xem & về trang chủ (Alt+H)",
      "aria-label": "Về trang chủ",
    });
    pillHome.append(ICONS.home());
    pillHome.addEventListener("click", () => {
      state.sheet_open = false;
      send({ cmd: "go_home", settings: false });
    });

    const pillSettings = el("button", "pill-btn icon-only", {
      type: "button",
      title: "Bảng điều khiển nhanh (Alt+C)",
      "aria-label": "Mở điều khiển nhanh",
    });
    pillSettings.appendChild(ICONS.sliders());
    const pillDot = el("span", "pill-dot");
    pillSettings.appendChild(pillDot);
    pillSettings.addEventListener("click", () => {
      state.sheet_open = !state.sheet_open;
      render();
    });

    const pillMute = el("button", "pill-btn icon-only", {
      type: "button",
      title: "Tắt / Bật tiếng (Alt+M)",
      "aria-label": "Tắt hoặc bật tiếng",
    });
    const pillVolOn = ICONS.volOn();
    const pillVolOff = ICONS.volOff();
    pillVolOff.style.display = "none";
    pillMute.append(pillVolOn, pillVolOff);
    pillMute.addEventListener("click", () => send({ cmd: "toggle_mute" }));

    const pillFullscreen = el("button", "pill-btn icon-only", {
      type: "button",
      title: "Toàn màn hình / Thu gọn (Alt+F)",
      "aria-label": "Mở rộng hoặc thu gọn toàn màn hình",
    });
    const pillExpandIcon = ICONS.expand();
    const pillShrinkIcon = ICONS.shrink();
    pillShrinkIcon.style.display = "none";
    pillFullscreen.append(pillExpandIcon, pillShrinkIcon);
    pillFullscreen.addEventListener("click", () => send({ cmd: "toggle_fullscreen" }));

    const pillCurtain = el("button", "pill-btn icon-only", {
      type: "button",
      title: "Màn che Terminal (Alt+W)",
      "aria-label": "Bật màn che Terminal",
    });
    pillCurtain.appendChild(ICONS.terminal());
    pillCurtain.addEventListener("click", () => {
      state.sheet_open = false;
      render();
      send({ cmd: "toggle_curtain" });
    });

    pill.append(
      pillDrag,
      pillHome,
      el("span", "pill-sep"),
      pillSettings,
      pillMute,
      pillFullscreen,
      pillCurtain
    );
    pillZone.append(pillHandle, pill);

    // 3. Fast Zero-Blur Quick Control Sheet
    const sheet = el("div", "sheet");

    // Top row: Exit watching -> Home + Full Settings + Close
    const sheetHead = el("div", "sheet-head", { title: "Kéo để di chuyển cửa sổ" });
    sheetHead.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || e.target.closest("button")) return;
      send({ cmd: "drag" });
    });

    const btnExitWatch = el("button", "head-btn primary", {
      type: "button",
      title: "Dừng xem & quay về trang Welcome (Alt+H)",
    });
    btnExitWatch.append(ICONS.home(), el("span", null, { text: "Thoát xem" }));
    btnExitWatch.addEventListener("click", () => {
      state.sheet_open = false;
      send({ cmd: "go_home", settings: false });
    });

    const btnFullSettings = el("button", "head-btn", {
      type: "button",
      title: "Mở trang Cài đặt đầy đủ",
    });
    btnFullSettings.append(ICONS.sliders(), el("span", null, { text: "Cài đặt" }));
    btnFullSettings.addEventListener("click", () => {
      state.sheet_open = false;
      send({ cmd: "go_home", settings: true });
    });

    const closeSheetBtn = el("button", "close-btn", {
      type: "button",
      title: "Đóng bảng (Esc / Alt+C)",
      "aria-label": "Đóng bảng điều khiển",
    });
    closeSheetBtn.appendChild(ICONS.close());
    closeSheetBtn.addEventListener("click", () => {
      state.sheet_open = false;
      render();
    });
    sheetHead.append(btnExitWatch, btnFullSettings, closeSheetBtn);

    // 6 Platform Dock
    const dockRow = el("div", "dock-row");
    const tabDefs = [
      { key: "reels", url: "https://www.facebook.com/reel", title: "Facebook Reels (Alt+1)", icon: ICONS.reels },
      { key: "fb", url: "https://www.facebook.com/", title: "Facebook Feed (Alt+2)", icon: ICONS.facebook },
      { key: "threads", url: "https://www.threads.com/", title: "Threads (Alt+3)", icon: ICONS.threads },
      { key: "shorts", url: "https://www.youtube.com/shorts", title: "YouTube Shorts (Alt+4)", icon: ICONS.shorts },
      { key: "youtube", url: "https://www.youtube.com/", title: "YouTube (Alt+5)", icon: ICONS.youtube },
      { key: "tiktok", url: "https://www.tiktok.com/foryou", title: "TikTok (Alt+6)", icon: ICONS.tiktok },
    ];
    const tabBtns = {};
    tabDefs.forEach((t) => {
      const b = el("button", "plat-btn", { type: "button", title: t.title, "aria-label": t.title });
      b.appendChild(t.icon());
      b.addEventListener("click", () => {
        state.sheet_open = false;
        showLoader(t.url);
        render();
        send({ cmd: "navigate", url: t.url });
      });
      tabBtns[t.key] = b;
      dockRow.appendChild(b);
    });

    // URL + Back + Reload + Mute
    const urlRow = el("div", "url-row");
    const btnBack = el("button", "nav-btn", { type: "button", title: "Quay lại", "aria-label": "Quay lại" });
    btnBack.appendChild(ICONS.back());
    btnBack.addEventListener("click", () => history.back());

    const btnReload = el("button", "nav-btn", { type: "button", title: "Tải lại", "aria-label": "Tải lại" });
    btnReload.appendChild(ICONS.reload());
    btnReload.addEventListener("click", () => location.reload());

    const urlInput = el("input", "url-input", { type: "text", placeholder: "Nhập URL rồi Enter..." });
    urlInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        let val = urlInput.value.trim();
        if (!val) return;
        if (!/^https?:\/\//i.test(val)) val = "https://" + val;
        state.sheet_open = false;
        showLoader(val);
        render();
        send({ cmd: "navigate", url: val });
      } else if (e.key === "Escape") {
        state.sheet_open = false;
        render();
      }
    });

    const btnMute = el("button", "nav-btn", {
      type: "button",
      title: "Tắt / Bật tiếng (Alt+M)",
      "aria-label": "Tắt hoặc bật tiếng",
    });
    const icoVolOn = ICONS.volOn();
    const icoVolOff = ICONS.volOff();
    icoVolOff.style.display = "none";
    btnMute.append(icoVolOn, icoVolOff);
    btnMute.addEventListener("click", () => send({ cmd: "toggle_mute" }));

    urlRow.append(btnBack, btnReload, urlInput, btnMute);

    // Essential sliders (smooth local update, Rust debounces disk write)
    const slidersBox = el("div", "sliders-box");

    const volRow = el("div", "slider-row");
    const volRange = el("input", null, { type: "range", min: "0", max: "100", step: "5", value: String(state.volume) });
    const volVal = el("span", "mono-val", { text: state.volume + "%" });
    volRange.addEventListener("input", () => {
      const v = parseInt(volRange.value, 10);
      state.volume = v;
      if (v > 0) state.muted = false;
      volVal.textContent = v + "%";
      if (window.__MINI_SURF_APPLY_VOLUME) window.__MINI_SURF_APPLY_VOLUME(v, true);
      send({ cmd: "set_volume", value: v });
    });
    volRow.append(el("span", null, { text: "Âm lượng" }), volRange, volVal);

    const opRow = el("div", "slider-row");
    const opRange = el("input", null, { type: "range", min: "25", max: "100", step: "5", value: String(state.opacity) });
    const opVal = el("span", "mono-val", { text: state.opacity + "%" });
    opRange.addEventListener("input", () => {
      const v = parseInt(opRange.value, 10);
      state.opacity = v;
      opVal.textContent = v + "%";
      send({ cmd: "opacity", value: v });
    });
    opRow.append(el("span", null, { text: "Độ rõ" }), opRange, opVal);

    const zoomRow = el("div", "slider-row");
    const zoomRange = el("input", null, {
      type: "range",
      min: "55",
      max: "130",
      step: "5",
      value: String(Math.round(state.zoom * 100)),
    });
    const zoomVal = el("span", "mono-val", { text: Math.round(state.zoom * 100) + "%" });
    zoomRange.addEventListener("input", () => {
      const pct = parseInt(zoomRange.value, 10);
      state.zoom = pct / 100;
      zoomVal.textContent = pct + "%";
      applyZoomCompensation();
      send({ cmd: "set_zoom", value: state.zoom });
    });
    zoomRow.append(el("span", null, { text: "Thu phóng" }), zoomRange, zoomVal);

    slidersBox.append(volRow, opRow, zoomRow);

    // Conditional Feed Speed row
    const speedRow = el("div", "speed-row");
    const seg = el("div", "seg");
    const speedBtns = {};
    [
      [1, "Chậm"],
      [2, "Vừa"],
      [3, "Nhanh"],
    ].forEach(([val, label]) => {
      const sb = el("button", "seg-btn", { type: "button", text: label });
      sb.addEventListener("click", () => {
        state.feed_scroll_speed = val;
        send({ cmd: "set_scroll_speed", value: val });
        render();
      });
      speedBtns[val] = sb;
      seg.appendChild(sb);
    });
    speedRow.append(el("span", null, { text: "Tốc độ Feed" }), seg);

    // 2x3 Toggle Grid
    const grid = el("div", "grid");
    function makeTile(iconFn, label, title, onClick, withCount) {
      const t = el("button", "tile", { type: "button", title });
      t.append(iconFn(), el("span", null, { text: label }));
      let badge = null;
      if (withCount) {
        badge = el("span", "ad-badge", { text: "0" });
        t.appendChild(badge);
      } else {
        t.appendChild(el("span", "dot"));
      }
      t.addEventListener("click", onClick);
      return { tile: t, badge };
    }
    const { tile: tileAuto } = makeTile(ICONS.autoScroll, "Tự cuộn", "Tự cuộn Reels / Shorts / Feed (Alt+S)", () =>
      send({ cmd: "toggle_auto_scroll" })
    );
    const { tile: tileStealth } = makeTile(ICONS.terminal, "Che khi rời", "Tự phủ Terminal khi rời chuột", () =>
      send({ cmd: "toggle_stealth_peek" })
    );
    const { tile: tileAd, badge: adBadge } = makeTile(
      ICONS.shield,
      "Chặn QC",
      "Chặn quảng cáo 3 lớp",
      () => send({ cmd: "toggle_adblock" }),
      true
    );
    const { tile: tileLowColor } = makeTile(ICONS.eyeOff, "Dịu màu", "Giảm chói màu video (Alt+G)", () =>
      send({ cmd: "toggle_low_color" })
    );
    const { tile: tileDim } = makeTile(ICONS.dim, "Tự mờ", "Tự mờ/tàng hình khi rời chuột", () =>
      send({ cmd: "toggle_auto_dim" })
    );
    const { tile: tilePin } = makeTile(ICONS.pin, "Ghim nổi", "Luôn nổi trên các cửa sổ khác", () =>
      send({ cmd: "toggle_pin" })
    );
    grid.append(tileAuto, tileStealth, tileAd, tileLowColor, tileDim, tilePin);

    // Footer Actions
    const footer = el("div", "footer");
    const fCurtain = el("button", "fbtn", { type: "button", text: "Che (Alt+W)" });
    fCurtain.addEventListener("click", () => {
      state.sheet_open = false;
      render();
      send({ cmd: "toggle_curtain" });
    });
    const fHide = el("button", "fbtn", { type: "button", text: "Ẩn (Alt+Q)" });
    fHide.addEventListener("click", () => {
      state.sheet_open = false;
      render();
      send({ cmd: "hide" });
    });
    const fQuit = el("button", "fbtn danger", { type: "button", text: "Thoát app" });
    fQuit.addEventListener("click", () => send({ cmd: "quit" }));
    footer.append(fCurtain, fHide, fQuit);

    sheet.append(sheetHead, dockRow, urlRow, slidersBox, speedRow, grid, footer);
    stage.append(loader, curtain, pillZone, sheet);
    root.appendChild(stage);
    shadow.appendChild(root);
    parent.appendChild(host);

    let lastZoomKey = "";
    function applyZoomCompensation() {
      const z = Math.max(0.5, Math.min(1.5, state.zoom || 1));
      const w = Math.ceil(window.innerWidth * z);
      const h = Math.ceil(window.innerHeight * z);
      const key = z.toFixed(3) + "|" + w + "|" + h;
      if (key === lastZoomKey) return;
      lastZoomKey = key;

      root.style.zoom = String(1 / z);
      stage.style.width = w + "px";
      stage.style.height = h + "px";
      sheet.style.maxHeight = Math.max(160, h - 54) + "px";
    }

    sheet.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });
    window.addEventListener("resize", applyZoomCompensation, { passive: true });

    // Close sheet on outside click or Escape
    window.addEventListener("mousedown", (e) => {
      if (!state.sheet_open) return;
      const path = e.composedPath ? e.composedPath() : [];
      if (!path.includes(sheet) && !path.includes(pillZone)) {
        state.sheet_open = false;
        render();
      }
    });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.sheet_open) {
        state.sheet_open = false;
        render();
      }
    });

    function render() {
      applyZoomCompensation();

      sheet.classList.toggle("open", state.sheet_open);
      if (state.sheet_open || pillHovered) {
        pillZone.classList.add("expanded");
      } else {
        pillZone.classList.remove("expanded");
      }
      pill.classList.toggle("active", state.sheet_open);
      pillZone.classList.toggle("hidden", !loaderHidden || state.curtain_active);
      curtain.classList.toggle("active", state.curtain_active);

      pillDot.className = "pill-dot" + (state.muted ? " amber" : state.auto_scroll ? " sky" : "");
      pillMute.classList.toggle("muted", state.muted);
      pillVolOn.style.display = state.muted ? "none" : "block";
      pillVolOff.style.display = state.muted ? "block" : "none";

      const u = state.url || location.href;
      tabBtns.reels.classList.toggle("active", u.includes("facebook.com/reel"));
      tabBtns.fb.classList.toggle("active", u.includes("facebook.com") && !u.includes("/reel"));
      tabBtns.threads.classList.toggle("active", u.includes("threads.com") || u.includes("threads.net"));
      tabBtns.shorts.classList.toggle("active", u.includes("youtube.com/shorts"));
      tabBtns.youtube.classList.toggle("active", u.includes("youtube.com") && !u.includes("/shorts"));
      tabBtns.tiktok.classList.toggle("active", u.includes("tiktok.com"));

      btnMute.classList.toggle("muted", state.muted);
      icoVolOn.style.display = state.muted ? "none" : "block";
      icoVolOff.style.display = state.muted ? "block" : "none";

      pillExpandIcon.style.display = state.fullscreen ? "none" : "block";
      pillShrinkIcon.style.display = state.fullscreen ? "block" : "none";

      if (shadow.activeElement !== volRange) {
        volRange.value = String(state.volume);
        volVal.textContent = state.volume + "%";
      }
      if (shadow.activeElement !== opRange) {
        opRange.value = String(state.opacity);
        opVal.textContent = state.opacity + "%";
      }
      if (shadow.activeElement !== zoomRange) {
        const zPct = Math.round(state.zoom * 100);
        zoomRange.value = String(zPct);
        zoomVal.textContent = zPct + "%";
      }

      speedRow.classList.toggle("show", state.auto_scroll);
      for (const k of [1, 2, 3]) {
        speedBtns[k].classList.toggle("active", state.feed_scroll_speed === k);
      }

      tileAuto.classList.toggle("on", state.auto_scroll);
      tileStealth.classList.toggle("on", state.stealth_peek);
      tileAd.classList.toggle("on", state.adblock);
      if (adBadge) adBadge.textContent = formatCount(state.ad_count);
      tileLowColor.classList.toggle("on", state.low_color);
      tileDim.classList.toggle("on", state.auto_dim);
      tilePin.classList.toggle("on", state.pinned);

      if (shadow.activeElement !== urlInput && u) {
        urlInput.value = u;
      }
    }

    window.__MINI_SURF_TOGGLE_SHEET = function () {
      state.sheet_open = !state.sheet_open;
      render();
    };

    window.__MINI_SURF_HUD_SYNC = function (next) {
      Object.assign(state, next);
      if (state.dimmed) {
        state.sheet_open = false;
      }
      render();
    };

    render();
    send({ cmd: "ready" });
  }

  if (document.documentElement) {
    mountHud();
  } else {
    const htmlObs = new MutationObserver(() => {
      if (document.documentElement) {
        htmlObs.disconnect();
        mountHud();
      }
    });
    htmlObs.observe(document, { childList: true });
    document.addEventListener("DOMContentLoaded", mountHud, { once: true });
  }
  setInterval(() => {
    if (document.documentElement && !document.getElementById("mini-surf-hud-host")) {
      mountHud();
    }
  }, 2500);
})();
