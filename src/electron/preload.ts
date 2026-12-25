import { contextBridge, ipcRenderer } from "electron";

type Listener = (event: any) => void;

// Every window gets the theme here, so renderer scripts need no theme code.
// The values are built and validated in the main process (core/theme.ts).
function applyTheme(theme: { vars: Record<string, string>; cursorStyle: string }): void {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(theme.vars)) root.style.setProperty(name, value);
  root.dataset.cursorStyle = theme.cursorStyle;
}

window.addEventListener("DOMContentLoaded", () => {
  void ipcRenderer.invoke("opendive:theme").then(applyTheme);
});
ipcRenderer.on("opendive:theme-changed", (_evt, theme) => applyTheme(theme));

contextBridge.exposeInMainWorld("opendive", {
  info: () => ipcRenderer.invoke("opendive:info"),
  start: (payload: { task: string; virtual?: boolean } | string) => ipcRenderer.invoke("opendive:start", payload),
  stop: () => ipcRenderer.invoke("opendive:stop"),
  voiceToggle: () => ipcRenderer.invoke("opendive:voice-toggle"),
  quit: () => ipcRenderer.invoke("opendive:quit"),
  audioChunk: (chunk: ArrayBuffer) => ipcRenderer.send("opendive:audio-chunk", chunk),
  audioError: (message: string) => ipcRenderer.send("opendive:audio-error", message),
  resize: (width: number, height: number) => ipcRenderer.send("opendive:resize", { width, height }),
  barInteractive: (on: boolean) => ipcRenderer.send("opendive:bar-interactive", on),
  history: () => ipcRenderer.invoke("opendive:history"),
  openSettings: () => ipcRenderer.invoke("opendive:settings-open"),
  onboarding: () => ipcRenderer.invoke("opendive:onboarding"),
  onboardingChecks: () => ipcRenderer.invoke("opendive:onboarding-checks"),
  openOnboarding: (section?: string) => ipcRenderer.invoke("opendive:onboarding-open", section),
  keyReveal: (field: string) => ipcRenderer.invoke("opendive:key-reveal", field),
  keyClear: (field: string) => ipcRenderer.invoke("opendive:key-clear", field),
  closeOnboarding: () => ipcRenderer.send("opendive:onboarding-close"),
  settings: () => ipcRenderer.invoke("opendive:settings"),
  theme: () => ipcRenderer.invoke("opendive:theme"),
  saveTheme: (patch: Record<string, unknown>) => ipcRenderer.invoke("opendive:theme-save", patch),
  saveSettings: (patch: Record<string, unknown>) => ipcRenderer.invoke("opendive:save-settings", patch),
  enableChromeAccessibility: () => ipcRenderer.invoke("opendive:chrome-enable-accessibility"),
  installDependency: (id: string) => ipcRenderer.invoke("opendive:install-dependency", id),
  copyText: (text: string) => ipcRenderer.invoke("opendive:clipboard-write", text),
  clearHistory: () => ipcRenderer.invoke("opendive:clear-history"),
  updateState: () => ipcRenderer.invoke("opendive:update-state"),
  checkForUpdates: () => ipcRenderer.invoke("opendive:update-check"),
  downloadUpdate: () => ipcRenderer.invoke("opendive:update-download"),
  installUpdate: () => ipcRenderer.invoke("opendive:update-install"),
  closeSettings: () => ipcRenderer.send("opendive:settings-close"),
  confirmRespond: (id: number, approved: boolean) => ipcRenderer.send("opendive:confirm-response", id, approved),
  key: (key: string) => ipcRenderer.send("opendive:key", key),
  onEvent: (cb: Listener) => {
    const listener = (_evt: unknown, event: any) => cb(event);
    ipcRenderer.on("opendive:event", listener);
    return () => ipcRenderer.removeListener("opendive:event", listener);
  },
});

contextBridge.exposeInMainWorld("opendiveOverlay", {
  key: (key: string) => ipcRenderer.send("opendive:key", key),
  onOverlay: (cb: Listener) => {
    const listener = (_evt: unknown, event: any) => cb(event);
    ipcRenderer.on("opendive:overlay", listener);
    return () => ipcRenderer.removeListener("opendive:overlay", listener);
  },
});
