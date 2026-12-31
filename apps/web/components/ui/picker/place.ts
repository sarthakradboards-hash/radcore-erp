// Where a picker's list goes (RAD-277): it lies over the page, in the top layer, so it neither pushes what is below nor is
// clipped by a dialog's or a table's scroll box.
const GAP = 4;
const TALLEST = 320;
/** Two rows: what a list keeps in view even when its box is under a bar or scrolled out of sight. */
const ROOM = 88;

/** Under the box, or over it when there is too little room below and more above. `head` and `foot` are the ends of the
 * part of the screen a person can see; `edge` is the list's top when it goes down and its bottom when it goes up, always
 * between them, so the first choice is in view. */
export function listSide(box: { top: number; bottom: number }, head: number, foot: number, content: number) {
  const below = foot - box.bottom - GAP;
  const above = box.top - head - GAP;
  const up = below < Math.min(content, TALLEST) && above > below;
  const room = Math.min(content, ROOM);
  const edge = up ? Math.min(foot, Math.max(box.top - GAP, head + room)) : Math.max(head, Math.min(box.bottom + GAP, foot - room));
  return { up, edge, height: Math.min(up ? edge - head : foot - edge, TALLEST) };
}

export function placeList(box: HTMLElement, list: HTMLElement) {
  const at = box.getBoundingClientRect();
  // A list going down starts under the refusal's message, which has to stay readable (RAD-277).
  const said = box.closest('.kit-picker')?.querySelector(':scope > .kit-field-error');
  const under = { top: at.top, bottom: Math.max(at.bottom, said?.getBoundingClientRect().bottom ?? 0) };
  const page = document.documentElement;
  // The visible part: a phone's keyboard shortens it, and an iPhone also moves it down without the window changing.
  const seen = window.visualViewport;
  const top = seen?.offsetTop ?? 0;
  let foot = top + (seen?.height ?? page.clientHeight);
  // A bar held at the foot of the screen, or the header, is not covered. A dialog lies over both, so only its own bars count.
  const dialog = box.closest('[role="dialog"]');
  for (const bar of (dialog ?? document).querySelectorAll('.kit-form-foot, .kit-save-bar, .kit-actions')) {
    const r = bar.getBoundingClientRect();
    if (r.height === 0 || r.top < at.bottom || r.top >= foot || r.right <= at.left || r.left >= at.right) continue;
    const held = getComputedStyle(bar).position;
    if (held === 'sticky' || held === 'fixed') foot = r.top;
  }
  const head = Math.max(top, dialog === null ? document.querySelector('.shell-header')?.getBoundingClientRect().bottom ?? 0 : 0);
  const { up, edge, height } = listSide(under, head, foot, list.scrollHeight);
  const width = Math.min(Math.max(at.width, 256), page.clientWidth - 16);
  // Set through the style object, which the page's rules allow; a style attribute they refuse.
  Object.assign(list.style, {
    inlineSize: `${width}px`,
    maxBlockSize: `${height}px`,
    left: `${Math.min(Math.max(at.left, 8), page.clientWidth - 8 - width)}px`,
    top: up ? 'auto' : `${edge}px`,
    bottom: up ? `${page.clientHeight - edge}px` : 'auto',
  });
}
