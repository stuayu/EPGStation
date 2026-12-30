import * as aribts from 'aribts';

/** Decode one ARIB STD-B24 8-bit character string. Unsupported and DRCS bytes are explicit. */
export const decodeAribCaptionText = (bytes: Buffer): string => {
    if (bytes.length === 0) return '';

    // DRCS designation is not a printable character set; make its presence visible even if TsChar skips it.
    const hasDrcsDesignation = bytes.some(
        (byte, index) =>
            byte === 0x1b &&
            [0x24, 0x29, 0x2a, 0x2b].includes(bytes[index + 1]) &&
            bytes[index + 2] === 0x20 &&
            bytes[index + 3] >= 0x40 &&
            bytes[index + 3] <= 0x4f,
    );

    try {
        const decoder = new aribts.TsChar(bytes) as aribts.TsChar & { position: number };
        const decoded = decoder.decode();
        // TsChar stops at an unknown control code. Preserve a visible marker for the undecoded tail.
        const hasUndecodedTail = decoder.position < bytes.length;
        const text = decoded.length > 0 ? decoded : '〓';
        return (hasDrcsDesignation === true || hasUndecodedTail === true) && text.includes('〓') === false
            ? `${text}〓`
            : text;
    } catch (_err: unknown) {
        return '〓';
    }
};

export interface CaptionCue {
    positionMs: number;
    text: string;
}

/** Parse ffmpeg's ASS output into searchable cues. */
export const parseAssCaptionCues = (ass: string): CaptionCue[] => {
    const cues: CaptionCue[] = [];
    for (const line of ass.split(/\r?\n/)) {
        if (!line.startsWith('Dialogue:')) continue;
        const fields = line.slice('Dialogue:'.length).trim().split(',');
        if (fields.length < 10) continue;
        const positionMs = parseAssTime(fields[1]);
        const text = fields
            .slice(9)
            .join(',')
            .replace(/\{[^}]*\}/g, '')
            .replace(/\\N/g, ' ')
            .replace(/[\uFFFD\uE000-\uF8FF]/g, '〓')
            .trim();
        if (positionMs !== null && text.length > 0) cues.push({ positionMs, text });
    }
    return cues;
};

const parseAssTime = (value: string): number | null => {
    const match = /^(\d+):(\d{2}):(\d{2})\.(\d{2})$/.exec(value);
    if (match === null) return null;
    return ((Number(match[1]) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 + Number(match[4]) * 10;
};

/** Quote user text as a literal FTS5 phrase. */
export const quoteFtsPhrase = (term: string): string => `"${term.replace(/"/g, '""')}"`;
