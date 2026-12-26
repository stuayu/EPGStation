import type * as express from 'express';
import container from '../ModelContainer';
import IIPCClient from '../ipc/IIPCClient';
import * as api from './api';

/** DB/path解決より前に取得し、HTTP終了ではなく実fdのcloseまで保持する。 */
export async function serveReferencedVideoFile(
    req: express.Request,
    res: express.Response,
    resolveFile: () => Promise<{ path: string; mime: string } | null>,
    notFoundMessage: string,
    download = false,
    acquire: () => Promise<() => Promise<void>> = () =>
        container.get<IIPCClient>('IIPCClient').acquireRecordingFileReference(),
): Promise<void> {
    const release = await acquire();
    let handedOff = false;
    try {
        if (req.aborted || res.destroyed) return;
        const info = await resolveFile();
        if (req.aborted || res.destroyed) return;
        if (info === null) {
            api.responseError(res, { code: 404, message: notFoundMessage });
            return;
        }
        const readable = api.responseFile(req, res, info.path, info.mime, download);
        if (readable !== null) {
            readable.once('close', () => {
                void release().catch(() => undefined);
            });
            handedOff = true;
        }
    } finally {
        if (!handedOff) await release().catch(() => undefined);
    }
}
