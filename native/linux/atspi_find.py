#!/usr/bin/env python3
"""Find named controls through the Linux AT-SPI accessibility tree.

Usage: atspi_find.py "<query>" [limit]   (search by name)
       atspi_find.py --list [limit]      (list clickable controls for numbering)
Prints a JSON list of matches with screen-pixel extents. Apps that do not
expose accessibility simply produce no matches; callers fall back to vision.
"""
import json
import re
import sys

try:
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
except Exception as exc:  # pragma: no cover
    print(json.dumps({"ok": False, "error": str(exc)}))
    sys.exit(0)

STOP = {"the", "a", "an", "on", "in", "of", "to", "at", "for", "please", "that", "this", "it", "button", "icon", "field", "box"}
SEARCH_ROLES = {
    "push button", "toggle button", "link", "menu item", "menu", "tab", "entry", "text", "list item",
    "check box", "radio button", "combo box", "spin button", "heading", "label", "page tab", "table cell",
}
CLICKABLE = {
    "push button", "toggle button", "link", "menu item", "tab", "entry", "check box", "radio button",
    "combo box", "spin button", "page tab", "text",
}
SECRET_RE = re.compile(r"(pass(word|code)?|otp|one[- ]time|secret|token|recovery|private key|cvv|card number|seed phrase|credit card)", re.I)


def words(text):
    return [w for w in re.findall(r"[a-z0-9]+", (text or "").lower()) if w and w not in STOP]


def main():
    raw_args = sys.argv[1:]
    list_mode = bool(raw_args and raw_args[0] == "--list")
    if list_mode:
        raw_args = raw_args[1:]
    limit = 48 if list_mode else 12
    if raw_args and raw_args[-1].isdigit():
        limit = min(64, max(1, int(raw_args[-1])))
        raw_args = raw_args[:-1]
    query = " ".join(raw_args).strip()
    tokens = [] if list_mode else words(query)
    results = []
    seen = set()
    desktop = Atspi.get_desktop(0)
    budget = [9000]

    def add(node, role, name):
        try:
            ext = node.get_extents(Atspi.CoordType.SCREEN)
        except Exception:
            return
        if ext.width < 4 or ext.height < 4:
            return
        if ext.width > 3000 or ext.height > 2000:
            return
        key = (name.lower(), int(ext.x), int(ext.y), int(ext.width), int(ext.height))
        if key in seen:
            return
        seen.add(key)
        results.append({
            "name": name[:80], "role": role, "score": 0,
            "x": int(ext.x), "y": int(ext.y), "width": int(ext.width), "height": int(ext.height),
        })

    def walk(node, depth=0):
        if depth > 14 or budget[0] <= 0 or len(results) >= limit * 2:
            return
        budget[0] -= 1
        try:
            count = min(node.get_child_count(), 80)
        except Exception:
            return
        for i in range(count):
            if budget[0] <= 0 or len(results) >= limit * 2:
                return
            try:
                child = node.get_child_at_index(i)
            except Exception:
                continue
            if child is None:
                continue
            try:
                role = (child.get_role_name() or "").lower()
                name = (child.get_name() or "").strip()
            except Exception:
                role, name = "", ""
            hidden = False
            try:
                states = child.get_state_set()
                if states is not None and hasattr(Atspi, "StateType"):
                    hidden = not (
                        states.contains(Atspi.StateType.SHOWING)
                        and states.contains(Atspi.StateType.VISIBLE)
                        and states.contains(Atspi.StateType.ENABLED)
                    )
            except Exception:
                hidden = False
            if not hidden and name and not SECRET_RE.search(name):
                if list_mode:
                    if role in CLICKABLE:
                        add(child, role, name)
                elif role in SEARCH_ROLES:
                    cw = words(name)
                    if tokens and cw:
                        hit = sum(1 for t in tokens if any(t == w or (len(t) > 2 and (w.startswith(t) or t.startswith(w))) for w in cw))
                        exact = " ".join(tokens) == " ".join(cw)
                        if hit or exact:
                            score = hit * 10 + (20 if exact else 0) + (3 if role in CLICKABLE else 0)
                            before = len(results)
                            add(child, role, name)
                            if len(results) > before:
                                results[-1]["score"] = score
            walk(child, depth + 1)

    for i in range(min(desktop.get_child_count(), 40)):
        if budget[0] <= 0 or len(results) >= limit * 2:
            break
        try:
            app = desktop.get_child_at_index(i)
        except Exception:
            continue
        if app is None:
            continue
        try:
            if "gnome-shell" in (app.get_name() or "").lower():
                continue
        except Exception:
            pass
        walk(app)
    if not list_mode:
        results.sort(key=lambda r: (-r["score"], r["width"] * r["height"]))
    print(json.dumps(results[:limit]))


if __name__ == "__main__":
    main()
