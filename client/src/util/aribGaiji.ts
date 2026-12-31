// ARIB 外字 (囲み文字) をバッジとして表示するための分割。
// DB 保存時は設定 (needToReplaceEnclosingCharacters) により
// 「[字] のような括弧形式」か「外字の Unicode 文字のまま」かが変わるため、
// 両形式を同じバッジへ寄せる。対応表はサーバー側 src/util/StrUtil.ts の
// enclosedCharactersConvertTable と揃える (外字 → バッジの文字)。

const GAIJI_TO_BADGE: Readonly<Record<string, string>> = {
    '\u{1F14A}': 'HV',
    '\u{1F13F}': 'P',
    '\u{1F14C}': 'SD',
    '\u{1F146}': 'W',
    '\u{1F14B}': 'MV',
    '\u{1F210}': '手',
    '\u{1F211}': '字',
    '\u{1F212}': '双',
    '\u{1F213}': 'デ',
    '\u{1F142}': 'S',
    '\u{1F214}': '二',
    '\u{1F215}': '多',
    '\u{1F216}': '解',
    '\u{1F14D}': 'SS',
    '\u{1F131}': 'B',
    '\u{1F13D}': 'N',
    '\u{1F217}': '天',
    '\u{1F218}': '交',
    '\u{1F219}': '映',
    '\u{1F21A}': '無',
    '\u{1F21B}': '料',
    '\u{26BF}': '鍵',
    '\u{1F21C}': '前',
    '\u{1F21D}': '後',
    '\u{1F21E}': '再',
    '\u{1F21F}': '新',
    '\u{1F220}': '初',
    '\u{1F221}': '終',
    '\u{1F222}': '生',
    '\u{1F223}': '販',
    '\u{1F224}': '声',
    '\u{1F225}': '吹',
    '\u{1F14E}': 'PPV',
    '\u{3299}': '秘',
    '\u{1F200}': 'ほか',
    '\u{1F19B}': '3D',
    '\u{1F19C}': '2ndScr',
    '\u{1F19D}': '2K',
    '\u{1F19E}': '4K',
    '\u{1F19F}': '8K',
    '\u{1F1A0}': '5.1',
    '\u{1F1A1}': '7.1',
    '\u{1F1A2}': '22.2',
    '\u{1F1A3}': '60P',
    '\u{1F1A4}': '120P',
    '\u{1F1A5}': 'd',
    '\u{1F1A6}': 'HC',
    '\u{1F1A7}': 'HDR',
    '\u{1F1A8}': 'Hi-Res',
    '\u{1F1A9}': 'Lossless',
    '\u{1F1AA}': 'SHV',
    '\u{1F1AB}': 'UHD',
    '\u{1F1AC}': 'VOD',
};

const badgeClass = (text: string): string => {
    const kind = text === '再' ? 're' : text === '新' ? 'new' : text === '終' ? 'end' : text === '解' ? 'desc' : 'other';
    return `arib-badge arib-${kind}`;
};

// ARIB 標準 B の外字領域。対応表に無い文字も NFKC で読み替えられるものだけバッジ化する。
const isGaijiArea = (codePoint: number): boolean => (codePoint >= 0x1f130 && codePoint <= 0x1f14f) || (codePoint >= 0x1f200 && codePoint <= 0x1f22f);

export interface AribSegment {
    text: string;
    /** バッジのクラス。普通の文字列は null */
    badge: string | null;
}

export function splitArib(value: string): AribSegment[] {
    const result: AribSegment[] = [];
    let last = 0;
    let i = 0;
    while (i < value.length) {
        const rest = value.slice(i);
        const bracket = /^\[(HV|MV|SD|W|P|S|SS|N|B|PPV|手|字|双|デ|二|多|解|天|交|映|無|料|前|後|再|新|初|終|生|販|声|吹|鍵|秘|ほか|PV|3D|2ndScr|2K|4K|8K|5\.1|7\.1|22\.2|60P|120P|d|HC|HDR|Hi-Res|Lossless|SHV|UHD|VOD)\]/.exec(rest);
        if (bracket !== null) {
            if (i > last) result.push({ text: value.slice(last, i), badge: null });
            result.push({ text: bracket[1], badge: badgeClass(bracket[1]) });
            i += bracket[0].length;
            last = i;
            continue;
        }
        const char = String.fromCodePoint(rest.codePointAt(0) ?? 0x20);
        const mapped = GAIJI_TO_BADGE[char];
        const decomposed = mapped === undefined && isGaijiArea(char.codePointAt(0) ?? 0) ? char.normalize('NFKC') : null;
        if (mapped !== undefined || (decomposed !== null && decomposed !== char)) {
            const text = mapped ?? decomposed ?? char;
            if (i > last) result.push({ text: value.slice(last, i), badge: null });
            result.push({ text, badge: badgeClass(text) });
            i += char.length;
            last = i;
            continue;
        }
        i += char.length;
    }
    if (last < value.length) result.push({ text: value.slice(last), badge: null });
    return result;
}

export function appendArib(element: HTMLElement, value: string): void {
    for (const segment of splitArib(value)) {
        if (segment.badge === null) {
            element.append(segment.text);
        } else {
            const span = document.createElement('span');
            span.className = segment.badge;
            span.textContent = segment.text;
            element.append(span);
        }
    }
}
