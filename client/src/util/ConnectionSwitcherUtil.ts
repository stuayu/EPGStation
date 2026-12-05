/** 登録済みの接続先 1 件 (認証情報は含まない) */
export interface ConnectionProfileSummary {
    id: string;
    name: string;
    url: string;
    selected: boolean;
}

/**
 * タイトルバーに接続先の切り替えを出すか。接続先が 2 件以上あるときだけ (1 件なら選ぶものが無いので出さない)。
 * @param profiles 登録済みの接続先
 * @return boolean
 */
export const shouldShowConnectionSwitcher = (profiles: ConnectionProfileSummary[]): boolean => {
    return profiles.length >= 2;
};

/**
 * ネイティブから受けた接続先の一覧を、画面で使える形に整える。不正な項目 (id・name が文字列でない) は除く。
 * 名前が空なら URL を表示名にする。
 * @param value ネイティブの応答
 * @return ConnectionProfileSummary[]
 */
export const normalizeConnectionProfiles = (value: unknown): ConnectionProfileSummary[] => {
    if (Array.isArray(value) === false) return [];
    const result: ConnectionProfileSummary[] = [];
    for (const item of value as unknown[]) {
        if (typeof item !== 'object' || item === null) continue;
        const record = item as Record<string, unknown>;
        if (typeof record.id !== 'string' || record.id === '') continue;
        const url = typeof record.url === 'string' ? record.url : '';
        const name = typeof record.name === 'string' && record.name.trim() !== '' ? record.name.trim() : url;
        result.push({ id: record.id, name, url, selected: record.selected === true });
    }

    return result;
};
