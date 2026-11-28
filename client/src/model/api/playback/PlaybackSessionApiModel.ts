import type * as apid from '../../../../../api';
import IRepositoryModel from '../IRepositoryModel';

/**
 * 再生セッションの API (状態の取得・クライアント観測値の申告)。
 * 視聴画面が 1 つずつ作って使うため DI には登録せず、リポジトリを受け取って生成する
 * (ClientSettingsSyncModel と同じ扱い)。
 */
export default class PlaybackSessionApiModel {
    private repository: IRepositoryModel;

    /**
     * @param repository: IRepositoryModel 通信の共通層
     */
    constructor(repository: IRepositoryModel) {
        this.repository = repository;
    }

    /**
     * 再生セッションの状態と最新の診断を取得する。
     * 存在しない・他人のセッションは 404 になるので null を返す。
     * @param playbackSessionId: string セッション ID
     * @return Promise<apid.PlaybackSessionSnapshot | null>
     */
    public async getSnapshot(playbackSessionId: string): Promise<apid.PlaybackSessionSnapshot | null> {
        try {
            const result = await this.repository.get(`/playback/sessions/${encodeURIComponent(playbackSessionId)}`);

            return result.data as apid.PlaybackSessionSnapshot;
        } catch (err: unknown) {
            if (PlaybackSessionApiModel.getStatus(err) === 404) return null;
            throw err;
        }
    }

    /**
     * クライアントの観測値 (固まり・復旧など) を申告する。
     * @param playbackSessionId: string セッション ID
     * @param body: apid.PlaybackClientHealth 世代と観測値
     */
    public async postClientHealth(playbackSessionId: string, body: apid.PlaybackClientHealth): Promise<void> {
        await this.repository.post(`/playback/sessions/${encodeURIComponent(playbackSessionId)}/client-health`, body);
    }

    /**
     * axios のエラーから HTTP ステータスを取り出す。取れなければ undefined。
     * @param err: unknown
     * @return number | undefined
     */
    private static getStatus(err: unknown): number | undefined {
        if (typeof err !== 'object' || err === null || !('response' in err)) return undefined;
        const response = (err as { response?: { status?: unknown } }).response;

        return typeof response?.status === 'number' ? response.status : undefined;
    }
}
