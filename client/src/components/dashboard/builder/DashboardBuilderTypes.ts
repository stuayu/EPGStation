/**
 * ダッシュボードビルダーが使う共通型の入口。
 * 共通型の実体 (src/shared/dashboard) が移動しても、このファイルだけを直せばよいようにしている。
 */
export {
    DASHBOARD_DEVICES,
    DASHBOARD_MAX_WIDGETS,
    DASHBOARD_WIDGET_TYPES,
} from '../../../../../src/shared/dashboard/DashboardLayoutTypes';
export type {
    DashboardDevice,
    DashboardLayout,
    DashboardWidget,
    DashboardWidgetType,
    WidgetSettings,
} from '../../../../../src/shared/dashboard/DashboardLayoutTypes';
export type {
    DashboardWidgetDefinition,
    WidgetDeviceSizes,
    WidgetSize,
} from '../../../../../src/shared/dashboard/DashboardWidgetRegistry';
export {
    dashboardWidgetRegistry,
    getDashboardWidgetDefinition,
} from '../../../../../src/shared/dashboard/DashboardWidgetRegistry';
export { validateDashboardLayout } from '../../../../../src/shared/dashboard/DashboardLayoutValidation';
