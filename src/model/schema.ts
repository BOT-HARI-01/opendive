/**
 * The `computer_action` tool schema plus a strict validator.
 *
 * The model layer is the only place that turns model output into an `Action`
 * (see `../types.ts`). Everything the platform layer executes has been through
 * `validateAction`, so a malformed model reply never reaches the desktop.
 */

import { MAX_ACTIONS_PER_TURN, type Action, type ActionType, type MouseButton } from "../types";

/** Every action the actor may emit, in schema order. */
export const ACTION_NAMES = [
  "move",
  "click",
  "double_click",
  "right_click",
  "drag",
  "scroll",
  "type",
  "key",
  "wait",
  "launch",
  "annotate",
  "done",
] as const satisfies readonly ActionType[];

/** Mouse buttons accepted by the schema. */
export const MOUSE_BUTTONS = ["left", "right", "middle"] as const satisfies readonly MouseButton[];

/** Normalized coordinate space: screenshots are addressed 0..1000 on both axes. */
export const COORD_MIN = 0;
export const COORD_MAX = 1000;

/** Wait bounds in milliseconds. */
export const WAIT_MIN_MS = 0;
export const WAIT_MAX_MS = 10_000;
export const WAIT_DEFAULT_MS = 500;

/** Key names we normalize to lower case (modifiers and well-known key names). */
const MODIFIER_KEYS = [
  "ctrl",
  "control",
  "alt",
  "altgr",
  "shift",
  "super",
  "win",
  "meta",
  "cmd",
  "command",
  "fn",
  "capslock",
  "numlock",
  "scrolllock",
];

const NAMED_KEYS = [
  "enter",
  "return",
  "tab",
  "space",
  "spacebar",
  "backspace",
  "delete",
  "del",
  "esc",
  "escape",
  "home",
  "end",
  "pageup",
  "pagedown",
  "pgup",
  "pgdn",
  "up",
  "down",
  "left",
  "right",
  "insert",
  "menu",
  "printscreen",
  "prtsc",
];

const SINGLE_CHAR_KEYS = [
  ..."abcdefghijklmnopqrstuvwxyz",
  ..."0123456789",
  ..."-=[]\\;',./`",
];

/** Key parts the model may send that we lower-case before execution. */
export const KNOWN_KEY_NAMES: ReadonlySet<string> = new Set<string>([
  ...MODIFIER_KEYS,
  ...NAMED_KEYS,
  ...SINGLE_CHAR_KEYS,
]);

/** JSON-Schema property bag (loose on purpose: the wire format is JSON Schema). */
type JsonSchemaProperty = Record<string, unknown>;

type ActionToolParameters = {
  type: "object";
  properties: Record<string, JsonSchemaProperty>;
  required: string[];
  additionalProperties: false;
};

type ComputerActionTool = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: ActionToolParameters;
  };
};

const coord = (what: string): JsonSchemaProperty => ({
  type: "number",
  minimum: COORD_MIN,
  maximum: COORD_MAX,
  description: what,
});

/** JSON Schema for `computer_action`, also used to build the OpenAI tool. */
export const ACTION_PARAMETERS: ActionToolParameters = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: ACTION_NAMES,
      description: "The single action to perform this step.",
    },
    x: coord("Horizontal position in the screenshot, 0..1000 (0 = left edge, 1000 = right edge)."),
    y: coord("Vertical position in the screenshot, 0..1000 (0 = top edge, 1000 = bottom edge)."),
    from_x: coord("Drag start X, 0..1000."),
    from_y: coord("Drag start Y, 0..1000."),
    to_x: coord("Drag end X, 0..1000."),
    to_y: coord("Drag end Y, 0..1000."),
    button: {
      type: "string",
      enum: MOUSE_BUTTONS,
      description: "Mouse button for click/double_click (default left). right_click implies right.",
    },
    text: {
      type: "string",
      description:
        "Literal text to type at the current focus; whitespace is preserved. Also used by annotate.",
    },
    keys: {
      type: "array",
      items: { type: "string" },
      description:
        'Key chord parts in press order, e.g. ["ctrl", "l"] to open the address bar or ["enter"].',
    },
    dx: {
      type: "number",
      description: "Horizontal wheel ticks for scroll; positive scrolls right.",
    },
    dy: {
      type: "number",
      description: "Vertical wheel ticks for scroll; positive scrolls down.",
    },
    target: {
      type: "string",
      description: 'Launch target: a URL ("https://example.com") or an app name ("firefox").',
    },
    ms: {
      type: "number",
      minimum: WAIT_MIN_MS,
      maximum: WAIT_MAX_MS,
      description: `Duration to wait for wait, 0..${WAIT_MAX_MS} (default ${WAIT_DEFAULT_MS}).`,
    },
    color: {
      type: "string",
      description: 'CSS colour for annotate, e.g. "#ff3b30" or "red".',
    },
    summary: {
      type: "string",
      description: "One-line note for annotate or done, or a short result summary with finish_on_success.",
    },
    finish_on_success: {
      type: "boolean",
      description:
        "Set true only when this action completing successfully finishes the whole task, so the agent skips a separate done turn. Add a concise summary when true.",
    },
  },
  required: ["action"],
  additionalProperties: false,
};

/**
 * OpenAI-compatible function tool definition. Passed as `tools` with
 * `tool_choice: "auto"`; the model may call it up to MAX_ACTIONS_PER_TURN times.
 */
export const ACTION_TOOL: ComputerActionTool = {
  type: "function",
  function: {
    name: "computer_action",
    description: `Perform a desktop action for the screenshot you were just given. You may call it up to ${MAX_ACTIONS_PER_TURN} times per step for safe, independent actions.`,
    parameters: ACTION_PARAMETERS,
  },
};

/** The tool name every actor must use. */
export const ACTION_TOOL_NAME = ACTION_TOOL.function.name;

/** Fields each action type accepts; anything else is stripped. */
const ACTION_FIELDS: Record<ActionType, readonly (keyof Action)[]> = {
  move: ["x", "y"],
  click: ["x", "y", "button"],
  double_click: ["x", "y", "button"],
  right_click: ["x", "y", "button"],
  drag: ["from_x", "from_y", "to_x", "to_y"],
  scroll: ["x", "y", "dx", "dy"],
  type: ["text"],
  key: ["keys"],
  wait: ["ms"],
  launch: ["target"],
  annotate: ["text", "x", "y", "color"],
  done: ["summary"],
};

/** Thrown when model output does not match the `computer_action` schema. */
export class ActionValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionValidationError";
  }
}

/** Type guard for the `action` enum. */
export function isActionType(value: unknown): value is ActionType {
  return typeof value === "string" && (ACTION_NAMES as readonly string[]).includes(value);
}

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  if (typeof value === "string") return JSON.stringify(value.length > 60 ? `${value.slice(0, 60)}…` : value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return typeof value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isMissing(value: unknown): boolean {
  return value === undefined || value === null;
}

/** Reads a required numeric field; clamps into `[min, max]` and rejects NaN/Infinity. */
function readNumber(
  raw: Record<string, unknown>,
  key: keyof Action,
  bounds: { min?: number; max?: number },
): number | undefined {
  const value = raw[key];
  if (isMissing(value)) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ActionValidationError(`"${key}" must be a finite number, got ${describe(value)}`);
  }
  const min = bounds.min ?? -Infinity;
  const max = bounds.max ?? Infinity;
  return clamp(value, min, max);
}

function requireNumber(
  raw: Record<string, unknown>,
  key: keyof Action,
  bounds: { min?: number; max?: number },
): number {
  const value = readNumber(raw, key, bounds);
  if (value === undefined) {
    throw new ActionValidationError(`"${String(key)}" is required for this action`);
  }
  return value;
}

function readString(raw: Record<string, unknown>, key: keyof Action): string | undefined {
  const value = raw[key];
  if (isMissing(value)) return undefined;
  if (typeof value !== "string") {
    throw new ActionValidationError(`"${String(key)}" must be a string, got ${describe(value)}`);
  }
  return value;
}

function requireNonEmptyString(raw: Record<string, unknown>, key: keyof Action): string {
  const value = readString(raw, key);
  if (value === undefined || value.trim().length === 0) {
    throw new ActionValidationError(`"${String(key)}" must be a non-empty string`);
  }
  return value.trim();
}

function readKeys(raw: Record<string, unknown>): string[] {
  const value = raw.keys;
  if (!Array.isArray(value)) {
    throw new ActionValidationError(`"keys" must be an array of strings, got ${describe(value)}`);
  }
  const keys: string[] = [];
  for (const part of value) {
    if (typeof part !== "string") {
      throw new ActionValidationError(`"keys" entries must be strings, got ${describe(part)}`);
    }
    const trimmed = part.trim();
    if (trimmed.length === 0) {
      throw new ActionValidationError('"keys" entries must not be empty');
    }
    const lowered = trimmed.toLowerCase();
    keys.push(KNOWN_KEY_NAMES.has(lowered) ? lowered : trimmed);
  }
  if (keys.length === 0) {
    throw new ActionValidationError('"keys" must contain at least one key');
  }
  return keys;
}

/** Maps the wire field (`action`) onto the shared contract field (`type`). */
function readActionType(raw: Record<string, unknown>): ActionType {
  const value = raw.action ?? raw.type;
  if (isMissing(value)) {
    throw new ActionValidationError('missing required field "action"');
  }
  if (!isActionType(value)) {
    throw new ActionValidationError(
      `unknown action ${describe(value)}; expected one of: ${ACTION_NAMES.join(", ")}`,
    );
  }
  return value;
}

/**
 * Validates raw model output and returns a clean `Action`.
 *
 * - Coordinates are clamped into 0..1000.
 * - Field types, enums and per-action required fields are enforced.
 * - Unknown properties and fields irrelevant to the action are dropped.
 *
 * @throws {ActionValidationError} when the input is not a valid action object.
 */
export function validateAction(input: unknown): Action {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new ActionValidationError(`action must be an object, got ${describe(input)}`);
  }
  const raw = input as Record<string, unknown>;
  const type = readActionType(raw);
  const fields = ACTION_FIELDS[type];
  const wants = (field: keyof Action): boolean => fields.includes(field);
  const action: Action = { type };

  if (type === "scroll") {
    // Scroll x/y are an optional pointer anchor; dx/dy are the wheel ticks.
    // Supply both coordinates or neither.
    if (isMissing(raw.x) !== isMissing(raw.y)) {
      throw new ActionValidationError('"scroll" needs both x and y, or neither');
    }
    action.x = readNumber(raw, "x", { min: COORD_MIN, max: COORD_MAX });
    action.y = readNumber(raw, "y", { min: COORD_MIN, max: COORD_MAX });
  } else {
    if (wants("x")) action.x = requireNumber(raw, "x", { min: COORD_MIN, max: COORD_MAX });
    if (wants("y")) action.y = requireNumber(raw, "y", { min: COORD_MIN, max: COORD_MAX });
  }
  if (wants("from_x")) {
    action.from_x = requireNumber(raw, "from_x", { min: COORD_MIN, max: COORD_MAX });
  }
  if (wants("from_y")) {
    action.from_y = requireNumber(raw, "from_y", { min: COORD_MIN, max: COORD_MAX });
  }
  if (wants("to_x")) action.to_x = requireNumber(raw, "to_x", { min: COORD_MIN, max: COORD_MAX });
  if (wants("to_y")) action.to_y = requireNumber(raw, "to_y", { min: COORD_MIN, max: COORD_MAX });

  if (wants("button")) {
    const rawButton = raw.button;
    if (isMissing(rawButton)) {
      // `right_click` is a right-button click; `click`/`double_click` default to left.
      action.button = type === "right_click" ? "right" : "left";
    } else if (typeof rawButton === "string" && (MOUSE_BUTTONS as readonly string[]).includes(rawButton)) {
      action.button = rawButton as MouseButton;
    } else {
      throw new ActionValidationError(
        `"button" must be one of ${MOUSE_BUTTONS.join(", ")}, got ${describe(rawButton)}`,
      );
    }
  }

  if (wants("text")) {
    const text = readString(raw, "text");
    if (type === "type") {
      // Whitespace is meaningful, but an all-blank string types nothing.
      if (text === undefined || text.trim().length === 0) {
        throw new ActionValidationError('"type" requires non-empty "text"');
      }
      action.text = text;
    } else if (text !== undefined) {
      action.text = text;
    }
  }

  if (wants("keys")) action.keys = readKeys(raw);

  if (wants("dx")) action.dx = readNumber(raw, "dx", { min: -10_000, max: 10_000 }) ?? 0;
  if (wants("dy")) action.dy = readNumber(raw, "dy", { min: -10_000, max: 10_000 }) ?? 0;

  if (wants("ms")) {
    action.ms = readNumber(raw, "ms", { min: WAIT_MIN_MS, max: WAIT_MAX_MS }) ?? WAIT_DEFAULT_MS;
  }

  if (wants("target")) action.target = requireNonEmptyString(raw, "target");

  if (wants("color")) {
    const color = readString(raw, "color");
    if (color !== undefined && color.trim().length > 0) action.color = color.trim();
  }

  const summary = readString(raw, "summary");
  if (summary !== undefined) action.summary = summary;

  if (!isMissing(raw.finish_on_success)) {
    if (typeof raw.finish_on_success !== "boolean") {
      throw new ActionValidationError(
        `"finish_on_success" must be a boolean, got ${describe(raw.finish_on_success)}`,
      );
    }
    if (raw.finish_on_success) action.finish_on_success = true;
  }

  return action;
}