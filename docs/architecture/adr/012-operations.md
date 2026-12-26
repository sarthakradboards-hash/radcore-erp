# ADR-012: Operations: tasks, projects, routines and maintenance

- Status: proposed
- Date: 2026-12-05
- Ticket: RAD-192 (O1), with RAD-193 (O2); the design basis for O1 to O3 of the M6 plan Sarthak approved on 5 Dec
  ("Approve as drafted"), which replace M6-13, M6-22 and M6-27. It records the architect's rulings posted on RAD-192
  and RAD-193 on 5 Dec.
- Builds on: [ADR-001](001-layers.md) §3, §4 (lib-ops, rank 4), §6a (system principals), §8 (the worker);
  [ADR-005](005-database.md) §5, §7; the register (RC-177, RC-209); plan flow 11.

## Context

v1 made tasks when someone opened the home screen, the owner dashboard or a task screen, so a read wrote to the
database (RC-177). Two people could allocate the same work at once, and a project's owner could hand the project on
(RC-209). M6 rebuilds operations as three slices: O1 (routines and My work), O2 (the task board and projects), O3
(assets and maintenance). They share one task record, so they need one design.

## Decision

### 1. Where it lives

lib-ops owns every table here, in `packages/db/src/ops/`: `tables-tasks.ts` (O1: `tasks`, `routines`; O2 adds
`projects` and `tasks.project_id`) and `tables-assets.ts` (O3). Each file is named in `TABLE_FILES`. lib-ops imports
lib-hr only (ADR-001 §4); people are users, named `user:<id>`.

### 2. Tasks

One table, `tasks`, for every kind of task: a routine's, a project's, a maintenance visit, or one made by hand.

| Column | Rule |
|---|---|
| `title` | up to 200 |
| `owner` | `user:<id>` (E7's scope column, checked as `leads.owner` is), or null: **unallocated** |
| `status` | `todo`, `doing` or `done` |
| `done_at`, `done_by` | set exactly when `status = 'done'` (a CHECK) |
| `due_on` | a date, or null |
| `project_id` | O2; null for a task outside a project |
| `routine_id` | O1; with a unique index on `(routine_id, due_on)` where it's set |
| `maintenance_id` | O3; one open task per maintenance plan (§5) |

- **A task made at own scope is owned by its maker.** Only `tasks:allocate` makes a task for someone else, or an
  unallocated one (`not_own_task`).
- **Board moves go any way between the three statuses.** Moving to `done` stamps `done_at` and `done_by`; moving out
  of it clears them. A move locks the task's row (`FOR UPDATE`) and never changes its owner.
- **Allocation (RC-209)** sets the owner by a conditional update: the row changes only if its owner is still the one
  the allocator saw (`owner IS NOT DISTINCT FROM`). No row changed is `task_taken` (409): someone else got there
  first, and the screen shows the task as it is now. No advisory lock is needed, since the one row is the whole
  decision, and a move can't clash with it because a move never changes the owner.
- **Overdue** (`due_on` before today, not done) is worked out when read, never stored.
- Audited (ADR-005 §7).

### 3. Projects (O2)

`projects`: name, owner (`user:<id>`), closed_at. A closed project takes no new tasks (`project_closed`). **Only
`tasks:allocate` changes a project's owner** (RC-209); being a project's owner grants nothing by itself.

### 4. Routines (O1)

`routines`: title, assignee (`user:<id>`), `every` (`daily`, `weekly` or `monthly`), `on_day`, `starts_on`, `active`.
- `on_day` is null for daily, 1 to 7 for weekly (ISO, Monday 1) and 1 to 31 for monthly. A monthly day past the
  month's end falls on its last day.
- **Tasks are made by a scheduled job, never by a read (RC-177).** No GET writes anything.
- The job `ops.routine-tasks` runs at 00:05 India time (the cron written in the scheduler's timezone), one run at a
  time, as a system principal holding only `tasks:write` (ADR-001 §6a). For each active routine due today (the IST
  date) it inserts the day's task, `ON CONFLICT DO NOTHING`, so a second run the same day changes nothing.
  - **Missed days aren't filled in.** A failed run retries and alerts, as every job does.
  - A routine whose assignee's sign-in is off makes its task **unallocated**, so an allocator sees it, rather than
    dropping it.

### 5. Assets and maintenance (O3)

- `assets`: name, serial (the tag), where it is (text: lib-ops reads no other module's master), bought on, value, who holds it
  (`user:<id>`), active. Under `assets:setup`. The value is what the register says, so it is not `cost()` (nothing here is
  stock cost) and not masked: only `assets:setup` reads it.
- `maintenance_plans`: an asset, a title, an interval (a number of days, weeks or months), an assignee, active.
- **A tick may carry a note** (up to 500 characters), kept on the task as `done_note`.
- **Maintenance rolls forward from when it was done,** not from a fixed calendar. A plan has one open task at a time
  (a unique index on `tasks.maintenance_id` where status isn't `done`). Marking it done makes the next one in the same
  save, due the done date plus the interval. Starting a plan makes its first task, due its first date. So no job is
  needed and a late visit moves every later one.
- **A maintenance task's `done` is final:** moving it out of `done` is refused (`next_task_made`), since its next
  task already exists. A visit marked done by mistake is put right on that next task (its date or its owner). So the
  one-open-task index is never met as a raw error, and no second "next" is made. O3 tests both refusals.
- **Lock order is asset, then plan, then task**, everywhere: a tick or board move of a visit takes its plan before its task, since a
  switch-on holds the plan and then waits on the open-visit index for the task.
- A plan switched off makes no next task; its open task stays until it's done or deleted.

### 6. Keys and their default roles

| Key | What it allows | Default grants |
|---|---|---|
| `tasks:read` | see tasks | every role (`own`); admin, owner, operations (`all`) |
| `tasks:write` | make tasks, move them on the board, mark them done | every role (`own`); admin, owner, operations (`all`) |
| `tasks:allocate` | allocate any task (one's own included), see the unallocated pool, make and close projects and change their owner | admin, owner, operations |
| `routines:setup` | set up routines | admin, owner, operations |
| `assets:setup` | set up assets and maintenance plans | admin, owner, operations |

- **Record scope (E7):** `tasks:read` and `tasks:write` name `tasks`, owned by `owner`. An unallocated task has no
  owner, so it's seen only at `all` or with `tasks:allocate`. There's no self-claim key yet.
- `tasks:allocate` is all-only, so its migration rewrites `ck_role_*_scope` whole.
- None needs the second factor: none moves money.

### 7. Home and dashboards

The home's "waiting at each step" (D1) and the owner summary (D2) are read-only: they read views and write nothing
(RC-177).

### 8. Who builds what

| Slice | Ticket | Builds |
|---|---|---|
| O1 | RAD-192 | `tasks` (all but `project_id` and `maintenance_id`), `routines`, the job, `tasks:read`, `tasks:write`, `routines:setup`; /ops/routines and /my-work |
| O2 | RAD-193 | `projects`, `tasks.project_id`, allocation, the board; `tasks:allocate` |
| O3 | RAD-210 | `assets`, `maintenance_plans`, `tasks.maintenance_id` and `done_note`; `assets:setup` |

The shared registries only gain each slice's rows (ADR-008 §14). Migration numbers are taken at merge.

## Consequences

- One task record serves My work, the board, routines and maintenance, so a person's day is one list.
- No screen writes on opening, so reads stay reads under load (RC-177).
- Allocation needs no lock beyond its own row.

## Alternatives considered

- **Making routine tasks when My work is opened.** Rejected: v1's RC-177.
- **Back-filling missed days.** Rejected for now: a paused routine switched back on would make a pile of past tasks.
  A failed run alerts instead.
- **Maintenance on a fixed calendar (a routine).** Rejected: a late visit must move the next one.
