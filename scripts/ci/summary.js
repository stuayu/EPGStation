'use strict';
const fs = require('node:fs');

function renderSummary(data) {
    const escape = value => String(value).replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
    const rows = ['## CI measurements', '', '| Metric | Value |', '| --- | --- |'];
    for (const [key, value] of Object.entries(data)) {
        if (key === 'artifacts' && value && typeof value === 'object') {
            for (const [name, bytes] of Object.entries(value)) rows.push(`| ${escape(name)} | ${escape(bytes)} bytes |`);
        } else {
            const unit = ['install', 'build', 'test', 'archive'].includes(key) && value !== '' && Number.isFinite(Number(value)) ? ' s' : '';
            rows.push(`| ${escape(key)} | ${escape(value)}${unit} |`);
        }
    }
    return `${rows.join('\n')}\n`;
}

if (require.main === module) {
    try {
        const output = renderSummary(JSON.parse(process.env.CI_SUMMARY_JSON || '{}'));
        if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, output);
        else process.stdout.write(output);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
module.exports = { renderSummary };
