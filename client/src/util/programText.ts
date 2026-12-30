// EPG の拡張説明 (◇見出し / 【役割】) を読みやすい単位に分ける純粋関数。
// DB 保存時は `◇見出し\n本文` の形になるため (src/model/db/ProgramDB.ts)、
// 先頭行を見出しとして扱う。見出しが無い本文は title '' の text になる。

export interface ProgramTextGroup {
    label: string;
    names: string[];
}

export interface ProgramTextSection {
    title: string;
    kind: 'text' | 'cast' | 'staff';
    /** kind が text のときだけ入れる段落 */
    paragraphs: string[];
    /** kind が cast / staff のときだけ入れるグループ */
    groups: ProgramTextGroup[];
}

// 1 段落が 90 文字を超えたら文の区切りで改行する。改行自体も段落の境界にする。
const MAX_PARAGRAPH_LENGTH = 90;

function splitSentences(line: string): string[] {
    const result: string[] = [];
    let buffer = '';
    for (const sentence of line.match(/[^。!?！？]*[。!?！？]+[)）」』]*|[^。!?！？]+$/g) ?? []) {
        buffer += sentence;
        if (buffer.length >= MAX_PARAGRAPH_LENGTH) {
            result.push(buffer.trim());
            buffer = '';
        }
    }
    if (buffer.trim() !== '') result.push(buffer.trim());
    return result;
}

function paragraphs(body: string): string[] {
    return body
        .split(/\n+/)
        .flatMap(splitSentences)
        .filter(paragraph => paragraph !== '');
}

// 、・,・，・改行は常に区切り。空白は括弧の外にいる時だけ区切るが、
// 次の語に開き括弧があれば (例: 「田中 太郎（たなか たろう）」) その語は前名の注記なのでつなぐ。
function splitNames(body: string): string[] {
    const result: string[] = [];
    let current = '';
    let depth = 0;
    const flush = (): void => {
        const name = current.trim();
        if (name !== '') result.push(name);
        current = '';
    };
    for (let i = 0; i < body.length; i++) {
        const char = body[i];
        if (char === '(' || char === '（') depth++;
        else if (char === ')' || char === '）') depth = Math.max(0, depth - 1);
        if (char === '、' || char === ',' || char === '，' || char === '\n') {
            flush();
        } else if (char === ' ' || char === '\t' || char === '\r' || char === '　') {
            if (depth === 0) {
                const nextWord = body.slice(i + 1).split(/[\s、,，\n]/, 1)[0] ?? '';
                if (nextWord.includes('(') === false && nextWord.includes('（') === false) {
                    flush();
                    continue;
                }
            }
            current += ' ';
        } else {
            current += char;
        }
    }
    flush();
    return result;
}

function groups(body: string): ProgramTextGroup[] {
    const parts = body.split(/【([^】]*)】/);
    const result: ProgramTextGroup[] = [];
    if (parts[0].trim() !== '') result.push({ label: '', names: splitNames(parts[0]) });
    for (let i = 1; i < parts.length; i += 2) {
        result.push({ label: parts[i], names: splitNames(parts[i + 1] ?? '') });
    }
    return result.filter(group => group.label !== '' || group.names.length > 0);
}

const kindOf = (title: string, body: string): ProgramTextSection['kind'] => {
    if (/出演|キャスト|ゲスト|司会/.test(title)) return 'cast';
    // 役割ごとの【】が無いスタッフ情報は、本文のまま読む方が自然
    if (/スタッフ|制作|音楽|原作|脚本|監督/.test(title) && body.includes('【')) return 'staff';
    return 'text';
};

export function parseProgramText(value: string): ProgramTextSection[] {
    const merged: { title: string; body: string }[] = [];
    value.split('◇').forEach((chunk, index) => {
        if (chunk.trim() === '') return;
        let title = '';
        let body = chunk.trim();
        if (index > 0) {
            const newline = chunk.indexOf('\n');
            const firstLine = newline === -1 ? chunk.trim() : chunk.slice(0, newline).trim();
            // 先頭行が短く、文末の句読点を持たなければ見出しとみなす
            if (firstLine.length > 0 && firstLine.length <= 20 && !/[。!?！？]/.test(firstLine)) {
                title = firstLine.replace(/[0-9０-９]+$/, '').trim();
                body = newline === -1 ? '' : chunk.slice(newline + 1).trim();
            }
        }
        const last = merged[merged.length - 1];
        // 「番組内容2」のように通し番号が付いた見出しは、前の同名の本文へつなぐ
        if (title !== '' && last !== undefined && last.title === title) {
            last.body += `\n${body}`;
        } else {
            merged.push({ title, body });
        }
    });
    return merged
        .filter(section => section.title !== '' || section.body !== '')
        .map(({ title, body }) => {
            const kind = kindOf(title, body);
            return {
                title,
                kind,
                paragraphs: kind === 'text' ? paragraphs(body) : [],
                groups: kind === 'text' ? [] : groups(body),
            };
        });
}

/** URL を区間へ分ける。URL の末尾の句読点は本文へ残す (LinkifyTextUtil と同じ終端規則)。 */
export function splitLinks(value: string): { text: string; href: string | null }[] {
    const parts = value.split(/(https?:\/\/[^\x00-\x20\x7f-\uffff"'<>`)\]}]+)/);
    const result: { text: string; href: string | null }[] = [];
    for (const part of parts) {
        if (part === '') continue;
        if (/^https?:\/\//.test(part)) {
            const href = part.replace(/[.,;:!?]+$/, '');
            const tail = part.slice(href.length);
            result.push({ text: href, href });
            if (tail !== '') result.push({ text: tail, href: null });
        } else {
            result.push({ text: part, href: null });
        }
    }
    return result;
}
