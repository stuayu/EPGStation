import type * as apid from '../../../api';
import { PLAYBACK_CERTAINTY_LABELS, PLAYBACK_STAGE_LABELS, classifyPlaybackStage } from './PlaybackDiagnosticStateUtil';

/**
 * 診断情報のコピー文を作る。障害報告へ貼ってもらう想定のため、秘密情報を含めない。
 * - URL (token 付きのものを含む) は `<URL>` に置き換える
 * - playbackSessionId はコピーに含めない (視聴者の識別子になるため)。世代と streamId で追えるようにする
 * - パスらしき文字列は伏せる (サーバ側でも伏せているが二重に守る)
 */

/**
 * 1 つの文字列から秘密情報らしき部分を取り除く。
 * @param text: string 元の文字列
 * @return string
 */
export function redactPlaybackDiagnosticText(text: string): string {
    return text
        .replace(/https?:\/\/[^\s"'<>]+/gu, '<URL>')
        .replace(/(token=)[^&\s"']+/gu, '$1<REDACTED>')
        .replace(/playbackSessionId=[^&\s"']+/gu, 'playbackSessionId=<SESSION>')
        .replace(/[A-Za-z]:\\[^\s"']+/gu, '<PATH>')
        .replace(/\/(?:home|Users|var|mnt|srv|opt)\/[^\s"']+/gu, '<PATH>');
}

function formatTime(timestamp: number): string {
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return '--:--:--';
    const pad = (value: number): string => String(value).padStart(2, '0');

    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatDetail(detail: apid.PlaybackDiagnosticEvent['detail']): string {
    if (detail === undefined) return '';
    // 詳細は任意のキーを受け取るため、数値の診断項目だけを明示的に許可する。
    const safeNumericKeys = new Set(['exitCode', 'durationMs', 'elapsedMs', 'stallCount', 'decodedFrames', 'droppedFrames', 'bufferedAheadSec']);
    const entries = Object.entries(detail)
        .filter(([key, value]) => safeNumericKeys.has(key) && typeof value === 'number' && Number.isFinite(value))
        .map(([key, value]) => `${key}=${redactPlaybackDiagnosticText(String(value))}`);

    return entries.length > 0 ? ` (${entries.join(', ')})` : '';
}

/**
 * 診断 1 件を 1 行の文字列にする。画面の直近一覧とコピー文で同じ書式を使う。秘密情報は伏せる。
 * @param event: apid.PlaybackDiagnosticEvent 診断
 * @return string 例: 「12:00:01 [世代 2] エラー ENCODER_EXIT (エンコード開始 / 確認済み / encoder): エンコーダが異常終了しました (exitCode=1)」
 */
export function formatPlaybackDiagnosticLine(event: apid.PlaybackDiagnosticEvent): string {
    const stage = PLAYBACK_STAGE_LABELS[classifyPlaybackStage(event.errorCode)];
    const state = event.resolved === true ? '解消' : event.severity === 'error' ? 'エラー' : event.severity === 'warning' ? '警告' : '情報';
    const certainty = PLAYBACK_CERTAINTY_LABELS[event.certainty];

    return (
        `${formatTime(event.timestamp)} [世代 ${event.generation}] ${state} ${event.errorCode} (${stage} / ${certainty} / ${event.origin}): ` +
        `${redactPlaybackDiagnosticText(event.message)}${formatDetail(event.detail)}`
    );
}

/**
 * 診断情報のコピー文を作る。
 * @param input: 作成時刻・詳細統計の行・診断履歴 (古い順)
 * @return string 複数行の文字列
 */
export function buildPlaybackDiagnosticCopyText(input: {
    createdAt: number;
    generation: number;
    streamId: number | null;
    statRows: ReadonlyArray<{ label: string; value: string }>;
    events: ReadonlyArray<apid.PlaybackDiagnosticEvent>;
    maxEvents?: number;
}): string {
    const lines: string[] = [];
    lines.push('EPGStation 再生診断');
    lines.push(`作成: ${new Date(input.createdAt).toISOString()}`);
    lines.push(`世代: ${input.generation} / 配信 ID: ${input.streamId ?? '不明'}`);
    lines.push('');
    lines.push('[詳細統計]');
    for (const row of input.statRows) {
        lines.push(`${row.label}: ${redactPlaybackDiagnosticText(row.value)}`);
    }
    lines.push('');
    lines.push('[診断の履歴 (新しい順)]');

    const maxEvents = input.maxEvents ?? 30;
    const recent = input.events.slice(-maxEvents).reverse();
    if (recent.length === 0) lines.push('(なし)');
    for (const event of recent) lines.push(formatPlaybackDiagnosticLine(event));

    return lines.join('\n');
}
