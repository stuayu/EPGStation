import type IConfigFile from '../../IConfigFile';

/** Local ownership/window state is deliberately not replicated to other Services. */
export const previewConfigured = (config?: IConfigFile): boolean => {
    const r = config?.recording;
    return (
        process.platform !== 'win32' &&
        config?.auth?.enabled === true &&
        r?.storageContinuationReadEnabled === true &&
        r.storageContinuationPreviewEnabled === true &&
        (r.storageContinuationPreviewRouting === 'single-service' || r.storageContinuationPreviewRouting === 'sticky')
    );
};
