import { MigrationInterface, QueryRunner } from 'typeorm';

// Existing and legacy active sessions immediately count. Malformed or missing active arrays
// contribute 65 (above the maximum of 64), never an accidental free slot.
export class DownloadShareActiveSlots1797600110000 implements MigrationInterface {
    name = 'DownloadShareActiveSlots1797600110000';
    async up(q: QueryRunner): Promise<void> {
        // One atomic DDL (in contrast to two independent ALTERs). Do not silently trust an
        // administrator-created column with the same name; ask for inspection on a collision.
        await q.query(
            "ALTER TABLE download_share ADD COLUMN activeSlotCount INT GENERATED ALWAYS AS (CASE WHEN JSON_VALID(stateJson) THEN CASE WHEN JSON_TYPE(JSON_EXTRACT(stateJson,'$.active'))='ARRAY' THEN JSON_LENGTH(stateJson,'$.active') ELSE 65 END ELSE 65 END) VIRTUAL, ADD INDEX IDX_download_share_active_slots (activeSlotCount)",
        );
    }
    async down(q: QueryRunner): Promise<void> {
        const [control] = await q.query('SELECT stopped FROM download_share_control WHERE id=1');
        if (
            !control ||
            (Number(control.stopped) !== 1 && (await q.query('SELECT id FROM download_share LIMIT 1')).length)
        ) {
            throw new Error('StopDownloadSharingBeforeRollback');
        }
        if ((await q.query('SELECT id FROM download_share WHERE activeSlotCount>0 LIMIT 1')).length) {
            throw new Error('DrainDownloadSharesBeforeRollback');
        }
        await q.query(
            'ALTER TABLE download_share DROP INDEX IDX_download_share_active_slots, DROP COLUMN activeSlotCount',
        );
    }
}
