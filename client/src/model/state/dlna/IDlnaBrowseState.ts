import type * as apid from '../../../../../api';
import { DlnaItemView } from '../../api/dlna/DlnaTypes';
import { DlnaViewMode } from '../../../util/DlnaStatusView';

/** 階層の 1 段 (パンくず) */
export interface DlnaBreadcrumb {
    objectId: string;
    title: string;
}

/**
 * 外部機器 (DLNA) のブラウズ状態。機器一覧 (全機器) と、選んだ 1 機器の階層 (特定機器) を持つ。
 * 選択は機器ごとで、別の機器へ移るときは呼び出し側が利用者に確認してから openDevice する。
 */
export default interface IDlnaBrowseState {
    /** 状態 (DLNA の有効・無効) を取り直す */
    fetchStatus(): Promise<void>;
    getStatus(): apid.DlnaStatus | null;
    getViewMode(): DlnaViewMode;
    /** 有効で、画面に機能を出してよいか */
    isFeatureAvailable(): boolean;
    /** 機器一覧を取り直す */
    fetchDevices(): Promise<void>;
    getDevices(): apid.DlnaDevice[];
    /** 機器記述 URL で機器を登録し、機器一覧を取り直す */
    registerDevice(location: string): Promise<apid.DlnaRegisterDeviceResult>;
    getDevice(deviceId: number): apid.DlnaDevice | null;
    /** 選んでいる機器 (null = 機器一覧を表示中) */
    getDeviceId(): number | null;
    /** 機器を選ぶ。階層と表示中の一覧を初期化する (選択は機器が変わるときだけ解除する) */
    openDevice(deviceId: number): void;
    /** 機器一覧へ戻る */
    closeDevice(): void;
    getPath(): DlnaBreadcrumb[];
    getItems(): DlnaItemView[];
    getTotal(): number;
    hasMore(): boolean;
    /** 表示中のフォルダを 1 ページ目から取り直す */
    reload(): Promise<void>;
    /** 続きのページを追加で読む */
    loadMore(): Promise<void>;
    /** フォルダへ入る */
    enterFolder(item: DlnaItemView): Promise<void>;
    /** パンくずの index の階層へ戻る */
    jumpTo(index: number): Promise<void>;
    getSelected(): DlnaItemView[];
    /** 1 件の選択を切り替える。移動できない理由があれば返す */
    toggleSelect(item: DlnaItemView): string | null;
    /** 渡した行 (絞り込み後に表示中のもの) のうち移動できる録画を全部選ぶ */
    selectMovable(rows: DlnaItemView[]): void;
    clearSelection(): void;
    /** 機器を探索する (成功後は機器一覧を取り直す) */
    discover(): Promise<apid.DlnaDiscoverResult>;
    /** 機器を同期する (選んでいる機器なら表示も取り直す) */
    syncDevice(deviceId: number): Promise<apid.DlnaSyncResult>;
}
