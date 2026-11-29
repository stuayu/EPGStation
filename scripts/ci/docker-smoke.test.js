'use strict';
// docker-smoke.sh の終了コードと後始末を、fake の docker / curl で検証する (実 Docker は使わない)。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = path.resolve(__dirname, 'docker-smoke.sh');
const dockerStub = `#!/usr/bin/env bash
echo "docker $*" >> "$FAKE_LOG"
case "$1" in
  image) echo "" ;;
  run)
    if [[ " $* " == *" --rm "* ]]; then
      [[ -n "\${FAKE_CLEANUP_FAIL:-}" ]] && exit 1
      exit 0
    fi
    echo fake-container ;;
  port) echo "127.0.0.1:43210" ;;
  inspect)
    if [[ "$*" == *State.Running* ]]; then
      [[ -n "\${FAKE_NOT_RUNNING:-}" ]] && echo false || echo true
    else
      echo 0
    fi ;;
  exec) [[ -z "\${FAKE_EXEC_FAIL:-}" ]] || exit 1 ;;
  stop|logs|rm) ;;
esac
exit 0
`;
const curlStub = `#!/usr/bin/env bash
[[ -n "\${FAKE_API_FAIL:-}" ]] && exit 7
out=""; url=""
while (( $# )); do
  case "$1" in
    -o) out=$2; shift 2 ;;
    -*) shift ;;
    *) url=$1; shift ;;
  esac
done
if [[ "$url" == */api/config ]]; then echo '{}' > "$out"; else echo '<html></html>' > "$out"; fi
`;

function setup(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docker-smoke-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'docker'), dockerStub, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'curl'), curlStub, { mode: 0o755 });
    return { bin, log: path.join(dir, 'docker.log') };
}
function run(t, env = {}) {
    const { bin, log } = setup(t);
    const result = spawnSync('bash', [script, 'epgstation-smoke:local'], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_LOG: log, ...env },
    });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
    return { status: result.status, stderr: result.stderr, calls };
}

test('成功時は終了コード 0 で、ボリューム付きとボリュームなしの両方を起動する', t => {
    const result = run(t);
    assert.equal(result.status, 0, result.stderr);
    const starts = result.calls.filter(call => call.startsWith('docker run -d'));
    assert.equal(starts.length, 2);
    assert.ok(starts[0].includes('-v'), 'first start mounts the data directories');
    assert.ok(!starts[1].includes(' -v '), 'second start runs without any volume');
    assert.ok(result.calls.some(call => call.includes('--entrypoint sh') && call.includes(' --rm ')), 'cleanup runs through the image');
});
test('後始末が失敗しても本体が成功なら終了コードは 0 のまま', t => {
    const result = run(t, { FAKE_CLEANUP_FAIL: '1' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /warning: could not clean/);
});
test('本体が失敗したら後始末が成功しても終了コードは非 0 のまま', t => {
    const result = run(t, { FAKE_EXEC_FAIL: '1' });
    assert.equal(result.status, 1, result.stderr);
});
test('本体と後始末が両方失敗しても本体の終了コードを返す', t => {
    const result = run(t, { FAKE_EXEC_FAIL: '1', FAKE_CLEANUP_FAIL: '1' });
    assert.equal(result.status, 1, result.stderr);
});
test('コンテナが起動し続けないときは待ちを打ち切って失敗する', t => {
    const result = run(t, { FAKE_API_FAIL: '1', FAKE_NOT_RUNNING: '1' });
    assert.notEqual(result.status, 0);
});
