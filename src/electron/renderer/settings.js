/* Opendive settings panel (context-isolated; talks over preload bridge). */
(() => {
  const $ = (id) => document.getElementById(id);
  const el = {
    activeLine: $("activeLine"),
    liveChip: $("liveChip"),
    liveProvider: $("liveProvider"),
    geminiModel: $("geminiModel"),
    openaiModel: $("openaiModel"),
    openrouterModel: $("openrouterModel"),
    geminiKey: $("geminiKey"),
    openaiKey: $("openaiKey"),
    openrouterKey: $("openrouterKey"),
    deepseekKey: $("deepseekKey"),
    geminiState: $("geminiState"),
    openaiState: $("openaiState"),
    openrouterState: $("openrouterState"),
    deepseekState: $("deepseekState"),
    voiceChip: $("voiceChip"),
    alwaysListen: $("alwaysListen"),
    voiceInput: $("voiceInput"),
    voiceAsr: $("voiceAsr"),
    captureInfo: $("captureInfo"),
    sessionMeta: $("sessionMeta"),
    historyCount: $("historyCount"),
    clearHistory: $("clearHistory"),
    shortcuts: $("shortcuts"),
    version: $("version"),
    saveNote: $("saveNote"),
    save: $("save"),
    close: $("close"),
  };

  let alwaysListen = false;
  let saveNoteTimer = 0;

  const providerLabel = (p) => {
    switch (p) {
      case "gemini":
        return "Gemini Live";
      case "openai":
        return "OpenAI Realtime";
      case "openrouter":
        return "OpenRouter realtime";
      default:
        return "Live off";
    }
  };

  function markKeyState(node, isSet) {
    node.textContent = isSet ? "configured" : "not set";
    node.classList.toggle("set", !!isSet);
  }

  function applyState(s) {
    if (!s) return;
    el.version.textContent = s.version || "0.1.0";
    el.liveProvider.value = s.liveProviderPreference || "auto";
    el.geminiModel.value = s.geminiLiveModel || "";
    el.openaiModel.value = s.openaiRealtimeModel || "";
    el.openrouterModel.value = s.openrouterLiveModel || "";
    el.activeLine.textContent = s.liveConfigured
      ? `${providerLabel(s.liveProvider)} · ${s.liveModel}`
      : "No live provider configured · add an API key";
    el.liveChip.textContent = s.liveConfigured ? providerLabel(s.liveProvider) : "Off";
    el.liveChip.classList.toggle("off", !s.liveConfigured);
    markKeyState(el.geminiState, s.geminiKeySet);
    markKeyState(el.openaiState, s.openaiKeySet);
    markKeyState(el.openrouterState, s.openrouterKeySet);
    markKeyState(el.deepseekState, s.deepseekKeySet);
    el.voiceChip.textContent = s.voiceConfigured ? "Ready" : "Off";
    el.voiceChip.classList.toggle("off", !s.voiceConfigured);
    const asr =
      s.voiceAsrProvider === "whisper"
        ? `Local Whisper (${s.whisperModel || "model"})`
        : s.voiceAsrProvider === "deepseek"
          ? "DeepSeek ASR"
          : s.voiceAsrProvider === "nim"
            ? "NVIDIA NIM"
            : "Off";
    el.voiceAsr.textContent = asr;
    el.captureInfo.textContent = `${s.capture.width}x${s.capture.height} @ ${s.capture.fps} fps · exact desktop resolution`;
    el.voiceInput.value = s.voiceInput || "default";
    alwaysListen = !!s.alwaysListen;
    el.alwaysListen.setAttribute("aria-checked", alwaysListen ? "true" : "false");
    el.historyCount.textContent = `${s.historyCount || 0} ${Number(s.historyCount) === 1 ? "entry" : "entries"}`;
    if (s.historySince) {
      try {
        el.sessionMeta.textContent = "since " + new Date(Number(s.historySince)).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      } catch {
        el.sessionMeta.textContent = "";
      }
    } else {
      el.sessionMeta.textContent = "clean";
    }
    el.shortcuts.replaceChildren();
    const entries = [
      ["Focus bar", s.shortcuts?.focus],
      ["Voice pause/start", s.shortcuts?.voice],
      ["Emergency stop", s.shortcuts?.stop],
    ];
    for (const [label, key] of entries) {
      const span = document.createElement("span");
      const b = document.createElement("b");
      b.textContent = label + ": ";
      span.appendChild(b);
      span.appendChild(document.createTextNode(key || ""));
      el.shortcuts.appendChild(span);
    }
  }

  async function refresh() {
    try {
      const s = await window.opendive.settings();
      applyState(s);
    } catch {
      el.activeLine.textContent = "Settings unavailable";
    }
  }

  function showNote(text) {
    el.saveNote.textContent = text;
    el.saveNote.classList.add("show");
    clearTimeout(saveNoteTimer);
    saveNoteTimer = setTimeout(() => el.saveNote.classList.remove("show"), 2200);
  }

  async function save() {
    const patch = {
      liveProvider: el.liveProvider.value,
      geminiLiveModel: el.geminiModel.value.trim(),
      openaiRealtimeModel: el.openaiModel.value.trim(),
      openrouterLiveModel: el.openrouterModel.value.trim(),
      alwaysListen,
      voiceInput: el.voiceInput.value.trim() || "default",
    };
    const keyPairs = [
      ["geminiApiKey", el.geminiKey],
      ["openaiApiKey", el.openaiKey],
      ["openrouterApiKey", el.openrouterKey],
      ["deepseekApiKey", el.deepseekKey],
    ];
    for (const [field, input] of keyPairs) {
      const value = input.value.trim();
      if (value) {
        patch[field] = value;
        input.value = "";
      }
    }
    el.save.disabled = true;
    try {
      const res = await window.opendive.saveSettings(patch);
      if (!res || res.ok === false) throw new Error(res?.error || "Could not save");
      applyState(res.settings);
      showNote("Saved");
    } catch (err) {
      showNote(err instanceof Error ? err.message : "Save failed");
    } finally {
      el.save.disabled = false;
    }
  }

  el.save.addEventListener("click", () => void save());
  el.alwaysListen.addEventListener("click", () => {
    alwaysListen = !alwaysListen;
    el.alwaysListen.setAttribute("aria-checked", alwaysListen ? "true" : "false");
  });
  el.clearHistory.addEventListener("click", async () => {
    try {
      const res = await window.opendive.clearHistory();
      if (res?.settings) applyState(res.settings);
      showNote("Session cleared");
    } catch {
      showNote("Could not clear");
    }
  });
  el.close.addEventListener("click", () => window.opendive.closeSettings());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") window.opendive.closeSettings();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void save();
    }
  });
  for (const input of [el.geminiModel, el.openaiModel, el.openrouterModel, el.voiceInput]) {
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void save();
      }
    });
  }
  void refresh();
})();
