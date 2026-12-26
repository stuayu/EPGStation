import { MigrationInterface } from 'typeorm';

/**
 * 他の DB はここで同時転送数の生成列と索引を追加する。
 * PostgreSQL は録画共有を無効にしており、表の追加も無いため何もしない (no-op)。
 */
export class DownloadShareActiveSlots1797600110000 implements MigrationInterface {
    name = 'DownloadShareActiveSlots1797600110000';
    public async up(): Promise<void> {}
    public async down(): Promise<void> {}
}
