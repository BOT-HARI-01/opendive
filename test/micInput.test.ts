import { test } from "node:test";
import assert from "node:assert/strict";
import { micInputArgs, parseDshowAudioDevices, VoiceError } from "../src/voice/recorder";

const MODERN = [
  '[in#0 @ 01] "OBS Virtual Camera" (video)',
  '[in#0 @ 01]   Alternative name "@device_sw_{860BB310}\\{A3FCE0F5}"',
  '[in#0 @ 01] "Microphone (USB MIC)" (audio)',
  '[in#0 @ 01]   Alternative name "@device_cm_{33D9A762}\\wave_{A0F02808}"',
].join("\r\n");
const OLD = [
  "[dshow @ 01] DirectShow video devices",
  '[dshow @ 01]  "Cam"',
  "[dshow @ 01] DirectShow audio devices",
  '[dshow @ 01]  "Headset Mic"',
  '[dshow @ 01]     Alternative name "@device_cm_x"',
].join("\n");

test("dshow device listing is parsed for current and old ffmpeg output", () => {
  assert.deepEqual(parseDshowAudioDevices(MODERN), ["Microphone (USB MIC)"]);
  assert.deepEqual(parseDshowAudioDevices(OLD), ["Headset Mic"]);
});

test("Windows captures the first dshow microphone by default", () => {
  const list = () => ["Microphone (USB MIC)", "Line In"];
  assert.deepEqual(micInputArgs({ input: "default" }, "win32", {}, list), [
    "-f", "dshow", "-audio_buffer_size", "50", "-i", "audio=Microphone (USB MIC)",
  ]);
  assert.equal(micInputArgs({ input: "Line In" }, "win32", {}, list).at(-1), "audio=Line In");
  assert.equal(micInputArgs({}, "win32", { OPENDIVE_AUDIO_INPUT: "audio=Other" }, list).at(-1), "audio=Other");
  assert.throws(() => micInputArgs({}, "win32", {}, () => []), VoiceError);
});

test("Linux capture and explicit format overrides are unchanged", () => {
  const none = () => assert.fail("must not enumerate devices");
  assert.deepEqual(micInputArgs({}, "linux", {}, none), ["-f", "pulse", "-i", "default"]);
  assert.deepEqual(micInputArgs({}, "win32", { OPENDIVE_AUDIO_FORMAT: "lavfi", OPENDIVE_AUDIO_INPUT: "anullsrc" }, none), ["-f", "lavfi", "-i", "anullsrc"]);
});
