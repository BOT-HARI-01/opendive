/* Opendive settings panel (context-isolated; talks over preload bridge). */
(() => {
  const $ = (id) => document.getElementById(id);
  const el = {
    activeLine: $("activeLine"),
    liveChip: $("liveChip"),
    glassRange: $("glassRange"),
    glassLabel: $("glassLabel"),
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
    discoveryNote: $("discoveryNote"),
    settingsPresets: $("settingsPresets"),
    settingsPresetDetail: $("settingsPresetDetail"),
    settingsPresetFields: $("settingsPresetFields"),
    settingsPresetCodex: $("settingsPresetCodex"),
    settingsPresetDesc: $("settingsPresetDesc"),
    settingsPresetError: $("settingsPresetError"),
    applyPreset: $("applyPreset"),
    controlModes: $("controlModes"),
    controlModeChip: $("controlModeChip"),
    controlModeNote: $("controlModeNote"),
    permChecks: $("permChecks"),
    permChip: $("permChip"),
    permRefresh: $("permRefresh"),
  };

  let alwaysListen = false;
  let saveNoteTimer = 0;
  let saving = false;
  let currentSettings = null;
  let selectedPresetId = "gemini";
  let presetInitialized = false;
  let selectedControlMode = "drive";
  let controlModeEnvLocked = false;
  let controlModeEnv = "";

  function renderControlModes(modes) {
    if (!el.controlModes) return;
    const list = Array.isArray(modes) && modes.length
      ? modes
      : [
          { id: "dry-run", label: "Dry run", description: "Preview and explain actions without executing anything." },
          { id: "guide", label: "Guide", description: "Point and label on screen; never clicks, types, or runs tools." },
          { id: "background", label: "Background", description: "Use files, terminal, settings, and app tools; blocks pointer and keyboard input." },
          { id: "drive", label: "Drive", description: "Full visible pointer and keyboard control with confirmations." },
        ];
    el.controlModes.replaceChildren();
    for (const mode of list) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mode-card";
      button.dataset.mode = mode.id;
      button.setAttribute("role", "radio");
      button.setAttribute("aria-checked", mode.id === selectedControlMode ? "true" : "false");
      button.disabled = controlModeEnvLocked;
      const name = document.createElement("span");
      name.className = "mode-name";
      name.textContent = mode.label;
      const desc = document.createElement("span");
      desc.className = "mode-desc";
      desc.textContent = mode.description;
      button.appendChild(name);
      button.appendChild(desc);
      button.addEventListener("click", () => {
        if (controlModeEnvLocked || selectedControlMode === mode.id) return;
        selectedControlMode = mode.id;
        renderControlModes(list);
        updateControlModeLabels(list);
      });
      el.controlModes.appendChild(button);
    }
    updateControlModeLabels(list);
  }

  function updateControlModeLabels(modes) {
    const active = modes.find((m) => m.id === selectedControlMode) || modes[modes.length - 1];
    if (el.controlModeChip) {
      el.controlModeChip.textContent = controlModeEnvLocked ? `${active.label} (locked)` : active.label;
      el.controlModeChip.classList.toggle("off", !controlModeEnvLocked && selectedControlMode !== "drive");
    }
    if (el.controlModeNote) {
      if (controlModeEnvLocked) {
        el.controlModeNote.hidden = false;
        el.controlModeNote.textContent = `Locked to ${active.label} by OPENDIVE_CONTROL_MODE or OPENDIVE_DRY_RUN in the environment.`;
      } else {
        el.controlModeNote.hidden = true;
        el.controlModeNote.textContent = "";
      }
    }
  }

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
      gemini: "geminiKeySet",
      openai: "openaiKeySet",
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
    const keyFieldMap = {
      gemini: "geminiApiKey",
      openai: "openaiApiKey",
      openrouter: "openrouterApiKey",
      compatible: "compatibleApiKey",
    };
    const keyField = keyFieldMap[preset.id] || "";
    const hasSavedKey = presetHasExistingKey(preset);
    const eyeIcon = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="12" r="2.6" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>';
    const eyeOffIcon = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M3 3l18 18M10.6 6.1A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-3.1 3.7M6.2 7.8A16 16 0 0 0 2.5 12s3.5 6 9.5 6c1.2 0 2.3-.2 3.3-.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
    const copyIcon = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="9" y="9" width="10" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M15 5H7a2 2 0 0 0-2 2v9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
    const checkIcon = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const trashIcon = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M7 7l1 12h8l1-12M10 11v5M14 11v5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    for (const field of preset.fields || []) {
      const label = document.createElement("label");
      label.className = "field";
      const title = document.createElement("span");
      title.textContent =
        field.label +
        (field.required ? "" : " (optional)") +
        (field.name === "apiKey" && hasSavedKey ? " · saved" : "");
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
        const discoveredOllama =
          preset.id === "ollama" && currentSettings?.discovery?.ollama?.detected
            ? currentSettings.discovery.ollama.suggestedModel || currentSettings.discovery.ollama.models?.[0] || ""
            : "";
        value =
          currentSettings.actorProvider === preset.id && currentSettings.actorModel
            ? currentSettings.actorModel
            : discoveredOllama || preset.defaults?.model || "";
      }
      input.value = value;
      if (field.name === "apiKey" && hasSavedKey) {
        input.placeholder = "••••••••••••";
      } else {
        input.placeholder = field.placeholder || "";
      }
      if (field.name === "apiKey" && keyField) {
        const row = document.createElement("div");
        row.className = "key-row";
        row.appendChild(input);
        const tools = document.createElement("div");
        tools.className = "key-tools";
        const revealBtn = document.createElement("button");
        revealBtn.type = "button";
        revealBtn.className = "key-tool";
        revealBtn.title = "Show key";
        revealBtn.setAttribute("aria-label", "Show key");
        revealBtn.innerHTML = eyeIcon;
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "key-tool";
        copyBtn.title = "Copy key";
        copyBtn.setAttribute("aria-label", "Copy key");
        copyBtn.innerHTML = copyIcon;
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "key-tool danger";
        removeBtn.title = hasSavedKey ? "Remove saved key" : "Clear field";
        removeBtn.setAttribute("aria-label", hasSavedKey ? "Remove saved key" : "Clear field");
        removeBtn.innerHTML = trashIcon;
        revealBtn.addEventListener("click", async (e) => {
          e.preventDefault();
          if (input.type === "password") {
            if (!input.value.trim() && hasSavedKey) {
              try {
                const res = await window.opendive.keyReveal(keyField);
                if (!res || !res.ok) {
                  showNote(res?.error || "No saved key found");
                  return;
                }
                input.value = res.key;
                input.dataset.fromVault = "1";
              } catch {
                showNote("Could not read the saved key");
                return;
              }
            }
            input.type = "text";
            revealBtn.innerHTML = eyeOffIcon;
            revealBtn.title = "Hide key";
            revealBtn.setAttribute("aria-label", "Hide key");
          } else {
            if (input.dataset.fromVault === "1") {
              input.value = "";
              delete input.dataset.fromVault;
            }
            input.type = "password";
            input.placeholder = hasSavedKey ? "••••••••••••" : field.placeholder || "";
            revealBtn.innerHTML = eyeIcon;
            revealBtn.title = "Show key";
            revealBtn.setAttribute("aria-label", "Show key");
          }
        });
        input.addEventListener("input", () => {
          delete input.dataset.fromVault;
          if (input.type === "text") {
            revealBtn.innerHTML = eyeIcon;
            revealBtn.title = "Show key";
            revealBtn.setAttribute("aria-label", "Show key");
            input.type = "password";
          }
        });
        copyBtn.addEventListener("click", async (e) => {
          e.preventDefault();
          let key = input.value.trim();
          if (!key && hasSavedKey) {
            try {
              const res = await window.opendive.keyReveal(keyField);
              if (res && res.ok) key = res.key;
            } catch {
              /* ignore */
            }
          }
          if (!key) {
            showNote("No key to copy");
            return;
          }
          try {
            await window.opendive.copyText(key);
            copyBtn.innerHTML = checkIcon;
            copyBtn.title = "Copied";
            setTimeout(() => {
              copyBtn.innerHTML = copyIcon;
              copyBtn.title = "Copy key";
            }, 1500);
          } catch {
            showNote("Could not copy to clipboard");
          }
        });
        removeBtn.addEventListener("click", async (e) => {
          e.preventDefault();
          if (!hasSavedKey) {
            input.value = "";
            delete input.dataset.fromVault;
            input.type = "password";
            revealBtn.innerHTML = eyeIcon;
            return;
          }
          removeBtn.disabled = true;
          try {
            const res = await window.opendive.keyClear(keyField);
            if (res && res.ok) {
              currentSettings = res.settings;
              applyState(res.settings);
              showNote("Key removed");
            } else if (res && !res.cancelled) {
              showNote(res.error || "Could not remove key");
            }
          } catch {
            showNote("Could not remove key");
          } finally {
            removeBtn.disabled = false;
          }
        });
        tools.appendChild(revealBtn);
        tools.appendChild(copyBtn);
        tools.appendChild(removeBtn);
        row.appendChild(tools);
        label.appendChild(row);
      } else {
        label.appendChild(input);
      }
      el.settingsPresetFields.appendChild(label);
    }
    if (el.settingsPresetDesc) el.settingsPresetDesc.textContent = preset.description || "";
    if (preset.id === "codex") {
      el.settingsPresetCodex.hidden = false;
      el.settingsPresetCodex.textContent = currentSettings?.codex?.hint || "Codex CLI detection unavailable.";
      el.applyPreset.disabled = true;
      el.applyPreset.textContent = "Not available in-app";
    } else {
      el.applyPreset.disabled = false;
      el.applyPreset.textContent =
        preset.id === "ollama"
          ? "Use local Ollama"
          : preset.id === "gemini"
            ? "Use Gemini Live"
            : preset.id === "openai"
              ? "Use OpenAI Realtime"
              : preset.id === "openrouter"
                ? "Use OpenRouter"
                : "Use custom gateway";
    }
  }

  function renderSettingsPresets() {
    if (!el.settingsPresets) return;
    el.settingsPresets.replaceChildren();
    const ids = ["gemini", "openai", "openrouter", "ollama", "compatible", "codex"];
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
      meta.textContent =
        preset.id === "codex" && currentSettings?.codex?.installed ? "Detected, routing unavailable" : preset.meta;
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

  const ICONS = {
    copy: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="9" y="9" width="10" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M15 5H7a2 2 0 0 0-2 2v9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    install: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 4v11m0 0l-4-4m4 4l4-4M5 19h14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };

  function renderPermChecks(data) {
    if (!el.permChecks) return;
    const checks = data?.checks || [];
    if (el.permChip) {
      el.permChip.textContent = data?.summary?.label || "Checks complete";
      el.permChip.classList.toggle("off", !data?.summary?.ready);
    }
    el.permChecks.replaceChildren();
    for (const check of checks) {
      const row = document.createElement("div");
      row.className = "check-row " + check.status;
      const dot = document.createElement("span");
      dot.className = "check-dot";
      const body = document.createElement("div");
      body.className = "check-body";
      const head = document.createElement("div");
      head.className = "check-head";
      const label = document.createElement("span");
      label.textContent = check.label;
      const status = document.createElement("span");
      status.className = "check-status";
      status.textContent = check.status;
      head.appendChild(label);
      head.appendChild(status);
      const detail = document.createElement("div");
      detail.className = "check-detail";
      detail.textContent = check.detail;
      body.appendChild(head);
      body.appendChild(detail);
      if (check.status !== "ok" && check.install && check.install.command) {
        const actions = document.createElement("div");
        actions.className = "check-actions";
        const note = document.createElement("span");
        note.className = "install-note";
        note.textContent = `Install for this system (${check.install.label}): `;
        actions.appendChild(note);
        const cmd = document.createElement("code");
        cmd.className = "install-cmd";
        cmd.textContent = check.install.command;
        actions.appendChild(cmd);
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "btn ghost small icon-only";
        copyBtn.title = "Copy install command";
        copyBtn.setAttribute("aria-label", "Copy install command");
        copyBtn.innerHTML = ICONS.copy;
        copyBtn.addEventListener("click", async () => {
          try {
            await window.opendive.copyText(check.install.command);
            copyBtn.innerHTML = ICONS.check;
            copyBtn.title = "Copied";
            setTimeout(() => {
              copyBtn.innerHTML = ICONS.copy;
              copyBtn.title = "Copy install command";
            }, 1500);
          } catch {
            showNote("Could not copy to clipboard");
          }
        });
        actions.appendChild(copyBtn);
        if (check.install.canAutoInstall) {
          const installBtn = document.createElement("button");
          installBtn.type = "button";
          installBtn.className = "btn small icon-only";
          installBtn.title = `Install with ${check.install.label}`;
          installBtn.setAttribute("aria-label", `Install with ${check.install.label}`);
          installBtn.innerHTML = ICONS.install;
          installBtn.addEventListener("click", async () => {
            if (installBtn.disabled) return;
            installBtn.disabled = true;
            copyBtn.disabled = true;
            installBtn.textContent = "...";
            try {
              const res = await window.opendive.installDependency(check.id);
              if (res && res.ok) {
                showNote(`${check.label} installed.`);
                if (res.checks) renderPermChecks({ checks: res.checks, summary: res.summary });
                else await loadPermChecks();
                return;
              }
              showNote((res && res.error) || "Install did not complete.");
              if (res && res.command) {
                try {
                  await window.opendive.copyText(res.command);
                } catch {
                  /* ignore */
                }
              }
            } catch (err) {
              showNote(err instanceof Error ? err.message : "Install did not complete.");
            } finally {
              installBtn.disabled = false;
              copyBtn.disabled = false;
              installBtn.innerHTML = ICONS.install;
            }
          });
          actions.appendChild(installBtn);
        }
        body.appendChild(actions);
      }
      row.appendChild(dot);
      row.appendChild(body);
      el.permChecks.appendChild(row);
    }
  }

  async function loadPermChecks() {
    if (!el.permChecks) return;
    if (el.permRefresh) {
      el.permRefresh.disabled = true;
      el.permRefresh.textContent = "Checking...";
    }
    try {
      renderPermChecks(await window.opendive.onboardingChecks());
    } catch {
      if (el.permChip) el.permChip.textContent = "Checks unavailable";
    } finally {
      if (el.permRefresh) {
        el.permRefresh.disabled = false;
        el.permRefresh.textContent = "Refresh checks";
      }
    }
  }

  function applyState(s) {
    if (!s) return;
    currentSettings = s;
    if (!presetInitialized) {
      presetInitialized = true;
      const livePref = s.liveConfigured ? s.liveProvider : "";
      if (["gemini", "openai", "openrouter"].includes(livePref)) selectedPresetId = livePref;
      else if (s.actorProvider === "ollama" || s.actorProvider === "compatible") selectedPresetId = s.actorProvider;
      else if (s.offlineDemo) selectedPresetId = "gemini";
      else selectedPresetId = s.liveProviderPreference && ["gemini", "openai", "openrouter"].includes(s.liveProviderPreference) ? s.liveProviderPreference : "gemini";
    }
    renderSettingsPresets();
    renderSettingsPresetDetail();
    selectedControlMode = s.controlMode || "drive";
    controlModeEnvLocked = !!s.controlModeEnvLocked;
    controlModeEnv = s.controlModeEnv || "";
    renderControlModes(s.controlModes);
    if (el.actorProviderLabel) {
      el.actorProviderLabel.textContent = `planner: ${s.actorProvider || "none"}${s.actorConfigured ? "" : " (not configured)"}${s.offlineDemo ? " · offline demo" : ""}`;
    }
    if (el.keyStorageNote) {
      el.keyStorageNote.textContent = s.keyStorage?.encrypted
        ? "Keys are encrypted at rest with Electron safeStorage."
        : s.keyStorage?.weakBackend
          ? "safeStorage selected the weak basic_text backend on Linux; keys are stored in a permission-restricted (0600) local file instead."
          : "safeStorage is unavailable on this system; keys are stored in a permission-restricted (0600) local file.";
    }
    if (el.discoveryNote) {
      const parts = [];
      const ollama = s.discovery?.ollama;
      if (ollama?.detected) {
        const models = (ollama.models || []).slice(0, 3).join(", ");
        parts.push(
          `Ollama detected on localhost${models ? ": " + models : ""}${ollama.suggestedModel ? " (suggested model: " + ollama.suggestedModel + ")" : ""}`,
        );
      }
      const hints = (s.discovery?.envHints || []).filter((h) => h.configured).map((h) => h.label);
      if (hints.length) parts.push(`Environment provides: ${hints.join(", ")}`);
      el.discoveryNote.hidden = parts.length === 0;
      el.discoveryNote.textContent = parts.join(". ");
    }
    el.version.textContent = s.version || "0.2.1";
    if (el.versionFooter) el.versionFooter.textContent = s.version || "0.2.1";
    if (s.update) applyUpdateState(s.update);
    applyGlassLevel(s.glassLevel ?? 35);
    el.activeLine.textContent = s.liveConfigured
      ? `${providerLabel(s.liveProvider)} · ${s.liveModel}`
      : "No live provider configured · add an API key";
    el.liveChip.textContent = s.liveConfigured ? providerLabel(s.liveProvider) : "Off";
    el.liveChip.classList.toggle("off", !s.liveConfigured);
    el.voiceChip.textContent = s.voiceConfigured ? "Ready" : "Off";
    el.voiceChip.classList.toggle("off", !s.voiceConfigured);
    const whisperShort = String(s.whisperModel || "")
      .replace(/^ggml-/, "")
      .replace(/\.bin$/, "");
    const asr =
      s.voiceAsrProvider === "gigaam"
        ? "GigaAM v4 local"
        : s.voiceAsrProvider === "whisper"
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
    return false;
  }

  async function save() {
    if (saving) return false;
    const patch = {
      alwaysListen,
      voiceInput: el.voiceInput.value.trim() || "default",
      glassLevel: Number(el.glassRange.value) || 0,
      controlMode: selectedControlMode,
    };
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
    if (ev.type === "control-mode" && ev.mode) {
      selectedControlMode = ev.mode;
      renderControlModes(currentSettings?.controlModes);
    }
  });
  el.save.addEventListener("click", () => void save());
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
  el.permRefresh?.addEventListener("click", () => void loadPermChecks());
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
  if (el.voiceInput) {
    el.voiceInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void save();
      }
    });
  }
  void refresh();
  void loadPermChecks();
  void window.opendive
    .updateState()
    .then((u) => applyUpdateState(u))
    .catch(() => {});
})();
