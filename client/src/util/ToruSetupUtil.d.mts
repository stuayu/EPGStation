export interface ToruSetupStatusLike {
    enabled: boolean;
    setupState?: string;
}

export interface ToruSetupGuide {
    message: string;
    linkText: string | null;
    linkTo: { path: string; query: { tab: string; keyword: string } } | null;
}

export declare const TORU_SETTINGS_LINK_TO: {
    readonly path: '/settings/system';
    readonly query: { readonly tab: 'config'; readonly keyword: 'トル数' };
};

export declare function resolveToruSetupGuide(
    status: ToruSetupStatusLike | null | undefined,
    canOpenSettings: boolean,
): ToruSetupGuide | null;

export declare function resolveToruErrorLink(
    canOpenSettings: boolean,
): { linkText: string; linkTo: typeof TORU_SETTINGS_LINK_TO } | null;
