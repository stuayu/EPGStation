import {
    DASHBOARD_DEVICES,
    DASHBOARD_LAYOUT_SCHEMA_VERSION,
    DASHBOARD_MAX_LAYOUT_BYTES,
    DASHBOARD_MAX_WIDGETS,
} from './DashboardLayoutTypes';
import type {
    DashboardDevice,
    DashboardLayout,
    DashboardWidget,
    UserDashboardLayout,
    UserDashboardSettings,
} from './DashboardLayoutTypes';
import { getDashboardWidgetDefinition } from './DashboardWidgetRegistry';

export interface LayoutValidationResult {
    layout: DashboardLayout | null;
    errors: string[];
    migrated: boolean;
}
export interface DashboardLayoutValidationOptions {
    /** Permit unknown widget records only when reading trusted persisted layouts. */ allowUnknownStoredWidgets?: boolean;
}
const isObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const byteLength = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

function safeValue(value: unknown, depth = 0): boolean {
    if (depth > 12) return false;
    if (value === null || typeof value === 'boolean' || typeof value === 'number')
        return typeof value !== 'number' || Number.isFinite(value);
    if (typeof value === 'string') {
        const hasControlCharacter = Array.from(value).some(character => {
            const code = character.charCodeAt(0);
            return code <= 0x08 || (code >= 0x0b && code <= 0x1f);
        });
        return (
            value.length <= 4096 &&
            !hasControlCharacter &&
            !/(?:javascript|vbscript):/i.test(value) &&
            !/data:text\/html/i.test(value)
        );
    }
    if (Array.isArray(value)) return value.length <= 1000 && value.every(item => safeValue(item, depth + 1));
    if (!isObject(value)) return false;
    return Object.entries(value).every(
        ([key, item]) =>
            key !== '__proto__' &&
            key !== 'prototype' &&
            key !== 'constructor' &&
            key.length <= 128 &&
            safeValue(item, depth + 1),
    );
}

/** Validate untrusted layout JSON and migrate supported schema versions. */
export function validateDashboardLayout(
    input: unknown,
    options: DashboardLayoutValidationOptions = {},
): LayoutValidationResult {
    const errors: string[] = [];
    if (!isObject(input)) return { layout: null, errors: ['layout must be an object'], migrated: false };
    try {
        if (byteLength(input) > DASHBOARD_MAX_LAYOUT_BYTES)
            return { layout: null, errors: ['layout exceeds size limit'], migrated: false };
    } catch {
        return { layout: null, errors: ['layout is not serializable'], migrated: false };
    }
    if (
        !Number.isInteger(input.schemaVersion) ||
        (input.schemaVersion as number) < 1 ||
        (input.schemaVersion as number) > DASHBOARD_LAYOUT_SCHEMA_VERSION
    ) {
        return { layout: null, errors: ['unsupported schemaVersion'], migrated: false };
    }
    if (!Number.isInteger(input.revision) || (input.revision as number) < 0)
        errors.push('revision must be a non-negative integer');
    if (!Array.isArray(input.widgets) || input.widgets.length > DASHBOARD_MAX_WIDGETS) {
        return { layout: null, errors: [...errors, 'widgets must be an array of at most 50 items'], migrated: false };
    }
    const ids = new Set<string>();
    const widgets: DashboardWidget[] = [];
    input.widgets.forEach((item, index) => {
        if (!isObject(item)) {
            errors.push(`widgets[${index}] must be an object`);
            return;
        }
        const { id, type, x, y, w, h, settings, hidden } = item;
        if (typeof id !== 'string' || id.length < 1 || id.length > 128 || ids.has(id)) {
            errors.push(`widgets[${index}].id is invalid or duplicated`);
            return;
        }
        ids.add(id);
        if (typeof type !== 'string' || type.length < 1 || type.length > 100) {
            errors.push(`widgets[${index}].type is invalid`);
            return;
        }
        const hasValidGeometry =
            [x, y, w, h].every(isFiniteNumber) &&
            (x as number) >= 0 &&
            (y as number) >= 0 &&
            (w as number) >= 1 &&
            (h as number) >= 1 &&
            (w as number) <= 12 &&
            (h as number) <= 12 &&
            (x as number) + (w as number) <= 12 &&
            (y as number) + (h as number) <= 100;
        if (!hasValidGeometry) {
            errors.push(`widgets[${index}] geometry is invalid`);
            return;
        }
        if (!isObject(settings) || !safeValue(settings)) {
            errors.push(`widgets[${index}].settings is unsafe`);
            return;
        }
        if (hidden !== undefined && typeof hidden !== 'boolean') {
            errors.push(`widgets[${index}].hidden must be a boolean`);
            return;
        }
        const def = getDashboardWidgetDefinition(type);
        const sourceSettingsVersion = item.settingsSchemaVersion === undefined ? 1 : item.settingsSchemaVersion;
        if (!Number.isInteger(sourceSettingsVersion) || (sourceSettingsVersion as number) < 1) {
            errors.push(`widgets[${index}].settingsSchemaVersion is invalid`);
            return;
        }
        if (def === undefined) {
            if (options.allowUnknownStoredWidgets !== true) {
                errors.push(`widgets[${index}].type is unsupported`);
                return;
            }
            // Trusted persisted data may retain opaque entries until a newer app registers the type.
            widgets.push({
                id,
                type,
                x: x as number,
                y: y as number,
                w: w as number,
                h: h as number,
                ...(hidden === undefined ? {} : { hidden }),
                settings,
                settingsSchemaVersion: sourceSettingsVersion as number,
            });
            return;
        }
        if (def.multiple === false && widgets.some(widget => widget.type === type)) {
            errors.push(`widgets[${index}].type may only appear once`);
            return;
        }
        if ((sourceSettingsVersion as number) > def.settingsSchemaVersion) {
            errors.push(`widgets[${index}].settingsSchemaVersion is unsupported`);
            return;
        }
        const migratedSettings = def.migrateSettings(sourceSettingsVersion as number, settings);
        if (migratedSettings === null || !safeValue(migratedSettings)) {
            errors.push(`widgets[${index}].settings cannot be migrated`);
            return;
        }
        widgets.push({
            id,
            type,
            x: x as number,
            y: y as number,
            w: w as number,
            h: h as number,
            ...(hidden === undefined ? {} : { hidden }),
            settings: migratedSettings,
            settingsSchemaVersion: def.settingsSchemaVersion,
        });
    });
    if (errors.length > 0) return { layout: null, errors, migrated: false };
    return {
        layout: { schemaVersion: DASHBOARD_LAYOUT_SCHEMA_VERSION, revision: input.revision as number, widgets },
        errors,
        migrated: input.schemaVersion !== DASHBOARD_LAYOUT_SCHEMA_VERSION,
    };
}

export function createEmptyDashboardLayout(revision = 0): DashboardLayout {
    return { schemaVersion: DASHBOARD_LAYOUT_SCHEMA_VERSION, revision, widgets: [] };
}
export function migrateDashboardLayout(
    input: unknown,
    options: DashboardLayoutValidationOptions = {},
): DashboardLayout | null {
    return validateDashboardLayout(input, options).layout;
}

/** Keep broken/missing device entries isolated and fall back to inherit mode. */
export function validateUserDashboardSettings(input: unknown, now = Date.now()): UserDashboardSettings {
    const source = isObject(input) && isObject(input.layouts) ? input.layouts : {};
    const layouts = {} as UserDashboardSettings['layouts'];
    for (const device of DASHBOARD_DEVICES) {
        const raw = source[device];
        if (!isObject(raw) || (raw.mode !== 'inherit' && raw.mode !== 'custom')) {
            layouts[device] = { mode: 'inherit', layout: null, baseDefaultRevision: null, updatedAt: now };
            continue;
        }
        const layoutResult = raw.mode === 'custom' ? validateDashboardLayout(raw.layout) : null;
        const valid = raw.mode === 'inherit' || (layoutResult !== null && layoutResult.layout !== null);
        layouts[device] = {
            mode: valid ? (raw.mode as UserDashboardLayout['mode']) : 'inherit',
            layout: valid && layoutResult !== null ? layoutResult.layout : null,
            baseDefaultRevision:
                isFiniteNumber(raw.baseDefaultRevision) && (raw.baseDefaultRevision as number) >= 0
                    ? (raw.baseDefaultRevision as number)
                    : null,
            updatedAt:
                isFiniteNumber(raw.updatedAt) && (raw.updatedAt as number) >= 0 ? (raw.updatedAt as number) : now,
        };
    }
    return { layouts };
}

export function isDashboardDevice(value: string): value is DashboardDevice {
    return (DASHBOARD_DEVICES as readonly string[]).includes(value);
}
