import type { TransferPreviewEntry, TransferWarningCode } from '../model/api/transfer/TransferTypes';

/**
 * 転送の事前確認の警告を画面用に組み立てる純粋関数群。
 * 警告の種類は CONTRACTS §6 の 3 種類 (最後の Move / コピー回数不明 / 保護録画)。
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
        code: 'FINAL_MOVE',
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
        description: '保護された録画です。機器の状態によっては移動が拒否されることがあります。',
    },
];

/**
 * 事前確認の全エントリから警告コードを集める (重複は除く)。既知のコード以外は捨てる
 * @param entries: TransferPreviewEntry[]
 * @return TransferWarningCode[] 定義の順
 */
export const collectWarningCodes = (entries: Pick<TransferPreviewEntry, 'warnings'>[]): TransferWarningCode[] => {
    const seen = new Set<string>();
    for (const entry of entries) {
        for (const warning of entry.warnings) {
            seen.add(warning);
        }
    }

    return WARNING_DEFINITIONS.map(definition => definition.code).filter(code => seen.has(code) === true);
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
