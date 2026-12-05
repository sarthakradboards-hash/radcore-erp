// What the specs that talk to the outside doors share (ADR-013 §9, RC-143): the e2e database as its superuser, a test secret
// stored the way the owner's script stores one, and a body signed at run time the way a provider signs it. Nothing real.
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createSecrets } from '../packages/lib-platform/src/secrets.ts';

export const API = `http://127.0.0.1:${process.env['E2E_API_PORT'] ?? 3101}`;
const SEED_DATABASE_URL = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';

/** The api's own local secrets key, from the root .env that `npm run dev:env` wrote, as the servers read it. */
const localKey = (): string => /^SECRETS_LOCAL_KEY=(.+)$/m.exec(readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf8'))?.[1] ?? '';

export async function asSuperuser<T>(work: (db: pg.Client) => Promise<T>, backdated = false): Promise<T> {
  const db = new pg.Client({ connectionString: SEED_DATABASE_URL });
  await db.connect();
  try {
    await db.query('begin');
    await db.query("select set_config('app.principal', 'system:e2e-seed', true)");
    // The stamp trigger sets created_at to now(); a delivery that has waited an hour needs it off.
    if (backdated) await db.query('set local session_replication_role = replica');
    const result = await work(db);
    await db.query('commit');
    return result;
  } finally {
    await db.end();
  }
}

/** A secret under its name, encrypted for its place as the app reads it. */
export async function storeTestSecret(name: string, value: string): Promise<void> {
  const secrets = createSecrets({ kmsKeyId: null, localKey: localKey() });
  const ciphertext = await secrets.encrypt(value, { table: 'integration_secrets', column: 'ciphertext', rowId: name });
  await asSuperuser((db) => db.query(`insert into radcore.integration_secrets (name, ciphertext, key_id) values ($1, $2, $3)
    on conflict (name) do update set ciphertext = excluded.ciphertext, key_id = excluded.key_id`, [name, ciphertext, secrets.keyId]));
}

/** A hub-signed webhook post (Meta and WhatsApp sign the body with the app secret). */
export const postSigned = (path: string, body: string, secret: string) => fetch(`${API}${path}`, { method: 'POST', body,
  headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` } });
