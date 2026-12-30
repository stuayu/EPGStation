import * as apid from '../../../../api';
import { ProfilePurpose, ProfileSelection, readProfileReference } from './core/SourceProfile';
import { protectedSourceGuiView } from './ProtectedSourceGuiSelection';

export const SOURCE_PROFILE_SETTING_KEY = 'dtcpProtectedSourceSelection';
const MAX_OPTIONS = 64;
type Selection = apid.DtcpSourceProfileSelection;
type Settings = apid.DtcpSourceSettings;

export interface SourceSettingsStore {
    read(): Promise<unknown>;
    write(selection: Selection): Promise<void>;
}

/** Only non-secret references from a trusted Source-specific registry. Not a credential store or an authority grant. */
export interface SourceSettingsRegistry {
    list(purpose: ProfilePurpose): Promise<readonly unknown[]>;
}

const asObject = (value: unknown): Record<string, unknown> | null =>
    typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const matches = (options: readonly ProfileSelection[], ref: ProfileSelection): boolean =>
    options.some(option => option.mode === ref.mode && option.profileRef === ref.profileRef);

export class InvalidSourceProfileSelection extends Error {
    constructor() {
        super('InvalidSourceProfileSelection');
    }
}

export default class ProtectedSourceSettings {
    constructor(
        private readonly store: SourceSettingsStore,
        private readonly registry?: SourceSettingsRegistry,
    ) {}

    private async options(purpose: ProfilePurpose): Promise<ProfileSelection[]> {
        if (!this.registry) return [];
        // Bound and project data returned by the trusted registry. Never return extensions or credential fields.
        const raw = await this.registry.list(purpose);
        const result: ProfileSelection[] = [];
        for (const item of raw.slice(0, MAX_OPTIONS)) {
            const option = readProfileReference(item);
            if (option && !matches(result, option)) result.push(option);
        }
        return result;
    }

    private async available(): Promise<Settings['options']> {
        const [deviceAuthentication, protectedOutput] = await Promise.all([
            this.options('device-authentication'),
            this.options('protected-output'),
        ]);
        return { deviceAuthentication, protectedOutput };
    }

    private view(value: unknown, options: Settings['options']): Settings {
        const saved = protectedSourceGuiView(value);
        const deviceAuthentication =
            saved.deviceAuthentication && matches(options.deviceAuthentication, saved.deviceAuthentication)
                ? saved.deviceAuthentication
                : null;
        const protectedOutput =
            saved.protectedOutput && matches(options.protectedOutput, saved.protectedOutput)
                ? saved.protectedOutput
                : null;
        return {
            enabled: false, // Staging only. Settings may never opt in to Source operation.
            sourceStatus: 'unavailable',
            selection: { deviceAuthentication, protectedOutput },
            options,
            hasUnavailableSelection: Boolean(
                (saved.deviceAuthentication && !deviceAuthentication) || (saved.protectedOutput && !protectedOutput),
            ),
        };
    }

    public async get(): Promise<Settings> {
        const [value, options] = await Promise.all([this.store.read(), this.available()]);
        return this.view(value, options);
    }

    public async update(input: unknown): Promise<Settings> {
        const value = asObject(input);
        if (!value || !exactKeys(value, ['deviceAuthentication', 'protectedOutput']))
            throw new InvalidSourceProfileSelection();
        const parse = (raw: unknown): ProfileSelection | null => {
            if (raw === null) return null;
            const ref = asObject(raw);
            if (!ref || !exactKeys(ref, ['mode', 'profileRef'])) throw new InvalidSourceProfileSelection();
            const selected = readProfileReference(ref);
            if (!selected) throw new InvalidSourceProfileSelection();
            return selected;
        };
        const deviceAuthentication = parse(value.deviceAuthentication);
        const protectedOutput = parse(value.protectedOutput);
        if (
            deviceAuthentication &&
            protectedOutput &&
            deviceAuthentication.profileRef === protectedOutput.profileRef &&
            deviceAuthentication.mode !== protectedOutput.mode
        )
            throw new InvalidSourceProfileSelection();
        const options = await this.available();
        if (
            (deviceAuthentication && !matches(options.deviceAuthentication, deviceAuthentication)) ||
            (protectedOutput && !matches(options.protectedOutput, protectedOutput))
        )
            throw new InvalidSourceProfileSelection();
        const selection = { deviceAuthentication, protectedOutput };
        await this.store.write(selection);
        return this.view(selection, options);
    }
}
