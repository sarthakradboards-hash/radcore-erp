'use client';
// The stores dashboard (RAD-211): stock value now and by place (cost:read, as the valuation masks it without), and the
// first positions on hand, quantities for everyone who reads stock. No purchase amount is read here.
import { listLocations, listStockOnHand, stockValuationContract } from '@radcore/lib-stock/contract';
import { asQuantity, dec, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import Link from 'next/link';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { Pii } from '../../../../components/ui/masked.tsx';
import { useApiQueries, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ChartCard, Donut, type Tone } from '../charts.tsx';
import { Card, Failed, Gate, Note, Opens, Tabs } from '../parts.tsx';
import '../dashboard.css';
import { StackBox } from '../../../../components/ui/table/table.tsx';

const TONES: readonly Tone[] = [1, 2, 3, 4];
const STOCK = { limit: 1, filter: {} };

function StockFigure() {
  const total = useApiQuery(stockValuationContract, STOCK);
  return (
    <Card tint={4} label={t('dash.stockValue')}>
      {total.error !== null ? <Failed /> : typeof total.data?.totals.value === 'string'
        ? <p className="dash-kpi-value"><Opens href={`/accounts/reports/stock-valuation?asAt=${indiaDate(new Date())}`}>{formatMoney(total.data.totals.value)}</Opens></p> : null}
      <Note>{t('dash.asAt', { date: formatDate(indiaDate(new Date())) })}</Note>
    </Card>
  );
}

/** Stock value by place: one valuation read per active place, each total the server's. */
function StockChart() {
  const total = useApiQuery(stockValuationContract, STOCK);
  const places = useApiQuery(listLocations, { limit: 20, filter: { status: 'active' } });
  const items = places.data?.items ?? [];
  const byPlace = useApiQueries(stockValuationContract, items.map((p) => ({ limit: 1, filter: { locationId: p.id } })), { enabled: items.length > 0 });
  const slices = items.map((p, i) => ({ name: p.name, value: byPlace[i]?.data?.totals.value, tone: TONES[i % TONES.length]! }))
    .filter((s): s is { name: string; value: string; tone: Tone } => typeof s.value === 'string' && !dec(s.value).isZero());
  // Places past the first 20, and any the list leaves out, are the difference from the total.
  const rest = dec(typeof total.data?.totals.value === 'string' ? total.data.totals.value : '0').minus(slices.reduce((a, s) => a.plus(dec(s.value)), dec('0')));
  return (
    <ChartCard title={t('dash.stockByPlace')}>
      {total.error !== null || places.error !== null || byPlace.some((q) => q.error !== null) ? <Failed />
        : places.data === undefined || byPlace.some((q) => q.data === undefined) || typeof total.data?.totals.value !== 'string' ? null : (
          <Donut caption={t('dash.stockByPlace')} nameHead={t('dash.place')} valueHead={t('dash.value')} shareHead={t('dash.share')}
            centre={formatMoney(total.data.totals.value)} slices={rest.isPositive() && !rest.isZero() ? [...slices, { name: t('dash.otherPlaces'), value: rest.toFixed(2), tone: TONES[slices.length % TONES.length]! }] : slices} />
        )}
    </ChartCard>
  );
}

/** The first positions on hand, by SKU: what the stock list shows, its value masked without cost:read. */
function Positions() {
  const q = useApiQuery(listStockOnHand, { filter: {}, limit: 10 });
  return (
    <section aria-labelledby="dash-pos-h" className="dash-card">
      <h2 id="dash-pos-h">{t('dash.positions')}</h2>
      {q.error !== null ? <Failed /> : q.data === undefined ? null : (
        <StackBox stack><div className="kit-table-scroll" role="group" aria-labelledby="dash-pos-h" tabIndex={0}><table>
          <thead><tr><th scope="col">{t('dash.item')}</th><th scope="col">{t('dash.place')}</th><th scope="col">{t('dash.qty')}</th><th scope="col">{t('dash.value')}</th></tr></thead>
          <tbody>{q.data.items.map((r) => (
            <tr key={`${r.sku}/${r.locationId}`}><th scope="row">{r.sku} {r.name}</th><td data-label={t('dash.place')}>{r.locationName}</td><td data-label={t('dash.qty')}>{asQuantity(r.qty)} {r.unit}</td>
              <td data-label={t('dash.value')}><Pii value={typeof r.value === 'string' ? formatMoney(r.value) : r.value} /></td></tr>
          ))}</tbody>
        </table></div></StackBox>
      )}
      <p><Link href="/stock/on-hand">{t('dash.allPositions')}</Link></p>
    </section>
  );
}

export default function StoresDashboardPage() {
  return <Gate perm="stock:read"><StoresDashboard /></Gate>;
}

function StoresDashboard() {
  const { permissions } = useMe();
  const has = (key: string) => permissions.includes(key);
  const today = indiaDate(new Date());
  const value = has('reports:read') && has('cost:read');
  return (
    <div className="dash">
      <div>
        <h1>{t('dash.title')}</h1>
        <p className="dash-lede">{t('dash.storesLede', { date: formatDate(today) })}</p>
        <Tabs />
      </div>
      {value ? <section aria-label={t('dash.figures')} className="dash-kpis"><StockFigure /></section> : null}
      <section aria-label={t('dash.charts')} className="dash-charts">
        {value && has('locations:read') ? <StockChart /> : null}
        <Positions />
      </section>
    </div>
  );
}
