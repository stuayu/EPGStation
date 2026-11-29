import * as http from 'node:http';

/** DLNA 機器のリソースを検証し、検証済みの接続先へ中継する。 */
export default interface IDlnaPlaybackProxy {
    /**
     * 配信元の応答をクライアントへ中継する。検証に失敗した場合は 502 (または 503) を返し、接続しない。
     * @param req クライアントの要求
     * @param res クライアントへの応答
     * @param resourceUrl 機器から得たリソース URL (ログ・応答へ出さない)
     * @param deviceLocation 機器の location URL
     * @return Promise<void>
     */
    stream(
        req: http.IncomingMessage,
        res: http.ServerResponse,
        resourceUrl: string,
        deviceLocation: string,
    ): Promise<void>;
}
