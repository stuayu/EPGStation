/**
 * ストリーム保存 (録画機が配信する映像を、そのままサーバーへ保存する) を許可するかの判定。
 * 純粋関数だけを置く (I/O・DB・sidecar に触れない)。許可の条件は、このファイルだけで決まる。
 *
 * ## 何を保存するのか
 * pydtcpip の「ストリーム保存」(`save_stream`) を使う。録画機が配信する原本画質のストリームを受けて保存する方式で、
 * 機器の録画も残りコピー回数も変わらない。**コピー消費 (Move) は行わない。**
 *
 * ## 許可の考え方
 * pydtcpip の TUI は、「機器が Move の開始を拒否し、かつ原本画質のストリームを配信している」ときだけストリーム保存を出す。
 * 録画機が Move を受け付ける録画は、機器が想定する複製の経路が Move だからである。
 * ここでは Move を試さず (試すとコピーを消費しうる)、録画一覧のメタデータだけで同じ条件を判定する。
 * Move が使えないことが機器の広告で明らかなときだけ許可し、少しでも不明なら許可しない。
 *
 * ## 保護されていない録画
 * DTCP-IP で保護されていない録画は、複製を制限する仕組みが無いため、HTTP で取り込んでよい。
 */
namespace StreamSavePolicy {
    /** 機器の Move 対応 (録画一覧の metadata.moveSupport の三値)。unknown は機器が広告しなかった */
    export type MoveSupport = 'supported' | 'unsupported' | 'unknown';

    /** 判定の入力 (保存しようとする 1 つの版について) */
    export interface Input {
        /** この版が DTCP-IP で保護されているか (resource.isDtcp) */
        isDtcp: boolean;
        /** 録画が保護されているか (metadata.isProtected)。版が DTCP でなくても、録画が保護なら保存しない */
        isRecordingProtected: boolean;
        /** この版が原本画質か。true は機器が原本画質と示した版。null は証拠が無い (不明) */
        isOriginal: boolean | null;
        /** この版が移動専用 (Move のみ可) か。null は不明 */
        isMoveOnly: boolean | null;
        /** 機器の Move 対応 */
        moveSupport: MoveSupport;
    }

    /** 許可しない理由 (ログ・画面の説明に使う。判定そのものは canSaveStream の真偽) */
    export type BlockReason =
        /** 版の保護の有無と録画の保護の有無が食い違う。保護されているか確かめられない */
        | 'PROTECTION_UNCLEAR'
        /** 原本画質の版ではない (変換版・モバイル版・不明) */
        | 'NOT_ORIGINAL_QUALITY'
        /** 移動専用の版。ストリームでは取れない */
        | 'MOVE_ONLY_RESOURCE'
        /** 機器が Move に対応している。機器が想定する複製の経路は Move で、ストリーム保存は使わない */
        | 'DEVICE_ACCEPTS_MOVE'
        /** 機器が Move に対応するか分からない。分からないときは許可しない */
        | 'MOVE_SUPPORT_UNKNOWN';

    /**
     * 許可しない理由の一覧を返す。空なら許可する。
     * - 保護されていない録画: 理由なし (HTTP で取り込める)
     * - DTCP-IP の録画: 原本画質の版で、移動専用でなく、機器が Move 非対応と広告しているときだけ理由なし
     * @param input: Input
     * @return BlockReason[]
     */
    export const getBlockReasons = (input: Input): BlockReason[] => {
        // 保護されていない録画 (版も録画も保護なし)
        if (input.isDtcp === false && input.isRecordingProtected === false) return [];
        // 版は保護なしなのに録画は保護あり。保護されているか確かめられないので許可しない
        if (input.isDtcp === false) return ['PROTECTION_UNCLEAR'];

        const reasons: BlockReason[] = [];
        // 原本画質と機器が示した版だけ (null = 証拠なし は許可しない)
        if (input.isOriginal !== true) reasons.push('NOT_ORIGINAL_QUALITY');
        if (input.isMoveOnly === true) reasons.push('MOVE_ONLY_RESOURCE');
        // Move が使えないことが明らかなときだけ。対応している・不明のときは許可しない
        if (input.moveSupport === 'supported') reasons.push('DEVICE_ACCEPTS_MOVE');
        else if (input.moveSupport === 'unknown') reasons.push('MOVE_SUPPORT_UNKNOWN');

        return reasons;
    };

    /**
     * ストリーム保存を許可するか。許可条件の判定はこの 1 つの関数に集約している (真偽だけを返す)。
     * 条件を変えるときは、この関数 (と getBlockReasons) だけを変える。
     * @param input: Input
     * @return boolean 許可するなら true
     */
    export const canSaveStream = (input: Input): boolean => getBlockReasons(input).length === 0;
}

export default StreamSavePolicy;
