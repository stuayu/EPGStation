import IDlnaDtcpSource from './IDlnaDtcpSource';
import { DLNA_LIVE_PROTOCOL_INFO, DLNA_RECORDED_TTS_PROTOCOL_INFO } from './DlnaDidl';
import DlnaContentDirectory from './DlnaContentDirectory';
import { parseDlnaSoapRequest, parseSoapActionHeader, DlnaSoapRequest } from './DlnaSoapRequest';
import {
    buildSoapActionResponse,
    buildSoapFault,
    DLNA_CONNECTION_MANAGER_TYPE,
    DLNA_CONTENT_DIRECTORY_TYPE,
    DLNA_FAULT,
    DlnaSoapFaultError,
} from './DlnaSoapResponse';
import { escapeXmlText } from './DlnaXml';

/** 制御 URL ごとのサービス */
export type DlnaControlService = 'cd' | 'cm';

export interface DlnaControlRequest {
    service: DlnaControlService;
    soapActionHeader: string | undefined;
    contentType: string | undefined;
    body: string;
    baseUrl: string;
}

export interface DlnaControlResponse {
    status: number;
    contentType: string;
    body: string;
}

const XML_CONTENT_TYPE = 'text/xml; charset="utf-8"';
const TEXT_CONTENT_TYPE = 'text/plain; charset=utf-8';

/** ConnectionManager の唯一の接続 (EPGStation は接続を作らない) */
const CONNECTION_ID = 0;

/**
 * SOAP の制御要求 (/control/cd, /control/cm) を処理する。
 * 読み取りのアクションだけを実装し、書き込み系 (CreateObject 等) は 401 の fault にする
 */
export default class DlnaSoapController {
    private readonly contentDirectory: DlnaContentDirectory;
    private readonly systemUpdateId: number;

    /**
     * @param contentDirectory: DlnaContentDirectory
     * @param systemUpdateId: number GetSystemUpdateID で返す値
     */
    private readonly dtcpSource: IDlnaDtcpSource | undefined;

    constructor(contentDirectory: DlnaContentDirectory, systemUpdateId: number, dtcpSource?: IDlnaDtcpSource) {
        this.dtcpSource = dtcpSource;
        this.contentDirectory = contentDirectory;
        this.systemUpdateId = systemUpdateId;
    }

    /**
     * 制御要求を処理する。形式の不備は 400、アクションの失敗は SOAP fault (500) で返す
     * @param request: DlnaControlRequest
     * @return Promise<DlnaControlResponse>
     */
    public async handle(request: DlnaControlRequest): Promise<DlnaControlResponse> {
        const serviceType = request.service === 'cd' ? DLNA_CONTENT_DIRECTORY_TYPE : DLNA_CONNECTION_MANAGER_TYPE;

        if (mediaTypeOf(request.contentType) !== 'text/xml') {
            return badRequest('Content-Type must be text/xml');
        }

        const header = parseSoapActionHeader(request.soapActionHeader);
        if (header === null) {
            return badRequest('SOAPAction header is required');
        }

        const parsed = parseDlnaSoapRequest(request.body);
        if (parsed.ok === false) {
            return badRequest(parsed.reason === 'forbidden-declaration' ? 'DTD is not allowed' : 'Malformed SOAP body');
        }

        const soap = parsed.request;
        if (header.namespace !== serviceType || soap.action !== header.action || soap.namespace !== serviceType) {
            return fault(new DlnaSoapFaultError(DLNA_FAULT.invalidAction, 'Invalid Action'));
        }

        try {
            const reply = await this.dispatch(request.service, soap, request.baseUrl);
            return {
                status: 200,
                contentType: XML_CONTENT_TYPE,
                body: buildSoapActionResponse(serviceType, soap.action, reply),
            };
        } catch (err: unknown) {
            if (err instanceof DlnaSoapFaultError) return fault(err);
            throw err;
        }
    }

    /**
     * アクション名ごとの処理。戻り値は応答の引数 (名前, 値)
     * @param service: DlnaControlService
     * @param soap: DlnaSoapRequest
     * @param baseUrl: string
     * @return Promise<Array<[string, string | number]>>
     * @throws DlnaSoapFaultError 未対応のアクション (401) や引数の不備 (402 / 706)
     */
    private async dispatch(
        service: DlnaControlService,
        soap: DlnaSoapRequest,
        baseUrl: string,
    ): Promise<Array<[string, string | number]>> {
        if (service === 'cd') {
            switch (soap.action) {
                case 'Browse': {
                    const result = await this.contentDirectory.browse({
                        objectId: requiredArg(soap, 'ObjectID'),
                        browseFlag: requiredArg(soap, 'BrowseFlag'),
                        startingIndex: parseBrowseUInt32(requiredArg(soap, 'StartingIndex')),
                        requestedCount: parseBrowseUInt32(requiredArg(soap, 'RequestedCount')),
                        filter: soap.args.Filter,
                        sortCriteria: soap.args.SortCriteria,
                        baseUrl,
                    });
                    return [
                        ['Result', result.result],
                        ['NumberReturned', result.numberReturned],
                        ['TotalMatches', result.totalMatches],
                        ['UpdateID', this.systemUpdateId],
                    ];
                }
                case 'GetSystemUpdateID':
                    return [['Id', this.systemUpdateId]];
                case 'GetSearchCapabilities':
                    return [['SearchCaps', '']];
                case 'GetSortCapabilities':
                    return [['SortCaps', '']];
                default:
                    throw new DlnaSoapFaultError(DLNA_FAULT.invalidAction, 'Invalid Action');
            }
        }

        switch (soap.action) {
            case 'GetProtocolInfo':
                return [
                    [
                        'Source',
                        [
                            'http-get:*:video/mpeg:*',
                            'http-get:*:video/mp4:*',
                            DLNA_LIVE_PROTOCOL_INFO,
                            DLNA_RECORDED_TTS_PROTOCOL_INFO,
                            this.dtcpSource?.getProtocolInfo() ?? '',
                            this.dtcpSource?.getLiveProtocolInfo() ?? '',
                            this.dtcpSource?.getRecordedProtocolInfo() ?? '',
                        ]
                            .filter(v => v !== '')
                            .join(','),
                    ],
                    ['Sink', ''],
                ];
            case 'GetCurrentConnectionIDs':
                return [['ConnectionIDs', String(CONNECTION_ID)]];
            case 'GetCurrentConnectionInfo': {
                if (parseNonNegativeInt(requiredArg(soap, 'ConnectionID')) !== CONNECTION_ID) {
                    throw new DlnaSoapFaultError(DLNA_FAULT.invalidConnectionReference, 'Invalid connection reference');
                }
                return [
                    ['RcsID', -1],
                    ['AVTransportID', -1],
                    ['ProtocolInfo', ''],
                    ['PeerConnectionManager', ''],
                    ['PeerConnectionID', -1],
                    ['Direction', 'Output'],
                    ['Status', 'Unknown'],
                ];
            }
            default:
                throw new DlnaSoapFaultError(DLNA_FAULT.invalidAction, 'Invalid Action');
        }
    }
}

/**
 * Content-Type の media type 部分だけを小文字で返す
 * @param contentType: string | undefined
 * @return string
 */
const mediaTypeOf = (contentType: string | undefined): string => {
    if (typeof contentType !== 'string') return '';
    return contentType.split(';')[0].trim().toLowerCase();
};

/**
 * 必須の引数を取り出す。無ければ 402 (Invalid Args)
 * @param soap: DlnaSoapRequest
 * @param name: string
 * @return string
 */
const requiredArg = (soap: DlnaSoapRequest, name: string): string => {
    const value = soap.args[name];
    if (typeof value !== 'string') {
        throw new DlnaSoapFaultError(DLNA_FAULT.invalidArgs, `Missing argument ${name}`);
    }
    return value;
};

/**
 * 0 以上の 10 進整数として読む。不正なら 402
 * @param text: string
 * @return number
 */
const parseNonNegativeInt = (text: string): number => {
    const trimmed = text.trim();
    if (/^[0-9]{1,15}$/.test(trimmed) === false) {
        throw new DlnaSoapFaultError(DLNA_FAULT.invalidArgs, 'Invalid argument value');
    }
    return Number(trimmed);
};

const parseBrowseUInt32 = (text: string): number => {
    const parsed = parseNonNegativeInt(text);
    if (parsed > 0xffffffff) {
        throw new DlnaSoapFaultError(DLNA_FAULT.invalidArgs, 'Browse argument exceeds ui4');
    }
    return parsed;
};

/** 形式の不備 (HTTP レベル) */
const badRequest = (message: string): DlnaControlResponse => ({
    status: 400,
    contentType: TEXT_CONTENT_TYPE,
    body: escapeXmlText(message),
});

/** SOAP fault (HTTP 500) */
const fault = (error: DlnaSoapFaultError): DlnaControlResponse => ({
    status: 500,
    contentType: XML_CONTENT_TYPE,
    body: buildSoapFault(error),
});
