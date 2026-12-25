/* Full-screen transparent overlay: activity pill, click halos, model annotations. */
(() => {
  const layer = document.getElementById("layer");
  const agentCursor = document.getElementById("agentCursor");
  const pill = document.getElementById("pill");
  const pillDot = document.getElementById("pillDot");
  const pillText = document.getElementById("pillText");

  // The overlay cursor mirrors real pointer positions. Executor steps arrive
  // as they happen, so there is no easing loop or decorative wobble: the SVG
  // arrow tip stays anchored to the exact coordinate being clicked.
  let curX = 0;
  let curY = 0;
  let cursorShown = false;
  let activeTimer = 0;

  function clamp01(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.min(1, Math.max(0, n));
  }

  function normToPx(nx, ny) {
    return {
      x: clamp01(Number(nx) / 1000) * window.innerWidth,
      y: clamp01(Number(ny) / 1000) * window.innerHeight,
    };
  }

  function desktopToOverlay(px, py, screenWidth, screenHeight) {
    const w = Number(screenWidth);
    const h = Number(screenHeight);
    const iw = window.innerWidth;
    const ih = window.innerHeight;
    if (!(w > 0) || !(h > 0)) return { x: px, y: py };
    // Electron CSS pixels already match logical desktop pixels when the
    // fullscreen overlay covers the display (allow 1-2px WM rounding).
    if (Math.abs(w - iw) <= 2 && Math.abs(h - ih) <= 2) return { x: px, y: py };
    return { x: (px / w) * iw, y: (py / h) * ih };
  }

  function setCursorTarget(ev) {
    if (!agentCursor) return;
    const hasPixels =
      typeof ev.px === "number" &&
      typeof ev.py === "number" &&
      Number.isFinite(ev.px) &&
      Number.isFinite(ev.py);
    const p = hasPixels
      ? desktopToOverlay(ev.px, ev.py, ev.screenWidth, ev.screenHeight)
      : normToPx(typeof ev.x === "number" ? ev.x : 500, typeof ev.y === "number" ? ev.y : 500);
    curX = p.x;
    curY = p.y;
    if (!cursorShown) {
      cursorShown = true;
      agentCursor.hidden = false;
    }
    agentCursor.style.transform = `translate(${curX}px, ${curY}px)`;
    agentCursor.classList.add("active");
    clearTimeout(activeTimer);
    activeTimer = setTimeout(() => agentCursor.classList.remove("active"), 1200);
  }

  function hideAgentCursor() {
    cursorShown = false;
    if (agentCursor) {
      agentCursor.hidden = true;
      agentCursor.classList.remove("active");
    }
  }

  function spawnHaloAt(x, y, ok = true) {
    const el = document.createElement("div");
    el.className = "halo" + (ok === false ? " fail" : "");
    el.style.left = x + "px";
    el.style.top = y + "px";
    layer.appendChild(el);
    setTimeout(() => el.remove(), 1000);
  }

  function addHalo(nx, ny, ok) {
    if (typeof nx !== "number" || typeof ny !== "number") return;
    const p = normToPx(nx, ny);
    spawnHaloAt(p.x, p.y, ok !== false);
  }

  const STATE_LABEL = {
    idle: "",
    listening: "Listening...",
    working: "Working...",
    waiting_for_user: "Waiting for your approval",
    stopped: "Stopped",
    error: "Error",
  };

  function clearLayer() {
    layer.replaceChildren();
  }

  let numbersTimer = 0;
  function showNumbers(items) {
    if (!Array.isArray(items)) return;
    layer.querySelectorAll(".num-badge").forEach((el) => el.remove());
    clearTimeout(numbersTimer);
    for (const it of items) {
      const el = document.createElement("div");
      el.className = "num-badge";
      const p = normToPx(it.x, it.y);
      el.style.left = p.x + "px";
      el.style.top = p.y + "px";
      el.textContent = String(it.n);
      layer.appendChild(el);
    }
    numbersTimer = setTimeout(() => layer.querySelectorAll(".num-badge").forEach((el) => el.remove()), 9000);
  }

  function addAnnotation(action) {
    if (!action || typeof action !== "object") return;
    const x = typeof action.x === "number" ? action.x : 500;
    const y = typeof action.y === "number" ? action.y : 400;
    // No color means the theme accent (the CSS fallback for --c).
    const color = typeof action.color === "string" ? action.color.trim() : "";
    const el = document.createElement("div");
    el.className = "annotation";
    const p = normToPx(x, y);
    el.style.left = p.x + "px";
    el.style.top = p.y + "px";
    if (color) el.style.setProperty("--c", color);
    const ring = document.createElement("div");
    ring.className = "ring";
    el.appendChild(ring);
    if (action.text) {
      const label = document.createElement("div");
      label.className = "label";
      label.textContent = String(action.text).slice(0, 240);
      el.appendChild(label);
    }
    layer.appendChild(el);
    setTimeout(() => el.remove(), 7000);
  }

  window.addEventListener("keydown", (e) => {
    if (e.repeat) return;
    window.opendiveOverlay.key?.(e.key);
  });

  window.opendiveOverlay.onOverlay((ev) => {
    if (!ev || !ev.type) return;
    switch (ev.type) {
      case "status": {
        // The compact dynamic island is the only status surface; keep the
        // full-screen overlay clean except for the agent cursor and marks.
        pill.hidden = true;
        break;
      }
      case "numbers":
        showNumbers(ev.items);
        break;
      case "annotate":
        addAnnotation(ev.action);
        break;
      case "halo":
        addHalo(ev.x, ev.y, ev.ok);
        break;
      case "agent-pointer": {
        const hasNorm = typeof ev.x === "number" && typeof ev.y === "number";
        const hasPixels =
          typeof ev.px === "number" &&
          typeof ev.py === "number" &&
          Number.isFinite(ev.px) &&
          Number.isFinite(ev.py);
        if (!hasNorm && !hasPixels) break;
        setCursorTarget(ev);
        if (ev.click) spawnHaloAt(curX, curY, true);
        break;
      }
      case "agent-pointer-hide":
        hideAgentCursor();
        break;
      case "clear":
        clearLayer();
        break;
      default:
        break;
    }
  });
})();
