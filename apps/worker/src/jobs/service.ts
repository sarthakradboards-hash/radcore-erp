// lib-service's jobs (ADR-001 §8): the sweep of counter forms nobody received, and the move or removal of a form's staged
// files (RAD-181).
import { afterFormFilesMoved, counterFormFiles, counterFormsSweep, moveFormFiles, releaseLeaverJobs, releaseLeaverJobsJob, sweepCounterForms } from '@radcore/lib-service';
import { defineJob } from '@radcore/lib-platform';

export default [defineJob(releaseLeaverJobsJob, releaseLeaverJobs), defineJob(counterFormsSweep, sweepCounterForms), defineJob(counterFormFiles, afterFormFilesMoved, { before: moveFormFiles })];
