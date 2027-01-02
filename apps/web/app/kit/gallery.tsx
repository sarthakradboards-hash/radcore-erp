'use client';
// Fake saves stand in for the API: each answers the way a refusing route does, with the error envelope (ADR-001 §7a).
import { moneyString, pii } from '@radcore/lib-common';
import { useEffect, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { Dialog } from '../../components/ui/dialog/dialog.tsx';
import { Menu } from '../../components/ui/dialog/menu.tsx';
import { ReasonDialog } from '../../components/ui/dialog/reason-dialog.tsx';
import { CheckboxField, CheckboxesField, MaskedField, SelectField, TextAreaField, TextField } from '../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../components/ui/form/form.tsx';
import { Pii } from '../../components/ui/masked.tsx';
import { ApiError } from '../../lib/api-client.ts';

// The phone arrives masked, as a pii() field does for a role without pii:read (RAD-40); the form never sends it.
const party = z.object({ name: z.string().min(1, 'Enter a name'), phone: pii(z.string(), 'last4').optional(),
  email: pii().optional(), limit: moneyString(), city: z.string().min(1, 'Choose a city'), gstRegistered: z.boolean(),
  deals: z.array(z.string()).min(1, 'Choose at least one'),
  note: z.string() });

const refuse = (issues: { path: string[]; message: string }[]) => new ApiError(400, {
  code: 'invalid_input', message: 'Some of what was sent needs correcting', requestId: 'kit',
  issues: issues.map((i) => ({ ...i, code: 'custom' })),
});

export function Gallery({ children }: { children: ReactNode }) {
  const [sent, setSent] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  // The cities arrive after the form, as a fetched list does: the value it started with must still show.
  const [cities, setCities] = useState<string[]>([]);
  useEffect(() => { const timer = setTimeout(() => setCities(['Pune', 'Nagpur', 'Indore', 'Surat']), 150); return () => clearTimeout(timer); }, []);

  return (
    <main>
      <h1>UI kit</h1>

      <h2 id="party-form">Edit party</h2>
      <p>The name &quot;Taken&quot; is refused on the field, &quot;Elsewhere&quot; on a field not on screen, and
        &quot;Again&quot; as a save already made.</p>
      <Form aria-labelledby="party-form" schema={party}
        defaultValues={{ name: 'Asha Traders', phone: { masked: '••••••3210' }, email: 'asha@example.com', limit: '50000.00', city: 'Pune', gstRegistered: false, deals: ['Retail'], note: '' }}
        onSubmit={async (values) => {
          if (values.name === 'Taken') throw refuse([{ path: ['name'], message: 'Another party has this name' }]);
          if (values.name === 'Elsewhere') throw refuse([{ path: ['gstin'], message: 'The GSTIN is not valid' }]);
          if (values.name === 'Again') {
            throw new ApiError(409, { code: 'idempotency_mismatch', message: 'Key reused', issues: [], requestId: 'kit' });
          }
          setSent(JSON.stringify(values));
        }}>
        <TextField name="name" label="Name" autoComplete="off" />
        <MaskedField name="phone" label="Phone" />
        <MaskedField name="email" label="Email" hint="Shown to you; changed on the person's own page." />
        <TextField name="limit" label="Credit limit (₹)" inputMode="decimal" />
        <SelectField name="city" label="City" placeholder="Choose a city"
          options={cities.map((c) => ({ value: c, label: c }))} />
        <CheckboxField name="gstRegistered" label="GST registered" hint="Tick if the party has a GSTIN." />
        <CheckboxesField name="deals" label="Deals in" options={['Retail', 'Wholesale', 'Online'].map((d) => ({ value: d, label: d }))} />
        <TextAreaField name="note" label="Note" />
        <SubmitButton>Save party</SubmitButton>
      </Form>
      <p>Last sent: <output aria-label="Last sent">{sent}</output></p>

      <h2 id="masked">Masked values</h2>
      <dl aria-label="Masked values">
        <dt>Email</dt><dd><Pii value={{ masked: '••••••' }} /></dd>
        <dt>PAN</dt><dd><Pii value={{ masked: '••••••234F' }} /></dd>
        <dt>City</dt><dd><Pii value="Pune" /></dd>
      </dl>

      <h2 id="actions">Actions</h2>
      <Menu label="Actions for INV-0042" items={[
        { label: 'Cancel invoice', onSelect: () => setCancelling(true) },
        { label: 'Archive', onSelect: () => undefined, disabled: true },
        { label: 'Sign out (test)', onSelect: () => setSignedOut(true) },
      ]} />
      <Menu label="Go to" items={[
        { label: 'Actions', href: '#actions', current: true },
        { label: 'Masked values', href: '#masked' },
      ]} />
      <ReasonDialog open={cancelling} onOpenChange={setCancelling} title="Cancel invoice INV-0042"
        action="Cancel invoice" done="Invoice cancelled"
        onConfirm={async (reason) => {
          if (reason === 'short') throw refuse([{ path: ['reason'], message: 'Give at least 10 characters' }]);
          setSent(JSON.stringify({ id: 'INV-0042', reason }));
        }} />
      <Dialog open={signedOut} onOpenChange={setSignedOut} title="You are signed out" dismissible={false}
        description="Sign in again to carry on. Nothing you typed is lost.">
        <button type="button" className="kit-button kit-button-primary" onClick={() => setSignedOut(false)}>Sign in again</button>
      </Dialog>
      {children}
    </main>
  );
}
