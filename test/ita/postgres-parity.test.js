'use strict';
// 同じデータを SQLite と PostgreSQL に入れ、読み取り結果が一致することを確かめる。
// PostgreSQL は別名や列名を小文字にするので、直し漏れはエラーにならず値の欠けになる。
// EPGSTATION_TEST_PG=postgres://user:password@host:port/database を指定したときだけ実行する
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

require('reflect-metadata');

const url = process.env.EPGSTATION_TEST_PG;
const skip = url === undefined ? 'EPGSTATION_TEST_PG が未設定' : false;

test('PostgreSQL と SQLite で読み取り結果が一致する', { skip }, async t => {
    const { Client } = require('pg');
    const { DataSource } = require('typeorm');
    const DBOperator = require('../../dist/model/db/DBOperator').default;
    const load = name => require(`../../dist/model/db/${name}`).default;
    const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {}, debug() {} } }) };
    const retry = { run: f => f() };

    // PostgreSQL 側の準備はエンティティ定義を書き換えるので、SQLite を先に作る
    const sqlite = await new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [path.join(__dirname, '../../dist/db/entities/**/*.js')],
        synchronize: true,
    }).initialize();

    const base = new URL(url);
    const database = `epgs_parity_${process.pid}`;
    const admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${database}`);
    const pgConfig = {
        dbtype: 'postgres',
        postgres: {
            host: base.hostname,
            port: Number(base.port || 5432),
            user: decodeURIComponent(base.username),
            password: decodeURIComponent(base.password),
            database,
        },
    };

    const make = (ds, config) => {
        const conf = { getConfig: () => config };
        const op = Object.create(DBOperator.prototype);
        op.config = config;
        op.getConnection = async () => ds;
        const tagDB = new (load('RecordedTagDB'))(op, retry, logger);
        return {
            ds,
            series: new (load('SeriesDB'))(op, logger),
            recorded: new (load('RecordedDB'))(op, retry, conf, tagDB, logger),
            rule: new (load('RuleDB'))(op, retry, logger),
            reserve: new (load('ReserveDB'))(op, retry, logger),
            channel: new (load('ChannelDB'))(logger, conf, op, retry),
            tsInfo: new (load('VideoFileTsInfoDB'))(op, retry),
            quality: new (load('VideoQualityInspectionDB'))(op),
            episodeWatch: new (load('EpisodeWatchStateDB'))(op),
            repair: new (load('SeriesRepairStateDB'))(op),
            syobocal: new (load('SyobocalTitleDB'))(op),
        };
    };

    const pgOperator = new DBOperator(logger, { getConfig: () => pgConfig });
    t.after(async () => {
        await sqlite.destroy();
        await pgOperator.closeConnection();
        await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
        await admin.end();
    });
    const targets = [make(sqlite, { dbtype: 'sqlite' }), make(await pgOperator.getConnection(), pgConfig)];

    const startAt = 1700000000000;
    for (const { ds } of targets) {
        // NOT NULL で既定値の無い列は、型ごとの空値で埋める
        const insert = (name, values) => {
            const filled = Object.fromEntries(
                ds
                    .getMetadata(name)
                    .columns.filter(c => !c.isNullable && c.default === undefined && !c.isGenerated)
                    .filter(c => !c.isCreateDate && !c.isUpdateDate)
                    .map(c => [
                        c.propertyName,
                        c.type === 'boolean' || c.type === Boolean
                            ? false
                            : c.type === String || /text|char/.test(String(c.type))
                              ? ''
                              : 0,
                    ]),
            );
            return ds
                .createQueryBuilder()
                .insert()
                .into(name)
                .values({ ...filled, ...values })
                .updateEntity(false)
                .execute();
        };
        await insert('Channel', { id: 10, name: 'ch', halfWidthName: 'ch', channelType: 'GR', channel: '27' });
        await insert('Series', { id: 1, title: 'S', normalizedTitle: 's', titleKana: 'え', seasonYear: 2026 });
        await insert('SeriesEpisode', { id: 1, seriesId: 1, episodeNumber: 1, title: 'ep', seasonNumber: 1 });
        for (const id of [1, 2]) {
            await insert('Recorded', {
                id,
                channelId: 10,
                startAt: startAt + id,
                endAt: startAt + id + 1,
                name: `r${id}`,
                halfWidthName: `r${id}`,
                genre1: 7,
                ruleId: 3,
            });
            await insert('VideoFile', {
                id,
                recordedId: id,
                type: 'ts',
                name: 'TS',
                filePath: `${id}.ts`,
                parentDirectoryName: 'd',
                size: 100 * id,
            });
            await insert('Thumbnail', { id, recordedId: id, filePath: `${id}.jpg` });
            await insert('RecordedSeriesLink', { recordedId: id, seriesId: 1, episodeId: 1, channelId: 10 });
        }
        await insert('VideoFileTsInfo', { videoFileId: 1, serviceName: 'svc' });
        await insert('Rule', { id: 3, updateCnt: 1, keyword: 'kw', halfWidthKeyword: 'kw' });
        await insert('Reserve', {
            id: 1,
            ruleId: 3,
            channelId: 10,
            startAt,
            endAt: startAt + 1,
            channelType: 'GR',
            shortName: 'sn',
        });
    }

    const reads = {
        findSeriesInfoByRecordedIds: d => d.series.findSeriesInfoByRecordedIds([1, 2]),
        seriesQuery: d => d.series.query({ offset: 0, limit: 10 }),
        querySummary: d => d.series.querySummary(1),
        listRecordedForSeriesIds: d => d.series.listRecordedForSeriesIds([1]),
        listSeasons: d => d.series.listSeasons(),
        findFirstAiredAtMap: d => d.series.findFirstAiredAtMap(),
        listRecorded: d => d.series.listRecorded(1),
        listChannels: d => d.series.listChannels(1),
        findThumbnailPaths: d => d.series.findThumbnailPaths([1]),
        listSeriesIdsWithLinks: d => d.series.listSeriesIdsWithLinks(),
        listLinksForCommentRepair: d => d.series.listLinksForCommentRepair(1),
        autoEncodeStatus: d => d.recorded.autoEncodeStatus(),
        findChannelList: d => d.recorded.findChannelList(),
        findGenreList: d => d.recorded.findGenreList(),
        findDlnaSeriesFolderPage: d => d.recorded.findDlnaSeriesFolderPage(0, 10),
        countDlnaSeriesFolders: d => d.recorded.countDlnaSeriesFolders(),
        findDlnaSeriesFolderTitle: d => d.recorded.findDlnaSeriesFolderTitle(1),
        findDlnaChannelFolderPage: d => d.recorded.findDlnaChannelFolderPage(0, 10),
        countDlnaChannelFolders: d => d.recorded.countDlnaChannelFolders(),
        findDlnaChannelFolderName: d => d.recorded.findDlnaChannelFolderName(10),
        findKeyword: d => d.rule.findKeyword({ limit: 10 }),
        findCandidateIdsByChannelId: d => d.rule.findCandidateIdsByChannelId(10),
        countRuleIds: d => d.reserve.countRuleIds([3], 'all'),
        findChannelTypeList: d => d.channel.findChannelTypeList(),
        findServiceNamesByRecordedIds: d => d.tsInfo.findServiceNamesByRecordedIds([1]),
        qualityCountByState: d => d.quality.countByState(),
        findHistoryRows: d => d.episodeWatch.findHistoryRows(null),
        repairCountByState: d => d.repair.countByState(),
        getLatestLastUpdate: d => d.syobocal.getLatestLastUpdate(),
    };
    const plain = value => JSON.parse(JSON.stringify(value instanceof Map ? [...value] : value) ?? 'null');

    for (const [name, read] of Object.entries(reads)) {
        await t.test(name, async () => {
            const [expected, actual] = [await read(targets[0]), await read(targets[1])];
            assert.deepEqual(plain(actual), plain(expected));
        });
    }
});
