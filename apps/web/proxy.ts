import { NextResponse, type NextRequest } from 'next/server';
import { ASKED_PATH_HEADER } from './components/auth/safe-next.ts';
import { filesOrigin } from './files-origin.ts';

// RC-146. The App Router streams each page's data in inline scripts that differ per request, so the hash list of
// Design notes A-12 (written for v1's two fixed scripts) can't allow them. A fresh nonce per request is the strict
// option: Next reads it from the request's CSP header and stamps it on its own scripts and styles.
// `files` is the files bucket's origin (RAD-43): uploads go there with a presigned POST (connect-src for fetch,
// form-action for a form), and previews come from there (img-src). Exactly that origin, never a wildcard; null adds
// nothing, so a missing setting leaves uploads blocked rather than opening anything.
// `turnstile` is for the public enquiry page only (RAD-107, ADR-004 §1's "Anti-bot check" row): Cloudflare Turnstile's
// script and frame. Every other page keeps no outside origin but the files bucket.
export function contentSecurityPolicy(nonce: string, dev: boolean, files: string | null = null, turnstile = false): string {
  const and = files === null ? '' : ` ${files}`;
  // Under strict-dynamic the host is ignored and the nonce loads the script; the host covers browsers without it.
  const challenges = turnstile ? ` ${TURNSTILE_ORIGIN}` : '';
  return [
    "default-src 'self'",
    // Dev only: React rebuilds server error stacks with eval.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}${challenges}`,
    ...(turnstile ? [`frame-src ${TURNSTILE_ORIGIN}`] : []),
    // Dev only: hot reload injects styles without the nonce.
    `style-src 'self' ${dev ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    // Style attributes from React style props (Radix, react-virtual) can't run script, so they are allowed. <style>
    // elements still fall under style-src: nonce only (coordinator, PR #20 review).
    "style-src-attr 'unsafe-inline'",
    `img-src 'self' blob: data:${and}`,
    "font-src 'self'",
    `connect-src 'self'${and}`,
    // The phone alert's service worker (RAD-182): script-src's 'self' is ignored under strict-dynamic, so it is named here.
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    `form-action 'self'${and}`,
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Cloudflare Turnstile's origin, for the enquiry page's script and frame (RAD-107). */
const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';
/** The public enquiry page (ui-2's, RAD-107): the one page whose CSP allows Turnstile. */
export const ENQUIRY_PAGE = '/enquiry';
/** The customer's counter form (RAD-181) is the other public page behind Turnstile. */
export const COUNTER_PAGE = '/counter';
const isEnquiryPage = (path: string) => [ENQUIRY_PAGE, COUNTER_PAGE].some((p) => path === p || path.startsWith(`${p}/`));

/** A Next router prefetch: it renders no page of its own, so it gets no CSP and no asked path. */
const isPrefetch = (request: NextRequest) =>
  request.headers.has('next-router-prefetch') || request.headers.get('purpose') === 'prefetch';

export function proxy(request: NextRequest) {
  if (isPrefetch(request)) {
    // The layout must only ever see an asked path this proxy set, so one the browser sent is removed here too
    // (e2e on #177): one rule, in one place, for every page request.
    const requestHeaders = new Headers(request.headers);
    requestHeaders.delete(ASKED_PATH_HEADER);
    return NextResponse.next({ request: { headers: requestHeaders } });
  }
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const csp = contentSecurityPolicy(nonce, process.env.NODE_ENV === 'development', filesOrigin(process.env),
    isEnquiryPage(request.nextUrl.pathname));
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('Content-Security-Policy', csp);
  // The page asked for, for the (app) layout's sign-in redirect (RAD-55). Always set here, so a value the browser sent
  // is overwritten; Next's own _rsc cache-buster is left out.
  const asked = request.nextUrl.clone();
  asked.searchParams.delete('_rsc');
  requestHeaders.set(ASKED_PATH_HEADER, `${asked.pathname}${asked.search}`);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  // Pages only: static files carry no inline script. Prefetches come through so the asked-path header is always the
  // proxy's own, but get no CSP (isPrefetch). The other headers are in next.config.ts.
  matcher: [{ source: '/((?!_next/static|_next/image|favicon.ico|sw.js).*)' }],
};
