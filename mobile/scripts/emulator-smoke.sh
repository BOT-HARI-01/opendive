#!/bin/sh
set -u

apk="mobile/androidApp/build/outputs/apk/debug/androidApp-debug.apk"
package="inc.fun.opendive.debug"
activity="$package/inc.fun.opendive.MainActivity"

summary="${GITHUB_STEP_SUMMARY:-/dev/null}"

dump_state() {
    {
        echo "### Android smoke failure"
        echo ""
        echo "APK: \`$apk\`"
        echo ""
        echo '```text'
        adb devices -l 2>&1 || true
        adb shell dumpsys window 2>&1 | grep -E "mCurrentFocus|mFocusedApp" | head -5 || true
        adb shell dumpsys activity activities 2>&1 | grep -E "topResumedActivity|mResumedActivity" | head -5 || true
        adb logcat -d -t 300 -v brief 2>&1 | tail -80 || true
        echo '```'
    } >> "$summary"
}

fail() {
    echo "::error::$1"
    dump_state
    exit 1
}

echo "APK: $apk"
test -f "$apk" || fail "Debug APK not found at $apk"

echo "Installing debug APK"
adb install -r "$apk" || fail "adb install failed"

echo "Launching $activity"
adb shell am start -W -n "$activity" || fail "Activity launch failed"

sleep 3

echo "Checking process"
pid="$(adb shell pidof "$package" || true)"
echo "pid: ${pid:-none}"
test -n "$pid" || fail "Opendive process is not running after launch"

echo "Checking resumed activity"
top="$(adb shell dumpsys activity activities 2>/dev/null | grep -m1 -E 'topResumedActivity|mResumedActivity' || true)"
focus="$(adb shell dumpsys window 2>/dev/null | grep -m1 -E 'mCurrentFocus|mFocusedApp' || true)"
printf '%s\n%s\n' "$top" "$focus"
printf '%s\n%s\n' "$top" "$focus" | grep -q "$package" || fail "Opendive is not the resumed or focused activity"

echo "Checking package metadata"
adb shell dumpsys package "$package" | grep -q "versionName" || fail "Package metadata missing versionName"

if adb logcat -d -t 400 | grep -q "FATAL EXCEPTION"; then
    fail "Fatal exception found in logcat"
fi

echo "Smoke test passed"
