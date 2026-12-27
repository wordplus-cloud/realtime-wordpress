// One clock for every element of a stream watched in chunks (session.ts): each person's picture and sound play in
// elements of their own (the stream views' <video> and <audio>), and all of them on the chunks' clock, the same
// timeline for every track and size (seconds since 2026-01-01, as the node times every part). What a big platform's
// player does for a viewer whose connection falters, decided here from what the elements have:
// - Nothing is skipped at a stall: when anything runs out, everything pauses together, and goes on together where it
//   stopped once each has enough again. The delay behind live grows by the stall: the buffer this viewer's connection
//   needs. "Back to live" (toLive) jumps.
// - A delay that stalls built well past what the connection needs (recoverAbove) is won back once the connection held
//   (recoverSteady): a jump there, where every element has it loaded, as a big platform's player brings a viewer back
//   who fell behind in a bad spell. A jump that soon stalled waits longer for the next.
// - Speech catches up, music never: where every
//   sound on stage is speech (`catchUp`: each sound mono, as a microphone sends it, where the studio's original sound and
//   an encoder's are stereo), a minute without a stall plays everything a little faster (catchUpRate, the browser
//   keeping the voice's pitch) back to near the delay it started at, never into what each element has ahead, and each
//   stall leaves it further behind for good (catchUpPerStall), as the buffer that connection needs.
// - The elements keep together: the sound that plays leads, a picture following it by its speed (unseen) or a jump,
//   another sound by a jump. An element that stands a moment after each jump is aimed that far ahead by the next one,
//   and a picture still on its way to where it was sent is left to land.
// - A hole in the timeline (a picture that stopped, a segment the node cut nothing of) is jumped, not waited at.
// - Past what the nodes keep (about a minute), back to live, and never a start from a buffer that old.
// - Behind live is the connection's to say, by its stalls: well behind with no
//   stall since it started (jumpAbove), what plays there loaded, it jumps there.
// - Quality before delay:
// a connection that carries its size and is held up now and then gets a reserve (`reserve`, session.ts
//   says how much), further behind live by so much, never a smaller picture. A stall goes on once each element has that
//   much more (at most reserveWait ms into it), and speech is played a little slower (reserveRate) until it is there.
// - An element the browser paused (iOS leaving its full screen, a hidden page) is played again.

export interface ElementView {
    id : string;
    kind : 'video' | 'audio';
    currentTime : number;
    paused : boolean;
    // its buffered ranges, in order
    ranges : Array<[ number, number ]>;
    // its speed now (playbackRate); 1 when not given
    rate? : number;
    // a picture on its way to where it was sent (the element's `seeking`): for how long, ms
    seekingMs? : number;
    // a sound told to play that stands, with enough loaded where it is, for CLOCK.standMs
    stands? : true;
    // a picture whose key frames may be far apart (a shared screen's): behind, it goes faster rather than be sent (chases)
    farKeys? : true;
    // the first key frame it has loaded after where it is, null with none, undefined where that is not known
    nextKey? : number | null;
}

export type ClockPhase = 'starting' | 'playing' | 'buffering';

export interface ClockState {
    phase : ClockPhase;
    // when the stall now began (ms), while buffering after playing
    stalledAt : number | null;
    // the stalls so far: their count and their time, ms
    stalls : number;
    stalledMs : number;
    // when it began starting (ms), while it starts
    startingSince? : number | null;
    // while it starts: how far every element has loaded (the least of their newest ranges' ends), and when that last grew
    startingUntil? : number | null;
    startingGrewAt? : number | null;
    // how many ticks a start was held for an element that lags, this start (the session logs it)
    held? : number;
    // since when it plays without a stall (ms): started, gone on after a stall, sent back to live
    steadySince? : number | null;
    // its stalls when it last started or was sent back to live: none since, and a delay is not the connection's
    startStalls? : number;
    // it plays faster to catch up now
    catching? : boolean;
    // it plays slower now, for a reserve
    slowing? : boolean;
    // when it last won back a delay that stalls built (recover), and how long the next waits without a stall (ms)
    recoveredAt? : number | null;
    recoverWait? : number;
    // another sound's or a picture's last jump to the one that leads: when (ms), and how far ahead of it, s, as its
    // element stood that long after the jump before; near: a picture was by it since
    jumps? : Record<string, { at : number, ahead : number, near? : true }>;
    // since when a picture goes faster to where the one that leads is (ms), until it is there, or CLOCK.videoLand on
    chases? : Record<string, number>;
}

export type ClockAction =
    | { type : 'play', ids : string[] }
    | { type : 'pause', ids : string[] }
    | { type : 'seek', id : string, time : number }
    | { type : 'rate', id : string, rate : number };

export interface ClockInput {
    now : number;
    elements : ElementView[];
    // the newest point cut of the stream, on the chunks' clock; null before any
    edge : number | null;
    // how far behind it to start, s
    delay : number;
    // jump to live now (the viewer's "Back to live", or a restart)
    toLive? : boolean;
    // every sound on stage is speech, which a little faster does not change: it may catch up
    catchUp? : boolean;
    // s more behind live than `delay` that its connection needs to keep its size
    reserve? : number;
    // `delay` is what its streamer set: held to from nearer live too, where the stream had no more yet as it started
    chosen? : boolean;
    // How much earlier a start may play while one of the tracks is still loading, s.
    startLate? : number;
}

export const CLOCK = {
    // run this low ahead of where it plays, an element is out: everything waits
    lowWater: 0.1,
    // and goes on once each has this much
    resume: 0.8,
    // ... and its reserve more, waited for this long into the stall at most (ms)
    reserveWait: 4000,
    // speech until its reserve is there: this much slower (1 s in 20), from further than reserveShort of it, s
    reserveRate: 0.95,
    reserveShort: 0.3,
    // to start, each has this much from where it starts
    startAhead: 0.6,
    // A start this much further behind live than the delay asks, as one element has not loaded that far yet, waits
    // for it while it still loads (it grew within startGrowing ms: a muted sound or a stopped picture that never
    // reaches the edge is not waited for), and for at most startWait ms, as the delay a start takes stays for the
    // whole stream. Why: the player's test on a node with a guest on stage (2026-12-08) started one viewer in three
    // 2.2 s behind, the others 0.9 and 1.4, and a lagging element is the likely cause, inferred, not seen: that run
    // logged no start. The session logs each start, and each it held.
    startLate: 0.3,
    startWait: 2000,
    startGrowing: 1000,
    // a hole this short is jumped at once, a longer one once it has been stalled at this long (ms): every element has
    // something past it, and a track loads only on from where it is, so nothing fills it (the publisher's media reached
    // no node meanwhile: its node went, the one it moved to cutting from a few seconds on, 2026-12-09), and a track
    // loading again from where the stream plays has that long to put something there
    maxGap: 3,
    holeWait: 2000,
    // a picture this far from the sound jumps to it, nearer follows it by its speed
    videoJump: 0.5,
    videoNudge: 0.05,
    // a picture's speed while it follows: at most this far from 1
    videoRate: 0.1,
    // Sent somewhere, a picture decodes from the key frame before it: of a shared screen's, 4 s apart, up to 120 frames.
    // Where that took longer than the sound takes to play videoJump, it was sent again before it landed and began again
    // from the key frame, for as long as it lasted: a viewer whose decoder was given 60 frames a second and who saw none
    // for 20 s (the mesh's lab, 2026-12-20). So it is left to land, for this long at most (ms), and where it came late it
    // is sent as far ahead the next time, where that is within as long of it and it has that much loaded.
    videoLand: 8000,
    // the furthest ahead it is sent, s
    videoAheadMost: 2,
    // There before the sound, its key frame nearer this time, it plays at this speed until the sound is there. Sent back it
    // decoded the same frames again, landed late, was sent ahead again: up to 1100 frames decoded and none shown, for 24 s
    // (the lab, 2026-12-20).
    videoWait: 0.5,
    // A shared screen's behind by up to this much, s, with all of it loaded from where it is, plays faster until it is
    // there, for chaseMs at most. Its key frames are up to 30 s apart (WordPlus Mesh 1.0.90), and sent there it decodes all
    // from the last one: a viewer back on the page saw it stand for 2 s and more, sent up to four times, each time landing
    // late. As fast as brings it there in chaseFor s, one look of the session's (tickMs), chaseRate at most, so it
    // looks like a jump: at 2 more for each second behind it eased in over 1 to 4 s, and he saw "the video plays quickly
    // for a while" (2026-12-25).
    // Further behind too, up to chaseFar (what a track keeps behind the sound), where it has no key frame on the way:
    // sent there it decodes those same frames and all from the key frame before them, and stood for 2 s and more meanwhile
    // (the lab, a tab 9 s behind another).
    chaseWithin: 3,
    chaseFar: 20,
    chaseAbove: 0.2,
    chaseFor: 0.25,
    // the most Chrome takes
    chaseRate: 16,
    chaseMs: 4000,
    // another sound this far from the one that leads jumps to it
    audioJump: 0.12,
    // And then not for this long (ms), as an element says the time it was sent to while it still stands there. An iPhone's
    // stands 0.1 to 0.25 s: judged at the next look it was always past audioJump, so it was jumped four times a second for
    // as long as it played, a shared tab's sound in pieces (iOS 27 in the simulator, 2026-12-19). Off again by then, the
    // next jump goes as far ahead as this one came late, where that was within audioLandWithin of it (ms).
    audioLand: 1000,
    audioLandWithin: 5000,
    // the furthest ahead it is sent, s
    audioAheadMost: 0.5,
    // A sound that stands this long though told to play, with enough loaded where it is, is not followed: the microphone's
    // stood for 30 s after Turn sound on, the rest playing the same two seconds over and over beside it, until it was
    // sent elsewhere, which set it going (an iPhone in the simulator, one viewing in 16, 2026-12-20). Longer than any
    // takes to go on from where it was sent.
    standMs: 1000,
    // further behind live than this (the nodes keep about a minute), back to live
    maxBehind: 50,
    // Speech catching up: this much faster (1 s won back every 20), once it has played this long without a stall, from
    // further than catchUpAbove past the delay it aims at until within catchUpTo of it, which is more than a part (0.4
    // s), as the newest point cut moves by a part. The delay it aims at is the start's and catchUpPerStall for each stall
    // so far, at most catchUpStallsMost: a connection that stalled keeps more of a buffer.
    catchUpRate: 1.05,
    catchUpSteady: 60_000,
    catchUpAbove: 1.0,
    catchUpTo: 0.5,
    catchUpPerStall: 0.5,
    catchUpStallsMost: 4,
    // Further than this past the delay it aims at with no stall since it started, once it has played jumpSteady ms, and
    // only for more than this: a jump to that delay, where every element has it loaded. No connection's delay, which
    // stalls build: a start from an old point, a page hidden with nothing playing (2026-12-11: 32.6 s behind after a page
    // hidden 20 minutes, its sound refused until a click, which speech's catch-up would have won back in 11 minutes, and
    // other sound never). 3 s: past catchUpAbove, from where speech plays faster (1 s). A delay that stalls built is
    // never jumped: a stall since the start rules it out.
    jumpAbove: 3,
    jumpSteady: 5000,
    // A delay that stalls built, further than this past the delay it aims at, once it played recoverSteady ms without a
    // stall: a jump to that delay, as jumpAbove's, where every element has it loaded. Far past the few seconds a slow
    // connection keeps (at Slow 4G about 4 s behind, its 3 s past what it aims at), so a connection that needs its
    // delay keeps it. A stall within recoverSteady of the jump doubles the wait for the next, up to recoverSteadyMost.
    recoverAbove: 10,
    recoverSteady: 30_000,
    recoverSteadyMost: 240_000,
};

export function newClock() : ClockState {
    return { phase: 'starting', stalledAt: null, stalls: 0, stalledMs: 0 };
}

// The range holding t, or null.
export function rangeAt( ranges : Array<[ number, number ]>, t : number ) : [ number, number ] | null {
    for( const r of ranges ) if( t >= r[0] - 0.001 && t <= r[1] + 0.001 ) return r;
    return null;
}

// How much an element has ahead of t.
export function aheadOf( el : ElementView, t : number = el.currentTime ) : number {
    const r = rangeAt( el.ranges, t );
    return r ? Math.max( 0, r[1] - t ) : 0;
}

// The element the others follow: the first sound with anything, else the first picture. Not one that stands while another
// goes on (standMs), which follows those then.
export function leaderOf( elements : ElementView[] ) : ElementView | null {
    const has = elements.filter( ( e ) => e.ranges.length > 0 );
    const goes = has.filter( ( e ) => ! e.stands );
    const from = goes.length > 0 ? goes : has;
    return from.find( ( e ) => e.kind === 'audio' ) ?? from[0] ?? null;
}

// Where to start or restart: the newest point each element can play from that is `delay` behind the edge, and no
// earlier than where every element has something. Null while any has nothing, and, `patient`, while one has not
// loaded far enough to start within startLate of that point.
export function startPoint( elements : ElementView[], edge : number | null, delay : number, patient : boolean = false, late = CLOCK.startLate ) : number | null {
    if( elements.length === 0 || elements.some( ( e ) => e.ranges.length === 0 ) ) return null;
    // the start of each element's newest range: where it has played or can play from
    const from = Math.max( ...elements.map( ( e ) => e.ranges[ e.ranges.length - 1 ][0] ) );
    const until = Math.min( ...elements.map( ( e ) => e.ranges[ e.ranges.length - 1 ][1] ) );
    if( until - from < CLOCK.startAhead ) return null;
    // what it has ends further behind live than the nodes keep: long gone from them, never where it starts (2026-12-11:
    // a page hidden 20 minutes kept its picture's last seconds, and it started there, 674 s behind)
    if( edge !== null && edge - until > CLOCK.maxBehind ) return null;
    const want = edge === null ? until - delay : edge - delay;
    const at = Math.min( Math.max( from, want ), until - CLOCK.startAhead );
    // where it would start once every element has loaded up to the edge
    const best = Math.min( Math.max( from, want ), ( edge ?? until ) - CLOCK.startAhead );
    if( patient && best - at > late ) return null;
    return at;
}

// The first point after t that a range begins at and every element has something from, or null. Not where those that are
// out go on alone: that may lie in a hole of one that is not out yet, as each track goes on at another node from a
// moment of its own (2026-12-22, the host's node drained: the sound went on inside the picture's hole, and the stream
// stood for 20 s with both loaded on, then was watched another way).
function pastHoles( elements : ElementView[], t : number ) : number | null {
    const from = elements.flatMap( ( e ) => e.ranges.map( ( r ) => r[0] ) ).filter( ( s ) => s > t ).sort( ( a, b ) => a - b );
    return from.find( ( s ) => elements.every( ( e ) => aheadOf( e, s ) >= CLOCK.lowWater ) ) ?? null;
}

// `jumped`: how far a clock well behind live jumped on (jumpTo), for the session to log, `recovered` where the delay was
// one that stalls built. `over`: how far it jumped over a hole.
export function step( state : ClockState, input : ClockInput ) : { state : ClockState, actions : ClockAction[], jumped? : number, recovered? : boolean, over? : number } {
    const { elements, now } = input;
    const actions : ClockAction[] = [];
    const ids = elements.map( ( e ) => e.id );
    const next : ClockState = { ...state };

    // every element back to its own speed: a picture always, a sound where it plays at another
    const ownSpeed = ( pictures : boolean ) => {
        for( const e of elements ) if( ( pictures && e.kind === 'video' ) || ( e.rate ?? 1 ) !== 1 ) actions.push( { type: 'rate', id: e.id, rate: 1 } );
        next.catching = next.slowing = false;
    };
    // `runs`: but for a shared screen that gets there by playing faster, from the next look on (goesOnTo)
    const seekAll = ( t : number, runs = false ) => {
        for( const e of elements ){
            if( runs && e !== leaderOf( elements ) && goesOnTo( e, t ) ) continue;
            if( Math.abs( e.currentTime - t ) > 0.001 ) actions.push( { type: 'seek', id: e.id, time: t } );
        }
        ownSpeed( true );
    };

    if( elements.length === 0 ){
        next.phase = 'starting';
        next.stalledAt = null;
        next.startingSince ??= now;
        return { state: next, actions };
    }

    // starting, or sent back to live
    const lead = leaderOf( elements );
    const tooFar = input.edge !== null && lead !== null && state.phase !== 'starting' && input.edge - lead.currentTime > CLOCK.maxBehind;
    if( state.phase === 'starting' || input.toLive || tooFar ){
        // a first start waits a moment for a lagging element that still loads; a jump to live does not
        const starting = state.phase === 'starting';
        const since = starting ? state.startingSince ?? now : now;
        const until = elements.every( ( e ) => e.ranges.length > 0 ) ? Math.min( ...elements.map( ( e ) => e.ranges[ e.ranges.length - 1 ][1] ) ) : null;
        const grew = until !== null && ( ! starting || state.startingUntil == null || until > state.startingUntil );
        const grewAt = grew ? now : starting ? state.startingGrewAt ?? null : null;
        const patient = starting && ! input.toLive && now - since < CLOCK.startWait && grewAt !== null && now - grewAt < CLOCK.startGrowing;
        const delay = input.delay + ( input.reserve ?? 0 );
        const t = startPoint( elements, input.edge, delay, patient, input.startLate );
        if( t === null ){
            if( state.phase !== 'starting' ){
                actions.push( { type: 'pause', ids } );
                ownSpeed( false );
                next.phase = 'starting';
                next.stalledAt = null;
                next.steadySince = null;
            }
            next.startingSince = since;
            next.startingUntil = until ?? ( starting ? state.startingUntil ?? null : null );
            next.startingGrewAt = grewAt;
            // held for a lagging element, not for one with nothing yet
            if( patient && startPoint( elements, input.edge, delay ) !== null ) next.held = ( starting ? state.held ?? 0 : 0 ) + 1;
            return { state: next, actions };
        }
        seekAll( t, ! starting );
        actions.push( { type: 'play', ids } );
        next.phase = 'playing';
        next.stalledAt = null;
        next.steadySince = now;
        next.startStalls = state.stalls;
        next.startingSince = next.startingUntil = next.startingGrewAt = null;
        next.held = starting ? state.held ?? 0 : 0;
        return { state: next, actions };
    }

    // While replacing the only buffered picture a browser can briefly report no ranges at all. Keep the
    // clock paused there until the new picture arrives.
    const t = ( lead ?? elements[0] ).currentTime;

    // a hole of those that are out, every element having what is past it: jumped (one that the rest can go on without is
    // not here: session.ts, unsent)
    //
    // While it buffers, one with less than it goes on with (resume) before such a hole has all there will be there, and a
    // piece between two holes was stood before for good. Before a short hole it is played up to it, jumped as it is
    // reached. Before a longer one it is out, jumped in the stall that is on: played, it stalled again at the hole, and
    // waited again.
    const holeIn = ( e : ElementView ) => {
        const ahead = aheadOf( e, t );
        const past = state.phase === 'buffering' && ahead < CLOCK.resume ? e.ranges.find( ( r ) => r[0] > t + ahead ) : undefined;
        return past ? past[0] - t : null;
    };
    const out = elements.filter( ( e ) => aheadOf( e, t ) < CLOCK.lowWater || ( holeIn( e ) ?? 0 ) > CLOCK.maxGap );
    if( out.length > 0 ){
        // from where what those that are out have ends, never into a piece they are to leave
        const over = pastHoles( elements, Math.max( ...out.map( ( e ) => t + aheadOf( e, t ) ) ) );
        const waited = state.phase === 'buffering' && state.stalledAt !== null && now - state.stalledAt >= CLOCK.holeWait;
        if( over !== null && ( over - t <= CLOCK.maxGap || waited ) ){
            seekAll( over );
            return { state: next, actions, over: over - t };
        }
    }

    if( state.phase === 'playing' ){
        if( out.length > 0 ){
            actions.push( { type: 'pause', ids } );
            ownSpeed( false );
            next.phase = 'buffering';
            next.stalledAt = now;
            next.steadySince = null;
            next.stalls = state.stalls + 1;
            // a delay won back too soon: the next waits longer
            if( state.recoveredAt != null && now - state.recoveredAt < ( state.recoverWait ?? CLOCK.recoverSteady ) ){
                next.recoverWait = Math.min( CLOCK.recoverSteadyMost, ( state.recoverWait ?? CLOCK.recoverSteady ) * 2 );
            }
            next.recoveredAt = null;
            return { state: next, actions };
        }
    } else if( state.phase === 'buffering' ){
        const waits = state.stalledAt !== null && now - state.stalledAt < CLOCK.reserveWait;
        const enough = CLOCK.resume + ( waits ? input.reserve ?? 0 : 0 );
        if( out.length === 0 && elements.every( ( e ) => aheadOf( e, t ) >= enough || holeIn( e ) !== null ) ){
            // Everyone where the one that leads is, then on together. One no further from it than it may be as they play, with
            // enough loaded where it is, goes on from there: sent 0.05 s back a shared screen's picture was decoded again from
            // its key frame, up to 30 s before (WordPlus Mesh 1.0.90), and stood for 2 to 5 s with all of it loaded, which its
            // device was taken for too weak for (2026-12-24).
            for( const e of elements ){
                const near = Math.abs( e.currentTime - t ) <= ( e.kind === 'audio' ? CLOCK.audioJump : CLOCK.videoJump ) && aheadOf( e, e.currentTime ) >= CLOCK.lowWater;
                if( e !== lead && ! near && ! goesOnTo( e, t ) ) actions.push( { type: 'seek', id: e.id, time: t } );
            }
            actions.push( { type: 'play', ids } );
            next.phase = 'playing';
            if( state.stalledAt !== null ) next.stalledMs = state.stalledMs + ( now - state.stalledAt );
            next.stalledAt = null;
            next.steadySince = now;
        }
        return { state: next, actions };
    }

    // well behind live, not by its connection, or by it long ago: there at once
    const jump = jumpTo( state, input, t, elements );
    if( jump !== null ){
        seekAll( jump.at );
        next.steadySince = now;
        if( ! jump.recovered ) return { state: next, actions, jumped: jump.at - t };
        // the delay the connection built is gone: what follows is the connection's again
        next.startStalls = state.stalls;
        next.recoveredAt = now;
        return { state: next, actions, jumped: jump.at - t, recovered: true };
    }

    // playing: kept playing, at the speed it catches up at or its own, and kept together
    next.catching = catchingUp( state, input, t, elements );
    next.slowing = ! next.catching && slowingDown( state, input, t );
    const rate = next.catching ? CLOCK.catchUpRate : next.slowing ? CLOCK.reserveRate : 1;
    const paused = elements.filter( ( e ) => e.paused ).map( ( e ) => e.id );
    if( paused.length > 0 ) actions.push( { type: 'play', ids: paused } );
    for( const e of elements ){
        if( e === lead ){
            if( ( e.rate ?? 1 ) !== rate ) actions.push( { type: 'rate', id: e.id, rate } );
            continue;
        }
        const drift = e.currentTime - t;
        if( e.kind === 'audio' ){
            const jump = state.jumps?.[ e.id ];
            if( Math.abs( drift ) > CLOCK.audioJump && ( ! jump || now - jump.at >= CLOCK.audioLand ) ){
                let ahead = jump?.ahead ?? 0;
                if( jump && now - jump.at <= CLOCK.audioLandWithin && Math.abs( drift ) <= CLOCK.audioAheadMost ){
                    ahead = Math.min( CLOCK.audioAheadMost, Math.max( 0, ahead - drift ) );
                }
                // never to where it has nothing
                const time = aheadOf( e, t + ahead ) >= CLOCK.resume ? t + ahead : t;
                actions.push( { type: 'seek', id: e.id, time } );
                next.jumps = { ...next.jumps, [ e.id ]: { at: now, ahead } };
            }
            if( ( e.rate ?? 1 ) !== rate ) actions.push( { type: 'rate', id: e.id, rate } );
            continue;
        }
        const coming = e.seekingMs !== undefined && e.seekingMs < CLOCK.videoLand;
        const jump = state.jumps?.[ e.id ];
        const chase = state.chases?.[ e.id ];
        if( ! coming && goesOnTo( e, t ) && -drift > ( chase ? CLOCK.videoNudge : CLOCK.chaseAbove ) && ( chase === undefined || now - chase < CLOCK.chaseMs ) ){
            if( chase === undefined ) next.chases = { ...next.chases, [ e.id ]: now };
            actions.push( { type: 'rate', id: e.id, rate: Math.min( CLOCK.chaseRate, rate - drift / CLOCK.chaseFor ) } );
            continue;
        }
        // there, or too slow for it, and sent there then
        if( chase !== undefined && ( -drift <= CLOCK.videoNudge || now - chase >= CLOCK.videoLand ) ){
            const { [ e.id ]: _, ...others } = next.chases ?? {};
            next.chases = others;
        }
        if( Math.abs( drift ) > CLOCK.videoJump ){
            const lately = jump !== undefined && now - jump.at <= CLOCK.videoLand;
            // a shared screen a late look let run past the sound waits for it too: sent back it would decode it all again
            if( ! coming && ( lately || e.farKeys ) && drift > 0 && drift <= CLOCK.videoAheadMost ){
                actions.push( { type: 'rate', id: e.id, rate: rate * CLOCK.videoWait } );
                continue;
            }
            if( ! coming ){
                let ahead = 0;
                if( lately ){
                    // as long as its way took; a fall since it was there says nothing of that
                    ahead = Math.min( CLOCK.videoAheadMost, Math.max( 0, jump.near ? jump.ahead : jump.ahead - drift ), Math.max( 0, aheadOf( e, t ) - CLOCK.lowWater ) );
                }
                actions.push( { type: 'seek', id: e.id, time: t + ahead } );
                next.jumps = { ...next.jumps, [ e.id ]: { at: now, ahead } };
            }
            actions.push( { type: 'rate', id: e.id, rate } );
            continue;
        }
        if( jump && ! jump.near && ! coming ) next.jumps = { ...next.jumps, [ e.id ]: { ...jump, near: true } };
        if( Math.abs( drift ) > CLOCK.videoNudge ){
            actions.push( { type: 'rate', id: e.id, rate: rate - Math.max( -CLOCK.videoRate, Math.min( CLOCK.videoRate, drift ) ) } );
        } else {
            actions.push( { type: 'rate', id: e.id, rate } );
        }
    }
    return { state: next, actions };
}

// Whether a picture behind where the stream plays, at `t`, gets there by playing faster: a shared screen's, not far
// behind or with no key frame on the way, all of it loaded from where it is.
export function goesOnTo( e : ElementView, t : number ) : boolean {
    const none = e.nextKey !== undefined && ( e.nextKey === null || e.nextKey > t );
    return !! e.farKeys && e.currentTime <= t && t - e.currentTime <= ( none ? CLOCK.chaseFar : CLOCK.chaseWithin )
        && e.ranges.some( ( r ) => r[0] <= e.currentTime + 0.001 && r[1] >= t + CLOCK.lowWater );
}

// Where a clock that plays jumps to, or null: further than jumpAbove past the delay it aims at with no stall since it
// started, jumpSteady ms into it, or further than recoverAbove past it with stalls since, the connection holding for
// recoverSteady ms (`recovered`), to that delay once every element has it loaded (startPoint, within catchUpAbove of
// it), never to the end of what is loaded so far, where it would soon stall.
function jumpTo( state : ClockState, input : ClockInput, t : number, elements : ElementView[] ) : { at : number, recovered : boolean } | null {
    if( input.edge === null || state.steadySince == null ) return null;
    const recovered = state.stalls !== ( state.startStalls ?? 0 );
    const steady = recovered ? state.recoverWait ?? CLOCK.recoverSteady : CLOCK.jumpSteady;
    const above = recovered ? CLOCK.recoverAbove : CLOCK.jumpAbove;
    if( input.now - state.steadySince < steady ) return null;
    const target = catchUpTarget( state, input.delay, input.reserve );
    if( input.edge - t - target <= above ) return null;
    const at = startPoint( elements, input.edge, target );
    if( at === null || input.edge - target - at > CLOCK.catchUpAbove ) return null;
    return at - t > above ? { at, recovered } : null;
}

// The delay a catch-up aims at: the start's, and more for each stall so far (at most catchUpStallsMost of them), or its
// reserve.
export function catchUpTarget( state : ClockState, delay : number, reserve = 0 ) : number {
    return delay + Math.max( reserve, CLOCK.catchUpPerStall * Math.min( state.stalls, CLOCK.catchUpStallsMost ) );
}

// Whether it plays slower now: speech alone, nearer to live than its reserve asks, or its viewer.
function slowingDown( state : ClockState, input : ClockInput, t : number ) : boolean {
    if( ! input.catchUp || ! input.reserve && ! input.chosen || input.edge === null ) return false;
    return input.edge - t < input.delay + ( input.reserve ?? 0 ) - ( state.slowing ? 0 : CLOCK.reserveShort );
}

// Whether it plays faster now: speech alone, a minute without a stall, enough ahead of every element, and further
// behind live than it aims at, by catchUpAbove to begin and catchUpTo to go on.
function catchingUp( state : ClockState, input : ClockInput, t : number, elements : ElementView[] ) : boolean {
    if( ! input.catchUp || input.edge === null || state.steadySince == null ) return false;
    if( input.now - state.steadySince < CLOCK.catchUpSteady ) return false;
    if( elements.some( ( e ) => aheadOf( e, t ) < CLOCK.resume ) ) return false;
    const over = input.edge - t - catchUpTarget( state, input.delay, input.reserve );
    return over > ( state.catching ? CLOCK.catchUpTo : CLOCK.catchUpAbove );
}
