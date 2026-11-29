#!/bin/bash
# 署名していない iOS アプリを成果物用にまとめる。
#   App.app (simulator) -> EPGStation-ios-simulator.zip (simctl install でそのまま入る)
#   App.app (device)    -> EPGStation-ios-unsigned.ipa  (実機へ入れるには利用者自身の署名が必要)
set -euo pipefail

simulator_app=${1:?Usage: ios-package.sh SIMULATOR_APP DEVICE_APP OUTPUT_DIR}
device_app=${2:?Usage: ios-package.sh SIMULATOR_APP DEVICE_APP OUTPUT_DIR}
output=${3:?Usage: ios-package.sh SIMULATOR_APP DEVICE_APP OUTPUT_DIR}

for app in "$simulator_app" "$device_app"; do
  [[ -f "$app/Info.plist" ]] || { echo "App not found: $app" >&2; exit 1; }
  [[ -f "$app/public/index.html" ]] || { echo "Web UI is missing from $app" >&2; exit 1; }
  # 署名情報や鍵を成果物へ入れない
  secrets=$(find "$app" \( -name '*.mobileprovision' -o -name '*.p12' -o -name '*.pem' -o -name '*.key' -o -name '.env*' \))
  [[ -z "$secrets" ]] || { echo "Signing or secret files found: $secrets" >&2; exit 1; }
done
platform=$(/usr/libexec/PlistBuddy -c 'Print CFBundleSupportedPlatforms:0' "$device_app/Info.plist")
[[ "$platform" == iPhoneOS ]] || { echo "Device app is built for $platform" >&2; exit 1; }
platform=$(/usr/libexec/PlistBuddy -c 'Print CFBundleSupportedPlatforms:0' "$simulator_app/Info.plist")
[[ "$platform" == iPhoneSimulator ]] || { echo "Simulator app is built for $platform" >&2; exit 1; }

mkdir -p "$output"
output=$(cd "$output" && pwd)
ditto -c -k --norsrc --keepParent "$simulator_app" "$output/EPGStation-ios-simulator.zip"
staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT
mkdir "$staging/Payload"
cp -R "$device_app" "$staging/Payload/App.app"
ditto -c -k --norsrc --keepParent "$staging/Payload" "$output/EPGStation-ios-unsigned.ipa"
(cd "$output" && shasum -a 256 EPGStation-ios-simulator.zip EPGStation-ios-unsigned.ipa > SHA256SUMS)
ls -l "$output"
