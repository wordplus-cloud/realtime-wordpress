/**
 * How a page asks the site's own routes: the rooms' auth and keys, and the calls (the PHP package's
 * `wordplus/v1/realtime/auth`, `/keys` and `/calls`). A POST of JSON, with the visitor every WordPlus plugin on the
 * site shares (visitor.ts) and the route's own headers last, so a plugin's header of the same name stands over it.
 *
 * - **On the site's own pages:** with the page's cookies (`same-origin`), which WordPress's REST nonce goes with.
 * - **On another website** (`embedded`, for a chat outside WordPress): the site's absolute address alone, as a
 *   relative one would ask the other website and hand it the visitor's token; and never a cookie, which the site's
 *   answer to another origin never allows (the PHP package's WordPlus_Realtime_Cors).
 */
import { visitorHeaders, type VisitorSource } from './visitor.js';

export interface SiteRequestOptions {
    /** The page is on another website than the site's own (rooms()' `embedded`). */
    embedded?: boolean;
    /** The visitor's token, standing over the page's shared one (rooms()' `visitor`). */
    visitor?: VisitorSource | null;
}

export interface SiteRoute {
    endpoint: string;
    headers?: Record<string, string>;
    /**
     * Where a fresh REST nonce is had for the signed-in user (the PHP package's `nonce`, WordPress's own admin-ajax
     * `rest-nonce`): asked when the site refuses the route's nonce as run out, and the request sent again once with it.
     */
    nonce?: string;
}

/** Whether `url` is an absolute https or http address, which a page on another website may ask. */
export function absoluteUrl(url: string): boolean {
    return /^https?:\/\/[^/?#\s]+/i.test(url);
}

// WordPress's REST nonce lasts 12 to 24 hours, so a tab left open longer asks with one the site refuses
// (403 `rest_cookie_invalid_nonce`). One fresh nonce is asked at a time for every route, and a route still carrying a
// refused one takes the fresh one before it goes. A refresh that failed isn't tried again for a minute.
const NONCE_HEADER = 'x-wp-nonce';
const NONCE_SHAPE = /^[a-f0-9]{10}$/;
const RETRY_AFTER_MS = 60_000;
const replaced = new Map<string, string>();
let refreshing: Promise<string | null> | null = null;
let failedAt = 0;

function nonceKey(headers: Record<string, string> | undefined): string | null {
    if (!headers) return null;
    return Object.keys(headers).find((name) => name.toLowerCase() === NONCE_HEADER) ?? null;
}

// The route's headers with a refused nonce replaced, written back so its other users send the fresh one too.
function currentHeaders(route: SiteRoute): Record<string, string> | undefined {
    const key = nonceKey(route.headers);
    if (!key || !route.headers) return route.headers;
    let nonce = route.headers[key];
    for (let i = 0; i < 10 && replaced.has(nonce); i++) nonce = replaced.get(nonce)!;
    if (nonce !== route.headers[key]) route.headers[key] = nonce;
    return route.headers;
}

async function refusedNonce(res: Response): Promise<boolean> {
    if (res.status !== 403) return false;
    const body = (await res.clone().json().catch(() => null)) as { code?: unknown } | null;
    return body?.code === 'rest_cookie_invalid_nonce';
}

async function freshNonce(url: string, refused: string): Promise<string | null> {
    if (replaced.has(refused)) return replaced.get(refused)!;
    if (Date.now() - failedAt < RETRY_AFTER_MS) return null;
    refreshing ??= (async () => {
        try {
            const res = await fetch(url, { credentials: 'same-origin' });
            const text = res.ok ? (await res.text()).trim() : '';
            return NONCE_SHAPE.test(text) ? text : null;
        } catch {
            return null;
        }
    })().finally(() => {
        refreshing = null;
    });
    const nonce = await refreshing;
    if (nonce === null) failedAt = Date.now();
    else if (nonce !== refused) replaced.set(refused, nonce);
    return nonce !== refused ? nonce : null;
}

/** The route asked as the page's place says: rejects with `not_absolute` for a relative address on another website. */
export async function siteRequest(options: SiteRequestOptions, route: SiteRoute, body: unknown): Promise<Response> {
    const embedded = !!options.embedded;
    if (embedded && !absoluteUrl(route.endpoint)) throw new Error('not_absolute');

    const send = () =>
        fetch(route.endpoint, {
            method: 'POST',
            credentials: embedded ? 'omit' : 'same-origin',
            headers: { 'Content-Type': 'application/json', ...visitorHeaders(options.visitor), ...currentHeaders(route) },
            body: JSON.stringify(body),
        });

    const key = nonceKey(route.headers);
    // The nonce this request goes with: another one may have replaced it on the route by the time the answer comes.
    const sent = key ? (currentHeaders(route)?.[key] ?? '') : '';
    const res = await send();
    if (embedded || !route.nonce || !key || !(await refusedNonce(res))) return res;

    const fresh = await freshNonce(route.nonce, sent);
    if (fresh === null) return res;
    route.headers![key] = fresh;
    return send();
}

/** @internal For tests: forgets the nonces replaced and a refresh that failed. */
export function resetNonces(): void {
    replaced.clear();
    refreshing = null;
    failedAt = 0;
}
