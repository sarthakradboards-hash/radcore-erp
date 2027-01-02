'use client';
// The counter's product tiles (RAD-227): the items on sale as pictures with their names, narrowed by a category or a search, and a scan
// box: a barcode scanner types the code and presses Enter, which adds the item at once. A tile has no price: a price is read per item
// and per customer (prices:read), which one call per tile would make slow, so the ticket shows the rate once an item is on it.
import { listItemCategories, listItems } from '@radcore/lib-stock/contract';
import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import { later } from '../../../../components/ui/live-region.tsx';
import { callContract } from '../../../../lib/api-client.ts';
import { useApiList, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { useDebounced } from './quick-bill-extras.tsx';

export type Tile = { id: string; name: string; serialised: boolean };

/** A product with no picture gets its initials on a colour of its own. */
const initials = (name: string) => name.split(/\s+/).slice(0, 2).map((w) => w.charAt(0)).join('').toUpperCase();
const tint = (id: string) => String((id.charCodeAt(id.length - 1) % 3) + 1);

export function Tiles({ onPick, picked, focus = false }: { onPick: (item: Tile) => void; picked: ReadonlyMap<string, string>; focus?: boolean }) {
  const [text, setText] = useState('');
  const [category, setCategory] = useState('');
  const [note, setNote] = useState('');
  const search = useDebounced(text.trim(), 300);
  const categories = useApiQuery(listItemCategories, {}).data?.categories ?? [];
  const list = useApiList(listItems, { filter: { active: true, ...(search === '' ? {} : { search }), ...(category === '' ? {} : { categoryId: category }) } }, { limit: 24 });
  // Enter in the box: the item whose barcode or SKU is exactly the code (any case for the SKU). The only other way in is a typed name: the one
  // tile left on screen, its name (not its code) holding the text, and Enter after a pause, which no scanner makes. A part of a code never
  // adds: a wrong item on a bill is worse than a click. Never submits the bill behind it.
  // A scanner can send the next code before the last lookup is back: the box is emptied at once and the lookups run one after the other,
  // so every scan counts, in order, a repeated code too.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pick = useRef(onPick);
  const box = useRef<HTMLInputElement>(null);
  const typedAt = useRef(0);
  const [restored, setRestored] = useState(0);
  useEffect(() => { if (restored > 0) box.current?.select(); }, [restored]);
  useEffect(() => { if (focus) box.current?.focus({ preventScroll: true }); }, [focus]);
  // Pictures that didn't load: their tile shows the initials instead of a broken image.
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => { pick.current = onPick; }); // the latest, for a lookup that finishes after the screen has drawn again
  const add = (hit: Tile) => {
    setNote('');
    pick.current(hit);
    later(t('sales.quick.scan.added', { name: hit.name }));
  };
  const scan = (at: number) => {
    const code = text.trim();
    if (code === '') return;
    const only = search === code && !list.isPending && list.items.length === 1 && !list.hasNextPage && at - typedAt.current > 100 ? list.items[0] : undefined;
    const holds = (s: string | null) => s?.toLowerCase().includes(code.toLowerCase()) === true;
    const seen = only !== undefined && holds(only.name) && !holds(only.sku) && !holds(only.barcode) ? only : undefined;
    setText('');
    queue.current = queue.current.then(() => (seen === undefined ? lookup(code) : add(seen)));
  };
  const lookup = async (code: string) => {
    try {
      const found = (await callContract(listItems, { filter: { search: code }, limit: 5 })).items;
      const hit = found.find((i) => i.barcode === code || i.sku.toLowerCase() === code.toLowerCase());
      // No exact match: the code goes back in the box (if nothing newer is there) and is selected, so its matches show as tiles and the
      // next scan types over it instead of after it.
      if (hit === undefined) {
        if (box.current?.value === '') { setText(code); setRestored((n) => n + 1); }
        setNote(t('sales.quick.scan.none', { code }));
        return;
      }
      if (!hit.active) { setNote(t('sales.quick.scan.off', { name: hit.name })); return; }
      add(hit);
    } catch {
      setNote(t('sales.quick.scan.err'));
    }
  };
  return (
    <section aria-labelledby="quick-tiles">
      <h2 id="quick-tiles" className="visually-hidden">{t('sales.quick.tiles')}</h2>
      <div className="bill-search">
        <div className="kit-field">
          <label htmlFor="quick-search" className="visually-hidden">{t('sales.quick.tiles.search')}</label>
          <input id="quick-search" ref={box} type="search" placeholder={t('sales.quick.tiles.placeholder')} title={t('sales.quick.tiles.hint')} value={text} onChange={(e) => { typedAt.current = e.timeStamp; setText(e.target.value); }} autoComplete="off" aria-describedby="quick-scan-hint"
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); scan(e.timeStamp); } }} />
        </div>
        <div className="kit-field">
          <label htmlFor="quick-category" className="visually-hidden">{t('sales.quick.tiles.category')}</label>
          <select id="quick-category" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">{t('sales.quick.tiles.category.all')}</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
      </div>
      <p id="quick-scan-hint" className="visually-hidden">{t('sales.quick.tiles.hint')}</p>
      {note === '' ? null : <p role="alert" className="kit-form-alert">{note}</p>}
      {/* Past all the tiles, by keyboard. */}
      <a className="quick-skip" href="#quick-ticket">{t('sales.quick.tiles.skip')}</a>
      {list.pages.length === 0 && list.error !== null ? (
        <p role="alert" className="kit-form-alert">{t('sales.quick.tiles.err')} <button type="button" className="kit-button" onClick={list.refetch}>{t('error.retry')}</button></p>
      ) : list.isPending ? <p>{t('loading')}</p> : list.items.length === 0 ? <p>{t('sales.quick.tiles.none')}</p> : (
        <ul className="quick-tiles">
          {list.items.map((i) => {
            const picture = broken.has(i.id) ? null : i.pictures[0]?.url ?? null;
            return (
              <li key={i.id}>
                <button type="button" className="quick-tile" data-picked={picked.has(i.id) || undefined} onClick={() => onPick(i)}>
                  {/* Decorative: the button's own text names the item. */}
                  {picture === null ? <span className="quick-thumb" data-tint={tint(i.id)} aria-hidden="true">{initials(i.name)}</span>
                    : <Image src={picture} alt="" width={240} height={160} unoptimized onError={() => setBroken((b) => new Set(b).add(i.id))} />}
                  {picked.has(i.id) ? <span className="quick-n" aria-hidden="true">{picked.get(i.id)}</span> : null}
                  <span>{i.name}</span>
                  <span className="kit-field-hint">{i.sku}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {list.hasNextPage ? <button type="button" className="kit-button" disabled={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>{t('kit.table.more')}</button> : null}
    </section>
  );
}
