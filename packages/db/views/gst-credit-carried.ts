// The credit each filed 3B carried forward (M5-06, RAD-155; ADR-010 §7): 6.1's credit left after the set-off, as the
// live filing's snapshot keeps it (RAD-164 settles from that snapshot). The next month's 3B starts from the latest one
// before it, found through its filing row whatever day it was filed, so a month filed late still passes its credit on
// and none is spent twice. lib-gst reads it here, never lib-accounts' table (§1).
import { sql } from 'drizzle-orm';
import { date, numeric } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vGstCreditCarried = radcore.view('gst_credit_carried', {
  month: date({ mode: 'string' }),
  igst: numeric(),
  cgst: numeric(),
  sgst: numeric(),
  cess: numeric(),
}).as(sql`select month, (snapshot #>> '{gstr3b,t61,carried,igst}')::numeric as igst, (snapshot #>> '{gstr3b,t61,carried,cgst}')::numeric as cgst,
    (snapshot #>> '{gstr3b,t61,carried,sgst}')::numeric as sgst, (snapshot #>> '{gstr3b,t61,carried,cess}')::numeric as cess
  from radcore.gst_filings where return = 'gstr3b' and undone_at is null and snapshot ? 'gstr3b'`);
