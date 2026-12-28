// Step 1 of moving from Vyapar (M5-16, RAD-162; ADR-009 §14): the parties, from a parties sheet with one row each.
// Each row is checked as POST /parties checks a party (its tax rules, a GSTIN once), and against the database: a GSTIN
// or a name already there is that row's problem, so a party added by hand since the dry run stops the commit. A
// commit writes them all through addParty, with their credit terms, or none. The column names are this file's own
// layout; the masked samples (Gate 0) say whether a real export needs another spelling.
import { accountsTx, parties } from '@radcore/db/accounts';
import { emailString, gstinString, panString, phoneString, stateCodeString } from '@radcore/lib-common';
import { amountCell, importOf, type Ctx, type ImportRow, type RowError } from '@radcore/lib-platform';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { PARTY_KINDS, partyTaxIssues } from '../contract.ts';
import { vyaparPartiesContract } from '../contract-vyapar.ts';
import { refuseIfOpeningClosed } from './opening-close.ts';
import { addParty } from './parties.ts';

/** A cell left blank is null; anything else must pass `s`. */
export const optional = <T>(s: z.ZodType<T, string>) => z.string().trim().transform((v) => (v === '' ? null : v)).pipe(s.nullable());
const yesNo = z.string().trim().toLowerCase().refine((v) => ['', 'yes', 'no'].includes(v), 'Write Yes or No').transform((v) => v === 'yes');
// One or more of the kinds, comma-separated ("Customer, Supplier").
const kinds = z.string().transform((v) => v.split(',').map((k) => k.trim().toLowerCase()).filter((k) => k !== ''))
  .pipe(z.array(z.enum(PARTY_KINDS, { error: 'Write Customer, Dealer, Franchisee or Supplier' })).min(1, 'Write the party’s type')
    .refine((k) => new Set(k).size === k.length, 'Each type once'));

/** A parties sheet's row, by its column names. */
const Row = z.object({
  'Name': z.string().trim().min(1, 'Name the party').max(200),
  'Type': kinds,
  'GSTIN': optional(gstinString()),
  'PAN': optional(panString()),
  // The two-digit GST state code; 96 is an overseas supplier's (ADR-010 §4).
  'State': z.string().trim().pipe(stateCodeString().or(z.literal('96'))),
  'Composition': yesNo,
  'Phone': optional(phoneString()),
  'Email': optional(emailString()),
  'Address 1': optional(z.string().max(200)),
  'Address 2': optional(z.string().max(200)),
  'City': optional(z.string().max(100)),
  'PIN': optional(z.string().regex(/^[1-9][0-9]{5}$/, 'Write the 6-digit PIN code')),
  'Credit Days': optional(z.string().regex(/^[0-9]{1,3}$/, 'Write whole days').transform(Number).pipe(z.number().max(365, 'At most 365 days'))),
  'Credit Limit': optional(amountCell().refine((v) => !v.startsWith('-'), 'A credit limit isn’t below nothing')),
});
type PartyRow = z.output<typeof Row>;

const party = (v: PartyRow) => ({
  name: v['Name'], kinds: v['Type'], gstin: v['GSTIN'], pan: v['PAN'], stateCode: v['State'], composition: v['Composition'],
  overseas: v['State'] === '96', phone: v['Phone'], email: v['Email'], addressLine1: v['Address 1'], addressLine2: v['Address 2'],
  city: v['City'], pincode: v['PIN'],
});
// partyTaxIssues' paths, as the sheet's columns.
const COLUMN: Readonly<Record<string, string>> = { gstin: 'GSTIN', pan: 'PAN', stateCode: 'State', composition: 'Composition',
  overseas: 'State', kinds: 'Type' };

/** Each row's tax rules; a GSTIN or a name twice in the sheet, or already a party's. */
async function check(ctx: Ctx, rows: readonly ImportRow<PartyRow>[]): Promise<RowError[]> {
  const gstins = rows.flatMap((r) => (r.value['GSTIN'] === null ? [] : [r.value['GSTIN']]));
  const names = rows.map((r) => r.value['Name']);
  const tx = accountsTx(ctx);
  // shortcut: a name matches only as spelled, case and all; a ci index on parties.name would let a check ignore case.
  const stored = {
    gstins: new Set(gstins.length === 0 ? [] : (await tx.select({ gstin: parties.gstin }).from(parties).where(inArray(parties.gstin, gstins)))
      .map((p) => p.gstin)),
    names: new Set((await tx.select({ name: parties.name }).from(parties).where(inArray(parties.name, names))).map((p) => p.name)),
  };
  const seen = { gstins: new Set<string>(), names: new Set<string>() };
  return rows.flatMap(({ row, value: v }) => {
    const problems: RowError[] = partyTaxIssues(party(v)).map((i) => ({ row, column: COLUMN[i.path[0] ?? ''] ?? '', message: i.message }));
    const gstin = v['GSTIN'];
    if (gstin !== null && (stored.gstins.has(gstin) || seen.gstins.has(gstin))) {
      problems.push({ row, column: 'GSTIN', message: stored.gstins.has(gstin) ? 'A party already has this GSTIN' : 'This GSTIN is on another row' });
    }
    if (stored.names.has(v['Name']) || seen.names.has(v['Name'])) {
      problems.push({ row, column: 'Name', message: stored.names.has(v['Name']) ? 'A party already has this name' : 'This name is on another row' });
    }
    if (gstin !== null) seen.gstins.add(gstin);
    seen.names.add(v['Name']);
    return problems;
  });
}

/** Each party as POST /parties adds one, then its credit terms, which only the import and parties:manage set. */
async function write(ctx: Ctx, rows: readonly ImportRow<PartyRow>[]): Promise<void> {
  for (const { value: v } of rows) {
    const { id } = await addParty(ctx, party(v));
    if (v['Credit Days'] !== null || v['Credit Limit'] !== null) {
      await accountsTx(ctx).update(parties).set({ creditDays: v['Credit Days'], creditLimit: v['Credit Limit'] }).where(eq(parties.id, id));
    }
  }
}

/** The parties step, for the API's routes and the worker's import job. */
export const vyaparParties = importOf(vyaparPartiesContract, Row, { check, write, open: async (ctx) => refuseIfOpeningClosed(ctx) });
