/** 診断へ出す外部プロセスの文字列から認証情報と絶対パスを取り除く。 */
export function redactPlaybackDiagnostic(value: string): string {
    return value
        .replace(/\b([a-z][a-z\d+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@')
        .replace(
            /\b(token|access_token|refresh_token|password|secret|api[_-]?key|authorization)=([^\s&;]+)/gi,
            '$1=[redacted]',
        )
        .replace(/(["'])(?:[A-Za-z]:[\\/]|\\\\|\/)[^\r\n]*?\1/g, '$1[path]$1')
        .replace(/\\\\[^\r\n]*/g, '[path]')
        .replace(/\b[A-Za-z]:[\\/][^\r\n]*/g, '[path]')
        .replace(/(^|[\s(])\/(?!\/)[^\r\n]*/g, '$1[path]');
}

/** stderr の末尾 2KiB をバイト単位で保持する。 */
export function appendStderrTail(current: Buffer, chunk: Buffer): Buffer {
    if (chunk.length >= 2048) return Buffer.from(chunk.subarray(chunk.length - 2048));
    const combined = Buffer.concat([current.subarray(Math.max(0, current.length - (2048 - chunk.length))), chunk]);

    return combined.subarray(Math.max(0, combined.length - 2048));
}

/** 満杯のリングは先頭行が途中から始まる可能性があるため、行ごと捨ててから伏せる。 */
export function redactStderrTail(tail: Buffer): string {
    if (tail.length < 2048) return redactPlaybackDiagnostic(tail.toString('utf8'));
    const firstNewline = tail.indexOf(0x0a);
    if (firstNewline === -1) return '[redacted]';

    return redactPlaybackDiagnostic(tail.subarray(firstNewline + 1).toString('utf8'));
}
