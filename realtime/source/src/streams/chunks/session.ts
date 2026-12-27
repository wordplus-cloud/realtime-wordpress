import {aheadOf, CLOCK, type ClockAction, type ElementView, goesOnTo, leaderOf, newClock, rangeAt, startPoint, step, type ClockState} from "./clock.js";
import {cover, STILL, uncover} from "./still.js";
import {type ChunkSource, ChunkTrack, FIRST_CUT_MS, keyPart, mediaSourceCtor, pictureType, plays, SOUND_WEBM, soundType} from "./track.js";
import {DeviceWatch} from "./weak.js";
import {CHUNK_EPOCH_MS, parseMaster, parseMedia, type Variant} from "./m3u8.js";
import {behindKept, keepBehind} from "./behind.js";
import {ABR, abrStep, type AbrState, carriesUp, fitOf, lowestRate, needOf, newAbr} from "./abr.js";
import {type Shared, type SharedPicture, shareOut} from "../share.js";
import {type ChunkPlayed, type ChunkPlayedTrack, PLAYED_TRACKS_MAX} from "../protocol.js";

// A stream watched in chunks: low-latency HLS cut on the mesh's nodes from what the people on stage send (WordPlus
// Mesh), for a viewer whose join gave a link (`chunks`). What the
// stream views show of it is what they show of a stream over WebRTC: tiles, each person's camera, microphone, shared
// screen and its sound a track to attach (track.ts). This reads who is on stage from the node's index.json, keeps
// their tracks, plays every element on one clock (clock.ts), a shared screen never holding the sound (screensOut),
// picks each picture's size, renews the link before it runs out, goes back to the link's own address when the node it
// was sent on to is out of reach (leaveNode), and says when the stream should be watched over WebRTC instead (failed):
// a browser that can't, someone on stage sending what isn't cut (a camera in VP8, a screen that does not come
// steadily, any screen from a node before WordPlus Mesh 1.0.84), a camera this browser can't play, a link refused, or
// nothing answering for long.

export interface ChunkLink {
    // The stream's base, ending in a slash, a token in its path.
    url : string;
    // When the token expires, ms.
    expires : number;
    // Where it fetches from (the protocol's ChunksOrigin): the nodes, absent from a cloud before the overflow.
    origin? : ChunkOrigin;
}

export type ChunkOrigin = 'mesh' | 'overflow';

// A node refuses an expired link with 401. A pull zone uses 403 for expiry too.
export function canRenewLink( status : number, origin? : ChunkOrigin ) : boolean {
    return status === 401 || ( status === 403 && origin === 'overflow' );
}

export interface ChunkPerson {
    identity : string;
    name : string;
    role : 'host' | 'guest';
    avatar : string | null;
    camera : ChunkTrack | null;
    mic : ChunkTrack | null;
    // their shared screen, while its node cuts one, and its sound
    screen : ChunkTrack | null;
    screenAudio : ChunkTrack | null;
    micMuted : boolean;
    speaking : boolean;
    // the host's encoder (OBS over WHIP)
    encoder : boolean;
}

export interface ChunkStatus {
    // `waiting`: the stream isn't live (not started, or ended); `failed`: watch it over WebRTC instead
    phase : 'waiting' | 'starting' | 'playing' | 'buffering' | 'failed';
    // waiting on a node that answers with nobody on stage: the viewer is there, and the host has nothing on
    nobody : boolean;
    failed : string | null;
    // how far behind the newest point cut it plays, s
    behind : number | null;
    // it loads again from further back, as the viewer asked (moves): its picture stands meanwhile, and that is no stall
    moving : boolean;
    stalls : number;
    stalledMs : number;
    // the browser wants a click before it plays sound
    audioBlocked : boolean;
    // the connection can't carry even the smallest picture: sound alone, the picture tried again later
    tooSlow : boolean;
    // the pictures back after the sound alone, none moving yet: a viewer is told they are on their way, never shown a
    // black picture with nothing said
    pictureComing : boolean;
    // the size each camera loads, its height
    heights : Record<string, number>;
    // its connection now, in the engine's words for WebRTC's (its `connection`, which the player's Weak connection
    // shows): connectionOf
    connection : 'good' | 'poor' | 'lost';
    // the picture stopped because its node is out of reach (its index reads failing): what WebRTC's Reconnecting
    // means, which the player says as it says it there, where a stall of the stream itself is only the picture stopped
    reconnecting : boolean;
}

// A snapshot of what plays (ChunkSession.look()): bytes are counted from each track's start, so the statistics take
// their bits a second from two looks.
export interface ChunkLook {
    // the host the chunks come from: a node, or the overflow
    origin : string;
    playing : boolean;
    // s behind the newest point cut, and buffered ahead of the playhead on every element
    behind : number | null;
    ahead : number;
    // the last index read's round trip, ms, or null before one
    rttMs : number | null;
    // the picture's freezes since it began (freezes.ts)
    video : { codec : string | null, width : number, height : number, bytes : number, frames : number, dropped : number,
        sizes : Array<{ width : number, height : number }>, size : number, freezes : number, frozenMs : number } | null;
    audio : { codec : string | null, bytes : number, channels : number | null } | null;
    // every picture and every sound that plays, whose they are (`from`, a participant) and which of theirs; `video` and
    // `audio` are among them
    videos? : Array<NonNullable<ChunkLook[ 'video' ]> & ChunkLookOf>;
    sounds? : Array<NonNullable<ChunkLook[ 'audio' ]> & ChunkLookOf>;
}

interface ChunkLookOf { track : string, from : string, screen : boolean }

export interface ChunkSessionOptions {
    link : ChunkLink;
    // a new link (the chat socket's `chunks`), or null when there is none: from `origin`, where the link points now
    // or, to move, another
    renew( origin : ChunkOrigin ) : Promise<ChunkLink | null>;
    people( people : ChunkPerson[] ) : void;
    status( status : ChunkStatus ) : void;
    log?( line : string ) : void;
    // how far behind live it starts, s
    delay? : number;
    // How far behind live the viewer is to watch, s (the engine's setDelay), or null as near as their connection
    // allows. Asked at each look, so a new choice comes in at the next (chosen()).
    behind?() : number | null;
    // The viewer's choice of picture (the engine's setQuality): of a camera's sizes, largest first, the largest it
    // loads, or null on Auto, where the player's size decides. A ceiling, as over WebRTC: a connection that cannot carry
    // it still takes a smaller one (abr.ts). Asked at each decision, so a new choice comes in at the next (chosen()).
    choice?( sizes : Variant[] ) : number | null;
    // What every picture on stage may take of this viewer together, kbit/s, where the largest of them has this many lines
    // (share.ts, shareLimit). Without it each takes what its element shows.
    limit?( lines : number ) : number;
}

export interface IndexPerson {
    identity : string;
    name? : string;
    role? : string;
    avatar? : string;
    camera? : string;
    mic? : string;
    camera_muted? : boolean;
    mic_muted? : boolean;
    // their shared screen and its sound, named once the screen comes steadily (WordPlus Mesh 1.0.84)
    screen? : string;
    screen_audio? : string;
    // What they send that the chunks don't carry, by source (notCut). `lacks` from a node that cuts screens, null where
    // it passes on someone an older node cuts. `uncut`, the older nodes' own, names every screen from the newer ones too,
    // for the players before this one, which draw none from the chunks.
    lacks? : string[] | null;
    uncut? : string[];
    speaking? : boolean;
}

export const notCut = ( p : IndexPerson ) : string[] => p.lacks ?? p.uncut ?? [];

// A node can name a publisher before it can read any of their tracks. Wait for media both at startup and before
// leaving WebRTC. An explicitly muted publisher can be on stage without sending anything.
export function stageReady( list : readonly IndexPerson[] ) : boolean {
    return list.some( ( p ) => ( p.role === 'host' || p.role === 'guest' )
        && !! ( p.camera || p.mic || p.camera_muted || p.mic_muted || p.screen || p.screen_audio ) );
}

export const CHUNKS = {
    // how often who is on stage is read, from a node that says nothing of its index on the parts (before WordPlus Mesh
    // 1.0.82, or through a pull zone), and the most often it is read from any
    indexEveryMs: 1000,
    // an index of nobody this long is a host with nothing on, not a stream whose first tracks are being read
    nobodyMs: 2000,
    // From a node that says its index's version on each part (WordPlus Mesh 1.0.82, `Live-Index`): the index read when
    // the parts say another version, or to read it ("go": a move, a drain), and else this often, as a last net. Each
    // second while the tracks have had no answer for tracksQuietMs (two parts and a half: the sound's come every 0.4 s,
    // in a hidden tab too), while its reads fail or the stream waits: a node that stopped answering is seen as soon as
    // when the index was read every second, and its read hanging fails indexTimeoutMs after the tracks' last answer,
    // not after it was asked (indexHangMs). The host's node drained or gone, their tracks end: the new stage is
    // read a second after their last part, where a read every second saw it half a second after it changed (on the lab's
    // two nodes, 2026-12-10: the stall of a node frozen 4.8 s with 1.5 s here and the hang from the read, 3.5 s before).
    indexQuietMs: 5_000,
    tracksQuietMs: 1_000,
    // the clock's look, besides every change
    tickMs: 250,
    // a link renewed this long before it expires
    renewBeforeMs: 90_000,
    // how long the index and every track may be out of reach before the stream is watched another way
    giveUpMs: 15_000,
    // Stalled, or not started, this long while the stream is live and something is there to play: watched another way,
    // whatever the cause. A stream that cannot go on while every node answers well keeps both give-ups above from
    // coming (2026-12-09: the host's node killed, its tracks loaded past a hole longer than the clock jumped, and its
    // viewers waited for good in one run of two or three, every request answered; fixed in the track and the clock the
    // same day, this the last net).
    stuckMs: 20_000,
    // Not started, a buffer not open this long with the page in sight all the while: watched another way at once, not
    // after stuckMs. It waits on the browser alone, which opens one within a moment (under 0.3 s in an iPhone's
    // Simulator, 2026-12-18), and no node is asked for anything before. Looks further apart than openLookMs (a page
    // held back, its main thread busy) start it over.
    openMs: 6_000,
    openLookMs: 1_000,
    // an index read with no answer in this long has failed: a node whose box is cut off leaves a request hanging
    indexTimeoutMs: 4_000,
    // The index out of reach this long, a viewer goes on to another node its index named (`others`, by their own
    // names), or with none, back to the link's own address (the shared name), and every track is asked again there,
    // what is in the buffer playing on: a node that crashed, restarted or was cut off under its viewers. A draining or
    // full node needs none of it: it sends their index reads on, every second, before it stops.
    moveAfterMs: 3_000,
    // a node it left this long ago is tried again, when nothing else answers
    leftForMs: 30_000,
    // This player's generation, named at the join: the cloud gives chunks from Live Stream 0.3.0's on, 2, and an older
    // player, which names none, watches over WebRTC. Raised where older ones are to be left out again.
    player: 2,
    // the delay behind live it starts at: three parts
    delay: 1.2,
    // ... and with a sound that is never played slower or faster (a shared screen's, which may be music, or a stereo one):
    // six. Speech gets a longer buffer while it plays, a little slower, heard by nobody. Such a sound can only stand still
    // for it, and each start did a few seconds on, wherever a part came a moment late (2026-12-25, a Mac on Wi-Fi: "its
    // starting like with 1.5s delay but its then jumping to more delay, but that is not smooth"). What it had after that
    // jump, 2.7 s, held.
    delayFixed: 2.4,
    // the most of what the last stream needed more that the next one starts with (behind.ts)
    reserveKept: 3,
    // How far behind live it plays, as the viewer and the operators are told (liveEdge): the newest point cut as seen
    // in this long, moved on by the time since, at most edgeAheadMost past the newest seen. Past what a slow link's
    // answers lag (Slow 4G: 1.7 s), and under the delay a viewer is offered the newest at (a player's, 4 s) less the
    // delay it starts at: a host whose stream stopped for a moment never reads as every viewer fallen behind.
    edgeWindowMs: 10_000,
    edgeAheadMost: 2.5,
    // A connection too slow for a picture (abr.ts): with others on stage, their pictures go first and the first person's
    // (the host's) plays alone at its smallest, every picture again once its parts come fast enough for them all, or
    // after leadOnlyRetryMs; too slow for that one too, the sound alone. Its picture comes back once one of its parts
    // comes fast enough (probe), asked probeFirstMs later, then each probeEveryMs, twice as late each time it was not,
    // up to probeMaxMs, and after tooSlowRetryMs whatever the parts said, a wrong measure never keeping a picture away
    // for good. Before 2026-12-11 the picture was tried again a minute later however the connection was, and with a
    // guest on stage both pictures went.
    tooSlowRetryMs: 300_000,
    leadOnlyRetryMs: 300_000,
    probeFirstMs: 8_000,
    probeEveryMs: 15_000,
    probeMaxMs: 60_000,
    // A picture a probe gave back is on trial this long: a stall in it, of the picture or the sound, takes it away
    // again, the next probe as late as after a probe that said not enough. A rate says nothing of a link that stalls
    // for its losses: on a 4 Mbit/s link losing 5% each way, its packets let through in bursts, a part came in one
    // burst with its head and a probe measured 63 to 70 Mbit/s, the picture came back 9 s after the sound alone, and
    // the sound ran out up to three times within 9 s of it, where it never had alone (2026-12-11, the lab, a host on a
    // 1.5 Mbit/s upload). Held this long, the next sound alone measures again from probeFirstMs.
    returnHoldMs: 30_000,
    // a probe's request given up after this long, and its part once it has come slower than it must for this long
    probeTimeoutMs: 10_000,
    probeGiveUpMs: 500,
    // A picture attached while the stream plays joins where the sound plays once it has enough there (the clock's
    // startAhead). One that has not after this long, the sound playing and the page in sight, counts as one that ran
    // out: down to the size its parts carry, or none (abr.ts), on trial the sound alone again, and loaded again from
    // where the stream plays when what it loads is behind that. A track loads on from where it began, a segment after
    // the other, so a picture whose parts came slower than it plays never reached the sound: a black picture, no stall
    // and nothing said, for as long as the connection stayed narrow, and long after (2026-12-12: a viewer's connection
    // from 3G to Slow 4G, the picture given back at 720p, a segment 28 s behind still loading at Fast 4G).
    joinWaitMs: 8_000,
    // a shared screen that ran out, its parts fast enough for what its size took until then: looked at again from this
    // long after on (screenShort)
    outLookMs: 1_000,
    // A picture joining this long, the sound going on: said to be on its way (pictureComing), as one that stopped is.
    // Its last picture stood still with nothing said for up to 6.5 s while it caught up on 3G (the lab, 2026-12-12).
    // A size switched at once on a good line is in sooner, and says nothing.
    comingAfterMs: 2_000,
    // a stall that goes on: its pictures' rates since it began looked at this often (stallGoesOn)
    stallCheckMs: 2_500,
    // ... from this long into one that left every size as it was (abr.ts, kept), at each tick, by what comes then
    keptCheckMs: 800,
    // Quality before delay (clock.ts, reserve): a stall of a connection that carries its pictures' sizes (abr.ts, keeps)
    // puts the stream this much further behind live, s, at most so much in all, and so does speech's picture nearly out
    // (reserveLow, s ahead), once in reserveAgainMs. This long without either, ms, it goes a step back, twice as long after
    // each step back that soon was one too many. A connection that never falters stays as near to live as it started.
    reserveStep: 1.5,
    reserveMost: 6,
    reserveLow: 0.25,
    reserveAgainMs: 3_000,
    reserveEaseMs: 180_000,
    reserveEaseMostMs: 30 * 60_000,
    // Everything waits for a picture beside a sound that is not played slower only once it has played for this long: a
    // shared screen's first parts come unevenly from any browser, and are no faltering connection.
    waitsAfterMs: 5_000,
    // One still out this long goes by the parts that came since, with room to catch up, however well its connection carried
    // it before.
    keptOutMs: 2_000,
    // a larger size measured again (abr.ts, wants) this long after one that came too slow, twice as long each time
    triesAgainMs: 10_000,
    triesMostMs: 120_000,
    // what it came at goes for this long
    triedForMs: 6_000,
    // A page out of sight goes on at its size for so long, then at its smallest (hiddenPictures): a window behind
    // another for a moment comes back as it was. Its smallest at once, a viewer who went from window to window saw the
    // blur of it for seconds each time.
    hiddenKeepsMs: 60_000,
    // a picture's newest rate (abr.ts, coming): the part coming now, or the last one, of this long before
    comingMs: 4_000,
    // the most a picture loads, by its height, before its element is on screen, and as it starts
    startHeight: 720,
    // ... where only its smallest is within that, the size above it, of no more than this: an Ultra HD screen of 1880,
    // 1044 and 418 lines started at 418, text nobody can read, and so did a 1440p one whose middle came a little over
    // 720
    startMostHeight: 1100,
    // not played this long, the stream live and something there to play: its connection said lost in its report
    lostAfterMs: 5_000,
    // its connection said poor this long after a stall the viewer saw (connectionOf)
    poorAfterStallMs: 10_000,
    // The most pixels a CSS pixel of its element counts for in the size it loads, as the engine's adaptive stream over
    // WebRTC counts them (client.ts, pixelDensity): a Retina screen's 2 would load 720p into a player 360 pixels tall.
    maxDensity: 1.5,
    // ... a shared screen's, whose text is read (client.ts, screenDensity)
    maxScreenDensity: 2,
    // ... and how much of its element's height a size must have to do, where a camera's does a tenth short (fitOf): a
    // player of 552 CSS pixels on a Retina screen shows 1104 lines, and kept to a screen's 1044, its text drawn larger
    // than it came, with 1880 there
    screenFit: 0.98,
    // a shared screen whose window became smaller waits this long, ms, for a key frame that comes anyway, before one is
    // asked for it, which every viewer gets. With none asked, it went on loading the whole picture for up to 30 s, as
    // often as its node keys a screen no one needs one of (Mesh 1.0.90)
    smallerWaitsMs: 4_000,
    // A start waits this long for a shared screen with nothing yet where the sound can start, then starts without it
    // (screensOut): it joins as a picture attached later does. Its key frames come 4 s apart, a camera's each 2 s.
    screenStartMs: 1_500,
    // At go live the index can name just a microphone before the first camera key frame.
    // In the lab it took 3.5 s for even the first audio part. Give that start more time.
    microphoneStartMs: 5_000,
    // A picture that stands on its first frame until the stream comes to it is sent this far into it, s (startsLater).
    firstIn: 0.01,
    // On a running camera, Chrome can already have sent a frame up to 16 ms ahead of currentTime
    // to the screen, even before its frame callback. Allow for that frame on a decoder restart, s.
    switchIn: 0.02,
    // a picture of which nothing came this long into a stall, the rest having plenty, is not waited for (unsent)
    unsentMs: 3_000,
    // A shared screen that runs out for the screenOutsMost-th time within screenOutsMs, its connection fast enough for it,
    // goes on from where it stopped, not from where the sound plays by then, and so plays that far behind the sound from
    // then on, at most screenLagMost, until the sharing ends (screenGoesOn). Its parts come that late from its sharer: at
    // 1080p a key frame every 4 s takes half a second to send, and frames of scrolled text come 1.0 to 1.6 s old, so a
    // viewer 0.9 s behind live had it stop 14 times in 86 s (2026-12-19, a Mac sharing through the Warsaw node). Over
    // WebRTC they come as late beside the voice. The sound never waits for it, nor plays at another speed.
    screenOutsMost: 2,
    screenOutsMs: 30_000,
    screenLagMost: 1,
};

const INGEST_IDENTITY = 'ingest';

const isScreen = ( source : ChunkSource | undefined ) : boolean => source === 'screen' || source === 'screen_audio';

// What a node says of its index on each part of a viewer's (WordPlus Mesh 1.0.82): its version, or "go" to read it at
// once, and on a microphone's, whether its person speaks ("1" or "0"). Never through a pull zone.
const INDEX_HEADER = 'Live-Index';
const SPEAKING_HEADER = 'Live-Speaking';

// A viewer's own judgement of its connection for its report, in WebRTC's words (its connection quality): lost while it
// cannot play (failed, or stuck CHUNKS.lostAfterMs), poor when it stalled since the last report or its picture was
// turned off as too slow, or when it measures its download under half again what it loads; good when it plays more
// than 3 s behind live (its stalls built a delay); excellent otherwise. What a node rates a WebRTC client by (its loss
// and jitter) HTTP has none of.
export function qualityOf( r : Pick<ChunkPlayed, 'stalls' | 'behindMs' | 'speedKbps' | 'kbps'>, lost : boolean, tooSlow : boolean ) : NonNullable<ChunkPlayed[ 'quality' ]> {
    if( lost ) return 'lost';
    if( r.stalls > 0 || tooSlow ) return 'poor';
    if( r.speedKbps !== undefined && r.kbps > 0 && r.speedKbps < r.kbps * 1.5 ) return 'poor';
    if( r.behindMs !== null && r.behindMs > 3000 ) return 'good';
    return 'excellent';
}

export class ChunkSession {
    // Whether this browser can watch a stream in chunks: a MediaSource that plays the node's H.264 and Opus.
    static supported() : boolean {
        return ChunkSession.unsupported() === null;
    }

    // Why this browser cannot watch a stream in chunks, or null where it can: no MediaSource (an iPhone before iOS
    // 17.1), or one that takes Opus neither in MP4 nor in WebM, or no H.264. Safari takes Opus in WebM alone, which
    // a node gives since WordPlus Mesh 1.0.79 (its index says so, readIndex).
    static unsupported() : string | null {
        if( ! mediaSourceCtor() ) return 'no MediaSource';
        if( ! soundType() ) return 'no Opus';
        if( ! plays( pictureType( 'avc1.42e01f' ) ) ) return 'no H.264';
        return null;
    }

    private link : ChunkLink;
    private base : string;
    private tracks = new Map<string, ChunkTrack>();
    private people : ChunkPerson[] = [];
    private clock : ClockState = newClock();
    private edge : number | null = null;
    // Each newest point cut seen (a part, a playlist) within CHUNKS.edgeWindowMs, as how far ahead of this page's clock
    // it was, s, and when, ms: the best of them first, those that can never be the best again dropped (liveEdge).
    private edgeSeen : Array<{ at : number, ahead : number }> = [];
    private stopped = false;
    private failure : string | null = null;
    private waiting = true;
    private audioBlocked = false;
    // The sounds the browser refused to play until the page is clicked (a first visit, Safari), muted or not: Chrome
    // and Safari let only a muted video play without one. Out of the clock until Turn sound on, so the picture leads.
    // Leading, a refused sound held where everything played: the picture went back to it every half second, a picture
    // looping in place, and the viewer fell behind live for as long as nobody clicked (14.6 s on the dev site, 2026-12-09).
    private refused = new Set<string>();
    // Where each refused sound was sent on the tap, until it moves there beside the picture. On an iPhone
    // play and seeked both resolved a second before the sound moved, pulling the picture back to the tap.
    private unlocking = new WeakMap<HTMLMediaElement, number>();
    // The pictures it refused too, as an iPhone in Low Power Mode does: only a play in the click itself starts them, and
    // the clock asks again outside of one (startAudio).
    private refusedPictures = new Set<string>();
    private toLive = false;
    // Seconds needed ahead of the sound before each track joins the clock.
    private joining = new Map<string, number>();
    // Where a picture that leads the clock stopped while its segment is replaced.
    private switchedInPlace = new WeakMap<HTMLMediaElement, number>();
    // each picture joining, since when it waits (CHUNKS.joinWaitMs)
    private joinSince = new Map<string, number>();
    // each shared screen that ran out and is not in again, since when, or since its size changed after (screenShort)
    private outSince = new Map<string, number>();
    // since when each element plays with the others: as it joined, or as the stream started (0, or not there)
    private inSince = new Map<string, number>();
    // each picture joining, since when it joins, which a wait looked at again does not move (CHUNKS.comingAfterMs)
    private joinFrom = new Map<string, number>();
    // the pictures loaded again once while they join, their parts coming fast enough for their size (joinsLate)
    private lateOnce = new Set<string>();
    // The cameras whose pictures went for a connection too slow for them (the sound alone, the first person's alone):
    // each back at its smallest size, held there as after a step down, and up from there as its parts show room. The
    // probe measured that size alone, and a picture back at the size its player shows had none of what the probe said.
    private slowGone = new Set<string>();
    // Since when the pictures are back from the sound alone, until one joined: said to be on their way (pictureComing),
    // so the viewer reads why there is no picture until it moves, never a black one with nothing said.
    private backSince : number | null = null;
    // While the page is hidden, each picture not in picture-in-picture, out of the clock as a hidden page shows none and
    // Chrome pauses a picture without sound there: while a sound plays, it loads its smallest size, and back in sight
    // joins at once where the sound plays, its size again from its next key frame. While nothing plays (its sound refused
    // until a click, or none), it loads nothing (`suspended`): what it loaded would pile up, as nothing moves the playhead
    // on, and back in sight the stream starts afresh from the newest. `hiddenSize` holds the size each had before.
    private hiddenSize = new Map<string, number>();
    // Safari pauses the sound of a hidden page when another tab takes it. Replaying it on every tick
    // interrupts the new tab in turn. Remember that interruption through the clock starting afresh.
    private interrupted = false;
    // how the pictures on stage share what this viewer may take (share.ts)
    private shared : Shared | null = null;
    private suspended = new Set<string>();
    private renewing : Promise<boolean> | null = null;
    private timers : Array<ReturnType<typeof setTimeout>> = [];
    private indexFailingSince : number | null = null;
    private indexing = false;
    // the last good answer from where it fetches, the index's or a track's (ms)
    private lastGood = Date.now();
    // The index's version (`Live-Index`, WordPlus Mesh 1.0.82): as the last index read said it, and as the parts say it
    // now, with when they last did (0: never, a node before 1.0.82 or a pull zone, whose index is read each second);
    // when an index read was last asked and last answered well; a track's last good answer from where it fetches.
    private indexVersion : string | null = null;
    private saidVersion : string | null = null;
    private versionSaidAt = 0;
    private indexAskedAt = 0;
    private indexReadAt = 0;
    private lastMedia = Date.now();
    // the nodes its last index named to go to when this one stops answering, and the origins it left, with when
    private others : string[] = [];
    private left = new Map<string, number>();
    private lastStatus = '';
    // each camera's: when its size last went down, how long it may not go up, and its stalls on the smallest
    private abr = new Map<string, AbrState>();
    // whether this device draws each picture it loads (weak.ts)
    private device = new Map<string, DeviceWatch>();
    // the pictures scrolled out of the viewer's sight (inSight)
    private unseen = new WeakSet<Element>();
    private watched = new WeakSet<Element>();
    private sight : IntersectionObserver | null = null;
    // each picture's last way to somewhere else: since when, null once there, when it was last seen on it (ms), and the
    // time it was sent to
    private seeks = new WeakMap<HTMLMediaElement, { since : number | null, seen : number, to? : number }>();
    // where each sound stands, since when, and when it was last looked at (stands)
    private stood = new WeakMap<HTMLMediaElement, { time : number, since : number, seen : number }>();
    private tooSlowUntil : number | null = null;
    // the first picture alone since (CHUNKS.leadOnlyRetryMs), that picture (a shared screen, the host's first, else the
    // host's camera, else the first person's on stage with one), every picture on stage, and each one's smallest size's
    // rate as its master playlist said it
    private leadOnly : number | null = null;
    private lead : string | null = null;
    private leadIsScreen = false;
    private pictures : string[] = [];
    // each picture that stands on its first frame until the stream comes to it, where that is, s (startsLater)
    private firstFrames = new Map<string, { at : number, sent : boolean }>();
    private firstTimer : ReturnType<typeof setTimeout> | null = null;
    // since when a start waits for the stream to be as far behind live as it is to start (startsLater)
    private nearSince : number | null = null;
    // since when a start waits for a screen, a stopped camera or a track with no parts (CHUNKS.screenStartMs)
    private screenHeldSince : number | null = null;
    private hasPlayed = false;
    private fromRoom : { at : number, held : number } | null = null;
    private prepared : { at : number, person : IndexPerson } | null = null;
    // how far behind the stream's sound a shared screen and its own sound play, s, when it ran out lately, beside a
    // connection fast enough for it, and where it stopped, on its own time, while it is to go on from there (screenGoesOn)
    private screenLag = 0;
    private screenOuts : number[] = [];
    private screenStopped : number | null = null;
    private smallestRates = new Map<string, number>();
    // in the sound alone: when its picture's part is fetched to measure the connection next (probe), and how often that
    // said not enough since
    private probeAt : number | null = null;
    private probeFails = 0;
    private probing = false;
    // when a probe last gave the picture back, while it is on trial (CHUNKS.returnHoldMs)
    private returnedAt : number | null = null;
    // when a stall that goes on was last looked at (stallGoesOn)
    private stallCheckedAt = 0;
    // the stall now left every picture at its size (sizes, longer)
    private keptStall = false;
    // how much further behind live its connection needs to be than it started, s, when that last changed, by how much, and
    // how long it holds before a step back (longer, eases)
    private reserve = 0;
    private reserveBefore = 0;
    private reserveAt = 0;
    private reserveEase = CHUNKS.reserveEaseMs;
    private easedAt : number | null = null;
    // How far behind live its viewer is to watch, s (opts.behind), as it plays now, null as near as it can. Its reserve
    // comes on top. And since when it loads again from further back for it, until it plays there (moves).
    private chosenBehind : number | null = null;
    private movingSince : number | null = null;
    // each picture's larger size measured beside it (tryLarger), by its track: what it came at, null for nothing, when,
    // and the wait before the next, one under way included
    private tried = new Map<string, { rate : number | null, at : number, wait : number, under : boolean }>();
    // since when the page is out of sight, null in sight
    private hiddenAt : number | null = null;
    // When the pictures it loads last changed (some gone for the sound or the first person's alone, or back), 0 before
    // any change: a picture's rates from before measured another share of the connection, and count no more. Without
    // it, a host's picture alone could go to the sound alone on what it measured beside the guest's.
    private picturesSince = 0;
    private lastStallAt = 0;
    // ... and the last that began while the page was shown, which its connection's rating counts (connectionOf): a
    // hidden page's stalls are as much the browser holding it back
    private shownStallAt = 0;
    // a stall that began or went on with its node out of reach (reconnecting())
    private reconnectStall = false;
    // since when the node's index has named no host or guest (CHUNKS.nobodyMs), null while it names one or has none
    private nobodySince : number | null = null;
    // since when it has not played, the stream live and something there to play (CHUNKS.stuckMs)
    private stuckSince : number | null = null;
    // since when a buffer has not opened, the page in sight (CHUNKS.openMs), and when that was last looked at
    private unopenedSince : number | null = null;
    private unopenedSeen = 0;
    private ticking = false;
    // for the viewer's `played` report since the last (played()): the index's requests and refusals, its fastest answer,
    // and where each count stood at the last report
    private indexAsked = 0;
    private indexRefused : Record<string, number> = {};
    private rttMs : number | null = null;
    // ... and the last answer's round trip, which no report starts over: the viewer's statistics (look())
    private lastRttMs : number | null = null;
    private reported : { at : number, stalls : number, stalledMs : number, bytes : Map<string, number>, dropped : Map<string, number> } = {
        at: Date.now(), stalls: 0, stalledMs: 0, bytes: new Map(), dropped: new Map(),
    };

    constructor( private opts : ChunkSessionOptions ){
        this.link = opts.link;
        this.base = opts.link.url;
    }

    // Ready the first segment of a single camera and its sound as a room plays.
    // Only its bytes. Nothing is attached or played until the session starts.
    async prepare( base : string, person : IndexPerson, element : HTMLMediaElement, signal : AbortSignal ){
        this.base = base;
        this.prepared = { at: Date.now(), person };
        const camera = person.camera && ! person.camera_muted ? this.track( 'video', person.camera, 'camera' ) : null;
        const sound = person.mic && ! person.mic_muted ? this.track( 'audio', person.mic, 'microphone' ) : null;
        await Promise.all( [ camera?.prepare( element, signal ), sound?.prepare( element, signal ) ] );
    }

    // Sample the playing room when leaving it, after any preparation.
    start( fromRoomMs? : number ){
        this.chosenBehind = this.opts.behind?.() ?? null;
        if( fromRoomMs !== undefined ) this.fromRoom = { at: Date.now(), held: fromRoomMs / 1000 };
        this.reserve = this.reserveToStart();
        if( this.reserve > 0 ) this.reserveAt = Date.now();
        // Attach immediately from the index just checked in the room. Refresh
        // in parallel in case the stage changed while the first segment came.
        if( this.prepared ){
            if( Date.now() - this.prepared.at < FIRST_CUT_MS ) this.setPeople( [ this.prepared.person ], false );
            else this.tracks.clear();
            this.prepared = null;
        }
        this.readIndex();
        this.timers.push( setInterval( () => this.pollIndex(), CHUNKS.indexEveryMs ) );
        this.timers.push( setInterval( () => this.tick(), CHUNKS.tickMs ) );
        this.scheduleRenewal();
        if( typeof document !== 'undefined' ){
            document.addEventListener( 'visibilitychange', this.onVisibility );
            document.addEventListener( 'click', this.onGesture, true );
            document.addEventListener( 'keydown', this.onGesture, true );
        }
    }

    stop(){
        this.stopped = true;
        for( const t of this.timers ) clearInterval( t );
        this.timers = [];
        if( this.firstTimer !== null ) clearTimeout( this.firstTimer );
        this.firstTimer = null;
        if( typeof document !== 'undefined' ){
            document.removeEventListener( 'visibilitychange', this.onVisibility );
            document.removeEventListener( 'click', this.onGesture, true );
            document.removeEventListener( 'keydown', this.onGesture, true );
        }
        this.sight?.disconnect();
        for( const track of this.tracks.values() ) track.stop();
        this.tracks.clear();
    }

    // The picture tried again at once, on a connection that could not carry it (the viewer's Try again).
    retryPicture(){
        if( this.tooSlowUntil === null ) return;
        this.tooSlowUntil = null;
        this.probeAt = null;
        this.picturesSince = Date.now();
        this.backSince = Date.now();
        // with others on stage, the first person's picture first, as after a probe
        if( this.pictures.length > 1 ) this.leadOnly = Date.now();
        this.log( 'chunks: the picture tried again, asked' );
        this.readIndex();
    }

    // Back to live: the delay its stalls built is dropped.
    backToLive(){
        this.keepsReserve( 0 );
        this.toLive = true;
        this.tick();
    }

    // The browser can allow sound (including a muted sound) but refuse the picture. In that
    // case no sound prompt will call startAudio. Start just the refused pictures in a gesture.
    private onGesture = ( event : Event ) => {
        if( event.isTrusted ) this.startPictures();
    };

    private startPictures(){
        if( ! this.refusedPictures.size || this.stopped ) return;
        for( const track of this.tracks.values() ){
            const el = track.element;
            if( ! el || track.kind !== 'video' || ! this.refusedPictures.delete( track.sid ) ) continue;
            el.play().then( () => {
                // A picture standing on its first frame still has to wait for the sound to reach it.
                if( track.element === el && ( this.clock.phase !== 'playing' || this.joining.has( track.sid ) ) ) el.pause();
            } ).catch( ( e : DOMException ) => {
                if( e?.name === 'NotAllowedError' && track.element === el && ! this.stopped ) this.refusedPictures.add( track.sid );
            } );
        }
    }

    // The viewer's click, where the browser wanted one before playing sound: each sound played in it (Safari lets an
    // element play with sound once it has in a click), a refused one from where the picture plays, and paused again
    // while the stream waits.
    startAudio(){
        this.interrupted = false;
        this.audioBlocked = false;
        this.startPictures();
        const at = this.playhead();
        for( const track of this.tracks.values() ){
            const el = track.element;
            if( ! el || track.kind !== 'audio' || this.joining.has( track.sid ) ) continue;
            if( this.refused.delete( track.sid ) && at !== null ){
                const to = at - this.lagOf( track.source );
                el.currentTime = to;
                this.unlocking.set( el, to );
                // As for another sound sent to the one that leads, leave it time to land before trying again.
                this.clock.jumps = { ...this.clock.jumps, [ track.sid ]: { at: Date.now(), ahead: 0 } };
            }
            el.play().then( () => {
                // The clock can start or the element be handed back before play resolves.
                if( track.element === el && this.clock.phase !== 'playing' ) el.pause();
            } ).catch( () => {} );
        }
        this.refused.clear();
        this.report();
        this.soon();
    }

    // The link the session uses now.
    currentLink() : ChunkLink {
        return { url: this.base, expires: this.link.expires, ...( this.link.origin ? { origin: this.link.origin } : {} ) };
    }

    // On fallback the player checks these tracks before leaving a working room.
    missingTracks() : string[] {
        return [ ...this.tracks.values() ].filter( t => t.partsMissing ).map( t => t.track );
    }

    private log( line : string ){
        this.opts.log?.( line );
    }

    private fail( reason : string ){
        if( this.failure || this.stopped ) return;
        this.failure = reason;
        // no node said why: how far each track got says where it stopped
        if( /^(stuck|not opened) /.test( reason ) ){
            // a line each: a trace's line is cut at 300 characters
            const page = 'chunks: the page ' + ( this.hidden() ? 'out of sight' : 'in sight' ) + ', ';
            for( const track of [ ...this.tracks.values() ].slice( 0, 4 ) ) this.log( page + track.how() );
        }
        this.log( 'chunks: watched another way, ' + reason );
        this.report();
    }

    // ----- who is on stage

    // Each second (and each tick, for tracks gone quiet): the index read from a node that says nothing of it on the
    // parts (before WordPlus Mesh 1.0.82, a pull zone, or one that said nothing for indexQuietMs) on each second's
    // timer, as before realtime-client 1.0.115, and from one that does, only when the parts say another version or
    // "go", when the tracks have had no answer for tracksQuietMs, while its reads fail, while the stream waits or
    // nothing is on stage, and after indexQuietMs; never more than once a second.
    private pollIndex( tick = false ){
        const now = Date.now();
        if( now - this.versionSaidAt > CHUNKS.indexQuietMs ){
            if( ! tick ) this.readIndex();
            return;
        }
        if( now - this.indexAskedAt < CHUNKS.indexEveryMs ) return;
        if( this.saidVersion !== this.indexVersion
            || this.indexFailingSince !== null || this.waiting || this.tracks.size === 0
            || now - this.lastMedia >= CHUNKS.tracksQuietMs || now - this.indexReadAt >= CHUNKS.indexQuietMs ) this.readIndex();
    }

    // A track's good answer from where it fetches: the node answers. What it says of the index (WordPlus Mesh 1.0.82):
    // its version, the index read at once when it is another or "go" (pollIndex reads it within a second when one was
    // asked for less than a second ago), and on a microphone's, whether its person speaks, newer than the index's.
    private answered( kind : 'video' | 'audio', id : string, res? : Response ){
        const now = Date.now();
        this.lastGood = now;
        if( ! res?.headers || ! res.url || new URL( res.url ).origin !== new URL( this.base ).origin ) return;
        this.lastMedia = now;
        const version = res.headers.get( INDEX_HEADER );
        if( version !== null ){
            this.saidVersion = version;
            this.versionSaidAt = now;
            if( version !== this.indexVersion && now - this.indexAskedAt >= CHUNKS.indexEveryMs ) this.readIndex();
        }
        const speaking = kind === 'audio' ? res.headers.get( SPEAKING_HEADER ) : null;
        if( speaking === '1' || speaking === '0' ) this.setSpeaking( id, speaking === '1' );
    }

    // Whoever's microphone is the track `id` speaks or not, as its sound part said: told when it changed.
    private setSpeaking( id : string, speaking : boolean ){
        if( ! this.people.some( ( p ) => p.mic?.track === id && p.speaking !== speaking ) ) return;
        this.people = this.people.map( ( p ) => p.mic?.track === id ? { ...p, speaking } : p );
        this.opts.people( this.people );
    }

    // How long a read asked at `asked` may go unanswered: indexTimeoutMs, and from a node that says its version on the
    // parts, where it is read once the tracks went quiet, indexTimeoutMs after their last answer, at least half of it
    // after the read was asked. A node frozen under its viewers is left as soon as when the index was read every
    // second: its read began on average half a second after it froze, and failed after indexTimeoutMs.
    private indexHangMs( asked : number ){
        if( this.versionSaidAt === 0 ) return CHUNKS.indexTimeoutMs;
        return Math.max( CHUNKS.indexTimeoutMs / 2, Math.min( CHUNKS.indexTimeoutMs, this.lastMedia + CHUNKS.indexTimeoutMs - asked ) );
    }

    private async readIndex(){
        if( this.stopped || this.failure || this.indexing ) return;
        this.indexing = true;
        const asked = Date.now();
        this.indexAskedAt = asked;
        const from = this.base;
        const abort = new AbortController();
        const timer = setTimeout( () => abort.abort(), this.indexHangMs( asked ) );
        // its answer's time, a round trip and the node's reply (the index is never held): the fastest since the last
        // report is its round trip there
        const read = async () => {
            const sent = performance.now();
            this.indexAsked++;
            try {
                const res = await fetch( this.base + 'index.json', { cache: 'no-store', signal: abort.signal } );
                if( res.ok && ! res.redirected ){
                    this.lastRttMs = Math.round( performance.now() - sent );
                    this.rttMs = Math.min( this.rttMs ?? Infinity, this.lastRttMs );
                }
                if( ! res.ok ) this.indexRefused[ String( res.status ) ] = ( this.indexRefused[ String( res.status ) ] ?? 0 ) + 1;
                return res;
            } catch ( e ) {
                this.indexRefused[ '0' ] = ( this.indexRefused[ '0' ] ?? 0 ) + 1;
                throw e;
            }
        };
        try {
            let res = await read();
            if( ( res.status === 401 || res.status === 403 ) && await this.renewRefused( res.status ) ){
                res = await read();
            }
            if( this.stopped ) return;
            if( res.status === 404 ){
                await res.body?.cancel();
                this.indexFailingSince = null;
                this.lastGood = Date.now();
                this.nobodySince = null;
                this.setPeople( [], true );
                return;
            }
            if( ! res.ok ){
                await res.body?.cancel();
                if( res.status === 401 || res.status === 403 ) this.fail( 'refused ' + res.status );
                else this.indexTrouble( 'index ' + res.status, asked, from );
                return;
            }
            // sent on to another node (this one takes no new viewers): its base from now on
            if( res.redirected && res.url.endsWith( '/index.json' ) ) this.base = res.url.slice( 0, -'index.json'.length );
            const index = await res.json() as { publishers? : IndexPerson[], others? : unknown, webm? : unknown, self? : unknown };
            // a browser that plays the sound in WebM alone, on a node that cuts none (before WordPlus Mesh 1.0.79): the
            // stream another way at once, not after its tracks fail
            if( index.webm !== true && soundType() === SOUND_WEBM ){
                this.fail( 'no webm on the node' );
                return;
            }
            this.indexFailingSince = null;
            this.lastGood = Date.now();
            this.indexReadAt = Date.now();
            this.indexVersion = res.headers?.get?.( INDEX_HEADER ) ?? null;
            this.others = Array.isArray( index.others ) ? index.others.filter( ( o ) : o is string => typeof o === 'string' && /^https?:\/\//.test( o ) ) : [];
            this.goSelf( index.self, from );
            const publishers = index.publishers ?? [];
            // Everyone on stage gone is nobody at once. None there yet is for nobodyMs a stream that is starting, whose
            // node reads the first tracks.
            if( publishers.some( ( p ) => p.role === 'host' || p.role === 'guest' ) ) this.nobodySince = null;
            else this.nobodySince ??= this.people.length > 0 ? -Infinity : Date.now();
            this.setPeople( publishers, ! stageReady( publishers ) );
        } catch ( e ) {
            if( ! this.stopped ) this.indexTrouble( abort.signal.aborted ? 'index no answer' : ( e as Error ).message, asked, from );
        } finally {
            clearTimeout( timer );
            this.indexing = false;
        }
    }

    // The node's own address, as its index names it (`self`, WordPlus Mesh 1.0.80): a viewer that reached it through the
    // stream's shared name goes on there at once, so its requests stay with the node serving it whatever the shared
    // name's DNS gives its next connection, and the mesh can place it or move it by that address (a redirect of its
    // index, followed above). Its tracks take the new base at their next request: the same node, the same token. Only
    // from a node (a pull zone's viewers fetch from the zone alone), and only where the base is still the one read (a
    // move meanwhile wins). A node before 1.0.80 names none, and nothing changes.
    private goSelf( self : unknown, from : string ){
        if( ( this.link.origin ?? 'mesh' ) !== 'mesh' || this.base !== from || typeof self !== 'string' || ! /^https?:\/\/[^/]+\/?$/.test( self ) ) return;
        const at = new URL( this.base ), own = new URL( self );
        // nor back to a name it left a moment ago, out of reach while the shared name still answers (leaveNode)
        if( own.origin === at.origin || Date.now() - ( this.left.get( own.origin ) ?? -Infinity ) <= CHUNKS.leftForMs ) return;
        this.base = own.origin + at.pathname;
        this.log( 'chunks: on ' + own.host + ', its node by its own name, from ' + at.host );
    }

    // The index out of reach since a read asked at `asked` of `from` (a hanging one counts from when it was asked): on
    // to another node after moveAfterMs, and the stream watched another way once neither the index nor any track has
    // had a good answer for giveUpMs. Tracks still loading keep it on the chunks: the shared name's node may send index
    // reads on to a node that just died until its record expires (the mesh's node_ttl, 15 s), and answers the tracks
    // itself. A read of a node it has left since counts against that node alone.
    private indexTrouble( why : string, asked : number, from : string ){
        const now = Date.now();
        if( new URL( from ).origin !== new URL( this.base ).origin ){
            this.left.set( new URL( from ).origin, now );
            return;
        }
        // From a node that says its version on the parts, read only once its tracks went quiet: counted from their last
        // answer, at most tracksQuietMs before the read, so it leaves the node about as soon as a read every second did,
        // and one failed read of a stream with nothing new for long is not taken for a node gone.
        this.indexFailingSince ??= this.versionSaidAt > 0 ? Math.max( asked - CHUNKS.tracksQuietMs, Math.min( asked, this.lastMedia ) ) : asked;
        if( now - this.indexFailingSince >= CHUNKS.moveAfterMs ) this.leaveNode( why );
        if( now - this.indexFailingSince > CHUNKS.giveUpMs && now - this.lastGood > CHUNKS.giveUpMs ) this.fail( 'trouble ' + why );
    }

    // From the node out of reach to the first its last index named (`others`, the mesh's nodes that take a stream's
    // viewer, by their own names) that it hasn't left in leftForMs, or with none, back to the link's own address: every
    // track asked again there from where the stream plays (what hangs on the node out of reach let go), what is in the
    // buffer playing on. The others first: a viewer that reached its node through the shared name can't go back
    // through it, whose DNS leads to the dead node until the mesh's controller takes it out, minutes later. Each move
    // leaves a node, so one whose first read fails too is left at once for the next. Never off a pull zone (Bunny),
    // whose viewers fetch from it alone, with its own token in their path.
    private leaveNode( why : string ){
        if( ( this.link.origin ?? 'mesh' ) !== 'mesh' ) return;
        const now = Date.now();
        const was = new URL( this.base );
        this.left.set( was.origin, now );
        const own = new URL( this.link.url );
        const open = ( origin : string ) => origin !== was.origin && now - ( this.left.get( origin ) ?? -Infinity ) > CHUNKS.leftForMs;
        const next = this.others.find( open ) ?? ( open( own.origin ) ? own.origin : null );
        if( next === null ) return;
        this.base = next + was.pathname;
        this.log( 'chunks: ' + was.host + ' out of reach (' + why + '), ' + ( next === own.origin ? 'back to ' : 'on to ' ) + new URL( next ).host );
        for( const track of this.tracks.values() ){
            if( this.suspended.has( track.sid ) ) continue;
            track.restart();
        }
    }

    private setPeople( list : IndexPerson[], notLive : boolean ){
        this.waiting = notLive;
        const uncut = list.flatMap( ( p ) => notCut( p ).map( ( s ) => p.identity + ' ' + s ) );
        if( uncut.length > 0 ){
            this.fail( 'uncut ' + uncut.join( ', ' ) );
            return;
        }

        const keep = new Set<string>();
        const people : ChunkPerson[] = [];
        const tooSlow = this.tooSlowUntil !== null && Date.now() < this.tooSlowUntil;
        // the pictures on stage, the one shown alone on a connection too slow for them all first: a shared screen, which is
        // what its stream is about while it is shared, the host's before a guest's, then the host's camera
        const onStage = list.filter( ( p ) => p.role === 'host' || p.role === 'guest' );
        onStage.sort( ( a, b ) => ( a.role === 'host' ? 0 : 1 ) - ( b.role === 'host' ? 0 : 1 ) );
        this.pictures = [ ...onStage.map( ( p ) => p.screen ), ...onStage.map( ( p ) => p.camera_muted ? undefined : p.camera ) ]
            .filter( ( id ) : id is string => !! id );
        this.lead = this.pictures[0] ?? null;
        this.leadIsScreen = onStage.some( ( p ) => !! p.screen );
        if( this.leadOnly !== null && this.pictures.length < 2 ) this.leadOnly = null;
        // nobody's picture to wait for
        if( this.pictures.length === 0 ) this.backSince = null;
        const picture = ( id : string | undefined, source : ChunkSource ) => {
            if( ! id ) return null;
            if( ! tooSlow && ( this.leadOnly === null || id === this.lead ) ) return this.track( 'video', id, source );
            this.slowGone.add( id );
            return null;
        };
        for( const p of list ){
            if( p.role !== 'host' && p.role !== 'guest' ) continue;
            // A camera or microphone turned off sends nothing: no track, so the clock never waits for one. On a connection
            // too slow for every picture, the first one alone, and too slow for that, none.
            const camera = picture( p.camera_muted ? undefined : p.camera, 'camera' );
            const mic = p.mic && ! p.mic_muted ? this.track( 'audio', p.mic, 'microphone' ) : null;
            const screen = picture( p.screen, 'screen' );
            const screenAudio = p.screen_audio ? this.track( 'audio', p.screen_audio, 'screen_audio' ) : null;
            for( const t of [ camera, mic, screen, screenAudio ] ) if( t ) keep.add( t.track );
            people.push( {
                identity: p.identity,
                name: p.name || p.identity,
                role: p.role,
                avatar: p.avatar && p.avatar.startsWith( 'https://' ) ? p.avatar : null,
                camera,
                mic,
                screen,
                screenAudio,
                micMuted: ! p.mic || !! p.mic_muted,
                speaking: !! p.speaking,
                encoder: p.identity === INGEST_IDENTITY,
            } );
        }
        for( const [ id, track ] of this.tracks ){
            if( keep.has( id ) ) continue;
            track.stop();
            this.tracks.delete( id );
            this.joining.delete( track.sid );
            this.joinSince.delete( track.sid );
            this.outSince.delete( track.sid );
            this.joinFrom.delete( track.sid );
            this.firstFrames.delete( track.sid );
            this.inSince.delete( track.sid );
            this.lateOnce.delete( track.sid );
            this.refused.delete( track.sid );
            this.refusedPictures.delete( track.sid );
            this.hiddenSize.delete( track.sid );
            this.suspended.delete( track.sid );
            this.device.delete( track.track );
        }
        if( ! [ ...this.tracks.values() ].some( ( t ) => isScreen( t.source ) ) ){
            this.screenLag = 0;
            this.screenOuts = [];
            this.screenStopped = null;
        }
        people.sort( ( a, b ) => ( a.role === 'host' ? 0 : 1 ) - ( b.role === 'host' ? 0 : 1 ) );
        const changed = JSON.stringify( people.map( personKey ) ) !== JSON.stringify( this.people.map( personKey ) );
        this.people = people;
        if( changed ) this.opts.people( people );
        this.report();
    }

    private track( kind : 'video' | 'audio', id : string, source : ChunkSource ) : ChunkTrack {
        let track = this.tracks.get( id );
        if( ! track ){
            const sid = 'chunks-' + id;
            track = new ChunkTrack( kind, id, {
                // attached to an element anew (a new tile, a layout's) while the stream plays: it waits until it has
                // something where it plays, a picture for at most CHUNKS.joinWaitMs (joinsLate)
                attached: () => {
                    // A replacement MediaSource starts at zero, even on the same element (a decoder restart).
                    const first = this.firstFrames.get( sid );
                    if( first ) first.sent = false;
                    if( this.clock.phase === 'starting' ) return;
                    this.joining.set( sid, CLOCK.startAhead );
                    if( kind === 'video' ){
                        this.joinSince.set( sid, Date.now() );
                        this.joinFrom.set( sid, this.joinFrom.get( sid ) ?? Date.now() );
                    }
                },
                base: () => this.base,
                playhead: ( ahead ) => {
                    const at = this.playhead( ahead );
                    // While another tab owns the sound, trim the paused buffer behind the
                    // next start. The element itself can stand for the entire interruption.
                    if( at === null && this.interrupted && kind === 'audio' && this.edge !== null && ahead === undefined ){
                        return this.edge - this.delay() - this.reserve - this.lagOf( source );
                    }
                    return at === null ? null : at - this.lagOf( source );
                },
                begins: () => this.edge === null ? null : this.edge - this.startBehind() - this.lagOf( source ),
                behind: () => this.startBehind() + this.lagOf( source ),
                returning: () => this.fromRoom !== null,
                renew: ( status ) => this.renewRefused( status ),
                changed: () => this.soon(),
                edge: ( t ) => {
                    if( this.edge === null || t > this.edge ) this.edge = t;
                    this.sawEdge( t );
                },
                failed: ( reason ) => this.fail( kind + ' ' + reason ),
                good: ( res ) => this.answered( kind, id, res ),
                playing: () => this.clock.phase === 'playing' && ! this.waiting && ! this.failure,
                log: ( line ) => this.log( line ),
                startSize: ( variants, element ) => {
                    const back = this.slowGone.delete( id );
                    if( ! back && this.leadOnly === null ){
                        this.share();
                        return Math.max( this.startSize( variants, element, source ), this.shared?.at.get( id ) ?? 0 );
                    }
                    // back after a connection too slow for it, or a screen shared on one that carries one picture alone:
                    // its smallest, held there as after a step down
                    this.abr.set( id, { ...( this.abr.get( id ) ?? newAbr() ), downAt: Date.now(), smallStalls: [] } );
                    this.log( 'chunks: ' + id + ( back ? ' back' : '' ) + ' at its smallest, ' + variants[ variants.length - 1 ].height + 'p' );
                    return variants.length - 1;
                },
            }, source );
            this.tracks.set( id, track );
        }
        return track;
    }

    // ----- the link

    private scheduleRenewal(){
        const wait = Math.max( 10_000, this.link.expires - Date.now() - CHUNKS.renewBeforeMs );
        const timer = setTimeout( async () => {
            this.timers = this.timers.filter( ( t ) => t !== timer );
            if( this.stopped ) return;
            await this.renewNow();
            if( ! this.stopped ) this.scheduleRenewal();
        }, wait );
        this.timers.push( timer );
    }

    // To another origin (the cloud's `chunks_move`): the next request of every track goes there, what plays goes on.
    // Whether it moved.
    async move( origin : ChunkOrigin ) : Promise<boolean> {
        if( this.stopped || ( this.link.origin ?? 'mesh' ) === origin ) return false;
        return await this.renewNow( origin ) && ( this.link.origin ?? 'mesh' ) === origin;
    }

    private renewRefused( status : number ) : Promise<boolean> {
        return canRenewLink( status, this.link.origin ) ? this.renewNow() : Promise.resolve( false );
    }

    // One renewal at a time, for every track that met a 401 (or a pull zone's 403), and a move.
    // A renewal from the origin it has keeps the node it fetches from, one its index sent it on to (readIndex) with the
    // new token, and not the link's shared name, which may be the node that sent it away. A move takes the link's, where
    // the index places it again.
    private renewNow( origin : ChunkOrigin = this.link.origin ?? 'mesh' ) : Promise<boolean> {
        this.renewing ??= ( async () => {
            try {
                const link = await this.opts.renew( origin );
                if( ! link ) return false;
                const was = new URL( this.base );
                const next = new URL( link.url );
                const same = ( link.origin ?? 'mesh' ) === ( this.link.origin ?? 'mesh' );
                this.link = link;
                this.base = same && was.host !== next.host ? was.origin + next.pathname : link.url;
                const now = new URL( this.base ).host;
                if( now !== was.host ) this.log( 'chunks: now from ' + now + ' (' + ( link.origin ?? 'mesh' ) + ')' );
                return true;
            } catch ( e ) {
                return false;
            } finally {
                setTimeout( () => { this.renewing = null; }, 1000 );
            }
        } )();
        return this.renewing;
    }

    // ----- sizes

    // How tall its element shows a picture, in device pixels up to `most` a CSS pixel (densityOf); before it is on
    // screen, the start's.
    private heightOf( element : HTMLMediaElement | null, most : number ) : number {
        const density = Math.min( most, Math.max( 1, Number( globalThis.devicePixelRatio ) || 1 ) );
        return element && element.clientHeight > 0 ? element.clientHeight * density : CHUNKS.startHeight;
    }

    // The largest size worth loading: the viewer's choice, whatever the player's size, as the engine asks for a chosen
    // layer over WebRTC (client.ts, CHOSEN_DENSITY); on Auto, the smallest as tall as its element shows (fitOf), a
    // screen's in full (CHUNKS.screenFit).
    private fitFor( variants : Variant[], element : HTMLMediaElement | null, source : ChunkSource = 'camera' ) : number {
        return this.choiceOf( variants ) ?? fitOf( variants, this.heightOf( element, densityOf( source ) ), source === 'screen' ? CHUNKS.screenFit : undefined );
    }

    // The most of its sizes a picture may load as things are on stage: what its element shows, and what everyone there
    // shares of this viewer leaves it (share).
    private shareOf( track : ChunkTrack ) : number {
        return this.shared?.at.get( track.track ) ?? 0;
    }

    // Shared out again among the pictures whose sizes are known, by how large each is shown now. The one of a hidden page
    // too: what it may load as it comes back (backInSight). One no layout shows loads nothing, and takes nothing.
    private share(){
        if( ! this.opts.limit ) return;
        const pictures : SharedPicture[] = [];
        let lines = 0;
        for( const track of this.tracks.values() ){
            if( track.kind !== 'video' || track.variants.length === 0 || ! track.element ) continue;
            const most = densityOf( track.source );
            const height = this.heightOf( track.element, most );
            const wide = track.element.clientHeight > 0 ? track.element.clientWidth / track.element.clientHeight : 16 / 9;
            // what the node lists of a size has the sound's and a tenth on top (m3u8.ts)
            const sizes = track.variants.map( ( v ) => ( { lines: v.height, kbps: v.bandwidth / 1100 } ) );
            pictures.push( { id: track.track, sizes, wants: this.fitFor( track.variants, track.element, track.source ), width: height * wide, height } );
            lines = Math.max( lines, Math.min( track.variants[0].width || Infinity, track.variants[0].height ) );
        }
        const before = this.shared;
        this.shared = shareOut( pictures, this.opts.limit( lines ), before );
        if( this.shared.at === before?.at || pictures.length < 2 ) return;
        const less = pictures.filter( ( p ) => ( this.shared!.at.get( p.id ) ?? 0 ) > p.wants && this.shared!.at.get( p.id ) !== before?.at.get( p.id ) );
        if( less.length ) this.log( 'chunks: ' + pictures.length + ' pictures share ' + this.shared.limit + ' kbit/s, ' + less.map( ( p ) => p.id + ' at most ' + p.sizes[ this.shared!.at.get( p.id )! ]!.lines + 'p' ).join( ', ' ) );
    }

    // The size the viewer chose, or null on Auto, as for a choice of none of these sizes.
    private choiceOf( variants : Variant[] ) : number | null {
        const chosen = this.opts.choice?.( variants ) ?? null;
        return chosen !== null && chosen >= 0 && chosen < variants.length ? chosen : null;
    }

    // Whether any of a picture is in the window, true while nothing says. Chrome shows no frame of one scrolled out of it,
    // and counts every one as dropped (2026-12-20).
    private inSight( el : Element ) : boolean {
        if( typeof IntersectionObserver === 'undefined' ) return true;
        this.sight ??= new IntersectionObserver( ( entries ) => {
            for( const e of entries ) if( e.isIntersecting ) this.unseen.delete( e.target ); else this.unseen.add( e.target );
        } );
        if( ! this.watched.has( el ) ){
            this.watched.add( el );
            this.sight.observe( el );
        }
        return ! this.unseen.has( el );
    }

    // The largest size this device draws, as an index of its sizes (weak.ts). Any where the viewer chose one, which is
    // theirs, but a picture never drawn is watched another way at any size.
    private drawn( track : ChunkTrack, now : number, playing : boolean ) : number {
        const el = track.element as HTMLVideoElement | null;
        if( ! el || typeof el.getVideoPlaybackQuality !== 'function' || track.size < 0 ) return 0;
        // judged afresh where its sizes are others now, as of a shared window made larger
        const of = track.variants.map( ( v ) => v.height ).join();
        let watch = this.device.get( track.track );
        if( ! watch || watch.of !== of ) this.device.set( track.track, watch = new DeviceWatch( of ) );
        const { totalVideoFrames: total, droppedVideoFrames: dropped } = el.getVideoPlaybackQuality();
        // what it decodes on its way to where it was sent counts as dropped, and is no sign of its device
        const sentAt = el.seeking ? now : this.seeks.get( el )?.seen ?? track.sizedAt;
        const time = el.currentTime;
        const range = track.ranges().find( ( [ a, b ] ) => a <= time && time < b );
        const down = watch.look( { now, total, dropped, size: track.size, smallest: track.variants.length - 1, sizedAt: track.sizedAt, sentAt,
            time, ahead: range ? range[1] - time : 0, rate: el.playbackRate, seeking: el.seeking,
            playing: playing && ! el.paused && ! this.hidden() && this.inSight( el ) && track.size === track.target } );
        // the sound plays on, so nothing else would ever say it: a person looks at a black picture
        if( watch.blank ) this.fail( 'nothing drawn of ' + track.track );
        if( this.choiceOf( track.variants ) !== null ) return 0;
        if( down !== null ) this.log( 'chunks: ' + track.track + ' drops frames on this device, at most ' + track.variants[ down ]!.height + 'p (' + watch.sign + ')' );
        return Math.min( watch.floor, track.variants.length - 1 );
    }

    // The size a picture starts at: what its element shows, within CHUNKS.startHeight, as nothing is known of the
    // connection yet. Where that leaves the smallest of three alone, the one above it, within CHUNKS.startMostHeight,
    // unless the browser says its connection is too slow for it (Chrome's and Edge's alone do). Of two sizes too for a
    // shared screen whose node says what each takes: an Ultra HD one's whole size is not sent over a thin upload.
    private startSize( variants : Variant[], element : HTMLMediaElement | null, source : ChunkSource = 'camera' ) : number {
        const fit = this.fitFor( variants, element, source );
        const smallest = variants.length - 1;
        let i = fit;
        while( i < smallest && variants[i].height > CHUNKS.startHeight ) i++;
        const above = variants[ smallest - 1 ];
        if( i !== smallest || i === fit || above.height > CHUNKS.startMostHeight ) return i;
        if( smallest < 2 && ( source !== 'screen' || above.average === null ) ) return i;
        const said = ( globalThis.navigator as { connection? : { downlink? : number } } | undefined )?.connection?.downlink;
        const needs = needOf( above, source === 'screen' ? above.average : null );
        return typeof said === 'number' && said > 0 && said * 1_000_000 < needs * ABR.upMargin ? i : i - 1;
    }

    // The viewer chose another picture (options.choice), or the stream's delay changed (options.behind): looked at now.
    chosen(){
        this.soon();
    }

    // Each camera's size (abr.ts), `out` the elements that ran out in a stall that began now, or that a stall going on
    // shows too slow for their size (stallGoesOn), their parts' rate since it began in `rates`, and while the stream
    // plays what each element has ahead of where it plays in `ahead`. `room`: it ran out just now, and a longer buffer can
    // be had. Answers whether every picture that ran out stays at its size for that.
    private sizes( out : Set<string>, now : number, rates? : Map<string, number>, ahead? : Map<string, number>, room = false ) : boolean {
        let kept = true;
        if( this.returnedAt !== null ){
            if( now - this.returnedAt >= CHUNKS.returnHoldMs ){
                // it held: the next sound alone measures again from the start
                this.returnedAt = null;
                this.probeFails = 0;
            } else if( out.size > 0 ){
                this.returnFailed( now );
                return false;
            }
        }
        // The sound ran out while the pictures came: a picture that took the line it needed yields as if it had run out
        // itself, down to its smallest, then the sound alone. On 3G (400 kbit/s and 2 s a request) the sound ran out 17
        // times in two minutes beside a picture at 180p, which never ran out to say so (the lab, 2026-12-12).
        const soundOut = [ ...this.tracks.values() ].some( ( t ) => t.kind === 'audio' && out.has( t.sid ) );
        this.share();
        for( const track of this.tracks.values() ){
            if( track.kind !== 'video' || track.variants.length === 0 || track.target < 0 ) continue;
            // a picture of a hidden page: its smallest, or nothing (hiddenPictures)
            if( this.hiddenSize.has( track.sid ) ) continue;
            this.smallestRates.set( track.track, track.variants[ track.variants.length - 1 ].bandwidth );
            const recent = rates?.get( track.sid ) ?? ( this.picturesSince > 0 ? track.rateSince( this.picturesSince, 3 ) : track.recent );
            // the newest: the part coming now or the last one, of the last few seconds at the size it loads, never
            // what came while others shared the connection
            const since = Math.max( now - CHUNKS.comingMs, track.sizedAt, track.loadsAt, this.picturesSince );
            const coming = lowestRate( track.flowRate( since, now ), track.rateSince( since, 1 ) );
            const empty = out.has( track.sid );
            const buffered = empty ? 0 : ahead?.get( track.sid ) ?? null;
            // A change queued for the next segment may still be waiting on the size that ran out.
            // Count the stall against the size actually loading and keep any lower target already chosen.
            const pending = empty && track.size >= 0 && track.target !== track.size;
            // its parts since the pictures loaded last changed alone (picturesSince)
            const measured = this.picturesSince > 0 ? track.rateSince( this.picturesSince ) : track.measured;
            // the sound ran out beside it: its own when its parts leave the sound no room at its size, or at its
            // smallest, where only stalls lead to the sound alone. A picture its line carries keeps its size.
            const rate = recent ?? measured;
            const smallest = track.variants.length - 1;
            const tookTheLine = soundOut && ( track.target >= smallest || rate === null || rate < track.needs( track.target, now ) * ABR.upMargin );
            const shown = Math.max( this.fitFor( track.variants, track.element, track.source ), this.shareOf( track ) );
            // before it is looked at again: a stall forgets its looks
            const struggles = this.device.get( track.track )?.struggles( now ) ?? false;
            const drawn = this.drawn( track, now, ! empty && ahead !== undefined );
            const fit = track.sent( Math.max( shown, drawn ) );
            // what its larger sizes take now, a shared screen's
            if( track.target > fit ) track.readRates( now );
            const takes = track.variants.map( ( _, i ) => track.takesOf( i, now ) );
            const abr = this.abr.get( track.track ) ?? newAbr();
            // measured again from its last stall, or its last step down
            const from = Math.max( this.lastStallAt, abr.downAt, this.picturesSince );
            const tried = this.tried.get( track.track );
            const r = abrStep( abr, {
                now,
                variants: track.variants,
                size: pending ? track.size : track.target,
                fit,
                ranOut: empty || tookTheLine,
                soundOut: tookTheLine && ! empty,
                lastStallAt: this.lastStallAt,
                room: room && ! struggles,
                sinceStall: track.rateSince( from ),
                tried: tried && tried.at >= from && now - tried.at < CHUNKS.triedForMs ? tried.rate : null,
                takes,
                measured,
                recent,
                coming,
                following: track.comes && buffered !== null && coming !== null && coming < track.needs( track.size, now )
                    ? track.followingRate( since, now ) : null,
                ahead: buffered,
                trip: track.roundTrip(),
                sizedAt: track.sizedAt,
                rising: ! pending && track.target < track.size,
                fresh: now - track.loadsAt < ABR.freshMs || now < track.triesUntil,
            } );
            this.abr.set( track.track, r.state );
            if( r.kept ) this.log( 'chunks: ' + track.track + ' stays at ' + track.variants[ track.target ].height + 'p, its connection carries it' );
            // one at its smallest, or beside a sound that ran out alone: where it does, as well
            else if( ( empty || soundOut ) && ( r.why === 'down' || measured === null || measured < track.needs( track.target, now ) * ABR.keeps ) ) kept = false;
            if( r.wants !== undefined ) this.tryLarger( track, r.wants, takes[ r.wants ], now );
            if( r.tooSlow ){
                this.tooSlowFor( now, rates );
                // the pictures on stage are others now: each looked at again at the next tick
                return false;
            }
            if( pending || r.size !== track.target ){
                // never one its sender stopped (track.ts, sent)
                let size = track.sent( pending ? Math.max( track.target, r.size ) : r.size );
                // up to one it stopped, which leaves it where it is: the next one still sent, where its parts came fast
                // enough for that, and no larger than fits
                if( r.why === 'up' && ! pending && size >= track.target ){
                    const up = track.larger();
                    if( up === null || up < fit || ! carriesUp( track.variants[ up ]!, takes[ up ], measured ) ) continue;
                    size = up;
                }
                if( size === track.target && ! pending ) continue;
                // one its window shows no more of waits for a key frame that comes anyway, one its device cannot draw does not
                track.setSize( size, r.why === 'fit' && shown >= drawn ? CHUNKS.smallerWaitsMs : 0 );
                if( ! r.why ) continue; // a queued step up cancelled at the smallest size
                const atOnce = ( r.why === 'down' || r.why === 'drain' ) && this.switchesNow( track, empty, buffered ?? 0, lowestRate( recent, coming ), now );
                this.log( 'chunks: ' + track.track + ' ' + r.why + ' to ' + track.variants[ size ].height + 'p' + ( atOnce ? ', at once' : '' ) );
            }
        }
        this.leadOnlyEnds( now );
        return kept;
    }

    // The next stream starts with it too (behind.ts), whatever the delay of this one: the player finds what a connection
    // needs past the delay its streamer set.
    private keepsReserve( s : number ){
        if( s === this.reserve ) return;
        this.reserve = s;
        keepBehind( s, this.chosenBehind ?? 0 );
    }

    // What it starts with of that: what the last stream here needed, but for what this one's delay holds already.
    private reserveToStart() : number {
        return Math.min( CHUNKS.reserveKept, behindKept( this.chosenBehind ?? 0 ) );
    }

    // How far behind live to watch changed (opts.behind): there at once. Nearer, and further back within what
    // every element has loaded, by the clock's jump (toLive), back over what they saw. Further than that, everything is let
    // go and loaded again from there, as the nodes keep about a minute: to stand still for it takes as long as the delay
    // grows by, up to half a minute. True where it loads again, with nothing to play yet.
    private moves( now : number ) : boolean {
        const to = this.opts.behind?.() ?? null;
        if( to === this.chosenBehind ) return false;
        this.chosenBehind = to;
        this.fromRoom = null;
        this.reserve = this.reserveToStart();
        this.reserveAt = now;
        this.easedAt = null;
        this.log( 'chunks: to watch ' + ( to === null ? 'as near live as it can' : to + ' s behind live' ) );
        if( this.edge === null ) return false;
        const from = this.edge - this.delay() - this.reserve;
        const views = this.views( false );
        if( views.every( ( v ) => v.ranges.length > 0 && v.ranges[ v.ranges.length - 1 ][0] <= from + CLOCK.startLate ) ){
            if( this.clock.phase !== 'starting' ) this.toLive = true;
            return false;
        }
        this.movingSince = now;
        this.apply( [ { type: 'pause', ids: views.map( ( v ) => v.id ) } ] );
        this.clock = { ...newClock(), stalls: this.clock.stalls, stalledMs: this.clock.stalledMs, startStalls: this.clock.stalls, startingSince: now };
        for( const track of this.tracks.values() ) if( ! this.suspended.has( track.sid ) ) track.reload();
        this.report();
        return true;
    }

    // Further behind live from now on, as its connection falters and carries its pictures' sizes otherwise.
    private longer( now : number ){
        // a stall it was made longer for a moment before is that one's
        if( this.reserve >= CHUNKS.reserveMost || this.reserve > 0 && now - this.reserveAt < CHUNKS.reserveAgainMs ) return;
        // the last step back was one too many
        if( this.easedAt !== null && now - this.easedAt < this.reserveEase ) this.reserveEase = Math.min( CHUNKS.reserveEaseMostMs, this.reserveEase * 2 );
        this.easedAt = null;
        this.reserveBefore = this.reserve;
        this.keepsReserve( Math.min( CHUNKS.reserveMost, this.reserve + CHUNKS.reserveStep ) );
        this.reserveAt = now;
        this.log( 'chunks: ' + this.reserve.toFixed( 1 ) + ' s more behind live, its connection falters' );
    }

    // The stall now was none a longer buffer helps: as near to live as before it.
    private keepsNone(){
        if( this.keptStall ) this.keepsReserve( Math.min( this.reserve, this.reserveBefore ) );
        this.keptStall = false;
    }

    // ... and its pictures nearly out while speech plays, which goes a little slower for it, with no stall. A step back
    // once it held.
    private eases( now : number, ahead : Map<string, number> ){
        if( this.speech() && now - this.reserveAt >= CHUNKS.reserveAgainMs && this.clock.phase === 'playing' && ! this.hidden() ){
            for( const [ sid, left ] of ahead ){
                const track = this.trackOf( sid );
                if( track?.kind !== 'video' || left >= CHUNKS.reserveLow || ! track.comes || ! this.carries( track, now ) ) continue;
                this.longer( now );
                return;
            }
        }
        if( this.reserve === 0 || now - Math.max( this.reserveAt, this.lastStallAt ) < this.reserveEase ) return;
        this.keepsReserve( Math.max( 0, this.reserve - CHUNKS.reserveStep ) );
        this.reserveAt = this.easedAt = now;
        this.log( 'chunks: ' + this.reserve.toFixed( 1 ) + ' s more behind live, its connection holding' );
    }

    // Whether its connection carries a picture at its size, by the steadier measure (abr.ts, keeps).
    private carries( track : ChunkTrack, now : number ) : boolean {
        return track.target >= 0 && track.measured !== null && track.measured >= track.needs( track.target, now ) * ABR.keeps;
    }

    // A larger size its connection may carry, its own parts too small to say (abr.ts, wants): measured, and gone to at a
    // look after, by what it came at (tried).
    private tryLarger( track : ChunkTrack, size : number, takes : number | null | undefined, now : number ){
        const last = this.tried.get( track.track );
        if( last && ( last.under || now - last.at < last.wait ) ) return;
        const v = track.variants[ size ];
        if( track.sent( size ) !== size ) return;
        this.tried.set( track.track, { rate: null, at: now, wait: last?.wait ?? CHUNKS.triesAgainMs, under: true } );
        void track.tries( size ).then( ( rate ) => {
            if( this.stopped ) return;
            const carries = carriesUp( v, takes, rate );
            const wait = carries ? CHUNKS.triesAgainMs : last ? Math.min( CHUNKS.triesMostMs, last.wait * 2 ) : CHUNKS.triesAgainMs;
            this.tried.set( track.track, { rate, at: Date.now(), wait, under: false } );
            this.log( 'chunks: ' + track.track + ' ' + v.height + 'p measured at ' + ( rate === null ? 'nothing' : Math.round( rate / 1000 ) + ' kbit/s' ) + ( carries ? '' : ', not yet' ) );
            if( carries ) this.soon();
        } );
    }

    // While playing, interrupt a slow segment only if it will run out and a sound can lead. Once the picture has
    // run out, its sender may have stopped that size altogether. Do not wait for another part to measure its speed
    // or reach a segment boundary. A picture that leads (including while autoplay blocks sound) stays in the clock
    // so the smaller size can resume at the same point.
    private switchesNow( track : ChunkTrack, empty : boolean, ahead : number, rate : number | null, now : number ) : boolean {
        if( ! empty ){
            if( rate === null || rate <= 0 || ! track.variants[ track.size ] ) return false;
            if( track.bitsLeft( now ) <= ahead * rate ) return false;
        }
        const sound = leaderOf( this.views( false ) )?.kind === 'audio';
        if( ! sound && ! empty ) return false;
        if( ! track.switchNow() ) return false;
        const el = track.element;
        if( empty && el && ! this.switchedInPlace.has( el ) ){
            // Safari can fail to decode the replacement at the exact end of the previous buffer. Park the
            // decoder just inside the last frame. Resume where the picture stopped if no sound leads,
            // otherwise the picture will seek to the sound when it joins again.
            const at = el.currentTime;
            if( ! sound ) this.switchedInPlace.set( el, at );
            const range = rangeAt( track.ranges(), at );
            if( range ) el.currentTime = Math.max( range[0], at - 0.002 );
        }
        if( ! sound ) return true;
        // A camera still playing can change size without a pause. When the line carries
        // the smaller size, cover its next part plus the low water mark. Waiting for a full
        // startup buffer can let the old picture run out while the new one is ready.
        const running = ! empty && this.clock.phase === 'playing' && el && ! el.paused && ! this.joining.has( track.sid )
            && ! isScreen( track.source ) && rate !== null && rate >= track.needs( track.size, now );
        this.joining.set( track.sid, running ? Math.min( CLOCK.startAhead, ABR.switchPartS + CLOCK.lowWater ) : CLOCK.startAhead );
        this.joinSince.set( track.sid, now );
        this.joinFrom.set( track.sid, this.joinFrom.get( track.sid ) ?? now );
        return true;
    }

    // A connection too slow for a picture: with others on stage, the pictures but the first person's go, that one
    // loading its smallest size from the next segment; too slow for that one too, the sound alone, its picture
    // measured again later (probe). Straight to the sound alone where every picture's parts together came slower than
    // the first one's smallest size needs alone (`rates` those since a stall began, else each one's last few): at
    // 120 kbit/s with a guest on stage, the step between cost a stall more (2026-12-11, the lab). A picture not measured
    // yet counts as the mean of those that are, as they share one connection about alike: counted as fitting, a guest's
    // share alone known sent the viewer to the host's picture alone first, and the sound held 6.9 s (2026-12-11). In a
    // stall that goes on (`rates` given), the others count only what came since it began, never their parts from before
    // the connection narrowed: the host's 2 Mbit/s of before did the same.
    private tooSlowFor( now : number, rates? : Map<string, number> ){
        const pictures = [ ...this.tracks.values() ].filter( ( t ) => t.kind === 'video' );
        const lead = this.lead !== null ? this.tracks.get( this.lead ) : undefined;
        const since = rates ? Math.max( this.lastStallAt, this.picturesSince ) : this.picturesSince;
        const known : number[] = [];
        for( const t of pictures ){
            const rate = rates?.get( t.sid )
                ?? ( rates ? t.rateSince( since, 3 ) ?? t.flowRate( since, now )
                    : this.picturesSince > 0 ? t.rateSince( this.picturesSince, 3 ) : t.recent );
            if( rate !== null ) known.push( rate );
        }
        const carried = known.length === 0 ? null : known.reduce( ( sum, rate ) => sum + rate, 0 ) * pictures.length / known.length;
        const leadFits = ! lead || lead.variants.length === 0 || carried === null || carried >= lead.variants[ lead.variants.length - 1 ].bandwidth;
        this.picturesSince = now;
        if( this.leadOnly === null && pictures.length > 1 && lead && leadFits ){
            this.leadOnly = now;
            if( lead.variants.length > 0 ) lead.setSize( lead.variants.length - 1 );
            this.abr.set( lead.track, { ...newAbr(), downAt: now } );
            this.log( 'chunks: too slow for every picture, ' + lead.track + ' alone' );
            this.readIndex();
            return;
        }
        this.leadOnly = null;
        this.tooSlowUntil = now + CHUNKS.tooSlowRetryMs;
        this.backSince = null;
        this.probeAt = now + CHUNKS.probeFirstMs;
        this.probeFails = 0;
        this.log( 'chunks: too slow for a picture, sound alone' );
        this.readIndex();
    }

    // The picture a probe gave back stalled on trial (CHUNKS.returnHoldMs): the sound alone again, its next probe as
    // late as after one that said not enough, 15, 30 and then 60 s, so a link that only measures fast costs a stall a
    // minute at most, as the blind retry of before did.
    private returnFailed( now : number ){
        const held = this.returnedAt === null ? 0 : now - this.returnedAt;
        this.returnedAt = null;
        this.leadOnly = null;
        this.picturesSince = now;
        this.tooSlowUntil = now + CHUNKS.tooSlowRetryMs;
        this.backSince = null;
        this.probeFails++;
        this.probeAt = now + Math.min( CHUNKS.probeMaxMs, CHUNKS.probeEveryMs * 2 ** ( this.probeFails - 1 ) );
        this.log( 'chunks: the picture did not hold, a stall ' + ( held / 1000 ).toFixed( 1 ) + ' s after it came back, sound alone' );
        this.readIndex();
    }

    // With the first person's picture alone: every picture again once its parts come at upMargin times what the
    // smallest sizes of all the cameras on stage need (the steadier measure, the stream a while without a stall), or
    // after CHUNKS.leadOnlyRetryMs whatever they said.
    private leadOnlyEnds( now : number ){
        if( this.leadOnly === null || this.lead === null ) return;
        const lead = this.tracks.get( this.lead );
        const need = this.everyPictureNeeds();
        // its parts since it was alone, not those it had while others shared the connection
        const measured = lead?.rateSince( this.picturesSince ) ?? null;
        const fast = measured !== null && need > 0 && measured >= need
            && now - this.lastStallAt >= ABR.upAfterMs && now - this.leadOnly >= ABR.holdMs;
        if( ! fast && now - this.leadOnly < CHUNKS.leadOnlyRetryMs ) return;
        this.leadOnly = null;
        this.picturesSince = now;
        this.log( 'chunks: every picture again' + ( fast ? ', ' + Math.round( measured! / 1000 ) + ' kbit/s' : '' ) );
        this.readIndex();
    }

    // What the smallest sizes of every picture on stage need together, at ABR.upMargin: a connection under it keeps
    // the first one alone. One not loaded yet counts as the first one's.
    private everyPictureNeeds() : number {
        const lead = this.lead !== null ? this.smallestRates.get( this.lead ) ?? 0 : 0;
        return this.pictures.reduce( ( sum, id ) => sum + ( this.smallestRates.get( id ) ?? lead ), 0 ) * ABR.upMargin;
    }

    // A stall that goes on, each CHUNKS.stallCheckMs: a picture whose parts came since it began slower than its size
    // needs goes down now, to a size they carry or to none, as at a stall's start (sizes). A stall that never ends gives
    // no next stall to go by: at 120 kbit/s with two people on stage, a viewer sat 20 s at 180p and then left the chunks
    // (2026-12-11). Only parts measured during it count, so a stall of a connection that is gone (offline) is no reason.
    // A part still coming counts as it comes (track.ts, flowRate): with two people on stage at 170 kbit/s a part took
    // 2.5 s to come whole, and the look that found none waited another stallCheckMs, the sound held 5.3 s (2026-12-11).
    // So a look that finds nothing to go by looks again at the next tick.
    private stallGoesOn( now : number ) : boolean {
        // One that left every size as it was goes by what comes now: its parts since it began were held up in it, and are
        // slow by that whatever its connection carries again.
        if( now - this.lastStallAt < ( this.keptStall ? CHUNKS.keptCheckMs : CHUNKS.stallCheckMs ) ) return false;
        if( ! this.keptStall && now - this.stallCheckedAt < CHUNKS.stallCheckMs ) return false;
        // ... nor what a picture had while others shared the connection with it
        const since = Math.max( this.lastStallAt, this.picturesSince );
        const rates = new Map<string, number>();
        for( const track of this.tracks.values() ){
            if( track.kind !== 'video' || track.variants.length === 0 || track.target < 0 || this.hiddenSize.has( track.sid ) ) continue;
            const rate = this.keptStall ? track.freshRate( now ) : track.rateSince( since ) ?? track.flowRate( since, now );
            if( rate === null || rate >= track.needs( track.target, now ) ) continue;
            // ... then down to what the slowest measure of it carries: what comes now may be a burst. Gone to 688 lines by one,
            // on a line of 2 Mbit/s, a shared screen stood for 22 s (2026-12-24)
            rates.set( track.sid, this.keptStall ? Math.min( rate, track.rateSince( since ) ?? rate, track.flowRate( since, now ) ?? rate ) : rate );
        }
        if( rates.size === 0 ) return false;
        this.stallCheckedAt = now;
        // too slow for it, not faltering: no longer buffer helps that
        this.keepsNone();
        this.log( 'chunks: still stalled, ' + [ ...rates ].map( ( [ sid, rate ] ) => sid + ' at ' + Math.round( rate / 1000 ) + ' kbit/s' ).join( ', ' ) );
        this.sizes( new Set( rates.keys() ), now, rates );
        return true;
    }

    // Pictures that waited CHUNKS.joinWaitMs to join where the stream plays, at `plays`: each whose loads are behind that
    // loads again from where it will play (one with nothing loaded yet is still on its way there). Each whose parts
    // came at its size's rate with ABR.upMargin to spare started too far back, not on a connection too slow for it,
    // and waits again at its size, once a join (lateOnce). Every other counts as a picture that ran out (sizes), by
    // its parts' rate since it began to wait. Each waits again from now.
    private joinsLate( late : Set<string>, now : number, plays : number ){
        const rates = new Map<string, number>();
        const ranOut = new Set<string>();
        for( const track of this.tracks.values() ){
            if( ! late.has( track.sid ) ) continue;
            const at = plays - this.lagOf( track.source );
            const since = this.joinSince.get( track.sid ) ?? now;
            this.joinSince.set( track.sid, now );
            const rate = track.rateSince( since ) ?? track.flowRate( since, now );
            // what came of it again as it was loaded again says nothing of a connection, where its sender sends none
            const none = this.sendsNone( track, now );
            const ranges = track.ranges();
            const loaded = ranges.length > 0 ? ranges[ ranges.length - 1 ][1] : null;
            const size = track.size >= 0 ? track.variants[ track.size ] : undefined;
            const carried = ! none && rate !== null && size !== undefined && rate >= track.needs( track.size, now ) * ABR.upMargin && ! this.lateOnce.has( track.sid );
            if( rate !== null && ! carried && ! none ) rates.set( track.sid, rate );
            this.log( 'chunks: ' + track.track + ' not joined in ' + ( ( now - since ) / 1000 ).toFixed( 1 ) + ' s, '
                + ( loaded === null ? 'nothing loaded' : ( at - loaded ).toFixed( 2 ) + ' s short of where it plays' )
                + ( rate !== null ? ', ' + Math.round( rate / 1000 ) + ' kbit/s' : '' )
                + ( none ? ', its sender sends none' : '' )
                + ( carried ? ', enough for ' + size!.height + 'p: loaded again from where it will play' : '' ) );
            // nothing of a shared screen measured says its sharer's browser sent nothing to measure, not a connection
            // too slow for it: a size down, or the sound alone, would bring none of it sooner. Nor of any its sender sends
            // none of
            if( carried ) this.lateOnce.add( track.sid );
            else if( ! none && ( track.source !== 'screen' || rate !== null ) ) ranOut.add( track.sid );
            if( loaded !== null && loaded < at && ! this.suspended.has( track.sid ) ) track.restart();
        }
        this.sizes( ranOut, now, rates.size > 0 ? rates : undefined );
    }

    // In the sound alone: whether the connection now carries the first person's picture at its smallest size, from
    // one part of it cut already, fetched and measured as a picture's parts are (track.ts, sample): its picture comes
    // back when that part came at ABR.upMargin times the size's rate. A part, not a segment: on a connection that
    // still cannot carry it, the sound shares it for a moment only.
    private async probe(){
        if( this.probing || this.lead === null ) return;
        this.probing = true;
        this.probeAt = null;
        const camera = this.lead;
        let rate : number | null = null;
        let need = 0;
        try {
            const text = async ( path : string ) => new TextDecoder().decode( ( await this.probeGet( path ) ).data ?? undefined );
            const sizes = parseMaster( await text( camera + '/master.m3u8' ) );
            const smallest = sizes[ sizes.length - 1 ];
            if( smallest ){
                need = smallest.bandwidth * ABR.upMargin;
                this.smallestRates.set( camera, smallest.bandwidth );
                const dir = camera + '/' + smallest.uri.slice( 0, smallest.uri.lastIndexOf( '/' ) + 1 );
                // of a shared screen: no key frame asked for this (track.ts, keyed)
                const mark = this.leadIsScreen ? '?key=0' : '';
                const playlist = parseMedia( await text( dir + 'index.m3u8' + mark ) );
                // the part on a key frame of the newest segment cut whole that has one, its first as a rule: the largest
                // part there is. Every second segment of a shared screen has none, and its parts as it stands still are
                // of a few bytes, which measure nothing.
                const newest = [ ...playlist.segments ].reverse().filter( ( s ) => ! s.gap && s.parts.length > 0 );
                const keyed = newest.filter( ( s ) => keyPart( s ) >= 0 );
                const segment = keyed.find( ( s ) => s.done ) ?? keyed[0] ?? newest[0];
                const part = segment?.parts[ Math.max( 0, keyPart( segment ) ) ];
                // none of a shared screen's as its viewers need none: a segment whole, whose bytes measure as well
                const whole = this.leadIsScreen && keyed.length === 0 ? newest.find( ( s ) => s.done ) : undefined;
                if( part ){
                    const { bytes, bodyMs, slow } = await this.probeGet( dir + ( whole ? 's' + whole.msn + '.m4s' : part.uri ) + mark, need );
                    if( bytes >= 4000 || slow ) rate = bytes * 8 * 1000 / Math.max( 1, bodyMs );
                    // a screen so plain that even its key frame measures nothing: any connection that plays the sound
                    // carries it now, so it is tried, on trial as any
                    else if( this.leadIsScreen ) rate = need;
                }
            }
        } catch ( e ) {
            // nothing measured: asked again later
        } finally {
            this.probing = false;
        }
        if( this.stopped || this.failure || this.tooSlowUntil === null ) return;
        const kbps = rate === null ? null : Math.round( rate / 1000 );
        if( rate !== null && need > 0 && rate >= need ){
            this.tooSlowUntil = null;
            // on trial: its tries counted on until it held (sizes)
            this.returnedAt = Date.now();
            this.picturesSince = Date.now();
            this.backSince = Date.now();
            // with others on stage, the first person's alone until the connection shows it carries them all
            if( this.pictures.length > 1 && rate < this.everyPictureNeeds() ) this.leadOnly = Date.now();
            this.log( 'chunks: the picture tried again, its smallest size came at ' + kbps + ' kbit/s'
                + ( this.leadOnly !== null ? ', ' + camera + ' alone' : '' ) );
            this.readIndex();
            return;
        }
        this.probeFails++;
        this.probeAt = Date.now() + Math.min( CHUNKS.probeMaxMs, CHUNKS.probeEveryMs * 2 ** ( this.probeFails - 1 ) );
        this.log( 'chunks: the picture not yet, ' + ( kbps === null ? 'nothing measured' : 'its smallest size came at ' + kbps + ' kbit/s, ' + Math.round( need / 1000 ) + ' needed' ) );
    }

    // A probe's request under the stream's base, its body, and how long that took after its head: a 401 or 403 renews
    // the link once and asks again; given up after CHUNKS.probeTimeoutMs, the body's time included. A part measured
    // against `need` (bits a second) is read as it comes and let go (`slow`) once it has come slower than that for
    // CHUNKS.probeGiveUpMs: at 120 kbit/s a whole part took the connection from the sound for seconds, and the sound
    // ran out after each probe (2026-12-11, the lab). Its bytes are then counted, not kept (`data` null).
    private async probeGet( path : string, need = 0 ) : Promise<{ data : ArrayBuffer | null, bytes : number, bodyMs : number, slow : boolean }> {
        const abort = new AbortController();
        const timer = setTimeout( () => abort.abort(), CHUNKS.probeTimeoutMs );
        let watch : ReturnType<typeof setInterval> | null = null;
        try {
            const ask = () => fetch( this.base + path, { cache: 'no-store', signal: abort.signal } );
            let res = await ask();
            if( ( res.status === 401 || res.status === 403 ) && await this.renewRefused( res.status ) ) res = await ask();
            if( ! res.ok ) throw new Error( path + ': ' + res.status );
            const head = performance.now();
            const body = res.body as ReadableStream<Uint8Array> | null;
            if( need <= 0 || ! body || typeof body.getReader !== 'function' ){
                const data = await res.arrayBuffer();
                return { data, bytes: data.byteLength, bodyMs: performance.now() - head, slow: false };
            }
            const reader = body.getReader();
            let bytes = 0, slow = false;
            watch = setInterval( () => {
                const ms = performance.now() - head;
                if( ms >= CHUNKS.probeGiveUpMs && bytes * 8 * 1000 / ms < need ){
                    slow = true;
                    abort.abort();
                }
            }, 100 );
            try {
                for( ;; ){
                    const { done, value } = await reader.read();
                    if( done ) break;
                    bytes += value.byteLength;
                }
            } catch ( e ) {
                if( ! slow ) throw e;
            }
            return { data: null, bytes, bodyMs: performance.now() - head, slow };
        } finally {
            clearTimeout( timer );
            if( watch !== null ) clearInterval( watch );
        }
    }

    // ----- the clock

    // Where the stream plays, for a track loading again: null while it starts, and where it plays further behind live
    // than the nodes keep, which no node has any more (a track there would load from the oldest it has, a minute back).
    // `ahead`, s: a picture's time to load (TrackHost.playhead), where the sound will play once that picture has the
    // clock's startAhead there to join with. Only where a sound leads: a picture that leads would leave its clock a hole
    // to jump.
    private playhead( ahead = 0 ) : number | null {
        if( this.clock.phase === 'starting' ) return null;
        const lead = leaderOf( this.views( false ) );
        if( ! lead || ( this.edge !== null && this.edge - lead.currentTime > CLOCK.maxBehind ) ) return null;
        return lead.currentTime + ( ahead > 0 && lead.kind === 'audio' ? ahead + CLOCK.startAhead : 0 );
    }

    // A newest point cut that a track saw now.
    private sawEdge( t : number, now = Date.now() ){
        const ahead = t - now / 1000;
        const seen = this.edgeSeen;
        while( seen.length > 0 && now - seen[0].at > CHUNKS.edgeWindowMs ) seen.shift();
        while( seen.length > 0 && seen[ seen.length - 1 ].ahead <= ahead ) seen.pop();
        seen.push( { at: now, ahead } );
    }

    // The newest point cut now, as best it can be told, for how far behind live it plays: the best seen within
    // CHUNKS.edgeWindowMs moved on by the time since, as the stream's timeline moves with the clock. What a part or a
    // playlist shows is already a round trip old, and a slow link's are older by a varying part of a segment, so the
    // newest seen fell back between answers and jumped at each: at Slow 4G the behind it gave went between 1.7 and 3.4 s
    // within a second, where it played a steady 4.1 s behind the host, and the player's Back to live came and went
    // every few seconds by its line at 4 s (2026-12-12, the lab). What was seen never runs ahead of the stream, so this
    // never does either; at most CHUNKS.edgeAheadMost past the newest seen, for a stream nothing is cut of any more.
    // The clock goes by what was seen (this.edge), as what it plays must have come.
    private liveEdge( now = Date.now() ) : number | null {
        if( this.edge === null ) return null;
        const seen = this.edgeSeen;
        while( seen.length > 0 && now - seen[0].at > CHUNKS.edgeWindowMs ) seen.shift();
        if( seen.length === 0 ) return this.edge;
        return Math.max( this.edge, Math.min( this.edge + CHUNKS.edgeAheadMost, seen[0].ahead + now / 1000 ) );
    }

    // How far behind live the element that leads plays, s, or null before it plays.
    private behindOf( lead : ElementView | null ) : number | null {
        const edge = this.liveEdge();
        return lead && edge !== null && this.clock.phase !== 'starting' ? Math.max( 0, edge - lead.currentTime ) : null;
    }

    private soon(){
        if( this.ticking ) return;
        this.ticking = true;
        queueMicrotask( () => {
            this.ticking = false;
            this.tick();
        } );
    }

    private hidden() : boolean {
        return typeof document !== 'undefined' && document.visibilityState === 'hidden';
    }

    private onVisibility = () => {
        this.hiddenAt = this.hidden() ? this.hiddenAt ?? Date.now() : null;
        if( ! this.hidden() ){
            const together = this.interrupted && this.clock.phase === 'starting';
            this.interrupted = false;
            for( const track of this.tracks.values() ) this.backInSight( track, together );
            // nothing played while it was hidden: a start afresh, which waits a moment for what loads from the newest
            if( this.clock.phase === 'starting' ){
                this.clock = { ...this.clock, startingSince: null, startingUntil: null, startingGrewAt: null, held: 0 };
            }
        }
        this.tick();
    };

    // Each picture of a hidden page (`hiddenSize`), at each tick while hidden: while a sound plays its own size for
    // CHUNKS.hiddenKeepsMs, then its smallest, else nothing. One in picture-in-picture is in sight.
    private hiddenPictures(){
        this.hiddenAt ??= Date.now();
        const small = Date.now() - this.hiddenAt >= CHUNKS.hiddenKeepsMs;
        const sounds = this.clock.phase === 'starting' ? [] : this.views( false ).filter( ( v ) => v.kind === 'audio' );
        if( this.interrupted && sounds.some( ( v ) => ! v.paused ) ) this.interrupted = false;
        // A pause for buffering is ours to resume. A playing stream with every sound paused by the
        // browser gives up the sound until it is back in sight or the listener starts it again.
        if( this.clock.phase === 'playing' && sounds.length && sounds.every( ( v ) => v.paused )
            && sounds.some( ( v ) => {
                const el = this.trackOf( v.id )?.element;
                return el && ! el.muted && el.readyState >= 2;
            } ) ){
            this.interrupted = true;
            this.log( 'chunks: sound interrupted out of sight' );
        }
        const sound = sounds.length > 0 && ! this.interrupted;
        for( const track of this.tracks.values() ){
            if( track.kind !== 'video' || track.variants.length === 0 ) continue;
            if( document.pictureInPictureElement === track.element ){
                this.backInSight( track );
                continue;
            }
            if( ! this.hiddenSize.has( track.sid ) ) this.hiddenSize.set( track.sid, track.target );
            if( sound ){
                if( small ) track.setSize( track.variants.length - 1, Infinity );
                if( this.suspended.delete( track.sid ) ) track.restart();
            } else if( ! this.suspended.has( track.sid ) ){
                if( this.interrupted && track.element && ! track.element.paused ) track.element.pause();
                track.suspend();
                this.suspended.add( track.sid );
            }
        }
    }

    // A picture of a hidden page in sight again: its size from before, joining where the stream plays, loading again
    // from there if it loaded nothing.
    private backInSight( track : ChunkTrack, together = false ){
        const size = this.hiddenSize.get( track.sid );
        if( size === undefined ) return;
        this.hiddenSize.delete( track.sid );
        // someone may have come on stage meanwhile
        this.share();
        if( size >= 0 ) track.setSize( Math.max( size, this.shareOf( track ) ) );
        // What held it at a smaller size was before it was hidden, some minutes ago as a rule: its parts say again what
        // its connection carries. Held on, a viewer who came back to the page looked at 802 lines of a trading page for
        // up to four minutes, on a connection that carried 1426 (2026-12-23).
        const abr = this.abr.get( track.track );
        if( abr ) this.abr.set( track.track, { ...abr, downAt: 0, hold: ABR.holdMs, upTried: null } );
        // With the sound interrupted, both clocks start again. Starting the sound alone
        // let an old frame play while its segment was replaced, then freeze for up to 1.7 s.
        if( together && this.suspended.delete( track.sid ) ){
            this.joining.delete( track.sid );
            track.reload();
            return;
        }
        this.joining.set( track.sid, CLOCK.startAhead );
        this.joinSince.set( track.sid, Date.now() );
        this.joinFrom.set( track.sid, this.joinFrom.get( track.sid ) ?? Date.now() );
        if( this.suspended.delete( track.sid ) ) track.restart();
    }

    // The elements the clock keeps: attached, not a picture of a hidden page (unless in picture-in-picture), not a
    // sound refused until a click, and not one still joining. Each on the clock's time, where a shared screen's and its
    // sound's is screenLag past their own.
    private views( withJoining : boolean ) : ElementView[] {
        const out : ElementView[] = [];
        let moving : Array<[ ElementView, HTMLMediaElement ]> | undefined;
        for( const track of this.tracks.values() ){
            const el = track.element;
            if( ! el ) continue;
            if( track.kind === 'video' && this.hidden() && document.pictureInPictureElement !== el ) continue;
            if( this.interrupted && track.kind === 'audio' && el.paused ) continue;
            if( this.refused.has( track.sid ) ) continue;
            if( ! withJoining && this.joining.has( track.sid ) ) continue;
            const lag = this.lagOf( track.source );
            const currentTime = ( this.switchedInPlace.get( el ) ?? el.currentTime ) + lag;
            const ranges = lag === 0 ? track.ranges() : track.ranges().map( ( [ a, b ] ) => [ a + lag, b + lag ] as [ number, number ] );
            const view : ElementView = { id: track.sid, kind: track.kind, currentTime, paused: el.paused, ranges, rate: el.playbackRate, seekingMs: this.seekingFor( track ) };
            if( track.kind === 'audio' ){
                const sent = this.unlocking.get( el );
                const still = this.stands( el, aheadOf( view ) );
                if( still || sent !== undefined ) view.stands = true;
                if( sent !== undefined && ! withJoining && ! still && ! el.paused && ! el.seeking && el.currentTime > sent + 0.02 ){
                    ( moving ??= [] ).push( [ view, el ] );
                }
            }
            if( track.kind === 'video' && isScreen( track.source ) ){
                view.farKeys = true;
                const key = track.nextKey( currentTime - lag );
                if( key !== undefined ) view.nextKey = key === null ? null : key + lag;
            }
            out.push( view );
        }
        // a microphone leads before a screen's sound (leaderOf: the first sound), which ends with the sharing
        const last = ( v : ElementView ) => this.sourceOf( v.id ) === 'screen_audio' ? 1 : 0;
        out.sort( ( a, b ) => last( a ) - last( b ) );
        if( moving ){
            // A sound that started late follows the same clock as any other second sound until it catches up.
            const lead = leaderOf( out );
            for( const [ view, el ] of moving ){
                if( ! lead || Math.abs( view.currentTime - lead.currentTime ) > CLOCK.audioJump ) continue;
                this.unlocking.delete( el );
                delete view.stands;
            }
        }
        return out;
    }

    // Whether a sound has stood for CLOCK.standMs though told to play, with enough loaded where it is. Where it was sent
    // meanwhile is no step of its own. Looked at each tick: a page held back for longer says nothing of it.
    private stands( el : HTMLMediaElement, ahead : number ) : boolean {
        const now = Date.now();
        const was = this.stood.get( el );
        const sent = this.seeks.get( el )?.to;
        const moved = ! was || ( Math.abs( el.currentTime - was.time ) > 0.02 && ( sent === undefined || Math.abs( el.currentTime - sent ) > 0.02 ) );
        if( moved || el.paused || this.clock.phase !== 'playing' || ahead < CLOCK.resume || now - was.seen > 1000 ){
            this.stood.set( el, { time: el.currentTime, since: now, seen: now } );
            return false;
        }
        // from where it last moved: looked at again within 20 ms, as each piece of a segment comes, it hardly moves a look
        this.stood.set( el, { time: was.time, since: was.since, seen: now } );
        return now - was.since >= CLOCK.standMs;
    }

    // For how long a picture has been on its way to where it was sent, ms, or undefined where it is there: going on from
    // it. Its seek over, Chrome has it stand there until it decoded enough more, half a second of a 1080p screen: taken for
    // one that fell behind, it was sent on and began again, again and again (clock.ts, videoWait).
    private seekingFor( track : ChunkTrack ) : number | undefined {
        const el = track.element;
        if( ! el || track.kind !== 'video' ) return undefined;
        const was = this.seeks.get( el );
        const standing = was !== undefined && was.since !== null && was.to !== undefined && ! el.paused && Math.abs( el.currentTime - was.to ) <= 0.05;
        if( ! el.seeking && ! standing ){
            if( was ) was.since = null;
            return undefined;
        }
        const now = Date.now();
        const since = was?.since ?? now;
        this.seeks.set( el, { since, seen: now, to: was?.to } );
        return now - since;
    }

    private sourceOf( sid : string ) : ChunkSource | undefined {
        for( const t of this.tracks.values() ) if( t.sid === sid ) return t.source;
        return undefined;
    }

    // The shared screens, and their sound, that the clock goes on without now. A screen's frames come only as its
    // sharer's browser sends them, its key frames 4 s apart, and what its people say goes on meanwhile: where a sound
    // plays, one with nothing left is out of the clock until it has enough where the sound plays (`joining`), where a
    // camera that ran out stops everything until it has. While it buffers, one that alone would hold it. As it starts,
    // one with nothing yet, or far behind where the rest can start, after CHUNKS.screenStartMs: `elements` until then
    // has it with nothing loaded, as which the clock waits for it.
    // A camera goes out the same way where it is not the connection that has none of it (unsent), as it starts too.
    private screensOut( elements : ElementView[], now : number, actions : ClockAction[] ) : { elements : ElementView[], out : ElementView[] } {
        const later = this.clock.phase === 'starting' ? this.startsLater( elements, now, actions ) : null;
        if( later ) return later;
        const ofScreen = ( e : ElementView ) => isScreen( this.sourceOf( e.id ) );
        const all = { elements, out: [] as ElementView[] };
        // An alternative size on the way is neither a reason to leave a camera
        // behind nor a reason to start its grace period over again.
        if( this.clock.phase === 'starting' && elements.some( e => this.trackOf( e.id )?.waitingForSize ) ) return all;
        const held = this.screenHeldSince;
        this.screenHeldSince = null;
        if( this.clock.phase === 'starting' ){
            const camera = ( e : ElementView ) => {
                const track = e.kind === 'video' && e.ranges.length > 0 ? this.trackOf( e.id ) : undefined;
                return !! track && this.sendsNone( track, now );
            };
            // An encoder can advertise a track before sending any samples. Give it the same
            // grace period. A slow response or a part already on the way still waits.
            const late = new Set( elements.filter( ( e ) => ! e.ranges.length && this.trackOf( e.id )?.partsMissing ) );
            let rest = elements.filter( ( e ) => ! late.has( e ) );
            const screens = rest.filter( ( e ) => ofScreen( e ) || camera( e ) );
            if( late.size === 0 && screens.length === 0 ) return all;
            const delay = this.startBehind();
            let at = startPoint( rest, this.edge, delay );
            // A missing microphone alone should never take a ready screen out of the start.
            if( screens.length ){
                const others = rest.filter( ( e ) => ! screens.includes( e ) );
                const alone = others.some( ( e ) => e.kind === 'audio' ) ? startPoint( others, this.edge, delay ) : null;
                if( alone !== null && ( at === null || alone - at > CLOCK.startLate ) ){
                    for( const e of screens ) late.add( e );
                    rest = others;
                    at = alone;
                }
            }
            if( late.size === 0 || ( rest.length && at === null ) ) return all;
            this.screenHeldSince = held ?? now;
            const microphoneOnly = this.edge === null && ! rest.length && elements.every( e => e.kind === 'audio' );
            const wait = microphoneOnly ? CHUNKS.microphoneStartMs : CHUNKS.screenStartMs;
            if( now - this.screenHeldSince >= wait ) return { elements: rest, out: [ ...late ] };
            return { elements: elements.map( ( e ) => late.has( e ) ? { ...e, ranges: [] } : e ), out: [] };
        }
        const lead = leaderOf( elements );
        if( ! lead ) return all;
        const need = this.clock.phase === 'playing' ? CLOCK.lowWater : CLOCK.resume;
        const at = lead.currentTime;
        const starved = elements.filter( ( e ) => aheadOf( e, at ) < need );
        const beside = lead.kind === 'audio' && ! starved.includes( lead );
        const unsent = this.unsent( elements, starved, at, now );
        // One its connection holds up, and carries otherwise, beside a sound that cannot be played slower: everything waits
        // once, for a longer buffer. Going on without it, the picture stood again at the next one. And in such a stall, whatever
        // the sound, they go on together.
        const waits = ( e : ElementView ) => {
            const track = this.trackOf( e.id );
            if( this.clock.phase === 'buffering' ) return this.keptStall;
            return track?.kind === 'video' && ! this.speech() && now - ( this.inSince.get( e.id ) ?? 0 ) >= CHUNKS.waitsAfterMs && track.comes && this.reserve < CHUNKS.reserveMost && this.carries( track, now );
        };
        const out = starved.filter( ( e ) => beside && ofScreen( e ) && ! waits( e ) || unsent.includes( e ) );
        return { elements: elements.filter( ( e ) => ! out.includes( e ) ), out };
    }

    // As the stream starts, pictures whose first frame is nearer live than it is to play. A shared screen's node asks its
    // sharer for a key frame only for a player that needs one (track.ts, keyQuery), and the picture of a viewer who comes
    // with none lately begins on that one, the newest there is: started there, 0.8 s behind live, everything stood at the
    // first late moment, 1.3 and 1.7 s, and played further behind from then on.
    // Its first frame stands instead: the sound starts as far behind as it
    // is to, and the picture goes on from that frame as the sound comes to it. With no sound that far back everything
    // waits, for as long as that takes. Not as far as a longer delay asks (chosenBehind): a picture stood for all of it,
    // and the first to watch a stream that has only begun waited it out, up to half a minute. Null where none is.
    private startsLater( elements : ElementView[], now : number, actions : ClockAction[] ) : { elements : ElementView[], out : ElementView[] } | null {
        const begins = ( e : ElementView ) => e.ranges[ e.ranges.length - 1 ]![0];
        const delay = this.startBehind( true );
        const want = this.edge === null ? null : this.edge - delay;
        const later = want === null ? [] : elements.filter( ( e ) => e.kind === 'video' && e.ranges.length > 0 && begins( e ) - want > CLOCK.startLate );
        for( const id of this.firstFrames.keys() ) if( ! later.some( ( e ) => e.id === id ) ) this.firstFrames.delete( id );
        if( later.length === 0 ){
            this.nearSince = null;
            return null;
        }
        for( const e of later ){
            const first = this.firstFrames.get( e.id );
            if( first?.sent && first.at === begins( e ) ) continue;
            this.firstFrames.set( e.id, { at: begins( e ), sent: true } );
            // a moment into it: sent to its very start, a browser that rounds that down stands before it with no frame
            actions.push( { type: 'seek', id: e.id, time: begins( e ) + CHUNKS.firstIn } );
        }
        const rest = elements.filter( ( e ) => ! later.includes( e ) );
        const at = rest.some( ( e ) => e.kind === 'audio' ) ? startPoint( rest, this.edge, delay ) : null;
        // A node that just began cutting can have a little more sound than picture, yet too little of either.
        // startPoint clamps to the first sound it has, which can be less than a second behind live.
        if( at !== null && want !== null && at - want <= CLOCK.startLate && Math.min( ...later.map( begins ) ) - at > CLOCK.startLate ){
            this.nearSince = null;
            return { elements: rest, out: later };
        }
        // never for longer than the stream takes to be that far on
        this.nearSince ??= now;
        return now - this.nearSince < ( delay + 1 ) * 1000 ? { elements: [], out: [] } : null;
    }

    // Of those with nothing where the stream plays, the ones it goes on without as no connection brings more of them:
    // one with a hole there, loaded on past it, and a picture its sender sends none of (sendsNone), or of which nothing
    // ever came for CHUNKS.unsentMs of a stall. Never by how fast its parts came: on a long round trip they come fast and
    // late, and the stream then has to wait for them and play further behind. Only beside a sound, or a
    // picture where none plays, that has plenty: cut off, everything runs out within a moment, and nothing is skipped.
    // Its sender's encoder hung (../hung-size.ts), a camera's size stopped for 2 and for 13 s, the rest loaded on, and the
    // stream stood for 20 s and was watched over WebRTC, in two viewings of three (an iPhone in the simulator,
    // 2026-12-20).
    private unsent( elements : ElementView[], starved : ElementView[], at : number, now : number ) : ElementView[] {
        if( starved.length === 0 ) return [];
        const sounds = elements.some( ( e ) => e.kind === 'audio' );
        if( ! elements.some( ( e ) => ( e.kind === 'audio' || ! sounds ) && aheadOf( e, at ) >= CLOCK.resume ) ) return [];
        return starved.filter( ( e ) => {
            const past = e.ranges.some( ( r ) => r[0] > at + aheadOf( e, at ) && r[1] - r[0] >= CLOCK.lowWater );
            if( past || e.kind !== 'video' ) return past;
            const track = this.trackOf( e.id );
            if( track && track.silent( now ) !== null ) return this.sendsNone( track, now );
            return this.clock.stalledAt !== null && now - this.clock.stalledAt >= CHUNKS.unsentMs;
        } );
    }

    // Whether a track's sender sends none of it: nothing new of it came, while another's goes on coming. A connection that
    // stood held them all up, and brings a sound's few bytes first, so its own are waited for from there on.
    private sendsNone( track : ChunkTrack, now : number ) : boolean {
        const come = [ ...this.tracks.values() ].filter( ( t ) => t !== track && t.silent( now ) === false );
        return come.length > 0 && track.silent( now, Math.min( ...come.map( ( t ) => t.backAt ) ) ) === true;
    }

    private trackOf( sid : string ) : ChunkTrack | undefined {
        return [ ...this.tracks.values() ].find( ( t ) => t.sid === sid );
    }

    // How far behind the stream's sound a track plays, s: a shared screen and its own sound alone.
    private lagOf( source : ChunkSource | undefined ) : number {
        return isScreen( source ) ? this.screenLag : 0;
    }

    // A shared screen ran out at `at`, beside a sound that leads, its connection fast enough for it: where it did so again
    // and again (CHUNKS.screenOutsMost) it goes on from there, its own sound stopping with it, so neither is skipped nor
    // comes twice.
    private screenRanOut( at : number, now : number ){
        this.screenOuts = [ ...this.screenOuts.filter( ( t ) => now - t < CHUNKS.screenOutsMs ), now ];
        if( this.screenOuts.length < CHUNKS.screenOutsMost || this.screenLag >= CHUNKS.screenLagMost ) return;
        this.screenStopped = at - this.screenLag;
        for( const t of this.tracks.values() ){
            if( t.source !== 'screen_audio' || ! t.element || this.refused.has( t.sid ) ) continue;
            t.element.pause();
            this.joining.set( t.sid, CLOCK.startAhead );
        }
    }

    // That screen goes on once it has enough from where it stopped, or once it is as far behind the sound as it may be:
    // there it plays from now on. Its own sound waits no longer than that, the picture joining it when it has enough, so
    // a shared tab's music is silent for CHUNKS.screenLagMost of a sharing at most, however long the picture is out. With
    // no picture of it left to wait for (the page hidden, the connection too slow for it), its sound goes on beside the
    // rest.
    private screenGoesOn( plays : number ){
        if( this.screenStopped === null ) return;
        const picture = this.views( true ).find( ( v ) => this.joining.has( v.id ) && this.sourceOf( v.id ) === 'screen' );
        if( picture ){
            const lag = Math.max( this.screenLag, Math.min( CHUNKS.screenLagMost, plays - this.screenStopped ) );
            if( lag < CHUNKS.screenLagMost && aheadOf( picture, plays - ( lag - this.screenLag ) ) < CLOCK.startAhead ) return;
            this.screenLag = lag;
            this.log( 'chunks: the shared screen ran out again, ' + lag.toFixed( 1 ) + ' s behind the sound from now on' );
        }
        this.screenStopped = null;
    }

    // Whether a picture's newest parts came slower than its size needs: the connection's, where one that stopped for
    // its sharer's browser says nothing of it.
    private comesShort( sid : string, now : number ) : boolean {
        const track = this.trackOf( sid );
        const { rate, size } = this.newestRate( sid, now );
        if( rate === null || ! size ) return false;
        return rate < track!.needs( track!.target, now ) * ABR.upMargin;
    }

    // The shared screens out of the stream since they ran out whose parts come too slow for what their size takes by now.
    // A screen goes by what its size takes (track.ts, takesOf), and a page that begins to move takes more with each part:
    // as it ran out the connection still looked fast enough, and its picture stood 8 s more, until joinsLate, at a size
    // that never caught up (the lab, 2026-12-23: 3.3 Mbit/s, a page at 1080 lines scrolled, 6.8 s). One of its smallest
    // size waits for joinsLate, as before.
    private screenShort( now : number ) : string[] {
        const short : string[] = [];
        for( const [ sid, since ] of this.outSince ){
            const track = this.trackOf( sid );
            if( ! track || now - since < CHUNKS.outLookMs || this.hiddenSize.has( sid ) ) continue;
            if( track.target >= track.variants.length - 1 || track.takesOf( track.target, now ) === null || ! this.comesShort( sid, now ) ) continue;
            // held up before and in fast by now, on a connection that carries it: by what comes now, and still out later on,
            // by the parts that came since, with room to catch up
            const later = now - since >= CHUNKS.keptOutMs;
            const comes = track.freshRate( now ) ?? ( later ? track.rateSince( since ) : null );
            if( this.carries( track, now ) && ( comes === null || comes >= track.needs( track.target, now ) * ( later ? ABR.upMargin : 1 ) ) ) continue;
            this.outSince.set( sid, now );
            this.log( 'chunks: ' + sid + ' still out, its parts too slow for what it takes now' );
            short.push( sid );
        }
        return short;
    }

    // How fast a picture's newest parts came, bits a second, null where none did lately, and the size it loads.
    private newestRate( sid : string, now : number ) : { rate : number | null, size? : ChunkTrack[ 'variants' ][ number ] } {
        const track = this.trackOf( sid );
        const size = track?.variants[ track.target ];
        if( ! track || ! size ) return { rate: null };
        const since = Math.max( now - CHUNKS.comingMs, track.sizedAt, this.picturesSince );
        return { rate: lowestRate( track.flowRate( since, now ), track.rateSince( since, 1 ) ), size };
    }

    // Start where the room left off. Its last frame and the newest part refer to the
    // same instant only when that part was cut as the room closed. Allow for part
    // boundaries and the time opening the buffers. Where the clocks disagree use
    // half a part, never their difference. A regular start keeps the full reserve.
    private startBehind( nearest = false ) : number {
        if( ! this.fromRoom ) return ( nearest ? this.leastDelay() : this.delay() ) + this.reserve;
        const { at, held } = this.fromRoom;
        const age = this.edge === null ? 0.2 : ( at - CHUNK_EPOCH_MS ) / 1000 - this.edge;
        const elapsed = ( Date.now() - at ) / 1000;
        const since = age >= -Math.min( elapsed, 0.6 ) && age <= 0.6 ? age : 0.2;
        return Math.max( CHUNKS.delay, held - since );
    }

    // How far behind live it is to start, without its reserve: further with a sound that is only ever played at its own
    // speed (CHUNKS.delayFixed). A microphone counts as speech until its init says it is stereo.
    // Never nearer than the delay of the stream.
    private delay() : number {
        return Math.max( this.leastDelay(), this.chosenBehind ?? 0 );
    }

    private leastDelay() : number {
        if( this.opts.delay !== undefined ) return this.opts.delay;
        const fixed = [ ...this.tracks.values() ].some( ( t ) => t.kind === 'audio' && ( t.source === 'screen_audio' || t.channels === 2 ) );
        return fixed ? CHUNKS.delayFixed : CHUNKS.delay;
    }

    // Whether every sound on stage is speech, so the clock may play a little faster to catch up: each a microphone's,
    // mono, as its init says. Music never (the studio's original sound and an encoder's are stereo, and a shared
    // screen's may be music however it is sent), nor a sound whose init has not come, nor a stream with no sound.
    private speech() : boolean {
        const sounds = [ ...this.tracks.values() ].filter( ( t ) => t.kind === 'audio' );
        return sounds.length > 0 && sounds.every( ( t ) => t.channels === 1 && t.source !== 'screen_audio' );
    }

    private tick(){
        if( this.stopped || this.failure ) return;
        const now = Date.now();
        if( this.tooSlowUntil !== null && now >= this.tooSlowUntil ){
            this.tooSlowUntil = null;
            this.probeAt = null;
            this.picturesSince = now;
            this.backSince = now;
            // with others on stage, the first person's picture first, as from a probe
            if( this.pictures.length > 1 ) this.leadOnly = now;
            this.log( 'chunks: the picture tried again, after ' + Math.round( CHUNKS.tooSlowRetryMs / 1000 ) + ' s' );
            this.readIndex();
        } else if( this.tooSlowUntil !== null && this.probeAt !== null && now >= this.probeAt && ! this.hidden() ){
            void this.probe();
        }
        // tracks gone quiet are seen within a tick, not a second
        this.pollIndex( true );
        if( this.hidden() ) this.hiddenPictures();
        if( this.moves( now ) ) return;
        const actions : ClockAction[] = [];
        const { elements, out: without } = this.screensOut( this.views( false ), now, actions );
        // Every sound or every picture is still missing after the grace period. Start in the
        // room instead of interrupting the stream later. A late speaker or a second camera
        // can join the others without moving them. Never switch for a browser blocking play.
        if( ! this.hasPlayed && this.clock.phase === 'starting' && ! this.hidden() && ! this.refused.size
            && without.some( v => this.trackOf( v.id )?.partsMissing && ! elements.some( e => e.kind === v.kind ) ) ){
            this.fail( 'track not started' );
            return;
        }
        // gone on without in a stall taken for its connection's: its sender stopped it, and no longer buffer is waited for
        const unkept = this.clock.phase === 'buffering' && this.keptStall && without.length > 0;
        if( unkept ) this.keepsNone();

        // those joining come in once they have enough where it plays, a picture that waited too long is looked at again
        // (joinsLate)
        const lead = leaderOf( elements );
        const late = new Set<string>();
        if( this.clock.phase === 'playing' && lead ){
            this.screenGoesOn( lead.currentTime );
            const switching = new Set( [ ...this.tracks.values() ].filter( ( t ) => t.switching ).map( ( t ) => t.sid ) );
            for( const v of this.views( true ) ){
                const needed = this.joining.get( v.id );
                if( needed === undefined ) continue;
                // stands on its first frame until the stream comes to it, and waits from there on
                const first = this.firstFrames.get( v.id );
                if( first !== undefined ){
                    if( lead.currentTime < first.at ){
                        // Prime a replacement while the sound is on its way. A seek only once the sound
                        // got here took another 100 ms to decode and left the picture behind (WebKit).
                        if( ! first.sent && aheadOf( v, first.at ) > CHUNKS.firstIn ){
                            actions.push( { type: 'seek', id: v.id, time: first.at + CHUNKS.firstIn } );
                            first.sent = true;
                        }
                        this.lookAt( first.at - lead.currentTime );
                        continue;
                    }
                    this.firstFrames.delete( v.id );
                    this.joinSince.set( v.id, now );
                    this.joinFrom.set( v.id, now );
                }
                // switched at once to another size, what it has ahead still the size before's (sizes)
                const stopped = this.screenStopped !== null && isScreen( this.sourceOf( v.id ) );
                if( ! stopped && ! switching.has( v.id ) && aheadOf( v, lead.currentTime ) >= needed ){
                    this.joining.delete( v.id );
                    this.joinSince.delete( v.id );
                    this.outSince.delete( v.id );
                    this.joinFrom.delete( v.id );
                    this.lateOnce.delete( v.id );
                    this.inSince.set( v.id, now );
                    if( v.kind === 'video' ) this.backSince = null;
                    const drift = Math.abs( v.currentTime - lead.currentTime );
                    // From its first frame it goes on as it is, no more than a look late.
                    const near = first !== undefined && drift <= CLOCK.videoJump;
                    if( ! near && ! goesOnTo( v, lead.currentTime ) ){
                        // Only a camera still playing through a size change joins early (switchesNow).
                        // Seek to flush the old decoder even here. Sending it back to the sound by
                        // just 40 ms replayed two frames. Let the clock ease that much out instead.
                        const runningAhead = needed < CLOCK.startAhead && ! v.paused && v.seekingMs === undefined
                            && v.currentTime > lead.currentTime && drift <= CLOCK.audioJump
                            && aheadOf( v ) >= CLOCK.lowWater + CHUNKS.switchIn;
                        const time = runningAhead ? Math.min( v.currentTime + CHUNKS.switchIn, lead.currentTime + CLOCK.audioJump ) : lead.currentTime;
                        actions.push( { type: 'seek', id: v.id, time } );
                    }
                    actions.push( { type: 'play', ids: [ v.id ] } );
                    continue;
                }
                const since = this.joinSince.get( v.id );
                if( since !== undefined && now - since >= CHUNKS.joinWaitMs ) late.add( v.id );
            }
        } else if( this.clock.phase === 'starting' ){
            this.joining.clear();
            this.joinSince.clear();
            this.outSince.clear();
            this.joinFrom.clear();
            this.screenStopped = null;
        }
        // a picture back from the sound alone that never came to an element: said too slow no longer
        if( this.backSince !== null && now - this.backSince > CHUNKS.joinWaitMs * 3
            && ! [ ...this.tracks.values() ].some( ( t ) => t.kind === 'video' && this.joining.has( t.sid ) ) ) this.backSince = null;

        const before = this.clock.phase;
        const out = new Set( lead ? elements.filter( ( e ) => aheadOf( e, lead.currentTime ) < CLOCK.lowWater ).map( ( e ) => e.id ) : [] );
        // what each has ahead of where the stream plays, while it plays (sizes: a picture whose parts come slower than
        // it plays)
        const ahead = new Map( lead && before === 'playing' ? elements.map( ( e ) => [ e.id, aheadOf( e, lead.currentTime ) ] as const ) : [] );
        // beside a picture that stands on its first frame, no further back than a stream starts anyway (startsLater)
        const starting = before === 'starting';
        const delay = starting ? this.startBehind( this.firstFrames.size > 0 ) : this.delay();
        const reserve = starting || ( before === 'buffering' && ! this.keptStall ) ? 0 : this.reserve;
        // On a return even the usual 300 ms allowance can repeat the last word.
        const r = step( this.clock, { now, elements, edge: this.edge, delay, reserve, toLive: this.toLive,
            startLate: this.fromRoom ? 0 : undefined, catchUp: this.speech(), chosen: this.chosenBehind !== null } );
        this.toLive = false;
        if( r.jumped !== undefined && lead && this.edge !== null ){
            this.log( 'chunks: ' + ( this.edge - lead.currentTime ).toFixed( 2 ) + ' s behind '
                + ( r.recovered ? 'after its stalls, the connection holding' : 'with no stall' ) + ', on ' + r.jumped.toFixed( 2 ) + ' s' );
        }
        if( r.over !== undefined && lead ){
            this.log( 'chunks: a hole jumped at ' + lead.currentTime.toFixed( 2 ) + ', on ' + r.over.toFixed( 2 ) + ' s, ranges ' + rangesOf( elements, 3 ) );
        }
        if( !! r.state.slowing !== !! this.clock.slowing && lead && this.edge !== null ){
            this.log( 'chunks: ' + ( r.state.slowing ? 'slower for a longer buffer' : 'at its own speed again' ) + ', ' + ( this.edge - lead.currentTime ).toFixed( 2 ) + ' s behind' );
        }
        if( !! r.state.catching !== !! this.clock.catching && lead && this.edge !== null ){
            this.log( 'chunks: ' + ( r.state.catching ? 'catching up' : 'caught up' ) + ', ' + ( this.edge - lead.currentTime ).toFixed( 2 ) + ' s behind' );
        }
        if( before === 'starting' && r.state.phase !== 'starting' ){
            this.hasPlayed = true;
            this.fromRoom = null;
            const at = r.actions.find( ( a ) => a.type === 'seek' );
            this.log( 'chunks: started at ' + ( at && at.type === 'seek' ? at.time.toFixed( 2 ) : '?' )
                + ( r.state.held ? ', held ' + r.state.held + ' times for one that lagged' : '' ) + ', the edge '
                + ( this.edge === null ? '?' : this.edge.toFixed( 2 ) ) + ', ranges ' + rangesOf( elements ) );
            elements.forEach( ( e ) => this.inSince.set( e.id, now ) );
            // a picture plays from the start
            if( elements.some( ( e ) => e.kind === 'video' ) ) this.backSince = null;
        }
        // a shared screen the sound goes on without: joins again as a picture attached anew does, at a size its connection
        // carries where that is what it ran out for
        const short = new Set<string>();
        let ranOut : number | null = null;
        if( r.state.phase !== 'starting' ){
            for( const v of without ){
                if( v.kind === 'video' && before === 'playing' && isScreen( this.sourceOf( v.id ) ) && this.comesShort( v.id, now ) ) short.add( v.id );
                actions.push( { type: 'pause', ids: [ v.id ] } );
                this.joining.set( v.id, CLOCK.startAhead );
                const continues = v.kind === 'audio' ? ', the stream without it' : ', the sound without it';
                this.log( 'chunks: ' + v.id + ( before === 'starting' ? ( this.firstFrames.has( v.id ) ? ' stands on its first frame' : ' not there yet' ) : ' ran out' + ( short.has( v.id ) ? ', its parts too slow' : '' ) ) + continues );
                if( v.kind !== 'video' ) continue;
                // where its own sound leads, the two are one, and further behind what would be nothing
                if( isScreen( this.sourceOf( v.id ) ) && before === 'playing' && ! short.has( v.id ) && lead && lead.kind === 'audio' && ! isScreen( this.sourceOf( lead.id ) ) ) ranOut = v.currentTime;
                this.joinSince.set( v.id, now );
                this.joinFrom.set( v.id, this.joinFrom.get( v.id ) ?? now );
                if( before === 'playing' || unkept ) this.outSince.set( v.id, now );
            }
        }
        // one still out, its parts too slow: no buffer helps that
        const still = r.state.phase !== 'starting' && before === 'playing' ? this.screenShort( now ) : [];
        const room = still.length === 0 && this.reserve < CHUNKS.reserveMost;
        still.forEach( ( sid ) => short.add( sid ) );
        // Once everything has enough to play, the only wait left is for the extra buffer. A slow part in that
        // wait used to count as another stall and could take away a smaller picture that was already back.
        const filling = before === 'buffering' && this.keptStall && lead && elements.every( ( v ) => aheadOf( v, lead.currentTime ) >= CLOCK.resume );
        if( before === 'playing' && r.state.phase === 'buffering' ){
            this.lastStallAt = now;
            if( ! this.hidden() ) this.shownStallAt = now;
            this.log( 'chunks: stalled, ran out: ' + [ ...out ].join( ' ' ) );
            this.keptStall = this.sizes( new Set( [ ...out, ...short ] ), now, undefined, undefined, room ) && room;
            if( this.keptStall ) this.longer( now );
        } else if( short.size > 0 ){
            if( this.sizes( short, now, undefined, ahead, room ) && room ) this.longer( now );
        } else if( before === 'buffering' && r.state.phase === 'buffering' && ! filling && ! this.hidden() && this.stallGoesOn( now ) ){
            // done there
        } else if( late.size > 0 && r.state.phase === 'playing' && lead ){
            this.joinsLate( late, now, lead.currentTime );
        } else {
            this.sizes( new Set(), now, undefined, r.state.phase === 'playing' ? ahead : undefined );
        }
        this.eases( now, ahead );
        this.clock = r.state;
        if( r.state.phase !== 'starting' ) this.movingSince = null;
        if( this.neverOpens( now ) ) return;
        if( r.state.phase === 'playing' || this.waiting || elements.length === 0 ){
            this.stuckSince = null;
        } else {
            this.stuckSince ??= now;
            if( now - this.stuckSince > CHUNKS.stuckMs ){
                this.fail( 'stuck ' + Math.round( ( now - this.stuckSince ) / 1000 ) + ' s ' + r.state.phase );
                return;
            }
        }
        this.apply( [ ...actions, ...r.actions ] );
        if( ranOut !== null ) this.screenRanOut( ranOut, now );
        this.report();
    }

    // Whether a track's buffer has not opened for CHUNKS.openMs, the page in sight and nothing playing: the stream
    // watched another way.
    private neverOpens( now : number ) : boolean {
        const waits = this.clock.phase === 'starting' && ! this.hidden() && [ ...this.tracks.values() ].some( ( t ) => t.unopened );
        if( ! waits ) this.unopenedSince = null;
        else if( this.unopenedSince === null || now - this.unopenedSeen > CHUNKS.openLookMs ) this.unopenedSince = now;
        this.unopenedSeen = now;
        if( this.unopenedSince === null || now - this.unopenedSince <= CHUNKS.openMs ) return false;
        this.fail( 'not opened ' + Math.round( ( now - this.unopenedSince ) / 1000 ) + ' s' );
        return true;
    }

    // A look once a picture's first frame is reached, s from now, where that is before the next tick.
    private lookAt( inS : number ){
        if( this.firstTimer !== null || inS * 1000 >= CHUNKS.tickMs ) return;
        this.firstTimer = setTimeout( () => {
            this.firstTimer = null;
            this.tick();
        }, inS * 1000 + 5 );
    }

    private apply( actions : ClockAction[] ){
        const byId = new Map( [ ...this.tracks.values() ].map( ( t ) => [ t.sid, t ] ) );
        for( const a of actions ){
            if( a.type === 'play' || a.type === 'pause' ){
                for( const id of a.ids ){
                    const el = byId.get( id )?.element;
                    if( ! el ) continue;
                    if( a.type === 'pause' ){
                        el.pause();
                        continue;
                    }
                    // Seek into the replacement from its key frame. Without this Chrome can advance currentTime
                    // on a still picture until the next key frame.
                    const at = this.switchedInPlace.get( el );
                    if( at !== undefined ){
                        this.switchedInPlace.delete( el );
                        el.currentTime = at;
                    }
                    el.play().then( () => {
                        if( byId.get( id )?.kind === 'video' ){
                            if( byId.get( id )?.element === el ) this.refusedPictures.delete( id );
                            return;
                        }
                        // a sound playing where one was refused until a click: the page was clicked since, anywhere
                        // (Chrome then lets every sound play), and a new track's (a host back, a move to another node)
                        // played. Turn sound on goes, and those still refused play from where it plays.
                        if( ! this.audioBlocked || byId.get( id )?.kind !== 'audio' || el.muted || this.refused.has( id ) ) return;
                        this.log( 'chunks: a sound plays, refused no more' );
                        this.startAudio();
                    } ).catch( ( e : DOMException ) => {
                        if( e?.name !== 'NotAllowedError' || this.stopped || byId.get( id )?.element !== el ) return;
                        if( byId.get( id )?.kind === 'video' ) this.refusedPictures.add( id );
                        if( byId.get( id )?.kind !== 'audio' || this.refused.has( id ) ) return;
                        // sound refused until the page is clicked: out of the clock until Turn sound on (`refused`)
                        this.refused.add( id );
                        if( ! this.audioBlocked ){
                            this.audioBlocked = true;
                            this.log( 'chunks: sound refused until a click, the picture leads' );
                        }
                        this.report();
                        this.soon();
                    } );
                }
                continue;
            }
            const track = byId.get( a.id );
            const el = track?.element;
            if( ! el ) continue;
            if( a.type === 'seek' ){
                this.switchedInPlace.delete( el );
                const to = a.time - this.lagOf( track.source );
                el.currentTime = to;
                if( this.unlocking.has( el ) ) this.unlocking.set( el, to );
                this.seeks.set( el, { since: Date.now(), seen: Date.now(), to: el.currentTime } );
            } else if( a.type === 'rate' ){
                if( track.kind === 'video' ){
                    if( a.rate >= STILL.from ) cover( el as HTMLVideoElement );
                    else if( a.rate <= STILL.until ) uncover( el as HTMLVideoElement );
                }
                if( el.playbackRate === a.rate ) continue;
                // a voice played faster keeps its pitch (every browser's default, said for older Safari's own name too)
                const p = el as HTMLMediaElement & { preservesPitch? : boolean, webkitPreservesPitch? : boolean };
                if( p.preservesPitch === false ) p.preservesPitch = true;
                if( p.webkitPreservesPitch === false ) p.webkitPreservesPitch = true;
                el.playbackRate = a.rate;
            }
        }
    }

    // What plays now, for the statistics (PlaybackMonitor's chunk mode): the picture with the most pixels, the first
    // sound, each with the bytes its buffer took since it began; how far behind live, how much is buffered ahead.
    look() : ChunkLook {
        const views = this.views( false );
        const lead = leaderOf( views );
        let video : ChunkLook[ 'video' ] = null;
        let audio : ChunkLook[ 'audio' ] = null;
        const videos : NonNullable<ChunkLook[ 'videos' ]> = [], sounds : NonNullable<ChunkLook[ 'sounds' ]> = [];
        const owner = this.owners();
        for( const t of this.tracks.values() ){
            const el = t.element;
            if( ! el ) continue;
            const of = { track: t.track, from: owner.get( t.track ) ?? '', screen: isScreen( t.source ) };
            if( t.kind === 'video' ){
                const v = el as HTMLVideoElement;
                const quality = typeof v.getVideoPlaybackQuality === 'function' ? v.getVideoPlaybackQuality() : null;
                const froze = t.freezeTotals();
                const one : NonNullable<ChunkLook[ 'video' ]> = {
                    codec: t.codec, width: v.videoWidth, height: v.videoHeight, bytes: t.received,
                    frames: quality?.totalVideoFrames ?? 0, dropped: quality?.droppedVideoFrames ?? 0,
                    sizes: t.variants.map( ( s ) => ( { width: s.width, height: s.height } ) ), size: t.size,
                    freezes: froze.freezes, frozenMs: froze.freezeMs
                };
                videos.push( { ...one, ...of } );
                if( ! video || one.width * one.height > video.width * video.height ) video = one;
            } else {
                const one = { codec: t.codec, bytes: t.received, channels: t.channels };
                sounds.push( { ...one, ...of } );
                audio ??= one;
            }
        }
        const ahead = lead ? Math.min( ...views.map( ( v ) => aheadOf( v, lead.currentTime ) ) ) : 0;
        return {
            // the node it fetches from now: the one it was sent on to or moved to, not the link's first
            origin: new URL( this.base ).host,
            playing: ! this.failure && ! this.waiting && this.clock.phase === 'playing',
            behind: this.behindOf( lead ),
            ahead: Math.max( 0, ahead ),
            rttMs: this.lastRttMs,
            video, audio, videos, sounds
        };
    }

    // Whose each track is, by its name.
    private owners() : Map<string, string> {
        const owner = new Map<string, string>();
        for( const p of this.people ){
            for( const t of [ p.camera, p.mic, p.screen, p.screenAudio ] ) if( t ) owner.set( t.track, p.identity );
        }
        return owner;
    }

    // What it played since the last report, for the viewer's `played` report (protocol.ts, ChunkPlayed): the figures a
    // WebRTC client tells its node, under their names, and what only chunks have. The browser and the machine are the
    // client's to add (client-info.ts, health.ts). Every count starts over.
    played( now = Date.now() ) : ChunkPlayed {
        const prev = this.reported;
        const span = Math.max( 1, now - prev.at );
        const look = this.look();
        const stalledMs = this.clock.stalledMs + ( this.clock.stalledAt !== null ? now - this.clock.stalledAt : 0 );
        let requests = this.indexAsked, bytes = 0, speed = 0, rate = 1;
        const errors : Record<string, number> = { ...this.indexRefused };
        const tracks : ChunkPlayedTrack[] = [];
        const next = { at: now, stalls: this.clock.stalls, stalledMs, bytes: new Map<string, number>(), dropped: new Map<string, number>() };
        const owner = this.owners();
        for( const t of this.tracks.values() ){
            const took = t.taken();
            requests += took.requests;
            for( const [ status, n ] of Object.entries( took.errors ) ) errors[ status ] = ( errors[ status ] ?? 0 ) + n;
            const got = Math.max( 0, t.received - ( prev.bytes.get( t.track ) ?? 0 ) );
            next.bytes.set( t.track, t.received );
            bytes += got;
            if( t.measured ) speed = Math.max( speed, t.measured );
            if( tracks.length >= PLAYED_TRACKS_MAX ) continue;
            const out : ChunkPlayedTrack = {
                from: owner.get( t.track ) ?? '', sid: t.track, kind: t.kind, source: t.source,
                kbps: Math.round( got * 8 / span ),
            };
            if( t.codec ) out.codec = t.codec;
            const el = t.element;
            // a shared screen's few looks of hurry to the sound are no catching up with live
            if( el && ! el.paused && el.playbackRate > rate && ! this.clock.chases?.[ t.sid ] ) rate = el.playbackRate;
            if( t.kind === 'video' ){
                const v = el as HTMLVideoElement | null;
                // Out of sight, the size it loads, none while it loads nothing: its element keeps the size of the last
                // picture it showed, so the operators read 1426 lines of a page that loaded 446 (2026-12-25)
                const height = ! this.hiddenSize.has( t.sid ) ? v?.videoHeight : this.suspended.has( t.sid ) ? 0 : t.variants[ t.size ]?.height;
                if( height ) out.height = height;
                if( t.variants.length ) out.heights = t.variants.map( ( s ) => s.height );
                const quality = v && typeof v.getVideoPlaybackQuality === 'function' ? v.getVideoPlaybackQuality() : null;
                if( quality ){
                    next.dropped.set( t.track, quality.droppedVideoFrames );
                    const dropped = quality.droppedVideoFrames - ( prev.dropped.get( t.track ) ?? 0 );
                    if( dropped > 0 ) out.dropped = dropped;
                }
                if( took.frames ){
                    out.fps = Math.round( took.frames.frames * 10_000 / span ) / 10;
                    if( took.frames.freezes ){
                        out.freezes = took.frames.freezes;
                        out.freezeMs = took.frames.freezeMs;
                    }
                    if( took.frames.hiddenMs ) out.hiddenMs = took.frames.hiddenMs;
                }
            } else if( t.channels ) out.channels = t.channels;
            tracks.push( out );
        }
        const stalls = Math.max( 0, this.clock.stalls - prev.stalls );
        const report : ChunkPlayed = {
            span,
            node: look.origin,
            origin: this.link.origin ?? 'mesh',
            behindMs: look.behind === null ? null : Math.round( look.behind * 1000 ),
            aheadMs: Math.round( look.ahead * 1000 ),
            stalls,
            stalledMs: Math.max( 0, Math.round( stalledMs - prev.stalledMs ) ),
            kbps: Math.round( bytes * 8 / span ),
            requests,
            tracks,
        };
        if( speed > 0 ) report.speedKbps = Math.round( speed / 1000 );
        if( this.rttMs !== null ) report.rttMs = this.rttMs;
        if( Object.keys( errors ).length ) report.errors = errors;
        if( rate > 1 ) report.rate = Math.round( rate * 100 ) / 100;
        report.quality = qualityOf( { ...report, behindMs: this.pastChosen( report.behindMs ) }, this.failure !== null || ( this.stuckSince !== null && now - this.stuckSince >= CHUNKS.lostAfterMs ), this.tooSlowUntil !== null || this.leadOnly !== null );
        this.reported = next;
        this.indexAsked = 0;
        this.indexRefused = {};
        this.rttMs = null;
        return report;
    }

    // Its connection now, judged as its report judges it (qualityOf), so what the viewer sees and what the operators
    // see agree, from what stands rather than what the report counts since its last (which reading would take from
    // the next `played`): a stall the viewer saw within CHUNKS.poorAfterStallMs, its picture's speed as measured
    // against the sizes it loads (their bits a second, less the tenth a node adds), how far behind live. In the
    // engine's words: excellent and good are good.
    private connectionOf( now : number, behind : number | null ) : ChunkStatus['connection'] {
        let kbps = 0, speedKbps : number | undefined;
        for( const t of this.tracks.values() ){
            const loads = t.kind === 'video' && t.size >= 0 ? t.variants[ t.size ] : undefined;
            if( ! loads ) continue;
            kbps += loads.bandwidth / 1100;
            if( t.measured ) speedKbps = Math.max( speedKbps ?? 0, t.measured / 1000 );
        }
        const quality = qualityOf( {
            stalls: this.shownStallAt > 0 && now - this.shownStallAt < CHUNKS.poorAfterStallMs ? 1 : 0,
            behindMs: this.pastChosen( behind === null ? null : behind * 1000 ),
            speedKbps,
            kbps,
        }, this.failure !== null || ( this.stuckSince !== null && now - this.stuckSince >= CHUNKS.lostAfterMs ), this.tooSlowUntil !== null || this.leadOnly !== null );
        return quality === 'excellent' || quality === 'good' ? 'good' : quality;
    }

    // How far behind live it plays, ms, but for the stream's own delay, which is no fault of its connection's.
    private pastChosen( behindMs : number | null ) : number | null {
        return behindMs === null ? null : behindMs - ( this.delay() - this.leastDelay() ) * 1000;
    }

    // The picture stopped with its node out of reach (ChunkStatus.reconnecting), until it plays again: on the next node
    // the index may answer before its tracks have what to play, and the stall is still the move's.
    private reconnecting() : boolean {
        if( this.failure || this.clock.phase !== 'buffering' ) this.reconnectStall = false;
        else if( this.indexFailingSince !== null ) this.reconnectStall = true;
        return this.reconnectStall;
    }

    // A picture in sight joining where the stream plays for CHUNKS.comingAfterMs or more, while it plays and no other
    // picture in sight does: what it says covers the whole stage.
    private joinsLong( now : number ) : boolean {
        if( this.clock.phase !== 'playing' || this.hidden() ) return false;
        if( this.views( false ).some( ( v ) => v.kind === 'video' ) ) return false;
        for( const track of this.tracks.values() ){
            if( track.kind !== 'video' || ! this.joining.has( track.sid ) || this.firstFrames.has( track.sid ) ) continue;
            const from = this.joinFrom.get( track.sid ) ?? this.joinSince.get( track.sid );
            if( from !== undefined && now - from >= CHUNKS.comingAfterMs ) return true;
        }
        return false;
    }

    private report(){
        const lead = leaderOf( this.views( false ) );
        const heights : Record<string, number> = {};
        for( const t of this.tracks.values() ) if( t.kind === 'video' && t.size >= 0 && t.variants[ t.size ] ) heights[ t.track ] = t.variants[ t.size ].height;
        const behind = this.behindOf( lead );
        const moving = this.movingSince !== null && this.clock.phase === 'starting';
        const status : ChunkStatus = {
            phase: this.failure ? 'failed' : this.waiting ? 'waiting' : moving ? 'playing' : this.clock.phase,
            nobody: ! this.failure && this.waiting && this.nobodySince !== null && Date.now() - this.nobodySince >= CHUNKS.nobodyMs,
            failed: this.failure,
            behind,
            moving,
            stalls: this.clock.stalls,
            stalledMs: this.clock.stalledMs,
            audioBlocked: this.audioBlocked,
            tooSlow: this.tooSlowUntil !== null,
            pictureComing: this.tooSlowUntil === null && ( this.backSince !== null || this.joinsLong( Date.now() ) ),
            heights,
            connection: this.connectionOf( Date.now(), behind ),
            reconnecting: this.reconnecting(),
        };
        const key = JSON.stringify( { ...status, behind: status.behind === null ? null : Math.round( status.behind * 10 ) / 10 } );
        if( key === this.lastStatus ) return;
        this.lastStatus = key;
        this.opts.status( status );
    }
}

const personKey = ( p : ChunkPerson ) => [ p.identity, p.name, p.role, p.avatar, p.camera?.track ?? null, p.mic?.track ?? null,
    p.screen?.track ?? null, p.screenAudio?.track ?? null, p.micMuted, p.speaking ];

// What each element holds, for a line of the log, its newest `most` ranges where given: `v 100.00-104.00,106.20-110.00 | a …`.
const rangesOf = ( elements : ElementView[], most = Infinity ) : string => elements.map( ( e ) => e.kind[0] + ' '
    + e.ranges.slice( -most ).map( ( [ from, to ] ) => from.toFixed( 2 ) + '-' + to.toFixed( 2 ) ).join( ',' ) ).join( ' | ' );

// The most pixels a CSS pixel of a picture's element counts for in the size it loads.
const densityOf = ( source : ChunkSource ) => source === 'screen' ? CHUNKS.maxScreenDensity : CHUNKS.maxDensity;
