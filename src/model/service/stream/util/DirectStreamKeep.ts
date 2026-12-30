import type IStreamApiModel from '../../../api/stream/IStreamApiModel';

/** Direct playback response owns its keep timer and stops its stream once the response closes. */
export default class DirectStreamKeep {
    private streamId: number | undefined;
    private timer: ReturnType<typeof setInterval> | undefined;
    private responseClosed = false;
    private stopStarted = false;

    public constructor(
        private readonly streamApi: Pick<IStreamApiModel, 'keep' | 'stop'>,
        private readonly onError: (error: unknown) => void = error => {
            console.error('direct stream lifecycle error', error);
        },
    ) {}

    public get isClosed(): boolean {
        return this.responseClosed;
    }

    /** Register a started stream, or immediately stop it if the client already disconnected. */
    public async start(streamId: number): Promise<boolean> {
        if (this.streamId !== undefined) throw new Error('DirectStreamAlreadyStarted');
        this.streamId = streamId;
        if (this.responseClosed) {
            await this.closeSafely();
            return false;
        }

        this.timer = setInterval(() => {
            if (this.responseClosed === true) return;
            try {
                this.streamApi.keep(streamId);
            } catch (error) {
                this.clearTimer();
                this.reportError(error);
            }
        }, 10_000);
        return true;
    }

    /** Mark the response closed, release its timer, and request stop at most once. */
    public async closeSafely(): Promise<void> {
        this.responseClosed = true;
        this.clearTimer();
        if (this.streamId === undefined || this.stopStarted === true) return;

        this.stopStarted = true;
        try {
            await this.streamApi.stop(this.streamId, true, 'client-close');
        } catch (error) {
            this.reportError(error);
        }
    }

    private clearTimer(): void {
        if (this.timer === undefined) return;
        clearInterval(this.timer);
        this.timer = undefined;
    }

    private reportError(error: unknown): void {
        try {
            this.onError(error);
        } catch (reportError) {
            console.error('direct stream error reporter failed', reportError);
        }
    }
}
