// When each received job came in and, once it is final, when it closed (ADR-011 §2, §8, RAD-189): read from the job's
// history, never stored on the job. Received is the first move to `diagnosis` (desk intake or "Receive device"); a counter
// form not yet received has no row here. Closed is the last move into the status the job ended in.
import { sql } from 'drizzle-orm';
import { timestamp, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vJobTimes = radcore.view('v_job_times', {
  jobId: uuid(),
  receivedAt: timestamp({ withTimezone: true, mode: 'string' }),
  closedAt: timestamp({ withTimezone: true, mode: 'string' }),
}).as(sql`select j.id as job_id,
  min(e.created_at) filter (where e.to_status = 'diagnosis') as received_at,
  case when j.status in ('handed_back', 'returned', 'cancelled') then max(e.created_at) filter (where e.to_status = j.status) end as closed_at
  from radcore.jobs j
  join radcore.job_events e on e.job_id = j.id
  group by j.id, j.status
  having min(e.created_at) filter (where e.to_status = 'diagnosis') is not null`);
