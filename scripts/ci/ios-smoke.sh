#!/bin/bash
set -euo pipefail

# Select an available iPhone from an installed runtime, regardless of its name/version.
select_device() {
  xcrun simctl list devices available -j | python3 -c '
import json, sys
for devices in json.load(sys.stdin)["devices"].values():
    for device in devices:
        if device.get("isAvailable") and device["name"].startswith("iPhone"):
            print(device["udid"])
            sys.exit(0)
sys.exit("No available iPhone simulator")
'
}

device=$(select_device)
boot_device() {
  echo "Using simulator $device"
  xcrun simctl boot "$device" || {
    state=$(xcrun simctl list devices -j | python3 -c 'import json,sys; u=sys.argv[1]; print(next(d["state"] for ds in json.load(sys.stdin)["devices"].values() for d in ds if d["udid"] == u))' "$device")
    [[ "$state" == Booted ]] || exit 1
  }
  xcrun simctl bootstatus "$device" -b
}

if [[ ${1:-} == --boot ]]; then
  boot_device
  exit 0
fi

app=${1:?Usage: ios-smoke.sh /path/to/App.app}
[[ -d "$app" ]] || { echo "App not found: $app" >&2; exit 1; }
bundle_id=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app/Info.plist")
boot_device
xcrun simctl install "$device" "$app"
launch=$(xcrun simctl launch "$device" "$bundle_id")
echo "$launch"
pid=${launch##*: }
[[ "$pid" =~ ^[0-9]+$ ]] || { echo "Could not determine app PID" >&2; exit 1; }
sleep 10
kill -0 "$pid" || { echo "App process $pid exited during smoke test" >&2; exit 1; }
echo "App process $pid survived for 10 seconds"
