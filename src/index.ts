import * as child_process from 'child_process';
import * as path from 'path';
import { onChildClosed } from './util/ServiceLifetime';
import 'reflect-metadata';
import { install } from 'source-map-support';
import IEPGUpdateExecutorManageModel from './model/epgUpdater/IEPGUpdateExecutorManageModel';
import IEventSetter from './model/event/IEventSetter';
import IConfiguration from './model/IConfiguration';
import { isFeatureEnabled } from './model/FeatureFlags';
import IUpdateManageModel from './model/update/IUpdateManageModel';
import ILogLevelApplier from './model/log/ILogLevelApplier';
import IConfigOverlayLoader from './model/config/IConfigOverlayLoader';
import IAppSettingChangeEvent from './model/event/IAppSettingChangeEvent';
import IConnectionCheckModel from './model/IConnectionCheckModel';
import ILoggerModel from './model/ILoggerModel';
import IMirakurunClientModel from './model/IMirakurunClientModel';
import IIPCServer from './model/ipc/IIPCServer';
import container from './model/ModelContainer';
import * as containerSetter from './model/ModelContainerSetter';
import IAnnictWorkDictionary from './model/metadata/annict/IAnnictWorkDictionary';
import IWikidataProgramDictionary from './model/metadata/wikidata/IWikidataProgramDictionary';
import ISyobocalTitleDictionary from './model/metadata/syobocal/ISyobocalTitleDictionary';
import IImportWatchManageModel from './model/operator/recorded/IImportWatchManageModel';
import ISeriesStartupPipeline from './model/operator/series/ISeriesStartupPipeline';
import ISeriesRepairManageModel from './model/operator/series/ISeriesRepairManageModel';
import ISeriesQualityInspectionManageModel from './model/operator/series/ISeriesQualityInspectionManageModel';
import ISeriesMetadataFiller from './model/series/ISeriesMetadataFiller';
import IRecordingManageModel from './model/operator/recording/IRecordingManageModel';
import IReservationManageModel from './model/operator/reservation/IReservationManageModel';
import IStorageManageModel from './model/operator/storage/IStorageManageModel';
import StoragePublishRetryModel from './model/operator/storage/StoragePublishRetryModel';
import { RecordingReferenceJournal } from './model/operator/storage/RecordingReferenceJournal';
import { referenceBootIdentity } from './model/operator/storage/ReferenceBootIdentity';
import { acquireOperatorLockOrContinue } from './model/operator/storage/OperatorLock';
import { recordingFileReferences } from './model/operator/storage/RecordingFileReferences';
import {
    beginChildShutdown,
    isShuttingDown,
    killAllChildProcesses,
    registerChildProcess,
} from './util/ChildProcessRegistry';
import { createOperatorShutdownHandler } from './util/OperatorShutdown';
import telemetry from './model/observability/Telemetry';
install();

containerSetter.set(container);

namespace IndexConstants {
    // mirakurun 未接続時にチューナー情報取得をバックグラウンドで再試行する間隔 (ms)
    export const TUNER_RETRY_INTERVAL = 30 * 1000;
    // 録画再開前にチューナー台帳を取得するために待つ上限
    export const TUNER_STARTUP_WAIT_MS = 10 * 1000;
    export const TUNER_STARTUP_RETRY_INTERVAL = 1000;
}

/**
 * 初期処理
 */
const init = async () => {
    const logger = container.get<ILoggerModel>('ILoggerModel');
    logger.initialize();

    const log = logger.getLogger();
    process.on('uncaughtException', err => {
        log.system.fatal(`uncaughtException: ${err.message}`);
        log.system.fatal(err);
    });

    process.on('unhandledRejection', err => {
        log.system.fatal('unhandledRejection');
        log.system.fatal(err);
    });

    const config = container.get<IConfiguration>('IConfiguration').getConfig();

    // set uid & gid
    if (process.platform !== 'win32' && typeof process.getuid !== 'undefined' && process.getuid() === 0) {
        // gid
        if (typeof process.setgid !== 'undefined') {
            if (typeof config.gid === 'string' || typeof config.gid === 'number') {
                process.setgid(config.gid);
            } else {
                process.setgid('video');
            }
        }

        // uid
        if (typeof process.setuid !== 'undefined') {
            if (typeof config.uid === 'string' || typeof config.uid === 'number') {
                process.setuid(config.uid);
            }
        }
    }

    // 別の Operator が稼働中なら録画・Service・外部接続処理を起動しない。
    await acquireOperatorLockOrContinue(path.join(__dirname, '..', 'data', 'operator-lock.db'), message =>
        log.system.warn(message),
    );

    // uid, gid が設定されてから再度 log 再設定
    logger.initialize(path.join(__dirname, '..', 'config', 'operatorLogConfig.yml'));

    // 接続確認
    const connectionChecker = container.get<IConnectionCheckModel>('IConnectionCheckModel');
    // mirakurun への接続確認 (有限回のリトライで打ち切り、失敗しても起動は継続する)
    await connectionChecker.checkMirakurun();

    // wait DB (DB は必須依存のため接続できるまで待ち続ける)
    await connectionChecker.checkDB();
    // Before startup recovery or any Service IPC grant, restore unacknowledged references.
    recordingFileReferences.onFailure = err => {
        log.system.warn('Recording reference journal failed; reference protection disabled');
        log.system.warn(err);
    };
    try {
        recordingFileReferences.initializeJournal(
            new RecordingReferenceJournal(
                path.join(__dirname, '..', 'data', 'recording-reference-journal.db'),
                referenceBootIdentity(),
            ),
        );
    } catch (err) {
        recordingFileReferences.failJournal();
        log.system.warn('Recording reference journal unavailable; reference protection disabled');
        log.system.warn(err);
    }

    // 画面から変更された設定 (config.yml への重ね書き) を適用する。
    // 多くのモデルはコンストラクタで config を読むため、モデル構築より先に済ませる
    await container.get<IConfigOverlayLoader>('IConfigOverlayLoader').load();
    await telemetry.initialize(container.get<IConfiguration>('IConfiguration').getConfig(), 'operator');
};

/**
 * mirakurun からチューナー情報を取得し、予約・録画管理へ反映する
 * 取得に失敗した場合は IndexConstants.TUNER_RETRY_INTERVAL 間隔でバックグラウンドリトライを開始する
 */
const setTunersWithRetry = async (): Promise<void> => {
    const client = container.get<IMirakurunClientModel>('IMirakurunClientModel').getClient();
    const log = container.get<ILoggerModel>('ILoggerModel').getLogger();
    const reservationManageModel = container.get<IReservationManageModel>('IReservationManageModel');
    const recordingManager = container.get<IRecordingManageModel>('IRecordingManageModel');
    const startupDeadline = Date.now() + IndexConstants.TUNER_STARTUP_WAIT_MS;
    const getTunersBeforeDeadline = async () => {
        const timeoutMs = Math.max(1, startupDeadline - Date.now());
        let timeout: NodeJS.Timeout | null = null;
        try {
            return await Promise.race([
                client.getTuners(),
                new Promise<never>((_resolve, reject) => {
                    timeout = setTimeout(() => reject(new Error('tuner startup wait expired')), timeoutMs);
                }),
            ]);
        } finally {
            if (timeout !== null) clearTimeout(timeout);
        }
    };

    try {
        const tuners = await getTunersBeforeDeadline();
        reservationManageModel.setTuners(tuners);
        recordingManager.setTuner(tuners);
    } catch (err: any) {
        log.system.warn('mirakurun からチューナー情報を取得できませんでした');
        log.system.warn('config.yml の mirakurunPath の設定と、Mirakurun サービスが起動しているかを確認してください');
        log.system.warn('チューナー無しで起動を継続し、以後バックグラウンドで再接続を試みます');

        // チューナー無しでいったん起動を継続する
        reservationManageModel.setTuners([]);
        recordingManager.setTuner([]);

        // 再開録画の tuner 台帳を初期化できるよう、短時間だけ同期的に再試行する。
        // Mirakurun 停止時も上限後に起動を続け、従来のバックグラウンド再試行へ移る。
        while (Date.now() < startupDeadline) {
            await new Promise(resolve => setTimeout(resolve, IndexConstants.TUNER_STARTUP_RETRY_INTERVAL));
            try {
                const tuners = await getTunersBeforeDeadline();
                reservationManageModel.setTuners(tuners);
                recordingManager.setTuner(tuners);
                log.system.info('mirakurun への接続が復旧しました');
                return;
            } catch (retryErr: any) {
                // 起動待機の期限まで再試行する
            }
        }

        // バックグラウンドで定期的に再接続を試みる
        const timer = setInterval(async () => {
            try {
                const tuners = await client.getTuners();
                reservationManageModel.setTuners(tuners);
                recordingManager.setTuner(tuners);
                log.system.info('mirakurun への接続が復旧しました');
                clearInterval(timer);
            } catch (retryErr: any) {
                // 復旧するまでリトライを継続する
            }
        }, IndexConstants.TUNER_RETRY_INTERVAL);
        timer.unref?.();
    }
};

/**
 * Operator 機能起動処理
 */
const runOperator = async () => {
    await container.get<import('./model/torne/IToruCountManageModel').default>('IToruCountManageModel').start();
    container.get<import('./model/operator/power/IPowerManageModel').default>('IPowerManageModel').start();
    await container.get<import('./model/dlna/sync/IDlnaSyncModel').default>('IDlnaSyncModel').start();
    // 転送ジョブ: sidecar の通知購読と、再起動後の未完了ジョブの復旧 (非同期)
    container.get<import('./model/transfer/ITransferJobManageModel').default>('ITransferJobManageModel').start();
    const eventSetter = container.get<IEventSetter>('IEventSetter');
    eventSetter.set();
    container
        .get<import('./model/recorded/analysis/AnalysisBackfillManageModel').default>('AnalysisBackfillManageModel')
        .start();

    await setTunersWithRetry();

    const storageManageModel = container.get<IStorageManageModel>('IStorageManageModel');
    storageManageModel.start();

    // 外部録画ファイル取り込みディレクトリの自動監視 (config.importWatch: true の場合のみ動作する)
    const importWatchManageModel = container.get<IImportWatchManageModel>('IImportWatchManageModel');
    importWatchManageModel.start();

    // EDCB のドロップ情報の定期同期 (edcb.dropSyncIntervalMin が 1 以上の場合のみ動作する)
    container.get<import('./model/operator/edcb/IEdcbDropAutoSyncModel').default>('IEdcbDropAutoSyncModel').start();

    // しょぼいカレンダーのアニメ作品タイトル辞書を定期的に取り込む
    // (featureFlags.metadataProviders + しょぼいカレンダー連携が有効な場合のみ実際に取得する)
    const syobocalTitleDictionary = container.get<ISyobocalTitleDictionary>('ISyobocalTitleDictionary');
    syobocalTitleDictionary.startAutoSync();

    // Annict の作品辞書 (英題・ローマ字・syobocalTid 対応表) を定期的に取り込む
    // (featureFlags.metadataProviders + Annict 連携が有効かつトークン設定済みの場合のみ実際に取得する)
    const annictWorkDictionary = container.get<IAnnictWorkDictionary>('IAnnictWorkDictionary');
    annictWorkDictionary.startAutoSync();

    // Wikidata の全ジャンル番組辞書 (ドラマ・バラエティ・情報番組・ローカル番組) を定期的に取り込む
    // (featureFlags.metadataProviders + Wikidata 連携が有効な場合のみ実際に取得する)
    const wikidataProgramDictionary = container.get<IWikidataProgramDictionary>('IWikidataProgramDictionary');
    wikidataProgramDictionary.startAutoSync();

    // 作品辞書の導入前に作られたシリーズにはクール・読み仮名・総話数が入っていないため、
    // 辞書の同期が終わったころに一度だけ埋める (一覧の絞り込み・並べ替えに使う)
    const seriesMetadataFiller = container.get<ISeriesMetadataFiller>('ISeriesMetadataFiller');
    seriesMetadataFiller.scheduleInitialFill();

    // 作品辞書の同期完了を待ってから、シリーズ未リンクの録画の再照合 (バックフィル) までを全自動で実行する
    // (featureFlags.seriesLibrary 有効時のみ。seriesStartup.enable: false で無効化できる)
    const seriesStartupPipeline = container.get<ISeriesStartupPipeline>('ISeriesStartupPipeline');
    seriesStartupPipeline.schedule();

    // 欠落した話数・放送回を放送予定と作品辞書で後から補完する自動修復 (SERIES-04)。起動後の初回と定期実行を予約する
    // (seriesRepair.enable: false で無効化。保守ジョブとは排他する)
    const seriesRepairManage = container.get<ISeriesRepairManageModel>('ISeriesRepairManageModel');
    seriesRepairManage.schedule();

    // 録画品質の自動検査 (SERIES-05)。修復とは別ジョブで、同時には走らせない (seriesQualityInspection.enable: false で無効化)
    const seriesQualityInspectionManage = container.get<ISeriesQualityInspectionManageModel>(
        'ISeriesQualityInspectionManageModel',
    );
    seriesQualityInspectionManage.schedule();

    // 設定変更を受け取って再適用できるようにする
    const configOverlayLoader = container.get<IConfigOverlayLoader>('IConfigOverlayLoader');
    const logLevelApplier = container.get<ILogLevelApplier>('ILogLevelApplier');
    await logLevelApplier.apply();
    container.get<IAppSettingChangeEvent>('IAppSettingChangeEvent').setChanged(keys => {
        if (keys.includes('logging') === true) void logLevelApplier.apply();
        if (keys.includes('config') === true) void configOverlayLoader.load();
    });

    // 新しいバージョンの公開を定期的に確認する (featureFlags.updateNotification 有効時のみ)
    if (isFeatureEnabled(container.get<IConfiguration>('IConfiguration').getConfig(), 'updateNotification')) {
        container.get<IUpdateManageModel>('IUpdateManageModel').startAutoCheck();
    }
};

/**
 * Service 起動処理
 */
const runService = async () => {
    const child = child_process.spawn(
        process.argv[0],
        [path.join(__dirname, 'model', 'service', 'ServiceExecutor.js')],
        {
            stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        },
    );

    // Operator が自分で終了するとき (再起動・更新) にまとめて止められるようにする
    registerChildProcess(child);

    // 終了したら再起動
    const log = container.get<ILoggerModel>('ILoggerModel').getLogger();
    onChildClosed(
        child,
        isShuttingDown,
        () => {
            log.system.warn('service process closed; restarting');
            void runService();
        },
        err => log.system.error(err),
    );

    // buffer が埋まらないようにする
    if (child.stdout !== null) {
        child.stdout.on('data', () => {});
    }
    if (child.stderr !== null) {
        child.stderr.on('data', () => {});
    }

    // IPC 通信設定
    const ipcServer = container.get<IIPCServer>('IIPCServer');
    ipcServer.register(child);

    log.system.info(`start service pid: ${child.pid}`);

    // TODO ping pong
};

/**
 * クリーンアップ処理
 */
const cleanup = async () => {
    const reservationManageModel = container.get<IReservationManageModel>('IReservationManageModel');
    const recordingManager = container.get<IRecordingManageModel>('IRecordingManageModel');

    await recordingManager.cleanup();
    await reservationManageModel.cleanup();
    await recordingManager.setupStartupTimers();
    container.get<StoragePublishRetryModel>('StoragePublishRetryModel').start();
};

/** Operator 停止時に録画 sink を flush してから子プロセスを止める。 */
const installShutdownHandlers = (): void => {
    const log = container.get<ILoggerModel>('ILoggerModel').getLogger();
    const shutdown = createOperatorShutdownHandler(
        async signal => {
            beginChildShutdown();
            log.system.info(`Operator shutdown requested: ${signal}`);
            container.get<import('./model/operator/power/IPowerManageModel').default>('IPowerManageModel').stop();
            container
                .get<import('./model/recorded/analysis/AnalysisBackfillManageModel').default>(
                    'AnalysisBackfillManageModel',
                )
                .stop();
            container.get<StoragePublishRetryModel>('StoragePublishRetryModel').stop();
            container.get<IStorageManageModel>('IStorageManageModel').stop();
            await container.get<IRecordingManageModel>('IRecordingManageModel').shutdown();
            container.get<import('./model/torne/IToruCountManageModel').default>('IToruCountManageModel').stop();
            await container
                .get<import('./model/transfer/ITransferJobManageModel').default>('ITransferJobManageModel')
                .stop();
            await container.get<import('./model/dlna/sync/IDlnaSyncModel').default>('IDlnaSyncModel').stop();
            try {
                await telemetry.shutdown();
            } catch (err) {
                log.system.error('OpenTelemetry shutdown failed');
                log.system.error(err);
            }
        },
        code => {
            killAllChildProcesses();
            process.exit(code);
        },
        err => {
            log.system.error('recording shutdown failed');
            log.system.error(err);
        },
    );
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
    process.on('SIGINT', () => void shutdown('SIGINT'));
};

/**
 * EPGUpdater 起動処理
 */
const runEPGUpdater = async () => {
    const epgUpdateExecutorManageModel = container.get<IEPGUpdateExecutorManageModel>('IEPGUpdateExecutorManageModel');
    epgUpdateExecutorManageModel.execute();
};

(async () => {
    try {
        await init();
    } catch (err: any) {
        console.error('initialize error');
        console.error(err);
        process.exit(1);
    }

    installShutdownHandlers();

    await runOperator();

    await runService();

    await cleanup();

    await runEPGUpdater();
})();
