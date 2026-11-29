export default interface IExternalSeriesLinkModel {
    /** 機器の録画を既存シリーズへ照合する。 */
    linkDevice(deviceId: number): Promise<void>;
}
