/* Full-screen transparent overlay: activity pill, click halos, model annotations. */
(() => {
  const layer = document.getElementById("layer");
  const agentCursor = document.getElementById("agentCursor");
  const pill = document.getElementById("pill");
  const pillDot = document.getElementById("pillDot");
  const pillText = document.getElementById("pillText");

  // Smooth "beacon" agent cursor: an orbit ring with a center dot, an eased
  // flight path, fading trail dots, and a label that only appears while moving.
  let curX = 0;
  let curY = 0;
  let targetX = 0;
  let targetY = 0;
  let cursorShown = false;
  let rafId = 0;
  let activeTimer = 0;
  let lastTrail = 0;

  function setCursorTarget(xNorm, yNorm) {
    if (!agentCursor) return;
    targetX = (Math.min(1000, Math.max(0, xNorm)) / 1000) * window.innerWidth;
    targetY = (Math.min(1000, Math.max(0, yNorm)) / 1000) * window.innerHeight;
    if (!cursorShown) {
      cursorShown = true;
      curX = targetX;
      curY = targetY;
      agentCursor.hidden = false;
      agentCursor.style.transform = `translate(${curX}px, ${curY}px)`;
    }
    agentCursor.classList.add("active");
    clearTimeout(activeTimer);
    activeTimer = setTimeout(() => agentCursor.classList.remove("active"), 1200);
    if (!rafId) rafId = requestAnimationFrame(tickCursor);
  }

  function tickCursor(now) {
    if (!agentCursor || !cursorShown) {
      rafId = 0;
      return;
    }
    const dx = targetX - curX;
    const dy = targetY - curY;
    const dist = Math.hypot(dx, dy);
    if (dist > 0.4) {
      curX += dx * 0.24;
      curY += dy * 0.24;
      agentCursor.style.transform = `translate(${curX}px, ${curY}px)`;
      if (dist > 18 && now - lastTrail > 42) {
        lastTrail = now;
        const dot = document.createElement("div");
        dot.className = "cursor-trail";
        dot.style.left = curX + "px";
        dot.style.top = curY + "px";
        layer.appendChild(dot);
        setTimeout(() => dot.remove(), 620);
      }
      rafId = requestAnimationFrame(tickCursor);
      return;
    }
    curX = targetX;
    curY = targetY;
    agentCursor.style.transform = `translate(${curX}px, ${curY}px)`;
    rafId = 0;
  }

  function hideAgentCursor() {
    cursorShown = false;
    if (agentCursor) {
      agentCursor.hidden = true;
      agentCursor.classList.remove("active");
    }
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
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
      el.style.left = (Math.min(1000, Math.max(0, Number(it.x) || 0)) / 10) + "vw";
      el.style.top = (Math.min(1000, Math.max(0, Number(it.y) || 0)) / 10) + "vh";
      el.textContent = String(it.n);
      layer.appendChild(el);
    }
    numbersTimer = setTimeout(() => layer.querySelectorAll(".num-badge").forEach((el) => el.remove()), 9000);
  }

  function addHalo(x, y, ok) {
    if (typeof x !== "number" || typeof y !== "number") return;
    const el = document.createElement("div");
    el.className = "halo" + (ok === false ? " fail" : "");
    el.style.left = (Math.min(1000, Math.max(0, x)) / 10) + "vw";
    el.style.top = (Math.min(1000, Math.max(0, y)) / 10) + "vh";
    layer.appendChild(el);
    setTimeout(() => el.remove(), 1000);
  }

  function addAnnotation(action) {
    if (!action || typeof action !== "object") return;
    const x = typeof action.x === "number" ? action.x : 500;
    const y = typeof action.y === "number" ? action.y : 400;
    const color = typeof action.color === "string" && action.color.trim() ? action.color.trim() : "#c8ff4d";
    const el = document.createElement("div");
    el.className = "annotation";
    el.style.left = (Math.min(1000, Math.max(0, x)) / 10) + "vw";
    el.style.top = (Math.min(1000, Math.max(0, y)) / 10) + "vh";
    el.style.setProperty("--c", color);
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
        if (typeof ev.x !== "number" || typeof ev.y !== "number") break;
        setCursorTarget(ev.x, ev.y);
        if (ev.click) {
          const x = Math.min(1000, Math.max(0, ev.x));
          const y = Math.min(1000, Math.max(0, ev.y));
          const pulse = document.createElement("div");
          pulse.className = "halo";
          pulse.style.left = x / 10 + "vw";
          pulse.style.top = y / 10 + "vh";
          layer.appendChild(pulse);
          setTimeout(() => pulse.remove(), 950);
        }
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
