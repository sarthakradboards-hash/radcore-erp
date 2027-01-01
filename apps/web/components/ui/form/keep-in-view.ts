// The box with the cursor stays between the head and the bar at the foot (RAD-250, RAD-277). It is brought there when it gets the
// cursor or is typed in, and when the page changes height under it (a row added, figures arriving) if it was on screen just before.
// Someone who has scrolled away from it, by wheel, finger or keys, is never pulled back.

/** The focused box, button or link of the page itself: nothing in the head, the side menu, a dialog or the bar. */
function focused(): HTMLElement | null {
  const box = document.activeElement;
  return box instanceof HTMLElement && box.closest('#main') !== null && box.closest('.kit-save-bar, dialog') === null ? box : null;
}

/** How far the box reaches under the head, and over the bar where the bar is below it. */
function hidden(box: Element) {
  const r = box.getBoundingClientRect();
  const bar = document.querySelector('.kit-save-bar')?.getBoundingClientRect();
  const floor = bar !== undefined && r.left < bar.right && r.right > bar.left ? bar.top : window.innerHeight;
  return { r, floor, under: (document.querySelector('.shell-header')?.getBoundingClientRect().bottom ?? 0) - r.top, over: r.bottom - floor };
}

function bring(box: Element): void {
  box.scrollIntoView({ block: 'nearest' });
  // Neither the page's scroll-padding nor a box's scroll-margin is kept to by every browser, or set for every box.
  const { under, over } = hidden(box);
  if (under > 0) window.scrollBy(0, -under);
  // Never so far that its top goes under the head: #main, which "Skip to content" focuses, is taller than the screen.
  else if (over > 0) window.scrollBy(0, Math.min(over, -under));
}

/** A ref for any element of a page with a bar at its foot. */
export function keepInView(el: HTMLElement | null) {
  if (el === null) return undefined;
  // Whether the box showed when last looked: before a change of height, which scrolls nothing by itself.
  let seen = false;
  let frame = 0;
  const look = () => {
    const box = focused();
    if (box === null) { seen = false; return; }
    const { r, floor } = hidden(box);
    seen = r.bottom > 0 && r.top < floor;
  };
  const show = () => {
    const box = focused();
    // Not for a press on a button, which would move from under the pointer.
    if (box?.matches(':focus-visible') === true) bring(box);
    look();
  };
  // A frame later, so it follows the browser's own scroll to the box.
  const take = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(show); };
  const watch = new ResizeObserver(() => { if (seen) show(); });
  for (const e of [document.body, document.querySelector('.kit-save-bar')]) if (e !== null) watch.observe(e);
  const heard = new AbortController(), { signal } = heard;
  addEventListener('scroll', look, { signal, capture: true, passive: true });
  addEventListener('focusin', take, { signal });
  addEventListener('input', take, { signal });
  return () => { cancelAnimationFrame(frame); watch.disconnect(); heard.abort(); };
}
