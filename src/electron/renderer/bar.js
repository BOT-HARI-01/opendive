/* Opendive dynamic-island control bar (no Node access; uses preload bridge). */
(() => {
  const $ = (id) => document.getElementById(id);
  const shell = $("shell");
  const island = $("island");
  const prompt = $("prompt");
  const startBtn = $("start");
  const stopBtn = $("stop");
  const micBtn = $("mic");
  const quitBtn = $("quit");
  const settingsBtn = $("settings");
  const statusEl = $("status");
  const metaEl = $("meta");
  const dot = $("dot");
  const orb = $("orb");
  const confirmBox = $("confirm");
  const confirmQ = $("confirmQ");
  const confirmPreview = $("confirmPreview");
  const confirmPreviewImg = $("confirmPreviewImg");
  const confirmPreviewHighlight = $("confirmPreviewHighlight");
  const confirmPreviewLabel = $("confirmPreviewLabel");
  const approveBtn = $("approve");
  const denyBtn = $("deny");
  const toast = $("toast");
  const historyPanel = $("historyPanel");
  const historyList = $("historyList");
  const historyEmpty = $("historyEmpty");

  const COLLAPSED_WIDTH = 214;
  const EXPANDED_WIDTH = 620;
  const SHELL_PAD = 10;

  let running = false;
  let info = null;
  let chromeAccessibility = null;
  let confirmId = null;
  let toastTimer = null;
  let layoutTimer = null;
  let hovered = false;
  let focusInside = false;
  let collapseTimer = 0;
  let resizeGuardUntil = 0;
  let rendererMicStream = null;
  let rendererAudioCtx = null;
  let rendererProcessor = null;
  let rendererWorkletNode = null;
  let rendererSource = null;
  let rendererGain = null;

  function postResampled(buffer) {
    const input = new Int16Array(buffer);
    if (rendererAudioCtx && Math.abs(rendererAudioCtx.sampleRate - 16000) < 1) {
      window.opendive.audioChunk(input.buffer);
      return;
    }
    const ratio = (rendererAudioCtx ? rendererAudioCtx.sampleRate : 16000) / 16000;
    const outLen = Math.max(1, Math.round(input.length / ratio));
    const out = new Int16Array(outLen);
    for (let i = 0; i < outLen; i += 1) {
      out[i] = input[Math.min(input.length - 1, Math.round(i * ratio))];
    }
    window.opendive.audioChunk(out.buffer);
  }

  async function startRendererMic() {
    if (rendererAudioCtx || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      let ctx;
      try {
        ctx = new AudioContext({ sampleRate: 16000 });
      } catch {
        ctx = new AudioContext();
      }
      const source = ctx.createMediaStreamSource(stream);
      const gain = ctx.createGain();
      gain.gain.value = 0;
      let processor = null;
      let workletNode = null;
      let usedWorklet = false;
      if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
        try {
          await ctx.audioWorklet.addModule("mic-worklet.js");
          workletNode = new AudioWorkletNode(ctx, "opendive-mic");
          workletNode.port.onmessage = (event) => {
            if (rendererAudioCtx) postResampled(event.data);
          };
          source.connect(workletNode);
          workletNode.connect(gain);
          usedWorklet = true;
        } catch {
          usedWorklet = false;
        }
      }
      if (!usedWorklet) {
        processor = ctx.createScriptProcessor(1024, 1, 1);
        const ratio = ctx.sampleRate / 16000;
        processor.onaudioprocess = (event) => {
          if (!rendererAudioCtx) return;
          const input = event.inputBuffer.getChannelData(0);
          const outLen = Math.max(1, Math.round(input.length / ratio));
          const pcm = new Int16Array(outLen);
          for (let i = 0; i < outLen; i += 1) {
            const idx = Math.min(input.length - 1, Math.round(i * ratio));
            const s = Math.max(-1, Math.min(1, input[idx]));
            pcm[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
          }
          window.opendive.audioChunk(pcm.buffer);
        };
        source.connect(processor);
        processor.connect(gain);
      }
      gain.connect(ctx.destination);
      await ctx.resume();
      rendererMicStream = stream;
      rendererAudioCtx = ctx;
      rendererProcessor = processor;
      rendererWorkletNode = workletNode;
      rendererSource = source;
      rendererGain = gain;
    } catch (err) {
      const name = err && typeof err === "object" && "name" in err ? String(err.name) : "";
      const message =
        name === "NotAllowedError" || name === "PermissionDeniedError" || name === "NotFoundError"
          ? "Microphone permission denied or no microphone found. Allow microphone access in system privacy settings and restart Opendive."
          : err instanceof Error
            ? err.message
            : String(err);
      console.error("[bar] mic", message);
      window.opendive.audioError?.(message);
    }
  }

  function stopRendererMic() {
    try {
      if (rendererWorkletNode) rendererWorkletNode.port.onmessage = null;
      rendererProcessor?.disconnect();
      rendererWorkletNode?.disconnect();
      rendererSource?.disconnect();
      rendererGain?.disconnect();
      rendererAudioCtx?.close();
      rendererMicStream?.getTracks().forEach((track) => track.stop());
    } catch {
      /* ignore */
    }
    rendererMicStream = null;
    rendererAudioCtx = null;
    rendererProcessor = null;
    rendererWorkletNode = null;
    rendererSource = null;
    rendererGain = null;
  }

  const STATE_TEXT = {
    idle: "Ready",
    listening: "Listening",
    working: "Working",
    waiting_for_user: "Waiting for you",
    stopped: "Stopped",
    error: "Error",
  };

  function scheduleLayout() {
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(() => {
      const expanded = island.classList.contains("expanded");
      const width = (expanded ? EXPANDED_WIDTH : COLLAPSED_WIDTH) + SHELL_PAD;
      const height = Math.ceil(island.getBoundingClientRect().height) + SHELL_PAD;
      resizeGuardUntil = Date.now() + 160;
      window.opendive.resize(width, Math.max(48, Math.min(480, height)));
    }, 20);
  }

  function applyGlassLevel(level) {
    const n = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
    const t = n / 100;
    document.documentElement.style.setProperty("--surface-alpha", (0.97 - 0.43 * t).toFixed(3));
    document.documentElement.style.setProperty("--surface-blur", Math.round(t * 26) + "px");
    document.documentElement.style.setProperty("--surface-border", `rgba(255,255,255,${(0.14 + 0.12 * t).toFixed(2)})`);
  }

  function scheduleCollapse() {
    clearTimeout(collapseTimer);
    collapseTimer = setTimeout(() => {
      if (Date.now() < resizeGuardUntil) {
        scheduleCollapse();
        return;
      }
      if (shell.matches(":hover") || focusInside || confirmId !== null || document.activeElement === prompt) return;
      hovered = false;
      applyExpanded();
    }, 220);
  }

  function expandedWanted() {
    return hovered || focusInside || confirmId !== null || document.activeElement === prompt;
  }

  function applyExpanded() {
    const want = expandedWanted();
    island.classList.toggle("expanded", want);
    if (want) void refreshHistory();
    requestAnimationFrame(scheduleLayout);
  }

  function formatTime(ts) {
    if (!ts) return "";
    try {
      return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch {
      return "";
    }
  }

  function renderHistory(entries) {
    if (!historyList || !historyEmpty) return;
    historyList.replaceChildren();
    if (!entries || entries.length === 0) {
      historyEmpty.hidden = false;
      return;
    }
    historyEmpty.hidden = true;
    for (const entry of entries.slice(-12)) {
      const row = document.createElement("div");
      row.className = "hist-item " + (entry.role || "action");
      const who = document.createElement("span");
      who.className = "hist-who";
      who.textContent = entry.role === "user" ? "You" : entry.role === "agent" ? "Opendive" : "Action";
      const text = document.createElement("span");
      text.className = "hist-text";
      text.textContent = String(entry.text || "").slice(0, 300);
      const time = document.createElement("span");
      time.className = "hist-time";
      time.textContent = formatTime(entry.ts);
      row.appendChild(who);
      row.appendChild(text);
      row.appendChild(time);
      historyList.appendChild(row);
    }
    historyList.lastElementChild?.scrollIntoView({ block: "nearest" });
  }

  async function refreshHistory() {
    try {
      const entries = await window.opendive.history();
      renderHistory(Array.isArray(entries) ? entries : []);
      scheduleLayout();
    } catch {
      /* older preload or IPC unavailable */
    }
  }

  function showToast(text, ms = 4200) {
    if (!text) return;
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
      scheduleLayout();
    }, ms);
    scheduleLayout();
  }

  function setState(state, detail) {
    dot.className = "dot " + state;
    orb.className = "orb " + state;
    let text = STATE_TEXT[state] || state;
    if (detail && (state === "waiting_for_user" || state === "error" || state === "stopped")) {
      text = detail;
    } else if (state === "idle" && detail) {
      text = detail;
    }
    statusEl.textContent = text;
    statusEl.title = text;
  }

  function resetMic() {
    micBtn.classList.remove("listening");
    micBtn.setAttribute("aria-pressed", "false");
  }

  function updateMicTitle() {
    if (info?.liveConfigured) {
      micBtn.title = `Live voice + screen: ${info.liveLabel || info.liveProvider} (${info.shortcuts?.voice || "Ctrl+Shift+M"} to pause or start)`;
    } else if (info?.voiceConfigured) {
      micBtn.title = `Voice: pause or start (${info.shortcuts?.voice || "Ctrl+Shift+M"})`;
    } else {
      micBtn.title = "Voice unavailable";
    }
    micBtn.setAttribute("aria-label", micBtn.title);
  }

  function clearConfirmPreview() {
    if (!confirmPreview) return;
    if (confirmPreviewImg) confirmPreviewImg.removeAttribute("src");
    if (confirmPreviewHighlight) {
      confirmPreviewHighlight.style.left = "";
      confirmPreviewHighlight.style.top = "";
      confirmPreviewHighlight.style.width = "";
      confirmPreviewHighlight.style.height = "";
    }
    if (confirmPreviewLabel) {
      confirmPreviewLabel.textContent = "";
      confirmPreviewLabel.hidden = true;
    }
    confirmPreview.hidden = true;
  }

  function applyConfirmPreview(preview) {
    if (!confirmPreview || !confirmPreviewImg || !confirmPreviewHighlight) return;
    const dataUrl = preview && typeof preview.dataUrl === "string" ? preview.dataUrl : "";
    if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) {
      clearConfirmPreview();
      return;
    }
    const width = Math.max(1, Number(preview.width) || 1);
    const height = Math.max(1, Number(preview.height) || 1);
    const hl = preview.highlight && typeof preview.highlight === "object" ? preview.highlight : {};
    const pctX = (value) => Math.max(0, Math.min(100, ((Number(value) || 0) / width) * 100));
    const pctY = (value) => Math.max(0, Math.min(100, ((Number(value) || 0) / height) * 100));
    confirmPreviewHighlight.style.left = pctX(hl.x).toFixed(2) + "%";
    confirmPreviewHighlight.style.top = pctY(hl.y).toFixed(2) + "%";
    confirmPreviewHighlight.style.width = pctX(hl.w).toFixed(2) + "%";
    confirmPreviewHighlight.style.height = pctY(hl.h).toFixed(2) + "%";
    confirmPreviewImg.src = dataUrl;
    const label = typeof preview.label === "string" ? preview.label.trim().slice(0, 48) : "";
    if (confirmPreviewLabel) {
      confirmPreviewLabel.textContent = label;
      confirmPreviewLabel.hidden = !label;
    }
    confirmPreview.hidden = false;
  }

  function setRunning(value) {
    running = value;
    prompt.disabled = value;
    startBtn.hidden = value;
    stopBtn.hidden = !value;
    stopBtn.disabled = false;
    if (!value) {
      confirmBox.hidden = true;
      confirmId = null;
      clearConfirmPreview();
      applyExpanded();
    }
    scheduleLayout();
  }

  function describe(a) {
    if (!a) return "";
    const bits = [a.type];
    if (typeof a.x === "number" && typeof a.y === "number") bits.push(`(${Math.round(a.x)},${Math.round(a.y)})`);
    if (a.text) bits.push(`"${String(a.text).slice(0, 36)}${String(a.text).length > 36 ? "..." : ""}"`);
    if (a.keys) bits.push(a.keys.join("+"));
    if (a.target) bits.push(String(a.target));
    if (a.type === "done" && a.summary) bits.pop();
    return bits.join(" ");
  }

  function startTask() {
    if (running) return;
    const task = prompt.value.trim();
    if (!task) {
      hovered = true;
      applyExpanded();
      prompt.focus();
      showToast('Type a task first - e.g. "open https://example.com" or "type hello".');
      return;
    }
    running = true;
    setRunning(true);
    setState("working", "Starting...");
    metaEl.textContent = "";
    confirmBox.hidden = true;
    clearConfirmPreview();
    prompt.blur();
    window.opendive.start({ task, virtual: false }).then((res) => {
      if (res && res.ok === false) {
        running = false;
        setRunning(false);
        setState("error", res.error || "Could not start");
      }
    });
  }

  window.addEventListener("mouseenter", () => {
    clearTimeout(collapseTimer);
    hovered = true;
    applyExpanded();
  });
  shell.addEventListener("mouseenter", () => {
    clearTimeout(collapseTimer);
    hovered = true;
    applyExpanded();
  });
  window.addEventListener("mouseleave", scheduleCollapse);
  shell.addEventListener("mouseleave", scheduleCollapse);
  window.addEventListener("mousemove", () => {
    if (!hovered) {
      hovered = true;
      applyExpanded();
    }
    clearTimeout(collapseTimer);
  });
  shell.addEventListener("focusin", () => {
    focusInside = true;
    applyExpanded();
  });
  shell.addEventListener("focusout", () => {
    setTimeout(() => {
      focusInside = shell.contains(document.activeElement) && document.activeElement !== document.body;
      if (focusInside) applyExpanded();
      else scheduleCollapse();
    }, 0);
  });

  startBtn.addEventListener("click", startTask);
  // The island is non-focusable so hovering it never steals keyboard focus
  // from the app the agent is driving. Clicking the prompt opts into focus.
  prompt.addEventListener("mousedown", () => {
    window.opendive.barInteractive?.(true);
    requestAnimationFrame(() => prompt.focus());
  });
  prompt.addEventListener("focus", () => window.opendive.barInteractive?.(true));
  prompt.addEventListener("blur", () => {
    requestAnimationFrame(() => {
      if (document.activeElement !== prompt && !shell.contains(document.activeElement)) {
        window.opendive.barInteractive?.(false);
      }
    });
  });
  prompt.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      startTask();
    }
  });
  // Forward observed keys so the double-Esc kill switch and the input arbiter
  // also see input while the island (not the global shortcut) has focus.
  window.addEventListener("keydown", (e) => {
    if (e.repeat) return;
    window.opendive.key?.(e.key);
  });
  stopBtn.addEventListener("click", () => {
    stopBtn.disabled = true;
    window.opendive.stop();
  });
  micBtn.addEventListener("click", () => {
    window.opendive.voiceToggle();
  });
  settingsBtn.addEventListener("click", () => {
    hovered = false;
    focusInside = false;
    clearTimeout(collapseTimer);
    applyExpanded();
    window.opendive.openSettings();
  });
  quitBtn.addEventListener("click", () => window.opendive.quit());
  approveBtn.addEventListener("click", () => {
    if (confirmId === null) return;
    window.opendive.confirmRespond(confirmId, true);
    confirmBox.hidden = true;
    confirmId = null;
    clearConfirmPreview();
    applyExpanded();
  });
  denyBtn.addEventListener("click", () => {
    if (confirmId === null) return;
    window.opendive.confirmRespond(confirmId, false);
    confirmBox.hidden = true;
    confirmId = null;
    clearConfirmPreview();
    applyExpanded();
  });

  window.addEventListener("beforeunload", () => stopRendererMic());
  window.opendive.onEvent((ev) => {
    if (!ev || !ev.type) return;
    switch (ev.type) {
      case "state":
        setState(ev.state, ev.detail);
        if (ev.state === "waiting_for_user" && ev.detail) metaEl.textContent = ev.detail;
        scheduleLayout();
        break;
      case "session":
        if (ev.running) {
          running = true;
          prompt.disabled = true;
          startBtn.hidden = true;
          stopBtn.hidden = false;
          stopBtn.disabled = false;
          scheduleLayout();
        } else {
          running = false;
          setRunning(false);
        }
        break;
      case "step": {
        const ttft = typeof ev.ttftMs === "number" ? `TTFT ${ev.ttftMs}ms` : "";
        metaEl.textContent = `Step ${ev.step} · ${describe(ev.action)}${ttft ? " · " + ttft : ""}`;
        scheduleLayout();
        break;
      }
      case "exec": {
        const state = ev.ok ? "done" : "failed" + (ev.error ? ": " + ev.error : "");
        const bits = [`Step ${ev.step}`, describe(ev.action), state];
        if (typeof ev.execMs === "number") bits.push(`${ev.execMs}ms`);
        if (typeof ev.ttftMs === "number") bits.push(`TTFT ${ev.ttftMs}ms`);
        metaEl.textContent = bits.join(" · ");
        if (island.classList.contains("expanded")) void refreshHistory();
        break;
      }
      case "local":
        metaEl.textContent = `Instant local command · ${describe(ev.action)}`;
        break;
      case "voice": {
        const state = ev.state;
        if (state === "listening") {
          micBtn.classList.add("listening");
          micBtn.setAttribute("aria-pressed", "true");
          dot.className = "dot listening";
          orb.className = "orb listening";
          statusEl.textContent = "Listening";
          statusEl.title = statusEl.textContent;
          metaEl.textContent = "Live voice + screen";
        } else if (state === "speech") {
          statusEl.textContent = "Hearing you";
          statusEl.title = statusEl.textContent;
        } else if (state === "interrupting") {
          micBtn.classList.add("listening");
          statusEl.textContent = "Interrupting task";
          statusEl.title = statusEl.textContent;
        } else if (state === "transcribing") {
          micBtn.classList.add("listening");
          dot.className = "dot working";
          orb.className = "orb working";
          statusEl.textContent = "Transcribing";
          statusEl.title = statusEl.textContent;
        } else if (state === "transcript") {
          resetMic();
          dot.className = "dot idle";
          orb.className = "orb idle";
          prompt.value = ev.text || "";
          statusEl.textContent = `Heard: "${ev.text}"`;
          statusEl.title = statusEl.textContent;
          const asrName =
            ev.model === "deepseek-asr"
              ? "DeepSeek ASR"
              : ev.model === "gigaam-v4"
                ? "GigaAM v4 local"
                : String(ev.model || "ASR").includes("-live")
                ? "Live audio"
                : String(ev.model || "ASR").startsWith("whisper-")
                  ? "Whisper local"
                  : ev.model
                    ? String(ev.model)
                    : "ASR";
          metaEl.textContent = `${asrName} ${typeof ev.latencyMs === "number" && ev.latencyMs > 0 ? ev.latencyMs + "ms" : ""}`;
          showToast(`Heard: "${ev.text}"${typeof ev.latencyMs === "number" && ev.latencyMs > 0 ? " (" + ev.latencyMs + "ms)" : ""}`);
          if (island.classList.contains("expanded")) void refreshHistory();
        } else if (state === "empty") {
          resetMic();
          dot.className = "dot idle";
          orb.className = "orb idle";
          statusEl.textContent = ev.message || "Did not catch a command.";
          statusEl.title = statusEl.textContent;
          showToast(statusEl.textContent);
        } else if (state === "error") {
          resetMic();
          setState("error", ev.message || "Voice error");
          showToast(ev.message || "Voice error");
        } else if (state === "idle") {
          resetMic();
          if (!running) setState("idle");
        }
        scheduleLayout();
        break;
      }
      case "done":
        if (ev.summary) {
          statusEl.textContent = ev.summary;
          statusEl.title = ev.summary;
          showToast(ev.summary);
        }
        confirmBox.hidden = true;
        confirmId = null;
        clearConfirmPreview();
        applyExpanded();
        if (island.classList.contains("expanded")) void refreshHistory();
        break;
      case "confirm":
        confirmId = ev.id;
        confirmQ.textContent = ev.question || "Approve this action?";
        applyConfirmPreview(ev.preview);
        confirmBox.hidden = false;
        applyExpanded();
        break;
      case "confirm-clear":
        if (confirmId === ev.id || ev.id === undefined) {
          confirmBox.hidden = true;
          confirmId = null;
          clearConfirmPreview();
          applyExpanded();
        }
        break;
      case "error":
        setState("error", ev.message || "Error");
        showToast(ev.message || "Something went wrong.");
        break;
      case "result":
        if (!ev.ok && ev.reason && ev.decision !== "done") {
          metaEl.textContent = `Result: ${ev.decision} - ${ev.reason}`;
        }
        break;
      case "chrome-accessibility":
        chromeAccessibility = ev.chromeAccessibility || null;
        if (chromeAccessibility?.warning) statusEl.title = chromeAccessibility.warning;
        break;
      case "notice":
        if (!running) {
          statusEl.textContent = ev.message;
          statusEl.title = ev.message;
          setState("idle", ev.message);
        }
        break;
      case "shortcuts":
        if (!ev.focus || !ev.stop) {
          showToast("Some global shortcuts are unavailable here - use the island buttons.", 5000);
        }
        break;
      case "live-mic":
        if (ev.active) void startRendererMic();
        else stopRendererMic();
        break;
      case "appearance":
        if (typeof ev.glassLevel === "number") applyGlassLevel(ev.glassLevel);
        break;
      case "control-mode":
        if (ev.label) showToast(`Control mode: ${ev.label}`);
        if (!running) {
          const label = ev.label || ev.mode || "";
          statusEl.textContent = label ? `Mode: ${label}` : statusEl.textContent;
          statusEl.title = statusEl.textContent;
        }
        break;
      case "stage":
        metaEl.textContent = String(ev.stage || "").replace("portal:", "");
        break;
      case "log":
      default:
        break;
    }
  });

  (async () => {
    try {
      info = await window.opendive.info();
      if (info) {
        applyGlassLevel(info.glassLevel ?? 35);
        chromeAccessibility = info.chromeAccessibility || null;
        if (chromeAccessibility?.warning) statusEl.title = chromeAccessibility.warning;
        updateMicTitle();
        if (!info.voiceConfigured && !info.liveConfigured) {
          micBtn.disabled = true;
        }
        if (info.liveConfigured) {
          setState("idle", `Live ready - ${info.liveLabel}`);
          if (info.liveRendererMic && info.liveActive) void startRendererMic();
        } else if (!info.voiceConfigured) {
          micBtn.disabled = true;
          setState("idle", info.actorConfigured ? `Ready - ${info.provider}:${info.model}` : "Add GEMINI_API_KEY for live voice + screen");
        } else {
          setState("idle", info.actorConfigured ? `Ready - ${info.provider}:${info.model}` : "Add GEMINI_API_KEY for live voice + screen");
        }
        prompt.title = `Live: ${info.liveConfigured ? info.liveLabel : "off"} | capture ${info.capture.width}x${info.capture.height}@${info.capture.fps}fps | Stop: ${info.shortcuts.stop}`;
        stopBtn.title = `Stop task (${info.shortcuts.stop})`;
        startBtn.title = "Run task (Enter)";
      }
    } catch {
      setState("idle", "Ready");
    }
    scheduleLayout();
  })();
})();
