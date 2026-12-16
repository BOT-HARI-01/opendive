/* Opendive settings panel (context-isolated; talks over preload bridge). */
(() => {
  const $ = (id) => document.getElementById(id);
  const el = {
    activeLine: $("activeLine"),
    liveChip: $("liveChip"),
    glassRange: $("glassRange"),
    glassLabel: $("glassLabel"),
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
    chromeA11yCard: $("chromeA11yCard"),
    chromeA11yChip: $("chromeA11yChip"),
    chromeA11yNote: $("chromeA11yNote"),
    chromeA11yFlag: $("chromeA11yFlag"),
    chromeA11yConfirm: $("chromeA11yConfirm"),
    chromeA11yEnable: $("chromeA11yEnable"),
    sessionMeta: $("sessionMeta"),
    historyCount: $("historyCount"),
    clearHistory: $("clearHistory"),
    shortcuts: $("shortcuts"),
    version: $("version"),
    versionFooter: $("versionFooter"),
    updateChip: $("updateChip"),
    updateMessage: $("updateMessage"),
    updateCheck: $("updateCheck"),
    updateDownload: $("updateDownload"),
    updateInstall: $("updateInstall"),
    updateProgress: $("updateProgress"),
    updateBar: $("updateBar"),
    saveNote: $("saveNote"),
    save: $("save"),
    close: $("close"),
    openOnboarding: $("openOnboarding"),
    actorProviderLabel: $("actorProviderLabel"),
    keyStorageNote: $("keyStorageNote"),
    settingsPresets: $("settingsPresets"),
    settingsPresetDetail: $("settingsPresetDetail"),
    settingsPresetFields: $("settingsPresetFields"),
    settingsPresetCodex: $("settingsPresetCodex"),
    settingsPresetError: $("settingsPresetError"),
    applyPreset: $("applyPreset"),
  };

  let alwaysListen = false;
  let saveNoteTimer = 0;
  let saving = false;
  let currentSettings = null;
  let selectedPresetId = "openrouter";
  let presetInitialized = false;

  const keyInputs = [
    ["geminiApiKey", "geminiKey"],
    ["openaiApiKey", "openaiKey"],
    ["openrouterApiKey", "openrouterKey"],
    ["deepseekApiKey", "deepseekKey"],
  ];

  function applyUpdateState(u) {
    if (!u) return;
    if (u.currentVersion) {
      el.version.textContent = u.currentVersion;
      if (el.versionFooter) el.versionFooter.textContent = u.currentVersion;
    }
    const status = u.status || "idle";
    el.updateChip.textContent =
      status === "available"
        ? "Update available"
        : status === "downloading"
          ? `${u.percent || 0}%`
          : status === "downloaded"
            ? "Ready to install"
            : status === "checking"
              ? "Checking"
              : status === "not-available"
                ? "Up to date"
                : status === "error"
                  ? "Error"
                  : status === "unsupported"
                    ? "Source build"
                    : "Idle";
    el.updateChip.classList.toggle("off", !["available", "downloaded"].includes(status));
    el.updateMessage.textContent = u.message || "Check for a newer release from GitHub.";
    el.updateCheck.hidden = status === "downloading" || status === "downloaded";
    el.updateCheck.disabled = status === "checking" || status === "downloading";
    el.updateDownload.hidden = status !== "available";
    el.updateInstall.hidden = status !== "downloaded";
    const showProgress = status === "downloading" || status === "downloaded";
    el.updateProgress.hidden = !showProgress;
    el.updateBar.style.width = `${Math.max(0, Math.min(100, Number(u.percent) || 0))}%`;
  }

  function glassWord(level) {
    if (level <= 8) return "Solid";
    if (level <= 35) return "Soft";
    if (level <= 68) return "Balanced";
    return "Liquid glass";
  }

  function applyGlassLevel(level) {
    const n = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
    const t = n / 100;
    document.documentElement.style.setProperty("--surface-alpha", (0.97 - 0.43 * t).toFixed(3));
    document.documentElement.style.setProperty("--surface-blur", Math.round(t * 26) + "px");
    document.documentElement.style.setProperty("--surface-border", `rgba(255,255,255,${(0.14 + 0.12 * t).toFixed(2)})`);
    if (el.glassRange) el.glassRange.value = String(n);
    if (el.glassLabel) el.glassLabel.textContent = glassWord(n);
  }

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

  function applyChromeAccessibility(chrome) {
    if (!el.chromeA11yCard) return;
    const warning = chrome && chrome.warning ? String(chrome.warning) : "";
    const running = !!(chrome && chrome.running);
    const exposed = !!(chrome && chrome.exposed);
    const helperAvailable = !chrome || chrome.helperAvailable !== false;
    const forceFlag = !!(chrome && chrome.forceRendererAccessibility);
    el.chromeA11yCard.hidden = !warning;
    if (el.chromeA11yNote) el.chromeA11yNote.textContent = warning;
    if (el.chromeA11yChip) {
      el.chromeA11yChip.textContent = !helperAvailable
        ? "Helper missing"
        : !exposed
          ? forceFlag
            ? "Accessibility pending"
            : "Restart needed"
          : "Ready";
    }
    if (el.chromeA11yFlag) {
      el.chromeA11yFlag.textContent = running
        ? forceFlag
          ? "Detected Chrome process flag: --force-renderer-accessibility is set."
          : "Detected Chrome process flag: --force-renderer-accessibility is not set."
        : "";
    }
    if (el.chromeA11yConfirm) el.chromeA11yConfirm.hidden = !running || exposed || !helperAvailable;
    if (el.chromeA11yEnable) {
      el.chromeA11yEnable.hidden = !warning || !running || exposed || !helperAvailable;
    }
  }

  function settingsPreset(id) {
    return (currentSettings?.presets || []).find((p) => p.id === id) || null;
  }

  function presetHasExistingKey(preset) {
    if (!preset || !currentSettings) return false;
    const map = {
      openrouter: "openrouterKeySet",
      compatible: "compatibleKeySet",
    };
    return Boolean(currentSettings[map[preset.id]]);
  }

  function setPresetError(text) {
    if (!el.settingsPresetError) return;
    el.settingsPresetError.hidden = !text;
    el.settingsPresetError.textContent = text || "";
  }

  function renderSettingsPresetDetail() {
    if (!el.settingsPresetFields) return;
    const preset = settingsPreset(selectedPresetId);
    setPresetError("");
    el.settingsPresetFields.replaceChildren();
    el.settingsPresetCodex.hidden = true;
    if (!preset) {
      el.settingsPresetDetail.hidden = true;
      return;
    }
    el.settingsPresetDetail.hidden = false;
    for (const field of preset.fields || []) {
      const label = document.createElement("label");
      label.className = "field";
      const title = document.createElement("span");
      title.textContent = field.label + (field.required ? "" : " (optional)");
      label.appendChild(title);
      const input = document.createElement("input");
      input.type = field.kind === "password" ? "password" : "text";
      input.dataset.field = field.name;
      input.autocomplete = "off";
      input.spellcheck = false;
      let value = "";
      if (field.name === "baseURL") {
        value =
          currentSettings.actorProvider === preset.id && currentSettings.actorBaseURL
            ? currentSettings.actorBaseURL
            : preset.defaults?.baseURL || "";
      } else if (field.name === "model") {
        value =
          currentSettings.actorProvider === preset.id && currentSettings.actorModel
            ? currentSettings.actorModel
            : preset.defaults?.model || "";
      }
      input.value = value;
      if (field.name === "apiKey" && presetHasExistingKey(preset)) {
        input.placeholder = "Saved key present. Leave blank to keep it, or paste a new key";
      } else {
        input.placeholder = field.placeholder || "";
      }
      label.appendChild(input);
      el.settingsPresetFields.appendChild(label);
    }
    if (preset.id === "codex") {
      el.settingsPresetCodex.hidden = false;
      el.settingsPresetCodex.textContent = currentSettings?.codex?.hint || "Codex CLI detection unavailable.";
      el.applyPreset.disabled = true;
      el.applyPreset.textContent = "Not available in-app";
    } else {
      el.applyPreset.disabled = false;
      el.applyPreset.textContent = preset.id === "ollama" ? "Use local Ollama" : preset.id === "openrouter" ? "Use OpenRouter" : "Use custom gateway";
    }
  }

  function renderSettingsPresets() {
    if (!el.settingsPresets) return;
    el.settingsPresets.replaceChildren();
    const ids = ["openrouter", "ollama", "compatible", "codex"];
    for (const id of ids) {
      const preset = settingsPreset(id);
      if (!preset) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "preset" + (id === selectedPresetId ? " selected" : "") + (preset.kind === "unavailable" ? " unavailable" : "");
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", id === selectedPresetId ? "true" : "false");
      const label = document.createElement("span");
      label.className = "preset-label";
      label.textContent = preset.label;
      const meta = document.createElement("span");
      meta.className = "preset-meta";
      meta.textContent = preset.id === "codex" && currentSettings?.codex?.installed ? "Detected, routing unavailable" : preset.meta;
      button.appendChild(label);
      button.appendChild(meta);
      button.addEventListener("click", () => {
        selectedPresetId = id;
        renderSettingsPresets();
        renderSettingsPresetDetail();
      });
      el.settingsPresets.appendChild(button);
    }
  }

  async function applySettingsPreset() {
    const preset = settingsPreset(selectedPresetId);
    if (!preset || preset.id === "codex") {
      setPresetError(currentSettings?.codex?.hint || "Codex CLI routing is not available in this build.");
      return;
    }
    const patch = { preset: preset.id };
    for (const input of el.settingsPresetFields.querySelectorAll("input[data-field]")) {
      const name = input.dataset.field;
      const value = String(input.value || "").trim();
      if (name === "apiKey") {
        if (value) patch.apiKey = value;
      } else if (value) {
        patch[name] = value;
      }
    }
    if (preset.defaults?.baseURL && !patch.baseURL) patch.baseURL = preset.defaults.baseURL;
    if (preset.defaults?.model && !patch.model) patch.model = preset.defaults.model;
    el.applyPreset.disabled = true;
    try {
      const res = await window.opendive.saveSettings(patch);
      if (!res || res.ok === false) {
        setPresetError(res?.error || "Could not apply provider preset.");
        return;
      }
      currentSettings = res.settings;
      applyState(res.settings);
      renderSettingsPresets();
      renderSettingsPresetDetail();
      showNote("Provider saved");
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : "Could not apply provider preset.");
    } finally {
      el.applyPreset.disabled = preset.id === "codex";
    }
  }

  function applyState(s) {
    if (!s) return;
    currentSettings = s;
    if (!presetInitialized) {
      presetInitialized = true;
      if (s.actorProvider === "ollama" || s.actorProvider === "compatible") selectedPresetId = s.actorProvider;
    }
    renderSettingsPresets();
    renderSettingsPresetDetail();
    if (el.actorProviderLabel) {
      el.actorProviderLabel.textContent = `planner: ${s.actorProvider || "none"}${s.actorConfigured ? "" : " (not configured)"}${s.offlineDemo ? " · offline demo" : ""}`;
    }
    if (el.keyStorageNote) {
      el.keyStorageNote.textContent = s.keyStorage?.encrypted
        ? "Keys are encrypted at rest with Electron safeStorage."
        : "safeStorage is unavailable on this system; keys are stored in a permission-restricted (0600) local file.";
    }
    el.version.textContent = s.version || "0.2.1";
    if (el.versionFooter) el.versionFooter.textContent = s.version || "0.2.1";
    if (s.update) applyUpdateState(s.update);
    el.liveProvider.value = s.liveProviderPreference || "auto";
    const pick = (select, value) => {
      const found = Array.from(select.options).some((o) => o.value === value);
      select.value = found ? value : select.options[0]?.value || "";
    };
    pick(el.geminiModel, s.geminiLiveModel);
    pick(el.openaiModel, s.openaiRealtimeModel);
    pick(el.openrouterModel, s.openrouterLiveModel);
    applyGlassLevel(s.glassLevel ?? 35);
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
    const whisperShort = String(s.whisperModel || "")
      .replace(/^ggml-/, "")
      .replace(/\.bin$/, "");
    const asr =
      s.voiceAsrProvider === "whisper"
        ? `Local Whisper${whisperShort ? " - " + whisperShort : ""}`
        : s.voiceAsrProvider === "deepseek"
          ? "DeepSeek ASR"
          : s.voiceAsrProvider === "nim"
            ? "NVIDIA NIM"
            : "Off";
    el.voiceAsr.textContent = asr;
    el.voiceAsr.title = asr;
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
    applyChromeAccessibility(s.chromeAccessibility);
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

  function hasPendingKeys() {
    return keyInputs.some(([, id]) => el[id].value.trim().length > 0);
  }

  async function save() {
    if (saving) return false;
    const patch = {
      liveProvider: el.liveProvider.value,
      geminiLiveModel: el.geminiModel.value.trim(),
      openaiRealtimeModel: el.openaiModel.value.trim(),
      openrouterLiveModel: el.openrouterModel.value.trim(),
      alwaysListen,
      voiceInput: el.voiceInput.value.trim() || "default",
      glassLevel: Number(el.glassRange.value) || 0,
    };
    for (const [field, id] of keyInputs) {
      const input = el[id];
      const value = input.value.trim();
      if (value) {
        patch[field] = value;
        input.value = "";
      }
    }
    saving = true;
    el.save.disabled = true;
    try {
      const res = await window.opendive.saveSettings(patch);
      if (!res || res.ok === false) throw new Error(res?.error || "Could not save");
      applyState(res.settings);
      showNote("Saved");
      return true;
    } catch (err) {
      showNote(err instanceof Error ? err.message : "Save failed");
      return false;
    } finally {
      saving = false;
      el.save.disabled = false;
    }
  }

  async function closePanel() {
    if (hasPendingKeys()) {
      const ok = await save();
      if (!ok) return;
    }
    window.opendive.closeSettings();
  }

  el.glassRange.addEventListener("input", () => {
    const level = Number(el.glassRange.value) || 0;
    document.documentElement.style.setProperty("--surface-alpha", (0.97 - 0.43 * (level / 100)).toFixed(3));
    document.documentElement.style.setProperty("--surface-blur", Math.round((level / 100) * 26) + "px");
    document.documentElement.style.setProperty("--surface-border", `rgba(255,255,255,${(0.14 + 0.12 * (level / 100)).toFixed(2)})`);
    el.glassLabel.textContent = glassWord(level);
    window.opendive.saveSettings({ glassLevel: level }).catch(() => {});
  });
  window.opendive.onEvent((ev) => {
    if (!ev) return;
    if (ev.type === "appearance" && typeof ev.glassLevel === "number") applyGlassLevel(ev.glassLevel);
    if (ev.type === "update") applyUpdateState(ev);
    if (ev.type === "chrome-accessibility") applyChromeAccessibility(ev.chromeAccessibility);
  });
  el.save.addEventListener("click", () => void save());
  for (const [, id] of keyInputs) {
    const input = el[id];
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void save();
      }
    });
    input.addEventListener("paste", () => {
      setTimeout(() => {
        if (input.value.trim().length >= 8) void save();
      }, 120);
    });
    input.addEventListener("change", () => {
      if (input.value.trim()) void save();
    });
  }
  el.updateCheck.addEventListener("click", async () => {
    el.updateCheck.disabled = true;
    try {
      applyUpdateState(await window.opendive.checkForUpdates());
    } catch (err) {
      applyUpdateState({ status: "error", message: String(err instanceof Error ? err.message : err) });
    }
  });
  el.updateDownload.addEventListener("click", async () => {
    el.updateDownload.disabled = true;
    try {
      applyUpdateState(await window.opendive.downloadUpdate());
    } finally {
      el.updateDownload.disabled = false;
    }
  });
  el.updateInstall.addEventListener("click", async () => {
    const ok = await window.opendive.installUpdate();
    if (ok === false) showNote("Stop the live session before installing");
  });
  el.alwaysListen.addEventListener("click", () => {
    alwaysListen = !alwaysListen;
    el.alwaysListen.setAttribute("aria-checked", alwaysListen ? "true" : "false");
  });
  el.openOnboarding?.addEventListener("click", () => {
    window.opendive.openOnboarding().catch(() => {});
  });
  el.applyPreset?.addEventListener("click", () => void applySettingsPreset());
  el.chromeA11yEnable?.addEventListener("click", async () => {
    if (!el.chromeA11yEnable || el.chromeA11yEnable.disabled) return;
    el.chromeA11yEnable.disabled = true;
    el.chromeA11yEnable.textContent = "Restarting Chrome...";
    try {
      const res = await window.opendive.enableChromeAccessibility();
      if (res && res.chromeAccessibility) applyChromeAccessibility(res.chromeAccessibility);
      if (res && res.message) showNote(res.message);
    } catch (err) {
      showNote(err instanceof Error ? err.message : "Could not restart Chrome");
    } finally {
      el.chromeA11yEnable.disabled = false;
      el.chromeA11yEnable.textContent = "Enable Chrome accessibility";
    }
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
  el.close.addEventListener("click", () => void closePanel());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") void closePanel();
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
  void window.opendive
    .updateState()
    .then((u) => applyUpdateState(u))
    .catch(() => {});
})();
