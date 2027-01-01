import FileUtil from '../../util/FileUtil';
import { isHlsStreamFile } from './stream/util/HLSFileOwnership';
import { drainAutoEncode, localAutoEncodeOwner } from './encode/AutoEncodeHandoff';
import { encodePowerCounts, encodeTargetRecordedIds } from './encode/EncodePowerActivity';
import IDBOperator from '../db/IDBOperator';
import { WorkerLifetime } from '../../util/ServiceLifetime';
import * as path from 'path';
import 'reflect-metadata';
import { install } from 'source-map-support';
import ILoggerModel from '../ILoggerModel';
import IConfiguration from '../IConfiguration';
import container from '../ModelContainer';
import * as containerSetter from '../ModelContainerSetter';
import IEncodeFinishModel from './encode/IEncodeFinishModel';
import IEncodeManageModel from './encode/IEncodeManageModel';
import IConfigOverlayLoader from '../config/IConfigOverlayLoader';
import ILogLevelApplier from '../log/ILogLevelApplier';
import IServiceServer from './IServiceServer';
import IEitPresentStore from './stream/util/IEitPresentStore';
import ISocketIOManageModel from './socketio/ISocketIOManageModel';
import IProgramDB from '../db/IProgramDB';
import IHardwareEncoderDetector from '../encoder/IHardwareEncoderDetector';
import IStreamManageModel from './stream/manager/IStreamManageModel';
import telemetry from '../observability/Telemetry';
import IBackendHealthMonitor from '../backend/IBackendHealthMonitor';
import IDlnaMediaServerManageModel from '../dlna/server/IDlnaMediaServerManageModel';
import { setVideoAnalysisServiceMode } from '../video/VideoAnalysisReference';
install();

setVideoAnalysisServiceMode(true);
containerSetter.set(container);

const loggerModel = container.get<ILoggerModel>('ILoggerModel');
loggerModel.initialize(path.join(__dirname, '..', '..', '..', 'config', 'serviceLogConfig.yml'));

const log = loggerModel.getLogger();
process.on('uncaughtException', err => {
    log.system.fatal(`uncaughtException: ${err}`);
});

process.on('unhandledRejection', err => {
    log.system.fatal(`unhandledRejection: ${err}`);
});

const removeStaleHlsFiles = async (directory: string): Promise<void> => {
    const entries = await FileUtil.readDir(directory).catch(err => {
        if (err?.code === 'ENOENT') return [];
        throw err;
    });
    for (const file of entries.filter(isHlsStreamFile)) {
        await FileUtil.unlink(path.join(directory, file)).catch(err => log.system.warn(err));
    }
};

/**
 * DLNA MediaServer を止める (byebye 告知と待受の close)。失敗しても終了処理は続ける
 */
const stopDlnaMediaServer = async (): Promise<void> => {
    try {
        await container.get<IDlnaMediaServerManageModel>('IDlnaMediaServerManageModel').stop();
    } catch (err) {
        log.system.error('DLNA MediaServer stop failed');
        log.system.error(err);
    }
};

let encoding: IEncodeManageModel | undefined;
let service: IServiceServer | undefined;
let streams: IStreamManageModel | undefined;
const lifetime = new WorkerLifetime(
    async () => {
        encoding?.stopAdmission?.();
        service?.stopListening(); // immediately fence all HTTP/WebSocket listeners
        const actions = [
            stopDlnaMediaServer(),
            service?.stopContinuationPreviews?.().then(ok => {
                if (!ok) throw new Error('PreviewCloseUnconfirmed');
            }),
            streams?.stopAll(), // regular sessions only; private ones have their own drain
            telemetry.shutdown(),
        ];
        const results = await Promise.allSettled(actions);
        if (results.some(r => r.status === 'rejected')) {
            log.system.warn('service drain unconfirmed; recording references not force-released');
            throw new Error('ServiceDrainUnconfirmed');
        }
    },
    code => process.exit(code),
);
process.once('SIGTERM', () => void lifetime.stop(0));
process.once('SIGINT', () => void lifetime.stop(0));
process.once('disconnect', () => void lifetime.stop(1));
const unavailable = (): boolean => lifetime.stopping || (typeof process.send === 'function' && !process.connected);
(async (): Promise<void> => {
    // 画面から変更された設定 (config.yml への重ね書き) を先に適用する。
    // ServiceServer など多くのモデルはコンストラクタで config を読むため、構築より前に済ませる
    await container
        .get<IConfigOverlayLoader>('IConfigOverlayLoader')
        .load()
        .catch(err => log.system.error(err));
    if (unavailable()) return;
    await telemetry.initialize(container.get<IConfiguration>('IConfiguration').getConfig(), 'service');
    if (unavailable()) return;
    await container.get<IHardwareEncoderDetector>('IHardwareEncoderDetector').detect();
    if (unavailable()) return;
    // EDCB の更新通知の監視を始める (edcb.ctrlUrl 設定済みで edcb.allowControl が false でないときだけ動作する)
    try {
        container.get<import('../api/edcb/IEdcbControlModel').default>('IEdcbControlModel').startNotifyWatch();
    } catch (err) {
        log.system.error(err);
    }
    await container
        .get<ILogLevelApplier>('ILogLevelApplier')
        .apply()
        .catch(err => log.system.error(err));

    if (unavailable()) return;
    const healthMonitor = container.get<IBackendHealthMonitor>('IBackendHealthMonitor');
    process.on('message', (message: { type?: string; value?: unknown }) => {
        if (message?.type === 'notifyBackendHealth') healthMonitor.receiveSharedHealth(message.value);
    });
    healthMonitor.configureSharing('service', value => {
        if (typeof process.send !== 'undefined' && process.connected === true) {
            process.send({ type: 'notifyBackendHealth', value }, () => {});
        }
    });

    const encodeFinishModel = container.get<IEncodeFinishModel>('IEncodeFinishModel');
    encodeFinishModel.set();

    const serviceServer = container.get<IServiceServer>('IServiceServer');
    service = serviceServer;
    streams = container.get<IStreamManageModel>('IStreamManageModel');

    let queueChecked = false;
    const reportPowerActivity = (): void => {
        if (!process.connected || typeof process.send === 'undefined' || lifetime.stopping) return;
        const encodeModel = container.get<IEncodeManageModel>('IEncodeManageModel');
        const encode = encodePowerCounts(encodeModel);
        const streams = container.get<IStreamManageModel>('IStreamManageModel').getStreamInfos(true);
        const dlna = container.get<IDlnaMediaServerManageModel>('IDlnaMediaServerManageModel').getActivity();
        process.send(
            {
                type: 'powerActivity',
                value: {
                    ...encode,
                    encodeRecordedIds: encodeTargetRecordedIds(encodeModel),
                    liveStreamCount:
                        dlna.live +
                        streams.filter(item => item.info.type === 'LiveStream' || item.info.type === 'LiveHLS').length,
                    recordedStreamCount:
                        dlna.recorded +
                        streams.filter(item => item.info.type === 'RecordedStream' || item.info.type === 'RecordedHLS')
                            .length,
                    updatedAt: !queueChecked ? 0 : Date.now(),
                },
            },
            () => {},
        );
    };
    reportPowerActivity();
    const powerActivityTimer = setInterval(reportPowerActivity, 10_000);
    powerActivityTimer.unref?.();

    const eitStore = container.get<IEitPresentStore>('IEitPresentStore');
    const socketIO = container.get<ISocketIOManageModel>('ISocketIOManageModel');
    const programDB = container.get<IProgramDB>('IProgramDB');
    eitStore.onChange((channelId, event) => {
        void programDB.applyEitProgram(channelId, event).catch(err => log.system.error(err));
        socketIO.notifyOnAirProgramUpdated([channelId]);
        socketIO.notifyProgramUpdated({
            channelIds: [channelId],
            startAt: event.startAt,
            endAt:
                event.durationSec === null || event.startAt === null ? null : event.startAt + event.durationSec * 1000,
        });
        // Service のライブ受信結果を Operator のDB/予約追従へ渡す
        if (typeof process.send !== 'undefined' && process.connected && !lifetime.stopping) {
            process.send({ type: 'notifyEitPresentToOperator', value: { channelId, event } }, () => {});
        }
    });

    /**
     * 前回終了時に残っていたエンコードキューを復元してから待ち受けを開始する
     * (復元前に push されると encodeId が衝突する恐れがあるため、復元完了後に start する)
     */
    const encodeManageModel = container.get<IEncodeManageModel>('IEncodeManageModel');
    encoding = encodeManageModel;
    encodeManageModel.onQueueHold?.(() => {
        if (process.send && process.connected && !lifetime.stopping)
            process.send({ type: 'encodeAdmission', state: 'held' }, () => {});
    });
    if (unavailable()) return;
    try {
        await serviceServer.start(async () => {
            if (unavailable()) throw new Error('ServiceParentDisconnected');
            // Bind all configured ports first; don't replay jobs on a port collision.
            // Ordinary client connections stay fenced until the queue is restored.
            // 異常終了で残った HLS ファイルは、ID を再利用しないため次の配信では消えない。
            // 2重起動で動作中のファイルを消さないよう、ポートを確保してから掃除する。
            await removeStaleHlsFiles(container.get<IConfiguration>('IConfiguration').getConfig().streamFilePath).catch(
                err => log.system.warn(err),
            );
            await encodeManageModel.restore();
            queueChecked = true;
            if (unavailable()) throw new Error('ServiceParentDisconnected');
        });
    } catch (err: any) {
        log.system.fatal(err);
        await lifetime.stop(1);
        return;
    }

    if (unavailable()) return;
    if (process.send && process.connected)
        process.send(
            { type: 'encodeAdmission', state: encodeManageModel.isQueueHeld?.() ? 'held' : 'ready' },
            () => {},
        );
    reportPowerActivity();
    // The application database is the mailbox; IPC is not a delivery receipt.
    // Poll only this installation's own recordings and its pinned local ledger.
    if (encodeManageModel.arm && encodeManageModel.identity && encodeManageModel.receipt && encodeManageModel.admit) {
        const cursor = { pending: 0, accepted: 0 };
        const receiver = {
            arm: () => encodeManageModel.arm!(),
            canTakeNew: () => encodeManageModel.canTakeNew?.() === true,
            disabled: () => container.get<IConfiguration>('IConfiguration').getConfig().concurrentEncodeNum <= 0,
            identity: () => encodeManageModel.identity!(),
            receipt: (id: string, d: string) => encodeManageModel.receipt!(id, d),
            admit: (id: string, d: string, jobs: import('../../../api').AddEncodeProgramOption[]) =>
                encodeManageModel.admit!(id, d, jobs),
        };
        let retry = 1000,
            lastReason = '';
        const poll = async (): Promise<void> => {
            if (unavailable()) return;
            try {
                const owner = localAutoEncodeOwner();
                if (!owner || (!receiver.disabled() && !receiver.identity()))
                    throw Error('AutoEncodeIdentityUnavailable');
                await drainAutoEncode(
                    await container.get<IDBOperator>('IDBOperator').getConnection(),
                    owner,
                    receiver,
                    () => !unavailable(),
                    cursor,
                );
                retry = 2000;
                lastReason = '';
            } catch (err) {
                const reason =
                    err instanceof Error &&
                    ['AutoEncodeBackpressure', 'AutoEncodeIdentityUnavailable', 'EncodeQueueUnavailable'].includes(
                        err.message,
                    )
                        ? err.message
                        : 'AutoEncodeDeliveryUnconfirmed';
                if (reason !== lastReason) log.system.warn(reason + ': retained in durable outbox');
                lastReason = reason;
                retry = Math.min(30000, retry * 2);
            }
            if (!unavailable()) setTimeout(() => void poll(), retry).unref();
        };
        void poll();
    }
    // DLNA MediaServer は専用ポートで動き、失敗してもログに残すだけで Service は止めない
    void container.get<IDlnaMediaServerManageModel>('IDlnaMediaServerManageModel').start();
})();
