// lib-ops's jobs (ADR-001 §8): the routines' tasks (RAD-192).
import { makeRoutineTasks, releaseLeaverTasks, releaseLeaverTasksJob, routineTasksJob } from '@radcore/lib-ops';
import { defineJob } from '@radcore/lib-platform';

export default [defineJob(routineTasksJob, makeRoutineTasks), defineJob(releaseLeaverTasksJob, releaseLeaverTasks)];
