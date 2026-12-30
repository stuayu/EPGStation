/* eslint-disable no-control-regex */
/* eslint-disable no-irregular-whitespace */
import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import Program from '../../../db/entities/Program';
import DateUtil from '../../../util/DateUtil';
import { ClampTarget, clampUndefinedDuration, isDurationUndefined } from '../../../util/ProgramDuration';
import IChannelDB from '../../db/IChannelDB';
import IProgramDB from '../../db/IProgramDB';
import IIPTVApiModel from './IIPTVApiModel';
import ChannelUtil from '../../../util/ChannelUtil';
import BundledChannelLogo from '../channel/BundledChannelLogo';

@injectable()
class IPTVApiModel implements IIPTVApiModel {
    private channelDB: IChannelDB;
    private programDB: IProgramDB;

    constructor(@inject('IChannelDB') channelDB: IChannelDB, @inject('IProgramDB') programDB: IProgramDB) {
        this.channelDB = channelDB;
        this.programDB = programDB;
    }

    /**
     * channel list を生成
     * @param host: host
     * @param isSecure: https か
     * @param mode: transcode mode
     * @param isHalfWidth: 半角で取得するか
     * @return Promise<string>
     */
    public async getChannelList(
        host: string,
        isSecure: boolean,
        mode: number,
        isHalfWidth: boolean,
        subDirectory?: string,
    ): Promise<string> {
        const channels = await this.channelDB.findAll(true);

        const channelIndex: { [key: string]: number } = {};

        let str = '#EXTM3U\n';
        for (const channel of channels) {
            if (!ChannelUtil.isMediaService(channel.type)) {
                continue;
            }

            let channelName = isHalfWidth === true ? channel.halfWidthName : channel.name;
            if (typeof channelIndex[channelName] === 'undefined') {
                channelIndex[channelName] = 0;
            } else {
                channelIndex[channelName] += 1;
                for (let i = 0; i <= channelIndex[channelName]; i++) {
                    channelName += ' ';
                }
            }

            let logo = '';
            const base = subDirectory === undefined ? host : `${host}${subDirectory}`;
            if (channel.hasLogoData || BundledChannelLogo.has(channel)) {
                logo = `tvg-logo="${isSecure ? 'https' : 'http'}://${base}/api/channels/${channel.id}/logo"`;
            }
            str += `#KODIPROP:mimetype=video/mp2t\n`;
            str += `#EXTINF:-1 tvg-id="${channel.id}" ${logo} group-title="${channel.channelType}",${channelName}　\n`;
            str += `${isSecure ? 'https' : 'http'}://${base}/api/streams/live/${channel.id}/m2ts?mode=${mode}\n`;
        }

        return str;
    }

    /**
     * 番組情報を生成
     * @param days: 取得する日数
     * @param isHalfWidth: 半角で取得するか
     * @return Promise<string>
     */
    public async getEpg(days: number, isHalfWidth: boolean): Promise<string> {
        const now = new Date().getTime();
        const programs = await this.programDB.findSchedule({
            startAt: now,
            endAt: now + 1000 * 60 * 60 * 24 * days,
            isHalfWidth: isHalfWidth,
            types: [
                'GR',
                'BS',
                'CS',
                'SKY',
                'NW1',
                'NW2',
                'NW3',
                'NW4',
                'NW5',
                'NW6',
                'NW7',
                'NW8',
                'NW9',
                'NW10',
                'NW11',
                'NW12',
                'NW13',
                'NW14',
                'NW15',
                'NW16',
                'NW17',
                'NW18',
                'NW19',
                'NW20',
                'NW21',
                'NW22',
                'NW23',
                'NW24',
                'NW25',
                'NW26',
                'NW27',
                'NW28',
                'NW29',
                'NW30',
                'NW31',
                'NW32',
                'NW33',
                'NW34',
                'NW35',
                'NW36',
                'NW37',
                'NW38',
                'NW39',
                'NW40',
                'BS4K',
                'CS4K',
            ],
        });
        const channels = await this.channelDB.findAll();

        // channelId ごとに programs をまとめる
        const programsIndex: { [key: number]: Program[] } = {};
        for (const program of programs) {
            if (typeof programsIndex[program.channelId] === 'undefined') {
                programsIndex[program.channelId] = [];
            }

            program.name = this.replaceStr(program.name);
            if (program.description !== null) {
                program.description = this.replaceStr(program.description);
                if (program.extended !== null) {
                    program.description += this.replaceStr(program.extended);
                }
            }
            programsIndex[program.channelId].push(program);
        }

        let str =
            '<?xml version="1.0" encoding="UTF-8"?>' +
            '<!DOCTYPE tv SYSTEM "xmltv.dtd">' +
            '<tv generator-info-name="EPGStation">';
        for (const channel of channels) {
            if (typeof programsIndex[channel.id] === 'undefined') {
                continue;
            }
            str += `<channel id="${channel.id}" tp="${channel.channel}">`;
            str += `<display-name lang="ja_JP">${
                isHalfWidth === true ? channel.halfWidthName : channel.name
            }</display-name>`;
            str += `<service_id>${channel.serviceId}</service_id>`;
            str += '</channel>\n';
            // 放送時間未定の暫定終了時刻が補完番組に重ならないよう、番組表と同じく切り詰める
            let list: Program[] = programsIndex[channel.id];
            if (list.some(program => program.source === 'gguide')) {
                list = clampUndefinedDuration(
                    list.map(
                        p => ({ ...p, isDurationUndefined: isDurationUndefined(p.duration) }) as Program & ClampTarget,
                    ),
                );
            }
            for (const program of list) {
                str += `<programme start="${this.getTimeStr(program.startAt)}" stop="${this.getTimeStr(
                    program.endAt,
                )}" channel="${program.channelId}">`;
                str += `<title lang="ja_JP">${program.name}</title>`;
                if (program.description !== null) {
                    str += `    <desc lang="ja_JP">${program.description}</desc>`;
                }
                str += '</programme>';
            }
        }
        str += '</tv>';

        return str;
    }

    /**
     * xml での禁止文字列を置き換える
     * @param str: string
     * @return string
     */
    private replaceStr(str: string): string {
        return str
            .replace(/</g, '＜')
            .replace(/>/g, '＞')
            .replace(/&/g, '＆')
            .replace(/"/g, '”')
            .replace(/'/g, '’')
            .replace(/\x1a/g, '');
    }

    /**
     * 時刻文字列を生成する
     * @param time: apid.UnixtimeMS
     * @return string
     */
    private getTimeStr(time: apid.UnixtimeMS): string {
        return DateUtil.format(new Date(time), `yyyyMMddhhmmss ${IPTVApiModel.TIMEZONE}`);
    }
}

namespace IPTVApiModel {
    export const TIMEZONE = new Date().toString().replace(/^.*GMT([+-]\d{4}).*$/, '$1');
}

export default IPTVApiModel;
