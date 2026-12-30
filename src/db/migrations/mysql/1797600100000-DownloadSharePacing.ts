import { MigrationInterface, QueryRunner } from 'typeorm';

/** No existing share is reissued. The default has no outstanding grant. */
export class DownloadSharePacing1797600100000 implements MigrationInterface {
    name = 'DownloadSharePacing1797600100000';
    async up(q: QueryRunner): Promise<void> {
        for (const table of ['download_share_control', 'download_share']) {
            // MySQL DDL commits each ALTER. A restart after the first ALTER must be safe:
            // validate an existing column rather than silently accepting a different schema.
            const column = (await q.getTable(table))?.findColumnByName('nextPaceMs');
            if (column) {
                if (
                    column.type.toLowerCase() !== 'bigint' ||
                    column.isNullable ||
                    String(column.default).replace(/'/g, '') !== '0'
                )
                    throw new Error('UnexpectedDownloadSharePacingSchema');
                continue;
            }
            await q.query('ALTER TABLE ' + table + ' ADD COLUMN nextPaceMs BIGINT NOT NULL DEFAULT 0');
        }
    }
    async down(q: QueryRunner): Promise<void> {
        // Operator must have stopped sharing first; mixed old/new serving processes are unsupported.
        const [control] = await q.query('SELECT stopped FROM download_share_control WHERE id=1');
        if (!control) throw new Error('StopDownloadSharingBeforeRollback');
        if (Number(control.stopped) !== 1) {
            // Full migration-chain rehearsal on a pristine database with no issued links is safe.
            const issued = await q.query('SELECT id FROM download_share LIMIT 1');
            if (issued.length > 0) throw new Error('StopDownloadSharingBeforeRollback');
        }
        for (const table of ['download_share', 'download_share_control']) {
            if (!(await q.hasColumn(table, 'nextPaceMs'))) continue;
            await q.query('ALTER TABLE ' + table + ' DROP COLUMN nextPaceMs');
        }
    }
}
