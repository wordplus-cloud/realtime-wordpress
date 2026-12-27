import {uncover} from "./still.js";
import {aheadOfThis, edgeOf, parseMaster, parseMedia, type MediaPlaylist, type Segment, type Variant} from "./m3u8.js";
import {FreezeWatch, type FrameReading, SCREEN_GAP_MS} from "./freezes.js";
import {rangeAt} from "./clock.js";
import {ABR, needOf} from "./abr.js";
import {PictureBuffer, upTo} from "./buffer.js";
import type {ChunkPlayedTrack} from "../protocol.js";

// One person's camera or microphone, or their shared screen or its sound, watched in chunks (session.ts): what the
// stream views attach to their <video> or <audio> as they attach a track of the RTC client's (`attach`, `detach`,
// `sid`), filled from the mesh node over a MediaSource (ManagedMediaSource on Safari). The loader asks for each part directly, which the node holds until it is
// cut, and the segment's playlist once per segment (its init, a gap, the last segment's end), so it costs about a
// request a part. Behind live, what is cut already comes faster than a round trip a part: a segment cut already comes
// whole, in one request, into the buffer as its bytes arrive, the parts of the one being cut that the playlist lists
// are asked for together, and a segment a delta update left out is read in the whole playlist. One after the other, a
// 400 ms round trip made each 0.4 s part cost more than its length, and a phone's viewer fell further behind every
// second until the clock gave up and jumped to live. Asked for together, a cut segment's five parts shared a thin line
// and the first, which a stall waits for, came with the last (the mesh's player test, MSENGINE_CHUNKS_HARD, 2026-12-08).
// Sizes change at a segment's start, where every size has a key frame, but for a segment the node cut on an ordinary
// frame, which a size waits past (keyPart).

export type ChunkKind = 'video' | 'audio';
// What it is of its person's, in the words of their `played` report (protocol.ts).
export type ChunkSource = ChunkPlayedTrack[ 'source' ];

// What a track asks of its session.
export interface TrackHost {
    // It was attached to an element, with nothing in it yet.
    attached() : void;
    // The stream's base, as the session has it now (renewed, or another node's).
    base() : string;
    // The point the stream plays at now, on the chunks' clock, or null before it plays: where a track attached anew
    // starts from.
    // `ahead`, s: for a picture joining the stream as it plays, how long its first segment takes to come, where the
    // stream will play by then (the session's own margin added), so it never starts on what has played already.
    playhead( ahead? : number ) : number | null;
    // Where it will start, before it plays: as far behind the newest point cut as it is to, or null while none is known.
    begins?() : number | null;
    // How far behind the newest point cut it is to play, s.
    behind?() : number;
    // A viewer coming from a playing room has already waited for the stream to start.
    returning?() : boolean;
    // A new link once this one is refused with `status` (401 or 403) as expired, as a node refuses one with 401 and a
    // pull zone with 403 (its answer to any token it refuses); false when there is none, or a new link mends nothing.
    renew( status : number ) : Promise<boolean>;
    // Something changed that the clock should look at: data appended, an element attached.
    changed() : void;
    // The newest point cut, as this track saw it.
    edge( t : number ) : void;
    // It cannot go on: the session shows the stream another way.
    failed( reason : string ) : void;
    // A good answer from where it fetches: what keeps the session on the chunks while their index is out of reach, and
    // what a part's says of the index (WordPlus Mesh 1.0.82: Live-Index, Live-Speaking).
    good?( res? : Response ) : void;
    // Whether the stream is meant to be playing now (not starting, stalled or paused by the clock): a picture's gap
    // between frames counts as a freeze only then.
    playing?() : boolean;
    log( line : string ) : void;
    // The size a camera starts with, of its sizes (largest first).
    startSize( variants : Variant[], element : HTMLMediaElement | null ) : number;
}

type MS = MediaSource & { readyState : ReadyState };
type Ctor = { new () : MS, isTypeSupported( type : string ) : boolean };

export function mediaSourceCtor() : Ctor | null {
    const w = globalThis as unknown as { ManagedMediaSource? : Ctor, MediaSource? : Ctor };
    return w.ManagedMediaSource ?? w.MediaSource ?? null;
}

export const SOUND_TYPE = 'audio/mp4; codecs="opus"';
// The sound in WebM, the same frames the node rewraps (WordPlus Mesh 1.0.79, its live_webm.go), for Safari: its
// MediaSource, an iPhone's ManagedMediaSource and a Mac's, takes Opus in WebM and not in MP4 (iOS 26.5, 2026-12-09), so
// an iPhone watched over WebRTC.
export const SOUND_WEBM = 'audio/webm; codecs="opus"';
export const pictureType = ( codec : string ) => 'video/mp4; codecs="' + codec + '"';

// The sound's type this browser plays over a MediaSource: Opus in MP4, else in WebM; null for neither.
export function soundType() : string | null {
    if( plays( SOUND_TYPE ) ) return SOUND_TYPE;
    return plays( SOUND_WEBM ) ? SOUND_WEBM : null;
}

// The node's answer that a part is its segment's last (WordPlus Mesh 1.0.79): the next asked for is the next segment's
// first, never one past the end, which the node holds until the segment ends and answers 404, one a segment for each
// track in the browser's console.
const LAST_HEADER = 'Live-Last-Part';
// The node's answer naming the init a part's segment decodes with, and saying the part was the newest cut (WordPlus Mesh
// 1.0.81): at the live edge the next segment's first part is asked for straight after a segment's last, with no
// playlist between, a request a segment less for each track. Never said through a pull zone, whose cache keeps a part.
const INIT_HEADER = 'Live-Init';
const NEWEST_HEADER = 'Live-Newest';

// Where a decoder with nothing to go on may start in a segment: its first part that starts on a key frame
// (INDEPENDENT=YES). 0 for a segment whose parts the playlist no longer lists, taken to start on one as nearly all do,
// and -1 when none cut so far does.
export function keyPart( segment : Segment ) : number {
    if( segment.parts.length === 0 ) return 0;
    return segment.parts.findIndex( ( p ) => p.independent );
}

// How many segments back a shared screen's decoder looks for a key frame to start on. Its node asks its sharer for one
// only for a player that needs one (WordPlus Mesh 1.0.87, keyQuery), and none for a player starting with one in the
// newest three segments, which this finds wherever in its segment the stream plays. Before, at every second segment's
// start, others' asks between putting one off to 8 s after the last at most (1.0.84 to 1.0.86, liveKeyMost).
const SCREEN_KEYS_WITHIN = 4;
// ... and how far behind live, s, one starts from the key frame before however old it is, asking for none: one asked for
// comes at the newest point, that much later than where it starts. Past the newest three segments, where its node looks.
const SCREEN_BACK_S = 6;

// The segment a shared screen's decoder starts in to show the stream from `at`, `seg` the one `at` is in: the newest up
// to it with a part on a key frame at `at` or before, else `seg` (load then waits for the next that has one). Waited
// for, as a camera's odd segment without one is, every second start of a screen would come up to 4 s late, and one
// tried again after a failure would leave a hole. Its segments are a few frames a second as it stands still: light.
export function keyedFor( segments : Segment[], seg : Segment, at : number, within = SCREEN_KEYS_WITHIN ) : Segment {
    const from = segments.indexOf( seg );
    for( let i = from; i >= 0 && i > from - within && ! segments[i].gap; i-- ){
        const key = keyPart( segments[i] );
        if( key < 0 ) continue;
        const starts = segments[i].parts.slice( 0, key ).reduce( ( t, p ) => t + p.duration, segments[i].start );
        if( starts <= at + 0.001 ) return segments[i];
    }
    return seg;
}

// A sound's channels, as its init says them: 2 where its sender marks it stereo (the studio's original sound, an
// encoder's), 1 for a microphone; null where the init has none. In MP4 the Opus box's OutputChannelCount, after its
// version; in WebM the OpusHead's (its CodecPrivate), after its magic and version.
export function opusChannels( init : ArrayBuffer ) : number | null {
    const b = new Uint8Array( init );
    for( let i = 4; i + 5 < b.length; i++ ){
        // the box's type, after its size
        if( b[i] === 0x64 && b[ i + 1 ] === 0x4f && b[ i + 2 ] === 0x70 && b[ i + 3 ] === 0x73 ) return b[ i + 5 ] || null;
    }
    const head = [ 0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64 ]; // OpusHead
    for( let i = 0; i + 9 < b.length; i++ ){
        if( head.every( ( x, j ) => b[ i + j ] === x ) ) return b[ i + 9 ] || null;
    }
    return null;
}

// Whether this browser plays a type over a MediaSource.
export function plays( type : string ) : boolean {
    const ctor = mediaSourceCtor();
    try {
        return !! ctor && ctor.isTypeSupported( type );
    } catch ( e ) {
        return false;
    }
}

// The sizes this browser plays, by the profile and level the node read from each one's own stream: an Ultra HD picture's
// is past what some phones and televisions take, whose viewers get the size under it. None it says it plays: all as they
// are, for the one tried to say so (`codec`).
export function playable( sizes : Variant[] ) : Variant[] {
    const some = sizes.filter( ( v ) => v.codec === '' || plays( pictureType( v.codec ) ) );
    return some.length > 0 ? some : sizes;
}

// Before leaving a working room, check a track that the index listed without any media.
// The sender may have changed sizes in the meantime. One playable size is enough.
export async function hasMedia( base : string, id : string, camera : boolean, signal : AbortSignal ) : Promise<boolean> {
    const read = async ( path : string ) => {
        const res = await fetch( base + encodeURIComponent( id ) + '/' + path, { cache: 'no-store', signal } );
        if( res.ok ) return res.text();
        await res.body?.cancel();
        return '';
    };
    const paths = camera ? playable( parseMaster( await read( 'master.m3u8' ) ) ).map( v => v.uri ) : [ '0/index.m3u8' ];
    for( const path of paths ){
        if( ! /^\d+\/index\.m3u8$/.test( path ) ) continue;
        const list = parseMedia( await read( path ) );
        if( list.segments.some( s => ! s.gap && s.map && s.duration > 0 ) ) return true;
    }
    return false;
}

// Whether a media buffer opens in this page now, within `ms`: a viewer's WebRTC picture is left for the chunks only then
// (client.ts, chunksBack). On some iPhones and iPads it never did, the page most likely out of sight: no request of a
// track was ever made, the viewer had nothing for 20 s, and again each minute after (2026-12-13, 30 such starts on one
// site). In Safari of iOS 26.4 and 27.0 a buffer given to an element while its tab was behind another did not open in the
// 9 s watched (the Simulator, 2026-12-18), one given in sight stayed open there. Tried on an element of its own, muted, never played and
// never on the page. True where there is no page to try it on.
export function mediaOpens( ms : number ) : Promise<boolean> {
    const ctor = mediaSourceCtor();
    if( typeof document === 'undefined' || typeof document.createElement !== 'function' ) return Promise.resolve( true );
    if( ! ctor ) return Promise.resolve( false );
    return new Promise( ( resolve ) => {
        let url = '';
        let element : HTMLVideoElement | null = null;
        const done = ( opened : boolean ) => {
            clearTimeout( timer );
            if( element ){
                element.removeAttribute( 'src' );
                try { element.load(); } catch ( e ) {}
            }
            if( url ) URL.revokeObjectURL( url );
            resolve( opened );
        };
        const timer = setTimeout( () => done( false ), ms );
        try {
            element = document.createElement( 'video' );
            element.muted = true;
            element.autoplay = false;
            ( element as HTMLMediaElement & { disableRemotePlayback? : boolean } ).disableRemotePlayback = true;
            const source = new ctor();
            source.addEventListener( 'sourceopen', () => done( true ), { once: true } );
            url = URL.createObjectURL( source );
            element.src = url;
        } catch ( e ) {
            done( false );
        }
    } );
}

class Refused extends Error {
    constructor( readonly status : number, message : string ){ super( message ); }
}

// A size of a picture its other sizes are this far past, s, is one its sender stopped: a browser whose upload is too
// narrow sends a frame of a size and then no more of it, and its node goes on naming it, its playlists holding each
// request until they time out. A large player waited 16 to 25 s on one (the lab, 2026-12-19). More than a segment, and
// more than a large size's frames come later than a small one's: a 1080p screen's are 1.0 to 1.6 s old.
const STOPPED_S = 2.5;
// ... left alone this long, ms, then one to go up to again if it goes on by then
const STOPPED_MS = 15_000;
// The node numbers a track's segments by the 2 s they are cut at (its liveConfig), however long one lasted. Counted by the
// length of its last one, which a size that stops ends early, it read 2.03 s behind as it was 2.1 to 3.3 s, and another
// was waited on for 8 s (the lab, 2026-12-20).
const SEGMENT_S = 2;
// A larger size is waited for until the size before has this long left to play, s, and two round trips to go on with it.
const SWITCH_LEFT_S = 0.3;
// A picture with nothing new this long, ms, looks whether its other sizes went on.
const STILL_MS = 2_000;
const STILL_MOST_MS = 8_000;
// Nothing new of a track this long, ms, past when its next part was due: nothing of it comes (silent).
const SILENT_MS = 500;
// ... and a part whose bytes stopped coming is still on its way for this long
const HELD_MS = 4_000;
// ... and something new after nothing for this many parts' length: its connection stood, and is back (backAt)
const BACK_PARTS = 2;
// A picture's sizes read once more this long, ms, after its setup changed.
const SIZES_AGAIN_MS = 5_000;
// A playlist refused sooner than this, ms, is asked for again this long after: one asked past what a size has is refused
// at once, and was asked for 25 times a second (the lab, 2026-12-19).
const REFUSED_PAUSE_MS = 300;

// A request with no answer, the connection it went over gone (another Wi-Fi, a VPN, any network of the device's that comes
// or goes: Chrome drops all it has), is asked again as it was after these, ms. A part goes into the buffer only once it is
// in whole, so its decoder goes on from it. Loaded again from the start (load), a shared screen waited for its next key
// frame, 1.5 to 2.5 s with no picture (2026-12-25, the lab). For 3 s in all, about what is in hand to play (session.ts,
// delay) and well within what a node keeps of its parts: a network away for 1.2 s, as one Wi-Fi hands over to another,
// was started over from after half a second, and the picture stopped. One that fails on is load's, which starts over.
const ASK_AGAIN_MS = [ 0, 150, 350, 500, 500, 500, 500, 500 ];
// One request with no answer or no more bytes, ms. Give the node time to cut a part and the connection several round
// trips (reading). With the usual 0.4 s parts this still leaves time for a replacement before a short buffer runs out.
const PART_IDLE_MS = 1_200;
// A request the node holds for a future part is normally answered within three target durations (9 s).
const PART_HOLD_MS = 12_000;
type ReadProgress = ( appended? : boolean ) => void;
// How long a failing track keeps trying before it gives up, ms.
const GIVE_UP_MS = 15_000;
// Kept behind the playhead; older is removed.
const KEEP_BEHIND = 20;
// What a shared screen's sizes take, as last known, says what they take now for this long, ms; asked of its node again
// this often while a larger one may be loaded.
const TAKES_KEPT_MS = 30_000;
const RATES_AGAIN_MS = 8_000;
// More media errors than this within the time: the stream is watched another way.
const MEDIA_ERRORS_MOST = 3;
const MEDIA_ERRORS_WITHIN_MS = 60_000;
// A part coming (flowRate): measured once it came for minMs and minBytes (the least a sample takes), and no more
// once its bytes stopped coming for quietMs. What comes now (freshRate): over freshMs, no gap over gapMs in them.
export const FLOW = { minMs: 500, minBytes: 4000, quietMs: 1000, freshMs: 600, gapMs: 250, confirmMs: 100 };
// A shared screen's bytes that came within this, half the time a part plays, say its connection carries the size they
// are of, whatever their rate (sample): as it stands still only its key frames measure at all, 17 kB at 720p in a
// round trip or two, which reads as 1.4 Mbit/s at 100 ms of it, under what a 1080p screen takes as it moves.
export const SCREEN_QUICK_MS = 200;
// A larger size measured beside the one it loads (tries): this many of its newest segments, for four round trips within
// these, ms, and at least so many bytes to go by. Given up where no answer comes in answerMs.
const TRIES = { segments: 3, leastMs: 300, mostMs: 800, leastBytes: 50_000, answerMs: 3_000 };
// The most parts of the segment being cut asked for at once, of those cut already: a segment's (2 s of 0.4 s parts).
// They are answered at once, so none holds a connection waiting, and a browser on HTTP/1.1, six connections to a host,
// is never left without one. A segment cut already comes whole instead (whole()).
const AHEAD = 5;
// A playlist in hand lists the segments behind the newest for this long, ms: past it, asked for again before the next
// segment, so the newest it shows (the session's edge) is never older than that by much.
export const REUSE_LISTED_MS = 4_000;

// At most one part old at the switch. Never start a viewer from a stale cut.
export const FIRST_CUT_MS = 400;
// A segment coming whole goes into the buffer in pieces of at least this many bytes as they arrive, so a thin line
// plays its first part while the rest comes.
const STREAM_PIECE = 8_000;

// A part as it came: its bytes, whether the node said it is its segment's last, the init its segment decodes with
// (null from a node before 1.0.81), and whether it was the newest cut.
interface Part { data : ArrayBuffer, last : boolean, init : string | null, newest : boolean }

// A request whose answer may never be awaited (the parts asked for past where a segment ended): its failure is the
// awaiting code's, else nobody's.
function quiet<T>( p : Promise<T> ) : Promise<T> {
    p.catch( () => {} );
    return p;
}

// Pieces of a body as one buffer.
function join( pieces : Uint8Array[], bytes : number ) : ArrayBuffer {
    if( pieces.length === 1 && pieces[0].byteOffset === 0 && pieces[0].byteLength === pieces[0].buffer.byteLength ) return pieces[0].buffer as ArrayBuffer;
    const out = new Uint8Array( bytes );
    let at = 0;
    for( const p of pieces ){
        out.set( p, at );
        at += p.byteLength;
    }
    return out.buffer;
}

// The middle of some numbers (the upper of the two middle ones for an even count), as a picture's speed is taken.
function medianOf( values : number[] ) : number {
    const sorted = [ ...values ].sort( ( a, b ) => a - b );
    return sorted[ Math.floor( sorted.length / 2 ) ];
}

export class ChunkTrack {
    readonly mediaStreamTrack : { id : string };
    // What the views key their elements by.
    readonly sid : string;
    element : HTMLMediaElement | null = null;
    // A camera's sizes, largest first, once its master playlist came; the size it loads now.
    variants : Variant[] = [];
    size = -1;
    // Its picture's bits a second as it arrives, the median of the last parts, and of the last three (recent), which a
    // link that just got narrower shows first.
    measured : number | null = null;
    recent : number | null = null;
    // A sound's channels, once its init came (opusChannels): whether it is speech, which may be played faster.
    channels : number | null = null;
    // What went into its buffer since it was made, bytes: its bits a second in the statistics (the session's look()).
    received = 0;

    private ms : MS | null = null;
    // whether the buffer of the element it is attached to ever opened (sourceopen)
    private open = false;
    private sb : SourceBuffer | null = null;
    private url : string | null = null;
    private run = 0;
    private abort : AbortController | null = null;
    private type = '';
    private init : string | null = null;
    private samples : Array<{ rate : number, at : number }> = [];
    // a picture's key frames in its buffer, which it is trimmed at, and what the size it loads takes now (buffer.ts)
    private readonly held = new PictureBuffer();
    // what a shared screen's sizes took as it loaded them last, by their playlists, and when; when its sizes' rates were
    // asked for last (takesOf)
    private took = new Map<string, { rate : number, at : number }>();
    private ratesAskedAt = 0;
    private ratesAt = 0;
    private wantSize : number | null = null;
    // Until when the size asked for waits for a key frame that comes anyway (setSize), Date.now(); 0 for one asked at once.
    private patientUntil = 0;
    // The larger size asked for, until its playlist says it is still sent (checkUp): no segment is switched before.
    private unsure : number | null = null;
    // The size it waits to go to, its playlist asked for (within): `size` is the one before until that is in, as the
    // session may ask for another meanwhile.
    private trying : number | null = null;
    // The larger size that had nothing of a segment in time (within), to be asked about before it is gone to again.
    private tardy : number | null = null;
    // A shared screen's size whose segment had no key frame to switch at: its switch at the next one waits however long
    // that one's key frame takes to be cut, as a tardy size's does. Timed by what the size before has left to play, a key
    // frame of a busy page at 1080p came later than that each time, the try after had none again, and a viewer stayed a
    // size down for good (the lab, 2026-12-21, on a node that keys a screen only as a viewer needs it).
    private keyAwaited : number | null = null;
    // The sizes their sender stopped (STOPPED_S), each until when it is left alone (Date.now()).
    private stoppedSizes = new Map<number, number>();
    // A size can be listed as current by all the others but serve an empty playlist itself.
    // Remember that direct answer until the next check, even across a rendition report.
    private emptySizes = new Map<number, number>();
    // The name of the last init loaded, whichever the size, and its sizes read again since it changed (sizesChanged).
    private setup : string | null = null;
    private newSizes : Variant[] | null = null;
    private sizesTimer : ReturnType<typeof setTimeout> | null = null;
    private stillTimer : ReturnType<typeof setTimeout> | null = null;
    // when stillTimer looks (Date.now()), and whether a look waits on its playlist now
    private stillAt = 0;
    private looking = false;
    // While a playlist just checked confirms that there really is no next part, leave its request open.
    private noPartUntil = 0;
    // The end of the newest it ever loaded, s, and when that came (Date.now()): silent().
    private newest = -Infinity;
    private newestAt = 0;
    // When something new of it came again after nothing for BACK_PARTS, 0 while it always came (Date.now()).
    backAt = 0;
    // When the size it loads, or is to load, last changed (Date.now()).
    sizedAt = 0;
    // when it began to load the size it loads (Date.now()): one asked for waits for the next segment
    loadsAt = 0;
    // a larger size measured beside the one it loads (tries): until when what comes is shared with it (Date.now())
    triesUntil = 0;
    // Switched at once (switchNow), nothing of the new size in its buffer yet: what it buffered past where the stream
    // plays is still the size before's, which the new size's first bytes take away.
    switching = false;
    // The segment it loads, and where that ends in the media's time, once known; the segment the next run starts in
    // (switchNow).
    private loadingMsn : number | null = null;
    private segEnd : number | null = null;
    private from : number | null = null;
    // A segment's length, s, as the last one cut to its end was: where one taken part by part at the newest ends.
    private segDuration = 2;
    private stopped = false;
    // everything it had let go (reload): how many times, and while the browser takes it out
    private era = 0;
    private emptying = false;
    private failingSince : number | null = null;
    private emptyLists = 0;
    // The time spent waiting for the first size still counts if the next size also
    // has no parts. While waiting for that answer the camera may still be playable.
    waitingForSize = false;
    private mediaErrors : number[] = [];
    // its requests whose bytes are coming (flow). One the node holds until its part is cut (asked early, early) brings
    // none and counts from its first.
    private inflight = 0;
    // Parts asked for before their turn on a long round trip (depth), by `msn.i`, each with what stops it alone: each
    // answer taken once, by take(), and those no longer wanted stopped (drop).
    private early = new Map<string, { part : Promise<Part | null>, stop : AbortController }>();
    // Round trips, ms, the newest few: from asking to the answer of what the node had already (an init, a whole
    // segment, a part cut before a newer one), never of one it held until cut.
    private trips : number[] = [];
    private aheadUntil = 0;
    // A segment's parts, as many as the longest of the last three cut to their end had (segEnded), and a part's length,
    // s, as its playlist says.
    private segParts = 5;
    private segCounts : number[] = [];
    private partLength = 0.4;
    // A picture's requests coming, all of them together, as their bytes come (flowRate, sample): from when a head came
    // while none of the others was coming, or the sample before was made, their bytes since and when the last came, all
    // Date.now(). Parts asked for together share the connection, and what they bring together is what it carries: each
    // of a share would measure a share, and none alone measure nothing, on a long round trip where the next part is
    // always on its way (early).
    private flow : {
        from : number, bytes : number, last : number,
        parallel? : { at : number, bytes : number }, checked? : boolean, atClose? : number
    } | null = null;
    // what came of a picture in the last FLOW.freshMs, and since when its bytes come one after the other (freshRate)
    private runFrom = 0;
    private arrived : Array<{ at : number, bytes : number }> = [];
    // a segment coming whole is partly in the buffer: the buffer's parser holds the rest of a fragment it began
    private partial = false;
    // a picture's frames as they are shown, for its freezes (freezes.ts)
    private readonly frames : FreezeWatch;

    constructor( readonly kind : ChunkKind, readonly track : string, private host : TrackHost, readonly source : ChunkSource = kind === 'video' ? 'camera' : 'microphone' ){
        this.sid = 'chunks-' + track;
        this.mediaStreamTrack = { id: this.sid };
        this.frames = new FreezeWatch( undefined, source === 'screen' ? SCREEN_GAP_MS : 0 );
    }

    // The first cut fetched while WebRTC is still playing. No second decoder or
    // audio element. The normal loader takes it once, only at the same position.
    private first : { base : string, at : number, size : number, playlist : MediaPlaylist, msn : number, map : string, init : ArrayBuffer, media : ArrayBuffer, parts : ArrayBuffer[] } | null = null;

    async prepare( element : HTMLMediaElement, signal : AbortSignal ){
        if( ! /^[\w-]+$/.test( this.track ) || signal.aborted ) return;
        const base = this.host.base();
        const read = async ( path : string ) => {
            this.asked++;
            this.requests++;
            const res = await fetch( base + path, { cache: 'no-store', signal } );
            if( ! res.ok ){
                await res.body?.cancel();
                throw new Error( 'cut unavailable' );
            }
            return res;
        };
        if( this.kind === 'video' ){
            this.variants = playable( parseMaster( await ( await read( this.track + '/master.m3u8' ) ).text() ) );
            if( ! this.variants.length ) throw new Error( 'no sizes' );
            this.ratesAt = this.ratesAskedAt = Date.now();
        }
        // Recheck the size against the actual player and its share of the stream
        // once it attaches. The room might have a different layout.
        let size = this.kind === 'video' ? this.host.startSize( this.variants, element ) : this.size;
        let dir : string, playlist : MediaPlaylist;
        for( let tried = 0; ; tried++ ){
            dir = this.dir( size );
            if( ! /^[\w-]+\/\d+\/$/.test( dir ) ) return;
            playlist = parseMedia( await ( await read( dir + 'index.m3u8' ) ).text() );
            if( this.kind !== 'video' || ! this.sizeNotSent( playlist, size ) ) break;
            // The index can still name a size the camera stopped sending.
            const other = this.sent( size );
            if( other === size || tried + 1 >= this.variants.length ) throw new Error( 'no picture' );
            size = other;
        }
        const at = Date.now();
        const last = [ ...playlist.segments ].reverse().find( s => s.done );
        if( ! last || last.gap || ! ( last.duration > 0 ) || ! last.map || ! /^init[\w.-]*\.mp4$/.test( last.map )
            || ( this.kind === 'video' && keyPart( last ) !== 0 ) ) return;
        const webm = this.kind === 'audio' && soundType() === SOUND_WEBM;
        const suffix = webm ? '.webm' : '.m4s';
        const paths = [ webm ? last.map.replace( /\.mp4$/, '.webm' ) : last.map, 's' + last.msn + suffix ];
        // Near the end of a segment the clock needs a little of the next one
        // too. Only take parts followed by another, so neither can be the last.
        const next = playlist.segments[ playlist.segments.length - 1 ];
        if( next.msn === last.msn + 1 && ! next.gap && next.map === last.map && next.parts.length >= 3
            && ( this.kind !== 'video' || keyPart( next ) === 0 ) ){
            paths.push( 'p' + next.msn + '.0' + suffix, 'p' + next.msn + '.1' + suffix );
        }
        const [ init, media, ...parts ] = await Promise.all( paths.map( async path => ( await read( dir + path ) ).arrayBuffer() ) );
        if( signal.aborted || ! init.byteLength || ! media.byteLength || parts.some( p => ! p.byteLength ) || Date.now() - at > FIRST_CUT_MS ) throw new Error( 'late cut' );
        this.first = { base, size, at, playlist, msn: last.msn, map: last.map, init, media, parts };
    }

    // The views' way in: this track's media in element.
    attach( element : HTMLMediaElement ) : HTMLMediaElement {
        if( this.element === element ) return element;
        if( this.element ) this.detach( this.element );
        const ctor = mediaSourceCtor();
        if( ! ctor ){
            this.host.failed( 'unsupported' );
            return element;
        }
        this.element = element;
        element.autoplay = false;
        ( element as HTMLMediaElement & { disableRemotePlayback? : boolean } ).disableRemotePlayback = true;
        const ms = new ctor();
        this.ms = ms;
        this.held.clear();
        this.open = false;
        this.url = URL.createObjectURL( ms );
        element.src = this.url;
        ms.addEventListener( 'sourceopen', () => {
            if( this.ms !== ms ) return;
            this.open = true;
            this.load();
        }, { once: true } );
        element.addEventListener( 'loadeddata', this.onData );
        element.addEventListener( 'error', this.onError );
        if( this.kind === 'video' ) this.frames.start( element, () => this.host.playing?.() ?? true );
        this.host.attached();
        this.host.changed();
        return element;
    }

    detach( element? : HTMLMediaElement ) : HTMLMediaElement[] {
        const el = this.element;
        if( ! el || ( element && element !== el ) ) return [];
        this.halt();
        if( this.sizesTimer !== null ) clearTimeout( this.sizesTimer );
        this.sizesTimer = null;
        this.frames.stop();
        el.removeEventListener( 'loadeddata', this.onData );
        el.removeEventListener( 'error', this.onError );
        if( this.kind === 'video' ) uncover( el as HTMLVideoElement );
        el.pause();
        el.removeAttribute( 'src' );
        try { el.load(); } catch ( e ) {}
        if( this.url ) URL.revokeObjectURL( this.url );
        this.url = null;
        this.ms = null;
        this.sb = null;
        this.init = null;
        this.newest = -Infinity;
        this.newestAt = 0;
        this.switching = false;
        this.from = null;
        this.element = null;
        this.host.changed();
        return [ el ];
    }

    stop(){
        this.stopped = true;
        if( this.element ) this.detach( this.element );
    }

    // Attached, its buffer not open yet: nothing of it is asked for before that, so it waits on the browser alone.
    get unopened() : boolean {
        return this.element !== null && ! this.open;
    }

    // Repeatedly listed with neither media nor a part on the way. A slow response, a gap
    // in an existing track and a real preload hint are all different from this.
    get partsMissing() : boolean {
        return this.emptyLists >= 2 && ! this.waitingForSize;
    }

    // How far it got, for the trace of a stream that did not play: its buffer, requests, bytes, where it stands and what
    // it holds, the newest four pieces of it, as a hole between two may be what it stands at.
    how() : string {
        const ranges = this.ranges().slice( -4 );
        return this.kind + ' ' + this.track + ' '
            + ( ! this.element ? 'on no element' : this.open ? 'buffer ' + ( this.ms?.readyState ?? 'gone' ) : 'buffer never opened' )
            + ', ' + this.requests + ' requests, ' + Math.round( this.received / 1000 ) + ' kB, '
            + ( this.element && ranges.length > 0 ? 'at ' + this.element.currentTime.toFixed( 2 ) + ', holds '
                + ranges.map( ( [ from, to ] ) => from.toFixed( 2 ) + '-' + to.toFixed( 2 ) ).join( ' ' ) : 'holds nothing' );
    }

    // Its codec as its buffer takes it (`avc1.64001f`, `opus`), once it loads; null before.
    get codec() : string | null {
        return this.type.match( /codecs="([^"]+)"/ )?.[1] ?? null;
    }

    // The size it loads from the next segment on: the one asked for, else the one it loads now.
    get target() : number {
        return this.wantSize ?? this.size;
    }

    // The size to load from the next segment on. `patience`, ms: it need not be soon (a hidden page's, a smaller
    // window's), so for as long no key frame of a shared screen is asked of its sharer for it, which every viewer would
    // see: it goes there at the next one that comes.
    setSize( size : number, patience = 0 ){
        if( this.kind !== 'video' ) return;
        this.patientUntil = patience > 0 ? Date.now() + patience : 0;
        // one of its sizes as they are now, where they were read again since (takeSizes)
        if( this.variants.length > 0 ) size = Math.min( size, this.variants.length - 1 );
        const before = this.target;
        this.wantSize = size === this.size ? null : size;
        if( this.target !== before ){
            this.sizedAt = Date.now();
            // the next segment's parts asked for early are the size before's
            const loading = this.loadingMsn;
            if( loading !== null ) this.drop( ( m ) => m > loading );
            this.unsure = null;
            if( this.wantSize !== null && this.wantSize < this.size ) void this.checkUp( this.wantSize );
            else if( this.wantSize !== null && patience <= 0 ) this.askKey( this.wantSize );
        }
    }

    // A shared screen's key frame for the size it is to go to, asked as soon as that is known, at the next segment: its
    // node asks one only for a player that says so (keyed), a moment before a segment starts. Said first as the segment
    // before had ended, it was too late for the next one each time, which came on an ordinary frame, and the size at the
    // one after: 5 to 9 s from a small player to the whole picture, where WebRTC took 2 to 5 (2026-12-24, a real node).
    // The playlist it asks is the one the switch asks for again (within).
    private askKey( size : number ){
        if( this.source !== 'screen' || this.kind !== 'video' || this.loadingMsn === null ) return;
        const path = this.dir( size ) + 'index.m3u8?_HLS_msn=' + ( this.loadingMsn + 1 ) + '&_HLS_part=0&_HLS_skip=YES';
        this.get( this.keyed( path, true ), this.run, [ 503, 400 ] ).then( ( r ) => r.text() ).catch( () => {} );
    }

    private mayTrySize( size : number, now : number ) : boolean {
        return ( this.stoppedSizes.get( size ) ?? 0 ) <= now && ( this.emptySizes.get( size ) ?? 0 ) <= now;
    }

    // The size to load for `size`: that one, or where its sender stopped it the nearest still sent, a smaller one first.
    sent( size : number ) : number {
        const now = Date.now();
        for( let i = size; i < this.variants.length; i++ ) if( this.mayTrySize( i, now ) ) return i;
        for( let i = size - 1; i >= 0; i-- ) if( this.mayTrySize( i, now ) ) return i;
        return size;
    }

    // The next larger size still sent than the one it goes to, past those its sender stopped, or null with none.
    larger() : number | null {
        const now = Date.now();
        for( let i = this.target - 1; i >= 0; i-- ) if( this.mayTrySize( i, now ) ) return i;
        return null;
    }

    // Keep the current size if the one about to replace it still has no media.
    private sizeNotSent( playlist : MediaPlaylist, size : number ) : boolean {
        if( this.source === 'camera' && ! playlist.hint && ! playlist.segments.length ){
            this.emptySizes.set( size, Date.now() + STOPPED_MS );
            return true;
        }
        return this.behindOthers( playlist, size ) > STOPPED_S;
    }

    // A larger size asked for: its playlist first, while the size before loads on. One its sender stopped is not gone to.
    private async checkUp( size : number ){
        this.unsure = size;
        let stopped = false;
        try {
            stopped = this.sizeNotSent( parseMedia( await this.text( this.keyed( this.dir( size ) + 'index.m3u8?_HLS_skip=YES' ), this.run ) ), size );
        } catch ( e ) {} // the switch asks for it again
        if( this.unsure !== size ) return;
        this.unsure = null;
        if( stopped && this.wantSize === size ){
            this.wantSize = null;
            this.host.log( 'chunks: ' + this.track + ' stays at ' + this.variants[ this.size ].height + 'p, ' + this.variants[ size ].height + 'p is no longer sent' );
        } else if( this.wantSize === size && this.patientUntil === 0 ) this.askKey( size );
    }

    // How far, s, the newest of its other sizes went on without a size, by that one's playlist: past STOPPED_S its sender
    // stopped it. Each size is noted as it says: stopped, or sent again.
    private behindOthers( playlist : MediaPlaylist, size : number ) : number {
        const ahead = aheadOfThis( playlist, SEGMENT_S );
        const newest = Math.max( 0, ...ahead.values() );
        const note = ( i : number, behind : number ) => {
            if( behind > STOPPED_S ) this.stoppedSizes.set( i, Date.now() + STOPPED_MS );
            else this.stoppedSizes.delete( i );
        };
        note( size, newest );
        for( const [ uri, s ] of ahead ){
            const i = this.variants.findIndex( ( v ) => v.uri === uri );
            if( i >= 0 ) note( i, newest - s );
        }
        return newest;
    }

    // The size it waits to go to, which its sender stopped, given up: on in the one it has.
    private stays() : boolean {
        this.host.log( 'chunks: ' + this.track + ' stays at ' + this.variants[ this.size ].height + 'p, ' + this.variants[ this.trying! ].height + 'p is no longer sent' );
        this.wantSize = null;
        return true;
    }

    // The size it loads, which its sender stopped, left for one still sent; what it has stays.
    private leaveSize(){
        const before = this.size;
        const to = this.sent( before );
        this.wantSize = null;
        this.unsure = null;
        if( to === before ) return false;
        this.leaves();
        this.size = to;
        this.sizedAt = this.loadsAt = Date.now();
        // every size names its init alike
        this.init = null;
        this.host.log( 'chunks: ' + this.track + ' ' + this.variants[ before ].height + 'p is no longer sent, ' + this.variants[ this.size ].height + 'p instead' );
        return true;
    }

    // Nothing new of its picture for `after` ms: the size it loads may have stopped alone, which no request says, as the
    // node holds each until something of that size is cut. Its playlist says so, by its other sizes: looked at again once
    // they would be far enough past it, and less and less often while none of them goes on (a camera paused).
    private watchStill( run : number, after = STILL_MS, before = 0 ){
        if( this.stillTimer !== null ) clearTimeout( this.stillTimer );
        this.stillTimer = null;
        if( this.kind !== 'video' || this.variants.length < 2 || ! this.ms ) return;
        this.stillAt = Date.now() + after;
        this.stillTimer = setTimeout( () => {
            this.stillTimer = null;
            if( run === this.run ) void this.lookStill( run, after, before );
        }, after );
    }

    // Something of it came: its stillness looked at from now, unless its picture has nothing where the stream plays and a
    // look is due within STILL_MS, or under way. A size its sender gave up still sends a part or two late, and each put
    // the look off again while the picture stood: 4.8 s on a 720p a large player had begun on, 3.5 to 4 s out on one it
    // played (the lab, 2026-12-21).
    private cameNew( run : number ){
        if( run !== this.run ) return;
        this.noPartUntil = 0;
        if( this.out() && ( this.looking || ( this.stillTimer !== null && this.stillAt <= Date.now() + STILL_MS ) ) ) return;
        this.watchStill( run );
    }

    // Whether it has nothing of where the stream plays.
    private out() : boolean {
        const at = this.host.playhead( 0 );
        const has = at === null ? null : rangeAt( this.ranges(), at );
        return has === null || has[1] - at! < 0.1;
    }

    private async lookStill( run : number, after : number, before : number ){
        const asked = () => this.trying ?? this.size;
        const size = asked();
        let behind = 0;
        // a part coming on a slow connection is not one that does not come, unless its picture has nothing where the
        // stream plays: then the late part of a size given up would be
        if( ! this.flow || Date.now() - this.flow.last > FLOW.quietMs || this.out() ){
            this.looking = true;
            try {
                const list = parseMedia( await this.text( this.keyed( this.dir( size ) + 'index.m3u8?_HLS_skip=YES' ), run ) );
                behind = this.behindOthers( list, size );
                const edge = edgeOf( list );
                if( run === this.run && size === this.size && this.stillTimer === null ){
                    this.noPartUntil = edge !== null && edge <= this.newest + 0.01 ? Date.now() + STILL_MOST_MS + STILL_MS : 0;
                }
            } catch ( e ) {}
            this.looking = false;
        }
        // something came meanwhile (loaded), or it loads another size by now
        if( run !== this.run || this.stillTimer !== null ) return;
        if( behind > STOPPED_S && size === asked() && ( this.trying !== null ? this.stays() : this.leaveSize() ) ){
            this.halt();
            void this.load( true );
            return;
        }
        this.watchStill( run, behind > before && behind <= STOPPED_S ? Math.max( 250, ( STOPPED_S - behind ) * 1000 ) : Math.min( STILL_MOST_MS, after * 2 ), behind );
    }

    // The size asked for (setSize) now, not from the next segment: what it was loading of the size before stops, and
    // the segment it was in loads again at the new one, from its start, its key frame. Where the rest of that segment
    // would come after its buffer ran out, on a connection that just got narrower, a segment's parts at the size before
    // were seconds of stalls (2026-12-12: 7 s of a 1080p segment at Slow 4G). Its parts are cut already, so they come
    // together in one round trip. From where the stream will play instead, it landed on the segment being cut, its
    // parts one round trip each, slower than they play on a long round trip, and the picture never got ahead again
    // (the lab, 2026-12-12). False with nothing to switch.
    switchNow() : boolean {
        if( this.wantSize === null || this.wantSize === this.size || ! this.ms || this.ms.readyState !== 'open' || this.loadingMsn === null ) return false;
        this.switching = true;
        this.from = this.loadingMsn;
        this.leaves();
        this.size = this.wantSize;
        this.loadsAt = Date.now();
        this.wantSize = null;
        // every size names its init alike: the new one's, not the one in hand
        this.init = null;
        this.halt();
        this.load();
        return true;
    }

    // What of the segment it loads is not in its buffer yet, s: what it still loads of its size before a size asked
    // for takes over.
    left() : number {
        if( this.segEnd === null ) return 0;
        const r = this.ranges();
        return Math.max( 0, this.segEnd - ( r.length > 0 ? r[ r.length - 1 ][1] : 0 ) );
    }

    // Estimate the cost of finishing this segment before stepping down. Once the key frame is
    // in, the last parts can be mostly here already. Reloading them from the smaller key frame
    // can replace playable frames with a shorter buffer just as the picture reaches them.
    bitsLeft( now : number ) : number {
        const left = this.left();
        const need = this.needs( this.size, now );
        const f = this.flow;
        if( ! f || this.partial || f.from < this.loadsAt || now - f.last > FLOW.gapMs || left >= this.segDuration ) return left * need;
        const rate = Math.min( need, this.held.takes() ?? need );
        // Only bytes since the last completed response, at most one part. An early request can
        // already be bringing the next segment. Whole segments are appended as they arrive.
        const bits = Math.min( this.partLength * rate, ( f.bytes - ( f.atClose ?? 0 ) ) * 8 );
        return Math.max( 0, left * rate - bits );
    }

    // Load again from the playhead (the page came back, the base moved).
    restart(){
        if( ! this.ms || this.ms.readyState !== 'open' ) return;
        this.halt();
        this.load();
    }

    // Everything it has let go, and loaded again from where the stream is to start (session.ts, moves): nothing in it
    // from now on, for the clock, until something of that comes.
    reload(){
        if( ! this.ms || this.ms.readyState !== 'open' ) return;
        this.halt();
        const run = this.run;
        const emptied = this.sb ? this.empty() : Promise.resolve();
        const era = ++this.era;
        this.emptying = true;
        void emptied.then( () => {
            if( era !== this.era ) return;
            this.emptying = false;
            if( run === this.run && ! this.stopped ) void this.load();
        } );
    }

    // Its buffered ranges, in order.
    ranges() : Array<[ number, number ]> {
        const el = this.element;
        if( ! el || ! this.sb || this.emptying ) return [];
        const out : Array<[ number, number ]> = [];
        try {
            const b = this.sb.buffered;
            for( let i = 0; i < b.length; i++ ) out.push( [ b.start( i ), b.end( i ) ] );
        } catch ( e ) {}
        return out;
    }

    private onData = () => this.host.changed();

    // The element could not decode what it was given (a decoder's failure, a phone's especially): a new MediaSource
    // on the same element, from where the stream plays. Errors again and again: the stream is watched another way.
    private onError = () => {
        const el = this.element;
        if( ! el || ! el.error ) return;
        const why = 'media error ' + el.error.code + ( el.error.message ? ' ' + el.error.message : '' );
        const now = Date.now();
        this.mediaErrors = [ ...this.mediaErrors.filter( ( t ) => now - t < MEDIA_ERRORS_WITHIN_MS ), now ];
        this.host.log( 'chunks: ' + this.kind + ' ' + this.track + ' ' + why );
        if( this.mediaErrors.length > MEDIA_ERRORS_MOST ){
            this.host.failed( why );
            return;
        }
        this.detach( el );
        this.attach( el );
    };

    private halt(){
        this.run++;
        this.emptyLists = 0;
        this.waitingForSize = false;
        this.noPartUntil = 0;
        this.aheadUntil = 0;
        this.trying = null;
        if( this.stillTimer !== null ) clearTimeout( this.stillTimer );
        this.stillTimer = null;
        this.abort?.abort();
        this.abort = null;
        // a segment stopped halfway: the next run's first bytes must not be read as the rest of its fragment
        if( this.partial ) this.resetParser();
    }

    private resetParser(){
        this.partial = false;
        const sb = this.sb;
        if( ! sb || this.ms?.readyState !== 'open' ) return;
        try {
            sb.abort();
        } catch ( e ) {}
    }

    // The folder of the size it loads, as the master playlist names it (the node numbers them smallest first); a
    // microphone's one.
    private dir( size = this.size ) : string {
        if( this.kind === 'audio' ) return this.track + '/0/';
        const uri = this.variants[ size ].uri;
        return this.track + '/' + uri.slice( 0, uri.lastIndexOf( '/' ) + 1 );
    }

    // Each playlist, segment and part of a shared screen is asked for saying whether its decoder needs a key frame there
    // (key=1: to start, to switch size, or past a hole or a segment cut on an ordinary frame) or not (key=0), as its node
    // asks its sharer for one only then, and each 30 s (WordPlus Mesh 1.0.90): asked every 4 s, each key frame of a busy
    // page and the frames after it came coarse, a blur every viewer saw (2026-12-21). One that says nothing is taken for
    // a player that needs them every 4 s. A camera's and a sound's are as they were: their node keys them at every
    // segment.
    private keyed( path : string, need = false ) : string {
        if( this.source !== 'screen' || this.kind !== 'video' ) return path;
        return path + ( path.includes( '?' ) ? '&' : '?' ) + 'key=' + ( need ? 1 : 0 );
    }

    // What its size `i` takes now, bits a second: as it is loaded, else as its node says (Variant.average), else as it
    // was when it was loaded last; null where none of these is known lately, and for a camera, whose picture always
    // moves.
    takesOf( i : number, now = Date.now() ) : number | null {
        const v = this.variants[ i ];
        if( ! v || this.source !== 'screen' ) return null;
        const loads = i === this.size ? this.held.takes() : null;
        if( loads !== null ) return loads;
        if( v.average != null && now - this.ratesAt < TAKES_KEPT_MS ) return v.average;
        const took = this.took.get( v.uri );
        return took && now - took.at < TAKES_KEPT_MS ? took.rate : null;
    }

    // Another size from here on: what this one took is kept (takesOf), and the new one's told by its own parts alone.
    private leaves(){
        const takes = this.held.takes();
        if( takes !== null ) this.took.set( this.variants[ this.size ].uri, { rate: takes, at: Date.now() } );
        this.held.sized();
    }

    // What a size needs of its connection now (abr.ts, needOf).
    needs( i : number, now = Date.now() ) : number {
        const v = this.variants[ i ];
        return v ? needOf( v, this.takesOf( i, now ) ) : 0;
    }

    // What its connection brings of a larger size, bits a second, beside the one it loads: its newest segments cut whole,
    // for a few round trips at most, then let go. Null where nothing was measured. A screen that stands still brings too
    // little to tell, all of it at once: just enough for a step up then, as what comes next is as little (ABR.burst).
    async tries( size : number ) : Promise<number | null> {
        const v = this.variants[ size ];
        if( ! v || this.kind !== 'video' ) return null;
        const ms = Math.min( TRIES.mostMs, Math.max( TRIES.leastMs, 4000 * ( this.roundTrip() ?? 0 ) ) );
        const stop = new AbortController();
        const run = this.run;
        this.triesUntil = Date.now() + 10_000;
        let timer = setTimeout( () => stop.abort(), TRIES.answerMs );
        try {
            const playlist = parseMedia( await this.text( this.keyed( this.dir( size ) + 'index.m3u8' ), run, false, stop.signal ) );
            const whole = playlist.segments.filter( ( s ) => s.done && ! s.gap ).slice( -TRIES.segments ).reverse();
            if( whole.length === 0 ) return null;
            let from = 0, half = 0, bytes = 0, late = 0, ended = 0;
            await Promise.all( whole.map( async ( s ) => {
                const res = await this.get( this.keyed( this.dir( size ) + 's' + s.msn + ( this.webm() ? '.webm' : '.m4s' ) ), run, [ 404 ], stop.signal );
                const reader = res.ok ? ( res.body as ReadableStream<Uint8Array> | null )?.getReader?.() : undefined;
                if( ! reader ) return;
                if( from === 0 ){
                    from = performance.now();
                    half = from + ms / 2;
                    clearTimeout( timer );
                    timer = setTimeout( () => stop.abort(), ms );
                }
                for( ;; ){
                    const { done, value } = await reader.read();
                    if( done ) break;
                    const at = performance.now();
                    bytes += value.byteLength;
                    if( at > half ) late += value.byteLength;
                    ended = at;
                }
            } ).map( ( p ) => p.catch( () => {} ) ) );
            if( from === 0 || run !== this.run ) return null;
            const all = ! stop.signal.aborted;
            if( all && bytes < TRIES.leastBytes ) return v.bandwidth * ABR.burst;
            const rate = ( b : number, over : number ) => b * 8 * 1000 / Math.max( 1, over );
            return Math.max( rate( bytes, all ? ended - from : ms ), all ? 0 : rate( late, ms / 2 ) );
        } catch ( e ) {
            return null;
        } finally {
            clearTimeout( timer );
            stop.abort();
            this.triesUntil = Date.now() + ABR.shortMs;
        }
    }

    // A shared screen at less than its element shows: what its larger sizes take now, asked again every few seconds.
    readRates( now = Date.now() ){
        if( this.source !== 'screen' || now - this.ratesAskedAt < RATES_AGAIN_MS || this.size < 0 ) return;
        this.ratesAskedAt = now;
        void this.readSizes( this.run );
    }

    // `again`: tried again after a failure, going on from what it has where the stream plays.
    private async load( again = false ){
        const run = ++this.run;
        const live = () => run === this.run && ! this.stopped && this.ms !== null;
        // what a run before asked for early went with it (halt)
        this.drop();
        let ready = this.first;
        this.first = null;
        if( ready && ( ready.base !== this.host.base() || Date.now() - ready.at > FIRST_CUT_MS ) ){
            ready = null;
            this.variants = [];
            this.emptySizes.clear();
            this.stoppedSizes.clear();
        }
        try {
            if( this.kind === 'video' && this.variants.length === 0 ){
                this.variants = playable( parseMaster( await this.text( this.track + '/master.m3u8', run, true ) ) );
                this.ratesAt = this.ratesAskedAt = Date.now();
                if( this.variants.length === 0 ) throw new Error( 'no sizes' );
            }
            if( this.kind === 'video' && ( this.size < 0 || this.size >= this.variants.length ) ){
                this.size = Math.max( 0, Math.min( this.variants.length - 1, this.host.startSize( this.variants, this.element ) ) );
                if( ready ) this.size = this.sent( this.size );
            }
            if( ! live() ) return;
            const type = this.kind === 'video' ? pictureType( this.variants[ this.size ].codec ) : soundType();
            if( ! type || ! plays( type ) ){
                this.host.failed( 'codec ' + ( type ?? SOUND_TYPE ) );
                return;
            }
            if( ! this.sb ) this.sb = this.ms!.addSourceBuffer( type );
            else if( type !== this.type && typeof this.sb.changeType === 'function' ){
                // another size's codec (switchNow)
                await this.whenIdle();
                if( ! live() ) return;
                this.sb.changeType( type );
            }
            this.type = type;

            // Where to start: the segment the stream plays in, else the first cut after it, else the newest. The first
            // after it: a node whose cut began past where the stream stopped (the publisher moved to it, from a node
            // that went) has nothing of that moment, and the clock jumps the hole to its first segment. From the newest
            // the hole was as long as the node had cut by then, past what the clock jumps, and the stream stopped for
            // good (2026-12-09: the host's node killed, one run in two or three).
            const asked = performance.now();
            const back = ( this.host.behind?.() ?? 0 ) >= SCREEN_BACK_S;
            if( ready && ready.size !== this.size ) ready = null;
            let playlist = ready?.playlist ?? parseMedia( await this.text( this.keyed( this.dir() + 'index.m3u8', ! back ), run ) );
            if( ! live() ) return;
            // An empty camera playlist can lack even the reports of the other sizes. Try another
            // after a second of empty replies, before giving up on this camera. A screen can stay
            // still and a picture already under way has its own checks for a size that stopped.
            this.waitingForSize = false;
            this.emptyLists = ! this.received && this.source !== 'screen' && ! playlist.hint && ! playlist.segments.length
                ? this.emptyLists + 1 : 0;
            // On a return from the room, waiting another second for a size that is
            // still missing skips a second of the live picture. Try the next one now.
            const waited = this.partsMissing && this.failingSince !== null && Date.now() - this.failingSince >= 1000;
            if( this.emptyLists && this.kind === 'video' && this.variants.length > 1 && ( waited || this.host.returning?.() ) ){
                this.emptySizes.set( this.size, Date.now() + STOPPED_MS );
                if( this.leaveSize() ){
                    this.waitingForSize = true;
                    void this.load( again );
                    return;
                }
            }
            // a size its sender stopped, the others going on without it: one of those, from the same place. Behind them
            // already, but not yet so far: looked at again once it would be, as lookStill does, not a whole STILL_MS on.
            // A large player sent to a size given up 2 s before, its own given up too, stood 2 s for that, and on
            // (2026-12-21)
            const behind = this.variants.length > 1 ? this.behindOthers( playlist, this.size ) : 0;
            if( behind > STOPPED_S && this.leaveSize() ){
                void this.load( again );
                return;
            }
            if( behind > 0 && behind <= STOPPED_S ) this.watchStill( run, Math.max( 250, ( STOPPED_S - behind ) * 1000 ), behind );
            else this.watchStill( run );
            let listedAt = Date.now();
            // the next segment's playlist, asked for with a segment whole on a long round trip
            let listing : { msn : number, list : Promise<MediaPlaylist> } | null = null;
            this.seen( playlist );
            // A picture: where the stream will play once its first segment is in, after its init and that segment, each
            // a round trip as long as this playlist's, and that segment's bytes. From where it played as the playlist
            // came, a long round trip's segment came after its time had played, and the picture chased the sound at the
            // pace it loads, never ahead of it (2026-12-12: at Slow 4G, a segment a 2 s, a picture short of the sound
            // for 8 s, the sound alone again).
            // Tried again after a failure, what it has where the stream plays goes on from its end: from where the stream
            // would play, a picture left the rest of the segment it had begun, a hole the stream stopped at for good (the
            // lab, 2026-12-12: a viewer offline for 5 s, stuck 20 s and watched another way). Loaded again (restart),
            // a picture not in after a while goes to where the stream will play, past what it has.
            const switched = this.from;
            this.from = null;
            const ranges = again || switched !== null ? this.ranges() : [];
            const playing = ranges.length > 0 ? this.host.playhead( 0 ) : null;
            const has = playing === null ? null : rangeAt( ranges, playing );
            // Before the stream plays, the segment it will start in, which may be one before the newest: from the newest,
            // every start in the first moments of a segment was nearer to live than it was to be, 0.8 s for 1.2, and
            // stood a few seconds later (2026-12-25, half of a day's starts).
            const at = has ? has[1] : this.host.playhead( this.kind === 'video' ? 3 * ( performance.now() - asked ) / 1000 : 0 )
                ?? ( switched === null ? this.host.begins?.() : null ) ?? null;
            const cut = ( s : typeof playlist.segments[ number ] ) => ! s.gap && ( s.done || s.parts.length > 0 );
            // Switch in the segment being loaded unless that leaves a hole. A size that stopped can have closed
            // the segment before it early, while the smaller size still has the rest of that segment.
            let seg = switched === null ? undefined : playlist.segments.find( ( s ) => s.msn === switched && cut( s ) );
            if( seg && has && seg.start > has[1] + 0.001 ) seg = undefined;
            seg ??= ( at === null ? undefined : playlist.segments.find( ( s ) => ! s.gap && s.start <= at && at < s.start + s.duration + 0.001 ) )
                ?? ( at === null ? undefined : playlist.segments.find( ( s ) => cut( s ) && s.start > at ) )
                ?? [ ...playlist.segments ].reverse().find( cut );
            if( ! seg ){
                // nothing cut yet: wait for the first part
                const hint = playlist.hint;
                if( ! hint ) throw new Error( 'nothing cut' );
                playlist = await this.playlist( hint.msn, 0, run, undefined, this.size, true );
                listedAt = Date.now();
                seg = playlist.segments.find( ( s ) => s.msn === hint.msn );
                if( ! seg ) throw new Error( 'nothing cut' );
            }
            if( this.source === 'screen' ) seg = keyedFor( playlist.segments, seg, Math.max( at ?? 0, seg.start ), back ? Infinity : undefined );
            let msn = seg.msn;
            let segment : typeof seg | undefined = seg;
            // The decoder has nothing to go on (a new buffer, another size, past a gap or a jump to the newest): what
            // it is given next starts on a key frame. A segment the node cut on an ordinary frame (its key frame late,
            // a loss) decodes from nothing otherwise: smeared for a moment in software, a decode error in a phone's
            // or a graphics card's decoder.
            let fresh = this.kind === 'video';
            // At the live edge: the segment before ended on a part the node said was its last and the newest cut, so
            // the buffer's end is the stream's, and the next segment's first part is asked for straight (1.0.81). Or
            // the next segment's first parts were asked for early (next): taken straight too, with no playlist and
            // nothing asked again whole, so a track a segment behind on a long round trip gets to the newest. Through
            // a playlist each segment, a picture a segment behind the sound at Slow 4G stayed there, short of where
            // the sound played, and never joined it (the lab, 2026-12-12).
            let edge = false;

            let filled = 0; // what of its picture this run put into the buffer, bytes
            while( live() ){
                // a segment: its size, its init, then its parts as they are cut
                let smaller = this.switching;
                this.loadingMsn = msn;
                this.takeSizes();
                // What went into the buffer since the last segment is not in it: the browser dropped what it decodes
                // from (its memory short, as a phone's), and drops each frame that comes until the next key frame.
                if( this.kind === 'video' && this.received > filled && filled > 0 && ! fresh && this.ranges().length === 0 ){
                    this.host.log( 'chunks: ' + this.track + ' has nothing left in its buffer, from its next key frame' );
                    this.held.clear();
                    fresh = true;
                    edge = false;
                    listing = null;
                    this.drop();
                }
                filled = this.received;
                // a larger size that was not there in time at the segment before: whether it is sent at all by now
                const was = this.tardy;
                this.tardy = null;
                if( was !== null && was === this.wantSize && this.unsure === null ){
                    await this.checkUp( was );
                    if( ! live() ) return;
                }
                if( this.wantSize !== null && this.wantSize !== this.size && this.unsure === null ){
                    // the new size's segment, which must start on a key frame: the decoder has none of its pictures
                    edge = false;
                    const to = this.wantSize;
                    this.trying = to;
                    const awaited = this.keyAwaited === to;
                    this.keyAwaited = null;
                    const p = await this.within( msn, run, to, to < this.size && to !== was && ! awaited ? this.spare() : null, Date.now() >= this.patientUntil );
                    if( ! live() ) return;
                    this.trying = null;
                    const next = p?.segments.find( ( s ) => s.msn === msn );
                    if( this.wantSize !== null && this.wantSize !== to && this.wantSize !== this.size ){
                        // another one asked for meanwhile: that one, never this segment in the size it goes down from
                        continue;
                    } else if( this.wantSize !== to ){
                        // the size before again: this segment in that
                    } else if( p === null ){
                        // nothing of it yet, and the size before about to run out: this segment in that one
                        this.tardy = to;
                        this.host.log( 'chunks: ' + this.track + ' size ' + this.variants[ to ].height + 'p is not there yet' );
                    } else if( this.sizeNotSent( p, to ) ){
                        // its sender stopped it since it was asked for: the size before, on and on
                        this.wantSize = null;
                    } else if( next && ! next.gap && keyPart( next ) !== 0 ){
                        // this segment in the size before, the switch at the next one
                        if( ! awaited ) this.host.log( 'chunks: ' + this.track + ' size ' + this.variants[ to ].height + 'p waits for a key frame' );
                        if( this.source === 'screen' ) this.keyAwaited = to;
                    } else {
                        this.leaves();
                        smaller = to > this.size;
                        if( smaller ) this.aheadUntil = 0;
                        this.size = to;
                        this.loadsAt = Date.now();
                        this.wantSize = null;
                        // what was asked for early is the size before's
                        this.drop();
                        listing = null;
                        const type = pictureType( this.variants[ this.size ].codec );
                        if( type !== this.type && typeof this.sb!.changeType === 'function' ){
                            await this.whenIdle();
                            this.sb!.changeType( type );
                            this.type = type;
                        }
                        this.init = null;
                        segment = next;
                        fresh = true;
                        // the playlist in hand is this size's now
                        playlist = p;
                        listedAt = Date.now();
                    }
                }
                if( ! segment && edge && ! fresh ){
                    // The next segment's first part, which the node holds until cut, its init named in its answer, then
                    // each next part as it is cut: no playlist. Nothing of it (a gap, the picture stopped, a node
                    // before 1.0.81): its playlist, for this segment still.
                    edge = false;
                    const ranges = this.ranges();
                    this.segEnd = ( ranges.length > 0 ? ranges[ ranges.length - 1 ][1] : 0 ) + this.segDuration;
                    const first = await this.next( msn, 0, run );
                    if( ! live() ) return;
                    if( first !== null && first.init !== null ){
                        if( first.init !== this.init ){
                            if( ! await this.loadInit( first.init, run, live ) ) return;
                        }
                        await this.loaded( first.data );
                        let part : Part | null = first;
                        let next = 1;
                        while( ! part.last ){
                            part = await this.next( msn, next++, run );
                            if( ! live() ) return;
                            if( part === null ) break; // the segment ended before it
                            await this.loaded( part.data );
                        }
                        if( part !== null && part.last ) this.segEnded( next );
                        edge = part !== null && part.last && ( part.newest || this.askedEarly( msn + 1 ) );
                        msn++;
                        continue;
                    }
                }
                // Behind the newest, the next segment as the playlist in hand lists it, cut already, while that playlist
                // is new enough to say where the stream is (REUSE_LISTED_MS). A playlist asked for again each segment
                // was a round trip a segment more, and two further behind than the node's delta reaches: behind live on
                // a long round trip, a track loaded no faster than the stream plays (2026-12-12: at Slow 4G, 85
                // playlists for 46 segments).
                if( ! segment && Date.now() - listedAt < REUSE_LISTED_MS ){
                    segment = playlist.segments.find( ( s ) => s.msn === msn && ( s.done || s.gap ) );
                }
                if( ! segment ){
                    const early = listing !== null && listing.msn === msn ? listing.list : null;
                    listing = null;
                    playlist = await ( early ?? this.playlist( msn, 0, run, undefined, this.size, fresh ) );
                    listedAt = Date.now();
                    if( ! live() ) return;
                    segment = playlist.segments.find( ( s ) => s.msn === msn );
                    if( ! segment && this.kind === 'video' && this.behindOthers( playlist, this.size ) > STOPPED_S && this.leaveSize() ){
                        void this.load( true );
                        return;
                    }
                    if( ! segment ){
                        // past what the node keeps, or not reached: from the newest
                        const newest = [ ...playlist.segments ].reverse().find( ( s ) => ! s.gap );
                        if( ! newest ){
                            // nothing cut of this size yet, its node answering at once: not over and over (the lab,
                            // 2026-12-20: 211 playlists within about a second)
                            await sleep( REFUSED_PAUSE_MS );
                            continue;
                        }
                        msn = newest.msn;
                        segment = newest;
                        fresh = this.kind === 'video';
                    }
                }
                if( segment.gap ){
                    msn++;
                    segment = undefined;
                    fresh = this.kind === 'video';
                    continue;
                }
                if( segment.done ) this.segDuration = segment.duration;
                this.segEnd = segment.start + ( segment.done ? segment.duration : Math.max( segment.duration, this.segDuration ) );
                let from = 0;
                if( fresh ){
                    from = keyPart( segment );
                    if( from < 0 && ! segment.done ){
                        // Its key frame may still come: late, from a sharer whose upload is just wide enough, past the
                        // start of the segment it was asked for. So its next part, which the node holds until cut, asked
                        // for as one that needs no other. Gone on to the next segment at once, a viewer had one more
                        // asked for there, which came as late: three key frames in 16 s, and no screen (the lab, an
                        // upload of 2.5 Mbit/s, 2026-12-23).
                        const had = segment.parts.length;
                        const p = await this.playlist( msn, had, run );
                        if( ! live() ) return;
                        const now = p.segments.find( ( s ) => s.msn === msn );
                        if( now && ( now.done || now.gap || now.parts.length > had ) ){
                            playlist = p;
                            listedAt = Date.now();
                            segment = now;
                            continue;
                        }
                    }
                    if( from < 0 ){
                        // none of it starts on a key frame, or nothing more of it comes: the next segment
                        msn++;
                        segment = undefined;
                        continue;
                    }
                    fresh = false;
                }
                const prepared = ready?.size === this.size && ready.map === segment.map && ready.base === this.host.base() ? ready : null;
                ready = null;
                if( prepared && ( prepared.msn === msn || prepared.msn + 1 === msn ) ){
                    prepared.parts.forEach( ( data, i ) => {
                        const part = Promise.resolve( { data, init: prepared.map, last: false, newest: false } );
                        this.early.set( ( prepared.msn + 1 ) + '.' + i, { part, stop: new AbortController() } );
                    } );
                }
                let key : Promise<Part | null> | undefined;
                if( segment.map && segment.map !== this.init ){
                    const init = this.loadInit( segment.map, run, live, prepared?.init );
                    // On a step down the old picture may reach the new key frame in a single
                    // round trip. Fetch both together, but always append the init first.
                    if( smaller && ! segment.done && from < segment.parts.length ) key = this.take( msn, from, run );
                    if( ! await init ) return;
                }
                edge = false;
                if( segment.done && from === 0 ){
                    // cut already: the segment whole, one request for its 2 s and its bytes in order, into the buffer
                    // as they come. A long round trip pays one a segment, not one a part, and a thin line has its first
                    // part first, where parts asked for together would share the line and all come late. On a long round
                    // trip the playlist of the segment after it is asked for with it, as the node lists that one only
                    // once it is cut: asked for after it, a round trip with nothing coming each segment, and a picture
                    // behind loaded hardly faster than it plays (2026-12-12: at Slow 4G, 1.3 s for each 360p
                    // segment, then 0.6 s for its playlist).
                    const listed = playlist.segments.some( ( s ) => s.msn === msn + 1 && ( s.done || s.gap ) );
                    if( this.depth() > 1 && ! listed ) listing = { msn: msn + 1, list: quiet( this.playlist( msn + 1, 0, run ) ) };
                    if( prepared?.msn === msn ){
                        await this.loaded( prepared.media );
                        edge = prepared.parts.length > 0;
                    } else await this.whole( msn, run );
                    if( ! live() ) return;
                } else {
                    // the parts listed as cut, asked for together, then each next one, which the node holds until cut
                    // (any asked for early taken, the one held with those after it its depth keeps asked for)
                    const queue : Array<Promise<Part | null>> = [];
                    // On a short round trip a narrow connection can bring each part in time, yet sharing it
                    // between all the parts at once can delay the key frame until the buffer runs out. Keep
                    // the first part first after a step down and while the picture is still catching up.
                    const parts = segment.parts.length - from;
                    const spare = this.kind === 'video' && parts > 1 ? this.spare() : null;
                    const one = smaller || ( spare !== null && spare < parts * this.partLength * 1000 );
                    const together = one && this.depth() === 1 ? 1 : AHEAD;
                    if( key ) queue.push( key );
                    let next = key ? from + 1 : from;
                    let at = from;
                    for( ;; ){
                        while( queue.length < together && next < segment.parts.length ) queue.push( this.take( msn, next++, run ) );
                        if( queue.length === 0 ){
                            if( segment.done ) break; // every part of it loaded
                            queue.push( this.next( msn, next++, run ) );
                        }
                        const part = await queue.shift()!;
                        const index = at++;
                        if( ! live() ) return;
                        if( part === null ) break; // the segment ended before it
                        await this.loaded( part.data );
                        // its segment's last, as the node says: the next segment, not a part past its end
                        if( part.last ){
                            this.segEnded( index + 1 );
                            edge = part.newest || this.askedEarly( msn + 1 );
                            break;
                        }
                    }
                }
                msn++;
                segment = undefined;
            }
        } catch ( e ) {
            // the element's own error: onError starts again
            if( ! live() || this.element?.error ) return;
            // refused for good: no link, another room, not live (the session hears that from the index)
            if( e instanceof Refused && e.status !== 404 && e.status < 500 ){
                this.host.failed( 'refused ' + e.status );
                return;
            }
            // what failed may have been a size being tried, which the session asks for again
            this.trying = null;
            const now = Date.now();
            this.failingSince ??= now;
            if( now - this.failingSince > GIVE_UP_MS ){
                this.host.failed( 'trouble ' + ( e as Error ).message );
                return;
            }
            this.host.log( 'chunks: ' + this.kind + ' ' + this.track + ' again after ' + ( e as Error ).message );
            await sleep( Math.min( 2000, 250 * 2 ** Math.min( 3, Math.floor( ( now - this.failingSince ) / 2000 ) ) ) );
            if( live() ) this.load( true );
        }
    }

    // Loads nothing until restart() (the page out of sight): what it has stays.
    suspend(){
        this.halt();
    }

    private seen( playlist : MediaPlaylist ){
        const edge = edgeOf( playlist );
        if( edge !== null ) this.host.edge( edge );
        if( playlist.partTarget > 0 ) this.partLength = playlist.partTarget;
    }

    // How many parts it keeps asked for at once where the node holds each until cut. One at a time, each asked for as the
    // one before came, keeps up only while a round trip and a part's bytes take less than the part plays: on a longer
    // round trip the sound and the picture at the newest fell further behind with each part, and stalled until the
    // delay had grown by seconds (2026-12-12: at Slow 4G, a round trip of 562 ms for parts of 0.4 s, the sound stalled
    // three to five times in the 30 s after Fast 4G, which a viewer heard as sound that was not stable). So one where
    // a round trip is a quarter of a part or less; else as many parts as a round trip takes to play, and one for the
    // bytes, AHEAD at most: the next part waits at the node as the one before is cut, as LL-HLS players ask a part
    // ahead. On HTTP/2, as a node serves chunks, the waiting ones take no connection of their own.
    depth() : number {
        const least = performance.now() < this.aheadUntil ? 2 : 1;
        if( this.trips.length < 2 ) return least;
        const parts = medianOf( this.trips ) / ( this.partLength * 1000 );
        return parts <= 0.25 ? least : Math.min( AHEAD, Math.ceil( parts ) + 1 );
    }

    // Its round trip, s: the median of the newest few, null before two.
    roundTrip() : number | null {
        return this.trips.length < 2 ? null : medianOf( this.trips ) / 1000;
    }

    private trip( ms : number ){
        this.trips.push( ms );
        if( this.trips.length > 6 ) this.trips.shift();
    }

    // A part: the one asked for early, else asked for now.
    private take( msn : number, i : number, run : number ) : Promise<Part | null> {
        const key = msn + '.' + i;
        const early = this.early.get( key );
        if( early ){
            this.early.delete( key );
            return early.part;
        }
        return quiet( this.part( msn, i, run ) );
    }

    // Whether a part of segment msn was asked for early.
    private askedEarly( msn : number ) : boolean {
        for( const key of this.early.keys() ){
            if( key.startsWith( msn + '.' ) ) return true;
        }
        return false;
    }

    // Stops the parts asked for early of the segments which says: those before the one it loads (past a shorter
    // segment's end), or of a size no longer wanted, so the size before's bytes take none of the line.
    private drop( which : ( msn : number ) => boolean = () => true ){
        for( const [ key, early ] of this.early ){
            if( ! which( Number( key.slice( 0, key.indexOf( '.' ) ) ) ) ) continue;
            early.stop.abort();
            this.early.delete( key );
        }
    }

    // A part the node holds until cut, the ones after it its depth keeps asked for with it: past as many parts as its
    // segments have (segParts), the next segment's, so a segment's end costs no round trip either, and never further.
    // One asked past a shorter segment's end comes back as nothing when it ends. In a segment already longer, the parts
    // after are its own: the next segment's would wait at the node for all of it, each holding a connection (six to a
    // host on HTTP/1.1, which the sound's share). None past the segment's end while another size waits for the next
    // segment (setSize).
    private async next( msn : number, i : number, run : number ) : Promise<Part | null> {
        const depth = this.depth();
        const asked = performance.now();
        const part = this.take( msn, i, run );
        this.drop( ( m ) => m < msn );
        for( let n = 1; n < depth; n++ ){
            let m = msn, k = i + n;
            if( k >= this.segParts && i < this.segParts ){
                k -= this.segParts;
                m++;
            }
            if( m > msn && ( this.wantSize !== null || k >= this.segParts ) ) break;
            const key = m + '.' + k;
            if( this.early.has( key ) ) continue;
            // stopped with the run's requests (halt) while it comes, or alone (drop)
            const { stop, over } = this.stoppable();
            const early = quiet( this.part( m, k, run, stop.signal, n ) );
            early.finally( over ).catch( () => {} );
            this.early.set( key, { part: early, stop } );
        }
        const got = await part;
        // After a change of connection the newest parts can still be held at the node, giving no new round trip
        // to measure. If a part asked for alone cost a quarter more time than it plays, overlap the next few
        // requests until the round trips catch up. Leave the measured round trip alone.
        if( got && run === this.run && depth === 1 && this.host.playing?.() && performance.now() - asked > this.partLength * 1250 ){
            // If the bytes alone took longer, another request would only divide the connection.
            const rate = this.kind === 'video' ? this.rateSince( this.loadsAt, 1 ) : null;
            if( rate === null || rate >= this.needs( this.size ) ) this.aheadUntil = performance.now() + 6000;
        }
        return got;
    }

    // A segment cut to its end with `parts` parts. The longest of the last three: one cut short (an encoder that
    // started again) would have the parts asked for early (next) wait at the node for the whole of the next ones.
    private segEnded( parts : number ){
        this.segCounts.push( parts );
        if( this.segCounts.length > 3 ) this.segCounts.shift();
        this.segParts = Math.max( ...this.segCounts );
    }

    // A part or a whole segment in the buffer, and the session told.
    private async loaded( data : ArrayBuffer ){
        const run = this.run;
        await this.append( data );
        if( run !== this.run ) return;
        this.keep( data, true );
        this.switching = false;
        this.progress();
        this.cameNew( run );
        this.trim();
        this.host.changed();
        this.reached();
    }

    // How far it has loaded now, said to the session, and when something new came last (silent).
    private reached(){
        const ranges = this.ranges();
        if( ranges.length === 0 ) return;
        const end = ranges[ ranges.length - 1 ][1];
        if( end > this.newest + 0.01 ){
            this.newest = end;
            if( this.newestAt > 0 && Date.now() - this.newestAt >= BACK_PARTS * 1000 * this.partLength ) this.backAt = Date.now();
            this.newestAt = Date.now();
        }
        this.host.edge( end );
    }

    // Whether nothing of it came that it had not had before for longer than its connection takes to bring the next part:
    // null before any came. A part on its way says it comes, however slowly, and each round trip is allowed for, so on a
    // connection too slow for it, or a distant one, it is not silent. What it loads again (restart) is nothing new. `since`:
    // when its connection brought the others again (backAt), from when its own next part is waited for.
    silent( now = Date.now(), since = 0 ) : boolean | null {
        if( this.newestAt === 0 ) return null;
        // One whose bytes stopped halfway was cut and is on its way: a connection that stood for a second had the sound go
        // on without its picture (2026-12-24).
        if( this.flow && now - this.flow.last <= HELD_MS ) return false;
        // one trip is known by then, its init's, where roundTrip() waits for a second
        const trip = this.trips.length > 0 ? medianOf( this.trips ) : 0;
        return now - Math.max( this.newestAt, since ) > SILENT_MS + 1000 * this.partLength + 2 * trip;
    }

    // The segment's playlist once its part is cut (the node holds the request until then): a delta. When the node
    // cut nothing of it in time (a gap, a picture stopped), the playlist as it is, which says whether anything came
    // after it.
    // `key`: its decoder needs a key frame at that segment (keyed).
    private async playlist( msn : number, part : number, run : number, own? : AbortSignal, size = this.size, key = false ) : Promise<MediaPlaylist> {
        const base = this.dir( size ) + 'index.m3u8';
        const whole = this.keyed( base, key );
        for( ;; ){
            const asked = performance.now();
            const path = this.keyed( base + '?_HLS_msn=' + msn + '&_HLS_part=' + part + '&_HLS_skip=YES', key );
            const blocked = await this.readList( path, run, [ 503, 400 ], own, true );
            let p : MediaPlaylist;
            if( blocked !== null ){
                p = parseMedia( blocked );
                // a delta leaves out what is older than the node skips (12 s): further behind, the playlist whole
                if( p.skipped > 0 && msn < p.mediaSequence + p.skipped ) p = parseMedia( await this.text( whole, run, false, own ) );
            } else {
                p = parseMedia( await this.text( whole, run, false, own ) );
                // nothing cut since the segment before it: the stream has nothing new, so ask again (the caller
                // starts from the newest when the node's segments are elsewhere), but for a size its sender stopped,
                // which the caller leaves
                const newest = p.segments.length > 0 ? p.segments[ p.segments.length - 1 ].msn : -1;
                const stopped = this.kind === 'video' && this.behindOthers( p, size ) > STOPPED_S;
                if( newest < msn && newest >= msn - 2 && ! stopped ){
                    this.seen( p );
                    if( performance.now() - asked < REFUSED_PAUSE_MS ) await sleep( REFUSED_PAUSE_MS );
                    continue;
                }
            }
            this.seen( p );
            return p;
        }
    }

    // That playlist of the larger size it goes to, waited for `ms` at most; null when nothing of the segment was cut by
    // then. The size before loads nothing meanwhile: a sharer whose upload was too narrow for 1080p gave it up as the
    // player went to it, and the picture stood for 1.75 to 3 s with 720p there (the lab, 2026-12-20).
    // `key`: it is to start on a key frame soon (setSize, patience).
    private async within( msn : number, run : number, size : number, ms : number | null, key = true ) : Promise<MediaPlaylist | null> {
        if( ms === null ) return this.playlist( msn, 0, run, undefined, size, key );
        const { stop, over } = this.stoppable();
        let late = false;
        const timer = setTimeout( () => {
            late = true;
            stop.abort();
        }, ms );
        try {
            return await this.playlist( msn, 0, run, stop.signal, size, key );
        } catch ( e ) {
            if( late ) return null;
            throw e;
        } finally {
            clearTimeout( timer );
            over();
        }
    }

    // How long, ms, a larger size may keep the one it loads waiting: a part's length at least, as that one's next part
    // takes as long too. Null with nothing playing to run out.
    private spare() : number | null {
        const at = this.host.playhead( 0 );
        const has = at === null ? null : rangeAt( this.ranges(), at );
        if( has === null ) return null;
        return 1000 * Math.max( this.partLength, has[1] - at! - SWITCH_LEFT_S - 2 * ( this.roundTrip() ?? 0 ) );
    }

    // To stop a request alone, or with the run's (halt); over() once it is done.
    private stoppable( parent? : AbortSignal ) : { stop : AbortController, over : () => void } {
        const stop = new AbortController();
        this.abort ??= new AbortController();
        const runs = parent ?? this.abort.signal;
        const halt = () => stop.abort();
        if( runs.aborted ) halt();
        else runs.addEventListener( 'abort', halt );
        return { stop, over: () => runs.removeEventListener( 'abort', halt ) };
    }

    // Its media's files end in .webm where the sound plays in WebM (soundType), which the node rewraps for that name;
    // .m4s otherwise.
    private webm() : boolean {
        return this.type === SOUND_WEBM;
    }

    // A part, once cut, and whether the node says it is its segment's last; null when its segment ended before it (a
    // node before WordPlus Mesh 1.0.79, which says no last, answers the part past the end so).
    private async part( msn : number, i : number, run : number, own? : AbortSignal, ahead = 0 ) : Promise<Part | null> {
        try {
            let last = false, newest = false;
            let init : string | null = null;
            const data = await this.bytes( this.keyed( this.dir() + 'p' + msn + '.' + i + ( this.webm() ? '.webm' : '.m4s' ) ), run, ( res, ms ) => {
                last = res.headers.get( LAST_HEADER ) === '1';
                init = res.headers.get( INIT_HEADER );
                newest = res.headers.get( NEWEST_HEADER ) === '1';
                // a part cut before a newer one was not held for its cut: its answer took a round trip
                if( ! newest ) this.trip( ms );
            }, own, ahead );
            return { data, last, init, newest };
        } catch ( e ) {
            if( e instanceof Refused && e.status === 404 ) return null;
            throw e;
        }
    }

    // An init segment, named as its playlist's EXT-X-MAP or a part's answer names it, into the buffer; false when the
    // run ended meanwhile.
    private async loadInit( map : string, run : number, live : () => boolean, prepared? : ArrayBuffer ) : Promise<boolean> {
        const data = prepared ?? await this.bytes( this.dir() + ( this.webm() ? map.replace( /\.mp4$/, '.webm' ) : map ), run, ( _, ms ) => this.trip( ms ) );
        if( ! live() ) return false;
        if( this.kind === 'audio' ) this.channels = opusChannels( data );
        await this.append( data );
        if( ! live() ) return false;
        this.init = map;
        if( this.kind === 'video' ){
            this.held.init( data );
            const before = this.setup;
            this.setup = map;
            if( before !== null && before !== map ) this.sizesChanged( run );
        }
        return true;
    }

    // Another setup as it plays: its sender's picture is another size now, as of a shared window made larger. Its sizes
    // are read again, at once and once more when the node has had time to cut a size it did not send before.
    private sizesChanged( run : number ){
        if( this.sizesTimer !== null ) clearTimeout( this.sizesTimer );
        this.sizesTimer = setTimeout( () => {
            this.sizesTimer = null;
            void this.readSizes( this.run );
        }, SIZES_AGAIN_MS );
        void this.readSizes( run );
    }

    private async readSizes( run : number ){
        if( this.stopped || this.variants.length === 0 ) return;
        let sizes : Variant[];
        try {
            sizes = playable( parseMaster( await this.text( this.track + '/master.m3u8', run, true ) ) );
        } catch ( e ) {
            return;
        }
        if( run !== this.run || sizes.length === 0 ) return;
        this.ratesAt = Date.now();
        const same = sizes.length === this.variants.length && sizes.every( ( v, i ) => v.uri === this.variants[ i ].uri );
        if( same ) this.variants = sizes;
        else this.newSizes = sizes; // their places differ: between two segments (takeSizes)
    }

    // Sizes that came, went or changed places (readSizes), with the one it loads kept.
    private takeSizes(){
        const sizes = this.newSizes;
        this.newSizes = null;
        if( ! sizes || this.size < 0 ) return;
        const size = sizes.findIndex( ( v ) => v.uri === this.variants[ this.size ].uri );
        if( size < 0 ) return;
        this.variants = sizes;
        this.size = size;
        // asked for by its place before: the session asks again
        this.wantSize = null;
        this.unsure = null;
        this.stoppedSizes.clear();
        this.emptySizes.clear();
        this.host.log( 'chunks: ' + this.track + ' sizes now ' + sizes.map( ( v ) => v.height + 'p' ).join( ' ' ) );
    }

    // A segment whole, once done, into the buffer as its bytes arrive; false when the node keeps it no more. Stopped
    // halfway (halt(), a network's error), the buffer's parser is reset, its part of a fragment dropped.
    private async whole( msn : number, run : number ) : Promise<boolean> {
        return this.reading( run, undefined, undefined, ( signal, progress, retry ) => this.wholeOnce( msn, run, signal, progress, retry ) );
    }

    private async wholeOnce( msn : number, run : number, signal : AbortSignal, progress : ReadProgress, retry : () => void ) : Promise<boolean> {
        const asked = performance.now();
        let res : Response;
        try {
            res = await this.get( this.keyed( this.dir() + 's' + msn + ( this.webm() ? '.webm' : '.m4s' ) ), run, [], signal, retry );
        } catch ( e ) {
            if( e instanceof Refused && e.status === 404 ) return false;
            throw e;
        }
        this.opened();
        try {
            // asked for done: its answer took a round trip
            this.trip( performance.now() - asked );
            progress();
            const reader = res.body?.getReader();
            if( ! reader ){
                const data = await res.arrayBuffer();
                this.came( data.byteLength );
                if( run !== this.run ) return false;
                progress( true );
                await this.loaded( data );
                return true;
            }
            let pending : Uint8Array[] = [];
            let pendingBytes = 0;
            let first = true;
            // A size changed in the middle of a segment can replace frames that are still ahead.
            // The first 8 kB need not contain a complete key frame. Joining on those bytes used
            // the old buffer, then paused even the sound when the new key frame shortened it.
            const bufferedEnd = () => this.ranges().pop()?.[1];
            const before = this.switching ? bufferedEnd() : undefined;
            for( ;; ){
                const { done, value } = await reader.read();
                if( value?.byteLength ){
                    this.came( value.byteLength );
                    progress();
                }
                if( run !== this.run ){
                    await reader.cancel().catch( () => {} );
                    return false;
                }
                if( value ){
                    pending.push( value );
                    pendingBytes += value.byteLength;
                }
                if( pendingBytes > 0 && ( done || pendingBytes >= STREAM_PIECE ) ){
                    const piece = join( pending, pendingBytes );
                    pending = [];
                    pendingBytes = 0;
                    progress( true );
                    this.partial = true;
                    await this.append( piece );
                    if( run !== this.run ){
                        await reader.cancel().catch( () => {} );
                        return false;
                    }
                    this.keep( piece, first );
                    first = false;
                    if( this.switching && bufferedEnd() !== before ) this.switching = false;
                    this.progress();
                    this.cameNew( run );
                    this.host.changed();
                    this.reached();
                }
                if( done ) break;
            }
            // The complete replacement can end at exactly the old boundary.
            if( ! first ) this.switching = false;
            this.partial = false;
            this.trim();
            return true;
        } finally {
            this.closed();
            // stopped by its own failure, not by halt() (which reset it): the run that tries again starts clean
            if( this.partial && run === this.run ) this.resetParser();
        }
    }

    // A text, asked again while the node has none yet (a camera's master before its first picture: 503).
    private async text( path : string, run : number, waits = false, own? : AbortSignal ) : Promise<string> {
        for( ;; ){
            const text = await this.readList( path, run, waits ? [ 503 ] : [], own );
            if( text !== null ) return text;
            await sleep( 300 );
        }
    }

    // A blocking playlist waits for the next part just as a request for that part does. A lost answer
    // during a size change used up the old picture while the sound kept playing. Keep the deadline
    // of the switch (within), and start with a clean body if the connection stops midway.
    private readList( path : string, run : number, pass : number[], own? : AbortSignal, blocking = false ) : Promise<string | null> {
        return this.reading( run, own, blocking ? 0 : undefined, async ( signal, progress, retry ) => {
            const res = await this.get( path, run, pass, signal, retry );
            if( ! res.ok ){
                await res.body?.cancel();
                return null;
            }
            progress();
            const reader = res.body?.getReader?.();
            return reader ? new TextDecoder().decode( await this.flowing( reader, progress, false ) ) : res.text();
        } );
    }

    // Its requests and those refused or never answered, by status ("0": no answer), since the last reading (taken()),
    // for the viewer's `played` report.
    private asked = 0;
    // ... and all of them since it was made, which no reading starts over (how())
    private requests = 0;
    private refused : Record<string, number> = {};

    // Its requests, refusals and frames shown since the last reading, and the counts started over.
    taken() : { requests : number, errors : Record<string, number>, frames : FrameReading | null } {
        const out = { requests: this.asked, errors: this.refused, frames: this.element && this.kind === 'video' ? this.frames.take() : null };
        this.asked = 0;
        this.refused = {};
        return out;
    }

    // A picture's freezes since it began, which no reading starts over (the viewer's statistics).
    freezeTotals() : { freezes : number, freezeMs : number } {
        return this.frames.totals();
    }

    // A request that should return now, or once a part is cut. A connection can go quiet without failing, even
    // halfway through the body. Replace just that request so it does not hold up a whole buffer or the start.
    // Where the node waits for a part, ahead counts the parts before it that may still need cutting.
    private async reading<T>( run : number, own : AbortSignal | undefined, ahead : number | undefined,
        read : ( signal : AbortSignal, progress : ReadProgress, retry : () => void ) => Promise<T> ) : Promise<T> {
        const trips = 3000 * ( this.roundTrip() ?? 0 );
        const idle = Math.max( PART_IDLE_MS, 1000 * this.partLength + trips );
        for( let attempt = 0; ; attempt++ ){
            const { stop, over } = this.stoppable( own );
            // After the first wait a part should be cut. Allow several trips for its replacement, then
            // back off. A third request can be stuck on the same connection too, even while the sound
            // or picture beside it keeps loading. Give the node its full hold on the last try.
            const wait = attempt === 0 ? idle + ( ahead ?? 0 ) * this.partLength * 1000
                : attempt === 1 ? Math.max( 700, trips )
                : attempt === 2 ? ( ahead !== undefined ? idle : Math.max( HELD_MS, idle * 2 ) )
                : Math.max( PART_HOLD_MS, idle * 2 );
            let came = false, late = false, committed = false;
            let due = performance.now() + wait;
            const retry = () => { due = performance.now() + Math.max( idle, wait ); };
            // One timer per request, not one per read of a high bitrate picture.
            const watch = () => {
                const left = due - performance.now();
                if( left > 0 ) timer = setTimeout( watch, Math.ceil( left ) );
                // The sender paused. Keep listening only while lookStill keeps confirming the pause.
                else if( ahead !== undefined && ! came && this.noPartUntil > Date.now() ) timer = setTimeout( watch, idle );
                else {
                    late = true;
                    stop.abort();
                }
            };
            let timer = setTimeout( watch, wait );
            const progress : ReadProgress = ( appended ) => {
                came = true;
                if( appended ) committed = true;
                const ms = attempt < 2 ? idle : wait;
                due = performance.now() + ms;
            };
            try {
                return await read( stop.signal, progress, retry );
            } catch ( e ) {
                if( run !== this.run || ( own ?? this.abort?.signal )?.aborted ) throw e;
                // A complete segment streams directly into the parser. Once it has a piece, only load()
                // can resume from the buffer after wholeOnce() has reset the interrupted parser.
                if( committed ) throw e;
                // get() already retries a broken connection. A body that broke off gets one more try.
                if( ! late && ! came ) throw e;
                this.refused[ '0' ] = ( this.refused[ '0' ] ?? 0 ) + 1;
                const last = late ? ( ahead !== undefined && ! came ? 3 : 2 ) : 1;
                if( attempt >= last ) throw e;
            } finally {
                clearTimeout( timer );
                over();
            }
        }
    }

    // onHead: the answer's head, before its body is read. A picture's is read as its bytes come, into its flow.
    private async bytes( path : string, run : number, onHead? : ( res : Response, ms : number ) => void, own? : AbortSignal, ahead? : number ) : Promise<ArrayBuffer> {
        return this.reading( run, own, ahead, async ( signal, progress, retry ) => {
            const asked = performance.now();
            const res = await this.get( path, run, [], signal, retry );
            this.opened();
            try {
                progress();
                onHead?.( res, performance.now() - asked );
                const reader = res.body?.getReader?.();
                return reader ? await this.flowing( reader, progress ) : await res.arrayBuffer();
            } finally {
                this.closed();
            }
        } );
    }

    private async flowing( reader : ReadableStreamDefaultReader<Uint8Array>, progress? : () => void, picture = this.kind === 'video' ) : Promise<ArrayBuffer> {
        const pieces : Uint8Array[] = [];
        let size = 0;
        for( ;; ){
            const { done, value } = await reader.read();
            if( value ){
                pieces.push( value );
                size += value.byteLength;
                if( value.byteLength ) progress?.();
                if( picture && value.byteLength ) this.came( value.byteLength, size === value.byteLength );
            }
            if( done ) break;
        }
        return join( pieces, size );
    }

    // An answer's head came: the first of its requests coming starts a flow.
    private opened(){
        if( this.inflight++ === 0 ) this.flow = { from: Date.now(), bytes: 0, last: Date.now() };
    }

    private came( bytes : number, first = false ){
        const f = this.flow;
        if( ! f ) return;
        f.last = Date.now();
        // Parts asked for early can share the line for a second before either finishes. Mark the first
        // bytes of the next part so we can compare the combined speed before and after it joined.
        if( first && this.inflight > 1 && f.bytes >= FLOW.minBytes && ! f.parallel ){
            f.parallel = { at: f.last, bytes: f.bytes };
            f.checked = false;
        }
        f.bytes += bytes;
        const before = this.arrived[ this.arrived.length - 1 ];
        if( ! before || f.last - before.at > FLOW.gapMs ) this.runFrom = f.last;
        this.arrived.push( { at: f.last, bytes } );
        while( this.arrived[ 0 ]!.at < f.last - FLOW.freshMs ) this.arrived.shift();
        // Once both transfers can be measured, a full clock tick (250 ms) can be the difference
        // between a clean switch and a late key frame. Ask the clock once, never for every read.
        if( ! f.checked && f.last - this.runFrom >= ( f.parallel ? FLOW.minMs : FLOW.freshMs ) && f.last - ( f.parallel?.at ?? f.from ) >= FLOW.confirmMs
            && this.size >= 0 && this.size < this.variants.length - 1 && this.size === this.target && this.host.playing?.() ){
            f.checked = true;
            const rate = this.followingRate( Math.max( this.sizedAt, this.loadsAt ), f.last );
            if( rate !== null && rate < this.needs( this.size, f.last ) ) this.host.changed();
        }
    }

    // A request ended, whole or not: what the flow brought since the sample before is one once it holds FLOW.minBytes
    // and, while others still come, came for FLOW.minMs (two ends close together would make one of a few bytes read
    // at once), and the others go on in a flow from there. The last request coming ends it.
    private closed(){
        this.inflight--;
        const f = this.flow;
        if( ! f ) return;
        if( f.bytes >= FLOW.minBytes && ( this.inflight === 0 || f.last - f.from >= FLOW.minMs ) ){
            this.sample( f.bytes, f.last - f.from );
            this.flow = this.inflight > 0 ? { from: f.last, bytes: 0, last: f.last } : null;
        } else if( this.inflight === 0 ) this.flow = null;
        else f.atClose = f.bytes;
    }

    // Whether a part of it is coming now, its head there: what holds it up is the connection, not its sender.
    get comes() : boolean {
        return this.inflight > 0;
    }

    // What comes of a picture now, bits a second, over the last FLOW.freshMs of bytes that came one after the other: a
    // part that stood for a second and is in at once then is a slow part by flowRate, and none by this. Null where nothing
    // came for FLOW.gapMs, as of a connection that is gone, or not yet for that long.
    freshRate( now = Date.now(), ms = FLOW.freshMs ) : number | null {
        const last = this.arrived[ this.arrived.length - 1 ];
        if( this.inflight === 0 || ! last || now - last.at > FLOW.gapMs || now - this.runFrom < ms ) return null;
        return this.arrived.reduce( ( sum, a ) => now - a.at < ms ? sum + a.bytes : sum, 0 ) * 8 * 1000 / ms;
    }

    // A slow part followed by another one still arriving. Waiting for the second to finish can put the key
    // frame of the smaller size behind the playhead. Use a continuous window across both parts as well as
    // their separate measurements. A lone late part is not enough.
    followingRate( since : number, now : number ) : number | null {
        const f = this.flow;
        if( ! f || f.from < since || f.bytes < FLOW.minBytes || f.last - f.from < FLOW.confirmMs ) return null;
        const next = f.parallel;
        // With two responses sharing the connection there is a separate measurement on
        // each side of the overlap. One full sample of continuous flow then suffices.
        const rate = this.freshRate( now, next ? FLOW.minMs : FLOW.freshMs );
        if( rate === null ) return null;
        if( next && this.inflight > 1 && next.at - f.from >= FLOW.confirmMs && f.last - next.at >= FLOW.confirmMs
            && f.bytes - next.bytes >= FLOW.minBytes ){
            return Math.max( rate, next.bytes * 8000 / ( next.at - f.from ), ( f.bytes - next.bytes ) * 8000 / ( f.last - next.at ) );
        }
        const last = this.samples[ this.samples.length - 1 ];
        if( ! last || last.at < since || f.from < last.at ) return null;
        return Math.max( last.rate, rate, f.bytes * 8000 / ( f.last - f.from ) );
    }

    // What the parts of its picture coming now came at so far, all of them together, its bits a second, from `since`
    // on (Date.now()): what a stall that goes on goes by before any part came whole since it began (session.ts,
    // stallGoesOn), a part on a narrow link taking seconds. A node sends a part whole once cut (WordPlus Mesh's
    // liveSend), so its bytes come as fast as the connection carries them. Null until the flow came for FLOW.minMs and
    // FLOW.minBytes, and once its bytes stopped coming for FLOW.quietMs: a connection that is gone brings none, and is
    // no narrow one. Never one of its samples, which a picture goes up by.
    flowRate( since : number, now = Date.now() ) : number | null {
        const f = this.flow;
        if( ! f || f.from < since || now - f.from < FLOW.minMs || f.bytes < FLOW.minBytes || now - f.last > FLOW.quietMs ) return null;
        return f.bytes * 8 * 1000 / ( now - f.from );
    }

    // A picture's speed from bytes its requests brought in ms (closed), the median of the last few. A shared screen's
    // that came quickly (SCREEN_QUICK_MS) are at least what its size goes by (ABR.upMargin), never enough for the next.
    private sample( bytes : number, ms : number ){
        if( this.kind !== 'video' || bytes < FLOW.minBytes ) return;
        const at = Date.now();
        const rate = bytes * 8 * 1000 / Math.max( 1, ms );
        const own = this.variants[ this.size ];
        const next = this.variants[ this.size - 1 ];
        let carries = this.source === 'screen' && ms <= SCREEN_QUICK_MS && own ? own.bandwidth * ABR.upMargin : 0;
        // the next is gone up to by what it takes, from ABR.burst of what it may on (carriesUp): less than that
        if( carries > 0 && next && this.takesOf( this.size - 1 ) !== null ) carries = Math.min( carries, Math.max( next.bandwidth * ABR.burst * 0.99, this.needs( this.size ) ) );
        this.samples.push( { rate: Math.max( rate, carries ), at } );
        if( this.samples.length > 12 ) this.samples.shift();
        this.measured = medianOf( this.samples.map( ( s ) => s.rate ) );
        this.recent = medianOf( this.samples.slice( -3 ).map( ( s ) => s.rate ) );
    }

    // Its parts' rate measured from `since` (Date.now()), the median of them (of the `last` few), or null with none: what
    // a stall that goes on has to go by, none of it from before the link got narrower, and what the session goes by once
    // the pictures it loads changed, none of it from when others shared the connection.
    rateSince( since : number, last = Infinity ) : number | null {
        const rates = this.samples.filter( ( s ) => s.at >= since ).map( ( s ) => s.rate ).slice( -last );
        return rates.length > 0 ? medianOf( rates ) : null;
    }

    // A request under the stream's base; a 401 or 403 renews the link once, where the host says a new one mends it, and
    // asks again; a status in `pass` is the caller's; other refusals throw Refused. A run's requests share one abort,
    // so halt() stops all of them, those asked for together too.
    // A request of the run, stopped with it (halt), or under own where given: a part asked for early, whose own the
    // run's stops too (next).
    private async get( path : string, run : number, pass : number[] = [], own? : AbortSignal, retry? : () => void ) : Promise<Response> {
        let renewed = false;
        for( let tries = 0; ; ){
            if( run !== this.run ) throw new Error( 'stopped' );
            this.abort ??= new AbortController();
            const signal = own ?? this.abort.signal;
            this.asked++;
            this.requests++;
            let res : Response;
            try {
                res = await fetch( this.host.base() + path, { signal, cache: 'no-store' } );
            } catch ( e ) {
                if( signal.aborted ) throw e;
                this.refused[ '0' ] = ( this.refused[ '0' ] ?? 0 ) + 1;
                if( tries >= ASK_AGAIN_MS.length ) throw e;
                // Explicit failures already have their own backoff. Do not time those retries out as silence.
                retry?.();
                await sleep( ASK_AGAIN_MS[ tries++ ]! );
                // stopped meanwhile: no request more, as the one it was
                if( signal.aborted ) throw e;
                continue;
            }
            if( ! res.ok ) this.refused[ String( res.status ) ] = ( this.refused[ String( res.status ) ] ?? 0 ) + 1;
            // an answer is no progress: a node that answers every playlist with nothing to play (one that no longer cuts
            // the track and has none to fetch it from) must not keep the track from giving up (load's catch), only what
            // is played resets that (progress)
            if( res.ok ){
                this.host.good?.( res );
                return res;
            }
            if( pass.includes( res.status ) ) return res;
            await res.body?.cancel();
            if( ( res.status === 401 || res.status === 403 ) && ! renewed && await this.host.renew( res.status ) ){
                renewed = true;
                continue;
            }
            throw new Refused( res.status, path + ': ' + res.status );
        }
    }

    // Something of the stream went into the buffer: whatever failed before is over (load's catch gives up after
    // GIVE_UP_MS without any).
    private progress(){
        this.failingSince = null;
    }

    private whenIdle() : Promise<void> {
        const sb = this.sb;
        if( ! sb || ! sb.updating ) return Promise.resolve();
        return new Promise( ( resolve ) => sb.addEventListener( 'updateend', () => resolve(), { once: true } ) );
    }

    private async append( data : ArrayBuffer ){
        const sb = this.sb;
        if( ! sb ) return;
        // everything let go meanwhile (reload): what was on its way goes too, never in after it
        const era = this.era;
        const goes = () => { if( era !== this.era ) throw new Error( 'let go' ); };
        await this.whenIdle();
        goes();
        try {
            sb.appendBuffer( data );
        } catch ( e ) {
            if( ( e as DOMException ).name !== 'QuotaExceededError' ) throw e;
            // Full: what is behind the playhead goes, and once more. A picture with no key frame since goes whole, and
            // starts again on the next (load).
            if( ! await this.removeBefore( this.playhead() - 5 ) ) await this.empty();
            sb.appendBuffer( data );
        }
        this.received += data.byteLength;
        await this.whenIdle();
        goes();
    }

    // What of a picture went into its buffer: its key frames, and what its size takes (buffer.ts). `first`: a request's
    // first bytes.
    private keep( data : ArrayBuffer | Uint8Array, first : boolean ){
        if( this.kind !== 'video' ) return;
        if( first ) this.held.begin();
        this.held.push( data );
    }

    // What is long behind the playhead goes.
    private trim(){
        const el = this.element;
        const sb = this.sb;
        if( ! el || ! sb || sb.updating ) return;
        const ranges = this.ranges();
        const at = this.playhead();
        if( ranges.length > 0 && at - ranges[0][0] > KEEP_BEHIND + 10 ) void this.removeBefore( at - KEEP_BEHIND );
    }

    // Where the stream plays: the session's, else this element's own. A sound refused until a click stays paused where
    // it started while the picture plays on, and trimmed by its own time it kept everything it loaded until its buffer
    // was full (about 25 minutes of a 64 kbps sound in Chrome).
    private playhead() : number {
        return this.host.playhead() ?? this.element?.currentTime ?? 0;
    }

    // The first key frame its buffer has after t, null with none, undefined where nothing is known of them.
    nextKey( t : number ) : number | null | undefined {
        return this.held.known ? this.held.after( t ) : undefined;
    }

    // Whether anything went. A picture's up to the newest key frame before t alone: a browser goes on to the next one
    // after what it is told, over what is on the screen (buffer.ts).
    private async removeBefore( t : number ) : Promise<boolean> {
        const sb = this.sb;
        const first = this.ranges()[0];
        if( ! sb || ! first ) return false;
        if( this.held.known ){
            const key = this.held.before( t );
            if( key === null ) return false;
            t = upTo( key );
        }
        if( t <= first[0] ) return false;
        await this.whenIdle();
        try {
            sb.remove( first[0], t );
        } catch ( e ) {
            return false;
        }
        await this.whenIdle();
        this.held.from( t );
        return true;
    }

    // All of it.
    private async empty(){
        const sb = this.sb;
        const ranges = this.ranges();
        if( ! sb || ranges.length === 0 ) return;
        await this.whenIdle();
        try { sb.remove( ranges[0][0], Infinity ); } catch ( e ) { return; }
        await this.whenIdle();
        this.held.clear();
    }
}

const sleep = ( ms : number ) => new Promise( ( r ) => setTimeout( r, ms ) );
