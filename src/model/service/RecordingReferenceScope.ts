import type { ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import container from '../ModelContainer';
import IIPCClient from '../ipc/IIPCClient';

export type ReferenceRelease = () => Promise<void>;
export const acquireRecordingReference = (videoFileId?: number): Promise<ReferenceRelease> =>
    container.get<IIPCClient>('IIPCClient').acquireRecordingFileReference(videoFileId);

/** 操作全体と実リソースの両方が終わるまでリースを保持する。 */
export class RecordingReferenceScope {
    private readonly pending: Promise<void>[] = [];
    private completion: Promise<void> | null = null;

    constructor(private readonly release: ReferenceRelease) {}

    public trackReadable(stream: Readable): void {
        if (this.completion !== null) throw new Error('RecordingReferenceScopeClosed');
        if (stream.closed) return;
        this.pending.push(new Promise<void>(resolve => stream.once('close', resolve)));
    }

    public trackChild(child: ChildProcess): void {
        if (this.completion !== null) throw new Error('RecordingReferenceScopeClosed');
        // spawn直後に登録する。kill()の戻り値やerrorだけでは終了と判定しない。
        this.pending.push(new Promise<void>(resolve => child.once('close', () => resolve())));
    }

    public finish(): Promise<void> {
        if (this.completion === null) this.completion = Promise.all(this.pending).then(() => this.release());
        return this.completion;
    }
}
