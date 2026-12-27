import type {
    AudioCaptureOptions, ConnectionQuality, createLocalScreenTracks, createLocalTracks, DisconnectReason, LocalTrack, LocalVideoTrack, Participant, RemoteVideoTrack,
    Room, RoomConnectOptions, RoomOptions, ScreenShareCaptureOptions, Track, TrackPublication, TrackPublishOptions, VideoCaptureOptions,
    VideoQuality
} from "@wordplus/rtc-client";
// The package itself by its name, never by a path: Easy Stream's WordPress build swaps this
// one specifier for the page's window.wordplusRealtimeClient (its scripts/esbuild-wordplus-realtime.mjs), so a page
// keeps one connector, the newest copy on the site; an app's bundler resolves it to the same package it imports.
import {realtime, type Channel, type RealtimeClient, type RealtimeOptions} from "@wordplus/realtime-client";
import {
    CHECK_PATH, CHOICE_KBPS, ENCODER_MOST, INGEST_IDENTITY, JOIN_PATH, LIVE_PATH, REACTION_EMOJI,
    type Banned, type ChatMessage, type ChunksLink, type ChunksOrigin, type Corner, type EncoderRefused, type Hand, type Hello, type HiddenPictures, type IngestReply, type JoinFailure, type JoinReply, type Layout, type LiveStream,
    type MediaSeat, type Person, type Quality, type Reaction, type Role, type StreamCost, type StreamState, type Usage, type Watched, type You,
    type Detail, type Resolution
} from "./protocol.js";
import {avatarIn, capsIn, issuerOf, type GrantCaps} from "./grant.js";
import {pageMedia, type Media} from "./media.js";
import {chosenLayer, chunkChoice, chunkLayers, layersOf, type LayerQuality, PlaybackMonitor, type PictureLayer, type PlaybackStats, type PlayLook} from "./playback.js";
import type {PlaybackEvent, SendingStats} from "./playback-types.js";
import {TROUBLE_WINDOW_MS, ViewerHold, VIEWER_HOLDS_MS, type HoldChange} from "./hold.js";
import {cleanDelay, fillSound, ROOM_MIN_MS, ROOM_VIDEO_MS, webrtcHoldMs} from "./viewer-delay.js";
import {StreamTrace} from "./trace.js";
import {SendingReader} from "./sending.js";
import {watchSizes} from "./hung-size.js";
import {lowerLines, TALL_LOOK_MS, TallPace} from "./tall-pace.js";
import {paceLook, ScreenPace, SCREEN_LEAST_FPS, SCREEN_ROOM_FPS, SCREEN_STILL_FPS} from "./screen-pace.js";
import {openerTest, publishTest, TEST_IDENTITY, testChannel, TestFeed, TestTrack, withdrawTest, type TestEvent, type TestWord, type TestWords} from "./test.js";
import {canRenewLink, CHUNKS, type ChunkPerson, ChunkSession, type ChunkStatus, type IndexPerson, notCut, stageReady} from "./chunks/session.js";
import {ChunkTrack, FIRST_CUT_MS, hasMedia, mediaOpens, SOUND_WEBM, soundType} from "./chunks/track.js";
import {ChunkHealthWatch} from "./chunks/health.js";
import {describeClient} from "./chunks/client-info.js";
import {fitOf} from "./chunks/abr.js";
import {type Shared, type SharedPicture, shareLimit, shareOut, usualKbps} from "./share.js";
import {type ChunkClient, type ChunkPlayed, PLAYED_EVERY_MS, PLAYED_MAX_BYTES, PLAYED_MIN_MS, PLAYED_SILENT_MS} from "./protocol.js";
import {VERSION} from "../version.js";
import {backupFor, CHROMIUM_H264_ENCODE, cameraCodecFor, cameraRules, encodesInHardware, fitCameraTrack, hardwareFromCaps, roomCallChoice, screenCodecFor, screenPublish, SCREEN_CONTENT_HINT, SCREEN_DEGRADATION,
    type CameraChoice, type CameraCodec, type CameraCodecCaps, type CameraCodecOptions, type CodecPolicy} from "../calls/room-publish.js";
import {checkedCameraChoice, meshCameraReport, reportMeshCamera} from "../calls/camera-check.js";
import {probeCodecCaps} from "../calls/codecs.js";
import {watchCameraEncoder} from "../calls/encoder-watch.js";
import {roomPolicy, roomSettings} from "../calls/room-settings.js";

// The browser side of Easy Stream without a UI: trades a grant for seats, keeps
// the chat socket, watches the stream once it is live, and for a host or guest publishes. A UI reads
// getState() and subscribes to changes; nothing here touches the DOM. Easy Stream's engine, moved here whole from
// its @easy-stream/client, which is now a thin layer over it.
//
// @wordplus/rtc-client, the video's part and most of the weight, is fetched only once video is coming: the
// stream is live, or a host is here (media(), the `media` option). Until then a page has the chat alone.
//
// The chat socket is a channel of this package's connector, which every product shares (its protocol's version 2):
// one connection per browser, in the connector's SharedWorker where the page has its URL (`worker`), carrying Better
// Messages and every other WordPlus product beside the chat. It goes straight to a node of the realtime
// server, and when that node drains the whole connection moves to another before it lets the old one go.

export type MediaPhase = 'off' | 'connecting' | 'waiting' | 'live' | 'reconnecting';

// The picture a viewer takes: `auto` is the best the player's size and the connection allow; the others are the
// sender's layer of that quality whatever the player's size, `low` and `medium` saving data.
export type VideoChoice = 'auto' | 'high' | 'medium' | 'low';

// How well this browser's media connection carries, as the media server rates it.
export type ConnectionHealth = 'good' | 'poor' | 'lost' | 'unknown';

// What this page counted since the stream went live (EasyStreamClient.startTally): the messages and reactions, and the
// peak, which is the cloud's where it keeps one (peakOf).
export interface Tally {
    peak : number;
    messages : number;
    reactions : number;
}

// A camera, microphone or speakers, as the browser names it. Names come once the page may use the
// devices: until the first preview they may be empty.
export interface DeviceChoice {
    id : string;
    label : string;
}

export interface Devices {
    cameras : DeviceChoice[];
    microphones : DeviceChoice[];
    speakers : DeviceChoice[];
}

// A picture as it is sent (the host's camera or screen) or as it arrives (OBS's). `limited` says what holds
// a sent picture back below what it could be.
export interface MediaStats {
    width : number;
    height : number;
    fps : number;
    kbps : number;
    limited : 'bandwidth' | 'cpu' | null;
    // Sending nothing, while nobody has the picture on screen: the media server turned every layer off (dynacast),
    // and turns them on again for the first viewer who does.
    paused? : boolean;
    // Sending less than the quality chosen because no viewer's player needs more now: the media server turned the
    // bigger layers off, and turns them on for the first that does (a large window, full screen).
    held? : boolean;
    // OBS's picture: seconds between its key frames, once two have come (KEYFRAME_WINDOW_MS).
    keyframeSeconds? : number;
    // OBS's picture: how many sizes it comes in (its layers), once the media server names them. One is the same
    // picture to every viewer, whatever their player and connection.
    layers? : number;
    // OBS's picture: the largest size it comes in, once the media server names it. `width` and `height` are of the one
    // this window gets, which with layers is as large as its player.
    largest? : { width : number, height : number };
    // The smallest, once it names them all.
    smallest? : { width : number, height : number };
}

export interface Tile {
    identity : string;
    name : string;
    // Their avatar, as their site gave it in their grant (an https address), or null: what shows without a picture.
    avatar? : string | null;
    role : Role;
    local : boolean;
    camera : Track | null;
    screen : Track | null;
    // Remote audio only; a local microphone is never played back.
    audio : Track[];
    micMuted : boolean;
    // Whether their shared screen plays a sound of its own, such as a tab's video, one's own screen too (1.0.151).
    screenSound? : boolean;
    speaking : boolean;
    // The host's encoder (OBS over WHIP), whose picture is the broadcast as it was made.
    encoder : boolean;
}

// Where the host's encoder sends over WHIP, and with which key.
export interface EncoderSetup {
    url : string;
    key : string;
    // Where an app or device that sends RTMP is pointed, with the key as its stream key, where the cloud takes RTMP.
    rtmp? : string;
    // The largest picture this host may send with a small copy beside it, as one over RTMP has, where that is more than
    // ENCODER_MOST, the most without.
    rtmpMost? : Resolution;
    // Why the encoder was just turned away, until it comes in or REFUSED_SHOWN_MS passed: it tries again by itself, and
    // is turned away again within half a minute for as long as it is set wrong.
    refused? : EncoderRefused;
    // An app over RTMP has connected and its picture is on its way, until that comes, the app is turned away, or
    // COMING_SHOWN_MS passed.
    coming? : boolean;
}

const REFUSED_SHOWN_MS = 60_000;
// One that leaves its key frames 10 s apart is here within 20.
const COMING_SHOWN_MS = 30_000;

// How the host's app sends its picture: OBS over WHIP, or any app or device over RTMP.
export type EncoderWay = 'whip' | 'rtmp';

export interface FloatingReaction {
    id : number;
    kind : Reaction;
    at : number;
}

// A test stream (test.ts): on a site whose streams the cloud doesn't take yet, the host's own stream in this browser
// alone. `watch`: this window shows it (the stream's page, opened from the studio); otherwise it sends it (the studio).
// `watching`: the pages showing it.
export interface TestState {
    started_at : number;
    ended_at : number | null;
    watching : number;
    watch : boolean;
}

export interface EasyStreamState {
    // `unconnected`: the cloud doesn't take the site's streams yet, and this page's host (options.offlineHost) sets up
    // the camera, the microphone and a shared screen in the preview, without going live.
    status : 'joining' | 'ready' | 'error' | 'unconnected';
    error : string | null;
    stream : StreamState | null;
    you : You | null;
    chatConnected : boolean;
    viewers : number;
    // The most viewers the stream takes, from the cloud (the beta's 50), or null from a cloud that doesn't say.
    audience : number | null;
    // For a host, what the site's account has left to stream with (credits: the plan's, those bought, those borrowed) and whether new viewers can join, as
    // WordPlus Cloud last said; null while it hasn't, and for anyone else. Asked again every USAGE_EVERY_MS.
    usage : Usage | null;
    // For a host who is told (`you.cost`), what the stream costs its site as it was last counted, every few seconds while
    // it is live: the credits a minute, and those it has taken. As it was at the end once it ended here; null before the
    // first count, and for anyone else.
    cost : StreamCost | null;
    slow : number;
    chat : ChatMessage[];
    hands : Hand[];
    handRaised : boolean;
    invited : boolean;
    onStage : boolean;
    media : MediaPhase;
    waitUntil : number | null;
    tiles : Tile[];
    audioBlocked : boolean;
    devices : { camera : boolean, microphone : boolean };
    // The microphone as it hears, for music (setOriginalSound()): no echo cancellation, noise suppression nor gain
    // control, in stereo at MUSIC_BITRATE. Off, it is tuned for speech, mono at 48.
    originalSound : boolean;
    // How music goes out, the microphone in original sound and a shared screen's sound, as the host chose
    // (setMusicSound()): in two channels or one, and in RED at MUSIC_BITRATE, each packet carrying the frame before it
    // again, or without at MUSIC_BITRATE_PLAIN.
    musicStereo : boolean;
    musicRed : boolean;
    screenSharing : boolean;
    // Whether this browser can share a screen at all: a phone's can't (no getDisplayMedia).
    canShareScreen : boolean;
    reactions : FloatingReaction[];
    // Once the host chose to stream from OBS.
    encoder : EncoderSetup | null;
    quality : VideoChoice;
    // The picture a host sends, camera and screen, chosen in the studio before going live within `allowed`:
    // its resolution, and its detail, Standard or High, the bitrates of the ladder, its top layer never
    // above the choice's CHOICE_KBPS, by which each viewer is weighted (weightOf()). A guest sends 720p in
    // Standard. From OBS over WHIP (`encoder`) ENCODER_MOST at most, over RTMP `encoder.rtmpMost`, and before going live no more than `gives`.
    sendQuality : Resolution;
    sendDetail : Detail;
    // The resolution the host chose, which may be above what the camera gives: the stream goes out in `sendQuality`, and
    // in this once a shared screen or another camera gives as much, live too.
    chosenQuality : Resolution;
    // The most the camera and the shared screen that are on give, the larger of the two, a shared screen 1080p at least
    // (givenBy()): a larger resolution would send no more, and its viewers would be said to count for it. Null while
    // neither is on, where one of them cannot be told, and from OBS.
    gives : Resolution | null;
    // What this computer's pictures were brought down to, below `sendQuality`, as it cannot send them so tall
    // (holdTall(), followTall()). Null while it sends what was chosen.
    lowered : Resolution | null;
    // The most this host may choose, as the join's `you.allowed` says it. Null where it says nothing of it: before the
    // join, from an older cloud, and for anyone but a host. Then a host chooses up to `topQuality`, in
    // Standard, and a studio offers neither 1440p nor the detail.
    allowed : { quality : Resolution, detail : Detail } | null;
    // The best of 720p and 1080p this host may send (`allowed` within Full HD, or `you.quality` from an older
    // cloud). A guest's is 720p.
    topQuality : Quality;
    connection : ConnectionHealth;
    tally : Tally;
    // Which way the camera looks, on a phone that has two.
    facing : 'user' | 'environment';
    // The message pinned over the chat, and what everyone sees on stage, as moderators and the host chose.
    pinned : ChatMessage | null;
    layout : Layout;
    // Until when you may not write in the chat (a moderator's timeout), in ms.
    timeoutUntil : number | null;
    // Whether the stream takes reactions now: its site turns them off and on, during the stream too.
    reactionsOn : boolean;
    // When the host last muted your microphone on stage.
    mutedByHost : number | null;
    // A host's stream going out from another window of theirs (the admin studio beside the stream's page): this
    // one sees it as viewers do and sends nothing of its own.
    elsewhere : boolean;
    // This window has sent the live stream (its camera, microphone or screen): leaving it takes them off the stream.
    sentHere : boolean;
    // The main picture shows no new frame while it should (playbackStats() says more).
    stalled : boolean;
    // A viewer's connection could not carry the picture: it is off for them, the sound goes on alone, and it is tried
    // again by itself after a while (TOO_SLOW_RETRY_MS) or at once by retryPicture().
    tooSlow : boolean;
    // A viewer in chunks whose picture is back after it was too slow (tried again, or the connection carried it again),
    // not moving yet: a player says it is on its way, where there would be a black picture.
    pictureComing : boolean;
    // A viewer watching in chunks (chunks/session.ts) rather than over WebRTC, and how far behind the newest cut it
    // plays, s (null otherwise): what its stalls added stays, so it never skips, until backToLive().
    chunks : boolean;
    behind : number | null;
    // How far behind live this viewer is to watch, s, for a steadier picture, as the streamer set it (setDelay()); null, as
    // it starts, as near as their connection allows.
    delay : number | null;
    // The browser says it is offline.
    offline : boolean;
    // A test stream this window sends or shows, running or ended (startTest(), test.ts); null for none.
    test : TestState | null;
    // A host's page that shows no test, while a test of its stream runs in another tab of this browser that it cannot
    // reach: not opened from the studio, or kept apart from it (the site's Cross-Origin-Opener-Policy).
    testElsewhere : boolean;
}

// A source that fetches a grant may use the signal to cancel a join overtaken by a new one.
export type GrantSource = string | ( ( signal? : AbortSignal ) => Promise<string> );

export interface EasyStreamOptions {
    // The cloud's origin, such as https://cloud.better-messages.com.
    cloud : string;
    // A grant, or a function that fetches one; a function is asked again when a grant has expired.
    grant : GrantSource;
    // Fetches @wordplus/rtc-client on first need: the live stream plugin's own file (wordplus-stream-media.js), or the SDK's rooms
    // script (loadLiveKit). Without it, the page's window.WordPlusRTC, once a rooms script has put it there.
    media? : () => Promise<Media>;
    // The realtime connector's SharedWorker, the site's (the WordPress plugin's wordplus_realtime_worker_url()).
    // Without it the page holds the connection itself.
    worker? : string | null;
    // Whether the page shows the picture (default true). One that shows only the chat or the stream's details
    // never fetches the video's part nor watches, until something on it wants the picture (wantVideo()).
    video? : boolean;
    // Whether a viewer watches in chunks where the cloud offers them (the join's `chunks`; default true). False:
    // over WebRTC always.
    chunks? : boolean;
    // Whether the page has the studio now (default: it may have). A host's window that only watches gets the stream in
    // chunks as its viewers do, but with the studio one of a stream sent from OBS stays in the room, which says what
    // arrives from OBS: its size, frame rate, keyframes and layers.
    studio? : () => boolean;
    // The product the stream is watched or sent from, and its version, which each join of the stream's room tells the
    // media server (@wordplus/rtc-client's meshApp, a join's `rtc_app`), as a call's product does.
    app? : { name : string, version? : string };
    // A host's page on a site whose streams the cloud doesn't take yet (no licence, or one without streaming): the
    // join's refusal (UNCONNECTED) leaves it `unconnected` rather than in error, with the host in it under this name,
    // so the preview opens as it would. Nothing goes live, nor reaches OBS, from it.
    offlineHost? : { name : string };
    // The stream's id as the page names it, by which a host's test of it in this browser is found (startTest(),
    // test.ts): a page with no grant has nothing else to read it from.
    stream? : string;
    // Stand-ins for tests. realtime is the page's shared connector (@wordplus/realtime-client's realtime()).
    fetch? : typeof fetch;
    realtime? : ( options : RealtimeOptions ) => RealtimeClient;
    Room? : new ( options? : RoomOptions ) => Room;
    createLocalTracks? : typeof createLocalTracks;
    // With it, the browser counts as one that can share a screen.
    createLocalScreenTracks? : typeof createLocalScreenTracks;
    random? : () => number;
    // The camera's codec, and the screen's, in place of the media server's policy and what this browser encodes.
    cameraCodec? : () => Promise<CameraCodec>;
    // What this browser encodes, in place of asking it (probeCodecCaps()).
    codecCaps? : () => Promise<CameraCodecCaps | null>;
    // How the host's camera is measured as it goes live, in place of the calls' camera check (checkedCameraChoice()).
    cameraCheck? : typeof checkedCameraChoice;
}

// The codecs a host's camera and screen go out in, what goes behind the camera, and the lines the camera goes out at
// once its check said so (0: as it is), and whether each is encoded in hardware (chosenCodecs()).
type StreamCodecs = { camera : CameraCodec, screen : CameraCodec, backup : 'vp8' | 'h264' | null, height : number, hardware : { camera : boolean, screen : boolean } };

// A stream's picture goes out in sizes in every codec, for small players and slow connections, as the industry's
// defaults have it: H.264 and VP8 in simulcast, VP9 as SVC, since one size can't suit a stream many people watch.
// Its screen in H.264 from every device, its hardware encoder's or the
// browser's own in software, and VP8 only from a browser that sends no H.264 (Firefox): never VP9, which Chrome sends a
// screen in one size only, and which in several held a scrolled page to 7-10 frames a second at its coarsest, whatever
// the bitrate, with no media server between (2026-10-24, on a Mac).
const STREAM_SCREEN_POLICY : CodecPolicy = { screen: [ 'h264', 'vp8' ] };

// A stream's camera, in the order its check measures it ("testing the performance of H264, if that is fine we keeping it
// for best compatibility across viewers devices, if that is not fine we testing VP9 then, and if VP9 not fine,
// switching to VP8"): H.264 in hardware or software, VP9 as three sizes in one stream, VP8 last and never measured.
const STREAM_CAMERA_ORDER = [ 'h264', 'vp9', 'vp8' ];

// The node's codec policy for a stream's camera check (checkCamera()): its switches and numbers as they are, and the
// machines its camera rules name (by default Windows and Linux), each taking the stream's order in place of its own.
// Null with no policy: nothing is checked. A camera of more lines than a call's in hardware (1440p),
// where the node sets no top of its own for one (camera.maxHeight.hw, 1080 by default): measured at its `lines`
// and left at them, not brought down to a call's 1080.
const HARDWARE_CALL_LINES = 1080;
export function streamCameraPolicy( policy : CodecPolicy | null | undefined, lines = 0 ) : CodecPolicy | null {
    if( ! policy ) return null;
    const settings = policy.settings;
    const taller = lines > HARDWARE_CALL_LINES && ! settings?.has( 'camera.maxHeight.hw' );
    return {
        ...policy,
        rules: cameraRules( policy ).map( ( rule ) => ( { ...rule, camera: [ ...STREAM_CAMERA_ORDER ] } ) ),
        ...( taller ? { settings: {
            get: <T>( key : string ) : T => ( key === 'camera.maxHeight.hw' ? lines : settings?.get<T>( key ) ) as T,
            has: ( key : string ) => key === 'camera.maxHeight.hw' || !! settings?.has( key ),
            rev: settings?.rev ?? -1,
            ...( settings?.applyNow !== undefined ? { applyNow: settings.applyNow } : {} )
        } } : {} )
    };
}

// The camera's own track under a processor, the room client's source (its `_mediaStreamTrack`, which `mediaStreamTrack`
// gives only while no processor is on): the one constraints reach. The processed one where the client keeps no other.
export function sourceTrack( track : LocalTrack ) : MediaStreamTrack {
    return ( track as unknown as { _mediaStreamTrack? : MediaStreamTrack } )._mediaStreamTrack ?? track.mediaStreamTrack;
}

// The size a track gives, and the largest its browser says it is able to, 0 for what it does not say.
function sizesOf( media : MediaStreamTrack | undefined ) : { settings : { width : number, height : number, deviceId : string }, most : { width : number, height : number } } {
    let settings : MediaTrackSettings = {}, able : MediaTrackCapabilities = {};
    try {
        settings = media?.getSettings?.() ?? {};
        able = media?.getCapabilities?.() ?? {};
    } catch ( e ) {
        // An ended track, or a browser that throws: nothing said.
    }
    return {
        settings: { width: settings.width ?? 0, height: settings.height ?? 0, deviceId: settings.deviceId ?? '' },
        most: { width: able.width?.max ?? 0, height: able.height?.max ?? 0 }
    };
}

// The codec a camera goes out in: the rule Better Messages' and the SDK's group calls take too (calls/room-publish.ts,
// cameraCodecFor()). H.265 where this device encodes it in hardware and the stream is on the mesh (`h265`), H.264
// where it encodes that in hardware, each with VP8 behind it for a viewer that decodes neither; VP8 otherwise. Scored
// against Xiph's KristenAndSara at 720p (VMAF, encoders set as Chrome sets them): VP8 82 at 1.2 Mbit/s and 88 at
// 2.5; H.264 in a Mac's hardware 89 at 0.84 Mbit/s and 94 at 1.76.
export type { CameraCodec };

const PROBES = { h264: 'video/H264;profile-level-id=42e01f;packetization-mode=1', h265: 'video/H265' } as const;

type CodecNavigator = { userAgent? : string, mediaCapabilities? : { encodingInfo? : ( config : any ) => Promise<{ supported : boolean, powerEfficient? : boolean }> } };

export async function cameraCodec(
    nav : CodecNavigator | undefined = globalThis.navigator as CodecNavigator | undefined,
    options : { h265? : boolean } = {}
) : Promise<CameraCodec> {
    const agent = nav?.userAgent ?? '';
    if( /firefox\/|fxios\//i.test( agent ) ) return 'vp8';

    const probe = nav?.mediaCapabilities;
    const hardware = async ( contentType : string ) : Promise<boolean> => {
        if( ! probe || typeof probe.encodingInfo !== 'function' ) return false;
        try {
            const info = await probe.encodingInfo( { type: 'webrtc', video: { contentType, width: 1280, height: 720, framerate: 30, bitrate: 1_800_000 } } );
            return info.supported && !! info.powerEfficient;
        } catch ( e ) {
            return false;
        }
    };
    // WebKit encodes H.264 in hardware whatever its probe says (cameraCodecFor), so isn't asked of it. On the mesh,
    // which takes a desktop Chrome's Baseline, Chromium is asked of that too (CHROMIUM_H264_ENCODE): it encodes the
    // Constrained Baseline PROBES asks of in OpenH264.
    const webkit = /iphone|ipad|ipod/i.test( agent ) || /^((?!chrome|chromium|crios|edg|opr|android|firefox|fxios).)*safari/i.test( agent );
    const [ h264, h265, h264Baseline ] = await Promise.all( [
        webkit ? true : hardware( PROBES.h264 ),
        options.h265 ? hardware( PROBES.h265 ) : false,
        options.h265 && ! webkit ? hardware( CHROMIUM_H264_ENCODE ) : false
    ] );
    return cameraCodecFor( agent, { h264, h265, h264Baseline }, { h265: options.h265 } );
}

type Ack = { ok : true, [ key : string ] : any } | { ok : false, error : string };
// What a tab keeps of what it sends while live, for a reload (rememberSending()).
type Declared = { q : Resolution, d : Detail };
type Sending = { camera : boolean, microphone : boolean, chose : Declared, said : Declared | null, lowered : Resolution | null };
type WatchAnswer = ( { ok : true } & Watched ) | { ok : false, error : string };

// On a socket of several streams (openChat): the key every tab of the browser shares it by, the socket's own
// events, which say nothing of whom they are for, and how soon a watch that failed is tried again.
const CHAT_SHARE = 'estream';
const SOCKET_EVENTS = [ 'connect', 'disconnect', 'connect_error' ];
const WATCH_AGAIN_MS = 3000;

// A viewer away from a live stream (setAway) asks the site's live list this often, as often as the cloud counts, and
// looks this often whether the page, out of sight, is seen again.
const LIST_EVERY_MS = 30000;
const LIST_HIDDEN_MS = 5000;
const AWAY_AFTER_MS = 2000;

// A channel of the page's connector 2.3.0 or later, which keeps a farewell; the page may have an older copy's.
const hasFarewell = ( chat : Channel ) => typeof ( chat as Partial<Channel> ).farewell === 'function';

// Music's bitrate, the microphone's in original sound and a shared screen's sound, stereo: the most at which every
// packet still carries RED's copy of the frame before it. libwebrtc's RED leaves the copy out of a packet it would
// make over about 1 KB, and WordPlus Mesh asks every publisher for 40 ms frames (its `audio_ptime`), so at 128 kbps
// each frame is 640 bytes and RED went out with no copy at all, a lost packet lost for every viewer. Measured in
// Chromium 153 with 40 ms frames, on music and on noise alike (Opus there keeps each frame at its bitrate): every
// packet has its copy up to 104 kbps, none from 112. 96 keeps a margin. Each stereo sound then costs the host and each
// viewer receiving it about 192 kbps.
export const MUSIC_BITRATE = 96_000;

// Music without RED, as a host may choose (musicRed): with no copy to make room for, the bitrate Opus counts as
// transparent for stereo music. No packet then carries a copy of the one before, so none fills in for a lost one.
export const MUSIC_BITRATE_PLAIN = 128_000;

// How often the host's settings line goes into the trace again while unchanged (traceSettings()).
const SETTINGS_TRACE_AGAIN_MS = 10 * 60_000;

// How music goes out (musicStereo, musicRed): stereo or mono, and in RED at MUSIC_BITRATE or plain at
// MUSIC_BITRATE_PLAIN, never above MUSIC_BITRATE in RED. Mono is forceStereo off: the track isn't marked stereo, and its
// listeners decode one channel, a tab's stereo sound too.
export function musicPublishing( stereo : boolean, red : boolean ) : TrackPublishOptions {
    return { audioPreset: { maxBitrate: red ? MUSIC_BITRATE : MUSIC_BITRATE_PLAIN }, forceStereo: stereo, red };
}

// How many frames a second a shared screen goes at, at most. Chrome alone is asked for more than 30, as it is Chrome's
// captures that run out (screen-pace.ts), and as its encoders are the ones followed (followScreen()).
const screenFps = () => isChromium() ? SCREEN_ROOM_FPS : SCREEN_LEAST_FPS;
const isChromium = () => /Chrome\//.test( globalThis.navigator?.userAgent ?? '' );

// A resolution's lines: 720p is 1280 by 720.
const LINES : Readonly<Record<Resolution, number>> = { '720p': 720, '1080p': 1080, '1440p': 1440, '2160p': 2160 };

// What a host's picture goes out at for each choice, a ladder to be measured before it ships
// (Mbit/s, H.264):
//
//                      camera top   camera's smaller layers   screen top   screen's smaller layers
//   HD Standard        1.8          540 at 1.2, 360 at 0.6    2            540 at 1, 360 at 0.6
//   Full HD Standard   3.5          720 at 1.8, 360 at 0.6    4            720 at 2, 360 at 0.6
//   HD High            3.5          540 at 2, 360 at 0.8      4            540 at 2, 360 at 0.8
//   Full HD High       6            720 at 3, 360 at 0.8      7            720 at 3, 360 at 0.8
//   1440p Standard     7            720 at 3, 360 at 0.8      7            720 at 3, 360 at 0.8
//   1440p High         9.5          720 at 3, 360 at 0.8      9.5          720 at 3, 360 at 0.8
//   Ultra HD Standard  11.5         1080 at 4.5, 360 at 0.8   11.5         1080 at 4.5, 360 at 0.8
//   Ultra HD High      16.5         1080 at 6, 360 at 0.8     16.5         1080 at 6, 360 at 0.8
//
// The Standard rows up to Full HD are the bitrates before it, but for Full HD's screen, 3 at the top and 1.5 in the middle until it.
// The middle layer has 540 lines at HD, 1080 in Ultra HD and 720 between. Each other codec's camera keeps its ratio to H.264's
// (cameraLadder()), and every top layer, a camera's in any codec and a screen's, stays within the choice's bitrate
// (CHOICE_KBPS: 2.5, 4.5, 4.5, 7.5, 7.5, 10, 12 and 17), which the cloud weights each viewer by and the studio tells OBS to send. So
// what is billed is what the studio says, and an honest host never goes above it.
type Rung = { cameraTop : number, cameraMiddle : number, screenTop : number, screenMiddle : number, small : number };
const LADDER : Readonly<Record<`${ Resolution } ${ Detail }`, Rung>> = {
    '720p standard': { cameraTop: 1_800_000, cameraMiddle: 1_200_000, screenTop: 2_000_000, screenMiddle: 1_000_000, small: 600_000 },
    '1080p standard': { cameraTop: 3_500_000, cameraMiddle: 1_800_000, screenTop: 4_000_000, screenMiddle: 2_000_000, small: 600_000 },
    '720p high': { cameraTop: 3_500_000, cameraMiddle: 2_000_000, screenTop: 4_000_000, screenMiddle: 2_000_000, small: 800_000 },
    '1080p high': { cameraTop: 6_000_000, cameraMiddle: 3_000_000, screenTop: 7_000_000, screenMiddle: 3_000_000, small: 800_000 },
    '1440p standard': { cameraTop: 7_000_000, cameraMiddle: 3_000_000, screenTop: 7_000_000, screenMiddle: 3_000_000, small: 800_000 },
    '1440p high': { cameraTop: 9_500_000, cameraMiddle: 3_000_000, screenTop: 9_500_000, screenMiddle: 3_000_000, small: 800_000 },
    '2160p standard': { cameraTop: 11_500_000, cameraMiddle: 4_500_000, screenTop: 11_500_000, screenMiddle: 4_500_000, small: 800_000 },
    '2160p high': { cameraTop: 16_500_000, cameraMiddle: 6_000_000, screenTop: 16_500_000, screenMiddle: 6_000_000, small: 800_000 }
};
const rungOf = ( resolution : Resolution, detail : Detail ) : Rung => LADDER[ `${ resolution } ${ detail }` ];

// The row a picture of `lines`, its shorter side, goes out on above Full HD, within the resolution chosen: one smaller than
// that takes no more bits than its own size does, as its viewers count as what is sent. At Full HD and under, the choice's.
const rowOf = ( lines : number, quality : Resolution ) : Resolution => {
    const row : Resolution = lines > 1440 * 1.02 ? '2160p' : lines > 1080 * 1.02 ? '1440p' : '1080p';
    return LINES[ row ] < LINES[ quality ] ? row : quality;
};

// The most a choice's top layer takes, bits a second: its CHOICE_KBPS.
const choiceBits = ( resolution : Resolution, detail : Detail ) => CHOICE_KBPS[ resolution ][ detail ] * 1000;

// A shared screen's top layer at a resolution and detail (screenPublishing()), in any codec: the ladder's, within the
// choice's bitrate.
export function screenTop( resolution : Resolution, detail : Detail ) : number {
    return Math.min( choiceBits( resolution, detail ), rungOf( resolution, detail ).screenTop );
}

// The camera's top in each codec before a host chose the detail, at 720 lines and at 1080: VP8 kept its bits, H.265 the picture
// H.264 gives on about 70% of them (H265_TOP_1080), VP9 and AV1 on about 70% and 60% of VP8's. Each keeps its ratio
// to H.264's on every row, those above Full HD at 1080's.
const CAMERA_TOPS : Readonly<Record<CameraCodec, { 720 : number, 1080 : number }>> = {
    h264: { 720: 1_800_000, 1080: 3_500_000 },
    vp8: { 720: 2_500_000, 1080: 4_500_000 },
    h265: { 720: 1_300_000, 1080: 2_500_000 },
    vp9: { 720: 1_750_000, 1080: 3_150_000 },
    av1: { 720: 1_500_000, 1080: 2_700_000 }
};
const roundBits = ( bits : number ) => Math.round( bits / 50_000 ) * 50_000;

// How a camera goes out in `codec` at a resolution and detail (cameraPublishing()): its top layer, within the choice's
// bitrate (CHOICE_KBPS: VP8 at HD High 4.5, not its ratio's 4.85, at Full HD High 7.5, not 7.7, and above Full HD its
// choice's), and the two smaller ones, 360 lines and the middle one, each at 30 fps. A middle layer of 720 or 1080 lines
// in a codec not in hardware (VP8, VP9, AV1) takes what VP8 took beside H.264 there, 2.5 Mbit/s to 1.8 at 720, as it did
// before a host chose the detail.
export function cameraLadder( resolution : Resolution, detail : Detail, codec : CameraCodec ) : { top : number, layers : Array<{ width : number, height : number, bitrate : number }> } {
    const rung = rungOf( resolution, detail );
    const at = resolution === '720p' ? 720 : 1080;
    const top = Math.min( choiceBits( resolution, detail ), roundBits( rung.cameraTop * CAMERA_TOPS[ codec ][ at ] / CAMERA_TOPS.h264[ at ] ) );
    const hardware = codec === 'h264' || codec === 'h265';
    const half = resolution === '2160p' ? 1080 : 720;
    const middle = resolution === '720p'
        ? { width: 960, height: 540, bitrate: rung.cameraMiddle }
        : { width: half * 16 / 9, height: half, bitrate: hardware ? rung.cameraMiddle : roundBits( rung.cameraMiddle * CAMERA_TOPS.vp8[ half ] / CAMERA_TOPS.h264[ half ] ) };
    return { top, layers: [ { width: 640, height: 360, bitrate: rung.small }, middle ] };
}

// A shared screen: no bigger than the resolution sent, at enough frames a second that a video or a demo on it plays
// smoothly (screenFps(); the RTC client's default is 15), with its sound, a tab's video or music. That sound as it plays, with none
// of a microphone's processing, which takes music for noise and echo, and without what this page plays itself, such
// as a guest's voice, which would go out twice (restrictOwnAudio, Chromium's). Not this tab, the studio, which would
// show itself over and over.
function screenCapture( quality : Resolution ) : ScreenShareCaptureOptions {
    return {
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, restrictOwnAudio: true },
        selfBrowserSurface: 'exclude',
        resolution: { width: LINES[ quality ] * 16 / 9, height: LINES[ quality ], frameRate: screenFps() }
    };
}

// A shared screen's capture asked for SCREEN_STILL_FPS frames a second at least. One that stands still gives a frame a
// second (Chrome 158, a tab marked motion, 2026-12-18), too few for the chunks, whose parts of 0.4 s each need one, so its
// viewers watched over WebRTC. With it frames keep coming, next to nothing as nothing on it changes. Asked for
// once it is captured, as getDisplayMedia refuses a minimum, with what else it was asked for (its size), which this
// would replace. A browser that refuses it, or takes no notice, shares as before, and the mesh tells its viewers. Answers
// whether it took it. Asked again as it goes out, in Chrome (ScreenPace).
export async function steadyScreen( track : MediaStreamTrack, least = SCREEN_STILL_FPS, most = screenFps() ) : Promise<boolean> {
    try {
        await track.applyConstraints( { ...track.getConstraints(), frameRate: { min: least, ideal: most, max: most } } );
        return true;
    } catch ( e ) {
        return false;
    }
}

// How often the shape of the screen shared is looked at for its smaller pictures, and each how many of those looks its
// frames are counted (followScreen()).
const SCREEN_FIT_MS = 500;
const SCREEN_PACE_LOOKS = 2;

// How long a screen just shared, or asked for another size, takes to have its own: Chrome says the size asked for until
// then (a tab of 1700 by 856 as 2560 by 1440, 158, 2026-12-23).
const SCREEN_SETTLES_MS = 1500;

// How a shared screen goes out, marked motion as a group call's is (SCREEN_CONTENT_HINT, set as it is shared) and
// keeping its size when short of bandwidth or CPU (SCREEN_DEGRADATION), so smooth where it can be and sharp where it
// can't: in its codec (chosenCodecs(), STREAM_SCREEN_POLICY: H.264 from every device, VP8 from a browser without it), from
// 1280 by 640 in three pictures for viewers' different screens and connections, as the camera's sizes go
// (screenLayers()). VP8 too, which a group call sends whole (screenPublish), as Chrome encodes VP8 simulcast of a moving
// screen at a few frames a second: a stream's viewers need the sizes more. A screen in VP9 or AV1 (only by the
// embedder's cameraCodec) goes in its one layer. Its sound goes as music does (musicPublishing()), in stereo at
// MUSIC_BITRATE unless the host chose otherwise, where a microphone's speech goes mono at 48. Its top layer's bitrate
// is the ladder's (screenTop()) for the resolution and detail chosen, in any codec, a screen smaller than that above Full
// HD on the row of its own size (rowOf()).
//
// It comes before the camera where the connection does not carry both (`priority`, which Chrome takes from a sender's
// first size): the screen is the picture people read, the camera beside it a small one. Shared alike on an upload of 15 Mbit/s,
// the camera's 1080p took the room of an Ultra HD screen's whole size, which was not sent.
function screenPublishing( lk : Media, track : LocalTrack, quality : Resolution, detail : Detail, codec : CameraCodec, music : { stereo : boolean, red : boolean } ) : TrackPublishOptions {
    let settings : MediaTrackSettings = {};
    try {
        settings = track.mediaStreamTrack.getSettings();
    } catch ( e ) {
        // A track that says nothing of its size goes whole.
    }
    const lines = Math.min( settings.width ?? 0, settings.height ?? 0 );
    const top = screenTop( lines > 0 ? rowOf( lines, quality ) : quality, detail );
    const sized = codec === 'h264' || codec === 'h265' || codec === 'vp8';
    const layers = sized ? screenLayers( settings.width ?? 0, settings.height ?? 0, quality, detail ) : [];
    const { scalabilityMode } = screenPublish( settings.width ?? 0, settings.height ?? 0, codec );

    return {
        videoCodec: codec,
        screenShareEncoding: { maxBitrate: top, maxFramerate: screenFps(), priority: 'high' },
        degradationPreference: SCREEN_DEGRADATION,
        ...musicPublishing( music.stereo, music.red ),
        ...( scalabilityMode ? { scalabilityMode } : {} ),
        ...( layers.length > 0
            // The RTC client divides the screen's shorter side by the preset's for its scale, so the preset isn't rounded.
            ? { simulcast: true, screenShareSimulcastLayers: layers.map( ( l, i ) => new lk.VideoPreset( settings.width! / l.scale, settings.height! / l.scale, l.bitrate, screenFps(), ...( i === 0 ? [ 'high' as const ] : [] ) ) ) }
            : { simulcast: false } )
    };
}

// The two pictures under a shared screen's whole one, smallest first, in its shape and at its frames a second: 360 lines
// for a phone or a slow connection, at the bitrate of the camera's 360 lines, and one of 720 lines under a 1080p or
// 1440p stream's screen (540 under a 720p stream's, 1080 under an Ultra HD one) for a player of
// a laptop's size, as the camera's middle layer goes,
// each at the ladder's bitrate for the detail chosen (LADDER; a middle one of 540 lines at HD's). The
// smallest went at 15 frames, enough for text, until 1.0.151: an upright phone's player is of its size, and got a shared
// music video at 12 to 15 frames (2026-12-19). A screen of fewer than 640 lines goes whole only. Before, a screen had
// one picture half its size under it, and a viewer whose connection could not carry the whole one dropped straight to
// half.
//
// Their sides are even, so as near those lines as the screen's shape allows (evenScales()): Chrome gives an H.264 size
// with an odd side, or of fewer than 360 lines, to its software encoder, whatever the hardware (2026-12-20, a Mac: a tab
// of 1920 by 992 went as 698 by 361 and 1396 by 721, and a page of text scrolled on it came at 2 frames a second in both,
// where VideoToolbox sent 24 to 29 in 1440 by 744; 590 by 332 went to the software too, 308 by 360 did not: under 360
// lines or divided by more than 3, the same thing for a screen of up to 1080 lines). 360 lines it is: a quarter of a 1440p
// picture and a sixth of an Ultra HD one stayed in VideoToolbox (2026-12-22, a Mac's Chrome). `scale` is what the screen is divided by for it.
export function screenLayers( width : number, height : number, quality : Resolution, detail : Detail = 'standard' ) : Array<{ width : number, height : number, scale : number, bitrate : number }> {
    if( width <= 0 || height < 640 ) return [];
    const row = rowOf( Math.min( width, height ), quality );
    const middle = row === '2160p' ? 1080 : row !== '720p' && height > 720 ? 720 : 540;
    const [ small, medium ] = evenScales( width, height, middle );
    const sized = ( scale : number ) => ( { width: Math.round( width / scale ), height: Math.round( height / scale ), scale } );
    const rung = rungOf( row, detail );

    return [
        { ...sized( small ), bitrate: rung.small },
        { ...sized( medium ), bitrate: middle === 540 ? rungOf( '720p', detail ).screenMiddle : rung.screenMiddle }
    ];
}

// The scales of a screen's two smaller pictures, as near 360 and `middle` lines as sizes the hardware takes come: both
// sides even and 360 lines at least. Chrome keeps a scale only where both are one number up to 16 over another
// (libwebrtc's alignment adjuster), and moves any other to the nearest that is: 2.756 went as 2.75. It rounds the sides
// it gets. The middle one always has such a size. The smallest has one for all but 3 in 100 shapes of a tab (16,503,
// within 1920 by 1080), up to about 1.5 times its lines: 852 by 480 kept 29 frames of a fast video at its 600 kbit/s.
// Beyond that it goes near 360 lines in software, as all did.
const SCALE_PARTS = 16;
const HARDWARE_LINES = 360;
const SOFTWARE_COST = 0.45;

export function evenScales( width : number, height : number, middle : number ) : [ number, number ] {
    const inHardware = ( scale : number ) => Math.round( width / scale ) % 2 === 0 && Math.round( height / scale ) % 2 === 0
        && Math.round( height / scale ) >= HARDWARE_LINES;
    const off = ( scale : number, lines : number ) => Math.abs( Math.log( height / scale / lines ) );
    let best : [ number, number ] = [ height / 360, height / middle ];
    let least = Infinity;
    for( let whole = 3; whole <= SCALE_PARTS; whole++ ){
        for( let larger = 2; larger < whole; larger++ ){
            const medium = whole / larger;
            if( ! inHardware( medium ) ) continue;
            for( let part = 1; part < larger; part++ ){
                const small = whole / part;
                const by = off( small, 360 ) + off( medium, middle ) + ( inHardware( small ) ? 0 : SOFTWARE_COST );
                if( by >= least - 1e-9 ) continue;
                best = [ small, medium ];
                least = by;
            }
        }
    }
    return best;
}

// Whether this browser can share a screen: no phone's browser can (no getDisplayMedia).
export function canShareScreen( nav : { mediaDevices? : { getDisplayMedia? : unknown } } | undefined = globalThis.navigator ) : boolean {
    return typeof nav?.mediaDevices?.getDisplayMedia === 'function';
}

// Whether this browser is a phone's or a tablet's, as its user agent says, or an iPad's, which says it is a Mac's but
// has a touch screen.
export function handheld( nav : { userAgent? : string, maxTouchPoints? : number } | undefined = globalThis.navigator ) : boolean {
    const agent = String( nav?.userAgent ?? '' );
    return /Android|iPhone|iPad|iPod|Mobile/i.test( agent ) || ( /Macintosh/.test( agent ) && Number( nav?.maxTouchPoints ) > 1 );
}

// The resolutions a host may choose, the least first, and the details.
const RESOLUTIONS : readonly Resolution[] = [ '720p', '1080p', '1440p', '2160p' ];
const DETAILS : readonly Detail[] = [ 'standard', 'high' ];
const lower = ( a : Resolution, b : Resolution ) : Resolution => RESOLUTIONS.indexOf( a ) <= RESOLUTIONS.indexOf( b ) ? a : b;

const higher = ( a : Resolution, b : Resolution ) : Resolution => lower( a, b ) === a ? b : a;

// The least resolution, 16 by 9, that holds a picture of `width` by `height` whole.
const holding = ( width : number, height : number ) : Resolution => RESOLUTIONS.find( ( r ) =>
    width <= LINES[ r ] * 16 / 9 * 1.02 && height <= LINES[ r ] * 1.02 ) ?? '2160p';

// What the join says a host may choose (EasyStreamState.allowed): its `you.allowed`, where it says what this client
// knows. Null where it says nothing of it: an older cloud, or anyone but a host.
function saidAllowed( you : You | null | undefined ) : { quality : Resolution, detail : Detail } | null {
    const said = you?.role === 'host' ? you.allowed : undefined;
    if( ! said || ! RESOLUTIONS.includes( said.quality ) || ! DETAILS.includes( said.detail ) ) return null;
    return { quality: said.quality, detail: said.detail };
}

// What a live stream goes out with, as its host declared it (`you.chosen`, a host's join while it is live): a studio
// opened again on it sends this, not its own default. Null where the join says nothing of it, or nothing this client
// knows.
function chosenOf( you : You | null | undefined ) : { quality : Resolution, detail : Detail } | null {
    const chosen = you?.role === 'host' ? you.chosen : undefined;
    if( ! chosen || ! RESOLUTIONS.includes( chosen.quality ) || ! DETAILS.includes( chosen.detail ) ) return null;
    return { quality: chosen.quality, detail: chosen.detail };
}

// The most a person may choose to send: what the join says (saidAllowed()), else from an older cloud the
// best it says (`you.quality`) in Standard. Anyone else 720p in Standard, as a guest sends.
function allowedOf( you : You | null | undefined ) : { quality : Resolution, detail : Detail } {
    const said = saidAllowed( you );
    if( said ) return said;
    return { quality: you?.role === 'host' && you.quality === '1080p' ? '1080p' : '720p', detail: 'standard' };
}

const CHAT_KEPT = 200;
const REACTIONS_SHOWN = 40;
const REACTION_LIFE_MS = 4000;
// A media token lives 6 hours; one older than this is renewed before a connect.
const SEAT_FRESH_MS = 5 * 3600 * 1000;
// A full mesh adds a node within minutes, so a viewer waits that long for a place.
const MESH_JOIN_BUDGET_MS = 5 * 60 * 1000;
// When a stream goes live, viewers spread their connects over this much time.
const LIVE_JITTER_MS = 2000;
// The viewers a stream's delay changes for while they watch go there spread over this: each loads as many seconds again
// as it grew by, which all of them at once would ask of the nodes together.
const DELAY_SPREAD_MS = 20000;
// A viewer whose video could not be reached tries again after this, twice as long each time, up to the
// most (plus the jitter, so a crowd doesn't come back at once).
const MEDIA_RETRY_MS = 2000;
const MEDIA_RETRY_MAX_MS = 60000;
// A viewer of a full stream tries for a place this often, and one still connecting this long into a full stream is
// told it waits for a place.
const FULL_RETRY_MS = 10000;
const FULL_AFTER_MS = 4000;
// A viewer refused while the site's streams take no new viewers (`no_hours`: its account's credits
// spent) asks again this often (plus the jitter), so a page left open comes in once credits are bought.
const NO_HOURS_RETRY_MS = 60000;
// A join that got no answer (`server`: its request lost, as Chrome drops everything under way when any network of the computer
// comes or goes, or the cloud not there for a moment) is asked again by itself, this long after and twice as long each time,
// with as much again at random, so a cloud coming back is not asked by every viewer at once. Up to JOIN_TRIES the page still
// says that it joins, and says so only after that. One with no answer in JOIN_ANSWER_MS is lost too.
const JOIN_AGAIN_MS = 1000;
const JOIN_AGAIN_MAX_MS = 30_000;
const JOIN_TRIES = 3;
const JOIN_ANSWER_MS = 20_000;
// The join's refusals of a site whose streams the cloud doesn't take: no key yet (the site's own word), a licence it
// doesn't know or take, and a plan without streaming. A host's page (options.offlineHost) is `unconnected` after them.
const UNCONNECTED = new Set( [ 'not_configured', 'not_licensed', 'not_included' ] );
// How often the stream's page looks for the studio's test in the window that opened it, and the studio at what it sends
// of its test (test.ts).
const TEST_LOOK_MS = 1000;
// How often a host's page asks what the site has left (the check), so the studio says when new viewers can't join.
const USAGE_EVERY_MS = 120000;
// A viewer's picture that stopped coming is taken up again by joining the room afresh, as closing the stream and
// opening it again does (rejoinStalled): one still reconnecting this long after it began (the RTC client's own tries
// are quicker), and one whose page came back into sight (a phone drops a hidden page's connections, and the RTC client
// paused its picture meanwhile) and is still reconnecting, or gets nothing over FLOW_SAMPLE_MS, FLOW_CHECK_MS after,
// the time the RTC client takes to ask for its picture again. Also looked at after a reconnect.
const RECONNECT_GIVE_UP_MS = 15000;
const FLOW_CHECK_MS = 3000;
const FLOW_SAMPLE_MS = 3000;
// A picture while its page is hidden (another tab in front, the window minimized), from HIDDEN_AFTER_MS after, as the
// RTC client takes a page as hidden (its BACKGROUND_REACTION_DELAY): its smallest layer, not paused. Paused, as the RTC
// client pauses a hidden page's pictures (adaptive stream's pauseVideoInBackground), a picture came back with the next
// key frame the media server asked its sender for, which for a shared screen it asks at most every 3 s (WordPlus Mesh's
// screen_key_frame_request_delay): with other viewers coming and going, 3.1-3.3 s of a still picture after coming back,
// 1.1 s alone (2026-10-23: a viewer back from another tab waited about 3 s for the stream to play again). Kept at its
// smallest layer, it moves at once and sharpens with the next key frame. Paused as before on phones, in huge streams
// and when the host sends no small layer: on a phone or tablet (handheld()), where the sender's smallest layer is more
// than HIDDEN_LOW_SIDE pixels on its short side or of a size it doesn't say (an encoder over WHIP), and wherever the
// cloud says to pause them: from as many viewers as the number it sets (the server's to change, without a reload, 50 to
// begin with), told in the hello and as `hidden` once that changes, and by a cloud that says nothing (before
// 2026-10-23).
const HIDDEN_AFTER_MS = 5000;
const HIDDEN_LOW_SIDE = 360;
// How long a browser holds what arrives before playing it (RTCRtpReceiver.jitterBufferTarget). Left to itself it holds
// about a frame, 13 ms on a desktop Chrome: a packet the host's upload lost comes back a round trip later, and its frame
// then plays late, a jolt each time (seen at about 1% lost on the way to Frankfurt, on stock LiveKit as on the mesh).
// On stage, where people talk to each other, 150 ms covers a 50 ms round trip
// (WordPlus Mesh's TestJitterBufferUnderLoss: 1% lost over a 50 ms round trip played 50 ± 21 ms between frames, 50 ± 6
// at 150 ms). A viewer holds a second to begin with, which a live stream can spare: each lost packet then has time for
// several tries, not one. A viewer in Ukraine of a stream through Canada's node (140 ms away, about 7% lost on the way
// down at 2.5 Mbit/s, the host's upload clean) dropped 73 and 112 frames and froze 5-6 times in 30 s at 300 ms, and
// dropped none and never froze at 1000, decoding 29 frames a second of 29. A viewer whose picture keeps freezing while
// packets go missing holds longer, two seconds, then three, and comes back down once it plays smoothly (hold.ts).
const STAGE_JITTER_BUFFER_MS = 150;
// A line of how the stream played goes to the trace this often while watching, when anything went wrong meanwhile:
// freezes, stops, 1% or more lost, a hold above the first.
const TRACE_SUMMARY_MS = 5 * 60_000;
const TRACE_LOSS_PCT = 1;
// The sound made up or stretched in a summary, from this share.
const TRACE_SOUND_PCT = 1;
// What a summary counts, from nothing: freezes apart from those at a change of the picture's size (playback.ts,
// SIZE_CHANGE_MS), and the sound's samples played, made up and stretched.
type Played = { since : number, freezes : number, frozenMs : number, sizeFreezes : number, sizeFrozenMs : number, lost : number, got : number,
    stalls : number, stalledMs : number, height : number, soundSamples : number, soundMadeUp : number, soundStretched : number };
const NOTHING_PLAYED : Readonly<Played> = Object.freeze( { since: 0, freezes: 0, frozenMs: 0, sizeFreezes: 0, sizeFrozenMs: 0, lost: 0, got: 0, stalls: 0,
    stalledMs: 0, height: 0, soundSamples: 0, soundMadeUp: 0, soundStretched: 0 } );
// Trouble with the sound, as a line of the trace when it starts (heard()): SOUND_BROKEN_PCT or more of it made up for
// what didn't come, or stretched by the browser, over the last SOUND_WINDOW_MS of at least SOUND_LOOKS looks. Said again
// only after SOUND_QUIET_MS without, so a crowd's players each write a line or two. A host on 2026-12-07 heard music
// crackle as the picture dropped from 1080p to 720p, and nothing in the trace said what the sound did meanwhile.
const SOUND_WINDOW_MS = 10_000;
const SOUND_LOOKS = 5;
const SOUND_BROKEN_PCT = 5;
const SOUND_QUIET_MS = 30_000;
// A sound's hold moved this far or more to follow its picture (soundFollowsPicture()) is a line of the trace.
const SOUND_HOLD_TRACE_MS = 250;
// The browser stretches or squeezes a sound to reach the target this player sets it, at about 100 ms a second
// (spike/sound-hold: every viewer's first 9 s about 11% slower, to a second; a second more 8 to 9 s): this player's own
// doing, left out of what the trace counts for SOUND_SETTLE_PER_MS a ms moved, and SOUND_SETTLE_EXTRA_MS more. Its
// buffer fills from the first sound that comes, which a host still silent sends none of (the media server holds back
// silence). Moves smaller than SOUND_HOLD_TRACE_MS stretch too little to count. Whether a buffer fills again after a
// silence mid-stream, untested.
const SOUND_SETTLE_PER_MS = 10;
const SOUND_SETTLE_EXTRA_MS = 5000;
// OBS's key frames counted over this long (keyframeSeconds()): OBS makes one at its interval alone, never when a
// viewer asks, so a viewer coming in, back to the page from another, or to another size of the picture waits for the
// next. OBS's Keyframe Interval left at 0 (auto, and Simple output mode has no other) gave one every 8.2 s at 30 fps.
const KEYFRAME_WINDOW_MS = 30000;
// A picture's pixel density while a viewer chose its quality: a player of any size then reckons more pixels than the
// largest layer has (a 160-pixel thumbnail, 1,600), so the cap alone decides (capQuality).
const CHOSEN_DENSITY = 10;

// A shared screen is asked for a little over its player's own height, as the media server sends the smallest size at
// least 90% as tall as what is asked: a player of 1104 lines on a Retina screen got a screen's 1044 where 1880 was sent, its
// text drawn larger than it came. So 98% of it does,
// as in the chunks (chunks/session.ts, screenFit).
const SCREEN_OVER = 1.09;

// The most Chrome may try this page's upload for, kbit/s: above all a host may send, an Ultra HD camera and a screen in High
// with their smaller sizes and the sound (LADDER). Left alone it tries for no more than 5 Mbit/s, every 5 s while it sends
// less than it may, as a shared page that mostly stands still does, and as a try finds no more than it sends, each one
// brought its estimate back to some 5.5. The two smaller sizes then filled it, and an Ultra HD screen's whole one got what
// was left: nothing at times, soft throughout, softer still at each key frame (2026-12-24, a page of text of 3374 by
// 1880). It is no floor: a thin upload is still measured as thin. The RTC client (1.0.29) says it for the
// sound too, whose part of the answer comes after the picture's and took it away again.
const UPLOAD_MOST_KBPS = 60_000;
// A viewer's picture too much for their connection (playback.ts, TOO_SLOW_MS) is turned off, so the sound has the
// connection to itself, and tried again after TOO_SLOW_RETRY_MS, twice as long after each try that fails as well, up to
// TOO_SLOW_RETRY_MAX_MS. A try that plays TOO_SLOW_KEPT_MS starts the waits over. The media server's own way keeps
// sending the picture's smallest layer while the connection cannot carry it, for its feedback: on 780 kbit/s down, a
// layer of 2,250 kbit/s was sent 27 s with 20-45% of the sound made up, and tried again 14 s after with the same. The
// first try comes soon, for a connection that was bad only for a while; each try that fails costs a few seconds of sound.
const TOO_SLOW_RETRY_MS = 10_000;

// A viewer watching over WebRTC because the stream in chunks could not be (a shared screen on stage, which the nodes
// don't cut; the node out of reach) tries the chunks again after this long.
const CHUNKS_AGAIN_MS = 60_000;
// Each time they failed again without having played since, twice as long after, up to this: a browser that never starts
// them lost the picture for 21 s of every 82 (2026-12-13, iPhones and iPads).
const CHUNKS_AGAIN_MOST_MS = 16 * 60_000;
// A media buffer has this long to open before the WebRTC picture is left for the chunks (mediaOpens).
const CHUNKS_OPENS_MS = 3_000;
// A cold return needs another index, master, playlist, init and segment in succession.
// At 150 ms per request this left an 815 ms hole, at 350 ms nearly two seconds. Keep
// a playing room on a slow path after a missing track, and check again on the next try.
const CHUNKS_RETURN_RTT_MS = 100;
const CHUNKS_RETURN_HOLD_MS = CHUNKS.delay * 1000 + FIRST_CUT_MS;
// The stream live for the chat socket while its node says "not live" this long: watched over WebRTC, the chunks tried
// again later. The cloud asks the nodes to cut a stream once a viewer asks for it in chunks (the join's `chunks`, the
// renewals), and the first index comes a segment or two later; a node that never starts leaves no black player.
const CHUNKS_UNCUT_MS = 20_000;

// How long a host's window that only watches waits to hear whether it can watch in chunks before it joins the room, and
// how much of its link's life must be left for it to start on.
const HOST_CHUNKS_MS = 4_000;
const HOST_LINK_LEFT_MS = 60_000;
const TOO_SLOW_RETRY_MAX_MS = 160_000;
const TOO_SLOW_KEPT_MS = 30_000;
// A person's sound is held as long as their picture, less SYNC_SLACK_MS, looked at every SYNC_TICK_MS. The media
// server's playout delay holds pictures only: a stream's room asks 300 ms, which WordPlus Mesh (1.0.7) raises to three
// round trips of a path that repairs, up to 2 s, while sound plays at the client's own hold. On stage that put sound
// 150 ms and more before the lips; in a Better Messages call through Canada's node the picture was held ~370 ms and
// the sound 131 (2026-10-12), sound ~170 ms early, where ITU-R BT.1359 takes 45 ms as noticeable and 90 as the most
// acceptable. Chromium shows a picture 56-73 ms before its sound when neither is held (WordPlus Mesh's TestLipSync),
// so 100 ms less keeps them within what's noticed while sound waits no longer than it must. Never under the client's
// own hold, at most jitterBufferTarget's 4 s; a change under SYNC_STEP_MS isn't made, so sound isn't stretched for
// nothing.
const SYNC_TICK_MS = 2000;
const SYNC_SLACK_MS = 100;
const SYNC_STEP_MS = 20;
const SYNC_MAX_MS = 4000;
// The room holds a picture for at most two seconds on a clean path, even when the viewer asks
// for more. Sound has no such limit. At the same hold it plays about 50 ms after its picture.
const SOUND_LEAD_MS = 50;

type HeldReceiver = RTCRtpReceiver & { jitterBufferTarget? : number | null };

const initialState : EasyStreamState = {
    status: 'joining',
    error: null,
    stream: null,
    you: null,
    chatConnected: false,
    viewers: 0,
    audience: null,
    usage: null,
    cost: null,
    slow: 0,
    chat: [],
    hands: [],
    handRaised: false,
    invited: false,
    onStage: false,
    media: 'off',
    waitUntil: null,
    tiles: [],
    audioBlocked: false,
    devices: { camera: false, microphone: false },
    originalSound: false,
    musicStereo: true,
    musicRed: true,
    screenSharing: false,
    canShareScreen: false,
    reactions: [],
    encoder: null,
    quality: 'auto',
    sendQuality: '720p',
    chosenQuality: '720p',
    sendDetail: 'standard',
    gives: null,
    lowered: null,
    allowed: null,
    topQuality: '720p',
    connection: 'unknown',
    tally: { peak: 0, messages: 0, reactions: 0 },
    facing: 'user',
    pinned: null,
    layout: { mode: 'grid', identity: null },
    timeoutUntil: null,
    reactionsOn: true,
    mutedByHost: null,
    elsewhere: false,
    sentHere: false,
    stalled: false,
    tooSlow: false,
    pictureComing: false,
    chunks: false,
    behind: null,
    delay: null,
    offline: false,
    test: null,
    testElsewhere: false
};

// When a stream's state was set: going live sets started_at and clears ended_at, ending sets ended_at,
// so of two states of one stream the later has the larger (an ended stream may go live again).
const stateTime = ( s : StreamState ) => Math.max( s.started_at ?? 0, s.ended_at ?? 0 );

// Chat ids are Redis stream ids, "<ms>-<seq>".
function compareChatIds( a : string, b : string ) : number {
    const [ am = 0, as = 0 ] = a.split( '-' ).map( Number );
    const [ bm = 0, bs = 0 ] = b.split( '-' ).map( Number );
    return am !== bm ? am - bm : as - bs;
}

const GRID : Layout = { mode: 'grid', identity: null };

// A layout as the cloud sends it, or the grid for anything else.
function cleanLayout( layout : unknown ) : Layout {
    const l = layout as Partial<Layout> | null;
    if( ! l || ( l.mode !== 'grid' && l.mode !== 'speaker' && l.mode !== 'spotlight' ) ) return GRID;
    const corner = cleanCorner( l.corner );
    return { mode: l.mode, identity: l.mode === 'spotlight' && typeof l.identity === 'string' ? l.identity : null, ...( corner ? { corner } : {} ) };
}

// Where the sharer's camera sits over a screen (Layout's `corner`): each share from 0 to 1, or none.
function cleanCorner( corner : unknown ) : Corner | null {
    const c = corner as Partial<Corner> | null | undefined;
    const share = ( n : unknown ) : n is number => typeof n === 'number' && n >= 0 && n <= 1;
    return c && share( c.x ) && share( c.y ) ? { x: c.x, y: c.y } : null;
}

// A layout as the host sends it: the identity only with the spotlight, the corner where there is one.
const layoutAsked = ( mode : Layout['mode'], identity : string | null | undefined, corner : Corner | null | undefined ) => ( {
    mode, ...( mode === 'spotlight' ? { identity } : {} ), ...( corner ? { corner } : {} )
} );

// What a hello says beyond the stream, the chat and the hands; a cloud that predates them says none of it.
function helloExtras( hello : Hello ) : Pick<EasyStreamState, 'pinned' | 'layout' | 'timeoutUntil' | 'reactionsOn'> & { cost? : StreamCost } {
    return {
        pinned: hello.pinned ?? null,
        layout: cleanLayout( hello.layout ),
        timeoutUntil: typeof hello.timeout === 'number' && hello.timeout > Date.now() ? hello.timeout : null,
        reactionsOn: hello.reactions !== false,
        // Kept as it was where the hello has none: a stream that ended says no more of it, and one live says it soon.
        ...( hello.cost ? { cost: hello.cost } : {} )
    };
}

// The stream's peak since it went live, as the cloud keeps it, at least those watching now: the same on every page, one
// opened or reloaded during the stream too. A cloud before it says none, and the page then keeps the most it has seen
// itself.
function peakOf( cloud : number | undefined, watching : number, seen : number ) : number {
    return typeof cloud === 'number' ? Math.max( cloud, watching ) : Math.max( seen, watching );
}

// A length in ms as the trace says it: "1.6 s".
const secondsOf = ( ms : number ) => ( ( Number( ms ) || 0 ) / 1000 ).toFixed( 1 ) + ' s';
// A share in percent to a tenth, and `part` of `whole` so, 0 of nothing.
const tenths = ( pct : number ) => Math.round( pct * 10 ) / 10;
const shareOf = ( part : number, whole : number ) => whole > 0 ? tenths( part / whole * 100 ) : 0;

function healthOf( quality : ConnectionQuality ) : ConnectionHealth {
    switch( String( quality ) ){
        case 'excellent':
        case 'good':
            return 'good';
        case 'poor':
            return 'poor';
        case 'lost':
            return 'lost';
        default:
            return 'unknown';
    }
}

// The person a place in the room is of. A user has a place in each tab, their identity and 8 hex characters (the
// cloud's mediaIdentity()); a visitor's, a guest's on stage and an encoder's are the identity itself.
export function personOf( identity : string ) : string {
    return /^u:.+\.[0-9a-f]{8}$/.test( identity ) ? identity.slice( 0, identity.lastIndexOf( '.' ) ) : identity;
}

function roleOf( participant : Participant ) : Role {
    try {
        const meta = JSON.parse( participant.metadata || '{}' );
        if( meta.role === 'host' || meta.role === 'guest' ) return meta.role;
    } catch ( e ) {
    }
    return 'viewer';
}

// The avatar the cloud put in a person's place in the room, from their grant.
function avatarOf( participant : Participant ) : string | null {
    try {
        const avatar = JSON.parse( participant.metadata || '{}' ).avatar;
        return typeof avatar === 'string' && avatar.startsWith( 'https://' ) ? avatar : null;
    } catch ( e ) {
        return null;
    }
}

export class EasyStreamClient {
    private state : EasyStreamState = initialState;
    private readonly listeners = new Set<() => void>();
    private readonly fetch : typeof fetch;
    private readonly realtime : ( options : RealtimeOptions ) => RealtimeClient;
    private readonly random : () => number;
    // @wordplus/rtc-client once fetched (media()), and its fetch while under way.
    private lk : Media | null = null;
    private lkLoading : Promise<Media> | null = null;
    private mediaRetries = 0;

    private joined : JoinReply | null = null;
    private joinedAt = 0;
    // The chat's channel on the shared connection, whose socket a move replaces.
    private chat : Channel | null = null;
    // A socket of several streams (openChat), unless a node refused one (`single`); the stream's watch on it,
    // and the round of watching, which a disconnect or a move ends, so a late answer is left be.
    private multi = false;
    private single = false;
    private watching : { w : string, key : string } | null = null;
    private watchRound = 0;
    private room : Room | null = null;
    // A viewer's stream in chunks, in place of the room (startChunks()); until when it is watched over WebRTC instead,
    // after the chunks could not be (a shared screen on stage, the node out of reach: CHUNKS_AGAIN_MS; for good where
    // this browser cannot), and the timer that tries them again.
    private chunks : ChunkSession | null = null;
    // What it plays in chunks, told the cloud for the operators' live view (`played`, sendPlayed()): when next, at
    // what pace, the browser as last told, the stalls it last told of, and the machine's health
    private playedTimer : ReturnType<typeof setTimeout> | null = null;
    private playedEvery = PLAYED_EVERY_MS;
    private playedAt = 0;
    private playedSending = false;
    private playedClient : Promise<ChunkClient> | null = null;
    private playedClientSaid = '';
    private playedStalls = 0;
    private readonly playedHealth = new ChunkHealthWatch();
    private chunksOffUntil = 0;
    private missingChunkTracks : string[] = [];
    private checkingChunks : AbortController | null = null;
    private chunksAgain : ReturnType<typeof setTimeout> | null = null;
    // How far behind live to watch, s: as the page has it (setDelay()), and as the cloud says the stream's site set it,
    // which holds over the page's (heardDelay()). And this viewer's turn to go there, where they watch as it changes.
    private pageDelay : number | null = null;
    private toldDelay : number | null = null;
    private delayTimer : ReturnType<typeof setTimeout> | null = null;
    // How many times in a row the chunks failed without playing, how long the next try waits for it (CHUNKS_AGAIN_MS,
    // doubled each time), and whether a try came due while the page was out of sight (onSight makes it).
    private chunksUnplayed = 0;
    private chunksWait = CHUNKS_AGAIN_MS;
    private chunksDue = false;
    // Why this browser plays no chunks, said in the trace once (chunksPlayHere()).
    private chunksWhyNotSaid = false;
    // A host's window finding out how it watches (hostComes()), and a cloud that gives a host no chunks, never asked again.
    private hostComing = false;
    private chunksRefused = false;
    // The chunk player waiting on a stream live for the chat socket, since when (watchUncut()).
    private chunksUncut : { since : number | null, timer : ReturnType<typeof setInterval> } | null = null;
    // This viewer's draw, from 0 to 1, taken once: whether it is in a share of the stream's viewers told to move
    // (`chunks_move`), each step's share holding the ones before.
    private readonly chunksDraw = Math.random();
    // The server the room is on, which says whether it forwards H.265 (the mesh's)
    private seatUrl : string | undefined;
    // The room while its connect is under way: @wordplus/rtc-client says a failed join is a disconnect before the connect
    // fails, which is the connect's to answer (connectMedia).
    private joining : Room | null = null;
    // The join of the room under way, which whatever needs the room meanwhile waits for (connectMedia).
    private connectingMedia : Promise<Room | null> | null = null;
    private localTracks : LocalTrack[] = [];
    // OBS's key asked for, found sending into the room (findEncoder()).
    private findingEncoder = false;
    // Going live, or choosing OBS, under way (goLive(), useEncoder()): one at a time. Each acts on the source it found,
    // and the two crossed (Stream from OBS pressed in Go live's 3, 2, 1) left a stream live with nothing going out, OBS's
    // key stopping the camera as Go live published it, or live from the camera with the studio on OBS's steps.
    private switching : 'live' | 'encoder' | null = null;
    // A shared screen's picture and its sound, while shared (setScreenShare()).
    private screenTracks : LocalTrack[] = [];
    // The camera and microphone chosen (useDevice), for every track opened after.
    private deviceIds : { camera? : string | undefined, microphone? : string | undefined } = {};
    // The resolution and the detail the host chose (setSendQuality, setSendDetail), sent within what this host may choose:
    // Full HD in Standard until they choose, where more is allowed too, as a viewer of those counts for more.
    private wantedQuality : Resolution = '1080p';
    private wantedDetail : Detail = 'standard';
    // The most lines each camera gave where it was asked for more, by its device (cameraOpened()).
    private cameraGave = new Map<string, number>();
    // The lines the shared screen was asked for, when it was shared, and the looks at its size (givenBy()).
    private screenAsked = 0;
    private screenSince = 0;
    private screenGives : Resolution | null | undefined;
    private screenLooks : ReturnType<typeof setInterval> | null = null;
    // What this window declared as it went live, or since (`live`).
    private saidLive : Declared | null = null;
    // The site's caps in the grant (its `q` and `d`), for a host's page the cloud does not take yet (offlineHost).
    private caps : GrantCaps = {};
    private watchTimer : ReturnType<typeof setTimeout> | null = null;
    private reactionTimer : ReturnType<typeof setInterval> | null = null;
    private reactionSeq = 0;
    private stopped = false;
    // Whether the page shows the picture (the `video` option, then wantVideo()).
    private video : boolean;
    // Away from the stream (setAway): what the page asked, and whether the watch has gone for it; `recheck` while the
    // stream, no longer in the site's live list, is watched again to learn how it is.
    private awayWanted = false;
    private away = false;
    private recheck = false;
    private listTimer : ReturnType<typeof setTimeout> | null = null;
    private awayTimer : ReturnType<typeof setTimeout> | null = null;
    // The site that signed the grant, whose live list an away viewer asks.
    private site = '';
    // This person's avatar, as the grant says, for their own preview before they are in the room.
    private avatar : string | null = null;
    // A stopped picture taken up again (rejoinStalled): when it is looked at next, and the page's listener for coming
    // back into sight.
    private stallTimer : ReturnType<typeof setTimeout> | null = null;
    private onSight : ( () => void ) | null = null;
    // The page's listener for a sound of the stream that plays where the room says the browser blocked it (followSound).
    private onSound : ( ( e : Event ) => void ) | null = null;
    // The page hidden for HIDDEN_AFTER_MS, its pictures that keep coming at their smallest layer (capQuality): whether
    // it is, the wait for it, and whether the cloud says to keep them (the hello's `hidden`, and the event).
    private hidden = false;
    private hiddenTimer : ReturnType<typeof setTimeout> | null = null;
    private hiddenKept = false;
    // Every picture kept coming as in sight while the page is hidden (holdPictures()).
    private picturesHeld = false;
    private readonly handheld = handheld();
    // A picture turned off as too much for the connection: its next try, the tries that failed in a row, and the wait
    // after a try that tells it played (TOO_SLOW_KEPT_MS).
    private slowTimer : ReturnType<typeof setTimeout> | null = null;
    private slowTries = 0;
    private slowKept : ReturnType<typeof setTimeout> | null = null;
    // Sound follows picture (soundFollowsPicture): its look every SYNC_TICK_MS, whether one is running, and each
    // picture's hold as last read from its receiver's totals.
    private syncTimer : ReturnType<typeof setInterval> | null = null;
    // A viewer refused for want of credits, joining again (join); a host's page asking what the site has left.
    private joinTimer : ReturnType<typeof setTimeout> | null = null;
    // Try again can overtake an automatic retry, and a closed player can be opened again before
    // the first grant arrives. Only the current start can attach a socket or schedule another join.
    private joins = new AbortController();
    private requestingJoin = false;
    // Joins in a row that got no answer (JOIN_AGAIN_MS).
    private joinsLost = 0;
    private usageTimer : ReturnType<typeof setInterval> | null = null;
    private syncing = false;
    private pictureHolds = new WeakMap<object, { target : number, emitted : number, ms : number }>();
    private readonly readySounds = new WeakSet<Track>();
    private readonly waitingSounds = new Map<Track, () => void>();
    private readonly openingSounds = new WeakSet<HeldReceiver>();
    // How the stream plays here (playbackStats()), and the pixel density adaptive stream sizes pictures by in the room
    // joined, which a viewer's chosen quality raises (capQuality).
    private readonly playback = new PlaybackMonitor( ( stalled ) => this.set( { stalled } ) );
    // A viewer's hold on arrivals, by how its connection carries the stream (hold.ts), and this player's account of how
    // the stream plays, to the cloud (trace.ts), with what its next summary line counts (TRACE_SUMMARY_MS).
    private readonly viewerHold = new ViewerHold();
    private readonly trace = new StreamTrace( ( lines ) => this.send( 'trace', { lines } ) );
    private played : Played = { ...NOTHING_PLAYED };
    // The sound over the last SOUND_WINDOW_MS, and when it last had trouble (heard()); until when its stretching is this
    // player's moving its target (soundMoved()), and a buffer set that fills once sound comes (soundFills, ms).
    private soundWindow : Array<{ at : number, samples : number, madeUp : number, stretched : number }> = [];
    private soundBrokeAt : number | null = null;
    private soundSettlesAt = 0;
    private soundFills = 0;
    // What a host sends, in detail (sendingDetail()).
    private readonly sending = new SendingReader();
    private pixelDensity = 1;
    private screenDensity = 1;
    // The page's listener for the browser going offline and online (followNetwork).
    private onNetwork : ( () => void ) | null = null;
    // The page's listener for it going (leaveWithPage).
    private onPageGone : ( () => void ) | null = null;
    // A test stream (test.ts): the one this window sends (`testSent`) or shows, what lets it go, the look for one in the
    // window that opened this page, the tracks it shows here by their own id, each attached as the RTC client's, and the
    // browser's channel where a studio says its test runs.
    private testWords : TestWords | null = null;
    private testFeed : TestFeed | null = null;
    private testSent = false;
    private testOff : ( () => void ) | null = null;
    private testTimer : ReturnType<typeof setInterval> | null = null;
    private onTestGone : ( () => void ) | null = null;
    private testTracks = new Map<string, TestTrack>();
    private testSilent = true;

    constructor( private readonly options : EasyStreamOptions ){
        this.fetch = options.fetch ?? globalThis.fetch.bind( globalThis );
        this.realtime = options.realtime ?? realtime;
        this.random = options.random ?? Math.random;
        this.video = options.video ?? true;
        this.state = { ...this.state, canShareScreen: Boolean( options.createLocalScreenTracks ) || canShareScreen() };
        this.playback.onTooSlow = () => this.pictureTooSlow();
        this.playback.onLook = ( look ) => this.looked( look );
        this.playback.onNote = ( event ) => this.traceEvent( event );
    }

    // Something on the page shows the picture now (a player added beside a chat): video comes as it would have.
    wantVideo(){
        if( this.video ) return;
        this.video = true;
        // A test shown here has its picture already, from the studio's window.
        if( this.state.stream && this.state.status === 'ready' && ! this.testFeed ) this.onStreamState( this.state.stream, false );
    }

    // Nothing on the page shows the picture any more (the stream closed beside a Better Messages conversation): the
    // video stops coming, and a host's preview goes. What this window sends live, or a guest's on stage, goes on.
    dropVideo(){
        if( ! this.video || this.state.sentHere || this.state.onStage ) return;
        this.video = false;
        this.disconnectMedia();
        this.stopLocalTracks();
    }

    // @wordplus/rtc-client, fetched on first need and kept. A failed fetch is tried again the next time.
    private media() : Promise<Media> {
        if( this.lk ) return Promise.resolve( this.lk );

        if( ! this.lkLoading ){
            this.lkLoading = ( this.options.media ?? pageMedia )().then(
                ( lk ) => ( this.lk = lk ),
                ( e ) => {
                    this.lkLoading = null;
                    throw e;
                }
            );
        }

        return this.lkLoading;
    }

    // For React's useSyncExternalStore.
    getState = () : EasyStreamState => this.state;

    subscribe = ( listener : () => void ) : ( () => void ) => {
        this.listeners.add( listener );
        return () => { this.listeners.delete( listener ); };
    };

    private set( patch : Partial<EasyStreamState> ){
        if( this.stopped ) return;
        this.state = { ...this.state, ...patch };
        for( const listener of this.listeners ) listener();
    }

    // Joins, again too once stopped: someone a moderator put out comes back this way.
    async start(){
        this.stopped = false;
        this.followSight();
        this.followSound();
        this.followNetwork();
        this.joinsLost = 0;
        await this.join();
    }

    // Leaves everything: media, devices and the chat socket.
    stop(){
        this.joins.abort();
        this.requestingJoin = false;
        if( ! this.stopped ) this.summarize( true );
        this.trace.stop();
        // A test this window sends ends with it, and one it shows lets go of it.
        if( this.testSent && this.testFeed?.endedAt === null ){
            this.testFeed.end();
            this.sayTest( 'off' );
        }
        this.closeTest();
        this.stopTestLook();
        this.testWords?.close();
        this.testWords = null;
        if( this.chunksAgain ) clearTimeout( this.chunksAgain );
        if( this.refusedTimer ) clearTimeout( this.refusedTimer );
        this.refusedTimer = null;
        this.chunksAgain = null;
        if( this.delayTimer ) clearTimeout( this.delayTimer );
        this.delayTimer = null;
        this.chunksDue = false;
        this.disconnectMedia();
        this.sentWatch?.();
        this.sentWatch = null;
        for( const timer of this.tallTimers ) clearInterval( timer );
        this.tallTimers.clear();
        this.stopLocalTracks();
        this.stopScreenTracks();
        this.closeChat();
        this.stopList();
        if( this.awayTimer ) clearTimeout( this.awayTimer );
        this.awayTimer = null;
        this.away = false;
        this.recheck = false;
        if( this.watchTimer ) clearTimeout( this.watchTimer );
        if( this.reactionTimer ) clearInterval( this.reactionTimer );
        if( this.joinTimer ) clearTimeout( this.joinTimer );
        if( this.usageTimer ) clearInterval( this.usageTimer );
        this.joinTimer = this.usageTimer = null;
        if( this.onSight ) globalThis.document?.removeEventListener( 'visibilitychange', this.onSight );
        this.onSight = null;
        if( this.onSound ) globalThis.document?.removeEventListener( 'playing', this.onSound, true );
        this.onSound = null;
        this.unhide();
        if( this.onNetwork ){
            globalThis.removeEventListener?.( 'online', this.onNetwork );
            globalThis.removeEventListener?.( 'offline', this.onNetwork );
        }
        this.onNetwork = null;
        if( this.onPageGone ) globalThis.removeEventListener?.( 'pagehide', this.onPageGone );
        this.onPageGone = null;
        this.forgetSlow();
        this.stopped = true;
    }

    // How the stream plays in this browser, to debug it (playback.ts): what arrives and how, and the session so far.
    playbackStats() : PlaybackStats {
        return this.playback.snapshot();
    }

    // What this window sends, in detail, to debug it (sending.ts): each picture layer by layer, the sound, and the way
    // out. Null while it sends nothing. Rates come from two reads, so the first read's are 0.
    async sendingDetail() : Promise<SendingStats | null> {
        const room = this.room;
        return room ? this.sending.read( room ) : null;
    }

    // The layers the sender of a picture that arrives sends, the best first: what a viewer may choose from (setQuality).
    // None for a picture of this window's own, or one not arriving. In chunks, a camera's sizes as its layers
    // (chunkLayers), once its master playlist is read.
    pictureLayers( track : Track | null | undefined ) : PictureLayer[] {
        if( ! track ) return [];
        if( ( track as unknown ) instanceof ChunkTrack ) return chunkLayers( ( track as unknown as ChunkTrack ).variants );
        for( const participant of this.room?.remoteParticipants.values() ?? [] ){
            for( const publication of participant.trackPublications.values() ){
                if( publication.track === track ) return layersOf( publication );
            }
        }
        return [];
    }

    // Away from the stream: nothing on the page shows it (a Better Messages conversation whose stream was closed),
    // and a viewer there isn't one of those watching it. While it is live, its watch goes (so it isn't counted), and
    // the site's live list says how many watch, every LIST_EVERY_MS while the page is in sight; one no longer listed is
    // watched again, whose hello says how it is. Before and after it, and for its hosts and guests, who aren't counted,
    // the watch stays, so going live is heard at once. `false`: the page shows it again.
    setAway( away : boolean ){
        if( away === this.awayWanted ) return;
        this.awayWanted = away;
        this.settleAway();
    }

    private wantsAway() : boolean {
        return this.awayWanted && ! this.recheck && ! this.stopped && this.joined !== null && this.state.status === 'ready'
            && this.state.you?.role === 'viewer' && ! this.state.onStage && this.state.stream?.state === 'live';
    }

    // Back at once; away after AWAY_AFTER_MS, which a page opening the stream as it goes live takes to show it.
    private settleAway(){
        if( ! this.wantsAway() ){
            if( this.awayTimer ) clearTimeout( this.awayTimer );
            this.awayTimer = null;
            if( ! this.away ) return;
            this.away = false;
            this.stopList();
            this.openChat();
            return;
        }

        if( this.away || this.awayTimer ) return;
        this.awayTimer = setTimeout( () => {
            this.awayTimer = null;
            if( this.away || ! this.wantsAway() ) return;
            this.away = true;
            this.closeChat();
            // Its own watch, counted until now, goes from the count it shows.
            this.set( { chatConnected: false, viewers: Math.max( 0, this.state.viewers - 1 ) } );
            this.askListIn( LIST_EVERY_MS );
        }, AWAY_AFTER_MS );
    }

    private askListIn( ms : number ){
        this.stopList();
        this.listTimer = setTimeout( () => void this.askList(), ms );
    }

    private stopList(){
        if( this.listTimer ) clearTimeout( this.listTimer );
        this.listTimer = null;
    }

    private async askList(){
        this.listTimer = null;
        if( ! this.away ) return;
        if( typeof document !== 'undefined' && document.hidden ){
            this.askListIn( LIST_HIDDEN_MS );
            return;
        }

        let live : LiveStream[] | null = null;
        try {
            const response = await this.fetch( this.options.cloud.replace( /\/$/, '' ) + LIVE_PATH + '?site=' + encodeURIComponent( this.site ), { credentials: 'omit' } );
            const body = await response.json() as { ok? : boolean, live? : LiveStream[] };
            if( body?.ok && Array.isArray( body.live ) ) live = body.live;
        } catch ( e ) {
            // Asked again in a while.
        }
        if( ! this.away ) return;

        const listed = live?.find( ( s ) => s.id === this.state.stream?.id );
        if( listed ){
            this.set( { viewers: Number( listed.viewers ) || 0 } );
        } else if( live ){
            // Ended, most likely: watched again until its hello.
            this.recheck = true;
            this.settleAway();
            return;
        }
        this.askListIn( LIST_EVERY_MS );
    }

    // Joining

    private async grant( fresh : boolean, signal? : AbortSignal ) : Promise<string> {
        const source = this.options.grant;
        if( typeof source === 'string' ){
            if( fresh ) throw new Error( 'expired' );
            return source;
        }
        return source( signal );
    }

    private async requestSeats( session : AbortSignal, retried = false ) : Promise<JoinReply> {
        let token : string;
        try {
            token = await this.grant( retried, session );
        } catch ( e ) {
            // Its request to the site lost, which each browser words its own way.
            if( e instanceof TypeError ) throw new Error( 'server' );
            throw new Error( e instanceof Error && e.message ? e.message : 'no_grant' );
        }
        if( session.aborted ) throw new Error( 'stopped' );
        this.site = issuerOf( token ) || this.site;
        this.avatar = avatarIn( token );
        this.caps = capsIn( token );

        // `chunks`: this player watches in chunks where the cloud cuts the stream, which it then cuts once asked (a stream
        // whose viewers all watch over WebRTC is never cut): only where the page wants them and this browser plays them.
        const chunks = this.options.chunks !== false && this.chunksPlayHere();
        let body : JoinReply | JoinFailure;
        const request = new AbortController();
        const abort = () => request.abort();
        session.addEventListener( 'abort', abort, { once: true } );
        const timer = setTimeout( abort, JOIN_ANSWER_MS );
        try {
            const res = await this.fetch( this.options.cloud.replace( /\/$/, '' ) + JOIN_PATH, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify( { grant: token, ...( chunks ? { chunks: true, chunks_player: CHUNKS.player } : {} ) } ),
                signal: request.signal
            } );
            body = await res.json();
        } catch ( e ) {
            throw new Error( 'server' );
        } finally {
            clearTimeout( timer );
            session.removeEventListener( 'abort', abort );
        }

        if( session.aborted ) throw new Error( 'stopped' );
        if( request.signal.aborted || ! body || typeof body.ok !== 'boolean' ) throw new Error( 'server' );
        if( body.ok ) return body;

        // A grant fetched afresh may succeed where a stale one failed.
        if( body.error === 'expired' && ! retried && typeof this.options.grant === 'function' ) return this.requestSeats( session, true );

        throw new Error( body.error );
    }

    private async join(){
        this.joins.abort();
        this.joins = new AbortController();
        const session = this.joins.signal;
        this.requestingJoin = true;
        if( this.joinTimer ) clearTimeout( this.joinTimer );
        this.joinTimer = null;
        // Asked again behind a page that says it failed: it says so until there is an answer.
        if( this.joinsLost < JOIN_TRIES ) this.set( { status: 'joining', error: null } );

        let reply : JoinReply;
        try {
            reply = await this.requestSeats( session );
            if( session.aborted ) return;
        } catch ( e ) {
            if( session.aborted ) return;
            const error = ( e as Error ).message;
            const host = this.options.offlineHost;
            if( host && UNCONNECTED.has( error ) ){
                // The host here, under the page's name for them, to set up the preview: the best quality a host
                // sends and the most they may choose, as the cloud would give them from the grant's caps, and no
                // chat, stage or socket, which only the cloud has.
                const { q, d } = this.caps;
                const allowed = { quality: q ?? '2160p', detail: d ?? 'high' } as const;
                this.set( { status: 'unconnected', error, you: { identity: TEST_IDENTITY, role: 'host', name: host.name, chat: 'read', mod: true, stage: false, quality: q === '720p' ? '720p' : '1080p', allowed } } );
                this.set( this.sendQualities() );
                if( this.video ) this.media().catch( () => {} );
                // The stream's page opened from the studio: the studio's test of it, while it runs.
                this.followTest();
                return;
            }
            if( error === 'server' ){
                const wait = Math.min( JOIN_AGAIN_MAX_MS, JOIN_AGAIN_MS * 2 ** this.joinsLost++ );
                if( this.joinsLost >= JOIN_TRIES ) this.set( { status: 'error', error } );
                if( ! this.stopped ) this.joinTimer = setTimeout( () => { if( ! this.stopped ) void this.join(); }, wait * ( 1 + this.random() ) );
                return;
            }
            this.joinsLost = 0;
            this.set( { status: 'error', error } );
            // The site's streams take no new viewers now: asked again in a while, so the page comes in once they do.
            if( error === 'no_hours' && ! this.stopped ){
                this.joinTimer = setTimeout( () => { if( ! this.stopped ) void this.join(); }, NO_HOURS_RETRY_MS + this.random() * LIVE_JITTER_MS );
            }
            return;
        } finally {
            if( ! session.aborted ) this.requestingJoin = false;
        }

        if( this.joinsLost >= JOIN_TRIES ) this.set( { status: 'joining', error: null } );
        this.joinsLost = 0;
        this.joined = reply;
        this.joinedAt = Date.now();
        // A live stream's own choice, which this page takes in place of its own, the setters' refusal while live
        // aside: what it sends and declares again (`live`, `ingest`) is what the stream goes out with. Within what the
        // host may choose (sendQualities()), and theirs to change once the stream is over.
        // Not what this window declared itself, held to what its camera gives: what its host chose stays, for a larger
        // screen shared after. After a reload too, from what the tab kept.
        const chosen = chosenOf( reply.you );
        const kept = chosen && ! this.saidLive ? this.sentBefore( reply.stream.id ) : null;
        if( kept?.said && kept.chose ){
            this.saidLive = kept.said;
            this.wantedQuality = kept.chose.q;
            this.wantedDetail = kept.chose.d;
        }
        if( chosen && ! ( this.saidLive?.q === chosen.quality && this.saidLive.d === chosen.detail ) ){
            this.wantedQuality = chosen.quality;
            this.wantedDetail = chosen.detail;
        }
        const sends = this.sendQualities();
        // Live with nothing on here yet: what the stream goes out with, until a picture gives more (followGiven()).
        if( chosen && this.pictures().length === 0 ) sends.sendQuality = lower( sends.sendQuality, chosen.quality );
        this.set( { stream: reply.stream, you: reply.you, audience: reply.audience ?? null, usage: reply.usage ?? null, ...sends, ...( kept?.lowered ? { lowered: kept.lowered } : {} ) } );
        if( session.aborted ) return;
        this.heardDelay( reply.stream.delay );
        // The cloud asks WordPlus Cloud for the check alone: a site that has not streamed for a while has no price in its join.
        if( reply.you.role === 'host' ){
            this.watchUsage();
            if( reply.usage === null && reply.you.cost !== false ) void this.askUsage();
        }
        // Video coming (onStreamState): its part fetched now, beside the chat socket, whose hello took about 0.5 s more.
        // A viewer who watches in chunks needs none of it.
        if( this.video && ( ( reply.stream.state === 'live' && ! this.chunksUsable() ) || reply.you.role !== 'viewer' ) ) this.media().catch( () => {} );
        // A camera turned on before the join answered had no one to show it as: it shows now.
        if( this.localTracks.length > 0 ) this.refreshTiles();
        this.openChat();
    }

    // A host's page asks what the site has left every USAGE_EVERY_MS (the check, with the page's grant), so the studio
    // says when new viewers can't join, and when they can again.
    private watchUsage(){
        if( this.usageTimer ) return;
        this.usageTimer = setInterval( () => {
            if( this.stopped || typeof document !== 'undefined' && document.hidden ) return;
            void this.askUsage();
        }, USAGE_EVERY_MS );
    }

    private async askUsage(){
        try {
            const token = await this.grant( false );
            const res = await this.fetch( this.options.cloud.replace( /\/$/, '' ) + CHECK_PATH, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify( { grant: token } )
            } );
            const body = await res.json() as { ok? : boolean, usage? : Usage | null };
            if( body?.ok && ! this.stopped ) this.set( { usage: body.usage ?? null } );
        } catch ( e ) {
            // Asked again in a while.
        }
    }

    // What a host sends and the most they may choose, from the join: the socket's hello, which replaces `you`, doesn't
    // carry it. What they chose is kept within it, and from OBS (`encoder`) within encoderMost(), their own choice there
    // again for the camera once they leave it. And no more than the camera and the screen that are on give (`gives`),
    // the choice there again as a larger one is on.
    private sendQualities( encoder = this.state.encoder !== null ) : Pick<EasyStreamState, 'sendQuality' | 'sendDetail' | 'chosenQuality' | 'gives' | 'allowed' | 'topQuality'> {
        const you = this.seat();
        const allowed = allowedOf( you );
        const within = this.chosen();
        const gives = encoder ? null : this.picturesGive();
        const sendQuality = encoder ? lower( within, this.encoderMost() ) : gives ? lower( within, gives ) : within;
        const sendDetail : Detail = allowed.detail === 'high' ? this.wantedDetail : 'standard';
        return { allowed: saidAllowed( you ), topQuality: allowed.quality === '720p' ? '720p' : '1080p', sendQuality, sendDetail, chosenQuality: within, gives };
    }

    private seat() : You | null {
        return this.joined?.you ?? ( this.state.status === 'unconnected' ? this.state.you : null );
    }

    // The resolution chosen within what this person may choose, whatever the camera and the screen give.
    private chosen() : Resolution {
        return lower( this.wantedQuality, allowedOf( this.seat() ).quality );
    }

    // What the camera and the screen that are on give at most (EasyStreamState.gives), a camera turned off again too while
    // nothing else is on. A screen whose size is not its own yet, just shared or asked for another, gives what it did
    // before, and counts for nothing where that is not known.
    private picturesGive() : Resolution | null {
        if( ! this.lk ) return null;
        const pictures = this.pictures();
        const on = pictures.filter( ( t ) => ! t.isMuted );
        const each = ( on.length > 0 ? on : pictures ).flatMap( ( t ) => {
            if( ! this.isScreen( t ) ) return [ this.givenBy( t ) ];
            if( Date.now() - this.screenSince >= SCREEN_SETTLES_MS ) this.screenGives = this.givenBy( t );
            return this.screenGives === undefined ? [] : [ this.screenGives ];
        } );
        return each.length === 0 || each.includes( null ) ? null : ( each as Resolution[] ).reduce( higher );
    }

    private isScreen( track : LocalVideoTrack ) : boolean {
        return track.source === this.lk!.Track.Source.ScreenShare;
    }

    // The most one of them gives, null where that cannot be told.
    // - A camera: what its browser says it is able to (getCapabilities()), as wide as it is tall in 16 by 9, and no more
    //   than it gave where it was asked for more (cameraOpened()), as some say more than they give at 30 frames a second.
    // - A screen: a browser says the size of the display of a tab and a window too (Chrome 158: 2560 by 1440 for a tab of
    //   1700 by 857, 2026-12-23). So one smaller than it was asked for in both directions is all there is of it, and any
    //   other is as large, in its shape, as its display takes. 1080p at least, as the text on a small one needs the bits.
    private givenBy( track : LocalVideoTrack ) : Resolution | null {
        const screen = this.isScreen( track );
        const { settings, most } = sizesOf( screen ? track.mediaStreamTrack : sourceTrack( track ) );
        if( screen ){
            const { width, height } = settings;
            if( ! width || ! height ) return null;
            const whole = width * 1.02 < this.screenAsked * 16 / 9 && height * 1.02 < this.screenAsked;
            if( ! whole && ( ! most.width || ! most.height ) ) return null;
            const larger = whole ? 1 : Math.max( 1, Math.min( most.width / width, most.height / height ) );
            return higher( '1080p', holding( width * larger, height * larger ) );
        }
        const gave = this.cameraGave.get( settings.deviceId ) ?? Infinity;
        const able = Math.min( most.width, most.height, Math.max( most.width, most.height ) * 9 / 16 ) || Infinity;
        const lines = Math.min( gave, able );
        return lines === Infinity ? null : holding( lines * 16 / 9, lines );
    }

    // A camera opened, or opened again at another size: fewer lines than it was asked for is all it gives.
    private cameraOpened(){
        const track = this.localTrack( 'video' ) as LocalVideoTrack | undefined;
        if( ! track ) return;
        const { width, height, deviceId } = sizesOf( sourceTrack( track ) ).settings;
        const lines = Math.min( width, height );
        if( ! lines ) return;
        if( lines * 1.02 < LINES[ this.asksFor() ] ) this.cameraGave.set( deviceId, lines );
        else if( lines > ( this.cameraGave.get( deviceId ) ?? Infinity ) ) this.cameraGave.delete( deviceId );
    }

    // The camera and the screen that are on changed, or the screen its size: what goes out follows what they give. Live,
    // it only rises, as what the stream is declared with does, and is declared again: a host live from a camera of Full
    // HD who shares a larger screen sends it as they chose, and its viewers count for it while it is out, as the cloud
    // goes by the size the mesh measures. Answers whether it rose while live.
    private followGiven() : boolean {
        if( this.state.encoder ) return false;
        const next = this.sendQualities( false );
        const { sendQuality, gives } = this.state;
        if( this.live() ){
            // no picture held here: nothing known of one, and the stream stays as it is
            if( ! this.lk || this.pictures().length === 0 || LINES[ next.sendQuality ] <= LINES[ sendQuality ] ) return false;
        } else if( next.sendQuality === sendQuality && next.gives === gives ) return false;
        this.set( next );
        if( ! this.live() ) return false;
        const said = this.declared();
        if( this.state.you?.role === 'host' && said.q !== this.saidLive?.q ){
            this.saidLive = said;
            void this.ack( 'live', said );
            if( this.state.sentHere ) this.rememberSending();
        }
        return true;
    }

    // Another camera in the place of the one open: what goes out follows what it gives. One that gives more than the one
    // out before it goes on that one's sizes and bits until they are set for its own.
    private async cameraChanged(){
        this.cameraOpened();
        const rose = this.followGiven();
        const track = this.localTrack( 'video' ) as LocalVideoTrack | undefined;
        if( ! rose || ! track?.sender || ! this.codecChoice ) return;
        const codecs = await this.codecChoice;
        await this.holdTall( codecs );
        await this.fitCamera( track, codecs ).catch( () => {} );
    }

    // The size of a shared screen, looked at until it is no longer shared: Chrome gives a tab's own some 1.5 s after it
    // is shared, and a window's changes as it is resized.
    private lookAtScreen(){
        if( this.screenLooks ) clearInterval( this.screenLooks );
        this.screenSince = Date.now();
        this.screenLooks = setInterval( () => {
            if( this.screenTracks.length > 0 && ! this.stopped ) return this.followGiven();
            clearInterval( this.screenLooks! );
            this.screenLooks = null;
        }, SCREEN_FIT_MS );
    }

    // New tokens for the same person, for a socket or a room whose token ran out.
    private async renewSeats() : Promise<boolean> {
        const session = this.joins.signal;
        try {
            const reply = await this.requestSeats( session );
            if( session.aborted ) return false;
            this.joined = reply;
            this.joinedAt = Date.now();
            return true;
        } catch ( e ) {
            if( ! session.aborted ) this.set( { error: ( e as Error ).message } );
            return false;
        }
    }

    // The chat socket

    // The chat socket is one of two kinds:
    // - one for every stream the browser shows, where the cloud says it can (the join's `chat.multi`): every tab
    //   shares it (the connector's `share`), each watching its stream on it with a `watch`, whose reply is the
    //   hello. Its requests name the watch, and its events say whom they are for, which this tab picks out (forUs);
    // - one for this stream alone, its token in the handshake and its hello sent once it connects.
    private openChat(){
        if( ! this.joined ) return;

        const chat = this.joined.chat;

        this.closeChat();
        this.multi = chat.multi === true && ! this.single;
        const client = this.realtime( {
            // The cloud names the realtime server (ws.wordplus.cloud), which may not be where it joined.
            server: new URL( chat.url ?? this.options.cloud ).origin,
            path: chat.path,
            worker: this.options.worker
        } );

        this.chat = this.multi ? client.attach( {
            namespace: chat.namespace,
            share: CHAT_SHARE,
            auth: () => ( { m: 1 } ),
            // A move's new socket takes over once the stream is watched there, and its hello is merged in (takeOver).
            ready: ( next ) => this.watchOn( next ),
            moved: ( reply ) => this.watched( reply as WatchAnswer, true )
        } ) : client.attach( {
            namespace: chat.namespace,
            // The latest seats' token, at every connect in the page and at the attach in the worker: new seats
            // (renewSeats) come with a new attach.
            auth: () => ( { t: this.joined?.chat.token ?? chat.token } ),
            // A move's new socket takes over once its hello has come, and that hello is merged in (takeOver).
            ready: ( next ) => new Promise<Hello>( ( resolve ) => next.once( 'hello', resolve ) ),
            moved: ( hello ) => this.takeOver( hello as Hello )
        } );
        this.listen( this.chat );
    }

    // Leaves the chat. On a socket of several streams the stream's watch goes first, so the socket stays with the
    // others the browser shows: by the channel's farewell (parted), else said here.
    private closeChat(){
        const chat = this.chat;
        if( ! chat ) return;

        if( this.watching && ! hasFarewell( chat ) ) chat.emit( 'unwatch', { w: this.watching.w } );
        this.watching = null;
        this.watchRound++;
        chat.close();
        this.chat = null;
    }

    // The stream watched on a socket of several: the channel's socket, or a move's new one.
    private watchOn( on : { timeout( ms : number ) : { emitWithAck( event : string, ...args : unknown[] ) : Promise<any> } } ) : Promise<WatchAnswer> {
        return on.timeout( 8000 ).emitWithAck( 'watch', { t: this.joined?.chat.token } )
            .catch( () => ( { ok: false, error: 'timeout' } as WatchAnswer ) );
    }

    // At each connect of a socket of several streams.
    private async watchChat(){
        const chat = this.chat;
        if( ! chat ) return;

        const round = ++this.watchRound;
        const reply = await this.watchOn( chat );

        // Answered on a socket that went since, or after a move watched the stream on its own.
        if( this.chat !== chat || round !== this.watchRound ) return;
        this.watched( reply, false );
    }

    // A watch's answer: the stream's hello, taken in as at a connect, or merged in after a move.
    private watched( reply : WatchAnswer, moved : boolean ){
        if( moved ) this.watchRound++;

        if( ! reply.ok ){
            this.watching = null;
            this.parted();
            this.watchFailed( reply.error );
            return;
        }

        this.watching = { w: reply.w, key: reply.key };
        this.parted();
        if( moved ) this.takeOver( reply.hello );
        else this.greet( reply.hello );
    }

    // What the connector sends on the shared socket should this tab leave it while others stay (its farewell, since
    // 2.3.0): the stream's unwatch, however the tab goes, closed or gone, so its watch isn't counted on.
    private parted(){
        const chat = this.chat;
        if( ! chat || ! hasFarewell( chat ) ) return;
        if( this.watching ) chat.farewell( 'unwatch', { w: this.watching.w } );
        else chat.farewell();
    }

    private watchFailed( error : string ){
        const chat = this.chat;
        if( ! chat ) return;

        if( error === 'banned' ){
            this.set( { status: 'error', error: 'banned' } );
            this.stop();
            return;
        }

        // A chat token that ran out: new seats, then the stream watched again on the same socket.
        if( error === 'bad_token' ){
            void this.renewSeats().then( ( ok ) => { if( ok && this.chat === chat ) void this.watchChat(); } );
            return;
        }

        // Anything else (no answer in time, a socket that was closing): again in a moment, if nothing has since.
        setTimeout( () => {
            if( this.chat === chat && chat.connected && ! this.watching ) void this.watchChat();
        }, WATCH_AGAIN_MS );
    }

    // Whether an event on a socket of several streams is for this tab: for its stream, for its moderators when
    // it is one, or for this person in it.
    private forUs( to : unknown ) : boolean {
        const watching = this.watching;
        if( ! watching || typeof to !== 'string' ) return false;
        if( to === watching.key ) return true;
        if( to === watching.key + '/mods' ) return this.state.you?.mod === true;
        return to === watching.key + '/' + this.state.you?.identity;
    }

    // The stream as a socket found it: its hello.
    private greet( hello : Hello ){
        this.set( {
            status: 'ready',
            chatConnected: true,
            stream: hello.stream,
            you: hello.you,
            viewers: hello.viewers,
            slow: hello.slow,
            chat: hello.history,
            hands: hello.hands,
            ...helloExtras( hello )
        } );
        this.keepHidden( hello.hidden );
        this.heardDelay( hello.stream.delay );
        if( this.live() ) this.count( { peak: peakOf( hello.peak, hello.viewers, this.state.tally.peak ) } );
        this.onStreamState( hello.stream, false );
        this.recheck = false;
        this.settleAway();
    }

    // The chat's events. The channel passes on the current socket's only: a move's new socket hears the
    // room before it takes over, and the old one after. On a socket of several streams each event says
    // last whom it is for, and only this tab's are taken.
    private listen( channel : Channel ){
        const on = ( event : string, handler : ( ...args : any[] ) => void ) => {
            channel.on( event, ( ...args : any[] ) => {
                if( this.chat !== channel ) return;
                if( this.multi && ! SOCKET_EVENTS.includes( event ) && ! this.forUs( args.pop() ) ) return;
                handler( ...args );
            } );
        };

        on( 'hello', ( hello : Hello ) => this.greet( hello ) );
        on( 'connect', () => { if( this.multi ) void this.watchChat(); } );

        on( 'state', ( stream : StreamState ) => {
            const wasLive = this.state.stream?.state === 'live';
            this.set( { stream } );
            this.heardDelay( stream.delay );
            if( stream.state === 'live' && ! wasLive ) this.startTally();
            this.onStreamState( stream, true );
            this.settleAway();
        } );

        // Once, should the same message come twice around a move.
        on( 'chat', ( message : ChatMessage ) => {
            if( this.state.chat.some( ( m ) => m.id === message.id ) ) return;
            this.set( { chat: [ ...this.state.chat, message ].slice( -CHAT_KEPT ) } );
            if( this.live() ) this.count( { messages: this.state.tally.messages + 1 } );
        } );

        on( 'chat_deleted', ( p : { id : string } ) => {
            this.set( { chat: this.state.chat.filter( ( m ) => m.id !== p.id ) } );
        } );

        on( 'reactions', ( counts : Partial<Record<Reaction, number>> ) => {
            this.addReactions( counts );
            const n = Object.values( counts ).reduce<number>( ( sum, c ) => sum + ( Number( c ) || 0 ), 0 );
            if( this.live() ) this.count( { reactions: this.state.tally.reactions + n } );
        } );
        on( 'delay', ( p : { seconds? : unknown } ) => this.heardDelay( p?.seconds ) );
        on( 'hidden', ( p : { pictures : HiddenPictures } ) => this.keepHidden( p?.pictures ) );
        on( 'chunks_move', ( p : { origin? : unknown, share? : unknown } ) => this.chunksMove( p ) );
        on( 'viewers', ( p : { n : number, peak? : number } ) => {
            this.set( { viewers: p.n } );
            if( this.live() ) this.count( { peak: peakOf( p.peak, p.n, this.state.tally.peak ) } );
        } );
        on( 'cost', ( cost : StreamCost ) => { if( this.live() ) this.set( { cost } ); } );
        on( 'slow', ( p : { seconds : number } ) => this.set( { slow: p.seconds } ) );
        on( 'hands', ( hands : Hand[] ) => this.set( { hands } ) );
        on( 'encoder_refused', ( p : EncoderRefused ) => { if( this.state.encoder ) this.set( { encoder: { ...this.state.encoder, coming: false, refused: this.refusedNow( p ) } } ); } );
        on( 'encoder_coming', () => this.encoderComes() );
        on( 'invited', () => this.set( { invited: true, handRaised: false } ) );
        on( 'unstaged', () => { this.backToWatching(); } );
        on( 'pinned', ( p : { message : ChatMessage | null } ) => this.set( { pinned: p.message ?? null } ) );
        on( 'layout', ( layout : Layout ) => this.set( { layout: cleanLayout( layout ) } ) );
        on( 'timeout', ( p : { until : number } ) => this.set( { timeoutUntil: Number( p.until ) || null } ) );
        on( 'reacting', ( p : { on : boolean } ) => this.set( { reactionsOn: p.on !== false } ) );

        // The host muted your microphone on stage: it goes off, and the player says why.
        on( 'muted', () => {
            if( ! this.state.onStage || ! this.state.devices.microphone ) return;
            this.set( { mutedByHost: Date.now() } );
            void this.setMicrophone( false );
        } );

        on( 'banned', () => {
            this.set( { status: 'error', error: 'banned' } );
            this.stop();
        } );

        // Put out by a moderator, free to come back: the player offers to join again.
        on( 'kicked', () => {
            this.set( { status: 'error', error: 'kicked' } );
            this.stop();
        } );

        // A moderator cleared the chat: its messages and the pinned one are gone for everyone.
        on( 'cleared', () => this.set( { chat: [], pinned: null } ) );

        on( 'disconnect', ( reason : string ) => {
            this.set( { chatConnected: false } );
            if( ! this.multi ) return;

            // The stream's watch went with the socket; the next connect watches it again.
            this.watching = null;
            this.watchRound++;
            this.parted();
            // The cloud closes a socket of several streams that watched nothing for a while: one still wanted
            // connects again.
            if( reason === 'io server disconnect' ) channel.connect();
        } );

        on( 'connect_error', ( e : Error ) => {
            if( e.message !== 'bad_token' ) return;

            // A node from before sockets of several streams, met during an update of the cloud: this stream
            // goes on a socket of its own.
            if( this.multi ){
                this.single = true;
                this.openChat();
                return;
            }

            // A chat token that ran out: new seats, then a new connection.
            this.closeChat();
            void this.renewSeats().then( ( ok ) => { if( ok && ! this.away ) this.openChat(); } );
        } );
    }

    // A move's new socket took over (the connector's move). Its hello is the room as it was when that socket
    // joined, and the old socket went on delivering until the switch, so the two are merged: the hello's
    // history, then any message the old socket brought after it (chat ids are Redis stream ids, in order);
    // the later of the two states of the stream (stateTime); the counts and the queue as the hello has
    // them. Nothing was missed, so there is nothing to catch up on.
    private takeOver( hello : Hello ){
        const last = hello.history[ hello.history.length - 1 ]?.id ?? null;
        const later = this.state.chat.filter( ( m ) => last === null || compareChatIds( m.id, last ) > 0 );
        const before = this.state.stream;
        const stream = before && stateTime( before ) > stateTime( hello.stream ) ? before : hello.stream;

        this.set( {
            status: 'ready',
            chatConnected: true,
            stream,
            you: hello.you,
            viewers: hello.viewers,
            slow: hello.slow,
            chat: [ ...hello.history, ...later ].slice( -CHAT_KEPT ),
            hands: hello.hands,
            ...helloExtras( hello )
        } );
        this.keepHidden( hello.hidden );
        this.heardDelay( hello.stream.delay );

        if( stream.state !== before?.state ) this.onStreamState( stream, true );
    }

    // A request about the stream, answered; on a socket of several, it names the stream's watch.
    private ack( event : string, payload : object = {} ) : Promise<Ack> {
        const chat = this.chat;
        if( ! chat || ( this.multi && ! this.watching ) ) return Promise.resolve( { ok: false, error: 'offline' } );
        return chat.timeout( 8000 ).emitWithAck( event, this.addressed( payload ) ).catch( () => ( { ok: false, error: 'timeout' } as Ack ) );
    }

    // One that needs no answer.
    private send( event : string, payload : object ){
        if( this.multi && ! this.watching ) return;
        this.chat?.emit( event, this.addressed( payload ) );
    }

    private addressed( payload : object ) : object {
        return this.multi && this.watching ? { ...payload, w: this.watching.w } : payload;
    }

    // What a change of the stream's state means here. `changed`: it changed while we were here, as
    // opposed to how we found it.
    private onStreamState( stream : StreamState, changed : boolean ){
        const you = this.state.you;
        if( ! you ) return;

        if( this.video ){
            // Video is coming: everyone watches a live stream, and a host previews before going live. Fetched
            // now, while the rest of the page settles. A viewer who watches in chunks needs none of it.
            if( ( stream.state === 'live' && ! this.chunksUsable() ) || you.role !== 'viewer' ) this.media().catch( () => {} );

            if( stream.state === 'live' && you.role === 'viewer' && ! this.state.onStage && ! this.room && ! this.chunks ){
                this.watch( changed ? this.random() * LIVE_JITTER_MS : 0 );
            }

            // A host who comes to a stream already live (a reload, another tab, the stream's page beside the studio)
            // sees it, OBS's picture included, and their camera goes out once they turn it on. Their place in the
            // room is this tab's own, so another window of theirs stays live. A window that was sending it before a
            // reload sends again what it sent: its camera and microphone. So does a window of theirs open as the
            // stream goes live from another one, which waited for the host's picture until a reload while only a
            // window coming to it live joined. The window going live is in the room by then.
            if( stream.state === 'live' && you.role === 'host' && ! this.room && ! this.chunks ) void this.hostComes();
        }

        if( stream.state === 'ended' ){
            // Found ended, as a page opened after the end finds it (the chat's hello comes after the join's answer,
            // which already let a host turn the camera on): a preview opened meanwhile is no stream's, and stays. What
            // went out live, or a room joined, goes, as when it ends while here.
            if( ! changed && ! this.room && ! this.chunks && ! this.joining && ! this.state.sentHere && ! this.state.onStage ){
                this.set( { invited: false, handRaised: false } );
                return;
            }

            this.disconnectMedia();
            this.stopLocalTracks();
            this.stopScreenTracks();
            this.forgetSending();
            this.set( { onStage: false, invited: false, handRaised: false, screenSharing: false, sentHere: false } );
        }
    }

    // What this window sends while live, kept for the tab (sessionStorage) so a reload sends it again: its camera and
    // microphone, the resolution and detail its host chose, what it declared of them and what this computer was brought
    // down to.
    private sendingKey( id = this.state.stream?.id ) : string | null {
        return id ? 'estream-sending:' + id : null;
    }

    private rememberSending(){
        const key = this.sendingKey();
        if( ! key ) return;
        try {
            const { devices: { camera, microphone }, lowered } = this.state;
            const chose = { q: this.wantedQuality, d: this.wantedDetail };
            globalThis.sessionStorage?.setItem( key, JSON.stringify( { camera, microphone, chose, said: this.saidLive, lowered } satisfies Sending ) );
        } catch ( e ) {
            // Storage off: a reload then starts with everything off.
        }
    }

    private forgetSending(){
        const key = this.sendingKey();
        if( ! key ) return;
        try {
            globalThis.sessionStorage?.removeItem( key );
        } catch ( e ) {
        }
    }

    // What this window sent before a reload (rememberSending()), or null.
    private sentBefore( stream? : string ) : Partial<Sending> | null {
        const key = this.sendingKey( stream );
        try {
            const saved = key ? globalThis.sessionStorage?.getItem( key ) : null;
            return saved ? JSON.parse( saved ) : null;
        } catch ( e ) {
            return null;
        }
    }

    // After a reload while live: the camera and microphone this window sent, on again and sent.
    private async resume(){
        const was = this.sentBefore();
        if( ! was || ( ! was.camera && ! was.microphone ) || ! this.live() || this.localTracks.length > 0 ) return;

        try {
            await this.openDevices( Boolean( was.camera ), Boolean( was.microphone ) );
        } catch ( e ) {
            // No permission any more: the host turns them on again.
            return;
        }
        await this.sendHere();
    }

    // Media

    private watch( delayMs : number ){
        if( this.watchTimer ) clearTimeout( this.watchTimer );
        this.watchTimer = setTimeout( () => {
            this.watchTimer = null;
            if( this.joined && ! this.room && ! this.chunks && this.state.stream?.state === 'live' ) void this.connectMedia( 'viewer' );
        }, delayMs );
    }

    // Whether this window watches in chunks: a viewer's, or a host's that only watches, the cloud cut the stream (the
    // join's link, or the chat socket's for a host), this browser plays them, the page wants them, and they didn't fail
    // lately, nor wait for the page to be seen again (chunksDue): a room joined again out of sight stays one.
    private chunksUsable() : boolean {
        const watches = this.state.you?.role === 'viewer' ? ! this.state.onStage : this.hostOnlyWatches();
        return this.options.chunks !== false && watches && !! this.joined?.chunks
            && Date.now() >= this.chunksOffUntil && ! this.chunksDue && this.chunksPlayHere();
    }

    // A host's window that only watches: the stream is live from another window, another host's or OBS, and nothing goes
    // out from this one, nor went before a reload (resume() sends it again), nor is about to. With the studio on the
    // page, not one streaming from OBS either, whose numbers come from the room. Nor one that records the stream on its
    // host's computer (holdPictures()), which takes the room's tracks.
    private hostOnlyWatches() : boolean {
        if( this.state.you?.role !== 'host' || ! this.live() || this.state.sentHere || this.switching || this.picturesHeld ) return false;
        if( this.localTracks.length > 0 || this.screenTracks.length > 0 || ( this.state.encoder && this.studioHere() ) ) return false;
        const was = this.sentBefore();
        return ! was?.camera && ! was?.microphone;
    }

    private studioHere() : boolean {
        return this.options.studio?.() ?? true;
    }

    // Such a window where the chunks can be tried: the page wants them, this browser plays them, its cloud gives a host any.
    private hostMayChunks() : boolean {
        return this.options.chunks !== false && ! this.chunksRefused && this.hostOnlyWatches() && this.chunksPlayHere();
    }

    // A host's window at a live stream it doesn't send yet: in chunks where it only watches and the stream's viewers
    // have it so, seen as they see it, else in the room as a publisher, looking for the chunks again meanwhile.
    private async hostComes(){
        if( this.hostComing ) return;
        this.hostComing = true;
        let chunks = false;
        try {
            if( Date.now() >= this.chunksOffUntil && this.hostMayChunks() ){
                this.set( { media: 'connecting' } );
                chunks = await Promise.race( [
                    this.hostLink().then( ( link ) => link && this.chunksPlayNow() ),
                    new Promise<boolean>( ( resolve ) => setTimeout( () => resolve( false ), HOST_CHUNKS_MS ) )
                ] );
            }
        } finally {
            this.hostComing = false;
        }
        if( this.stopped || ! this.video || ! this.live() || this.room || this.chunks || this.connectingMedia ) return;
        if( chunks && this.chunksUsable() ){
            this.startChunks();
            return;
        }
        const room = await this.connectMedia( 'publisher' );
        if( ! room ) return;
        await this.resume();
        if( this.room === room && this.hostMayChunks() ) this.chunksLater();
    }

    // A host's link to the chunks, over its socket: its join has none, as most hosts come to send. The cloud gives one
    // only while the stream is cut for its viewers. The one it has is kept while it lasts.
    private async hostLink() : Promise<boolean> {
        const has = this.joined?.chunks;
        if( has && has.expires - Date.now() > HOST_LINK_LEFT_MS ) return true;
        return ! this.chunksRefused && await this.renewChunks() !== null;
    }

    // Whether this browser plays the stream in chunks, and if not, why, said once in the trace (an iPhone's Safari takes
    // no Opus in MP4): such a viewer watches over WebRTC.
    private chunksPlayHere() : boolean {
        const why = ChunkSession.unsupported();
        if( why && ! this.chunksWhyNotSaid ){
            this.chunksWhyNotSaid = true;
            this.trace.add( 'chunks: this browser cannot play them, ' + why );
        }
        return why === null;
    }

    private makeChunks( link : ChunksLink ){
        const session = new ChunkSession( {
            link,
            renew: ( origin ) => this.renewChunks( origin ),
            people: ( people ) => { if( this.chunks === session ) this.chunkPeople( people ); },
            status: ( status ) => { if( this.chunks === session ) this.chunkStatus( status ); },
            // where it starts and why, its moves between nodes, a size waiting for its key frame: into the trace
            log: ( line ) => { if( this.chunks === session ) this.trace.add( line ); },
            // the viewer's choice of picture, read at each decision: one made before the chunks (a kept preference)
            // too
            choice: ( sizes ) => this.state.quality === 'auto' ? null : chunkChoice( this.state.quality, sizes ),
            behind: () => this.state.delay,
            // what everyone on stage shares of this viewer: what the host chose, which the viewer counts at
            limit: ( lines ) => shareLimit( this.state.stream?.chosen, lines ),
        } );
        return session;
    }

    // The stream in chunks, in place of the room.
    private startChunks( fromRoomMs? : number, prepared? : { link : ChunksLink, session : ChunkSession } ){
        const link = this.joined?.chunks;
        if( ! link ) return;
        this.missingChunkTracks = [];
        this.disconnectMedia();
        if( this.chunksAgain ) clearTimeout( this.chunksAgain );
        this.chunksAgain = null;
        this.chunksDue = false;
        const session = prepared?.link === link ? prepared.session : this.makeChunks( link );
        this.chunks = session;
        this.playback.joining();
        this.playback.beginChunks( () => session.look() );
        this.nobodyOn = false;
        this.set( { media: 'connecting', chunks: true, behind: null } );
        session.start( fromRoomMs );
        this.startPlayed();
    }

    // ----- what it plays in chunks, for the operators' live view (protocol.ts, `played`)

    private startPlayed(){
        this.stopPlayed();
        this.playedStalls = 0;
        this.playedAt = Date.now();
        this.playedHealth.start();
        this.schedulePlayed( this.playedEvery );
    }

    private stopPlayed(){
        if( this.playedTimer ) clearTimeout( this.playedTimer );
        this.playedTimer = null;
        this.playedHealth.stop();
    }

    private schedulePlayed( wait : number ){
        if( this.playedTimer ) clearTimeout( this.playedTimer );
        this.playedTimer = setTimeout( () => {
            this.playedTimer = null;
            void this.sendPlayed();
        }, Math.max( 0, wait ) );
    }

    // At once, what it played: it stopped for want of data. Never sooner than PLAYED_MIN_MS after the last.
    private playedSoon(){
        if( ! this.chunks || this.playedSending ) return;
        this.schedulePlayed( this.playedAt + PLAYED_MIN_MS - Date.now() );
    }

    // What it played since the last report (ChunkSession.played()), with its browser where that is new or the cloud
    // asks for it again (`client: true`: its socket moved, and the cloud keeps a report by watch), and its machine's
    // health, cut to PLAYED_MAX_BYTES. The next at the pace the cloud's answer asks; a minute after one that never
    // came (a cloud before it, which has no `played` and answers nothing), so such a cloud costs little.
    private async sendPlayed(){
        const session = this.chunks;
        if( ! session || this.playedSending ) return;
        this.playedSending = true;
        try {
            const report : ChunkPlayed = session.played();
            this.playedAt = Date.now();
            this.playedClient ??= describeClient( this.options.app ? { name: this.options.app.name, version: this.options.app.version ?? '' } : undefined, VERSION ).catch( () => ( {} ) );
            const client = await this.playedClient;
            const said = JSON.stringify( client );
            if( said !== this.playedClientSaid && said !== '{}' ){
                report.client = client;
                this.playedClientSaid = said;
            }
            const health = await this.playedHealth.reading();
            if( Object.keys( health ).length ) report.health = health;
            while( JSON.stringify( report ).length > PLAYED_MAX_BYTES && report.tracks.length > 0 ) report.tracks.pop();
            if( this.chunks !== session ) return;
            const ack = await this.ack( 'played', { report } ) as Ack & { every? : unknown, client? : unknown };
            if( ack.ok && typeof ack.every === 'number' && Number.isFinite( ack.every ) ) this.playedEvery = Math.min( 300_000, Math.max( PLAYED_MIN_MS, ack.every ) );
            if( ack.ok && ack.client === true ) this.playedClientSaid = '';
            if( ! ack.ok && ack.error === 'timeout' ) this.playedEvery = Math.max( this.playedEvery, PLAYED_SILENT_MS );
        } catch {} finally {
            this.playedSending = false;
            if( this.chunks === session ) this.schedulePlayed( this.playedEvery - ( Date.now() - this.playedAt ) );
        }
    }

    // A link for the stream in chunks that lasts longer, from the chat socket: from `origin`, where the link points now
    // or, to move, another.
    private async renewChunks( origin : ChunksOrigin = this.joined?.chunks?.origin ?? 'mesh' ) : Promise<ChunksLink | null> {
        const ack = await this.ack( 'chunks', { origin } ) as Ack & { chunks? : ChunksLink };
        // a cloud that gives them to viewers alone: a host never asks it again
        if( ! ack.ok && ack.error === 'not_viewer' ) this.chunksRefused = true;
        if( ! ack.ok || ! ack.chunks ) return null;
        const was = this.joined?.chunks?.origin ?? 'mesh';
        if( this.joined ) this.joined = { ...this.joined, chunks: ack.chunks };
        if( ( ack.chunks.origin ?? 'mesh' ) !== was ) this.playback.note( 'moved', new URL( ack.chunks.url ).host );
        return ack.chunks;
    }

    // A stream taken off the overflow: this viewer, on it and with its draw in the share, moves back to the nodes.
    private chunksMove( p : { origin? : unknown, share? : unknown } ){
        const session = this.chunks;
        if( ! session || ( p?.origin !== 'mesh' && p?.origin !== 'overflow' ) || typeof p.share !== 'number' ) return;
        if( this.chunksDraw >= p.share ) return;
        session.move( p.origin ).catch( () => {} );
    }

    private chunkPeople( people : ChunkPerson[] ){
        const you = this.state.you;
        // OBS come on in a host's window with the studio, which says what arrives from it: the room has that
        if( you?.role === 'host' && this.studioHere() && people.some( ( p ) => p.encoder ) ){
            this.disconnectMedia();
            void this.connectMedia( 'publisher' );
            return;
        }
        // A host's own other window, sending: said, and its sound never played here, as in the room (refreshTiles())
        const own = ( p : ChunkPerson ) => you?.role === 'host' && personOf( p.identity ) === you.identity;
        this.set( { elsewhere: people.some( ( p ) => own( p ) && p.role === 'host' ), tiles: people.map( ( p ) : Tile => ( {
            identity: p.identity,
            name: p.name,
            avatar: p.avatar,
            role: p.role,
            local: false,
            // What the views attach, as they attach the RTC client's tracks (attach, detach, sid).
            camera: p.camera as unknown as Track | null,
            screen: p.screen as unknown as Track | null,
            audio: own( p ) ? [] : [ p.mic, p.screenAudio ].filter( ( t ) => t !== null ) as unknown as Track[],
            micMuted: p.micMuted,
            screenSound: p.screenAudio !== null,
            speaking: p.speaking,
            encoder: p.encoder,
        } ) ) } );
    }

    // The host live with nothing on (the screen no longer shared, no camera or microphone): the viewer is as much in the
    // stream as over WebRTC then, media `live` with no tiles, which the player says as waiting for the host's picture. It
    // said Connecting for as long as the chunks waited.
    // Kept over the move to WebRTC that follows (watchUncut), nothing said of that either.
    private nobodyOn = false;

    private chunkStatus( status : ChunkStatus ){
        if( status.phase === 'failed' ){
            this.chunksFailed( status.failed ?? 'failed' );
            return;
        }
        if( status.phase === 'playing' ){
            this.chunksUnplayed = 0;
            this.chunksWait = CHUNKS_AGAIN_MS;
        }
        const stalled = status.phase === 'buffering';
        this.playback.stalled( stalled );
        // a new stall: what it played told at once
        if( status.stalls > this.playedStalls ){
            this.playedStalls = status.stalls;
            this.playedSoon();
        }
        if( status.phase === 'waiting' ) this.watchUncut();
        else this.stopUncut();
        // its node out of reach while the picture stopped: reconnecting, said and counted as over WebRTC
        this.nobodyOn = status.phase === 'waiting' && status.nobody;
        const media = status.phase === 'playing' || status.phase === 'buffering' ? status.reconnecting ? 'reconnecting' : 'live' : this.nobodyOn ? 'live' : 'connecting';
        if( media === 'reconnecting' && this.state.media !== 'reconnecting' ) this.playback.note( 'reconnecting' );
        else if( media === 'live' && this.state.media === 'reconnecting' ) this.playback.note( 'reconnected' );
        this.set( {
            media,
            // its picture stands as well while it loads from further back, as the viewer asked, which counts as no stall
            stalled: stalled || status.moving,
            tooSlow: status.tooSlow,
            pictureComing: status.pictureComing,
            audioBlocked: status.audioBlocked,
            behind: status.behind,
            connection: status.connection,
        } );
    }

    // The chunk player waiting for its node to say the stream is live: once the stream has been live for the chat
    // socket CHUNKS_UNCUT_MS meanwhile, watched over WebRTC (chunksFailed), the chunks tried again later.
    private watchUncut(){
        if( this.chunksUncut ) return;
        const watch = { since: null as number | null, timer: setInterval( () => {
            if( this.chunksUncut !== watch || ! this.chunks ) return;
            if( this.state.stream?.state !== 'live' ){
                watch.since = null;
                return;
            }
            watch.since ??= Date.now();
            if( Date.now() - watch.since < CHUNKS_UNCUT_MS ) return;
            this.stopUncut();
            this.chunksFailed( 'not cut' );
        }, 1000 ) };
        this.chunksUncut = watch;
    }

    private stopUncut(){
        if( this.chunksUncut ) clearInterval( this.chunksUncut.timer );
        this.chunksUncut = null;
    }

    // The stream in chunks could not be watched: over WebRTC instead, and the chunks tried again later where it may
    // pass (a shared screen ends, the node comes back), never where this browser cannot play them.
    private chunksFailed( reason : string ){
        this.missingChunkTracks = this.chunks?.missingTracks() ?? [];
        this.playback.note( 'error', 'chunks ' + reason );
        // what this browser cannot play, or its decoder failing again and again, lasts, and a picture it draws nothing of
        const lasting = /^(video |audio )?(codec|unsupported|media error|nothing drawn)/.test( reason );
        // what is on stage (uncut) says nothing of whether they play here, and is looked at before the next try
        if( ! reason.startsWith( 'uncut ' ) ) this.chunksDidNotPlay();
        this.chunksOffUntil = lasting ? Infinity : Date.now() + this.chunksWait;
        const nobody = this.nobodyOn;
        this.disconnectMedia();
        if( this.state.stream?.state === 'live' ){
            this.nobodyOn = nobody;
            if( nobody ) this.set( { media: 'live' } );
            void this.connectMedia( this.state.you?.role === 'host' ? 'publisher' : 'viewer' );
        }
        if( ! lasting ) this.chunksLater();
    }

    // A try that did not play, or whose buffer did not open: the next waits longer. The first waits as any other, so
    // does one after they played (chunkStatus starts the count over).
    private chunksDidNotPlay(){
        this.chunksWait = Math.min( CHUNKS_AGAIN_MOST_MS, CHUNKS_AGAIN_MS * 2 ** this.chunksUnplayed );
        this.chunksUnplayed++;
    }

    private outOfSight() : boolean {
        return globalThis.document?.visibilityState === 'hidden';
    }

    private chunksLater(){
        if( this.chunksAgain ) clearTimeout( this.chunksAgain );
        this.chunksAgain = setTimeout( () => {
            this.chunksAgain = null;
            void this.chunksBack();
        }, this.chunksWait );
    }

    // A viewer on WebRTC for a while: back to the chunks once the node's index says they will play (someone on stage,
    // nothing uncut there), else a look again later. Never a switch that would only fail again: an index of nobody is a
    // node that does not cut the stream, its viewer back on the chunks a minute later to wait 20 s for nothing. Nor out
    // of sight, where a phone that plays the sound over WebRTC may open no buffer: the try is made as the page comes back
    // (onSight). Nor before a buffer opened here (mediaOpens): the picture it has goes only for one that can start.
    private async chunksBack(){
        const room = this.room;
        if( ! room || this.chunks || this.state.stream?.state !== 'live' || this.chunksOffUntil === Infinity ) return;
        if( this.outOfSight() ){
            this.chunksDue = true;
            return;
        }
        const host = this.state.you?.role === 'host';
        // a host's window that sends by now stays in the room, and one whose cloud gives a host none asks no more
        if( host && ! this.hostMayChunks() ) return;
        this.chunksOffUntil = 0;
        let prepared : { link : ChunksLink, session : ChunkSession } | undefined;
        let playable = false;
        if( ( ! host || await this.hostLink() ) && this.chunksUsable() ){
            playable = await this.chunksPlayNow( async ( link, base, people, signal ) => {
                const held = this.playingHold();
                const sender = people.filter( p => p.role === 'host' || p.role === 'guest' );
                const element = this.state.tiles.find( t => ! t.local && t.camera )?.camera?.attachedElements?.[0];
                if( held === undefined || held < CHUNKS_RETURN_HOLD_MS || sender.length !== 1 || ! element?.clientHeight
                    || ! sender[0].camera || sender[0].camera_muted || sender[0].screen || sender[0].screen_audio || this.outOfSight() ) return;
                const session = this.makeChunks( link );
                await session.prepare( base, sender[0], element, signal );
                prepared = { link, session };
            } );
            if( playable && ! await mediaOpens( CHUNKS_OPENS_MS ) ){
                playable = false;
                // gone out of sight meanwhile: no word on the browser
                if( ! this.outOfSight() ) this.chunksDidNotPlay();
                this.trace.add( 'chunks: not back yet, no buffer opened here in ' + CHUNKS_OPENS_MS / 1000 + ' s' );
            }
        }
        if( this.stopped || this.room !== room || this.chunks || this.state.stream?.state !== 'live' ) return;
        // A viewer invited onto the stage during these requests now needs the room.
        if( host ? ! this.hostMayChunks() : ! this.watchingOnly() ) return;
        if( this.outOfSight() ){
            this.chunksDue = true;
            return;
        }
        if( playable ){
            // An iPhone playing 0.3 s behind the host would repeat a word even
            // at the shortest start, three parts behind the newest one cut.
            // Allow one more part for where in it we are. Check again next time.
            const held = this.playingHold();
            if( held === undefined || held >= CHUNKS_RETURN_HOLD_MS ){
                this.startChunks( held, held === undefined ? undefined : prepared );
                return;
            }
            this.trace.add( 'chunks: room still playing closer to live, hold ' + held + ' ms' );
        }
        this.chunksOffUntil = Date.now() + this.chunksWait;
        this.chunksLater();
    }

    // The room often plays only two seconds behind the host even with a ten second
    // stream delay. Starting again ten seconds back would repeat eight seconds.
    // Only carry over the position of a viewer actually playing in the room.
    private playingHold() : number | undefined {
        if( ! this.watchingOnly() || this.state.media !== 'live' || this.state.stalled || this.state.tooSlow ) return;
        const playing = this.state.tiles.some( t => ! t.local && [ t.camera, t.screen, ...t.audio ].some(
            track => track?.attachedElements?.some( el => ! el.paused && el.readyState >= 2 ) ) );
        if( ! playing ) return;
        const { video, audio } = this.playback.snapshot();
        const holds = [ video?.bufferMs ?? 0, audio?.bufferMs ?? 0 ].filter( ms => ms > 0 );
        return Math.min( ROOM_VIDEO_MS, ...holds );
    }

    // Whether the stream plays in chunks now, by its node's index: someone on stage, and nothing there the chunks don't
    // carry. In a host's window with the studio, not one sent from OBS (hostOnlyWatches()).
    private async chunksPlayNow( prepare? : ( link : ChunksLink, base : string, people : IndexPerson[], signal : AbortSignal ) => Promise<void> ) : Promise<boolean> {
        this.checkingChunks?.abort();
        const check = this.checkingChunks = new AbortController();
        const timer = setTimeout( () => check.abort(), CHUNKS.indexTimeoutMs );
        const options = { cache: 'no-store' as const, signal: check.signal };
        try {
            // the node's, as the chunk session reads it (options.fetch is the cloud's join)
            let link = this.joined!.chunks!;
            const playing = ! this.room || ! this.missingChunkTracks.length ? [] : this.state.tiles
                .flatMap( t => t.local ? [] : [ t.camera, t.screen, ...t.audio ] )
                .flatMap( t => t?.attachedElements ?? [] )
                .filter( el => ! el.paused && el.readyState >= 2 )
                .map( el => ( { el, time: el.currentTime } ) );
            let sent = Date.now();
            let res = await fetch( link.url + 'index.json', options );
            if( canRenewLink( res.status, link.origin ) ){
                await res.body?.cancel();
                const renewed = await this.renewChunks( link.origin );
                if( renewed ){
                    link = renewed;
                    sent = Date.now();
                    res = await fetch( link.url + 'index.json', options );
                }
            }
            if( ! res.ok ){
                await res.body?.cancel();
                return false;
            }
            const base = res.redirected && res.url.endsWith( '/index.json' ) ? res.url.slice( 0, -'index.json'.length ) : link.url;
            const index = await res.json() as { publishers? : IndexPerson[], webm? : boolean };
            if( index.webm !== true && soundType() === SOUND_WEBM ) return false;
            const roundTrip = Date.now() - sent;
            const publishers = index.publishers ?? [];
            if( this.state.you?.role === 'host' && this.studioHere() && publishers.some( ( p ) => p.identity === INGEST_IDENTITY ) ) return false;
            if( ! stageReady( publishers ) || publishers.some( ( p ) => notCut( p ).length > 0 ) ) return false;
            // The index can keep advertising a track for which the node has never cut a part.
            // Going back on that alone stopped playback for 16 s every minute. Probe only a
            // missing track still on stage. An ordinary join makes no extra requests.
            for( const id of this.missingChunkTracks ){
                const publisher = publishers.find( p => ( p.role === 'host' || p.role === 'guest' )
                    && ( p.screen_audio === id || ( p.mic === id && ! p.mic_muted ) || ( p.camera === id && ! p.camera_muted ) ) );
                if( publisher && ! await hasMedia( base, id, publisher.camera === id, check.signal ) ) return false;
            }
            if( roundTrip > CHUNKS_RETURN_RTT_MS && ! this.state.tooSlow && ! this.state.stalled
                && playing.some( ( { el, time } ) => ! el.paused && el.currentTime > time ) ){
                this.trace.add( 'chunks: room still playing, return waits for a shorter round trip than ' + roundTrip + ' ms' );
                return false;
            }
            if( playing.length && ! check.signal.aborted ) await prepare?.( link, base, publishers, check.signal );
            return ! check.signal.aborted;
        } catch ( e ) {
            check.abort();
            return false;
        } finally {
            clearTimeout( timer );
            if( this.checkingChunks === check ) this.checkingChunks = null;
        }
    }

    // Back to the newest the stream has, a viewer watching in chunks: the delay its stalls built is dropped.
    backToLive(){
        this.chunks?.backToLive();
    }

    // Joins the room, the join under way kept for whatever needs the room meanwhile (publisherRoom()).
    private connectMedia( as : 'viewer' | 'publisher', seat? : MediaSeat ) : Promise<Room | null> {
        const joining = this.joinRoom( as, seat );
        this.connectingMedia = joining;
        void joining.then( () => { if( this.connectingMedia === joining ) this.connectingMedia = null; } );
        return joining;
    }

    // The room this window sends in, as the host: the one it is in, the one it is joining, or joined now (a reload, a
    // dropped connection). Null when it can't be.
    private async publisherRoom() : Promise<Room | null> {
        const connected = this.lk?.ConnectionState.Connected;
        if( this.room && ( connected === undefined || this.room.state === connected ) ) return this.room;
        if( this.connectingMedia ){
            const room = await this.connectingMedia;
            if( room && room === this.room ) return room;
        }
        if( this.state.you?.role !== 'host' ) return this.room;
        return this.connectMedia( 'publisher' );
    }

    // Live, whatever this window has on goes out: the room joined again if need be, and every track not published yet
    // published. Answers whether it went.
    private async sendHere() : Promise<boolean> {
        if( ! this.live() || this.state.encoder || ! this.publishing() ) return false;

        const room = await this.publisherRoom();
        if( ! room || ! this.publishing() ) return false;

        await this.publishUnpublished( room );
        this.set( { sentHere: true } );
        this.rememberSending();
        return true;
    }

    private async joinRoom( as : 'viewer' | 'publisher', seat? : MediaSeat ) : Promise<Room | null> {
        if( ! this.joined ) return null;

        // A viewer watches in chunks where it can: no room.
        if( as === 'viewer' && ! seat && this.chunksUsable() ){
            this.startChunks();
            return null;
        }

        if( ! seat ){
            if( Date.now() - this.joinedAt > SEAT_FRESH_MS && ! await this.renewSeats() ) return null;
            seat = this.joined.media;
        }

        let lk : Media;
        try {
            lk = await this.media();
        } catch ( e ) {
            this.mediaFailed( as );
            return null;
        }

        // What changed while it was fetched: the page left, or the stream ended before a viewer got in.
        if( this.stopped || ( as === 'viewer' && this.state.stream?.state !== 'live' ) ) return null;

        const nobody = this.nobodyOn;
        this.disconnectMedia();

        // Adaptive stream asks for the layer the player's size needs: the media server sends the smallest at least
        // as tall as the player's height times this, less 10%. A Retina screen taken as 1 got a picture half as
        // sharp as it shows; taken as 2, a small player got 720p (a 440-pixel one, 248 tall). At most 1.5: a player
        // up to about 470 pixels wide gets 360p (a phone's), a larger one 720p, and 1080p from about 950 wide.
        // A shared screen at the screen's own density, up to 2 (capQuality): its text is what is read, and at 1.5 a
        // player beside a chat, 700 to 950 pixels wide, got 720p of a 1080p screen on a Retina screen, which shows
        // 1080p sharply there. At 2 it asks for 1080p from about 710 wide, and a connection that cannot carry it
        // still gets the 720p layer below.
        const density = Math.max( 1, Number( globalThis.devicePixelRatio ) || 1 );
        const pixelDensity = Math.min( 1.5, density );
        this.pixelDensity = pixelDensity;
        this.screenDensity = Math.min( 2, density ) * SCREEN_OVER;
        // Two connections, a publisher and a subscriber, as a call's (sdk-calls/group-call.ts): the mesh's mediasoup
        // engine doesn't serve one connection both ways (/rtc/v1), and its refused try, then the RTC client's check of
        // why, held every join about 0.4 s before the connection that works.
        // The page going leaves the room (leaveWithPage), not the RTC client's own leaving on beforeunload too
        // (disconnectOnPageLeave), which comes before the browser asks whether to leave: a host who pressed F5 by
        // accident and chose to stay was back on the page out of the stream, its camera off and its preview black.
        const room = new ( this.options.Room ?? lk.Room )( { adaptiveStream: { pixelDensity }, dynacast: true, singlePeerConnection: false, disconnectOnPageLeave: false,
            meshUploadMostKbps: UPLOAD_MOST_KBPS,
            // A host's busy computer or weak Wi-Fi sends its packets late, none of them lost. Chrome took that for a full line and
            // stayed at some 3 Mbit/s, so the largest picture was never sent.
            // The RTC client (1.0.30) keeps what such a line carried,
            // and lets go of it at a queue or a loss.
            meshKeepUpload: true } );
        this.room = room;
        this.leaveWithPage();
        this.wireRoom( room, lk );
        this.playback.joining();
        // A viewer waiting for a place in a full stream keeps waiting while it tries.
        this.set( { media: this.state.media === 'waiting' && this.state.waitUntil === null ? 'waiting' : nobody ? 'live' : 'connecting', waitUntil: null } );

        const options : RoomConnectOptions = {
            autoSubscribe: true,
            meshJoinBudgetMs: MESH_JOIN_BUDGET_MS,
            onMeshWait: ( wait ) => {
                if( this.room === room ) this.set( { media: 'waiting', waitUntil: wait.until } );
            },
            ...( this.options.app ? { meshApp: this.options.app } : {} )
        };

        // A viewer still connecting a few seconds in while as many watch as the stream takes is waiting for a place: the
        // room refuses them until someone leaves, and @wordplus/rtc-client tries again meanwhile, within the join's budget.
        const fullCheck = as === 'viewer' ? setTimeout( () => {
            if( this.room === room && this.state.media === 'connecting' && this.full() ) this.set( { media: 'waiting', waitUntil: null } );
        }, FULL_AFTER_MS ) : null;
        this.seatUrl = seat.url;

        this.joining = room;
        try {
            await room.connect( seat.url, seat.token, options );
        } catch ( e ) {
            if( this.room === room ){
                this.clearWaitingSounds();
                this.room = null;
                this.mediaFailed( as, true );
            }
            return null;
        } finally {
            if( this.joining === room ) this.joining = null;
            if( fullCheck ) clearTimeout( fullCheck );
        }

        if( this.room !== room ){
            await room.disconnect();
            return null;
        }

        this.mediaRetries = 0;
        this.set( { media: 'live', waitUntil: null, audioBlocked: ! room.canPlaybackAudio, ...( this.state.error === 'media_unreachable' ? { error: null } : {} ) } );
        this.refreshTiles();
        this.followPictures( room );
        this.playback.begin( room, seat.url, this.ownHold() );
        return room;
    }

    // The video (@wordplus/rtc-client's part, or the room) could not be reached. A viewer tries again later; a
    // host or guest hears it from goLive() or acceptStage().
    // As many watching as the stream takes (`audience`, the beta's 50).
    private full() : boolean {
        return this.state.audience !== null && this.state.viewers >= this.state.audience;
    }

    // A viewer the room refused while the stream is full waits for a place, trying again every few seconds: the media
    // server doesn't say why it refuses one.
    private mediaFailed( as : 'viewer' | 'publisher', refused = false ){
        const full = refused && as === 'viewer' && this.full();
        if( ! full ) this.playback.note( 'error', as === 'viewer' ? 'media_unreachable' : 'publish_failed' );
        this.set( full
            ? { media: 'waiting', waitUntil: null, ...( this.state.error === 'media_unreachable' ? { error: null } : {} ) }
            : { media: 'off', waitUntil: null, error: as === 'viewer' ? 'media_unreachable' : 'publish_failed' } );
        if( as !== 'viewer' ) return;

        const delay = full ? FULL_RETRY_MS : Math.min( MEDIA_RETRY_MAX_MS, MEDIA_RETRY_MS * 2 ** this.mediaRetries++ );
        this.watch( delay + this.random() * LIVE_JITTER_MS );
    }

    private wireRoom( room : Room, { RoomEvent, DisconnectReason } : Media ){
        const refresh = () => {
            if( this.room !== room ) return;
            this.refreshTiles();
            this.shareRoom();
        };

        // TrackUnpublished too: a track taken away is still its sender's as TrackUnsubscribed is told, so the last one
        // stayed on stage, black, and the studio said an encoder the cloud had taken off the air was connected.
        for( const event of [
            RoomEvent.ParticipantConnected, RoomEvent.ParticipantDisconnected, RoomEvent.TrackSubscribed,
            RoomEvent.TrackUnsubscribed, RoomEvent.TrackUnpublished, RoomEvent.TrackMuted, RoomEvent.TrackUnmuted, RoomEvent.LocalTrackPublished,
            RoomEvent.LocalTrackUnpublished, RoomEvent.ActiveSpeakersChanged, RoomEvent.ParticipantMetadataChanged,
            RoomEvent.ParticipantNameChanged
        ] ){
            room.on( event, refresh );
        }

        // Every picture that arrives is capped at the viewer's choice, and everything that arrives is held long enough
        // for what the host's connection lost to be sent again in time. A host's encoder picture keeps coming, and a
        // picture coming while the viewer's connection is too slow for pictures is off as well.
        room.on( RoomEvent.TrackSubscribed, ( track : Track, publication : TrackPublication, participant? : Participant ) => {
            if( this.room !== room ) return;
            this.capQuality( publication );
            this.holdArrivals( track, participant );
            this.keepEncoderOn( publication, participant );
            if( this.state.tooSlow ) this.pictureOff( publication );
            this.findEncoder( publication, participant );
        } );
        // What goes out from here, for the statistics' list of what happened.
        room.on( RoomEvent.LocalTrackPublished, ( publication : TrackPublication ) => {
            if( this.room === room ) this.playback.note( 'published', String( publication?.source ?? '' ) );
        } );
        room.on( RoomEvent.LocalTrackUnpublished, ( publication : TrackPublication ) => {
            if( this.room === room ) this.playback.note( 'unpublished', String( publication?.source ?? '' ) );
        } );
        room.on( RoomEvent.ConnectionQualityChanged, ( quality : ConnectionQuality, participant? : Participant ) => {
            if( this.room === room && participant?.isLocal ) this.set( { connection: healthOf( quality ) } );
        } );

        room.on( RoomEvent.AudioPlaybackStatusChanged, () => {
            if( this.room === room ) this.set( { audioBlocked: ! room.canPlaybackAudio } );
        } );
        room.on( RoomEvent.Reconnecting, () => {
            if( this.room !== room ) return;
            this.playback.note( 'reconnecting' );
            this.set( { media: 'reconnecting' } );
            this.lookAgain( RECONNECT_GIVE_UP_MS );
        } );
        room.on( RoomEvent.Reconnected, () => {
            if( this.room !== room ) return;
            this.playback.note( 'reconnected' );
            this.set( { media: 'live' } );
            this.lookAgain( FLOW_CHECK_MS );
        } );
        room.on( RoomEvent.Disconnected, ( reason? : DisconnectReason ) => {
            if( this.room !== room || this.joining === room ) return;
            this.clearWaitingSounds();
            this.room = null;
            this.playback.end();
            this.playback.note( 'left', reason === undefined ? undefined : String( DisconnectReason[ reason ] ?? reason ) );
            // A screen still shared stays shared: it goes out again with the rest.
            this.set( { media: 'off', tiles: this.previewTiles(), screenSharing: this.screenTracks.length > 0, connection: 'unknown', elsewhere: false } );

            // Dropped while the stream is still live (not closed by its end): a viewer comes back, and a host sending
            // from here joins again and sends again.
            if( reason !== DisconnectReason.ROOM_DELETED && reason !== DisconnectReason.CLIENT_INITIATED
                && this.state.stream?.state === 'live' && this.state.you?.role === 'viewer' && ! this.state.onStage ){
                this.watch( 1000 + this.random() * LIVE_JITTER_MS );
            }
            if( reason !== DisconnectReason.ROOM_DELETED && reason !== DisconnectReason.CLIENT_INITIATED
                && this.state.stream?.state === 'live' && this.state.you?.role === 'host' && ( this.localTracks.length > 0 || this.screenTracks.length > 0 ) ){
                setTimeout( () => { if( ! this.stopped && ! this.room ) void this.sendHere(); }, 1000 );
            }
        } );
    }

    // A page that goes (a reload, a closed tab, a link followed) leaves its room as it goes, as the RTC client did by
    // itself, so a host's picture leaves the stream and a viewer's place in it is free at once, not once the media
    // server gives up on them. On pagehide, which comes only once the page really goes.
    private leaveWithPage(){
        if( this.onPageGone || typeof globalThis.addEventListener !== 'function' ) return;
        this.onPageGone = () => {
            const room = this.room ?? this.joining;
            if( room ) void room.disconnect();
        };
        globalThis.addEventListener( 'pagehide', this.onPageGone );
    }

    private disconnectMedia(){
        this.checkingChunks?.abort();
        this.checkingChunks = null;
        if( this.watchTimer ){
            clearTimeout( this.watchTimer );
            this.watchTimer = null;
        }
        if( this.stallTimer ){
            clearTimeout( this.stallTimer );
            this.stallTimer = null;
        }
        this.stopFollowing();
        this.clearWaitingSounds();
        this.playback.end();
        this.forgetSlow();
        const room = this.room;
        this.room = null;
        this.shared = null;
        if( room && room.state !== this.lk?.ConnectionState.Disconnected ) void room.disconnect();
        const chunks = this.chunks;
        this.chunks = null;
        chunks?.stop();
        this.stopPlayed();
        this.stopUncut();
        this.nobodyOn = false;
        this.set( { media: 'off', waitUntil: null, tiles: this.previewTiles(), connection: 'unknown', elsewhere: false, stalled: false, tooSlow: false, pictureComing: false, chunks: false, behind: null } );
    }

    // A viewer's picture too much for their connection (the playback monitor's onTooSlow): every picture off for them,
    // so the sound has the connection, and tried again after a wait twice as long as the last one that failed. A host
    // and a guest on stage keep theirs.
    private pictureTooSlow(){
        const room = this.room;
        if( ! room || this.state.tooSlow || this.state.you?.role !== 'viewer' || this.state.onStage ) return;
        if( this.slowKept ) clearTimeout( this.slowKept );
        this.slowKept = null;
        const wait = Math.min( TOO_SLOW_RETRY_MAX_MS, TOO_SLOW_RETRY_MS * 2 ** this.slowTries++ );
        this.playback.note( 'picture-off', String( wait ) );
        this.set( { tooSlow: true } );
        for( const participant of room.remoteParticipants.values() ){
            for( const publication of participant.trackPublications.values() ) this.pictureOff( publication );
        }
        if( this.slowTimer ) clearTimeout( this.slowTimer );
        this.slowTimer = setTimeout( () => {
            this.slowTimer = null;
            this.retryPicture();
        }, wait );
    }

    // The picture tried again on a connection that could not carry it: at once (a viewer's Try again, back online), or
    // when its wait is over. One that is too much again within TOO_SLOW_KEPT_MS waits twice as long as before.
    retryPicture(){
        if( this.slowTimer ) clearTimeout( this.slowTimer );
        this.slowTimer = null;
        if( ! this.state.tooSlow ) return;
        this.playback.note( 'picture-retry' );
        // in chunks, on its way from now (the session says so until it moves)
        this.set( { tooSlow: false, pictureComing: !! this.chunks } );
        this.chunks?.retryPicture();
        for( const participant of this.room?.remoteParticipants.values() ?? [] ){
            for( const publication of participant.trackPublications.values() ) this.pictureOn( publication );
        }
        if( this.slowKept ) clearTimeout( this.slowKept );
        this.slowKept = setTimeout( () => {
            this.slowKept = null;
            this.slowTries = 0;
        }, TOO_SLOW_KEPT_MS );
    }

    private forgetSlow(){
        if( this.slowTimer ) clearTimeout( this.slowTimer );
        if( this.slowKept ) clearTimeout( this.slowKept );
        this.slowTimer = this.slowKept = null;
        this.slowTries = 0;
    }

    // A picture off for this viewer: the media server sends none of it, and its last frame stays on screen.
    private pictureOff( publication : TrackPublication ){
        const remote = publication as TrackPublication & { setEnabled? : ( enabled : boolean ) => void };
        if( publication.kind === this.lk?.Track.Kind.Video ) remote.setEnabled?.( false );
    }

    // A picture on again, following its element's sight once more as adaptive stream has it: the RTC client keeps a
    // publication enabled by hand on whether or not it is on screen, so where it can, what was asked by hand is let go.
    private pictureOn( publication : TrackPublication ){
        const remote = publication as TrackPublication & { setEnabled? : ( enabled : boolean ) => void, requestedDisabled? : boolean, emitTrackUpdate? : () => void };
        if( publication.kind !== this.lk?.Track.Kind.Video ) return;
        remote.setEnabled?.( true );
        if( remote.requestedDisabled === false && typeof remote.emitTrackUpdate === 'function' ){
            remote.requestedDisabled = undefined;
            remote.emitTrackUpdate();
        }
    }

    // A stopped picture, taken up again: after a minimized browser came back, the page showed reconnecting and the
    // video never played again until the viewer left and joined. A page back in sight looks whether its picture comes
    // (rejoinStalled).
    // And a hidden page's pictures at their smallest layer where they keep coming (HIDDEN_AFTER_MS), back as they were
    // once it is in sight.
    private followSight(){
        const doc = globalThis.document;
        if( ! doc || this.onSight ) return;
        this.onSight = () => {
            if( doc.visibilityState === 'hidden' ){
                this.hideLater();
                return;
            }
            this.unhide();
            if( this.room ) this.lookAgain( FLOW_CHECK_MS );
            if( this.chunksDue ){
                this.chunksDue = false;
                void this.chunksBack();
            }
        };
        doc.addEventListener( 'visibilitychange', this.onSight );
        // A page opened hidden, in a tab behind, is hidden from the start, as the RTC client takes it.
        if( doc.visibilityState === 'hidden' ) this.hide();
    }

    // A sound of the stream that the page itself played where the room still says the browser blocked it: the views play
    // a paused <audio> again as the tab comes back (realtime-ui's media.tsx), which the RTC client hears nothing of, and
    // Chrome lets it once the page was clicked anywhere. The room is asked to start its sound, which then succeeds, so
    // Turn sound on goes as the sound comes. Media events do not bubble: heard on their way down. A muted one says nothing.
    private followSound(){
        const doc = globalThis.document;
        if( ! doc || this.onSound ) return;
        this.onSound = ( e : Event ) => {
            const room = this.room;
            const element = e.target as HTMLMediaElement | null;
            if( ! room || room.canPlaybackAudio || ! element || element.muted ) return;
            const ours = [ ...room.remoteParticipants.values() ].some( ( p ) => [ ...p.trackPublications.values() ]
                .some( ( t ) => t.track?.kind === 'audio' && ( t.track.attachedElements ?? [] ).includes( element ) ) );
            if( ! ours ) return;
            this.trace.add( 'sound plays where it was blocked: the room starts it' );
            room.startAudio().catch( () => {} ).finally( () => {
                if( this.room === room ) this.set( { audioBlocked: ! room.canPlaybackAudio } );
            } );
        };
        doc.addEventListener( 'playing', this.onSound, true );
    }

    private hideLater(){
        if( this.hidden || this.hiddenTimer ) return;
        this.hiddenTimer = setTimeout( () => {
            this.hiddenTimer = null;
            this.hide();
        }, HIDDEN_AFTER_MS );
    }

    private hide(){
        this.hidden = true;
        this.capAll();
    }

    // The page in sight again, or the client stopped: its pictures as they were.
    private unhide(){
        if( this.hiddenTimer ) clearTimeout( this.hiddenTimer );
        this.hiddenTimer = null;
        if( ! this.hidden ) return;
        this.hidden = false;
        this.capAll();
    }

    // The cloud's word on a hidden page's pictures, in the hello and once it changes: on a hidden page, those it keeps
    // come at their smallest layer again or are paused at once, the RTC client told (capQuality).
    private keepHidden( pictures : HiddenPictures | undefined ){
        const kept = pictures === 'low';
        if( kept === this.hiddenKept ) return;
        this.hiddenKept = kept;
        this.capAll();
    }

    // The browser offline, said at once (the RTC client takes seconds to notice), and once it is back online a viewer's
    // picture taken up again without waiting for the RTC client's next try: one still reconnecting, or with nothing
    // arriving, joins afresh (rejoinStalled), and one whose room went is watched again.
    private followNetwork(){
        if( this.onNetwork || typeof globalThis.addEventListener !== 'function' ) return;
        this.onNetwork = () => {
            const offline = globalThis.navigator?.onLine === false;
            if( offline === this.state.offline ) return;
            this.set( { offline } );
            this.playback.note( offline ? 'offline' : 'online' );
            if( offline ) return;
            // The old connection can leave a grant or join pending without ever reporting a failure.
            // Retry on the new connection. Leave established streams and explicit refusals alone.
            if( this.requestingJoin || ( this.joinTimer && this.joinsLost > 0 ) ){
                void this.join();
                return;
            }
            // A connection back may carry the picture its last one could not.
            this.retryPicture();
            if( this.room ) this.lookAgain( FLOW_CHECK_MS );
            else if( this.state.you?.role === 'viewer' && ! this.state.onStage && this.video && ! this.away ) this.watch( 0 );
        };
        globalThis.addEventListener( 'online', this.onNetwork );
        globalThis.addEventListener( 'offline', this.onNetwork );
        if( globalThis.navigator?.onLine === false ) this.onNetwork();
    }

    private lookAgain( delayMs : number ){
        if( this.stallTimer ) clearTimeout( this.stallTimer );
        this.stallTimer = setTimeout( () => {
            this.stallTimer = null;
            void this.rejoinStalled();
        }, delayMs );
    }

    // A viewer of a live stream still reconnecting, or connected with nothing coming, joins the room afresh, as closing
    // the stream and opening it again does. A host's and a guest's rooms have their own way back (the Disconnected
    // handler, sendHere()).
    private async rejoinStalled(){
        const room = this.room;
        if( ! room || this.stopped || this.state.you?.role !== 'viewer' || this.state.onStage || this.state.stream?.state !== 'live' ) return;
        if( this.state.media !== 'reconnecting' ){
            if( this.state.media !== 'live' || await this.arriving( room ) ) return;
        }
        if( this.room !== room || this.stopped ) return;
        this.playback.note( 'rejoined', this.state.media );
        this.disconnectMedia();
        this.watch( 0 );
    }

    // Whether anything comes from the room: the bytes of what should be coming grow over FLOW_SAMPLE_MS. With nothing
    // that should, nothing is missing.
    private async arriving( room : Room ) : Promise<boolean> {
        const before = await this.bytesIn( room );
        if( before === null ) return true;
        await new Promise( ( resolve ) => setTimeout( resolve, FLOW_SAMPLE_MS ) );
        if( this.room !== room ) return true;
        const after = await this.bytesIn( room );
        return after === null || after > before;
    }

    // The bytes received on every track that should be coming: subscribed, not muted by its sender, and, for a
    // picture, not paused by the RTC client for being out of sight (adaptive stream). Null with none.
    private async bytesIn( room : Room ) : Promise<number | null> {
        let total : number | null = null;
        for( const participant of room.remoteParticipants.values() ){
            for( const publication of participant.trackPublications.values() ){
                const remote = publication as TrackPublication & { isSubscribed? : boolean, isEnabled? : boolean };
                const track = remote.track as ( Track & { getRTCStatsReport? : () => Promise<RTCStatsReport | undefined> } ) | undefined;
                if( ! track?.getRTCStatsReport || remote.isMuted || remote.isSubscribed === false || remote.isEnabled === false ) continue;

                const report = await track.getRTCStatsReport().catch( () => undefined );
                if( ! report ) continue;
                total ??= 0;
                report.forEach( ( stat : { type? : string, bytesReceived? : number } ) => {
                    if( stat.type === 'inbound-rtp' ) total = ( total ?? 0 ) + ( Number( stat.bytesReceived ) || 0 );
                } );
            }
        }
        return total;
    }

    // The picture, on one track: on `auto` the best the player's size allows (adaptive stream); on a viewer's choice the
    // sender's layer of that quality, whatever the player's size. Adaptive stream asks for the smaller of the player's
    // size and the cap, so for a choice the size it reckons is made larger than any layer (the track's own pixel
    // density, CHOSEN_DENSITY), and the cap is the layer chosen. Auto gives the room's density back, and a shared
    // screen the screen's own, up to 2. While the page is hidden, a picture that keeps coming (hiddenLow()) is capped at
    // its smallest layer, and the RTC client pauses the others (HIDDEN_AFTER_MS). While held (holdPictures()), neither:
    // every picture comes as it would in sight.
    private capQuality( publication : TrackPublication ){
        const lk = this.lk;
        const remote = publication as TrackPublication & { setVideoQuality? : ( q : VideoQuality ) => void };
        if( ! lk || publication.kind !== lk.Track.Kind.Video || typeof remote.setVideoQuality !== 'function' ) return;

        const choice = this.state.quality;
        const { VideoQuality } = lk;
        const layers = layersOf( publication );
        const low = this.hiddenLow( layers );
        const held = this.picturesHeld;
        // Less than its element shows, as everyone on stage shares the viewer (shareRoom): asked for as a choice is, below.
        // The RTC client goes by the cap only where its layer has a smaller area than the element, and one of two people side
        // by side is shown tall and narrow: 468 x 720 has less than 960 x 540, and the whole 720p came (2026-12-25).
        const shared = this.sharedLayer( publication, layers );
        // A choice above 720p takes the largest layer below it (chosenLayer): Full HD only on auto, or under a bigger picture. Auto caps at the best
        // layer the sender sends: the RTC client sends the player's size only while it is under the cap's layer, and an
        // encoder's two layers over WHIP are low and medium, so a cap at high, a layer not sent, asked for the best
        // layer whatever the player's size.
        const layer = low && this.hidden && ! held ? layers[ layers.length - 1 ]!.quality
            : shared ?? ( choice === 'auto' ? layers[ 0 ]?.quality ?? 'high' : chosenLayer( choice, layers ) );
        remote.setVideoQuality( layer === 'low' ? VideoQuality.LOW : layer === 'medium' ? VideoQuality.MEDIUM : VideoQuality.HIGH );

        const track = remote.track as ( Track & {
            adaptiveStreamSettings? : { pixelDensity? : number | 'screen', pauseVideoInBackground? : boolean },
            updateDimensions? : () => void,
            updateVisibility? : () => void
        } ) | undefined;
        const settings = track?.adaptiveStreamSettings;
        const density = choice !== 'auto' || shared !== null ? CHOSEN_DENSITY : publication.source === lk.Track.Source.ScreenShare ? this.screenDensity : this.pixelDensity;
        if( ! track || ! settings ) return;
        const resized = settings.pixelDensity !== density;
        // The RTC client pauses a hidden page's picture unless told not to, and looks again when told otherwise while
        // the page is hidden: the cloud saying to pause them pauses it then, and pictures no longer held too.
        const pause = ! low && ! held;
        const turned = ( settings.pauseVideoInBackground ?? true ) !== pause;
        if( ! resized && ! turned ) return;
        track.adaptiveStreamSettings = { ...settings, pixelDensity: density, pauseVideoInBackground: pause };
        if( resized ) track.updateDimensions?.();
        if( turned ) track.updateVisibility?.();
    }

    // How the pictures that arrive share what this person may take of the stream (share.ts), as in chunks.
    private shared : Shared | null = null;

    // The layer that leaves a picture, smaller than what it would load alone, or null where it takes what it wants.
    private sharedLayer( publication : TrackPublication, layers : PictureLayer[] ) : LayerQuality | null {
        const id = publication.trackSid;
        const at = this.shared?.at.get( id );
        const wants = this.shared?.pictures.find( ( p ) => p.id === id )?.wants;
        return at === undefined || wants === undefined || at <= wants ? null : layers[ at ]?.quality ?? null;
    }

    // Shared out again as pictures come and go and at each look (looked), by how large each is shown, and each capped anew
    // where that changed. A picture nothing shows is paused by the RTC client, and takes nothing.
    private shareRoom(){
        const { room, lk } = this;
        const before = this.shared;
        if( ! room || ! lk ){
            this.shared = null;
            return;
        }
        const pictures : SharedPicture[] = [];
        let lines = 0;
        for( const participant of room.remoteParticipants.values() ) for( const publication of participant.trackPublications.values() ){
            if( publication.kind !== lk.Track.Kind.Video || publication.isMuted || ! publication.track ) continue;
            const layers = layersOf( publication );
            const shown = [ ...( publication.track.attachedElements ?? [] ) ].sort( ( a, b ) => b.clientHeight - a.clientHeight )[0];
            if( ! shown || ! ( shown.clientHeight > 0 ) || layers.length === 0 || layers.some( ( l ) => ! ( l.height > 0 ) ) ) continue;
            const density = publication.source === lk.Track.Source.ScreenShare ? this.screenDensity : this.pixelDensity;
            const height = shown.clientHeight * density;
            const chosen = this.state.quality === 'auto' ? null : chosenLayer( this.state.quality, layers );
            const wants = chosen === null ? fitOf( layers, height ) : Math.max( 0, layers.findIndex( ( l ) => l.quality === chosen ) );
            pictures.push( { id: publication.trackSid, sizes: layers.map( ( l ) => ( { lines: l.height, kbps: l.kbps ?? usualKbps( Math.min( l.height, l.width || l.height ) ) } ) ), wants, width: shown.clientWidth * density, height } );
            lines = Math.max( lines, Math.min( layers[0]!.width || Infinity, layers[0]!.height ) );
        }
        this.shared = shareOut( pictures, shareLimit( this.state.stream?.chosen, lines ), before );
        if( this.shared.at === before?.at || pictures.length < 2 && ( before?.pictures.length ?? 0 ) < 2 ) return;
        this.capAll();
    }

    // Whether a picture keeps coming at its smallest layer while the page is hidden (HIDDEN_AFTER_MS): while the cloud
    // says so, not on a phone or tablet, and only from a sender whose smallest layer is small and of a size it says.
    private hiddenLow( layers : PictureLayer[] ) : boolean {
        const smallest = layers[ layers.length - 1 ];
        return this.hiddenKept && ! this.handheld
            && !! smallest && smallest.height > 0 && Math.min( smallest.width, smallest.height ) <= HIDDEN_LOW_SIDE;
    }

    // Safari can start one track while holding back the other for almost two seconds.
    // Open a new camera and microphone together at the room minimum, in either
    // arrival order. Once the microphone emits samples, fillSound measures its
    // actual delay and the camera follows it. Never move a pair already playing.
    private openTogether( track : Track, participant? : Participant ) : boolean {
        if( ! participant || ! this.waitingSounds.size || ! this.handheld
            || ! /iPhone|iPad|iPod|Macintosh/i.test( globalThis.navigator?.userAgent ?? '' ) ) return false;
        const source = this.lk!.Track.Source;
        const mic = participant.getTrackPublication( source.Microphone );
        const camera = participant.getTrackPublication( source.Camera );
        if( ! camera?.track || camera.isMuted || ! mic?.track || mic.isMuted
            || ( track !== camera.track && track !== mic.track )
            || ! this.waitingSounds.has( mic.track ) || this.readySounds.has( mic.track )
            || camera.track.attachedElements?.some( el => el.readyState >= 2 ) ) return false;
        const video = ( camera.track as Track & { receiver? : HeldReceiver } ).receiver;
        const audio = ( mic.track as Track & { receiver? : HeldReceiver } ).receiver;
        if( ! video || ! ( 'jitterBufferTarget' in video ) || ! audio || ! ( 'jitterBufferTarget' in audio ) ) return false;
        video.jitterBufferTarget = ROOM_MIN_MS;
        audio.jitterBufferTarget = ROOM_MIN_MS;
        this.openingSounds.add( audio );
        return true;
    }

    // A track's jitter buffer: a picture's at the viewer's hold (hold.ts), STAGE_JITTER_BUFFER_MS on stage, and a sound's
    // at the first hold, which then follows its picture (soundFollowsPicture()); a browser without the setting keeps its
    // own.
    private holdArrivals( track : Track, participant? : Participant ){
        const receiver = ( track as Track & { receiver? : HeldReceiver } ).receiver;
        if( ! receiver || ! ( 'jitterBufferTarget' in receiver ) ) return;

        try {
            const sound = String( track.kind ) === 'audio';
            if( ! this.openTogether( track, participant ) ) receiver.jitterBufferTarget = sound ? this.baseHold() : this.ownHold();
            // A sound's buffer grows from nothing to it, once sound comes (looked()).
            if( sound ) this.soundFills = Math.max( this.soundFills, this.baseHold() );
        } catch {}
    }

    // The encoder's picture, kept coming to a host whether or not the page shows it: the studio says what arrives from
    // OBS (its size, frame rate and bitrate, and a picture larger than the stream takes, which holds Go live back), and
    // adaptive stream pauses a picture out of sight. With the player scrolled away from the studio, the media server
    // stopped OBS's picture as it arrived, and the studio said OBS was connected with nothing of it. One picture, to
    // the host alone. Enabled by hand, the publication no longer follows its element's visibility.
    private keepEncoderOn( publication : TrackPublication, participant? : Participant ){
        const remote = publication as TrackPublication & { setEnabled? : ( enabled : boolean ) => void };
        if( participant?.identity !== INGEST_IDENTITY || this.state.you?.role !== 'host' || publication.kind !== this.lk?.Track.Kind.Video ) return;
        remote.setEnabled?.( true );
    }

    // A host's window that finds OBS sending into the room, and sends nothing of its own nor sent before a reload,
    // streams from OBS too: a studio reloaded while live from OBS, or opened on a stream gone live as OBS connected,
    // showed the camera's bar, whose camera would go out over OBS's picture, and none of what arrives from OBS. The
    // key is asked as Stream from OBS asks it (useEncoder()), the same key, for the address and key the studio shows.
    private findEncoder( publication : TrackPublication, participant? : Participant ){
        if( participant?.identity !== INGEST_IDENTITY || this.state.you?.role !== 'host' || publication.kind !== this.lk?.Track.Kind.Video ) return;
        if( this.state.encoder || this.findingEncoder || this.localTracks.length > 0 || this.screenTracks.length > 0 ) return;
        const was = this.sentBefore();
        if( was?.camera || was?.microphone ) return;

        this.findingEncoder = true;
        void this.ack( 'ingest', this.asksKey() ).then( ( reply ) => {
            if( reply.ok && ! this.state.encoder && ! this.stopped ) this.set( { encoder: this.encoderOf( reply as unknown as IngestReply ), ...this.sendQualities( true ) } );
        } ).finally( () => { this.findingEncoder = false; } );
    }

    // Where OBS sends, and with which key, from the cloud's answer to `ingest`.
    private encoderOf( { key, path, rtmp, rtmp_most, refused } : IngestReply ) : EncoderSetup {
        this.rtmpMost = rtmp && rtmp_most && LINES[ rtmp_most ] > LINES[ ENCODER_MOST ] ? rtmp_most : ENCODER_MOST;
        return { url: this.options.cloud.replace( /\/$/, '' ) + path, key, ...( rtmp ? { rtmp } : {} ), ...( this.rtmpMost === ENCODER_MOST ? {} : { rtmpMost: this.rtmpMost } ), ...( refused ? { refused: this.refusedNow( refused ) } : {} ) };
    }

    // How the host's app sends its picture, as the studio says (setEncoderWay()), and the most the cloud takes over RTMP,
    // once it said.
    private encoderWay : EncoderWay = 'whip';
    private rtmpMost : Resolution | null = null;

    // The most the encoder may send: over RTMP all the host may choose until the cloud says, which takes it within that.
    private encoderMost() : Resolution {
        return this.encoderWay === 'rtmp' ? this.rtmpMost ?? '2160p' : ENCODER_MOST;
    }

    // How the host's app connects, chosen in the studio, before OBS or an app is chosen too: what may go out from it differs
    // (encoderMost()), so the cloud is told again.
    setEncoderWay( way : EncoderWay ){
        if( way === this.encoderWay ) return;
        this.encoderWay = way;
        if( ! this.state.encoder ) return;
        const { sendQuality, sendDetail } = this.sendQualities();
        if( sendQuality !== this.state.sendQuality || sendDetail !== this.state.sendDetail ) this.set( { sendQuality, sendDetail } );
        this.encoderChoice();
    }

    // What the cloud is told as the encoder's key is asked for.
    private asksKey() : Declared & { over? : 'rtmp' } {
        return { ...this.declared( true ), ...( this.encoderWay === 'rtmp' ? { over: 'rtmp' as const } : {} ) };
    }

    private refusedTimer : ReturnType<typeof setTimeout> | null = null;

    // Why the encoder was turned away, let go of by itself after a while.
    private refusedNow( refused : EncoderRefused ) : EncoderRefused {
        if( this.refusedTimer ) clearTimeout( this.refusedTimer );
        this.refusedTimer = setTimeout( () => this.encoderIn(), REFUSED_SHOWN_MS );
        return refused;
    }

    // The app is let in, and its picture on its way. The gateway asks for it again as it runs, so not where that is here.
    private encoderComes(){
        if( ! this.state.encoder || this.state.tiles.some( ( t ) => t.encoder ) ) return;
        this.encoderIn();
        this.refusedTimer = setTimeout( () => this.encoderIn(), COMING_SHOWN_MS );
        this.set( { encoder: { ...this.state.encoder, coming: true } } );
    }

    // The encoder is in, or has stopped trying: nothing to say against it, nor that it is on its way.
    private encoderIn(){
        if( this.refusedTimer ) clearTimeout( this.refusedTimer );
        this.refusedTimer = null;
        if( ! this.state.encoder?.refused && ! this.state.encoder?.coming ) return;
        const { refused, coming, ...encoder } = this.state.encoder;
        this.set( { encoder } );
    }

    // What the host sends, as `live` and `ingest` declare it: the cloud takes it within `allowed`,
    // and weights each viewer by its bitrate (CHOICE_KBPS, weightOf()). A cloud before it passes over both, as Standard.
    // `encoder`: from OBS, asked for its key before the state has it. From the browser, no more than this computer's
    // pictures were brought down to (`lowered`), as they go out.
    private declared( encoder = this.state.encoder !== null ) : Declared {
        if( encoder ){
            const { sendQuality, sendDetail } = this.sendQualities( true );
            return { q: sendQuality, d: sendDetail };
        }
        const { sendQuality, sendDetail, lowered } = this.state;
        return { q: lower( sendQuality, lowered ?? '2160p' ), d: sendDetail };
    }

    // A viewer off stage, whose hold follows its connection.
    private watchingOnly() : boolean {
        return this.state.you?.role === 'viewer' && ! this.state.onStage;
    }

    private ownHold() : number {
        return this.watchingOnly() ? Math.max( this.viewerHold.ms, webrtcHoldMs( this.state.delay ) ) : STAGE_JITTER_BUFFER_MS;
    }

    // Sound starts within what the room lets the picture hold. When the room actually holds a picture
    // longer its sound still follows it (soundFollowsPicture).
    private baseHold() : number {
        if( ! this.watchingOnly() ) return STAGE_JITTER_BUFFER_MS;
        const hold = Math.max( VIEWER_HOLDS_MS[ 0 ]!, webrtcHoldMs( this.state.delay ) );
        return Math.min( hold, ROOM_VIDEO_MS - SOUND_LEAD_MS );
    }

    // Let the sound and picture start together (viewer-delay.ts). Never interrupt a sound in use.
    private soundReady( track : Track, participant : Participant ) : boolean {
        if( this.readySounds.has( track ) ) return true;
        const receiver = ( track as Track & { receiver? : HeldReceiver } ).receiver;
        if( ! this.watchingOnly() || this.state.delay === null || ! receiver
            || ! ( 'jitterBufferTarget' in receiver ) || track.attachedElements?.length ){
            this.readySounds.add( track );
            return true;
        }
        if( ! this.waitingSounds.has( track ) ){
            const sources = this.lk!.Track.Source;
            const screen = participant.getTrackPublication( sources.ScreenShareAudio )?.track === track;
            const play = () => {
                this.readySounds.add( track );
                this.refreshTiles();
            };
            const move = ( ms : number | null ) => {
                if( ms === null ) this.waitingSounds.delete( track );
                // Restore the usual sound target on the first sample, cancellation or timeout.
                if( this.openingSounds.delete( receiver ) ) try { receiver.jitterBufferTarget = this.baseHold(); } catch {}
                const publication = participant.getTrackPublication( screen ? sources.ScreenShare : sources.Camera );
                const video = publication?.track;
                const r = ( video as ( Track & { receiver? : HeldReceiver } ) | undefined )?.receiver;
                if( ! r || ! ( 'jitterBufferTarget' in r ) ) return true;
                const target = ms ?? this.ownHold();
                if( r.jitterBufferTarget !== target ) try { r.jitterBufferTarget = target; } catch {}
                return publication?.isMuted || ! video?.attachedElements?.length || video.attachedElements.some( el => el.readyState >= 2 );
            };
            this.waitingSounds.set( track, fillSound( receiver, this.baseHold(), play, move ) );
        }
        return false;
    }

    private clearWaitingSounds(){
        for( const cancel of this.waitingSounds.values() ) cancel();
        this.waitingSounds.clear();
    }

    // A look at how the stream plays (playback.ts): counted for the trace's next summary, and for a viewer off stage,
    // its hold on arrivals following it (hold.ts).
    private looked( look : PlayLook ){
        // In chunks: counted for the trace's summary, with no hold on arrivals or sound buffer of WebRTC's to move.
        if( look.chunks ){
            this.countPlayed( look );
            return;
        }
        // The sound stretched while it settles on a target this player set is its own doing, not counted. A buffer set
        // before any sound came fills from the first that does.
        if( this.soundFills > 0 && look.sound.samples > 0 ){
            this.soundMoved( this.soundFills );
            this.soundFills = 0;
        }
        this.shareRoom();
        const counted = look.at < this.soundSettlesAt ? { ...look, sound: { ...look.sound, stretched: 0 } } : look;
        this.countPlayed( counted );
        this.heard( counted );
        if( ! this.watchingOnly() ) return;
        const change = this.viewerHold.look( look );
        if( change ) this.holdMoved( change );
    }

    // The viewer's hold moved: every picture it receives held as long now, said in the statistics and the trace. The
    // browser moves a picture's delay a little at a time, and each sound follows its picture's as it goes
    // (soundFollowsPicture()): set at once, a sound would play up to a second off its picture for the seconds it takes.
    private holdMoved( change : HoldChange ){
        this.holdAgain();
        this.playback.note( 'hold', String( change.to ) );
        const why = change.up
            ? `froze ${change.freezes}x ${secondsOf( change.frozenMs ?? 0 )} in ${TROUBLE_WINDOW_MS / 1000} s, ${change.lost} packets lost, ${change.nacks} asked again`
            : `${Math.round( ( change.cleanMs ?? 0 ) / 60_000 )} min without trouble`;
        this.trace.add( `hold ${change.from} -> ${change.to} ms: ${why}${this.pictureSize( ', picture ' )}` );
    }

    private holdAgain(){
        for( const participant of this.room?.remoteParticipants.values() ?? [] ){
            for( const publication of participant.trackPublications.values() ){
                if( publication.track && String( publication.kind ) === 'video' ) this.holdArrivals( publication.track );
            }
        }
    }

    // The main picture's height as a viewer gets it now, after `before`, for a line of the trace; '' without one.
    private pictureSize( before : string ) : string {
        const height = this.playback.snapshot().video?.height ?? 0;
        return height > 0 ? `${before}${height}p` : '';
    }

    // The sound's target set or moved by `ms`: the browser stretches or squeezes it to get there (SOUND_SETTLE_PER_MS).
    private soundMoved( ms : number ){
        this.soundSettlesAt = Math.max( this.soundSettlesAt, Date.now() + Math.abs( ms ) * SOUND_SETTLE_PER_MS + SOUND_SETTLE_EXTRA_MS );
    }

    // Trouble with the sound, as a line of the trace as it starts (SOUND_WINDOW_MS): how much was made up and stretched,
    // with the picture's size and the hold then, to put beside a picture stopping, the picture's size changing and the
    // hold moving.
    private heard( look : PlayLook ){
        this.soundWindow.push( { at: look.at, ...look.sound } );
        this.soundWindow = this.soundWindow.filter( ( s ) => look.at - s.at < SOUND_WINDOW_MS );
        if( this.soundWindow.length < SOUND_LOOKS ) return;
        const sum = this.soundWindow.reduce( ( a, s ) => ( { samples: a.samples + s.samples, madeUp: a.madeUp + s.madeUp, stretched: a.stretched + s.stretched } ),
            { samples: 0, madeUp: 0, stretched: 0 } );
        if( sum.samples <= 0 ) return;
        const madeUp = sum.madeUp / sum.samples * 100, stretched = sum.stretched / sum.samples * 100;
        if( madeUp < SOUND_BROKEN_PCT && stretched < SOUND_BROKEN_PCT ) return;
        const starts = this.soundBrokeAt === null || look.at - this.soundBrokeAt >= SOUND_QUIET_MS;
        this.soundBrokeAt = look.at;
        if( ! starts ) return;
        this.trace.add( `sound trouble: ${tenths( madeUp )}% made up, ${tenths( stretched )}% stretched in ${SOUND_WINDOW_MS / 1000} s`
            + `${this.pictureSize( ', picture ' )}, hold ${this.ownHold()} ms` );
    }

    // What happened, as a line of the trace (trace.ts). The hold's own line says why it moved (holdMoved()), and joining
    // says nothing the join doesn't.
    private traceEvent( event : PlaybackEvent ){
        const detail = event.detail ? ' ' + event.detail : '';
        switch( event.kind ){
            case 'joining':
            case 'hold':
                return;
            case 'joined': {
                const server = this.playback.snapshot().server;
                const node = ( server?.node ?? '?' ) + ( server?.region ? ' (' + server.region + ')' : '' );
                this.trace.add( `joined${detail} as ${this.state.you?.role ?? '?'}${this.state.onStage ? ' on stage' : ''}, node ${node}, hold ${this.ownHold()} ms` );
                return;
            }
            case 'first-frame': {
                const video = this.playback.snapshot().video;
                this.trace.add( `first picture in ${secondsOf( Number( event.detail ) )}` + ( video ? `, ${video.codec ?? '?'} ${video.height}p` : '' ) );
                return;
            }
            case 'stalled':
                this.trace.add( `picture stopped${this.pictureSize( ' at ' )}` );
                return;
            case 'resumed':
                // At another size than it stopped at: the media server switched it to another layer.
                this.trace.add( `picture back after ${secondsOf( Number( event.detail ) )}${this.pictureSize( ' at ' )}` );
                return;
            default:
                this.trace.add( event.kind + detail );
        }
    }

    // A look counted for the trace's summary, which goes every TRACE_SUMMARY_MS.
    private countPlayed( look : PlayLook ){
        const p = this.played;
        if( p.since === 0 ){
            const session = this.playback.snapshot().session;
            this.played = { ...p, since: look.at, stalls: session.stalls, stalledMs: session.stalledMs };
        }
        this.played.freezes += look.freezes;
        this.played.frozenMs += look.frozenMs;
        this.played.sizeFreezes += look.sizeFreezes;
        this.played.sizeFrozenMs += look.sizeFrozenMs;
        this.played.lost += look.lost;
        this.played.got += look.got;
        this.played.soundSamples += look.sound.samples;
        this.played.soundMadeUp += look.sound.madeUp;
        this.played.soundStretched += look.sound.stretched;
        if( look.height > 0 ) this.played.height = look.height;
        if( look.at - this.played.since >= TRACE_SUMMARY_MS ) this.summarize( false, look.at );
    }

    // How the stream played since the last summary, as a line of the trace when anything went wrong in it: freezes,
    // stops, TRACE_LOSS_PCT or more lost, TRACE_SOUND_PCT or more of the sound made up or stretched, a viewer's hold
    // above the first. `last`: as the player stops.
    private summarize( last : boolean, at = Date.now() ){
        const p = this.played;
        if( p.since === 0 ) return;
        const stats = this.playback.snapshot();
        const stalls = stats.session.stalls - p.stalls, stalledMs = stats.session.stalledMs - p.stalledMs;
        const packets = p.lost + p.got;
        const lossPct = shareOf( p.lost, packets );
        const madeUpPct = shareOf( p.soundMadeUp, p.soundSamples ), stretchedPct = shareOf( p.soundStretched, p.soundSamples );
        const freezes = p.freezes + p.sizeFreezes;
        // in chunks: no hold on arrivals and no packets, and how far behind live it plays instead
        const chunks = stats.chunks ?? null;
        const held = this.watchingOnly() && ! chunks ? this.ownHold() : 0;
        if( freezes > 0 || stalls > 0 || lossPct >= TRACE_LOSS_PCT || madeUpPct >= TRACE_SOUND_PCT || stretchedPct >= TRACE_SOUND_PCT
            || held > VIEWER_HOLDS_MS[ 0 ]! ){
            const parts = [
                p.height > 0 ? p.height + 'p' : null,
                freezes > 0 ? `froze ${freezes}x ${secondsOf( p.frozenMs + p.sizeFrozenMs )}` + ( p.sizeFreezes > 0 ? ` (${p.sizeFreezes}x at a change of size)` : '' ) : null,
                stalls > 0 ? `stopped ${stalls}x ${secondsOf( stalledMs )}` : null,
                chunks ? `chunks from ${chunks.origin}` + ( chunks.behindMs !== null ? `, ${secondsOf( chunks.behindMs )} behind live` : '' ) : null,
                packets > 0 || ! chunks ? `lost ${lossPct}% (${p.lost} of ${packets})` : null,
                madeUpPct > 0 ? `sound made up ${madeUpPct}%` : null,
                stretchedPct > 0 ? `sound stretched ${stretchedPct}%` : null,
                held > 0 ? `hold ${held} ms` : null,
                stats.transport?.rttMs ? `round trip ${stats.transport.rttMs} ms` : null
            ].filter( Boolean );
            this.trace.add( `${last ? 'played until now' : 'played'} ${( ( at - p.since ) / 60_000 ).toFixed( 1 )} min: ${parts.join( ', ' )}` );
        }
        this.played = { ...NOTHING_PLAYED, since: last ? 0 : at, stalls: stats.session.stalls, stalledMs: stats.session.stalledMs, height: p.height };
    }

    // Sound follows picture in this room while it is the one joined (SYNC_TICK_MS).
    private followPictures( room : Room ){
        this.stopFollowing();
        this.syncTimer = setInterval( () => {
            if( this.room !== room ){
                this.stopFollowing();
                return;
            }
            if( this.syncing ) return;
            this.syncing = true;
            void this.soundFollowsPicture( room ).finally( () => { this.syncing = false; } );
        }, SYNC_TICK_MS );
    }

    private stopFollowing(){
        if( this.syncTimer ) clearInterval( this.syncTimer );
        this.syncTimer = null;
    }

    // Each person's sound held as long as the longest of their pictures, less SYNC_SLACK_MS, and never less than this
    // client's first hold: a person showing nothing, or a browser that can't tell, has their sound held as before.
    private async soundFollowsPicture( room : Room ){
        const lk = this.lk;
        if( ! lk ) return;

        const own = this.baseHold();
        for( const participant of room.remoteParticipants.values() ){
            let picture = 0;
            const sounds : HeldReceiver[] = [];
            for( const publication of participant.trackPublications.values() ){
                const receiver = ( publication.track as ( Track & { receiver? : HeldReceiver } ) | undefined )?.receiver;
                if( ! receiver || ! ( 'jitterBufferTarget' in receiver ) ) continue;
                if( publication.kind === lk.Track.Kind.Video ) picture = Math.max( picture, await this.pictureHold( receiver ) );
                else if( publication.kind === lk.Track.Kind.Audio ) sounds.push( receiver );
            }
            if( this.room !== room ) return;

            const hold = Math.min( SYNC_MAX_MS, Math.max( own, Math.round( picture - SYNC_SLACK_MS ) ) );
            for( const sound of sounds ){
                if( this.openingSounds.has( sound ) ) continue;
                const was = sound.jitterBufferTarget ?? 0;
                if( Math.abs( was - hold ) < SYNC_STEP_MS ) continue;
                try {
                    sound.jitterBufferTarget = hold;
                    if( Math.abs( was - hold ) >= SOUND_HOLD_TRACE_MS ) this.soundMoved( was - hold );
                } catch {}
                // A move the browser makes by stretching or squeezing the sound: said, to put beside trouble with it.
                if( Math.abs( was - hold ) >= SOUND_HOLD_TRACE_MS ) this.trace.add( `sound hold ${was} -> ${hold} ms, following its picture` );
            }
        }
    }

    // How long a picture's frames were held since it was last looked at, in ms, from its receiver's totals (the
    // target its jitter buffer kept, which counts the media server's playout delay, over the frames it let go). The
    // first look takes the average so far; a picture that let no frame go meanwhile (paused) keeps its last; 0 unknown.
    private async pictureHold( receiver : HeldReceiver ) : Promise<number> {
        const report = await receiver.getStats?.().catch( () => undefined );
        let target = 0, emitted = 0, found = false;
        report?.forEach( ( stat : { type? : string, jitterBufferTargetDelay? : number, jitterBufferEmittedCount? : number } ) => {
            if( stat.type !== 'inbound-rtp' ) return;
            found = true;
            target += Number( stat.jitterBufferTargetDelay ) || 0;
            emitted += Number( stat.jitterBufferEmittedCount ) || 0;
        } );

        const last = this.pictureHolds.get( receiver );
        if( ! found ) return last?.ms ?? 0;
        const frames = emitted - ( last?.emitted ?? 0 );
        const ms = frames > 0 ? ( target - ( last?.target ?? 0 ) ) / frames * 1000 : last?.ms ?? 0;
        this.pictureHolds.set( receiver, { target, emitted, ms } );
        return ms;
    }

    // Who is on stage: everyone publishing in the room (viewers are hidden), the local person
    // included when they publish.
    private refreshTiles(){
        // A test shown here: its tiles are the studio's (fromTest()).
        if( this.testFeed && ! this.testSent ) return;
        const room = this.room;
        const lk = this.lk;
        // In chunks, the tiles are theirs (chunkPeople()) until the room is joined.
        if( this.chunks ) return;
        if( ! room || ! lk ){
            this.set( { tiles: this.previewTiles() } );
            this.feedTest();
            return;
        }

        const { Track } = lk;
        const speaking = new Set( room.activeSpeakers.map( ( p ) => p.identity ) );
        const tiles : Tile[] = [];
        const you = this.state.you;
        let elsewhere = false;

        const people : Participant[] = [ room.localParticipant, ...room.remoteParticipants.values() ];
        // An unpublished or replaced microphone must stop moving its picture at once.
        const removed = this.waitingSounds.size ? new Set( this.waitingSounds.keys() ) : null;

        for( const p of people ){
            const camera = p.getTrackPublication( Track.Source.Camera );
            const screen = p.getTrackPublication( Track.Source.ScreenShare );
            const mic = p.getTrackPublication( Track.Source.Microphone );
            const screenAudio = p.getTrackPublication( Track.Source.ScreenShareAudio );
            const role = p.isLocal ? ( you?.role ?? 'viewer' ) : roleOf( p );

            if( role === 'viewer' && ! p.isLocal ) continue;
            // One's own camera and screen as they are open here, published or not yet: going live joins the room
            // before anything is published, and the picture stays on screen throughout, the same track before and
            // after, so pressing Go live never blinks the picture.
            const own = p.isLocal && this.publishing() ? this.previewTiles()[0] : undefined;
            // In the room but not on stage: whoever sends nothing (a host streaming from OBS, or one who hasn't
            // turned anything on yet), and oneself when not publishing.
            if( ( p.trackPublications.size === 0 && ! own ) || ( p.isLocal && ! this.publishing() ) ) continue;

            // A host's own other window, sending: shown here as everyone sees it.
            if( ! p.isLocal && role === 'host' && you?.role === 'host' && personOf( p.identity ) === you.identity ) elsewhere = true;
            // One's own voice and screen sound are never played here, from this window or another: heard back, they
            // echo, and a screen shared with the computer's sound sends them out again, so viewers hear them twice.
            const silent = p.isLocal || ( !! you && personOf( p.identity ) === you.identity );
            if( removed && ! silent && this.watchingOnly() && this.state.delay !== null ){
                if( mic?.track ) removed.delete( mic.track );
                if( screenAudio?.track ) removed.delete( screenAudio.track );
            }

            tiles.push( {
                identity: p.identity,
                name: p.name || p.identity,
                avatar: avatarOf( p ),
                role,
                local: p.isLocal,
                camera: camera?.track && ! camera.isMuted ? camera.track : ( own?.camera ?? null ),
                screen: screen?.track && ! screen.isMuted ? screen.track : ( own?.screen ?? null ),
                audio: silent ? [] : [ mic?.track, screenAudio?.track ].filter( ( t ) : t is Track => !! t && this.soundReady( t, p ) ),
                micMuted: own ? own.micMuted && ( ! mic || mic.isMuted ) : ! mic || mic.isMuted,
                screenSound: own?.screenSound || ( !! screenAudio && ! screenAudio.isMuted ),
                speaking: speaking.has( p.identity ),
                encoder: ! p.isLocal && p.identity === INGEST_IDENTITY
            } );
        }

        removed?.forEach( track => this.waitingSounds.get( track )?.() );

        // The host first, then guests in the order they came.
        tiles.sort( ( a, b ) => ( a.role === 'host' ? 0 : 1 ) - ( b.role === 'host' ? 0 : 1 ) );
        this.set( { tiles, elsewhere } );
        if( tiles.some( ( t ) => t.encoder ) ) this.encoderIn();
    }

    private publishing() : boolean {
        const role = this.state.you?.role;
        return role === 'host' || this.state.onStage;
    }

    // Before going live, the host sees their own camera; with the camera and the microphone both turned off, nothing.
    private previewTiles() : Tile[] {
        const you = this.state.you;
        const lk = this.lk;
        if( ! you || ! lk || ( this.localTracks.length === 0 && this.screenTracks.length === 0 ) ) return [];

        const camera = this.localTracks.find( ( t ) => t.kind === lk.Track.Kind.Video && ! t.isMuted ) ?? null;
        const mic = this.localTracks.find( ( t ) => t.kind === lk.Track.Kind.Audio );
        // A screen shared before going live shows as it will: the main picture, the camera beside it.
        const screen = this.screenTracks.find( ( t ) => t.kind === lk.Track.Kind.Video ) ?? null;
        if( ! camera && ! screen && ( ! mic || mic.isMuted ) ) return [];

        return [ {
            identity: you.identity,
            name: you.name,
            avatar: this.avatar,
            role: you.role,
            local: true,
            camera,
            screen,
            audio: [],
            micMuted: ! mic || mic.isMuted,
            screenSound: this.screenTracks.some( ( t ) => t.kind === lk.Track.Kind.Audio ),
            speaking: false,
            encoder: false
        } ];
    }

    private stopLocalTracks(){
        for( const track of this.localTracks ) track.stop();
        this.localTracks = [];
        this.set( { devices: { camera: false, microphone: false }, tiles: this.room ? this.state.tiles : [] } );
        this.followGiven();
    }

    private async openDevices( camera : boolean, microphone : boolean ){
        this.stopLocalTracks();
        if( ! camera && ! microphone ) return;

        const lk = await this.media();
        this.localTracks = await this.makeTracks( lk )( {
            audio: microphone ? this.microphoneOptions() : false,
            video: camera ? this.cameraOptions( lk ) : false
        } );
        // A new camera's codec is asked again as it goes out (checkCamera()).
        if( camera ) this.codecChoice = null;
        this.set( { devices: { camera, microphone } } );
        this.cameraOpened();
        this.followGiven();
        this.refreshTiles();
    }

    private makeTracks( lk : Media ) : typeof createLocalTracks {
        return this.options.createLocalTracks ?? lk.createLocalTracks;
    }

    // The camera's size: the resolution chosen, 3840 by 2160 in Ultra HD, whatever the one before gives.
    private resolution( lk : Media ){
        const { h720, h1080, h1440, h2160 } = lk.VideoPresets;
        return { '720p': h720, '1080p': h1080, '1440p': h1440, '2160p': h2160 }[ this.asksFor() ].resolution;
    }

    // What a camera and a screen are asked for: the resolution chosen, or the lower one this computer's pictures were
    // brought down to. What goes out follows what they give (`sendQuality`).
    private asksFor() : Resolution {
        const chosen = this.chosen(), { lowered } = this.state;
        return lowered && LINES[ lowered ] < LINES[ chosen ] ? lowered : chosen;
    }

    // The chosen camera, or the one facing the way chosen; a device that is gone gives way to another.
    private cameraOptions( lk : Media ) : VideoCaptureOptions {
        return this.deviceIds.camera
            ? { resolution: this.resolution( lk ), deviceId: this.deviceIds.camera }
            : { resolution: this.resolution( lk ), facingMode: this.state.facing };
    }

    // Tuned for speech, or as it hears (originalSound): echo cancellation takes a held note for an echo, noise
    // suppression an instrument for noise, and gain control pumps a song's quiet and loud parts, so for music none of
    // them, in two channels where the microphone has them.
    private microphoneOptions() : AudioCaptureOptions {
        const device = this.deviceIds.microphone ? { deviceId: this.deviceIds.microphone } : {};
        return this.state.originalSound
            ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, voiceIsolation: false, channelCount: this.state.musicStereo ? 2 : 1, ...device }
            : { echoCancellation: true, noiseSuppression: true, ...device };
    }

    // How the microphone goes out: in original sound as music does (musicPublishing()), as a shared screen's sound goes
    // (screenPublishing()), and without DTX, which sends next to nothing in a quiet passage and clips what starts it.
    // Tuned for speech, the RTC client's own, mono at 48 kbps in RED, whose copy always fits.
    private microphonePublishing() : TrackPublishOptions {
        return this.state.originalSound ? { ...musicPublishing( this.state.musicStereo, this.state.musicRed ), dtx: false } : {};
    }

    private localTrack( kind : 'audio' | 'video' ) : LocalTrack | undefined {
        const lk = this.lk;
        if( ! lk ) return undefined;
        return this.localTracks.find( ( t ) => t.kind === ( kind === 'audio' ? lk.Track.Kind.Audio : lk.Track.Kind.Video ) );
    }

    // Devices

    // The cameras, microphones and speakers this browser has.
    async listDevices() : Promise<Devices> {
        const none : Devices = { cameras: [], microphones: [], speakers: [] };
        if( typeof navigator === 'undefined' || ! navigator.mediaDevices?.enumerateDevices ) return none;

        let all : MediaDeviceInfo[];
        try {
            all = await navigator.mediaDevices.enumerateDevices();
        } catch ( e ) {
            return none;
        }

        const pick = ( kind : MediaDeviceKind ) => all
            .filter( ( d ) => d.kind === kind && d.deviceId !== '' )
            .map( ( d ) => ( { id: d.deviceId, label: d.label } ) );

        return { cameras: pick( 'videoinput' ), microphones: pick( 'audioinput' ), speakers: pick( 'audiooutput' ) };
    }

    // The camera or microphone to use: the one open now switches to it, and the next one opened is it.
    async useDevice( kind : 'camera' | 'microphone', deviceId : string ) : Promise<boolean> {
        this.deviceIds[ kind ] = deviceId;

        const track = this.localTrack( kind === 'camera' ? 'video' : 'audio' );
        if( ! track ) return true;

        try {
            const switched = await track.setDeviceId( deviceId );
            if( kind === 'camera' ) await this.cameraChanged();
            this.refreshTiles();
            return switched;
        } catch ( e ) {
            return false;
        }
    }

    // Original sound on or off (originalSound). A microphone open now is opened again so, muted if it was, and where it
    // was out it goes out again, as the stereo is fixed as a track is published: viewers miss a moment of it. Answers
    // whether it is on, which a microphone that cannot be opened so leaves as it was.
    setOriginalSound( on : boolean ) : Promise<boolean> {
        return this.soundChange( async () => {
            if( on === this.state.originalSound ) return on;
            this.set( { originalSound: on } );
            const opened = await this.reopenMicrophone().catch( () => false );
            if( ! opened ) this.set( { originalSound: ! on } );
            this.traceSettings();
            return opened ? on : ! on;
        } );
    }

    // How music goes out (musicStereo, musicRed): the microphone in original sound and a shared screen's sound, chosen
    // before going live or while live.
    // A microphone open in original sound is opened again when the stereo changes, as its channels are fixed as it
    // opens. What is out of the two goes out again in its place with the new choice (sendAgain()), and viewers miss a
    // moment of that sound. Nothing changes for a microphone in speech. Answers the choice in effect: where a sound
    // cannot be opened or sent again, the choice before is put back, and with it what went out.
    setMusicSound( choice : { stereo? : boolean, red? : boolean } ) : Promise<{ stereo : boolean, red : boolean }> {
        return this.soundChange( async () => {
            const was = { stereo: this.state.musicStereo, red: this.state.musicRed };
            const stereo = choice.stereo ?? was.stereo;
            const red = choice.red ?? was.red;
            if( stereo === was.stereo && red === was.red ) return was;
            this.set( { musicStereo: stereo, musicRed: red } );

            const lk = this.lk;
            const screen = lk ? this.screenTracks.find( ( t ) => t.kind === lk.Track.Kind.Audio ) : undefined;
            const microphone = () => stereo !== was.stereo ? this.reopenMicrophone().catch( () => false ) : this.sendAgain( this.localTrack( 'audio' ) );
            const mic = this.state.originalSound ? await microphone() : true;
            const ok = mic && await this.sendAgain( screen );
            if( ! ok ){
                this.set( { musicStereo: was.stereo, musicRed: was.red } );
                // Back as it was: the microphone where it changed, and whatever is left out goes again with the choice before.
                if( mic && this.state.originalSound ) await microphone();
                const room = this.room;
                if( room ) await this.publishUnpublished( room ).catch( () => {} );
            }
            this.traceSettings();
            return { stereo: this.state.musicStereo, red: this.state.musicRed };
        } );
    }

    // The microphone's and the screen's sound changes one after another: two quick changes never cross, one taking a
    // track out while the other sends it.
    private soundChanges : Promise<unknown> = Promise.resolve();
    private soundChange<T>( change : () => Promise<T> ) : Promise<T> {
        const next = this.soundChanges.then( change );
        this.soundChanges = next.catch( () => undefined );
        return next;
    }

    // A sound that is out sent again in its place, as publishUnpublished() sends it now: the same track, kept running, so
    // a shared screen's sound needs no new share. True where it went, or where it is not out (it goes so when it does).
    private async sendAgain( track : LocalTrack | undefined ) : Promise<boolean> {
        const room = this.room;
        if( ! track || ! room || room.localParticipant.getTrackPublication?.( track.source )?.track !== track ) return true;
        try {
            await room.localParticipant.unpublishTrack( track, false );
            if( this.room === room ) await this.publishUnpublished( room );
            return true;
        } catch ( e ) {
            return false;
        }
    }

    // What the host chose, as a line of the stream's trace whenever it changes while anything goes out, which the mesh's
    // panel shows in the room's Trace:
    // the sound and how music goes, the best quality, each device with its effect, and a screen shared.
    // Never a device's name. The same line again after SETTINGS_TRACE_AGAIN_MS (the studio reads sendingStats() each
    // second while open, which calls this): the panel reads the room's last 5,000 lines, which a long stream's viewers
    // fill, so a line written once at the start would be gone from it.
    private settingsTraced = '';
    private settingsTracedAt = 0;
    private traceSettings(){
        const room = this.room;
        const lk = this.lk;
        if( ! room || ! lk ) return;
        const out = ( track : LocalTrack | undefined ) => Boolean( track ) && room.localParticipant.getTrackPublication?.( track!.source )?.track === track;
        if( ! [ ...this.localTracks, ...this.screenTracks ].some( out ) ) return;
        const device = ( track : LocalTrack | undefined, effect : string ) =>
            ! track ? 'off' : track.isMuted ? 'muted' : track.getProcessor?.() ? 'on with ' + effect : 'on';
        const screenSound = this.screenTracks.some( ( t ) => t.kind === lk.Track.Kind.Audio );
        const music = this.state.originalSound || screenSound;
        const line = 'settings: ' + [
            'sound ' + ( this.state.originalSound ? 'music' : 'voice' ),
            ...( music ? [
                'music ' + ( this.state.musicStereo ? 'stereo' : 'mono' ) + ' '
                    + ( this.state.musicRed ? `in red at ${ MUSIC_BITRATE / 1000 }` : `plain at ${ MUSIC_BITRATE_PLAIN / 1000 }` ) + ' kbps'
            ] : [] ),
            'best ' + this.state.sendQuality,
            'detail ' + this.state.sendDetail,
            'camera ' + device( this.localTrack( 'video' ), 'an effect' ),
            'microphone ' + device( this.localTrack( 'audio' ), 'noise removal' ),
            'screen ' + ( this.state.screenSharing ? screenSound ? 'shared with its sound' : 'shared' : 'off' )
        ].join( ', ' );
        const now = Date.now();
        if( line === this.settingsTraced && now - this.settingsTracedAt < SETTINGS_TRACE_AGAIN_MS ) return;
        this.settingsTraced = line;
        this.settingsTracedAt = now;
        this.trace.add( line );
    }

    // The microphone open now opened again as microphoneOptions() say, muted if it was, and where it was out sent again
    // in its place (microphonePublishing()): viewers miss a moment of it. False where it cannot be opened so, the one
    // open left as it was. True with none open.
    private async reopenMicrophone() : Promise<boolean> {
        const track = this.localTrack( 'audio' );
        const lk = this.lk;
        if( ! track || ! lk ) return true;

        let fresh : LocalTrack | undefined;
        try {
            [ fresh ] = await this.makeTracks( lk )( { audio: this.microphoneOptions(), video: false } );
        } catch ( e ) {
            fresh = undefined;
        }
        if( ! fresh ) return false;

        const room = this.room;
        const out = room?.localParticipant.getTrackPublication?.( track.source )?.track === track;
        if( track.isMuted ) await fresh.mute();
        this.localTracks = this.localTracks.map( ( t ) => t === track ? fresh! : t );
        if( out && room ) await room.localParticipant.unpublishTrack( track );
        track.stop();
        if( out && room && this.room === room ) await this.publishUnpublished( room );
        this.refreshTiles();
        return true;
    }

    // A phone's other camera: the back one, or the front again. The picture isn't mirrored from the back.
    async flipCamera() : Promise<void> {
        const facing = this.state.facing === 'user' ? 'environment' : 'user';
        this.deviceIds.camera = undefined;
        this.set( { facing } );

        const track = this.localTrack( 'video' ) as LocalVideoTrack | undefined;
        const lk = this.lk;
        if( ! track || ! lk ) return;

        try {
            await track.restartTrack( { resolution: this.resolution( lk ), facingMode: facing } );
        } catch ( e ) {
            // No camera that way: back to the one there was.
            this.set( { facing: this.state.facing === 'user' ? 'environment' : 'user' } );
        }
        await this.cameraChanged();
        this.refreshTiles();
    }

    // The sound or picture of one's own camera and microphone, for a level meter: null when it's off.
    localMedia( kind : 'audio' | 'video' ) : MediaStreamTrack | null {
        const track = this.localTrack( kind );
        return track && ! track.isMuted ? track.mediaStreamTrack : null;
    }

    // The sounds this window sends, as they go out: the microphone as its effect leaves it (AI noise removal: the room
    // client's track gives the processed one), unless it is muted, and the sound of a shared screen. Neither is in this
    // window's tile, as its own sound is never played back here. For a recording the host makes on their own computer
    // (realtime-ui's streams capture.ts), which mixes them with the sound of everyone else on the stage.
    sendingSound() : MediaStreamTrack[] {
        const lk = this.lk;
        if( ! lk ) return [];
        const microphone = this.localTrack( 'audio' );
        const screen = this.screenTracks.find( ( t ) => t.kind === lk.Track.Kind.Audio );
        return [ microphone && ! microphone.isMuted ? microphone.mediaStreamTrack : null, screen?.mediaStreamTrack ?? null ]
            .filter( ( t ) : t is MediaStreamTrack => Boolean( t ) && t!.readyState !== 'ended' );
    }

    // While on, the pictures of everyone else on the stage keep coming as they would in sight while this page is hidden:
    // neither paused by the RTC client nor at their smallest layer (capQuality). For a recording the host makes on their
    // own computer, which draws them while the studio is behind another tab or window, as it is while a screen is
    // shared. Off again, as the recording ends. A host's window that watches in chunks, which have no tracks to record,
    // goes to the room for it, and looks for the chunks again after.
    holdPictures( on : boolean ){
        if( on === this.picturesHeld ) return;
        this.picturesHeld = on;
        this.capAll();
        if( this.state.you?.role !== 'host' ) return;
        if( on && this.chunks ){
            this.disconnectMedia();
            void this.connectMedia( 'publisher' );
        } else if( ! on && this.room && this.hostMayChunks() ) this.chunksLater();
    }

    // The camera or microphone open here, as the room client has it, muted too: for an effect the views put on it (a
    // processor, as the call screens put theirs: the background blurred or replaced, the noise removed), which the track
    // keeps through a device switched and sends from its first frame out. Null while none is open. A microphone opened
    // again for original sound is another track.
    deviceTrack( kind : 'camera' | 'microphone' ) : LocalTrack | null {
        return this.localTrack( kind === 'camera' ? 'video' : 'audio' ) ?? null;
    }

    // The picture going out: the screen while it is shared, otherwise the camera. Null before going live. The studio
    // asks every second while live, which also writes the host's settings into the trace where one changed outside the
    // engine (an effect on the camera or the microphone, turned on or off by the views).
    async sendingStats() : Promise<MediaStats | null> {
        const room = this.room;
        const lk = this.lk;
        if( ! room || ! lk ) return null;
        this.traceSettings();

        const me = room.localParticipant;
        const publication = me.getTrackPublication( lk.Track.Source.ScreenShare ) ?? me.getTrackPublication( lk.Track.Source.Camera );
        const track = publication?.track as LocalVideoTrack | undefined;
        if( ! track || publication?.isMuted || typeof track.getSenderStats !== 'function' ) return null;

        // The layers the media server keeps on, smallest to largest: none while nobody has the picture on screen,
        // the smaller ones while no viewer's player needs the largest.
        const encodings = track.sender?.getParameters?.().encodings ?? [];
        const on = encodings.map( ( e ) => e.active !== false );
        if( on.length > 0 && ! on.includes( true ) ){
            return { width: 0, height: 0, fps: 0, kbps: 0, limited: null, paused: true };
        }
        const held = on.includes( true ) && on[ on.length - 1 ] === false;

        // The largest layer going out. One turned off can still report the size it last had, with no frames.
        const off = new Set( encodings.filter( ( e ) => e.active === false && e.rid ).map( ( e ) => e.rid ) );
        const layers = await track.getSenderStats();
        const top = layers.find( ( layer ) => ( layer.frameWidth ?? 0 ) > 0 && ! off.has( layer.rid ) );
        if( ! top ) return null;

        const reason = top.qualityLimitationReason;
        return {
            width: top.frameWidth ?? 0,
            height: top.frameHeight ?? 0,
            fps: Math.round( top.framesPerSecond ?? 0 ),
            kbps: Math.round( track.currentBitrate / 1000 ),
            limited: reason === 'bandwidth' || reason === 'cpu' ? reason : null,
            ...( held ? { held: true } : {} )
        };
    }

    private lastDecoded : { at : number, frames : number } | null = null;
    // OBS's key frames decoded here, for keyframeSeconds(): the track they came on, the count at the last look, and
    // the looks it had grown at, the last KEYFRAME_WINDOW_MS of them.
    private keyframes : { track : unknown, count : number, grew : Array<{ at : number, count : number }> } | null = null;

    // OBS's picture as it arrives here, while streaming from it.
    async encoderStats() : Promise<MediaStats | null> {
        const room = this.room;
        const lk = this.lk;
        if( ! room || ! lk ) return null;

        const publication = room.remoteParticipants.get( INGEST_IDENTITY )?.getTrackPublication( lk.Track.Source.Camera );
        const track = publication?.track as RemoteVideoTrack | undefined;
        if( ! track || typeof track.getReceiverStats !== 'function' ) return null;

        const stats = await track.getReceiverStats();
        if( ! stats ) return null;

        // Frames per second, from what was decoded since the last look.
        const frames = stats.framesDecoded ?? 0;
        const before = this.lastDecoded;
        this.lastDecoded = { at: stats.timestamp, frames };
        const fps = before && stats.timestamp > before.at ? Math.round( ( frames - before.frames ) * 1000 / ( stats.timestamp - before.at ) ) : 0;

        const keyframes = await this.keyframeSeconds( track );
        // The sizes the encoder sends, as the media server names them: nothing is said of them until it has.
        const sizes = layersOf( publication );
        const layers = sizes.length;
        const known = sizes.filter( ( l ) => l.width > 0 && l.height > 0 ).sort( ( a, b ) => b.width * b.height - a.width * a.height );
        const largest = known[ 0 ], smallest = known.length === layers ? known[ layers - 1 ] : undefined;
        return {
            width: stats.frameWidth ?? 0, height: stats.frameHeight ?? 0, fps: Math.max( 0, fps ), kbps: Math.round( track.currentBitrate / 1000 ), limited: null,
            ...( keyframes !== null ? { keyframeSeconds: keyframes } : {} ),
            ...( layers > 0 ? { layers } : {} ),
            ...( largest ? { largest: { width: largest.width, height: largest.height } } : {} ),
            ...( smallest ? { smallest: { width: smallest.width, height: smallest.height } } : {} )
        };
    }

    // Seconds between OBS's key frames, from the browser's count of those decoded, at each look: the time between the
    // first and last looks it had grown at, over the key frames between, so a look every few seconds still tells a
    // second apart. Null until it has grown twice.
    private async keyframeSeconds( track : RemoteVideoTrack ) : Promise<number | null> {
        const now : { count : number | null, at : number } = { count: null, at: 0 };
        try {
            ( await track.receiver?.getStats() )?.forEach( ( s : { type? : string, keyFramesDecoded? : number, timestamp? : number } ) => {
                if( s.type !== 'inbound-rtp' || typeof s.keyFramesDecoded !== 'number' ) return;
                now.count = s.keyFramesDecoded;
                now.at = s.timestamp ?? 0;
            } );
        } catch ( e ) {
            return null;
        }
        const { count, at } = now;
        if( count === null ) return null;

        const seen = this.keyframes;
        if( seen?.track !== track ){
            this.keyframes = { track, count, grew: [] };
            return null;
        }
        if( count > seen.count ) seen.grew.push( { at, count } );
        seen.count = count;
        while( seen.grew.length > 2 && at - seen.grew[0]!.at > KEYFRAME_WINDOW_MS ) seen.grew.shift();

        const first = seen.grew[0];
        const last = seen.grew[ seen.grew.length - 1 ];
        if( ! first || ! last || last.count === first.count ) return null;
        return Math.round( ( last.at - first.at ) / ( last.count - first.count ) / 100 ) / 10;
    }

    // How a camera goes out (chosenCodecs()): three layers, so each viewer gets the one their player and connection
    // call for, each at 30 fps (the RTC client's own lower layers run at 20 fps and 160 to 450 kbps, which a viewer
    // sees as stutter and blur). Short of bandwidth or CPU, the picture loses resolution before it loses frames.
    // 360p at 600 kbit/s, a middle layer a viewer between can keep (540p at 1.2 Mbit/s, or 720p in a 1080p stream), and
    // the full size: through Canada a viewer whose estimate sat between 360p's 800 kbit/s and 720p's 2.5 Mbit/s flipped
    // between them. H.264 in hardware carries the same picture on fewer bits (VMAF 92 at 1.27 Mbit/s against VP8's 88
    // at 2.5), so its full size asks for less; VP8 keeps its bitrate (at 1.8 Mbit/s it scored 2.5 lower), and backs
    // any other codec. VP9 and AV1 go as one SVC stream of three sizes, each half the one above (L3T3_KEY), on about 70%
    // and 60% of VP8's bits (calls/room-publish.ts, cameraPublish()), the two lower layers then the VP8 behind's.
    // Each at the ladder's bitrates for the resolution and detail chosen (cameraLadder()), by the
    // lines that go out: a camera its check brought down to 720 lines goes out as a 720p stream's does, and a 1440p one
    // brought to 1080 as Full HD's, in the detail chosen. So does a camera that captures fewer lines than chosen, as its track says
    // (captureLines()): a 1080p webcam under 1440p on Full HD High's row, a 720p one under Full HD on HD's in the detail
    // chosen. `live` and `ingest` declare the host's choice, and the cloud goes by the size the mesh measures where it is less.
    private cameraPublishing( lk : Media, codecs : StreamCodecs ) : TrackPublishOptions {
        const lines = Math.min( LINES[ this.state.sendQuality ], codecs.height || Infinity, this.captureLines() || Infinity );
        const resolution : Resolution = lines > 1440 ? '2160p' : lines > 1080 ? '1440p' : lines > 720 ? '1080p' : '720p';
        const detail = this.state.sendDetail;
        const codec = codecs.camera;
        const { top, layers } = cameraLadder( resolution, detail, codec );
        return {
            simulcast: true,
            videoCodec: codec,
            degradationPreference: 'maintain-framerate',
            videoEncoding: { maxBitrate: top, maxFramerate: 30 },
            videoSimulcastLayers: layers.map( ( l ) => new lk.VideoPreset( l.width, l.height, l.bitrate, 30 ) ),
            ...( codec === 'vp9' || codec === 'av1' ? { scalabilityMode: 'L3T3_KEY' as const } : {} ),
            ...( codecs.backup ? { backupCodec: { codec: codecs.backup, encoding: { maxBitrate: cameraLadder( resolution, detail, codecs.backup ).top, maxFramerate: 30 } } } : {} )
        };
    }

    // The lines the camera captures now, the shorter side its track says (standing up, its width), under an effect the
    // processed picture's, which follows the camera's size. 0 where it says nothing.
    private captureLines() : number {
        try {
            const { width = 0, height = 0 } = ( this.localTrack( 'video' ) as LocalVideoTrack | undefined )?.mediaStreamTrack?.getSettings?.() ?? {};
            return width > 0 && height > 0 ? Math.min( width, height ) : 0;
        } catch ( e ) {
            return 0;
        }
    }

    // This browser's codecs for a camera and a screen, asked once the room is joined (pickCodecs()): the camera's
    // measured as it goes live where the node checks cameras (checkCamera()), else as a group call's was before its
    // check, the first of the media server's policy this browser sends (the mesh's, rtc-client's meshCodecPolicy), by
    // default H.264 where this device encodes it in hardware and VP8 otherwise; VP8 behind any codec but VP8 for a
    // viewer that decodes none of it. The screen's in H.264 (STREAM_SCREEN_POLICY). Asked again for a camera opened
    // after it.
    private codecChoice : Promise<StreamCodecs> | null = null;

    // The camera sent, watched for a hardware encoder dropping its frames (calls/encoder-watch.ts): once seen, this
    // browser remembers it, and its next camera goes out in software. The watch follows the track's sender (a full
    // reconnect publishes it on a new one) and ends with the next camera's, or some minutes after this one's.
    private cameraWatch : ( () => void ) | null = null;

    private watchCamera( publication : unknown ){
        this.cameraWatch?.();
        const track = ( publication as { track? : { sender? : RTCRtpSender } } | undefined )?.track;
        // the node's numbers for the watch as they are at each look (rtc-client 1.0.23)
        const room = this.room as unknown as Parameters<typeof roomSettings>[0];
        this.cameraWatch = track?.sender
            ? watchCameraEncoder( () => track.sender, { settings: () => roomSettings( room ), onDrops: () => { this.codecChoice = null; } } )
            : null;
    }

    private chosenCodecs( room : Room ) : Promise<StreamCodecs> {
        this.codecChoice ??= this.pickCodecs( room ).catch( () => ( { camera: 'vp8', screen: 'vp8', backup: null, height: 0, hardware: { camera: false, screen: false } } ) );
        return this.codecChoice;
    }

    private async pickCodecs( room : Room ) : Promise<StreamCodecs> {
        if( this.options.cameraCodec ){
            const codec = await this.options.cameraCodec();
            return { camera: codec, screen: codec, backup: backupFor( codec ), height: 0, hardware: { camera: true, screen: true } };
        }
        const agent = globalThis.navigator?.userAgent ?? '';
        // the media server's policy: from its settings where its node sends them (rtc-client 1.0.23), else its codec policy
        const options = {
            h265: !! this.seatUrl && !! this.lk?.isMeshServer?.( this.seatUrl ),
            policy: roomPolicy( room as unknown as Parameters<typeof roomPolicy>[0] )
        };
        const caps = await ( this.options.codecCaps ?? probeCodecCaps )().catch( () => null );
        const camera = await this.checkCamera( room, caps, agent, options );
        // the screen in the stream's own order, unless the node's settings set screen.codecs (a rule for live streams):
        // then the server's, as a group call's goes
        const node = roomSettings( room as unknown as Parameters<typeof roomSettings>[0] );
        const screenPolicy : CodecPolicy = node?.has( 'screen.codecs' ) ? { screen: node.get<string[]>( 'screen.codecs' ) } : STREAM_SCREEN_POLICY;
        const hardware = hardwareFromCaps( caps );
        const screen = screenCodecFor( agent, hardware, { ...options, policy: screenPolicy } );
        const source = ( camera as CameraChoice & { source? : string } ).source ?? 'rule';
        this.trace.add( `codecs: camera ${camera.codec}${camera.hardware ? ' hardware' : ''} by ${source}${camera.height ? ' at ' + camera.height + 'p' : ''}${this.cameraProcessed ? ' with an effect' : ''}, screen ${screen}` );
        return { camera: camera.codec, screen, backup: camera.backup, height: camera.height ?? 0,
            hardware: { camera: camera.hardware, screen: screen !== 'vp8' && encodesInHardware( screen, agent, hardware, options ) } };
    }

    // The camera's codec as the stream goes live, H.264 first: measured by the calls' camera check (calls/camera-check.ts:
    // a clone of the camera through the browser's real encoder, in a loopback inside the page) where the node checks
    // cameras (its codec policy's `check`), on the machines its camera rules name, in the stream's order
    // (streamCameraPolicy()). Each verdict
    // is this browser's record for a while, so a later Go live reads it instead of measuring. What it found goes to the
    // mesh with the camera, as a call's does. A camera measured able only at fewer lines than it gives (VP9 at 720, H.264
    // in software) is brought down to them before it goes out, the lines it then has the choice's `height`; any other
    // camera goes out at the size it has (0). No camera, no check, or a check that fails: the codec as before
    // (roomCallChoice()). One above Full HD that nothing encodes in hardware is held to it as it goes out (holdTall()).
    //
    // Under an effect (a processor on the camera: the background blurred or replaced) the picture measured is the one
    // that goes out, the processed one, as the effect's work counts against the encoder's, and the camera brought down
    // is the source under it, whose size the processor's picture follows: a canvas's track takes no constraints.
    private async checkCamera( room : Room, caps : CameraCodecCaps | null, agent : string, options : CameraCodecOptions ) : Promise<CameraChoice> {
        const local = this.localTrack( 'video' ) as LocalVideoTrack | undefined;
        const track = local?.mediaStreamTrack;
        const before = () => ( { ...roomCallChoice( caps, agent, options ), height: 0 } );
        this.cameraProcessed = !! local?.getProcessor?.();
        if( ! track || options.policy?.check !== true ) return before();

        const stop = () => this.stopped || track.readyState === 'ended' || ( this.localTrack( 'video' ) as LocalVideoTrack | undefined )?.mediaStreamTrack !== track;
        let choice;
        try {
            choice = await ( this.options.cameraCheck ?? checkedCameraChoice )( track, caps, agent, { ...options, policy: streamCameraPolicy( options.policy, LINES[ this.state.sendQuality ] ), stop } );
        } catch {
            return before();
        }
        reportMeshCamera( room, meshCameraReport( choice ) );
        if( choice.source === 'default' || ! choice.height || stop() ) return { ...choice, height: 0 };
        const source = this.cameraProcessed ? sourceTrack( local! ) : track;
        const height = await fitCameraTrack( source, choice.codec, choice.hardware, choice.height ).catch( () => 0 );
        return { ...choice, height: height || choice.height };
    }

    // Whether the camera measured last went out under an effect, for the trace.
    private cameraProcessed = false;

    // Every open track not out yet, a shared screen's too: a second call publishes nothing twice.
    private async publishUnpublished( room : Room ){
        const codecs = await this.chosenCodecs( room );
        await this.holdTall( codecs );
        const tracks = [
            ...this.localTracks.map( ( track ) => ( {
                track,
                options: track.kind === this.lk!.Track.Kind.Audio
                    ? { ...this.cameraPublishing( this.lk!, codecs ), ...this.microphonePublishing() }
                    : this.cameraPublishing( this.lk!, codecs )
            } ) ),
            ...this.screenTracks.map( ( track ) => ( { track, options: screenPublishing( this.lk!, track, this.chosen(), this.state.sendDetail, codecs.screen, { stereo: this.state.musicStereo, red: this.state.musicRed } ) } ) )
        ];
        for( const { track, options } of tracks ){
            const published = room.localParticipant.getTrackPublication?.( track.source );
            if( published && published.track === track ) continue;
            const publication = await room.localParticipant.publishTrack( track, options );
            if( track.source === this.lk!.Track.Source.Camera ) this.watchCamera( publication );
            if( track.kind === this.lk!.Track.Kind.Video ) this.followTall( track as LocalVideoTrack, codecs );
            if( track.source === this.lk!.Track.Source.ScreenShare ) this.followScreen( track as LocalVideoTrack );
        }
        this.watchSent();
        this.refreshTiles();
        this.traceSettings();
    }

    // Host

    // The camera and microphone, shown only here until the host goes live.
    async startPreview( devices : { camera? : boolean, microphone? : boolean } = {} ){
        await this.openDevices( devices.camera ?? true, devices.microphone ?? true );
    }

    // The resolution to send, chosen before going live, within what this host may choose (`allowed`): a camera open in
    // the preview takes its size. Live, the stream keeps what it went live with. Answers the resolution sent.
    async setSendQuality( quality : Resolution ) : Promise<Resolution> {
        if( this.live() || ! RESOLUTIONS.includes( quality ) ) return this.state.sendQuality;

        const asked = this.asksFor();
        this.wantedQuality = quality;
        const { sendQuality, sendDetail, chosenQuality } = this.sendQualities();
        this.set( { chosenQuality } );
        // Chosen again: tried again, however tall it was before.
        const tried = this.state.lowered !== null;
        // The same to send, and for OBS or the same to ask the camera and the screen for: nothing opens again.
        if( sendQuality === this.state.sendQuality && ( this.state.encoder || this.asksFor() === asked ) && ! tried ){
            if( sendDetail !== this.state.sendDetail ){
                this.set( { sendDetail } );
                this.encoderChoice();
            }
            return sendQuality;
        }
        this.set( { sendQuality, sendDetail, lowered: null } );
        this.encoderChoice();

        const track = this.localTrack( 'video' ) as LocalVideoTrack | undefined;
        const lk = this.lk;
        // A screen shared already: captured in the size chosen now, too.
        const screen = lk && ( this.screenTracks.find( ( t ) => t.kind === lk.Track.Kind.Video ) as LocalVideoTrack | undefined );
        if( screen ) await this.askScreen( screen, LINES[ this.asksFor() ] );
        if( track && lk ){
            try {
                await track.restartTrack( this.cameraOptions( lk ) );
                this.cameraOpened();
            } catch ( e ) {
                // The camera keeps the size it had until it is opened again.
            }
            this.refreshTiles();
        }
        this.followGiven();
        return this.state.sendQuality;
    }

    // The detail to send, Standard or High, chosen before going live within what this host may choose (`allowed`). Nothing opens again for it: only the bitrates
    // differ. Live, the stream keeps what it went live with. Answers the detail sent.
    async setSendDetail( detail : Detail ) : Promise<Detail> {
        if( this.live() || ! DETAILS.includes( detail ) ) return this.state.sendDetail;

        this.wantedDetail = detail;
        const { sendDetail } = this.sendQualities();
        if( sendDetail !== this.state.sendDetail ){
            this.set( { sendDetail } );
            this.encoderChoice();
        }
        return sendDetail;
    }

    // A choice changed while streaming from OBS is chosen, before it is live: the cloud keeps the resolution and detail
    // with the key, as what a stream its encoder takes live (`autostart`) is weighted by, so it is told again, asking
    // for the same key. Not once the stream has ended, where asking for the key lets in again an encoder its host had
    // cut off, and not while going live or choosing OBS is under way: once OBS is chosen, where it was changed since.
    private choiceSince = false;

    private encoderChoice(){
        if( this.state.encoder && this.switching === 'encoder' ) this.choiceSince = true;
        if( ! this.state.encoder || this.switching || this.live() || this.state.stream?.state === 'ended' ) return;
        void this.ack( 'ingest', this.asksKey() ).then( ( reply ) => {
            const encoder = reply.ok ? this.encoderOf( reply as unknown as IngestReply ) : null;
            if( encoder && this.state.encoder && this.state.encoder.key !== encoder.key && ! this.stopped ) this.set( { encoder } );
        } );
    }

    // Publishes, then tells everyone the stream is live. Streaming from OBS, the encoder publishes, so its
    // picture must have come first. Not while OBS is being chosen (`switching`): the source it goes live with is the one
    // it found, and stays so until it is live.
    async goLive() : Promise<Ack> {
        if( this.state.status === 'unconnected' ) return { ok: false, error: this.state.error ?? 'not_configured' };
        if( this.state.you?.role !== 'host' ) return { ok: false, error: 'not_host' };
        if( this.switching ) return { ok: false, error: 'switching' };

        this.switching = 'live';
        try {
            return await this.goLiveNow();
        } finally {
            this.switching = null;
        }
    }

    private async goLiveNow() : Promise<Ack> {
        if( this.state.encoder ){
            if( ! this.state.tiles.some( ( t ) => t.encoder ) ) return { ok: false, error: 'no_encoder' };
        } else {
            // Nothing on: the camera and microphone. A screen shared alone goes as it is.
            if( this.localTracks.length === 0 && this.screenTracks.length === 0 ) await this.startPreview();

            const room = await this.publisherRoom();
            if( ! room ) return { ok: false, error: this.state.error ?? 'publish_failed' };

            await this.publishUnpublished( room );
        }

        const wasLive = this.live();
        this.saidLive = this.declared();
        const reply = await this.ack( 'live', this.saidLive );
        if( reply.ok ){
            this.set( { stream: reply.stream, ...( this.state.encoder ? {} : { sentHere: true } ) } );
            if( ! this.state.encoder ) this.rememberSending();
            if( ! wasLive ) this.startTally();
        }
        return reply;
    }

    // Streaming from OBS over WHIP: the stream's key and the address the encoder sends to, and the host in the
    // room to see what it sends. `renew` makes a new key, which cuts off an encoder using the old one. Not while going
    // live is under way (`switching`), and not once live from the browser (`live_here`), where the screen offers no
    // stream from OBS either: a live stream keeps the source it went live with. Live from OBS, a new key is still asked
    // here.
    async useEncoder( renew : boolean = false ) : Promise<Ack> {
        if( this.state.status === 'unconnected' ) return { ok: false, error: this.state.error ?? 'not_configured' };
        if( this.state.you?.role !== 'host' ) return { ok: false, error: 'not_host' };
        if( this.switching ) return { ok: false, error: 'switching' };
        if( this.live() && ! this.state.encoder ) return { ok: false, error: 'live_here' };

        this.switching = 'encoder';
        try {
            return await this.useEncoderNow( renew );
        } finally {
            this.switching = null;
            if( this.choiceSince ){
                this.choiceSince = false;
                this.encoderChoice();
            }
        }
    }

    private async useEncoderNow( renew : boolean ) : Promise<Ack> {
        const reply = await this.ack( 'ingest', { ...( renew ? { renew: true } : {} ), ...this.asksKey() } );
        if( ! reply.ok ) return reply;

        this.set( { encoder: this.encoderOf( reply as unknown as IngestReply ), ...this.sendQualities( true ) } );

        // Before going live, the encoder's picture takes the camera's place.
        if( this.state.stream?.state !== 'live' ) this.stopLocalTracks();

        if( ! this.room && ! await this.connectMedia( 'publisher' ) ) return { ok: false, error: this.state.error ?? 'publish_failed' };
        this.refreshTiles();
        return { ok: true };
    }

    // Back to the camera, before going live alone: not while going live from OBS, or choosing it, is under way, and not
    // once live from OBS, whose stream the browser's camera would then go out in (sendHere(), which a window streaming
    // from OBS never does).
    leaveEncoder(){
        if( this.switching || this.live() ) return;
        this.set( { encoder: null, ...this.sendQualities( false ) } );
        this.disconnectMedia();
    }

    async end() : Promise<Ack> {
        const reply = await this.ack( 'end' );
        if( reply.ok ){
            this.forgetSending();
            this.set( { stream: reply.stream, sentHere: false } );
            this.disconnectMedia();
            this.stopLocalTracks();
        }
        return reply;
    }

    // A test stream, on a site whose streams the cloud doesn't take yet (`unconnected`): this window's camera, microphone
    // and screen, live for the host alone on the stream's page opened from here, with a chat and reactions the two share
    // (test.ts). Nothing of it reaches the cloud. The camera and microphone open first where nothing is on.
    async startTest() : Promise<Ack> {
        const you = this.state.you;
        const stream = this.options.stream;
        if( this.state.status !== 'unconnected' || you?.role !== 'host' || ! stream ) return { ok: false, error: this.state.error ?? 'not_configured' };
        if( this.testSent && this.testFeed?.endedAt === null ) return { ok: true };

        if( this.localTracks.length === 0 && this.screenTracks.length === 0 ) await this.startPreview();

        this.closeTest();
        this.stopTestLook();
        const feed = new TestFeed( stream, { name: you.name, avatar: this.avatar }, Date.now() );
        this.testFeed = feed;
        this.testSent = true;
        this.testOff = feed.listen( ( event ) => this.fromTest( event ) );
        publishTest( feed );
        this.sayTest( 'on' );
        // The host writes in its chat; nothing of the cloud's moderation is there to use.
        this.set( { you: { ...you, chat: 'write', mod: false }, chat: [], chatConnected: true, reactions: [] } );
        this.feedTest();
        // What it sends, looked at again each second too: an effect turned on gives the camera another picture.
        this.testTimer = setInterval( () => this.feedTest(), TEST_LOOK_MS );
        this.fromTest( { type: 'change' } );
        return { ok: true };
    }

    // Ends the test this window sends: its pages show the end as viewers see it, and the devices close, as they do when a
    // stream ends.
    endTest(){
        const feed = this.testSent ? this.testFeed : null;
        if( ! feed || feed.endedAt !== null ) return;
        this.stopTestLook();
        feed.end();
        this.sayTest( 'off' );
        this.stopLocalTracks();
        void this.stopScreen();
    }

    // The studio's word on the browser's channel that its test runs, or no longer does (TEST_CHANNEL).
    private sayTest( test : 'on' | 'off' | 'ask' ){
        const stream = this.options.stream;
        if( ! stream ) return;
        this.testWords ??= testChannel( ( word ) => this.heardTest( word ) );
        this.testWords?.say( { test, stream } );
    }

    // In the studio, a page asking: its test runs. On a page, a studio's word: a test of this stream runs in another tab
    // this page cannot reach while it shows none of its own (`testElsewhere`), or no longer does.
    private heardTest( word : TestWord ){
        const stream = this.options.stream;
        if( word.stream !== stream ) return;
        if( this.testSent ){
            if( word.test === 'ask' && this.testFeed?.endedAt === null ) this.testWords?.say( { test: 'on', stream } );
            return;
        }
        if( word.test === 'ask' ) return;
        const elsewhere = word.test === 'on' && ! this.testFeed;
        if( elsewhere !== this.state.testElsewhere ) this.set( { testElsewhere: elsewhere } );
    }

    // What this window sends of its test: the preview's camera and screen, the microphone while on and the screen's sound.
    private feedTest(){
        const feed = this.testSent ? this.testFeed : null;
        const lk = this.lk;
        if( ! feed || feed.endedAt !== null || ! lk ) return;

        const camera = this.localTracks.find( ( t ) => t.kind === lk.Track.Kind.Video && ! t.isMuted );
        const mic = this.localTracks.find( ( t ) => t.kind === lk.Track.Kind.Audio && ! t.isMuted );
        const screen = this.screenTracks.find( ( t ) => t.kind === lk.Track.Kind.Video );
        const screenSound = this.screenTracks.find( ( t ) => t.kind === lk.Track.Kind.Audio );

        feed.update( {
            camera: camera?.mediaStreamTrack ?? null,
            screen: screen?.mediaStreamTrack ?? null,
            audio: [ mic?.mediaStreamTrack, screenSound?.mediaStreamTrack ].filter( ( t ) : t is MediaStreamTrack => Boolean( t ) ),
            micMuted: ! mic
        } );
    }

    // The stream's page opened from the studio (a host's, unconnected): the studio's test, from when it starts, again for
    // each one it starts, while the page is open.
    private followTest(){
        const stream = this.options.stream;
        if( this.testTimer || ! stream || this.testSent ) return;

        const look = () => {
            if( this.testSent ) return;
            const feed = openerTest( stream );
            if( feed && feed !== this.testFeed && feed.endedAt === null ) this.watchTest( feed );
            else if( this.testFeed && feed !== this.testFeed ) this.testGone();
        };
        this.testTimer = setInterval( look, TEST_LOOK_MS );
        look();
        // And whether a test of it runs where this page cannot reach it.
        this.sayTest( 'ask' );
    }

    private watchTest( feed : TestFeed ){
        this.closeTest();
        let unlisten = () => {};
        let leave = () => {};
        try {
            unlisten = feed.listen( ( event ) => this.fromTest( event ) );
            leave = feed.watch();
        } catch ( e ) {
            unlisten();
            return;
        }
        this.testFeed = feed;
        this.testSent = false;
        this.testSilent = true;
        if( this.state.testElsewhere ) this.set( { testElsewhere: false } );
        this.testOff = () => {
            unlisten();
            leave();
        };
        // A tab that closes runs no stop(): it lets go as it goes.
        if( ! this.onTestGone && typeof globalThis.addEventListener === 'function' ){
            this.onTestGone = () => this.closeTest();
            globalThis.addEventListener( 'pagehide', this.onTestGone );
        }
        this.fromTest( { type: 'change' } );
    }

    // The test as it is now, in the studio or on a page watching it.
    private fromTest( event : TestEvent ){
        const feed = this.testFeed;
        if( ! feed ) return;
        if( event.type === 'reaction' ){
            this.addReactions( { [ event.kind ]: 1 } );
            return;
        }

        const ended = feed.endedAt !== null;
        const test : TestState = { started_at: feed.startedAt, ended_at: feed.endedAt, watching: feed.watching, watch: ! this.testSent };

        if( this.testSent ){
            const you = this.state.you;
            this.set( { test, chat: feed.chat.slice(), chatConnected: ! ended, ...( ended && you ? { you: { ...you, chat: 'read', mod: true } } : {} ) } );
            return;
        }

        // The stream as a viewer gets it, live with the host's picture, its sound waiting for the host to turn it on.
        this.set( {
            status: 'ready',
            error: null,
            test,
            you: { identity: TEST_IDENTITY, role: 'viewer', name: this.options.offlineHost?.name ?? feed.host.name, chat: 'write', mod: false, stage: false, offline: 'closed' },
            stream: { id: feed.stream, state: ended ? 'ended' : 'live', started_at: feed.startedAt, ended_at: feed.endedAt },
            tiles: ended ? [] : [ this.testTile( feed ) ],
            media: ended ? 'off' : 'live',
            chatConnected: ! ended,
            viewers: feed.watching,
            chat: feed.chat.slice(),
            audioBlocked: this.testSilent,
            reactionsOn: true
        } );
    }

    // The studio closed, or loaded again, without ending its test: shown here as ended.
    private testGone(){
        const feed = this.testFeed;
        if( ! feed ) return;
        let endedAt = Date.now();
        let startedAt = endedAt;
        let id = this.state.stream?.id ?? '';
        try {
            endedAt = feed.endedAt ?? endedAt;
            startedAt = feed.startedAt;
            id = feed.stream;
        } catch ( e ) {}
        this.closeTest();
        const test = this.state.test;
        this.set( {
            stream: { id, state: 'ended', started_at: startedAt, ended_at: endedAt },
            tiles: [],
            media: 'off',
            chatConnected: false,
            viewers: 0,
            test: test ? { ...test, ended_at: endedAt, watching: 0 } : null
        } );
    }

    // The host's tile on a page watching the test, its tracks attached here as the RTC client's are.
    private testTile( feed : TestFeed ) : Tile {
        const { camera, screen, audio, micMuted } = feed.media;
        const shown = new Set( [ camera, screen, ...audio ].filter( ( t ) : t is MediaStreamTrack => Boolean( t ) ).map( ( t ) => t.id ) );
        for( const [ id, track ] of [ ...this.testTracks ] ){
            if( shown.has( id ) ) continue;
            track.detach();
            this.testTracks.delete( id );
        }
        const track = ( t : MediaStreamTrack ) : Track => this.testTrack( t ) as unknown as Track;

        return {
            identity: 'test:' + TEST_IDENTITY,
            name: feed.host.name,
            avatar: feed.host.avatar,
            role: 'host',
            local: false,
            camera: camera ? track( camera ) : null,
            screen: screen ? track( screen ) : null,
            audio: audio.map( track ),
            micMuted,
            // the microphone's comes only while it is on (feedTest)
            screenSound: audio.length > ( micMuted ? 0 : 1 ),
            speaking: false,
            encoder: false
        };
    }

    private testTrack( track : MediaStreamTrack ) : TestTrack {
        const known = this.testTracks.get( track.id );
        if( known && known.mediaStreamTrack === track ) return known;
        const made = new TestTrack( track, this.testSilent );
        this.testTracks.set( track.id, made );
        return made;
    }

    // Lets go of the test this window sends or shows; the studio's own is no longer found by its pages.
    private closeTest(){
        const off = this.testOff;
        this.testOff = null;
        try {
            off?.();
        } catch ( e ) {
            // A studio gone: nothing of it to let go.
        }
        if( this.testFeed && this.testSent ) withdrawTest( this.testFeed );
        this.testFeed = null;
        this.testSent = false;
        for( const track of this.testTracks.values() ) track.detach();
        this.testTracks.clear();
    }

    private stopTestLook(){
        if( this.testTimer ) clearInterval( this.testTimer );
        this.testTimer = null;
        if( this.onTestGone ) globalThis.removeEventListener?.( 'pagehide', this.onTestGone );
        this.onTestGone = null;
    }

    async setCamera( on : boolean ){
        await this.setDevice( 'camera', on );
    }

    async setMicrophone( on : boolean ){
        await this.setDevice( 'microphone', on );
    }

    private async setDevice( device : 'camera' | 'microphone', on : boolean ){
        const lk = await this.media();
        const kind : Track.Kind = device === 'camera' ? lk.Track.Kind.Video : lk.Track.Kind.Audio;
        const track = this.localTracks.find( ( t ) => t.kind === kind );

        if( track ){
            if( on ) await track.unmute(); else await track.mute();
        } else if( on ){
            // Not opened yet: open it beside what is open, and publish it when live.
            const [ added ] = await this.makeTracks( lk )( device === 'camera'
                ? { video: this.cameraOptions( lk ), audio: false }
                : { audio: this.microphoneOptions(), video: false } );
            if( ! added ) return;
            this.localTracks.push( added );
            if( device === 'camera' ){
                this.codecChoice = null;
                this.cameraOpened();
            }
        }

        const devices = { ...this.state.devices, [ device ]: on };
        this.set( { devices } );
        this.followGiven();

        // Live, it goes out at once, from wherever this window is: in the room, or joined again after a reload.
        if( this.live() && this.publishing() && ! this.state.encoder ){
            if( on ) await this.sendHere(); else if( this.state.sentHere ) this.rememberSending();
        }
        this.refreshTiles();
        this.traceSettings();
    }

    // A screen shared: held here like the camera, so a host can share it before going live too, in the preview, and it
    // goes out with the rest on going live; live, or on stage, at once. Its picture
    // is marked as detail (contentHint), so the encoder keeps text sharp before it keeps motion. The browser's own
    // "Stop sharing" ends it as the button does. Answers whether a screen is shared now.
    async setScreenShare( on : boolean ) : Promise<boolean> {
        if( ! on ){
            await this.stopScreen();
            return false;
        }
        if( this.screenTracks.length > 0 ) return true;
        if( ! this.state.canShareScreen || ! this.publishing() || this.state.encoder ) return false;

        const lk = await this.media();
        let tracks : LocalTrack[];
        const asked = this.asksFor();
        try {
            tracks = await ( this.options.createLocalScreenTracks ?? lk.createLocalScreenTracks )( screenCapture( asked ) );
        } catch ( e ) {
            // The browser's picker was closed.
            return false;
        }

        const picture = tracks.find( ( t ) => t.kind === lk.Track.Kind.Video );
        try {
            if( picture ) picture.mediaStreamTrack.contentHint = SCREEN_CONTENT_HINT;
        } catch ( e ) {}
        // not waited for: the share goes on whatever the browser answers, and when
        if( picture ) void steadyScreen( picture.mediaStreamTrack );
        picture?.mediaStreamTrack.addEventListener?.( 'ended', () => {
            if( this.screenTracks.includes( picture ) ) void this.stopScreen();
        } );
        this.screenTracks = tracks;
        this.screenAsked = LINES[ asked ];
        this.screenGives = undefined;
        this.set( { screenSharing: true } );
        this.lookAtScreen();
        this.followGiven();

        // Live: out at once, from wherever this window is (in the room, or joined again after a reload).
        if( this.live() || this.state.onStage ){
            const room = this.live() && this.state.you?.role === 'host' ? await this.publisherRoom() : this.room;
            if( room ){
                await this.publishUnpublished( room );
                if( this.live() ) this.set( { sentHere: true } );
            }
        }
        this.refreshTiles();
        return true;
    }

    // The smaller pictures of the screen that is out, fitted to its shape again whenever it changes (screenLayers()). A tab
    // shared while live is published before its capture has settled on the tab's own shape, and a window resized while
    // shared changes it: the scales it went out with then give sides that may be odd. Looked at each SCREEN_FIT_MS, until
    // the screen is no longer shared. Chrome's alone, whose encoders it is for. One refused, as the RTC client wrote the
    // sender's parameters in between, is tried at the next look. The node's own ceilings on a size (setMeshCaps()) are
    // for cameras alone, so the two never write over each other. The same looks count its frames, each second, for how
    // many a second it is captured at (ScreenPace). The encodings' own limit stays as it went out, the most there is:
    // Chrome captures no more than the highest of them, and an encoder never goes above the one it was made with.
    private screenTimer : ReturnType<typeof setInterval> | null = null;

    private followScreen( track : LocalVideoTrack ){
        this.unfollowScreen();
        if( ! isChromium() ) return;
        const pace = new ScreenPace();
        let looks = 0;
        let fitting = false;
        let held = '';
        const hold = async () => {
            const { least, limit } = pace;
            if( held !== least + ' ' + limit && await steadyScreen( track.mediaStreamTrack, least, limit ) ) held = least + ' ' + limit;
        };
        void hold();
        this.screenTimer = setInterval( () => {
            if( ! this.screenTracks.includes( track ) ){
                this.unfollowScreen();
                return;
            }
            if( fitting ) return;
            fitting = true;
            const count = ++looks % SCREEN_PACE_LOOKS === 0;
            void this.fitScreen( track, pace, count ).then( hold ).finally( () => { fitting = false; } );
        }, SCREEN_FIT_MS );
    }

    private unfollowScreen(){
        if( this.screenTimer ) clearInterval( this.screenTimer );
        this.screenTimer = null;
    }

    private async fitScreen( track : LocalVideoTrack, pace : ScreenPace, count : boolean ){
        try {
            const seen = count && track.sender ? paceLook( await track.sender.getStats() ) : null;
            if( seen ) pace.look( Date.now(), seen );
            const { width = 0, height = 0 } = track.mediaStreamTrack.getSettings();
            // The resolution chosen, as it was captured and went out: `sendQuality` follows once its size is its own.
            const chosen = this.chosen();
            const layers = screenLayers( width, height, chosen, this.state.sendDetail );
            const params = track.sender?.getParameters();
            if( ! params?.encodings?.length ) return;
            let changed = false;
            // The bits of its own size, where the resolution chosen is above Full HD (rowOf()): a tab or a window that
            // changes its size while shared, or a screen brought down a size (followTall()).
            if( width > 0 && height > 0 && LINES[ chosen ] > HARDWARE_CALL_LINES ){
                const top = screenTop( rowOf( Math.min( width, height ), chosen ), this.state.sendDetail );
                [ ...( layers.length === 2 && params.encodings.length === 3 ? layers.map( ( l ) => l.bitrate ) : [] ), top ].forEach( ( bits, i, all ) => {
                    const encoding = params.encodings[ params.encodings.length - all.length + i ]!;
                    if( encoding.maxBitrate === bits ) return;
                    encoding.maxBitrate = bits;
                    changed = true;
                } );
            }
            // Two pictures under the whole one, as it went out; a screen that went whole stays whole.
            if( layers.length === 2 && params.encodings.length === 3 ) layers.forEach( ( l, i ) => {
                if( Math.abs( ( params.encodings[ i ]!.scaleResolutionDownBy ?? 1 ) - l.scale ) <= 0.001 ) return;
                params.encodings[ i ]!.scaleResolutionDownBy = l.scale;
                changed = true;
            } );
            if( changed ) await track.sender!.setParameters( params );
        } catch ( e ) {}
    }

    // This host's camera and shared screen, whichever are open.
    private pictures() : LocalVideoTrack[] {
        return [ ...this.localTracks, ...this.screenTracks ].filter( ( t ) => t.kind === this.lk!.Track.Kind.Video ) as LocalVideoTrack[];
    }

    // A shared screen captured in another size, up to `lines` of them. Chrome makes it larger as well as smaller, a tab, a
    // window and a whole display (158, 2026-12-23).
    private async askScreen( track : LocalVideoTrack, lines : number ){
        const media = track.mediaStreamTrack;
        this.screenAsked = lines;
        this.screenSince = Date.now();
        try {
            await media.applyConstraints( { ...media.getConstraints(), width: { ideal: lines * 16 / 9 }, height: { ideal: lines } } );
        } catch ( e ) {
            // It keeps the size it has.
        }
    }

    // Pictures of more than `most` lines brought down to them at their capture, a camera's as its check does
    // (fitCameraTrack()), under an effect at the source its picture follows. Answers whether any was.
    private async bringDown( tracks : LocalVideoTrack[], most : Resolution, codecs : StreamCodecs ) : Promise<boolean> {
        const lines = LINES[ most ];
        let any = false;
        for( const track of tracks ){
            const { width = 0, height = 0 } = track.mediaStreamTrack.getSettings?.() ?? {};
            if( Math.min( width, height ) <= lines * 1.02 ) continue;
            any = true;
            if( this.isScreen( track ) ){
                await this.askScreen( track, lines );
            } else {
                const source = track.getProcessor?.() ? sourceTrack( track ) : track.mediaStreamTrack;
                await fitCameraTrack( source, codecs.camera, true, height > width ? 2 * Math.round( lines * height / width / 2 ) : lines ).catch( () => 0 );
            }
        }
        if( any ){
            this.set( { lowered: most } );
            if( this.state.sentHere ) this.rememberSending();
        }
        return any;
    }

    // Before they go out, pictures taller than this browser is known to send: above Full HD only where their codec is
    // encoded in hardware, and Ultra HD only from Chrome and its kin, where a picture that falls short is seen and
    // brought down (followTall()).
    private async holdTall( codecs : StreamCodecs ){
        if( LINES[ this.asksFor() ] <= HARDWARE_CALL_LINES ) return;
        for( const track of this.pictures() ){
            const hardware = track.source === this.lk!.Track.Source.ScreenShare ? codecs.hardware.screen : codecs.hardware.camera;
            const most = ! hardware ? '1080p' : isChromium() ? null : '1440p';
            if( most && await this.bringDown( [ track ], most, codecs ) ) this.trace.add( `sent at ${ most } at most: ${ hardware ? 'not Chrome' : 'no encoder in hardware' }` );
        }
    }

    // A picture of more than Full HD that is out, looked at each TALL_LOOK_MS until it ends: every one is brought down a
    // size where this computer does not keep up with it (TallPace), as they share its encoder. Their smaller sizes and
    // their bits are then those of the size they have: a camera's set here, a screen's at the next of its looks
    // (fitScreen()). Chrome's alone, whose statistics say what each size sends.
    private tallTimers = new Set<ReturnType<typeof setInterval>>();

    private followTall( track : LocalVideoTrack, codecs : StreamCodecs ){
        const linesNow = () => {
            const { width = 0, height = 0 } = track.mediaStreamTrack.getSettings?.() ?? {};
            return Math.min( width, height );
        };
        if( ! isChromium() || LINES[ this.asksFor() ] <= HARDWARE_CALL_LINES ) return;
        const pace = new TallPace();
        const out = () => ! this.stopped && ( this.localTracks.includes( track as LocalTrack ) || this.screenTracks.includes( track as LocalTrack ) );
        let looking = false;
        const timer = setInterval( () => {
            if( ! out() ){
                clearInterval( timer );
                this.tallTimers.delete( timer );
                return;
            }
            if( looking || ! track.sender ) return;
            looking = true;
            void ( async () => {
                const lines = linesNow(), lower = lowerLines( lines );
                if( lower === null || ! pace.look( Date.now(), paceLook( await track.sender!.getStats() ) ) || ! out() ) return;
                const most = lower === 1440 ? '1440p' : '1080p';
                this.trace.add( `${ track.source }: this computer does not keep up with ${ lines } lines, brought down to ${ most }` );
                await this.bringDown( this.pictures(), most, codecs );
                const camera = this.localTrack( 'video' ) as LocalVideoTrack | undefined;
                if( camera ) await this.fitCamera( camera, codecs );
            } )().catch( () => {} ).finally( () => { looking = false; } );
        }, TALL_LOOK_MS );
        this.tallTimers.add( timer );
    }

    // The camera's sizes and bits as they go out for the lines it captures now (cameraPublishing()), on the sender it has.
    private async fitCamera( track : LocalVideoTrack, codecs : StreamCodecs ){
        const lines = this.captureLines();
        const params = track.sender?.getParameters();
        if( ! lines || params?.encodings?.length !== 3 ) return;
        const { videoEncoding, videoSimulcastLayers } = this.cameraPublishing( this.lk!, codecs );
        [ ...videoSimulcastLayers!, null ].forEach( ( layer, i ) => {
            params.encodings[ i ]!.scaleResolutionDownBy = layer ? lines / layer.height : 1;
            params.encodings[ i ]!.maxBitrate = layer ? layer.encoding.maxBitrate : videoEncoding!.maxBitrate;
        } );
        await track.sender!.setParameters( params );
    }

    // The sizes of the camera and of the screen that go out, from the first one sent until this client stops: one whose
    // encoder hangs is put on again (hung-size.ts). Chrome's alone, where it was seen and put right.
    private sentWatch : ( () => void ) | null = null;

    private watchSent(){
        if( this.sentWatch || ! isChromium() ) return;
        this.sentWatch = watchSizes( () => this.pictures().flatMap( ( t ) => t.sender ? [ t.sender ] : [] ), ( sender, rid ) => {
            const screen = this.pictures().find( ( t ) => t.sender === sender )?.source === this.lk!.Track.Source.ScreenShare;
            this.trace.add( `${screen ? 'screen' : 'camera'} size ${rid || '?'}: no frame from its encoder, put on again` );
        } );
    }

    // The shared screen's capture ended, with the room gone or going (the stream over, the stage left, the page).
    private stopScreenTracks(){
        this.unfollowScreen();
        for( const track of this.screenTracks ) track.stop();
        this.screenTracks = [];
    }

    // The shared screen gone: out of the room if it was in it, and its capture ended.
    private async stopScreen(){
        const tracks = this.screenTracks;
        if( tracks.length === 0 ) return;
        this.unfollowScreen();
        this.screenTracks = [];
        const room = this.room;
        for( const track of tracks ){
            try {
                if( room ) await room.localParticipant.unpublishTrack( track );
            } catch ( e ) {}
            track.stop();
        }
        this.set( { screenSharing: false } );
        this.followGiven();
        this.refreshTiles();
        this.traceSettings();
    }

    invite( identity : string ){ return this.ack( 'invite', { identity } ); }
    unstage( identity : string ){ return this.ack( 'unstage', { identity } ); }

    // Viewer and stage

    async raiseHand( up : boolean ) : Promise<Ack> {
        const reply = await this.ack( 'hand', { up } );
        if( reply.ok ) this.set( { handRaised: up } );
        return reply;
    }

    // Accepts the host's invitation: the camera and microphone go live in the room, as a guest.
    async acceptStage() : Promise<Ack> {
        const reply = await this.ack( 'stage' );
        if( ! reply.ok ){
            this.set( { invited: false } );
            return reply;
        }

        this.set( { invited: false, onStage: true } );

        try {
            await this.openDevices( true, true );
        } catch ( e ) {
            // No camera or no permission: back to watching.
            await this.leaveStage();
            return { ok: false, error: 'devices' };
        }

        const room = await this.connectMedia( 'publisher', reply.media as MediaSeat );
        if( ! room ){
            await this.leaveStage();
            return { ok: false, error: 'publish_failed' };
        }

        await this.publishUnpublished( room );
        return { ok: true };
    }

    declineStage(){
        this.set( { invited: false } );
    }

    // Off stage by choice: the cloud takes this guest off everyone's stage first, as the host's taking off does, and
    // then this page comes back as a viewer. Leaving the room alone, the guest's session stayed a publisher there until
    // the media server let it go, and the viewer's join, the same person's, waited minutes for it. A cloud before this
    // refuses (`not_host`), and the page leaves the room alone, as it did.
    async leaveStage(){
        const identity = this.state.you?.identity;
        if( this.state.onStage && identity ) await this.ack( 'unstage', { identity } );
        this.backToWatching();
    }

    // Off stage, back to watching: once, whichever comes first, the cloud's word (`unstaged`) or this page's own.
    private backToWatching(){
        if( ! this.state.onStage ) return;
        this.set( { onStage: false, screenSharing: false } );
        this.disconnectMedia();
        this.stopLocalTracks();
        this.stopScreenTracks();
        if( this.state.stream?.state === 'live' ) this.watch( 0 );
    }

    // Everyone

    // A message refused for a timeout says until when, which the chat then holds to. In a test, the test's chat, which
    // the studio and the pages watching it share.
    async sendChat( text : string ) : Promise<Ack> {
        if( this.testFeed ){
            const said = this.testFeed.say( text );
            return said ? { ok: true, id: said.id } : { ok: false, error: 'bad_request' };
        }
        const reply = await this.ack( 'chat', { text } );
        if( ! reply.ok && reply.error === 'timeout' && typeof ( reply as { until? : unknown } ).until === 'number' ){
            this.set( { timeoutUntil: ( reply as unknown as { until : number } ).until } );
        }
        return reply;
    }

    deleteMessage( id : string ){ return this.ack( 'delete', { id } ); }
    // `who`: their name and avatar as a message of theirs has them, kept for the list of the banned when they are gone.
    ban( identity : string, who? : { name : string, avatar : string | null } ){ return this.ack( 'ban', who ? { identity, ...who } : { identity } ); }
    setSlow( seconds : number ){ return this.ack( 'slow', { seconds } ); }

    // Moderators: a message pinned over the chat, someone kept from writing for a while and let back, someone put out
    // of the stream for now, the banned and letting one back, and the whole chat cleared.
    pin( id : string ){ return this.ack( 'pin', { id } ); }
    unpin(){ return this.ack( 'unpin' ); }
    timeOut( identity : string, seconds : number ){ return this.ack( 'timeout', { identity, seconds } ); }
    liftTimeout( identity : string ){ return this.ack( 'untimeout', { identity } ); }
    kick( identity : string ){ return this.ack( 'kick', { identity } ); }
    bans(){ return this.ack( 'bans' ) as Promise<Ack & { bans? : Banned[] }>; }
    unban( identity : string ){ return this.ack( 'unban', { identity } ); }
    clearChat(){ return this.ack( 'clear' ); }

    // Who is here: the signed-in people by name, and how many watch; for moderators, or everyone where the stream says.
    // `everyone`: a moderator's list with the anonymous too, the chat's guests and visitors, each with its `kind`, from a
    // cloud that has them (a cloud before them answers the signed-in alone, without `kind`).
    people( options : { everyone? : boolean } = {} ){
        return this.ack( 'people', options.everyone ? { everyone: true } : {} ) as Promise<Ack & { people? : Person[], watching? : number }>;
    }

    // The host: what everyone sees on stage, where the camera of the one sharing a screen sits over it, and a guest's
    // microphone off.
    setLayout( mode : Layout['mode'], identity? : string ){ return this.ack( 'layout', layoutAsked( mode, identity, this.state.layout.corner ) ); }

    // The host drags the sharer's camera over the screen: here at once, then for everyone through the cloud, which
    // keeps it with the layout. Its left and top as shares of the room the stage leaves it, 0 to 1; null puts it back in
    // the bottom corner.
    async setCorner( corner : Corner | null ) : Promise<Ack> {
        const share = ( n : number ) => Math.round( Math.min( 1, Math.max( 0, Number( n ) || 0 ) ) * 1000 ) / 1000;
        const at = corner ? { x: share( corner.x ), y: share( corner.y ) } : null;
        const before = this.state.layout;
        this.set( { layout: { mode: before.mode, identity: before.identity, ...( at ? { corner: at } : {} ) } } );
        const ack = await this.ack( 'layout', layoutAsked( before.mode, before.identity, at ) );
        if( ! ack.ok && this.state.layout.corner === ( at ?? undefined ) ) this.set( { layout: before } );
        return ack;
    }
    muteGuest( identity : string ){ return this.ack( 'mute', { identity } ); }

    // Nothing while the stream takes no reactions. In a test, the test's, which float in the studio and on its pages.
    react( kind : Reaction ){
        if( this.testFeed ){
            this.testFeed.react( kind );
            return;
        }
        if( this.state.reactionsOn ) this.send( 'react', { kind } );
    }

    // The viewer's choice of picture (VideoChoice), on what arrives now and later.
    setQuality( quality : VideoChoice ){
        if( quality !== this.state.quality ) this.playback.note( 'quality', quality );
        this.set( { quality } );
        this.shareRoom();
        this.capAll();
        this.chunks?.chosen();
    }

    // How far behind live this viewer is to watch, s, on what plays now and later, or null as near as their connection
    // allows (viewer-delay.ts): further behind, a slow moment is played from what they have ahead. Where their connection
    // needs more, the player still goes further back by itself, and stays there for the next stream. At once in chunks, back
    // over what they saw or on to what they had not; over WebRTC, which holds 4 s at most, as the browser gets there. What
    // the cloud says of it holds over this, which a cached page says as it was.
    setDelay( delay : number | null ){
        this.pageDelay = cleanDelay( delay );
        this.keepDelay();
    }

    // The delay as the stream's site has set it, with the stream's state and as it changes (protocol.ts, `delay`): nothing
    // where the cloud says none. One who watches in chunks goes there in a moment of their own (DELAY_SPREAD_MS), anyone
    // else at once, those waiting for the start among them.
    private heardDelay( seconds : unknown ){
        const told = cleanDelay( seconds );
        if( told === null || ( told === this.toldDelay && ( this.delayTimer || told === this.state.delay ) ) ) return;
        this.toldDelay = told;
        if( this.delayTimer ) clearTimeout( this.delayTimer );
        this.delayTimer = null;
        if( this.chunks && this.state.media === 'live' && told !== this.state.delay ){
            this.delayTimer = setTimeout( () => { this.delayTimer = null; this.keepDelay(); }, this.random() * DELAY_SPREAD_MS );
            return;
        }
        this.keepDelay();
    }

    private keepDelay(){
        const to = this.delayTimer ? this.state.delay : this.toldDelay ?? this.pageDelay;
        if( to === this.state.delay ) return;
        this.trace.add( 'delay ' + ( this.state.delay ?? 'auto' ) + ' -> ' + ( to ?? 'auto' ) );
        this.set( { delay: to } );
        this.chunks?.chosen();
        this.holdAgain();
    }

    private capAll(){
        for( const participant of this.room?.remoteParticipants.values() ?? [] ){
            for( const publication of participant.trackPublications.values() ) this.capQuality( publication );
        }
    }

    // A browser that blocked sound until the page was clicked. A test's sound, which waits for the host here.
    async startAudio(){
        if( this.testFeed && ! this.testSent ){
            this.testSilent = false;
            for( const track of this.testTracks.values() ) track.setSilent( false );
            this.set( { audioBlocked: false } );
            return;
        }
        if( this.chunks ){
            this.chunks.startAudio();
            return;
        }
        await this.room?.startAudio();
        if( this.room ) this.set( { audioBlocked: ! this.room.canPlaybackAudio } );
    }

    private live() : boolean {
        return this.state.stream?.state === 'live';
    }

    // What this page counts of a stream from when it went live: the most watching at once, the messages and
    // the reactions, for the host's summary at its end.
    private startTally(){
        this.set( { tally: { peak: this.state.viewers, messages: 0, reactions: 0 }, cost: null } );
    }

    private count( patch : Partial<Tally> ){
        this.set( { tally: { ...this.state.tally, ...patch } } );
    }

    // Each reaction is its emoji, the name a cloud of before passes on taken as its emoji.
    private addReactions( counts : Partial<Record<Reaction, number>> ){
        const now = Date.now();
        const added : FloatingReaction[] = [];

        for( const [ sent, n ] of Object.entries( counts ) as [ Reaction, number ][] ){
            const kind = Object.prototype.hasOwnProperty.call( REACTION_EMOJI, sent ) ? REACTION_EMOJI[ sent ]! : sent;
            for( let i = 0; i < Math.min( Number( n ) || 0, 8 ); i++ ) added.push( { id: ++this.reactionSeq, kind, at: now + i * 120 } );
        }

        this.set( { reactions: [ ...this.state.reactions, ...added ].slice( -REACTIONS_SHOWN ) } );

        if( ! this.reactionTimer ){
            this.reactionTimer = setInterval( () => {
                const cut = Date.now() - REACTION_LIFE_MS;
                const kept = this.state.reactions.filter( ( r ) => r.at > cut );
                if( kept.length !== this.state.reactions.length ) this.set( { reactions: kept } );
                if( kept.length === 0 && this.reactionTimer ){
                    clearInterval( this.reactionTimer );
                    this.reactionTimer = null;
                }
            }, 500 );
        }
    }
}
