/* Opendive control bar renderer (no Node access; uses preload bridge). */
(() => {
  const $ = (id) => document.getElementById(id);
  const prompt = $("prompt");
  const simulate = $("simulate");
  const startBtn = $("start");
  const stopBtn = $("stop");
  const micBtn = $("mic");
  const quitBtn = $("quit");
  const statusEl = $("status");
  const metaEl = $("meta");
  const dot = $("dot");
  const orb = $("orb");
  const confirmBox = $("confirm");
  const confirmQ = $("confirmQ");
  const approveBtn = $("approve");
  const denyBtn = $("deny");
  const toast = $("toast");

  let running = false;
  let info = null;
  let confirmId = null;
  let toastTimer = null;

  const STATE_TEXT = {
    idle: "Ready",
    listening: "Listening...",
    working: "Working...",
    waiting_for_user: "Waiting for you",
    stopped: "Stopped",
    error: "Error",
  };

  function showToast(text, ms = 4200) {
    if (!text) return;
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, ms);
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
    micBtn.textContent = "Mic";
  }

  function setRunning(value) {
    running = value;
    prompt.disabled = value;
    simulate.disabled = value;
    startBtn.hidden = value;
    stopBtn.hidden = !value;
    stopBtn.disabled = false;
    if (!value) {
      confirmBox.hidden = true;
      confirmId = null;
      setState("idle");
      prompt.focus();
    }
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
      prompt.focus();
      showToast("Type a task first - e.g. "open https://example.com" or "type hello".");
      return;
    }
    running = true;
    setRunning(true);
    setState("working", "Starting...");
    metaEl.textContent = "";
    confirmBox.hidden = true;
    // Drop focus so portal-injected keystrokes reach the target app, not this bar.
    prompt.blur();
    window.opendive.start({ task, virtual: simulate.checked }).then((res) => {
      if (res && res.ok === false) {
        running = false;
        setRunning(false);
        setState("error", res.error || "Could not start");
      }
    });
  }

  startBtn.addEventListener("click", startTask);
  prompt.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      startTask();
    }
  });
  stopBtn.addEventListener("click", () => {
    stopBtn.disabled = true;
    window.opendive.stop();
  });
  micBtn.addEventListener("click", () => {
    window.opendive.voiceToggle();
  });
  quitBtn.addEventListener("click", () => window.opendive.quit());
  approveBtn.addEventListener("click", () => {
    if (confirmId === null) return;
    window.opendive.confirmRespond(confirmId, true);
    confirmBox.hidden = true;
    confirmId = null;
  });
  denyBtn.addEventListener("click", () => {
    if (confirmId === null) return;
    window.opendive.confirmRespond(confirmId, false);
    confirmBox.hidden = true;
    confirmId = null;
  });

  window.opendive.onEvent((ev) => {
    if (!ev || !ev.type) return;
    switch (ev.type) {
      case "state":
        setState(ev.state, ev.detail);
        if (ev.state === "waiting_for_user" && ev.detail) metaEl.textContent = ev.detail;
        break;
      case "session":
        if (ev.running) {
          running = true;
          prompt.disabled = true;
          simulate.disabled = true;
          startBtn.hidden = true;
          stopBtn.hidden = false;
          stopBtn.disabled = false;
        } else {
          running = false;
          setRunning(false);
        }
        break;
      case "step": {
        const ttft = typeof ev.ttftMs === "number" ? `TTFT ${ev.ttftMs}ms` : "";
        metaEl.textContent = `Step ${ev.step} · ${describe(ev.action)}${ttft ? " · " + ttft : ""}`;
        break;
      }
      case "exec": {
        const state = ev.ok ? "done" : "failed" + (ev.error ? ": " + ev.error : "");
        const bits = [`Step ${ev.step}`, describe(ev.action), state];
        if (typeof ev.execMs === "number") bits.push(`${ev.execMs}ms`);
        if (typeof ev.ttftMs === "number") bits.push(`TTFT ${ev.ttftMs}ms`);
        metaEl.textContent = bits.join(" · ");
        break;
      }
      case "local":
        metaEl.textContent = `Instant local command · ${describe(ev.action)}`;
        break;
      case "voice": {
        const state = ev.state;
        if (state === "listening") {
          micBtn.classList.add("listening");
          micBtn.textContent = "Stop";
          dot.className = "dot listening";
          orb.className = "orb listening";
          statusEl.textContent = "Listening... speak your command";
          statusEl.title = statusEl.textContent;
          metaEl.textContent = "VAD on · auto-submit after NIM transcription";
        } else if (state === "speech") {
          statusEl.textContent = "Hearing you...";
          statusEl.title = statusEl.textContent;
        } else if (state === "interrupting") {
          micBtn.classList.add("listening");
          micBtn.textContent = "Wait";
          statusEl.textContent = "Interrupting task for voice...";
          statusEl.title = statusEl.textContent;
        } else if (state === "transcribing") {
          micBtn.classList.add("listening");
          micBtn.textContent = "Wait";
          dot.className = "dot working";
          orb.className = "orb working";
          statusEl.textContent = "Transcribing with Nemotron...";
          statusEl.title = statusEl.textContent;
        } else if (state === "transcript") {
          resetMic();
          dot.className = "dot idle";
          orb.className = "orb idle";
          prompt.value = ev.text || "";
          statusEl.textContent = `Heard: "${ev.text}"`;
          statusEl.title = statusEl.textContent;
          metaEl.textContent = `NIM ASR ${typeof ev.latencyMs === "number" ? ev.latencyMs + "ms" : ""}`;
          showToast(`Heard: "${ev.text}"${typeof ev.latencyMs === "number" ? " (" + ev.latencyMs + "ms)" : ""}`);
        } else if (state === "empty") {
          resetMic();
          dot.className = "dot idle";
          orb.className = "orb idle";
          statusEl.textContent = ev.message || "I did not catch a command.";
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
        break;
      case "confirm":
        confirmId = ev.id;
        confirmQ.textContent = ev.question || "Approve this action?";
        confirmBox.hidden = false;
        break;
      case "confirm-clear":
        if (confirmId === ev.id || ev.id === undefined) {
          confirmBox.hidden = true;
          confirmId = null;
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
      case "notice":
        if (!running) {
          statusEl.textContent = ev.message;
          statusEl.title = ev.message;
          setState("idle", ev.message);
        }
        break;
      case "shortcuts":
        if (!ev.focus || !ev.stop) {
          showToast("Some global shortcuts are unavailable here - use the bar buttons or `opendive stop`.", 5000);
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
        if (!info.voiceConfigured) {
          micBtn.disabled = true;
          micBtn.title = "Voice needs NVIDIA_API_KEY for NIM speech-to-text";
        } else {
          micBtn.title = `Voice input (${info.shortcuts.voice || "Ctrl+Shift+M"}) - NVIDIA NIM speech-to-text`;
        }
        if (!info.actorConfigured) {
          setState("idle", "Dry run ready: add DEEPSEEK_API_KEY or NVIDIA_API_KEY in .env for live tasks");
        } else {
          setState("idle", `Ready - ${info.provider}:${info.model}`);
        }
        prompt.title = `Actor: ${info.provider}:${info.model} | capture ${info.capture.width}x${info.capture.height}@${info.capture.fps}fps | Voice: ${info.voiceConfigured ? "NIM Omni" : "off"} | Stop: ${info.shortcuts.stop}`;
      }
    } catch {
      setState("idle", "Ready");
    }
  })();
})();
