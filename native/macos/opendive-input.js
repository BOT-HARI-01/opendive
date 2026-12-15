// Opendive macOS input bridge for JXA (osascript -l JavaScript).
// Experimental. Requires Accessibility permission for the calling app.
ObjC.import("Cocoa");
ObjC.import("CoreGraphics");

function run(argv) {
  try {
    var cmd = JSON.parse(argv[0]);
    var se = Application("System Events");
    var KV = {
      a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13,
      e: 14, r: 15, y: 16, t: 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23,
      "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, o: 31, u: 32,
      "[": 33, i: 34, p: 35, "return": 36, enter: 36, l: 37, j: 38, "'": 39, k: 40,
      ";": 41, "\\": 42, ",": 43, "/": 44, n: 45, m: 46, ".": 47, tab: 48, space: 49,
      "`": 50, backspace: 51, delete: 117, esc: 53, escape: 53,
      f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101,
      f10: 109, f11: 103, f12: 111, left: 123, right: 124, down: 125, up: 126,
      home: 115, end: 119, pageup: 116, pagedown: 121
    };
    var FLAGS = {
      ctrl: 1 << 18, control: 1 << 18, shift: 1 << 17, alt: 1 << 19, option: 1 << 19,
      super: 1 << 20, cmd: 1 << 20, command: 1 << 20
    };

    function postMouse(type, x, y, button) {
      var ev = $.CGEventCreateMouseEvent(null, type, $.CGPointMake(Math.round(x), Math.round(y)), button);
      $.CGEventPost($.kCGHIDEventTap, ev);
    }

    function buttonCodes(b) {
      if (b === "right") return [$.kCGEventRightMouseDown, $.kCGEventRightMouseUp, $.kCGMouseButtonRight];
      if (b === "middle") return [$.kCGEventOtherMouseDown, $.kCGEventOtherMouseUp, $.kCGMouseButtonCenter];
      return [$.kCGEventLeftMouseDown, $.kCGEventLeftMouseUp, $.kCGMouseButtonLeft];
    }

    function postKey(code, flags) {
      var down = $.CGEventCreateKeyboardEvent(null, code, true);
      $.CGEventSetFlags(down, flags || 0);
      $.CGEventPost($.kCGHIDEventTap, down);
      var up = $.CGEventCreateKeyboardEvent(null, code, false);
      $.CGEventSetFlags(up, flags || 0);
      $.CGEventPost($.kCGHIDEventTap, up);
    }

    var i;
    switch (cmd.cmd) {
      case "move":
        postMouse($.kCGEventMouseMoved, cmd.x, cmd.y, $.kCGMouseButtonLeft);
        break;

      case "click": {
        var bc = buttonCodes(cmd.button || "left");
        postMouse($.kCGEventMouseMoved, cmd.x, cmd.y, $.kCGMouseButtonLeft);
        delay(0.02);
        var count = Math.max(1, cmd.count || 1);
        for (i = 0; i < count; i++) {
          postMouse(bc[0], cmd.x, cmd.y, bc[2]);
          delay(0.03);
          postMouse(bc[1], cmd.x, cmd.y, bc[2]);
          if (i < count - 1) delay(0.07);
        }
        break;
      }

      case "drag": {
        var steps = 10;
        postMouse($.kCGEventMouseMoved, cmd.from_x, cmd.from_y, $.kCGMouseButtonLeft);
        delay(0.02);
        postMouse($.kCGEventLeftMouseDown, cmd.from_x, cmd.from_y, $.kCGMouseButtonLeft);
        for (i = 1; i <= steps; i++) {
          var t = i / steps;
          postMouse(
            $.kCGEventLeftMouseDragged,
            cmd.from_x + (cmd.to_x - cmd.from_x) * t,
            cmd.from_y + (cmd.to_y - cmd.from_y) * t,
            $.kCGMouseButtonLeft
          );
          delay(0.012);
        }
        postMouse($.kCGEventLeftMouseUp, cmd.to_x, cmd.to_y, $.kCGMouseButtonLeft);
        break;
      }

      case "scroll": {
        if (typeof cmd.x === "number" && typeof cmd.y === "number") {
          postMouse($.kCGEventMouseMoved, cmd.x, cmd.y, $.kCGMouseButtonLeft);
          delay(0.015);
        }
        var dy = Math.round(cmd.dy || 0) * 3;
        var dx = Math.round(cmd.dx || 0) * 3;
        if (dy !== 0 || dx !== 0) {
          var sev = $.CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitLine, 2, -dy, -dx);
          $.CGEventPost($.kCGHIDEventTap, sev);
        }
        break;
      }

      case "type":
        if (typeof cmd.text === "string" && cmd.text.length > 0) se.keystroke(cmd.text);
        break;

      case "key": {
        var keys = cmd.keys || [];
        var flags = 0;
        var mains = [];
        for (i = 0; i < keys.length; i++) {
          var k = String(keys[i]).toLowerCase();
          if (Object.prototype.hasOwnProperty.call(FLAGS, k)) flags |= FLAGS[k];
          else mains.push(k);
        }
        if (!mains.length) throw new Error("no main key in chord");
        for (i = 0; i < mains.length; i++) {
          var code = KV[mains[i]];
          if (code === undefined) {
            if (mains[i].length === 1) {
              se.keystroke(flags & FLAGS.shift ? mains[i].toUpperCase() : mains[i]);
              continue;
            }
            throw new Error("unknown key " + mains[i]);
          }
          postKey(code, flags);
        }
        break;
      }

      default:
        throw new Error("unknown command " + cmd.cmd);
    }
    return JSON.stringify({ ok: true });
  } catch (e) {
    return JSON.stringify({ ok: false, error: String(e) });
  }
}
