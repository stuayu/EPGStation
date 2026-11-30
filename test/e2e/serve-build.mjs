import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const buildDir = fileURLToPath(new URL('../../client/dist', import.meta.url));
const imageDir = fileURLToPath(new URL('../../img', import.meta.url));
const port = 41739;
const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.wasm': 'application/wasm',
};

try {
    await stat(resolve(buildDir, 'index.html'));
} catch {
    throw new Error('client/dist/index.html がありません。先に npm --prefix client run build を実行してください。');
}

createServer(async (request, response) => {
    try {
        const pathname = decodeURIComponent(new URL(request.url, `http://127.0.0.1:${port}`).pathname);
        const isProductImage = pathname.startsWith('/img/');
        const directory = isProductImage ? imageDir : buildDir;
        const assetPath = isProductImage ? pathname.slice('/img'.length) : pathname;
        const file = resolve(directory, assetPath === '/' ? 'index.html' : `.${assetPath}`);
        if (!file.startsWith(directory + sep) || request.method !== 'GET' || !(await stat(file)).isFile()) {
            response.writeHead(404).end();
            return;
        }
        response.writeHead(200, {
            'Content-Type': types[extname(file)] ?? 'application/octet-stream',
            'Cache-Control': 'no-store',
        });
        const stream = createReadStream(file);
        stream.on('error', () => response.destroy());
        response.on('close', () => stream.destroy());
        stream.pipe(response);
    } catch {
        response.writeHead(404).end();
    }
}).listen(port, '127.0.0.1');
