'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { verifyArtifact } = require('./artifact-verify');
const { matchesManifest } = require('./artifact-resolve');
const { BUILD_TARGETS, DOCKER_TARGETS, expectedManifest } = require('./release-expected');

/**
 * 1 OS 分の成果物を検査する。チェックサム・禁止物の検査と commit の照合は失敗 (例外) とし、
 * 期待値との不一致は再ビルドの理由として返す。
 *
 * @param {{ dir: string, label: string, sha: string, repoDir: string }} option
 * @return {{ matched: boolean, reason: string, record: object }}
 */
function checkRelease({ dir, label, sha, repoDir }) {
    verifyArtifact(dir);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'build-manifest.json'), 'utf8'));
    const d = manifest.deterministic;
    if (d.commit !== sha) throw new Error(`Manifest commit differs from the target commit: ${label}`);
    const record = { node: d.node, npm: d.npm, git: d.toolVersions?.git ?? null };
    const expected = expectedManifest({ repoDir, sha, label });
    if (!matchesManifest(manifest, expected)) return { matched: false, reason: `condition mismatch: ${label}`, record };
    return { matched: true, reason: 'matched', record };
}

/**
 * 再利用候補の Docker digest artifact の形式を検査する。不正な内容は改竄の疑いとして失敗にする。
 *
 * @param {string} root 候補 run の artifact を展開したディレクトリ
 */
function checkDockerDigests(root) {
    for (const target of DOCKER_TARGETS) {
        const file = path.join(root, `docker-digest-${target}`, 'digest.txt');
        if (!fs.existsSync(file)) throw new Error(`Missing docker digest artifact: ${target}`);
        const digest = fs.readFileSync(file, 'utf8').trim();
        if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error(`Invalid docker digest: ${target}`);
    }
}

/**
 * 候補 run の成果物を全 OS 分検査し、再利用するかを決める。
 * 1 OS でも期待値と合わなければ全体を再ビルドにする (他 OS の改竄検査は続けて行う)。
 *
 * @param {{ root: string, sha: string, repoDir: string }} option
 * @return {{ reusable: boolean, reason: string, records: object }}
 */
function decide({ root, sha, repoDir }) {
    const records = {};
    const mismatches = [];
    for (const label of Object.keys(BUILD_TARGETS)) {
        const dir = path.join(root, `release-${label}`);
        if (!fs.existsSync(dir)) return { reusable: false, reason: `missing artifact: release-${label}`, records };
        const result = checkRelease({ dir, label, sha, repoDir });
        records[label] = result.record;
        if (!result.matched) mismatches.push(result.reason);
    }
    checkDockerDigests(root);
    if (mismatches.length) return { reusable: false, reason: mismatches.join('; '), records };
    return { reusable: true, reason: 'all targets matched', records };
}

/**
 * 1 OS の成果物が期待値と完全に一致することを求める (再ビルド・再利用の両方の最終確認)。
 *
 * @param {{ dir: string, label: string, sha: string, repoDir: string }} option
 * @return {object} 記録用の値
 */
function verifyRelease(option) {
    const result = checkRelease(option);
    if (!result.matched) throw new Error(`Release artifact does not match the expected manifest: ${result.reason}`);
    return result.record;
}

/**
 * Job Summary に出す判定結果の Markdown を作る。
 *
 * @param {{ reusable: boolean, reason: string, records: object }} result
 * @return {string}
 */
function summarize(result) {
    const lines = ['### Release reuse decision', '', `- Reusable: ${result.reusable}`, `- Reason: ${result.reason}`];
    for (const [label, record] of Object.entries(result.records || {})) {
        lines.push(`- ${label}: node ${record.node}, npm ${record.npm}, ${record.git} (recorded only)`);
    }
    return `${lines.join('\n')}\n`;
}

function appendFile(envName, text) {
    if (process.env[envName]) fs.appendFileSync(process.env[envName], text);
}

if (require.main === module) {
    const [command, ...args] = process.argv.slice(2);
    try {
        if (command === 'decide' && args.length === 3) {
            const result = decide({ root: args[0], sha: args[1], repoDir: args[2] });
            appendFile('GITHUB_OUTPUT', `reusable=${result.reusable}\n`);
            appendFile('GITHUB_STEP_SUMMARY', summarize(result));
            console.log(JSON.stringify(result));
        } else if (command === 'verify' && args.length === 4) {
            const record = verifyRelease({ dir: args[0], label: args[1], sha: args[2], repoDir: args[3] });
            console.log(`Verified ${args[1]}: ${JSON.stringify(record)}`);
        } else {
            throw new Error('Usage: release-reuse.js decide <root> <sha> <repoDir> | verify <dir> <label> <sha> <repoDir>');
        }
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
module.exports = { checkRelease, checkDockerDigests, decide, verifyRelease, summarize };
