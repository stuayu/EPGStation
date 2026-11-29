#!/bin/bash
# APK が固定の鍵で署名されていることを検査する。鍵が変わると利用者は上書き更新できなくなる。
set -euo pipefail

apk=${1:?Usage: android-verify-signature.sh APK EXPECTED_SHA256}
expected=${2:?Usage: android-verify-signature.sh APK EXPECTED_SHA256}
apksigner=$(find "$ANDROID_HOME/build-tools" -name apksigner | sort -V | tail -n 1)
[[ -n "$apksigner" ]] || { echo "apksigner not found" >&2; exit 1; }
output=$("$apksigner" verify --print-certs "$apk")
actual=$(sed -nE 's/^.*certificate SHA-256 digest: ([0-9a-f]{64}).*$/\1/p' <<< "$output" | sort -u)
if [[ "$actual" != "$expected" ]]; then
  echo "APK is signed with an unexpected certificate: ${actual:-none}" >&2
  exit 1
fi
echo "Signed with the fixed certificate $actual"
