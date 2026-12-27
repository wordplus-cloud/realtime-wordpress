import type {P2PSource} from "./types.js";
import {selectedPair} from "./pair.js";

// How a direct call is going at this side, told to the relay on one pulse in
// every few (the pulse reply's `qms`, 10 s by default, 0 for none), at the
// level a group call on the mesh tells its node: what this side sends of each
// source, what it plays of each source the other side sends, its connection,
// and its machine and page (health.ts). Numbers only. The relay keeps the
// latest reading of each side for the operator's live view of calls.
//
// Nothing here reads stats of its own: the peer hands every stats pass it
// already makes (two seconds apart) to tick(), which keeps the running totals
// and counts how long a capture that is on gave no frame; reading() says what
// changed since the last reading and starts the window over.

export interface QualitySent {
    kind: 'audio' | 'video';
    source: P2PSource;
    // kbit/s sent
    kbps?: number;
    // frames sent a second, and frames its capture gave a second
    fps?: number;
    captured?: number;
    height?: number;
    // what holds the encoder back now (none, cpu, bandwidth, other), and how
    // long in the window the CPU and the bandwidth did
    limit?: string;
    cpuMs?: number;
    bwMs?: number;
    // a hardware encoder, where the browser says
    hw?: boolean;
    // how long in the window its capture gave no frame while it was on
    stallMs?: number;
    // how long a packet waited to go out, on average
    queueMs?: number;
    // resends and key frames the other side asked of it in the window
    nack?: number;
    pli?: number;
    // the share the other side's reports say it lost, 0 to 100
    lost?: number;
    // how it encodes, as a group call's client tells its node (rtc-client's
    // meshEncoders.ts): the codec and the encoder the browser names, the time
    // a frame takes, key frames made, frames encoded and sent in the window
    // (fewer sent: its sending queue holds them), the bitrate it aims at
    // (kbit/s), the share of its packets sent again, its oversized frames, and
    // the mode its capture was opened at
    codec?: string;
    encoder?: string;
    encodeMs?: number;
    keyFrames?: number;
    encoded?: number;
    framesSent?: number;
    target?: number;
    resent?: number;
    huge?: number;
    mode?: QualityMode;
}

// The size and the frames a second a capture was opened at, apart from the
// frames it gives: a camera opened at 30 that gives 15 is in a dim room, and
// one opened at 15 can do no more at that size.
export interface QualityMode {
    width: number;
    height: number;
    fps?: number;
}

export interface QualityPlayed {
    kind: 'audio' | 'video';
    source: P2PSource;
    kbps?: number;
    // frames shown a second, and the picture's height
    fps?: number;
    height?: number;
    // freezes in the window and their length
    freezes?: number;
    freezeMs?: number;
    dropped?: number;
    // the share lost on the way, 0 to 100
    lost?: number;
    // the jitter buffer's delay
    jbMs?: number;
    // the share of a sound made up for packets that never came, less what was
    // made up while the other side was silent, 0 to 100
    concealed?: number;
    hw?: boolean;
    // how it plays, as a group call's client tells its node (rtc-client's
    // meshReceivers.ts): the codec and the decoder the browser names, the time
    // a frame takes, how unevenly frames were shown (a picture stutters well
    // before a freeze is counted), pauses of 5 s or more, the key frames and
    // resends it asked for, the network's jitter, the share of a sound
    // stretched or squeezed to keep in time, and the gaps this side made
    // itself by not showing it, told apart from pauses and freezes
    codec?: string;
    decoder?: string;
    decodeMs?: number;
    unevenMs?: number;
    pauses?: number;
    pauseMs?: number;
    plis?: number;
    nacks?: number;
    jitterMs?: number;
    stretched?: number;
    hiddenGaps?: number;
    hiddenGapMs?: number;
}

export interface QualityHealth {
    cpu?: 'nominal' | 'fair' | 'serious' | 'critical';
    cpuMs?: number;
    hangs?: number;
    hangMs?: number;
    hiddenMs?: number;
    battery?: boolean;
    devices?: number;
    machine?: { cores?: number; memGb?: number; gpu?: string };
    // the connection's sends that failed, its checks left unanswered and its
    // switches of path, in the window
    path?: { sendFailed?: number; unanswered?: number; switched?: number };
}

export interface QualityReading {
    // the window, ms
    ms: number;
    // the round trip, ms, and the bandwidth estimates each way, kbit/s
    rtt?: number;
    out?: number;
    in?: number;
    // the share of this side's packets the other side's reports say were lost
    up?: number;
    sent: QualitySent[];
    played: QualityPlayed[];
    health?: QualityHealth;
}

// Which sources count, at a stats pass: those this side sends that are on and
// wanted, those of the other side's that are on and shown here.
export interface QualityScope {
    sources: Record<string, P2PSource>;
    sending: Set<P2PSource>;
    playing: Set<P2PSource>;
    sourceOfTrack?: ( trackId: unknown ) => P2PSource | null;
    modeOf?: ( source: P2PSource ) => QualityMode | undefined;
}

type StatsLike = { forEach( fn: ( s: any ) => void ): void; get?( id: string ): any };

interface OutTotals {
    kind: 'audio' | 'video';
    bytes: number;
    packets: number;
    frames?: number;
    produced?: number;
    capturedFps?: number;
    height?: number;
    limit?: string;
    cpuS?: number;
    bwS?: number;
    hw?: boolean;
    sendDelayS?: number;
    nack?: number;
    pli?: number;
    // what the other side's receiver reports say of this stream
    remoteLost?: number;
    codec?: string;
    encoder?: string;
    encodeS?: number;
    encoded?: number;
    framesSent?: number;
    keyFrames?: number;
    target?: number;
    resent?: number;
    huge?: number;
}

interface InTotals {
    kind: 'audio' | 'video';
    bytes: number;
    packets: number;
    lost: number;
    frames?: number;
    height?: number;
    freezes?: number;
    freezeS?: number;
    dropped?: number;
    jbDelayS?: number;
    jbEmitted?: number;
    samples?: number;
    concealed?: number;
    hw?: boolean;
    codec?: string;
    decoder?: string;
    decodeS?: number;
    // the gaps between frames shown, their sum and the sum of their squares, s
    gaps?: number;
    gapsSquared?: number;
    pauses?: number;
    pauseS?: number;
    plis?: number;
    nacks?: number;
    stretched?: number;
    // the network's jitter now, s: not a total
    jitter?: number;
}

interface PathTotals {
    rtt?: number;
    out?: number;
    in?: number;
    sendFailed?: number;
    asked?: number;
    answered?: number;
    switched?: number;
}

export interface QualityTotals {
    at: number;
    out: Map<P2PSource, OutTotals>;
    in: Map<P2PSource, InTotals>;
    path: PathTotals;
}

const num = ( v: unknown ): number | undefined => typeof v === 'number' && Number.isFinite( v ) ? v : undefined;
const add = ( a: number | undefined, b: number | undefined ): number | undefined => a === undefined ? b : b === undefined ? a : a + b;
const round1 = ( v: number ): number => Math.round( v * 10 ) / 10;
const word = ( v: unknown ): string | undefined => typeof v === 'string' && v.trim() ? v.trim() : undefined;

// How long after this side shows a source again its first frame may still come,
// ending the gap this side made: the other side starts sending it again and its
// picture needs a key frame. A frame landing after a reading is the next one's.
const RESUME_MS = 3000;

// Encoders that run on the CPU, by the name the browser gives; any other a
// browser names is a device's. The name decides where there is one and
// powerEfficientEncoder where there isn't, as a group call's client reads them
// (rtc-client's meshEncoders.ts).
const SOFTWARE_ENCODER = /^(libvpx|openh264|libaom|svt|ffmpeg|libx26|dav1d|rav1e|fake)/i;

function encoderHardware( name: string | undefined, powerEfficient: unknown ): boolean | undefined {
    if( name ) return ! SOFTWARE_ENCODER.test( name );

    return typeof powerEfficient === 'boolean' ? powerEfficient : undefined;
}

// A stats entry's codec by its short name: `video/H264` as "h264".
const codecWord = ( entry: any ): string | undefined => word( entry?.mimeType )?.replace( /^(video|audio)\//i, '' ).toLowerCase();

/**
 * One stats pass's running totals, by source: each stream this side sends and
 * receives (the mids are the same at both ends, so this side's own map names
 * the other side's streams too), and the selected path. A source with two
 * streams (never, today) adds up.
 */
export function qualityTotals( report: StatsLike, scope: Pick<QualityScope, 'sources' | 'sourceOfTrack'>, at = Date.now() ): QualityTotals {
    const byId = new Map<string, any>();

    report.forEach( ( s ) => { if( s && s.id ) byId.set( s.id, s ); } );

    const totals: QualityTotals = { at, out: new Map(), in: new Map(), path: {} };
    let transport: any = null;

    report.forEach( ( s: any ) => {
        if( ! s ) return;

        if( s.type === 'outbound-rtp' ){
            const source = scope.sources[ String( s.mid ?? '' ) ];

            if( ! source || s.kind !== 'audio' && s.kind !== 'video' ) return;

            const prev = totals.out.get( source );
            const capture = s.mediaSourceId ? byId.get( s.mediaSourceId ) : undefined;
            const remote = s.remoteId ? byId.get( s.remoteId ) : undefined;
            const durations = s.qualityLimitationDurations;
            const encoder = word( s.encoderImplementation );

            totals.out.set( source, {
                kind      : s.kind,
                bytes     : ( prev?.bytes ?? 0 ) + ( num( s.bytesSent ) ?? 0 ),
                packets   : ( prev?.packets ?? 0 ) + ( num( s.packetsSent ) ?? 0 ),
                frames    : add( prev?.frames, num( s.framesSent ) ?? num( s.framesEncoded ) ),
                produced  : prev?.produced ?? num( capture?.frames ),
                capturedFps : prev?.capturedFps ?? num( capture?.framesPerSecond ),
                height    : Math.max( prev?.height ?? 0, num( s.frameHeight ) ?? 0 ) || undefined,
                limit     : typeof s.qualityLimitationReason === 'string' ? s.qualityLimitationReason : prev?.limit,
                cpuS      : add( prev?.cpuS, num( durations?.cpu ) ),
                bwS       : add( prev?.bwS, num( durations?.bandwidth ) ),
                hw        : encoderHardware( encoder, s.powerEfficientEncoder ) ?? prev?.hw,
                sendDelayS : add( prev?.sendDelayS, num( s.totalPacketSendDelay ) ),
                nack      : add( prev?.nack, num( s.nackCount ) ),
                pli       : add( add( prev?.pli, num( s.pliCount ) ), num( s.firCount ) ),
                remoteLost : add( prev?.remoteLost, remote ? Math.max( 0, num( remote.packetsLost ) ?? 0 ) : undefined ),
                codec     : codecWord( s.codecId ? byId.get( s.codecId ) : undefined ) ?? prev?.codec,
                encoder   : encoder ?? prev?.encoder,
                encodeS   : add( prev?.encodeS, num( s.totalEncodeTime ) ),
                encoded   : add( prev?.encoded, num( s.framesEncoded ) ),
                framesSent : add( prev?.framesSent, num( s.framesSent ) ),
                keyFrames : add( prev?.keyFrames, num( s.keyFramesEncoded ) ),
                target    : add( prev?.target, num( s.targetBitrate ) ),
                resent    : add( prev?.resent, num( s.retransmittedPacketsSent ) ),
                huge      : add( prev?.huge, num( s.hugeFramesSent ) )
            } );
        } else if( s.type === 'inbound-rtp' ){
            const source = scope.sources[ String( s.mid ?? '' ) ] ?? scope.sourceOfTrack?.( s.trackIdentifier ) ?? null;

            if( ! source || s.kind !== 'audio' && s.kind !== 'video' ) return;

            const prev = totals.in.get( source );
            const concealed = num( s.concealedSamples );

            totals.in.set( source, {
                kind      : s.kind,
                bytes     : ( prev?.bytes ?? 0 ) + ( num( s.bytesReceived ) ?? 0 ),
                packets   : ( prev?.packets ?? 0 ) + ( num( s.packetsReceived ) ?? 0 ),
                lost      : ( prev?.lost ?? 0 ) + Math.max( 0, num( s.packetsLost ) ?? 0 ),
                frames    : add( prev?.frames, num( s.framesDecoded ) ),
                height    : Math.max( prev?.height ?? 0, num( s.frameHeight ) ?? 0 ) || undefined,
                freezes   : add( prev?.freezes, num( s.freezeCount ) ),
                freezeS   : add( prev?.freezeS, num( s.totalFreezesDuration ) ),
                dropped   : add( prev?.dropped, num( s.framesDropped ) ),
                jbDelayS  : add( prev?.jbDelayS, num( s.jitterBufferDelay ) ),
                jbEmitted : add( prev?.jbEmitted, num( s.jitterBufferEmittedCount ) ),
                samples   : add( prev?.samples, num( s.totalSamplesReceived ) ),
                // made up while the other side was silent costs nothing anyone hears
                concealed : add( prev?.concealed, concealed === undefined ? undefined : concealed - ( num( s.silentConcealedSamples ) ?? 0 ) ),
                hw        : typeof s.powerEfficientDecoder === 'boolean' ? s.powerEfficientDecoder : prev?.hw,
                codec     : codecWord( s.codecId ? byId.get( s.codecId ) : undefined ) ?? prev?.codec,
                decoder   : word( s.decoderImplementation ) ?? prev?.decoder,
                decodeS   : add( prev?.decodeS, num( s.totalDecodeTime ) ),
                gaps      : add( prev?.gaps, num( s.totalInterFrameDelay ) ),
                gapsSquared : add( prev?.gapsSquared, num( s.totalSquaredInterFrameDelay ) ),
                pauses    : add( prev?.pauses, num( s.pauseCount ) ),
                pauseS    : add( prev?.pauseS, num( s.totalPausesDuration ) ),
                plis      : add( prev?.plis, num( s.pliCount ) ),
                nacks     : add( prev?.nacks, num( s.nackCount ) ),
                stretched : add( prev?.stretched, add( num( s.insertedSamplesForDeceleration ), num( s.removedSamplesForAcceleration ) ) ),
                jitter    : num( s.jitter ) ?? prev?.jitter
            } );
        } else if( s.type === 'transport' && s.selectedCandidatePairId && ! transport ){
            transport = s;
        }
    } );

    // The pair in use, not any pair once nominated (pair.ts).
    const selected = selectedPair( report );

    if( selected ){
        const rtt = num( selected.currentRoundTripTime );
        const out = num( selected.availableOutgoingBitrate );
        const inbound = num( selected.availableIncomingBitrate );

        totals.path = {
            rtt        : rtt === undefined ? undefined : Math.round( rtt * 1000 ),
            out        : out === undefined ? undefined : Math.round( out / 1000 ),
            in         : inbound === undefined ? undefined : Math.round( inbound / 1000 ),
            sendFailed : num( selected.packetsDiscardedOnSend ),
            asked      : num( selected.consentRequestsSent ) ?? num( selected.requestsSent ),
            answered   : num( selected.responsesReceived ),
            switched   : num( transport?.selectedCandidatePairChanges )
        };
    }

    return totals;
}

// What climbed between two totals; undefined where either has none or it went
// back (a stream that started over).
const delta = ( a: number | undefined, b: number | undefined ): number | undefined =>
    a !== undefined && b !== undefined && b >= a ? b - a : undefined;

/**
 * What changed between two totals, as a reading's tracks and connection:
 * only the sources in `sending` and `playing` at the end, and only what the
 * browser keeps. `stalls`: how long each sent source's capture gave nothing.
 * `shownAgain`: when this side last started showing each source again after not
 * showing it, whose gap is this side's own and not the call's.
 */
export function qualityBetween( prev: QualityTotals, now: QualityTotals, scope: Pick<QualityScope, 'sending' | 'playing' | 'modeOf'>, stalls: Map<P2PSource, number> = new Map(), shownAgain: Map<P2PSource, number> = new Map() ): Omit<QualityReading, 'health'> {
    const ms = Math.max( 0, Math.round( now.at - prev.at ) );
    const seconds = ms / 1000;
    const reading: Omit<QualityReading, 'health'> = { ms, sent: [], played: [] };

    if( now.path.rtt !== undefined ) reading.rtt = now.path.rtt;
    if( now.path.out !== undefined ) reading.out = now.path.out;
    if( now.path.in !== undefined ) reading.in = now.path.in;

    let upSent = 0;
    let upLost = 0;

    for( const [ source, n ] of now.out ){
        const p = prev.out.get( source );

        if( ! p || ! seconds ) continue;

        const packets = delta( p.packets, n.packets );
        const lost = delta( p.remoteLost, n.remoteLost );

        if( packets !== undefined && lost !== undefined ){
            upSent += packets;
            upLost += lost;
        }

        if( ! scope.sending.has( source ) ) continue;

        const t: QualitySent = { kind: n.kind, source };
        const bytes = delta( p.bytes, n.bytes );

        if( bytes !== undefined ) t.kbps = Math.round( bytes * 8 / seconds / 1000 );
        if( n.codec ) t.codec = n.codec;

        const resent = delta( p.resent, n.resent );

        if( resent && packets ) t.resent = round1( Math.min( 100, resent * 100 / packets ) );

        if( n.kind === 'video' ){
            const frames = delta( p.frames, n.frames );
            const produced = delta( p.produced, n.produced );
            const encoded = delta( p.encoded, n.encoded );
            const encodeS = delta( p.encodeS, n.encodeS );
            const framesSent = delta( p.framesSent, n.framesSent );
            const keyFrames = delta( p.keyFrames, n.keyFrames );
            const huge = delta( p.huge, n.huge );
            const mode = scope.modeOf?.( source );

            if( n.encoder ) t.encoder = n.encoder;
            if( encoded && encodeS !== undefined ) t.encodeMs = round1( encodeS * 1000 / encoded );
            if( encoded !== undefined ) t.encoded = encoded;
            if( framesSent !== undefined ) t.framesSent = framesSent;
            if( keyFrames !== undefined ) t.keyFrames = keyFrames;
            if( n.target ) t.target = Math.round( n.target / 1000 );
            if( huge ) t.huge = huge;
            if( mode ) t.mode = mode;

            if( frames !== undefined ) t.fps = round1( frames / seconds );

            if( produced !== undefined ) t.captured = round1( produced / seconds );
            else if( n.capturedFps !== undefined ) t.captured = round1( n.capturedFps );

            if( n.height ) t.height = n.height;
            if( n.limit ) t.limit = n.limit;

            const cpu = delta( p.cpuS, n.cpuS );
            const bw = delta( p.bwS, n.bwS );

            if( cpu !== undefined ) t.cpuMs = Math.round( cpu * 1000 );
            if( bw !== undefined ) t.bwMs = Math.round( bw * 1000 );
            if( n.hw !== undefined ) t.hw = n.hw;

            const stall = stalls.get( source );

            if( stall !== undefined ) t.stallMs = Math.round( stall );

            const pli = delta( p.pli, n.pli );

            if( pli !== undefined ) t.pli = pli;
        }

        const delay = delta( p.sendDelayS, n.sendDelayS );

        if( delay !== undefined && packets ) t.queueMs = round1( delay * 1000 / packets );

        const nack = delta( p.nack, n.nack );

        if( nack !== undefined ) t.nack = nack;
        if( packets && lost !== undefined ) t.lost = round1( Math.min( 100, lost * 100 / packets ) );

        reading.sent.push( t );
    }

    if( upSent > 0 ) reading.up = round1( Math.min( 100, upLost * 100 / upSent ) );

    for( const [ source, n ] of now.in ){
        const p = prev.in.get( source );

        if( ! p || ! seconds || ! scope.playing.has( source ) ) continue;

        const t: QualityPlayed = { kind: n.kind, source };
        const bytes = delta( p.bytes, n.bytes );
        const received = delta( p.packets, n.packets );
        const lost = delta( p.lost, n.lost );

        if( bytes !== undefined ) t.kbps = Math.round( bytes * 8 / seconds / 1000 );
        if( received !== undefined && lost !== undefined && received + lost > 0 ) t.lost = round1( lost * 100 / ( received + lost ) );
        if( n.codec ) t.codec = n.codec;

        const jbDelay = delta( p.jbDelayS, n.jbDelayS );
        const jbEmitted = delta( p.jbEmitted, n.jbEmitted );

        if( jbDelay !== undefined && jbEmitted ) t.jbMs = Math.round( jbDelay * 1000 / jbEmitted );

        if( n.kind === 'video' ){
            const frames = delta( p.frames, n.frames );

            if( frames !== undefined ) t.fps = round1( frames / seconds );
            if( n.height ) t.height = n.height;

            let freezes = delta( p.freezes, n.freezes );
            let frozen = delta( p.freezeS, n.freezeS );
            const pauses = delta( p.pauses, n.pauses );
            const paused = delta( p.pauseS, n.pauseS );
            // A gap this side made itself, not showing the source (its tile
            // hidden, the page in the background, the other side's camera off
            // until now), isn't the call's: a source shown again since just
            // before the last reading owns the pauses ending in this one, or
            // the one freeze its gap came out as when too short for a pause.
            const again = shownAgain.get( source );
            const resumed = again !== undefined && again > prev.at - RESUME_MS;
            let hidden: { gaps: number; seconds?: number } | undefined;

            if( resumed && pauses ){
                hidden = { gaps: pauses, seconds: paused };
            } else if( resumed && freezes === 1 ){
                hidden = { gaps: 1, seconds: frozen };
                freezes = 0;
                frozen = 0;
            }

            if( hidden ){
                t.hiddenGaps = hidden.gaps;

                if( hidden.seconds !== undefined ) t.hiddenGapMs = Math.round( hidden.seconds * 1000 );
            }

            if( freezes !== undefined ){
                t.freezes = freezes;

                if( frozen !== undefined ) t.freezeMs = Math.round( frozen * 1000 );
            }

            const dropped = delta( p.dropped, n.dropped );

            if( dropped !== undefined ) t.dropped = dropped;
            if( n.hw !== undefined ) t.hw = n.hw;
            if( n.decoder ) t.decoder = n.decoder;

            const decodeS = delta( p.decodeS, n.decodeS );

            if( frames && decodeS !== undefined ) t.decodeMs = round1( decodeS * 1000 / frames );

            // Chrome adds every gap to both sums, a pause's and a freeze's too,
            // as its very length, so one hidden gap comes out exactly; several,
            // or one no total tells, leave the spread unsaid this reading.
            let gaps = delta( p.gaps, n.gaps );
            let squared = delta( p.gapsSquared, n.gapsSquared );
            let shown = frames;

            if( resumed ){
                if( hidden?.gaps === 1 && hidden.seconds !== undefined && frames && gaps !== undefined && squared !== undefined ){
                    gaps -= hidden.seconds;
                    squared -= hidden.seconds * hidden.seconds;
                    shown = frames - 1;
                } else {
                    gaps = undefined;
                }
            }

            if( shown && shown > 1 && gaps !== undefined && squared !== undefined ){
                const mean = gaps / shown;

                t.unevenMs = Math.round( Math.sqrt( Math.max( 0, squared / shown - mean * mean ) ) * 1000 );
            }

            if( pauses && ! hidden ){
                t.pauses = pauses;

                if( paused !== undefined ) t.pauseMs = Math.round( paused * 1000 );
            }

            const plis = delta( p.plis, n.plis );
            const nacks = delta( p.nacks, n.nacks );

            if( plis ) t.plis = plis;
            if( nacks ) t.nacks = nacks;
        } else {
            const samples = delta( p.samples, n.samples );
            const concealed = delta( p.concealed, n.concealed );
            const stretched = delta( p.stretched, n.stretched );

            if( samples && concealed !== undefined ) t.concealed = round1( Math.min( 100, concealed * 100 / samples ) );
            if( samples && stretched ) t.stretched = round1( Math.min( 100, stretched * 100 / samples ) );
        }

        if( n.jitter !== undefined && n.jitter >= 0.001 ) t.jitterMs = Math.round( n.jitter * 1000 );

        reading.played.push( t );
    }

    return reading;
}

// What a connection's path did between two totals: sends that failed, checks
// left unanswered, switches of path.
export function pathBetween( prev: QualityTotals, now: QualityTotals ): QualityHealth['path'] | undefined {
    const out: NonNullable<QualityHealth['path']> = {};
    const failed = delta( prev.path.sendFailed, now.path.sendFailed );
    const asked = delta( prev.path.asked, now.path.asked );
    const answered = delta( prev.path.answered, now.path.answered );
    const switched = delta( prev.path.switched, now.path.switched );

    if( failed ) out.sendFailed = failed;
    if( asked !== undefined && answered !== undefined && asked > answered ) out.unanswered = asked - answered;
    if( switched ) out.switched = switched;

    return Object.keys( out ).length ? out : undefined;
}

/**
 * A peer connection's readings: tick() on every stats pass, reading() when a
 * reading is due. The window runs from the last reading, or from the first
 * pass after the connection came up.
 */
export class QualityWatch {
    private base: QualityTotals | null = null;
    private latest: QualityTotals | null = null;
    private scope: QualityScope | null = null;
    // each sent video source's capture, as the last pass read it, and how long
    // in the window it gave no frame while on
    private readonly produced = new Map<P2PSource, { frames: number; at: number }>();
    private readonly stalls = new Map<P2PSource, number>();
    // when this side last started showing each source again after not showing it
    private readonly shownAgain = new Map<P2PSource, number>();

    tick( report: StatsLike, scope: QualityScope, at = Date.now() ): void {
        const totals = qualityTotals( report, scope, at );

        for( const source of scope.playing ){
            if( this.scope && ! this.scope.playing.has( source ) ) this.shownAgain.set( source, at );
        }

        this.latest = totals;
        this.scope = scope;

        if( ! this.base ) this.base = totals;

        for( const [ source, out ] of totals.out ){
            if( out.kind !== 'video' || out.produced === undefined ) continue;

            const last = this.produced.get( source );

            this.produced.set( source, { frames: out.produced, at } );

            if( ! last || ! scope.sending.has( source ) ) continue;

            if( out.produced === last.frames ){
                this.stalls.set( source, ( this.stalls.get( source ) ?? 0 ) + ( at - last.at ) );
            } else if( ! this.stalls.has( source ) ){
                this.stalls.set( source, 0 );
            }
        }
    }

    // What changed since the last reading, the window started over; nothing
    // before a pass has come after the first.
    reading( health?: QualityHealth ): QualityReading | undefined {
        const base = this.base;
        const latest = this.latest;

        if( ! base || ! latest || ! this.scope || latest.at <= base.at ) return undefined;

        const reading: QualityReading = qualityBetween( base, latest, this.scope, this.stalls, this.shownAgain );
        const path = pathBetween( base, latest );
        const h: QualityHealth = { ...health };

        if( path ) h.path = path;
        if( Object.keys( h ).length ) reading.health = h;

        this.base = latest;
        this.stalls.clear();

        return reading;
    }
}
