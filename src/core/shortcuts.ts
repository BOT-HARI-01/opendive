/** Global shortcut labels and accelerators per platform. */
export interface ShortcutLabels {
  focus: string;
  stop: string;
  voice: string;
}

export function shortcutLabels(platform: NodeJS.Platform = process.platform): ShortcutLabels {
  // Windows reserves Ctrl+Shift+Escape for Task Manager, so it can never be registered there.
  return {
    focus: "Ctrl+Shift+Space",
    stop: platform === "win32" ? "Ctrl+Alt+Escape" : "Ctrl+Shift+Escape",
    voice: "Ctrl+Shift+M",
  };
}

export function stopAccelerator(platform: NodeJS.Platform = process.platform): string {
  return shortcutLabels(platform).stop.replace("Ctrl", "CommandOrControl");
}
