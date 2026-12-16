/**
 * Pure IPC sender-trust helpers.
 *
 * Electron IPC handlers receive `event.sender` (a WebContents). Secret-bearing
 * handlers must only answer the window that legitimately owns that surface:
 * key reveal/clear to Settings, clipboard writes to Settings or Onboarding,
 * dependency installs to Settings or Onboarding, and bar controls to the bar.
 * The helpers below keep the comparison logic testable without Electron.
 */

export interface SenderLike {
  id?: number;
  isDestroyed?: () => boolean;
}

/** Compare two WebContents-like objects by identity when available, else by id. */
export function senderIs(sender: unknown, expected: unknown): boolean {
  if (!sender || !expected) return false;
  if (sender === expected) return true;
  const s = sender as SenderLike;
  const e = expected as SenderLike;
  if (typeof s.isDestroyed === "function" && s.isDestroyed()) return false;
  if (typeof e.isDestroyed === "function" && e.isDestroyed()) return false;
  if (typeof s.id === "number" && typeof e.id === "number") return s.id === e.id;
  return false;
}

/** True when `senderId` matches any live trusted window id. */
export function isTrustedSenderId(
  senderId: number | null | undefined,
  trustedIds: Array<number | null | undefined>,
): boolean {
  if (typeof senderId !== "number" || !Number.isFinite(senderId)) return false;
  return trustedIds.some((id) => typeof id === "number" && Number.isFinite(id) && id === senderId);
}

/** True when the sender is one of the explicitly trusted window objects. */
export function isTrustedSender(sender: unknown, trusted: unknown[]): boolean {
  if (!sender) return false;
  for (const expected of trusted) {
    if (senderIs(sender, expected)) return true;
  }
  return false;
}

/** Extract a WebContents id defensively from an Electron event. */
export function senderIdOf(event: unknown): number | null {
  try {
    const sender = (event as { sender?: SenderLike } | null | undefined)?.sender;
    return typeof sender?.id === "number" && Number.isFinite(sender.id) ? sender.id : null;
  } catch {
    return null;
  }
}
