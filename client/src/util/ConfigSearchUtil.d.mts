export declare function fieldsMatchingKeyword<T extends { path: string; label: string }>(
    section: { key: string; label: string; hint?: string },
    fields: T[],
    keyword: string | null | undefined,
): T[];
