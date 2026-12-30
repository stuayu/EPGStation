import { readProfileReference, ProfileSelection, SourceProfileSelections } from './core/SourceProfile';

export interface ProtectedSourceGuiView {
    enabled: boolean;
    deviceAuthentication: Readonly<ProfileSelection> | null;
    protectedOutput: Readonly<ProfileSelection> | null;
}

/**
 * Allow-list projection for a future GUI/API. Existing receiver settings are not imported.
 * Use both for a safe settings read model and for parsing the requested selection; this is not authority validation.
 */
export const protectedSourceGuiView = (input: unknown): ProtectedSourceGuiView => {
    if (typeof input !== 'object' || input === null) {
        return { enabled: false, deviceAuthentication: null, protectedOutput: null };
    }
    const settings = input as Record<string, unknown>;
    return {
        enabled: settings.enabled === true,
        deviceAuthentication: readProfileReference(settings.deviceAuthentication) ?? null,
        protectedOutput: readProfileReference(settings.protectedOutput) ?? null,
    };
};

/** This wiring adapter never returns raw GUI input. The trusted provider still authorizes each requested purpose. */
export const protectedSourceGuiSelection = (
    input: unknown,
): { enabled: boolean; profiles?: SourceProfileSelections } => {
    const view = protectedSourceGuiView(input);
    if (!view.enabled || !view.deviceAuthentication || !view.protectedOutput) return { enabled: false };
    if (
        view.deviceAuthentication.profileRef === view.protectedOutput.profileRef &&
        view.deviceAuthentication.mode !== view.protectedOutput.mode
    )
        return { enabled: false };

    return {
        enabled: true,
        profiles: { deviceAuthentication: view.deviceAuthentication, protectedOutput: view.protectedOutput },
    };
};
