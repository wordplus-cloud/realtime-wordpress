import type {Variant} from "./m3u8.js";

// Which size of a camera a viewer watching in chunks loads (session.ts), decided after each look of the clock:
// - its parts coming slower than they play, its buffer ahead running out within drainSoonS at that rate, take it down
//   before the stall, to the largest size that rate carries: a connection that just got narrower shows in the part
//   coming now, a second or two before the buffer runs out;
// - a stall it ran out in takes it down to the largest size its parts' newest rate carries, a step at least; a rate
//   under even the smallest size's means the connection cannot carry that picture, at once, and so do two stalls on
//   its smallest size within half a minute (the session then takes pictures away, the others' first, then the sound
//   alone), four where its parts came
//   well above that size's rate (a long round trip, which the delay the stalls add answers), a stall soon after it
//   went to that size counting for the size before;
// - neither at one slow part nor at a stall where its connection carries the size otherwise (ABR.keeps, by the steadier
//   measure): that is short of a buffer, not of speed, so it gets a longer one (session.ts, reserve) and keeps its size,
//   down only once its parts go on too slow (2026-12-24: at 50 Mbit/s over Wi-Fi, one part of 0.4 s that came late took a
//   picture of 6.5 Mbit/s to the size below, and it stayed there for half a minute:
//   good quality comes before a short delay);
// - it goes a step up once the stream went a while without a stall and its parts arrive fast enough for the next size,
//   an up step that soon stalled holding the next one off for longer;
// - never larger than its element shows.
// Sizes are largest first, as the master playlist lists them, so a step down is the next index.

export const ABR = {
    // a shared screen goes by what its size takes now, a page standing still or moving a little (AbrInput.takes), but
    // never up to one of which its connection carries less than this much of what it may take (Variant.bandwidth): the
    // page may move at once. At half, the second and more a viewer has ahead lasts twice as long as it takes to see it
    // come short, and to go down
    burst: 0.5,
    // a step up of a shared screen this soon before it came short is held against the next, ms: it went by a page that
    // stood still
    burstWithinMs: 120_000,
    // no step up for this long after any stall of the stream
    upAfterMs: 15_000,
    // ... or this long, where its parts since that stall came fast enough for the step: what stalled was not a
    // connection too narrow for it (a page busy as it went full screen, another picture's parts)
    upCarriedMs: 4_000,
    // ... and only while its parts arrive at this many times the next size's rate
    upMargin: 1.4,
    // ... this many with so much ahead, s: a buffer that takes a slow part
    upReserveMargin: 1.15,
    upReserveS: 2.5,
    // ... and with as much ahead as the switch takes: three round trips (the new size's playlist, init and first part)
    // and this long, s, for that part's bytes
    switchPartS: 0.4,
    // after a step down, no step up for this long, doubled each time a step up soon stalls
    holdMs: 30_000,
    holdMaxMs: 240_000,
    // ... a sixth of it, and no more than this, ms, where its parts since came fast enough for the larger size: what took
    // it down has passed
    holdCarried: 6,
    holdCarriedMost: 20_000,
    // a step up that held this long, ms: the next hold is holdMs again
    holdKeptMs: 120_000,
    // Its parts at this many times what its size needs, by the steadier measure: its connection carries it, and it goes
    // down before a stall only once its parts came short for shortMs, with less than shortS ahead, s, or a second
    // transfer confirms the drop sooner. The full grace period still goes to a size it
    // has just gone to (freshMs), whose first part is a key frame, on a connection that sent little until then, and one
    // beside which a larger size was measured (track.ts, tries).
    keeps: 1.1,
    shortMs: 2_000,
    // Another slow transfer after the first one was measured, confirmed by the median of the latest parts.
    shortRecentMs: 600,
    shortS: 1,
    freshMs: 2_000,
    // a larger size's rate is measured (track.ts, tries) only where its parts come at this much of what a step up needs
    triesFrom: 0.3,
    // stalls on the smallest size this close together: sound alone
    tooSlowWithinMs: 30_000,
    // ... this many of them where its parts came at upMargin times its rate: a connection that carries it stalls by its
    // round trip, and each stall grows the delay by its length, the buffer such a connection needs
    tooSlowCarriedStalls: 4,
    // ... counted over this long where what ran out was the sound beside it
    tooSlowSoundWithinMs: 60_000,
    // a stall this soon after it went to its size is the size before's: what played was still that one's
    settleMs: 4_000,
    // its buffer ahead running out within this long, s, at the rate its parts come now: down before the stall
    drainSoonS: 3,
};

export interface AbrState {
    downAt : number;
    hold : number;
    smallStalls : number[];
    upTried : number | null;
    // since when its parts come slower than its size needs
    shortFrom : number | null;
}

export const newAbr = () : AbrState => ( { downAt: 0, hold: ABR.holdMs, smallStalls: [], upTried: null, shortFrom: null } );

export interface AbrInput {
    now : number;
    variants : Variant[];
    // the size it loads now
    size : number;
    // the largest size worth loading for its element (fitOf)
    fit : number;
    // it ran out in a stall that began now
    ranOut : boolean;
    // ... where what ran out was the sound beside it, its parts leaving the sound short
    soundOut? : boolean;
    // ... as a stall that began now, not one that went on with its parts too slow nor one of a device that drops its
    // frames (weak.ts, struggles), and a longer buffer can still be had
    room? : boolean;
    // when the stream last stalled, ms
    lastStallAt : number;
    // its parts' bits a second since that stall and its last step down, or null before any
    sinceStall? : number | null;
    // what a larger size came at when it was measured beside this one, since that stall and step down (track.ts, tries)
    tried? : number | null;
    // what each of its sizes takes now, bits a second, null where not known (a camera's: as it may take): a shared
    // screen's, which may take several times that as it moves (track.ts, takesOf)
    takes? : Array<number | null>;
    // its parts' bits a second as they arrived, or null before any
    measured : number | null;
    // ... its last few parts' (track.ts, recent), which a link that just got narrower shows first: a stall's step down
    // goes by it, a step up by the steadier `measured`
    recent? : number | null;
    // ... the newest: the part coming now (track.ts, flowRate) or the last one, whichever came slower, of the last few
    // seconds; null with neither
    coming? : number | null;
    // The faster measurement across two parts, which can both be in flight.
    following? : number | null;
    // its buffer ahead of where the stream plays, s, while it plays; null otherwise
    ahead? : number | null;
    // its round trip, s (track.ts, roundTrip); null before it knows one
    trip? : number | null;
    // when it went to the size it loads, ms
    sizedAt? : number;
    // it still loads the size before, on its way to a larger one: what comes says nothing of that one
    rising? : boolean;
    // it has just begun to load its size, or measures a larger one beside it (ABR.freshMs)
    fresh? : boolean;
}

export interface AbrResult {
    state : AbrState;
    size : number;
    // the connection cannot carry even the smallest picture
    tooSlow : boolean;
    // 'drain': down before a stall, its parts coming slower than they play
    why : 'down' | 'drain' | 'up' | 'fit' | 'too slow' | null;
    // it ran out and stays at its size, which its connection carries: a longer buffer is what it needs
    kept? : boolean;
    // the larger size it would go to by now if its connection were known to carry it: to be measured (track.ts, tries)
    wants? : number;
}

// The lower of two rates, either null.
export const lowestRate = ( a : number | null | undefined, b : number | null | undefined ) : number | null =>
    a == null ? b ?? null : b == null ? a : Math.min( a, b );

// The smallest size at least as tall as `height` device pixels, one of `enough` of it counting (a camera's a tenth short),
// else the largest.
export function fitOf( variants : ReadonlyArray<{ height : number }>, height : number, enough = 0.9 ) : number {
    for( let i = variants.length - 1; i >= 0; i-- ) if( variants[i].height >= height * enough ) return i;
    return 0;
}

// What a size needs of a connection now, bits a second: what it takes (AbrInput.takes), else what it may.
export const needOf = ( size : Variant, takes : number | null | undefined ) : number =>
    takes == null ? size.bandwidth : Math.min( size.bandwidth, takes );

// Whether a connection of this rate carries a step up to that size, with ABR.upMargin to spare.
export const carriesUp = ( size : Variant, takes : number | null | undefined, rate : number | null, margin : number = ABR.upMargin ) : boolean =>
    rate !== null && rate >= Math.max( needOf( size, takes ) * margin, takes == null ? 0 : size.bandwidth * ABR.burst );

export function abrStep( state : AbrState, input : AbrInput ) : AbrResult {
    const s : AbrState = { ...state, smallStalls: [ ...state.smallStalls ] };
    const { now, variants, size, fit } = input;
    // what it needs at its size
    const need = variants[ size ] ? needOf( variants[ size ], input.takes?.[ size ] ) : 0;
    if( s.upTried !== null && now - s.upTried >= ABR.holdKeptMs ){
        s.hold = ABR.holdMs;
        s.upTried = null;
    }
    const steady = input.measured !== null && input.measured >= need * ABR.keeps;
    const keep = ( why : AbrResult['why'] = null ) : AbrResult => ( { state: s, size, tooSlow: false, why } );

    const smallest = variants.length - 1;
    // the largest size `rate` carries, a step down at least: a shared screen's by what it takes now, as it goes up. By what it
    // may take, a page that stands still went from 1880 lines to 418 past the 1044 its viewer's connection carried
    // three times over (the lab, 2026-12-24)
    const downTo = ( rate : number | null ) => {
        let to = size + 1;
        if( rate !== null ) while( to < smallest && needOf( variants[ to ], input.takes?.[ to ] ) > rate ) to++;
        return to;
    };
    // an up step that soon stalled, or soon ran short, holds the next one off for longer
    const upFailed = () => {
        const within = input.takes?.[ size ] == null ? ABR.upAfterMs : ABR.burstWithinMs;
        if( s.upTried !== null && now - s.upTried < within ) s.hold = Math.min( ABR.holdMaxMs, s.hold * 2 );
        s.upTried = null;
    };

    if( input.ranOut ){
        s.shortFrom = null;
        const rate = input.recent ?? input.measured;
        // Its connection carries it: over by itself, or a stall that goes on, looked at again (session.ts, stallGoesOn).
        if( input.room && size < smallest && steady ) return { ...keep(), kept: true };
        upFailed();
        // its parts came slower than even the smallest size needs: no size carries it, and stepping down through each
        // would cost a stall a size (5 to 20 s of them on a link under 350 kbit/s, 2026-12-08)
        if( rate !== null && rate < variants[ smallest ].bandwidth ){
            s.smallStalls = [];
            s.downAt = now;
            return { state: s, size: smallest, tooSlow: true, why: 'too slow' };
        }
        if( size < smallest ){
            s.downAt = now;
            // by the newest it has: a median of three still held the parts from before the link got narrower
            return { state: s, size: downTo( lowestRate( rate, input.coming ) ), tooSlow: false, why: 'down' };
        }
        // what ran out was still the size before
        if( input.sizedAt !== undefined && now - input.sizedAt < ABR.settleMs ) return keep();
        // Its parts came well above the smallest size's rate: the stalls are its round trip's, which the delay they add
        // answers, so more of them before the sound alone. At Slow 4G (1.4 Mbit/s, a round trip of 562 ms) a 360p
        // picture whose whole segments came at 1.4 Mbit/s ran out twice in 30 s while its delay grew, and went to the
        // sound alone on a link that carries it (2026-12-12, the lab, half the runs).
        const carries = rate !== null && rate >= variants[ smallest ].bandwidth * ABR.upMargin;
        // Where it was the sound that ran out beside it, those stalls counted over a minute: on 3G (400 kbit/s, 2 s a
        // request) a 180p picture whose parts came at 410 kbit/s left the sound running out every 11 s for two minutes,
        // and four never fit in 30 s. A stream of one size, every viewer at its smallest, keeps the four.
        const within = carries && input.soundOut ? ABR.tooSlowSoundWithinMs : ABR.tooSlowWithinMs;
        s.smallStalls = [ ...s.smallStalls.filter( ( t ) => now - t < within ), now ];
        if( s.smallStalls.length >= ( carries ? ABR.tooSlowCarriedStalls : 2 ) ){
            s.smallStalls = [];
            return { state: s, size, tooSlow: true, why: 'too slow' };
        }
        return keep();
    }
    // Its parts coming slower than they play: its buffer ahead goes down by (1 - coming / need) a second. Running out
    // within drainSoonS, down now. Never at a part that only came a little slow, nor with a buffer that lasts (a
    // viewer far behind), and never too slow for a picture, which only a stall says. One its connection carries
    // otherwise, or that has just begun on its size, only once it came short for ABR.shortMs, near its end.
    const short = ! input.rising && input.coming != null && input.coming < need;
    s.shortFrom = short ? s.shortFrom ?? now : null;
    const patient = steady || !! input.fresh;
    // The long median can still say Wi-Fi speed seconds after the connection narrowed. When both the newest
    // and the recent parts would drain the buffer soon, allow a part for the replacement key frame. Otherwise
    // keep the grace period for a new size and for isolated slow parts.
    const drains = ( rate : number | null | undefined ) => short && rate != null && rate < need && input.ahead != null
        && input.ahead < ABR.switchPartS + ABR.drainSoonS * ( 1 - Math.max( rate, input.coming! ) / need );
    const draining = drains( input.recent );
    const confirmed = ! input.fresh && ( drains( input.following ) || ( draining && now - s.shortFrom! >= ABR.shortRecentMs ) );
    const lasts = ! patient || ( short && now - s.shortFrom! >= ABR.shortMs && input.ahead != null && input.ahead < ABR.shortS );
    const soon = short && input.ahead != null && input.ahead < ABR.drainSoonS * ( 1 - input.coming! / need );
    if( size < smallest && ( confirmed || ( lasts && soon ) ) ){
        s.shortFrom = null;
        upFailed();
        s.downAt = now;
        return { state: s, size: downTo( input.coming! ), tooSlow: false, why: 'drain' };
    }
    // larger than its element shows: down at once, not a stall
    if( size < fit ) return { state: s, size: fit, tooSlow: false, why: 'fit' };
    if( draining ) return keep();
    const up = size - 1;
    if( up < 0 || up < fit ) return keep();
    const margin = input.ahead != null && input.ahead >= ABR.upReserveS ? ABR.upReserveMargin : ABR.upMargin;
    const carries = ( rate : number | null | undefined ) => carriesUp( variants[ up ], input.takes?.[ up ], rate ?? null, margin );
    const waited = ( carried : boolean ) => now - input.lastStallAt >= ( carried ? ABR.upCarriedMs : ABR.upAfterMs )
        && now - s.downAt >= ( carried ? Math.min( ABR.holdCarriedMost, s.hold / ABR.holdCarried ) : s.hold );
    if( ! waited( true ) ) return keep();
    // A second after the start, 0.6 s ahead, a step up to 1080p ran out before its first parts came, 10 ms short, and
    // the stall held it at 720p for a minute (the lab, 2026-12-12: 4 starts of 23 at Fast 4G). What it has ahead is not
    // known as the stream starts to play, nor while it does not: no step up then.
    if( input.trip != null && ( input.ahead == null || input.ahead < 3 * input.trip + ABR.switchPartS ) ) return keep();
    // By a larger size measured beside it, else by its own parts. Those say too little where they are small: each comes
    // within a few round trips, before the connection brings what it can, and a viewer at 50 Mbit/s stayed at the middle
    // size of a screen, whose whole takes 6.5 (2026-12-24). So the larger one is measured where they come at some of what
    // it needs.
    if( ! carries( input.tried ) && ! ( carries( input.measured ) && waited( carries( input.sinceStall ) ) ) ){
        const enough = input.measured !== null && input.measured >= needOf( variants[ up ], input.takes?.[ up ] ) * ABR.upMargin * ABR.triesFrom;
        return enough && ! input.rising && input.ahead != null ? { ...keep(), wants: up } : keep();
    }
    s.upTried = now;
    return { state: s, size: up, tooSlow: false, why: 'up' };
}
