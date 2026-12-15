/* Full-screen transparent overlay: activity pill, click halos, model annotations. */
(() => {
  const layer = document.getElementById("layer");
  const pill = document.getElementById("pill");
  const pillDot = document.getElementById("pillDot");
  const pillText = document.getElementById("pillText");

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
    const color = typeof action.color === "string" && action.color.trim() ? action.color.trim() : "#7dd3fc";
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
        const label = Object.prototype.hasOwnProperty.call(STATE_LABEL, ev.state) ? STATE_LABEL[ev.state] : ev.state || "";
        if (!label) {
          pill.hidden = true;
          break;
        }
        pill.hidden = false;
        pill.className = "pill " + ev.state;
        pillDot.className = "pill-dot";
        pillText.textContent = ev.detail && (ev.state === "waiting_for_user" || ev.state === "error") ? ev.detail : label;
        break;
      }
      case "annotate":
        addAnnotation(ev.action);
        break;
      case "halo":
        addHalo(ev.x, ev.y, ev.ok);
        break;
      case "clear":
        clearLayer();
        break;
      default:
        break;
    }
  });
})();
