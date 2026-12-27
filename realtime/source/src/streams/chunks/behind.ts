// How much further behind live than it starts this browser's connection last needed to play (session.ts, reserve), s,
// kept for its next streams and visits: a sound that cannot be played slower gets there by standing still for a moment,
// which each new start would do again. Kept with the delay its stream had (`of`, 0 for none), as one with a longer delay
// holds some of it already. Kept for a while only, as a connection changes. Nothing where the page may not
// store anything.
const KEY = 'wordplus-stream:behind';
const KEPT_MS = 6 * 3_600_000;

const store = () : Storage | null => {
    try { return globalThis.localStorage ?? null; } catch ( e ) { return null; }
};

// ... for a stream of the delay `of`, s.
export function behindKept( of = 0, now = Date.now() ) : number {
    try {
        const kept = JSON.parse( store()?.getItem( KEY ) ?? 'null' ) as { s? : unknown, of? : unknown, at? : unknown } | null;
        const s = Number( kept?.s ) + Number( kept?.of ?? 0 ) - of, at = Number( kept?.at );
        return s > 0 && Number.isFinite( s ) && at <= now && now - at < KEPT_MS ? s : 0;
    } catch ( e ) {
        return 0;
    }
}

export function keepBehind( s : number, of = 0, now = Date.now() ){
    try {
        if( s > 0 ) store()?.setItem( KEY, JSON.stringify( { s, of, at: now } ) );
        else store()?.removeItem( KEY );
    } catch ( e ) {
        // full, or not allowed: the next start finds out for itself
    }
}
