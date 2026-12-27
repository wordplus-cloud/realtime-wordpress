// What a call lets its microphone spend, on an upload too slow for 64 kbps of it.
//
// The sound comes first, and on a good link it keeps all of it. On a slow one, the browser's bandwidth allocation counts
// a microphone once, at its ceiling, while in RED it sends about twice that (131 kbps at a ceiling of 64): the camera
// is given what it believes is left, and the link is overcommitted. Measured 4 Nov 2026 with this engine in Chrome 156
// through a shaped upload, a person's picture before a still room: on 300 kbps, packets waited 1.3-1.4 s in the sender's
// pacer and the picture froze for 3.9-5.2 s of 28. With the ceiling at 32 the wait was 0.2-0.6 s, the picture froze for
// 0-1.6 s at about the same size, and no more of the microphone was lost than before the camera had its share. Capping
// the camera instead, to leave the microphone its 64, starved the picture and kept it starved after the link recovered.
//
// So the ceiling comes down only while video goes out and the estimate has stayed low (MIC_HOLD_MS, so a call's first
// seconds, when the estimate is still climbing, leave it alone), and it goes back up once the estimate is clear of the
// mark or no video goes out any more. With audio alone, a low estimate often just means little was sent. A direct
// call also needs heavy reported loss before cutting its microphone. A browser with no estimate keeps all of it.
//
// A room needs it higher up. A simulcast camera puts about the whole estimate on the wire, padding what its picture
// doesn't need (on 800 kbps it sent 684 where its viewer received 175, retransmitting nothing), and the microphone goes on
// top, 146 kbps at 64 and 86 at 32, so the link overflows where the two together pass it. Measured 5 Nov 2026 through a
// shaped upload with a 120 ms queue, H.264 to 1080p, the picture frozen for so many seconds of 40 at a ceiling of 64 and 32:
// 24 and 8 on 300 kbps, 13 and 6 on 450, 15 and 0 on 800, 8 and 1 on 1000, none on 1200. VP8 to 720p, with less to pad
// between its layers: 12 and 2 on 300, 4 and 4 on 450, 2 and 0 on 600. So a room's marks sit above a direct call's, whose
// would miss the worst of it: at 64 the estimate read 763 on 800 kbps and 850 on 1000, against 966 on 1200, and at 32 it
// read 818 on 1000 and 1028 on 1200. Under about 800 kbps the ceiling alone doesn't clear it, as 32 still passes the link.
//
// In a room an estimate under the mark says nothing by itself. A camera whose viewers want little of it sends little, and
// then the estimate has no reason to climb: 421 kbps on an open line, with its one viewer's tile 240x135. So a room's only
// counts while the browser says the upload holds the video back (qualityLimitationReason), as every layer of every camera
// said on every shaped upload, and a browser that doesn't say keeps all of it.
//
// Those were 20 ms audio frames. At production's 40 ms a microphone at 64 costs 108 kbps, and the picture froze for less:
// 3 and 0 s of 40 on 300 kbps at a ceiling of 64 and 32, 1 and 0 on 450, none on 800 and 1000 (one call each, 7 Nov 2026).
//
// But that camera can be on an upload too slow as well: it sends the one layer its viewers want, the browser says nothing
// holds it back, and the link still overflows with the microphone on top. Then the sender sees it one of two ways, as the
// same upload goes either way from call to call. Measured 7 Nov 2026 through a shaped upload with 40 ms frames, H.264 to
// 1080p with its one viewer's tile 240x135, on 200 kbps at a ceiling of 64, six calls on two meshes: in three the
// microphone lost 9-15% as its node reports it, the picture froze for 1-2 s of 40 and the viewer's jitter buffer held
// about 370 ms; in three it lost 1-3% while the video waited 544-724 ms in the sender's queue, the picture froze for
// 13-38 s and the buffer held over 1 s. At 32: frozen 0 s and 0.2 s on 200 and 250 kbps. So the microphone comes down on either: its
// share lost, which a node that asks plain Opus for what's lost reports as next to none, so what it asks for counts too (about 10-20%
// where such a microphone can't be carried), or its video's wait, 41 ms or less in every other call. With both, on 200 kbps from
// the start nothing froze (5 calls), and an open line falling to 200 mid-call came down about 12 s later, 10, 13 and
// 15 s frozen of 100, where the loss alone missed it in one of two calls for 60 s frozen. Encrypted, with no RED to repair what's lost
// and 65 kbps to carry at 64: nothing lost on 250 or 300, 7% on 200 where 32 froze nothing and made up nothing. Nothing moved
// on 400 or 800 kbps, an open line, or 1200 and 1500 at full size. A line losing 5% of its packets at random reads the same,
// so this only counts under the estimate's mark too, and at 1% and 3% it stays under its own.
// Coming down ends what brought it down, so it stays down until the estimate is clear of the mark or the video stops, which
// with so small a picture may not come (the estimate read 399 a minute after 40 s of 200 kbps ended): that costs what any
// slow upload costs, a microphone at 32, and at most one move in every call measured.
//
// And a room's microphone can be too much for its line all by itself. With no video going out nothing competes with it and no
// estimate says anything (it is low because little is sent), but its node's count does: a person in a real call, 10
// Nov 2026, a microphone alone at 64 in RED, about 130 kbps as it goes out, on a line its browser put at 57-347: 239 of
// 1,626 packets lost in 75 s, up to 49 of 90 in 5 s, its round trip growing to 690 ms, and its listener making up 7-20%
// of the sound after each burst. With sound alone, sustained loss brings the ceiling down. A low estimate alone can't
// justify a cut, nor can a high one by itself undo it. On a 96 kbps upload Chrome sometimes measured the recovery to
// several Mbps. Only a sustained rise on that path with timely, loss-free speech can restore the microphone by itself.

import {selectedPair} from "./pair.js";
import {PICTURE_FIT, SCREEN_STEPS, PictureSteps, lowerCaps, sameCaps, stepCaps, stepFitting, type PictureCaps} from "./picture-steps.js";
import {UploadJam, jamReading} from "./upload-jam.js";

/** A microphone's ceiling on a good link. */
export const MIC_CEILING = 64_000;
/** And on a slow one. */
export const MIC_CEILING_SLOW = 32_000;
/** The estimate under which an upload counts as slow. */
export const MIC_SLOW_BELOW = 600_000;
/** And the one it has to reach to stop counting: above where it comes down, so the ceiling doesn't flap around one mark. */
export const MIC_BACK_AT = 750_000;
/**
 * The estimate under which a direct call's microphone does not wait for that hold once the picture suffers too. An upload
 * that fell from 3 Mbit/s to 200 kbit/s read 145 two seconds later, and the microphone, some 130 kbps of it at 64 in RED,
 * came down 12 to 18 s after the fall, the picture standing still for 11 to 15 s of that (25 Dec 2026).
 */
export const MIC_SQUEEZED_BELOW = 400_000;
/** How long a reading has to hold before the ceiling follows it. */
export const MIC_HOLD_MS = 10_000;
/** A room's estimate under which an upload counts as slow. */
export const ROOM_MIC_SLOW_BELOW = 900_000;
/** And the one it has to reach to stop counting. */
export const ROOM_MIC_BACK_AT = 1_000_000;
/** How often a room's microphone reads its upload, as a direct call's stats loop does. */
export const ROOM_MIC_READ_MS = 2_000;
/** The share of a room's microphone its node says it lost, or asked for again, over ROOM_MIC_LOSS_WINDOW_MS, that says the upload can't carry it. */
export const ROOM_MIC_LOSS = 0.04;
/** How far back that share is read: half the hold, so the loss has to last about the hold, not only stay in the window for it. */
export const ROOM_MIC_LOSS_WINDOW_MS = 5_000;
/** The packets that window has to hold to say anything: a quiet microphone sends next to none, one talking 25 a second in 40 ms frames. */
export const ROOM_MIC_LOSS_MIN_PACKETS = 50;
/** How long a room's video waits in its sender's queue, on average since the last reading, that says the upload can't carry it, in seconds. */
export const ROOM_MIC_QUEUED_S = 0.1;
/** A stalled share has to be retransmitting under this estimate as well as waiting twice the normal queue threshold. */
const SCREEN_STALLED_BELOW = 300_000;
/** Leave room for speech when a simulcast screen has fallen to one 180p picture. */
const SINGLE_SCREEN_KBPS = 105;
/** A camera on a previously healthy route can still see some random loss as it recovers. */
const CAMERA_LIGHT_RETRIES = 0.02;
/** At this share of speech retries even a single reading counts as trouble. */
const MIC_RETRY_BURST = 0.06;
/** The share lost that no spare copy hides: about one packet in eight, where two in a row go often enough to be heard. */
export const ROOM_MIC_LOSS_HEAVY = 0.12;
/** How long that has to hold beside video before the ceiling comes down: the 10 s of MIC_HOLD_MS were 20 s of a jam's sound, lost at 22%, before anything answered (150 kbps, 10 Nov 2026). */
export const ROOM_MIC_HEAVY_HOLD_MS = 4_000;
/** What a microphone's packet costs beside what the sender counts of it: its IP and UDP headers and SRTP's tag, in bytes. */
export const MIC_PACKET_OVERHEAD = 38;

/** A direct microphone's cumulative packet counts from its sender and the other side's RTCP reports. */
export interface VoiceSample {
    track: MediaStreamTrack;
    id: string;
    remoteId?: string;
    sent: number;
    lost: number | null;
    rtt: number | null;
}

// With RED a continuous 64 kbps microphone used about 154 kbps on the wire.
// At 32, Chrome's estimate could stay near 90 kbps even on an open route.
const VOICE_SLOW_BPS = 120_000;
const VOICE_CLEAR_BPS = 160_000;
const VOICE_RECOVERY_BPS = 80_000;
const VOICE_LIGHT_LOSS = 0.02;
const VOICE_RTT_MARGIN = 0.005;

export class MicCeiling {
    private slow = false;
    private leavingSince: number | null = null;
    private speech?: VoiceSample & { baseline?: number, congested?: number, best?: number, raisedAt?: number };
    private readonly slowBelow: number;
    private readonly backAt: number;

    constructor( slowBelow: number = MIC_SLOW_BELOW, backAt: number = MIC_BACK_AT ){
        this.slowBelow = slowBelow;
        this.backAt = backAt;
    }

    get bitrate(): number {
        return this.slow ? MIC_CEILING_SLOW : MIC_CEILING;
    }

    /** Whether it has come down. */
    get lowered(): boolean {
        return this.slow;
    }

    /** Keep the current limit but require a fresh run of readings on the new path. */
    interrupt(): void {
        this.leavingSince = null;
        this.speech = undefined;
    }

    private voiceStruggling( now: number, sample: VoiceSample | undefined, estimate: number | null ): boolean {
        if( ! sample ){
            this.speech = undefined;
            return false;
        }
        const { track, id, sent, lost, rtt } = sample;
        const prior = this.speech;
        const last = prior && prior.track === track && prior.id === id && sent >= prior.sent ? prior : undefined;
        let baseline = last?.baseline;
        let congested = this.slow ? last?.congested : undefined;
        const loss = last && last.remoteId === sample.remoteId && lost !== null && last.lost !== null
            && sent - last.sent >= ROOM_MIC_LOSS_MIN_PACKETS ? ( lost - last.lost ) / ( sent - last.sent ) : null;
        const measured = loss !== null && estimate !== null && estimate > 0
            && rtt !== null && Number.isFinite( rtt ) && rtt >= 0;
        const clear = measured && loss >= 0 && loss <= VOICE_LIGHT_LOSS;
        if( measured && estimate <= VOICE_SLOW_BPS && loss >= ROOM_MIC_LOSS_HEAVY ){
            // The loss report can lag the queue by one reading. Ignore
            // extreme spikes when judging whether that queue has drained.
            const before = last?.rtt && Number.isFinite( last.rtt ) ? last.rtt : 0;
            congested = Math.min( 0.45, Math.max( congested ?? 0, before, rtt ) );
        }
        if( clear && congested === undefined && estimate >= VOICE_CLEAR_BPS && rtt <= 0.25 ){
            baseline = Math.min( baseline ?? rtt, rtt );
        }
        // A quick relapse means that the drop in delay came from our
        // reduction. Require actual headroom on this path for the next try.
        const raisedAt = last?.raisedAt !== undefined && ( this.slow || now - last.raisedAt < 2 * MIC_HOLD_MS )
            ? last.raisedAt : undefined;
        let best = this.slow ? last?.best : undefined;
        if( clear && congested !== undefined ) best = Math.min( best ?? rtt, rtt );
        this.speech = { ...sample, baseline, congested, best, raisedAt };
        if( congested === undefined ) return false;

        // At 135 kbps the smaller microphone fit within 10 ms of normal,
        // but going back to 64 immediately lost packets again. Without an
        // earlier healthy reading, require a substantial fall in delay.
        if( ! clear || rtt > 0.25 ) return true;
        if( estimate >= VOICE_CLEAR_BPS ) return false;
        if( raisedAt !== undefined || estimate < VOICE_RECOVERY_BPS ) return true;
        if( baseline !== undefined ) return rtt > baseline + VOICE_RTT_MARGIN;

        // A call starting on a congested path has no healthy baseline.
        // Compare against the lowest delay at this rate. A queue can
        // build up slowly enough that consecutive readings look steady.
        return estimate < 90_000 || rtt + 0.075 > congested || best === undefined || rtt > best + VOICE_RTT_MARGIN
            || last?.rtt == null || Math.abs( rtt - last.rtt ) > VOICE_RTT_MARGIN;
    }

    /**
     * One stats reading: the sender's estimate in bits per second, null when it gave none, and whether video went out
     * since the last. downHold is how long a reading has to hold for the ceiling to come down on it, where that is less
     * than the hold either way. Answers whether the ceiling changed.
     */
    review( now: number, estimate: number | null, videoSending: boolean, downHold: number = MIC_HOLD_MS, voice?: VoiceSample ): boolean {
        const struggling = this.voiceStruggling( now, videoSending ? undefined : voice, estimate );
        // A reading with no estimate says nothing, and doesn't restart the wait either.
        if( videoSending && estimate === null ) return false;

        const wanted = struggling || ( videoSending && ( estimate as number ) < ( this.slow ? this.backAt : this.slowBelow ) );

        if( wanted === this.slow ){
            this.leavingSince = null;
            return false;
        }

        if( this.leavingSince === null ) this.leavingSince = now;

        if( ! struggling && now - this.leavingSince < ( wanted ? Math.min( downHold, MIC_HOLD_MS ) : MIC_HOLD_MS ) ) return false;

        if( ! wanted && this.speech?.congested !== undefined ) this.speech.raisedAt = now;
        this.slow = wanted;
        this.leavingSince = null;

        return true;
    }
}

type RoomPictureCaps = PictureCaps & { singleScreenLayer?: boolean };

const sameRoomCaps = ( a: Partial<RoomPictureCaps>, b: RoomPictureCaps ) =>
    sameCaps( a, b ) && !! a.singleScreenLayer === !! b.singleScreenLayer;

/** Older room clients can still apply the numeric ceilings alone. */
export interface RoomVideoCaps {
    readonly canLimitScreenLayers?: boolean;
    setMeshCaps?( caps: Partial<RoomPictureCaps> ): Promise<void> | void;
    getMeshCaps?(): Partial<RoomPictureCaps>;
    hasPendingMeshCaps?(): boolean;
}

/** What a room's microphone reads of its local participant: the library's, by its shape. */
export interface RoomSending {
    trackPublications?: { values(): Iterable<{ source?: string, track?: { sender?: RTCRtpSender } & RoomVideoCaps }> };
}

export interface RoomMicOptions {
    readMs?: number;
    /** The new ceiling and the estimate used for the decision, if any. */
    onChange?: ( bitrate: number, estimate: number | null ) => void;
    /** The picture took a step for the sound's sake (picture-steps.ts): how many steps down it is now, 0 all of it. */
    onPicture?: ( step: number, estimate: number | null ) => void;
    /** The upload this side sends on became jammed, or no longer is (upload-jam.ts). */
    onUploadJam?: ( jammed: boolean ) => void;
}

/**
 * A room's microphone kept under its ceiling on a slow upload, the estimate read from the video it sends, which is what
 * the ceiling waits for, as long as the upload holds that video back or the microphone is being lost; and with no video
 * going out, on the node's loss count until the same path shows a sustained recovery. Each reading looks up the participant so a
 * reconnect's new senders and a room moved to are followed: each microphone's sender keeps the ceiling it was published
 * with, the node's mic.kbps, to go back up to. onChange is told when the ceiling moves. Answers its stop.
 *
 * The same readings carry two things more. Once the microphone is down and the sound still suffers while the person
 * talks, the call's videos give way a step at a time (picture-steps.ts) and come back as the sound holds, onPicture told
 * of each step. And the connection it all goes out on is judged for a jam (upload-jam.ts), onUploadJam told when that
 * begins and ends.
 */
export function watchRoomMic( local: () => RoomSending | null | undefined, options: RoomMicOptions = {} ): () => void {
    const ceiling = new MicCeiling( ROOM_MIC_SLOW_BELOW, ROOM_MIC_BACK_AT );
    const picture = new PictureSteps();
    const jam = new UploadJam();
    const tops = new WeakMap<RTCRtpSender, number | undefined>();
    const heard: { at: number, sent: number, lost: number, missed: number, bytes: number, delay?: number, energy: number, duration: number }[] = [];
    let heardFrom: RTCRtpSender | undefined;
    let lastPair: string | undefined;
    let lastLossy = false;
    const waited = new WeakMap<RTCRtpSender, {
        frames: number, packets: number, delay: number, measured: boolean, resent: number | null, at: number,
        clean: boolean, lastFrame?: number
    }>();
    // The ceilings each video had before this put its own on it (the node's, or none), and what this last set there.
    const bases = new WeakMap<object, Partial<PictureCaps>>();
    const capped = new WeakMap<object, RoomPictureCaps>();
    const retries = new WeakMap<object, { at: number, wait: number }>();
    let busy = false, stopped = false, downForLoss = false, downAlone = false;
    let narrowAudio = false;
    let screenPath: { sender: RTCRtpSender, pair: string, rtt: number, delayed: boolean } | undefined;
    let cameraPath: { sender: RTCRtpSender, pair: string, rtt: number } | undefined;
    let restored: { sender: RTCRtpSender, pair: string, at: number, keys: number, estimate: number | null } | undefined;

    // What the node says of the microphone: whether enough of it went out over the window to say anything, which is the
    // person talking, and whether the share of that lost or asked for again says the upload can't carry it. A node that
    // asks for what's lost reports next to none lost, and what it asks for goes up the same upload. And the pair it goes out on.
    // Heavy is that share past what a spare copy hides. Wire is what the microphone put on the line over the window, in
    // bits per second with its packets' headers, null while the window is too short to say.
    const hearing = async ( mic: RTCRtpSender, now: number ) => {
        let sent: number | null = null, lost: number | null = null, resent = 0, bytes = 0;
        let delay: number | undefined;
        let energy = NaN, duration = NaN;
        const report = await mic.getStats();

        report.forEach( ( s: { type?: string, kind?: string, packetsSent?: number, packetsLost?: number, retransmittedPacketsSent?: number, totalPacketSendDelay?: number, bytesSent?: number, headerBytesSent?: number, totalAudioEnergy?: number, totalSamplesDuration?: number } ) => {
            if( s.type === 'media-source' && s.kind === 'audio' ){
                energy = s.totalAudioEnergy ?? NaN;
                duration = s.totalSamplesDuration ?? NaN;
            }
            if( s.type === 'outbound-rtp' ){
                sent = s.packetsSent ?? null;
                delay = s.totalPacketSendDelay;
                resent = s.retransmittedPacketsSent ?? 0;
                bytes = ( s.bytesSent ?? 0 ) + ( s.headerBytesSent ?? 0 ) + ( s.packetsSent ?? 0 ) * MIC_PACKET_OVERHEAD;
            }

            if( s.type === 'remote-inbound-rtp' ) lost = s.packetsLost ?? null;
        } );

        const pair = selectedPair( report );

        if( sent === null || lost === null ) return { clear: false, delivered: false, repaired: false, still: false, quiet: false, talking: false, lossy: false, heavy: false, wire: null, pair };

        const missed = lost + resent;

        const last = heard[heard.length - 1];
        if( last && ( sent < last.sent || now < last.at ) ) heard.length = 0;
        heard.push( { at: now, sent, lost, missed, bytes, delay, energy, duration } );

        while( heard[0].at < now - ROOM_MIC_LOSS_WINDOW_MS ) heard.shift();

        const went = sent - heard[0].sent;
        const talking = went >= ROOM_MIC_LOSS_MIN_PACKETS;
        const share = talking ? ( missed - heard[0].missed ) / went : 0;
        const over = now - heard[0].at;
        const before = heard[0].delay;
        const wait = went > 0 && delay !== undefined && before !== undefined ? ( delay - before ) / went : NaN;
        const timed = over >= ROOM_MIC_LOSS_WINDOW_MS / 2 && wait >= 0;
        const onTime = timed && share >= 0 && lost === heard[0].lost && wait < 0.01;
        // With Opus DTX the microphone still sends about five packets a
        // second. Distinguish silence from a stuck or unmeasured sender.
        // Still is a microphone that says nothing but may hear the room's own
        // noise, quiet one that hears nothing at all.
        const still = ! talking && went >= 10 && onTime && missed === heard[0].missed
            && mic.track?.readyState === 'live' && mic.track.enabled && ! mic.track.muted
            && Number.isFinite( duration - heard[0].duration ) && duration - heard[0].duration >= 2.5;
        const quiet = still && Number.isFinite( energy ) && energy === heard[0].energy;

        return {
            clear: talking && timed && share === 0 && wait < 0.03,
            still,
            quiet,
            delivered: talking && onTime && share < ROOM_MIC_LOSS,
            repaired: talking && onTime && share < MIC_RETRY_BURST,
            talking,
            lossy: share >= ROOM_MIC_LOSS,
            heavy: share >= ROOM_MIC_LOSS_HEAVY,
            wire: over >= ROOM_MIC_LOSS_WINDOW_MS / 2 ? ( bytes - heard[0].bytes ) * 8000 / over : null,
            pair,
        };
    };

    // Each video under the step's ceiling and whatever the node set, and back to the node's alone at step 0. Every reading
    // looks, so a camera turned on later, a track the node's settings wrote over and a call the sender refused are caught up.
    const fit = async ( publications: { source?: string, track?: { sender?: RTCRtpSender } & RoomVideoCaps }[] ) => {
        for( const { source, track } of publications ){
            if( ! track?.setMeshCaps || ! track.getMeshCaps || ( source !== 'camera' && source !== 'screen_share' ) ) continue;

            const now = track.getMeshCaps() ?? {};
            const mine = capped.get( track );

            // Not what this left there: the node's settings changed it, and that is the ceiling to keep to from here on.
            if( ! mine || ! sameRoomCaps( now, mine ) ) bases.set( track, { height: now.height ?? 0, fps: now.fps ?? 0, kbps: now.kbps ?? 0 } );

            const base = bases.get( track ) ?? {};
            const step = stepCaps( source, picture.step );
            const limits = lowerCaps( base, step );
            // At this step Chrome can spend the upload on two or three copies of the same 180p screen.
            // The track checks the actual scales and subscriptions before pausing any duplicates.
            const wanted = source === 'screen_share' && picture.step === SCREEN_STEPS.length && track.canLimitScreenLayers
                ? { ...limits, kbps: Math.min( limits.kbps, SINGLE_SCREEN_KBPS ), singleScreenLayer: true }
                : limits;

            if( step ) capped.set( track, wanted );
            else capped.delete( track );

            if( ! sameRoomCaps( now, wanted ) ){
                retries.delete( track );
                await track.setMeshCaps( wanted );
            } else if( track.hasPendingMeshCaps?.() ){
                // The track records the request even when Chrome rejected both attempts.
                // Retry on the next reading, less often on persistent failures. A new step
                // or a node setting always takes effect without waiting for this interval.
                const retry = retries.get( track ), at = Date.now();
                if( retry && at >= retry.at && at - retry.at < retry.wait ) continue;
                retries.set( track, { at, wait: Math.min( 30_000, 2 * ( retry?.wait ?? ROOM_MIC_READ_MS ) ) } );
                await track.setMeshCaps( wanted );
            } else {
                retries.delete( track );
            }
        }
    };

    const read = async () => {
        const publications = Array.from( local()?.trackPublications?.values() ?? [] );
        let estimate: number | null = null, videoSending = false, heldBack = false, queued = false, pair: any;
        const sending: string[] = [];
        let sharing = false, screenFresh = false, screenBacklog = false;
        let cameraBlocked = false, hasScreen = false;
        let screen: RTCRtpSender | undefined, slides = false;
        let camera: RTCRtpSender | undefined;
        let singleRetry = false, isolatedRetry = false;
        let cameraKeys: number | null = 0, cameraWait = Infinity, cameraRetries = Infinity;

        for( const { source, track } of publications ){
            const sender = track?.sender;

            if( ! sender || ( source !== 'camera' && source !== 'screen_share' ) ) continue;

            const report = await sender.getStats();

            if( stopped ) return;

            let frames = 0, packets = 0, delay = 0, measured = true, active = false, encoderLimited = false;
            let resent: number | null = 0;

            report.forEach( ( s: { type?: string, framesEncoded?: number, keyFramesEncoded?: number, active?: boolean, qualityLimitationReason?: string, packetsSent?: number, totalPacketSendDelay?: number, retransmittedPacketsSent?: number } ) => {
                if( s.type !== 'outbound-rtp' ) return;

                frames += s.framesEncoded ?? 0;
                if( source === 'camera' && cameraKeys !== null ){
                    if( s.framesEncoded && ! Number.isFinite( s.keyFramesEncoded ) ) cameraKeys = null;
                    else cameraKeys += s.keyFramesEncoded ?? 0;
                }
                packets += s.packetsSent ?? 0;
                delay += s.totalPacketSendDelay ?? 0;
                if( s.packetsSent && ! Number.isFinite( s.totalPacketSendDelay ) ) measured = false;
                if( s.active !== false && s.framesEncoded ) active = true;
                if( s.packetsSent && ! Number.isFinite( s.retransmittedPacketsSent ) ) resent = null;
                if( resent !== null ) resent += s.retransmittedPacketsSent ?? 0;

                // A layer paused for want of viewers says nothing of the upload.
                if( s.active !== false && s.qualityLimitationReason === 'bandwidth' ) heldBack = true;
                if( s.active !== false && ( s.qualityLimitationReason === 'cpu' || s.qualityLimitationReason === 'other' ) ) encoderLimited = true;
            } );

            const at = Date.now();
            const last = waited.get( sender );
            const previousFrames = last?.frames ?? 0;
            const moving = frames > previousFrames;
            if( moving ){
                videoSending = true;
                sending.push( source );
            }
            const fresh = last && at >= last.at && at - last.at <= 2 * ROOM_MIC_READ_MS;
            const wait = last && packets > last.packets ? ( delay - last.delay ) / ( packets - last.packets ) : NaN;
            const sent = fresh && active && moving && measured && last.measured && wait >= 0 && ! encoderLimited;
            const clean = !! sent && resent !== null && resent === last?.resent;
            if( wait >= ROOM_MIC_QUEUED_S ) queued = true;
            if( source === 'camera' ){
                camera = sender;
                cameraBlocked = ! sent || wait >= ROOM_MIC_QUEUED_S;
                if( sent && resent !== null && last.resent !== null && resent >= last.resent ){
                    cameraWait = wait;
                    cameraRetries = ( resent - last.resent ) / ( packets - last.packets );
                    // At 50 kbps a two-second reading can be just 22 packets.
                    // One retry can then never fit a 2% allowance. Limit this
                    // exception to the small steps and enough moving video.
                    singleRetry = picture.step >= 2 && packets - last.packets >= 20 && resent - last.resent === 1;
                    // The 30 kbps step can send only 16 packets. At very low
                    // estimates require a retry-free interval before this one.
                    isolatedRetry = picture.step >= 2 && last.clean && packets - last.packets >= 16 && resent - last.resent === 1;
                }
            } else {
                hasScreen = true;
                screenFresh = clean;
                screen = sender;
                slides = clean && !! last && at > last.at && ( frames - previousFrames ) * 1000 <= 2 * ( at - last.at );
                // Chrome may encode nothing while it retransmits an old large
                // frame. Such a share is still competing with the microphone.
                screenBacklog = !! fresh && active && measured && last.measured && ! encoderLimited
                    && wait >= 2 * ROOM_MIC_QUEUED_S && resent !== null && last.resent !== null && resent > last.resent;
                if( ! moving && screenBacklog ) sending.push( source );
            }

            // Small shares can take longer than a reading to send a key
            // frame. A recent frame can keep the microphone's timer going.
            // Only the microphone bridges a gap. A larger picture takes new frames.
            let lastFrame: number | undefined;
            if( source === 'screen_share' && active && fresh
                && packets >= last.packets && frames >= previousFrames ){
                lastFrame = moving && packets > last.packets ? at : last.lastFrame;
                sharing = lastFrame !== undefined && at - lastFrame < MIC_HOLD_MS;
            }

            waited.set( sender, { frames, packets, delay, measured, resent, at, clean, lastFrame } );

            pair = selectedPair( report ) ?? pair;

            const available = pair?.availableOutgoingBitrate;

            if( Number.isFinite( available ) && available >= 0 ) estimate = available;
        }

        const mic = publications.find( ( publication ) => publication.source === 'microphone' )?.track?.sender;
        const now = Date.now();
        if( heardFrom !== mic ){
            heard.length = 0;
            narrowAudio = false;
            heardFrom = mic;
        }
        const said = mic ? await hearing( mic, now ) : { clear: false, delivered: false, repaired: false, still: false, quiet: false, talking: false, lossy: false, heavy: false, wire: null, pair: undefined };
        const lossy = said.lossy;

        pair = pair ?? said.pair;

        if( stopped ) return;

        // The sender can survive a handover. The interval spanning the two
        // paths cannot finish a lift or provide a meaningful loss sample.
        const changedPath = lastPair !== undefined && pair?.id !== lastPair;
        lastPair = pair?.id;
        if( changedPath ){
            const current = heard[heard.length - 1];
            heard.length = 0;
            if( current?.at === now ) heard.push( current );
            cameraPath = undefined;
            screenPath = undefined;
            restored = undefined;
            ceiling.interrupt();
            picture.interrupt();
        }

        // Audio alone normally gives no useful estimate. Chrome sometimes
        // does probe again. Require a real rise on this same path, clean
        // speech and a short round trip for the full microphone hold.
        const audioRate = said.pair?.availableOutgoingBitrate;
        const audioRTT = said.pair?.currentRoundTripTime;
        if( changedPath || ! downAlone || camera || hasScreen || ! said.pair?.id
            || mic?.track?.readyState !== 'live' || ! mic.track.enabled || mic.track.muted ){
            narrowAudio = false;
        } else if( said.talking && audioRate > 0 && audioRate < MIC_SQUEEZED_BELOW ){
            narrowAudio = true;
        }
        const audioBack = narrowAudio && said.clear && said.delivered && ! jam.jammed
            && Number.isFinite( audioRate ) && audioRate >= ROOM_MIC_BACK_AT
            && audioRTT > 0 && audioRTT <= 0.15;
        if( audioBack ) estimate = audioRate;
        // Beside video, sound lost past what its spare copy hides is answered sooner: the video can give the room back, a line alone can't.
        // A capped share can send a frame only every few readings. When the
        // microphone went down between frames, treating each gap as audio
        // alone restarts its recovery timer forever. Bridge only a measured
        // gap shorter than that timer, with clean speech and full headroom.
        const betweenFrames = downAlone && sharing && said.talking && ! lossy && ! jam.jammed
            && estimate !== null && Number.isFinite( estimate ) && estimate >= ROOM_MIC_BACK_AT;
        const stalled = screenBacklog && said.talking && estimate !== null && estimate > 0 && estimate < SCREEN_STALLED_BELOW;
        const hold = stalled ? 0 : said.heavy ? ROOM_MIC_HEAVY_HOLD_MS : MIC_HOLD_MS;
        const moved = ! changedPath && ( videoSending || betweenFrames || stalled
            ? ceiling.review( now, estimate, heldBack || queued || lossy || downForLoss || downAlone, hold )
            : ceiling.review( now, 0, lossy || ( downAlone && ! audioBack ) ) );

        if( moved ){
            downAlone = ceiling.lowered && ( downAlone || !( videoSending || stalled ) );
            downForLoss = ceiling.lowered && ( queued || lossy );
        }

        const params = mic?.getParameters();
        const encoding = params?.encodings?.[0];
        let bitrate: number | undefined = ceiling.bitrate;

        if( mic && params && encoding ){
            if( ! tops.has( mic ) ) tops.set( mic, encoding.maxBitrate );

            const top = tops.get( mic );

            bitrate = ceiling.lowered ? Math.min( MIC_CEILING_SLOW, top ?? MIC_CEILING_SLOW ) : top;

            // Every reading looks, so one the sender refused goes again at the next, and so does a new sender's first.
            if( encoding.maxBitrate !== bitrate ){
                if( bitrate === undefined ) delete encoding.maxBitrate;
                else encoding.maxBitrate = bitrate;

                // A negotiation on the microphone must not prevent the camera
                // or screen from being repaired on this reading.
                try { await mic.setParameters( params ); } catch (e) {}
                if( stopped ) return;
            }
        }

        if( changedPath ) return fit( publications );
        if( moved && ! stopped ) options.onChange?.( bitrate ?? MIC_CEILING, estimate );

        // A screen under a very low cap queues its own key frames even when
        // sound is clear. Try one step at a time, with fresh evidence for each.
        // Keep the final lift behind the microphone's return to full quality.
        const rtt = pair?.currentRoundTripTime;
        const healthy = picture.step > 0 && ! jam.jammed && typeof rtt === 'number' && rtt > 0 && rtt <= 0.25;
        // On a previously clear path a 270p slide can keep the estimate
        // low even after the queue drains. Allow one step to 540p only
        // after a rise and return in delay on that same sender and path.
        // Full size still needs the usual headroom and microphone recovery.
        if( screenPath && ( camera || screenPath.sender !== screen || screenPath.pair !== pair?.id ) ) screenPath = undefined;
        if( screen && ! camera && screenFresh && ! queued && ! picture.step && ! ceiling.lowered && ! jam.jammed
            && estimate !== null && estimate >= ROOM_MIC_BACK_AT && typeof pair?.id === 'string' && pair.id && typeof rtt === 'number' && rtt > 0 && rtt <= 0.15 ){
            screenPath = { sender: screen, pair: pair.id, rtt: Math.min( rtt, screenPath?.rtt ?? rtt ), delayed: false };
        }
        if( screenPath && picture.step === 2 && Number.isFinite( rtt ) && rtt >= screenPath.rtt + 0.04 ) screenPath.delayed = true;
        const slideProbe = !! screenPath?.delayed && healthy && picture.step === 2 && slides && ! heldBack && ! queued && said.clear && said.delivered
            && rtt <= 0.15 && rtt <= screenPath.rtt + 0.01 && estimate !== null && estimate >= 200_000;
        const clear = healthy && screenFresh && ! cameraBlocked && said.clear && ! lossy
            && estimate !== null && estimate >= ( picture.step === 1 ? MIC_SLOW_BELOW : 300_000 );
        const needed = picture.step === 1 ? ROOM_MIC_BACK_AT : picture.step === 2 ? MIC_SLOW_BELOW : 300_000;
        const ready = slideProbe || ( clear && ( picture.step !== 1 || ! ceiling.lowered ) && estimate !== null && estimate >= needed );
        if( cameraPath && ( cameraPath.sender !== camera || cameraPath.pair !== pair?.id ) ) cameraPath = undefined;
        const backAtBaseline = cameraPath && rtt <= 0.15 && rtt <= cameraPath.rtt + 0.01;
        const cameraFresh = cameraWait < 0.01 && cameraRetries === 0;
        // Restoring the camera can send several keyframes together. A
        // single queue spike after a lift cost a recovered 3 Mbps call
        // another 28 seconds at 180p. With retries, require a shorter queue,
        // a known path, timely speech and a rising estimate above 1 Mbps.
        if( restored && ( restored.sender !== camera || restored.pair !== pair?.id || hasScreen
            || now < restored.at || now - restored.at > 3 * ROOM_MIC_READ_MS ) ) restored = undefined;
        const settling = cameraRetries === 0 && cameraWait < 3 * ROOM_MIC_QUEUED_S && said.clear;
        const growing = backAtBaseline && said.delivered && cameraRetries <= CAMERA_LIGHT_RETRIES && cameraWait < 2 * ROOM_MIC_QUEUED_S
            && restored?.estimate != null && estimate !== null && estimate >= ROOM_MIC_BACK_AT && estimate >= 1.25 * restored.estimate;
        const keyBurst = restored && cameraKeys !== null && cameraKeys > restored.keys && ( settling || growing )
            && ! jam.jammed && rtt > 0 && rtt <= 0.15 && estimate !== null && estimate >= ROOM_MIC_SLOW_BELOW;
        if( queued ) restored = undefined;
        const troubled = lossy || ( queued && ! clear && ! keyBurst );
        // During measured silence only a moving camera on its usual path
        // can take this route. A gap in audio reports never qualifies.
        const quietCamera = said.quiet && ! hasScreen && cameraFresh && backAtBaseline;
        // A presenter who listens says nothing for minutes, and the last step
        // left the slide at 180 lines all that time. A screen going out clean
        // tries a step after the usual wait, noise in the room or not.
        const quietScreen = said.still && hasScreen && healthy && rtt <= 0.15 && screenFresh && ! cameraBlocked;
        const videoAlone = ( ! mic || quietCamera || quietScreen ) && picture.step > 0 && ! queued && ! jam.jammed
            && estimate !== null && Number.isFinite( estimate ) && estimate > 0
            && ( picture.step > 1 || estimate >= ( quietScreen ? ROOM_MIC_BACK_AT : MIC_SQUEEZED_BELOW ) );
        // Allow for random loss from the beginning of a call. With hundreds
        // of camera packets per reading even a good path can see a retry
        // every time. Require prompt delivery of both tracks in that case.
        // When the reduced camera keeps the estimate low, require room
        // for twice its current limit after paying for the microphone.
        const spare = isolatedRetry && estimate !== null && said.wire !== null && said.wire > 0
            && estimate * PICTURE_FIT - said.wire >= 2_000 * stepCaps( 'camera', picture.step )!.kbps;
        const lightRetries = cameraWait < 0.01 && ( spare || ( estimate !== null && estimate >= 300_000
            && ( cameraRetries <= CAMERA_LIGHT_RETRIES || singleRetry ) ) );
        const onTime = ( cameraFresh && ( ! mic || said.clear ) ) || ( lightRetries && said.delivered );
        // A 50 kbps camera can hold Chrome's estimate below 200 kbps even
        // after a link opens. A longer path can also be empty. Remember its
        // best round trip with an unrestricted camera and a healthy upload.
        // A different sender or ICE pair must qualify on its own.
        if( camera && ! hasScreen && onTime && ! picture.step && ! ceiling.lowered && ! jam.jammed
            && estimate !== null && estimate >= ROOM_MIC_BACK_AT
            && typeof pair?.id === 'string' && pair.id && typeof rtt === 'number' && rtt > 0 && rtt <= 0.15 ){
            cameraPath = { sender: camera, pair: pair.id, rtt: Math.min( rtt, cameraPath?.rtt ?? rtt ) };
        }
        // Even 1% random loss kept a restored 3 Mbps path at 176 kbps.
        // On a known path back at its normal delay, few retries can be
        // harmless if speech arrives and neither queue reaches 10 ms.
        const timely = backAtBaseline && said.delivered && ( cameraFresh || lightRetries );
        const cameraReady = healthy && ! hasScreen && ! queued && estimate !== null
            && estimate >= ( picture.step === 1 ? MIC_SLOW_BELOW : 150_000 )
            && ( timely || ( cameraFresh && ( rtt <= 0.06 || backAtBaseline ) && ( said.clear || videoAlone ) ) );
        const recovery = cameraReady ? 'camera' : ready ? 'screen' : clear && queued ? 'wait' : 'normal';
        const reading = ! ready && ! stalled && !( videoSending && ( said.talking || videoAlone ) ) ? 'idle'
            : ! troubled ? 'clean' : ceiling.lowered ? 'suffering' : 'idle';

        // Allow for the reduced microphone on a step down.
        const down = moved && ceiling.lowered;
        const wire = said.wire === null ? null : down ? said.wire * ( bitrate ?? MIC_CEILING_SLOW ) / ( ( mic && tops.get( mic ) ) ?? MIC_CEILING ) : said.wire;
        const fitting = stepFitting( sending, estimate !== null && wire !== null ? ( estimate * PICTURE_FIT - wire ) / 1000 : null );
        // A few retries in a single speech window put a camera back at 50
        // kbps for 82 seconds on a recovered 3 Mbps link. Wait one reading
        // if speech arrived, the first step fits and both queues are
        // short. This cannot lift the picture or defer a second warning.
        const confirm = lossy && ! lastLossy && said.repaired && healthy && ! hasScreen
            && backAtBaseline && lightRetries && fitting === 1;
        lastLossy = lossy;
        // Give way at once if even our first step is too big and either
        // speech is badly damaged or a stalled share is filling the queue.
        const urgent = ( down && said.heavy && videoSending && said.talking ) || ( stalled && ceiling.lowered && ! picture.step );
        const stepped = ( urgent && picture.giveWay( now, fitting ) )
            || picture.review( now, reading, fitting, confirm ? 'wait' : recovery );

        if( stepped ){
            if( slideProbe ) screenPath = undefined;
            restored = ! picture.step && camera && ! hasScreen && cameraKeys !== null && pair?.id
                ? { sender: camera, pair: pair.id, at: now, keys: cameraKeys, estimate } : undefined;
        }

        await fit( publications );

        if( stopped ) return;

        if( stepped ) options.onPicture?.( picture.step, estimate );

        if( pair && jam.review( jamReading( pair, now ) ) ) options.onUploadJam?.( jam.jammed );
    };

    const timer = setInterval( () => {
        if( stopped || busy ) return;

        busy = true;
        // A sender in the middle of a negotiation may refuse either call: the next reading goes again.
        read().catch( () => {} ).finally( () => {
            busy = false;
        } );
    }, options.readMs ?? ROOM_MIC_READ_MS );

    return () => {
        stopped = true;
        clearInterval( timer );
    };
}
