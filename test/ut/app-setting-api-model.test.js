'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
require('reflect-metadata');

const AppSettingApiModel = require('../../dist/model/api/config/AppSettingApiModel').default;
const { CONFIG_SCHEMA } = require('../../dist/model/config/ConfigSchema');

// AppSettingApiModel は DI コンストラクタ経由でしか作れないが、対象メソッドは
// (private 修飾でも実行時には効かない) 依存を使わない純粋な変換ロジックなので、
// コンストラクタを経由せずプロトタイプだけを借りたインスタンスで直接叩く。
function createInstance() {
    return Object.create(AppSettingApiModel.prototype);
}

const PLACEHOLDER = AppSettingApiModel.CONFIG_SECRET_PLACEHOLDER;

test('dashboard.systemLayouts は汎用 AppSetting 更新経路から変更できない', async () => {
    const model = createInstance();
    model.ensureEnabled = () => {};
    const layout = { schemaVersion: 1, revision: 0, widgets: [] };
    const version = { schemaVersion: 1, revision: 0, layouts: { desktop: layout, tablet: layout, mobile: layout }, updatedAt: 0, updatedBy: null };
    await assert.rejects(
        model.update({ dashboard: { systemLayouts: { published: version, draft: version, history: [] } } }),
        /AppSettingInvalid:dashboard.systemLayouts.*dedicated dashboard layout API/,
    );
});

test('dashboard.systemLayouts を含む AppSetting 全体の undo は専用復元経路へ誘導する', async () => {
    const model = createInstance();
    model.ensureEnabled = () => {};
    model.db = { getEntry: async () => ({ value: { systemLayouts: {} }, updatedAt: 1 }) };
    await assert.rejects(model.rollback('dashboard'), /AppSettingInvalid:dashboard.systemLayouts.*dedicated dashboard layout API/);
});

test('maskConfig: 追加バックエンドの URL は配列内の各要素で伏せる', () => {
    const m = createInstance();
    const masked = m.maskConfig({ backends: [{ id: 'a', url: 'http://user:pass@example.test' }, { id: 'b', url: 'http://other.test' }] });
    assert.deepEqual(masked.backends, [{ id: 'a', url: PLACEHOLDER }, { id: 'b', url: PLACEHOLDER }]);
});

test('設定画面には検出済みハードウェアだけを選択肢として返す', () => {
    const m = createInstance();
    m.hardwareEncoderDetector = { getAvailableIds: () => ['qsv', 'software'] };
    const schema = CONFIG_SCHEMA.find(entry => entry.key === 'hardwareEncoder');
    const fields = m.fieldsFor('hardwareEncoder', schema.fields);
    assert.deepEqual(
        fields[0].items.map(item => item.value),
        ['auto', 'qsv', 'software'],
    );
});

// -----------------------------------------------------------------------------
// 1. maskConfig() / maskConfigValue() / isConfigSecretPath() — 秘密情報マスク
//
// これが壊れると config.yml に書かれた認証情報 (DB パスワード・OAuth シークレット・
// LLM の API キー等) がそのまま Web UI (設定画面) へ露出する。もっとも事故の影響が
// 大きい箇所なので、マスクされる/されないの両方を具体的な path で固定する。
// -----------------------------------------------------------------------------

test('maskConfig: ConfigSchema の secret:true (seriesLlm.apiKey) がマスクされる', () => {
    const m = createInstance();
    const masked = m.maskConfig({ seriesLlm: { url: 'http://localhost:1234', apiKey: 'sk-xxxxxxxx' } });
    assert.equal(masked.seriesLlm.apiKey, PLACEHOLDER);
    // 隣の非秘密項目はマスクされない
    assert.equal(masked.seriesLlm.url, 'http://localhost:1234');
});

test('maskConfig: auth.clientSecret / auth.google.clientSecret がネストしていてもマスクされる', () => {
    const m = createInstance();
    const masked = m.maskConfig({
        auth: {
            clientId: 'my-client-id',
            clientSecret: 'top-secret',
            google: { clientId: 'g-id', clientSecret: 'g-secret' },
        },
    });
    assert.equal(masked.auth.clientSecret, PLACEHOLDER);
    assert.equal(masked.auth.google.clientSecret, PLACEHOLDER);
    // clientId はマスク対象外
    assert.equal(masked.auth.clientId, 'my-client-id');
    assert.equal(masked.auth.google.clientId, 'g-id');
});

test('maskConfig: mysql.password / postgres.password がマスクされる', () => {
    const m = createInstance();
    const masked = m.maskConfig({
        mysql: { host: 'localhost', password: 'my-mysql-pass' },
        postgres: { host: 'localhost', password: 'my-postgres-pass' },
    });
    assert.equal(masked.mysql.password, PLACEHOLDER);
    assert.equal(masked.postgres.password, PLACEHOLDER);
    assert.equal(masked.mysql.host, 'localhost');
});

test('maskConfig: notifications.targets[] の url は配列の全要素でマスクされる (Webhook URL 漏洩防止)', () => {
    const m = createInstance();
    const masked = m.maskConfig({
        notifications: {
            targets: [
                { name: 'discord', url: 'https://discord.com/api/webhooks/xxx', token: 'tk1' },
                { name: 'slack', url: 'https://hooks.slack.com/services/yyy' },
            ],
        },
    });
    assert.equal(masked.notifications.targets[0].url, PLACEHOLDER);
    assert.equal(masked.notifications.targets[0].token, PLACEHOLDER);
    assert.equal(masked.notifications.targets[1].url, PLACEHOLDER);
    // name はマスク対象外
    assert.equal(masked.notifications.targets[0].name, 'discord');
    assert.equal(masked.notifications.targets[1].name, 'slack');
});

test('maskConfig: どこにあっても token / apiKey / secret / password という名前のキーはマスクされる', () => {
    const m = createInstance();
    const masked = m.maskConfig({
        someFeature: {
            nested: {
                deeply: {
                    token: 'a-token',
                    apiKey: 'an-api-key',
                    secret: 'a-secret',
                    password: 'a-password',
                },
            },
        },
    });
    const leaf = masked.someFeature.nested.deeply;
    assert.equal(leaf.token, PLACEHOLDER);
    assert.equal(leaf.apiKey, PLACEHOLDER);
    assert.equal(leaf.secret, PLACEHOLDER);
    assert.equal(leaf.password, PLACEHOLDER);
});

test('maskConfig: auth.clientId はマスクされない', () => {
    const m = createInstance();
    const masked = m.maskConfig({ auth: { clientId: 'plain-client-id' } });
    assert.equal(masked.auth.clientId, 'plain-client-id');
});

test('maskConfig: seriesLlm.url はマスクされない (secret ではない項目)', () => {
    const m = createInstance();
    const masked = m.maskConfig({ seriesLlm: { url: 'http://localhost:11434' } });
    assert.equal(masked.seriesLlm.url, 'http://localhost:11434');
});

test('maskConfig: 数値 (port) はマスク判定の対象外でそのまま通る', () => {
    const m = createInstance();
    const masked = m.maskConfig({ port: 8888 });
    assert.equal(masked.port, 8888);
});

test('maskConfig: recorded[].path のような非秘密な配列項目はマスクされない', () => {
    const m = createInstance();
    const masked = m.maskConfig({ recorded: [{ name: 'recorded', path: '/mnt/recorded' }] });
    assert.deepEqual(masked.recorded, [{ name: 'recorded', path: '/mnt/recorded' }]);
});

test('maskConfig: 名前付き録画終了コマンドの本文はマスクする', () => {
    const m = createInstance();
    const masked = m.maskConfig({
        recordingFinishCommands: [{ name: 'archive', cmd: 'private-command --token abc' }],
    });

    assert.deepEqual(masked, {
        recordingFinishCommands: [{ name: 'archive', cmd: PLACEHOLDER }],
    });
});

test('maskConfig: 空文字はマスク対象キーでもそのまま (伏せ字にしない)', () => {
    const m = createInstance();
    const masked = m.maskConfig({ auth: { clientSecret: '' } });
    assert.equal(masked.auth.clientSecret, '');
});

test("maskConfig: 伏せ字は AppSettingApiModel.CONFIG_SECRET_PLACEHOLDER ('********') と一致する", () => {
    assert.equal(PLACEHOLDER, '********');
});

test('maskConfig: ConfigSchema の secret:true フラグが実際にマスクを駆動している (キー名ベースの汎用判定とは独立に効く)', () => {
    // CONFIG_SCHEMA_SECRET_PATHS は AppSettingApiModel モジュール読み込み時に一度だけ
    // CONFIG_SCHEMA から構築される。既存の secret:true エントリ (seriesLlm.apiKey) は
    // キー名が汎用マスク対象 (apiKey) と重なるため、そのテストだけでは
    // 「ConfigSchema の secret フラグ自体が使われているか」を切り分けられない。
    // そこで、汎用キー名一覧 (token/apiKey/secret/password/clientSecret) に
    // 含まれない独自パスを ConfigSchema に secret:true で追加してから
    // AppSettingApiModel を読み直し、そのパスがマスクされることで
    // ConfigSchema 側のフラグが実際に駆動源として使われていることを確認する。
    const schemaModulePath = require.resolve('../../dist/model/config/ConfigSchema');
    const appSettingModulePath = require.resolve('../../dist/model/api/config/AppSettingApiModel');
    const { CONFIG_SCHEMA } = require(schemaModulePath);

    const fakeEntry = {
        key: 'seriesLlm',
        label: 'fake for test',
        editable: 'gui',
        requiresRestart: false,
        fields: [
            {
                path: 'seriesLlm.customSecretMarkerForTest',
                label: 'fake secret field',
                type: 'string',
                secret: true,
            },
        ],
    };
    CONFIG_SCHEMA.push(fakeEntry);
    delete require.cache[appSettingModulePath];
    try {
        const ReloadedModel = require(appSettingModulePath).default;
        const m = Object.create(ReloadedModel.prototype);
        const masked = m.maskConfig({ seriesLlm: { customSecretMarkerForTest: 'plain-value-not-generic-key' } });
        assert.equal(
            masked.seriesLlm.customSecretMarkerForTest,
            ReloadedModel.CONFIG_SECRET_PLACEHOLDER,
            'ConfigSchema の secret:true を追加した独自パスがマスクされていない (ConfigSchema がマスクの駆動に使われていない疑い)',
        );
    } finally {
        CONFIG_SCHEMA.pop();
        delete require.cache[appSettingModulePath];
    }
});

// -----------------------------------------------------------------------------
// 2. stripMaskedPlaceholders() — 伏せ字のまま送り返された leaf の再帰的な削除
//
// これが効かないと、画面を一度も編集していないシークレット入力欄がそのまま
// '********' として PUT され、既存の API キー等が伏せ字の文字列そのもので
// 上書きされてしまう (実質的なシークレット喪失事故)。
// -----------------------------------------------------------------------------

test('stripMaskedPlaceholders: 伏せ字のトップレベル leaf が削除される', () => {
    const result = AppSettingApiModel.stripMaskedPlaceholders({
        seriesLlm: { apiKey: PLACEHOLDER, url: 'http://localhost' },
    });
    assert.deepEqual(result, { seriesLlm: { url: 'http://localhost' } });
});

test('stripMaskedPlaceholders: ネストした leaf も再帰的に削除される', () => {
    const result = AppSettingApiModel.stripMaskedPlaceholders({
        auth: { clientId: 'cid', google: { clientId: 'gid', clientSecret: PLACEHOLDER } },
    });
    assert.deepEqual(result, { auth: { clientId: 'cid', google: { clientId: 'gid' } } });
});

test('stripMaskedPlaceholders: 配列内の伏せ字 leaf も削除される', () => {
    const result = AppSettingApiModel.stripMaskedPlaceholders({
        notifications: {
            targets: [
                { name: 'a', url: PLACEHOLDER, token: 'kept-real-token' },
                { name: 'b', url: 'http://real-url' },
            ],
        },
    });
    assert.deepEqual(result, {
        notifications: {
            targets: [
                { name: 'a', token: 'kept-real-token' },
                { name: 'b', url: 'http://real-url' },
            ],
        },
    });
});

test('stripMaskedPlaceholders: 伏せ字でない値は残る', () => {
    const result = AppSettingApiModel.stripMaskedPlaceholders({
        port: 8888,
        recorded: [{ name: 'recorded', path: '/mnt/recorded' }],
        emptyString: '',
    });
    assert.deepEqual(result, {
        port: 8888,
        recorded: [{ name: 'recorded', path: '/mnt/recorded' }],
        emptyString: '',
    });
});

// -----------------------------------------------------------------------------
// 3. pruneLeavesEqualToFileConfig() — config.yml と同値になった overlay leaf の除去
// -----------------------------------------------------------------------------

test('pruneLeavesEqualToFileConfig: config.yml と同じ値のスカラー leaf は落ちる', () => {
    const result = AppSettingApiModel.pruneLeavesEqualToFileConfig({ port: 8888 }, { port: 8888 });
    assert.deepEqual(result, {});
});

test('pruneLeavesEqualToFileConfig: config.yml と違う値のスカラー leaf は残る', () => {
    const result = AppSettingApiModel.pruneLeavesEqualToFileConfig({ port: 9999 }, { port: 8888 });
    assert.deepEqual(result, { port: 9999 });
});

test('pruneLeavesEqualToFileConfig: ネストしたオブジェクトは leaf 単位で判定される (recording.errorRetryCount)', () => {
    const fileConfig = { recording: { errorRetryCount: 27, errorRetryIntervalMs: 60000 } };
    const overlay = { recording: { errorRetryCount: 27, errorRetryIntervalMs: 5000 } };
    const result = AppSettingApiModel.pruneLeavesEqualToFileConfig(overlay, fileConfig);
    // 同値の errorRetryCount は落ち、違う errorRetryIntervalMs だけ残る
    assert.deepEqual(result, { recording: { errorRetryIntervalMs: 5000 } });
});

test('pruneLeavesEqualToFileConfig: 配列は leaf 分解せず、config.yml と完全一致なら丸ごと落ちる', () => {
    const fileConfig = { recorded: [{ name: 'recorded', path: '/mnt/recorded' }] };
    const overlay = { recorded: [{ name: 'recorded', path: '/mnt/recorded' }] };
    const result = AppSettingApiModel.pruneLeavesEqualToFileConfig(overlay, fileConfig);
    assert.deepEqual(result, {});
});

test('pruneLeavesEqualToFileConfig: 配列は 1 要素でも違えば配列全体が残る', () => {
    const fileConfig = { recorded: [{ name: 'recorded', path: '/mnt/recorded' }] };
    const overlay = { recorded: [{ name: 'recorded', path: '/mnt/recorded-changed' }] };
    const result = AppSettingApiModel.pruneLeavesEqualToFileConfig(overlay, fileConfig);
    assert.deepEqual(result, { recorded: [{ name: 'recorded', path: '/mnt/recorded-changed' }] });
});

test('pruneLeavesEqualToFileConfig: 全 leaf が同値なら結果は空オブジェクトになる', () => {
    const fileConfig = {
        port: 8888,
        recording: { errorRetryCount: 27, errorRetryIntervalMs: 60000 },
        recorded: [{ name: 'recorded', path: '/mnt/recorded' }],
    };
    const overlay = {
        port: 8888,
        recording: { errorRetryCount: 27, errorRetryIntervalMs: 60000 },
        recorded: [{ name: 'recorded', path: '/mnt/recorded' }],
    };
    const result = AppSettingApiModel.pruneLeavesEqualToFileConfig(overlay, fileConfig);
    assert.deepEqual(result, {});
});

// -----------------------------------------------------------------------------
// 4. buildProvenance() — 出所判定 (default / file / overlay)
// -----------------------------------------------------------------------------

test('buildProvenance: overlay にある path は overlay と判定される (トップレベル)', () => {
    const m = createInstance();
    const provenance = m.buildProvenance({ port: 9999 }, {});
    assert.equal(provenance.port, 'overlay');
});

test('buildProvenance: overlay に無く生の config.yml にある path は file と判定される (トップレベル)', () => {
    const m = createInstance();
    const provenance = m.buildProvenance({}, { epgUpdateIntervalTime: 20 });
    assert.equal(provenance.epgUpdateIntervalTime, 'file');
});

test('buildProvenance: overlay にも生の config.yml にも無い path は default と判定される (トップレベル)', () => {
    const m = createInstance();
    const provenance = m.buildProvenance({}, {});
    assert.equal(provenance.mirakurunPath, 'default');
});

test('buildProvenance: ネストした fields[].path (recording.errorRetryCount) でも overlay/file/default を判定できる', () => {
    const m = createInstance();

    const provenanceOverlay = m.buildProvenance({ recording: { errorRetryCount: 5 } }, {});
    assert.equal(provenanceOverlay['recording.errorRetryCount'], 'overlay');

    const provenanceFile = m.buildProvenance({}, { recording: { errorRetryCount: 5 } });
    assert.equal(provenanceFile['recording.errorRetryCount'], 'file');

    const provenanceDefault = m.buildProvenance({}, {});
    assert.equal(provenanceDefault['recording.errorRetryCount'], 'default');
});

test('buildProvenance: overlay が優先される (overlay と file の両方に値がある場合)', () => {
    const m = createInstance();
    const provenance = m.buildProvenance({ port: 9999 }, { port: 8888 });
    assert.equal(provenance.port, 'overlay');
});

test('Torne の6項目を保存時に暗号化し、取得時は値の一部も返さない', () => {
    const m = createInstance();
    m.crypto = { encrypt: value => `encrypted:${value}` };
    const torne = Object.fromEntries(['username', 'password', 'mobileIdAuth', 'userId', 'deviceId', 'version'].map(key => [key, 'fixture']));
    const stored = m.transformSecrets({ config: { torne } }, {}, 'encrypt');
    assert.deepEqual(Object.values(stored.config.torne), Array(6).fill('encrypted:fixture'));
    const masked = m.transformSecrets(stored, null, 'mask');
    assert.deepEqual(Object.values(masked.config.torne), Array(6).fill(PLACEHOLDER));
    assert.deepEqual(m.transformSecrets(masked, stored, 'encrypt'), stored);
});

test('Gガイドの URL と key seed を暗号化し、伏せ字再送で既存値を保持する', () => {
    const m = createInstance();
    m.crypto = { encrypt: value => `encrypted:${value}` };
    const source = { config: { gGuide: {
        globeSTBAPIBaseURL: 'https://example.invalid/globe',
        roviAPIBaseURL: 'https://example.invalid/rovi',
        userKeySeed: '0123456789abcdef',
        userId: 'fake-user-id',
    } } };
    const stored = m.transformSecrets(source, {}, 'encrypt');
    assert.deepEqual(stored.config.gGuide, {
        globeSTBAPIBaseURL: 'encrypted:https://example.invalid/globe',
        roviAPIBaseURL: 'encrypted:https://example.invalid/rovi',
        userKeySeed: 'encrypted:0123456789abcdef',
        userId: 'encrypted:fake-user-id',
    });
    const masked = m.transformSecrets(stored, null, 'mask');
    assert.deepEqual(masked.config.gGuide, {
        globeSTBAPIBaseURL: PLACEHOLDER,
        roviAPIBaseURL: PLACEHOLDER,
        userKeySeed: PLACEHOLDER,
        userId: PLACEHOLDER,
    });
    // 保存済みの値があるときだけ伏せ字を残して引き継ぐ
    const returnedMask = { config: AppSettingApiModel.stripMaskedPlaceholders(masked.config, stored.config) };
    assert.deepEqual(returnedMask.config.gGuide, masked.config.gGuide);
    assert.deepEqual(m.transformSecrets(returnedMask, stored, 'encrypt'), stored);
});

test('Gガイド設定は再起動必須として公開され秘密項目をすべてマスク指定する', async () => {
    const model = createInstance();
    model.ensureEnabled = () => {};
    model.configuration = {
        getOverlay: () => ({}),
        getRawFileConfig: () => ({}),
        getConfig: () => ({}),
        getFileConfig: () => ({}),
    };
    const result = await model.getEditableConfig();
    const gGuide = result.fields.find(field => field.key === 'gGuide');
    assert.ok(gGuide);
    assert.equal(gGuide.requiresRestart, true);
    assert.deepEqual(gGuide.fields.filter(field => field.secret).map(field => field.path), [
        'gGuide.globeSTBAPIBaseURL',
        'gGuide.roviAPIBaseURL',
        'gGuide.userKeySeed',
        'gGuide.userId',
    ]);
});

test('管理設定で Torne を保存し、伏せ字の再送・認証情報の削除を扱う', async () => {
    const m = createInstance();
    let stored = {};
    const history = [];
    m.configuration = { getConfig: () => ({}), getFileConfig: () => ({ torne: { enabled: true } }) };
    m.db = {
        getAll: async () => structuredClone(stored),
        upsert: async patch => { stored = { ...stored, ...structuredClone(patch) }; },
    };
    m.history = { add: async (_key, value) => history.push(value) };
    m.crypto = { encrypt: value => `encrypted:${value}` };
    m.ipc = { appSetting: { notifyChanged() {} } };
    m.configOverlayLoader = { load: async () => {} };

    const update = await m.update({ config: { torne: { userId: 'fake-id', password: 'fake-secret' } } });
    assert.deepEqual(update.requiresRestartKeys, ['config.torne']);
    assert.deepEqual(stored.config.torne, { userId: 'encrypted:fake-id', password: 'encrypted:fake-secret' });
    assert.deepEqual(update.settings.config.torne, { userId: PLACEHOLDER, password: PLACEHOLDER });

    const unchanged = await m.update({ config: { torne: { userId: PLACEHOLDER, password: PLACEHOLDER } } });
    assert.equal(unchanged.requiresRestart, false);
    assert.deepEqual(stored.config.torne, { userId: 'encrypted:fake-id', password: 'encrypted:fake-secret' });
    assert.deepEqual(history[1].torne, stored.config.torne);
    assert.deepEqual((await m.get()).config.torne, update.settings.config.torne);

    const cleared = await m.update({ config: {} });
    assert.deepEqual(cleared.requiresRestartKeys, ['config.torne']);
    assert.equal(stored.config.torne, undefined);
});

test('管理設定で Gガイド秘密項目を保存し、伏せ字再送で値と再起動状態を保持する', async () => {
    const m = createInstance();
    let stored = {};
    const history = [];
    m.configuration = { getConfig: () => ({}), getFileConfig: () => ({}) };
    m.db = {
        getAll: async () => structuredClone(stored),
        upsert: async patch => { stored = { ...stored, ...structuredClone(patch) }; },
    };
    m.history = { add: async (_key, value) => history.push(value) };
    m.crypto = { encrypt: value => `encrypted:${value}` };
    m.ipc = { appSetting: { notifyChanged() {} } };
    m.configOverlayLoader = { load: async () => {} };

    const input = {
        globeSTBAPIBaseURL: 'https://example.invalid/globe',
        roviAPIBaseURL: 'https://example.invalid/rovi',
        userKeySeed: '0123456789abcdef0123456789abcdef01234567',
        userId: 'fake-user-id',
    };
    await assert.rejects(m.update({ config: { gGuide: { userKeySeed: 'not-hex' } } }), /40 hexadecimal digits/);
    const update = await m.update({ config: { gGuide: input } });
    assert.deepEqual(update.requiresRestartKeys, ['config.gGuide']);
    assert.deepEqual(stored.config.gGuide, Object.fromEntries(Object.entries(input).map(([key, value]) => [key, `encrypted:${value}`])));
    assert.deepEqual(update.settings.config.gGuide, Object.fromEntries(Object.keys(input).map(key => [key, PLACEHOLDER])));

    const unchanged = await m.update({ config: { gGuide: update.settings.config.gGuide } });
    assert.equal(unchanged.requiresRestart, false);
    assert.deepEqual(stored.config.gGuide, Object.fromEntries(Object.entries(input).map(([key, value]) => [key, `encrypted:${value}`])));
    assert.deepEqual(history[1].gGuide, stored.config.gGuide);
});

test('設定画面の一覧に torne (トル数) が GUI 編集可能な項目として出て、認証情報欄は秘密情報扱い', async () => {
    const model = createInstance();
    model.ensureEnabled = () => {};
    model.configuration = {
        getOverlay: () => ({}),
        getRawFileConfig: () => ({}),
        getConfig: () => ({}),
        getFileConfig: () => ({}),
    };
    const result = await model.getEditableConfig();
    const torne = result.fields.find(field => field.key === 'torne');
    assert.ok(torne, 'torne section must be returned to the settings screen');
    assert.equal(torne.editable, 'gui');
    assert.equal(torne.label, 'トル数 (Torne)');
    assert.equal(torne.customEditor, undefined);
    const paths = torne.fields.map(field => field.path);
    assert.deepEqual(paths, [
        'torne.enabled',
        'torne.username',
        'torne.password',
        'torne.mobileIdAuth',
        'torne.userId',
        'torne.deviceId',
        'torne.version',
    ]);
    assert.ok(torne.fields.filter(field => field.path !== 'torne.enabled').every(field => field.secret === true));
});

test('heavyAnalysis の実行ファイル・引数は設定 API の応答で伏せて GUI 編集から除外する', async () => {
    const model = createInstance();
    model.ensureEnabled = () => {};
    const fileConfig = {
        heavyAnalysis: {
            d1: { command: '/private/whisper-cli', args: ['-m', '/private/model.bin'] },
            d2: { command: '/private/tesseract', args: ['%INPUT%', 'stdout'] },
        },
    };
    model.configuration = {
        getOverlay: () => ({}),
        getRawFileConfig: () => fileConfig,
        getConfig: () => fileConfig,
        getFileConfig: () => fileConfig,
    };
    const result = await model.getEditableConfig();
    const section = result.fields.find(field => field.key === 'heavyAnalysis');
    assert.equal(section.editable, 'ymlOnly');
    assert.equal(section.reasonCategory, 'safety');
    assert.ok(section.fields.every(field => field.secret === true));
    assert.deepEqual(result.effective.heavyAnalysis.d1, { command: PLACEHOLDER, args: [PLACEHOLDER, PLACEHOLDER] });
    assert.deepEqual(result.effective.heavyAnalysis.d2, { command: PLACEHOLDER, args: [PLACEHOLDER, PLACEHOLDER] });
});

test('stripMaskedPlaceholders: 画面で保存済みの API キーは伏せ字のまま送り返しても引き継ぐ', () => {
    const result = AppSettingApiModel.stripMaskedPlaceholders(
        { seriesLlm: { apiKey: PLACEHOLDER }, aiAssist: { naturalSearch: { apiKey: PLACEHOLDER } } },
        { seriesLlm: { apiKey: 'enc:v2:stored' } },
    );
    assert.deepEqual(result, { seriesLlm: { apiKey: PLACEHOLDER }, aiAssist: { naturalSearch: {} } });
});
