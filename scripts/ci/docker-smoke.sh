#!/usr/bin/env bash
set -euo pipefail

image=${1:?usage: docker-smoke.sh IMAGE}
containers=()
workdir=$(mktemp -d)

# 後始末は本体の終了コードを変えない。失敗は警告として出すだけにする。
# 本体が失敗していればその終了コードをそのまま返す (cleanup の失敗で 0 に隠さない)。
cleanup() {
    local status=$?
    set +e
    if (( status != 0 )); then
        for container in "${containers[@]}"; do
            docker logs "$container" 2>&1
        done
    fi
    for container in "${containers[@]}"; do
        docker rm -f "$container" >/dev/null 2>&1
    done
    # コンテナの root が作ったファイルは runner ユーザーで消せないことがあるため、同じイメージの root で消す。
    docker run --rm --entrypoint sh -v "$workdir:/cleanup" "$image" -c 'rm -rf /cleanup/* /cleanup/.[!.]* /cleanup/..?*' >/dev/null 2>&1 \
        || echo "docker-smoke: warning: could not clean $workdir through the image" >&2
    rm -rf "$workdir" 2>/dev/null || echo "docker-smoke: warning: could not remove $workdir" >&2
    exit "$status"
}
trap cleanup EXIT

# 既存イメージと同じ root 実行を確認する。
user=$(docker image inspect --format '{{.Config.User}}' "$image")
[[ "$user" == '' || "$user" == 'root' || "$user" == '0' ]]

# 指定したコンテナを起動し、ホスト側ポートを started_port に入れる。
# サブシェル (command substitution) で呼ぶと containers の追加が失われ、後始末が漏れるため使わない。
start_container() {
    local name=$1
    shift
    containers+=("$name")
    docker run -d --name "$name" -p 127.0.0.1::8888 "$@" "$image" >/dev/null
    started_port=$(docker port "$name" 8888/tcp | head -n 1 | awk -F: '{print $NF}')
    [[ "$started_port" =~ ^[0-9]+$ ]]
}

# /api/config と / が応答するまで待ち、応答内容を検査する。label は保存名に使う。
wait_for_api() {
    local name=$1 port=$2 label=$3
    local url="http://127.0.0.1:$port"
    local ready=false i
    for ((i=0; i<180; i++)); do
        if curl -fsS "$url/api/config" -o "$workdir/$label-config.json" && curl -fsS "$url/" -o "$workdir/$label-index.html"; then
            ready=true
            break
        fi
        [[ $(docker inspect -f '{{.State.Running}}' "$name") == true ]] || break
        sleep 1
    done
    [[ "$ready" == true ]]
    node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$workdir/$label-config.json"
    grep -qi '<html' "$workdir/$label-index.html"
}

# 停止して終了コードを確認する。docker stop は SIGTERM。SIGKILL (137) はタイムアウトによる失敗。
stop_and_check() {
    local name=$1
    docker stop -t 20 "$name" >/dev/null
    local exit_code
    exit_code=$(docker inspect -f '{{.State.ExitCode}}' "$name")
    [[ "$exit_code" == 0 || "$exit_code" == 143 ]]
}

# 1. ボリュームを付けて起動する (書き込み権限と SQLite 実行も確認する)。
mkdir -p "$workdir"/{data,logs,recorded,thumbnail,drop}
args=()
for dir in data logs recorded thumbnail drop; do
    args+=(-v "$workdir/$dir:/app/$dir")
done
start_container smoke-volume "${args[@]}"
wait_for_api smoke-volume "$started_port" volume
docker exec smoke-volume node -e 'const Database = require("better-sqlite3"); const db = new Database(":memory:"); if (db.prepare("SELECT 1 AS n").get().n !== 1) process.exit(1); db.close()'
for dir in data logs recorded thumbnail drop; do
    docker exec smoke-volume sh -c 'test -w "$1" && touch "$1/.docker-smoke" && rm "$1/.docker-smoke"' sh "/app/$dir"
done
stop_and_check smoke-volume

# 2. ボリュームなしで起動する (利用者が -v を付けない初回起動の経路)。
start_container smoke-novolume
wait_for_api smoke-novolume "$started_port" novolume
stop_and_check smoke-novolume
