'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, it } = require('node:test');
const { pathToFileURL } = require('node:url');

// クライアントの純粋モジュール (import を持たない .ts) を直接読む。Node の型除去で実行される
const load = async (relative) => import(pathToFileURL(path.join(__dirname, '../../client/src', relative)).href);

const settingsPromise = load('components/dashboard/widgets/widgetSettings.ts');
const placementPromise = load('components/dashboard/dashboardGridPlacement.ts');

describe('dashboard widget settings', async () => {
    const settings = await settingsPromise;
    const placement = await placementPromise;
    const KINDS = settings.DASHBOARD_WIDGET_KINDS;

    it('全種別に既定値があり、既定値は正規化しても変わらない', () => {
        for (const kind of KINDS) {
            const def = settings.defaultWidgetSettings(kind);
            assert.equal(def.kind, kind);
            assert.deepEqual(settings.normalizeWidgetSettings(kind, def), def, kind);
        }
    });

    it('全種別に項目定義があり、項目の既定値が範囲内', () => {
        for (const kind of KINDS) {
            const fields = settings.WIDGET_SETTINGS_SCHEMA[kind];
            assert.ok(Array.isArray(fields), kind);
            const def = settings.defaultWidgetSettings(kind);
            for (const field of fields) {
                const value = def[field.key];
                assert.notEqual(value, undefined, `${kind}.${field.key}`);
                if (field.type === 'number') {
                    assert.ok(value >= field.min && value <= field.max, `${kind}.${field.key}=${value}`);
                }
            }
        }
    });

    it('既定値を返すたびに新しいオブジェクトになる (共有参照で壊れない)', () => {
        const a = settings.defaultWidgetSettings('quickAccess');
        const b = settings.defaultWidgetSettings('quickAccess');
        assert.notEqual(a, b);
        assert.notEqual(a.items, b.items);
    });

    it('数値は範囲へ丸め、整数にする', () => {
        const s = settings.normalizeWidgetSettings('recentRecordings', { limit: 9999, channelId: -5, genre: 6 });
        assert.equal(s.limit, 50);
        assert.equal(s.channelId, 0);
        assert.equal(s.genre, 6);
        const f = settings.normalizeWidgetSettings('recording', { limit: 3.9 });
        assert.equal(f.limit, 3);
    });

    it('数値として扱えない値は既定値へ戻す (NaN・文字列・null)', () => {
        for (const bad of [Number.NaN, 'abc', null, undefined, Infinity]) {
            const s = settings.normalizeWidgetSettings('continueWatching', { limit: bad });
            assert.equal(s.limit, settings.defaultWidgetSettings('continueWatching').limit, String(bad));
        }
    });

    it('列挙値は許可された値だけを通し、それ以外は既定へ戻す', () => {
        assert.equal(settings.normalizeWidgetSettings('reserves', { status: 'conflict' }).status, 'conflict');
        assert.equal(settings.normalizeWidgetSettings('reserves', { status: 'drop table' }).status, 'normal');
        assert.equal(settings.normalizeWidgetSettings('onAirPrograms', { channelType: 'XX' }).channelType, 'all');
        assert.equal(settings.normalizeWidgetSettings('onAirPrograms', { channelType: 'NW' }).channelType, 'NW');
        assert.equal(settings.normalizeWidgetSettings('recentRecordings', { genre: 999 }).genre, -1);
        assert.equal(settings.normalizeWidgetSettings('section', { spacing: 'huge' }).spacing, 'normal');
    });

    it('真偽値は boolean 以外を既定へ戻す', () => {
        assert.equal(settings.normalizeWidgetSettings('recording', { showProgress: 'no' }).showProgress, true);
        assert.equal(settings.normalizeWidgetSettings('recording', { showProgress: false }).showProgress, false);
    });

    it('見出しの文字列は 60 文字までに切り、文字列以外は既定へ戻す', () => {
        const long = 'あ'.repeat(100);
        assert.equal(settings.normalizeWidgetSettings('section', { title: long }).title.length, 60);
        assert.equal(settings.normalizeWidgetSettings('section', { title: 123 }).title, '');
    });

    it('複数選択は許可された値だけを重複なく残し、配列以外は既定へ戻す', () => {
        const s = settings.normalizeWidgetSettings('quickAccess', { items: ['guide', 'guide', 'evil', 'settings'] });
        assert.deepEqual(s.items, ['guide', 'settings']);
        assert.deepEqual(settings.normalizeWidgetSettings('quickAccess', { items: 'guide' }).items, settings.defaultWidgetSettings('quickAccess').items);
        const empty = settings.normalizeWidgetSettings('systemStatus', { items: ['bogus'] });
        assert.deepEqual(empty.items, []);
    });

    it('EDCB の状況ウィジェットは件数を 1〜20 に収め、既定は 5 件', () => {
        assert.equal(settings.defaultWidgetSettings('edcbActivity').limit, 5);
        assert.equal(settings.normalizeWidgetSettings('edcbActivity', {}).limit, 5);
        assert.equal(settings.normalizeWidgetSettings('edcbActivity', { limit: 0 }).limit, 1);
        assert.equal(settings.normalizeWidgetSettings('edcbActivity', { limit: 999 }).limit, 20);
        assert.equal(settings.normalizeWidgetSettings('edcbActivity', { limit: 'x' }).limit, 5);
        assert.equal(settings.normalizeWidgetSettings('edcbActivity', { limit: 7 }).kind, 'edcbActivity');
    });

    it('注目・人気ウィジェットの条件を既定へ正規化し、シリーズ選択は実在 ID 形式だけ残す', () => {
        assert.equal(settings.normalizeWidgetSettings('featuredPrograms', { limit: 0, hours: 999 }).hours, 168);
        const ranking = settings.normalizeWidgetSettings('toruRanking', { period: 'tomorrow', sort: 'toru' });
        assert.equal(ranking.period, 'tomorrow');
        assert.equal(ranking.sort, 'toru');
        assert.equal(settings.normalizeWidgetSettings('toruRanking', {}).sort, 'toru');
        assert.equal(settings.normalizeWidgetSettings('toruRanking', { sort: 'popularity' }).sort, 'popularity');
        assert.equal(settings.normalizeWidgetSettings('toruRanking', { sort: 'startAt' }).sort, 'startAt');
        assert.deepEqual(
            settings.normalizeWidgetSettings('followedSeries', { seriesIds: [4, '5', 4, -1, 0, 6.5, 9] }).seriesIds,
            [4, 9],
        );
    });

    it('未知のキーは捨て、kind は引数の種別に固定される', () => {
        const s = settings.normalizeWidgetSettings('missingEpisodes', { limit: 2, kind: 'recording', __proto__x: 1, evil: '<script>' });
        assert.deepEqual(Object.keys(s).sort(), ['customTitle', 'kind', 'limit']);
        assert.equal(s.kind, 'missingEpisodes');
    });

    it('配列・null・プリミティブが渡されても例外にせず既定値を返す', () => {
        for (const raw of [null, undefined, 'x', 1, [1, 2], true]) {
            const s = settings.normalizeWidgetSettings('storage', raw);
            assert.deepEqual(s, settings.defaultWidgetSettings('storage'), String(raw));
        }
    });

    it('カスタムタイトルは全種別で文字列として保持し、空白除去・40 文字に収める', () => {
        for (const kind of KINDS) {
            assert.equal(settings.normalizeWidgetSettings(kind, { customTitle: '  朝の予約  ' }).customTitle, '朝の予約', kind);
            assert.equal(settings.normalizeWidgetSettings(kind, { customTitle: 'x'.repeat(80) }).customTitle.length, 40, kind);
            assert.equal(settings.normalizeWidgetSettings(kind, { customTitle: { evil: 1 } }).customTitle, '', kind);
        }
    });

    it('未知の種別は判定で弾く', () => {
        assert.equal(settings.isDashboardWidgetKind('recording'), true);
        assert.equal(settings.isDashboardWidgetKind('script'), false);
        assert.equal(settings.isDashboardWidgetKind(undefined), false);
    });

    it('グリッド配置は列数の範囲へ寄せ、保存値 (x,y,w,h) を変えない入力として扱う', () => {
        const wide = { x: 8, y: 0, w: 6, h: 2 };
        const onMobile = placement.toGridPlacement(wide, placement.DASHBOARD_GRID_COLUMNS.mobile);
        assert.equal(onMobile.columnSpan, 4);
        assert.equal(onMobile.column, 1);
        assert.equal(wide.x, 8, '入力を書き換えない');

        const onDesktop = placement.toGridPlacement(wide, placement.DASHBOARD_GRID_COLUMNS.desktop);
        // 幅 6 は 12 列に収まるので、右端を越えないよう x は 8 から 6 へ寄る
        assert.deepEqual(onDesktop, { column: 7, columnSpan: 6, row: 1, rowSpan: 2 });
    });

    it('グリッド配置は不正な数値を安全な既定へ寄せる', () => {
        const p = placement.toGridPlacement({ x: Number.NaN, y: -3, w: 0, h: Number.NaN }, 12);
        assert.deepEqual(p, { column: 1, columnSpan: 1, row: 1, rowSpan: 1 });
    });
});
