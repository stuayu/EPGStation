import * as fs from 'fs';
import { inject, injectable } from 'inversify';
import mirakurun from 'mirakurun';
import * as path from 'path';
import IConfigFile from './IConfigFile';
import IConfiguration from './IConfiguration';
import IMirakurunClientModel from './IMirakurunClientModel';

/**
 * Mirakurun の接続先文字列 (named pipe / unix socket / http(s)) を解釈して client へ設定する。
 * 既定の Mirakurun (mirakurunPath) と config.backends の追加バックエンドの両方がこの関数を使う。
 *
 * Copyright (c) 2016 Yuki KAN and Chinachu Project Contributors
 * Released under the MIT license
 * http://opensource.org/licenses/mit-license.php
 *
 * @param client: mirakurun 設定先の client
 * @param mirakurunPath: string 接続先の文字列
 * @param apiPath: string | undefined API のベースパス (省略時は client の既定値)
 */
export function applyMirakurunEndpoint(client: mirakurun, mirakurunPath: string, apiPath?: string): void {
    if (/\\\\.\\pipe/.test(mirakurunPath)) {
        client.socketPath = mirakurunPath;
        // named pipe は URL 由来の basePath を持たないため mirakurunAPIPath が明示設定されている場合のみ上書きする
        if (typeof apiPath !== 'undefined') {
            client.basePath = apiPath;
        }
    } else if (/(?:\/|\+)unix:/.test(mirakurunPath) === true) {
        const standardFormat = /^http\+unix:\/\/([^\/]+)(\/?.*)$/;
        const legacyFormat = /^http:\/\/unix:([^:]+):?(.*)$/;

        if (standardFormat.test(mirakurunPath) === true) {
            client.socketPath = mirakurunPath.replace(standardFormat, '$1').replace(/%2F/g, '/');
            client.basePath = path.posix.join(mirakurunPath.replace(standardFormat, '$2'), apiPath ?? client.basePath);
        } else {
            client.socketPath = mirakurunPath.replace(legacyFormat, '$1');
            client.basePath = path.posix.join(mirakurunPath.replace(legacyFormat, '$2'), apiPath ?? client.basePath);
        }
    } else {
        const urlObject = new URL(mirakurunPath);
        client.https = urlObject.protocol === 'https:';
        client.host = urlObject.hostname;
        client.port = urlObject.port !== '' ? Number(urlObject.port) : client.https ? 443 : 80;
        client.basePath = path.posix.join(urlObject.pathname, apiPath ?? client.basePath);
    }
}

/**
 * EPGStation の User-Agent 文字列を返す
 * @return string
 */
export function getEPGStationUserAgent(): string {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json')).toString());

    return `${pkg.name}/${pkg.version}`;
}

/**
 * 接続先文字列から、User-Agent 付きの Mirakurun client を新しく作る (追加バックエンド用)
 * @param mirakurunPath: string
 * @param apiPath: string | undefined
 * @return mirakurun
 */
export function createMirakurunClient(mirakurunPath: string, apiPath?: string): mirakurun {
    const client = new mirakurun();
    applyMirakurunEndpoint(client, mirakurunPath, apiPath);
    client.userAgent = getEPGStationUserAgent();

    return client;
}

/**
 * mirakurun client のインスタンスを生成する
 */
@injectable()
export default class MirakurunClientModel implements IMirakurunClientModel {
    private client: mirakurun;
    private config: IConfigFile;

    constructor(@inject('IConfiguration') conf: IConfiguration) {
        this.client = new mirakurun();
        this.config = conf.getConfig();

        this.setClient();
    }

    /**
     * mirakurun client の設定
     */
    private setClient(): void {
        // API エンドポイントのベースパス (未設定時はクライアントの従来デフォルト値をそのまま使う)
        applyMirakurunEndpoint(this.client, this.config.mirakurunPath, this.config.mirakurunAPIPath);
        this.client.userAgent = getEPGStationUserAgent();
    }

    /**
     * mirakurun client を返す
     * @return mirakurun client
     */
    public getClient(): mirakurun {
        return this.client;
    }
}
