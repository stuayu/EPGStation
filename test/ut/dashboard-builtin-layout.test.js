'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, it } = require('node:test');
const { pathToFileURL } = require('node:url');

// クライアントの純粋モジュールを直接読む (import は型のみ。Node の型除去で実行される)
const load = (relative) => import(pathToFileURL(path.join(__dirname, '../../client/src', relative)).href);

const layoutPromise = load('components/dashboard/builtinDashboardLayout.ts');
const placementPromise = load('components/dashboard/dashboardGridPlacement.ts');
const settingsPromise = load('components/dashboard/widgets/widgetSettings.ts');

describe('dashboard builtin layout', async () => {
    const layout = await layoutPromise;
    const placement = await placementPromise;
    const settings = await settingsPromise;
    const DEVICES = ['desktop', 'tablet', 'mobile'];

    it('端末区分ごとの組み込み配置は、列数の範囲に収まり重ならない', () => {
        for (const device of DEVICES) {
            const columns = placement.DASHBOARD_GRID_COLUMNS[device];
            const placements = layout.createBuiltinDashboardPlacements(device);
            const cells = new Set();
            for (const p of placements) {
                assert.ok(p.x >= 0 && p.w >= 1 && p.x + p.w <= columns, `${device} ${p.id} exceeds columns`);
                assert.ok(p.y >= 0 && p.h >= 1, `${device} ${p.id} invalid row`);
                for (let x = p.x; x < p.x + p.w; x++) {
                    for (let y = p.y; y < p.y + p.h; y++) {
                        const key = `${x},${y}`;
                        assert.equal(cells.has(key), false, `${device} ${p.id} overlaps at ${key}`);
                        cells.add(key);
                    }
                }
            }
        }
    });

    it('組み込み配置の種別はすべて実装済みのウィジェット種別で、ID は端末内で一意', () => {
        for (const device of DEVICES) {
            const placements = layout.createBuiltinDashboardPlacements(device);
            const ids = placements.map(p => p.id);
            assert.equal(new Set(ids).size, ids.length, `${device} ids unique`);
            for (const p of placements) {
                assert.equal(settings.isDashboardWidgetKind(p.type), true, `${device} ${p.type}`);
            }
        }
    });

    it('既存ホームの機能 (視聴を再開・録画中・録画済み・予約・競合・ストレージ・録り逃し) を PC の組み込み配置が全て含む', () => {
        const types = new Set(layout.createBuiltinDashboardPlacements('desktop').map(p => p.type));
        for (const required of ['continueWatching', 'recording', 'recentRecordings', 'reserves', 'reserveConflicts', 'storage', 'missingEpisodes']) {
            assert.equal(types.has(required), true, required);
        }
    });

    it('呼び出しごとに新しい配列とオブジェクトを返す (呼び出し側の変更が既定を壊さない)', () => {
        const a = layout.createBuiltinDashboardPlacements('desktop');
        const b = layout.createBuiltinDashboardPlacements('desktop');
        assert.notEqual(a, b);
        assert.notEqual(a[0], b[0]);
        a[0].x = 99;
        assert.equal(b[0].x, 0);
    });

    it('保存形式の組み込みレイアウトは schemaVersion 1 / 各ウィジェットに settingsSchemaVersion を持つ', () => {
        for (const device of DEVICES) {
            const saved = layout.createBuiltinDashboardLayout(device);
            assert.equal(saved.schemaVersion, 1);
            assert.equal(saved.revision, 0);
            for (const w of saved.widgets) {
                assert.equal(w.settingsSchemaVersion, 1);
                if (w.type !== 'recentRecordings') assert.deepEqual(w.settings, {});
            }
        }
    });

    it('最近の録画の既定件数は端末別で、サーバーとクライアントが一致する', () => {
        const server = require('../../dist/shared/dashboard/BuiltinDashboardLayout.js');
        const expected = { desktop: 5, tablet: 4, mobile: 3 };
        for (const device of DEVICES) {
            const recent = layout.createBuiltinDashboardLayout(device).widgets.find(w => w.type === 'recentRecordings');
            const sharedRecent = server.createBuiltinDashboardLayout(device).widgets.find(w => w.type === 'recentRecordings');
            assert.equal(recent.settings.limit, expected[device]);
            assert.deepEqual(recent.settings, sharedRecent.settings);
        }
    });

    it('端末区分は画面幅で決まり、境界値は 768 / 1200 (1199 は tablet、1200 は desktop)', () => {
        assert.equal(placement.resolveDashboardDevice(1200), 'desktop');
        assert.equal(placement.resolveDashboardDevice(1199), 'tablet');
        assert.equal(placement.resolveDashboardDevice(768), 'tablet');
        assert.equal(placement.resolveDashboardDevice(767), 'mobile');
        assert.equal(placement.resolveDashboardDevice(Number.NaN), 'mobile');
    });
});
