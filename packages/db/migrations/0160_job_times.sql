CREATE VIEW "radcore"."v_job_times" AS (select j.id as job_id,
  min(e.created_at) filter (where e.to_status = 'diagnosis') as received_at,
  case when j.status in ('handed_back', 'returned', 'cancelled') then max(e.created_at) filter (where e.to_status = j.status) end as closed_at
  from radcore.jobs j
  join radcore.job_events e on e.job_id = j.id
  group by j.id, j.status
  having min(e.created_at) filter (where e.to_status = 'diagnosis') is not null);
--> statement-breakpoint
-- RAD-24's rule for a view's migration: no writing through a view (RAD-189, ADR-011 §11).
REVOKE INSERT, UPDATE, DELETE ON "radcore"."v_job_times" FROM radcore_app;
