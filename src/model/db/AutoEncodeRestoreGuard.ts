import { QueryRunner, Not } from 'typeorm';
import AutoEncodeOutbox from '../../db/entities/AutoEncodeOutbox';

/** 復元は録画の行を入れ替えるため、未処理の自動エンコード依頼があれば投げて巻き戻す (トリガーが無い DB でも同じ)。 */
export async function assertNoAutoEncodeHold(queryRunner: QueryRunner): Promise<void> {
    if ((await queryRunner.manager.count(AutoEncodeOutbox, { where: { state: Not('retired') } })) > 0)
        throw new Error('AutoEncodeSourceHeld');
}
