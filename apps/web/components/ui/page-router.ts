'use client';
// Next's router, for a screen that moves on after a save (RAD-277): a save can answer after the person has gone
// elsewhere, and must not drag them after it. They are told it was saved, with a link, instead.
import { useRouter as useNextRouter } from 'next/navigation';
import { useEffect, useMemo, useRef } from 'react';
import { leftBehind } from './live-region.tsx';

let moves = 0;
/** The shell counts each change of page, before the new page's effects run. */
export const moved = () => { moves += 1; };

export function useRouter(): ReturnType<typeof useNextRouter> {
  const router = useNextRouter();
  // The count when this screen appeared. Not "is it still mounted": a button can go on its own save's re-read.
  const born = useRef(0);
  useEffect(() => { born.current = moves; }, []);
  return useMemo(() => ({
    ...router,
    push: (...to: Parameters<typeof router.push>) => { if (born.current === moves) router.push(...to); else leftBehind(to[0]); },
    replace: (...to: Parameters<typeof router.replace>) => { if (born.current === moves) router.replace(...to); else leftBehind(to[0]); },
  }), [router]);
}
