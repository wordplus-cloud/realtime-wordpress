import type {Room, Track, TrackPublication} from "@wordplus/rtc-client";

// How the stream plays in this browser, to debug it: what arrives (the main picture, the sound), the way it comes (the
// media server, the transport, the round trip), and the session so far (how long the picture took to start, stalls,
// reconnects, errors, time watched), with the last things that happened. Measured from the browser's own statistics
// (RTCStatsReport) once a second while the room is joined, a quarter of a second until the first frame. A player shows
// it, and a person debugging copies it. What it answers is plain data, in playback-types.ts. Each look and each thing
// that happens is also handed on (onLook, onNote), for the hold on arrivals (hold.ts) and the player's trace (trace.ts).

import type {AudioIn, ChunksIn, LayerQuality, MediaServer, PictureLayer, PlaybackEvent, PlaybackEventKind, PlaybackSession, PlaybackStats, PictureIn, SoundIn, TransportIn, VideoIn} from "./playback-types.js";
import type {HoldLook} from "./hold.js";
import type {ChunkLook} from "./chunks/session.js";
import {chosenMaxSide} from "./protocol.js";
import {ROOM_VIDEO_MS} from "./viewer-delay.js";
import {selectedPair} from "../calls/pair.js";
export type {AudioIn, ChunksIn, LayerQuality, MediaServer, PictureLayer, PlaybackEvent, PlaybackEventKind, PlaybackSession, PlaybackStats, PictureIn, SoundIn, TransportIn, VideoIn};

// A picture that shows no new frame this long while it should is stalled: a camera sends 30 a second.
const STALL_MS = 1000;
// A picture too much for this viewer's connection, and only theirs: no new frame for TOO_SLOW_MS while the media server
// holds it back for them (it does so for a download that cannot carry it, nobody else's), or while all of these hold
// over that time: at least TOO_SLOW_LOSS of what was sent of it lost (of TOO_SLOW_PACKETS or more), at least
// TOO_SLOW_SOUND of the sound made up, the media server rating this viewer's connection poor or lost, and not rating its
// sender's so. A connection that carries less than the picture's smallest layer loses most of it, and its sound with it:
// on 780 kbit/s down, a layer of 2,250 kbit/s showed 2 frames in 40 s, 63-77% of it lost, and 20-45% of the sound was
// made up, rated weak from its 8th second. A picture only waiting for its sender's next key frame loses nothing. One whose
// sender's upload loses it comes with the same gaps to every viewer, and its sender is rated poor, within the media
// server's look every few seconds, which TOO_SLOW_MS waits out. Sound played whole gives no reason to take the picture.
const TOO_SLOW_MS = 5000;
const TOO_SLOW_LOSS = 0.2;
const TOO_SLOW_PACKETS = 30;
const TOO_SLOW_SOUND = 0.05;
const SAMPLE_MS = 1000;
const FIRST_FRAME_SAMPLE_MS = 250;
const EVENTS_KEPT = 30;
// A picture's freezes count for the hold on arrivals only while it moves, at MOVING_FPS or more on average over the last
// MOVING_SPAN_MS (a shared screen at MOVING_SCREEN_FPS: it shows a new frame only when something on it changes, and its
// still moments would pass for freezes), and once it has played in sight and not held back for ACTIVE_MS: a picture
// coming back into sight, or the page coming back to the front, reports the gap it was away as a freeze.
const MOVING_SPAN_MS = 10_000;
const MOVING_FPS = 5;
const MOVING_SCREEN_FPS = 20;
const ACTIVE_MS = 5000;
// A freeze that ends on another size of the picture is the media server switching it to another of its sender's layers
// (the sender stopped the one it came in, or this viewer's connection asked for less), which waits for that layer's next
// key frame. No hold on arrivals mends that, so such freezes are handed on apart (PlayLook's sizeFreezes): in the trace,
// not toward the hold. A host's Safari stopped its 1080p layer three times in four minutes on 2026-12-07, and a viewer
// on a clean connection (1 packet lost of 87,849, a 30 ms round trip) froze 1.6 and 1.7 s at each switch, which took
// its hold from one second to three. The freeze and the new size come in the same look, or the next.
const SIZE_CHANGE_MS = 1500;
// A chunk viewer's bits a second, over the last CHUNK_RATE_MS or a little more: its parts come every 0.4 s, each in a
// burst, so a second's count swings with how many landed in it.
const CHUNK_RATE_MS = 3000;

export type Stat = Record<string, unknown> & { type? : string, id? : string };
export type StatsTrack = Track & { getRTCStatsReport? : () => Promise<RTCStatsReport | undefined> };
type Remote = TrackPublication & { isSubscribed? : boolean, isEnabled? : boolean, trackInfo? : { layers? : Array<{ quality? : number, width? : number, height? : number, bitrate? : number }> } };
// The main picture of a look: its frames decoded so far, whether it should be coming, what of it arrived and was lost
// since the last look, whether the media server holds it back (its stream state, paused for a download that cannot
// carry it), and how the media server rates its sender's connection (ConnectionQuality: excellent, good, poor, lost).
interface Main { video : VideoIn, frames : number, should : boolean, lost : number, got : number, paused : boolean, sender : string }
// The rest of a look, for the picture's judging: the sound's samples made up and played since the last look, and how the
// media server rates this viewer's connection.
interface Around { concealed : number, samples : number, mine : string }
// A look as handed on (onLook): the freezes of every picture that counts (MOVING_FPS), whether any did (`watching`),
// what of every track arrived and was lost, and the pictures' retransmissions asked, since the look before; and the main
// picture's height.
export interface PlayLook extends HoldLook {
    got : number;
    height : number;
    // Freezes that ended on another size of their picture (SIZE_CHANGE_MS), and how long, which `freezes` leaves out.
    sizeFreezes : number;
    sizeFrozenMs : number;
    // The sound since the look before: its samples played, those made up for what didn't come (silence made up, as for
    // a host's quiet the media server holds back, left out), and those stretched or squeezed to move its buffer.
    sound : { samples : number, madeUp : number, stretched : number };
    // A look at a stream watched in chunks: no hold on arrivals follows it, and it has no packets to count.
    chunks? : boolean;
}
// A picture's frames decoded over its last looks, and since when it plays in sight and not held back; its height at the
// last look, and when that last changed.
interface Motion { frames : Array<{ at : number, frames : number }>, activeSince : number | null, height : number, resizedAt : number | null }

export const num = ( v : unknown ) : number => Number( v ) || 0;
const QUALITIES : LayerQuality[] = [ 'low', 'medium', 'high' ];

// A codec as a chunk's buffer names it (`avc1.42001f`, `opus`), as WebRTC's statistics name it (`H264`, `opus`).
export function codecName( codec : string | null ) : string | null {
    if( ! codec ) return null;
    if( /^(avc1|avc3)/.test( codec ) ) return 'H264';
    if( /^vp09/.test( codec ) ) return 'VP9';
    if( /^vp8/.test( codec ) ) return 'VP8';
    if( /^av01/.test( codec ) ) return 'AV1';
    return codec;
}

// The layers of a camera watched in chunks, the best first, from its sizes (largest first, as a node's master playlist
// lists the sender's simulcast layers it cuts): named from the smallest up as the RTC client names the same layers,
// low, then medium, then high, so a choice kept in the viewer's preferences takes the same picture in chunks as over
// WebRTC (chunkChoice), and the statistics show them as WebRTC's. A size above the third has no name: Auto alone loads
// it.
export function chunkLayers( sizes : ReadonlyArray<{ width : number, height : number }> ) : PictureLayer[] {
    const named = Math.min( sizes.length, QUALITIES.length );
    const out : PictureLayer[] = [];
    for( let k = 0; k < named; k++ ){
        const size = sizes[ sizes.length - named + k ]!;
        out.push( { quality: QUALITIES[ named - 1 - k ]!, width: size.width, height: size.height } );
    }
    return out;
}

// Where a camera's size (its index, largest first) is in chunkLayers: below 0 for a size above the third.
export function chunkLayerAt( size : number, sizes : ReadonlyArray<unknown> ) : number {
    return size - ( sizes.length - Math.min( sizes.length, QUALITIES.length ) );
}

// Which of a camera's sizes in chunks (largest first) a viewer's choice loads at most: the layer chosenLayer gives of
// chunkLayers, and for a choice the camera has no layer for (Medium of one size) its best,
// as a media server sends the best it has to a viewer asking for a layer above them.
export function chunkChoice( choice : LayerQuality, sizes : ReadonlyArray<{ width : number, height : number }> ) : number {
    const layers = chunkLayers( sizes );
    const at = layers.findIndex( ( l ) => l.quality === chosenLayer( choice, layers ) );
    return sizes.length - layers.length + Math.max( 0, at );
}

// The layers a picture's sender sends, the best first, each size once.
export function layersOf( publication : TrackPublication | undefined ) : PictureLayer[] {
    const layers = ( publication as Remote | undefined )?.trackInfo?.layers ?? [];
    const out : PictureLayer[] = [];
    for( const layer of layers ){
        const quality = QUALITIES[ num( layer.quality ) ];
        if( ! quality || out.some( ( l ) => l.quality === quality ) ) continue;
        const kbps = Math.round( num( layer.bitrate ) / 1000 );
        out.push( { quality, width: num( layer.width ), height: num( layer.height ), ...( kbps > 0 ? { kbps } : {} ) } );
    }
    return out.sort( ( a, b ) => QUALITIES.indexOf( b.quality ) - QUALITIES.indexOf( a.quality ) );
}

// The layers a viewer may choose of those sent, the best first: none above CHOSEN_MAX_SIDE (the protocol's), so Full
// HD comes only on auto, to a player that needs it (a big window, full screen), never by a choice that holds it there
// whatever the player's size, or under a bigger picture (chosenMaxSide()). A layer whose size the sender doesn't say (an
// encoder over WHIP) stays.
export function choosableLayers( layers : PictureLayer[] ) : PictureLayer[] {
    const side = ( l : PictureLayer ) => Math.min( l.width, l.height );
    const most = chosenMaxSide( layers.map( side ) );
    return layers.filter( ( l ) => l.height === 0 || side( l ) <= most );
}

// The layer that goes to a viewer who chose `choice`: that one, or where it may not be chosen (choosableLayers()) the
// largest below it. Where every layer is above it, the one chosen.
export function chosenLayer( choice : LayerQuality, layers : PictureLayer[] ) : LayerQuality {
    const asked = layers.find( ( l ) => l.quality === choice );
    const allowed = choosableLayers( layers );
    if( ! asked || allowed.includes( asked ) ) return choice;
    return allowed[ 0 ]?.quality ?? choice;
}

// The layer a picture this tall is, of those its sender sends: the nearest by height.
function layerAt( height : number, layers : PictureLayer[] ) : LayerQuality | null {
    const sized = layers.filter( ( l ) => l.height > 0 );
    if( height <= 0 || sized.length === 0 ) return null;
    return sized.reduce( ( best, l ) => Math.abs( l.height - height ) < Math.abs( best.height - height ) ? l : best ).quality;
}

// The order they are listed in, as a host's own are (sending.ts): shared screens, then cameras; microphones, then the
// sound of a screen.
const screenFirst = ( videos : PictureIn[] ) => videos.sort( ( a, b ) => Number( b.source === 'screen' ) - Number( a.source === 'screen' ) );
const screenLast = ( sounds : SoundIn[] ) => sounds.sort( ( a, b ) => Number( a.source === 'screen' ) - Number( b.source === 'screen' ) );

interface Before {
    at : number;
    bytes : number;
    frames : number;
    lost : number;
    received : number;
    bufferDelay : number;
    emitted : number;
    concealed : number;
    silent : number;
    stretched : number;
    samples : number;
    freezes : number;
    frozen : number;
    nacks : number;
}

export class PlaybackMonitor {
    private events : PlaybackEvent[] = [];
    private session : PlaybackSession = { startupMs: null, watchedMs: 0, stalls: 0, stalledMs: 0, reconnects: 0, rejoins: 0, errors: 0 };
    private room : Room | null = null;
    private server : MediaServer | null = null;
    private timer : ReturnType<typeof setTimeout> | null = null;
    private sampling = false;
    private before = new WeakMap<object, Before>();
    private motion = new WeakMap<object, Motion>();
    private video : VideoIn | null = null;
    private audio : AudioIn | null = null;
    // Every picture and every sound of the last look.
    private videos : PictureIn[] = [];
    private sounds : SoundIn[] = [];
    private transport : TransportIn | null = null;
    // Watching in chunks (beginChunks()): what plays, looked at as a room's statistics are, its last looks' bytes and
    // frames for the rates, and what it said of itself at the last.
    private chunkSource : ( () => ChunkLook ) | null = null;
    private chunkBefore : Array<{ at : number, tracks : Map<string, { bytes : number, frames : number }> }> = [];
    // the picture's freezes at the last look, so each look hands on those since (onLook, for the trace's summary)
    private chunkFrozen = { freezes: 0, frozenMs: 0 };
    private chunks : ChunksIn | null = null;
    // The first join of the session, which startup is counted from; when the room was last joined, for time watched.
    private joiningAt : number | null = null;
    private joinedAt : number | null = null;
    // The main picture's frames decoded as last looked at, its last new frame, and since when it shows none, while it
    // should.
    private initialHold = 0;
    private lastFrames = -1;
    private progressAt : number | null = null;
    private stalledSince : number | null = null;
    // The main picture showing nothing new while it should, since when, what of it arrived and was lost meanwhile, the
    // sound's samples made up and played meanwhile, and whether it was said too much for the connection (onTooSlow).
    private slow : { since : number, lost : number, got : number, concealed : number, samples : number, said : boolean } | null = null;
    // Told once a picture shows nothing new while it should, too much for the connection (TOO_SLOW_MS).
    onTooSlow : ( () => void ) | null = null;
    // Told each look, and each thing that happens.
    onLook : ( ( look : PlayLook ) => void ) | null = null;
    onNote : ( ( event : PlaybackEvent ) => void ) | null = null;

    constructor( private readonly onStalled : ( stalled : boolean ) => void, private readonly now : () => number = Date.now ){}

    note( kind : PlaybackEventKind, detail? : string ){
        const event : PlaybackEvent = { at: this.now(), kind, ...( detail ? { detail } : {} ) };
        this.events.push( event );
        if( this.events.length > EVENTS_KEPT ) this.events.splice( 0, this.events.length - EVENTS_KEPT );
        if( kind === 'error' ) this.session.errors++;
        if( kind === 'reconnecting' ) this.session.reconnects++;
        if( kind === 'rejoined' ) this.session.rejoins++;
        this.onNote?.( event );
    }

    // Joining a room: the first since the session began starts the clock of how long the picture takes.
    joining(){
        if( this.joiningAt === null && this.session.startupMs === null ) this.joiningAt = this.now();
        this.note( 'joining' );
    }

    // The room joined at `url`: measured until end().
    begin( room : Room, url : string, holdMs = 0 ){
        this.end();
        this.room = room;
        const info = ( room as Room & { engine? : { latestJoinResponse? : { serverInfo? : Record<string, unknown> } } } ).engine?.latestJoinResponse?.serverInfo;
        const text = ( v : unknown ) => typeof v === 'string' && v !== '' ? v : null;
        this.server = { url, node: text( info?.nodeId ), region: text( info?.region ), version: text( info?.version ) };
        this.joinedAt = this.now();
        this.initialHold = Math.min( ROOM_VIDEO_MS, holdMs );
        this.progressAt = null;
        this.lastFrames = -1;
        this.slow = null;
        this.chunks = null;
        this.note( 'joined', url );
        this.schedule();
    }

    // Watching in chunks, `look` saying what plays (ChunkSession.look()): measured until end(), as a room is. The chunk
    // player's own clock says when its picture stops and comes back (stalled()).
    beginChunks( look : () => ChunkLook ){
        this.end();
        this.chunkSource = look;
        this.chunkBefore = [];
        this.chunkFrozen = { freezes: 0, frozenMs: 0 };
        this.video = null;
        this.audio = null;
        this.videos = [];
        this.sounds = [];
        const origin = look().origin;
        this.server = { url: 'https://' + origin, node: origin, region: null, version: null };
        this.transport = { protocol: 'https', relayed: false, relayProtocol: null, rttMs: null };
        this.chunks = { origin, behindMs: null, aheadMs: 0 };
        this.joinedAt = this.now();
        this.note( 'joined', 'chunks ' + origin );
        this.schedule();
    }

    // The picture stopped, or came back: counted as a room's picture stopping is (follow()), for a player whose own
    // clock knows (the chunk player's buffering).
    stalled( stalled : boolean ){
        if( ! stalled ){
            this.resume();
            return;
        }
        if( this.stalledSince !== null ) return;
        this.stalledSince = this.now();
        this.note( 'stalled' );
        this.onStalled( true );
    }

    end(){
        if( this.timer ) clearTimeout( this.timer );
        this.timer = null;
        if( this.joinedAt !== null ) this.session.watchedMs += this.now() - this.joinedAt;
        this.joinedAt = null;
        this.room = null;
        this.chunkSource = null;
        this.resume();
        this.progressAt = null;
        this.slow = null;
    }

    snapshot() : PlaybackStats {
        const watching = this.joinedAt !== null ? this.now() - this.joinedAt : 0;
        const stalling = this.stalledSince !== null ? this.now() - this.stalledSince : 0;
        return {
            at: this.now(),
            server: this.server,
            video: this.video,
            audio: this.audio,
            videos: this.videos,
            sounds: this.sounds,
            transport: this.transport,
            chunks: this.chunks,
            session: { ...this.session, watchedMs: this.session.watchedMs + watching, stalledMs: this.session.stalledMs + stalling },
            events: [ ...this.events ]
        };
    }

    // One look at what plays in chunks: the picture's size, codec, rate and frames dropped, the sound's rate, how far
    // behind live and how much is buffered ahead; the first picture once a frame shows. Handed on as a room's look is.
    sampleChunks( look : ChunkLook ){
        const at = this.now();
        const v = look.video, a = look.audio;
        // the main picture and the sound under names of their own: a look may say these two alone
        const tracks = new Map<string, { bytes : number, frames : number }>( [ [ 'video', { bytes: v?.bytes ?? 0, frames: v?.frames ?? 0 } ], [ 'audio', { bytes: a?.bytes ?? 0, frames: 0 } ] ] );
        for( const t of look.videos ?? [] ) tracks.set( t.track, { bytes: t.bytes, frames: t.frames } );
        for( const t of look.sounds ?? [] ) tracks.set( t.track, { bytes: t.bytes, frames: 0 } );
        this.chunkBefore.push( { at, tracks } );
        while( this.chunkBefore.length > 2 && at - this.chunkBefore[ 1 ]!.at >= CHUNK_RATE_MS ) this.chunkBefore.shift();
        // since the first look kept that has the track: one that came later has fewer
        const rates = ( track : string, bytes : number, frames = 0 ) => {
            const first = this.chunkBefore.find( ( b ) => b.tracks.has( track ) );
            const then = first?.tracks.get( track ), seconds = first ? ( at - first.at ) / 1000 : 0;
            const each = ( now : number, was : number, unit : number ) => seconds > 0 ? Math.max( 0, Math.round( ( now - was ) / seconds / unit ) ) : 0;
            return { kbps: each( bytes * 8, ( then?.bytes ?? 0 ) * 8, 1000 ), fps: each( frames, then?.frames ?? 0, 1 ) };
        };
        const aheadMs = Math.round( look.ahead * 1000 );
        const picture = ( p : NonNullable<ChunkLook[ 'video' ]>, track : string ) : VideoIn => {
            const layers = chunkLayers( p.sizes ), { kbps, fps } = rates( track, p.bytes, p.frames );
            return {
                codec: codecName( p.codec ), width: p.width, height: p.height, fps, kbps,
                layer: layers[ chunkLayerAt( p.size, p.sizes ) ]?.quality ?? null, layers,
                lossPct: 0, jitterMs: 0, bufferMs: aheadMs,
                dropped: p.dropped, freezes: p.freezes, frozenMs: p.frozenMs, nacks: 0, plis: 0, decoder: null, hardware: null
            };
        };
        const sound = ( s : NonNullable<ChunkLook[ 'audio' ]>, track : string ) : AudioIn =>
            ( { codec: codecName( s.codec ), kbps: rates( track, s.bytes ).kbps, lossPct: 0, jitterMs: 0, bufferMs: aheadMs, concealedPct: 0 } );
        this.video = v ? picture( v, 'video' ) : null;
        this.audio = a ? sound( a, 'audio' ) : null;
        this.videos = screenFirst( ( look.videos ?? [] ).map( ( p ) => ( { ...picture( p, p.track ), from: p.from, source: p.screen ? 'screen' as const : 'camera' as const } ) ) );
        this.sounds = screenLast( ( look.sounds ?? [] ).map( ( s ) => ( { ...sound( s, s.track ), from: s.from, source: s.screen ? 'screen' as const : 'microphone' as const } ) ) );
        this.server = { url: 'https://' + look.origin, node: look.origin, region: null, version: null };
        // its round trip: the node's answer to its last read of the index
        if( this.transport ) this.transport = { ...this.transport, rttMs: look.rttMs };
        this.chunks = { origin: look.origin, behindMs: look.behind === null ? null : Math.round( look.behind * 1000 ), aheadMs };
        const shows = v ? v.frames > 0 : look.playing;
        if( shows && this.session.startupMs === null && this.joiningAt !== null ){
            this.session.startupMs = at - this.joiningAt;
            this.joiningAt = null;
            this.note( 'first-frame', String( this.session.startupMs ) );
        }
        // the freezes since the last look, none where the count went down (another person's camera the largest now)
        const froze = v ? { freezes: Math.max( 0, v.freezes - this.chunkFrozen.freezes ), frozenMs: Math.max( 0, v.frozenMs - this.chunkFrozen.frozenMs ) } : { freezes: 0, frozenMs: 0 };
        this.chunkFrozen = v ? { freezes: v.freezes, frozenMs: v.frozenMs } : { freezes: 0, frozenMs: 0 };
        this.onLook?.( {
            at, chunks: true, watching: look.playing, freezes: froze.freezes, frozenMs: froze.frozenMs, sizeFreezes: 0, sizeFrozenMs: 0, lost: 0, got: 0, nacks: 0,
            height: v?.height ?? 0, sound: { samples: 0, madeUp: 0, stretched: 0 }
        } );
    }

    private schedule(){
        if( this.timer ) clearTimeout( this.timer );
        const delay = this.session.startupMs === null && this.joiningAt !== null ? FIRST_FRAME_SAMPLE_MS : SAMPLE_MS;
        this.timer = setTimeout( () => {
            this.timer = null;
            const source = this.chunkSource;
            if( source ){
                try {
                    this.sampleChunks( source() );
                } catch {}
                if( this.chunkSource === source ) this.schedule();
                return;
            }
            const room = this.room;
            if( ! room || this.sampling ) return;
            this.sampling = true;
            void this.sample( room ).catch( () => {} ).finally( () => {
                this.sampling = false;
                if( this.room === room ) this.schedule();
            } );
        }, delay );
    }

    // One look at what arrives: the picture with the most pixels coming is the main one.
    async sample( room : Room ){
        const at = this.now();
        let main : Main | null = null;
        let sound : AudioIn | null = null;
        const videos : PictureIn[] = [], sounds : SoundIn[] = [];
        let transport : TransportIn | null = null;
        const local = ( room as Room & { localParticipant? : { connectionQuality? : unknown } } ).localParticipant;
        const around : Around = { concealed: 0, samples: 0, mine: String( local?.connectionQuality ?? '' ) };
        const sight = globalThis.document?.visibilityState !== 'hidden';
        const look = { watching: false, freezes: 0, frozenMs: 0, sizeFreezes: 0, sizeFrozenMs: 0, lost: 0, got: 0, nacks: 0 };
        const heard = { samples: 0, madeUp: 0, stretched: 0 };

        for( const [ from, participant ] of room.remoteParticipants ){
            const sender = String( ( participant as { connectionQuality? : unknown } ).connectionQuality ?? '' );
            for( const publication of participant.trackPublications.values() ){
                const remote = publication as Remote;
                const track = remote.track as StatsTrack | undefined;
                if( ! track?.getRTCStatsReport || remote.isSubscribed === false ) continue;
                const report = await track.getRTCStatsReport().catch( () => undefined );
                if( ! report || this.room !== room ) continue;

                const stats = new Map<string, Stat>();
                report.forEach( ( s : Stat ) => { if( s.id ) stats.set( s.id, s ); } );
                const inbound = [ ...stats.values() ].find( ( s ) => s.type === 'inbound-rtp' );
                if( ! inbound ) continue;
                transport ??= transportOf( stats );

                const before = this.before.get( track );
                const now = this.read( inbound, at );
                this.before.set( track, now );
                const seconds = before ? ( at - before.at ) / 1000 : 0;
                const delta = ( key : keyof Before ) => before ? now[ key ] - before[ key ] : 0;
                const kbps = seconds > 0 ? Math.max( 0, Math.round( delta( 'bytes' ) * 8 / seconds / 1000 ) ) : 0;
                const lost = delta( 'lost' ), got = delta( 'received' );
                look.lost += Math.max( 0, lost );
                look.got += Math.max( 0, got );
                const lossPct = lost > 0 && lost + got > 0 ? Math.round( lost / ( lost + got ) * 1000 ) / 10 : 0;
                const emitted = delta( 'emitted' );
                const bufferMs = emitted > 0 ? Math.round( delta( 'bufferDelay' ) / emitted * 1000 ) : 0;
                const codec = typeof inbound.codecId === 'string' ? stats.get( inbound.codecId ) : undefined;
                const codecName = typeof codec?.mimeType === 'string' ? codec.mimeType.replace( /^(video|audio)\//, '' ) : null;

                if( publication.kind === 'video' ){
                    const width = num( inbound.frameWidth ), height = num( inbound.frameHeight );
                    const layers = layersOf( publication );
                    const fps = num( inbound.framesPerSecond ) || ( seconds > 0 ? Math.round( delta( 'frames' ) / seconds ) : 0 );
                    const video : VideoIn = {
                        codec: codecName, width, height, fps, kbps,
                        layer: layerAt( height, layers ), layers,
                        lossPct, jitterMs: Math.round( num( inbound.jitter ) * 1000 ), bufferMs,
                        dropped: num( inbound.framesDropped ), freezes: num( inbound.freezeCount ), frozenMs: Math.round( num( inbound.totalFreezesDuration ) * 1000 ),
                        nacks: num( inbound.nackCount ), plis: num( inbound.pliCount ),
                        decoder: typeof inbound.decoderImplementation === 'string' ? inbound.decoderImplementation : null,
                        hardware: typeof inbound.powerEfficientDecoder === 'boolean' ? inbound.powerEfficientDecoder : null
                    };
                    // One turned off by its sender shows nothing here.
                    if( ! publication.isMuted ) videos.push( { ...video, from, source: String( publication.source ) === 'screen_share' ? 'screen' : 'camera' } );
                    // A picture should be coming while its sender sends it and the RTC client hasn't paused it for
                    // being out of sight. Not a shared screen: one where nothing moves may send no frame at all.
                    const should = ! publication.isMuted && remote.isEnabled !== false && String( publication.source ) !== 'screen_share';
                    const paused = ( track as StatsTrack & { streamState? : string } ).streamState === 'paused';
                    if( ! main || width * height > main.video.width * main.video.height ) main = { video, frames: now.frames, should, lost, got, paused, sender };

                    look.nacks += Math.max( 0, delta( 'nacks' ) );
                    const active = sight && ! publication.isMuted && remote.isEnabled !== false && ! paused;
                    const counts = this.moving( track, at, now.frames, active, String( publication.source ) === 'screen_share' );
                    const resized = this.resized( track, at, height );
                    if( counts ){
                        look.watching = true;
                        const freezes = Math.max( 0, delta( 'freezes' ) ), frozenMs = Math.max( 0, Math.round( delta( 'frozen' ) * 1000 ) );
                        if( resized ){
                            look.sizeFreezes += freezes;
                            look.sizeFrozenMs += frozenMs;
                        } else {
                            look.freezes += freezes;
                            look.frozenMs += frozenMs;
                        }
                    }
                } else if( publication.kind === 'audio' ){
                    const samples = delta( 'samples' );
                    around.concealed += delta( 'concealed' );
                    around.samples += samples;
                    const stretched = Math.max( 0, delta( 'stretched' ) );
                    heard.samples += Math.max( 0, samples );
                    heard.madeUp += Math.max( 0, delta( 'concealed' ) - delta( 'silent' ) );
                    heard.stretched += stretched;
                    sound = {
                        codec: codecName, kbps, lossPct, jitterMs: Math.round( num( inbound.jitter ) * 1000 ), bufferMs,
                        concealedPct: samples > 0 ? Math.round( delta( 'concealed' ) / samples * 1000 ) / 10 : 0,
                        stretchedPct: samples > 0 ? Math.round( stretched / samples * 1000 ) / 10 : 0
                    };
                    sounds.push( { ...sound, from, source: String( publication.source ) === 'screen_share_audio' ? 'screen' : 'microphone' } );
                }
            }
        }
        if( this.room !== room ) return;

        this.video = main?.video ?? null;
        this.audio = sound;
        this.videos = screenFirst( videos );
        this.sounds = screenLast( sounds );
        this.transport = transport;
        this.follow( main, at, around );
        this.onLook?.( { at, ...look, height: main?.video.height ?? 0, sound: heard } );
    }

    // Whether a picture's size changed within SIZE_CHANGE_MS, keeping its size for the next look. A height of 0 (no frame
    // yet) is no size, and the first size seen no change.
    private resized( track : object, at : number, height : number ) : boolean {
        const motion = this.motion.get( track );
        if( ! motion ) return false;
        if( height > 0 ){
            if( motion.height > 0 && height !== motion.height ) motion.resizedAt = at;
            motion.height = height;
        }
        return motion.resizedAt !== null && at - motion.resizedAt < SIZE_CHANGE_MS;
    }

    // Whether a picture's freezes count now (MOVING_FPS, ACTIVE_MS): it plays in sight and not held back, has for
    // ACTIVE_MS, and moved enough over the last MOVING_SPAN_MS. Keeps its frames decoded for the next look.
    private moving( track : object, at : number, frames : number, active : boolean, screen : boolean ) : boolean {
        const motion = this.motion.get( track ) ?? { frames: [], activeSince: null, height: 0, resizedAt: null };
        this.motion.set( track, motion );
        motion.activeSince = active ? motion.activeSince ?? at : null;
        motion.frames.push( { at, frames } );
        while( motion.frames.length > 2 && at - motion.frames[ 1 ]!.at >= MOVING_SPAN_MS ) motion.frames.shift();
        if( motion.activeSince === null || at - motion.activeSince < ACTIVE_MS ) return false;
        const first = motion.frames[ 0 ]!;
        if( at - first.at < MOVING_SPAN_MS / 2 ) return false;
        return ( frames - first.frames ) / ( at - first.at ) * 1000 >= ( screen ? MOVING_SCREEN_FPS : MOVING_FPS );
    }

    // The first frame, and the main picture stalling and coming back. Without a picture nothing stalls; before its first
    // frame it is starting.
    private follow( main : Main | null, at : number, around : Around = { concealed: 0, samples: 0, mine: '' } ){
        if( ! main ){
            this.progressAt = null;
            this.slow = null;
            this.resume();
            return;
        }
        this.followSlow( main, at, around );
        if( main.frames === 0 ) return;
        // One frame can already show, even a second be decoded, as the receiver fills its initial buffer.
        // Lowering the target for the sound (fillSound) only affects later frames. Allow the original hold
        // once, from the first decoded frame. Further stops count as stalls.
        if( this.lastFrames < 0 && main.should && main.frames <= 2 && this.initialHold >= STALL_MS ){
            this.progressAt ??= at;
            if( at - this.progressAt < this.initialHold ) return;
        }
        if( this.session.startupMs === null && this.joiningAt !== null ){
            this.session.startupMs = at - this.joiningAt;
            this.joiningAt = null;
            this.note( 'first-frame', String( this.session.startupMs ) );
        }

        const sight = globalThis.document?.visibilityState !== 'hidden';
        const last = this.lastFrames;
        this.lastFrames = main.frames;
        if( main.frames !== last || ! main.should || ! sight ){
            this.progressAt = at;
            this.resume();
            return;
        }
        this.progressAt ??= at;
        if( this.stalledSince === null && at - this.progressAt >= STALL_MS ){
            this.stalledSince = this.progressAt;
            this.note( 'stalled' );
            this.onStalled( true );
        }
    }

    // Whether the main picture is too much for this viewer's connection (TOO_SLOW_MS), before its first frame too: a key
    // frame that never gets through shows none. Said once until it shows something new again or should no longer come.
    private followSlow( main : Main, at : number, around : Around ){
        const sight = globalThis.document?.visibilityState !== 'hidden';
        const moving = main.frames > 0 && main.frames !== this.lastFrames;
        if( moving || ! main.should || ! sight ){
            this.slow = null;
            return;
        }
        const slow = this.slow ??= { since: at, lost: 0, got: 0, concealed: 0, samples: 0, said: false };
        slow.lost += main.lost;
        slow.got += main.got;
        slow.concealed += around.concealed;
        slow.samples += around.samples;
        if( slow.said || at - slow.since < TOO_SLOW_MS ) return;

        const packets = slow.lost + slow.got;
        const weak = ( rating : string ) => rating === 'poor' || rating === 'lost';
        const lossy = packets >= TOO_SLOW_PACKETS && slow.lost / packets >= TOO_SLOW_LOSS
            && slow.samples > 0 && slow.concealed / slow.samples >= TOO_SLOW_SOUND
            && weak( around.mine ) && ! weak( main.sender );
        if( ! lossy && ! main.paused ) return;
        slow.said = true;
        this.note( 'too-slow', main.paused ? 'paused' : Math.round( slow.lost / packets * 100 ) + '%' );
        this.onTooSlow?.();
    }

    private resume(){
        if( this.stalledSince === null ) return;
        const ms = this.now() - this.stalledSince;
        this.stalledSince = null;
        this.session.stalls++;
        this.session.stalledMs += ms;
        this.note( 'resumed', String( ms ) );
        this.onStalled( false );
    }

    private read( inbound : Stat, at : number ) : Before {
        return {
            at,
            bytes: num( inbound.bytesReceived ),
            frames: num( inbound.framesDecoded ),
            lost: num( inbound.packetsLost ),
            received: num( inbound.packetsReceived ),
            bufferDelay: num( inbound.jitterBufferDelay ),
            emitted: num( inbound.jitterBufferEmittedCount ),
            concealed: num( inbound.concealedSamples ),
            silent: num( inbound.silentConcealedSamples ),
            // What the browser played slower or faster than it came, to grow or shrink the sound's buffer.
            stretched: num( inbound.insertedSamplesForDeceleration ) + num( inbound.removedSamplesForAcceleration ),
            samples: num( inbound.totalSamplesReceived ),
            freezes: num( inbound.freezeCount ),
            frozen: num( inbound.totalFreezesDuration ),
            nacks: num( inbound.nackCount )
        };
    }
}

// The candidate pair in use, of a report's, not any pair once nominated (calls/pair.ts).
export function pairOf( stats : Map<string, Stat> ) : Stat | undefined {
    return selectedPair( stats );
}

// The candidate pair in use: its round trip, and how the local side reaches the server.
export function transportOf( stats : Map<string, Stat> ) : TransportIn | null {
    const pair = pairOf( stats );
    if( ! pair ) return null;
    const local = typeof pair.localCandidateId === 'string' ? stats.get( pair.localCandidateId ) : undefined;
    const rtt = Number( pair.currentRoundTripTime );
    return {
        protocol: typeof local?.protocol === 'string' ? local.protocol : null,
        relayed: typeof local?.candidateType === 'string' ? local.candidateType === 'relay' : null,
        relayProtocol: typeof local?.relayProtocol === 'string' ? local.relayProtocol : null,
        rttMs: Number.isFinite( rtt ) && rtt > 0 ? Math.round( rtt * 1000 ) : null
    };
}
