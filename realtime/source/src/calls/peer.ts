import {RemoteMediaTrack} from "./remote-track.js";
import {answerOrder, applyCodecPreferences, applyRedPreferences, chooseSendFamily, familyOf, fastDirection, negotiatedCodec, offerOrder, sendCapabilities} from "./codecs.js";
import {MIC_BACK_AT, MIC_CEILING, MIC_SQUEEZED_BELOW, MicCeiling, type VoiceSample} from "./mic-ceiling.js";
import {PictureSize, framesAsked, pictureSuffers, shrinkFor, type PictureFlow} from "./picture-size.js";
import {CallHold, receiveHoldOff, soundHold} from "./receive-hold.js";
import {CodecCaps, CodecDirection, IceServer, P2PConnection, P2PCounters, P2PQuality, P2PSource, P2PStats, PeerPulse, PulseBody, RelayLimits, SignalBody, VIEW_STEPS, ViewHint} from "./types.js";
import {QualityWatch, type QualityHealth, type QualityMode, type QualityReading, type QualityScope} from "./quality.js";
import {selectedPair} from "./pair.js";
import {UploadJam, jamReading} from "./upload-jam.js";
import {UPLOAD_MOST_KBPS, UPLOAD_WIDE_BPS} from "./room-publish.js";
import {canMarkUpload, heldAgain, withUploadMost} from "./upload-most.js";
import {fromFirefox, inItsRole} from "./restart-offer.js";

// How a direct path that has died is left, and how fast.
//
// The measure of 19 to 21 Sep 2026 was that every failure took the same
// long road: three silences of eight seconds each, a plain ICE restart after
// the first two that changed nothing, and only then the room — 44 to 46
// seconds of dead call, every time, and a hand-off that still had to fetch
// its token. Half of those silences were not a dead path at all but a peer
// whose microphone had stopped, which no restart could mend.
//
// Now a silence is judged at STALL_TIMEOUT by what the other side's own RTCP
// sender reports say it sent meanwhile (`remote-outbound-rtp`, arriving over
// the same transport), backed by the relay's pulse: the peer sent and
// nothing arrived is a dead path, the peer sent nothing is a dead capture.
// A dead capture gets a `reacquire` to the sender and no restart.
//
// The room is for a call that cannot connect directly or through TURN at
// all, and a call handed to it never comes back, so the path is given up on
// only once TURN has had a fair trial: MAX_RESTARTS restarts, each with fresh
// credentials and RESTART_DEADLINE to bring the media back. A dead path is
// restarted over the relay alone, since ICE still thinks the path it has is
// fine; a lost connection first on every candidate, which is what finds a new
// direct path after a move from Wi-Fi to cellular, and then over the relay
// alone. The browser itself says `disconnected` about five seconds after its
// pings go unanswered, so the grace on top is one second. Until 22 Sep 2026
// each road had one attempt of four or five seconds, and a network change of
// ten seconds on one side put a call in the room for good.
//
// None of it runs while a restart could not be negotiated: this side's
// socket down or answering nothing, or the relay having said the other
// side's is gone. A deadline that runs out then proves nothing about the
// path, so escalation waits, for up to SIGNALING_HOLD_MAX, and starts over
// with a fresh budget once both sides can be reached — at most
// HOLD_REFRESHES times until the connection has been healthy again, so a
// socket that keeps stalling and coming back cannot hold a dead call out of
// the room for ever. A connection that has carried media for HEALTHY_RESET
// since its last trouble has its restarts back, so every incident in a long
// call gets the whole trial.
//
// After a first connection both sides see the same trouble at about the same
// moment, and the impolite one restarts first. The polite one waits
// POLITE_RESTART_DELAY, and twice its own latest round trip to the relay on
// top (POLITE_RESTART_MAX in all), for that restart to arrive: the other
// side asks the relay for fresh credentials first, up to two seconds, and
// its offer then crosses two sockets. It waited a second and a half, so on a
// slow socket the two restarted into each other and the polite side spent an
// attempt of its two on an offer it then rolled back (a call of
// 31 Oct 2026, the caller's socket about a second each way).
const MAX_RESTARTS = 2;
// Refused answers rolled back and restarted over before an answer applies
// again (`recoverRefusedAnswer`).
const ANSWER_RECOVERIES = 2;
// A restart whose negotiation has not begun this long after `restartIce()`,
// with nothing in the way, is offered by the peer itself: until it is, every
// offer from the other side counts as a collision (`restartPending`).
const RESTART_PENDING_MAX = 2000;
const RESTART_DEADLINE = 8000;
const DISCONNECT_GRACE = 1000;
const POLITE_RESTART_DELAY = 3000;
const POLITE_RESTART_MAX = 6000;
const POLITE_UNREACHABLE_DELAY = 1500;
const HEALTHY_RESET = 30000;
const SIGNALING_HOLD_MAX = 60000;
const HOLD_REFRESHES = 2;
const RENEW_POLITE_DELAY = 10000;
const STATS_INTERVAL = 2000;
// How many stats passes in a row have to find the upload wide
// (UPLOAD_WIDE_BPS) before a shared screen has it tried further.
const UPLOAD_WIDE_PASSES = 3;
// A camera's ceiling at full size. On a direct path nothing between the two
// browsers is ours, so the ceiling sits well above what a camera needs and
// the bandwidth estimate the two sides keep between them decides. Through a
// relay every bit is our TURN server's traffic, so there it stays at 4 Mbps;
// so it does until the first candidate pair is known. Leaving the ceiling out
// would be no "unlimited": libwebrtc then holds a camera to 2.5 Mbps above
// 960×540 and 2 Mbps at or below, which is what a refused write left two H.265
// senders on for whole calls (7 Nov 2026, 0 loss, estimates of 3.6 and 5.5
// Mbps).
const CAMERA_DIRECT_MAX_BITRATE = 10_000_000;
const CAMERA_RELAY_MAX_BITRATE = 4_000_000;
const SCREEN_AUDIO_MAX_BITRATE = 128_000;
const PRIVATE_HOLD = 2000;
const STALL_TIMEOUT = 4000;
// How long the other side's RTCP is trusted to be current: a sender report
// older than this says nothing about now.
const REMOTE_REPORT_AGE = 5000;
// A pulse the relay hands back was read at the other side's stats tick, up
// to this long before this side first saw it (a pulse interval here, and the
// two trips): a sample counts as taken after a silence began only when it
// was first seen that much later. Seen by this side's clock, not stamped by
// the relay's — a browser whose clock ran a few seconds behind the relay's
// counted the peer's pulses from before the silence as sent during it, and
// sent a stopped microphone to the room as a dead path.
const PULSE_LAG = 2500;
// What the peer must have sent during a silence for the silence to be the
// path's fault rather than its capture's. libwebrtc keeps probing the
// bandwidth with a trickle of padding on a video section that carries no
// picture — about a packet a second on an audio call, measured 21 Sep 2026
// — and one such packet used to be "the peer kept sending", which made a
// stopped microphone read as a dead path. A live microphone is fifty
// packets a second.
const SILENCE_SENT_MIN = 25;
// How many samples of the peer's counts are kept for judging a silence.
const SAMPLE_HISTORY = 8;
// How often the other side is told its capture has stopped.
const SILENT_NOTICE_MIN = 30000;
// A test switch that makes this side read its own inbound as flat while
// everything else stays real, so the dead-path road can be walked on a
// working network: bm_p2p_fault = inbound.
function faultInbound(): boolean {
    try {
        return window.localStorage.getItem( 'bm_p2p_fault' ) === 'inbound';
    } catch (e) {
        return false;
    }
}

// A video source the other side says is on, that this side has asked to be
// sent, and that has decoded nothing for this long is asked for again: the
// sender starts that source's encoder over, which puts a keyframe on the
// wire. Only when that changes nothing does the silence count as a stall and
// take the aggregate watchdog's way out (an ICE restart, then the room).
// Audio keeps the aggregate counters moving, so a dead picture beside a
// working microphone was invisible for the whole call — two calls sat frozen
// from start to finish on 16 Sep 2026 with neither side doing anything.
const VIDEO_STALL_TIMEOUT = 6000;
// How often a sender lets one of its sources be started over, and how long
// the encoding is held off when it is.
const REFRESH_MIN_INTERVAL = 2000;
const REFRESH_HOLD = 500;
// A negotiation that never completes has nothing to notice it: ICE fails
// only once it has checked something, and the stall watchdog only counts on
// a live connection. A path that is going to come up does so inside a few
// seconds; one that has not by CONNECT_RELAY_AT is tried over the relay
// alone, with the restarts a lost connection gets, and one that has not by
// CONNECT_DEADLINE — both of them run out — is given up for the room. It was
// fourteen seconds, which left a relay allocation over TCP on 443 through a
// slow network six to come up in.
//
// Both clocks start once this side holds both descriptions, the offer and
// the answer, not when the peer is made: before that ICE has nothing to
// check, and a wait says nothing about the path. They used to start at the
// peer's birth. On a call whose caller got the relay's messages five seconds
// late (ppl.travel, 30 Oct 2026), the callee's eight seconds ran out a second
// and a half after its answer went, before the caller had even read it, and
// it restarted the checks the caller was about to begin; the two sides then
// restarted over each other until the call went to the room, empty, as its
// people hung up. A negotiation that never completes is given
// NEGOTIATE_DEADLINE from the peer's birth before the room, and once the
// other side has spoken, NEGOTIATE_IDLE from the last word it said, up to
// NEGOTIATE_MAX from the birth: a side that is still at work on the call is
// a slow one, not a gone one. A callee gave up at twenty-four seconds on a
// caller whose page and socket had stalled for sixteen just after it spoke,
// and whose offer arrived nine seconds after the call had gone to the room
// (a call of 31 Oct 2026).
//
// Before a first connection only the impolite side restarts, over the relay
// alone. The polite one keeps every candidate and answers, each of the other
// side's restarts watched as its attempt as it arrives: two sides whose
// clocks start a slow trip apart can't take turns by waiting.
const CONNECT_RELAY_AT = 8000;
const CONNECT_DEADLINE = CONNECT_RELAY_AT + MAX_RESTARTS * RESTART_DEADLINE + 2000;
const NEGOTIATE_DEADLINE = CONNECT_DEADLINE;
const NEGOTIATE_IDLE = NEGOTIATE_DEADLINE;
const NEGOTIATE_MAX = 2 * NEGOTIATE_DEADLINE;
// An attempt's deadline also counts from its own answer, so a restart over a
// slow path gets its whole RESTART_DEADLINE of checks; an answer that has
// not come by RESTART_DEADLINE + ANSWER_WAIT is the attempt failed.
const ANSWER_WAIT = 8000;

// When a negotiated codec is declared dead, and how fast.
//
// The receiving half is judged on assembled frames, not packets: a frame is
// only counted once it is whole, and a working decoder turns the first one it
// is given into a picture. Three of them with nothing decoded is already
// conclusive, and waiting on packet counts only bought seconds of black.
//
// Some browsers say it outright. Chrome names the decoder it ended up with,
// and when its real one refuses the stream it swaps in a decoder that discards
// every frame — `NullVideoDecoder (fallback from: ...)`. That needs no grace
// at all.
//
// The sending half keeps a longer one: an encoder is entitled to a moment
// before its first frame, and the camera it is fed from starts in its own
// time.
const CODEC_DECODE_GRACE = 1200;
const CODEC_DECODE_FRAMES = 3;
const CODEC_ENCODE_GRACE = 3000;
const CODEC_ENCODE_FRAMES = 20;
// Where the frame count is missing and a live track is standing in for it,
// the clock starts the instant the camera is attached rather than 20 frames
// in, so it has to run much longer before it is allowed to condemn anything:
// an encoder that is merely slow to start must never be written off, and no
// real one takes ten seconds.
const CODEC_ENCODE_SLOW_GRACE = 10_000;
const DEAD_DECODER = /null|fallback/i;
// An encoder that encodes nothing because it has nothing to spend is starved,
// not broken: libwebrtc holds every frame back from an encoder whose target
// has fallen to zero — the path down, or its send queue grown too long — and
// an encoder given a few kbps skips what it cannot afford. A target under
// 30 kbps counts as nothing to spend. Writing a starved encoder's codec off
// renegotiated a working call onto a worse one over what was the path's
// problem (production call 50038, 22 Sep 2026: `45c 0f 0p bandwidth 0k` on a
// relay with 2.7% loss and 400 ms round trips, and H264 dropped). A skipped
// write-off is written to the trace at most this often a codec.
const ENCODER_STARVED_TARGET = 30_000;
const STARVED_NOTE_EVERY = 30_000;

// What an encoder has to spend, by its own report. libwebrtc leaves the
// target out of the report while it is zero, and an encoder cut off by a
// path that went down names no limitation, so a missing target beside a
// reported limitation is the zero it stands for. A missing target from a
// browser that reports no limitation either is unknown — Firefox reports
// neither, and is judged on its frames alone, as before.
function encoderTarget( limit: string, target: number | null ): number | null {
    if( target !== null ) return target;

    return limit === '?' ? null : 0;
}

// Whether an encoder is being starved rather than failing: it has been given
// next to nothing to spend. Its target decides, not the limitation it names.
// `bandwidth` only says libwebrtc once scaled the picture down, and only the
// quality scaler lifts that, which needs encoded frames: an encoder that dies
// after being scaled down once reads `bandwidth` for the rest of the call with
// a healthy target, and was never written off.
function encoderStarved( limit: string, target: number | null ): boolean {
    const spend = encoderTarget( limit, target );

    return spend !== null && spend < ENCODER_STARVED_TARGET;
}

function encoderLimit( limit: string, target: number | null ): string {
    return 'limited by ' + limit + ', target ' + kbps( encoderTarget( limit, target ) );
}

// A stats entry's target bitrate, or null where the browser left it out.
function reportedTarget( entry: any ): number | null {
    const target = Number( entry.targetBitrate );

    return entry.targetBitrate !== undefined && entry.targetBitrate !== null && Number.isFinite( target ) ? target : null;
}

// What the camera is encoded at when the other side shows it smaller than
// full size: the rung is picked by the height they asked for (a VIEW_STEPS
// value). Full size keeps the capture's own frame rate and the camera
// bitrate ceiling.
const CAMERA_RUNGS: Array<{ height: number; maxBitrate: number; maxFramerate: number }> = [
    { height: 180, maxBitrate: 200_000, maxFramerate: 15 },
    { height: 360, maxBitrate: 500_000, maxFramerate: 20 },
    { height: 540, maxBitrate: 1_000_000, maxFramerate: 25 },
    { height: 720, maxBitrate: 2_000_000, maxFramerate: 30 }
];

const FULL_HEIGHT = VIEW_STEPS[ VIEW_STEPS.length - 1 ];
const DEFAULT_TRACK_HEIGHT = 1080;

// A screen share is captured at the screen's own size (up to 4K, 60 frames)
// and sent at exactly the size the other side shows it, so a retina stage
// gets retina text and a phone's stage is not paid for at 4K; until the
// other side has said, 1080 lines. In a chip (360 or below) it keeps up to
// 1080 lines and drops to 5 frames instead, so it is sharp the moment it is
// put back on the stage. The ceilings grow with the picture and are only
// ceilings: the bandwidth estimate sits under them on a weak link, a still
// screen costs a few hundred kbps whatever they are, and the browsers' own
// default for 1080p is 2.5 Mbps, so leaving them out would lower them, not
// lift them.
const SCREEN_DEFAULT_HEIGHT = 1080;
const SCREEN_SMALL_HEIGHT = 360;
const SCREEN_SMALL_FRAMERATE = 5;
const SCREEN_FRAMERATE = 30;
// Last resort for a moving screen which can't send its large frames.
const SCREEN_SQUEEZED_HEIGHT = 270;
// A 450 kbps upload losing 2% still read 330–365 kbps while the
// large screen stalled. Require encoder or queue pressure as well.
const SCREEN_SQUEEZED_BELOW = MIC_SQUEEZED_BELOW;
const SCREEN_QUEUED_S = 0.2;
// An upload that settles between the two marks never reaches the one that
// lets the screen back at once, and one bad reading left its text unreadable
// for the rest of the share. After this long without trouble the full size is
// tried; a try that fails soon doubles the wait for the next.
const SCREEN_RETRY_MS = 60_000;
const SCREEN_RETRY_MAX_MS = 300_000;
const SCREEN_RELAPSE_MS = 30_000;
const SCREEN_START_WINDOW = 10_000;
const SCREEN_PREVIEW_BELOW = 600_000;
const SCREEN_CEILINGS: Array<{ height: number; maxBitrate: number }> = [
    { height: 540, maxBitrate: 4_000_000 },
    { height: 720, maxBitrate: 6_000_000 },
    { height: 1080, maxBitrate: 10_000_000 },
    { height: 1440, maxBitrate: 14_000_000 },
    { height: Infinity, maxBitrate: 20_000_000 }
];

function screenCeiling( height: number ): number {
    const tier = SCREEN_CEILINGS.find( ( item ) => item.height >= height ) ?? SCREEN_CEILINGS[ SCREEN_CEILINGS.length - 1 ];

    return tier.maxBitrate;
}

interface EncodingShape {
    active: boolean;
    maxBitrate: number;
    scale: number;
    maxFramerate: number | null;
}

function trackHeight( track: MediaStreamTrack | null ): number {
    try {
        const height = track ? track.getSettings().height : undefined;

        if( typeof height === 'number' && height > 0 ) return height;
    } catch (e) {}

    return DEFAULT_TRACK_HEIGHT;
}

// `ceiling`: the full size's, CAMERA_DIRECT_MAX_BITRATE on a direct path and
// CAMERA_RELAY_MAX_BITRATE through a relay. The rungs sit under both.
function cameraShape( wanted: number | undefined, track: MediaStreamTrack | null, ceiling: number ): EncodingShape {
    if( wanted === 0 ){
        return { active: false, maxBitrate: ceiling, scale: 1, maxFramerate: null };
    }

    const rung = typeof wanted === 'number' && wanted < FULL_HEIGHT ? CAMERA_RUNGS.find( ( item ) => item.height >= wanted ) : undefined;

    if( ! rung ){
        return { active: true, maxBitrate: ceiling, scale: 1, maxFramerate: null };
    }

    return {
        active: true,
        maxBitrate: rung.maxBitrate,
        scale: Math.max( 1, trackHeight( track ) / rung.height ),
        maxFramerate: rung.maxFramerate
    };
}

// A negotiated codec as `refusedCodecs` keeps it: one family can be listed
// several times with different parameters.
function codecKey( codec: { mimeType: string; sdpFmtpLine?: string } ): string {
    return codec.mimeType.toLowerCase() + ' ' + ( codec.sdpFmtpLine ?? '' );
}

// `fast`: both ends run the chosen codec smoothly at 60 frames, so the
// capture's own rate goes through; otherwise 30.
function screenShape( wanted: number | undefined, track: MediaStreamTrack | null, fast: boolean ): EncodingShape {
    const full = trackHeight( track );

    if( wanted === 0 ){
        return { active: false, maxBitrate: screenCeiling( full ), scale: 1, maxFramerate: null };
    }

    if( typeof wanted === 'number' && wanted <= SCREEN_SMALL_HEIGHT ){
        const height = Math.min( full, SCREEN_DEFAULT_HEIGHT );

        return { active: true, maxBitrate: screenCeiling( height ), scale: Math.max( 1, full / height ), maxFramerate: SCREEN_SMALL_FRAMERATE };
    }

    const height = Math.min( full, typeof wanted === 'number' ? wanted : SCREEN_DEFAULT_HEIGHT );

    return { active: true, maxBitrate: screenCeiling( height ), scale: Math.max( 1, full / height ), maxFramerate: fast ? null : SCREEN_FRAMERATE };
}

function audioCeiling( source: P2PSource ): number {
    return source === 'screen_share_audio' ? SCREEN_AUDIO_MAX_BITRATE : MIC_CEILING;
}

// Screen audio is music or a video's sound as often as speech, and Opus
// only sends it in stereo when the side receiving it says so in its SDP
// (`stereo` is the receiver's parameter to set): every audio section of a
// description that arrives is marked stereo at the screen audio ceiling
// before it is applied, so this side's encoder sends screen audio in stereo.
//
// Every audio section, not the screen audio one alone. Both carry Opus
// under one payload type, and a payload type shared across a bundle has to
// mean one thing (RFC 8843): marking one section and not the other had
// libwebrtc reporting a "codec collision" at every connect — one it still
// let through, where a stricter build refuses the description. The
// microphone captures mono, so its section reading stereo changes nothing
// it sends, and the bitrate it may use is set on its sender, not here.
function withStereoOpus( sdp: string ): string {
    const params = 'stereo=1;sprop-stereo=1;maxaveragebitrate=' + SCREEN_AUDIO_MAX_BITRATE;

    return sdp.split( /(?=^m=)/m ).map( ( section ) => {
        if( ! /^m=audio/.test( section ) ) return section;

        const opus = /^a=rtpmap:(\d+) opus\/48000\/2[^\r\n]*/mi.exec( section );

        if( ! opus ) return section;

        const fmtp = new RegExp( '^a=fmtp:' + opus[1] + ' ([^\\r\\n]*)', 'm' );

        if( fmtp.test( section ) ){
            return section.replace( fmtp, ( _line, existing: string ) => {
                const kept = existing.split( ';' ).map( ( item ) => item.trim() ).filter( ( item ) => item && ! /^(stereo|sprop-stereo|maxaveragebitrate)=/.test( item ) );

                return 'a=fmtp:' + opus[1] + ' ' + [ ...kept, params ].join( ';' );
            } );
        }

        return section.replace( opus[0], opus[0] + '\r\na=fmtp:' + opus[1] + ' ' + params );
    } ).join( '' );
}

// A description without the attribute lines for payload types its media
// sections do not declare.
//
// Firefox answers a negotiation on the offerer's payload types and then, in
// every offer of its own — an ICE restart, a codec change — renumbers them to
// its own defaults while keeping the `a=rtcp-fb` lines it had for the old
// ones. Chromium's parser (libwebrtc's, so the apps' too) makes a codec out
// of every payload type it sees a feedback or format line for, and refuses
// the whole description over the nameless ones: "Failed to parse codecs
// correctly". Measured 21 Sep 2026 on production: no restart a Firefox side
// made ever landed against Chrome, and the dead-path road's one relay attempt
// went with it (call 37335). A line for a payload type that is not on the
// section's m-line says nothing about any codec, so it goes — on the way out
// from every side, and on the way in from a peer older than this.
function withoutOrphanPayloads( sdp: string ): { sdp: string; dropped: string[] } {
    const dropped: string[] = [];

    const cleaned = sdp.split( /(?=^m=)/m ).map( ( section ) => {
        const media = /^m=\S+ \S+ \S+((?: \d+)+)\s*$/m.exec( section );

        if( ! media ) return section;

        const declared = new Set( media[1].trim().split( /\s+/ ) );

        return section.split( '\n' ).filter( ( line ) => {
            const attribute = /^a=(rtcp-fb|fmtp|rtpmap):(\d+)(?=\s)/.exec( line );

            if( ! attribute || declared.has( attribute[2] ) ) return true;

            dropped.push( attribute[1] + ':' + attribute[2] );

            return false;
        } ).join( '\n' );
    } ).join( '' );

    return { sdp: cleaned, dropped };
}

// The dropped lines for a trace line: each kind and payload type once, so
// thirty feedback lines for three payload types read as three entries.
function describeDropped( dropped: string[] ): string {
    const unique = Array.from( new Set( dropped ) );

    return dropped.length + ' line(s) for payload types it does not declare (' + unique.slice( 0, 8 ).join( ' ' ) + ( unique.length > 8 ? ' …' : '' ) + ')';
}

const PRIVATE_V4 = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
const PRIVATE_V6 = /^(::1$|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/i;

interface ParsedCandidate {
    type: string;
    address: string;
    isPrivate: boolean;
}

function parseCandidate( candidate: RTCIceCandidateInit ): ParsedCandidate | null {
    const line = candidate.candidate ?? '';
    const parts = line.replace( /^candidate:/, '' ).split( ' ' );

    if( parts.length < 8 ) return null;

    const address = parts[4];
    const typeIndex = parts.indexOf( 'typ' );
    const type = typeIndex > -1 ? parts[ typeIndex + 1 ] : '';
    const isPrivate = /\.local$/i.test( address ) || PRIVATE_V4.test( address ) || PRIVATE_V6.test( address );

    return { type, address, isPrivate };
}

// A description's ICE username fragment (the first section's: the call is
// bundled), which an ICE restart changes.
function iceUfrag( sdp: string ): string | null {
    const match = /^a=ice-ufrag:(\S+)/m.exec( sdp );

    return match ? match[1] : null;
}

// WebKit refuses a TURN URL that carries a transport query ("Invalid TURN
// URL query string"). The forms the server hands out say nothing the scheme
// does not: turn: is UDP unless told otherwise and turns: is always TCP
// under TLS, so their query can go. A plain-TCP turn: leg cannot be said
// without it and is dropped; the turns: leg covers TCP.
function withoutTransportQuery( servers: RTCIceServer[] ): RTCIceServer[] {
    const out: RTCIceServer[] = [];

    for( const server of servers ){
        const urls: string[] = [];

        for( const url of Array.isArray( server.urls ) ? server.urls : [ server.urls ] ){
            const match = /^(turns?):([^?]*)\?transport=(udp|tcp)$/i.exec( url );

            if( ! match ){
                urls.push( url );
            } else if( match[1].toLowerCase() === 'turns' || match[3].toLowerCase() === 'udp' ){
                urls.push( match[1] + ':' + match[2] );
            }
        }

        if( urls.length > 0 ){
            out.push( { ...server, urls } );
        }
    }

    return out;
}

function openPeerConnection( config: RTCConfiguration ): RTCPeerConnection {
    try {
        return new RTCPeerConnection( config );
    } catch (e) {
        const servers = withoutTransportQuery( config.iceServers ?? [] );

        if( JSON.stringify( servers ) === JSON.stringify( config.iceServers ?? [] ) ){
            throw e;
        }

        console.warn( 'p2p ice servers were not accepted, retrying without the transport query', e );

        return new RTCPeerConnection( { ...config, iceServers: servers } );
    }
}

export interface PeerOptions {
    polite: boolean;
    iceServers: IceServer[];
    iceTransportPolicy: RTCIceTransportPolicy;
    send: ( body: SignalBody ) => void;
    onTrack: ( source: P2PSource, track: RemoteMediaTrack | null ) => void;
    onConnection: ( state: P2PConnection ) => void;
    onStats: ( stats: P2PStats ) => void;
    // Whether the line this side sends on is jammed (upload-jam.ts), as it
    // begins and as it clears.
    onUploadJam?: ( jammed: boolean ) => void;
    onFailed: ( reason: string ) => void;
    refreshIceServers: () => Promise<IceServer[]>;
    // The latest round trips to the relay and back, the longest, in ms.
    signalRoundTrip?: () => number;
    onPlaybackBlocked: ( element: HTMLMediaElement ) => void;
    onViewChange: () => void;
    onCodecBroken: ( family: string, direction: CodecDirection ) => void;
    // The other side's capture of this kind has stopped while the path is
    // fine: nothing arrives, and its own RTCP says it sent nothing.
    onPeerSilent: ( source: 'microphone' | 'camera' ) => void;
    // One line for the call's trace: never SDP, addresses or names.
    onTrace?: ( line: string ) => void;
    caps: CodecCaps;
}

// What one of the other side's video streams has delivered, by the counters
// the browser keeps on it.
interface InboundVideo {
    decoded: number;
    received: number;
    packets: number;
    pli: number;
    nack: number;
    // The codec family the stream runs on, for the write-off when frames
    // keep arriving and none comes out.
    family: string | null;
}

// What a sender's video source had put out when it was asked to start over,
// so the frames the capture produces after the restart can be held against
// the frames the encoder turns them into.
interface RefreshWatch {
    at: number;
    encoded: number;
    produced: number | null;
    family: string | null;
}

interface OutboundVideo {
    produced: number | null;
    encoded: number;
    packets: number;
    limit: string;
    // Null where the report left it out, which is not always zero.
    target: number | null;
    family: string | null;
    // The shorter side of what is encoded, 0 not known, and how long its
    // packets have waited before they went out, all of them together, seconds.
    lines: number;
    waited: number | null;
}

// Frames decoded of frames assembled, packets, and the keyframe and
// retransmission requests this side has made of it.
function describeInbound( stream: InboundVideo | undefined ): string {
    if( ! stream ) return 'no stream';

    return stream.decoded + '/' + stream.received + 'f ' + stream.packets + 'p pli' + stream.pli + ' nack' + stream.nack;
}

// How long a sender keeps writing what a restarted source puts out.
const REFRESH_WATCH = 12000;

// Frames the capture produced, frames encoded, packets sent, what the encoder
// says is holding it back (none / bandwidth / cpu / other) and the bitrate it
// is aiming at. A capture that has stopped and an encoder that turns out
// nothing read the same in every count but the first.
function describeOutbound( stream: OutboundVideo | undefined ): string {
    if( ! stream ) return 'no stream';

    return ( stream.produced === null ? '?' : stream.produced ) + 'c ' + stream.encoded + 'f ' + stream.packets + 'p ' + stream.limit + ' ' + kbps( encoderTarget( stream.limit, stream.target ) );
}

function kbps( bps: number | null ): string {
    return bps === null ? '?' : Math.round( bps / 1000 ) + 'k';
}

const SOURCE_KIND: Record<P2PSource, 'audio' | 'video'> = {
    camera: 'video',
    microphone: 'audio',
    screen_share: 'video',
    screen_share_audio: 'audio'
};

const SOURCE_ORDER: P2PSource[] = [ 'camera', 'microphone', 'screen_share', 'screen_share_audio' ];

export class P2PPeer {
    readonly pc: RTCPeerConnection;
    private readonly transceivers = new Map<P2PSource, RTCRtpTransceiver>();
    private readonly sourceOfTransceiver = new Map<RTCRtpTransceiver, P2PSource>();
    private readonly remoteByMid = new Map<string, RemoteMediaTrack>();
    private readonly remoteBySource = new Map<P2PSource, RemoteMediaTrack>();
    private remoteMids: Record<string, P2PSource> = {};
    private pendingCandidates: RTCIceCandidateInit[] = [];
    private heldPrivateCandidates: RTCIceCandidateInit[] = [];
    private privateHoldTimer: number | null = null;
    private readonly localPublicIps = new Set<string>();
    private readonly remotePublicIps = new Set<string>();
    private privateDecision: 'keep' | 'drop' | null = null;
    private signalChain: Promise<void> = Promise.resolve();
    private makingOffer = false;
    private ignoreOffer = false;
    // From this side's `restartIce()` until the offer it calls for is being
    // made (`requestIceRestart`): an offer from the other side meanwhile is a
    // collision, because the answer to it would carry the new credentials.
    private restartPending = false;
    private restartPendingAt = 0;
    // A restart's offer to Firefox, sent and not yet applied here: that is
    // done as its answer arrives (restart-offer.ts). The browser calls itself
    // stable meanwhile, so `offerOut` is what says an offer is out.
    private waitingOffer: RTCSessionDescriptionInit | null = null;
    private offersPlain = false;
    // Read off each description as it arrives: Chrome's `remoteDescription`
    // is written anew and no longer says who made it.
    private towardsFirefox = false;
    // Refused answers rolled back and restarted over since the last answer
    // that applied (`recoverRefusedAnswer`).
    private answerRecoveries = 0;
    private restartCount = 0;
    private restartsTotal = 0;
    private restartTimer: number | null = null;
    // What a polite wait for the other side's restart does when it ends, so a
    // restart that arrives in it can end it early (endRestartWait).
    private restartTimerRun: ( () => void ) | null = null;
    private restartDeadline: number | null = null;
    private statsTimer: number | null = null;
    private previousInbound = new Map<string, { lost: number; received: number }>();
    private closed = false;
    private everConnected = false;
    private inboundPackets = 0;
    private inboundChangedAt = 0;
    private connectedAt = 0;
    private expectInbound = false;
    private connectDeadline: number | null = null;
    private connectRelayTimer: number | null = null;
    // The other side's own counts of what it sent, as a short history: its
    // RTCP sender reports as they arrive here, and its pulses as the relay
    // hands them back. A silence is judged on the samples taken after it
    // began — a count that arrives with a couple of seconds' lag still holds
    // what was sent before the silence, and read against a baseline it says
    // "the peer kept sending" about a microphone that had just stopped.
    private peerPulse: PeerPulse | null = null;
    // `at` is when this side first saw the pulse, by its own clock; `relayAt`
    // is the relay's stamp, which only tells a new pulse from the same one
    // handed back again.
    private peerPulses: Array<PeerPulse & { relayAt: number }> = [];
    private remoteSamples: Array<{ audio: number; video: number; reportAt: number }> = [];
    private silenceNoted = 0;
    // When the connection last had trouble — a restart, a dead path — so its
    // restarts can be given back once it has carried media for HEALTHY_RESET
    // since.
    private troubleAt = 0;
    // Since when escalation has waited for a restart to be negotiable again,
    // and why.
    private heldSince = 0;
    private heldWhy = '';
    private holdTimer: number | null = null;
    // A hold that ran out its SIGNALING_HOLD_MAX is spent until both sides
    // can be reached again: while it is, a side that is still out of reach
    // escalates as though nothing held it.
    private holdSpent = false;
    // How many times a release has given the restarts back since the
    // connection was last healthy (HOLD_REFRESHES), and when the last was.
    private holdRefreshes = 0;
    private lastReleaseAt = 0;
    // When the other side last said anything, of any kind.
    private peerHeardAt = 0;
    private readonly connectStartedAt = Date.now();
    // When this side first held both descriptions (the connect clocks start
    // then), and when it last did, which an attempt's deadline counts from.
    private negotiatedAt = 0;
    private stableAt = 0;
    private restarting = false;
    private lastOfferAt = 0;
    // When the other side last offered new ICE credentials: a restart of its.
    private lastRestartOfferAt = 0;
    // The polite side is on the relay alone for an attempt and owes the
    // call's own policy back once it is over (liftRelayOnly).
    private relayOnlyOwed = false;
    private lastSilentNotice = new Map<'microphone' | 'camera', number>();
    private failed = false;
    private readonly refreshWatch = new Map<P2PSource, RefreshWatch>();
    private lastOutbound = new Map<P2PSource, OutboundVideo>();
    private lastOutboundAt = 0;
    // The most frames a second the camera may send: null no limit, 0 paused.
    private cameraRate: number | null = null;
    private smallShare = false;
    private sharePreviewAt: number | null = null;
    private shareClearAt: number | null = null;
    // Since when a small screen has gone out without trouble, how long that
    // has to last for a try at its full size, and when it last got it back.
    private shareFitsAt: number | null = null;
    private shareRetryWait = SCREEN_RETRY_MS;
    private shareLiftedAt: number | null = null;
    // How much smaller than its capture it is sent, whoever asked for that.
    private cameraScale = 1;
    private readonly micCeiling = new MicCeiling();
    private readonly pictureSize = new PictureSize();
    // How much smaller the camera is sent for it, and the size it was then.
    private pictureShrink = 1;
    private pictureShrunkFrom = 0;
    // Audio senders whose shape the browser refused (applyAudioShape).
    private readonly audioShapeRefused = new Set<P2PSource>();
    // Even the final lift can be refused, with no later size change to try it again.
    private readonly videoShapeRefused = new Map<P2PSource, { at: number, wait: number }>();
    // Which of the other side's video sources a picture is expected from:
    // announced on, and not paused by a wish of this side's own.
    private expectedVideo = new Set<P2PSource>();
    // How long what arrives is held before it plays (receive-hold.ts): the
    // ladder, the pictures' hold last applied (-1 before any), and each
    // expected picture stream's counts at the last look.
    private readonly receiveHold = new CallHold();
    private holdApplied = -1;
    private readonly holdSeen = new Map<string, { freezes: number; frozenMs: number; lost: number; nacks: number; decoded: number }>();
    // Decoded-frame progress per expected source, and whether the sender has
    // already been asked for a fresh picture in the current silence.
    private readonly videoProgress = new Map<P2PSource, { frames: number; since: number; refreshed: boolean; receivedAtAsk?: number; packetsAtAsk?: number }>();
    private readonly refreshedAt = new Map<P2PSource, number>();
    // What the last stats line said, so the trace holds a whole call: a line
    // on every change of ICE state and one every half minute otherwise.
    private loggedIce: string | null = null;
    private loggedStatsAt = 0;
    private bwe: { out: number | null; in: number | null } = { out: null, in: null };
    private readonly wanted = new Map<P2PSource, number>();
    private readonly shapedFrom = new Map<P2PSource, number>();
    // What the screen gives up when the link is short: frames, for text, or
    // pixels, for a video played on it (setScreenDegradation). And what the
    // sender was last given, as a browser may not read it back.
    private screenDegradation: RTCDegradationPreference = 'maintain-resolution';
    private screenDegradationWritten: RTCDegradationPreference | null = null;
    private readonly paramChains = new Map<P2PSource, Promise<void>>();
    private readonly localTracks = new Map<P2PSource, MediaStreamTrack | null>();
    private readonly codecWatch = new Map<string, number>();
    private readonly brokenCodecs = new Set<string>();
    private readonly starvedNotedAt = new Map<string, number>();
    private peerCaps: CodecCaps | null = null;
    private ownCaps: CodecCaps;
    // How the call is going here, from the stats passes this peer makes
    // anyway (quality.ts), and which of the other side's pictures are shown
    // and sounds are on.
    private readonly quality = new QualityWatch();
    private readonly uploadJam = new UploadJam();
    private shownVideo = new Set<P2PSource>();
    private expectedAudio = new Set<P2PSource>();
    connection: P2PConnection = 'connecting';
    stats: P2PStats = { bytesSent: 0, bytesReceived: 0, rtt: null, packetLoss: 0, quality: 'unknown', candidatePair: null, restarts: 0, codecs: { videoSend: null, videoRecv: null, audioSend: null, audioRecv: null }, impl: { enc: null, dec: null }, counters: { inAudio: 0, inVideo: 0, outAudio: 0, outVideo: 0, remoteAudio: 0, remoteVideo: 0, remoteAt: 0 } };
    // Whether the pair in use goes through a relay on either side, from the
    // stats passes; null until one names a pair. It picks the camera's ceiling.
    private relayed: boolean | null = null;
    // The most each video may send through a relay, bps, as our server says it
    // now (setRelayLimits); 0 for no limit of its own.
    private relayLimits: Record<'camera' | 'screen_share', number> = { camera: 0, screen_share: 0 };
    // Whether the upload may be tried past what the browser tries for by
    // itself, and how many stats passes in a row found it wide (reviewUpload).
    private uploadProbe: 'idle' | 'tried' | 'raised' = 'idle';
    private widePasses = 0;
    private uploadPair?: string;
    // The description held being applied again with the maximum (raiseUpload):
    // an offer of this side's waits for it.
    private raising: Promise<void> | null = null;
    // The codecs a sender's setParameters refused, as "<mimeType> <fmtp>":
    // the shape is written without them from then on (applyWanted).
    private readonly refusedCodecs = new Set<string>();

    constructor( private readonly options: PeerOptions ) {
        this.ownCaps = options.caps;

        this.pc = openPeerConnection( {
            iceServers: options.iceServers,
            iceTransportPolicy: options.iceTransportPolicy,
            bundlePolicy: 'max-bundle',
            rtcpMuxPolicy: 'require'
        } );

        this.pc.onnegotiationneeded = () => { void this.negotiate(); };
        this.pc.onicecandidate = ( event ) => this.onIceCandidate( event );
        this.pc.ontrack = ( event ) => this.onTrack( event );
        this.pc.oniceconnectionstatechange = () => this.onIceStateChange();
        this.pc.onconnectionstatechange = () => this.onConnectionStateChange();
        this.pc.onsignalingstatechange = () => this.onSignalingStateChange();

        // The impolite side offers first, with a warm section per source. The
        // polite side makes none of its own: a browser only matches offered
        // sections against transceivers made by addTrack, so a set made here
        // was answered with four fresh recvonly ones and offered back, a
        // second round with eight transceivers a side. It adopts the offered
        // sections instead (adoptOfferedSections) and answers sendrecv.
        if( ! options.polite ){
            for( const source of SOURCE_ORDER ){
                const init: RTCRtpTransceiverInit = { direction: 'sendrecv' };

                if( SOURCE_KIND[ source ] === 'video' ){
                    init.sendEncodings = [ { maxBitrate: source === 'screen_share' ? screenCeiling( SCREEN_DEFAULT_HEIGHT ) : CAMERA_RELAY_MAX_BITRATE } ];
                } else {
                    init.sendEncodings = [ { maxBitrate: audioCeiling( source ) } ];
                }

                const transceiver = this.pc.addTransceiver( SOURCE_KIND[ source ], init );

                this.transceivers.set( source, transceiver );
                this.sourceOfTransceiver.set( transceiver, source );

                if( SOURCE_KIND[ source ] === 'video' ){
                    applyCodecPreferences( transceiver, offerOrder( this.ownCaps, source ) );
                } else if( source === 'microphone' && applyRedPreferences( transceiver ) ){
                    this.trace( 'microphone offers RED first' );
                }
            }
        }

        this.statsTimer = window.setInterval( () => { void this.collectStats(); }, STATS_INTERVAL );

        // The connect clocks start with the negotiation (startConnectClock);
        // until then only a negotiation that never completes is given up.
        this.armConnectDeadline( NEGOTIATE_DEADLINE );
    }

    // Both descriptions held: the first time, the connect clocks start; every
    // time, an attempt in flight counts its deadline from here.
    private onSignalingStateChange(): void {
        if( this.closed || this.pc.signalingState !== 'stable' || ! this.pc.localDescription || ! this.pc.remoteDescription ) return;

        this.stableAt = Date.now();

        if( this.negotiatedAt > 0 ) return;

        this.negotiatedAt = this.stableAt;
        this.trace( 'negotiated ' + ( this.negotiatedAt - this.connectStartedAt ) + 'ms after the peer was made: the connect clock starts' );
        this.startConnectClock();
    }

    // A connection that has not come up CONNECT_RELAY_AT after the
    // negotiation is tried over the relay alone before it is given up on: a
    // path that ICE cannot find in eight seconds of checks is not going to
    // be found, and a relay allocation takes one or two. The impolite side
    // restarts; the polite one goes to the relay alone and answers it.
    // A hold lets both of these go by: the ladder starts over when it lifts
    // (`releaseHold`).
    private startConnectClock(): void {
        if( this.closed || this.everConnected ) return;

        if( this.connectRelayTimer !== null ) window.clearTimeout( this.connectRelayTimer );

        this.connectRelayTimer = window.setTimeout( () => {
            this.connectRelayTimer = null;

            if( this.closed || this.everConnected || this.held || this.restarting || this.restartDeadline !== null ) return;

            // The polite side keeps every candidate, its relay's among them:
            // the other side's restart over the relay alone pairs with any
            // of them, and a side that reaches no TURN server keeps its way.
            // Its own ICE failing is what makes it restart (onIceStateChange).
            if( this.polite ){
                this.trace( 'no connection ' + CONNECT_RELAY_AT + 'ms after the negotiation: the other side restarts over the relay alone, this side answers' );
                return;
            }

            this.trace( 'no connection ' + CONNECT_RELAY_AT + 'ms after the negotiation, trying the relay alone' );
            void this.restart( true, 'no connection', true );
        }, CONNECT_RELAY_AT );

        this.armConnectDeadline( CONNECT_DEADLINE );
    }

    private armConnectDeadline( after: number ): void {
        this.clearConnectDeadline();

        this.connectDeadline = window.setTimeout( () => {
            this.connectDeadline = null;

            if( this.closed || this.everConnected || this.held ) return;

            // An attempt in flight is judged by its own deadline, which
            // counts from its answer: the restarts are few, so this ends.
            if( this.restarting || this.restartDeadline !== null ){
                this.armConnectDeadline( RESTART_DEADLINE );
                return;
            }

            const now = Date.now();
            const since = now - this.connectStartedAt;

            // No offer and answer yet, from a side that has spoken lately:
            // it is slow, not gone, and the room would wait for it as well.
            if( this.negotiatedAt === 0 && this.peerHeardAt > 0 ){
                const more = Math.min( NEGOTIATE_IDLE - ( now - this.peerHeardAt ), NEGOTIATE_MAX - since );

                if( more > 250 ){
                    this.trace( 'the offer and answer were not exchanged in ' + since + 'ms, but the other side spoke ' + ( now - this.peerHeardAt ) + 'ms ago: waiting up to ' + more + 'ms more' );
                    this.armConnectDeadline( more );
                    return;
                }
            }

            this.fail( 'ice_failed', this.negotiatedAt === 0
                ? 'the offer and answer were not exchanged in ' + since + 'ms'
                : 'no connection ' + ( Date.now() - this.negotiatedAt ) + 'ms after the negotiation, ' + since + 'ms after the peer was made' );
        }, after );
    }

    get polite(): boolean {
        return this.options.polite;
    }

    // Told by the session of every signal the other side sends this peer,
    // whatever its kind.
    heardFromPeer(): void {
        this.peerHeardAt = Date.now();
    }

    // How long the polite side gives the other side's restart to arrive
    // before it makes its own (POLITE_RESTART_DELAY). With the hold spent,
    // one side cannot be reached and no restart of the other side's can
    // arrive: the moment it always had, for a glare alone, and a side whose
    // own socket stayed down for a minute reached the room seconds later
    // than it did.
    private politeWait(): number {
        if( this.holdSpent ) return POLITE_UNREACHABLE_DELAY;

        let roundTrip = 0;

        try {
            roundTrip = this.options.signalRoundTrip ? this.options.signalRoundTrip() : 0;
        } catch (e) {}

        return Math.min( POLITE_RESTART_MAX, POLITE_RESTART_DELAY + 2 * Math.max( 0, Number.isFinite( roundTrip ) ? roundTrip : 0 ) );
    }

    private trace( line: string ): void {
        if( this.options.onTrace ){
            try {
                this.options.onTrace( line );
            } catch (e) {}
        }
    }

    // A warning goes to the console as before and to the trace as well: the
    // console is gone with the tab, and the trace is where a bad call is
    // read afterwards.
    private warn( line: string, error?: unknown ): void {
        const detail = error instanceof Error ? error.message : ( typeof error === 'string' ? error : '' );

        console.warn( 'p2p ' + line, error );
        this.trace( 'warn: ' + line + ( detail ? ' (' + detail.slice( 0, 160 ) + ')' : '' ) );
    }

    // The end of the direct path here, once. The reason goes to the trace
    // before the session hears it, because the session's hand-off tears
    // this down and the line would otherwise never be written.
    private fail( reason: string, why: string ): void {
        if( this.closed || this.failed ) return;

        this.failed = true;
        this.trace( 'giving the direct path up: ' + reason + ' (' + why + ')' );
        this.options.onFailed( reason );
    }

    private clearConnectDeadline(): void {
        if( this.connectDeadline !== null ){
            window.clearTimeout( this.connectDeadline );
            this.connectDeadline = null;
        }
    }

    setExpectInbound( expected: boolean ): void {
        if( this.expectInbound !== expected ){
            this.inboundChangedAt = Date.now();
            this.trace( 'expect inbound=' + expected );
        }

        this.expectInbound = expected;
    }

    // The relay's copy of the other side's latest counters, from the reply
    // to this side's pulse: a second witness beside the RTCP sender reports
    // for the question of whether the peer is sending.
    setPeerPulse( pulse: PeerPulse | null ): void {
        this.peerPulse = pulse;

        if( ! pulse ) return;

        const last = this.peerPulses[ this.peerPulses.length - 1 ];

        if( last && last.relayAt === pulse.at ) return;

        this.peerPulses.push( { ...pulse, relayAt: pulse.at, at: Date.now() } );

        if( this.peerPulses.length > SAMPLE_HISTORY ) this.peerPulses.shift();
    }

    // This side's counters for the relay, as the last stats pass read them.
    pulseBody(): PulseBody {
        const counters = this.stats.counters;

        return {
            ice: this.pc.iceConnectionState,
            in: { a: counters.inAudio, v: counters.inVideo },
            out: { a: counters.outAudio, v: counters.outVideo }
        };
    }

    // Which video sources a picture is expected from right now. A source that
    // stops being expected drops its clock, and one that starts being expected
    // starts it from now, so a camera just turned on gets the whole grace
    // before it is asked for again.
    setExpectedVideo( sources: Set<P2PSource> ): void {
        for( const source of Array.from( this.videoProgress.keys() ) ){
            if( ! sources.has( source ) ) this.videoProgress.delete( source );
        }

        this.expectedVideo = new Set( sources );
    }

    // Which of the other side's pictures are on and shown here, for what a
    // quality reading says this side plays.
    setShownVideo( sources: Set<P2PSource> ): void {
        this.shownVideo = new Set( sources );
    }

    // Which of the other side's sounds are on, for what a quality reading says
    // this side plays.
    setExpectedAudio( sources: Set<P2PSource> ): void {
        this.expectedAudio = new Set( sources );
    }

    // What changed here since the last reading (quality.ts), with the page's
    // and machine's own; nothing before the connection has had two stats
    // passes.
    qualityReading( health?: QualityHealth ): QualityReading | undefined {
        return this.quality.reading( health );
    }

    // Whether redundant audio (RED, RFC 2198) leads the microphone's codecs
    // each way. What a sender sends is the first of its negotiated codecs,
    // and a browser sends RED only when it comes first; a stats entry names a
    // RED stream after the opus inside it, so the parameters are what say.
    redState(): { send: boolean; recv: boolean } | null {
        const transceiver = this.transceivers.get( 'microphone' );

        if( ! transceiver ) return null;

        const leads = ( codecs: Array<{ mimeType?: string }> | undefined ) => String( codecs?.[ 0 ]?.mimeType ?? '' ).toLowerCase() === 'audio/red';

        try {
            return { send: leads( transceiver.sender.getParameters().codecs ), recv: leads( transceiver.receiver.getParameters().codecs ) };
        } catch (e) {
            return null;
        }
    }

    // The mode a source's capture was opened at, for a quality reading.
    private captureMode( source: P2PSource ): QualityMode | undefined {
        try {
            const settings = this.localTracks.get( source )?.getSettings();

            if( settings && typeof settings.width === 'number' && typeof settings.height === 'number' ){
                return { width: settings.width, height: settings.height, ...( typeof settings.frameRate === 'number' ? { fps: Math.round( settings.frameRate ) } : {} ) };
            }
        } catch (e) {}

        return undefined;
    }

    // Which sources a quality reading speaks of at this stats pass: this
    // side's that are live, switched on and not paused for the other side
    // drawing none of them, and the other side's that are on and shown here.
    private qualityScope( sources: Record<string, P2PSource> ): QualityScope {
        const sending = new Set<P2PSource>();

        for( const source of SOURCE_ORDER ){
            const track = this.localTracks.get( source );

            if( ! track || track.readyState !== 'live' || track.enabled === false ) continue;
            if( SOURCE_KIND[ source ] === 'video' && this.wanted.get( source ) === 0 ) continue;

            sending.add( source );
        }

        return {
            sources,
            sending,
            playing       : new Set( [ ...this.shownVideo, ...this.expectedAudio ] ),
            sourceOfTrack : ( id ) => this.sourceOfInboundTrack( id ),
            modeOf        : ( source ) => this.captureMode( source )
        };
    }

    get isConnected(): boolean {
        const state = this.pc.iceConnectionState;

        return state === 'connected' || state === 'completed';
    }

    // A track that arrives before this side has a section for it (the polite
    // side, before the offer) is kept and swapped in when the section comes.
    async setLocalTrack( source: P2PSource, track: MediaStreamTrack | null ): Promise<void> {
        if( this.closed ) return;

        const newShare = source === 'screen_share' && ! this.localTracks.get( source );
        if( source === 'screen_share' && this.localTracks.get( source ) !== track ){
            this.smallShare = false;
            this.sharePreviewAt = null;
            this.interruptShare();
            this.shareRetryWait = SCREEN_RETRY_MS;
            this.shareLiftedAt = null;
            this.lastOutbound.delete( source );
        }
        this.localTracks.set( source, track );

        // A wish of zero was the other side saying "I am not drawing this" —
        // true until this moment, because nothing was being sent. Kept, it
        // would switch the sender off the instant the track arrived, and the
        // other side would never see a picture to raise the wish for. It
        // goes, and their next wish shapes the sender properly.
        if( track && this.wanted.get( source ) === 0 ){
            this.wanted.delete( source );
        }

        const transceiver = this.transceivers.get( source );

        if( ! transceiver ) return;

        if( newShare && track && this.isConnected ){
            const start = await this.startScreenSmall( track );
            // A later stop or replacement owns the sender now.
            if( this.closed || this.localTracks.get( source ) !== track || this.transceivers.get( source ) !== transceiver ) return;
            if( start === 'reduced' && this.isConnected && this.wanted.get( source ) !== 0 ){
                this.smallShare = true;
                this.trace( 'screen starts reduced: camera queued on a narrow upload' );
            } else if( start === 'preview' && this.isConnected && ! this.wanted.has( source ) ){
                this.sharePreviewAt = Date.now();
            }
        }

        await this.attachLocalTrack( transceiver, source, track );
    }

    private async attachLocalTrack( transceiver: RTCRtpTransceiver, source: P2PSource, track: MediaStreamTrack | null ): Promise<void> {
        try {
            await transceiver.sender.replaceTrack( track );
        } catch (e) {
            if( ! this.closed ) this.warn( 'replaceTrack failed', e );
        }

        // The scale is relative to the track, and a new track may be another
        // size. A screen share that starts before the other side has said how
        // big it shows it is shaped anyway (up to 1080 lines, the detail-first
        // degradation, the screen's codec), so a 4K capture is never encoded
        // whole for the second or two before the wish arrives. A track taken
        // away is shaped too: the encoding goes inactive for the pause, and
        // its coming back is then a change the browser acts on. Audio goes
        // inactive and comes back the same way (applyAudioShape).
        this.applyWanted( source );
    }

    private nextFreeSource( kind: string ): P2PSource | null {
        for( const source of SOURCE_ORDER ){
            if( SOURCE_KIND[ source ] === kind && ! this.transceivers.has( source ) ) return source;
        }

        return null;
    }

    // The sections a remote offer created become this side's transceivers,
    // matched to sources by the mid map that travels with the offer (by kind
    // and order without one): direction sendrecv so the answer carries this
    // side's media as well, and the local tracks swapped in before it is made.
    private async adoptOfferedSections(): Promise<void> {
        const attach: Promise<void>[] = [];

        for( const transceiver of this.pc.getTransceivers() ){
            if( ! transceiver.mid || this.sourceOfTransceiver.has( transceiver ) ) continue;

            const kind = transceiver.receiver.track ? transceiver.receiver.track.kind : '';
            const mapped = this.remoteMids[ transceiver.mid ];
            const source = mapped && ! this.transceivers.has( mapped ) ? mapped : this.nextFreeSource( kind );

            if( ! source || SOURCE_KIND[ source ] !== kind ) continue;

            this.transceivers.set( source, transceiver );
            this.sourceOfTransceiver.set( transceiver, source );

            try {
                transceiver.direction = 'sendrecv';
            } catch (e) {
                if( ! this.closed ) this.warn( 'could not answer sendrecv', e );
            }

            if( kind === 'video' ){
                applyCodecPreferences( transceiver, answerOrder( this.ownCaps, this.peerCaps, source ) );
            } else if( source === 'microphone' && applyRedPreferences( transceiver ) ){
                this.trace( 'microphone answers RED first' );
            }

            const track = this.localTracks.get( source );

            if( track ){
                attach.push( this.attachLocalTrack( transceiver, source, track ) );
            }
        }

        await Promise.all( attach );
    }

    // The other side says how big it shows each of our video sources (a
    // VIEW_STEPS height, 0 = not at all): encode no bigger than that, and
    // nothing at all for a source nobody is looking at.
    setWanted( view: ViewHint ): void {
        for( const source of [ 'camera', 'screen_share' ] as const ){
            const raw = view[ source ];

            if( typeof raw !== 'number' || ! Number.isFinite( raw ) ) continue;

            const height = Math.max( 0, Math.round( raw ) );

            if( this.wanted.get( source ) === height ) continue;

            if( source === 'screen_share' ) this.sharePreviewAt = null;
            if( source === 'screen_share' && ! height ){
                this.smallShare = false;
                this.interruptShare();
                this.lastOutbound.delete( source );
            }
            this.wanted.set( source, height );
            this.applyWanted( source );
        }
    }

    // The most this side sends of each video while the call goes through a
    // relay, kbit/s, null for no limit: our servers' own say over their
    // traffic, which may come and go while the call runs. Written to the
    // running senders at once, nothing negotiated again. A direct call is
    // never held to it, and one that moves onto a relay is from the stats
    // pass that says so.
    setRelayLimits( limits: RelayLimits | null ): void {
        const bps = ( value: unknown ) => typeof value === 'number' && Number.isFinite( value ) && value > 0 ? Math.round( value * 1000 ) : 0;
        const next = { camera: bps( limits?.camera ), screen_share: bps( limits?.screen ) };

        if( next.camera === this.relayLimits.camera && next.screen_share === this.relayLimits.screen_share ) return;

        this.relayLimits = next;
        this.trace( 'relay limits: ' + ( next.camera || next.screen_share ? 'camera ' + ( next.camera ? next.camera / 1000 + 'k' : 'none' ) + ', screen ' + ( next.screen_share ? next.screen_share / 1000 + 'k' : 'none' ) : 'none' ) );
        this.applyWanted( 'camera' );
        this.applyWanted( 'screen_share' );
    }

    // What the screen's sender gives up when the link or the CPU can't keep
    // everything: 'maintain-resolution' for text, 'maintain-framerate' for a
    // video played on it (the presenter's "Optimize for video"). Written to
    // the running sender at once, nothing negotiated again.
    setScreenDegradation( preference: RTCDegradationPreference ): void {
        if( this.screenDegradation === preference ) return;

        this.screenDegradation = preference;
        this.applyWanted( 'screen_share' );
    }

    // What the other side can encode and decode; each video sender picks its
    // codec from that and this side's own abilities.
    setPeerCaps( caps: CodecCaps ): void {
        this.peerCaps = caps;

        for( const source of SOURCE_ORDER ){
            if( SOURCE_KIND[ source ] === 'video' ) this.applyWanted( source );
        }
    }

    // This side's own abilities, narrowed because a codec was caught carrying
    // nothing. Each video section is re-ordered without it and the call is
    // offered again: a sender takes its codec from the order in the
    // description it was given, so this is the only thing that moves a peer
    // that cannot switch a live sender. A peer that can switch has already
    // been told by the caps that went out with this.
    setOwnCaps( caps: CodecCaps ): void {
        if( this.closed ) return;

        this.ownCaps = caps;

        for( const [ source, transceiver ] of this.transceivers ){
            if( SOURCE_KIND[ source ] !== 'video' ) continue;

            applyCodecPreferences( transceiver, this.polite ? answerOrder( this.ownCaps, this.peerCaps, source ) : offerOrder( this.ownCaps, source ) );
        }

        for( const source of SOURCE_ORDER ){
            if( SOURCE_KIND[ source ] === 'video' ) this.applyWanted( source );
        }

        void this.negotiate();
    }

    private get negotiated(): boolean {
        return !! this.pc.currentLocalDescription && !! this.pc.currentRemoteDescription;
    }

    // Chrome refuses setParameters before the first negotiation, so a wish
    // that arrives early is kept and applied once ICE connects. Audio has no
    // wish, only its ceiling and whether it has a track, which the adopted
    // sections of the polite side get the same way.
    private applyWanted( source: P2PSource ): void {
        if( this.closed || ! this.negotiated ) return;

        const transceiver = this.transceivers.get( source );

        if( ! transceiver ) return;

        if( SOURCE_KIND[ source ] === 'audio' ){
            this.applyAudioShape( transceiver, source );
            return;
        }

        const retryLater = () => {
            const last = this.videoShapeRefused.get( source );
            const wait = last ? Math.min( 30_000, last.wait * 2 ) : STATS_INTERVAL;
            this.videoShapeRefused.set( source, { at: Date.now(), wait } );
        };
        const run = async () => {
            if( this.closed || this.transceivers.get( source ) !== transceiver ) return;

            const sender = transceiver.sender;
            const wanted = this.wanted.get( source );
            let params: RTCRtpSendParameters;

            try {
                params = sender.getParameters();
            } catch (e) {
                return retryLater();
            }

            if( ! params.encodings || params.encodings.length === 0 ) return retryLater();

            const encoding = params.encodings[0];

            // The codec for this direction: for the camera, hardware on both
            // ends when there is one among the negotiated codecs and the best
            // both handle if not; for the screen, the codec that keeps text.
            const negotiated = ( params.codecs || [] ).map( ( codec ) => familyOf( codec ) ).filter( ( family ): family is string => family !== null );
            const family = this.peerCaps && negotiated.length > 0 ? chooseSendFamily( this.ownCaps, this.peerCaps, negotiated, source ) : null;
            const picked = family ? negotiatedCodec( params.codecs || [], family, sendCapabilities() ) : null;
            // A codec this sender's browser refused once is not written again
            // (the catch below), and the encoding's own codec, if any, is left
            // as it is.
            const refused = !! picked && this.refusedCodecs.has( codecKey( picked ) );
            const codec = refused ? null : picked;
            const fast = !! family && !! this.peerCaps && fastDirection( this.ownCaps, this.peerCaps, family );
            const shape = source === 'screen_share' ? screenShape( wanted, sender.track, fast ) : cameraShape( wanted, sender.track, this.relayed === false ? CAMERA_DIRECT_MAX_BITRATE : CAMERA_RELAY_MAX_BITRATE );

            // Our servers' limit on what goes through their relay, over
            // whatever ceiling the size asks for. A path not known yet counts
            // as relayed, as it does for the camera's ceiling.
            const limit = this.relayed === false ? 0 : this.relayLimits[ source === 'screen_share' ? 'screen_share' : 'camera' ];

            if( limit > 0 && shape.maxBitrate > limit ) shape.maxBitrate = limit;

            // An upload that can't carry the size (picture-size.ts).
            if( source === 'camera' ) shape.scale = Math.max( shape.scale, this.pictureShrink );
            if( source === 'screen_share' && ( this.smallShare || this.sharePreviewAt !== null ) ){
                const lines = this.smallShare ? SCREEN_SQUEEZED_HEIGHT : SCREEN_SMALL_HEIGHT;
                shape.scale = Math.max( shape.scale, trackHeight( sender.track ) / lines );
            }

            // A source with no track is an inactive encoding, not an idle
            // active one. The pause is then a real allocation change held for
            // as long as the camera is off, and the camera coming back is
            // another one — which is what makes the sender probe for
            // bandwidth again. Measured 16 Sep 2026, phone → Firefox: a
            // camera switched off and on again sent not one packet for
            // thirty seconds and through two encoder restarts, because the
            // estimate had fallen to what audio alone justifies and nothing
            // it did changed its allocation; the one write that changed it
            // brought the picture back at once.
            if( ! sender.track ) shape.active = false;

            // Only count a shape the browser actually accepted. A shared
            // window may also change size while setParameters is in flight.
            const height = trackHeight( sender.track );
            const accepted = () => {
                this.videoShapeRefused.delete( source );
                this.shapedFrom.set( source, height );
                if( source === 'camera' ){
                    this.cameraRate = shape.active ? shape.maxFramerate : 0;
                    this.cameraScale = shape.scale;
                }
            };

            // Nothing to say means nothing to write.
            //
            // Several paths reach here inside the first second of a call — a
            // track attaching, caps arriving from either side, negotiation
            // completing — and each used to write whether or not anything had
            // changed. On Android the same omission was the whole of the codec
            // lottery: a write that touches the scale or the frame rate makes
            // libwebrtc rebuild the encoder, seven of them in 750 ms, and the
            // codec the call kept was wherever the rebuilding stopped. The
            // audio path below has always had this guard.
            //
            // The codec belongs in the comparison: switching a live sender's
            // codec is done through this same parameter, and skipping the
            // write because the size matches would strand it on the old one.
            const wantedCodec = codec ? codec.mimeType : null;
            const currentCodec = ( encoding as any ).codec ? ( encoding as any ).codec.mimeType : null;

            if( encoding.active === shape.active
                && encoding.maxBitrate === shape.maxBitrate
                && encoding.scaleResolutionDownBy === shape.scale
                && ( encoding.maxFramerate ?? null ) === ( shape.maxFramerate ?? null )
                && ( refused || currentCodec === wantedCodec )
                && this.shapedFrom.get( source ) === height
                && ( source !== 'screen_share' || this.screenDegradationWritten === this.screenDegradation ) ){
                return accepted();
            }

            encoding.active = shape.active;
            encoding.maxBitrate = shape.maxBitrate;
            encoding.scaleResolutionDownBy = shape.scale;

            if( shape.maxFramerate ){
                encoding.maxFramerate = shape.maxFramerate;
            } else {
                delete encoding.maxFramerate;
            }

            // Text must stay readable when the link is short: the screen
            // encoder gives up frames before pixels, unless the screen is
            // sent for a video played on it. The camera keeps the browser's
            // own balance.
            const degradation = this.screenDegradation;

            if( source === 'screen_share' ){
                params.degradationPreference = degradation;
            }

            if( codec ){
                ( encoding as any ).codec = { mimeType: codec.mimeType, clockRate: codec.clockRate, sdpFmtpLine: codec.sdpFmtpLine, channels: codec.channels };
            }

            try {
                await sender.setParameters( params );
                accepted();
                if( source === 'screen_share' ) this.screenDegradationWritten = degradation;
            } catch (e) {
                if( this.closed ) return;

                // A browser can refuse the very codec its own negotiation
                // lists ("Attempted to use an unsupported codec for layer 0"),
                // and the whole write goes with it: the ceiling, the scale and
                // the pause the other side asked for. Two H.265 senders, Safari
                // on a Mac and Chrome on Android, had every write refused so
                // for whole calls (7 Nov 2026) and sent on libwebrtc's own
                // 2.5 and 2 Mbps caps at 763p and 960p, on clean paths with
                // estimates of 5.5 and 3.6 Mbps. So the codec is set aside and
                // the shape written again without it, on fresh parameters; the
                // sender keeps the codec it already sends with.
                if( codec && /codec/i.test( String( ( e as any )?.message ?? e ) ) ){
                    this.refusedCodecs.add( codecKey( codec ) );
                    this.warn( 'setParameters refused ' + codec.mimeType + ', written again without it', e );
                    await run();
                    return;
                }

                if( ! this.videoShapeRefused.has( source ) ) this.warn( 'setParameters failed', e );
                retryLater();
            }
        };

        const chain = ( this.paramChains.get( source ) ?? Promise.resolve() ).then( run, run );

        this.paramChains.set( source, chain );
    }

    // An audio source with no track is an inactive encoding, as a video one
    // is: it sends nothing either way, but an active one still weighs on the
    // sender's bandwidth. Measured 4 Nov 2026 in Chrome 156 through a shaped
    // upload, with the shared screen's sender empty as it is in nearly every
    // call: on 300 kbps or less the estimate stayed at about 262 kbps and the
    // camera's target at 30, as in the production traces of that week. The
    // camera's target with it inactive, caller and callee: 300 kbps 30 -> 122
    // and 88, 450 kbps 30 -> 204 and 213.
    private applyAudioShape( transceiver: RTCRtpTransceiver, source: P2PSource ): void {
        const run = async () => {
            if( this.closed ) return;

            let params: RTCRtpSendParameters;

            try {
                params = transceiver.sender.getParameters();
            } catch (e) {
                return;
            }

            if( ! params.encodings || params.encodings.length === 0 ) return;

            const encoding = params.encodings[0];
            const ceiling = source === 'microphone' ? this.micCeiling.bitrate : audioCeiling( source );
            const active = !! transceiver.sender.track;

            if( encoding.maxBitrate === ceiling && encoding.active === active ){
                this.audioShapeRefused.delete( source );
                return;
            }

            encoding.maxBitrate = ceiling;
            encoding.active = active;

            try {
                await transceiver.sender.setParameters( params );
                this.audioShapeRefused.delete( source );
            } catch (e) {
                if( this.closed ) return;

                // A microphone left inactive is silent under a control that
                // reads on, so this is asked again at each stats pass.
                if( ! this.audioShapeRefused.has( source ) ) this.warn( 'audio setParameters failed', e );

                this.audioShapeRefused.add( source );
            }
        };

        const chain = ( this.paramChains.get( source ) ?? Promise.resolve() ).then( run, run );

        this.paramChains.set( source, chain );
    }

    private midMap(): Record<string, P2PSource> {
        const map: Record<string, P2PSource> = {};

        for( const transceiver of this.pc.getTransceivers() ){
            const source = this.sourceOfTransceiver.get( transceiver );

            if( transceiver.mid && source ){
                map[ transceiver.mid ] = source;
            }
        }

        return map;
    }

    private async negotiate(): Promise<void> {
        if( this.raising ) await this.raising;
        if( this.closed ) return;

        if( this.polite && ! this.pc.remoteDescription ){
            this.restartPending = false;
            return;
        }

        // One offer at a time: the browser asks again once the answer is in.
        if( this.waitingOffer ) return;

        try {
            this.makingOffer = true;

            if( this.restartPending && this.offersUnapplied() ){
                await this.offerUnapplied();
                return;
            }

            // This offer is the one a pending restart called for: the browser
            // puts the new credentials in it.
            this.restartPending = false;
            await this.pc.setLocalDescription();

            if( this.closed ) return;

            if( this.pc.localDescription ){
                this.options.send( { kind: 'sdp', description: this.outgoing( this.pc.localDescription ), mids: this.midMap() } );
            }
        } catch (e) {
            this.warn( 'negotiation failed', e );
        } finally {
            this.makingOffer = false;
        }
    }

    private get offerOut(): boolean {
        return this.makingOffer || this.waitingOffer !== null || this.pc.signalingState !== 'stable';
    }

    private offersUnapplied(): boolean {
        return ! this.offersPlain && this.pc.signalingState === 'stable'
            && this.towardsFirefox && ! fromFirefox( this.pc.localDescription?.sdp );
    }

    private async offerUnapplied(): Promise<void> {
        this.restartPending = false;

        const offer = await this.pc.createOffer();

        if( this.closed ) return;

        // An offer of the other side's was taken while this one was made.
        if( this.pc.signalingState !== 'stable' ) return;

        this.waitingOffer = { type: offer.type, sdp: offer.sdp };

        const sent = this.outgoing( this.waitingOffer );

        this.options.send( {
            kind: 'sdp',
            description: { type: sent.type, sdp: inItsRole( sent.sdp ?? '', this.pc.currentLocalDescription?.sdp, this.pc.currentRemoteDescription?.sdp ) },
            mids: this.midMap()
        } );
        this.trace( 'the restart\'s offer is out to Firefox, applied here once it is answered' );
    }

    private async applyWaitingOffer(): Promise<boolean> {
        const offer = this.waitingOffer;

        this.waitingOffer = null;

        if( ! offer ) return true;

        try {
            await this.pc.setLocalDescription( offer );
            return true;
        } catch (e) {
            if( this.closed ) return false;

            this.warn( 'the restart\'s offer could not be applied with its answer here, restarting as with any browser', e );
            this.offersPlain = true;
            await this.requestIceRestart();
            return false;
        }
    }

    handleSignal( body: SignalBody ): Promise<void> {
        const run = () => this.processSignal( body ).catch( ( e ) => {
            if( ! this.closed ) this.warn( 'signal failed', e );
        } );

        this.signalChain = this.signalChain.then( run, run );

        return this.signalChain;
    }

    private async processSignal( body: SignalBody ): Promise<void> {
        if( this.closed ) return;

        if( body.kind === 'sdp' ){
            const description = body.description;
            // A restart of this side's still waiting for its offer counts as
            // an offer of its own: Chrome and Safari answer with new ICE
            // credentials whenever a restart is pending, and Firefox refuses
            // such an answer to an offer that did not restart ICE, left
            // holding its own offer with the call's media stopped. The
            // impolite side's restart goes first, and the polite side's offer
            // is made again after it.
            const offerCollision = description.type === 'offer' && ( this.offerOut || this.restartPending );

            if( description.type === 'offer' ) this.lastOfferAt = Date.now();

            this.towardsFirefox = fromFirefox( description.sdp );

            this.ignoreOffer = ! this.polite && offerCollision;

            if( this.ignoreOffer ) return;

            if( description.type === 'offer' ) this.waitingOffer = null;
            else if( description.type === 'answer' && ! await this.applyWaitingOffer() ) return;

            if( body.mids ){
                this.applyRemoteMids( body.mids );
            }

            // An offer over a description already held, with ICE credentials
            // of its own, is the other side's ICE restart.
            const heldUfrag = this.pc.remoteDescription ? iceUfrag( this.pc.remoteDescription.sdp ) : null;
            const newIce = heldUfrag !== null && iceUfrag( description.sdp ?? '' ) !== heldUfrag;
            const restarted = description.type === 'offer' && newIce;

            if( restarted ) this.lastRestartOfferAt = Date.now();
            // New credentials can arrive before the browser reports a
            // different pair. Qualify the new path on fresh readings.
            if( newIce ){
                this.uploadProbe = 'idle';
                this.interruptSending();
            }

            // Lines for payload types the description does not declare go
            // first, whatever else happens to it: a description that arrived
            // with them is refused whole (withoutOrphanPayloads). Then the
            // stereo screen audio and how far the upload may be tried
            // (withUploadMost), which must never cost the call: anything
            // the browser will not take is retried as it arrived, less those
            // lines, before the call is given up on.
            const arrived = this.incoming( description );

            const local = this.withOwnMarks( arrived );
            try {
                await this.pc.setRemoteDescription( local );
            } catch (e) {
                let recovered = false;

                try {
                    await this.pc.setRemoteDescription( arrived );
                    if( this.uploadProbe === 'raised' && local.sdp?.includes( 'x-google-max-bitrate=' ) ) this.uploadProbe = 'tried';
                    recovered = true;
                    this.warn( 'kept the description as it arrived', e );
                } catch (again) {
                    if( ! this.closed ) this.warn( 'setRemoteDescription failed', again );
                }

                if( ! recovered ){
                    if( description.type === 'answer' ) await this.recoverRefusedAnswer();
                    return;
                }
            }

            if( this.closed ) return;

            // Their offer is taken, so none of this side's is out, also not
            // one that was still being made as theirs arrived.
            if( description.type === 'offer' ) this.waitingOffer = null;

            if( description.type === 'answer' ) this.answerRecoveries = 0;

            await this.flushCandidates();

            if( description.type === 'offer' && ! this.closed ){
                await this.adoptOfferedSections();

                if( this.closed ) return;

                try {
                    await this.pc.setLocalDescription();

                    if( this.closed ) return;

                    if( this.pc.localDescription ){
                        this.options.send( { kind: 'sdp', description: this.outgoing( this.pc.localDescription ), mids: this.midMap() } );
                    }
                } catch (e) {
                    this.warn( 'answer failed', e );
                }

                // Adopted sections carry no encoding ceiling of their own; it
                // is set the same way a wish is, now that the answer is in.
                for( const source of SOURCE_ORDER ){
                    this.applyWanted( source );
                }

                // The other side's ICE restart, answered before a first
                // connection: this side's attempt too, watched from now, so
                // its own connect clock does not restart over it. Either side
                // may make it, the one whose own ICE failed: a callee whose
                // caller heard the relay late answered at once and checked
                // alone until its browser gave up, and only its own offer
                // has the two sides start their checks together.
                if( restarted && ! this.everConnected && ! this.isConnected && ! this.held && ! this.closed && ! this.failed ){
                    if( this.restartDeadline !== null ){
                        this.watchAttempt( 'the other side\'s restart', null );
                    } else if( ! this.takeOtherAttempt( null ) ){
                        this.trace( 'the other side restarted once more than this side counts: its deadline ends it' );
                    }
                } else if( restarted && this.polite && ! this.closed && ! this.failed ){
                    this.endRestartWait();
                }
            }

            return;
        }

        if( body.kind === 'candidate' ){
            const parsed = parseCandidate( body.candidate );

            if( parsed && parsed.type === 'srflx' && parsed.address ){
                this.remotePublicIps.add( parsed.address );
                this.reviewHeldCandidates();
            }

            if( parsed && parsed.type === 'host' && parsed.isPrivate ){
                this.holdPrivateCandidate( body.candidate );
                return;
            }

            await this.addRemoteCandidate( body.candidate );
            return;
        }

        if( body.kind === 'refresh' ){
            this.refreshSource( body.source );
        }
    }

    // The other side has seen nothing from one of this side's video sources
    // for a while and asks for a fresh picture. The encoder is stopped and
    // started again through the encoding's `active` flag, which every browser
    // answers with a keyframe. A source that is off, or that the other side
    // itself asked to be paused, has nothing to start over.
    private refreshSource( source: P2PSource ): void {
        if( this.closed || SOURCE_KIND[ source ] !== 'video' ) return;

        const transceiver = this.transceivers.get( source );
        const track = transceiver ? transceiver.sender.track : null;

        if( ! transceiver || ! track || track.readyState !== 'live' || this.wanted.get( source ) === 0 ) return;

        const now = Date.now();

        if( now - ( this.refreshedAt.get( source ) ?? 0 ) < REFRESH_MIN_INTERVAL ) return;

        this.refreshedAt.set( source, now );

        // What the source had put out so far, so the frames the capture
        // produces from here can be held against the frames that get
        // encoded: an encoder that takes the capture and turns none of it
        // into frames is dead, and it is this end that can see so.
        const before = this.lastOutbound.get( source );

        this.refreshWatch.set( source, { at: now, encoded: before ? before.encoded : 0, produced: before ? before.produced : null, family: before ? before.family : null } );
        this.trace( 'starting the ' + source + ' encoder over, the other side sees no picture' );

        const sender = transceiver.sender;

        const toggle = async ( active: boolean ) => {
            if( this.closed ) return;

            let params: RTCRtpSendParameters;

            try {
                params = sender.getParameters();
            } catch (e) {
                return;
            }

            if( ! params.encodings || params.encodings.length === 0 ) return;

            params.encodings[0].active = active;

            try {
                await sender.setParameters( params );
            } catch (e) {
                if( ! this.closed ) this.warn( 'refresh setParameters failed', e );
            }
        };

        // Held off for a moment, not flipped: off and on in the same breath
        // is no net change to the bandwidth allocation, and it is that change
        // the browser probes on. Measured 16 Sep 2026: the flip restarted
        // nothing, a held change did.
        const run = async () => {
            await toggle( false );
            await new Promise( ( resolve ) => window.setTimeout( resolve, REFRESH_HOLD ) );
            await toggle( true );
        };

        const chain = ( this.paramChains.get( source ) ?? Promise.resolve() ).then( run, run );

        this.paramChains.set( source, chain );
    }

    private async addRemoteCandidate( candidate: RTCIceCandidateInit ): Promise<void> {
        if( this.closed ) return;

        if( ! this.pc.remoteDescription ){
            this.pendingCandidates.push( candidate );
            return;
        }

        try {
            await this.pc.addIceCandidate( candidate );
        } catch (e) {
            if( ! this.ignoreOffer && ! this.closed ){
                this.warn( 'addIceCandidate failed', e );
            }
        }
    }

    private holdPrivateCandidate( candidate: RTCIceCandidateInit ): void {
        if( this.options.iceTransportPolicy === 'relay' || this.privateDecision === 'drop' ){
            return;
        }

        if( this.privateDecision === 'keep' ){
            void this.addRemoteCandidate( candidate );
            return;
        }

        this.heldPrivateCandidates.push( candidate );
        this.reviewHeldCandidates();

        if( this.privateHoldTimer === null ){
            this.privateHoldTimer = window.setTimeout( () => {
                this.privateHoldTimer = null;
                this.decidePrivateCandidates( 'keep' );
            }, PRIVATE_HOLD );
        }
    }

    private reviewHeldCandidates(): void {
        if( this.privateDecision !== null || this.localPublicIps.size === 0 || this.remotePublicIps.size === 0 ) return;

        let shared = false;

        for( const ip of this.remotePublicIps ){
            if( this.localPublicIps.has( ip ) ) shared = true;
        }

        this.decidePrivateCandidates( shared ? 'keep' : 'drop' );
    }

    private decidePrivateCandidates( decision: 'keep' | 'drop' ): void {
        if( this.privateDecision !== null ) return;

        this.privateDecision = decision;

        if( this.privateHoldTimer !== null ){
            window.clearTimeout( this.privateHoldTimer );
            this.privateHoldTimer = null;
        }

        const held = this.heldPrivateCandidates;

        this.heldPrivateCandidates = [];

        if( decision === 'keep' ){
            for( const candidate of held ){
                void this.addRemoteCandidate( candidate );
            }
        }
    }

    private async flushCandidates(): Promise<void> {
        const pending = this.pendingCandidates;

        this.pendingCandidates = [];

        for( const candidate of pending ){
            try {
                await this.pc.addIceCandidate( candidate );
            } catch (e) {
                this.warn( 'queued candidate failed', e );
            }
        }
    }

    private onIceCandidate( event: RTCPeerConnectionIceEvent ): void {
        if( ! event.candidate || ! event.candidate.candidate ) return;

        const parsed = parseCandidate( event.candidate.toJSON() );

        if( parsed && parsed.type === 'srflx' && parsed.address ){
            this.localPublicIps.add( parsed.address );
            this.reviewHeldCandidates();
        }

        this.options.send( { kind: 'candidate', candidate: event.candidate.toJSON() } );
    }

    // A shared screen on an upload that proved wide has it tried further
    // (raiseUpload), for the rest of the call. A camera alone has all it takes
    // without, and a narrow upload is left to the browser, as its sound and
    // picture paid for the trying.
    private reviewUpload( estimate: number | null, pairId?: string ): void {
        // A report without a selected pair breaks the run of estimates.
        // It does not establish a new path or undo a browser refusal.
        if( ! pairId ){
            this.widePasses = 0;
            return;
        }
        // Even after a successful probe ICE can change paths without going
        // through disconnected. Don't carry its maximum into a new exchange.
        if( this.uploadPair !== pairId ){
            this.uploadProbe = 'idle';
            this.widePasses = 0;
            this.uploadPair = pairId;
        }
        if( this.uploadProbe !== 'idle' ) return;
        if( ! this.isConnected ){
            this.widePasses = 0;
            return;
        }

        this.widePasses = estimate !== null && estimate >= UPLOAD_WIDE_BPS ? this.widePasses + 1 : 0;

        const screen = this.localTracks.get( 'screen_share' );
        if( this.widePasses < UPLOAD_WIDE_PASSES || ! screen || ! canMarkUpload( this.pc.currentRemoteDescription?.sdp ) ) return;
        // In turn with the signals that arrive, so none finds the connection
        // halfway through. The next pass asks again where it could not be done.
        const current = () => this.uploadProbe === 'idle' && ! this.closed && ! this.held && ! this.restarting && ! this.restartPending
            && ! this.offerOut && this.pc.signalingState === 'stable' && this.isConnected && this.uploadPair === pairId
            && this.widePasses >= UPLOAD_WIDE_PASSES && this.localTracks.get( 'screen_share' ) === screen && screen.readyState !== 'ended';
        const run = async () => {
            // The path can change behind a queued signal, before the next stats tick.
            if( ! current() ) return;
            const pair = await this.pc.getStats().then( selectedPair, () => undefined );
            if( ! current() ) return;
            if( ! pair || pair.id !== pairId || ! Number.isFinite( pair.availableOutgoingBitrate ) || pair.availableOutgoingBitrate < UPLOAD_WIDE_BPS ){
                this.widePasses = 0;
                return;
            }
            if( ! canMarkUpload( this.pc.currentRemoteDescription?.sdp ) ) return;

            this.uploadProbe = 'tried';
            this.trace( 'the upload is wide (' + kbps( estimate ) + '), tried to ' + UPLOAD_MOST_KBPS / 1000 + ' Mbps' );
            this.raising = this.raiseUpload();
            await this.raising;
            this.raising = null;
        };

        this.signalChain = this.signalChain.then( run, run );
    }

    // The maximum is this side's alone, so it is said to this side's browser
    // alone: the description held is applied once more with it, in the role it
    // came in, and nothing goes out. A real exchange would do as well but for
    // the codecs: both sides order theirs anew once they know each other's,
    // so it moved a Mac's screen from VP9 to H.265 mid-call, or back, and the
    // picture stood still 5 to 7 seconds in Safari (25 Dec 2026).
    private async raiseUpload(): Promise<void> {
        const held = this.pc.currentRemoteDescription;

        if( ! held?.sdp ) return;

        try {
            const again = { type: held.type, sdp: withUploadMost( heldAgain( held.sdp ), UPLOAD_MOST_KBPS ) };

            if( held.type === 'offer' ){
                await this.pc.setRemoteDescription( again );
                // An answer made while a restart waits carries new ICE
                // credentials, which the other side would never hear of.
                if( this.restartPending ){
                    await this.pc.setRemoteDescription( { type: 'rollback' } );
                    return;
                }
                if( ! this.closed ) await this.pc.setLocalDescription();
            } else {
                await this.pc.setLocalDescription();
                if( ! this.closed ) await this.pc.setRemoteDescription( again );
            }
            // Reusing a refused maximum would make later offers fail on
            // their first attempt and lose stereo sound in the fallback.
            if( ! this.closed && this.uploadProbe === 'tried' ) this.uploadProbe = 'raised';
        } catch (e) {
            if( this.closed ) return;

            this.warn( 'the upload is left to the browser', e );

            try {
                if( this.pc.signalingState === 'have-local-offer' ) await this.pc.setLocalDescription( { type: 'rollback' } );
                else if( this.pc.signalingState === 'have-remote-offer' ) await this.pc.setRemoteDescription( { type: 'rollback' } );
            } catch (again) {
                if( ! this.closed ) this.warn( 'could not take the description back', again );
            }
        }
    }

    // What this side adds to a description that arrived, for its own senders.
    private withOwnMarks( description: RTCSessionDescriptionInit ): RTCSessionDescriptionInit {
        try {
            if( ! description.sdp ) return description;

            const stereo = withStereoOpus( description.sdp );
            const sdp = this.uploadProbe === 'raised' ? withUploadMost( stereo, UPLOAD_MOST_KBPS ) : stereo;

            return sdp ? { type: description.type, sdp } : description;
        } catch (e) {
            this.warn( 'could not mark the screen audio stereo and the upload\'s maximum', e );

            return description;
        }
    }

    // The local description as it goes on the wire: without any line for a
    // payload type its section does not declare (withoutOrphanPayloads).
    // The description this side keeps is untouched, and the answer that
    // comes back names only the payload types on the m-line anyway.
    private outgoing( description: RTCSessionDescription | RTCSessionDescriptionInit ): RTCSessionDescriptionInit {
        const json: RTCSessionDescriptionInit = 'toJSON' in description ? description.toJSON() : description;

        try {
            const result = withoutOrphanPayloads( json.sdp ?? '' );

            if( result.dropped.length > 0 ){
                this.trace( ( json.type ?? 'description' ) + ' sent without ' + describeDropped( result.dropped ) );
            }

            return { type: json.type, sdp: result.sdp };
        } catch (e) {
            return json;
        }
    }

    // A description as it arrived, less the same lines: a peer older than
    // the fix on the sending side still sends them.
    private incoming( description: RTCSessionDescriptionInit ): RTCSessionDescriptionInit {
        try {
            if( ! description.sdp ) return description;

            const result = withoutOrphanPayloads( description.sdp );

            if( result.dropped.length > 0 ){
                this.trace( ( description.type ?? 'description' ) + ' arrived with ' + describeDropped( result.dropped ) + ', dropped before applying it' );
            }

            return { type: description.type, sdp: result.sdp };
        } catch (e) {
            return description;
        }
    }

    private applyRemoteMids( mids: Record<string, P2PSource> ): void {
        this.remoteMids = mids;

        for( const [ mid, track ] of this.remoteByMid.entries() ){
            const source = mids[ mid ];

            if( source && source !== track.source ){
                this.remoteByMid.delete( mid );
                this.remoteBySource.delete( track.source );
                this.options.onTrack( track.source, null );
                track.detach();

                const renamed = new RemoteMediaTrack( track.mediaStreamTrack, source, this.options.onPlaybackBlocked, this.options.onViewChange );

                this.remoteByMid.set( mid, renamed );
                this.remoteBySource.set( source, renamed );
                this.options.onTrack( source, renamed );
            }
        }
    }

    private guessSource( kind: string ): P2PSource {
        if( kind === 'audio' ){
            return this.remoteBySource.has( 'microphone' ) ? 'screen_share_audio' : 'microphone';
        }

        return this.remoteBySource.has( 'camera' ) ? 'screen_share' : 'camera';
    }

    private onTrack( event: RTCTrackEvent ): void {
        const mid = event.transceiver ? event.transceiver.mid : null;
        const source = ( mid && this.remoteMids[ mid ] ) ? this.remoteMids[ mid ] : this.guessSource( event.track.kind );
        const track = new RemoteMediaTrack( event.track, source, this.options.onPlaybackBlocked, this.options.onViewChange );

        if( mid ){
            this.remoteByMid.set( mid, track );
        }

        const previous = this.remoteBySource.get( source );

        if( previous ){
            previous.detach();
        }

        this.remoteBySource.set( source, track );

        event.track.onended = () => {
            if( this.remoteBySource.get( source ) === track ){
                this.remoteBySource.delete( source );
                if( mid ) this.remoteByMid.delete( mid );
                track.detach();
                this.options.onTrack( source, null );
            }
        };

        this.options.onTrack( source, track );
    }

    remoteTrack( source: P2PSource ): RemoteMediaTrack | null {
        return this.remoteBySource.get( source ) ?? null;
    }

    private setConnection( state: P2PConnection ): void {
        if( this.connection === state ) return;

        this.connection = state;
        this.options.onConnection( state );
    }

    private clearRestartTimers(): void {
        this.restartTimerRun = null;

        if( this.restartTimer !== null ){
            window.clearTimeout( this.restartTimer );
            this.restartTimer = null;
        }

        if( this.restartDeadline !== null ){
            window.clearTimeout( this.restartDeadline );
            this.restartDeadline = null;
        }
    }

    private onIceStateChange(): void {
        if( this.closed ) return;

        const state = this.pc.iceConnectionState;

        // From the event itself, not the stats tick two seconds later: a
        // state that comes and goes inside one tick used to leave no line.
        this.trace( 'ice ' + state );

        if( ! this.isConnected ){
            this.uploadProbe = 'idle';
            this.interruptSending();
        }

        // The restarts are not given back here but once media has flowed for
        // HEALTHY_RESET: a connection that comes up and drops again at once
        // is one that cannot be kept, and it used to be restarted for ever.
        if( state === 'connected' || state === 'completed' ){
            this.everConnected = true;
            this.connectedAt = Date.now();
            this.inboundChangedAt = this.connectedAt;
            this.clearRestartTimers();
            this.clearConnectDeadline();
            this.setConnection( 'connected' );

            for( const source of SOURCE_ORDER ){
                this.applyWanted( source );
            }
        } else if( state === 'disconnected' ){
            this.setConnection( 'reconnecting' );
            this.scheduleRestart( DISCONNECT_GRACE, 'ice disconnected' );
        } else if( state === 'failed' ){
            this.setConnection( 'reconnecting' );
            this.scheduleRestart( 0, 'ice failed' );
        }
    }

    private onConnectionStateChange(): void {
        if( this.closed ) return;

        if( this.pc.connectionState === 'failed' ){
            this.trace( 'connection state failed' );
            this.setConnection( 'reconnecting' );
            this.scheduleRestart( 0, 'connection failed' );
        }
    }

    // A restart the ICE state asked for. The polite side waits a moment
    // longer so the two do not restart into each other. The first of an
    // incident goes out on every candidate, relay ones included, because the
    // usual cause is one side moving to another network, where a new direct
    // path is often there to be found; any after it go over the relay alone.
    // An attempt already in flight is left to its own deadline.
    //
    // The polite side's wait is the other side's to use, and an offer that
    // came in it is this side's attempt, watched rather than restarted over
    // (takeOtherAttempt), the way a dead path's is. It used to restart when
    // the wait ran out whatever had arrived: on a slow path — TURN over TCP on
    // 443 — that abandoned the checks the other side's restart had begun, the
    // other side's next restart did the same to this one's, and the two ran
    // both budgets out between them. A restart of the other side's that came
    // in just before this side noticed the trouble is its attempt too: the
    // other side often notices first, and a restart made over it abandoned
    // the checks it had begun.
    private scheduleRestart( delay: number, why: string ): void {
        if( this.restartTimer !== null || this.restarting || this.restartDeadline !== null ) return;

        const startedAt = Date.now();
        const politeWait = this.polite ? this.politeWait() : 0;
        const wait = delay + politeWait;

        const run = () => {
            this.restartTimer = null;
            this.restartTimerRun = null;

            // The other side's restart, taken as this side's attempt when it
            // arrived (before a first connection): its own deadline decides.
            if( this.restartDeadline !== null ) return;

            const otherRestarted = this.lastOfferAt >= startedAt || this.lastRestartOfferAt >= startedAt - politeWait;

            if( this.polite && otherRestarted && ! this.isConnected && this.takeOtherAttempt( null ) ) return;

            void this.restart( false, why, this.restartCount > 0 );
        };

        this.restartTimer = window.setTimeout( run, wait );
        this.restartTimerRun = this.polite ? run : null;
    }

    // The other side's restart, arrived while this side was waiting to make
    // its own, taken as this side's attempt: counted, and watched on the same
    // deadline as a restart of its own. A spent budget or a hold is decided
    // the way it always was, by the restart this would otherwise have made.
    private takeOtherAttempt( giveUp: string | null ): boolean {
        if( this.closed || this.failed || this.held || this.restartCount >= MAX_RESTARTS ) return false;

        this.restartCount++;
        this.troubleAt = Date.now();
        this.trace( 'the other side restarted, this side answered and watches it (restart ' + this.restartCount + ' of ' + MAX_RESTARTS + ')' );
        this.watchAttempt( 'the other side\'s restart', giveUp );

        return true;
    }

    // Whether escalation is waiting for a restart to be negotiable again.
    get held(): boolean {
        return this.heldSince > 0;
    }

    // Told by the session on every stats tick and whenever either side's
    // presence changes. While this side's socket is down or answers nothing,
    // or the relay has said the other side's is gone, no offer can reach the
    // other side: a restart
    // made then counted as a failed attempt, and a network change of ten
    // seconds on one side ran the budget out and put the call in the room for
    // good. Held, nothing escalates; released, the ladder starts over.
    setSignalingHeld( held: boolean, why: string ): void {
        if( this.closed || this.failed ) return;

        if( ! held ){
            // Both sides can be reached: whatever held before is over, and
            // the next time one of them goes gets a hold of its own.
            this.holdSpent = false;

            if( this.heldSince > 0 ) this.releaseHold( why );

            return;
        }

        if( this.heldSince > 0 || this.holdSpent ) return;

        this.heldSince = Date.now();
        this.heldWhy = why;
        this.clearRestartTimers();
        this.trace( 'escalation held: ' + why );

        // Not for ever: a side that stays out of reach this long is not
        // coming back through the relay, and the old road — the room, or the
        // end of the call — is what is left. The hold is spent then, not
        // lifted for a moment: the session asks for it again on every stats
        // tick, and taken again it cancelled the restart the release had
        // just scheduled, so a side whose own socket stayed down sat on
        // "Reconnecting" for as long as the page stayed open, its camera and
        // microphone live.
        this.holdTimer = window.setTimeout( () => {
            this.holdTimer = null;

            if( this.heldSince === 0 ) return;

            this.holdSpent = true;
            this.releaseHold( 'still out of reach after ' + ( SIGNALING_HOLD_MAX / 1000 ) + 's, the hold is spent until both sides can be reached again' );
        }, SIGNALING_HOLD_MAX );
    }

    private releaseHold( why: string ): void {
        const heldFor = Date.now() - this.heldSince;

        this.heldSince = 0;
        this.heldWhy = '';

        if( this.holdTimer !== null ){
            window.clearTimeout( this.holdTimer );
            this.holdTimer = null;
        }

        // What was tried while the other side could not hear it says nothing
        // about the path, so the restarts are all there again — HOLD_REFRESHES
        // times until the connection has been healthy since. A socket that
        // stalls and answers again every few seconds is held and released as
        // often, and each release gave a dead call a whole new trial.
        const refresh = this.holdRefreshes < HOLD_REFRESHES;

        this.lastReleaseAt = Date.now();

        if( refresh ){
            this.holdRefreshes++;
            this.restartCount = 0;
        }

        this.trace( 'escalation released after ' + ( heldFor / 1000 ).toFixed( 1 ) + 's: ' + why + ( refresh ? '' : ', the restarts stay as they were: given back ' + HOLD_REFRESHES + ' times since the connection was last healthy' ) );

        if( this.closed || this.failed ) return;

        // A deadline that ran out during the hold waited for this (it ends
        // nothing while held), so one is armed again either way.
        if( ! this.everConnected && ( refresh || this.connectDeadline === null ) ){
            this.armConnectDeadline( refresh ? MAX_RESTARTS * RESTART_DEADLINE + 2000 : RESTART_DEADLINE );
        }

        if( ! this.isConnected ){
            this.scheduleRestart( 0, 'the other side can be reached again' );
        }
    }

    // The verdict on a silence: STALL_TIMEOUT with nothing arriving from a
    // peer that has something on. What it means depends on what the peer
    // itself says it did meanwhile — its RTCP sender reports travel over the
    // same transport, and the relay's pulse carries the same counts by
    // another road.
    // The verdict on a silence that began at `since`. Only samples taken
    // after it began count: a sender report says what was sent up to the
    // moment it was sent, and a pulse what was read up to PULSE_LAG before it
    // arrived, so the first sample of each after `since` is the baseline and
    // growth past it is sending during the silence. Two such samples are
    // needed either way; with fewer the verdict waits a tick, up to twice
    // STALL_TIMEOUT, after which a silence nobody can account for is treated
    // as a dead path. Returns whether a verdict was reached.
    private judgeSilence( now: number, since: number, counters: P2PCounters ): boolean {
        const quiet = ( now - since ) / 1000;
        const reports = this.remoteSamples.filter( ( sample ) => sample.reportAt >= since );
        const pulses = this.peerPulses.filter( ( pulse ) => pulse.at - PULSE_LAG >= since );
        const growth = ( first: { a: number; v: number } | undefined, last: { a: number; v: number } | undefined ) => first && last ? ( last.a - first.a ) + ( last.v - first.v ) : 0;
        const byReports = reports.length >= 2 ? growth( { a: reports[0].audio, v: reports[0].video }, { a: reports[ reports.length - 1 ].audio, v: reports[ reports.length - 1 ].video } ) : 0;
        const byPulses = pulses.length >= 2 ? growth( pulses[0].out, pulses[ pulses.length - 1 ].out ) : 0;
        const lastPulse = this.peerPulses[ this.peerPulses.length - 1 ];
        const peerAlive = ( counters.remoteAt > 0 && now - counters.remoteAt <= REMOTE_REPORT_AGE ) || ( !! lastPulse && now - lastPulse.at <= REMOTE_REPORT_AGE );

        if( byReports >= SILENCE_SENT_MIN || byPulses >= SILENCE_SENT_MIN ){
            this.trace( 'no inbound for ' + quiet.toFixed( 1 ) + 's while the peer sent ' + ( byReports >= SILENCE_SENT_MIN ? byReports + ' packets by its own reports' : byPulses + ' packets by the relay\'s pulses' ) + ' during it: the path is dead' );
            this.pathDead( 'nothing arrives while the peer sends' );

            return true;
        }

        if( reports.length >= 2 || pulses.length >= 2 ){
            // The transport is fine — the peer's word keeps coming — and it
            // sent nothing during the silence. That is its capture, and no
            // restart mends a microphone. It is told, and the call goes on.
            const source: 'microphone' | 'camera' = this.expectedVideo.size > 0 && counters.inVideo === 0 ? 'camera' : 'microphone';
            const last = this.lastSilentNotice.get( source ) ?? 0;

            const trickle = Math.max( byReports, byPulses );

            this.trace( 'no inbound for ' + quiet.toFixed( 1 ) + 's and the peer sent ' + ( trickle > 0 ? 'nothing but ' + trickle + ' padding packets' : 'nothing' ) + ' during it (' + ( reports.length >= 2 ? 'by its own reports' : 'by the relay\'s pulses' ) + '): its ' + source + ' stopped, not the path' );

            if( now - last >= SILENT_NOTICE_MIN ){
                this.lastSilentNotice.set( source, now );
                this.options.onPeerSilent( source );
            }

            return true;
        }

        if( ! peerAlive ){
            // Nothing at all, not even RTCP: the transport is gone whatever
            // ICE still thinks, and the browser's own `disconnected` is a
            // few seconds behind this.
            this.trace( 'no inbound for ' + quiet.toFixed( 1 ) + 's and no word from the peer at all: the transport is dead' );
            this.pathDead( 'nothing arrives, not even the peer\'s reports' );

            return true;
        }

        if( now - since >= STALL_TIMEOUT * 2 ){
            this.trace( 'no inbound for ' + quiet.toFixed( 1 ) + 's and the peer\'s word does not settle it (' + reports.length + ' reports, ' + pulses.length + ' pulses since): treating the path as dead' );
            this.pathDead( 'nothing arrives and the silence cannot be accounted for' );

            return true;
        }

        if( this.silenceNoted === 0 ){
            this.silenceNoted = now;
            this.trace( 'no inbound for ' + quiet.toFixed( 1 ) + 's, waiting for the peer\'s word on it (' + reports.length + ' reports, ' + pulses.length + ' pulses since)' );
        }

        return false;
    }

    // A dead path is restarted over the relay alone, with fresh credentials,
    // until the restarts run out, and then it is the room. An attempt in
    // flight is judged by its own deadline. Only the impolite side restarts
    // at once: the polite one switches to the relay and gives the offer a
    // moment to arrive, restarting itself only if none does, so the two do
    // not restart into each other — and an offer that did arrive is this
    // side's attempt too, watched on the same deadline.
    private pathDead( why: string ): void {
        if( this.closed || this.failed ) return;

        if( this.held ){
            this.trace( 'the path looks dead (' + why + '), and no restart can be negotiated now: ' + this.heldWhy );
            return;
        }

        if( this.restarting || this.restartDeadline !== null || this.restartTimer !== null ) return;

        this.troubleAt = Date.now();

        if( this.restartCount >= MAX_RESTARTS ){
            this.fail( 'path_dead', why + ', after ' + this.restartCount + ' restarts over the relay' );
            return;
        }

        if( ! this.polite ){
            void this.restart( true, why, true, 'path_dead' );
            return;
        }

        const startedAt = Date.now();

        void this.useRelayOnly();

        const run = () => {
            this.restartTimer = null;
            this.restartTimerRun = null;

            if( this.closed || this.failed || this.held ) return;

            if( this.lastOfferAt >= startedAt ){
                this.restartCount++;
                this.trace( 'the other side restarted over the relay, this side answered (restart ' + this.restartCount + ' of ' + MAX_RESTARTS + ')' );
                this.watchAttempt( 'the other side\'s restart', 'path_dead' );
                return;
            }

            void this.restart( true, why + ', no restart came from the other side', true, 'path_dead' );
        };

        this.restartTimer = window.setTimeout( run, this.politeWait() );
        this.restartTimerRun = run;
    }

    // The deadline an attempt has to bring the media back. A connection
    // still down is restarted again over the relay alone, and so is one that
    // came back carrying nothing; the restarts running out is the room. On
    // the polite side an offer that arrived after the answer the attempt's
    // checks counted from is the other side's next attempt, begun at its own
    // earlier deadline, and it is watched in turn rather than restarted over;
    // with none yet, the polite side waits for it (awaitOtherAttempt), since
    // the two deadlines run out at about the same moment and the impolite
    // side restarts at once. An offer that crossed this side's own restart,
    // and was answered in its place, is the same attempt, not a next one: it
    // was counted as one, and a polite side that crossed once ran its budget
    // out an attempt early.
    private watchAttempt( what: string, giveUp: string | null ): void {
        if( this.restartDeadline !== null ) window.clearTimeout( this.restartDeadline );

        const startedAt = Date.now();
        const inboundThen = this.inboundPackets;
        let extended = false;

        const judge = () => {
            this.restartDeadline = null;

            if( this.closed || this.failed || this.held ) return;

            const down = ! this.isConnected;
            const empty = ! down && this.expectInbound && this.inboundPackets === inboundThen;

            // A connection still down gets RESTART_DEADLINE of checks from the
            // attempt's own answer: over a slow trip the answer comes seconds
            // after the offer, and the deadline used to run out on checks
            // that had barely begun. No answer by ANSWER_WAIT more is the
            // attempt failed.
            // (An attempt this side answered was answered as it began.)
            const answeredAt = this.pc.signalingState === 'stable' && ! this.waitingOffer ? Math.max( this.stableAt, startedAt ) : 0;

            if( down ){
                const now = Date.now();
                const left = answeredAt ? RESTART_DEADLINE - ( now - answeredAt ) : startedAt + RESTART_DEADLINE + ANSWER_WAIT - now;

                if( left > 250 ){
                    if( ! extended ){
                        extended = true;
                        this.trace( what + ( answeredAt ? ' was answered ' + ( answeredAt - startedAt ) + 'ms after it began: its checks get ' + RESTART_DEADLINE + 'ms from the answer' : ' has no answer yet: waiting up to ' + ANSWER_WAIT + 'ms more' ) );
                    }

                    this.restartDeadline = window.setTimeout( judge, left );
                    return;
                }
            }

            if( ! down && ! empty ){
                this.trace( what + ' brought the media back in ' + ( Date.now() - startedAt ) + 'ms' );
                this.liftRelayOnly( what + ' brought the media back' );
                return;
            }

            const failedWhy = down
                ? what + ' did not connect in ' + RESTART_DEADLINE + 'ms' + ( answeredAt ? ' from its answer' : ', and was never answered' )
                : what + ' connected and brought nothing in ' + RESTART_DEADLINE + 'ms';

            // (With the restarts run out there is nothing to wait for: the
            // restart below gives the call up. Nor with the hold spent: no
            // restart of the other side's can arrive.)
            if( this.polite ){
                if( this.lastOfferAt > ( answeredAt || startedAt ) && this.takeOtherAttempt( down ? giveUp : 'path_dead' ) ) return;

                if( this.restartCount < MAX_RESTARTS && ! this.holdSpent ){
                    this.awaitOtherAttempt( failedWhy, giveUp );
                    return;
                }
            }

            if( down ){
                void this.restart( false, failedWhy, true, giveUp );
            } else {
                void this.restart( true, failedWhy, true, 'path_dead' );
            }
        };

        this.restartDeadline = window.setTimeout( judge, RESTART_DEADLINE );
    }

    // The polite side's attempt is over and the media is not back: the
    // other side's next restart is due about now, so it is given politeWait
    // to arrive and taken as this side's attempt if it does. Only if none
    // does is the restart this side's own.
    private awaitOtherAttempt( why: string, giveUp: string | null ): void {
        if( this.restartTimer !== null ) window.clearTimeout( this.restartTimer );

        const waitFrom = Date.now();
        const wait = this.politeWait();
        const inboundThen = this.inboundPackets;

        this.trace( why + ': waiting up to ' + wait + 'ms for the other side\'s next restart' );

        const run = () => {
            this.restartTimer = null;
            this.restartTimerRun = null;

            if( this.closed || this.failed || this.held || this.restarting || this.restartDeadline !== null ) return;

            const down = ! this.isConnected;

            if( ! down && ( ! this.expectInbound || this.inboundPackets !== inboundThen ) ){
                this.trace( 'the media came back while this side waited for the other side\'s restart' );
                this.liftRelayOnly( 'the media came back' );
                return;
            }

            if( this.lastOfferAt >= waitFrom && this.takeOtherAttempt( down ? giveUp : 'path_dead' ) ) return;

            if( down ){
                void this.restart( false, why + ', and no restart came from the other side', true, giveUp );
            } else {
                void this.restart( true, why + ', and no restart came from the other side', true, 'path_dead' );
            }
        };

        this.restartTimer = window.setTimeout( run, wait );
        this.restartTimerRun = run;
    }

    // A restart of the other side's arrived while the polite side waited for
    // one: the wait ends now, so the attempt's deadline counts from this very
    // answer rather than from the end of the wait.
    private endRestartWait(): void {
        const run = this.restartTimerRun;

        if( this.restartTimer === null || ! run ) return;

        window.clearTimeout( this.restartTimer );
        run();
    }

    // The call's own ICE policy, back on the polite side once a relay-only
    // attempt of its is over: the attempt brought the media back, or the
    // restarts came back. A restart puts the policy each attempt needs in
    // place itself, but the polite side seldom makes one — it answers the
    // other side's and counts them — so one relay-only attempt left it on the
    // relay alone for the rest of the call, and every later restart the other
    // side made found no direct path on this end to come back to.
    private liftRelayOnly( why: string ): void {
        if( ! this.relayOnlyOwed || this.closed ) return;

        this.relayOnlyOwed = false;

        if( this.options.iceTransportPolicy === 'relay' ) return;

        const next: RTCConfiguration = { ...this.pc.getConfiguration(), iceTransportPolicy: this.options.iceTransportPolicy };

        try {
            this.pc.setConfiguration( next );
        } catch (e) {
            try {
                this.pc.setConfiguration( { ...next, iceServers: withoutTransportQuery( next.iceServers ?? [] ) } );
            } catch (again) {
                this.warn( 'could not go back to the call\'s own ICE policy', again );
                return;
            }
        }

        this.trace( 'back to the call\'s own ICE policy (' + this.options.iceTransportPolicy + '): ' + why );
    }

    // Relay candidates only, with credentials fresh enough to allocate on.
    private async useRelayOnly(): Promise<void> {
        const servers = await this.freshIceServers();

        if( this.closed ) return;

        try {
            const config = this.pc.getConfiguration();

            this.pc.setConfiguration( { ...config, iceServers: servers.length > 0 ? servers : config.iceServers, iceTransportPolicy: 'relay' } );
        } catch (e) {
            try {
                const config = this.pc.getConfiguration();

                this.pc.setConfiguration( { ...config, iceServers: withoutTransportQuery( servers ), iceTransportPolicy: 'relay' } );
            } catch (again) {
                this.warn( 'could not switch to relay only', again );
                return;
            }
        }

        this.relayOnlyOwed = this.polite;
    }

    // Fresh credentials inside a short budget, or none, and the connection
    // goes on with the ones it holds: a restart is the quick way out and must
    // not sit on a slow reply. The session keeps the budget, so the renewal
    // it schedules always counts from credentials this side was handed.
    private async freshIceServers(): Promise<IceServer[]> {
        try {
            return await this.options.refreshIceServers();
        } catch (e) {
            return [];
        }
    }

    // One attempt to bring the media back. `force` restarts a connection ICE
    // still calls connected, which is what a dead path is; `relay` takes it
    // over the relay alone, and otherwise it goes out on every candidate the
    // call was set up with, the relay's among them; `giveUp` is the reason
    // handed on once the restarts have run out. One at a time: two restarts
    // in flight each counted and each armed a deadline, and the second undid
    // the first.
    async restart( force = false, why = 'asked', relay = false, giveUp: string | null = null ): Promise<void> {
        if( this.closed || this.failed || ( this.isConnected && ! force ) || this.restarting ) return;

        if( this.held ){
            this.trace( 'restart (' + why + ') waits: ' + this.heldWhy );
            return;
        }

        this.troubleAt = Date.now();

        if( this.restartCount >= MAX_RESTARTS ){
            this.fail( giveUp ?? ( this.everConnected ? 'ice_lost' : 'ice_failed' ), why + ', ' + this.restartCount + ' restarts did not bring the media back' );
            return;
        }

        this.restarting = true;
        this.restartCount++;
        this.restartsTotal++;

        try {
            const servers = await this.freshIceServers();

            if( this.closed ) return;

            const config = this.pc.getConfiguration();
            // Back to the call's own policy when this one is not over the
            // relay alone: a restart that went relay-only used to leave the
            // connection so for the rest of the call.
            const next: RTCConfiguration = { ...config, iceServers: servers.length > 0 ? servers : config.iceServers, iceTransportPolicy: relay ? 'relay' : this.options.iceTransportPolicy };

            try {
                this.pc.setConfiguration( next );
            } catch (e) {
                try {
                    this.pc.setConfiguration( { ...next, iceServers: withoutTransportQuery( next.iceServers ?? [] ) } );
                } catch (again) {
                    this.warn( 'could not apply ice servers for the restart', again );
                }
            }

            // The polite side on the relay alone owes the call's own policy
            // back once this attempt is over; any other attempt has just put
            // it back.
            this.relayOnlyOwed = this.polite && relay;

            this.trace( 'ice restart #' + this.restartsTotal + ' (' + why + '), ' + this.restartCount + ' of ' + MAX_RESTARTS + ( relay ? ' over the relay alone' : ' on every candidate' ) + ' servers=' + ( servers.length > 0 ? 'fresh' : 'held' ) );

            await this.restartIceNow();
        } finally {
            this.restarting = false;
        }

        if( this.closed ) return;

        this.watchAttempt( 'restart #' + this.restartsTotal, giveUp );
    }

    // A restart takes its turn with the signals from the other side, so it
    // never lands while an offer of theirs is being answered: the answer
    // would carry the new credentials (`restartPending`).
    private restartIceNow(): Promise<void> {
        const run = () => this.requestIceRestart().catch( ( e ) => {
            if( ! this.closed ) this.warn( 'ice restart failed', e );
        } );

        this.signalChain = this.signalChain.then( run, run );

        return this.signalChain;
    }

    // An answer this side's browser will not take leaves it holding its own
    // offer, where no later negotiation can begin and the other side's
    // candidates name credentials it never applied: Firefox refusing an
    // answer that changed ICE credentials stopped a call's media for good
    // (31 Oct 2026). The offer is rolled back and ICE restarted, and the
    // answer to a restart may carry any credentials. Twice at most until an
    // answer applies, so two sides that cannot agree do not go on forever.
    // Runs inside its turn in the signal chain, so it restarts directly.
    private async recoverRefusedAnswer(): Promise<void> {
        if( this.closed || this.pc.signalingState !== 'have-local-offer' ) return;

        if( this.answerRecoveries >= ANSWER_RECOVERIES ){
            this.trace( 'the answer was refused again, ' + ANSWER_RECOVERIES + ' recoveries since the last one that applied: left to the attempt\'s deadline' );
            return;
        }

        this.answerRecoveries++;

        try {
            await this.pc.setLocalDescription( { type: 'rollback' } );
        } catch (e) {
            this.warn( 'could not roll back the offer whose answer was refused', e );
            return;
        }

        if( this.closed ) return;

        this.trace( 'the answer was refused: this side\'s offer rolled back, ICE restarted so the next answer may carry new credentials' );

        await this.requestIceRestart();
    }

    private async requestIceRestart(): Promise<void> {
        if( this.closed ) return;

        if( typeof this.pc.restartIce === 'function' ){
            this.restartPending = true;
            this.restartPendingAt = Date.now();
            this.pc.restartIce();
            return;
        }

        try {
            this.makingOffer = true;
            const offer = await this.pc.createOffer( { iceRestart: true } );
            await this.pc.setLocalDescription( offer );

            if( this.pc.localDescription ){
                this.options.send( { kind: 'sdp', description: this.outgoing( this.pc.localDescription ), mids: this.midMap() } );
            }
        } catch (e) {
            this.warn( 'ice restart failed', e );
        } finally {
            this.makingOffer = false;
        }
    }

    // New TURN credentials, before the ones the connection holds run out. An
    // allocation is refreshed with the credentials it was made with, and the
    // TURN server refuses those once they have expired, so a call relayed for
    // longer than their life (six hours by default) lost its relay mid-call.
    // Every later restart takes the new ones. A path that runs through this
    // side's own relay candidate is moved onto fresh allocations now, while
    // the old one still carries it, and that restart is not an attempt: it
    // counts as none. The polite side waits a little, so two relayed sides do
    // not offer into each other, and an offer from the other side meanwhile
    // has renewed this side's allocations already.
    renewRelay( servers: IceServer[] ): void {
        if( this.closed || this.failed || servers.length === 0 ) return;

        try {
            this.pc.setConfiguration( { ...this.pc.getConfiguration(), iceServers: servers } );
        } catch (e) {
            try {
                this.pc.setConfiguration( { ...this.pc.getConfiguration(), iceServers: withoutTransportQuery( servers ) } );
            } catch (again) {
                this.warn( 'could not apply the renewed ice servers', again );
                return;
            }
        }

        const relayed = this.stats.candidatePair?.local === 'relay';

        this.trace( 'relay credentials renewed' + ( relayed ? ', moving this side\'s relay onto fresh allocations' : '' ) );

        if( ! relayed ) return;

        const startedAt = Date.now();

        window.setTimeout( () => {
            if( this.closed || this.failed || this.held || this.restarting || ! this.isConnected ) return;

            if( this.lastOfferAt >= startedAt ){
                this.trace( 'the other side restarted meanwhile, which moved this side\'s relay too' );
                return;
            }

            this.restartsTotal++;
            this.trace( 'ice restart #' + this.restartsTotal + ' (the relay credentials are about to run out), not counted as an attempt' );
            void this.restartIceNow();
        }, this.polite ? RENEW_POLITE_DELAY : 0 );
    }

    // The receive hold at a stats pass (receive-hold.ts): the look goes to
    // the ladder while a picture is being watched (connected, one expected,
    // frames moving or freezing, the page in sight), a step it takes goes to
    // the trace, and every receiver is held as the ladder says — checked
    // every pass, so a receiver the peer gained since, a polite side's
    // adopted section or a renegotiated one, is held as well.
    private reviewReceiveHold( look: { freezes: number; frozenMs: number; lost: number; nacks: number; decoded: number; jitterMs: number } ): void {
        if( this.closed || ! this.isConnected || receiveHoldOff() ) return;

        const now = Date.now();
        const visible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
        const watching = visible && this.expectedVideo.size > 0 && ( look.decoded > 0 || look.freezes > 0 );
        const change = this.receiveHold.look( { at: now, watching, freezes: look.freezes, frozenMs: look.frozenMs, lost: look.lost, nacks: look.nacks, jitterMs: look.jitterMs } );

        if( change ){
            this.trace( 'receive hold ' + change.from + ' -> ' + change.to + 'ms, sound ' + soundHold( change.to ) + 'ms: ' + ( change.up
                ? ( change.freezes ?? 0 ) + ' freezes (' + ( ( change.frozenMs ?? 0 ) / 1000 ).toFixed( 1 ) + 's) with ' + ( change.lost ?? 0 ) + ' lost, ' + ( change.nacks ?? 0 ) + ' asked again, jitter up to ' + Math.round( change.jitterMs ?? 0 ) + 'ms'
                : Math.round( ( change.cleanMs ?? 0 ) / 1000 ) + 's without trouble' ) );
        }

        this.applyReceiveHold( this.receiveHold.ms );
    }

    // Sound is held only beside a picture it must keep up with: with the
    // other side's camera and screen off, or an audio call, it plays as the
    // browser would (null).
    private applyReceiveHold( pictureMs: number ): void {
        let held = false;
        const sound = this.expectedVideo.size > 0 ? soundHold( pictureMs ) : null;

        for( const [ source, transceiver ] of this.transceivers.entries() ){
            const receiver = transceiver.receiver as RTCRtpReceiver & { jitterBufferTarget?: number | null };

            if( ! ( 'jitterBufferTarget' in receiver ) ) continue;

            const target = SOURCE_KIND[ source ] === 'video' ? pictureMs : sound;

            held = true;

            if( receiver.jitterBufferTarget === target ) continue;

            try {
                receiver.jitterBufferTarget = target;
            } catch (e) {}
        }

        if( held && this.holdApplied === -1 ){
            this.trace( 'receive hold: pictures ' + pictureMs + 'ms, sound ' + soundHold( pictureMs ) + 'ms' );
        }

        if( held ) this.holdApplied = pictureMs;
    }

    // A local capture can change size on its own: a shared window being
    // resized, or a browser switching the shared surface. The scale in the
    // encoding was worked out from the old size, so it is redone when the
    // capture no longer matches.
    private reviewLocalSizes(): void {
        // A peer that sends no view hints must still get the default size.
        if( this.sharePreviewAt !== null ){
            const age = Date.now() - this.sharePreviewAt;
            if( age < 0 || age >= STATS_INTERVAL ){
                this.sharePreviewAt = null;
                this.applyWanted( 'screen_share' );
            }
        }
        for( const [ source, transceiver ] of this.transceivers.entries() ){
            if( SOURCE_KIND[ source ] !== 'video' ) continue;

            const retry = this.videoShapeRefused.get( source );
            if( retry ){
                const elapsed = Date.now() - retry.at;
                if( elapsed < 0 || elapsed >= retry.wait ) this.applyWanted( source );
                continue;
            }

            const track = transceiver.sender.track;
            const shaped = this.shapedFrom.get( source );

            if( ! track || shaped === undefined ) continue;

            if( trackHeight( track ) !== shaped ) this.applyWanted( source );
        }
    }

    // A codec that negotiated and then carried nothing. The two sides of it
    // look alike in the statistics and neither shows up anywhere else: a
    // receiver taking packets that no frame ever comes out of, and a sender
    // handing frames to an encoder that emits none. Both mean the call is
    // running on something this device cannot actually do, and both are only
    // visible from the end it is happening at.
    private reviewCodecs( report: RTCStatsReport, byId: Map<string, any> ): void {
        const now = Date.now();

        // Nothing is encoded or decoded before the connection is up, whatever
        // the codec, so no verdict comes before it has been up a stats tick;
        // the clocks run as before. A callee whose caller heard the relay
        // late (bm_p2p_lag, 30 Oct 2026) wrote off H264 and then VP9 while
        // the two were still connecting, and each write-off's offer crossed
        // the caller's restart. Clocks that started at the connection moved a
        // real write-off seconds later, onto an ICE restart the other side
        // was making: Chrome answered its offer with new ICE credentials,
        // which Firefox refuses.
        const judging = this.isConnected && this.connectedAt > 0 && now - this.connectedAt >= STATS_INTERVAL;

        const watch = ( key: string, dead: boolean, ready: boolean, grace: number ): boolean => {
            if( ! dead ){
                this.codecWatch.delete( key );

                return false;
            }

            if( ! ready ) return false;

            const since = this.codecWatch.get( key );

            if( since === undefined ){
                this.codecWatch.set( key, now );

                return false;
            }

            return judging && now - since > grace;
        };

        // Whether anything is actually arriving for this sender to encode.
        //
        // `media-source.frames` answers that, but only where the browser links
        // the source to the sender: Firefox publishes the source and never
        // points at it from `outbound-rtp`, so the sending half went unwatched
        // on the browser whose encoder is the likeliest of the three to need
        // it — measured 11 Sep 2026, a Firefox without the OpenH264 plugin
        // took 180 camera frames, encoded none of them, and nothing noticed.
        //
        // Guessing the link back from the report does not work: a call always
        // carries a warm screen-share transceiver holding no track, which has
        // no source and never encodes a frame, so lending it the camera's
        // count writes off every codec the moment the camera starts. The
        // transceiver behind each `mid` can be asked directly instead, and it
        // knows what the stats only imply — a live, unmuted track is feeding
        // this m-section, so frames are arriving.
        const feeding = new Map<string, boolean>();

        for( const transceiver of this.pc.getTransceivers() ){
            const track = transceiver.sender.track;

            if( transceiver.mid === null ) continue;

            feeding.set( transceiver.mid, !! track && track.kind === 'video' && track.readyState === 'live' && ! track.muted );
        }

        report.forEach( ( entry: any ) => {
            if( entry.kind !== 'video' ) return;

            const codec = entry.codecId ? byId.get( entry.codecId ) : null;
            const family = codec && typeof codec.mimeType === 'string' ? familyOf( codec ) : null;

            if( ! family ) return;

            if( entry.type === 'inbound-rtp' ){
                const frames = Number( entry.framesReceived ?? 0 );
                const decoded = Number( entry.framesDecoded ?? 0 );
                const gaveUp = typeof entry.decoderImplementation === 'string' && DEAD_DECODER.test( entry.decoderImplementation );

                if( decoded === 0 && frames > 0 && gaveUp ){
                    this.onCodecBroken( family, 'dec' );

                    return;
                }

                // Keyed by family as well as stream, so the clock measures how
                // long *this family* has been failing rather than how long the
                // stream has. A stream's reported codec moves about while a
                // call is settling — Safari wrote off H265 on a call whose
                // answer never contained H265 and which ran H264 both ways at
                // 1080p, because the clock started on one codec and expired on
                // another. Losing H265 that way is not cosmetic: it persists,
                // so one call with an Android peer would quietly cost Safari
                // the best codec it has for every later call.
                if( watch( 'dec:' + entry.id + ':' + family, decoded === 0, frames >= CODEC_DECODE_FRAMES, CODEC_DECODE_GRACE ) ){
                    this.onCodecBroken( family, 'dec' );
                }

                return;
            }

            if( entry.type !== 'outbound-rtp' || entry.active === false ) return;

            const source = entry.mediaSourceId ? byId.get( entry.mediaSourceId ) : null;
            const produced = source ? Number( source.frames ?? NaN ) : NaN;

            // The frame count where the browser gives one, the transceiver's
            // own track where it does not. With neither, nothing vouches that
            // there is anything to encode, so `watch` never starts a clock on
            // this sender and it stays unwatched — which is what a warm
            // screen-share section with no track should get.
            const counted = Number.isFinite( produced );
            const ready = counted ? produced >= CODEC_ENCODE_FRAMES : feeding.get( entry.mid ) === true;

            const encoded = Number( entry.framesEncoded ?? 0 );
            const key = 'enc:' + entry.id + ':' + family;

            if( watch( key, encoded === 0, ready, counted ? CODEC_ENCODE_GRACE : CODEC_ENCODE_SLOW_GRACE ) ){
                const limit = typeof entry.qualityLimitationReason === 'string' ? entry.qualityLimitationReason : '?';
                const target = reportedTarget( entry );

                if( encoderStarved( limit, target ) ){
                    // Judged again from the start, once it has something to
                    // spend and still encodes nothing.
                    this.codecWatch.delete( key );
                    this.noteStarved( family, encoderLimit( limit, target ) );
                } else {
                    this.onCodecBroken( family, 'enc', encoderLimit( limit, target ) );
                }
            }
        } );
    }

    private noteStarved( family: string, why: string ): void {
        const now = Date.now();

        if( now - ( this.starvedNotedAt.get( family ) ?? 0 ) < STARVED_NOTE_EVERY ) return;

        this.starvedNotedAt.set( family, now );
        this.trace( family.replace( 'video/', '' ) + ' encodes nothing, but its encoder is starved (' + why + '): not written off' );
    }

    private onCodecBroken( family: string, direction: CodecDirection, why = '' ): void {
        const key = family + ':' + direction;

        if( this.closed || this.brokenCodecs.has( key ) ) return;

        this.brokenCodecs.add( key );

        this.warn( family + ' negotiated but ' + ( direction === 'dec' ? 'decoded no frame' : 'encoded no frame' ) + ( why ? ' (' + why + ')' : '' ) + ', dropping it' );

        this.options.onCodecBroken( family, direction );
    }

    // Keep the current limits. Neither a frozen Chrome estimate while ICE is
    // down nor counters spanning a handover can tell us how the new path fits.
    private interruptSending(): void {
        this.widePasses = 0;
        this.interruptShare();
        this.micCeiling.interrupt();
        this.pictureSize.interrupt();
        this.lastOutbound.clear();
        this.lastOutboundAt = 0;
    }

    private interruptShare(): void {
        this.shareClearAt = null;
        this.shareFitsAt = null;
    }

    // Whether a shared screen sent a picture since the last tick. With nothing
    // to compare, right after a change of path, any it ever sent counts, but
    // only while it has a track: a share that ended keeps its count.
    private screenSending( screen: OutboundVideo | undefined ): boolean {
        return !! screen && !! this.transceivers.get( 'screen_share' )?.sender.track
            && screen.encoded > ( this.lastOutbound.get( 'screen_share' )?.encoded ?? 0 );
    }

    // The microphone's ceiling on a slow upload (mic-ceiling.ts), from this
    // tick's estimate and whether any video went out since the last.
    private reviewMicCeiling( now: number, estimate: number | null, outbound: Map<P2PSource, OutboundVideo>, reducedShare: boolean, voice?: VoiceSample ): void {
        const videoSending = Array.from( outbound.entries() ).some( ( [ source, stream ] ) => stream.encoded > ( this.lastOutbound.get( source )?.encoded ?? 0 ) );

        // Beside a picture that suffers on a line this narrow, the microphone
        // comes down at once: at 64 it takes most of what there is.
        const flow = this.cameraFlow( now, outbound );
        const squeezed = estimate !== null && estimate < MIC_SQUEEZED_BELOW && !! flow && pictureSuffers( flow );

        // Zero encodes can be the worst squeeze. A paused camera asks for
        // no frames, so it still leaves the microphone alone.
        const starved = squeezed && ( flow?.produced ?? 0 ) > 0;
        if( ! this.micCeiling.review( now, estimate, videoSending || starved || reducedShare, squeezed || reducedShare ? 0 : undefined, voice ) ) return;

        this.trace( 'microphone ceiling ' + kbps( this.micCeiling.bitrate ) + ': bwe out=' + kbps( estimate ) + ( videoSending ? '' : ', no video going out' ) );
        this.applyWanted( 'microphone' );
    }

    // What the camera put out since the last tick; null with nothing to
    // compare, or where the browser says it isn't the upload that limits it:
    // a slow phone drops half its frames on any line.
    private cameraFlow( now: number, outbound: Map<P2PSource, OutboundVideo> ): PictureFlow | null {
        const camera = outbound.get( 'camera' );
        const before = this.lastOutbound.get( 'camera' );

        if( ! camera || ! before || camera.encoded < before.encoded || ! this.transceivers.get( 'camera' )?.sender.track ) return null;
        // Chrome often reports 'none' once our smaller picture fits. A good
        // reading then counts towards growing again, never towards a cut.
        const recovering = this.pictureSize.lines > 0 && camera.limit === 'none';
        if( ! recovering && camera.limit !== 'bandwidth' && camera.limit !== '?' ) return null;

        const packets = camera.packets - before.packets;

        const flow = {
            produced: framesAsked( camera.produced !== null && before.produced !== null ? camera.produced - before.produced : null, this.cameraRate, now - this.lastOutboundAt ),
            encoded: camera.encoded - before.encoded,
            waitMs: camera.waited !== null && before.waited !== null && packets > 0 ? 1000 * ( camera.waited - before.waited ) / packets : null
        };

        return recovering && ( ! flow.encoded || ( flow.produced !== null && flow.produced <= 0 ) || pictureSuffers( flow ) ) ? null : flow;
    }

    // A tab can replace the camera before even the first two-second stats
    // tick. A full-size keyframe then took 16–21 s to clear a 220 kbps link.
    // The camera's cumulative queue is useful only at the start of the call.
    private async startScreenSmall( track: MediaStreamTrack ): Promise<'reduced' | 'preview' | false> {
        const age = Date.now() - this.connectStartedAt;
        const mid = this.transceivers.get( 'camera' )?.mid;
        if( age < 0 || age > SCREEN_START_WINDOW || mid == null || this.restarting || this.restartPending ) return false;
        const connectedAt = this.connectedAt;

        let timer: number | undefined;
        try {
            const settings = track.getSettings();
            if( settings.displaySurface !== 'browser' || ! settings.height || settings.height < 720 ) return false;

            // Never hold up sharing for a missing report. Do not feed this
            // extra reading into the regular rate and recovery counters.
            const report = await Promise.race( [
                this.pc.getStats(),
                new Promise<null>( resolve => { timer = window.setTimeout( () => resolve( null ), 100 ); } )
            ] );
            // A restart during setup can finish before any camera traffic.
            // Check the current path, discarding a read across a handover.
            if( ! report || this.connectedAt !== connectedAt || this.restarting || this.restartPending ) return false;
            const pair = selectedPair( report );
            const estimate = pair?.availableOutgoingBitrate;
            if( ! pair?.id || ( this.lastOutboundAt >= connectedAt && this.uploadPair && pair.id !== this.uploadPair )
                || ! Number.isFinite( estimate ) || estimate <= 0 || estimate >= SCREEN_PREVIEW_BELOW ) return false;

            // Chrome can still show an ICE check in progress on the selected
            // path. Count it only after payload has travelled both ways.
            if( pair.state !== 'succeeded' && !( pair.state === 'in-progress' && pair.bytesSent > 0 && pair.bytesReceived > 0 ) ) return false;

            // At 450–600 kbps the camera could fit yet repeated large
            // keyframes froze a new tab for up to 18 s. Limit the preview
            // until the viewer asks for a size. To hold the smaller size,
            // require a full frame of queueing on a still narrower path.
            let measured = false, queued = false;
            report.forEach( ( s: any ) => {
                if( s.type === 'outbound-rtp' && s.kind === 'video' && s.mid === mid
                    && ( s.qualityLimitationReason === 'bandwidth' || s.qualityLimitationReason === 'none' )
                    && s.framesEncoded > 0 && s.packetsSent >= 10 && Number.isFinite( s.totalPacketSendDelay ) && s.totalPacketSendDelay >= 0 ){
                    measured = true;
                    if( s.totalPacketSendDelay / s.packetsSent >= 1 / SCREEN_FRAMERATE ) queued = true;
                }
            } );
            if( queued && estimate < SCREEN_SQUEEZED_BELOW ) return 'reduced';
            return measured ? 'preview' : false;
        } catch (e) {
            return false;
        } finally {
            if( timer !== undefined ) window.clearTimeout( timer );
        }
    }

    // A nearly stopped share can keep sending the same large frame for
    // seconds. Leave the bitrate, frame rate and the relay's limit in place
    // so that small frames can still tell us when the path has room again.
    // Return whether the microphone needs to give this share room now.
    private reviewShareSize( now: number, estimate: number | null, outbound: Map<P2PSource, OutboundVideo> ): boolean {
        const track = this.transceivers.get( 'screen_share' )?.sender.track;
        const screen = outbound.get( 'screen_share' );
        const before = this.lastOutbound.get( 'screen_share' );
        const elapsed = now - this.lastOutboundAt;
        if( ! track || track.enabled === false || track.readyState === 'ended' || track.muted
            || this.wanted.get( 'screen_share' ) === 0 || ! screen || ! before || screen.family !== before.family
            || estimate === null || ! Number.isFinite( estimate ) || estimate <= 0 || elapsed < STATS_INTERVAL / 2 || elapsed > 2 * STATS_INTERVAL
            || screen.encoded < before.encoded || screen.packets < before.packets || screen.waited === null || before.waited === null || screen.waited < before.waited ){
            this.interruptShare();
            return false;
        }

        const packets = screen.packets - before.packets;
        const wait = packets ? ( screen.waited - before.waited ) / packets : null;
        const frames = screen.encoded - before.encoded;
        const made = screen.produced !== null && before.produced !== null ? screen.produced - before.produced : null;
        if( this.smallShare ){
            const measured = screen.limit === 'none' || screen.limit === 'bandwidth';
            const clear = measured && frames > 0 && wait !== null && wait < SCREEN_QUEUED_S;
            // A slide nobody changes has no new frames: that is no trouble,
            // and a try waits for the next frame.
            const still = measured && ! frames && made !== null && made <= 0;

            if( estimate < SCREEN_SQUEEZED_BELOW || ( ! clear && ! still ) ) this.shareFitsAt = null;
            else if( clear && this.shareFitsAt === null ) this.shareFitsAt = now;

            if( ! clear || this.shareFitsAt === null || now - this.shareFitsAt < this.shareRetryWait ){
                // Two fresh readings with a moving encoder. A missing report,
                // a CPU limit or another jam starts the wait over.
                if( estimate < MIC_BACK_AT || ! clear ){
                    this.shareClearAt = null;
                    // Keep protecting an active share if the smaller encoder
                    // still drops every captured frame. Silence alone cannot
                    // tell a paused presentation from an overloaded link.
                    return ! frames && ( made ?? 0 ) > 0 && screen.limit === 'bandwidth' && estimate < SCREEN_SQUEEZED_BELOW;
                }
                if( this.shareClearAt === null ){
                    this.shareClearAt = now;
                    return false;
                }
                if( now - this.shareClearAt < STATS_INTERVAL * 0.9 ) return false;
            }
        } else {
            if( estimate >= SCREEN_SQUEEZED_BELOW || screen.limit !== 'bandwidth' || trackHeight( track ) <= SCREEN_SQUEEZED_HEIGHT ) return false;
            // A paused presentation can produce no new pictures while its last large frame drains.
            if( made !== null && made <= 0 ) return false;
            const rate = ( this.wanted.get( 'screen_share' ) ?? Infinity ) <= SCREEN_SMALL_HEIGHT ? SCREEN_SMALL_FRAMERATE : SCREEN_FRAMERATE;
            const asked = framesAsked( made, rate, elapsed );
            if( !( ( wait !== null && wait >= SCREEN_QUEUED_S ) || ( asked !== null && frames < asked / 2 ) ) ) return false;
            // A slide change can queue one large frame among many small
            // updates. Keep the text sharp while the encoder still makes
            // three frames per second at a modest packet cost. A stall
            // or a run of expensive frames needs the smaller picture.
            if( frames * 1000 >= 3 * elapsed && packets > 0 && packets <= 12 * frames ) return false;
        }

        this.smallShare = ! this.smallShare;
        this.interruptShare();
        if( this.smallShare ){
            const relapsed = this.shareLiftedAt !== null && now - this.shareLiftedAt <= SCREEN_RELAPSE_MS;
            this.shareRetryWait = relapsed ? Math.min( 2 * this.shareRetryWait, SCREEN_RETRY_MAX_MS ) : SCREEN_RETRY_MS;
            this.shareLiftedAt = null;
        } else {
            this.shareLiftedAt = now;
        }
        this.trace( 'screen ' + ( this.smallShare ? 'reduced' : 'restored' ) + ': bwe out=' + kbps( estimate ) );
        this.applyWanted( 'screen_share' );
        return this.smallShare;
    }

    // The camera's size on an upload that can't carry it (picture-size.ts).
    // Not beside a shared screen, which the estimate is then mostly for: the
    // browser shares the line out between the two, and a camera made small
    // before would stay so for as long as the screen is shared.
    private reviewPictureSize( now: number, estimate: number | null, outbound: Map<P2PSource, OutboundVideo> ): void {
        const camera = outbound.get( 'camera' );
        const flow = this.cameraFlow( now, outbound );

        if( ! this.transceivers.get( 'camera' )?.sender.track || this.screenSending( outbound.get( 'screen_share' ) ) ){
            this.pictureSize.reset();

            if( this.pictureShrink > 1 ){
                this.pictureShrink = 1;
                this.applyWanted( 'camera' );
            }

            return;
        }

        if( ! camera || ! flow ){
            this.pictureSize.interrupt();
            return;
        }

        const changed = this.pictureSize.review( now, { ...flow, estimate: estimate === null ? null : estimate / 1000, lines: camera.lines } );
        const most = this.pictureSize.lines;

        // Measured from the size that goes out, and again once the browser has
        // moved its own part of it, never from one the encoder has not come
        // to yet.
        const settled = camera.lines !== this.pictureShrunkFrom;
        const tooSmall = settled && this.pictureShrink > 1 && most > 0 && camera.lines > 0 && camera.lines < most * 0.75;

        if( ! changed && ! tooSmall ) return;

        this.pictureShrink = shrinkFor( most, this.cameraScale, camera.lines );
        this.pictureShrunkFrom = camera.lines;

        this.trace( 'camera ' + ( most ? 'at most ' + most + ' lines' : 'back at its full size' ) + ': bwe out=' + kbps( estimate ) + ', was ' + camera.lines + ' lines, ' + flow.encoded + '/' + flow.produced + ' frames, waited ' + ( flow.waitMs === null ? '?' : Math.round( flow.waitMs ) ) + ' ms, scale ' + this.pictureShrink.toFixed( 2 ) );
        this.applyWanted( 'camera' );
    }

    private async collectStats(): Promise<void> {
        if( this.closed ) return;

        for( const source of this.audioShapeRefused ) this.applyWanted( source );

        this.reviewLocalSizes();

        if( this.restartPending && ! this.offerOut && Date.now() - this.restartPendingAt > RESTART_PENDING_MAX ){
            this.trace( 'the restart\'s negotiation did not begin by itself, offering it' );
            void this.negotiate();
        }

        try {
            const report = await this.pc.getStats();
            const byId = new Map<string, any>();

            report.forEach( ( entry ) => byId.set( entry.id, entry ) );

            this.reviewCodecs( report, byId );

            let bytesSent = 0;
            let bytesReceived = 0;
            let lost = 0;
            let received = 0;
            let inboundPackets = 0;
            // By kind, for the pulse and the verdict on a silence; and what
            // the other side says it sent, from its RTCP sender reports.
            const counters: P2PCounters = { inAudio: 0, inVideo: 0, outAudio: 0, outVideo: 0, remoteAudio: 0, remoteVideo: 0, remoteAt: 0 };
            let rtt: number | null = null;
            let candidatePair: P2PStats['candidatePair'] = null;
            const codecs: P2PStats['codecs'] = { videoSend: null, videoRecv: null, audioSend: null, audioRecv: null };
            // Taken from the same stream the codec is taken from, so the two
            // always describe the same thing: the video that is moving.
            const impl: P2PStats['impl'] = { enc: null, dec: null };
            // The codec of a stream that is actually carrying something: a
            // section with no media of its own (a camera that is off, the
            // unused screen share) still names a codec, and would otherwise
            // be reported as what the call runs on.
            const codecOf = ( entry: any ): string | null => {
                const moving = Number( entry.framesEncoded ?? entry.framesDecoded ?? entry.packetsSent ?? entry.packetsReceived ?? 0 ) > 0;
                const codec = entry.codecId ? byId.get( entry.codecId ) : null;

                if( ! moving || ! codec || typeof codec.mimeType !== 'string' ) return null;

                return codec.mimeType.split( '/' )[1] ?? null;
            };

            // Packets alone do not make a video section the one carrying the
            // call: an idle screen share sends padding and RTCP and would win
            // the last write. Frames do, so the busiest section is reported.
            let videoSendFrames = 0;
            let videoRecvFrames = 0;

            // Each inbound video stream by the source it carries: a section's
            // mid is the same on both ends, so this side's own map answers.
            const sources = this.midMap();
            const inboundVideo = new Map<P2PSource, InboundVideo>();
            // And what this side's own video senders have put out, so a
            // source the other side was asked to start over can be read from
            // both ends: frames encoded and packets sent.
            const outboundVideo = new Map<P2PSource, OutboundVideo>();
            let speech: Omit<VoiceSample, 'rtt'> | undefined;
            // The bandwidth estimates on the selected pair: what this side
            // believes it may send, and what it tells the other side it may
            // receive. A picture that stops after a pause and comes back for
            // a moment on a parameter write is what a collapsed estimate
            // looks like, and these are the only numbers that show it.
            let bweOut: number | null = null;
            let bweIn: number | null = null;
            // What the pictures this side expects did since the last look,
            // for the receive hold: freezes, ms frozen, packets lost and
            // asked again, frames decoded, and the most jitter of them.
            const holdLook = { freezes: 0, frozenMs: 0, lost: 0, nacks: 0, decoded: 0, jitterMs: 0 };

            report.forEach( ( entry: any ) => {
                if( entry.type === 'outbound-rtp' ){
                    bytesSent += Number( entry.bytesSent ?? 0 );

                    if( entry.kind === 'video' ){
                        counters.outVideo += Number( entry.packetsSent ?? 0 );

                        const frames = Number( entry.framesEncoded ?? 0 );
                        const codec = frames > videoSendFrames ? codecOf( entry ) : null;

                        if( codec ){
                            videoSendFrames = frames;
                            codecs.videoSend = codec;
                            impl.enc = typeof entry.encoderImplementation === 'string' ? entry.encoderImplementation : null;
                        }

                        const source = sources[ String( entry.mid ?? '' ) ];

                        if( source ){
                            const capture = entry.mediaSourceId ? byId.get( entry.mediaSourceId ) : undefined;
                            const codecEntry = entry.codecId ? byId.get( entry.codecId ) : null;

                            outboundVideo.set( source, {
                                produced: capture && capture.frames !== undefined ? Number( capture.frames ) : null,
                                encoded: frames,
                                packets: Number( entry.packetsSent ?? 0 ),
                                limit: typeof entry.qualityLimitationReason === 'string' ? entry.qualityLimitationReason : '?',
                                target: reportedTarget( entry ),
                                lines: Math.min( Number( entry.frameWidth ?? 0 ) || 0, Number( entry.frameHeight ?? 0 ) || 0 ),
                                waited: typeof entry.totalPacketSendDelay === 'number' ? entry.totalPacketSendDelay : null,
                                family: codecEntry && typeof codecEntry.mimeType === 'string' ? familyOf( codecEntry ) : null
                            } );
                        }
                    } else if( entry.kind === 'audio' ){
                        counters.outAudio += Number( entry.packetsSent ?? 0 );

                        if( sources[ String( entry.mid ?? '' ) ] === 'microphone' ){
                            const track = this.localTracks.get( 'microphone' );
                            if( track?.readyState === 'live' && track.enabled && ! track.muted && entry.active !== false
                                && ! this.localTracks.get( 'camera' ) && ! this.localTracks.get( 'screen_share' ) && ! this.localTracks.get( 'screen_share_audio' )
                                && entry.id && Number.isFinite( entry.packetsSent ) ){
                                const lost = byId.get( entry.remoteId )?.packetsLost;
                                speech = { track, id: entry.id, remoteId: entry.remoteId, sent: entry.packetsSent,
                                    lost: Number.isFinite( lost ) ? lost : null };
                            }
                        }
                        const codec = codecOf( entry );

                        if( codec ) codecs.audioSend = codec;
                    }
                } else if( entry.type === 'inbound-rtp' ){
                    bytesReceived += Number( entry.bytesReceived ?? 0 );
                    inboundPackets += Number( entry.packetsReceived ?? 0 );

                    if( entry.kind === 'video' ){
                        counters.inVideo += Number( entry.packetsReceived ?? 0 );

                        const frames = Number( entry.framesDecoded ?? 0 );
                        const codec = frames > videoRecvFrames ? codecOf( entry ) : null;

                        if( codec ){
                            videoRecvFrames = frames;
                            codecs.videoRecv = codec;
                            impl.dec = typeof entry.decoderImplementation === 'string' ? entry.decoderImplementation : null;
                        }

                        const source = sources[ String( entry.mid ?? '' ) ] ?? this.sourceOfInboundTrack( entry.trackIdentifier );

                        if( source ){
                            const codecEntry = entry.codecId ? byId.get( entry.codecId ) : null;

                            inboundVideo.set( source, {
                                decoded: frames,
                                received: Number( entry.framesReceived ?? 0 ),
                                packets: Number( entry.packetsReceived ?? 0 ),
                                pli: Number( entry.pliCount ?? 0 ),
                                nack: Number( entry.nackCount ?? 0 ),
                                family: codecEntry && typeof codecEntry.mimeType === 'string' ? familyOf( codecEntry ) : null
                            } );

                            if( this.expectedVideo.has( source ) ){
                                const now = {
                                    freezes: Number( entry.freezeCount ?? 0 ),
                                    frozenMs: Number( entry.totalFreezesDuration ?? 0 ) * 1000,
                                    lost: Number( entry.packetsLost ?? 0 ),
                                    nacks: Number( entry.nackCount ?? 0 ),
                                    decoded: frames
                                };
                                // A stream seen for the first time is its own
                                // baseline: what it did before is not this look's.
                                const seen = this.holdSeen.get( entry.id ) ?? now;

                                holdLook.freezes += Math.max( 0, now.freezes - seen.freezes );
                                holdLook.frozenMs += Math.max( 0, now.frozenMs - seen.frozenMs );
                                holdLook.lost += Math.max( 0, now.lost - seen.lost );
                                holdLook.nacks += Math.max( 0, now.nacks - seen.nacks );
                                holdLook.decoded += Math.max( 0, now.decoded - seen.decoded );
                                holdLook.jitterMs = Math.max( holdLook.jitterMs, Number( entry.jitter ?? 0 ) * 1000 );

                                this.holdSeen.set( entry.id, now );
                            }
                        }
                    } else if( entry.kind === 'audio' ){
                        counters.inAudio += Number( entry.packetsReceived ?? 0 );

                        const codec = codecOf( entry );

                        if( codec ) codecs.audioRecv = codec;
                    }

                    const previous = this.previousInbound.get( entry.id ) ?? { lost: 0, received: 0 };
                    const currentLost = Number( entry.packetsLost ?? 0 );
                    const currentReceived = Number( entry.packetsReceived ?? 0 );

                    lost += Math.max( 0, currentLost - previous.lost );
                    received += Math.max( 0, currentReceived - previous.received );

                    this.previousInbound.set( entry.id, { lost: currentLost, received: currentReceived } );
                } else if( entry.type === 'remote-outbound-rtp' ){
                    // The other side's own count of what it sent, carried in
                    // its RTCP sender reports over the same transport; the
                    // timestamp is when the last of those arrived here.
                    const sent = Number( entry.packetsSent ?? 0 );

                    if( entry.kind === 'audio' ){
                        counters.remoteAudio += sent;
                    } else if( entry.kind === 'video' ){
                        counters.remoteVideo += sent;
                    }

                    const at = Number( entry.timestamp ?? 0 );

                    if( at > counters.remoteAt ) counters.remoteAt = at;
                }
            } );

            // The pair in use, not any pair once nominated (pair.ts).
            const pair = selectedPair( report );

            if( pair ){
                if( typeof pair.currentRoundTripTime === 'number' ){
                    rtt = pair.currentRoundTripTime;
                }

                const local = byId.get( pair.localCandidateId );
                const remote = byId.get( pair.remoteCandidateId );

                if( Number.isFinite( pair.availableOutgoingBitrate ) && pair.availableOutgoingBitrate >= 0 ) bweOut = pair.availableOutgoingBitrate;
                if( typeof pair.availableIncomingBitrate === 'number' ) bweIn = pair.availableIncomingBitrate;

                candidatePair = {
                    local: local ? local.candidateType ?? null : null,
                    remote: remote ? remote.candidateType ?? null : null,
                    protocol: local ? ( local.relayProtocol ?? local.protocol ?? null ) : null
                };
            }

            const now = Date.now();

            // The same report, for the quality reading the next pulse may
            // carry: only while connected, which is when there is a call to
            // tell of.
            if( this.isConnected ) this.quality.tick( report, this.qualityScope( sources ), now );

            // The same judge as a room's (mic-ceiling.ts), on the pair this
            // pass read anyway.
            if( pair && this.isConnected && this.uploadJam.review( jamReading( pair, now ) ) ){
                this.trace( this.uploadJam.jammed ? 'upload jammed' : 'upload no longer jammed' );
                this.options.onUploadJam?.( this.uploadJam.jammed );
            }

            // The test switch holds this side's view of its inbound still
            // while the packets really do arrive, so the verdict and the
            // road after it can be walked on a working network.
            if( faultInbound() && this.everConnected ){
                inboundPackets = this.inboundPackets;
            }

            // The other side's sender reports, one sample per report that
            // arrived, for judging a silence on what was sent during it.
            const lastSample = this.remoteSamples[ this.remoteSamples.length - 1 ];

            if( counters.remoteAt > 0 && ( ! lastSample || lastSample.reportAt !== counters.remoteAt ) ){
                this.remoteSamples.push( { audio: counters.remoteAudio, video: counters.remoteVideo, reportAt: counters.remoteAt } );

                if( this.remoteSamples.length > SAMPLE_HISTORY ) this.remoteSamples.shift();
            }

            if( inboundPackets > this.inboundPackets ){
                this.inboundPackets = inboundPackets;
                this.inboundChangedAt = now;
                this.silenceNoted = 0;
            } else if( inboundPackets < this.inboundPackets ){
                // Backwards, which a packet count cannot go: this is the sum
                // over whichever inbound streams exist now, and a renegotiation
                // can give the other side new streams whose counters start
                // again at zero. Held as a high-water mark that was fatal on
                // Android — the sum could never reach the old total again, so
                // the watchdog fired every eight seconds and each restart put
                // the count back down. A drop is a new stream: the new
                // baseline.
                this.inboundPackets = inboundPackets;
                this.inboundChangedAt = now;
                this.silenceNoted = 0;
            } else if( this.isConnected && this.expectInbound && this.connectedAt > 0 && now - Math.max( this.inboundChangedAt, this.connectedAt ) >= STALL_TIMEOUT ){
                // The counters are taken before the verdict so it reads the
                // peer's reports of this very silence; a verdict that could
                // not be reached yet leaves the clock running and is asked
                // again next tick.
                this.stats = { ...this.stats, counters };

                if( this.judgeSilence( now, Math.max( this.inboundChangedAt, this.connectedAt ), counters ) ){
                    this.inboundChangedAt = now;
                    this.silenceNoted = 0;
                }
            }

            // A connection that has been up for HEALTHY_RESET since its last
            // trouble has its restarts back: the next incident, an hour or a
            // day into the call, gets the whole trial rather than what the
            // last one left of it. Up means carrying media, or carrying
            // nothing because nothing is expected: a peer with its camera and
            // microphone off sends nothing, and its call went to the room
            // after two network blips that had each come back.
            if( this.restartCount > 0 && this.isConnected && this.troubleAt > 0 && now - this.troubleAt >= HEALTHY_RESET && ( now - this.inboundChangedAt < STALL_TIMEOUT || ! this.expectInbound ) ){
                this.trace( ( this.expectInbound ? 'media has flowed' : 'the connection has held, with nothing expected from the other side,' ) + ' for ' + ( HEALTHY_RESET / 1000 ) + 's since the last trouble, the restarts are back' );
                this.restartCount = 0;
                this.liftRelayOnly( 'the restarts are back' );
            }

            // And a hold's release gives them back as often as ever again,
            // once the connection has been as healthy since the last one.
            if( this.holdRefreshes > 0 && ! this.held && this.isConnected && now - this.lastReleaseAt >= HEALTHY_RESET && now - this.troubleAt >= HEALTHY_RESET && ( now - this.inboundChangedAt < STALL_TIMEOUT || ! this.expectInbound ) ){
                this.holdRefreshes = 0;
            }

            this.reviewReceiveHold( holdLook );

            this.bwe = { out: bweOut, in: bweIn };
            const gap = this.lastOutboundAt && ( now < this.lastOutboundAt || now - this.lastOutboundAt > 2 * STATS_INTERVAL );
            if( ! this.isConnected || this.uploadPair !== pair?.id || gap ) this.interruptSending();
            if( this.isConnected ){
                // A moving share reduced to 270p has already shown the
                // upload is full. Give it room on this same reading.
                const reducedShare = this.reviewShareSize( now, bweOut, outboundVideo );
                this.reviewMicCeiling( now, bweOut, outboundVideo, reducedShare,
                    speech && pair?.id ? { ...speech, rtt } : undefined );
                this.reviewPictureSize( now, bweOut, outboundVideo );
                this.lastOutbound = outboundVideo;
                this.lastOutboundAt = now;
            }
            this.reviewUpload( bweOut, pair?.id );
            this.reviewVideoSources( now, inboundVideo );

            // A source this side was asked to start over says what it has put
            // out since, tick by tick for a while: the difference between an
            // encoder that came back and one that did not is on this end —
            // and this end now acts on it. A capture that has produced twenty
            // frames since the restart while the encoder turned out none is
            // an encoder that is dead for this family, which is written off
            // and the call offered again without it — unless the encoder
            // says it is starved, which is the path's problem.
            for( const [ source, at ] of this.refreshedAt.entries() ){
                if( now - at > REFRESH_WATCH ) continue;

                const stream = outboundVideo.get( source );

                this.trace( source + ' ' + ( ( now - at ) / 1000 ).toFixed( 1 ) + 's after the restart: ' + describeOutbound( stream ) + ' bwe out=' + kbps( bweOut ) );

                const watch = this.refreshWatch.get( source );

                if( ! watch || ! stream || now - at < CODEC_ENCODE_GRACE ) continue;

                const producedSince = stream.produced !== null && watch.produced !== null ? stream.produced - watch.produced : null;
                const encodedSince = stream.encoded - watch.encoded;

                if( producedSince !== null && producedSince >= CODEC_ENCODE_FRAMES && encodedSince === 0 && stream.family ){
                    const why = encoderLimit( stream.limit, stream.target );

                    this.refreshWatch.delete( source );

                    if( encoderStarved( stream.limit, stream.target ) ){
                        this.trace( 'the ' + source + ' encoder took ' + producedSince + ' frames since the restart and encoded none, starved (' + why + '): ' + stream.family.replace( 'video/', '' ) + ' is not written off' );
                    } else {
                        this.trace( 'the ' + source + ' encoder took ' + producedSince + ' frames since the restart and encoded none (' + why + '): ' + stream.family.replace( 'video/', '' ) + ' is dead here' );
                        this.onCodecBroken( stream.family, 'enc', why );
                    }
                }
            }

            const packetLoss = ( lost + received ) > 0 ? lost / ( lost + received ) : 0;
            let quality: P2PQuality = 'unknown';

            if( ! this.isConnected ){
                quality = this.everConnected ? 'lost' : 'unknown';
            } else if( packetLoss < 0.02 && ( rtt === null || rtt < 0.15 ) ){
                quality = 'excellent';
            } else if( packetLoss < 0.05 && ( rtt === null || rtt < 0.3 ) ){
                quality = 'good';
            } else {
                quality = 'poor';
            }

            this.stats = { bytesSent, bytesReceived, rtt, packetLoss, quality, candidatePair, restarts: this.restartsTotal, codecs, impl, counters };
            this.options.onStats( this.stats );

            // The camera's ceiling follows the path: a relay on either side is
            // our TURN server's traffic. A pass that names no pair (the path
            // down for a moment) keeps what the last one said.
            if( candidatePair ){
                const relayed = candidatePair.local === 'relay' || candidatePair.remote === 'relay';

                if( relayed !== this.relayed ){
                    this.relayed = relayed;
                    this.trace( 'camera ceiling ' + ( relayed ? CAMERA_RELAY_MAX_BITRATE : CAMERA_DIRECT_MAX_BITRATE ) / 1000 + 'k: ' + ( relayed ? 'relayed' : 'direct' ) );
                    this.applyWanted( 'camera' );
                    // The screen's own ceiling is the same on both; our limit on the relay is not.
                    this.applyWanted( 'screen_share' );
                }
            }

            // A call that reports nothing moving is a call nobody can see, and
            // until now the only place the browser said so was a statistics
            // sheet nobody opens; the apps have written this line for a while,
            // and it is how their faults were read afterwards. Every change of
            // ICE state, and a line every half minute otherwise, with what each
            // inbound video stream has delivered: frames decoded of frames
            // assembled, packets, and the keyframe and retransmission requests
            // this side has made — the difference between a sender that sends
            // nothing and a receiver that cannot make a picture of it.
            const ice = this.pc.iceConnectionState;

            if( ice !== this.loggedIce || now - this.loggedStatsAt > 30000 ){
                this.loggedIce = ice;
                this.loggedStatsAt = now;

                const video = Array.from( inboundVideo.entries() )
                    .map( ( [ source, item ] ) => source + '=' + describeInbound( item ) )
                    .join( ' ' );
                const sent = Array.from( outboundVideo.entries() )
                    .map( ( [ source, item ] ) => source + '=' + describeOutbound( item ) )
                    .join( ' ' );

                this.trace(
                    'stats ice=' + ice + ' sent=' + bytesSent + ' recv=' + bytesReceived +
                    ' videoSend=' + ( codecs.videoSend ?? 'null' ) + ' videoRecv=' + ( codecs.videoRecv ?? 'null' ) +
                    ' audioSend=' + ( codecs.audioSend ?? 'null' ) + ' audioRecv=' + ( codecs.audioRecv ?? 'null' ) +
                    ' rtt=' + ( rtt === null ? 'null' : ( rtt as number ).toFixed( 3 ) ) + ' loss=' + packetLoss.toFixed( 3 ) +
                    ' bwe out=' + kbps( bweOut ) + ' in=' + kbps( bweIn ) +
                    ( video ? ' in[' + video + ']' : '' ) + ( sent ? ' out[' + sent + ']' : '' )
                );
            }
        } catch {
            // A gap cannot join two stretches of spare bandwidth.
            this.interruptSending();
        }
    }

    // The remote track a stats entry belongs to when the browser names the
    // track but not the mid.
    private sourceOfInboundTrack( trackId: unknown ): P2PSource | null {
        if( typeof trackId !== 'string' || ! trackId ) return null;

        for( const [ source, track ] of this.remoteBySource.entries() ){
            if( track.mediaStreamTrack.id === trackId ) return source;
        }

        return null;
    }

    // A video source that is expected and decodes nothing. Once it has been
    // quiet for VIDEO_STALL_TIMEOUT the sender is asked for a fresh picture;
    // when that brings nothing for as long again, the silence is a stall and
    // takes the aggregate watchdog's way out. A source that delivers a frame
    // starts over, and one that stops being expected is forgotten
    // (setExpectedVideo), so a camera the other side switched off is never
    // asked for.
    private reviewVideoSources( now: number, inbound: Map<P2PSource, InboundVideo> ): void {
        if( ! this.isConnected || this.connectedAt === 0 ) return;

        for( const source of this.expectedVideo ){
            if( source !== 'camera' && source !== 'screen_share' ) continue;

            const stream = inbound.get( source );
            const frames = stream?.decoded ?? 0;
            const progress = this.videoProgress.get( source );

            if( ! progress ){
                this.videoProgress.set( source, { frames, since: now, refreshed: false } );
                continue;
            }

            // Moving, or a fresh stream counting from zero again: not a silence.
            if( frames !== progress.frames ){
                progress.frames = frames;
                progress.since = now;
                progress.refreshed = false;
                continue;
            }

            const quiet = now - Math.max( progress.since, this.connectedAt );

            // Every tick of a silence is written with what the stream has
            // delivered, because the numbers are the whole diagnosis: packets
            // still climbing with no frame assembled is a receiver that
            // cannot make a picture of what arrives; nothing climbing is a
            // sender that has stopped.
            if( quiet >= STATS_INTERVAL ){
                this.trace( source + ' silent ' + ( quiet / 1000 ).toFixed( 1 ) + 's: ' + describeInbound( stream ) + ' bwe in=' + kbps( this.bwe.in ) );
            }

            if( quiet <= VIDEO_STALL_TIMEOUT ) continue;

            progress.since = now;

            if( ! progress.refreshed ){
                progress.refreshed = true;
                progress.receivedAtAsk = stream ? stream.received : 0;
                progress.packetsAtAsk = stream ? stream.packets : 0;
                this.trace( 'no picture from ' + source + ' for ' + VIDEO_STALL_TIMEOUT + 'ms, asking for a fresh one' );
                this.options.send( { kind: 'refresh', source } );
                continue;
            }

            progress.refreshed = false;

            // What the silence is made of decides what is done about it,
            // because the three kinds need three different answers and an
            // ICE restart, which every one of them used to get, mends none.
            const assembled = stream ? stream.received - ( progress.receivedAtAsk ?? 0 ) : 0;
            const packets = stream ? stream.packets - ( progress.packetsAtAsk ?? 0 ) : 0;

            if( assembled > 0 && stream && stream.family ){
                // Whole frames keep arriving and none comes out: the decoder
                // is what stopped, so the family is written off here and the
                // call offered again without it. The old predicate needed a
                // decoder that had never produced a frame, and one that had
                // decoded hundreds and then froze was left to the room.
                this.trace( 'still no picture from ' + source + ' after asking, while ' + assembled + ' frames arrived whole: the ' + stream.family.replace( 'video/', '' ) + ' decoder is dead here' );
                this.onCodecBroken( stream.family, 'dec' );
                continue;
            }

            if( packets > 0 ){
                // Packets arrive and no frame is ever whole: the path is
                // losing too much to carry a picture.
                this.trace( 'still no picture from ' + source + ' after asking: ' + packets + ' packets arrived and no frame was whole, the path is losing too much' );
                this.pathDead( 'the ' + source + ' arrives too broken to decode' );
                continue;
            }

            // Nothing arrived for this source at all while the connection
            // is up and the sender was asked twice: its capture or encoder
            // is what stopped. The sender's own watch writes off an encoder
            // that takes frames and turns out none; a capture that produces
            // none is told to open the device again.
            this.trace( 'still no picture from ' + source + ' after asking and nothing arrived for it at all: the sender\'s ' + source + ' stopped, not the path' );

            const kind: 'microphone' | 'camera' = 'camera';
            const last = this.lastSilentNotice.get( kind ) ?? 0;

            if( source === 'camera' && now - last >= SILENT_NOTICE_MIN ){
                this.lastSilentNotice.set( kind, now );
                this.options.onPeerSilent( kind );
            }
        }
    }

    close(): void {
        if( this.closed ) return;

        this.closed = true;
        this.clearRestartTimers();
        this.clearConnectDeadline();

        if( this.connectRelayTimer !== null ){
            window.clearTimeout( this.connectRelayTimer );
            this.connectRelayTimer = null;
        }

        if( this.holdTimer !== null ){
            window.clearTimeout( this.holdTimer );
            this.holdTimer = null;
        }

        this.heldSince = 0;
        this.holdSpent = false;

        if( this.privateHoldTimer !== null ){
            window.clearTimeout( this.privateHoldTimer );
            this.privateHoldTimer = null;
        }

        this.heldPrivateCandidates = [];
        this.pendingCandidates = [];
        this.waitingOffer = null;

        if( this.statsTimer !== null ){
            window.clearInterval( this.statsTimer );
            this.statsTimer = null;
        }

        for( const track of this.remoteBySource.values() ){
            track.detach();
        }

        this.remoteBySource.clear();
        this.remoteByMid.clear();

        this.pc.onnegotiationneeded = null;
        this.pc.onicecandidate = null;
        this.pc.ontrack = null;
        this.pc.oniceconnectionstatechange = null;
        this.pc.onconnectionstatechange = null;

        try {
            this.pc.close();
        } catch (e) {}

        this.setConnection( 'closed' );
    }
}
