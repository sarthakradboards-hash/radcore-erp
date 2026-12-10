// Every route the api mounts (ADR-001 §6), checked by the permission manifest test (RAD-37): each module's route file,
// then the routes built at start: sign-in and passwords (createAuth), the error report, and the enquiry form (RAD-107).
import type { createEnquiryForm } from '@radcore/lib-crm';
import type { createCounterForm } from '@radcore/lib-service';
import type { createClientErrors, Route } from '@radcore/lib-platform';
import type { Auth } from '@radcore/lib-platform/runtime';
import accounts from './routes/accounts.ts';
import crm from './routes/crm.ts';
import hr from './routes/hr.ts';
import payroll from './routes/payroll.ts';
import integrations from './routes/integrations.ts';
import ops from './routes/ops.ts';
import fileRoutes from './routes/files.ts';
import gst from './routes/gst.ts';
import platform from './routes/platform.ts';
import print from './routes/print.ts';
import purchasing from './routes/purchasing.ts';
import sales from './routes/sales.ts';
import service from './routes/service.ts';
import { settingsRoutes } from './catalogue.ts';
import stock from './routes/stock.ts';

export const apiRoutes = (auth: Pick<Auth, 'routes'>, clientErrors: ReturnType<typeof createClientErrors>,
  enquiryForm: ReturnType<typeof createEnquiryForm>, counterForm: ReturnType<typeof createCounterForm>): readonly Route[] =>
  [...fileRoutes, ...platform, ...accounts, ...crm, ...enquiryForm.routes, ...counterForm.routes, ...gst, ...hr, ...payroll, ...ops, ...integrations, ...sales, ...purchasing, ...print, ...stock, ...service,
    ...auth.routes, ...clientErrors.routes, ...settingsRoutes];
