/**
 * A room on the mesh: a group call, a call between two people that became one, or the room a call between two people
 * moves to when neither the direct path nor TURN carries it. The page gets its place from the server with the site's
 * token, then joins with the mesh's room client, which walks busy nodes, waits for a place and moves when a node goes.
 *
 * **End to end encrypted** when the site gives a key: a call's rooms always, a group call's when its plugin says so
 * (the PHP package's `calls()`, `encrypt`). Every frame is encrypted in the browser with the key everyone in the room
 * shares, which only the site gives out, so the mesh forwards what it can't read, as a direct call's media is.
 */
import { Listeners, type Listener } from '../channel.js';
import { RealtimeError, type RealtimeErrorEvent } from '../errors.js';
import type { Keyring } from '../keys.js';
import { listDevices, LocalDevices, type DeviceLists, type DeviceOptions } from './devices.js';
import type { Invite } from './invite.js';
import { encryptionWorker, kitSource, liveKitSource, type LiveKit, type MediaSource, MESH_JOIN_BUDGET_MS } from './media.js';
import type { P2PQuality } from '../calls/types.js';
import { probeCodecCaps } from '../calls/codecs.js';
import { watchCameraEncoder } from '../calls/encoder-watch.js';
import { watchRoomMic } from '../calls/mic-ceiling.js';
import { callUserOf, type CallUser } from '../calls/users.js';
import { checkedCameraChoice, meshCameraReport, reportMeshCamera } from '../calls/camera-check.js';
import { applyViewSettings, roomPolicy, roomSettings } from '../calls/room-settings.js';
import { StallWatch, type StallStream, type Stalled } from '../calls/stall-watch.js';
import { AWAY_MS, awayFor, BYE_TOPIC } from '../calls/away.js';
import {
    applyNowDelayMs, applyScreenSettings, cameraPublish, cameraPublishChanged, cameraTune, fitCameraTrack, hardwareFromCaps, micPublish, roomCallChoice, roomPixelDensity,
    prepareRoomScreen, screenCodecFor, screenEncoding, screenPublish, screenVideoMode, type CallLayer, type CallSettings, type CameraChoice, type CameraCodec, type CameraCodecCaps, type CodecPolicy,
} from '../calls/room-publish.js';
import {tryRoomUpload} from '../calls/room-upload.js';

/** How a connection is, as the media server rates it, or as a call between two measures it. */
export type CallQuality = P2PQuality;

/** A track another person sends: show it with `attach( element )`, stop with `detach()`. */
export interface RemoteTrack {
    readonly mediaStreamTrack: MediaStreamTrack;
    attach(element: HTMLMediaElement): HTMLMediaElement;
    detach(element?: HTMLMediaElement): HTMLMediaElement[];
}

/** Another person in a room, as the room shows them. */
export interface Person {
    /** The room's name for them: `user_<id>`. */
    identity: string;
    /** Their user id on the site: a number for an id of digits (a visitor's negative one too), else the id of text the site gave. */
    user: CallUser | null;
    /** What the site's token said about them: their name, their picture … opened (the site seals it with the day's key). */
    info: unknown;
    camera: RemoteTrack | null;
    microphone: RemoteTrack | null;
    screen: RemoteTrack | null;
    screenAudio: RemoteTrack | null;
    speaking: boolean;
    /** Whether they may send their camera, microphone and screen: the site's rule, or what its server changed since. */
    publish: boolean;
    /**
     * Their camera or screen as the media server paused it for this page, whose download can't carry it now: the
     * picture stays on its last frame until it comes again, by itself, and a screen should say why.
     */
    cameraPaused: boolean;
    screenPaused: boolean;
    /** How their connection is, as the media server rates it: `person` comes again when it changes. */
    quality: CallQuality;
    /**
     * They left and may come back (a reload, a dropped connection, a move between nodes): their tile is kept, with no
     * media, marked so, until they are back (`person`) or `person_left` after the wait (20 s). `person_away` says it.
     */
    reconnecting: boolean;
    /**
     * Their media stopped reaching the media server while they are still in the room, as the mesh says it: `video` when
     * only their camera stopped, `all` when their sound did too. Null while it arrives, or from a server that doesn't say.
     */
    stalled: Stalled | null;
    /** A host holds their microphone off (`holdMic()`), or Mute Everyone does, until it is let go. */
    micHeld: boolean;
}

/** What this page may do in the room, as the media server holds it now. */
export interface RoomPermissions {
    /** Send its camera, microphone and screen. */
    publish: boolean;
    /** Get those of the others. */
    subscribe: boolean;
    /** Host the call, as its rule's `admin` said: `moderate()` mutes, lets speak and removes the others. */
    admin?: boolean;
    /**
     * Its microphone is held off by a host or Mute Everyone, its camera and screen still allowed: `setMicrophone( true )`
     * rejects with `mic_held` until a host lets it go (`permissions` again).
     */
    micHeld?: boolean;
}

/**
 * What a host does to someone else in a group call (`moderate()`): `mute` turns their microphone off once, which they
 * may turn on again, `speak` lets a listener send, `listen` makes a speaker a listener, `remove` takes them out (a kick:
 * a new token takes them back in, unless the call is locked). `spotlight` puts someone, the host too, on the main tiles
 * for everyone (up to four, the room's `spotlight`), and `unspotlight` takes them off, or everyone with no user.
 *
 * Offered only where `acts` names them (a server and an app's package that know them): `ban` keeps them out for the
 * minutes given, by default until the call ends, and `unban` lets them in again; `hold_mic` holds their microphone off
 * until the call ends, and `release_mic` lets it go; `rules` sets the room's rules (`RoomRules`); `ask` asks them to turn
 * on their camera or microphone; `end` ends the call for everyone.
 */
export type ModerationAct =
    | 'mute' | 'speak' | 'listen' | 'remove' | 'spotlight' | 'unspotlight'
    | 'ban' | 'unban' | 'hold_mic' | 'release_mic' | 'rules' | 'ask' | 'end';

/**
 * What a group call offers, as the realtime server's place and the app's server package both name it (`acts`): the
 * screen shows a control only for an act named here. `hand` is raising hands, for everyone; the rest are a host's.
 */
export type CallAct = 'remove' | 'ban' | 'listen' | 'speak' | 'mute' | 'hold_mic' | 'release_mic' | 'rules' | 'hand' | 'ask' | 'end' | 'spotlight';

/** Every act, in the order the protocol lists them. */
export const CALL_ACTS: readonly CallAct[] = ['remove', 'ban', 'listen', 'speak', 'mute', 'hold_mic', 'release_mic', 'rules', 'hand', 'ask', 'end', 'spotlight'];

/** What every server and package took before `acts` was named (1.1.0): a host's mute, speak, listen, remove and spotlight. */
export const BASE_ACTS: readonly CallAct[] = ['remove', 'listen', 'speak', 'mute', 'spotlight'];

/**
 * What a group call offers: the acts both the realtime server's place and the app's package name, in CALL_ACTS's order;
 * BASE_ACTS where either names none, as a 1.1.0-era server or package does, so nothing new is offered there.
 */
export function actsOf(server: unknown, app: unknown): CallAct[] {
    if (!Array.isArray(server) || !Array.isArray(app)) return [...BASE_ACTS];
    return CALL_ACTS.filter((act) => server.includes(act) && app.includes(act));
}

/** The act a ModerationAct needs offered. */
const ACT_OF: Record<ModerationAct, CallAct> = {
    mute: 'mute', speak: 'speak', listen: 'listen', remove: 'remove', spotlight: 'spotlight', unspotlight: 'spotlight',
    ban: 'ban', unban: 'ban', hold_mic: 'hold_mic', release_mic: 'release_mic', rules: 'rules', ask: 'ask', end: 'end',
};

/**
 * The room's rules, which hold until it empties: `broadcast` mode lets only those a host promotes send, `locked` keeps
 * out anyone who wasn't in the call (someone who was gets back in after a reload, unless removed), `muted` holds every
 * microphone off but a host's. The room's metadata, so a page that joins later has them, and every host's screen follows.
 */
export interface RoomRules {
    mode: 'broadcast' | 'participatory';
    locked: boolean;
    muted: boolean;
}

/** What a host may ask someone to turn on. */
export type AskDevice = 'camera' | 'microphone';

/** What the person asked answers, as Better Messages' screen says it: turned on, not now, the browser blocked it, no such device, in use. */
export type AskAnswer = 'on' | 'not_now' | 'blocked' | 'no_device' | 'busy';

export const ASK_ANSWERS: readonly AskAnswer[] = ['on', 'not_now', 'blocked', 'no_device', 'busy'];

/** A host asks this page's user to turn on a camera or microphone (`ask`): the ask's id, what, and which host. */
export interface CallAsk {
    id: string;
    devices: AskDevice[];
    by: CallUser | null;
}

/** Someone's answer to this page's ask (`ask_answer`), sent to this page alone. */
export interface CallAskAnswer {
    id: string;
    answer: AskAnswer;
    from: CallUser | null;
}

/** What the calls route answers a host's act: whether it changed anything, an ask's id, the rules now. */
export interface ModerationAnswer {
    done: boolean;
    id?: string;
    rules?: Partial<RoomRules>;
}

/** What a host's act carries beyond its user: a ban's minutes, an ask's devices, the rules to set. */
export interface ModerationOptions {
    minutes?: number;
    devices?: AskDevice[];
    rules?: Partial<RoomRules>;
}

/** The topics of an ask over the room: the server's to the person, and their answer to the host. */
const ASK_TOPIC = 'realtime-ask';
const ASK_ANSWER_TOPIC = 'realtime-ask-answer';

/** The media server's TrackSource for a microphone in a participant's `canPublishSources`, or the token's name for it. */
const MICROPHONE_SOURCES: unknown[] = [2, 'microphone', 'MICROPHONE'];

/** Whether permissions that let a page send leave its microphone out: an empty list is every source. */
function holdsMic(publish: boolean, sources: unknown): boolean {
    return publish && Array.isArray(sources) && sources.length > 0 && !sources.some((source) => MICROPHONE_SOURCES.includes(source));
}

/** A room's rules as its metadata says them: participatory, unlocked and unmuted where it says nothing. */
export function rulesOf(metadata: unknown): RoomRules {
    const rules = parsed(metadata)?.rules;
    const on = (value: unknown) => value === true || value === 1 || value === '1';
    return { mode: rules?.mode === 'broadcast' ? 'broadcast' : 'participatory', locked: on(rules?.locked), muted: on(rules?.muted) };
}

/** Whose hands are up in a room, as its metadata says: the media server's identities, once each, in the order raised. */
export function handsOf(metadata: unknown): string[] {
    const list = parsed(metadata)?.hands;
    return Array.isArray(list) ? [...new Set<string>(list.filter((v: unknown): v is string => typeof v === 'string' && v !== ''))] : [];
}

function parsed(metadata: unknown): any {
    try {
        return typeof metadata === 'string' && metadata !== '' ? JSON.parse(metadata) : null;
    } catch {
        return null;
    }
}

export type GroupCallState = 'connecting' | 'waiting' | 'connected' | 'reconnecting' | 'ended';

/** Where a room is, as the server's `room` answer and a hand-off name it. */
export interface GroupCallPlace {
    server: string;
    token: string;
    iceServers?: RTCIceServer[];
    /** The realtime server holds this page's microphone off as it joins (a host's hold, or Mute Everyone). */
    micHeld?: boolean;
}

/** A group call made from a call between two people: who may be rung into it, and the rings so far. */
export interface GroupLink {
    /** The group call's id: the call's it was made from. */
    id: string;
    /** What the page sends the app's route to ring someone into this call (`callToken( user, to, { into: ref } )`). */
    ref: string;
    add(user: CallUser): Promise<Invite>;
    invites(): Invite[];
}

export interface RoomExtras {
    /** The key everyone in the room encrypts their media with, which only the site gives out, and the worker that does it. */
    encryption?: { key: string; worker: Worker };
    group?: GroupLink;
    /** A named group call's moderation, through the site's calls route (Calls.group()). */
    moderate?: (act: ModerationAct, user: CallUser | null, options?: ModerationOptions) => Promise<ModerationAnswer>;
    /** A named group call's hands, through the site's calls route: this page's own, or a host lowering another's (or everyone's, null). */
    hand?: (up: boolean, user?: CallUser | null) => Promise<boolean>;
    /** What the server's place and the app's package both offer (actsOf()); by default BASE_ACTS where there is a moderator. */
    acts?: CallAct[];
    /** A named group call's recording, through the site's calls route (Calls.group()). */
    record?: (action: 'start' | 'stop', recording?: string) => Promise<GroupRecording>;
    /** Whether the site's answer said this page's user may record it. */
    mayRecord?: boolean;
}

/** A group call's recording, as the site's calls route answers: its id, and its state (`recording`, `stopping` …). */
export interface GroupRecording {
    id: string;
    state: string;
}

/** Who is in a room's spotlight, as its metadata says: the media server's identities, once each, at most four. */
export function spotlightOf(metadata: unknown): string[] {
    let value: any = null;
    try {
        value = typeof metadata === 'string' && metadata !== '' ? JSON.parse(metadata) : null;
    } catch {
        value = null;
    }
    const list = Array.isArray(value?.spotlight) ? value.spotlight : [];
    return [...new Set<string>(list.filter((v: unknown): v is string => typeof v === 'string' && v !== ''))].slice(0, 4);
}

const refused = (code: string) => new RealtimeError(code);

/** The media server's rating of a connection, in the words a call between two uses. */
const QUALITIES: CallQuality[] = ['excellent', 'good', 'poor', 'lost', 'unknown'];
const qualityOf = (value: unknown): CallQuality => (QUALITIES.includes(value as CallQuality) ? (value as CallQuality) : 'unknown');

/**
 * Why the room let this page go, as `ended` says it: `removed` when the site's server took them out (remove(), the media
 * server's PARTICIPANT_REMOVED), `closed` when it ended the call for everyone (end(), ROOM_DELETED), else the media
 * server's own reason after `disconnected:`. The call screen says the first two to the user (an SDK review, 2026-10-14:
 * a removed person saw the window go, with no word why).
 */
function disconnectedBy(reason: unknown): string {
    if (reason === 4) return 'removed';
    if (reason === 5) return 'closed';
    return 'disconnected' + (reason !== undefined ? ':' + String(reason) : '');
}

/**
 * What a place's token lets this page do, before the room says so itself as it connects: its media grant, which the
 * realtime server writes from the site's rule and its `permit` since. Null for a token it can't read.
 */
function grantedBy(token: string): RoomPermissions | null {
    try {
        const claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
        const video = claims?.video;
        if (!video || typeof video !== 'object') return null;
        const publish = video.canPublish !== false;
        return {
            publish,
            subscribe: video.canSubscribe !== false,
            ...(video.roomAdmin === true ? { admin: true } : {}),
            ...(holdsMic(publish, video.canPublishSources) ? { micHeld: true } : {}),
        };
    } catch {
        return null;
    }
}

/**
 * A room, its encryption worker started first when the site gave a key: refused with `encryption_unsupported` in a
 * browser that can't encrypt each frame, since it could neither send to the others nor see what they send.
 */
export async function openRoom(
    lib: LiveKit,
    options: Record<string, unknown>,
    keys: Keyring | null,
    extras: { key?: string | null; worker?: string; rooms?: string } & Omit<RoomExtras, 'encryption'> = {},
): Promise<GroupCall> {
    const named = { group: extras.group, moderate: extras.moderate, record: extras.record, mayRecord: extras.mayRecord, hand: extras.hand, acts: extras.acts };
    if (!extras.key) return new GroupCall(lib, options, keys, named);
    if (!lib.ExternalE2EEKeyProvider || !lib.isE2EESupported?.()) throw refused('encryption_unsupported');
    const worker = await encryptionWorker(extras.worker, extras.rooms);
    return new GroupCall(lib, options, keys, { encryption: { key: extras.key, worker }, ...named });
}

const userOf = (identity: string): CallUser | null => (identity.startsWith('user_') ? callUserOf(identity.slice('user_'.length)) : null);

const infoOf = (metadata: unknown): unknown => {
    if (typeof metadata !== 'string' || metadata === '') return null;
    try {
        return JSON.parse(metadata);
    } catch {
        return null;
    }
};

/** What a group call's events give their listeners. */
export interface GroupCallEvents {
    state: [state: GroupCallState];
    waiting: [wait: { until: number; reason: string }];
    person: [person: Person];
    person_left: [person: Person];
    /** Someone left and may come back: their tile is kept, `reconnecting`, until `person` (back) or `person_left`. */
    person_away: [person: Person];
    /** Someone's media stopped reaching the media server, or arrives again: their `stalled`. */
    stalled: [person: Person];
    /** The room's rules changed, by any host: as it joins too. */
    rules: [rules: RoomRules];
    /** The hands up changed, by their users, in the order raised: as it joins too. */
    hands: [users: CallUser[]];
    /** A host asks this page's user to turn on a camera or microphone: `answerAsk()`. */
    ask: [ask: CallAsk];
    /** Someone answered this page's ask (`askToTurnOn()`). */
    ask_answer: [answer: CallAskAnswer];
    speakers: [people: Person[]];
    invite: [invite: Invite];
    permissions: [can: RoomPermissions];
    spotlit: [users: CallUser[]];
    /** @deprecated The same by the media server's identities: `spotlit` names users, as a host's acts take them. */
    spotlight: [identities: string[]];
    recording: [recording: boolean];
    autoplay_blocked: [];
    quality: [quality: CallQuality];
    error: [error: RealtimeErrorEvent];
    ended: [reason: string];
}

/**
 * A room the page is in. Events: `state` (GroupCallState), `waiting` ({ until, reason }: the mesh is finding a place),
 * `person` (Person: someone arrived, or came back, or what they send, may send or how their connection is changed),
 * `person_away` (Person: they left and may come back, their tile kept for 20 s, marked `reconnecting`), `person_left`
 * (Person: gone), `stalled` (Person: their media stopped arriving, or arrives again), `rules` (RoomRules), `hands`
 * (user ids), `ask` (CallAsk: a host asks this page's user to turn something on), `ask_answer` (CallAskAnswer),
 * `speakers` (Person[]), `invite` (Invite: someone is rung into this group call), `permissions`
 * (RoomPermissions: the site's server changed what this page may do), `spotlit` (user ids: who a host put on the main
 * tiles for everyone changed), `recording` (boolean: the room's recording flag changed, whoever started or stopped it),
 * `autoplay_blocked` (a click must start the sound: `startAudio()`), `quality` (this page's own connection changed),
 * `error` ({ code }: `publish_failed`, `encryption_failed`), and `ended` (the reason).
 */
export class GroupCall {
    state: GroupCallState = 'connecting';
    /** @internal The room client's own room. */
    readonly livekit: any;
    /** Whether everyone's media in it is encrypted end to end, with a key only the site gives out. */
    readonly encrypted: boolean;
    /** The group call's id, for a call between two people that became one; null for any other room. */
    readonly group: string | null;
    private readonly listeners = new Listeners();
    private readonly published = new Map<MediaSource, any>();
    private readonly wanted = new Map<MediaSource, MediaStreamTrack>();
    // What the place's token said this page may do, until the room says it (can).
    private granted: RoomPermissions | null = null;
    private readonly encryption: { key: string; worker: Worker; provider: { setKey(key: string): Promise<void> } } | null = null;
    private readonly link: GroupLink | null;
    private readonly moderator: RoomExtras['moderate'] | null;
    private readonly recorder: RoomExtras['record'] | null;
    private readonly mayRecord: boolean;
    private readonly hander: RoomExtras['hand'] | null;
    /**
     * What this group call offers (CallAct): the acts the realtime server's place and the app's package both name, so a
     * screen shows a control only for those. Today's five host acts with a 1.1.0-era server or package, none in a room
     * with no host acts (a call's own room).
     */
    readonly acts: readonly CallAct[];
    // The tiles of those who left and may come back, by identity, and when each one's bye came (away.ts).
    private readonly away = new Map<string, { person: Person; timer: ReturnType<typeof setTimeout> }>();
    private readonly byes = new Map<string, number>();
    private readonly stalls = new StallWatch();
    // The rules and hands last said, so each is said once a change.
    private saidRules = '';
    private saidHands = '';
    // The microphone held as this page joined (its place's `mic_held`), until the room's permissions change.
    private heldAtJoin = false;
    private ended = false;
    // What setCamera(), setMicrophone() and setScreenShare() opened; a call that became this one hands over its own.
    private local: LocalDevices = new LocalDevices((source, track) => this.setTrack(source, track), () => roomSettings(this.livekit));

    /**
     * @param keys the page's keyring, which opens what the site said about each person; a person whose key it has to ask
     *             the site for comes again as `person` once it has it.
     * @param extras the key and worker of an encrypted room (openRoom() starts the worker), and a group call's link.
     */
    constructor(private readonly lib: LiveKit, options: Record<string, unknown> = {}, private readonly keys: Keyring | null = null, extras: RoomExtras = {}) {
        if (extras.encryption && lib.ExternalE2EEKeyProvider) {
            const provider = new lib.ExternalE2EEKeyProvider();
            this.encryption = { ...extras.encryption, provider };
            options = { ...options, encryption: { keyProvider: provider, worker: extras.encryption.worker } };
        }
        this.encrypted = this.encryption !== null;
        this.link = extras.group ?? null;
        this.moderator = extras.moderate ?? null;
        this.recorder = extras.record ?? null;
        this.mayRecord = !!extras.mayRecord;
        this.hander = extras.hand ?? null;
        // A host's acts need the calls route, and hands their own way to it.
        this.acts = (extras.acts ?? (this.moderator ? BASE_ACTS : [])).filter((act) => (act === 'hand' ? !!this.hander : !!this.moderator));
        this.group = this.link?.id ?? null;
        // Two connections, a publisher and a subscriber, as Better Messages' call client asks: the mesh's mediasoup
        // engine doesn't serve one connection both ways (/rtc/v1), so asking for it costs a refused try on every join.
        // Tiles ask layers at the screen's pixel density up to 1.5, as Better Messages' (room-publish.ts).
        this.livekit = new lib.Room({
            adaptiveStream: { pixelDensity: roomPixelDensity((globalThis as { devicePixelRatio?: number }).devicePixelRatio) },
            dynacast: true,
            singlePeerConnection: false,
            // A page that closes or reloads doesn't leave: the mesh reports a lost signal, so the others keep its tile
            // for its return (away.ts), as Better Messages' room does; a hang-up leaves, with its bye.
            disconnectOnPageLeave: false,
            ...options,
        });
        const E = lib.RoomEvent;
        // Nothing after the room ended: the room client still says who left as it disconnects. Someone kept away is back
        // once the room has them again; until then nothing of their old session says they are.
        const changed = (participant: any) => {
            if (this.ended || !participant) return;
            if (this.away.has(participant.identity)) {
                if (this.livekit.remoteParticipants.get(participant.identity) !== participant) return;
                this.back(participant.identity);
            }
            this.listeners.fire('person', [this.person(participant)], false);
        };

        this.livekit.on(E.ParticipantConnected, (participant: any) => {
            if (participant) this.byes.delete(participant.identity);
            changed(participant);
        });
        this.livekit.on(E.ParticipantMetadataChanged, (_old: unknown, participant: any) => participant && !participant.isLocal && changed(participant));
        this.livekit.on(E.TrackSubscribed, (_track: any, _publication: any, participant: any) => changed(participant));
        this.livekit.on(E.TrackUnsubscribed, (_track: any, _publication: any, participant: any) => changed(participant));
        // Once a track is gone, as the person sends it no more (a camera turned off), so it is not still among theirs, which
        // the unsubscribe before it may say (an SDK review, 2026-10-14: a camera turned off left a dark tile, no name on it).
        if (E.TrackUnpublished) this.livekit.on(E.TrackUnpublished, (_publication: any, participant: any) => participant && !participant.isLocal && changed(participant));
        this.livekit.on(E.TrackMuted, (_publication: any, participant: any) => participant && !participant.isLocal && changed(participant));
        this.livekit.on(E.TrackUnmuted, (_publication: any, participant: any) => participant && !participant.isLocal && changed(participant));
        // The media server paused someone's camera or screen for this page's download, or sends it again (cameraPaused).
        if (E.TrackStreamStateChanged) this.livekit.on(E.TrackStreamStateChanged, (_publication: any, _state: unknown, participant: any) => participant && !participant.isLocal && changed(participant));
        // Someone left: kept a while, marked reconnecting, when they may come back (away.ts), else gone at once.
        this.livekit.on(E.ParticipantDisconnected, (participant: any, reason?: number) => {
            if (this.ended || !participant || participant.isLocal) return;
            this.departed(participant, reason);
        });
        // The site's server changed what someone may do (its `permit`): this page's, or another person's.
        this.livekit.on(E.ParticipantPermissionsChanged, (_previous: unknown, participant: any) => {
            if (this.ended || !participant) return;
            if (!participant.isLocal) return changed(participant);
            // The room's permissions say it from here on: a change once joined, not the first word as it connects.
            if (this.state === 'connected' || this.state === 'reconnecting') this.heldAtJoin = false;
            const can = this.can;
            // The media server took down what it sent: nothing of it is sent again on a reconnect, nor kept for later.
            if (!can.publish) {
                this.published.clear();
                this.wanted.clear();
                this.local.release();
            } else if (can.micHeld && (this.wanted.has('microphone') || this.published.has('microphone'))) {
                // A host holds the microphone off: it stops and closes, as a listener's devices do, and once let go the
                // person turns it on again themselves.
                void this.setTrack('microphone', null);
            }
            this.listeners.fire('permissions', [can], false);
            // Let speak: what the page set while it could not send goes out now, with no second try of its own.
            if (can.publish) void this.publishWanted();
        });
        this.livekit.on(E.ActiveSpeakersChanged, (speakers: any[]) =>
            !this.ended && this.listeners.fire('speakers', [speakers.filter((p) => !p.isLocal).map((p) => this.person(p))], false));
        // A host's spotlight, the room's rules and the hands up, kept in the room's metadata by the realtime server.
        if (E.RoomMetadataChanged) {
            this.livekit.on(E.RoomMetadataChanged, () => {
                if (this.ended) return;
                this.spotlightChanged();
                this.stateChanged();
            });
        }
        // What comes over the room: a host's ask from the realtime server, an answer to this page's, someone's bye.
        if (E.DataReceived) this.livekit.on(E.DataReceived, (payload: Uint8Array, participant?: any, _kind?: unknown, topic?: string) => !this.ended && this.received(payload, participant, topic));
        // Whose media stopped reaching the media server (stall-watch.ts), as the mesh says it (rtc-client 1.0.25).
        if (E.MeshSourcesDryChanged) this.livekit.on(E.MeshSourcesDryChanged, () => !this.ended && this.readStalls());
        // The browser holds the sound back until a click (startAudio()), as a call between two says it too.
        if (E.AudioPlaybackStatusChanged) this.livekit.on(E.AudioPlaybackStatusChanged, () => !this.ended && this.livekit.canPlaybackAudio === false && this.listeners.fire('autoplay_blocked', [], false));
        // How a connection is: this page's own by `quality`, someone else's as they come again.
        if (E.ConnectionQualityChanged) {
            this.livekit.on(E.ConnectionQualityChanged, (quality: unknown, participant: any) => {
                if (this.ended || !participant) return;
                if (participant.isLocal) this.listeners.fire('quality', [qualityOf(quality)], false);
                else changed(participant);
            });
        }
        // The media server's flag that the room is recorded, which late joiners read too (`isRecording`).
        if (E.RecordingStatusChanged) this.livekit.on(E.RecordingStatusChanged, (on: boolean) => !this.ended && this.listeners.fire('recording', [!!on], false));
        // The node's settings changed (rtc-client 1.0.23): the live ones taken now, a camera's ceilings by the room client
        if (E.MeshSettingsChanged) this.livekit.on(E.MeshSettingsChanged, (settings: CallSettings, changed: string[]) => this.settingsChanged(settings, changed));
        this.livekit.on(E.Reconnecting, () => this.setState('reconnecting'));
        this.livekit.on(E.Reconnected, () => this.setState('connected'));
        this.livekit.on(E.Disconnected, (reason: unknown) => this.finish(disconnectedBy(reason)));
        if (E.EncryptionError) this.livekit.on(E.EncryptionError, (error: unknown) => this.listeners.fire('error', [{ code: 'encryption_failed', error }], false));
    }

    on<K extends keyof GroupCallEvents>(event: K, fn: (...args: GroupCallEvents[K]) => void): this;
    on(event: keyof GroupCallEvents, fn: Listener): this {
        this.listeners.on(event, fn);
        return this;
    }

    off<K extends keyof GroupCallEvents>(event: K, fn?: (...args: GroupCallEvents[K]) => void): this;
    off(event: keyof GroupCallEvents, fn?: Listener): this {
        this.listeners.off(event, fn);
        return this;
    }

    /** Joins the room at its place. */
    async connect(place: GroupCallPlace): Promise<void> {
        // What the page may do is known at once, from the place's token: a listener is never taken for a speaker while
        // the room connects.
        this.granted = grantedBy(place.token);
        // The realtime server's word that it holds the microphone, where the token doesn't say it in its sources.
        if (place.micHeld) this.granted = { ...(this.granted ?? { publish: true, subscribe: true }), micHeld: true };
        // Held as it joins until the room's permissions change, should the room's own not carry the hold.
        this.heldAtJoin = !!this.granted?.micHeld;
        const before = this.can;
        this.setState('connecting');
        this.server = place.server;
        if (this.encryption) {
            // Before the connect, so nothing this page sends ever leaves it unencrypted.
            await this.encryption.provider.setKey(this.encryption.key);
            await this.livekit.setE2EEEnabled(true);
        }
        await this.livekit.connect(place.server, place.token, {
            autoSubscribe: true,
            ...(place.iceServers?.length ? { rtcConfig: { iceServers: place.iceServers } } : {}),
            // The mesh's client: how long a join waits for a place, and what it waits on.
            meshJoinBudgetMs: MESH_JOIN_BUDGET_MS,
            onMeshWait: (wait: { until: number; reason: string }) => {
                this.setState('waiting');
                this.listeners.fire('waiting', [wait], false);
            },
        });
        if (this.ended) {
            this.livekit.disconnect();
            return;
        }
        this.setState('connected');
        this.micWatch ??= watchRoomMic(() => this.livekit.localParticipant);
        // The room has the last word: the site's server may have changed it since the token was signed.
        const now = this.can;
        if (now.publish !== before.publish || now.subscribe !== before.subscribe || !!now.micHeld !== !!before.micHeld) this.listeners.fire('permissions', [now], false);
        await this.publishWanted();
        for (const participant of this.livekit.remoteParticipants.values()) this.listeners.fire('person', [this.person(participant)], false);
        // A spotlight already on as the page joins, as the room had it.
        if (this.spotlight.length) this.spotlightChanged();
        // The rules and the hands up, as the room has them: said once as it joins, then as they change.
        this.stateChanged(true);
    }

    /** The rules and hands, each said when it changed (or as the room joins). */
    private stateChanged(joining = false): void {
        const rules = this.rules;
        const ruleText = JSON.stringify(rules);
        if (joining || ruleText !== this.saidRules) {
            this.saidRules = ruleText;
            this.listeners.fire('rules', [rules], false);
        }
        const hands = handsOf(this.livekit.metadata);
        const handText = JSON.stringify(hands);
        if (joining || handText !== this.saidHands) {
            this.saidHands = handText;
            this.listeners.fire('hands', [this.hands], false);
        }
    }

    /**
     * The room's rules (Broadcast Mode, Lock and Mute Everyone), as the realtime server keeps them in its metadata until
     * the room empties: participatory, unlocked and unmuted from a server that keeps none. `rules` when they change.
     */
    get rules(): RoomRules {
        return rulesOf(this.livekit.metadata);
    }

    /** Whose hands are up, by their user ids, in the order raised: room state until lowered or their owner leaves. */
    get hands(): CallUser[] {
        return handsOf(this.livekit.metadata).map(userOf).filter((user): user is CallUser => user !== null);
    }

    /** Whether this page's user has a hand up. */
    get handRaised(): boolean {
        const me = this.livekit.localParticipant?.identity;
        return !!me && handsOf(this.livekit.metadata).includes(me);
    }

    private spotlightChanged(): void {
        this.listeners.fire('spotlight', [this.spotlight], false);
        this.listeners.fire('spotlit', [this.spotlit], false);
    }

    /**
     * Who a host put on the main tiles for everyone, in the order they were, by their user ids, as `spotlightOn()` takes
     * them: the room's state, so a page that joins later has it too.
     */
    get spotlit(): CallUser[] {
        return this.spotlight.map(userOf).filter((user): user is CallUser => user !== null);
    }

    /**
     * The same by the media server's identity (Person's `identity`, `self`'s for this page's own user).
     * @deprecated `spotlit` names users, as a host's acts take them.
     */
    get spotlight(): string[] {
        return spotlightOf(this.livekit.metadata);
    }

    /** How this page's own connection is, as the media server rates it (`quality` when it changes). */
    get quality(): CallQuality {
        return qualityOf(this.livekit.localParticipant?.connectionQuality);
    }

    /** Whether the browser holds the sound back until a click: `autoplay_blocked` says so as it happens. */
    get audioBlocked(): boolean {
        return this.livekit.canPlaybackAudio === false;
    }

    /** The sound of the others, where the browser held it back: call it from a click, such as a Turn On Sound button. */
    async startAudio(): Promise<void> {
        await this.livekit.startAudio?.();
    }

    /** What this page may do in the room now: the site's rule, or what its server changed since (`permissions`). */
    get can(): RoomPermissions {
        const permissions = this.livekit.localParticipant?.permissions;
        // Hosting is the token's alone: the room's own permissions don't carry it.
        const admin = this.granted?.admin ? { admin: true } : {};
        if (permissions) {
            const publish = permissions.canPublish ?? true;
            const micHeld = holdsMic(publish, permissions.canPublishSources) || (publish && this.heldAtJoin);
            return { publish, subscribe: permissions.canSubscribe ?? true, ...admin, ...(micHeld ? { micHeld: true } : {}) };
        }
        return this.granted ?? { publish: true, subscribe: true };
    }

    /**
     * What a host does to someone else in the call (`ModerationAct`), through the site's calls route, which asks the
     * call's rule again and takes it from a host alone (its `admin`). Whether it changed anything. `user` is null only
     * for `unspotlight`, which then takes everyone off the main tiles. Rejects with its `code`: `forbidden` for a page
     * that isn't the host, `not_moderated` for a room that isn't a named group call, `spotlight_full` for a fifth
     * person in the spotlight.
     */
    async moderate(act: ModerationAct, user: CallUser | null, options: ModerationOptions = {}): Promise<boolean> {
        return (await this.act(act, user, options)).done;
    }

    /** A host's act through the calls route, the route's whole answer: refused here for an act this call doesn't offer. */
    private async act(act: ModerationAct, user: CallUser | null, options: ModerationOptions = {}): Promise<ModerationAnswer> {
        if (!this.moderator) throw refused('not_moderated');
        if (user === null && act !== 'unspotlight' && act !== 'rules' && act !== 'end') throw refused('bad_request');
        if (user !== null && (act === 'rules' || act === 'end')) throw refused('bad_request');
        // An old server or package answers an act it doesn't know with bad_request: this says why, without asking.
        if (!this.acts.includes(ACT_OF[act])) throw refused('not_offered');
        return this.moderator(act, user, options);
    }

    /** A host turns someone's microphone off once, which they may turn on again. Rejects as `moderate()` does. */
    mute(user: CallUser): Promise<boolean> {
        return this.moderate('mute', user);
    }

    /**
     * A host takes someone out of the call: a kick, so a new token takes them back in, unless the call is locked, which
     * then keeps them out. The tokens signed for them before do not take them back in.
     */
    remove(user: CallUser): Promise<boolean> {
        return this.moderate('remove', user);
    }

    /**
     * A host takes someone out and keeps them out for `minutes`, by default until the call ends, whatever token they
     * bring: a join rejects with `banned`. Where `acts` has `ban`; rejects with `forbidden` for another host.
     */
    ban(user: CallUser, minutes?: number): Promise<boolean> {
        return this.moderate('ban', user, minutes === undefined ? {} : { minutes });
    }

    /** A host lets someone banned from the call in again. Where `acts` has `ban`. */
    unban(user: CallUser): Promise<boolean> {
        return this.moderate('unban', user);
    }

    /**
     * A host holds someone's microphone off until the call ends, or `releaseMic()`, through a reload too: their
     * `micHeld`, and their page can't turn it on. Where `acts` has `hold_mic`.
     */
    holdMic(user: CallUser): Promise<boolean> {
        return this.moderate('hold_mic', user);
    }

    /** A host lets a held microphone go: the person may turn it on again. Where `acts` has `release_mic`. */
    releaseMic(user: CallUser): Promise<boolean> {
        return this.moderate('release_mic', user);
    }

    /**
     * A host sets the room's rules, any of them (`RoomRules`), which hold until the room empties: the rules now, which
     * every page hears as `rules`. Broadcast Mode makes everyone but the hosts a listener and Participatory lets them
     * speak again, each dropping who was promoted or made a listener; Mute Everyone holds every microphone but a host's,
     * and turning it off lets them go; Lock keeps out anyone not already in. Where `acts` has `rules`.
     */
    async setRules(rules: Partial<RoomRules>): Promise<RoomRules> {
        const answer = await this.act('rules', null, { rules });
        return { ...this.rules, ...rules, ...(answer.rules ?? {}) };
    }

    /**
     * A host asks someone to turn on their camera or microphone: the ask's id, which their answer names
     * (`ask_answer`). Rejects with `asked_recently` for the same ask within 30 s. Where `acts` has `ask`.
     */
    async askToTurnOn(user: CallUser, devices: AskDevice[]): Promise<string> {
        const asked = devices.filter((device) => device === 'camera' || device === 'microphone');
        if (asked.length === 0) throw refused('bad_request');
        const answer = await this.act('ask', user, { devices: [...new Set(asked)] });
        if (typeof answer.id !== 'string' || answer.id === '') throw refused('server');
        return answer.id;
    }

    /** Answers a host's ask (`ask`), to that host alone: what came of it, nothing more of this page's devices. */
    async answerAsk(ask: CallAsk, answer: AskAnswer): Promise<void> {
        if (!ASK_ANSWERS.includes(answer) || ask.by === null) throw refused('bad_request');
        await this.livekit.localParticipant?.publishData?.(new TextEncoder().encode(JSON.stringify({ id: ask.id, answer })), {
            reliable: true,
            topic: ASK_ANSWER_TOPIC,
            destinationIdentities: ['user_' + String(ask.by)],
        });
    }

    /**
     * A host ends the call for everyone: each is taken out (`ended` with `closed`), the tokens signed before don't take
     * them back, and what the call held goes with it, so a join after it starts a new call. Where `acts` has `end`.
     */
    end(): Promise<boolean> {
        return this.moderate('end', null);
    }

    /** This page's user raises a hand, which stays up, for every host to see (`hands`), until lowered or they leave. Where `acts` has `hand`. */
    raiseHand(): Promise<boolean> {
        return this.handVia(true);
    }

    /**
     * Lowers this page's user's hand, or as a host another's, or everyone's with null. Where `acts` has `hand`; another's
     * rejects with `forbidden` for anyone but a host.
     */
    lowerHand(user?: CallUser | null): Promise<boolean> {
        return this.handVia(false, user);
    }

    private async handVia(up: boolean, user?: CallUser | null): Promise<boolean> {
        if (!this.hander) throw refused('not_moderated');
        if (!this.acts.includes('hand')) throw refused('not_offered');
        return this.hander(up, user);
    }

    /** A host lets a listener send their camera, microphone and screen. */
    letSpeak(user: CallUser): Promise<boolean> {
        return this.moderate('speak', user);
    }

    /** A host makes a speaker a listener: what they send stops. */
    makeListener(user: CallUser): Promise<boolean> {
        return this.moderate('listen', user);
    }

    /** A host puts someone, themselves too, on the main tiles for everyone, up to four. A fifth rejects with `spotlight_full`. */
    spotlightOn(user: CallUser): Promise<boolean> {
        return this.moderate('spotlight', user);
    }

    /** A host takes someone off the main tiles, or everyone with no user. */
    spotlightOff(user: CallUser | null = null): Promise<boolean> {
        return this.moderate('unspotlight', user);
    }

    /** Whether the room says it is being recorded, by whoever started it: the media server's flag (`recording` event). */
    get isRecording(): boolean {
        return !!this.livekit.isRecording;
    }

    /**
     * Whether to offer this page's user a recording of the call: the site's answer said they may (its rule's `record`,
     * else its `admin`), of a named group call, whose media the recorder can read.
     */
    get canRecord(): boolean {
        return this.mayRecord && !!this.recorder && !this.encrypted;
    }

    /**
     * Starts recording the call through the site's calls route, which asks the call's rule again: the recording, its id
     * and state. Rejects with its `code`: `forbidden` for anyone the rule doesn't let record, `not_moderated` for a room
     * that isn't a named group call, or WordPlus Cloud's refusal (`no_credits`, `not_included`, `already_recording` …).
     */
    async startRecording(): Promise<GroupRecording> {
        if (!this.recorder) throw refused('not_moderated');
        return this.recorder('start');
    }

    /** Stops the recording `id` of the call, as `startRecording` answered it: the recording, being stopped. Rejects as it does. */
    async stopRecording(id: string): Promise<GroupRecording> {
        if (!this.recorder) throw refused('not_moderated');
        return this.recorder('stop', id);
    }

    /** Sends what the page set and the room doesn't have yet, while this page may send. */
    private async publishWanted(): Promise<void> {
        if (!this.can.publish || this.ended) return;
        for (const [source, track] of this.wanted) if (!this.published.has(source) && !this.refuses(source)) await this.publish(source, track);
    }

    /** A source this page may not send now though it may send: the microphone a host holds off. */
    private refuses(source: MediaSource): boolean {
        return source === 'microphone' && !!this.can.micHeld;
    }

    /** This page's own user in the room, as the others see them: their info as the site gave it. Null until connected. */
    get self(): Person | null {
        const local = this.livekit.localParticipant;
        return local?.identity ? this.person(local) : null;
    }

    /** Everyone else in the room, and those who left and may come back, marked `reconnecting`. */
    people(): Person[] {
        const here = [...this.livekit.remoteParticipants.values()].map((p: any) => this.person(p));
        const kept = [...this.away.entries()].filter(([identity]) => !this.livekit.remoteParticipants.has(identity)).map(([, entry]) => entry.person);
        return [...here, ...kept];
    }

    /**
     * The browser's camera, opened and sent, or stopped with false: the device named, the one last named, or the browser's
     * own choice, and named while on, it moves there. Closed as the call ends. Rejects with its `code`: `not_allowed` for a
     * listener, `device_denied`, `device_missing`, `device_busy` or `no_devices`.
     */
    setCamera(on: boolean, options?: DeviceOptions): Promise<void> {
        return on && !this.can.publish ? Promise.reject(refused('not_allowed')) : this.local.setCamera(on, options);
    }

    /** The browser's microphone, as `setCamera()` has its camera; rejects with `mic_held` while a host holds it off. */
    setMicrophone(on: boolean, options?: DeviceOptions): Promise<void> {
        if (on && !this.can.publish) return Promise.reject(refused('not_allowed'));
        if (on && this.can.micHeld) return Promise.reject(refused('mic_held'));
        return this.local.setMicrophone(on, options);
    }

    /** Shares a screen, its sound with it where the browser gives it, or stops: whether one is shared now. */
    setScreenShare(on: boolean): Promise<boolean> {
        return on && !this.can.publish ? Promise.reject(refused('not_allowed')) : this.local.setScreenShare(on);
    }

    /** Where the others' voices play, one of `devices().speakers`, on a browser that lets a page choose. */
    async setSpeaker(deviceId: string): Promise<void> {
        await this.livekit.switchActiveDevice?.('audiooutput', deviceId);
    }

    /** The cameras, microphones and speakers this browser has. Their names are empty until the browser gave the site one. */
    devices(): Promise<DeviceLists> {
        return listDevices();
    }

    /** What this page sends now, for a picture of its own: `video.srcObject = new MediaStream( [ group.camera ] )`. */
    get camera(): MediaStreamTrack | null {
        return this.wanted.get('camera') ?? null;
    }

    get microphone(): MediaStreamTrack | null {
        return this.wanted.get('microphone') ?? null;
    }

    get screen(): MediaStreamTrack | null {
        return this.wanted.get('screen_share') ?? null;
    }

    /** @internal A call that became this group call goes on with the devices it opened. */
    takeDevices(devices: LocalDevices): void {
        this.local = devices;
        devices.handTo((source, track) => this.setTrack(source, track), () => roomSettings(this.livekit));
    }

    /** What this page sends from a source: a track of your own, or null to stop sending it. Kept for a room still connecting. */
    async setTrack(source: MediaSource, track: MediaStreamTrack | null): Promise<void> {
        // A held microphone isn't kept for later either: once let go, the person turns it on again, as in Better Messages.
        if (track && this.refuses(source)) throw refused('mic_held');
        this.local.replaced(source, track);
        if (track) this.wanted.set(source, track);
        else this.wanted.delete(source);
        if (this.state !== 'connected' && this.state !== 'reconnecting') return;

        const current = this.published.get(source);
        if (current) {
            this.published.delete(source);
            if (source === 'camera') {
                this.cameraWatch?.();
                this.cameraWatch = null;
            }
            await this.livekit.localParticipant.unpublishTrack(current.track, false).catch(() => {});
        }
        // A listener keeps it for when the site's server lets them speak (publishWanted), never a refused try.
        if (track && this.can.publish && !this.refuses(source)) await this.publish(source, track);
    }

    /**
     * Hangs up: `ended` (`left`) at once, and the others are told first (a bye over the room), so they drop this page's
     * tile at once rather than keep it for a return. Resolves once the room is left.
     */
    leave(): Promise<void> {
        this.finish('left');
        return this.closed;
    }
    // The room left, once a bye had its moment (finish()).
    private closed: Promise<void> = Promise.resolve();

    /**
     * Rings `user` into this group call, a call between two people that became one: they arrive as a `person` once they
     * answer. Rejects with its `code`: `not_a_call` for any other room, or the site's or the server's refusal.
     */
    add(user: CallUser): Promise<Invite> {
        if (!this.link) return Promise.reject(refused('not_a_call'));
        if (this.ended) return Promise.reject(refused('ended'));
        return this.link.add(user);
    }

    /**
     * What the page sends your route to ring someone into this call, when it was a call between two people: null for a
     * group call joined by its name. `realtime.callToken( user, to, { into: ref } )`.
     */
    get ref(): string | null {
        return this.link?.ref ?? null;
    }

    /** The rings into this group call this page heard of, still ringing or ended. */
    invites(): Invite[] {
        return this.link?.invites() ?? [];
    }

    /** @internal Someone is rung into this group call. */
    invited(invite: Invite): void {
        if (!this.ended) this.listeners.fire('invite', [invite], false);
    }

    private async publish(source: MediaSource, track: MediaStreamTrack): Promise<void> {
        const current = () => !this.ended && this.wanted.get(source) === track && this.can.publish && !this.refuses(source);
        try {
            const options = await this.publishOptions(source, track);
            // Capture constraints can finish after Stop, a replacement or a change of permissions.
            if (!current()) return;
            const participant = this.livekit.localParticipant;
            const publication = await participant.publishTrack(track, { source: liveKitSource(this.lib, source), name: source, ...options });
            if (!current()) {
                // The page may still use its original capture elsewhere.
                if (publication?.track) await participant.unpublishTrack(publication.track, false);
                return;
            }
            this.published.set(source, publication);
            if (source === 'camera') this.watchCamera(publication);
            if (source === 'screen_share') {
                this.screenCodec = options.videoCodec as CameraCodec;
                tryRoomUpload(this.livekit, { simulcast: options.simulcast === true });
            }
        } catch (error) {
            this.listeners.fire('error', [{ code: 'publish_failed', source, error }], false);
        }
    }

    /**
     * How a source goes out, as Better Messages' group calls send it (room-publish.ts): a camera in the first codec of
     * the server's policy this browser sends (rtc-client 1.0.8's meshCodecPolicy), by default H.264 where this device
     * encodes it in hardware and VP8 otherwise, with VP8 behind any other for a receiver that decodes none of it, in
     * three layers at 30 frames (one SVC stream of three in VP9 or AV1). The share's codec and surface determine its
     * fallback sizes. A software camera is scaled to 720 lines first (fitCameraTrack), the track the app handed in
     * included.
     */
    private async publishOptions(source: MediaSource, track: MediaStreamTrack): Promise<Record<string, unknown>> {
        let settings: MediaTrackSettings = {};
        try {
            settings = track.getSettings();
        } catch {
            /* a track without settings: the library's own layers */
        }
        // the node's settings (rtc-client 1.0.23): each number below is theirs where they give it
        const node = roomSettings(this.livekit);
        if (source === 'camera') {
            const { codec, hardware, backup, height } = await this.cameraChoice(track);
            const camera = cameraPublish(codec, await fitCameraTrack(track, codec, hardware, height, node), backup, node);
            return {
                videoCodec: codec,
                ...(camera ? { simulcast: true, videoEncoding: camera.top, videoSimulcastLayers: camera.layers.map((layer) => this.preset(layer)) } : {}),
                ...(camera?.scalabilityMode ? { scalabilityMode: camera.scalabilityMode } : {}),
                // VP8 (or the policy's H.264) behind any other codec, for a receiver that decodes none of it
                ...(backup ? { backupCodec: { codec: backup, ...(camera?.backup ? { encoding: camera.backup } : {}) } } : {}),
            };
        }
        if (source === 'screen_share') {
            const agent = globalThis.navigator?.userAgent ?? '';
            const codec = screenCodecFor(agent, hardwareFromCaps(await this.capabilities()), this.codecOptions());
            const screen = screenPublish(settings.width ?? 0, settings.height ?? 0, codec, node, agent, settings.displaySurface);
            await prepareRoomScreen(track, screen);
            // Always specify simulcast so the room library cannot add another size on its own.
            return {
                videoCodec: codec,
                screenShareEncoding: screenEncoding(node),
                degradationPreference: screenVideoMode(codec, false, node).degradationPreference,
                // VP9 and AV1, or a single temporal layer per VP8 tab encoding.
                ...(screen.scalabilityMode ? { scalabilityMode: screen.scalabilityMode } : {}),
                ...(screen.simulcast && screen.layer
                    ? { simulcast: true, screenShareSimulcastLayers: [
                        ...(screen.smallLayer ? [this.preset(screen.smallLayer)] : []),
                        this.preset(screen.layer),
                    ] }
                    : { simulcast: false }),
            };
        }
        // a microphone at the library's own bitrate, with RED and DTX, unless the node says otherwise; and one its node
        // may ask again for what its upload lost (rtc-client 1.0.27's resend), as this call watches it (micWatch) and
        // makes the room for what it sends again
        if (source === 'microphone') {
            const mic = micPublish(node);
            return {
                resend: mic.resend,
                ...(node?.has('mic.kbps') ? { audioPreset: { maxBitrate: mic.maxBitrate } } : {}),
                ...(node?.has('mic.red') ? { red: mic.red } : {}),
                ...(node?.has('mic.dtx') ? { dtx: mic.dtx } : {}),
            };
        }
        return {};
    }

    /**
     * The node's settings changed on a running call (rtc-client 1.0.23, RoomEvent.MeshSettingsChanged): what it receives
     * asked at the pixel density they say, a shared screen sent as they say now, and a camera whose publish settings
     * changed chosen again at its next turn on, or now, at its moment of the minute, where the revision says applyNow.
     */
    private settingsChanged(settings: CallSettings, changed: string[]): void {
        if (this.ended) return;
        applyViewSettings(this.livekit, (globalThis as { devicePixelRatio?: number }).devicePixelRatio);
        const screen = this.published.get('screen_share')?.track;
        if (screen && this.screenCodec && changed.some((key) => key.startsWith('screen.'))) {
            void applyScreenSettings(screen, settings, this.screenCodec).catch(() => {});
        }
        if (!cameraPublishChanged(changed)) return;
        this.choice = null;
        if (!settings.applyNow || !this.published.has('camera')) return;
        clearTimeout(this.applyNowTimer);
        this.applyNowTimer = setTimeout(() => {
            const track = this.wanted.get('camera');
            if (!this.ended && track && this.published.has('camera')) void this.setTrack('camera', track);
        }, applyNowDelayMs(this.livekit.localParticipant?.identity ?? ''));
    }

    // the shared screen's codec, for its live settings
    private screenCodec: CameraCodec | null = null;
    // a camera's re-publish for an applyNow revision, waiting for its moment
    private applyNowTimer?: ReturnType<typeof setTimeout>;

    private caps: Promise<CameraCodecCaps | null> | null = null;
    private choice: Promise<CameraChoice> | null = null;
    // the camera's sender watched for a hardware encoder dropping its frames (encoder-watch.ts); its stop
    private cameraWatch: (() => void) | null = null;
    // the microphone kept under its ceiling on a slow upload (mic-ceiling.ts); its stop
    private micWatch: (() => void) | null = null;

    /**
     * Watches the camera sent for a hardware encoder dropping its frames (encoder-watch.ts): once seen, this browser
     * remembers it, and the next camera, in this call or another, goes out in software.
     */
    private watchCamera(publication: { track?: { sender?: RTCRtpSender } } | null): void {
        this.cameraWatch?.();
        // the track's sender as it is now: a full reconnect publishes the camera again on a new one
        const track = publication?.track;
        // the node's numbers for the watch, as they are at each look (rtc-client 1.0.23)
        this.cameraWatch = track?.sender
            ? watchCameraEncoder(() => track.sender, {
                  tune: cameraTune(this.codecOptions().policy),
                  settings: () => roomSettings(this.livekit),
                  onDrops: () => {
                      this.choice = null;
                  },
              })
            : null;
    }
    // the server the room is on, which says whether it forwards H.265 (the mesh's)
    private server: string | null = null;

    /** What this browser encodes, asked once a call. */
    private capabilities(): Promise<CameraCodecCaps | null> {
        this.caps ??= probeCodecCaps().catch(() => null);
        return this.caps;
    }

    /**
     * The room as the codec rules see it: encrypted, on the mesh, and the server's policy once joined, from its settings
     * where its node sends them (rtc-client 1.0.23) or its codec policy. A call's camera (`call`), as Better Messages'
     * is: the policy's rules, its check and its tune apply where the node turned them on.
     */
    private codecOptions(): { encrypted: boolean; h265: boolean; policy: CodecPolicy | null; call: true } {
        const h265 = !!this.server && !!this.lib.isMeshServer?.(this.server);
        return { encrypted: this.encrypted, h265, policy: roomPolicy(this.livekit), call: true };
    }

    /**
     * The camera's codec on this device, asked once the room is joined (room-publish.ts): the server's policy, VP8 in
     * an encrypted room, where the room client sends no backup codec, H.265 only on the mesh. Measured first where the
     * node turned the camera check on and a rule names this machine (camera-check.ts), and told to the node.
     */
    private cameraChoice(track?: MediaStreamTrack): Promise<CameraChoice> {
        this.choice ??= this.capabilities().then(async (caps) => {
            const options = this.codecOptions();
            const agent = globalThis.navigator?.userAgent ?? '';
            if (options.policy?.check !== true || !track) return roomCallChoice(caps, agent, options);
            const checked = await checkedCameraChoice(track, caps, agent, options);
            reportMeshCamera(this.livekit, meshCameraReport(checked));
            return checked;
        });
        return this.choice;
    }

    private preset(layer: CallLayer): unknown {
        const Preset = this.lib.VideoPreset;
        return Preset
            ? new Preset(layer.width, layer.height, layer.bitrate, layer.fps)
            : { width: layer.width, height: layer.height, encoding: { maxBitrate: layer.bitrate, maxFramerate: layer.fps } };
    }

    private person(participant: any): Person {
        const tracks: Partial<Record<MediaSource, RemoteTrack>> = {};
        const paused: Partial<Record<MediaSource, boolean>> = {};
        for (const publication of participant.trackPublications?.values?.() ?? []) {
            const source = kitSource(this.lib, publication.source);
            if (source && publication.track && !publication.isMuted) {
                tracks[source] = publication.track;
                // A remote track's stream state, "paused" while the media server holds it back from this page's download.
                paused[source] = publication.track.streamState === 'paused';
            }
        }
        return {
            identity: participant.identity,
            user: userOf(participant.identity),
            info: this.open(infoOf(participant.metadata), participant),
            camera: tracks.camera ?? null,
            microphone: tracks.microphone ?? null,
            screen: tracks.screen_share ?? null,
            screenAudio: tracks.screen_share_audio ?? null,
            speaking: !!participant.isSpeaking,
            publish: participant.permissions?.canPublish ?? true,
            cameraPaused: !!paused.camera,
            screenPaused: !!paused.screen_share,
            quality: qualityOf(participant.connectionQuality),
            reconnecting: false,
            stalled: this.stalls.of(participant.identity),
            micHeld: holdsMic(participant.permissions?.canPublish ?? true, participant.permissions?.canPublishSources),
        };
    }

    /** Someone left: their tile kept, marked reconnecting and with no media, while they may come back, else gone now. */
    private departed(participant: any, reason?: number): void {
        const identity = participant.identity;
        const ms = awayFor(reason, { onMesh: !!this.server && !!this.lib.isMeshServer?.(this.server), byeAt: this.byes.get(identity) });
        const person = this.person(participant);
        this.forgetAway(identity);
        // whatever was said of their media went with their session
        this.readStalls();
        if (ms === 0) {
            this.listeners.fire('person_left', [{ ...person, stalled: null }], false);
            return;
        }
        const away: Person = { ...person, camera: null, microphone: null, screen: null, screenAudio: null, speaking: false, cameraPaused: false, screenPaused: false, stalled: null, reconnecting: true };
        const expire = () => {
            const entry = this.away.get(identity);
            if (!entry || this.ended) return;
            // Who is in a room that is reconnecting itself is not known until it is back, so the wait starts over.
            const state = this.livekit.state;
            if (this.state === 'reconnecting' || state === 'reconnecting' || state === 'signalReconnecting') {
                entry.timer = setTimeout(expire, AWAY_MS);
                return;
            }
            this.away.delete(identity);
            if (this.livekit.remoteParticipants.get(identity)) return;
            this.listeners.fire('person_left', [{ ...entry.person, reconnecting: false }], false);
        };
        this.away.set(identity, { person: away, timer: setTimeout(expire, ms) });
        this.listeners.fire('person_away', [away], false);
    }

    /** Someone kept away is back in the room: their tile is theirs again (`person`, which the caller fires). */
    private back(identity: string): void {
        this.forgetAway(identity);
        this.byes.delete(identity);
    }

    private forgetAway(identity: string): void {
        const entry = this.away.get(identity);
        if (entry) clearTimeout(entry.timer);
        this.away.delete(identity);
    }

    /** What came over the room on a topic of the SDK's. */
    private received(payload: Uint8Array, participant: any, topic?: string): void {
        if (topic === BYE_TOPIC) {
            if (!participant?.identity) return;
            // Hanging up: a departure soon after goes at once, and a tile already kept goes now.
            this.byes.set(participant.identity, Date.now());
            const entry = this.away.get(participant.identity);
            if (entry && !this.livekit.remoteParticipants.get(participant.identity)) {
                this.forgetAway(participant.identity);
                this.listeners.fire('person_left', [{ ...entry.person, reconnecting: false }], false);
            }
            return;
        }
        if (topic !== ASK_TOPIC && topic !== ASK_ANSWER_TOPIC) return;
        let message: any;
        try {
            message = JSON.parse(new TextDecoder().decode(payload));
        } catch {
            return;
        }
        if (typeof message?.id !== 'string' || message.id === '') return;
        if (topic === ASK_TOPIC) {
            // Only the realtime server sends an ask, after the calls route checked the host: never one a person sent.
            if (participant) return;
            const devices = (Array.isArray(message.devices) ? message.devices : []).filter((d: unknown): d is AskDevice => d === 'camera' || d === 'microphone');
            if (devices.length === 0) return;
            const by = typeof message.by === 'string' && message.by.startsWith('user_') ? userOf(message.by) : callUserOf(message.by);
            this.listeners.fire('ask', [{ id: message.id, devices: [...new Set<AskDevice>(devices)], by }], false);
            return;
        }
        // An answer comes from the person asked, whose identity the media server vouches for.
        if (!participant?.identity || !ASK_ANSWERS.includes(message.answer)) return;
        this.listeners.fire('ask_answer', [{ id: message.id, answer: message.answer, from: userOf(participant.identity) }], false);
    }

    /** Whose media stopped reaching the media server, as the mesh says it now: each sender whose verdict changed, said. */
    private readStalls(): void {
        const streams: StallStream[] = [];
        for (const participant of this.livekit.remoteParticipants.values()) {
            for (const publication of participant.trackPublications?.values?.() ?? []) {
                const source = kitSource(this.lib, publication.source);
                const kind = source === 'camera' ? 'camera' : source === 'microphone' ? 'microphone' : null;
                const track = publication.track;
                if (!kind || !track) continue;
                streams.push({
                    who: participant.identity,
                    kind,
                    id: publication.trackSid,
                    // muted on their side, turned off here (a hidden tile) or paused for this page's download: held back
                    expected: publication.isSubscribed !== false && !publication.isMuted && publication.isEnabled !== false && track.streamState !== 'paused',
                });
            }
        }
        // the room forgets the list as its connection goes, which is no one's media arriving again
        const dry: ReadonlySet<string> = this.livekit.meshSourcesDry ?? new Set();
        for (const who of this.stalls.read(streams, dry).keys()) {
            const participant = this.livekit.remoteParticipants.get(who);
            if (!participant) continue;
            const person = this.person(participant);
            this.listeners.fire('stalled', [person], false);
            this.listeners.fire('person', [person], false);
        }
    }

    /** A person's info opened; null until its key comes, when they come again as `person`. */
    private open(info: unknown, participant: any): unknown {
        if (!this.keys) return info;
        const missing = this.keys.missing(info);
        if (missing.length > 0) {
            void this.keys.ensure(missing).then(() => {
                if (!this.ended && this.keys!.missing(info).length === 0 && this.livekit.remoteParticipants.get(participant.identity) === participant) {
                    this.listeners.fire('person', [this.person(participant)], false);
                }
            });
            return null;
        }
        const opened = this.keys.openJson(info);
        return opened === undefined ? null : opened;
    }

    private setState(state: GroupCallState): void {
        if (this.ended || this.state === state) return;
        this.state = state;
        this.listeners.fire('state', [state], false);
    }

    private finish(reason: string): void {
        if (this.ended) return;
        // A hang-up from a room still up tells the others first (the bye), so they drop this tile at once.
        const bye = reason === 'left' && this.state === 'connected' && typeof this.livekit.localParticipant?.publishData === 'function';
        this.ended = true;
        this.state = 'ended';
        for (const entry of this.away.values()) clearTimeout(entry.timer);
        this.away.clear();
        this.stalls.clear();
        this.cameraWatch?.();
        this.cameraWatch = null;
        this.micWatch?.();
        this.micWatch = null;
        clearTimeout(this.applyNowTimer);
        // What it opened for the page closes with it.
        this.local.stop();
        const disconnect = () => {
            try {
                // The page's tracks stay as they are: they are the page's, and a call moving from the room it fell back to
                // into its group call's sends them on there.
                this.livekit.disconnect(false);
            } catch {
                /* already gone */
            }
        };
        if (bye) this.closed = this.sayBye().then(disconnect);
        else disconnect();
        // The encryption worker is the room's alone.
        if (this.encryption) setTimeout(() => this.encryption!.worker.terminate(), 1000);
        this.listeners.fire('state', ['ended'], false);
        this.listeners.fire('ended', [reason], false);
    }

    /**
     * The bye, as Better Messages' call screen sends it: never held long, as the hang-up goes on whatever becomes of it.
     * It goes over the data channel and the leave over the signal connection, and the media server drops a bye the leave
     * overtakes (about one hang-up in three in its call-tile-reconnect spec), so a sent bye gets 200 ms before the leave.
     */
    private async sayBye(): Promise<void> {
        let sent = false;
        const bye = Promise.resolve()
            .then(() => this.livekit.localParticipant.publishData(new TextEncoder().encode('1'), { reliable: true, topic: BYE_TOPIC }))
            .then(() => {
                sent = true;
            })
            .catch(() => {});
        await Promise.race([bye, new Promise((resolve) => setTimeout(resolve, 300))]);
        if (sent) await new Promise((resolve) => setTimeout(resolve, 200));
    }
}
