import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

const UDN_PATTERN = /^uuid:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** 機器 ID の保存ファイルを読む口 (テストで差し替える) */
export interface DlnaIdentityIo {
    read(filePath: string): string | null;
    write(filePath: string, text: string): void;
}

/**
 * 保存ファイル (JSON `{ "udn": "uuid:..." }`) から UDN を取り出す。壊れていれば null
 * @param text: string
 * @return string | null
 */
export const parseDlnaUdnFile = (text: string): string | null => {
    try {
        const value: unknown = JSON.parse(text);
        if (typeof value !== 'object' || value === null) return null;
        const udn = (value as { udn?: unknown }).udn;
        return typeof udn === 'string' && UDN_PATTERN.test(udn) ? udn : null;
    } catch {
        return null;
    }
};

/**
 * 新しい UDN を作る
 * @return string
 */
export const createDlnaUdn = (): string => `uuid:${randomUUID()}`;

/**
 * 保存済みの UDN を返す。無い・壊れている場合だけ作り直して保存する (1 回だけ生成する)
 * @param filePath: string
 * @param io: DlnaIdentityIo
 * @param makeUdn: () => string
 * @return string
 */
export const loadOrCreateDlnaUdn = (
    filePath: string,
    io: DlnaIdentityIo,
    makeUdn: () => string = createDlnaUdn,
): string => {
    const existing = io.read(filePath);
    const current = existing === null ? null : parseDlnaUdnFile(existing);
    if (current !== null) return current;

    const udn = makeUdn();
    io.write(filePath, JSON.stringify({ udn }, null, 2));
    return udn;
};

/** 実ファイルを使う既定の入出力 (一時ファイルへ書いてから置き換える) */
export const defaultDlnaIdentityIo: DlnaIdentityIo = {
    read: filePath => {
        try {
            return fs.readFileSync(filePath, 'utf8');
        } catch {
            return null;
        }
    },
    write: (filePath, text) => {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const tmp = `${filePath}.tmp`;
        fs.writeFileSync(tmp, text, 'utf8');
        fs.renameSync(tmp, filePath);
    },
};
