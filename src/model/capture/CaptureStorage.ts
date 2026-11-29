import { randomBytes } from 'crypto';
import fs from 'fs';
import path from 'path';
import { inject, injectable } from 'inversify';
import IConfiguration from '../IConfiguration';
import ICaptureStorage, { CaptureScanEntry } from './ICaptureStorage';
import { resolveCaptureFilePath } from './CaptureStorePath';

const TEMP_PREFIX = '.tmp-';
const THUMBNAIL_DIR = '.thumbnails';

@injectable()
export default class CaptureStorage implements ICaptureStorage {
    constructor(@inject('IConfiguration') private readonly configuration: IConfiguration) {}

    public getRootDir(): string {
        const configured = this.configuration.getConfig().captureStorageRoot;
        const root =
            typeof configured === 'string' && configured.length > 0
                ? configured
                : path.join(__dirname, '..', '..', '..', 'data', 'captures');

        return path.resolve(root);
    }

    public async saveImage(bytes: Uint8Array, storedName: string): Promise<string> {
        const root = this.getRootDir();
        await fs.promises.mkdir(root, { recursive: true });
        const tempPath = path.join(root, `${TEMP_PREFIX}${randomBytes(8).toString('hex')}`);
        try {
            await fs.promises.writeFile(tempPath, bytes);
            // 同じ画像 (同じ保存名) なら内容は同一なので上書きしてよい
            await fs.promises.rename(tempPath, path.join(root, storedName));
        } catch (err) {
            await fs.promises.rm(tempPath, { force: true }).catch(() => undefined);
            throw err;
        }

        return storedName;
    }

    public resolveFilePath(relativePath: string): string | null {
        return resolveCaptureFilePath(this.getRootDir(), relativePath);
    }

    public async removeImage(relativePath: string): Promise<void> {
        const absolute = this.resolveFilePath(relativePath);
        if (absolute === null) return;
        await fs.promises.rm(absolute, { force: true });
    }

    public async *scanImages(): AsyncGenerator<CaptureScanEntry> {
        const root = this.getRootDir();
        const stack: string[] = [root];
        while (stack.length > 0) {
            const directory = stack.pop() as string;
            let entries: fs.Dirent[];
            try {
                entries = await fs.promises.readdir(directory, { withFileTypes: true });
            } catch {
                continue;
            }
            for (const entry of entries) {
                if (entry.name.startsWith('.') === true) continue;
                const absolutePath = path.join(directory, entry.name);
                if (entry.isDirectory() === true) {
                    stack.push(absolutePath);
                    continue;
                }
                if (entry.isFile() === false) continue;
                try {
                    const stat = await fs.promises.stat(absolutePath);
                    yield {
                        relativePath: path.relative(root, absolutePath),
                        absolutePath,
                        size: stat.size,
                        mtimeMs: stat.mtimeMs,
                    };
                } catch {
                    // 走査中に消えたファイルは対象外
                }
            }
        }
    }

    public async getThumbnailCachePath(sha256: string): Promise<string> {
        const directory = path.join(this.getRootDir(), THUMBNAIL_DIR);
        await fs.promises.mkdir(directory, { recursive: true });

        return path.join(directory, `${sha256}.jpg`);
    }
}
