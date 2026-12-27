const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const { DataSource } = require('typeorm');

// config.yml 読み込み
const configFilePath = path.join('config', 'config.yml');
const config = yaml.load(fs.readFileSync(configFilePath, 'utf-8'));

// dist 下のディレクトリ設定
const distDBBasePath = path.join('dist', 'db');
const entitie = path.join(distDBBasePath, 'entities', '**', '*.js');
const subscriber = path.join(distDBBasePath, 'subscribers', '**', '*.js');

const migrations = [path.join(distDBBasePath, 'migrations', config.dbtype, '**', '*.js')];

// database の種類に応じた設定
let ormConfig;
switch (config.dbtype) {
    case 'sqlite':
        ormConfig = new DataSource({
            type: 'better-sqlite3',
            database: path.join(__dirname, 'data', 'database.db'),
            synchronize: false,
            logging: false,
            entities: [entitie],
            subscribers: [subscriber],
            migrationsRun: false,
            migrations: migrations,
            invalidWhereValuesBehavior: { null: 'throw', undefined: 'throw' },
        });
        break;

    case 'mysql':
        ormConfig = new DataSource({
            type: 'mysql',
            host: config.mysql.host,
            port: config.mysql.port,
            username: config.mysql.user,
            password: config.mysql.password,
            database: config.mysql.database,
            charset: typeof config.mysql.charset === 'undefined' ? 'utf8mb4' : config.mysql.charset,
            bigNumberStrings: false,
            synchronize: false,
            logging: false,
            entities: [entitie],
            subscribers: [subscriber],
            migrationsRun: false,
            migrations: migrations,
            invalidWhereValuesBehavior: { null: 'throw', undefined: 'throw' },
        });
        break;

    case 'postgres': {
        const { PostgresNamingStrategy, preparePostgresEntities } = require('./dist/db/PostgresSchema');
        preparePostgresEntities(path.join(__dirname, distDBBasePath, 'entities'));
        ormConfig = new DataSource({
            type: 'postgres',
            host: config.postgres.host,
            port: config.postgres.port,
            username: config.postgres.user,
            password: config.postgres.password,
            database: config.postgres.database,
            namingStrategy: new PostgresNamingStrategy(),
            parseInt8: true,
            installExtensions: false,
            synchronize: false,
            logging: false,
            entities: [entitie],
            subscribers: [subscriber],
            migrationsRun: false,
            migrations: migrations,
            invalidWhereValuesBehavior: { null: 'throw', undefined: 'throw' },
        });
        break;
    }

    default:
        throw new Error('db config error');
}

module.exports = { ormConfig };
