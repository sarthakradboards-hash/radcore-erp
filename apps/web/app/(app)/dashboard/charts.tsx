// The dashboard's charts (RAD-176), drawn as plain SVG: no chart library (ADR-003). Every figure is the server's, as
// a decimal string; the drawing only turns them into lengths. The picture is hidden from screen readers, and each chart
// has a table of the same figures for them instead (visually hidden), so nothing is told by the picture alone.
import { dec, formatDate, formatMoney, type Decimal } from '@radcore/lib-common';
import type { ReactNode } from 'react';

/** 1 to 4: the --chart-n colour a series or slice takes. */
export type Tone = 1 | 2 | 3 | 4;
export type Series = { name: string; tone: Tone; values: readonly string[] };

const W = 600;
const H = 220;
const TOP = 12;
const BOTTOM = 190;
const LEFT = 8;
const RIGHT = W - 8;

/** Which names a phone leaves out. It draws the picture small, so its names are drawn bigger (28 of the 600 across, about
 * 12px), and where `slot` can't hold one, only every second (or third, ...) is shown, never a smaller one. One that would
 * stand past an end of the drawing is left out too; `first` is where the first name is centred (RAD-278). */
function crowded(names: readonly string[], slot: number, first: number): (i: number) => true | undefined {
  const wide = Math.max(0, ...names.map((n) => n.length)) * 15;
  const every = Math.max(1, Math.ceil((wide + 6) / slot));
  const lo = Math.max(0, Math.ceil((wide / 2 - first) / slot));
  const hi = names.length - 1 - lo; // the two ends have the same room
  const from = lo + Math.floor((Math.max(0, hi - lo) % every) / 2); // as far in from one end as from the other
  return (i) => (i >= lo && i <= hi && (i - from) % every === 0 ? undefined : true);
}

const MONTH = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });
/** Dates as an axis writes them, "9 Nov", with the year on those outside the first one's year (RAD-278). */
const shortDates = (dates: readonly string[]) => dates.map((d) => `${Number(d.slice(8))} ${MONTH.format(new Date(`${d}T00:00:00Z`))}${
  d.slice(0, 4) === dates[0]!.slice(0, 4) ? '' : ` ${d.slice(2, 4)}`}`);

/** The value scale over [low, high], always taking in 0, so a bar starts at the axis. */
function scale(values: readonly string[]) {
  let low: Decimal = dec('0');
  let high: Decimal = dec('0');
  for (const v of values) {
    const d = dec(v);
    if (d.lessThan(low)) low = d;
    if (d.greaterThan(high)) high = d;
  }
  const span = high.minus(low);
  const y = (v: string | Decimal): number =>
    span.isZero() ? BOTTOM : BOTTOM - dec(v).minus(low).div(span).times(BOTTOM - TOP).toNumber();
  return { y, zero: y('0') };
}

function Legend({ items }: { items: readonly { name: string; tone: Tone }[] }) {
  return (
    <ul className="dash-legend" aria-hidden="true">
      {items.map((i) => <li key={i.name}><span className={`dash-swatch dash-tone-${i.tone}`} />{i.name}</li>)}
    </ul>
  );
}

/** The same figures as a table, for screen readers. */
function DataTable({ caption, head, rows }: { caption: string; head: readonly string[]; rows: readonly (readonly string[])[] }) {
  return (
    // In a div: a table ignores the 1px box, so it would widen the page.
    <div className="visually-hidden">
      <table>
        <caption>{caption}</caption>
        <thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r[0]}>{r.map((c, i) => (i === 0 ? <th key={i} scope="row">{c}</th> : <td key={i}>{c}</td>))}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

export function ChartCard({ title, children, wide = false }: { title: string; children: ReactNode; wide?: boolean }) {
  return (
    <figure className="dash-card dash-chart" data-wide={wide || undefined}>
      <figcaption className="dash-chart-title">{title}</figcaption>
      {children}
    </figure>
  );
}

/** Grouped bars: one group per category, one bar per series. */
export function Bars({ caption, categoryHead, categories, series, narrow = false, dates = false, format = formatMoney }: {
  caption: string; categoryHead: string; categories: readonly string[]; series: readonly Series[];
  /** How a figure is written in the table: money by default, or a count's own. */ format?: (value: string) => string;
  /** Drawn half as wide, so its labels stay readable in a one-column card. */ narrow?: boolean;
  /** The categories are YYYY-MM-DD: short on the axis, in full in the tooltip and the table. */ dates?: boolean;
}) {
  const { y, zero } = scale(series.flatMap((s) => s.values));
  const right = narrow ? W / 2 - LEFT : RIGHT;
  const slot = (right - LEFT) / categories.length;
  const bar = Math.min(28, (slot * 0.7) / series.length);
  const full = dates ? categories.map(formatDate) : categories;
  const names = dates ? shortDates(categories) : categories;
  // A narrow chart is already drawn near its own size on a phone, with names that fit.
  const out = narrow ? () => undefined : crowded(names, slot, LEFT + slot / 2);
  return (
    <>
      <Legend items={series} />
      <svg className={narrow ? 'dash-svg' : 'dash-svg dash-phone'} viewBox={`0 0 ${right + LEFT} ${H}`} aria-hidden="true" focusable="false">
        <line className="dash-axis" x1={LEFT} x2={right} y1={zero} y2={zero} />
        {categories.map((c, i) => {
          const x0 = LEFT + slot * i + (slot - bar * series.length) / 2;
          return (
            <g key={c}>
              {dates ? <title>{full[i]}</title> : null}
              {series.map((s, j) => {
                const v = y(s.values[i] ?? '0');
                return <rect key={s.name} className={`dash-tone-${s.tone}`} x={x0 + j * bar} width={bar - 3}
                  y={Math.min(v, zero)} height={Math.abs(zero - v)} rx="4" />;
              })}
              <text className="dash-tick" x={LEFT + slot * i + slot / 2} y={H - 6} textAnchor="middle" data-crowded={out(i)}>{names[i]}</text>
            </g>
          );
        })}
      </svg>
      <DataTable caption={caption} head={[categoryHead, ...series.map((s) => s.name)]}
        rows={full.map((c, i) => [c, ...series.map((s) => format(s.values[i] ?? '0'))])} />
    </>
  );
}

/** A smooth area over the categories, for one series that may go below zero (a loss). */
export function Area({ caption, categoryHead, categories, series }: {
  caption: string; categoryHead: string; categories: readonly string[]; series: Series;
}) {
  const { y, zero } = scale(series.values);
  const step = categories.length > 1 ? (RIGHT - LEFT - 80) / (categories.length - 1) : 0;
  const pts = categories.map((_, i) => [LEFT + 40 + step * i, y(series.values[i] ?? '0')] as const);
  const line = pts.map(([x, py], i) => {
    if (i === 0) return `M${x},${py}`;
    const [px, ppy] = pts[i - 1]!;
    const mid = (px + x) / 2;
    return `C${mid},${ppy} ${mid},${py} ${x},${py}`;
  }).join(' ');
  const out = crowded(categories, step || RIGHT - LEFT, LEFT + 40); // 40 in: a month's name fits
  const first = pts[0];
  const last = pts.at(-1);
  return (
    <>
      <svg className="dash-svg dash-phone" viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false">
        <line className="dash-axis" x1={LEFT} x2={RIGHT} y1={zero} y2={zero} />
        {first !== undefined && last !== undefined ? (
          <>
            <path className={`dash-area dash-tone-${series.tone}`} d={`${line} L${last[0]},${zero} L${first[0]},${zero} Z`} />
            <path className={`dash-line dash-stroke-${series.tone}`} d={line} />
          </>
        ) : null}
        {pts.map(([x, py], i) => <circle key={categories[i]} className={`dash-dot dash-stroke-${series.tone}`} cx={x} cy={py} r="4" />)}
        {categories.map((c, i) => <text key={c} className="dash-tick" x={pts[i]![0]} y={H - 6} textAnchor="middle" data-crowded={out(i)}>{c}</text>)}
      </svg>
      <DataTable caption={caption} head={[categoryHead, series.name]}
        rows={categories.map((c, i) => [c, formatMoney(series.values[i] ?? '0')])} />
    </>
  );
}

/** One horizontal bar per row, its parts stacked; parts below zero aren't drawn, but the table has every figure. */
export function StackedBars({ caption, rowHead, parts, rows, extra, format = formatMoney }: {
  caption: string; rowHead: string; parts: readonly { name: string; tone: Tone }[];
  rows: readonly { name: string; values: readonly string[]; extra: readonly string[] }[];
  extra: readonly string[]; format?: (value: string) => string;
}) {
  const drawn = (v: string) => (dec(v).isNegative() ? dec('0') : dec(v));
  const totals = rows.map((r) => r.values.reduce((s, v) => s.plus(drawn(v)), dec('0')));
  const most = totals.reduce((m, v) => (v.greaterThan(m) ? v : m), dec('0'));
  // In percent of the card, with no viewBox: a wide card draws longer bars, never taller ones or bigger names (RAD-278).
  const width = (v: string) => (most.isZero() ? 0 : drawn(v).div(most).times(100).toNumber());
  const rowH = 30;
  const height = rows.length * (rowH + 30);
  return (
    <>
      <Legend items={parts} />
      <svg className="dash-bars" width="100%" height={height} aria-hidden="true" focusable="false">
        {rows.map((r, i) => {
          let x = 0;
          const top = i * (rowH + 30) + 20;
          return (
            <g key={r.name}>
              <text className="dash-tick" x="0" y={top - 6}>{r.name}</text>
              {r.values.map((v, j) => {
                const w = width(v);
                const at = x;
                x += w;
                return w > 0 ? <rect key={j} className={`dash-tone-${parts[j]!.tone}`} x={`${at}%`} y={top} width={`${w}%`} height={rowH} /> : null;
              })}
            </g>
          );
        })}
      </svg>
      <DataTable caption={caption} head={[rowHead, ...parts.map((p) => p.name), ...extra]}
        rows={rows.map((r) => [r.name, ...r.values.map((v) => format(v)), ...r.extra.map((v) => format(v))])} />
    </>
  );
}

/** A donut of shares of a whole; `share` is each slice's percentage as the screen words it. */
export function Donut({ caption, nameHead, valueHead, shareHead, slices, centre, format = formatMoney }: {
  caption: string; nameHead: string; valueHead: string; shareHead: string; centre: string;
  /** How a slice's value is written: money by default, or a count's own. */ format?: (value: string) => string;
  slices: readonly { name: string; value: string; tone: Tone }[];
}) {
  const positive = slices.map((s) => (dec(s.value).isNegative() ? dec('0') : dec(s.value)));
  const whole = positive.reduce((a, b) => a.plus(b), dec('0'));
  const R = 70;
  const C = 2 * Math.PI * R;
  const lens = positive.map((d) => (whole.isZero() ? 0 : d.div(whole).times(C).toNumber()));
  const starts = lens.map((_, i) => lens.slice(0, i).reduce((a, b) => a + b, 0));
  const share = (d: Decimal) => (whole.isZero() ? '0' : d.div(whole).times(100).toFixed(1));
  return (
    <div className={slices.length > 8 ? 'dash-donut dash-donut-many' : 'dash-donut'}>
      <svg viewBox="0 0 200 200" width="180" height="180" aria-hidden="true" focusable="false">
        <circle className="dash-ring" cx="100" cy="100" r={R} />
        {slices.map((s, i) => (
          <circle key={s.name} className={`dash-slice dash-stroke-${s.tone}`} cx="100" cy="100" r={R}
            strokeDasharray={`${lens[i]} ${C}`} strokeDashoffset={-starts[i]!} transform="rotate(-90 100 100)" />
        ))}
        {/* A long total is squeezed to the hole of the ring (114 wide). */}
        <text className="dash-centre" x="100" y="106" textAnchor="middle" {...(centre.length > 11 ? { textLength: 104, lengthAdjust: 'spacingAndGlyphs' } : {})}>{centre}</text>
      </svg>
      <ul className="dash-legend dash-legend-list" aria-hidden="true">
        {slices.map((s, i) => (
          <li key={s.name}><span className="dash-name"><span className={`dash-swatch dash-tone-${s.tone}`} />{s.name}</span>
            <b>{format(s.value)} · {share(positive[i]!)}%</b></li>
        ))}
      </ul>
      <DataTable caption={caption} head={[nameHead, valueHead, shareHead]}
        rows={slices.map((s, i) => [s.name, format(s.value), `${share(positive[i]!)}%`])} />
    </div>
  );
}
