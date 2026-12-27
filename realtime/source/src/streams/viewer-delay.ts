// How far behind live the viewers of a stream watch, as its streamer sets it (client.ts, setDelay): the longer, the more
// of a slow moment on a viewer's connection plays from what they have ahead, their picture going on at its size. Where a
// connection needs more, its player goes further back by itself (chunks/session.ts, reserve). Null, as near live as each
// connection allows, for an app that sets none.

// The shortest and the longest, s: up to half of what the nodes keep (about a minute), so that a stall or two on top
// never reaches past it.
const LEAST_S = 2, MOST_S = 30;
// Over WebRTC a browser holds no more than this (jitterBufferTarget).
const WEBRTC_MOST_S = 4;
// The maximum video playout delay the stream room advertises (STREAM_PLAYOUT_DELAY). A path that needs
// longer to repair packets can raise it. The target the browser accepts can be larger than what it plays.
export const ROOM_VIDEO_MS = 2000;
export const ROOM_MIN_MS = 300;
// A packet for the browser to open the sound, and the time for the picture to reach the next measured
// sound delay. The browser grows a sound buffer by about 75 to 180 ms each second.
const OPEN_MS = 20;
const STEP_MS = 200;
const LEAD_MS = 70;

// A delay as it is kept or asked for, or null for none and for anything that is not one: within those two.
export function cleanDelay( s : unknown ) : number | null {
    const n = typeof s === 'number' && Number.isFinite( s ) ? s : 0;
    return n <= 0 ? null : Math.min( MOST_S, Math.max( LEAST_S, n ) );
}

// ... as long as WebRTC holds what arrives for it, ms.
export const webrtcHoldMs = ( delay : number | null ) : number => Math.min( WEBRTC_MOST_S, delay ?? 0 ) * 1000;

// A receiver either collects a sound until it is attached, or plays it straight away and grows its
// buffer by stretching it. In the first case let it collect the sound. In the second, attach as soon as
// the picture is ready and bring it along with the sound until both are at the requested hold. A clock
// cannot tell which the browser does, but the samples it has already played can.
export function fillSound( receiver : RTCRtpReceiver, hold : number, play : () => void, picture : ( ms : number | null ) => boolean ) : () => void {
    let done = false, busy = false, playing = false;
    let delay = 0, emitted = 0;
    const open = () => {
        if( playing ) return;
        playing = true;
        play();
    };
    const cancel = () => {
        done = true;
        clearInterval( check );
        clearTimeout( start );
        clearTimeout( limit );
        picture( null );
    };
    const finish = () => {
        cancel();
        open();
    };
    // Never wait on a missing picture or an unavailable or slow stats report past the hold.
    const start = setTimeout( () => emitted ? open() : finish(), hold - OPEN_MS );
    // Even an interrupted or muted track must let go of its picture.
    const limit = setTimeout( finish, 30_000 );
    const check = setInterval( async () => {
        if( busy ) return;
        busy = true;
        let stats : RTCStatsReport | undefined;
        try { stats = await receiver.getStats?.(); } catch { return; } finally { busy = false; }
        if( done ) return;
        let total = 0, samples = 0;
        stats?.forEach( s => {
            if( s.type !== 'inbound-rtp' || ! ( s.jitterBufferDelay > 0 ) ) return;
            total += s.jitterBufferDelay;
            samples += s.jitterBufferEmittedCount;
        } );
        if( ! ( samples > emitted ) ) return;
        const ms = ( total - delay ) * 1000 / ( samples - emitted );
        delay = total;
        emitted = samples;
        if( ms + LEAD_MS >= ROOM_VIDEO_MS ) finish();
        else if( picture( Math.max( ROOM_MIN_MS, Math.round( ms + LEAD_MS ) ) ) ) open();
    }, STEP_MS );
    return cancel;
}
