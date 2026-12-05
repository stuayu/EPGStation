import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * video_file に、取り込みフォルダーの自動監視で見つけた外部ファイルの状態を表すカラムを追加する
 * importStatus: null (正常) / 'missing' (元ファイルが見つからない) / 'detached' (取り込みフォルダーの設定から外れた)
 */
export class AddVideoFileImportStatus1794900020000 implements MigrationInterface {
    name = 'AddVideoFileImportStatus1794900020000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE \`video_file\` ADD \`importStatus\` varchar(16) NULL`);
        await queryRunner.query(`ALTER TABLE \`video_file\` ADD \`importStatusAt\` bigint NULL`);
    }

    /**
     * 破壊的な down: 外部ファイルの「見つからない」「設定から外れた」の印と時刻は戻らなくなる。
     * 録画・動画ファイル本体は変更しない
     */
    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE \`video_file\` DROP COLUMN \`importStatusAt\``);
        await queryRunner.query(`ALTER TABLE \`video_file\` DROP COLUMN \`importStatus\``);
    }
}
