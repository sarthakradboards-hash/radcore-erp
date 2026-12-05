'use client';
// "Turn on phone alerts" (RAD-182): this device gets the new-job push. The browser asks its own permission; the server
// holds the key and the rules. Shown only where the browser can push and the server has a key.
import { getPushKey, removePushSubscription, savePushSubscription } from '@radcore/lib-platform/contract';
import { useEffect, useState } from 'react';
import { useApiMutation, useApiQuery } from '../../lib/api/query.ts';
import { t } from '../../lib/i18n/index.ts';
import { later } from '../ui/live-region.tsx';

const canPush = () => typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const keyBytes = (b64url: string) => Uint8Array.from(atob(b64url.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

export function PhoneAlerts() {
  const key = useApiQuery(getPushKey, {}, { enabled: canPush() });
  const save = useApiMutation(savePushSubscription);
  const remove = useApiMutation(removePushSubscription);
  const [on, setOn] = useState<boolean | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!canPush()) return;
    void navigator.serviceWorker.getRegistration('/sw.js').then((r) => r?.pushManager.getSubscription()).then((s) => setOn(s != null)).catch(() => setOn(false));
  }, []);
  const publicKey = key.data?.publicKey ?? null;
  if (!canPush() || publicKey === null || on === null) return null;
  async function turnOn(applicationKey: string) {
    setProblem('');
    try {
      if (await Notification.requestPermission() !== 'granted') { setProblem(t('tech.alerts.denied')); return; }
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(applicationKey) })).toJSON();
      await save.submit({ endpoint: sub.endpoint ?? '', p256dh: sub.keys?.['p256dh'] ?? '', auth: sub.keys?.['auth'] ?? '' });
      setOn(true);
      later(t('tech.alerts.on.done'));
    } catch (e) {
      setProblem((e as { code?: string }).code === 'unsupported_push_service' ? t('tech.alerts.unsupported') : t('tech.alerts.failed'));
    }
  }
  async function turnOff() {
    setProblem('');
    try {
      const sub = await (await navigator.serviceWorker.getRegistration('/sw.js'))?.pushManager.getSubscription();
      if (sub) {
        await remove.submit({ endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
      setOn(false);
      later(t('tech.alerts.off.done'));
    } catch {
      setProblem(t('tech.alerts.failed'));
    }
  }
  return (
    <p>
      <button type="button" className="kit-button" aria-disabled={busy}
        onClick={() => { if (busy) return; setBusy(true); void (on ? turnOff() : turnOn(publicKey)).finally(() => setBusy(false)); }}>
        {t(on ? 'tech.alerts.off' : 'tech.alerts.on')}
      </button>
      {problem === '' ? null : <span role="alert"> {problem}</span>}
    </p>
  );
}
