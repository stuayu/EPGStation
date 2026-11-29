import * as apid from '../../../../../api';

export default interface IDtcpCredentialApiModel {
    list(): Promise<apid.DtcpCredentialItems>;
    create(input: apid.CreateDtcpCredentialOption): Promise<void>;
    update(id: number, input: apid.UpdateDtcpCredentialOption): Promise<void>;
    remove(id: number): Promise<void>;
    activate(id: number): Promise<void>;
    reveal(id: number, password: string): Promise<apid.DtcpCredentialReveal>;
}
