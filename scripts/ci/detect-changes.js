'use strict';

const fs = require('node:fs');
const targets = ['web', 'android', 'ios', 'sidecar', 'docker'];

function parsePaths(input) {
    return input.split('\0').filter(Boolean);
}

function detectChanges(paths) {
    const result = Object.fromEntries(targets.map(target => [target, false]));
    const enable = (...names) => names.forEach(name => { result[name] = true; });
    for (const path of paths) {
        if (/^(?:api\.ya?ml|api\.d\.ts)$/.test(path) || /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$/.test(path) || /^(?:\.github\/|scripts\/)/.test(path)) {
            enable(...targets);
        } else if (/^(?:doc\/|img\/|Readme\.md$|LICENSE$)/i.test(path)) {
            continue;
        } else if (/^test\/(?:e2e|visual)\//.test(path)) {
            enable('web');
        } else if (path.startsWith('client/')) {
            enable('web', 'android', 'ios', 'docker');
        } else if (path.startsWith('mobile/android/')) {
            enable('android');
        } else if (path.startsWith('mobile/ios/')) {
            enable('ios');
        } else if (path.startsWith('mobile/')) {
            enable('android', 'ios');
        } else if (path.startsWith('dlna-sidecar/')) {
            enable('sidecar', 'docker');
        } else if (/^src\/(?:util|model)\//.test(path)) {
            // client は src/util と src/model の一部を直接 import する
            enable('web', 'android', 'ios', 'docker');
        } else if (path.startsWith('src/')) {
            enable('web', 'docker');
        } else if (/^(?:test\/|config\/|tools\/|Dockerfile\.|\.dockerignore$)/.test(path)) {
            enable('docker');
        } else {
            enable(...targets);
        }
    }
    return result;
}

if (require.main === module) {
    const result = detectChanges(parsePaths(fs.readFileSync(0, 'utf8')));
    const output = Object.entries(result).map(([key, value]) => `${key}=${value}\n`).join('');
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, output);
    else process.stdout.write(output);
}
module.exports = { detectChanges, parsePaths };
