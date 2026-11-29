#!/bin/bash
# Android アプリの CI 用署名鍵を 1 回だけ作り、GitHub Actions へ登録する (リポジトリの管理者が手元で実行する)。
#
#   scripts/android-signing-setup.sh [owner/repo]
#
# 鍵とパスワードは ~/.epgstation-signing に残す。紛失するとインストール済みのアプリを更新できなくなるため、控えを取ること。
# 既に鍵があるときは作り直さず、登録だけをやり直す。
set -euo pipefail
umask 077

repo=${1:-stuayu/EPGStation}
dir="$HOME/.epgstation-signing"
keystore="$dir/epgstation-ci.p12"
mkdir -p "$dir"

if [[ ! -f "$keystore" ]]; then
  key=$(mktemp)
  trap 'rm -f "$key"' EXIT
  openssl rand -hex 24 | tr -d '\n' > "$dir/password.txt"
  openssl req -x509 -newkey rsa:3072 -sha256 -days 18250 -nodes \
    -subj "/CN=EPGStation Android CI" -keyout "$key" -out "$dir/cert.pem" 2>/dev/null
  openssl pkcs12 -export -inkey "$key" -in "$dir/cert.pem" -name epgstation \
    -passout "file:$dir/password.txt" -out "$keystore.tmp"
  mv "$keystore.tmp" "$keystore"
fi
openssl pkcs12 -in "$keystore" -passin "file:$dir/password.txt" -noout
fingerprint=$(openssl x509 -in "$dir/cert.pem" -noout -fingerprint -sha256 | sed 's/.*=//; s/://g' | tr 'A-F' 'a-f')

base64 < "$keystore" | gh secret set EPGS_ANDROID_KEYSTORE_BASE64 --repo "$repo"
gh secret set EPGS_ANDROID_KEYSTORE_PASSWORD --repo "$repo" < "$dir/password.txt"
# 証明書の指紋は公開してよい値。CI が APK の署名と照合する
gh variable set EPGS_ANDROID_CERT_SHA256 --repo "$repo" --body "$fingerprint"
echo "registered to $repo (certificate SHA-256: $fingerprint)"
echo "backup this directory: $dir"
