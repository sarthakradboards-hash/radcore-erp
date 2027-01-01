// D-066 (RAD-278): the migration's backfill names every line posted before it, and no draft's. It rewrites issued
// documents, so its SQL is run here as written, on made-up lines, in a database of its own (RAD-79's freshDatabase).
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const dir = new URL('../packages/db/migrations/', import.meta.url);
const statements = readFileSync(new URL(readdirSync(dir).find((f) => f.endsWith('_item_names.sql')) ?? '', dir), 'utf8')
  .split('--> statement-breakpoint');

// Each table's columns for a posted line, and for a draft's line, which has no figures.
const LINES: Record<string, { columns: string; posted: string; draft: string }> = {
  invoice_lines: { columns: 'delivery_line_id, qty, rate, hsn, gst_rate, gst_rate_source, supply_kind, taxable, cgst, sgst, igst, line_total, cost, delivery_taxable, delivery_gst',
    posted: "gen_random_uuid(), 1, 100, '87116020', 0, 'Test', 'nil', 100, 0, 0, 0, 100, 1, 100, 0", draft: 'gen_random_uuid(), 1, 100, null, null, null, null, null, null, null, null, null, null, null, null' },
  credit_note_lines: { columns: 'invoice_line_id, taxable, gst_rate, gst_rate_source, supply_kind, cgst, sgst, igst, line_total, cost',
    posted: "gen_random_uuid(), 100, 0, 'Test', 'nil', 0, 0, 0, 100, 0", draft: 'gen_random_uuid(), 100, null, null, null, null, null, null, null, null' },
  delivery_lines: { columns: 'order_line_id, qty, picks, value, taxable, gst', posted: "gen_random_uuid(), 1, '{}', 1, 100, 0", draft: "gen_random_uuid(), 1, '{}', null, null, null" },
  job_work_challan_lines: { columns: 'qty, picks, value', posted: "1, '{}', 1", draft: "1, '{}', null" },
  supplier_return_lines: { columns: 'receipt_line_id, qty, picks, rate, unbilled_qty, unbilled_value, movement_id',
    posted: "gen_random_uuid(), 1, '{}', 1, 1, 1, gen_random_uuid()", draft: "gen_random_uuid(), 1, '{}', null, null, null, null" },
};
const PARENT: Record<string, string> = { invoice_lines: 'invoice_id', credit_note_lines: 'credit_note_id', delivery_lines: 'delivery_id',
  job_work_challan_lines: 'challan_id', supplier_return_lines: 'return_id' };

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the backfill test must run, not skip');
});

describe.skipIf(!adminUrl)('the item names’ backfill', () => {
  it('names each posted line after its item and leaves a draft’s line unnamed', async () => {
    const fresh = await freshDatabase(adminUrl ?? '');
    const c = new pg.Client({ connectionString: fresh.superUrl });
    try {
      await c.connect();
      const item = randomUUID();
      // As the database stood: no names, no check, no stamping.
      for (const t of Object.keys(LINES)) await c.query(`alter table radcore.${t} drop constraint ck_${t}_item_name; drop trigger stamp_item_name on radcore.${t}`);
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      await c.query("set local session_replication_role = 'replica'");
      await c.query(`insert into radcore.items (id, sku, name, category_id, hsn, unit) values ($1, 'BACKFILL', 'Made-up scooter', gen_random_uuid(), '87116020', 'NOS')`, [item]);
      for (const [t, l] of Object.entries(LINES)) {
        for (const [n, values] of [l.posted, l.draft].entries()) {
          await c.query(`insert into radcore.${t} (${PARENT[t] ?? ''}, line_no, item_id, ${l.columns}) values (gen_random_uuid(), ${String(n + 1)}, $1, ${values})`, [item]);
        }
      }
      await c.query('commit');
      // The migration from its first fill to its last check, in one transaction as it runs.
      const from = statements.findIndex((s) => s.includes("set_config('app.principal'"));
      const to = statements.findLastIndex((s) => s.includes('ADD CONSTRAINT'));
      await c.query('begin');
      for (const s of statements.slice(from, to + 1)) await c.query(s);
      await c.query('commit');
      for (const t of Object.keys(LINES)) {
        const { rows } = await c.query(`select item_name from radcore.${t} where item_id = $1 order by line_no`, [item]);
        expect(rows, t).toEqual([{ item_name: 'Made-up scooter' }, { item_name: null }]);
        // The fill is on the audit trail: the log keeps item_name before the rows are written.
        const logged = await c.query(`select 1 from radcore.audit_log where table_name = $1 and to_jsonb(audit_log)::text like '%Made-up scooter%'`, [t]);
        expect(logged.rows.length, t).toBeGreaterThan(0);
      }
    } finally {
      await c.end();
      await fresh.drop();
    }
  }, 120_000);
});
