import { MigrationInterface, QueryRunner } from 'typeorm';

/** 録画開始時点で利用可能だったトル数スナップショット (既存録画は未取得のまま null) */
export class AddRecordedToruSnapshot1794700010000 implements MigrationInterface {
    name = 'AddRecordedToruSnapshot1794700010000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query('ALTER TABLE "recorded" ADD COLUMN "toruCount" integer');
        await q.query('ALTER TABLE "recorded" ADD COLUMN "toruHighlightBase" integer');
        await q.query('ALTER TABLE "recorded" ADD COLUMN "toruCapturedAt" bigint');
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query('ALTER TABLE "recorded" DROP COLUMN "toruCapturedAt"');
        await q.query('ALTER TABLE "recorded" DROP COLUMN "toruHighlightBase"');
        await q.query('ALTER TABLE "recorded" DROP COLUMN "toruCount"');
    }
}
