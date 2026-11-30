import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

function fixture(t) {
    const root = mkdtempSync(path.join(os.tmpdir(), 'epg-ai-governance-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    function put(file, content) {
        const target = path.join(root, file);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, content);
    }
    mkdirSync(path.join(root, 'tools/ai-governance'), { recursive: true });
    mkdirSync(path.join(root, '.claude/skills'), { recursive: true });
    copyFileSync(new URL('./sync.mjs', import.meta.url), path.join(root, 'tools/ai-governance/sync.mjs'));
    const skillFile = '.agents/skills/delegate-to-codex/SKILL.md';
    const headings = ['適用条件', '事前確認事項', '実装手順', '禁止事項', '典型的な失敗パターン', '検証コマンド', '完了判定', '参照ファイル'];
    const skill = '---\nname: delegate-to-codex\ndescription: 委譲の手順\n---\n\n' +
        headings.map(heading => `## ${heading}\n\n手順\n`).join('\n') + '\n[開発規約](../../../doc/development/NOTICE.md)\n';
    put(skillFile, skill);
    put('doc/development/COMMON_RULES.md', '共通規約\n');
    put('doc/development/NOTICE.md', '# 注意事項\n');
    put('.codex/agents/implementer.toml', 'model = "gpt-6-luna"\n');
    function run(mode) {
        return spawnSync(process.execPath, ['tools/ai-governance/sync.mjs', mode], { cwd: root, encoding: 'utf8' });
    }
    const generated = run('--write');
    assert.equal(generated.status, 0, generated.stderr);
    return { put, run, skillFile, skill };
}

test('生成直後は通り、共通規約とスキルの同期漏れをそれぞれ検出する', t => {
    const { put, run } = fixture(t);
    assert.equal(run('--check').status, 0);
    put('AGENTS.md', '同期漏れ');
    put('.claude/skills/delegate-to-codex/SKILL.md', '古い手順');
    const result = run('--check');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /AGENTS\.md: 正本と一致しません/);
    assert.match(result.stderr, /SKILL\.md: 正本と一致しません/);
    assert.equal(run('--write').status, 0);
    assert.equal(run('--check').status, 0);
});

test('欠けた見出し・参照切れ・古いモデル指定と検証指示を拒否する', t => {
    const { put, run, skillFile, skill } = fixture(t);
    put(skillFile, skill.replace('## 適用条件', '## 概要').replace('NOTICE.md', 'MISSING.md') + '\ngpt-6.1-sol\n');
    put('.codex/agents/implementer.toml', 'model = "gpt-6.1-sol"\ndeveloper_instructions = "テストは存在しない"\n');
    const result = run('--write');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /必須見出しがありません: 適用条件/);
    assert.match(result.stderr, /参照先が見つかりません.*MISSING\.md/);
    assert.match(result.stderr, /Luna 以外のモデルへの委譲/);
    assert.match(result.stderr, /implementer\.toml: 古い検証指示/);
});
