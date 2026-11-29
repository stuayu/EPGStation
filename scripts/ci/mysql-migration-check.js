'use strict';
require('reflect-metadata');
const path = require('node:path');
const { DataSource } = require('typeorm');

async function main() {
    const db = path.resolve(__dirname, '../../dist/db');
    const source = new DataSource({
        type: 'mysql',
        host: process.env.MYSQL_HOST || '127.0.0.1',
        port: Number(process.env.MYSQL_PORT || 3306),
        username: process.env.MYSQL_USER || 'root',
        password: process.env.MYSQL_PASSWORD || '',
        database: process.env.MYSQL_DATABASE || 'epgstation',
        charset: 'utf8mb4',
        bigNumberStrings: false,
        synchronize: false,
        logging: false,
        entities: [path.join(db, 'entities/**/*.js')],
        subscribers: [path.join(db, 'subscribers/**/*.js')],
        migrations: [path.join(db, 'migrations/mysql/**/*.js')],
        invalidWhereValuesBehavior: { null: 'throw', undefined: 'throw' },
    });
    await source.initialize();
    try {
        if (source.migrations.length === 0) throw new Error('No MySQL migrations found');
        const applied = await source.runMigrations();
        if (await source.showMigrations()) throw new Error('MySQL migrations remain pending');
        console.log(`Applied ${applied.length} MySQL migrations`);
    } finally {
        await source.destroy();
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
