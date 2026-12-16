#!/usr/bin/env python3
"""Find named controls through the Linux AT-SPI accessibility tree.

Usage: atspi_find.py "<query>" [limit]   (search by name)
       atspi_find.py --list [limit]      (list clickable controls for numbering)
       atspi_find.py --matches <window> <control> <name>
                                         (confirm a control still exists in the active window)
       atspi_find.py --apps              (list running AT-SPI applications)
Prints a JSON list of matches with screen-pixel extents plus stable `window`
and `control` tokens. Results are scoped to the frontmost window's application:
X11 root properties (_NET_ACTIVE_WINDOW / _NET_WM_PID) are used via python-xlib
when available, with an AT-SPI ACTIVE window-role fallback. Apps that do not
expose accessibility simply produce no matches; callers fall back to vision.
"""
import hashlib
import json
import os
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
WINDOW_ROLES = {"window", "frame", "dialog", "alert", "file chooser"}
SECRET_RE = re.compile(r"(pass(word|code)?|otp|one[- ]time|secret|token|recovery|private key|cvv|card number|seed phrase|credit card)", re.I)
MAX_DEPTH = 14
NODE_BUDGET = 9000


def words(text):
    return [w for w in re.findall(r"[a-z0-9]+", (text or "").lower()) if w and w not in STOP]


def state_set(node):
    try:
        return node.get_state_set()
    except Exception:
        return None


def has_state(states, name):
    if states is None:
        return False
    st = getattr(Atspi, "StateType", None)
    if st is None or not hasattr(st, name):
        return False
    try:
        return bool(states.contains(getattr(st, name)))
    except Exception:
        return False


def node_path(node):
    try:
        p = node.path
        if isinstance(p, str) and p:
            return p
    except Exception:
        pass
    try:
        p = node.get_object_path()
        if isinstance(p, str) and p:
            return p
    except Exception:
        pass
    return ""


def node_pid(node):
    try:
        pid = node.get_process_id()
        return int(pid) if pid is not None else 0
    except Exception:
        return 0


def node_role(node):
    try:
        return (node.get_role_name() or "").lower()
    except Exception:
        return ""


def node_name(node):
    try:
        return (node.get_name() or "").strip()
    except Exception:
        return ""


def node_extents(node):
    try:
        ext = node.get_extents(Atspi.CoordType.SCREEN)
        return int(ext.x), int(ext.y), int(ext.width), int(ext.height)
    except Exception:
        return None


def control_token(node, fallback_seed):
    p = node_path(node)
    if p:
        return p
    return "h:" + hashlib.sha1(fallback_seed.encode("utf-8", "replace")).hexdigest()[:16]


def fallback_token(seed):
    return "h:" + hashlib.sha1(seed.encode("utf-8", "replace")).hexdigest()[:16]


def x11_active_window():
    """Return {'xid': int, 'pid': int} for the active X11 window, or None."""
    if os.environ.get("OPENDIVE_ATSPI_NO_X11") == "1":
        return None
    try:
        from Xlib import X, display
    except Exception:
        return None
    try:
        d = display.Display()
    except Exception:
        return None
    try:
        root = d.screen().root
        active_atom = d.intern_atom("_NET_ACTIVE_WINDOW")
        prop = root.get_full_property(active_atom, X.AnyPropertyType)
        if not prop or not prop.value:
            return None
        xid = int(prop.value[0])
        if not xid:
            return None
        pid = 0
        win = d.create_resource_object("window", xid)
        pid_atom = d.intern_atom("_NET_WM_PID")
        for candidate in [win] + [w for w in (win.query_tree().parent,) if w]:
            try:
                p = candidate.get_full_property(pid_atom, X.AnyPropertyType)
                if p and p.value:
                    pid = int(p.value[0])
                    break
            except Exception:
                pass
        return {"xid": xid, "pid": pid}
    except Exception:
        return None
    finally:
        try:
            d.close()
        except Exception:
            pass


def find_active_atspi_window(desktop, max_apps=40):
    """Fallback active-window detection through AT-SPI ACTIVE window roles."""
    for i in range(min(desktop.get_child_count(), max_apps)):
        try:
            app = desktop.get_child_at_index(i)
        except Exception:
            continue
        if app is None:
            continue
        try:
            app_name = (app.get_name() or "").lower()
        except Exception:
            app_name = ""
        if "gnome-shell" in app_name:
            continue
        try:
            count = min(app.get_child_count(), 80)
        except Exception:
            continue
        # Active windows are normally direct children of the application.
        for j in range(count):
            try:
                win = app.get_child_at_index(j)
            except Exception:
                continue
            if win is None:
                continue
            role = node_role(win)
            if role not in WINDOW_ROLES:
                continue
            states = state_set(win)
            if has_state(states, "ACTIVE"):
                visible = has_state(states, "VISIBLE") or has_state(states, "SHOWING")
                if visible or states is None:
                    return app, win
    return None, None


def resolve_active_scope(desktop):
    """Return (app, window_node, window_token, source). app=None when unknown."""
    active = x11_active_window()
    if active and active.get("pid"):
        pid = active["pid"]
        for i in range(min(desktop.get_child_count(), 40)):
            try:
                app = desktop.get_child_at_index(i)
            except Exception:
                continue
            if app is None:
                continue
            if node_pid(app) == pid:
                win = None
                try:
                    count = min(app.get_child_count(), 80)
                except Exception:
                    count = 0
                fallback_win = None
                for j in range(count):
                    try:
                        candidate = app.get_child_at_index(j)
                    except Exception:
                        continue
                    if candidate is None or node_role(candidate) not in WINDOW_ROLES:
                        continue
                    if fallback_win is None:
                        fallback_win = candidate
                    if has_state(state_set(candidate), "ACTIVE"):
                        win = candidate
                        break
                if win is None:
                    win = fallback_win
                token = "x11:%d:%d" % (pid, int(active["xid"]))
                return app, win, token, "x11"
    app, win = find_active_atspi_window(desktop)
    if app is not None:
        pid = node_pid(win) or node_pid(app) or 0
        path = node_path(win)
        if path:
            token = "atspi:%d:%s" % (pid, path)
        else:
            token = "atspi:%d:%s" % (pid, fallback_token(node_role(win) + "|" + node_name(win)))
        return app, win, token, "atspi"
    return None, None, "", "none"


def app_window_token(app, win=None):
    pid = node_pid(app) or 0
    if win is not None:
        path = node_path(win)
        if path:
            return "atspi:%d:%s" % (pid, path)
        return "atspi:%d:%s" % (pid, fallback_token(node_role(win) + "|" + node_name(win)))
    try:
        name = app.get_name() or ""
    except Exception:
        name = ""
    return "atspi:%d:%s" % (pid, fallback_token("app|" + name))


def list_apps(desktop):
    apps = []
    for i in range(min(desktop.get_child_count(), 40)):
        try:
            app = desktop.get_child_at_index(i)
        except Exception:
            continue
        if app is None:
            continue
        name = node_name(app)
        pid = node_pid(app)
        windows = 0
        active = False
        controls = 0
        try:
            count = min(app.get_child_count(), 80)
        except Exception:
            count = 0
        for j in range(count):
            try:
                child = app.get_child_at_index(j)
            except Exception:
                continue
            if child is None:
                continue
            if node_role(child) in WINDOW_ROLES:
                windows += 1
                if has_state(state_set(child), "ACTIVE"):
                    active = True
            try:
                controls += min(child.get_child_count(), 200)
            except Exception:
                pass
        apps.append({
            "name": name,
            "pid": pid,
            "windows": windows,
            "children": controls,
            "active": active,
            "token": app_window_token(app),
        })
    return apps


def main():
    raw_args = sys.argv[1:]
    list_mode = bool(raw_args and raw_args[0] == "--list")
    apps_mode = bool(raw_args and raw_args[0] == "--apps")
    matches_mode = bool(raw_args and raw_args[0] == "--matches")
    match_window = ""
    match_control = ""
    match_name = ""
    if list_mode:
        raw_args = raw_args[1:]
    elif apps_mode:
        raw_args = raw_args[1:]
    elif matches_mode:
        raw_args = raw_args[1:]
        match_window = raw_args[0] if len(raw_args) > 0 else ""
        match_control = raw_args[1] if len(raw_args) > 1 else ""
        match_name = " ".join(raw_args[2:]).strip()
        raw_args = []

    desktop = Atspi.get_desktop(0)
    if apps_mode:
        print(json.dumps(list_apps(desktop)))
        return

    limit = 48 if list_mode else 12
    if not matches_mode and raw_args and raw_args[-1].isdigit():
        limit = min(64, max(1, int(raw_args[-1])))
        raw_args = raw_args[:-1]
    query = " ".join(raw_args).strip()
    tokens = [] if (list_mode or matches_mode) else words(query)
    results = []
    seen = set()
    budget = [NODE_BUDGET]
    scope_app, scope_win, scope_token, scope_source = resolve_active_scope(desktop)
    if scope_app is None:
        # No active window signal (headless or an app without states): fall back
        # to the legacy all-apps scan, still tagging each hit with a window token.
        scope_source = "fallback"

    def hit_record(node, role, name, window_token):
        ext = node_extents(node)
        if ext is None:
            return None
        x, y, w, h = ext
        if w < 4 or h < 4:
            return None
        if w > 3000 or h > 2000:
            return None
        return {
            "name": name[:80], "role": role, "score": 0,
            "x": x, "y": y, "width": w, "height": h,
            "window": window_token,
        }

    def add(node, role, name, window_token, seed, out_list, dedupe=True):
        rec = hit_record(node, role, name, window_token)
        if rec is None:
            return False
        key = (rec["name"].lower(), rec["x"], rec["y"], rec["width"], rec["height"], window_token)
        if dedupe and key in seen:
            return False
        seen.add(key)
        rec["control"] = control_token(node, seed + "|" + role + "|" + name)
        out_list.append(rec)
        return True

    def walk(node, window_token, depth=0, index_path="", out_list=None, match=False, stop_after_one=False):
        if out_list is None:
            out_list = results
        if depth > MAX_DEPTH or budget[0] <= 0:
            return None
        if not match and len(out_list) >= limit * 2:
            return None
        budget[0] -= 1
        try:
            count = min(node.get_child_count(), 80)
        except Exception:
            return None
        for i in range(count):
            if budget[0] <= 0:
                return None
            if not match and len(out_list) >= limit * 2:
                return None
            try:
                child = node.get_child_at_index(i)
            except Exception:
                continue
            if child is None:
                continue
            seed = (index_path + "/" + str(i)) if index_path else str(i)
            role = node_role(child)
            name = node_name(child)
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
            if match:
                if not hidden and name and not SECRET_RE.search(name) and role in SEARCH_ROLES:
                    token = control_token(child, seed + "|" + role + "|" + name)
                    if token == match_control and name[:80] == match_name[:80]:
                        ext = node_extents(child)
                        if ext is not None:
                            x, y, w, h = ext
                            if 4 <= w <= 3000 and 4 <= h <= 2000:
                                return {"ok": True, "x": x, "y": y, "width": w, "height": h}
                found = walk(child, window_token, depth + 1, seed, out_list, match=True)
                if found is not None:
                    return found
                continue
            if not hidden and name and not SECRET_RE.search(name):
                if list_mode:
                    if role in CLICKABLE:
                        add(child, role, name, window_token, seed, out_list)
                elif role in SEARCH_ROLES:
                    cw = words(name)
                    if tokens and cw:
                        hit = sum(1 for t in tokens if any(t == w or (len(t) > 2 and (w.startswith(t) or t.startswith(w))) for w in cw))
                        exact = " ".join(tokens) == " ".join(cw)
                        if hit or exact:
                            score = hit * 10 + (20 if exact else 0) + (3 if role in CLICKABLE else 0)
                            before = len(out_list)
                            add(child, role, name, window_token, seed, out_list)
                            if len(out_list) > before:
                                out_list[-1]["score"] = score
            found = walk(child, window_token, depth + 1, seed, out_list, match=False)
            if found is not None:
                return found
        return None

    def scan_app(app, token, win_node=None, out_list=None, match=False):
        if out_list is None:
            out_list = results
        if match:
            if win_node is not None:
                return walk(win_node, token, 0, "", out_list, match=True)
            return walk(app, token, 0, "", out_list, match=True)
        if win_node is not None:
            walk(win_node, token, 0, "", out_list)
            if out_list:
                return None
            # Some apps expose controls in sibling windows even when one frame
            # is active; fall back to the app root if the active frame is empty.
            walk(app, token, 0, "", out_list)
        else:
            walk(app, token, 0, "", out_list)
        return None

    if matches_mode:
        # A control only matches when it is still in the *same* active window.
        if not scope_token or scope_token != match_window or scope_app is None:
            print(json.dumps({"ok": False, "error": "active window changed"}))
            return
        found = scan_app(scope_app, scope_token, scope_win, [], match=True)
        if found is None:
            print(json.dumps({"ok": False, "error": "control not found in active window"}))
        else:
            print(json.dumps(found))
        return

    if scope_app is not None:
        scan_app(scope_app, scope_token, scope_win if scope_source != "fallback" else None, results)
    else:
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
            win_node = None
            try:
                for j in range(min(app.get_child_count(), 80)):
                    child = app.get_child_at_index(j)
                    if child is not None and node_role(child) in WINDOW_ROLES:
                        win_node = child
                        break
            except Exception:
                pass
            token = app_window_token(app, win_node)
            scan_app(app, token, None, results)

    if not list_mode:
        results.sort(key=lambda r: (-r["score"], r["width"] * r["height"]))
    print(json.dumps(results[:limit]))


if __name__ == "__main__":
    main()
