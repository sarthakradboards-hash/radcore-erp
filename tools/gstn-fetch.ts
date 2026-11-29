// `npm run gstn:fetch` (M5-05, RAD-163; ADR-010 §10; the architect on #511): fetches each of GSTN's files that
// packages/lib-gst/gstn/README.md pins, from its source, into packages/lib-gst/gstn/cache/ (gitignored), and checks it
// against the README's SHA-256. GSTN's sites give no licence to redistribute, so the files are pinned, never committed.
// A file already cached with the right hash isn't fetched again; a wrong hash is refused and nothing is kept.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(import.meta.dirname, '..', 'packages', 'lib-gst', 'gstn');
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** The README's pins: each table row naming a file in backticks, its https source in backticks, and a 64-hex SHA-256. */
export function pinsOf(readme: string): { file: string; url: string; sha256: string }[] {
  return readme.split('\n').filter((l) => l.startsWith('| `')).flatMap((l) => {
    const ticks = [...l.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? '');
    const file = ticks[0];
    const url = ticks.find((t) => t.startsWith('https://'));
    const sha256 = ticks.find((t) => /^[0-9a-f]{64}$/.test(t));
    return file !== undefined && url !== undefined && sha256 !== undefined ? [{ file, url, sha256 }] : [];
  });
}

async function main(): Promise<void> {
  const cache = join(dir, 'cache');
  mkdirSync(cache, { recursive: true });
  const pins = pinsOf(readFileSync(join(dir, 'README.md'), 'utf8'));
  if (pins.length === 0) throw new Error('gstn/README.md pins no file');
  for (const p of pins) {
    const to = join(cache, p.file);
    if (existsSync(to) && sha(readFileSync(to)) === p.sha256) continue;
    const res = await fetch(encodeURI(p.url));
    if (!res.ok) throw new Error(`${p.file}: ${p.url} answered ${res.status}`);
    const body = new Uint8Array(await res.arrayBuffer());
    const got = sha(body);
    if (got !== p.sha256) throw new Error(`${p.file}: GSTN's file has SHA-256 ${got}, not the pinned ${p.sha256}: pin the new version in gstn/README.md`);
    writeFileSync(to, body);
    process.stdout.write(`${p.file}: fetched and checked\n`);
  }
}

if (process.argv[1] === import.meta.filename) await main();
