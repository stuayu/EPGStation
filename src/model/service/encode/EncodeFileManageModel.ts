import { injectable } from 'inversify';
import * as path from 'node:path';
import * as fs from 'node:fs';
import IEncodeFileManageModel from './IEncodeFileManageModel';

@injectable()
export default class EncodeFileManageModel implements IEncodeFileManageModel {
    private readonly usedFileNameIndex = new Set<string>();

    /** 同じService内で、空きパスの確認より前に予約する。 */
    public async getFilePath(outputDirPath: string, inputFilePath: string, suffix: string): Promise<string> {
        const base = path.basename(inputFilePath, path.extname(inputFilePath));
        for (let conflict = 0; conflict < 10000; conflict++) {
            const result = path.join(outputDirPath, base + (conflict === 0 ? '' : `(${conflict})`) + suffix);
            const key = path.resolve(result);
            if (this.usedFileNameIndex.has(key)) continue;
            this.usedFileNameIndex.add(key);
            try {
                // dangling symlinkも既存エントリとみなす。アクセス異常は空きとみなさない。
                await fs.promises.lstat(result);
            } catch (err) {
                if ((err as NodeJS.ErrnoException).code === 'ENOENT') return result;
                this.usedFileNameIndex.delete(key);
                throw err;
            }
            this.usedFileNameIndex.delete(key);
        }
        throw new Error('GetFilePathError');
    }

    public release(filePath: string): void {
        this.usedFileNameIndex.delete(path.resolve(filePath));
    }
}
