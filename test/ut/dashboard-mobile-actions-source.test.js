'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const builderPath = path.join(__dirname, '../../client/src/components/dashboard/builder/DashboardBuilder.vue');
const recordedPath = path.join(__dirname, '../../client/src/views/Recorded.vue');

test('狭い画面のダッシュボード操作ボタンは親幅内へ縮み、編集シートを開ける', () => {
    const builder = fs.readFileSync(builderPath, 'utf8');

    assert.match(builder, /class="mobile-action-button"[^>]*v-on:click="paletteOpen = true"/);
    assert.match(builder, /class="mobile-action-button"[^>]*v-on:click="propertiesOpen = true"/);
    assert.match(builder, /\.mobile-actions\s+width:\s*100%\s+min-width:\s*0/);
    assert.match(builder, /\.mobile-action-button\s+flex:\s*1 1 0\s+min-width:\s*0/);
});

test('シリーズ表示中のトル数順ボタンは無効で、ハンドラも URL を変更しない', () => {
    const recorded = fs.readFileSync(recordedPath, 'utf8');

    assert.match(recorded, /:disabled="isShowAsSeries"/);
    assert.match(recorded, /シリーズ表示ではトル数順を利用できません/);
    assert.match(recorded, /public toggleToruSort\(\): void \{\s*if \(this\.isShowAsSeries === true\) \{\s*return;/);
});
