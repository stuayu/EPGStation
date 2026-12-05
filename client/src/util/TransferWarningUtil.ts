import type { TransferPreviewItem, TransferRejectCode, TransferWarningCode } from '../model/api/transfer/TransferTypes';

/**
 * 転送の事前確認の警告・拒否を画面用に組み立てる純粋関数群。
 * 警告・拒否のコードはサーバ (src/model/transfer/TransferTypes.ts) と同じ値を使う。
 */

/** 警告 1 種類の表示内容 */
export interface TransferWarningView {
    code: TransferWarningCode;
    title: string;
    description: string;
}

/** 警告コードの表示定義。順序は画面での並び順 */
const WARNING_DEFINITIONS: readonly TransferWarningView[] = [
    {
        code: 'LAST_MOVE',
        title: '最後の移動 (録画が削除されます)',
        description:
            '機器の残りコピー回数が 0 です。この移動が完了すると、機器から録画が消えます。最終化の後は取り消せません。',
    },
    {
        code: 'COPY_COUNT_UNKNOWN',
        title: 'コピー回数が不明',
        description: '機器が残りコピー回数を返していません。移動後に何回残るか、これが最後の移動かを判断できません。',
    },
    {
        code: 'PROTECTED_RECORDING',
        title: '保護録画',
        description: '保護された録画です。機器が許可しているときだけ保存できます。',
    },
    {
        code: 'SIZE_UNKNOWN',
        title: '容量が不明',
        description: '機器が録画の長さを返さないため、保存先に入るかを事前に確かめられません。',
    },
    {
        code: 'SPACE_UNKNOWN',
        title: '保存先の空き容量が不明',
        description: '保存先の空き容量を取得できません。容量が足りないと転送の途中で失敗することがあります。',
    },
];

/** 拒否コードの表示文 (転送できない理由)。サーバの TransferRejectCode と対応する */
const REJECT_LABELS: Record<TransferRejectCode, string> = {
    ITEM_NOT_FOUND: '機器に見つからない録画です',
    NOT_AN_ITEM: 'フォルダは転送できません',
    MOVE_NOT_SUPPORTED: '機器が移動 (Move) に対応していません',
    COPY_NOT_ALLOWED: '機器がコピーを許可していません',
    COPY_NOT_IMPLEMENTED: 'コピーはまだ実装されていません',
    STREAM_SAVE_NOT_ALLOWED:
        '機器がストリーム保存を許可していません (機器が Move に対応している録画、原本画質でない版、保護の状態を確かめられない録画は保存できません)',
    INSUFFICIENT_SPACE: '保存先の空き容量が足りません',
    NO_RECORDED_DIR: '録画の保存先が設定されていません',
    PROBE_FAILED: '機器へ問い合わせできませんでした',
    ALREADY_UNFINISHED: 'この録画は転送が進行中です',
};

/**
 * 事前確認の全件から警告コードを集める (重複は除く)。定義の順に並べる
 * @param items: Pick<TransferPreviewItem, 'warnings'>[]
 * @return TransferWarningCode[]
 */
export const collectWarningCodes = (items: Pick<TransferPreviewItem, 'warnings'>[]): TransferWarningCode[] => {
    const seen = new Set<string>();
    for (const item of items) {
        for (const warning of item.warnings) {
            seen.add(warning);
        }
    }

    return WARNING_DEFINITIONS.map(definition => definition.code).filter(code => seen.has(code) === true);
};

/**
 * 拒否の理由を表示文にする (重複は除く)
 * @param rejects: TransferRejectCode[]
 * @return string[]
 */
export const describeRejects = (rejects: TransferRejectCode[]): string[] => {
    return [...new Set(rejects)].map(code => REJECT_LABELS[code]);
};

/**
 * 警告コードを表示内容にする
 * @param codes: TransferWarningCode[]
 * @return TransferWarningView[]
 */
export const buildTransferWarnings = (codes: TransferWarningCode[]): TransferWarningView[] => {
    return WARNING_DEFINITIONS.filter(definition => codes.includes(definition.code) === true);
};

/**
 * 作成 API に送る acknowledgeWarnings。警告が無ければ true (確認すべきものが無い)、
 * 警告があれば利用者が同意チェックを入れたときだけ true
 * @param warnings: TransferWarningView[]
 * @param acknowledged: boolean 同意チェックの状態
 * @return boolean
 */
export const buildAcknowledgeWarnings = (warnings: TransferWarningView[], acknowledged: boolean): boolean => {
    if (warnings.length === 0) {
        return true;
    }

    return acknowledged === true;
};

/**
 * 転送を開始できるか。対象が 1 件以上あり、警告に同意済みで、通信中でないこと
 * @param input: { entryCount: number; warnings: TransferWarningView[]; acknowledged: boolean; busy: boolean }
 * @return boolean
 */
export const canSubmitTransfer = (input: {
    entryCount: number;
    warnings: TransferWarningView[];
    acknowledged: boolean;
    busy: boolean;
}): boolean => {
    if (input.busy === true || input.entryCount === 0) {
        return false;
    }

    return buildAcknowledgeWarnings(input.warnings, input.acknowledged) === true;
};
