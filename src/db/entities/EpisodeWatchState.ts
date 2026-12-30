import { BaseEntity, Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export type EpisodeManualWatchStatus = 'watched' | 'unwatched';

/**
 * 話数単位の手動の視聴状態 (「視聴済みにする」「未視聴に戻す」)。
 *
 * ファイル単位の視聴履歴 (WatchHistory) は録画ファイルごとの再生位置しか持たないため、
 * 録画が無い話数の既読化や、履歴を付け直す操作はここへ保存する。
 * userId は認証有効時のログインユーザー、認証無効・匿名時は null (共有枠)。
 * 同じ話数の状態は updatedAt の新しい側を採る (手動設定とファイル履歴の新旧比較は EpisodeWatchStatus.ts)
 */
@Entity({ name: 'episode_watch_state' })
@Index('IDX_episode_watch_state_episode_owner', ['episodeId', 'ownerKey'], { unique: true })
export default class EpisodeWatchState extends BaseEntity {
    @PrimaryGeneratedColumn({ type: 'integer' }) id!: number;
    @Column({ type: 'integer' }) episodeId!: number;
    @Column({ type: 'integer', nullable: true }) userId!: number | null;
    // NULL は SQL の UNIQUE で重複扱いされないため、匿名共有枠を空文字、ユーザーを ID 文字列で一意化する。
    @Column({ type: 'varchar', length: 11, default: '' }) ownerKey: string = '';
    // MySQL は TEXT 列に DEFAULT を持てないため既定値は付けない (書き込みは必ず値を渡す)
    @Column({ type: 'text' }) status!: EpisodeManualWatchStatus;
    // 手動で設定した行は true。自動判定の結果を保存する用途は持たない
    @Column({ type: 'boolean', default: true }) manual: boolean = true;
    @Column({ type: 'bigint' }) updatedAt!: number;
}
