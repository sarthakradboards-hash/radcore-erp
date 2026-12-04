// The integration status routes (ADR-013, RAD-196): built from the webhooks the api mounts, so each source's job is the
// one the intake queues.
import { integrationRoutes } from '@radcore/lib-platform';
import webhooks from './hooks.ts';

export default integrationRoutes(webhooks);
