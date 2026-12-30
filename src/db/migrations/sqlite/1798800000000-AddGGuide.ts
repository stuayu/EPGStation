import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddGGuide1798800000000 implements MigrationInterface {
    public async up(q: QueryRunner): Promise<void> {
        await q.query('ALTER TABLE program ADD COLUMN source varchar(16) NULL');
        await q.query(`CREATE TABLE gguide_channel (
            gcn varchar(32) PRIMARY KEY NOT NULL,
            networkId integer NOT NULL, serviceId integer NOT NULL, name text NOT NULL,
            threeDigits varchar, mainGcn varchar(32), serviceType varchar NOT NULL,
            type varchar NOT NULL, adult boolean NOT NULL, shop boolean NOT NULL,
            is4k boolean NOT NULL, c4k boolean NOT NULL
        )`);
        // TypeORM は引用符付きの名前だけを読み取るため、生成される DDL と同じ書き方にする
        await q.query(
            'CREATE TABLE "gguide_program" ("programId" bigint PRIMARY KEY NOT NULL, "gcn" varchar(32) NOT NULL, ' +
                '"eid" varchar(64) NOT NULL, "channelId" bigint NOT NULL, "startAt" bigint NOT NULL, ' +
                'CONSTRAINT "FK_7f45770fc5be0ed3ba2ef7752ae" FOREIGN KEY ("programId") ' +
                'REFERENCES "program" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)',
        );
        await q.query(
            'CREATE UNIQUE INDEX "IDX_5b488326a200676ed569e07a41" ON "gguide_program" ("channelId", "startAt")',
        );
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query('DROP TABLE gguide_program');
        await q.query('DROP TABLE gguide_channel');
        await q.query("DELETE FROM program WHERE source = 'gguide'");
        await q.query('ALTER TABLE program DROP COLUMN source');
    }
}
