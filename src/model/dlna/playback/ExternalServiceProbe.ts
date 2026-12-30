import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as stream from 'node:stream';
import * as aribts from 'aribts';
import { inject, injectable } from 'inversify';
import { classifyServices, ExternalServiceList } from '../../../util/ExternalServiceUtil';
import IConfiguration from '../../IConfiguration';
import TsInfoAnalyzer from '../../recorded/ts/TsInfoAnalyzer';
import { IExternalStreamSourceFactory } from './IExternalStreamSource';

export interface IExternalServiceProbe {
    /**
     * 外部録画に含まれるサービスの一覧を調べる (全サービスの録画から、再生するサービスを選ぶため)。
     * データの先頭だけを読み、ffprobe に渡す。ファイルには保存しない。
     */
    probe(deviceId: number, itemId: number, resourceIndex: number): Promise<ExternalServiceList>;
    probeLocalFile(filePath: string): Promise<ExternalServiceList>;
}

/**
 * ffprobe でサービスの一覧を調べる (Service 側)。
 * 機器のデータの先頭 (既定 8 MiB) だけを読む。保護録画でも再生と同じ経路で復号し、保存はしない。
 * 録画の中身は変わらないため、結果は一定時間覚える。
 */
@injectable()
export default class ExternalServiceProbe implements IExternalServiceProbe {
    /** 読むデータの上限 (バイト)。PAT / PMT / SDT と各サービスの映像の先頭が入る大きさ */
    public static readonly SAMPLE_BYTES = 8 * 1024 * 1024;
    /** 先頭のデータが来るまで・読み終えるまでの上限 (ミリ秒) */
    public static readonly TIMEOUT_MS = 25000;
    private static readonly CACHE_MS = 10 * 60 * 1000;
    private readonly cache = new Map<string, { at: number; value: ExternalServiceList }>();

    public constructor(
        @inject('IConfiguration') private readonly configuration: IConfiguration,
        @inject('IExternalStreamSourceFactory') private readonly factory: IExternalStreamSourceFactory,
    ) {}

    public async probe(deviceId: number, itemId: number, resourceIndex: number): Promise<ExternalServiceList> {
        const key = `${deviceId}/${itemId}/${resourceIndex}`;
        const cached = this.cache.get(key);
        if (cached !== undefined && Date.now() - cached.at < ExternalServiceProbe.CACHE_MS) return cached.value;

        const source = await this.factory.create(deviceId, itemId, resourceIndex, null);
        const sample = await this.readSample(await source.open(null));
        const [ffprobe, serviceNames] = await Promise.all([this.runFfprobe(sample), this.decodeServiceNames(sample)]);
        const value = classifyServices(ffprobe, serviceNames);
        this.cache.set(key, { at: Date.now(), value });
        if (this.cache.size > 50) this.cache.delete(this.cache.keys().next().value as string);

        return value;
    }

    /** 管理下の録画 TS のサービス一覧を調べる。呼び出し元は DB ID から解決したパスだけを渡す。 */
    public async probeLocalFile(filePath: string): Promise<ExternalServiceList> {
        const handle = await fs.promises.open(filePath, 'r');
        try {
            const sample = Buffer.alloc(ExternalServiceProbe.SAMPLE_BYTES);
            const { bytesRead } = await handle.read(sample, 0, sample.length, 0);
            const data = sample.subarray(0, bytesRead);
            const [ffprobe, serviceNames] = await Promise.all([this.runFfprobe(data), this.decodeServiceNames(data)]);
            return classifyServices(ffprobe, serviceNames);
        } finally {
            await handle.close();
        }
    }

    /** SDT actual の service_descriptor から ARIB STD-B24 の局名を読む。 */
    private async decodeServiceNames(sample: Buffer): Promise<Map<number, string>> {
        const names = new Map<number, string>();
        if (sample.length === 0) return names;

        const readable = stream.Readable.from([sample]);
        const tsReadableConnector = new aribts.TsReadableConnector();
        const tsPacketParser = new aribts.TsPacketParser();
        const tsSectionParser = new aribts.TsSectionParser();
        tsSectionParser.on('sdt', (section: aribts.TsSectionServiceDescription) => {
            try {
                const sdt = section.decode();
                if (sdt.table_id !== 0x42) return;
                for (const service of sdt.services) {
                    try {
                        for (const descriptor of service.descriptors.decode()) {
                            const decoded = descriptor.decode();
                            if (decoded.descriptor_tag !== 0x48) continue;
                            const name = TsInfoAnalyzer.decodeChar(decoded.service_name)?.trim();
                            if (name !== undefined && name.length > 0) names.set(service.service_id, name);
                        }
                    } catch {
                        // 壊れた service descriptor はそのサービス名だけ無視する
                    }
                }
            } catch {
                // 壊れた SDT は他のサービス情報を止めない
            }
        });

        await new Promise<void>(resolve => {
            let done = false;
            const finish = (): void => {
                if (done) return;
                done = true;
                resolve();
            };
            readable.once('error', finish);
            readable.once('end', () => setImmediate(finish));
            tsReadableConnector.once('error', finish);
            tsPacketParser.once('error', finish);
            tsSectionParser.once('error', finish);
            tsSectionParser.once('end', finish);
            tsReadableConnector.pipe(tsPacketParser as any);
            tsPacketParser.pipe(tsSectionParser as any);
            readable.pipe(tsReadableConnector as unknown as stream.Writable);
        });

        return names;
    }

    /** 先頭のデータを上限まで読んで、接続を閉じる */
    private readSample(stream: NodeJS.ReadableStream & { destroy(error?: Error): unknown }): Promise<Buffer> {
        return new Promise<Buffer>((resolve, reject) => {
            const chunks: Buffer[] = [];
            let size = 0;
            let done = false;
            const finish = (error: Error | null): void => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                stream.destroy();
                if (error !== null && size === 0) reject(error);
                else resolve(Buffer.concat(chunks));
            };
            const timer = setTimeout(
                () => finish(new Error('ExternalServiceProbeTimeout')),
                ExternalServiceProbe.TIMEOUT_MS,
            );
            stream.on('data', (chunk: Buffer) => {
                chunks.push(chunk);
                size += chunk.length;
                if (size >= ExternalServiceProbe.SAMPLE_BYTES) finish(null);
            });
            stream.on('end', () => finish(null));
            stream.on('error', (error: Error) => finish(error));
            stream.on('close', () => finish(null));
        });
    }

    private runFfprobe(sample: Buffer): Promise<unknown> {
        return new Promise<unknown>((resolve, reject) => {
            const child = spawn(
                this.configuration.getConfig().ffprobe,
                [
                    '-v',
                    'error',
                    '-probesize',
                    String(ExternalServiceProbe.SAMPLE_BYTES),
                    '-analyzeduration',
                    '10000000',
                    '-show_programs',
                    '-show_streams',
                    '-of',
                    'json',
                    '-i',
                    'pipe:0',
                ],
                { stdio: ['pipe', 'pipe', 'ignore'] },
            );
            const out: Buffer[] = [];
            const timer = setTimeout(() => child.kill(), ExternalServiceProbe.TIMEOUT_MS);
            child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
            child.on('error', error => {
                clearTimeout(timer);
                reject(error);
            });
            child.on('close', () => {
                clearTimeout(timer);
                try {
                    resolve(JSON.parse(Buffer.concat(out).toString('utf8')));
                } catch {
                    // ffprobe が何も返さない (TS として読めない) ときは、サービスが無い扱いにする
                    resolve({ programs: [] });
                }
            });
            child.stdin.on('error', () => undefined);
            child.stdin.end(sample);
        });
    }
}
