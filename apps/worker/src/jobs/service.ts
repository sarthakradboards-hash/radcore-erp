// lib-service's jobs (ADR-001 §8): the sweep of counter forms nobody received (RAD-181).
import { counterFormsSweep, sweepCounterForms } from '@radcore/lib-service';
import { defineJob } from '@radcore/lib-platform';

export default [defineJob(counterFormsSweep, sweepCounterForms)];
