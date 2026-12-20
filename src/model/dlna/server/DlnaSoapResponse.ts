import { escapeXmlText } from './DlnaXml';

export const DLNA_CONTENT_DIRECTORY_TYPE = 'urn:schemas-upnp-org:service:ContentDirectory:1';
export const DLNA_CONNECTION_MANAGER_TYPE = 'urn:schemas-upnp-org:service:ConnectionManager:1';

/** UPnP の制御エラー。SOAP fault の errorCode / errorDescription になる */
export class DlnaSoapFaultError extends Error {
    public readonly errorCode: number;
    public readonly errorDescription: string;

    constructor(errorCode: number, errorDescription: string) {
        super(`UPnP error ${errorCode}: ${errorDescription}`);
        this.name = 'DlnaSoapFaultError';
        this.errorCode = errorCode;
        this.errorDescription = errorDescription;
    }
}

/** 制御エラーのコード (UPnP 規格どおり) */
export const DLNA_FAULT = {
    invalidAction: 401,
    invalidArgs: 402,
    noSuchObject: 701,
    invalidConnectionReference: 706,
    unsupportedSortCriteria: 709,
} as const;

/**
 * SOAP エンベロープで包む
 * @param bodyContent: string Body の中身 (XML として組み立て済み)
 * @return string
 */
export const wrapSoapEnvelope = (bodyContent: string): string => {
    return (
        '<?xml version="1.0" encoding="utf-8"?>' +
        '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
        's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
        `<s:Body>${bodyContent}</s:Body>` +
        '</s:Envelope>'
    );
};

/**
 * アクションの応答 (u:<Action>Response) を組み立てる。
 * @param serviceType: string
 * @param action: string
 * @param args: Array<[name, value]> 値は未エスケープの文字列 (ここでエスケープする)
 * @return string
 */
export const buildSoapActionResponse = (
    serviceType: string,
    action: string,
    args: Array<[string, string | number]>,
): string => {
    const inner = args.map(([name, value]) => `<${name}>${escapeXmlText(String(value))}</${name}>`).join('');
    return wrapSoapEnvelope(`<u:${action}Response xmlns:u="${serviceType}">${inner}</u:${action}Response>`);
};

/**
 * UPnP の SOAP fault を組み立てる
 * @param error: DlnaSoapFaultError
 * @return string
 */
export const buildSoapFault = (error: DlnaSoapFaultError): string => {
    return wrapSoapEnvelope(
        '<s:Fault>' +
            '<faultcode>s:Client</faultcode>' +
            '<faultstring>UPnPError</faultstring>' +
            '<detail>' +
            '<UPnPError xmlns="urn:schemas-upnp-org:control-1-0">' +
            `<errorCode>${error.errorCode}</errorCode>` +
            `<errorDescription>${escapeXmlText(error.errorDescription)}</errorDescription>` +
            '</UPnPError>' +
            '</detail>' +
            '</s:Fault>',
    );
};
