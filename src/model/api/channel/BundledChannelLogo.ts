import * as fs from 'fs';
import * as path from 'path';

/**
 * 同梱局ロゴ (img/logos) の解決。
 * ファイル名と対応付けの規則は KonomiTV (MIT License) に合わせている (img/logos/README.md)
 */
namespace BundledChannelLogo {
    export interface Channel {
        networkId: number;
        serviceId: number;
        channelType: string;
        name?: string;
        halfWidthName?: string;
    }

    const LOGO_DIR = path.join(__dirname, '..', '..', '..', '..', 'img', 'logos');

    // ケーブルテレビの自主放送は地域ごとに NID / SID が違うので局名で判定する
    const COMMUNITY_CHANNELS: ReadonlyArray<readonly [string, string]> = [
        ['J:COMテレビ', 'jcom-tv'],
        ['J:COMチャンネル', 'jcom-channel'],
        ['イッツコムch10', 'itscom-ch10'],
        ['イッツコムch11', 'itscom-ch11'],
        ['スカパー!ナビ1', 'skyperfectv-navi1'],
        ['スカパー!ナビ2', 'skyperfectv-navi2'],
        ['eo光チャンネル', 'eo-hikari'],
        ['ZTV', 'ztv'],
        ['BaycomCH', 'baycom-ch'],
        ['ベイコム12CH', 'baycom-12ch'],
    ];

    let files: Set<string> | null = null;

    const getFiles = (): Set<string> => {
        if (files === null) {
            try {
                files = new Set(fs.readdirSync(LOGO_DIR).filter(file => file.endsWith('.png')));
            } catch {
                files = new Set();
            }
        }

        return files;
    };

    /**
     * 局に対応する同梱ロゴのファイル名を返す。無ければ null
     */
    export const findFileName = (channel: Channel): string | null => {
        const logos = getFiles();
        const { networkId, serviceId } = channel;
        const find = (name: string): string | null => (logos.has(`${name}.png`) ? `${name}.png` : null);
        const findService = (sid: number): string | null => find(`NID${networkId}-SID${sid}`);

        const exact = findService(serviceId);
        if (exact !== null) {
            return exact;
        }

        const isTerrestrial = channel.channelType === 'GR' || (networkId >= 0x7880 && networkId <= 0x7fef);
        if (isTerrestrial) {
            const name = (channel.halfWidthName ?? channel.name ?? '').normalize('NFKC');
            // NHK は全国共通のロゴ
            if (name.startsWith('NHK総合')) {
                return find('NID32736-SID1024');
            }
            if (name.startsWith('NHKEテレ')) {
                return find('NID32737-SID1032');
            }
            const community = COMMUNITY_CHANNELS.find(([prefix]) => name.startsWith(prefix));
            if (community !== undefined) {
                return find(`community-${community[1]}`);
            }

            // サブチャンネル: 下位 3 bit がサービス番号。無ければ同じネットワークの先頭の局
            const main = findService(serviceId - (serviceId % 8));
            if (main !== null) {
                return main;
            }
            const prefix = `NID${networkId}-SID`;
            const sameNetwork = [...logos]
                .filter(file => file.startsWith(prefix))
                .map(file => Number.parseInt(file.slice(prefix.length), 10))
                .sort((a, b) => a - b);

            return sameNetwork.length === 0 ? null : findService(sameNetwork[0]);
        }

        // スターデジオは 100 チャンネル共通
        if (channel.channelType === 'SKY' && serviceId >= 400 && serviceId <= 499) {
            return find('NID1-SID400');
        }

        // BS のサブチャンネル
        if (networkId === 4) {
            if (serviceId === 102) {
                return findService(101);
            }
            if (serviceId === 104) {
                return findService(103);
            }

            return findService(serviceId - (serviceId % 10) + 1);
        }

        return null;
    };

    export const has = (channel: Channel): boolean => findFileName(channel) !== null;

    export const read = async (channel: Channel): Promise<Buffer | null> => {
        const fileName = findFileName(channel);

        return fileName === null ? null : await fs.promises.readFile(path.join(LOGO_DIR, fileName));
    };
}

export default BundledChannelLogo;
