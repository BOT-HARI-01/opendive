/**
 * XDG Desktop Portal client for a combined ScreenCast + RemoteDesktop session.
 *
 * This is the Wayland-native eyes + hands on GNOME 46:
 *   - RemoteDesktop.CreateSession / SelectDevices / Start / Notify*
 *   - ScreenCast.SelectSources on the same session, OpenPipeWireRemote
 *
 * The session is started through RemoteDesktop (per portal spec), and the
 * returned PipeWire stream node is fed to GStreamer by capture.ts.
 *
 * Pure Node (dbus-next), no native addons, no root, no X11.
 */
import * as dbus from "dbus-next";
import { MessageType, Variant, type MessageBus } from "dbus-next";

const PORTAL_BUS = "org.freedesktop.portal.Desktop";
const PORTAL_PATH = "/org/freedesktop/portal/desktop";
const IFACE_REQUEST = "org.freedesktop.portal.Request";
const IFACE_SESSION = "org.freedesktop.portal.Session";
const IFACE_SCREENCAST = "org.freedesktop.portal.ScreenCast";
const IFACE_REMOTE = "org.freedesktop.portal.RemoteDesktop";

const v = (signature: string, value: unknown) => new Variant(signature, value);
const vstr = (value: string) => v("s", value);

export class PortalError extends Error {
  code?: number;
  stage?: string;
  constructor(message: string, opts: { stage?: string; code?: number } = {}) {
    super(message);
    this.name = "PortalError";
    this.stage = opts.stage;
    this.code = opts.code;
  }
}

export interface PortalStream {
  nodeId: number;
  /** Logical size in compositor coordinate space. */
  width: number;
  height: number;
  positionX: number;
  positionY: number;
  properties: Record<string, unknown>;
}

export interface OpenPortalOptions {
  /** Ask the portal to remember the grant (persist_mode=2, restore token). */
  persist?: boolean;
  /** Single-use restore token from a previous session. */
  restoreToken?: string;
  /** 1 = hidden cursor, 2 = embedded cursor. Default embedded so the model sees it. */
  cursorMode?: "hidden" | "embedded";
  /** How long to wait for the user to accept the portal dialog. */
  startTimeoutMs?: number;
  /** Require both pointer and keyboard grants (default true). Set false for capture-only probes. */
  requireInput?: boolean;
  /** Called when a portal stage begins (for status UI). */
  onStage?: (stage: string) => void;
}

export interface PortalSessionInfo {
  nodeId: number;
  logicalWidth: number;
  logicalHeight: number;
  positionX: number;
  positionY: number;
  restoreToken?: string;
  devices: number;
}

interface PortalResponse {
  code: number;
  results: Record<string, any>;
}

function unwrap(value: unknown): any {
  if (value instanceof Variant) return unwrap(value.value);
  if (Array.isArray(value)) return value.map(unwrap);
  if (value && typeof value === "object" && !Buffer.isBuffer(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(value as Record<string, unknown>)) {
      out[k] = unwrap(val);
    }
    return out;
  }
  return value;
}

function waitConnected(bus: MessageBus, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    if ((bus as any).name) return resolve();
    const timer = setTimeout(
      () => reject(new PortalError("D-Bus session bus did not connect", { stage: "dbus" })),
      timeoutMs,
    );
    bus.once("connect", () => {
      clearTimeout(timer);
      resolve();
    });
    bus.once("error", (err: Error) => {
      clearTimeout(timer);
      reject(new PortalError(`D-Bus session bus error: ${err.message}`, { stage: "dbus" }));
    });
  });
}

export class PortalSession {
  private readonly bus: MessageBus;
  private readonly remote: any;
  private readonly screencast: any;
  private readonly pending = new Map<string, (res: PortalResponse) => void>();
  private tokenBase: string;
  private seq = 0;
  private closed = false;

  readonly handle: string;
  readonly stream: PortalStream;
  readonly devices: number;
  readonly restoreToken?: string;

  private constructor(args: {
    bus: MessageBus;
    remote: any;
    screencast: any;
    handle: string;
    stream: PortalStream;
    devices: number;
    restoreToken?: string;
  }) {
    this.bus = args.bus;
    this.remote = args.remote;
    this.screencast = args.screencast;
    this.handle = args.handle;
    this.stream = args.stream;
    this.devices = args.devices;
    this.restoreToken = args.restoreToken;
    this.tokenBase = `opendive${Date.now().toString(36)}${Math.floor(Math.random() * 0xffff).toString(36)}`;

    // One global match rule for all portal Request::Response signals. Request
    // objects are keyed by the trailing handle_token in their object path.
    (this.bus as any)._addMatch(
      `type='signal',interface='${IFACE_REQUEST}',member='Response'`,
    );
    this.bus.on("message", (msg: any) => {
      if (
        msg?.type !== MessageType.SIGNAL ||
        msg.interface !== IFACE_REQUEST ||
        msg.member !== "Response"
      ) {
        return;
      }
      const token = String(msg.path || "").split("/").pop() || "";
      const resolve = this.pending.get(token);
      if (!resolve) return;
      this.pending.delete(token);
      const [code, rawResults] = msg.body as [number, any];
      resolve({ code, results: unwrap(rawResults || {}) });
    });
  }

  /**
   * Open a combined ScreenCast + RemoteDesktop session. Shows the system
   * consent dialog. If a saved restore token restores a screen-only grant
   * (no pointer/keyboard), the token is abandoned and a fresh dialog is shown
   * once so the user can enable remote control.
   */
  static async open(options: OpenPortalOptions = {}): Promise<PortalSession> {
    try {
      return await PortalSession.openOnce(options);
    } catch (err) {
      if (
        err instanceof PortalError &&
        err.code === 1001 &&
        options.restoreToken &&
        options.requireInput !== false
      ) {
        options.onStage?.("portal:screen-only-token-retry");
        return PortalSession.openOnce({ ...options, restoreToken: undefined });
      }
      throw err;
    }
  }

  private static async openOnce(options: OpenPortalOptions = {}): Promise<PortalSession> {
    const bus = dbus.sessionBus();
    await waitConnected(bus);

    const portalObj = await bus.getProxyObject(PORTAL_BUS, PORTAL_PATH);
    const remote = portalObj.getInterface(IFACE_REMOTE);
    const screencast = portalObj.getInterface(IFACE_SCREENCAST);

    // Bootstrap a tiny request helper before the instance exists.
    const pending = new Map<string, (res: PortalResponse) => void>();
    const tokenBase = `opendive${Date.now().toString(36)}${Math.floor(Math.random() * 0xffff).toString(36)}`;
    let seq = 0;
    (bus as any)._addMatch(
      `type='signal',interface='${IFACE_REQUEST}',member='Response'`,
    );
    bus.on("message", (msg: any) => {
      if (
        msg?.type !== MessageType.SIGNAL ||
        msg.interface !== IFACE_REQUEST ||
        msg.member !== "Response"
      ) {
        return;
      }
      const token = String(msg.path || "").split("/").pop() || "";
      const resolve = pending.get(token);
      if (!resolve) return;
      pending.delete(token);
      const [code, rawResults] = msg.body as [number, any];
      resolve({ code, results: unwrap(rawResults || {}) });
    });

    const callRequest = async (
      stage: string,
      timeoutMs: number,
      invoke: (token: string) => Promise<string>,
    ): Promise<PortalResponse> => {
      seq += 1;
      const token = `${tokenBase}r${seq}`;
      const promise = new Promise<PortalResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(token);
          reject(
            new PortalError(
              `portal '${stage}' timed out after ${Math.round(timeoutMs / 1000)}s`,
              { stage },
            ),
          );
        }, timeoutMs);
        pending.set(token, (res) => {
          clearTimeout(timer);
          resolve(res);
        });
      });
      try {
        await invoke(token);
      } catch (err) {
        pending.delete(token);
        // The promise above may reject later on timeout; suppress unhandled rejection.
        promise.catch(() => {});
        const message = err instanceof Error ? err.message : String(err);
        throw new PortalError(`portal '${stage}' call failed: ${message}`, { stage });
      }
      return promise;
    };

    const startTimeout = options.startTimeoutMs ?? 180_000;
    let sessionHandle = "";
    try {
      // 1. Create the RemoteDesktop session (owns Start/Close for combined sessions).
      options.onStage?.("portal:create-session");
      const created = await callRequest("create-session", 15_000, (token) =>
        remote.CreateSession({ handle_token: vstr(token), session_handle_token: vstr(`${tokenBase}s`) }),
      );
      if (created.code !== 0) {
        throw new PortalError("could not create portal session", {
          stage: "create-session",
          code: created.code,
        });
      }
      sessionHandle = String(created.results.session_handle || "");
      if (!sessionHandle.startsWith("/")) {
        throw new PortalError("portal returned no session handle", { stage: "create-session" });
      }

      // 2. Pick pointer + keyboard devices (KEYBOARD=1 | POINTER=2).
      options.onStage?.("portal:select-devices");
      const devices = await callRequest("select-devices", 15_000, (token) => {
        const opts: Record<string, unknown> = {
          handle_token: vstr(token),
          types: v("u", 3),
        };
        if (options.persist) opts.persist_mode = v("u", 2);
        if (options.restoreToken) opts.restore_token = vstr(options.restoreToken);
        return remote.SelectDevices(sessionHandle, opts);
      });
      if (devices.code !== 0) {
        throw new PortalError("could not select input devices in portal", {
          stage: "select-devices",
          code: devices.code,
        });
      }

      // 3. Pick monitor source (MONITOR=1) on the SAME session.
      options.onStage?.("portal:select-sources");
      const sources = await callRequest("select-sources", 15_000, (token) =>
        screencast.SelectSources(sessionHandle, {
          handle_token: vstr(token),
          types: v("u", 1),
          multiple: v("b", false),
          cursor_mode: v("u", options.cursorMode === "hidden" ? 1 : 2),
        }),
      );
      if (sources.code !== 0) {
        throw new PortalError("could not select screen source in portal", {
          stage: "select-sources",
          code: sources.code,
        });
      }

      // 4. Start: this is where GNOME shows the "Share screen / Remote control" dialog.
      options.onStage?.("portal:waiting-for-user");
      const started = await callRequest("start", startTimeout, (token) =>
        remote.Start(sessionHandle, "", { handle_token: vstr(token) }),
      );
      if (started.code === 1) {
        throw new PortalError("permission request was cancelled", { stage: "start", code: 1 });
      }
      if (started.code !== 0) {
        throw new PortalError("portal failed to start the remote desktop session", {
          stage: "start",
          code: started.code,
        });
      }

      const grantedDevices = Number(started.results.devices ?? 0);
      // Do not silently default to 3: GNOME returns 0 when remote interaction
      // was not enabled in the dialog, and every Notify* call would then fail.
      if (options.requireInput !== false && (grantedDevices & 3) !== 3) {
        await PortalSession.closeHandle(bus, sessionHandle).catch(() => {});
        try {
          bus.disconnect();
        } catch {
          /* ignore */
        }
        throw new PortalError(
          `Remote control was not enabled in the portal dialog (granted devices=${grantedDevices}). In GNOME the "Allow Remote Interaction" switch is off by default: turn it ON, then click Share.`,
          { stage: "start", code: 1001 },
        );
      }

      const rawStreams = started.results.streams as any[] | undefined;
      if (!rawStreams || rawStreams.length === 0) {
        throw new PortalError("portal returned no screen streams", { stage: "start" });
      }
      const [rawNodeId, rawProps] = rawStreams[0] as [number, Record<string, any>];
      const props = (unwrap(rawProps) || {}) as Record<string, any>;
      const size = Array.isArray(props.size) ? props.size : [0, 0];
      const position = Array.isArray(props.position) ? props.position : [0, 0];
      const stream: PortalStream = {
        nodeId: Number(rawNodeId),
        width: Number(size[0]) || 0,
        height: Number(size[1]) || 0,
        positionX: Number(position[0]) || 0,
        positionY: Number(position[1]) || 0,
        properties: props,
      };

      const instance = new PortalSession({
        bus,
        remote,
        screencast,
        handle: sessionHandle,
        stream,
        devices: grantedDevices,
        restoreToken: started.results.restore_token
          ? String(started.results.restore_token)
          : undefined,
      });
      // Close the bootstrap pending map: from now on instance handles signals.
      pending.clear();
      options.onStage?.("portal:ready");
      return instance;
    } catch (err) {
      await PortalSession.closeHandle(bus, sessionHandle).catch(() => {});
      try {
        bus.disconnect();
      } catch {
        /* ignore */
      }
      throw err;
    }
  }

  private static async closeHandle(bus: MessageBus, sessionHandle: string): Promise<void> {
    if (!sessionHandle || !sessionHandle.startsWith("/")) return;
    const obj = await bus.getProxyObject(PORTAL_BUS, sessionHandle);
    const session = obj.getInterface(IFACE_SESSION);
    await session.Close();
  }

  info(): PortalSessionInfo {
    return {
      nodeId: this.stream.nodeId,
      logicalWidth: this.stream.width,
      logicalHeight: this.stream.height,
      positionX: this.stream.positionX,
      positionY: this.stream.positionY,
      restoreToken: this.restoreToken,
      devices: this.devices,
    };
  }

  /** PipeWire remote fd. Only needed by clients that cannot connect by node id. */
  async openPipeWireRemote(): Promise<number> {
    return this.screencast.OpenPipeWireRemote(this.handle, {});
  }

  // ---- Input injection (D-Bus Notify* path; do not mix with ConnectToEIS) ----

  async moveAbsolute(x: number, y: number): Promise<void> {
    this.assertOpen();
    await this.remote.NotifyPointerMotionAbsolute(this.handle, {}, this.stream.nodeId, x, y);
  }

  async pointerMoveRelative(dx: number, dy: number): Promise<void> {
    this.assertOpen();
    await this.remote.NotifyPointerMotion(this.handle, {}, dx, dy);
  }

  /** Linux evdev button codes: 272 left, 273 right, 274 middle. state: 1 press, 0 release. */
  async pointerButton(evdevButton: number, state: 0 | 1): Promise<void> {
    this.assertOpen();
    await this.remote.NotifyPointerButton(this.handle, {}, evdevButton, state);
  }

  async pointerAxisDiscrete(axis: 0 | 1, steps: number): Promise<void> {
    this.assertOpen();
    await this.remote.NotifyPointerAxisDiscrete(this.handle, {}, axis, Math.trunc(steps));
  }

  async pointerAxis(dx: number, dy: number, finish = true): Promise<void> {
    this.assertOpen();
    await this.remote.NotifyPointerAxis(this.handle, { finish: v("b", finish) }, dx, dy);
  }

  async keySym(keysym: number, state: 0 | 1): Promise<void> {
    this.assertOpen();
    await this.remote.NotifyKeyboardKeysym(this.handle, {}, keysym, state);
  }

  async keyCode(keycode: number, state: 0 | 1): Promise<void> {
    this.assertOpen();
    await this.remote.NotifyKeyboardKeycode(this.handle, {}, keycode, state);
  }

  private assertOpen(): void {
    if (this.closed) throw new PortalError("portal session is closed");
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.pending.clear();
    await PortalSession.closeHandle(this.bus, this.handle).catch(() => {});
    try {
      this.bus.disconnect();
    } catch {
      /* ignore */
    }
  }
}

/** Probe portal versions / capabilities without opening a consent dialog. */
export async function portalCapabilities(): Promise<{
  screenCastVersion: number;
  remoteDesktopVersion: number;
  availableSourceTypes: number;
  availableCursorModes: number;
  availableDeviceTypes: number;
}> {
  const bus = dbus.sessionBus();
  await waitConnected(bus);
  try {
    const obj = await bus.getProxyObject(PORTAL_BUS, PORTAL_PATH);
    const props = obj.getInterface("org.freedesktop.DBus.Properties") as any;
    const read = async (iface: string, name: string): Promise<number> => {
      try {
        const value = await props.Get(iface, name);
        const raw = value instanceof Variant ? value.value : value;
        const n = Number(raw);
        return Number.isFinite(n) ? n : 0;
      } catch {
        return 0;
      }
    };
    return {
      screenCastVersion: await read(IFACE_SCREENCAST, "version"),
      remoteDesktopVersion: await read(IFACE_REMOTE, "version"),
      availableSourceTypes: await read(IFACE_SCREENCAST, "AvailableSourceTypes"),
      availableCursorModes: await read(IFACE_SCREENCAST, "AvailableCursorModes"),
      availableDeviceTypes: await read(IFACE_REMOTE, "AvailableDeviceTypes"),
    };
  } finally {
    try {
      bus.disconnect();
    } catch {
      /* ignore */
    }
  }
}
