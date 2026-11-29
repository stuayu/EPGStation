#!/bin/bash
# 同じ run・同じ試行の ios job が登録したアプリを待って受け取る。前の試行の成果物は使わない。
set -euo pipefail

out=${1:?Usage: ios-wait-app.sh OUTPUT_DIR}
run="repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
for ((i = 0; i < 120; i++)); do
  # 名前は呼び出し元で変わるため末尾で見分ける (ci.yml では "ios / ios")
  job=$(gh api --paginate "$run/attempts/$GITHUB_RUN_ATTEMPT/jobs?per_page=100" --jq '.jobs[] | select(.name | endswith("/ ios")) | "\(.status) \(.conclusion) \([.steps[]? | select(.name == "Upload iOS apps") | .conclusion] | first)"')
  if [[ "$job" == *' success' ]]; then
    # 再実行では同じ名前の成果物が並ぶため、最も新しいものを選ぶ
    id=$(gh api "$run/artifacts?name=ios-apps&per_page=100" --jq '[.artifacts[] | select(.expired | not)] | sort_by(.created_at) | last | .id')
    [[ "$id" =~ ^[0-9]+$ ]] || { echo 'ios-apps artifact not found' >&2; exit 1; }
    mkdir -p "$out"
    gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$id/zip" > "$out.zip"
    ditto -x -k "$out.zip" "$out"
    (cd "$out" && shasum -a 256 -c SHA256SUMS)
    exit 0
  fi
  if [[ "$job" == completed* ]]; then
    echo "The iOS build finished without uploading the app: $job" >&2
    exit 1
  fi
  sleep 5
done
echo 'Timed out waiting for the iOS app' >&2
exit 1
