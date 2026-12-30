'use client';
// A new or edit form is for someone who may save it (RAD-277): anyone else is told before filling it in, not after.
import type { Contract } from '@radcore/lib-common';
import type { ReactNode } from 'react';
import { HomeLink, PageState } from '../../components/ui/page-state.tsx';
import { useMe } from '../../components/shell/session-provider.tsx';
import { t } from '../../lib/i18n/index.ts';

/** `by` is the contract the form saves with, so the screen asks for the right the server checks. */
export function MaySave({ by, children }: { by: Pick<Contract, 'perm'>; children: ReactNode }) {
  const { permissions } = useMe();
  return by.perm === null || permissions.includes(by.perm) ? children
    : <PageState title={t('state.noAccess')} action={<HomeLink />}><p>{t('state.noSave')}</p></PageState>;
}
