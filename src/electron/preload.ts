import { contextBridge, ipcRenderer } from "electron";

type Listener = (event: any) => void;

contextBridge.exposeInMainWorld("opendive", {
  info: () => ipcRenderer.invoke("opendive:info"),
  start: (payload: { task: string; virtual?: boolean } | string) => ipcRenderer.invoke("opendive:start", payload),
  stop: () => ipcRenderer.invoke("opendive:stop"),
  voiceToggle: () => ipcRenderer.invoke("opendive:voice-toggle"),
  quit: () => ipcRenderer.invoke("opendive:quit"),
  confirmRespond: (id: number, approved: boolean) => ipcRenderer.send("opendive:confirm-response", id, approved),
  onEvent: (cb: Listener) => {
    const listener = (_evt: unknown, event: any) => cb(event);
    ipcRenderer.on("opendive:event", listener);
    return () => ipcRenderer.removeListener("opendive:event", listener);
  },
});

contextBridge.exposeInMainWorld("opendiveOverlay", {
  onOverlay: (cb: Listener) => {
    const listener = (_evt: unknown, event: any) => cb(event);
    ipcRenderer.on("opendive:overlay", listener);
    return () => ipcRenderer.removeListener("opendive:overlay", listener);
  },
});
