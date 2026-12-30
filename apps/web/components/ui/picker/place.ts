// Where a picker's list goes (RAD-277): it lies over the page, in the top layer, so it neither pushes what is below nor is
// clipped by a dialog's or a table's scroll box.
const GAP = 4;
const TALLEST = 320;
/** Two rows: a list is never squeezed to less. */
const SHORTEST = 88;

/** Under the box, or over it when there is too little room below and more above. `head` and `foot` are the ends of the
 * part of the screen a person can see the list in. */
export function listSide(box: { top: number; bottom: number }, head: number, foot: number, content: number) {
  const below = foot - box.bottom - GAP;
  const above = box.top - head - GAP;
  const up = below < Math.min(content, TALLEST) && above > below;
  return { up, height: Math.max(Math.min(up ? above : below, TALLEST), SHORTEST) };
}

export function placeList(box: HTMLElement, list: HTMLElement) {
  const at = box.getBoundingClientRect();
  const page = document.documentElement;
  // A bar held at the foot of the screen, or the header, is not covered. A dialog lies over the header.
  let foot = window.visualViewport?.height ?? page.clientHeight;
  for (const bar of document.querySelectorAll('.kit-form-foot, .kit-save-bar, .kit-actions')) {
    const r = bar.getBoundingClientRect();
    if (r.height > 0 && r.top >= at.bottom && r.top < foot && getComputedStyle(bar).position === 'sticky') foot = r.top;
  }
  const head = box.closest('[role="dialog"]') === null ? Math.max(0, document.querySelector('.shell-header')?.getBoundingClientRect().bottom ?? 0) : 0;
  const { up, height } = listSide(at, head, foot, list.scrollHeight);
  const width = Math.min(Math.max(at.width, 256), page.clientWidth - 16);
  // Set through the style object, which the page's rules allow; a style attribute they refuse.
  Object.assign(list.style, {
    inlineSize: `${width}px`,
    maxBlockSize: `${height}px`,
    left: `${Math.min(Math.max(at.left, 8), page.clientWidth - 8 - width)}px`,
    top: up ? 'auto' : `${at.bottom + GAP}px`,
    bottom: up ? `${page.clientHeight - at.top + GAP}px` : 'auto',
  });
}
