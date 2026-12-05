import * as path from 'path';
import { ImportDirInfo } from '../../IConfigFile';

/** 取り込みフォルダー名に使える文字 (録画ディレクトリ名と同様に、DB の親ディレクトリ名として保存するため制限する) */
const IMPORT_DIR_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * 画面から保存する取り込みフォルダー (config.importDirs) の一覧を検証する。
 * 名前は DB の親ディレクトリ名として使われるため、重複・録画ディレクトリ名との衝突・予約名 (tmp) は許さない
 * (衝突すると、別のフォルダーのファイルとして解決されてしまう)。
 * 例外のメッセージは 'ImportDirsInvalid:<理由>' の形にする (API で 400 へ振り分けるため)
 * @param value: unknown 画面から届いた値
 * @param recordedNames: string[] 録画ディレクトリ (config.recorded) の名前
 * @return ImportDirInfo[] 整えた一覧 (前後の空白を除いたもの)
 * @throws Error ImportDirsInvalid:...
 */
export function validateImportDirs(value: unknown, recordedNames: string[]): ImportDirInfo[] {
    if (Array.isArray(value) === false) {
        throw new Error('ImportDirsInvalid:importDirs must be an array');
    }

    const result: ImportDirInfo[] = [];
    const names = new Set<string>();
    const paths = new Set<string>();
    for (const item of value as unknown[]) {
        if (typeof item !== 'object' || item === null) {
            throw new Error('ImportDirsInvalid:each entry must be an object');
        }
        const record = item as Record<string, unknown>;
        const name = typeof record.name === 'string' ? record.name.trim() : '';
        const dirPath = typeof record.path === 'string' ? record.path.trim() : '';

        if (IMPORT_DIR_NAME_PATTERN.test(name) === false) {
            throw new Error('ImportDirsInvalid:name must be 1-64 characters of A-Z a-z 0-9 _ . -');
        }
        if (name === 'tmp' || recordedNames.includes(name)) {
            throw new Error(`ImportDirsInvalid:name conflicts with a recorded directory: ${name}`);
        }
        if (names.has(name)) {
            throw new Error(`ImportDirsInvalid:duplicated name: ${name}`);
        }
        if (dirPath === '' || path.isAbsolute(dirPath) === false) {
            throw new Error(`ImportDirsInvalid:path must be an absolute path: ${name}`);
        }
        const normalized = path.resolve(dirPath);
        if (paths.has(normalized)) {
            throw new Error(`ImportDirsInvalid:duplicated path: ${normalized}`);
        }
        names.add(name);
        paths.add(normalized);
        result.push({ name, path: dirPath });
    }

    return result;
}
