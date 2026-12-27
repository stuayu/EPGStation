'use strict';
// 実際の PostgreSQL が要る。EPGSTATION_TEST_PG=postgres://user:password@host:port/database を指定したときだけ実行する
// (指定した接続先に一時データベースを作って使い、終わったら消す)
const assert = require('node:assert/strict');
const test = require('node:test');

require('reflect-metadata');

const url = process.env.EPGSTATION_TEST_PG;

test(
    'PostgreSQL: 初期化と主な読み書き',
    { skip: url === undefined ? 'EPGSTATION_TEST_PG が未設定' : false },
    async t => {
        const { Client } = require('pg');
        const DBOperator = require('../../dist/model/db/DBOperator').default;
        const load = name => require(`../../dist/model/db/${name}`).default;

        const base = new URL(url);
        const database = `epgs_test_${process.pid}`;
        const admin = new Client({ connectionString: url });
        await admin.connect();
        await admin.query(`CREATE DATABASE ${database}`);

        const config = {
            dbtype: 'postgres',
            postgres: {
                host: base.hostname,
                port: Number(base.port || 5432),
                user: decodeURIComponent(base.username),
                password: decodeURIComponent(base.password),
                database,
            },
        };
        const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {}, debug() {} } }) };
        const conf = { getConfig: () => config };
        const retry = { run: f => f() };
        const op = new DBOperator(logger, conf);
        t.after(async () => {
            await op.closeConnection();
            await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
            await admin.end();
        });

        const ds = await op.getConnection();
        const programDB = new (load('ProgramDB'))(logger, conf, op, retry);
        const tagDB = new (load('RecordedTagDB'))(op, retry, logger);
        const recordedDB = new (load('RecordedDB'))(op, retry, conf, tagDB, logger);
        const reserveDB = new (load('ReserveDB'))(op, retry, logger);
        const videoFileDB = new (load('VideoFileDB'))(op, retry, logger);
        const watchDB = new (load('WatchHistoryDB'))(op);

        // NOT NULL で既定値の無い列を型ごとの空値で埋める
        const row = (name, values) => ({
            ...Object.fromEntries(
                ds
                    .getMetadata(name)
                    .columns.filter(c => !c.isNullable && c.default === undefined && !c.isGenerated && !c.isCreateDate)
                    .filter(c => !c.isUpdateDate)
                    .map(c => [
                        c.propertyName,
                        c.type === 'boolean' || c.type === Boolean
                            ? false
                            : c.type === String || /text|char/.test(String(c.type))
                              ? ''
                              : 0,
                    ]),
            ),
            ...values,
        });
        const insert = (name, values) =>
            ds.createQueryBuilder().insert().into(name).values(row(name, values)).updateEntity(false).execute();

        // 終了した番組は検索に出ないので将来の日時にする。09:30 JST の木曜日 (2026-01-01 から 520 週後)
        const startAt = Date.UTC(2026, 0, 1, 0, 30) + 520 * 7 * 86400000;
        await insert('Program', {
            id: 1,
            channelId: 10,
            startAt,
            endAt: startAt + 1800000,
            name: 'アニメ ABC',
            halfWidthName: 'アニメ ABC',
            channelType: 'GR',
            isFree: true,
        });
        await insert('Recorded', { id: 1, channelId: 10, startAt, endAt: startAt + 1, name: 'n', halfWidthName: 'n' });
        await insert('VideoFile', {
            recordedId: 1,
            type: 'ts',
            filePath: 'a.ts',
            parentDirectoryName: 'd',
            name: 'TS',
        });
        await insert('Reserve', { id: 1, channelId: 10, startAt, endAt: startAt + 1, channelType: 'GR' });

        await t.test('移行処理が適用され、定義との差は意図した追加分だけになる', async () => {
            assert.deepEqual(await ds.showMigrations(), false);
            const pending = (await ds.driver.createSchemaBuilder().log()).upQueries.map(q => q.query);
            for (const query of pending)
                // ダウンロード共有の帯域・同時接続用の列と索引、負荷共有の表は定義に無い
                assert.match(
                    query,
                    /uq_dtcp_credential_active|DROP DEFAULT|IDX_recorded_series_link_series_channel|nextpacems|activeslotcount|idx_download_share_active_slots|download_share_load_peer|typeorm_metadata|generated_column/i,
                );
            assert.equal((await ds.query('select count(*) as n from download_share_control'))[0].n, 1);
        });

        await t.test('数値の列は number で返る', async () => {
            const [list, total] = await recordedDB.findAll(
                { isHalfWidth: false, limit: 10 },
                { isNeedVideoFiles: true, isNeedThumbnails: true, isNeedsDropLog: true, isNeedTags: true },
            );
            assert.equal(total, 1);
            assert.equal(list[0].startAt, startAt);
            assert.equal(list[0].videoFiles.length, 1);
            assert.deepEqual(await recordedDB.findChannelList(), [{ cnt: 1, channelId: 10 }]);
        });

        await t.test('分単位の時間指定で番組を検索できる', async () => {
            const find = time =>
                programDB.findRule({
                    searchOption: { GR: true, name: true, description: false, keyword: 'abc', times: [time] },
                    limit: 10,
                });
            const thursday = 1 << 4;
            assert.equal(
                (await find({ week: thursday, start: 9, startMinute: 30, range: 0, rangeMinute: 1 })).length,
                1,
            );
            assert.equal(
                (await find({ week: thursday, start: 9, startMinute: 31, range: 0, rangeMinute: 30 })).length,
                0,
            );
            assert.equal((await find({ week: 1 << 3, start: 9, startMinute: 0, range: 1 })).length, 0);
        });

        await t.test('手動予約とイベントリレー予約の ID を取得できる', async () => {
            assert.deepEqual(await reserveDB.getManualIds({ hasTimeReserve: true }), [1]);
            assert.deepEqual(await reserveDB.getRuleEventRelayIds(), []);
        });

        await t.test('再生位置を上書き保存できる', async () => {
            const value = { videoFileId: 1, recordedId: 1, position: 1, duration: 2, status: 'watching', updatedAt: 1 };
            await watchDB.upsert(value);
            const saved = await watchDB.upsert({ ...value, position: 2, updatedAt: 2 });
            assert.equal(saved.position, 2);
        });

        await t.test('自動エンコードが引き継ぎ中の録画と元ファイルは削除できない', async () => {
            const [video] = await videoFileDB.findAll();
            await insert('AutoEncodeOutbox', {
                recordedId: 1,
                delivery: 'd',
                state: 'pending',
                digest: 'x',
                payload: JSON.stringify({ sourceId: video.id }),
            });
            await assert.rejects(ds.query(`delete from video_file where id = ${video.id}`), /AutoEncodeSourceHeld/);
            await assert.rejects(ds.query('delete from recorded where id = 1'), /AutoEncodeSourceHeld/);
            await ds.query("update auto_encode_outbox set state = 'retired'");
            await ds.query(`delete from video_file where id = ${video.id}`);
        });

        await t.test('有効な DTCP 資格情報は 1 件だけ', async () => {
            await insert('DtcpCredentialProfile', { isActive: true });
            await insert('DtcpCredentialProfile', { isActive: false });
            await insert('DtcpCredentialProfile', { isActive: false });
            await assert.rejects(insert('DtcpCredentialProfile', { isActive: true }), /uq_dtcp_credential_active/);
        });
        await t.test('ルールごとの予約数は camelCase の名前で返る', async () => {
            await ds.query('update reserve set ruleId = 3 where id = 1');
            assert.deepEqual(await reserveDB.countRuleIds([3], 'all'), [{ ruleId: 3, ruleIdCnt: 1 }]);
        });

        await t.test('衝突時に更新する挿入が、他の表でも動く', async () => {
            const stateDB = new (load('EpisodeWatchStateDB'))(op);
            await insert('Series', { id: 1, title: 's', normalizedTitle: 's' });
            await insert('SeriesEpisode', { id: 1, seriesId: 1 });
            const value = { episodeId: 1, userId: null, status: 'watching', now: 1 };
            await stateDB.upsertManual(value);
            assert.equal((await stateDB.upsertManual({ ...value, status: 'watched', now: 2 })).status, 'watched');
        });

        await t.test('指定した id はそのまま使い、復元の後の自動採番は衝突しない', async () => {
            const tag = id => ({ id, name: `tag${id}`, halfWidthName: `tag${id}`, color: '#000000', parentId: null });
            await tagDB.restore([tag(100), tag(200)]);
            const ids = (await ds.query('select id from recorded_tag order by id')).map(r => r.id);
            assert.deepEqual(ids, [100, 200]);
            const added = { name: 'new', halfWidthName: 'new', color: '#000000', parentId: null };
            assert.equal(await tagDB.insertOnce(added), 201);
        });
    },
);
