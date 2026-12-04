// The integration status routes (ADR-013, RAD-196): built from the webhooks the api mounts, so each source's job is the
// one the intake queues.
import { defineRoute, listDeliveries, retryDelivery, sourcesOf } from '@radcore/lib-platform';
import * as contract from '@radcore/lib-platform/contract';
import webhooks from './hooks.ts';

export default [
  defineRoute(contract.listIntegrationSources, sourcesOf(webhooks)),
  defineRoute(contract.listIntegrationDeliveries, listDeliveries),
  defineRoute(contract.retryIntegrationDelivery, retryDelivery(webhooks)),
];
