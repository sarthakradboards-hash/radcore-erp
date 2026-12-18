// lib-hr's jobs (ADR-001 §8): the nightly leave accrual (RAD-215).
import { accrueLeave, applyDueExits, exitsJob, leaveAccrualJob } from '@radcore/lib-hr';
import { defineJob } from '@radcore/lib-platform';

export default [defineJob(leaveAccrualJob, accrueLeave), defineJob(exitsJob, applyDueExits)];
