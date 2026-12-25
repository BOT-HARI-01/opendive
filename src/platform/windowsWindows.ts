/** PowerShell scripts for window list, focus and close on Windows (no extra tools needed). */

const WIN32 = `Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class OpendiveWindows {
  delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
  public static List<object[]> List() {
    var found = new List<object[]>();
    EnumWindows((h, l) => {
      var title = new StringBuilder(512);
      if (IsWindowVisible(h) && GetWindowText(h, title, title.Capacity) > 0) {
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        found.Add(new object[] { h.ToInt64().ToString(), title.ToString(), pid });
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
`;

export const LIST_WINDOWS_SCRIPT = `${WIN32}
ConvertTo-Json -Compress -InputObject @([OpendiveWindows]::List() | ForEach-Object {
  @{ id = $_[0]; title = $_[1]; pid = $_[2]; app = (Get-Process -Id $_[2] -ErrorAction SilentlyContinue).ProcessName }
})`;

function handleScript(window: string, action: string): string {
  // The id is interpolated into a script, so only digits are ever accepted.
  if (!/^\d{1,19}$/.test(window)) throw new Error(`invalid window id ${JSON.stringify(window)}`);
  return `${WIN32}
$h = [IntPtr]${window}
if (-not [OpendiveWindows]::IsWindow($h)) { [Console]::Error.Write("no open window has id ${window}"); exit 1 }
${action}`;
}

export function focusWindowScript(window: string): string {
  return handleScript(
    window,
    `if ([OpendiveWindows]::IsIconic($h)) { [void][OpendiveWindows]::ShowWindow($h, 9) }
if (-not [OpendiveWindows]::SetForegroundWindow($h)) { [Console]::Error.Write("Windows refused to focus the window"); exit 1 }`,
  );
}

/** WM_CLOSE: the app can still prompt to save. */
export function closeWindowScript(window: string): string {
  return handleScript(window, "[void][OpendiveWindows]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)");
}
