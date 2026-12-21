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
install();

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

let telemetryShutdownStarted = false;
const shutdownTelemetry = async (): Promise<void> => {
    if (telemetryShutdownStarted) return;
    telemetryShutdownStarted = true;
    await stopDlnaMediaServer();
    try {
        await telemetry.shutdown();
        process.exit(0);
    } catch (err) {
        log.system.error('OpenTelemetry shutdown failed');
        log.system.error(err);
        process.exit(0);
    }
};
process.on('SIGTERM', () => void shutdownTelemetry());
process.on('SIGINT', () => void shutdownTelemetry());
// 親プロセスとの IPC が切れた (親の終了) ときも DLNA の告知を止める
process.on('disconnect', () => void stopDlnaMediaServer());

(async (): Promise<void> => {
    // 画面から変更された設定 (config.yml への重ね書き) を先に適用する。
    // ServiceServer など多くのモデルはコンストラクタで config を読むため、構築より前に済ませる
    await container
        .get<IConfigOverlayLoader>('IConfigOverlayLoader')
        .load()
        .catch(err => log.system.error(err));
    await telemetry.initialize(container.get<IConfiguration>('IConfiguration').getConfig(), 'service');
    await container.get<IHardwareEncoderDetector>('IHardwareEncoderDetector').detect();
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

    const reportPowerActivity = (): void => {
        if (typeof process.send === 'undefined') return;
        const encode = container.get<IEncodeManageModel>('IEncodeManageModel').getEncodeInfo();
        const streams = container.get<IStreamManageModel>('IStreamManageModel').getStreamInfos();
        const dlna = container.get<IDlnaMediaServerManageModel>('IDlnaMediaServerManageModel').getActivity();
        process.send({
            type: 'powerActivity',
            value: {
                encodeRunningCount: encode.runningQueue.length,
                encodeWaitingCount: encode.waitQueue.length,
                liveStreamCount:
                    dlna.live +
                    streams.filter(item => item.info.type === 'LiveStream' || item.info.type === 'LiveHLS').length,
                recordedStreamCount:
                    dlna.recorded +
                    streams.filter(item => item.info.type === 'RecordedStream' || item.info.type === 'RecordedHLS')
                        .length,
                updatedAt: Date.now(),
            },
        });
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
        if (typeof process.send !== 'undefined') {
            process.send({ type: 'notifyEitPresentToOperator', value: { channelId, event } });
        }
    });

    /**
     * 前回終了時に残っていたエンコードキューを復元してから待ち受けを開始する
     * (復元前に push されると encodeId が衝突する恐れがあるため、復元完了後に start する)
     */
    const encodeManageModel = container.get<IEncodeManageModel>('IEncodeManageModel');
    await encodeManageModel.restore().catch(err => {
        log.system.error('restore encode queue error');
        log.system.error(err);
    });

    try {
        serviceServer.start();
    } catch (err: any) {
        log.system.fatal(err);
        process.exit(1);
    }

    // DLNA MediaServer は専用ポートで動き、失敗してもログに残すだけで Service は止めない
    void container.get<IDlnaMediaServerManageModel>('IDlnaMediaServerManageModel').start();
})();
