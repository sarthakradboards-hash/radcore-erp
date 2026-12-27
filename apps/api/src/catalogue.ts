// Every library's settings and number series (RAD-132, ADR-001 §8c), composed here since lib-platform imports no
// module; tools/settings-admin.test.ts fails on one missing here.
import { series as accountsSeries, settings as accountsSettings } from '@radcore/lib-accounts';
import { settings as crmSettings } from '@radcore/lib-crm';
import { settings as hrSettings } from '@radcore/lib-hr';
import { series as payrollSeries, settings as payrollSettings } from '@radcore/lib-payroll';
import { settings as gstSettings } from '@radcore/lib-gst';
import { createSettingsScreens, series as platformSeries, settings as platformSettings } from '@radcore/lib-platform';
import { series as purchasingSeries, settings as purchasingSettings } from '@radcore/lib-purchasing';
import { series as salesSeries, settings as salesSettings } from '@radcore/lib-sales';
import { series as serviceSeries, settings as serviceSettings } from '@radcore/lib-service';
import { series as stockSeries, settings as stockSettings } from '@radcore/lib-stock';

export const API_SETTINGS = [...platformSettings, ...accountsSettings, ...crmSettings, ...gstSettings, ...salesSettings, ...stockSettings, ...purchasingSettings, ...serviceSettings, ...hrSettings, ...payrollSettings];
export const API_SERIES = [...platformSeries, ...accountsSeries, ...salesSeries, ...stockSeries, ...purchasingSeries, ...serviceSeries, ...payrollSeries];
export const settingsRoutes = createSettingsScreens(API_SETTINGS, API_SERIES).routes;
