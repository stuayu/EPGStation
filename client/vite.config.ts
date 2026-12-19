import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig, type Plugin } from 'vite';
import { patchMpegtsDist } from './mpegtsAdtsPatch.js';

const clientDirectory = fileURLToPath(new URL('.', import.meta.url));
const mpegtsDistPath = join(clientDirectory, 'node_modules', 'mpegts.js', 'dist', 'mpegts.js');
const normalizedMpegtsDistPath = mpegtsDistPath.replaceAll('\\', '/');

const normalizeModuleId = (id: string): string => id.split('?')[0].replaceAll('\\', '/');

const isMpegtsDistPath = (id: string): boolean => normalizeModuleId(id) === normalizedMpegtsDistPath;

/** mpegts.js の本番 bundle に AAC ADTS 偽同期対策と副音声の初期指定を適用する。 */
const mpegtsAdtsPatchPlugin = (): Plugin => ({
    name: 'epgstation-mpegts-adts-patch',
    enforce: 'pre',
    transform(code, id) {
        if (isMpegtsDistPath(id) === false) return null;
        return { code: patchMpegtsDist(code), map: null };
    },
});

/** Vite dev の optimizeDeps (esbuild) にも同じ mpegts.js 修正を適用する。 */
const mpegtsAdtsPatchEsbuildPlugin = () => ({
    name: 'epgstation-mpegts-adts-patch',
    setup(build: {
        onLoad: (
            options: { filter: RegExp },
            callback: (args: { path: string }) => { contents: string; loader: 'js' } | undefined | Promise<{ contents: string; loader: 'js' } | undefined>,
        ) => void;
    }) {
        build.onLoad(
            { filter: /(?:^|[\\/])node_modules[\\/]mpegts\.js[\\/]dist[\\/]mpegts\.js$/ },
            args => {
                if (isMpegtsDistPath(args.path) === false) return;
                return { contents: patchMpegtsDist(readFileSync(args.path, 'utf8')), loader: 'js' };
            },
        );
    },
});

const collectFiles = (directory: string, root = directory): string[] => {
    const files: string[] = [];
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) files.push(...collectFiles(path, root));
        else files.push(relative(root, path).split(sep).join('/'));
    }
    return files;
};

/** プラグイン最終処理で消える論理chunkをキャッシュせず、実際に配信する成果物だけでSWを作る。 */
const serviceWorkerPlugin = (): Plugin => {
    const workerName = 'serviceWorker.js';
    let initialBundleFiles: string[] = [];
    return {
        name: 'epgstation-service-worker',
        generateBundle(_options, bundle) {
            initialBundleFiles = Object.keys(bundle);
        },
        writeBundle: {
            order: 'post',
            sequential: true,
            handler(options, bundle) {
                if (typeof options.dir !== 'string') throw new Error('Cannot determine service-worker output directory');
                const outputDir = resolve(options.dir);
                const publicDir = join(clientDirectory, 'public');
                const template = readFileSync(join(clientDirectory, 'serviceWorker.template.js'), 'utf8');
                const workerUtil = readFileSync(join(clientDirectory, 'serviceWorkerUtil.js'), 'utf8');
                const actual = new Set(collectFiles(outputDir).filter(file => file !== workerName && !file.startsWith('.vite/')));
                const check = (asset: string, source: string) => {
                    if (!actual.has(asset)) throw new Error(`Missing app asset "${asset}" referenced by "${source}"`);
                };
                check('index.html', 'app root');
                const html = readFileSync(join(outputDir, 'index.html'), 'utf8');
                // 同一生成物のHTMLが参照するスクリプト/stylesheet/preloadも必須。ルート相対の公開URLや外部URLは別管理。
                for (const match of html.matchAll(/(?:src|href)=["'](?:\.\/)?(assets\/[^"'?#]+)(?:[?#][^"']*)?["']/gu)) {
                    check(match[1], 'index.html');
                }
                for (const filename of collectFiles(publicDir)) check(filename, 'public directory');
                const ignoredMetadata = new Set<string>();
                const emittedText = [...actual].filter(file => /\.(?:m?js|css|html)$/u.test(file))
                    .map(file => readFileSync(join(outputDir, file), 'utf8'));
                for (const [filename, asset] of Object.entries(bundle)) {
                    if (!actual.has(filename) || asset.type !== 'chunk') continue;
                    const extended = asset as typeof asset & {
                        viteMetadata?: { importedCss?: Set<string>; importedAssets?: Set<string> };
                        referencedFiles?: readonly string[];
                    };
                    const viteMeta = extended.viteMetadata;
                    const refs = [...asset.imports, ...asset.dynamicImports, ...(extended.referencedFiles ?? []),
                        ...(viteMeta?.importedCss ?? []), ...(viteMeta?.importedAssets ?? [])];
                    for (const ref of refs) {
                        // emitted graph uses output-relative file names, not node module specifiers.
                        if (!/^(?:assets\/|[^/]+\.(?:css|m?js|wasm)$)/u.test(ref) || actual.has(ref)) continue;
                        // Rolldown can retain imports to a chunk it replaced/removed in output metadata.
                        // Never suppress an unresolved URL actually surviving in emitted JS/CSS/HTML.
                        const tail = ref.slice(ref.lastIndexOf('/') + 1);
                        if (emittedText.some(text => text.includes(tail))) check(ref, filename);
                        ignoredMetadata.add(ref);
                    }
                }
                const precacheUrls = [...actual].sort();
                const versionHash = createHash('sha256').update(precacheUrls.join('\n')).update(template).update(workerUtil);
                // 静的資材の内容・実際に配布されるindex.htmlまで、同じ名前の変更を区別する。
                for (const filename of precacheUrls) {
                    versionHash.update(filename).update(readFileSync(join(outputDir, filename)));
                }
                const cacheVersion = versionHash.digest('hex').slice(0, 16);
                const omitted = [...new Set([...initialBundleFiles.filter(file => !actual.has(file) && file !== workerName), ...ignoredMetadata])].sort();
                if (omitted.length) this.info(`Omitted non-emitted service-worker entries: ${omitted.join(', ')}`);
                const source = template
                    .replace('__EPGSTATION_SERVICE_WORKER_UTIL__', `${workerUtil}\nself.EpgStationServiceWorkerUtil = { classifyServiceWorkerRequest };`)
                    .replace('__EPGSTATION_APP_CACHE_NAME__', JSON.stringify(`epgstation-app-${cacheVersion}`))
                    .replace('__EPGSTATION_PRECACHE_URLS__', JSON.stringify(precacheUrls));
                writeFileSync(join(outputDir, workerName), source, { flag: 'w' });
            },
        },
    };
};

export default defineConfig({
    base: './',
    plugins: [vue(), mpegtsAdtsPatchPlugin(), serviceWorkerPlugin()],
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    optimizeDeps: {
        exclude: ['mpeg2toh264/player', 'mpeg2toh264/yadif'],
        esbuildOptions: { plugins: [mpegtsAdtsPatchEsbuildPlugin()] },
    },
    build: { outDir: 'dist', emptyOutDir: true },
});
