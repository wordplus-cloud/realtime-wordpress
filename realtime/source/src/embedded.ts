/**
 * The connector of a page on another website than the site's own: the `embedded` option of rooms(), for a chat on
 * websites outside WordPress, whose origins the site lists in WordPlus Cloud.
 *
 * - **In the page:** the connector's SharedWorker is a script of the site, which a page of another origin cannot start,
 *   so the page holds its connection itself, one for each tab.
 * - **To a node directly, as the site's own pages**: it moves to the node the offer names and connects
 *   there first at the next page load. A website whose CSP leaves the nodes out of connect-src (`wss://*.wordplus.cloud`)
 *   is heard at once from the page's violation (hub.ts, `watchCsp`): the move is called off, the connection stays on
 *   the realtime server's own name, and direct connections pause for an hour.
 * - **Its own:** never the page registry's connector, which another WordPlus product on that website may run, with its
 *   own worker and nodes, and its node cache under a key of its own (EMBEDDED_STORE_KEY), so neither reads the other's
 *   nodes or pause. The embedded rooms of one copy on the page share it.
 */
import { Connector, type ConnectorOptions } from './connector.js';
import { localNodeStore } from './node-cache.js';

/** Where the embedded connector keeps its nodes, in the website's localStorage: never the page registry's key. */
export const EMBEDDED_STORE_KEY = 'wordplus-realtime-nodes-embedded';

let connector: Connector | null = null;

/** The page's embedded connector, made at the first call: `options` are for tests (a stand-in manager). */
export function embeddedConnector(scope: { document?: Document } = globalThis, options: Pick<ConnectorOptions, 'manager' | 'random'> = {}): Connector {
    connector ??= new Connector({ ...options, doc: scope.document ?? null, store: () => localNodeStore(EMBEDDED_STORE_KEY) });
    return connector;
}

/** For tests: the next embedded rooms make a connector of their own again. */
export function forgetEmbeddedConnector(): void {
    connector?.close();
    connector = null;
}
