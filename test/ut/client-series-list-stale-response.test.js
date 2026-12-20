'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

const SERIES_VIEW = path.resolve(__dirname, '../../client/src/views/Series.vue');

/**
 * TS ソース (文字列) を CommonJS として評価する。型だけの import は transpile で消える。
 * globals は評価するコードから見える識別子 (例: window) を、呼び出しごとに閉じ込めて渡す
 */
const evaluateTs = (source, requireFn, globals = {}) => {
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            experimentalDecorators: true,
            useDefineForClassFields: false,
        },
    });
    const loaded = { exports: {} };
    const globalNames = Object.keys(globals);
    const globalValues = globalNames.map(name => globals[name]);
    new Function('require', 'module', 'exports', ...globalNames, outputText)(
        requireFn,
        loaded,
        loaded.exports,
        ...globalValues,
    );
    return loaded.exports;
};

/** 呼び出しごとに独立した localStorage の test double (Storage 互換の最小実装) */
const createLocalStorageDouble = () => {
    const store = new Map();
    return {
        getItem: key => (store.has(String(key)) ? store.get(String(key)) : null),
        setItem: (key, value) => {
            store.set(String(key), String(value));
        },
        removeItem: key => {
            store.delete(String(key));
        },
        clear: () => {
            store.clear();
        },
        key: index => Array.from(store.keys())[index] ?? null,
        get length() {
            return store.size;
        },
    };
};

const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const waitUntil = async predicate => {
    for (let i = 0; i < 400; i++) {
        if ((await predicate()) === true) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('timeout waiting for condition');
};

const seriesItem = (id, title) => ({
    id,
    title,
    origin: 'dictionary',
    recordedCount: 1,
    unwatchedCount: 0,
    totalFileSize: 0,
    hasImage: false,
    missingEpisodeCount: 0,
    duplicateEpisodeCount: 0,
    isOnAir: false,
});

/**
 * 依存をスタブにして Series.vue の <script> を読み込み、SeriesView のインスタンスを返す。
 * api.list / api.getMergeCandidates は呼び出しごとに Promise を保持し、テストが応答順を決める
 */
const createView = () => {
    const calls = { list: [], mergeLookup: [] };
    const api = {
        listSeasons: async () => [],
        list(params) {
            const d = deferred();
            calls.list.push({ params, d });
            return d.promise;
        },
        getMergeCandidates(seriesId) {
            const d = deferred();
            calls.mergeLookup.push({ seriesId, d });
            return d.promise;
        },
    };
    const snackbar = { opened: [], open(value) { this.opened.push(value); } };
    const scroll = {
        emitted: 0,
        emitDoneGetData: async () => {
            scroll.emitted += 1;
        },
    };
    const replaced = [];

    const stubs = {
        'vue-facing-decorator': {
            Component: () => target => target,
            Watch: () => (target, key, descriptor) => descriptor,
            toNative: component => component,
            Vue: class {
                $nextTick(callback) {
                    return Promise.resolve().then(callback);
                }
            },
        },
        '@/components/pagination/Pagination.vue': {},
        '@/components/titleBar/TitleBar.vue': {},
        '@/model/ModelContainer': {
            __esModule: true,
            default: {
                get: key => ({ ISeriesApiModel: api, ISnackbarState: snackbar, IScrollPositionState: scroll })[key],
            },
        },
        '@/util/SeriesDisplay': { __esModule: true, default: {} },
        '@/util/Util': {
            __esModule: true,
            default: {
                getRouteString: value => (typeof value === 'string' ? value : undefined),
                getPageNum: () => 1,
                move: async () => {},
            },
        },
        '../../../src/util/PaginationOffset': evaluateTs(
            fs.readFileSync(path.resolve(__dirname, '../../src/util/PaginationOffset.ts'), 'utf8'),
            () => {
                throw new Error('PaginationOffset has no imports');
            },
        ),
        '../../../api': {},
    };
    const requireStub = spec => {
        if (!(spec in stubs)) throw new Error(`unexpected require: ${spec}`);
        return stubs[spec];
    };

    const source = fs.readFileSync(SERIES_VIEW, 'utf8');
    const script = source.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    // ブラウザ環境の window だけを、このビューの評価スコープに閉じ込めて渡す (他テストへ漏らさない)
    const windowDouble = { localStorage: createLocalStorageDouble() };
    const SeriesView = evaluateTs(script, requireStub, { window: windowDouble }).default;
    const view = new SeriesView();
    view.$route = { path: '/series', query: {} };
    view.$router = {
        replace: async location => {
            replaced.push(location);
        },
    };
    return { view, calls, snackbar, replaced, scroll };
};

const page = (items, total) => ({ items, total });

test('遅れて届いた古い検索結果は、後から送った検索の結果を上書きしない', async () => {
    const { view, calls } = createView();

    view.keyword = '古い';
    const first = view.load();
    view.keyword = '新しい';
    view.offset = 30;
    const second = view.load();

    assert.equal(calls.list[0].params.keyword, '古い');
    assert.equal(calls.list[1].params.keyword, '新しい');
    assert.equal(calls.list[1].params.offset, 30);

    // 新しい応答は offset 30 の範囲に収まる総件数 (40 件) にしておく
    calls.list[1].d.resolve(page([seriesItem(2, '新')], 40));
    await second;
    calls.list[0].d.resolve(page([seriesItem(1, '古')], 99));
    await first;

    assert.deepEqual(
        view.items.map(x => x.id),
        [2],
        '最後に届いた古い応答で一覧を書き換えてはいけない',
    );
    assert.equal(view.total, 40);
    assert.equal(view.loading, false);
});

test('最新の要求が終わるまでは、古い要求の完了で読み込み表示を消さない', async () => {
    const { view, calls } = createView();

    const first = view.load();
    view.keyword = '新しい';
    const second = view.load();

    calls.list[0].d.resolve(page([seriesItem(1, '古')], 5));
    await first;
    assert.equal(view.loading, true, '最新の要求がまだ走っているのに読み込みを終えている');
    assert.deepEqual(view.items, [], '古い応答を表示してはいけない');

    calls.list[1].d.resolve(page([seriesItem(2, '新')], 1));
    await second;
    assert.equal(view.loading, false);
    assert.deepEqual(view.items.map(x => x.id), [2]);
});

test('古い要求が失敗しても、最新の一覧に取得失敗の通知を出さない', async t => {
    t.mock.method(console, 'error', () => {});
    const { view, calls, snackbar } = createView();

    const first = view.load();
    view.keyword = '新しい';
    const second = view.load();

    calls.list[1].d.resolve(page([seriesItem(2, '新')], 1));
    await second;
    calls.list[0].d.reject(new Error('timeout'));
    await first;

    assert.deepEqual(snackbar.opened, [], '古い要求の失敗で通知を出してはいけない');
    assert.deepEqual(view.items.map(x => x.id), [2]);
    assert.equal(view.loading, false);
});

test('最新の要求が失敗したときは通知を出し、読み込み表示を消す', async t => {
    t.mock.method(console, 'error', () => {});
    const { view, calls, snackbar } = createView();

    const first = view.load();
    view.keyword = '新しい';
    const second = view.load();

    calls.list[0].d.resolve(page([seriesItem(1, '古')], 1));
    await first;
    calls.list[1].d.reject(new Error('network'));
    await second;

    assert.equal(snackbar.opened.length, 1);
    assert.equal(snackbar.opened[0].color, 'error');
    assert.equal(view.loading, false);
    assert.deepEqual(view.items, [], '古い応答を最新の失敗後に残してはいけない');
});

test('ページ位置が総件数を超えたときは最新の応答に基づいて 1 ページ目へ戻す (古い応答では戻さない)', async () => {
    const { view, calls, replaced } = createView();

    view.offset = 60;
    const first = view.load();
    view.offset = 0;
    const second = view.load();

    calls.list[1].d.resolve(page([seriesItem(1, 'a')], 1));
    await second;
    // 古い要求は offset 60 のまま。総件数が 0 件でも、古い応答を理由に $route を書き換えてはいけない
    calls.list[0].d.resolve(page([], 0));
    await first;

    assert.equal(replaced.length, 0);
    assert.deepEqual(view.items.map(x => x.id), [1]);
});

test('ページ位置が範囲外なら最新の応答で末尾の有効ページへ置き換える', async () => {
    const { view, calls, replaced } = createView();

    view.offset = 60;
    const load = view.load();
    calls.list[0].d.resolve(page([], 10));
    await load;

    assert.equal(replaced.length, 1);
    assert.equal(replaced[0].path, '/series');
    assert.equal(replaced[0].query.page, undefined);
});

test('画面の遷移 (URL query 変化) で連続したとき、後から届いた古い応答は反映しない', async () => {
    const { view, calls } = createView();

    view.$route = { path: '/series', query: { keyword: '古い' } };
    view.onUrlChange();
    await waitUntil(() => calls.list.length === 1);

    view.$route = { path: '/series', query: { keyword: '新しい' } };
    view.onUrlChange();
    await waitUntil(() => calls.list.length === 2);

    calls.list[1].d.resolve(page([seriesItem(2, '新')], 1));
    await waitUntil(() => view.items.length === 1);
    calls.list[0].d.resolve(page([seriesItem(1, '古')], 9));
    await new Promise(resolve => setTimeout(resolve, 10));

    assert.deepEqual(view.items.map(x => x.id), [2]);
    assert.equal(view.total, 1);
    assert.equal(view.loading, false);
});

test('マージ候補のキーワード検索: 古い検索の結果は新しい検索の候補へ混ぜない', async () => {
    const { view, calls } = createView();

    view.mergeToKeyword = '古い';
    const first = view.searchMergeTarget();
    view.mergeToKeyword = '新しい';
    const second = view.searchMergeTarget();

    calls.list[1].d.resolve(page([seriesItem(20, '新')], 1));
    await second;
    calls.list[0].d.resolve(page([seriesItem(10, '古')], 1));
    await first;

    assert.deepEqual(view.mergeCandidates.map(x => x.id), [20]);
    assert.equal(view.loadingMergeCandidates, false);
});

test('マージ候補の取得: ダイアログを開き直したあと、前の回の候補で統合先を上書きしない', async () => {
    const { view, calls } = createView();
    view.items = [seriesItem(1, '選択')];
    view.selectedIds = [1];

    const firstOpen = view.openMergeDialog();
    const secondOpen = view.openMergeDialog();

    calls.mergeLookup[1].d.resolve({
        candidates: [{ seriesId: 5, title: '新', origin: 'dictionary', recordedCount: 3 }],
    });
    await secondOpen;
    calls.mergeLookup[0].d.resolve({
        candidates: [{ seriesId: 7, title: '古', origin: 'dictionary', recordedCount: 9 }],
    });
    await firstOpen;

    assert.deepEqual(view.mergeCandidates.map(x => x.id), [1, 5]);
    assert.equal(view.mergeToId, 5);
    assert.equal(view.loadingMergeCandidates, false);
});

test('マージ候補の取得 (正常系): 選択したシリーズと前方一致候補から既定の統合先を選ぶ', async () => {
    const { view, calls } = createView();
    view.items = [seriesItem(1, '選択')];
    view.selectedIds = [1];

    const open = view.openMergeDialog();
    calls.mergeLookup[0].d.resolve({
        candidates: [{ seriesId: 5, title: '辞書', origin: 'dictionary', recordedCount: 3 }],
    });
    await open;

    assert.deepEqual(view.mergeCandidates.map(x => x.id), [1, 5]);
    assert.equal(view.mergeToId, 5, '辞書起点のシリーズを既定の統合先にする');
    assert.equal(view.loadingMergeCandidates, false);
});

const settle = () => new Promise(resolve => setTimeout(resolve, 10));

test('BUG-139: nextTick 待ちの間に画面遷移が重なったら、古い遷移の一覧取得を開始しない', async () => {
    const { view, calls } = createView();

    view.$route = { path: '/series', query: { keyword: '古い' } };
    view.onUrlChange();
    // nextTick より前にさらに遷移する
    view.$route = { path: '/series', query: { keyword: '新しい' } };
    view.onUrlChange();
    await settle();

    assert.equal(calls.list.length, 1, '最新の遷移だけが一覧を取得する');
    assert.equal(calls.list[0].params.keyword, '新しい');
});

test('BUG-139: 古い遷移の一覧が後から終わっても、スクロール位置復元の完了通知を出さない', async () => {
    const { view, calls, scroll } = createView();

    view.$route = { path: '/series', query: { keyword: '古い' } };
    view.onUrlChange();
    await waitUntil(() => calls.list.length === 1);

    view.$route = { path: '/series', query: { keyword: '新しい' } };
    view.onUrlChange();
    await waitUntil(() => calls.list.length === 2);

    calls.list[0].d.resolve(page([seriesItem(1, '古')], 1));
    await settle();
    assert.equal(scroll.emitted, 0, '古い遷移の完了で置き換え後の検索結果の位置を復元してはいけない');

    calls.list[1].d.resolve(page([seriesItem(2, '新')], 1));
    await settle();
    assert.equal(scroll.emitted, 1, '最新の遷移の完了だけを通知する');
});

test('BUG-139: nextTick 前にアンマウントしたら、一覧取得を開始しない', async () => {
    const { view, calls, scroll } = createView();

    view.$route = { path: '/series', query: { keyword: 'a' } };
    view.onUrlChange();
    view.beforeUnmount();
    await settle();

    assert.equal(calls.list.length, 0);
    assert.equal(scroll.emitted, 0);
});

test('BUG-139: 進行中の一覧取得は、アンマウント後にページ位置を書き換えず items も変えない', async () => {
    const { view, calls, replaced } = createView();

    view.offset = 60;
    const load = view.load();
    view.beforeUnmount();
    calls.list[0].d.resolve(page([], 10));
    await load;

    assert.equal(replaced.length, 0, '破棄後にページ位置を書き換えてはいけない');
    assert.deepEqual(view.items, []);
    assert.equal(view.loading, false);
});

test('BUG-139: 進行中の一覧取得が失敗しても、アンマウント後は通知しない', async t => {
    t.mock.method(console, 'error', () => {});
    const { view, calls, snackbar } = createView();

    const load = view.load();
    view.beforeUnmount();
    calls.list[0].d.reject(new Error('network'));
    await load;

    assert.equal(snackbar.opened.length, 0, '破棄後に失敗通知を出してはいけない');
    assert.equal(view.loading, false);
});

test('BUG-139: アンマウント後の load() は新しい一覧要求を出さない', async () => {
    const { view, calls } = createView();

    view.beforeUnmount();
    await view.load();

    assert.equal(calls.list.length, 0);
    assert.equal(view.loading, false);
});

test('BUG-139: 画面遷移で進行中のキーワード検索の結果を統合先候補へ混ぜない', async () => {
    const { view, calls } = createView();

    view.mergeToKeyword = '検索';
    const search = view.searchMergeTarget();
    view.$route = { path: '/series', query: { keyword: '別' } };
    view.onUrlChange();
    calls.list[0].d.resolve(page([seriesItem(20, '検索結果')], 1));
    await search;

    assert.deepEqual(view.mergeCandidates, []);
    assert.equal(view.loadingMergeCandidates, false);
});

test('BUG-139: アンマウント後は、進行中のマージ候補の取得結果を反映しない', async () => {
    const { view, calls } = createView();
    view.items = [seriesItem(1, '選択')];
    view.selectedIds = [1];

    const open = view.openMergeDialog();
    view.beforeUnmount();
    calls.mergeLookup[0].d.resolve({
        candidates: [{ seriesId: 5, title: '辞書', origin: 'dictionary', recordedCount: 3 }],
    });
    await open;

    assert.deepEqual(view.mergeCandidates.map(x => x.id), [1]);
    assert.equal(view.mergeToId, null);
    assert.equal(view.loadingMergeCandidates, false);
});

test('BUG-139: 候補の取得中に利用者が選んだ統合先を、初期候補の既定値で上書きしない', async () => {
    const { view, calls } = createView();
    view.items = [seriesItem(1, '選択')];
    view.selectedIds = [1];

    const open = view.openMergeDialog();
    // 候補がまだ届く前に、利用者が選択中のシリーズを統合先に選ぶ
    view.mergeToId = 1;
    calls.mergeLookup[0].d.resolve({
        candidates: [{ seriesId: 5, title: '辞書', origin: 'dictionary', recordedCount: 3 }],
    });
    await open;

    assert.deepEqual(view.mergeCandidates.map(x => x.id), [1, 5]);
    assert.equal(view.mergeToId, 1, '利用者の選択を既定値 (辞書起点の 5) で置き換えてはいけない');
    assert.equal(view.loadingMergeCandidates, false);
});
