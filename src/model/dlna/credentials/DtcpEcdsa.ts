import { createHash } from 'crypto';

/**
 * DTCP-IP の機器証明書・秘密鍵の検証に使う楕円曲線の純粋計算。
 *
 * pydtcpip (`pydtcpip/dtcp/crypto.py`) と同じ曲線・同じ署名規則を、Node の crypto では名前付き曲線しか扱えないため
 * BigInt で実装する (アフィン座標の素朴な実装)。
 * - 曲線: 素体 p 上の y^2 = x^3 + a x + b (a = p - 3)。位数 n は 154bit、生成元 G は 160bit 素体の点
 * - 署名: ECDSA + SHA-1。署名は r||s の生バイト列 (各 20 バイト、ビッグエンディアン)
 * - ダイジェスト: ecdsa ライブラリの既定 (allow_truncate) に合わせ、160bit のハッシュを位数の bit 長 (154bit) へ
 *   右シフトしてから使う (SHA-1 を素直に整数化すると検証が一致しない)
 * - 公開鍵: x||y の生バイト列 (各 20 バイト)。素体の範囲内で曲線に乗り、n*Q が無限遠点であることを確認する
 *
 * このファイルは純粋関数だけを持ち、秘密値を保持・出力しない。
 */

/** 曲線上の点。null は無限遠点 */
export type EcPoint = { x: bigint; y: bigint } | null;

// 素体の位数 p (160bit)
const FIELD_P = 0x94a8e16aad4f50efe29b9d5c0c0b6d481b27de53n;
// 曲線の係数 a (= p - 3) と b
const CURVE_A = 0x94a8e16aad4f50efe29b9d5c0c0b6d481b27de50n;
const CURVE_B = 0x04fd918e5b0c4513fa3ef3033fe08f07c3b08c76dn;
// 生成元の位数 n
const ORDER_N = 0x02278c8ad247a46b5c53de4cc9a0072488f028a3n;
// 生成元 G
const GENERATOR: EcPoint = {
    x: 0x078668913deab22759e587eb393d7da46ce24b196n,
    y: 0x4d2ba996a7e3d9af4d266afe00443b95d6870606n,
};

/** 座標 1 つ (x または y、r または s) の生バイト長 */
export const DTCP_COORDINATE_BYTES = 20;
/** 公開鍵 (x||y) の生バイト長 */
export const DTCP_PUBLIC_KEY_BYTES = DTCP_COORDINATE_BYTES * 2;
/** 署名 (r||s) の生バイト長 */
export const DTCP_SIGNATURE_BYTES = DTCP_COORDINATE_BYTES * 2;
/** 秘密鍵の生バイト長 */
export const DTCP_SCALAR_BYTES = 20;

// 位数 n の bit 長 (ecdsa の _truncate_and_convert_digest が右シフト量を決めるために使う)
const ORDER_BIT_LENGTH = ORDER_N.toString(2).length;

/**
 * 剰余を非負の値へ正規化する
 * @param value: bigint
 * @param modulus: bigint
 * @return bigint
 */
const mod = (value: bigint, modulus: bigint): bigint => ((value % modulus) + modulus) % modulus;

/**
 * 拡張ユークリッドの互除法で逆元を求める
 * @param value: bigint 逆元を求める値
 * @param modulus: bigint 素数の法
 * @return bigint 逆元。存在しなければ例外
 */
const modInverse = (value: bigint, modulus: bigint): bigint => {
    let oldR = mod(value, modulus);
    let r = modulus;
    let oldS = 1n;
    let s = 0n;
    while (r !== 0n) {
        const quotient = oldR / r;
        [oldR, r] = [r, oldR - quotient * r];
        [oldS, s] = [s, oldS - quotient * s];
    }
    if (oldR !== 1n) throw new Error('DtcpEcNotInvertible');

    return mod(oldS, modulus);
};

/**
 * 点の 2 倍
 * @param point: EcPoint
 * @return EcPoint
 */
const pointDouble = (point: EcPoint): EcPoint => {
    if (point === null || point.y === 0n) return null;
    const lambda = mod((3n * point.x * point.x + CURVE_A) * modInverse(2n * point.y, FIELD_P), FIELD_P);
    const x = mod(lambda * lambda - 2n * point.x, FIELD_P);
    const y = mod(lambda * (point.x - x) - point.y, FIELD_P);

    return { x, y };
};

/**
 * 2 点の加算
 * @param left: EcPoint
 * @param right: EcPoint
 * @return EcPoint
 */
const pointAdd = (left: EcPoint, right: EcPoint): EcPoint => {
    if (left === null) return right;
    if (right === null) return left;
    if (left.x === right.x) {
        // y が打ち消し合う (P + (-P)) なら無限遠点、そうでなければ同じ点の 2 倍
        if (mod(left.y + right.y, FIELD_P) === 0n) return null;

        return pointDouble(left);
    }
    const lambda = mod((right.y - left.y) * modInverse(right.x - left.x, FIELD_P), FIELD_P);
    const x = mod(lambda * lambda - left.x - right.x, FIELD_P);
    const y = mod(lambda * (left.x - x) - left.y, FIELD_P);

    return { x, y };
};

/**
 * スカラー倍 (double-and-add)
 * @param scalar: bigint
 * @param point: EcPoint
 * @return EcPoint
 */
export const scalarMultiply = (scalar: bigint, point: EcPoint): EcPoint => {
    let result: EcPoint = null;
    let addend = point;
    let rest = scalar;
    while (rest > 0n) {
        if ((rest & 1n) === 1n) result = pointAdd(result, addend);
        addend = pointDouble(addend);
        rest >>= 1n;
    }

    return result;
};

/**
 * 点が曲線上にあるか (素体の範囲内かも確認する)
 * @param point: { x: bigint; y: bigint }
 * @return boolean
 */
export const isOnCurve = (point: { x: bigint; y: bigint }): boolean => {
    if (point.x < 0n || point.x >= FIELD_P || point.y < 0n || point.y >= FIELD_P) return false;
    const right = point.x * point.x * point.x + CURVE_A * point.x + CURVE_B;

    return mod(point.y * point.y - right, FIELD_P) === 0n;
};

/**
 * 20 バイトの符号なし整数 (ビッグエンディアン) を BigInt にする
 * @param bytes: Buffer
 * @return bigint
 */
const bytesToBigInt = (bytes: Buffer): bigint => BigInt(`0x${bytes.toString('hex')}`);

/**
 * 公開鍵の生バイト列 (x||y) を点へ復号し、DTCP 曲線上の有効な点か検証する
 * @param raw: Buffer 40 バイト
 * @return { x: bigint; y: bigint } | null 無効なら null
 */
export const decodePublicKey = (raw: Buffer): { x: bigint; y: bigint } | null => {
    if (raw.length !== DTCP_PUBLIC_KEY_BYTES) return null;
    const point = {
        x: bytesToBigInt(raw.subarray(0, DTCP_COORDINATE_BYTES)),
        y: bytesToBigInt(raw.subarray(DTCP_COORDINATE_BYTES)),
    };
    if (isOnCurve(point) === false) return null;
    // 位数 n の部分群に属することを確認する (ecdsa の validate_point と同じ判定)
    if (scalarMultiply(ORDER_N, point) !== null) return null;

    return point;
};

/**
 * 点を公開鍵の生バイト列 (x||y、各 20 バイト) へ変換する
 * @param point: { x: bigint; y: bigint }
 * @return Buffer
 */
export const encodePublicKey = (point: { x: bigint; y: bigint }): Buffer => {
    const x = point.x.toString(16).padStart(DTCP_COORDINATE_BYTES * 2, '0');
    const y = point.y.toString(16).padStart(DTCP_COORDINATE_BYTES * 2, '0');

    return Buffer.from(`${x}${y}`, 'hex');
};

/**
 * 秘密鍵 (20 バイト) から公開鍵の点を導く
 * @param privateKey: Buffer 20 バイト
 * @return { x: bigint; y: bigint } | null 1 <= d < n の範囲外なら null
 */
export const derivePublicPoint = (privateKey: Buffer): { x: bigint; y: bigint } | null => {
    if (privateKey.length !== DTCP_SCALAR_BYTES) return null;
    const scalar = bytesToBigInt(privateKey);
    if (scalar < 1n || scalar >= ORDER_N) return null;

    return scalarMultiply(scalar, GENERATOR);
};

/**
 * SHA-1 ダイジェストを ecdsa と同じ規則で整数にする (位数の bit 長へ下位ビットを切り捨てる)
 * @param digest: Buffer
 * @return bigint
 */
const digestToNumber = (digest: Buffer): bigint => {
    const shift = Math.max(0, digest.length * 8 - ORDER_BIT_LENGTH);

    return bytesToBigInt(digest) >> BigInt(shift);
};

/**
 * DTCP の ECDSA-SHA1 署名を検証する (pydtcpip の verify_authority_signature と同じ結果になるよう ecdsa の規則に従う)
 * @param publicKey: { x: bigint; y: bigint } 検証に使う有効な公開鍵の点
 * @param data: Buffer 署名対象
 * @param signature: Buffer 40 バイトの r||s
 * @return boolean 署名が正しければ true
 */
export const verifyEcdsaSha1 = (publicKey: { x: bigint; y: bigint }, data: Buffer, signature: Buffer): boolean => {
    if (signature.length !== DTCP_SIGNATURE_BYTES) return false;
    const r = bytesToBigInt(signature.subarray(0, DTCP_COORDINATE_BYTES));
    const s = bytesToBigInt(signature.subarray(DTCP_COORDINATE_BYTES));
    if (r < 1n || r >= ORDER_N || s < 1n || s >= ORDER_N) return false;

    const digest = createHash('sha1').update(data).digest();
    const e = digestToNumber(digest);
    const w = modInverse(s, ORDER_N);
    const u1 = mod(e * w, ORDER_N);
    const u2 = mod(r * w, ORDER_N);
    const point = pointAdd(scalarMultiply(u1, GENERATOR), scalarMultiply(u2, publicKey));
    if (point === null) return false;

    return mod(point.x, ORDER_N) === r;
};
