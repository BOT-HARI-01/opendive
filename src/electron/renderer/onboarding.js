/* Opendive first-run onboarding (context-isolated; talks over preload bridge). */
(() => {
  const $ = (id) => document.getElementById(id);
  const el = {
    subLine: $("subLine"),
    close: $("close"),
    providerChip: $("providerChip"),
    presets: $("presets"),
    presetDetail: $("presetDetail"),
    presetDescription: $("presetDescription"),
    presetFields: $("presetFields"),
    presetCodex: $("presetCodex"),
    offlineBox: $("offlineBox"),
    offlineSamples: $("offlineSamples"),
    presetError: $("presetError"),
    summaryChip: $("summaryChip"),
    checks: $("checks"),
    chromeBox: $("chromeBox"),
    chromeNote: $("chromeNote"),
    chromeFlag: $("chromeFlag"),
    chromeEnable: $("chromeEnable"),
    refreshChecks: $("refreshChecks"),
    saveNote: $("saveNote"),
    keyStorageNote: $("keyStorageNote"),
    discoveryNote: $("discoveryNote"),
    skip: $("skip"),
    continue: $("continue"),
  };

  let payload = null;
  let selectedId = "gemini";
  let saving = false;
  let noteTimer = 0;

  function showNote(text) {
    el.saveNote.textContent = text;
    el.saveNote.classList.add("show");
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => el.saveNote.classList.remove("show"), 2600);
  }

  function setError(text) {
    if (!text) {
      el.presetError.hidden = true;
      el.presetError.textContent = "";
      return;
    }
    el.presetError.hidden = false;
    el.presetError.textContent = text;
  }

  function hasExistingKey(preset) {
    if (!preset || !payload || !payload.settings) return false;
    const map = {
      gemini: "geminiKeySet",
      openai: "openaiKeySet",
      openrouter: "openrouterKeySet",
      compatible: "compatibleKeySet",
    };
    return Boolean(payload.settings[map[preset.id]]);
  }

  function presetById(id) {
    return (payload?.presets || []).find((p) => p.id === id) || null;
  }

  function renderDiscovery(settings) {
    if (el.keyStorageNote && settings?.keyStorage) {
      el.keyStorageNote.textContent = settings.keyStorage.encrypted
        ? "Keys are stored on this device and encrypted at rest with Electron safeStorage."
        : settings.keyStorage.weakBackend
          ? "Keys are stored on this device. safeStorage selected the weak basic_text backend, so keys stay in a permission-restricted (0600) local file instead."
          : "Keys are stored on this device in a permission-restricted (0600) local file because safeStorage is unavailable.";
    }
    if (!el.discoveryNote) return;
    const parts = [];
    const ollama = settings?.discovery?.ollama;
    if (ollama?.detected) {
      const models = (ollama.models || []).slice(0, 3).join(", ");
      parts.push(
        `Ollama detected on localhost${models ? ": " + models : ""}${ollama.suggestedModel ? " (suggested model: " + ollama.suggestedModel + ")" : ""}`,
      );
    }
    const hints = (settings?.discovery?.envHints || []).filter((h) => h.configured).map((h) => h.label);
    if (hints.length) parts.push(`Environment provides: ${hints.join(", ")}`);
    el.discoveryNote.hidden = parts.length === 0;
    el.discoveryNote.textContent = parts.join(". ");
  }

  function renderPresets() {
    el.presets.replaceChildren();
    const presets = payload?.presets || [];
    for (const preset of presets) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "preset" + (preset.id === selectedId ? " selected" : "") + (preset.kind === "unavailable" ? " unavailable" : "");
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", preset.id === selectedId ? "true" : "false");
      const label = document.createElement("span");
      label.className = "preset-label";
      label.textContent = preset.label;
      const meta = document.createElement("span");
      meta.className = "preset-meta";
      meta.textContent = preset.meta;
      button.appendChild(label);
      button.appendChild(meta);
      button.addEventListener("click", () => selectPreset(preset.id));
      el.presets.appendChild(button);
    }
  }

  function renderPresetDetail() {
    const preset = presetById(selectedId);
    setError("");
    el.presetFields.replaceChildren();
    el.presetCodex.hidden = true;
    el.offlineBox.hidden = true;
    if (!preset) {
      el.presetDetail.hidden = true;
      el.continue.disabled = true;
      return;
    }
    el.presetDetail.hidden = false;
    el.providerChip.textContent = preset.label;
    el.providerChip.classList.toggle("off", preset.kind === "unavailable");
    el.presetDescription.textContent = preset.description;

    const existing = hasExistingKey(preset);
    if (preset.fields && preset.fields.length) {
      for (const field of preset.fields) {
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
        const discoveredOllama =
          preset.id === "ollama" && payload?.settings?.discovery?.ollama?.detected
            ? payload.settings.discovery.ollama.suggestedModel || payload.settings.discovery.ollama.models?.[0] || ""
            : "";
        const defaultValue =
          field.name === "baseURL"
            ? preset.defaults?.baseURL || ""
            : field.name === "model"
              ? discoveredOllama || preset.defaults?.model || ""
              : "";
        input.value = defaultValue;
        if (field.name === "apiKey" && existing) {
          input.placeholder = "Saved key present. Leave blank to keep it, or paste a new key";
        } else {
          input.placeholder = field.placeholder || "";
        }
        label.appendChild(input);
        el.presetFields.appendChild(label);
      }
    }

    if (preset.id === "codex") {
      const codex = payload?.codex;
      el.presetCodex.hidden = false;
      el.presetCodex.textContent = codex?.hint || "Codex CLI detection unavailable.";
      if (codex?.installed) {
        el.providerChip.textContent = "Codex CLI detected";
      }
      el.continue.disabled = true;
      el.continue.textContent = "Not available in-app";
      return;
    }

    if (preset.id === "skip") {
      el.offlineBox.hidden = false;
      el.offlineSamples.replaceChildren();
      for (const sample of payload?.offlineSamples || []) {
        const li = document.createElement("li");
        const code = document.createElement("code");
        code.textContent = sample.command;
        li.appendChild(code);
        li.appendChild(document.createTextNode(" - " + sample.note));
        el.offlineSamples.appendChild(li);
      }
      el.continue.disabled = false;
      el.continue.textContent = "Start offline demo";
      return;
    }

    el.continue.disabled = false;
    el.continue.textContent = "Save and continue";
  }

  function selectPreset(id) {
    selectedId = id;
    renderPresets();
    renderPresetDetail();
  }

  function collectPresetPatch() {
    const preset = presetById(selectedId);
    const patch = { preset: selectedId, firstRunCompleted: true };
    for (const input of el.presetFields.querySelectorAll("input[data-field]")) {
      const name = input.dataset.field;
      const value = String(input.value || "").trim();
      if (name === "apiKey") {
        if (value) patch.apiKey = value;
      } else if (value) {
        patch[name] = value;
      }
    }
    if (preset && preset.defaults) {
      if (preset.defaults.baseURL && !patch.baseURL) patch.baseURL = preset.defaults.baseURL;
      if (preset.defaults.model && !patch.model) patch.model = preset.defaults.model;
    }
    return patch;
  }

  async function savePreset(presetId) {
    if (saving) return;
    if (presetId) selectPreset(presetId);
    const preset = presetById(selectedId);
    if (!preset) return;
    if (preset.id === "codex") {
      setError(payload?.codex?.hint || "Codex CLI routing is not available in this build.");
      return;
    }
    let patch;
    if (preset.id === "skip") {
      patch = { preset: "skip", firstRunCompleted: true };
    } else {
      patch = collectPresetPatch();
    }
    saving = true;
    el.continue.disabled = true;
    el.skip.disabled = true;
    try {
      const res = await window.opendive.saveSettings(patch);
      if (!res || res.ok === false) {
        setError(res?.error || "Could not save provider settings.");
        return;
      }
      showNote(preset.id === "skip" ? "Offline demo enabled" : "Saved. You can start using Opendive.");
      setTimeout(() => window.opendive.closeOnboarding(), 350);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save provider settings.");
    } finally {
      saving = false;
      el.continue.disabled = false;
      el.skip.disabled = false;
    }
  }

  function renderChecks(checks, summary) {
    el.checks.replaceChildren();
    for (const check of checks || []) {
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
        const copyIcon = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="9" y="9" width="10" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M15 5H7a2 2 0 0 0-2 2v9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
        const checkIcon = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        const downIcon = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 4v11m0 0l-4-4m4 4l4-4M5 19h14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "btn ghost small icon-only";
        copyBtn.title = "Copy install command";
        copyBtn.setAttribute("aria-label", "Copy install command");
        copyBtn.innerHTML = copyIcon;
        copyBtn.addEventListener("click", async () => {
          try {
            await window.opendive.copyText(check.install.command);
            copyBtn.innerHTML = checkIcon;
            copyBtn.title = "Copied";
            setTimeout(() => {
              copyBtn.innerHTML = copyIcon;
              copyBtn.title = "Copy install command";
            }, 1600);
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
          installBtn.innerHTML = downIcon;
          installBtn.addEventListener("click", async () => {
            if (installBtn.disabled) return;
            installBtn.disabled = true;
            copyBtn.disabled = true;
            installBtn.textContent = "...";
            try {
              const res = await window.opendive.installDependency(check.id);
              if (res && res.ok) {
                showNote(`${check.label} installed.`);
                if (res.checks) applyChecks({ checks: res.checks, summary: res.summary });
                else await refreshChecks();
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
              installBtn.innerHTML = downIcon;
            }
          });
          actions.appendChild(installBtn);
        }
        body.appendChild(actions);
      }
      row.appendChild(dot);
      row.appendChild(body);
      el.checks.appendChild(row);
    }
    if (el.summaryChip) {
      el.summaryChip.textContent = summary?.label || "Checks complete";
      el.summaryChip.classList.toggle("off", !summary?.ready);
    }
    const chrome = (checks || []).find((c) => c.id === "chrome");
    const chromeStatus = payload?.settings?.chromeAccessibility || {};
    const showChrome = chrome && (chrome.status !== "ok" || chromeStatus.warning);
    el.chromeBox.hidden = !showChrome;
    if (showChrome) {
      el.chromeNote.textContent = chromeStatus.warning || chrome.detail;
      const running = Boolean(chromeStatus.running);
      const exposed = Boolean(chromeStatus.exposed);
      const forceFlag = Boolean(chromeStatus.forceRendererAccessibility);
      el.chromeFlag.hidden = !running;
      el.chromeFlag.textContent = running
        ? forceFlag
          ? "Detected Chrome process flag: --force-renderer-accessibility is set."
          : "Detected Chrome process flag: --force-renderer-accessibility is not set."
        : "";
      el.chromeEnable.hidden = !running || exposed || chromeStatus.helperAvailable === false;
    }
  }

  function applyChecks(data) {
    if (!data) return;
    if (data.checks) {
      if (payload) payload.checks = data.checks;
      renderChecks(data.checks, data.summary);
    }
    if (data.chromeAccessibility && payload?.settings) {
      payload.settings.chromeAccessibility = data.chromeAccessibility;
    }
  }

  async function refreshChecks() {
    el.refreshChecks.disabled = true;
    el.refreshChecks.textContent = "Checking...";
    try {
      applyChecks(await window.opendive.onboardingChecks());
    } catch {
      if (el.summaryChip) el.summaryChip.textContent = "Checks unavailable";
    } finally {
      el.refreshChecks.disabled = false;
      el.refreshChecks.textContent = "Refresh checks";
    }
  }

  async function enableChrome() {
    if (el.chromeEnable.disabled) return;
    el.chromeEnable.disabled = true;
    const original = el.chromeEnable.textContent;
    el.chromeEnable.textContent = "Restarting Chrome...";
    try {
      const res = await window.opendive.enableChromeAccessibility();
      if (res && res.chromeAccessibility && payload?.settings) {
        payload.settings.chromeAccessibility = res.chromeAccessibility;
      }
      if (res && res.message) showNote(res.message);
      await refreshChecks();
    } catch (err) {
      showNote(err instanceof Error ? err.message : "Could not restart Chrome");
    } finally {
      el.chromeEnable.disabled = false;
      el.chromeEnable.textContent = original;
    }
  }

  const checksOnly = new URLSearchParams(location.search).get("section") === "checks";

  async function init() {
    try {
      if (checksOnly) {
        document.body.classList.add("checks-only");
        document.title = "Permissions and environment";
        const heading = document.querySelector(".head h1");
        if (heading) heading.textContent = "Permissions and environment";
        const sub = document.querySelector(".head .sub");
        if (sub) sub.textContent = "Desktop tools, Chrome accessibility, and system packages";
        const cards = document.querySelectorAll(".scroll .card");
        if (cards[0]) cards[0].style.display = "none";
        for (const h2 of document.querySelectorAll(".scroll .card h2")) {
          h2.textContent = h2.textContent.replace(/^\d+\.\s*/, "").trim();
        }
        const footer = document.querySelector(".onboarding-actions");
        if (footer) footer.style.display = "none";
      }
      payload = await window.opendive.onboarding();
      if (!payload) throw new Error("No onboarding data");
      if (checksOnly) {
        if (el.subLine) el.subLine.textContent = "Desktop tools, Chrome accessibility, and system packages";
      } else if (payload.codex?.installed) {
        el.subLine.textContent = `Codex CLI detected at ${payload.codex.path}`;
      } else if (payload.settings?.firstRunCompleted) {
        el.subLine.textContent = "Update providers and re-check your environment";
      }
      renderDiscovery(payload.settings);
      renderPresets();
      selectPreset("gemini");
      renderChecks(payload.checks, payload.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load setup checks.");
      el.continue.disabled = true;
    }
  }

  el.continue.addEventListener("click", () => void savePreset());
  el.skip.addEventListener("click", () => void savePreset("skip"));
  el.refreshChecks.addEventListener("click", () => void refreshChecks());
  el.chromeEnable.addEventListener("click", () => void enableChrome());
  el.close.addEventListener("click", () => window.opendive.closeOnboarding());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") window.opendive.closeOnboarding();
  });
  window.opendive.onEvent((ev) => {
    if (ev && ev.type === "chrome-accessibility" && ev.chromeAccessibility && payload?.settings) {
      payload.settings.chromeAccessibility = { ...payload.settings.chromeAccessibility, ...ev.chromeAccessibility };
    }
  });
  void init();
})();
