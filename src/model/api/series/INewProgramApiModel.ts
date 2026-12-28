import * as apid from '../../../../api';

export default interface INewProgramApiModel {
    /**
     * 放送予定の新番組の候補を取得する (C5)。保存済みの番組表 ([新] の記号) と初回放送の記録だけを使い、
     * 外部への問い合わせはしない。ルールは作らない (画面が検索画面を開き、利用者が確認して登録する)
     * @return Promise<apid.NewProgramList>
     */
    list(): Promise<apid.NewProgramList>;
}
