import * as path from 'path';
import { DataSource, DataSourceOptions, EntityManager } from 'typeorm';
import Recorded from './db/entities/Recorded';
import Reserve from './db/entities/Reserve';
import VideoFile from './db/entities/VideoFile';
import { PostgresNamingStrategy, preparePostgresEntities } from './db/PostgresSchema';
import IRecordedDB from './model/db/IRecordedDB';
import IVideoFileDB from './model/db/IVideoFileDB';
import IConfiguration from './model/IConfiguration';
import IConfigFile from './model/IConfigFile';
import ILogger from './model/ILogger';
import ILoggerModel from './model/ILoggerModel';
import IVideoUtil from './model/api/video/IVideoUtil';
import VideoUtil from './model/api/video/VideoUtil';
import HeavyAnalysisIndexJob from './model/recorded/analysis/HeavyAnalysisIndexJob';
import {
    getHeavyAnalysisBenchmarkPath,
    HeavyAnalysisKind,
    recordHeavyAnalysisBenchmark,
} from './model/recorded/analysis/HeavyAnalysisGate';
import {
    HeavyAnalysisResourceSampler,
    HeavyAnalysisResourceSample,
    SystemHeavyAnalysisResourceSampler,
} from './model/recorded/analysis/HeavyAnalysisResourceSampler';
import { isCompletedRecording } from './model/recorded/RecordingEligibility';

export interface HeavyAnalysisBenchmarkCommandResult {
    kind: HeavyAnalysisKind;
    recordedId: number;
    elapsedMs: number;
    programDurationMs: number;
    passed: boolean;
    cpuUtilizationAveragePercent?: number;
    cpuUtilizationMaxPercent?: number;
    gpuUtilizationAveragePercent?: number;
    gpuUtilizationMaxPercent?: number;
    gpuUtilizationAvailable: boolean;
    error?: string;
}

export type HeavyAnalysisReadOnlyQuery = <T>(operation: (manager: EntityManager) => Promise<T>) => Promise<T>;

export const parseHeavyAnalysisBenchmarkArgs = (args: string[]): { recordedId: number; kind: HeavyAnalysisKind } => {
    const recordedId = Number(args[0]);
    const kind = args[1];
    if (
        args.length !== 2 ||
        Number.isSafeInteger(recordedId) === false ||
        recordedId < 1 ||
        (kind !== 'd1' && kind !== 'd2')
    ) {
        throw new Error('Usage: node dist/HeavyAnalysisBenchmarkTool.js <recordedId> <d1|d2>');
    }
    return { recordedId, kind };
};

/** Build a DB connection that cannot run migrations or create schema objects. */
export const buildHeavyAnalysisReadOnlyConnectionOptions = (
    config: IConfigFile,
    appRoot: string,
): DataSourceOptions => {
    const dbRoot = path.join(appRoot, 'dist', 'db');
    const entities = [path.join(dbRoot, 'entities', '**', '*.js')];
    const subscribers = [path.join(dbRoot, 'subscribers', '**', '*.js')];
    const base = {
        synchronize: false,
        migrationsRun: false,
        logging: false,
        entities,
        subscribers,
        invalidWhereValuesBehavior: { null: 'throw', undefined: 'throw' } as const,
    };

    if (config.dbtype === 'sqlite') {
        return {
            ...base,
            type: 'better-sqlite3',
            database: path.join(appRoot, 'data', 'database.db'),
            readonly: true,
            fileMustExist: true,
        };
    }
    if (config.dbtype === 'mysql' && config.mysql !== undefined) {
        return {
            ...base,
            type: 'mysql',
            host: config.mysql.host,
            port: config.mysql.port,
            username: config.mysql.user,
            password: config.mysql.password,
            database: config.mysql.database,
            charset: config.mysql.charset ?? 'utf8mb4',
            bigNumberStrings: false,
        };
    }
    if (config.dbtype === 'postgres' && config.postgres !== undefined) {
        preparePostgresEntities(path.join(dbRoot, 'entities'));
        return {
            ...base,
            type: 'postgres',
            host: config.postgres.host,
            port: config.postgres.port,
            username: config.postgres.user,
            password: config.postgres.password,
            database: config.postgres.database,
            namingStrategy: new PostgresNamingStrategy(),
            parseInt8: true,
            installExtensions: false,
        };
    }
    throw new Error('HeavyAnalysisReadOnlyDBTypeIsNotSupported');
};

export const runHeavyAnalysisBenchmarkCommand = async (
    run: (recordedId: number, kind: HeavyAnalysisKind) => Promise<HeavyAnalysisBenchmarkCommandResult>,
    args: string[],
    output: (line: string) => void,
): Promise<number> => {
    const input = parseHeavyAnalysisBenchmarkArgs(args);
    const result = await run(input.recordedId, input.kind);
    const cpu =
        result.cpuUtilizationAveragePercent === undefined
            ? 'unavailable'
            : `${result.cpuUtilizationAveragePercent}% (max ${result.cpuUtilizationMaxPercent ?? 0}%)`;
    const gpu = result.gpuUtilizationAvailable
        ? `${result.gpuUtilizationAveragePercent ?? 0}% (max ${result.gpuUtilizationMaxPercent ?? 0}%)`
        : 'unavailable';
    output(`recordedId=${result.recordedId} kind=${result.kind}`);
    output(`elapsedMs=${result.elapsedMs} programDurationMs=${result.programDurationMs}`);
    output(`cpu=${cpu} gpu=${gpu}`);
    if (result.error !== undefined) output(`error=${result.error}`);
    output(`result=${result.passed ? 'PASS' : 'FAIL'}`);
    return result.passed ? 0 : 1;
};

export const openHeavyAnalysisReadOnlyDatabase = async (
    config: IConfigFile,
    appRoot: string,
): Promise<{
    query: HeavyAnalysisReadOnlyQuery;
    close: () => Promise<void>;
}> => {
    const options = buildHeavyAnalysisReadOnlyConnectionOptions(config, appRoot);
    const dataSource = new DataSource(options);
    await dataSource.initialize();
    return {
        query: async operation => {
            // SQLite の readonly 接続は各 statement が自動 transaction で完了する。
            // 長い Whisper/OCR 実行中に read transaction を保持して Operator の commit を妨げない。
            if (options.type === 'better-sqlite3') return operation(dataSource.manager);

            // SQL server は各 query だけ read-only transaction に閉じ、長い分析中に snapshot を保持しない。
            const runner = dataSource.createQueryRunner();
            await runner.connect();
            try {
                if (options.type === 'mysql') await runner.query('START TRANSACTION READ ONLY');
                else await runner.query('BEGIN READ ONLY');
                try {
                    return await operation(runner.manager);
                } finally {
                    await runner.query('ROLLBACK');
                }
            } finally {
                await runner.release();
            }
        },
        close: () => dataSource.destroy(),
    };
};

const makeReadOnlyModels = (
    query: HeavyAnalysisReadOnlyQuery,
): { recordedDB: IRecordedDB; videoFileDB: IVideoFileDB } => {
    // The benchmark uses only these SELECT methods; keeping the adapters narrow makes accidental writes unavailable.
    const recordedDB = {
        findId: (id: number) =>
            query(manager =>
                manager.getRepository(Recorded).findOne({
                    where: { id },
                    relations: { videoFiles: true, thumbnails: true, dropLogFile: true, tags: true },
                }),
            ),
    } as unknown as IRecordedDB;
    const videoFileDB = {
        findId: (id: number) => query(manager => manager.getRepository(VideoFile).findOneBy({ id })),
        findRecordedId: (recordedId: number) =>
            query(manager => manager.getRepository(VideoFile).find({ where: { recordedId }, order: { id: 'ASC' } })),
    } as unknown as IVideoFileDB;
    return { recordedDB, videoFileDB };
};

const boundedInteger = (value: number | undefined, fallback: number, min: number, max: number): number => {
    if (typeof value !== 'number' || Number.isFinite(value) === false) return fallback;
    return Math.max(min, Math.min(max, Math.trunc(value)));
};

export const getHeavyAnalysisBenchmarkBlockReason = (
    config: IConfigFile,
    activeRecordingCount: number,
    hasUpcomingRecording: boolean,
): string | null => {
    const heavy = config.heavyAnalysis;
    const maxActiveRecordings = boundedInteger(heavy?.maxActiveRecordings, 0, 0, 16);
    if (activeRecordingCount > maxActiveRecordings) return 'HeavyAnalysisBenchmarkRecordingIsActive';
    const guardMinutes = boundedInteger(heavy?.recordingStartGuardMinutes, 15, 0, 180);
    if (guardMinutes > 0 && hasUpcomingRecording) return 'HeavyAnalysisBenchmarkRecordingStartsSoon';
    return null;
};

export const assertHeavyAnalysisBenchmarkAdmission = async (
    config: IConfigFile,
    query: HeavyAnalysisReadOnlyQuery,
): Promise<void> => {
    const activeRecordingCount = await query(manager => manager.getRepository(Recorded).countBy({ isRecording: true }));
    const guardMinutes = boundedInteger(config.heavyAnalysis?.recordingStartGuardMinutes, 15, 0, 180);
    let hasUpcomingRecording = false;
    if (guardMinutes > 0) {
        const now = Date.now();
        hasUpcomingRecording =
            (await query(manager =>
                manager
                    .getRepository(Reserve)
                    .createQueryBuilder('reserve')
                    .where('reserve.endAt >= :now', { now })
                    .andWhere('reserve.startAt < :endAt', { endAt: now + guardMinutes * 60 * 1000 })
                    .andWhere('reserve.isSkip = :isSkip', { isSkip: false })
                    .andWhere('reserve.isConflict = :isConflict', { isConflict: false })
                    .andWhere('reserve.isOverlap = :isOverlap', { isOverlap: false })
                    .getOne(),
            )) !== null;
    }
    const reason = getHeavyAnalysisBenchmarkBlockReason(config, activeRecordingCount, hasUpcomingRecording);
    if (reason !== null) throw new Error(reason);
};

const makeLogger = (): ILogger => {
    const noop = {
        debug: () => {},
        info: () => {},
        warn: () => {},
        error: () => {},
        fatal: () => {},
    } as unknown as ILogger['system'];
    return { system: noop, access: noop, stream: noop, encode: noop };
};

const summarize = (values: number[]): { average?: number; max?: number } =>
    values.length === 0
        ? {}
        : {
              average: Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100,
              max: Math.max(...values),
          };

export const executeHeavyAnalysisBenchmark = async (
    config: IConfigFile,
    kind: HeavyAnalysisKind,
    recordedId: number,
    programDurationMs: number,
    runTask: () => Promise<unknown>,
    sampler: HeavyAnalysisResourceSampler = new SystemHeavyAnalysisResourceSampler(),
    filePath: string = getHeavyAnalysisBenchmarkPath(),
    now: () => number = () => Date.now(),
): Promise<HeavyAnalysisBenchmarkCommandResult> => {
    const started = process.hrtime.bigint();
    const cpuSamples: number[] = [];
    const gpuSamples: number[] = [];
    let completed = false;
    let failure: string | undefined;
    try {
        sampler.start((sample: HeavyAnalysisResourceSample) => {
            if (sample.cpuPercent !== undefined) cpuSamples.push(sample.cpuPercent);
            if (sample.gpuPercent !== undefined) gpuSamples.push(sample.gpuPercent);
        });
        await runTask();
        completed = true;
    } catch (err: unknown) {
        completed = false;
        failure = err instanceof Error ? err.message : String(err);
    } finally {
        await sampler.stop();
    }
    const elapsedMs = Number((process.hrtime.bigint() - started) / 1000000n);
    const passed = completed && elapsedMs <= programDurationMs / 2;
    const cpu = summarize(cpuSamples);
    const gpu = summarize(gpuSamples);
    const result: HeavyAnalysisBenchmarkCommandResult = {
        kind,
        recordedId,
        elapsedMs,
        programDurationMs,
        passed,
        cpuUtilizationAveragePercent: cpu.average,
        cpuUtilizationMaxPercent: cpu.max,
        gpuUtilizationAveragePercent: gpu.average,
        gpuUtilizationMaxPercent: gpu.max,
        gpuUtilizationAvailable: gpuSamples.length > 0,
        error: failure,
    };
    recordHeavyAnalysisBenchmark(
        config,
        kind,
        {
            elapsedMs,
            programDurationMs,
            passed,
            testedAt: now(),
            cpuUtilizationAveragePercent: cpu.average,
            cpuUtilizationMaxPercent: cpu.max,
            gpuUtilizationAveragePercent: gpu.average,
            gpuUtilizationMaxPercent: gpu.max,
            gpuUtilizationAvailable: result.gpuUtilizationAvailable,
        },
        filePath,
    );
    return result;
};

const runLocalBenchmark = async (
    config: IConfigFile,
    query: HeavyAnalysisReadOnlyQuery,
    recordedId: number,
    kind: HeavyAnalysisKind,
): Promise<HeavyAnalysisBenchmarkCommandResult> => {
    const task = config.heavyAnalysis?.[kind];
    if (typeof task?.command !== 'string' || task.command.trim() === '' || Array.isArray(task.args) === false) {
        throw new Error('HeavyAnalysisCommandIsNotConfigured');
    }
    await assertHeavyAnalysisBenchmarkAdmission(config, query);
    const { recordedDB, videoFileDB } = makeReadOnlyModels(query);
    const recorded = await recordedDB.findId(recordedId);
    if (isCompletedRecording(recorded) === false) throw new Error('HeavyAnalysisRecordingIsNotCompleted');
    const duration =
        Number.isFinite(recorded.duration) && recorded.duration > 0
            ? recorded.duration
            : recorded.endAt - recorded.startAt;
    const programDurationMs = Math.max(0, duration);
    if (Number.isSafeInteger(programDurationMs) === false || programDurationMs <= 0) {
        throw new Error('HeavyAnalysisRecordingDurationIsInvalid');
    }

    const configuration = { getConfig: () => config } as IConfiguration;
    const videoUtil = new VideoUtil(configuration, videoFileDB);
    const indexJob = new HeavyAnalysisIndexJob(config, recordedDB, videoFileDB, videoUtil as IVideoUtil, makeLogger());
    return executeHeavyAnalysisBenchmark(config, kind, recordedId, programDurationMs, () =>
        kind === 'd1'
            ? indexJob.transcribe(recordedId, { persist: false, requireEligible: true })
            : indexJob.recognizeTelops(recordedId, { persist: false, requireEligible: true }),
    );
};

const run = async (): Promise<number> => {
    const parsed = parseHeavyAnalysisBenchmarkArgs(process.argv.slice(2));
    const { default: container } = await import('./model/ModelContainer');
    const containerSetter = await import('./model/ModelContainerSetter');
    containerSetter.set(container);
    // 設定の読み込みがロガーを使うので、先に初期化する。無いと起動直後に終了する
    container.get<ILoggerModel>('ILoggerModel').initialize();
    const config = container.get<IConfiguration>('IConfiguration').getConfig();
    const appRoot = path.resolve(__dirname, '..');
    const readOnly = await openHeavyAnalysisReadOnlyDatabase(config, appRoot);
    try {
        return await runHeavyAnalysisBenchmarkCommand(
            (recordedId, kind) => runLocalBenchmark(config, readOnly.query, recordedId, kind),
            [String(parsed.recordedId), parsed.kind],
            line => process.stdout.write(`${line}\n`),
        );
    } finally {
        await readOnly.close();
    }
};

/** ロガーや DB のハンドルが残るとプロセスが終わらないので、出力を流し切ってから明示的に終了する。 */
const exitAfterFlush = (code: number): void => {
    process.stdout.write('', () => process.stderr.write('', () => process.exit(code)));
};

if (require.main === module) {
    run()
        .then(exitAfterFlush)
        .catch(error => {
            const message = error instanceof Error ? error.message : 'HeavyAnalysisBenchmarkFailed';
            process.stderr.write(`${message}\n`);
            exitAfterFlush(1);
        });
}
