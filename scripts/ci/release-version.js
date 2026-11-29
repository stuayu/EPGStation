'use strict';

// VersionUtil の比較規則を保ちつつ、Release が受け付けるタグ形式を限定する。
const TAG = /^\d+\.\d+\.\d+-stuayu(?:-\d{6})?(?:-(?:alpha|beta|rc)(?:[.-]\d+)?)*$/i;
const NUMERIC = /^\d+$/;
const DATE = /^\d{6}$/;

function classify(tag) {
    const valid = typeof tag === 'string' && TAG.test(tag);
    return { valid, prerelease: valid && /(?:^|[-.])(?:alpha|beta|rc)(?:$|[-.])/i.test(tag) };
}

function parse(tag) {
    const [base, ...parts] = tag.split('-');
    const pre = parts.join('-').split(/[-.]/).filter(Boolean);
    const date = pre.length && DATE.test(pre[pre.length - 1]) ? Number(pre.pop()) : null;
    return { base: base.split('.').map(Number), pre, date };
}

function compare(a, b) {
    if (!classify(a).valid || !classify(b).valid) throw new Error('invalid release tag');
    const x = parse(a);
    const y = parse(b);
    for (let i = 0; i < 3; i++) {
        if (x.base[i] !== y.base[i]) return x.base[i] < y.base[i] ? -1 : 1;
    }
    const length = Math.max(x.pre.length, y.pre.length);
    for (let i = 0; i < length; i++) {
        const p = x.pre[i];
        const q = y.pre[i];
        if (p === undefined) return -1;
        if (q === undefined) return 1;
        if (p === q) continue;
        const pn = NUMERIC.test(p);
        const qn = NUMERIC.test(q);
        if (pn && qn) return Number(p) - Number(q) < 0 ? -1 : 1;
        if (pn !== qn) return pn ? -1 : 1;
        return p < q ? -1 : 1;
    }
    if (x.date === null || y.date === null || x.date === y.date) return 0;
    return x.date < y.date ? -1 : 1;
}

module.exports = { classify, compare };
