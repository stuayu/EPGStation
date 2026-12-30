import { XMLParser } from 'fast-xml-parser';

// EDCB の予約リスト / 録画情報応答 (XML) をパースする。
// fast-xml-parser の使い方は SyobocalXml.ts に合わせ、parseTagValue: false で全タグ値を
// 文字列化する (数字のみの title も文字列のまま)。数値化・日時変換は自前のヘルパーで行い、
// 実行環境のタイムゾーンに依存させない。不正 XML・必須項目の欠落は例外として上位へ伝える
// (0件と誤魔化さない)。
const parser = new XMLParser({
    ignoreAttributes: true,
    trimValues: true,
    parseTagValue: false,
    processEntities: true,
});

export interface EdcbReserve {
    id: number;
    title: string;
    startAt: number;
    endAt: number;
    serviceName: string;
    networkId: number;
    transportStreamId: number;
    serviceId: number;
    eventId: number | null;
    enabled: boolean;
    priority: number;
    recMode: number;
    startMarginSec: number | null;
    endMarginSec: number | null;
    comment: string;
}

export interface EdcbRecInfo {
    id: number;
    filePath: string;
    title: string;
    startAt: number;
    endAt: number;
    networkId: number;
    transportStreamId: number;
    serviceId: number;
    eventId: number | null;
    drops: number;
    scrambles: number;
    recStatus: number;
    comment: string;
}

/**
 * 必須数値フィールドを整数へ変換する。値は文字列または数値で、トリム後に整数表記
 * (/^-?\d+$/) であり、安全な整数範囲 (Number.isSafeInteger) に収まること。
 * 満たさなければ例外を投げる。
 * @param value: unknown タグ値 (parseTagValue: false により通常は文字列)
 * @param field: string エラーメッセージに載せる識別子 (例: 'reserveinfo.ID')
 * @return number 整数値
 * @throws Error 値が整数でない・安全整数範囲外・型不正
 */
function toInt(value: unknown, field: string): number {
    if (typeof value !== 'string' && typeof value !== 'number') {
        throw new Error(`EdcbXml: invalid ${field}`);
    }
    const trimmed = String(value).trim();
    if (/^-?\d+$/.test(trimmed) === false) {
        throw new Error(`EdcbXml: invalid ${field}`);
    }
    const num = Number(trimmed);
    if (Number.isSafeInteger(num) === false) {
        throw new Error(`EdcbXml: invalid ${field}`);
    }
    return num;
}

/**
 * 文字列フィールドを返す。タグが無ければ空文字、あれば String(value)。
 * 数値だけの値 (例: title '12345') も文字列のまま保持する。
 * @param value: unknown タグ値
 * @return string 文字列化済み値 (無ければ '')
 */
function toStr(value: unknown): string {
    if (value === null || typeof value === 'undefined') return '';
    return String(value);
}

/**
 * eventId を返す。タグが無ければ null。値が整数なら toInt で検証し、65535 (時刻指定予約)
 * なら null、それ以外は数値のまま。非整数は例外を投げる。
 * @param value: unknown eventID タグ値
 * @param field: string エラーメッセージに載せる識別子
 * @return number | null
 * @throws Error 値が存在するが整数でない
 */
function toEventId(value: unknown, field: string): number | null {
    if (value === null || typeof value === 'undefined') return null;
    const num = toInt(value, field);
    if (num === 65535) return null;
    return num;
}

/**
 * EDCB の startDate / startTime を日本時間 (UTC+9 固定) の unix ミリ秒へ変換する。
 * Date.UTC はタイムゾーン非依存のため実行環境の TZ に左右されない (Date.parse /
 * new Date(string) は使わない)。実在しない日 (例 2026-02-30) は丸め込みで誤魔化さず、
 * 計算結果の UTC 成分が入力と一致することを確認して例外を投げる。
 * @param startDate: unknown 日付タグ (yyyy[-/]m[-/]d)
 * @param startTime: unknown 時刻タグ (h:mm:ss)
 * @return number unix ミリ秒 (JST)
 * @throws Error 形式不一致・欠落・範囲外・実在しない日
 */
function toJstMillis(startDate: unknown, startTime: unknown): number {
    if (typeof startDate !== 'string' || typeof startTime !== 'string') {
        throw new Error('EdcbXml: invalid startDate/startTime');
    }
    const dateMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(startDate.trim());
    const timeMatch = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(startTime.trim());
    if (dateMatch === null || timeMatch === null) {
        throw new Error('EdcbXml: invalid startDate/startTime');
    }
    const year = Number(dateMatch[1]);
    const month = Number(dateMatch[2]);
    const day = Number(dateMatch[3]);
    const hour = Number(timeMatch[1]);
    const minute = Number(timeMatch[2]);
    const second = Number(timeMatch[3]);
    if (
        month < 1 ||
        month > 12 ||
        day < 1 ||
        day > 31 ||
        hour < 0 ||
        hour > 23 ||
        minute < 0 ||
        minute > 59 ||
        second < 0 ||
        second > 59
    ) {
        throw new Error('EdcbXml: invalid startDate/startTime');
    }
    const utc = Date.UTC(year, month - 1, day, hour, minute, second);
    const check = new Date(utc);
    if (
        check.getUTCFullYear() !== year ||
        check.getUTCMonth() !== month - 1 ||
        check.getUTCDate() !== day ||
        check.getUTCHours() !== hour ||
        check.getUTCMinutes() !== minute ||
        check.getUTCSeconds() !== second
    ) {
        throw new Error('EdcbXml: invalid startDate/startTime');
    }
    return utc - 9 * 3600 * 1000;
}

/**
 * entry.items 配下から指定タグの要素を配列へ正規化する。fast-xml-parser は 1件なら
 * オブジェクト、複数列なら配列を返すため両方さばく。items が無い・空・要素が無ければ
 * 空配列を返す (0件でも例外を投げない)。
 * @param container: unknown entry.items の値
 * @param tag: string 探索するタグ名 (例: 'reserveinfo')
 * @return Array<Record<string, unknown>> 要素配列
 */
function toElementArray(container: unknown, tag: string): Array<Record<string, unknown>> {
    if (container === null || typeof container !== 'object') return [];
    const value = (container as Record<string, unknown>)[tag];
    if (value === null || typeof value === 'undefined') return [];
    if (Array.isArray(value)) {
        return value.filter((v): v is Record<string, unknown> => v !== null && typeof v === 'object');
    }
    if (typeof value === 'object') return [value as Record<string, unknown>];
    return [];
}

/**
 * 応答 XML をパースし、ルート直下の <entry> を返す。無いかオブジェクトでなければ例外を
 * 投げる。parser.parse の例外 (不正 XML) はそのまま伝播させる。
 * @param xml: string 応答本文
 * @return Record<string, unknown> entry オブジェクト
 * @throws Error <entry> が無いかオブジェクトでない
 */
function parseEntry(xml: string): Record<string, unknown> {
    const root: unknown = parser.parse(xml);
    const entry = root !== null && typeof root === 'object' ? (root as Record<string, unknown>).entry : undefined;
    if (entry === null || typeof entry !== 'object') {
        throw new Error('EdcbXml: <entry> not found');
    }
    return entry as Record<string, unknown>;
}

/**
 * 1 件の reserveinfo を EdcbReserve へ変換する。必須数値・日時・recsetting を検証し、
 * 不正な場合は例外を投げる。useMargineFlag が 0 ならガード時間は null (タグの値は無視)。
 * @param info: Record<string, unknown> reserveinfo 要素
 * @return EdcbReserve
 * @throws Error 必須項目の欠落・不正
 */
function parseReserveInfo(info: Record<string, unknown>): EdcbReserve {
    const id = toInt(info.ID, 'reserveinfo.ID');
    const title = toStr(info.title);
    const startAt = toJstMillis(info.startDate, info.startTime);
    const duration = toInt(info.duration, 'reserveinfo.duration');
    const endAt = startAt + duration * 1000;
    const serviceName = toStr(info.service_name);
    const networkId = toInt(info.ONID, 'reserveinfo.ONID');
    const transportStreamId = toInt(info.TSID, 'reserveinfo.TSID');
    const serviceId = toInt(info.SID, 'reserveinfo.SID');
    const eventId = toEventId(info.eventID, 'reserveinfo.eventID');
    const comment = toStr(info.comment);

    const recsetting = info.recsetting;
    if (recsetting === null || typeof recsetting !== 'object') {
        throw new Error('EdcbXml: recsetting not found');
    }
    const rec = recsetting as Record<string, unknown>;
    const recEnabled = toInt(rec.recEnabled, 'recsetting.recEnabled');
    const recMode = toInt(rec.recMode, 'recsetting.recMode');
    const priority = toInt(rec.priority, 'recsetting.priority');
    const useMargineFlag = toInt(rec.useMargineFlag, 'recsetting.useMargineFlag');
    let startMarginSec: number | null = null;
    let endMarginSec: number | null = null;
    if (useMargineFlag !== 0) {
        startMarginSec = toInt(rec.startMargine, 'recsetting.startMargine');
        endMarginSec = toInt(rec.endMargine, 'recsetting.endMargine');
    }

    return {
        id,
        title,
        startAt,
        endAt,
        serviceName,
        networkId,
        transportStreamId,
        serviceId,
        eventId,
        enabled: recEnabled === 1,
        priority,
        recMode,
        startMarginSec,
        endMarginSec,
        comment,
    };
}

/**
 * 1 件の recinfo を EdcbRecInfo へ変換する。必須数値・日時を検証し、不正な場合は例外を
 * 投げる。
 * @param info: Record<string, unknown> recinfo 要素
 * @return EdcbRecInfo
 * @throws Error 必須項目の欠落・不正
 */
function parseRecInfo(info: Record<string, unknown>): EdcbRecInfo {
    const id = toInt(info.ID, 'recinfo.ID');
    const filePath = toStr(info.recFilePath);
    const title = toStr(info.title);
    const startAt = toJstMillis(info.startDate, info.startTime);
    const duration = toInt(info.duration, 'recinfo.duration');
    const endAt = startAt + duration * 1000;
    const networkId = toInt(info.ONID, 'recinfo.ONID');
    const transportStreamId = toInt(info.TSID, 'recinfo.TSID');
    const serviceId = toInt(info.SID, 'recinfo.SID');
    const eventId = toEventId(info.eventID, 'recinfo.eventID');
    const drops = toInt(info.drops, 'recinfo.drops');
    const scrambles = toInt(info.scrambles, 'recinfo.scrambles');
    const recStatus = toInt(info.recStatus, 'recinfo.recStatus');
    const comment = toStr(info.comment);

    return {
        id,
        filePath,
        title,
        startAt,
        endAt,
        networkId,
        transportStreamId,
        serviceId,
        eventId,
        drops,
        scrambles,
        recStatus,
        comment,
    };
}

/**
 * 予約リスト応答 (XML) をパースする。<entry>・<total>・各 reserveinfo の必須項目を
 * 検証し、不正な場合は例外を投げる (0件と誤魔化さない)。0件でも例外は投げない。
 * @param xml: string 予約リスト応答
 * @return { total: number; items: EdcbReserve[] } 総数と予約配列
 * @throws Error 不正 XML・<entry>/<total>/必須項目の欠落・不正
 */
export function parseEdcbReserves(xml: string): { total: number; items: EdcbReserve[] } {
    const entry = parseEntry(xml);
    const total = toInt(entry.total, 'total');
    const items = toElementArray(entry.items, 'reserveinfo').map(parseReserveInfo);
    return { total, items };
}

/**
 * 録画情報応答 (XML) をパースする。<entry>・<total>・各 recinfo の必須項目を検証し、
 * 不正な場合は例外を投げる (0件と誤魔化さない)。0件でも例外は投げない。
 * @param xml: string 録画情報応答
 * @return { total: number; items: EdcbRecInfo[] } 総数と録画情報配列
 * @throws Error 不正 XML・<entry>/<total>/必須項目の欠落・不正
 */
export function parseEdcbRecInfos(xml: string): { total: number; items: EdcbRecInfo[] } {
    const entry = parseEntry(xml);
    const total = toInt(entry.total, 'total');
    const items = toElementArray(entry.items, 'recinfo').map(parseRecInfo);
    return { total, items };
}
