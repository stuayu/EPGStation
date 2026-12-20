import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import { convertEdcbToRule, convertRuleToEdcb, ConvChannel, ConvRule } from '../../../util/EdcbRuleConvert';
import { splitEdcbNotKey } from './ctrlcmd/CtrlCmdStructs';
import IChannelDB from '../../db/IChannelDB';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IRuleApiModel from '../rule/IRuleApiModel';
import { EDCB_CONTROL_BAD_REQUEST, EDCB_CONTROL_NOT_FOUND } from './EdcbApiErrors';
import IEdcbControlModel from './IEdcbControlModel';
import IEdcbRuleSyncModel from './IEdcbRuleSyncModel';

/**
 * ルール ⇄ EDCB 自動予約のコピー。変換は副作用のない関数 (util/EdcbRuleConvert) に集約し、ここでは両システムの読み書きと
 * 失敗時の巻き戻しだけを行う。入口で EDCB 制御の許可 (edcb.allowControl) を確認する (EdcbControlModel が拒否する)
 */
@injectable()
export default class EdcbRuleSyncModel implements IEdcbRuleSyncModel {
    private readonly log: ILogger;

    constructor(
        @inject('IEdcbControlModel') private readonly control: IEdcbControlModel,
        @inject('IRuleApiModel') private readonly ruleApi: IRuleApiModel,
        @inject('IChannelDB') private readonly channelDB: IChannelDB,
        @inject('ILoggerModel') logger: ILoggerModel,
    ) {
        this.log = logger.getLogger();
    }

    private errorMessage(err: unknown): string {
        return err instanceof Error ? err.message : String(err);
    }

    private async loadChannels(): Promise<ConvChannel[]> {
        return (await this.channelDB.findAll()).map(channel => ({
            id: channel.id,
            networkId: channel.networkId,
            serviceId: channel.serviceId,
            channelType: String(channel.channelType),
        }));
    }

    private async loadRule(ruleId: number): Promise<apid.Rule> {
        if (Number.isInteger(ruleId) === false || ruleId < 0) {
            throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: id ${ruleId}`);
        }
        const rule = await this.ruleApi.get(ruleId);
        if (rule === null) {
            throw new Error(`${EDCB_CONTROL_NOT_FOUND}: EPGStation のルール ${ruleId} が見つかりません`);
        }

        return rule;
    }

    public async preview(direction: apid.EdcbRuleCopyDirection, id: number): Promise<apid.EdcbRuleCopyPreview> {
        if (direction === 'ruleToEdcb') {
            const rule = await this.loadRule(id);
            const [channels, services] = await Promise.all([this.loadChannels(), this.control.getServiceList()]);
            const converted = convertRuleToEdcb(rule as unknown as ConvRule, channels, services);
            const so = rule.searchOption;

            return {
                ok: converted.ok,
                unsupported: converted.unsupported,
                keyword: so.keyword ?? '',
                notKeyword: so.ignoreKeyword ?? '',
                serviceCount: converted.key?.serviceKeys.length ?? so.channelIds?.length ?? 0,
                genreCount: so.genres?.length ?? 0,
                timeCount: so.times?.length ?? 0,
                priority: converted.priority,
                enabled: rule.reserveOption.enable,
            };
        }

        const source = await this.control.getAutoAddKey(id);
        const converted = convertEdcbToRule(source.key, source, await this.loadChannels());

        return {
            ok: converted.ok,
            unsupported: converted.unsupported,
            keyword: source.key.andKey,
            notKeyword: splitEdcbNotKey(source.key.notKey).exclude,
            serviceCount: source.key.serviceKeys.length,
            genreCount: source.key.contents.length,
            timeCount: source.key.dates.length,
            priority: source.priority,
            enabled: source.key.keyDisabled === false && source.recEnabled,
        };
    }

    public async copy(option: apid.EdcbRuleCopyOption): Promise<apid.EdcbRuleCopyResult> {
        return option.direction === 'ruleToEdcb' ? this.copyRuleToEdcb(option) : this.copyEdcbToRule(option);
    }

    private async copyRuleToEdcb(option: apid.EdcbRuleCopyOption): Promise<apid.EdcbRuleCopyResult> {
        const rule = await this.loadRule(option.id);
        const [channels, services] = await Promise.all([this.loadChannels(), this.control.getServiceList()]);
        const converted = convertRuleToEdcb(rule as unknown as ConvRule, channels, services);
        if (converted.ok === false || converted.key === null) {
            throw new Error(
                `${EDCB_CONTROL_BAD_REQUEST}: 変換できない条件があります: ${converted.unsupported.join(' / ')}`,
            );
        }

        // 1. EDCB に自動予約を作る。失敗したらルールには何もしない (重複・許可なしなどはそのまま上位へ)
        let createdId: number | null;
        try {
            createdId = await this.control.addAutoAdd({
                key: converted.key,
                priority: converted.priority,
                startMarginSec: converted.startMarginSec,
                endMarginSec: converted.endMarginSec,
            });
        } catch (err: unknown) {
            const message = this.errorMessage(err);
            if (
                /^Edcb(ControlNotAllowed|IsNotConfigured|UrlInvalid|ControlConflict|ControlBadRequest)/.test(
                    message,
                ) === true
            ) {
                throw err;
            }
            this.log.system.error(`edcb rule copy to edcb failed (add): ruleId=${option.id} ${message}`);

            return { copied: false, createdId: null, failure: 'CopyFailed', reason: message };
        }
        this.log.system.info(`edcb rule copied to edcb: ruleId=${option.id} autoAddId=${createdId}`);

        // 2. 任意: ルールを無効にする。失敗したら作った自動予約を削除して元に戻す
        if (option.disableSource === true && rule.reserveOption.enable === true) {
            try {
                await this.ruleApi.disable(option.id);
            } catch (err: unknown) {
                const reason = this.errorMessage(err);
                this.log.system.error(`edcb rule copy: disable rule failed: ruleId=${option.id} ${reason}`);
                if (createdId === null) {
                    return {
                        copied: false,
                        createdId: null,
                        failure: 'DuplicateRisk',
                        reason: `${reason} / 作った EDCB の自動予約を特定できませんでした`,
                    };
                }
                try {
                    await this.control.delAutoAdd(createdId);

                    return { copied: false, createdId: null, failure: 'RolledBack', reason };
                } catch (rollbackErr: unknown) {
                    return {
                        copied: false,
                        createdId,
                        failure: 'DuplicateRisk',
                        reason: `${reason} / 削除にも失敗: ${this.errorMessage(rollbackErr)}`,
                    };
                }
            }
        }

        return { copied: true, createdId, failure: null };
    }

    private async copyEdcbToRule(option: apid.EdcbRuleCopyOption): Promise<apid.EdcbRuleCopyResult> {
        const source = await this.control.getAutoAddKey(option.id);
        const converted = convertEdcbToRule(source.key, source, await this.loadChannels());
        if (converted.ok === false || converted.rule === null) {
            throw new Error(
                `${EDCB_CONTROL_BAD_REQUEST}: 変換できない条件があります: ${converted.unsupported.join(' / ')}`,
            );
        }

        // 1. ルールを作る。失敗したら EDCB には何もしない
        let createdId: number;
        try {
            createdId = await this.ruleApi.add(converted.rule as unknown as apid.AddRuleOption);
        } catch (err: unknown) {
            const reason = this.errorMessage(err);
            this.log.system.error(`edcb rule copy to rule failed (add): autoAddId=${option.id} ${reason}`);

            return { copied: false, createdId: null, failure: 'CopyFailed', reason };
        }
        this.log.system.info(`edcb autoadd copied to rule: autoAddId=${option.id} ruleId=${createdId}`);

        // 2. 任意: EDCB の自動予約を無効にする。失敗したら作ったルールを削除して元に戻す
        if (option.disableSource === true && source.key.keyDisabled === false) {
            try {
                await this.control.chgAutoAdd(option.id, { enabled: false });
            } catch (err: unknown) {
                const reason = this.errorMessage(err);
                this.log.system.error(`edcb rule copy: disable autoadd failed: autoAddId=${option.id} ${reason}`);
                try {
                    await this.ruleApi.delete(createdId);

                    return { copied: false, createdId: null, failure: 'RolledBack', reason };
                } catch (rollbackErr: unknown) {
                    return {
                        copied: false,
                        createdId,
                        failure: 'DuplicateRisk',
                        reason: `${reason} / 削除にも失敗: ${this.errorMessage(rollbackErr)}`,
                    };
                }
            }
        }

        return { copied: true, createdId, failure: null };
    }
}
