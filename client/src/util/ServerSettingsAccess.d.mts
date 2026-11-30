export declare function isServerSettingsOpenable(
    config: { featureFlags?: { systemSettings?: boolean } } | null | undefined,
    auth: { enabled: boolean; user?: { role?: string } | null } | null | undefined,
): boolean;
