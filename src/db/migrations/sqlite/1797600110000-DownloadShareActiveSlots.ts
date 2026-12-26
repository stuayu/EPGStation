import { MigrationInterface, QueryRunner } from 'typeorm';

// Existing and legacy active sessions immediately count. Malformed or missing active arrays
// contribute 65 (above the maximum of 64), never an accidental free slot.
export class DownloadShareActiveSlots1797600110000 implements MigrationInterface {
    name = 'DownloadShareActiveSlots1797600110000';
    async up(q: QueryRunner): Promise<void> {
        await q.query(
            "ALTER TABLE download_share ADD COLUMN activeSlotCount INTEGER GENERATED ALWAYS AS (CASE WHEN json_valid(stateJson) THEN CASE WHEN json_type(stateJson,'$.active')='array' THEN json_array_length(stateJson,'$.active') ELSE 65 END ELSE 65 END) VIRTUAL",
        );
        await q.query(
            'CREATE INDEX IDX_download_share_active_slots ON download_share(activeSlotCount) WHERE activeSlotCount>0',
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
        await q.query('DROP INDEX IDX_download_share_active_slots');
        await q.query('ALTER TABLE download_share DROP COLUMN activeSlotCount');
    }
}
