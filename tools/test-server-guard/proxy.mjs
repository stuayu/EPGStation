/**
 * 実機テストサーバへ「読み取りだけ」を通す透過プロキシ。
 *
 * ブラウザ自動操作やスクリプトが、ボタン名の除外リストをすり抜けて書き込み (予約・紐付け・削除・設定変更など)
 * を送ってしまう事故を、文言ではなくリクエストの遮断で防ぐ。GET / HEAD / OPTIONS だけを通し、
 * ストリームの維持・停止と socket.io の送信だけを許可リストで明示する。それ以外は 405 を返して記録する。
 *
 * 使い方:
 *   node tools/test-server-guard/proxy.mjs --target https://fuku-epgs.stuayu.com --static client/dist --port 4180
 *   その後、検証は http://127.0.0.1:4180 に対して行う (実サーバへ直接接続しない)。
 *
 * 引数:
 *   --target  転送先 (https のみ)
 *   --static  指定すると、/api・/socket.io・/streamfiles 以外をそのディレクトリから静的配信する (client/dist など)
 *   --port    待受ポート (既定 4180。127.0.0.1 のみ)
 *   --log     遮断記録の出力先 (既定: 標準エラー)
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';

const args = Object.fromEntries(
    process.argv
        .slice(2)
        .map((value, index, all) => (value.startsWith('--') ? [value.slice(2), all[index + 1]] : null))
        .filter(Boolean),
);
const target = new URL(args.target ?? '');
if (target.protocol !== 'https:') throw new Error('--target には https の URL を指定すること');
const port = Number(args.port ?? 4180);
const staticRoot = args.static === undefined ? null : path.resolve(args.static);
const logStream = args.log === undefined ? null : fs.createWriteStream(args.log, { flags: 'a' });

/** 読み取りとして通すメソッド */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * 書き込み系でも通すもの。自分で開始したストリームの維持と停止、socket.io のポーリング送信だけ。
 * 予約・ルール・シリーズ・設定・録画・DLNA などの変更系は含めない
 */
const WRITE_ALLOWLIST = [
    { method: 'PUT', pattern: /^\/api\/streams\/\d+\/keep$/ },
    { method: 'DELETE', pattern: /^\/api\/streams\/\d+$/ },
    { method: 'POST', pattern: /^\/socket\.io\// },
];

const blocked = [];

/**
 * 遮断を記録する
 * @param {string} method
 * @param {string} url
 */
function recordBlocked(method, url) {
    const line = `${new Date().toISOString()} BLOCKED ${method} ${url.split('?')[0]}\n`;
    blocked.push(line.trim());
    process.stderr.write(line);
    logStream?.write(line);
}

/**
 * このリクエストを転送してよいか
 * @param {string} method
 * @param {string} url
 * @returns {boolean}
 */
function isAllowed(method, url) {
    if (READ_METHODS.has(method)) return true;
    const pathname = url.split('?')[0];
    return WRITE_ALLOWLIST.some(rule => rule.method === method && rule.pattern.test(pathname));
}

/**
 * 静的ファイルを返す。SPA なので存在しないパスは index.html を返す
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 */
function serveStatic(req, res) {
    const pathname = decodeURIComponent((req.url ?? '/').split('?')[0]);
    let file = path.join(staticRoot, pathname);
    if (!file.startsWith(staticRoot)) {
        res.writeHead(403).end();
        return;
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(staticRoot, 'index.html');
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
}

const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    const isBackend = url.startsWith('/api/') || url.startsWith('/socket.io') || url.startsWith('/streamfiles') || url === '/manifest.json';
    if (staticRoot !== null && !isBackend) {
        serveStatic(req, res);
        return;
    }
    if (!isAllowed(req.method ?? 'GET', url)) {
        recordBlocked(req.method ?? '?', url);
        res.writeHead(405, { 'Content-Type': 'application/json', 'X-Test-Server-Guard': 'blocked' });
        res.end(JSON.stringify({ code: 405, message: 'blocked by test-server-guard (read-only)' }));
        return;
    }
    const upstream = https.request(
        { host: target.hostname, port: target.port || 443, method: req.method, path: url, headers: { ...req.headers, host: target.host } },
        upstreamRes => {
            res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
            upstreamRes.pipe(res);
        },
    );
    upstream.on('error', error => {
        if (!res.headersSent) res.writeHead(502);
        res.end(String(error.message));
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
});

// WebSocket (socket.io) は GET の Upgrade なので通す。socket.io のパス以外の Upgrade は拒否する
server.on('upgrade', (req, socket, head) => {
    const url = req.url ?? '/';
    if (!url.startsWith('/socket.io') && !url.includes('/api/')) {
        recordBlocked('UPGRADE', url);
        socket.destroy();
        return;
    }
    const upstream = tls.connect({ host: target.hostname, port: target.port || 443, servername: target.hostname }, () => {
        const headers = Object.entries({ ...req.headers, host: target.host })
            .map(([key, value]) => `${key}: ${value}`)
            .join('\r\n');
        upstream.write(`${req.method} ${url} HTTP/1.1\r\n${headers}\r\n\r\n`);
        if (head.length > 0) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
    socket.on('close', () => upstream.destroy());
});

server.listen(port, '127.0.0.1', () => {
    process.stderr.write(`test-server-guard: http://127.0.0.1:${port} -> ${target.origin} (read-only${staticRoot ? `, static=${staticRoot}` : ''})\n`);
});

process.on('SIGINT', () => {
    process.stderr.write(`blocked requests: ${blocked.length}\n`);
    process.exit(0);
});
