import { BaseEntity, Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** キャプチャライブラリの 1 画像。画像本体は captureStorageRoot 配下にあり、メタデータは EXIF と同じ内容を DB にも持つ */
export type CaptureSourceType = 'epgstation' | 'konomitv' | 'import';

@Entity({ name: 'capture' })
@Index('IDX_capture_sha256', ['sha256'], { unique: true })
@Index('IDX_capture_user_captured', ['userId', 'capturedAt'])
export default class Capture extends BaseEntity {
    @PrimaryGeneratedColumn({ type: 'integer' }) id!: number;
    // captureStorageRoot からの相対パス (サーバが sha256 から決めた名前。絶対パスは保存しない)
    @Column({ type: 'text' }) filePath!: string;
    // 画像本体の sha256 (16 進小文字)。同一画像の重複登録を防ぐ
    @Column({ type: 'varchar', length: 64 }) sha256!: string;
    @Column({ type: 'integer', nullable: true }) width!: number | null;
    @Column({ type: 'integer', nullable: true }) height!: number | null;
    @Column({ type: 'bigint' }) size!: number;
    @Column({ type: 'varchar', length: 32 }) mimeType!: string;
    // 撮影日時 (UNIX ms)。EXIF の captured_at → DateTimeOriginal → 取り込み時刻の順に決める
    @Column({ type: 'bigint' }) capturedAt!: number;
    // 放送日時 (番組の放送開始、UNIX ms)。不明なら null
    @Column({ type: 'bigint', nullable: true }) broadcastAt!: number | null;
    @Column({ type: 'integer', nullable: true }) networkId!: number | null;
    @Column({ type: 'integer', nullable: true }) serviceId!: number | null;
    @Column({ type: 'integer', nullable: true }) eventId!: number | null;
    @Column({ type: 'text', nullable: true }) channelName!: string | null;
    @Column({ type: 'text', nullable: true }) title!: string | null;
    @Column({ type: 'text', nullable: true }) episodeTitle!: string | null;
    @Column({ type: 'text', nullable: true }) seriesTitle!: string | null;
    @Column({ type: 'integer', nullable: true }) episodeNumber!: number | null;
    // 録画由来の撮影なら録画 id と再生位置 (秒)
    @Column({ type: 'integer', nullable: true }) recordedId!: number | null;
    @Column({ type: 'integer', nullable: true }) videoFileId!: number | null;
    @Column({ type: 'float', nullable: true }) playbackPosition!: number | null;
    @Column({ type: 'boolean', default: false }) isCaptionComposited!: boolean;
    @Column({ type: 'boolean', default: false }) isCommentComposited!: boolean;
    @Column({ type: 'boolean', default: false }) isSuperimposeComposited!: boolean;
    // 字幕テキスト (取り込み時に利用者が入力した場合のみ)
    @Column({ type: 'text', nullable: true }) captionText!: string | null;
    @Column({ type: 'boolean', default: false }) favorite!: boolean;
    @Column({ type: 'varchar', length: 16, default: 'import' }) source!: CaptureSourceType;
    // 登録したユーザー。認証無効・匿名時は null (共有枠)
    @Column({ type: 'integer', nullable: true }) userId!: number | null;
    @Column({ type: 'bigint' }) createdAt!: number;
}
