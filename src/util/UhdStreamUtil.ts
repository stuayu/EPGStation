import { SourceCapabilities } from '../model/stream/capability/ISourceCapabilities';

const RIGAYA = /(?:QSVEncC|NVEncC|VCEEncC)/iu;

/**
 * BS4K/8K の配信では、2K 放送向けのコマンドをそのまま使えない。開始時に調整する。
 *
 * - tsreadex は AAC LATM を音声と認識せず、無音の音声に差し替えるので外す
 * - 4K/8K はプログレッシブなのでインターレース解除を外す
 * - rigaya 系は色の指定が無いと BT.2020/HLG の情報を落とすので、入力から引き継ぐ。
 *   HEVC は 10bit のまま出す
 *
 * 入力ファイルを tsreadex に直接読ませる段 (%INPUT% を含む) は、外すと入力が無くなるので残す。
 * @param cmd: string プレースホルダ (%TSREADEX%) を置換する前のコマンド
 * @param source: SourceCapabilities | undefined
 * @return string
 */
export const adaptCommandForUhd = (cmd: string, source: SourceCapabilities | undefined): string => {
    if (source?.sourceClass !== 'bs4k') return cmd;

    let result = cmd
        .replace(/"?%TSREADEX%"?(?:(?!%INPUT%)[^|])*\|\s*/gu, '')
        .replace(/\s--interlace\s+(?:tff|bff)\b/gu, '')
        .replace(/\s--vpp-deinterlace\s+\S+/gu, '')
        .replace(/\s--vpp-yadif(?:\s+(?!-)\S+)?/gu, '');

    result = result
        .split('|')
        .map(stage => {
            if (!RIGAYA.test(stage) && !/%(?:QSVENCC|NVENCC|VCEENCC)%/u.test(stage)) return stage;
            let adapted = stage;
            if (/\s-c\s+hevc\b/u.test(adapted)) {
                adapted = adapted
                    .replace(/--profile\s+main(?![\w-])/u, '--profile main10')
                    .replace(/--output-depth\s+8\b/u, '--output-depth 10');
            }
            if (!/--(?:colorprim|colormatrix|transfer)\b/u.test(adapted)) {
                adapted = adapted.replace(
                    /(\s--output-format\s)/u,
                    ' --colormatrix auto --colorprim auto --transfer auto$1',
                );
            }
            return adapted;
        })
        .join('|');

    return result;
};

/**
 * 4K/8K の素材を rigaya 系で再エンコードするコマンドか。8K のフレーム間引きを挟むかの判定に使う
 * (映像をそのまま出すコマンドでは間引かない)
 */
export const isUhdTranscodeCommand = (cmd: string, source: SourceCapabilities | undefined): boolean =>
    source?.sourceClass === 'bs4k' && RIGAYA.test(cmd);

/** 放送波が HEVC のときに rigaya 系のライブ入力が最低限読む byte 数 */
export const HEVC_LIVE_INPUT_PROBESIZE = 8000000;

/**
 * 放送波が HEVC (BS4K/8K) のライブ入力だけ、rigaya 系の --input-probesize を引き上げる。
 *
 * rigaya 系は probesize の byte 数を読み切るまで出力を始めないので、全体の値は小さくしておく。
 * 一方 BS8K は 2MB だと音声の形式が確定せず avout がヘッダを書けないことがある。
 * 手書き cmd にも効かせるため、コマンドを組み立てた後に置き換える。
 * --input-probesize を持たない cmd と、数値以外 (単位付き) の指定は変えない
 * @param cmd: string ライブ入力の配信コマンド
 * @param source: SourceCapabilities | undefined
 * @return string
 */
export const raiseHevcLiveInputProbesize = (cmd: string, source: SourceCapabilities | undefined): string => {
    if (source?.codec !== 'hevc') return cmd;

    return cmd
        .split('|')
        .map(stage => {
            if (!RIGAYA.test(stage) && !/%(?:QSVENCC|NVENCC|VCEENCC)%/u.test(stage)) return stage;
            return stage.replace(
                /(--input-probesize\s+)(\d+)(?![\w.])/gu,
                (_match, option: string, value: string) =>
                    `${option}${Math.max(Number(value), HEVC_LIVE_INPUT_PROBESIZE).toString(10)}`,
            );
        })
        .join('|');
};
