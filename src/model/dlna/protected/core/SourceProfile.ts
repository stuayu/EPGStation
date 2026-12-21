/**
 * Pure application authorization boundary. Profile references are labels, never authentication material.
 * Neither a user's selection nor a value supplied by this module establishes a real DTCP authorization.
 */
export type ProfileMode = 'shared' | 'individual';
export type ProfilePurpose = 'device-authentication' | 'protected-output';
export interface ProfileSelection {
    mode: ProfileMode;
    profileRef: string;
}
export interface SourceProfileSelections {
    deviceAuthentication: ProfileSelection;
    protectedOutput: ProfileSelection;
}
export interface SourceBinding {
    productRef: string;
    instanceRef: string;
}
export interface ProfileBinding extends SourceBinding, ProfileSelection {
    purpose: ProfilePurpose;
}
export interface SourceProfileBindings {
    deviceAuthentication: Readonly<ProfileBinding>;
    protectedOutput: Readonly<ProfileBinding>;
}
export interface SourceProfileApproval extends ProfileBinding {
    capability: 'authorized-source';
    usage: 'approved-shared-use' | 'individual-only';
    expiresAtMs: number;
}
/** Trust and licensing checks must be implemented by an explicitly wired, trusted source. */
export interface SourceProfileAuthority {
    authorizeSourceProfile(binding: Readonly<ProfileBinding>): Promise<SourceProfileApproval | null>;
}
export type ProfileDecision =
    | { status: 'authorized'; bindings: Readonly<SourceProfileBindings>; expiresAtMs: number }
    | { status: 'profile-not-configured' | 'profile-unavailable' | 'profile-denied' | 'profile-expired' };

export const isOpaqueReference = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= 128 &&
    /^[A-Za-z0-9]/.test(value) &&
    !/[^A-Za-z0-9_-]/.test(value);

export const readProfileReference = (selection: unknown): Readonly<ProfileSelection> | undefined => {
    if (typeof selection !== 'object' || selection === null) return undefined;
    const { mode, profileRef } = selection as Partial<ProfileSelection>;
    if ((mode !== 'shared' && mode !== 'individual') || !isOpaqueReference(profileRef)) return undefined;
    return Object.freeze({ mode, profileRef });
};

/** Use only explicit reference fields. Never copy arbitrary inputs or credentials from settings. */
export const sourceProfileBindings = (
    profiles: SourceProfileSelections | undefined,
    owner: SourceBinding | undefined,
): Readonly<SourceProfileBindings> | undefined => {
    if (!profiles || !owner || !isOpaqueReference(owner.productRef) || !isOpaqueReference(owner.instanceRef))
        return undefined;
    const authentication = readProfileReference(profiles.deviceAuthentication);
    const output = readProfileReference(profiles.protectedOutput);
    if (!authentication || !output) return undefined;
    if (authentication.profileRef === output.profileRef && authentication.mode !== output.mode) return undefined;

    const bind = (selected: Readonly<ProfileSelection>, purpose: ProfilePurpose): Readonly<ProfileBinding> =>
        Object.freeze({
            purpose,
            mode: selected.mode,
            profileRef: selected.profileRef,
            productRef: owner.productRef,
            instanceRef: owner.instanceRef,
        });
    return Object.freeze({
        deviceAuthentication: bind(authentication, 'device-authentication'),
        protectedOutput: bind(output, 'protected-output'),
    });
};

export const isApprovalCurrent = (expiresAtMs: number, nowMs: number): boolean =>
    Number.isSafeInteger(expiresAtMs) && Number.isSafeInteger(nowMs) && nowMs >= 0 && expiresAtMs > nowMs;

export const authorizeProfiles = async (
    bindings: Readonly<SourceProfileBindings> | undefined,
    authority: SourceProfileAuthority | undefined,
    now: () => number,
): Promise<ProfileDecision> => {
    if (!bindings || !authority) return { status: 'profile-not-configured' };
    try {
        let expiresAtMs = Number.MAX_SAFE_INTEGER;

        // Even a deliberately shared profile must be explicitly granted for each distinct Source purpose.
        for (const binding of [bindings.deviceAuthentication, bindings.protectedOutput]) {
            const approval = await authority.authorizeSourceProfile(binding);
            if (
                !approval ||
                approval.capability !== 'authorized-source' ||
                approval.purpose !== binding.purpose ||
                approval.mode !== binding.mode ||
                approval.profileRef !== binding.profileRef ||
                approval.productRef !== binding.productRef ||
                approval.instanceRef !== binding.instanceRef ||
                approval.usage !== (binding.mode === 'shared' ? 'approved-shared-use' : 'individual-only')
            ) {
                return { status: 'profile-denied' };
            }
            if (!isApprovalCurrent(approval.expiresAtMs, now())) return { status: 'profile-expired' };
            expiresAtMs = Math.min(expiresAtMs, approval.expiresAtMs);
        }
        if (!isApprovalCurrent(expiresAtMs, now())) return { status: 'profile-expired' };
        return { status: 'authorized', bindings, expiresAtMs };
    } catch {
        return { status: 'profile-unavailable' };
    }
};
