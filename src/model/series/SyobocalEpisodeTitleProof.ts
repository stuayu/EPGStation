// Versioned identity of the Syobocal dictionary title actually copied to the row.
export function syobocalTitleProof(
    tid: number | null | undefined,
    season: number,
    episode: number | null,
): string | null {
    if (
        typeof tid !== 'number' ||
        !Number.isSafeInteger(tid) ||
        tid < 1 ||
        !Number.isSafeInteger(season) ||
        season < 1 ||
        typeof episode !== 'number' ||
        !Number.isSafeInteger(episode) ||
        episode < 1
    )
        return null;
    return `v1:${tid}:${season}:${episode}`;
}

export function syobocalTitleProofIdentity(key: string): { tid: number; season: number; episode: number } | null {
    const match = /^v1:(\d{1,16}):(\d{1,16}):(\d{1,16})$/.exec(key);
    if (match === null) return null;
    const [, a, b, c] = match;
    const [tid, season, episode] = [Number(a), Number(b), Number(c)];
    return syobocalTitleProof(tid, season, episode) === key ? { tid, season, episode } : null;
}

export function canRefreshSyobocalEpisodeTitle(
    current: {
        title: string | null;
        titleSyobocalKey?: string | null;
        seasonNumber: number;
        episodeNumber: number | null;
    },
    tid: number,
    episodeNumber: number,
    previous: string,
    next: string,
): boolean {
    const proof = syobocalTitleProof(tid, current.seasonNumber, episodeNumber);
    const oldTitle = previous.trim();
    const newTitle = next.trim();
    return (
        proof !== null &&
        current.episodeNumber === episodeNumber &&
        current.titleSyobocalKey === proof &&
        oldTitle !== '' &&
        newTitle !== '' &&
        oldTitle !== newTitle &&
        current.title === oldTitle
    );
}

// Only explicit single ordinary episodes can acquire provenance. The normal title parser intentionally
// picks the first match, so do not use it alone for two episodes or a range in one listing.
export function hasOneExplicitEpisode(title: string): boolean {
    const normalized = title.normalize('NFKC');
    if (
        /(?:特別編|番外編|特番|総集編|一挙|スペシャル)/u.test(normalized) ||
        /\d+\s*(?:話\s*)?(?:[-~〜–—・,+/&、]|と|および)\s*(?:第|#|♯)?\s*\d+/u.test(normalized)
    )
        return false;
    return normalized.match(/[#♯]\s*\d+|\b(?:episode|ep)[ .:_-]*\d+|(?:第\s*)?\d+\s*話/giu)?.length === 1;
}
