import * as path from 'path';
import { CmInterval } from './CmDetectUtil';

/**
 * Amatsukaze (AmatsukazeCLI --mode cm) の CM 解析結果を扱う純粋関数。
 * CLI の起動やファイルの読み書きは AmatsukazeCmDetector が行い、ここでは文字列と数値だけを扱う。
 */

/** フレーム範囲 (両端を含む) */
export interface FrameRange {
    start: number;
    end: number;
}

/** join_logo_scp の結果 (jls0.txt) の 1 行 */
export interface JlsSegment {
    start: number;
    end: number;
    // 区間の長さ (秒、四捨五入)
    seconds: number;
    // 区間の種別 (L: ロゴあり本編、CM、Nologo、Sponsor(add)、Trailer(cut) など)
    label: string;
}

/** フレームレート (30000/1001 など) */
export interface Fps {
    num: number;
    den: number;
}

/** 既定のフレームレート (地上波・BS の 1080i) */
export const DEFAULT_FPS: Readonly<Fps> = { num: 30000, den: 1001 };

/** CM と見なす最短の長さ (秒)。これより短い、番組の先頭・末尾の切り落としは CM にしない */
export const AMT_MIN_CM_SECONDS = 10;

/**
 * Trim AVS (trim0.avs) から、残す区間 (本編) のフレーム範囲を取り出す。
 * 例: `Trim(115,2960) ++ Trim(5658,22799)` → [{115,2960},{5658,22799}]
 * @param text: string trim0.avs の内容
 * @return FrameRange[] 出現順 (不正な範囲は除く)
 */
export function parseTrimAvs(text: string): FrameRange[] {
    const result: FrameRange[] = [];
    for (const match of text.matchAll(/Trim\(\s*(\d+)\s*,\s*(\d+)\s*\)/g)) {
        const start = Number(match[1]);
        const end = Number(match[2]);
        if (Number.isFinite(start) && Number.isFinite(end) && end >= start) result.push({ start, end });
    }

    return result;
}

/**
 * join_logo_scp の結果 (jls0.txt) を読む。1 行は `開始 終了 秒 推定値 本編秒 :種別`。
 * @param text: string jls0.txt の内容
 * @return JlsSegment[]
 */
export function parseJlsResult(text: string): JlsSegment[] {
    const result: JlsSegment[] = [];
    for (const line of text.split(/\r?\n/)) {
        const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+)\s*:(.+?)\s*$/);
        if (match === null) continue;
        result.push({ start: Number(match[1]), end: Number(match[2]), seconds: Number(match[3]), label: match[6] });
    }

    return result;
}

/**
 * AmatsukazeCLI の標準エラー出力から、映像のフレームレートを読む。
 * @param output: string 例: `サイズ: 1440x1080 (16:9) FPS: 30000/1001`
 * @return Fps | null 読めなければ null
 */
export function parseFps(output: string): Fps | null {
    const match = output.match(/FPS:\s*(\d+)\s*\/\s*(\d+)/);
    if (match === null) return null;
    const num = Number(match[1]);
    const den = Number(match[2]);

    return num > 0 && den > 0 ? { num, den } : null;
}

/**
 * フレーム番号を秒へ変える (動画の先頭を 0 とする)。
 * @param frame: number
 * @param fps: Fps
 * @return number
 */
export function frameToSeconds(frame: number, fps: Fps): number {
    return (frame * fps.den) / fps.num;
}

/** CM 解析の結果 */
export interface AmatsukazeCmAnalysis {
    // CM の区間 (秒)
    commercials: CmInterval[];
    // 動画の長さ (秒)。解析したフレーム数とフレームレートから求める
    duration: number;
}

/**
 * 残す区間 (Trim) の補集合を CM 区間として求める。
 * Amatsukaze が「カットする」と判断した区間と一致する。ただし、番組の先頭・末尾にある短い切り落とし
 * (放送前後の無ロゴ区間など。AMT_MIN_CM_SECONDS 未満) は CM と見なさない。
 * @param trims: FrameRange[] 本編のフレーム範囲
 * @param totalFrames: number 解析した総フレーム数
 * @param fps: Fps
 * @return AmatsukazeCmAnalysis
 */
export function trimsToCommercials(trims: FrameRange[], totalFrames: number, fps: Fps): AmatsukazeCmAnalysis {
    const duration = frameToSeconds(totalFrames, fps);
    const sorted = [...trims].sort((a, b) => a.start - b.start);
    const cuts: FrameRange[] = [];
    let cursor = 0;
    for (const trim of sorted) {
        if (trim.start > cursor) cuts.push({ start: cursor, end: trim.start - 1 });
        cursor = Math.max(cursor, trim.end + 1);
    }
    if (cursor < totalFrames) cuts.push({ start: cursor, end: totalFrames - 1 });

    const commercials: CmInterval[] = [];
    for (const cut of cuts) {
        const start = frameToSeconds(cut.start, fps);
        const end = Math.min(duration, frameToSeconds(cut.end + 1, fps));
        // 番組の先頭・末尾の短い切り落とし (放送前後の数秒) は CM にしない。内部の区間は 1 秒未満だけ捨てる
        const isHeadOrTail = cut.start === 0 || cut.end + 1 >= totalFrames;
        if (end - start < (isHeadOrTail ? AMT_MIN_CM_SECONDS : 1)) continue;
        commercials.push({ start, end });
    }

    return { commercials, duration };
}

/** ffprobe の stream 情報 (必要な項目だけ) */
export interface ProbedStream {
    codec_type?: string;
    start_time?: string;
}

/**
 * 映像の先頭フレームが、動画の時間軸 (最も早く始まるストリームを 0 とする。プレイヤー・ffmpeg の時間) の
 * 何秒目にあたるかを求める。TS は音声が映像より数百 ms 先に始まるため、Amatsukaze のフレーム番号
 * (映像の先頭が 0) から秒へ変えるときに、この分を足さないと、境界が実際よりこの分だけ早くなる。
 * @param streams: ProbedStream[] ffprobe の streams
 * @return number 秒 (読めない・負のときは 0)
 */
export function computeVideoStartOffset(streams: ProbedStream[]): number {
    const starts = streams
        .map(stream => ({ type: stream.codec_type, start: Number(stream.start_time) }))
        .filter(item => Number.isFinite(item.start));
    const video = starts.find(item => item.type === 'video');
    if (typeof video === 'undefined' || starts.length === 0) return 0;
    const offset = video.start - Math.min(...starts.map(item => item.start));

    // 異常な値 (巻き戻り・10 秒を超える差) は使わない
    return offset > 0 && offset <= 10 ? offset : 0;
}

/**
 * CM 区間の時刻をずらし、動画の長さの範囲に収める。
 * @param commercials: CmInterval[]
 * @param offset: number 足す秒数
 * @param duration: number 動画の長さ (秒)
 * @return CmInterval[] ずらしたあとに長さが無くなった区間は除く
 */
export function shiftCommercials(commercials: CmInterval[], offset: number, duration: number): CmInterval[] {
    return commercials
        .map(cm => ({ start: Math.min(duration, cm.start + offset), end: Math.min(duration, cm.end + offset) }))
        .filter(cm => cm.end - cm.start > 0.01);
}

/**
 * ロゴのファイル名 (`SID<サービス ID>-<番号>.lgd`) から、サービスに合うものを選ぶ。
 * 同じサービスのロゴが複数あるとき (改編で絵が変わった場合など) は、すべて渡す。
 * @param fileNames: string[] ロゴ用ディレクトリのファイル名
 * @param serviceId: number | null サービス ID (分からなければ null)
 * @return string[] 一致したファイル名 (名前順)
 */
export function selectLogoFiles(fileNames: string[], serviceId: number | null): string[] {
    if (serviceId === null) return [];
    const pattern = new RegExp(`^SID0*${serviceId}-\\d+\\.lgd2?$`, 'i');

    return fileNames.filter(name => pattern.test(name)).sort();
}

/** AmatsukazeCLI の CM 解析の起動設定 */
export interface AmatsukazeCmCommand {
    // Amatsukaze のルート (exe_files の親)
    root: string;
    // 解析する動画
    videoPath: string;
    // 作業用のディレクトリ
    workDir: string;
    // サービス ID (分からなければ null。指定しないと、TS の先頭のサービスを使う)
    serviceId: number | null;
    // join_logo_scp のコマンドファイル名 (JL ディレクトリ内。例 JL_標準.txt)
    jlsCommand: string;
    // 使うロゴ (絶対パス)
    logoPaths: string[];
    // 追加の引数
    extraArgs: string[];
}

/**
 * AmatsukazeCLI を CM 解析だけ (`--mode cm`。エンコードしない) で起動する引数を組み立てる。
 * 出力ファイル (-o) は作業用ディレクトリの中に向ける。CM 解析の結果は作業用ディレクトリの
 * trim0.avs / jls0.txt から読む (`--copy-trimavs` は入力の隣へ書き出すため使わない)。
 * @param command: AmatsukazeCmCommand
 * @return { executable: string; args: string[] }
 */
export function buildAmatsukazeCmArgs(command: AmatsukazeCmCommand): { executable: string; args: string[] } {
    const exeDir = path.join(command.root, 'exe_files');
    const args: string[] = ['--mode', 'cm', '-i', command.videoPath];
    if (command.serviceId !== null) args.push('-s', String(command.serviceId));
    args.push(
        '-w',
        command.workDir,
        '--chapter',
        '--chapter-exe',
        path.join(exeDir, 'chapter_exe.exe'),
        '--jls',
        path.join(exeDir, 'join_logo_scp.exe'),
        '--jls-cmd',
        path.join(command.root, 'JL', command.jlsCommand),
        '--tsreadex',
        path.join(exeDir, 'tsreadex.exe'),
        '--cmoutmask',
        '6',
        '--ignore-no-logo',
        // 結果 (trim0.avs / jls0.txt) を読むため、作業用ファイルを残す。後始末は呼び出し側が行う
        '--no-remove-tmp',
        '-o',
        path.join(command.workDir, 'out.mp4'),
    );
    for (const logo of command.logoPaths) args.push('--logo', logo);
    args.push(...command.extraArgs);

    return { executable: path.join(exeDir, 'AmatsukazeCLI.exe'), args };
}
