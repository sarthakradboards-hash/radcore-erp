// Parties (M2-11, RAD-90; ADR-001 §5: lib-accounts'): customers, dealers, franchisees and suppliers. The handler masks
// the personal fields for a principal without pii:read and logs the looks (RAD-40); these services read and write the
// stored values. A phone is kept as E.164 and an email in lower case, so a party is found the same way however it was
// typed. Every write is audited by the table's trigger, with the personal columns redacted.
import { accountsTx, after, escapeLike, parties, searchWords } from '@radcore/db/accounts';
import { normaliseEmail, normalisePhone, sightOf, type In, type Out } from '@radcore/lib-common';
import { AppError, cursorOf, found, insertOne, pageRows, type Ctx } from '@radcore/lib-platform';
import { and, asc, eq, ilike, inArray, isNotNull, isNull, ne, not, or } from 'drizzle-orm';
import { z } from 'zod';
import { BUYS_FROM_KINDS, CONTACT_KEYS, PARTY_KINDS, partyTaxIssues, SELLS_TO_KINDS, type createParty, type getParty, type findParties, type setPartyCredit, type updateParty } from '../contract.ts';
import { companyForInvoice } from './company.ts';
import { setPartyManager } from './party-managers.ts';

const columns = {
  id: parties.id, name: parties.name, customer: parties.customer, dealer: parties.dealer, franchisee: parties.franchisee,
  supplier: parties.supplier, gstin: parties.gstin, pan: parties.pan,
  composition: parties.composition, overseas: parties.overseas, stateCode: parties.stateCode, country: parties.country, currency: parties.currency,
  phone: parties.phone, email: parties.email,
  addressLine1: parties.addressLine1, addressLine2: parties.addressLine2, city: parties.city, pincode: parties.pincode,
  shipAddressLine1: parties.shipAddressLine1, shipAddressLine2: parties.shipAddressLine2, shipCity: parties.shipCity,
  shipPincode: parties.shipPincode, shipStateCode: parties.shipStateCode,
  creditDays: parties.creditDays, creditLimit: parties.creditLimit, active: parties.active,
};
type Kind = (typeof PARTY_KINDS)[number];
type KindFlags = Record<Kind, boolean>;
/** A stored row, its four kind flags answered as the contract's list of kinds. */
const answer = <R extends KindFlags>({ customer, dealer, franchisee, supplier, ...r }: R) =>
  ({ ...r, kinds: PARTY_KINDS.filter((k) => ({ customer, dealer, franchisee, supplier })[k]) });
/** The contract's list of kinds as the four columns, or nothing when it isn't being set. */
const flags = (kinds: readonly Kind[] | undefined): Partial<KindFlags> =>
  (kinds === undefined ? {} : Object.fromEntries(PARTY_KINDS.map((k) => [k, kinds.includes(k)])));
/** A party's own fields, picked by name from what was sent: never the input spread whole, so a caller that skips the
 * contract can't set credit terms or anything else through create or change (the auditor on #180). */
const OWN = ['name', 'gstin', 'pan', 'composition', 'overseas', 'stateCode', 'country', 'currency', 'phone', 'email', 'addressLine1', 'addressLine2', 'city', 'pincode',
  'shipAddressLine1', 'shipAddressLine2', 'shipCity', 'shipPincode', 'shipStateCode'] as const;
type Own = Pick<In<typeof createParty>, (typeof OWN)[number]>;
const own = (p: { [K in keyof Own]?: Own[K] | undefined }): Partial<Own> =>
  Object.fromEntries(OWN.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])) as Partial<Own>;

/** The stored forms of a phone and an email. */
const stored = <T extends { phone?: string | null | undefined; email?: string | null | undefined }>(p: T): T => ({
  ...p,
  ...(p.phone === undefined ? {} : { phone: p.phone === null ? null : (normalisePhone(p.phone) ?? null) }),
  ...(p.email === undefined ? {} : { email: p.email === null ? null : normaliseEmail(p.email) }),
});

/** ux_parties_gstin's refusal, as the contract's error. */
const gstinOnce = <T>(write: Promise<T>): Promise<T> => write.catch((e: unknown) => {
  throw (e as { cause?: { constraint?: string } }).cause?.constraint === 'ux_parties_gstin'
    ? new AppError('gstin_taken', 'Another party already has this GSTIN', [{ path: ['gstin'], code: 'taken', message: 'Check the GSTIN' }]) : e;
});

/** What a search finds, the likeliest first, so Enter in a picker takes the right one (RAD-278 D-049): the name or GSTIN typed
 * exactly, then names that start with it, then the rest. */
export function searchTiers(search: string | undefined) {
  const text = (search ?? '').trim();
  if (text === '') return [undefined];
  const gstin = text.toUpperCase();
  const exact = ilike(parties.name, escapeLike(text));
  const starts = ilike(parties.name, `${escapeLike(text)}%`);
  const neither = and(not(exact), or(isNull(parties.gstin), ne(parties.gstin, gstin)));
  return [or(exact, eq(parties.gstin, gstin)), and(starts, neither), and(not(starts), neither)];
}

/** GET /parties and POST /parties/find: by name, then id, within each of searchTiers, so a page key is unique and paging never
 * skips or repeats. */
export async function listPartiesPage(ctx: Ctx, input: In<typeof findParties>): Promise<Out<typeof findParties>> {
  const key = cursorOf(z.object({ tier: z.number().int().min(0).max(2).default(0), name: z.string().max(200), id: z.uuid() }), input.after);
  const { search, kind, active, sellsTo, buysFrom, phone } = input.filter;
  // A phone is pii(): someone who sees it masked can't find people by it (RAD-103).
  const customers = ctx.shows('whole', 'parties:contact'), suppliers = ctx.shows('whole', 'suppliers:contact');
  if (phone !== undefined && !customers && !suppliers) {
    throw new AppError('forbidden', 'You can’t find a party by phone number. Ask an admin if you need to.');
  }
  // Only among the parties whose phones they see (D-110).
  const seen = phone === undefined || (customers && suppliers) ? undefined
    : or(...(customers ? SELLS_TO_KINDS : BUYS_FROM_KINDS).map((k) => eq(parties[k], true)));
  const byPhone = phone === undefined ? undefined : normalisePhone(phone) ?? null;
  // A phone that isn't one matches no party.
  if (byPhone === null) return { items: [], next: null };
  // A merged record's number finds the customer kept too (D-073): the counter offers them instead of a new one.
  const keptByPhone = byPhone === undefined ? undefined : or(eq(parties.phone, byPhone), inArray(parties.id, accountsTx(ctx)
    .select({ id: parties.mergedInto }).from(parties).where(and(eq(parties.phone, byPhone), isNotNull(parties.mergedInto)))));
  const words = searchWords([parties.name], search);
  const matches = and(
    words === undefined ? undefined : or(words, eq(parties.gstin, (search ?? '').trim().toUpperCase())),
    kind === undefined ? undefined : eq(parties[kind], true),
    // A system party (the Counter customer) isn't one to pick: quotes and orders refuse it, the quick bill names it
    // itself (auditor-2 on #311 and #304).
    keptByPhone, seen,
    sellsTo === undefined ? undefined : and(or(...SELLS_TO_KINDS.map((k) => eq(parties[k], true))), isNull(parties.systemKey)),
    buysFrom === undefined ? undefined : and(or(...BUYS_FROM_KINDS.map((k) => eq(parties[k], true))), isNull(parties.systemKey)),
    active === undefined ? undefined : eq(parties.active, active),
  );
  const tiers = searchTiers(search);
  const rows = [];
  for (let tier = key?.tier ?? 0; tier < tiers.length && rows.length <= input.limit; tier++) {
    const got = await accountsTx(ctx).select(columns).from(parties)
      .where(and(matches, tiers[tier], tier === key?.tier ? after([parties.name, parties.id], [key.name, key.id], 'asc') : undefined))
      .orderBy(asc(parties.name), asc(parties.id)).limit(input.limit + 1 - rows.length);
    rows.push(...got.map((row) => ({ tier, row })));
  }
  const { page, next } = pageRows(rows, input.limit, ({ tier, row }) => ({ tier, name: row.name, id: row.id }));
  return { items: page.map(({ row }) => answer(row)), next };
}

/** GET /parties/:id. */
export async function getPartyById(ctx: Ctx, { id }: In<typeof getParty>): Promise<Out<typeof getParty>> {
  return answer(await found(accountsTx(ctx).select(columns).from(parties).where(eq(parties.id, id)).limit(1), 'There is no such party'));
}

/** A seeded party (the Counter customer) is code's, kept as seeded: never switched off, re-stated or given credit by hand
 * (auditor-2 on #304, RAD-115). Its state follows the company's (setCompanyProfile). */
export const systemParty = () => new AppError('system_party', 'This party is kept by RadCore itself and can’t be changed here');

/** The party with this phone, as parties' phones are normalised, other than a system party; or null (RAD-115: the
 * counter offers it rather than make another). */
export async function partyWithPhone(ctx: Ctx, phone: string): Promise<string | null> {
  return (await partiesWithPhone(ctx, phone))[0]?.id ?? null;
}

/** Every switched-on party with exactly this phone, other than a system party, by name: the workshop desk's lookup
 * (ADR-011 §4, the architect on RAD-180), since phones aren't unique. A merged record's number answers the party kept,
 * once (D-073). A party switched off doesn't stand in a new one's way (backend on #318). */
export async function partiesWithPhone(ctx: Ctx, phone: string): Promise<{ id: string; name: string }[]> {
  const p = normalisePhone(phone);
  if (p === null || p === undefined) return [];
  const tx = accountsTx(ctx);
  const hits = await tx.select({ id: parties.id, into: parties.mergedInto }).from(parties)
    .where(and(eq(parties.phone, p), or(eq(parties.active, true), isNotNull(parties.mergedInto))));
  if (hits.length === 0) return [];
  return tx.select({ id: parties.id, name: parties.name }).from(parties)
    .where(and(inArray(parties.id, hits.map((h) => h.into ?? h.id)), isNull(parties.systemKey), eq(parties.active, true)))
    .orderBy(asc(parties.name), asc(parties.id));
}

/** The customer a party record stands for, and every record of theirs (D-073): for what is judged per person. */
export async function samePerson(ctx: Ctx, partyId: string): Promise<{ person: string; ids: string[] }> {
  const tx = accountsTx(ctx);
  const [row] = await tx.select({ into: parties.mergedInto }).from(parties).where(eq(parties.id, partyId)).limit(1);
  const person = row?.into ?? partyId;
  const others = await tx.select({ id: parties.id }).from(parties).where(eq(parties.mergedInto, person));
  return { person, ids: [person, ...others.map((o) => o.id)] };
}

/** The party holding this GSTIN, switched off or not (a GSTIN names one party), or null (RAD-229). */
export async function partyWithGstin(ctx: Ctx, gstin: string): Promise<string | null> {
  const [row] = await accountsTx(ctx).select({ id: parties.id }).from(parties).where(eq(parties.gstin, gstin)).limit(1);
  return row?.id ?? null;
}

/** The parties whose name holds this text, any case, the Counter customer too (its documents show its name), at most 200: the workshop register's
 * customer search (RAD-189), and the document lists' search by party name (RAD-208). A job's or document's own party name is on
 * its row already, so this adds no one's name to a screen.
 * shortcut: the first 200 by name; a search matching more is narrowed by typing more. */
export async function partyIdsNamed(ctx: Ctx, text: string): Promise<string[]> {
  const rows = await accountsTx(ctx).select({ id: parties.id }).from(parties)
    .where(searchWords([parties.name], text)).orderBy(asc(parties.name), asc(parties.id)).limit(200);
  return rows.map((r) => r.id);
}

/** Whether `id` is a customer the desk may take a device in for: a real party (not a system one) that is switched on. */
export async function isDeskCustomer(ctx: Ctx, id: string): Promise<boolean> {
  const [row] = await accountsTx(ctx).select({ id: parties.id }).from(parties)
    .where(and(eq(parties.id, id), isNull(parties.systemKey), eq(parties.active, true)));
  return row !== undefined;
}

/** A new customer taken in at the workshop desk (ADR-011 §4, the architect on RAD-180): route-less and create-only,
 * under the caller's own key (jobs:intake, not parties:write), so it makes only an unregistered customer in the shop's
 * state with no credit limit, and refuses a phone that has a party already (`buyer_has_party`, to choose it). */
export async function addDeskCustomer(ctx: Ctx, c: { name: string; phone: string; email: string | null; city: string | null;
  pincode: string | null }, at: readonly (string | number)[]): Promise<string> {
  if (await partyWithPhone(ctx, c.phone) !== null) {
    throw new AppError('buyer_has_party', 'A customer with this phone exists already: choose them',
      [{ path: [...at, 'phone'], code: 'buyer_has_party', message: 'Choose the customer with this phone' }]);
  }
  const shop = await companyForInvoice(ctx);
  const { id } = await addParty(ctx, { name: c.name, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: shop.stateCode,
    phone: c.phone, email: c.email, addressLine1: null, addressLine2: null, city: c.city, pincode: c.pincode });
  return id;
}

/** A seeded party's id, by its system key (ADR-006 §2): the Counter customer, `walk_in` (RAD-115). */
export async function systemPartyId(ctx: Ctx, key: string): Promise<string> {
  const [row] = await accountsTx(ctx).select({ id: parties.id }).from(parties).where(eq(parties.systemKey, key)).limit(1);
  if (row === undefined) throw new Error(`the system party ${key} isn't seeded`);
  return row.id;
}

/** POST /parties. */
export async function addParty(ctx: Ctx, input: In<typeof createParty>): Promise<Out<typeof createParty>> {
  // The contract checks these too; a service called from another library gets the same refusal, not a CHECK's.
  const issues = partyTaxIssues(input);
  if (issues.length > 0) throw new AppError('invalid_input', 'Check the party’s GSTIN, PAN and state', issues);
  const values = { ...(stored(own(input)) as Own), ...flags(input.kinds) };
  return insertOne(gstinOnce(accountsTx(ctx).insert(parties).values(values).returning({ id: parties.id })));
}

/** PATCH /parties/:id: the tax rules are checked on the party as it will be, under its row lock. An edit that leaves
 * the GSTIN alone takes NO KEY UPDATE, so documents that reference the party (KEY SHARE) aren't held up (ADR-006 §1
 * step 3). A GSTIN change takes FOR UPDATE from the start: `gstin` has a unique index, so it's a key column and the
 * update would upgrade the lock anyway, waiting on a cash save's KEY SHARE while that save waits in holdParty (the
 * auditor on #260). */
export async function changeParty(ctx: Ctx, { id, ...change }: In<typeof updateParty>): Promise<Out<typeof updateParty>> {
  const tx = accountsTx(ctx);
  const now = await found(tx.select({ gstin: parties.gstin, pan: parties.pan, stateCode: parties.stateCode, composition: parties.composition,
    overseas: parties.overseas, customer: parties.customer, dealer: parties.dealer, franchisee: parties.franchisee, supplier: parties.supplier,
    shipAddressLine1: parties.shipAddressLine1, shipAddressLine2: parties.shipAddressLine2, shipCity: parties.shipCity,
    shipPincode: parties.shipPincode, shipStateCode: parties.shipStateCode, country: parties.country, currency: parties.currency,
    systemKey: parties.systemKey, mergedInto: parties.mergedInto }).from(parties).where(eq(parties.id, id)).limit(1).for(change.gstin === undefined ? 'no key update' : 'update'),
    'There is no such party');
  if (now.systemKey !== null) throw systemParty();
  if (change.active === true && now.mergedInto !== null) {
    throw new AppError('merged_party', 'This record is merged into another: undo the merge to switch it on');
  }
  // Unticking overseas takes its country and currency with it.
  if (change.overseas === false) Object.assign(change, { country: null, currency: null });
  // A change of types never opens contacts to the person making it (D-110): the row is locked, so its types hold.
  if (change.kinds !== undefined) {
    // Decided by the person's keys alone: ctx.shows also says no to a request with no Sec-Fetch-Site, which would let the save through.
    const shows = sightOf(ctx.principal.permissions);
    const sees = (kinds: typeof change.kinds & {}) => shows('whole', kinds.map((k) => CONTACT_KEYS[k]));
    if (!sees(answer(now).kinds) && sees(change.kinds)) {
      const message = 'You can’t see this party’s contact details, so you can’t add this type. Ask someone who can see them. Don’t add the party a second time.';
      throw new AppError('contacts_hidden', message, [{ path: ['kinds'], code: 'contacts_hidden', message }]);
    }
  }
  const issues = partyTaxIssues({ gstin: change.gstin === undefined ? now.gstin : change.gstin, pan: change.pan === undefined ? now.pan : change.pan,
    stateCode: change.stateCode ?? now.stateCode, composition: change.composition ?? now.composition, overseas: change.overseas ?? now.overseas,
    kinds: change.kinds ?? answer(now).kinds,
    country: change.country === undefined ? now.country : change.country, currency: change.currency === undefined ? now.currency : change.currency,
    // The shipping address as it will be: a field left out stays as it is.
    ...Object.fromEntries((['shipAddressLine1', 'shipAddressLine2', 'shipCity', 'shipPincode', 'shipStateCode'] as const)
      .map((k) => [k, change[k] === undefined ? now[k] : change[k]])) });
  if (issues.length > 0) throw new AppError('invalid_input', 'Check the party’s GSTIN, PAN and state', issues);
  const fields = { ...stored(own(change)), ...flags(change.kinds), ...(change.active === undefined ? {} : { active: change.active }) };
  if (Object.keys(fields).length > 0) await gstinOnce(tx.update(parties).set(fields).where(eq(parties.id, id)));
  return {};
}

/** PUT /parties/:id/credit (parties:manage): the reason was kept by the handler before this runs. */
export async function setCreditTerms(ctx: Ctx, { id, creditDays, creditLimit, accountManager }: In<typeof setPartyCredit>):
  Promise<Out<typeof setPartyCredit>> {
  // The route checks this key; a caller from another library is checked here too, so credit terms need it either way.
  // So does the account manager, who then sees what the party owes at `own` (the architect on RAD-119).
  if (!ctx.can('parties:manage')) throw new AppError('forbidden', 'You can’t set credit terms. Ask an admin if you need to.');
  // A system party is refused before anything is written (backend on #304).
  const now = await found(accountsTx(ctx).select({ systemKey: parties.systemKey }).from(parties).where(eq(parties.id, id)).limit(1)
    .for('no key update'), 'There is no such party');
  if (now.systemKey !== null) throw systemParty();
  await accountsTx(ctx).update(parties).set({ creditDays, creditLimit }).where(eq(parties.id, id));
  if (accountManager !== undefined) await setPartyManager(ctx, id, accountManager);
  return {};
}

/**
 * ADR-006 §1's step 3: the party whose credit a sale checks, held `FOR NO KEY UPDATE` after the stage has locked its own
 * documents and before checkSale, so two sales to one party take turns at the credit check (ADR-007 §9) instead of
 * both passing on the same balance. `NO KEY`, so inserts that reference the party by foreign key (`KEY SHARE`) don't
 * wait on it. A party that isn't there answers not_found.
 */
export async function holdParty(ctx: Ctx, partyId: string): Promise<void> {
  await found(accountsTx(ctx).select({ id: parties.id }).from(parties).where(eq(parties.id, partyId)).limit(1).for('no key update'),
    'There is no such party');
}

/** Whether the party is a franchisee, as it stands today (D-054). */
export async function isFranchisee(ctx: Ctx, id: string): Promise<boolean> {
  const [row] = await accountsTx(ctx).select({ franchisee: parties.franchisee }).from(parties).where(eq(parties.id, id));
  return row?.franchisee === true;
}

/** The names of these parties, by id, for another library's screen (a batch's supplier on lib-stock's on-hand read).
 * A name isn't personal data, and an id it doesn't know is left out. It checks no key: a caller answers for showing
 * them, by its own route's key (stock:read for the on-hand read), and passes only ids its answer already holds. */
export async function partyNames(ctx: Ctx, ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await accountsTx(ctx).select({ id: parties.id, name: parties.name }).from(parties).where(inArray(parties.id, [...ids]));
  return new Map(rows.map((r) => [r.id, r.name]));
}

