// Tests date their documents in the past, which only the built-in Owner may post (D-089): give their people that role.
import type { Principal } from '@radcore/lib-platform';
import type pg from 'pg';

export const owners = (su: pg.Pool, ...people: Principal[]) => su.query(`with p as (select set_config('app.principal', 'system:test', true))
  insert into radcore.users (id, email, display_name, role) select x, x || '@example.test', 'Owner', 'owner' from unnest($1::uuid[]) x, p
  on conflict (id) do nothing`, [people.map((x) => (x.kind === 'user' ? x.userId : ''))]);
