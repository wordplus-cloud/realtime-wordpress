// How long a viewer's browser holds what arrives before playing it (RTCRtpReceiver.jitterBufferTarget), by how its
// connection carries the stream. A connection that plays smoothly keeps the first of the holds, a second, which leaves a
// lost packet time for several tries. One whose picture keeps freezing while packets go missing on the way gets the next,
// two seconds, then three: a retransmission that came too late for one second comes in time for two. A freeze with
// nothing lost and nothing asked again is its sender's or the decoder's, which no hold mends, so it raises nothing. Nor
// does a stream viewer's freeze that ends on another size of the picture, the media server switching layers and waiting
// for a key frame: its player leaves those out of `freezes` (playback.ts, SIZE_CHANGE_MS). After
// a stretch without trouble it comes back down one, and a hold that has to come back up soon after waits twice as long
// before it tries again.
//
// A move costs the viewer something either way, so it is made only for the network's trouble. Measured in headless
// Chromium (spike/sound-hold, 2026-12-08): a picture's delay takes a second more at once, its picture frozen a second
// for it, and its sound, following (the stream player's soundFollowsPicture()), plays about 10% slower for 8 to 10 s,
// or as much faster for a second less. Whether a listener hears that in music, nobody has listened yet. What happens
// while it settles is not counted.

// The holds a viewer moves between, ms, the first on a connection that plays smoothly.
export const VIEWER_HOLDS_MS : readonly number[] = Object.freeze( [ 1000, 2000, 3000 ] );
// Trouble: at least TROUBLE_FREEZES freezes, or TROUBLE_FROZEN_MS frozen in all, over the last TROUBLE_WINDOW_MS of
// watching, while packets of the picture were lost or asked for again in that time.
export const TROUBLE_WINDOW_MS = 30_000;
export const TROUBLE_FREEZES = 2;
export const TROUBLE_FROZEN_MS = 1000;
// After a change, this long before trouble counts again: the browser's delay moving to the new hold.
export const SETTLE_MS = 15_000;
// Down one after this long watching without trouble; twice as long each time a hold has to come back up within it, up
// to CLEAN_MAX_MS.
export const CLEAN_MS = 5 * 60_000;
export const CLEAN_MAX_MS = 40 * 60_000;
// A look further from the one before than this is a gap (the page asleep, the room left), not time watched.
const LOOK_GAP_MS = 5000;

// The clocks and the trouble a hold moves by: a viewer's, by default. A call between two people takes its own
// (calls/receive-hold.ts), shorter all round, and counts a picture's packets arriving unevenly (jitterMs, the most
// interarrival jitter over the window) as the network's trouble too, beside the lost and the asked again.
export interface HoldTiming {
    windowMs : number;
    freezes : number;
    frozenMs : number;
    settleMs : number;
    cleanMs : number;
    cleanMaxMs : number;
    jitterMs? : number;
}

export const VIEWER_TIMING : Readonly<HoldTiming> = Object.freeze( {
    windowMs: TROUBLE_WINDOW_MS,
    freezes: TROUBLE_FREEZES,
    frozenMs: TROUBLE_FROZEN_MS,
    settleMs: SETTLE_MS,
    cleanMs: CLEAN_MS,
    cleanMaxMs: CLEAN_MAX_MS,
} );

// One look at the main picture since the one before: whether it was being watched (the page in sight, the picture
// moving, not held back by the media server), its freezes and how long they lasted, and its packets lost and asked for
// again.
export interface HoldLook {
    at : number;
    watching : boolean;
    freezes : number;
    frozenMs : number;
    lost : number;
    nacks : number;
    // The picture's interarrival jitter at the look, ms, where the timing counts it.
    jitterMs? : number;
}

// A hold changed: from and to, ms, and why, in numbers.
export interface HoldChange {
    from : number;
    to : number;
    up : boolean;
    // Up: the freezes, the ms frozen, the packets lost and the ones asked again over the window. Down: how long it
    // played without trouble.
    freezes? : number;
    frozenMs? : number;
    lost? : number;
    nacks? : number;
    // Up on uneven arrival: the most jitter seen over the window, ms.
    jitterMs? : number;
    cleanMs? : number;
}

type Seen = { at : number, freezes : number, frozenMs : number, lost : number, nacks : number, jitterMs : number };

export class ViewerHold {
    private level = 0;
    private window : Seen[] = [];
    private lastAt : number | null = null;
    private lastWatching = false;
    private clean = 0;
    private cleanNeeded : number;
    private changedAt = -Infinity;
    private downAt = -Infinity;

    constructor( private readonly holds : readonly number[] = VIEWER_HOLDS_MS, private readonly timing : HoldTiming = VIEWER_TIMING ){
        this.cleanNeeded = timing.cleanMs;
    }

    // The hold now, ms.
    get ms() : number {
        return this.holds[ Math.min( this.level, this.holds.length - 1 ) ] ?? VIEWER_HOLDS_MS[ 0 ]!;
    }

    // Takes a look, and answers the change it makes, if any. Only looks while watching count, and none while the browser
    // settles on a new hold.
    look( l : HoldLook ) : HoldChange | null {
        const before = this.lastAt;
        const watchedSince = this.lastWatching && before !== null && l.at - before <= LOOK_GAP_MS;
        this.lastAt = l.at;
        this.lastWatching = l.watching;
        const t = this.timing;
        if( ! l.watching || l.at - this.changedAt < t.settleMs ) return null;

        if( watchedSince ) this.clean += l.at - before!;
        this.window.push( { at: l.at, freezes: l.freezes, frozenMs: l.frozenMs, lost: l.lost, nacks: l.nacks, jitterMs: l.jitterMs ?? 0 } );
        this.window = this.window.filter( ( s ) => l.at - s.at < t.windowMs );

        const sum = this.window.reduce( ( a, s ) => ( { freezes: a.freezes + s.freezes, frozenMs: a.frozenMs + s.frozenMs, lost: a.lost + s.lost, nacks: a.nacks + s.nacks } ),
            { freezes: 0, frozenMs: 0, lost: 0, nacks: 0 } );
        const jitterMs = Math.max( 0, ...this.window.map( ( s ) => s.jitterMs ) );
        const network = sum.lost + sum.nacks > 0 || ( t.jitterMs !== undefined && jitterMs >= t.jitterMs );
        const trouble = ( sum.freezes >= t.freezes || sum.frozenMs >= t.frozenMs ) && network;

        if( trouble ){
            this.clean = 0;
            if( this.level >= this.holds.length - 1 ) return null;
            if( l.at - this.downAt < t.cleanMs ) this.cleanNeeded = Math.min( this.cleanNeeded * 2, t.cleanMaxMs );
            return this.move( 1, l.at, t.jitterMs !== undefined ? { ...sum, jitterMs } : { ...sum } );
        }

        if( this.level > 0 && this.clean >= this.cleanNeeded ){
            const cleanMs = this.clean;
            this.downAt = l.at;
            return this.move( -1, l.at, { cleanMs } );
        }
        return null;
    }

    private move( by : 1 | -1, at : number, why : Partial<HoldChange> ) : HoldChange {
        const from = this.ms;
        this.level += by;
        this.changedAt = at;
        this.window = [];
        this.clean = 0;
        return { from, to: this.ms, up: by > 0, ...why };
    }
}
