import { createHash } from 'crypto';
import * as apid from '../../../api';
import IConfigFile, { AiAssistFeatureConfig } from '../IConfigFile';
import ISecretCrypto from '../security/ISecretCrypto';

export const AI_ASSIST_USAGE_SETTING_KEY = '__aiAssistUsage';
export const AI_ASSIST_FEATURES: readonly apid.AiAssistFeature[] = [
    'naturalSearch',
    'programSummary',
    'recordedQuestion',
];

export interface ResolvedAiAssistFeature extends AiAssistFeatureConfig {
    enabled: boolean;
    url: string;
    model: string;
    apiKey: string;
    apiKeyUnavailable: boolean;
    timeoutMs: number;
}

export interface ResolvedAiAssistConfig {
    naturalSearch: ResolvedAiAssistFeature;
    programSummary: ResolvedAiAssistFeature;
    recordedQuestion: ResolvedAiAssistFeature;
    maxCallsPerDay: number;
    maxInputChars: number;
    maxCaptionChars: number;
    allowNonAdmin: boolean;
}

const ENV_SUFFIX: Record<apid.AiAssistFeature, string> = {
    naturalSearch: 'NATURAL_SEARCH',
    programSummary: 'PROGRAM_SUMMARY',
    recordedQuestion: 'RECORDED_QUESTION',
};

const parseBoolean = (value: string | undefined): boolean | undefined => {
    if (value === undefined) return undefined;
    if (value.toLowerCase() === 'true' || value === '1') return true;
    if (value.toLowerCase() === 'false' || value === '0') return false;
    return undefined;
};

const parseBoundedInteger = (value: unknown, fallback: number, minimum: number, maximum: number): number => {
    const number = typeof value === 'string' ? Number(value) : value;
    return Number.isSafeInteger(number) ? Math.max(minimum, Math.min(maximum, number as number)) : fallback;
};

const featureEnvironment = (
    feature: apid.AiAssistFeature,
    config: AiAssistFeatureConfig | undefined,
    env: NodeJS.ProcessEnv,
    crypto: Pick<ISecretCrypto, 'isEncrypted' | 'decrypt'>,
): ResolvedAiAssistFeature => {
    const prefix = `EPGSTATION_AIASSIST_${ENV_SUFFIX[feature]}`;
    const enabled = parseBoolean(env[`${prefix}_ENABLED`]) ?? config?.enabled ?? false;
    const url = env[`${prefix}_URL`] ?? config?.url ?? '';
    const model = env[`${prefix}_MODEL`] ?? config?.model ?? '';
    const environmentApiKey = env[`${prefix}_API_KEY`];
    const rawApiKey = environmentApiKey ?? config?.apiKey ?? '';
    let apiKey = rawApiKey;
    let apiKeyUnavailable = false;
    if (environmentApiKey === undefined && crypto.isEncrypted(rawApiKey)) {
        try {
            apiKey = crypto.decrypt(rawApiKey);
        } catch {
            apiKey = '';
            apiKeyUnavailable = true;
        }
    }
    const timeoutMs = parseBoundedInteger(env[`${prefix}_TIMEOUT_MS`] ?? config?.timeoutMs, 30000, 1000, 120000);

    return { enabled: enabled === true, url, model, apiKey, apiKeyUnavailable, timeoutMs };
};

export const resolveAiAssistConfig = (
    config: IConfigFile,
    env: NodeJS.ProcessEnv,
    crypto: Pick<ISecretCrypto, 'isEncrypted' | 'decrypt'>,
): ResolvedAiAssistConfig => {
    const value = config.aiAssist;
    return {
        naturalSearch: featureEnvironment('naturalSearch', value?.naturalSearch, env, crypto),
        programSummary: featureEnvironment('programSummary', value?.programSummary, env, crypto),
        recordedQuestion: featureEnvironment('recordedQuestion', value?.recordedQuestion, env, crypto),
        maxCallsPerDay: parseBoundedInteger(
            env.EPGSTATION_AIASSIST_MAX_CALLS_PER_DAY ?? value?.maxCallsPerDay,
            20,
            0,
            10000,
        ),
        maxInputChars: parseBoundedInteger(
            env.EPGSTATION_AIASSIST_MAX_INPUT_CHARS ?? value?.maxInputChars,
            12000,
            1000,
            50000,
        ),
        maxCaptionChars: parseBoundedInteger(
            env.EPGSTATION_AIASSIST_MAX_CAPTION_CHARS ?? value?.maxCaptionChars,
            10000,
            100,
            50000,
        ),
        allowNonAdmin: parseBoolean(env.EPGSTATION_AIASSIST_ALLOW_NON_ADMIN) ?? value?.allowNonAdmin ?? false,
    };
};

export const safeDestination = (baseUrl: string): string => {
    let url: URL;
    try {
        url = new URL(baseUrl);
    } catch {
        throw new Error('AiAssistConfigurationInvalid');
    }
    if (
        (url.protocol !== 'http:' && url.protocol !== 'https:') ||
        url.username !== '' ||
        url.password !== '' ||
        url.search !== '' ||
        url.hash !== ''
    ) {
        throw new Error('AiAssistConfigurationInvalid');
    }
    return `${url.origin}${url.pathname.replace(/\/+$/u, '')}/chat/completions`;
};

export const countMessageChars = (messages: apid.AiAssistPreview['messages']): number =>
    messages.reduce((sum, message) => sum + Array.from(message.content).length, 0);

export const hashPreview = (
    feature: apid.AiAssistFeature,
    destination: string,
    model: string,
    messages: apid.AiAssistPreview['messages'],
): string =>
    createHash('sha256').update(JSON.stringify({ feature, destination, model, messages }), 'utf8').digest('hex');

const booleanFields = [
    'isFuzzy',
    'isGenreExclusion',
    'isChannelExclusion',
    'isTimeExclusion',
    'keyCS',
    'name',
    'description',
    'extended',
    'ignoreKeyCS',
    'ignoreName',
    'ignoreDescription',
    'ignoreExtended',
    'GR',
    'BS',
    'CS',
    'SKY',
    'BS4K',
    'CS4K',
    'isFree',
    ...Array.from({ length: 40 }, (_, index) => `NW${index + 1}`),
] as const;

const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);

/** Keep only supported search fields and validate all model-generated values before handing them to RuleSearchOption. */
export const validateAiSearchOption = (
    input: unknown,
    channelIdsByName: ReadonlyMap<string, number[]>,
    allowedChannelIds: ReadonlySet<number>,
    now: number = Date.now(),
): apid.RuleSearchOption => {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('AiAssistInvalidResponse');
    const source = input as Record<string, unknown>;
    const result: apid.RuleSearchOption = {};
    for (const field of booleanFields) {
        if (typeof source[field] === 'boolean') (result as Record<string, unknown>)[field] = source[field];
    }
    for (const field of ['keyword', 'ignoreKeyword'] as const) {
        if (typeof source[field] === 'string') {
            const value = source[field].trim();
            if (value.length > 0 && Array.from(value).length <= 200) result[field] = value;
        }
    }
    if (source.ignoreKeywordMatch === 'all' || source.ignoreKeywordMatch === 'any') {
        result.ignoreKeywordMatch = source.ignoreKeywordMatch;
    }
    if (Array.isArray(source.channelNames)) {
        const ids = source.channelNames.flatMap(name =>
            typeof name === 'string' ? (channelIdsByName.get(name) ?? []) : [],
        );
        result.channelIds = Array.from(new Set(ids.filter(id => allowedChannelIds.has(id)))).slice(0, 100);
    } else if (Array.isArray(source.channelIds)) {
        result.channelIds = Array.from(
            new Set(source.channelIds.filter((id): id is number => isSafeInteger(id) && allowedChannelIds.has(id))),
        ).slice(0, 100);
    }
    if (Array.isArray(source.genres)) {
        result.genres = source.genres
            .filter(
                (genre): genre is Record<string, unknown> =>
                    typeof genre === 'object' && genre !== null && !Array.isArray(genre),
            )
            .flatMap(genre => {
                if (!isSafeInteger(genre.genre) || genre.genre < 0 || genre.genre > 15) return [];
                if (genre.subGenre === undefined) return [{ genre: genre.genre }];
                return isSafeInteger(genre.subGenre) && genre.subGenre >= 0 && genre.subGenre <= 15
                    ? [{ genre: genre.genre, subGenre: genre.subGenre }]
                    : [];
            })
            .slice(0, 32);
    }
    if (Array.isArray(source.searchPeriods)) {
        const lowerBound = now - 365 * 24 * 60 * 60 * 1000;
        const upperBound = now + 730 * 24 * 60 * 60 * 1000;
        result.searchPeriods = source.searchPeriods
            .filter(
                (period): period is Record<string, unknown> =>
                    typeof period === 'object' && period !== null && !Array.isArray(period),
            )
            .flatMap(period => {
                const { startAt, endAt } = period;
                return isSafeInteger(startAt) &&
                    isSafeInteger(endAt) &&
                    startAt < endAt &&
                    startAt >= lowerBound &&
                    endAt <= upperBound
                    ? [{ startAt, endAt }]
                    : [];
            })
            .slice(0, 4);
    }
    for (const field of ['durationMin', 'durationMax'] as const) {
        if (isSafeInteger(source[field]) && source[field] >= 0 && source[field] <= 24 * 60)
            result[field] = source[field];
    }
    if (
        typeof result.durationMin === 'number' &&
        typeof result.durationMax === 'number' &&
        result.durationMin > result.durationMax
    ) {
        delete result.durationMin;
        delete result.durationMax;
    }
    // keyRegExp / ignoreKeyRegExp and every unrelated key are deliberately omitted.
    return result;
};

export const parseAiSearchOption = (
    content: string,
    channelIdsByName: ReadonlyMap<string, number[]>,
    allowedChannelIds: ReadonlySet<number>,
    now?: number,
): apid.RuleSearchOption => {
    try {
        return validateAiSearchOption(JSON.parse(content), channelIdsByName, allowedChannelIds, now);
    } catch (error) {
        if (error instanceof Error && error.message === 'AiAssistInvalidResponse') throw error;
        throw new Error('AiAssistInvalidResponse');
    }
};

export const sanitizeAiText = (value: string, maximum = 4000): string =>
    Array.from(value.trim())
        .filter(character => {
            const codePoint = character.codePointAt(0) ?? 0;
            const isWhitespaceControl = codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d;
            const isControl = codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f);
            return isWhitespaceControl || !isControl;
        })
        .slice(0, maximum)
        .join('');

export const tokyoDateKey = (now: number): string => new Date(now + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

export const isAiAssistNonAdminAllowed = (config: IConfigFile, env: NodeJS.ProcessEnv): boolean =>
    parseBoolean(env.EPGSTATION_AIASSIST_ALLOW_NON_ADMIN) ?? config.aiAssist?.allowNonAdmin ?? false;

export const isAiAssistFeatureEnabled = (
    feature: apid.AiAssistFeature,
    config: IConfigFile,
    env: NodeJS.ProcessEnv,
): boolean => {
    const override = parseBoolean(env[`EPGSTATION_AIASSIST_${ENV_SUFFIX[feature]}_ENABLED`]);
    return override ?? config.aiAssist?.[feature]?.enabled ?? false;
};

/** A first-use disclosure may reveal the service origin, but never URL path credentials or query values. */
export const resolveAiAssistPublicDestination = (
    feature: apid.AiAssistFeature,
    config: IConfigFile,
    env: NodeJS.ProcessEnv,
): string | null => {
    const baseUrl = env[`EPGSTATION_AIASSIST_${ENV_SUFFIX[feature]}_URL`] ?? config.aiAssist?.[feature]?.url;
    if (typeof baseUrl !== 'string' || baseUrl === '') return null;
    try {
        return new URL(safeDestination(baseUrl)).origin;
    } catch {
        return null;
    }
};
