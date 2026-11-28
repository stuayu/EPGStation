import * as apid from '../../../../api';
import DtcpCredentialProfile from '../../../db/entities/DtcpCredentialProfile';
import IAuthModel from '../../auth/IAuthModel';
import IDtcpCredentialProfileDB from '../../db/IDtcpCredentialProfileDB';
import { validateDtcpCredentials } from '../../dlna/credentials/DtcpCredentialValidator';
import ISecretCrypto from '../../security/ISecretCrypto';
import { DtcpCredentialActor } from './DtcpCredentialActor';
import IDtcpCredentialAuditModel from './IDtcpCredentialAuditModel';

/** DTCP 認証情報の管理。応答や例外に平文を含めるのは reveal のみ */
export default class DtcpCredentialApiModel {
    constructor(
        private readonly db: IDtcpCredentialProfileDB,
        private readonly crypto: ISecretCrypto,
        private readonly audit: IDtcpCredentialAuditModel,
        private readonly auth: IAuthModel,
    ) {}

    private item(row: DtcpCredentialProfile): apid.DtcpCredentialItem {
        return {
            id: row.id,
            name: row.name,
            certificateFingerprint: row.certificateFingerprint,
            deviceId: row.deviceId,
            isActive: row.isActive,
            hasCertificate: true,
            hasPrivateKey: true,
            createdAt: Number(row.createdAt),
            updatedAt: Number(row.updatedAt),
        };
    }
    private record(action: string, actor: DtcpCredentialActor, row: DtcpCredentialProfile | null): void {
        this.audit.record({
            action,
            actorUserId: actor.userId,
            actorName: actor.name,
            profileId: row?.id ?? null,
            fingerprint: row?.certificateFingerprint ?? null,
        });
    }
    private async find(id: number): Promise<DtcpCredentialProfile> {
        const row = await this.db.findById(id);
        if (row === null) throw new Error('DtcpCredentialNotFound');
        return row;
    }
    private setName(row: DtcpCredentialProfile, name: string): void {
        if (typeof name !== 'string' || name.trim().length === 0 || name.length > 64)
            throw new Error('InvalidRequestBody');
        row.name = name.trim();
    }
    private setCredentials(row: DtcpCredentialProfile, certificate: string, privateKey: string): void {
        const material = validateDtcpCredentials({ certificate, privateKey });
        const certEnc = this.crypto.encrypt(material.certificate.toString('hex'));
        const keyEnc = this.crypto.encrypt(material.privateKey.toString('hex'));
        if (!this.crypto.isEncrypted(certEnc) || !this.crypto.isEncrypted(keyEnc)) throw new Error('EncryptionFailed');
        row.certificateEnc = certEnc;
        row.privateKeyEnc = keyEnc;
        row.certificateFingerprint = material.certificateFingerprint;
        row.deviceId = material.deviceId;
    }
    public async list(): Promise<apid.DtcpCredentialItems> {
        return { items: (await this.db.findAll()).map(row => this.item(row)) };
    }
    public async create(
        input: apid.CreateDtcpCredentialOption,
        actor: DtcpCredentialActor,
    ): Promise<apid.DtcpCredentialItem> {
        const row = new DtcpCredentialProfile();
        this.setName(row, input.name);
        this.setCredentials(row, input.certificate, input.privateKey);
        row.createdAt = row.updatedAt = Date.now();
        row.id = await this.db.save(row);
        this.record('create', actor, row);
        return this.item(row);
    }
    public async update(
        id: number,
        input: apid.UpdateDtcpCredentialOption,
        actor: DtcpCredentialActor,
    ): Promise<apid.DtcpCredentialItem> {
        const row = await this.find(id);
        if (input.name !== undefined) this.setName(row, input.name);
        if ((input.certificate === undefined) !== (input.privateKey === undefined))
            throw new Error('InvalidRequestBody');
        if (input.certificate !== undefined && input.privateKey !== undefined)
            this.setCredentials(row, input.certificate, input.privateKey);
        row.updatedAt = Date.now();
        await this.db.save(row);
        this.record('update', actor, row);
        return this.item(row);
    }
    public async remove(id: number, actor: DtcpCredentialActor): Promise<void> {
        const row = await this.find(id);
        await this.db.delete(id);
        this.record('delete', actor, row);
    }
    public async activate(id: number, actor: DtcpCredentialActor): Promise<apid.DtcpCredentialItem> {
        const row = await this.find(id);
        row.isActive = true;
        row.updatedAt = Date.now();
        await this.db.save(row);
        this.record('activate', actor, row);
        return this.item(row);
    }
    public async reveal(id: number, password: string, actor: DtcpCredentialActor): Promise<apid.DtcpCredentialReveal> {
        if (!actor.authEnabled || actor.userId === null) throw new Error('Forbidden');
        try {
            const login = await this.auth.login(actor.name, password);
            if (login.user.id !== actor.userId) throw new Error('InvalidCredentials');
        } catch {
            this.record('reveal-failed', actor, null);
            throw new Error('InvalidCredentials');
        }
        const row = await this.find(id);
        if (!this.crypto.isEncrypted(row.certificateEnc) || !this.crypto.isEncrypted(row.privateKeyEnc))
            throw new Error('DtcpCredentialIsInvalid');
        const certificate = this.crypto.decrypt(row.certificateEnc);
        const privateKey = this.crypto.decrypt(row.privateKeyEnc);
        this.record('reveal', actor, row);
        return {
            id: row.id,
            name: row.name,
            certificateFingerprint: row.certificateFingerprint,
            deviceId: row.deviceId,
            certificate,
            privateKey,
        };
    }
    public async backup(actor: DtcpCredentialActor): Promise<apid.DtcpCredentialBackup> {
        const rows = await this.db.findAll();
        if (
            rows.some(
                row => !this.crypto.isEncrypted(row.certificateEnc) || !this.crypto.isEncrypted(row.privateKeyEnc),
            )
        )
            throw new Error('DtcpCredentialIsInvalid');
        this.record('backup', actor, null);
        return {
            format: 'epgstation-dtcp-credentials',
            version: 1,
            createdAt: Date.now(),
            profiles: rows.map(row => ({
                name: row.name,
                certificateEnc: row.certificateEnc,
                privateKeyEnc: row.privateKeyEnc,
                certificateFingerprint: row.certificateFingerprint,
                deviceId: row.deviceId,
                isActive: row.isActive,
            })),
        };
    }
    public async restore(
        input: apid.DtcpCredentialBackup,
        actor: DtcpCredentialActor,
    ): Promise<apid.DtcpCredentialRestoreResult> {
        if (input?.format !== 'epgstation-dtcp-credentials' || input.version !== 1 || !Array.isArray(input.profiles))
            throw new Error('InvalidRequestBody');
        const existing = await this.db.findAll();
        const seen = new Set(existing.map(row => row.certificateFingerprint));
        const activate =
            !existing.some(row => row.isActive) && input.profiles.filter(row => row.isActive === true).length === 1;
        const pending: DtcpCredentialProfile[] = [];
        let skipped = 0;
        for (const profile of input.profiles) {
            if (
                !profile ||
                typeof profile.certificateEnc !== 'string' ||
                typeof profile.privateKeyEnc !== 'string' ||
                !this.crypto.isEncrypted(profile.certificateEnc) ||
                !this.crypto.isEncrypted(profile.privateKeyEnc) ||
                typeof profile.isActive !== 'boolean'
            )
                throw new Error('InvalidRequestBody');
            let material;
            try {
                material = validateDtcpCredentials({
                    certificate: this.crypto.decrypt(profile.certificateEnc),
                    privateKey: this.crypto.decrypt(profile.privateKeyEnc),
                });
            } catch {
                throw new Error('DtcpCredentialBackupIsInvalid');
            }
            if (
                material.certificateFingerprint !== profile.certificateFingerprint ||
                material.deviceId !== profile.deviceId
            )
                throw new Error('DtcpCredentialBackupIsInvalid');
            if (seen.has(material.certificateFingerprint)) {
                skipped++;
                continue;
            }
            seen.add(material.certificateFingerprint);
            const row = new DtcpCredentialProfile();
            this.setName(row, profile.name);
            row.certificateEnc = profile.certificateEnc;
            row.privateKeyEnc = profile.privateKeyEnc;
            row.certificateFingerprint = material.certificateFingerprint;
            row.deviceId = material.deviceId;
            row.isActive = activate && profile.isActive;
            row.createdAt = row.updatedAt = Date.now();
            pending.push(row);
        }
        for (const row of pending) {
            row.id = await this.db.save(row);
            this.record('restore', actor, row);
        }
        return { restored: pending.length, skipped, activated: pending.some(row => row.isActive) };
    }
}
