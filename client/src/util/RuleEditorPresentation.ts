export const isRuleEditorQuery = (query: Record<string, unknown>): boolean =>
    query.newRule === '1' || (typeof query.rule === 'string' && /^[1-9]\d*$/.test(query.rule));

export const ruleConditionSummary = (display: { channels: string; genres: string; ignoreKeyword: string }) => [
    { label: '放送局', value: display.channels },
    { label: 'ジャンル', value: display.genres },
    { label: '除外', value: display.ignoreKeyword },
].filter(field => typeof field.value === 'string' && field.value.trim() !== '' && field.value.trim() !== '—');

export const ruleDraftKey = (fields: readonly unknown[]): string => JSON.stringify(fields);

export const hasUnsavedRuleChanges = (initial: string | null, current: string): boolean =>
    initial !== null && initial !== current;

/** Router history stores an app-relative location. Never send a direct editor link outside the app. */
export const hasRuleEditorBack = (back: unknown): boolean =>
    typeof back === 'string' && /^\/(?![\/\\])/.test(back) && !/[\r\n\\]/.test(back);
