/** SOAP 本文の上限 (バイト)。超えたら読まずに 413 を返す */
export const DLNA_SOAP_BODY_LIMIT = 64 * 1024;

const MAX_ELEMENT_DEPTH = 32;
const MAX_ELEMENT_COUNT = 512;

/** 解析に成功した SOAP 要求の要点 */
export interface DlnaSoapRequest {
    // Body 直下の最初の要素 (アクション名) の local name
    action: string;
    // アクション要素の名前空間 (サービスタイプ)
    namespace: string;
    // アクション要素の直下にある引数。値は実体参照を展開した文字列
    args: Record<string, string>;
}

/** 解析失敗の理由。DOCTYPE / ENTITY による拒否は別扱いにする */
export type DlnaSoapParseResult =
    { ok: true; request: DlnaSoapRequest } | { ok: false; reason: 'forbidden-declaration' | 'malformed' | 'no-action' };

interface ElementNode {
    name: string;
    namespaces: Record<string, string>;
    children: ElementNode[];
    text: string;
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/**
 * 実体参照 (&amp; 等と &#...; の数値参照) を展開する。未知の名前付き実体は null (拒否)
 * @param text: string
 * @return string | null
 */
export const decodeXmlEntities = (text: string): string | null => {
    let failed = false;
    const decoded = text.replace(/&([^;&\s]{1,12});/g, (_whole, body: string) => {
        if (body.startsWith('#x') || body.startsWith('#X')) {
            const code = Number.parseInt(body.slice(2), 16);
            if (/^[0-9a-fA-F]+$/.test(body.slice(2)) && isXmlCodePoint(code)) return String.fromCodePoint(code);
            failed = true;
            return '';
        }
        if (body.startsWith('#')) {
            const code = Number(body.slice(1));
            if (/^[0-9]+$/.test(body.slice(1)) && isXmlCodePoint(code)) return String.fromCodePoint(code);
            failed = true;
            return '';
        }
        const named = NAMED_ENTITIES[body];
        if (named === undefined) {
            failed = true;
            return '';
        }
        return named;
    });
    // 実体参照の形になっていない & (裸の &) も XML として不正
    if (failed || /&(?![^;&\s]{1,12};)/.test(text)) return null;
    return decoded;
};

const isXmlCodePoint = (code: number): boolean => {
    if (Number.isNaN(code) || code <= 0 || code > 0x10ffff) return false;
    return (
        code === 0x9 ||
        code === 0xa ||
        code === 0xd ||
        (code >= 0x20 && code <= 0xd7ff) ||
        (code >= 0xe000 && code <= 0xfffd) ||
        (code >= 0x10000 && code <= 0x10ffff)
    );
};

const localName = (qualified: string): string => {
    const index = qualified.indexOf(':');
    return index < 0 ? qualified : qualified.slice(index + 1);
};

const prefixOf = (qualified: string): string => {
    const index = qualified.indexOf(':');
    return index < 0 ? '' : qualified.slice(0, index);
};

const ATTRIBUTE_PATTERN = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/**
 * 開始タグの属性から名前空間宣言だけを取り出す
 * @param attributes: string 属性部分
 * @return Record<string, string> 空接頭辞は '' キー
 */
const parseNamespaceDeclarations = (attributes: string): Record<string, string> => {
    const result: Record<string, string> = {};
    ATTRIBUTE_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = ATTRIBUTE_PATTERN.exec(attributes)) !== null) {
        const name = match[1];
        const value = decodeXmlEntities(match[2] ?? match[3] ?? '');
        if (value === null) continue;
        if (name === 'xmlns') result[''] = value;
        else if (name.startsWith('xmlns:')) result[name.slice('xmlns:'.length)] = value;
    }
    return result;
};

/**
 * SOAP 本文を解析し、Body 直下のアクション要素と引数を取り出す。
 * XML パーサーは使わず、EPGStation が必要とする要素だけを安全に読む。
 * DOCTYPE / ENTITY 宣言・CDATA 以外の `<!` 宣言は拒否する (外部実体の展開を防ぐ)
 * @param body: string 本文 (UTF-8 として読んだ文字列)
 * @return DlnaSoapParseResult
 */
export const parseDlnaSoapRequest = (body: string): DlnaSoapParseResult => {
    if (/<!\s*(DOCTYPE|ENTITY)/i.test(body)) return { ok: false, reason: 'forbidden-declaration' };

    const root: ElementNode = { name: '#document', namespaces: {}, children: [], text: '' };
    const stack: ElementNode[] = [root];
    let elementCount = 0;
    let pos = 0;
    const text = body.replace(/^\uFEFF/, '');

    while (pos < text.length) {
        const lt = text.indexOf('<', pos);
        if (lt < 0) {
            if (appendText(stack[stack.length - 1], text.slice(pos)) === false) {
                return { ok: false, reason: 'malformed' };
            }
            break;
        }
        if (lt > pos && appendText(stack[stack.length - 1], text.slice(pos, lt)) === false) {
            return { ok: false, reason: 'malformed' };
        }
        pos = lt;

        if (text.startsWith('<?', pos)) {
            const end = text.indexOf('?>', pos + 2);
            if (end < 0) return { ok: false, reason: 'malformed' };
            pos = end + 2;
        } else if (text.startsWith('<!--', pos)) {
            const end = text.indexOf('-->', pos + 4);
            if (end < 0) return { ok: false, reason: 'malformed' };
            pos = end + 3;
        } else if (text.startsWith('<![CDATA[', pos)) {
            const end = text.indexOf(']]>', pos + 9);
            if (end < 0) return { ok: false, reason: 'malformed' };
            appendText(stack[stack.length - 1], text.slice(pos + 9, end), true);
            pos = end + 3;
        } else if (text.startsWith('<!', pos)) {
            return { ok: false, reason: 'forbidden-declaration' };
        } else if (text.startsWith('</', pos)) {
            const end = text.indexOf('>', pos + 2);
            if (end < 0) return { ok: false, reason: 'malformed' };
            const name = text.slice(pos + 2, end).trim();
            const current = stack.pop();
            if (current === undefined || stack.length === 0 || current.name !== name) {
                return { ok: false, reason: 'malformed' };
            }
            pos = end + 1;
        } else {
            const end = findTagEnd(text, pos);
            if (end < 0) return { ok: false, reason: 'malformed' };
            const raw = text.slice(pos + 1, end);
            const selfClosing = raw.endsWith('/');
            const tagBody = selfClosing ? raw.slice(0, -1) : raw;
            const nameMatch = /^\s*([^\s/>]+)/.exec(tagBody);
            if (nameMatch === null) return { ok: false, reason: 'malformed' };
            const name = nameMatch[1];
            const attributes = tagBody.slice(nameMatch[0].length);
            const parent = stack[stack.length - 1];
            elementCount++;
            if (elementCount > MAX_ELEMENT_COUNT || stack.length > MAX_ELEMENT_DEPTH) {
                return { ok: false, reason: 'malformed' };
            }
            const node: ElementNode = {
                name,
                namespaces: { ...parent.namespaces, ...parseNamespaceDeclarations(attributes) },
                children: [],
                text: '',
            };
            parent.children.push(node);
            if (selfClosing === false) stack.push(node);
            pos = end + 1;
        }
    }

    if (stack.length !== 1) return { ok: false, reason: 'malformed' };

    const envelope = root.children.find(child => localName(child.name) === 'Envelope');
    const soapBody = envelope?.children.find(child => localName(child.name) === 'Body');
    const action = soapBody?.children.find(child => child.name.length > 0);
    if (action === undefined) return { ok: false, reason: 'no-action' };

    const args: Record<string, string> = {};
    for (const child of action.children) {
        const key = localName(child.name);
        if (key in args) return { ok: false, reason: 'malformed' };
        args[key] = child.text;
    }

    const prefix = prefixOf(action.name);
    const namespace = action.namespaces[prefix] ?? '';

    return { ok: true, request: { action: localName(action.name), namespace, args } };
};

/**
 * 属性値に '>' が含まれても開始タグの終端を見つける (引用符の中は無視する)
 * @param text: string
 * @param start: number '<' の位置
 * @return number '>' の位置。無ければ -1
 */
const findTagEnd = (text: string, start: number): number => {
    let quote: string | null = null;
    for (let i = start + 1; i < text.length; i++) {
        const ch = text[i];
        if (quote !== null) {
            if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (ch === '>') {
            return i;
        }
    }
    return -1;
};

/**
 * 直前の要素へ文字列を足す。実体参照を展開し、不正な参照なら false を返す
 * @param node: ElementNode
 * @param raw: string
 * @param isCdata: boolean CDATA の内容は実体参照として解釈しない
 * @return boolean
 */
const appendText = (node: ElementNode, raw: string, isCdata = false): boolean => {
    if (raw.length === 0) return true;
    const value = isCdata ? raw : decodeXmlEntities(raw);
    if (value === null) return false;
    node.text += value;
    return true;
};

/**
 * SOAPAction ヘッダー ("urn:...:ContentDirectory:1#Browse") を名前空間とアクション名に分ける
 * @param header: string | undefined
 * @return { namespace: string; action: string } | null
 */
export const parseSoapActionHeader = (header: string | undefined): { namespace: string; action: string } | null => {
    if (typeof header !== 'string') return null;
    const trimmed = header.trim().replace(/^"(.*)"$/, '$1');
    const hash = trimmed.lastIndexOf('#');
    if (hash <= 0 || hash === trimmed.length - 1) return null;
    return { namespace: trimmed.slice(0, hash), action: trimmed.slice(hash + 1) };
};
