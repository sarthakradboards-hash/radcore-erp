// The integration status routes (ADR-013, RAD-196): the services read the api's defined webhooks (lib-platform).
import { defineRoute, listDeliveries, listSources, retryDelivery } from '@radcore/lib-platform';
import * as contract from '@radcore/lib-platform/contract';

export default [
  defineRoute(contract.listIntegrationSources, listSources),
  defineRoute(contract.listIntegrationDeliveries, listDeliveries),
  defineRoute(contract.retryIntegrationDelivery, retryDelivery),
];
