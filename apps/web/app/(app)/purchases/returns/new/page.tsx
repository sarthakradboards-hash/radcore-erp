'use client';
// A new supplier return (RAD-143 on RAD-140's createSupplierReturn): saved as a draft, then posted from its page.
import { createSupplierReturn, listSupplierReturns } from '@radcore/lib-purchasing/contract';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ReturnForm } from '../return-form.tsx';
import { blankReturn } from '../return-values.ts';
import { MaySave } from '../../../may-save.tsx';

export default function NewSupplierReturnPage() {
  const router = useRouter();
  const create = useApiMutation(createSupplierReturn, { invalidates: [listSupplierReturns] });
  return (
    <MaySave by={createSupplierReturn}>
      <h1 id="new-return">{t('purchases.return.new.title')}</h1>
      <ReturnForm labelledBy="new-return" initial={blankReturn()} onSubmit={async (v) => {
        const r = await create.submit(v);
        later(t('purchases.return.saved'));
        router.push(`/purchases/returns/${r.id}`);
      }} />
    </MaySave>
  );
}
