#!/usr/bin/env python3
"""Find named controls through the Linux AT-SPI accessibility tree.

Usage: atspi_find.py "<query>" [limit]   (search by name)
       atspi_find.py --list [limit]      (list clickable controls for numbering)
       atspi_find.py --matches <window> <control> [name]
                                         (confirm a pinned control in its window)
       atspi_find.py --resolve <query> [--window <token>]
                                         (fresh find + verify in one invocation)
       atspi_find.py --apps              (list running AT-SPI applications)
       atspi_find.py --focused           (focused control + password fields with extents)
Prints a JSON list of matches with screen-pixel extents plus stable `window`
and `control` tokens. Results prefer the frontmost window's application and
tag fallback sibling-window hits with their own window token. On X11,
_NET_ACTIVE_WINDOW / _NET_WM_PID are used via python-xlib when available; on
Wayland/XWayland sessions the AT-SPI ACTIVE window-role node is preferred.
Apps that do not expose accessibility simply produce no matches; callers
fall back to vision.
"""
import hashlib
import json
import os
import re
import sys

ATSPI_IMPORT_ERROR = None
try:
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
except Exception as exc:  # pragma: no cover
    ATSPI_IMPORT_ERROR = str(exc)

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
    return [w for w in re.findall(r"[^\W_]+", (text or "").casefold()) if w and w not in STOP]


def name_matches(query, candidate):
    """Case-insensitive token/word matching like the find query path."""
    q = (query or "").strip()
    c = (candidate or "").strip()
    if not q or not c:
        return not q
    qt = words(q)
    ct = words(c)
    if not qt or not ct:
        return q.casefold() == c.casefold()
    if " ".join(qt) == " ".join(ct):
        return True
    return any(
        t == w or (len(t) > 2 and (w.startswith(t) or t.startswith(w)))
        for t in qt
        for w in ct
    )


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


def ignored_pids(extra_pid=None):
    pids = {os.getpid(), os.getppid()}
    for key in ("OPENDIVE_PID",):
        raw = (os.environ.get(key) or "").strip()
        if raw.isdigit():
            pids.add(int(raw))
    if extra_pid is not None:
        try:
            pids.add(int(extra_pid))
        except Exception:
            pass
    return pids


def is_python_pid(pid):
    if not pid:
        return False
    try:
        comm = open("/proc/%d/comm" % int(pid), "r", encoding="utf-8", errors="replace").read().strip()
        if comm.startswith("python"):
            return True
    except Exception:
        pass
    try:
        raw = open("/proc/%d/cmdline" % int(pid), "rb").read().split(b"\0", 1)[0]
        base = os.path.basename(raw.decode("utf-8", "replace")).lower()
        if base.startswith("python"):
            return True
    except Exception:
        pass
    return False


def is_ignored_pid(pid, ignored):
    if not pid:
        return False
    if int(pid) in ignored:
        return True
    return is_python_pid(pid)


def app_excluded(app, ignored):
    name = node_name(app).lower()
    if "gnome-shell" in name:
        return True
    return is_ignored_pid(node_pid(app), ignored)


def is_x11_session(wayland=False):
    """Only use X11 root properties on a real X11 session, not Wayland/XWayland."""
    if wayland:
        return False
    if os.environ.get("OPENDIVE_ATSPI_NO_X11") == "1":
        return False
    if os.environ.get("WAYLAND_DISPLAY"):
        return False
    session = (os.environ.get("XDG_SESSION_TYPE") or "").strip().lower()
    if session == "wayland":
        return False
    if session == "x11":
        return bool(os.environ.get("DISPLAY"))
    if session:
        return False
    return bool(os.environ.get("DISPLAY"))


def x11_active_window():
    """Return {'xid': int, 'pid': int} for the active X11 window, or None."""
    if not is_x11_session():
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


def find_active_atspi_window(desktop, ignored=None):
    """Active-window detection through AT-SPI ACTIVE window roles."""
    if ignored is None:
        ignored = ignored_pids()
    for i in range(min(desktop.get_child_count(), 40)):
        try:
            app = desktop.get_child_at_index(i)
        except Exception:
            continue
        if app is None or app_excluded(app, ignored):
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


def resolve_active_scope(desktop, ignored=None, wayland=False):
    """Return (app, window_node, window_token, source). app=None when unknown."""
    if ignored is None:
        ignored = ignored_pids()
    if is_x11_session(wayland):
        active = x11_active_window()
        if active and active.get("pid") and not is_ignored_pid(active["pid"], ignored):
            pid = int(active["pid"])
            for i in range(min(desktop.get_child_count(), 40)):
                try:
                    app = desktop.get_child_at_index(i)
                except Exception:
                    continue
                if app is None or app_excluded(app, ignored):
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
    app, win = find_active_atspi_window(desktop, ignored)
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


def list_apps(desktop, ignored=None):
    if ignored is None:
        ignored = ignored_pids()
    apps = []
    for i in range(min(desktop.get_child_count(), 40)):
        try:
            app = desktop.get_child_at_index(i)
        except Exception:
            continue
        if app is None or app_excluded(app, ignored):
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



def password_like(role, name):
    role_l = (role or "").casefold()
    if "password" in role_l or "passwd" in role_l or "secure" in role_l:
        return True
    return bool(SECRET_RE.search(name or ""))


def field_record(node, role, name):
    ext = node_extents(node)
    box = None
    if ext is not None:
        x, y, w, h = ext
        if 2 <= w <= 5000 and 2 <= h <= 5000:
            box = [x, y, w, h]
    return {
        "role": role,
        "name": name[:80],
        "password": password_like(role, name),
        "sensitive": password_like(role, name),
        "box": box,
    }


def focused_info(desktop, ignored=None, wayland=False):
    """Return the focused control and password-like visible fields in the active window."""
    if ignored is None:
        ignored = ignored_pids()
    scope_app, scope_win, scope_token, _source = resolve_active_scope(desktop, ignored, wayland)
    root = scope_win or scope_app
    result = {"ok": True, "focused": None, "sensitive_fields": [], "window": scope_token or ""}
    if root is None:
        return result
    budget = [NODE_BUDGET]
    focused = [None]
    fields = []
    seen = set()

    def walk(node, depth=0):
        if depth > MAX_DEPTH or budget[0] <= 0:
            return
        budget[0] -= 1
        try:
            count = min(node.get_child_count(), 120)
        except Exception:
            return
        for i in range(count):
            if budget[0] <= 0:
                return
            try:
                child = node.get_child_at_index(i)
            except Exception:
                continue
            if child is None:
                continue
            role = node_role(child)
            name = node_name(child)
            states = state_set(child)
            visible = states is None or (has_state(states, "SHOWING") and has_state(states, "VISIBLE"))
            if visible:
                is_focus = has_state(states, "FOCUSED")
                pw = password_like(role, name)
                if is_focus or pw:
                    rec = field_record(child, role, name)
                    if is_focus and focused[0] is None:
                        focused[0] = rec
                    if pw:
                        key = (rec["name"], tuple(rec["box"] or []), role)
                        if key not in seen:
                            seen.add(key)
                            fields.append(rec)
            walk(child, depth + 1)

    walk(root)
    result["focused"] = focused[0]
    result["sensitive_fields"] = fields
    return result


def run_query(
    desktop,
    op,
    query="",
    limit=None,
    match_window="",
    match_control="",
    match_name="",
    resolve_window="",
    ignored=None,
    wayland=False,
):
    """Run one find/list/matches/resolve query with a fresh active-window scope."""
    list_mode = op == "list"
    matches_mode = op == "matches"
    resolve_mode = op == "resolve"
    if ignored is None:
        ignored = ignored_pids()
    if limit is None:
        limit = 48 if list_mode else 12
    try:
        limit = min(64, max(1, int(limit)))
    except Exception:
        limit = 48 if list_mode else 12
    query = " ".join(str(query or "").split()).strip()
    tokens = [] if (list_mode or matches_mode) else words(query)
    results = []
    seen = set()
    budget = [NODE_BUDGET]
    scope_app, scope_win, scope_token, scope_source = resolve_active_scope(desktop, ignored, wayland)
    if scope_app is None:
        # No active-window signal (headless or an app without states): fall back
        # to scanning all apps, still tagging each hit with its own window token.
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

    def walk(node, window_token, depth=0, index_path="", out_list=None, stop_after_one=False):
        if out_list is None:
            out_list = results
        if depth > MAX_DEPTH or budget[0] <= 0:
            return None
        if len(out_list) >= limit * 2:
            return None
        budget[0] -= 1
        try:
            count = min(node.get_child_count(), 80)
        except Exception:
            return None
        for i in range(count):
            if budget[0] <= 0 or len(out_list) >= limit * 2:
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
            walk(child, window_token, depth + 1, seed, out_list)
        return None

    def match_walk(node, control, display_name, state, depth=0, index_path=""):
        if depth > MAX_DEPTH or budget[0] <= 0:
            return None
        budget[0] -= 1
        try:
            count = min(node.get_child_count(), 80)
        except Exception:
            return None
        for i in range(count):
            if budget[0] <= 0:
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
            if not hidden and name and not SECRET_RE.search(name) and role in SEARCH_ROLES:
                token = control_token(child, seed + "|" + role + "|" + name)
                if token == control:
                    state["token_seen"] = True
                    if not display_name or name_matches(display_name, name):
                        ext = node_extents(child)
                        if ext is not None:
                            x, y, w, h = ext
                            if 4 <= w <= 3000 and 4 <= h <= 2000:
                                return {
                                    "ok": True, "x": x, "y": y, "width": w, "height": h,
                                    "name": name[:80], "control": token,
                                }
                    elif state.get("name_mismatch") is None:
                        state["name_mismatch"] = name
            found = match_walk(child, control, display_name, state, depth + 1, seed)
            if found is not None:
                return found
        return None

    def find_window_node(desktop_obj, token):
        if token.startswith("atspi:"):
            suffix = token[len("atspi:"):]
            try:
                pid_str, _rest = suffix.split(":", 1)
                pid = int(pid_str)
            except Exception:
                return None, None, None
            if is_ignored_pid(pid, ignored):
                return None, None, "window belongs to an ignored process"
            for i in range(min(desktop_obj.get_child_count(), 40)):
                try:
                    app = desktop_obj.get_child_at_index(i)
                except Exception:
                    continue
                if app is None or app_excluded(app, ignored):
                    continue
                if node_pid(app) != pid:
                    continue
                try:
                    count = min(app.get_child_count(), 80)
                except Exception:
                    count = 0
                for j in range(count):
                    try:
                        win = app.get_child_at_index(j)
                    except Exception:
                        continue
                    if win is None or node_role(win) not in WINDOW_ROLES:
                        continue
                    if app_window_token(app, win) == token:
                        return app, win, None
                return None, None, "window no longer exists for pid %d" % pid
            return None, None, "application window not found for token"
        return None, None, "unknown window token"

    def resolve_match_window(token):
        if not token:
            return None, None, "missing window token"
        if scope_token and token == scope_token and scope_app is not None and scope_win is not None:
            return scope_app, scope_win, None
        if token.startswith("atspi:"):
            app, win, err = find_window_node(desktop, token)
            if err:
                return None, None, err
            if scope_app is not None and node_pid(scope_app) != node_pid(app):
                return None, None, "active window changed (different application)"
            return app, win, None
        if token.startswith("x11:"):
            return None, None, "active window changed"
        return None, None, "unrecognized window token"

    def verify_in_window(app, win, window_token, control, display_name):
        budget[0] = NODE_BUDGET
        state = {"token_seen": False, "name_mismatch": None}
        found = match_walk(win, control, display_name, state)
        if found is not None:
            found["window"] = window_token
            return found
        if state.get("name_mismatch") is not None:
            return {"ok": False, "error": "control token matched but name did not match the pinned control"}
        if state.get("token_seen"):
            return {"ok": False, "error": "control matched but has no valid bounds"}
        return {"ok": False, "error": "control token not found in the requested window"}

    def walk_app_windows(app, out_list, skip_node=None):
        any_window = False
        try:
            count = min(app.get_child_count(), 80)
        except Exception:
            count = 0
        for j in range(count):
            if budget[0] <= 0 or len(out_list) >= limit * 2:
                break
            try:
                child = app.get_child_at_index(j)
            except Exception:
                continue
            if child is None:
                continue
            if node_role(child) in WINDOW_ROLES:
                any_window = True
                if child is skip_node:
                    continue
                walk(child, app_window_token(app, child), 0, "", out_list)
        if not any_window:
            walk(app, app_window_token(app), 0, "", out_list)

    def scan_app(app, token, win_node=None, out_list=None, skip_active=False):
        if out_list is None:
            out_list = results
        if win_node is not None:
            if not (scope_source == "fallback" and skip_active):
                walk(win_node, token, 0, "", out_list)
            if out_list:
                return
            # Some apps expose controls in sibling dialogs/windows even when
            # the active frame is empty. Tag each fallback hit with its own
            # real window token so --matches can resolve that exact window.
            walk_app_windows(app, out_list, skip_node=win_node if skip_active else None)
        else:
            walk_app_windows(app, out_list)

    if matches_mode:
        app, win, err = resolve_match_window(match_window)
        if err:
            return {"ok": False, "error": err}
        if win is None:
            return {"ok": False, "error": "window has no accessible node"}
        if not match_control:
            return {"ok": False, "error": "missing control token"}
        return verify_in_window(app, win, match_window, match_control, match_name)

    if resolve_mode:
        target_window = resolve_window
        if target_window:
            app, win, err = resolve_match_window(target_window)
            if err:
                return {"ok": False, "error": err}
            walk(win, target_window, 0, "", results)
        elif scope_app is not None:
            scan_app(scope_app, scope_token, scope_win if scope_source != "fallback" else None, results, skip_active=True)
        else:
            for i in range(min(desktop.get_child_count(), 40)):
                if budget[0] <= 0 or len(results) >= limit * 2:
                    break
                try:
                    app = desktop.get_child_at_index(i)
                except Exception:
                    continue
                if app is None or app_excluded(app, ignored):
                    continue
                walk_app_windows(app, results)
        if not results:
            return {"ok": False, "error": 'no accessible control matched "%s" in the active window' % query}
        results.sort(key=lambda r: (-r["score"], r["width"] * r["height"]))
        best = results[0]
        app, win, err = resolve_match_window(best["window"])
        if err or win is None:
            return {"ok": False, "error": err or "window has no accessible node"}
        found = verify_in_window(app, win, best["window"], best["control"], best["name"])
        if not found.get("ok"):
            return found
        found["window"] = best["window"]
        found["control"] = best["control"]
        return found

    if scope_app is not None:
        scan_app(scope_app, scope_token, scope_win if scope_source != "fallback" else None, results, skip_active=True)
    else:
        for i in range(min(desktop.get_child_count(), 40)):
            if budget[0] <= 0 or len(results) >= limit * 2:
                break
            try:
                app = desktop.get_child_at_index(i)
            except Exception:
                continue
            if app is None or app_excluded(app, ignored):
                continue
            walk_app_windows(app, results)

    if not list_mode:
        results.sort(key=lambda r: (-r["score"], r["width"] * r["height"]))
    return results[:limit]


def serve_loop():
    """Line-delimited JSON request loop for the persistent bridge."""
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            if not isinstance(req, dict):
                raise ValueError("request must be a JSON object")
            req_id = req.get("id")
            if ATSPI_IMPORT_ERROR is not None:
                response = {"id": req_id, "ok": False, "error": ATSPI_IMPORT_ERROR}
            else:
                op = str(req.get("op") or "").strip().lower()
                ignored = ignored_pids(req.get("pid"))
                wayland = bool(req.get("wayland"))
                desktop = Atspi.get_desktop(0)
                if op == "apps":
                    response = {"id": req_id, "ok": True, "apps": list_apps(desktop, ignored)}
                elif op == "focused":
                    response = {"id": req_id, "ok": True, "match": focused_info(desktop, ignored, wayland)}
                elif op == "find":
                    hits = run_query(
                        desktop, "find", query=req.get("target") or "",
                        limit=req.get("limit"), ignored=ignored, wayland=wayland,
                    )
                    response = {"id": req_id, "ok": True, "hits": hits}
                elif op == "list":
                    hits = run_query(
                        desktop, "list", limit=req.get("limit"),
                        ignored=ignored, wayland=wayland,
                    )
                    response = {"id": req_id, "ok": True, "hits": hits}
                elif op == "matches":
                    result = run_query(
                        desktop, "matches",
                        match_window=str(req.get("window") or ""),
                        match_control=str(req.get("control") or ""),
                        match_name=str(req.get("name") or ""),
                        ignored=ignored, wayland=wayland,
                    )
                    response = {"id": req_id, "ok": bool(result.get("ok")), "match": result}
                    if not result.get("ok") and result.get("error"):
                        response["error"] = result.get("error")
                elif op == "resolve":
                    result = run_query(
                        desktop, "resolve", query=req.get("target") or "",
                        resolve_window=str(req.get("window") or ""),
                        ignored=ignored, wayland=wayland,
                    )
                    response = {"id": req_id, "ok": bool(result.get("ok")), "match": result}
                    if not result.get("ok") and result.get("error"):
                        response["error"] = result.get("error")
                else:
                    response = {"id": req_id, "ok": False, "error": "unknown op: %s" % op}
        except Exception as exc:
            response = {"id": req_id, "ok": False, "error": str(exc)}
        sys.stdout.write(json.dumps(response) + "\n")
        sys.stdout.flush()


def main():
    raw_args = sys.argv[1:]
    if raw_args and raw_args[0] == "--serve":
        serve_loop()
        return
    if ATSPI_IMPORT_ERROR is not None:
        print(json.dumps({"ok": False, "error": ATSPI_IMPORT_ERROR}))
        return
    list_mode = bool(raw_args and raw_args[0] == "--list")
    apps_mode = bool(raw_args and raw_args[0] == "--apps")
    focused_mode = bool(raw_args and raw_args[0] == "--focused")
    matches_mode = bool(raw_args and raw_args[0] == "--matches")
    resolve_mode = bool(raw_args and raw_args[0] == "--resolve")
    match_window = ""
    match_control = ""
    match_name = ""
    resolve_window = ""
    if list_mode:
        raw_args = raw_args[1:]
    elif apps_mode:
        raw_args = raw_args[1:]
    elif focused_mode:
        raw_args = raw_args[1:]
    elif matches_mode:
        raw_args = raw_args[1:]
        match_window = raw_args[0] if len(raw_args) > 0 else ""
        match_control = raw_args[1] if len(raw_args) > 1 else ""
        match_name = " ".join(raw_args[2:]).strip()
        raw_args = []
    elif resolve_mode:
        raw_args = raw_args[1:]
        filtered = []
        i = 0
        while i < len(raw_args):
            arg = raw_args[i]
            if arg == "--window" and i + 1 < len(raw_args):
                resolve_window = raw_args[i + 1]
                i += 2
                continue
            if arg.startswith("--window="):
                resolve_window = arg.split("=", 1)[1]
                i += 1
                continue
            filtered.append(arg)
            i += 1
        raw_args = filtered

    ignored = ignored_pids()
    desktop = Atspi.get_desktop(0)
    if apps_mode:
        print(json.dumps(list_apps(desktop, ignored)))
        return
    if focused_mode:
        print(json.dumps(focused_info(desktop, ignored)))
        return

    limit = 48 if list_mode else 12
    if not matches_mode and raw_args and raw_args[-1].isdigit():
        limit = min(64, max(1, int(raw_args[-1])))
        raw_args = raw_args[:-1]
    query = " ".join(raw_args).strip()
    if matches_mode:
        result = run_query(
            desktop, "matches", match_window=match_window,
            match_control=match_control, match_name=match_name,
            ignored=ignored,
        )
        print(json.dumps(result))
        return
    if resolve_mode:
        result = run_query(
            desktop, "resolve", query=query, limit=limit,
            resolve_window=resolve_window, ignored=ignored,
        )
        print(json.dumps(result))
        return
    hits = run_query(
        desktop, "list" if list_mode else "find",
        query=query, limit=limit, ignored=ignored,
    )
    print(json.dumps(hits))


if __name__ == "__main__":
    main()
