import ExternalSeriesLink from '../../db/entities/ExternalSeriesLink';
import { ExternalSeriesMatchMethod } from '../../db/entities/ExternalSeriesLink';

export interface AutoExternalSeriesLink {
    externalItemId: number;
    seriesId: number;
    episodeId: number | null;
    matchMethod: ExternalSeriesMatchMethod;
    confidence: number;
    sourceHash: string;
}

export default interface IExternalSeriesLinkDB {
    findByExternalItemId(id: number): Promise<ExternalSeriesLink | null>;
    saveAuto(value: AutoExternalSeriesLink, now: number, exists?: boolean): Promise<void>;
    deleteAuto(externalItemId: number): Promise<void>;
}
