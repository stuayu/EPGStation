import { MigrationInterface } from 'typeorm';

/**
 * PostgreSQL は録画共有を無効にしているため、監査と停止確認のトリガーは作らない (no-op)。
 * 共有を PostgreSQL で有効にする場合は、ここに相当するトリガーを別の migration で追加すること。
 */
export class AtomicDownloadShareAudit1797600090000 implements MigrationInterface {
    name = 'AtomicDownloadShareAudit1797600090000';
    public async up(): Promise<void> {}
    public async down(): Promise<void> {}
}
