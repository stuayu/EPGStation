import { escapeXmlText } from './DlnaXml';

export const DLNA_DESCRIPTION_PATH = '/description.xml';
export const DLNA_CONTENT_DIRECTORY_SCPD_PATH = '/cd.xml';
export const DLNA_CONNECTION_MANAGER_SCPD_PATH = '/cm.xml';
export const DLNA_CONTENT_DIRECTORY_CONTROL_PATH = '/control/cd';
export const DLNA_CONNECTION_MANAGER_CONTROL_PATH = '/control/cm';
export const DLNA_CONTENT_DIRECTORY_EVENT_PATH = '/event/cd';
export const DLNA_CONNECTION_MANAGER_EVENT_PATH = '/event/cm';

const SCPD_HEADER =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<scpd xmlns="urn:schemas-upnp-org:service-1-0"><specVersion><major>1</major><minor>0</minor></specVersion>';

/** ContentDirectory:1 の SCPD (Browse / GetSystemUpdateID / GetSearchCapabilities / GetSortCapabilities) */
export const CONTENT_DIRECTORY_SCPD: string =
    SCPD_HEADER +
    '<actionList>' +
    '<action><name>Browse</name><argumentList>' +
    '<argument><name>ObjectID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_ObjectID</relatedStateVariable></argument>' +
    '<argument><name>BrowseFlag</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_BrowseFlag</relatedStateVariable></argument>' +
    '<argument><name>Filter</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_Filter</relatedStateVariable></argument>' +
    '<argument><name>StartingIndex</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_Index</relatedStateVariable></argument>' +
    '<argument><name>RequestedCount</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_Count</relatedStateVariable></argument>' +
    '<argument><name>SortCriteria</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_SortCriteria</relatedStateVariable></argument>' +
    '<argument><name>Result</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_Result</relatedStateVariable></argument>' +
    '<argument><name>NumberReturned</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_Count</relatedStateVariable></argument>' +
    '<argument><name>TotalMatches</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_Count</relatedStateVariable></argument>' +
    '<argument><name>UpdateID</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_UpdateID</relatedStateVariable></argument>' +
    '</argumentList></action>' +
    '<action><name>GetSystemUpdateID</name><argumentList>' +
    '<argument><name>Id</name><direction>out</direction><relatedStateVariable>SystemUpdateID</relatedStateVariable></argument>' +
    '</argumentList></action>' +
    '<action><name>GetSearchCapabilities</name><argumentList>' +
    '<argument><name>SearchCaps</name><direction>out</direction><relatedStateVariable>SearchCapabilities</relatedStateVariable></argument>' +
    '</argumentList></action>' +
    '<action><name>GetSortCapabilities</name><argumentList>' +
    '<argument><name>SortCaps</name><direction>out</direction><relatedStateVariable>SortCapabilities</relatedStateVariable></argument>' +
    '</argumentList></action>' +
    '</actionList>' +
    '<serviceStateTable>' +
    '<stateVariable sendEvents="no"><name>A_ARG_TYPE_ObjectID</name><dataType>string</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>A_ARG_TYPE_BrowseFlag</name><dataType>string</dataType><allowedValueList><allowedValue>BrowseMetadata</allowedValue><allowedValue>BrowseDirectChildren</allowedValue></allowedValueList></stateVariable>' +
    '<stateVariable sendEvents="no"><name>A_ARG_TYPE_Filter</name><dataType>string</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>A_ARG_TYPE_SortCriteria</name><dataType>string</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>A_ARG_TYPE_Index</name><dataType>ui4</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>A_ARG_TYPE_Count</name><dataType>ui4</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>A_ARG_TYPE_UpdateID</name><dataType>ui4</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>A_ARG_TYPE_Result</name><dataType>string</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>SearchCapabilities</name><dataType>string</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>SortCapabilities</name><dataType>string</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>SystemUpdateID</name><dataType>ui4</dataType></stateVariable>' +
    '</serviceStateTable></scpd>';

/** ConnectionManager:1 の SCPD (取得系だけ。接続の作成・切断は無い) */
export const CONNECTION_MANAGER_SCPD: string =
    SCPD_HEADER +
    '<actionList>' +
    '<action><name>GetProtocolInfo</name><argumentList>' +
    '<argument><name>Source</name><direction>out</direction><relatedStateVariable>SourceProtocolInfo</relatedStateVariable></argument>' +
    '<argument><name>Sink</name><direction>out</direction><relatedStateVariable>SinkProtocolInfo</relatedStateVariable></argument>' +
    '</argumentList></action>' +
    '<action><name>GetCurrentConnectionIDs</name><argumentList>' +
    '<argument><name>ConnectionIDs</name><direction>out</direction><relatedStateVariable>CurrentConnectionIDs</relatedStateVariable></argument>' +
    '</argumentList></action>' +
    '<action><name>GetCurrentConnectionInfo</name><argumentList>' +
    '<argument><name>ConnectionID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_ConnectionID</relatedStateVariable></argument>' +
    '<argument><name>RcsID</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_RcsID</relatedStateVariable></argument>' +
    '<argument><name>AVTransportID</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_AVTransportID</relatedStateVariable></argument>' +
    '<argument><name>ProtocolInfo</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_ProtocolInfo</relatedStateVariable></argument>' +
    '<argument><name>PeerConnectionManager</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_ConnectionManager</relatedStateVariable></argument>' +
    '<argument><name>PeerConnectionID</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_ConnectionID</relatedStateVariable></argument>' +
    '<argument><name>Direction</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_Direction</relatedStateVariable></argument>' +
    '<argument><name>Status</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_ConnectionStatus</relatedStateVariable></argument>' +
    '</argumentList></action>' +
    '</actionList>' +
    '<serviceStateTable>' +
    '<stateVariable sendEvents="no"><name>SourceProtocolInfo</name><dataType>string</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>SinkProtocolInfo</name><dataType>string</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>CurrentConnectionIDs</name><dataType>string</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>A_ARG_TYPE_ConnectionStatus</name><dataType>string</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>A_ARG_TYPE_ConnectionManager</name><dataType>string</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>A_ARG_TYPE_Direction</name><dataType>string</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>A_ARG_TYPE_ProtocolInfo</name><dataType>string</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>A_ARG_TYPE_ConnectionID</name><dataType>i4</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>A_ARG_TYPE_AVTransportID</name><dataType>i4</dataType></stateVariable>' +
    '<stateVariable sendEvents="no"><name>A_ARG_TYPE_RcsID</name><dataType>i4</dataType></stateVariable>' +
    '</serviceStateTable></scpd>';

/** 機器記述 (description.xml) を組み立てる。SCPD / control / event の URL は相対パスで書く */
export const buildDeviceDescription = (options: {
    udn: string;
    friendlyName: string;
    compatDeclarations?: boolean;
}): string => {
    const udn = escapeXmlText(options.udn);
    const name = escapeXmlText(options.friendlyName);
    return (
        '<?xml version="1.0" encoding="utf-8"?>' +
        `<root xmlns="urn:schemas-upnp-org:device-1-0" xmlns:dlna="urn:schemas-dlna-org:device-1-0"${options.compatDeclarations === true ? ' xmlns:jlabs="urn:schemas-jlabs-or-jp:device-1-0"' : ''}>` +
        '<specVersion><major>1</major><minor>0</minor></specVersion>' +
        '<device>' +
        '<deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType>' +
        `<friendlyName>${name}</friendlyName>` +
        '<manufacturer>EPGStation</manufacturer>' +
        '<manufacturerURL>https://github.com/stuayu/EPGStation</manufacturerURL>' +
        '<modelName>EPGStation</modelName>' +
        '<modelNumber>1</modelNumber>' +
        `<UDN>${udn}</UDN>` +
        // REGZA の互換確認用 (設定 compatDeclarations)。Panasonic のレコーダーの宣言のうち、配信 (サーバー) に当たるものだけを書く。
        // 録画・取り込み・Move などは提供しないので宣言しない
        (options.compatDeclarations === true
            ? '<dlna:X_DLNADOC>DMS-1.50</dlna:X_DLNADOC><jlabs:X_JLABSDOC>SERVER-1.0</jlabs:X_JLABSDOC><jlabs:X_JLABSCAP>serve-1.0</jlabs:X_JLABSCAP>'
            : '') +
        '<serviceList>' +
        '<service>' +
        '<serviceType>urn:schemas-upnp-org:service:ContentDirectory:1</serviceType>' +
        '<serviceId>urn:upnp-org:serviceId:ContentDirectory</serviceId>' +
        `<SCPDURL>${DLNA_CONTENT_DIRECTORY_SCPD_PATH}</SCPDURL>` +
        `<controlURL>${DLNA_CONTENT_DIRECTORY_CONTROL_PATH}</controlURL>` +
        `<eventSubURL>${DLNA_CONTENT_DIRECTORY_EVENT_PATH}</eventSubURL>` +
        '</service>' +
        '<service>' +
        '<serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType>' +
        '<serviceId>urn:upnp-org:serviceId:ConnectionManager</serviceId>' +
        `<SCPDURL>${DLNA_CONNECTION_MANAGER_SCPD_PATH}</SCPDURL>` +
        `<controlURL>${DLNA_CONNECTION_MANAGER_CONTROL_PATH}</controlURL>` +
        `<eventSubURL>${DLNA_CONNECTION_MANAGER_EVENT_PATH}</eventSubURL>` +
        '</service>' +
        '</serviceList>' +
        '</device>' +
        '</root>'
    );
};
