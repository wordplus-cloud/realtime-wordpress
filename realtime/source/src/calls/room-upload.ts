// How far a room's upload is tried while a screen goes out in it: past the 5 Mbit/s Chromium stops at by itself, but
// only on an upload seen to be wide, and never so far that a slow viewer pays for it.

import {selectedPair} from "./pair.js";
import {UPLOAD_WIDE_BPS} from "./room-publish.js";
import type {ScreenPublish} from "./room-publish.js";
import {canMarkUpload, heldAgain, withUploadMost} from "./upload-most.js";

/**
 * The most a room's upload may be tried for, kbit/s, while a screen goes out in several sizes: a direct call's is
 * UPLOAD_MOST_KBPS. Lower here, as a room's estimate is of the way to the node alone. Chrome sends a picture's packets
 * at about 2.5 times its estimate and the node passes them on as they come, so the wider the estimate, the harder the
 * bursts on a slow viewer's line. Measured 25 Dec 2026, a Mac's 1080p screen at a viewer on 3G (1.5 Mbit/s down, 1%
 * lost): 5.5 frames a second without a maximum (8 calls, 2.8 to 7.1), 4.3 with this one (7 calls, 1.4 to 7.0), and 0.1
 * and 0.4 with 20 and 60 Mbit/s (3 and 4 calls), a third of the packets lost. A viewer on a fast line had 23 frames
 * without, 25 with this one and 27 with 60.
 */
export const ROOM_UPLOAD_MOST_KBPS = 12_000;

/**
 * How many looks in a row have to find the upload wide (UPLOAD_WIDE_BPS). From 4 Mbit/s on one look, a 5 Mbit/s upload
 * was tried further too and its screen had 6 frames a second instead of 7 (10 calls each, 25 Dec 2026).
 */
const UPLOAD_WIDE_LOOKS = 2;

/** How often the estimate is looked at, ms: each second for the first ten, as a screen's first seconds are the ones to gain. */
const UPLOAD_LOOK_MS = 1000;
const UPLOAD_LOOK_LATER_MS = 5000;

/** What tryRoomUpload() needs of the room client's Room: its state, its publishing connection and its own screen. */
interface UploadRoom {
    state?: string;
    engine?: { pcManager?: { publisher?: UploadTransport } };
    localParticipant?: { getTrackPublication?: ( source: string ) => unknown };
}

/** The room client's publishing connection: `offerLock` is held while it makes an offer. */
interface UploadTransport {
    pc?: RTCPeerConnection;
    offerLock?: { lock: () => Promise<() => void> };
    restartingIce?: boolean;
}

const uploadLooks = new WeakMap<object, ReturnType<typeof setTimeout>>();

// A selected pair can still report its last estimate across an ICE restart
// or while the room is reconnecting. Start counting again on a live path.
function connected( room: UploadRoom, publisher: UploadTransport, pc: RTCPeerConnection ): boolean {
    const ice = pc.iceConnectionState;
    return ( room.state === undefined || room.state === 'connected' ) && ! publisher.restartingIce
        && ( pc.connectionState === undefined || pc.connectionState === 'connected' )
        && ( ice === undefined || ice === 'connected' || ice === 'completed' );
}

/**
 * Says the maximum to this side's browser alone, as a direct call's peer does (peer.ts, raiseUpload): both descriptions
 * the connection holds are applied once more, the node's with it, and nothing goes out. The room client could have the
 * node's next answer marked (meshUploadMostKbps), but marks every video codec too, which has libwebrtc take the call's
 * starting bitrate again: the estimate fell from 6 Mbit/s to 1 and, where the probes after it failed (5% lost, a busy
 * machine), was still under 3 ten seconds later (25 Dec 2026).
 */
async function raiseRoomUpload( publisher: UploadTransport, current: () => boolean, pairId?: string ): Promise<void> {
    const unlock = await publisher.offerLock?.lock();
    if( ! unlock ) return;
    const pc = publisher.pc;
    try {
        const own = pc?.currentLocalDescription, held = pc?.currentRemoteDescription;
        if( ! current() || ! pc || pc.signalingState !== 'stable' || own?.type !== 'offer' || held?.type !== 'answer' ) return;
        const answer = heldAgain( held.sdp );
        const marked = withUploadMost( answer, ROOM_UPLOAD_MOST_KBPS );
        // With no Opus section there is nothing to apply. A microphone
        // published later can supply it on a subsequent reading.
        if( marked === answer ) return;
        // The lock may have been held through a change of network.
        const wide = await pc.getStats().then(
            ( report ) => {
                const pair = selectedPair( report );
                return pair?.id === pairId && Number.isFinite( pair?.availableOutgoingBitrate ) && pair.availableOutgoingBitrate >= UPLOAD_WIDE_BPS;
            },
            () => false
        );
        if( ! wide || ! current() || pc.signalingState !== 'stable' ) return;
        // its own as it was, with what the room client had written into it
        await pc.createOffer();
        if( ! current() || pc.signalingState !== 'stable' ) return;
        await pc.setLocalDescription( { type: 'offer', sdp: own.sdp } );
        await pc.setRemoteDescription( { type: 'answer', sdp: marked } );
    } catch( e ){
        // the upload is left to the browser, the connection as it was
        if( pc?.signalingState === 'have-local-offer' ) await pc.setLocalDescription( { type: 'rollback' } );
        throw e;
    } finally {
        unlock();
    }
}

/**
 * Lets a room's upload be tried to ROOM_UPLOAD_MOST_KBPS while its screen goes out in several sizes, once its estimate
 * says it is wide (UPLOAD_WIDE_BPS), and leaves it to the browser otherwise. To be called as a screen is published,
 * before publishTrack(). Any later answer of the node's takes the maximum away again, as a track published or taken back
 * brings one, and so does the connection a full reconnect makes: the looking goes on while the screen does, and says it
 * again. A call without a microphone's section has nowhere to say it, and stays as the browser has it.
 *
 * Skip a screen sent in one picture. The node has nothing smaller to send to a slow
 * viewer, who on 7 Mbit/s was shown 0 to 3 frames a second with it and 7 to 9 without, while the screen itself gained
 * next to nothing (9.6 to 10 Mbit/s; the mesh lab, 24 Dec 2026). Two pictures (H.264, H.265) went from 4-6 to 9.
 */
export function tryRoomUpload( room: unknown, screen: Pick<ScreenPublish, 'simulcast'> ): void {
    if( ! room ) return;
    const r = room as UploadRoom;
    clearTimeout( uploadLooks.get( r ) );
    uploadLooks.delete( r );
    if( ! screen.simulcast ) return;

    // A publication already present can be stopped before the first tick.
    let looks = 0, wide = 0, shared = !! r.localParticipant?.getTrackPublication?.( 'screen_share' );
    // A closing publisher can refuse its last offer. A full reconnect
    // gets a fresh chance, after measuring the replacement connection.
    const refused = new WeakSet<RTCPeerConnection>();
    let measured: RTCPeerConnection | undefined;
    let route: string | undefined;
    const later = () => {
        const timer = setTimeout( () => { void look( timer ); }, looks++ < 10 ? UPLOAD_LOOK_MS : UPLOAD_LOOK_LATER_MS );
        uploadLooks.set( r, timer );
    };
    const look = async ( timer: ReturnType<typeof setTimeout> ) => {
        if( r.state === 'disconnected' || uploadLooks.get( r ) !== timer ) return;
        // A full reconnect unpublishes every track before adding it to the
        // new publisher. Only a connected room can tell us the share ended.
        if( r.state !== undefined && r.state !== 'connected' ){
            wide = 0;
            later();
            return;
        }
        const goes = !! r.localParticipant?.getTrackPublication?.( 'screen_share' );
        if( shared && ! goes ) return;
        shared ||= goes;
        try {
            const publisher = r.engine?.pcManager?.publisher, pc = publisher?.pc;
            if( pc !== measured ){
                measured = pc;
                wide = 0;
            }
            if( shared && pc && ! refused.has( pc ) && connected( r, publisher, pc ) && canMarkUpload( pc.currentRemoteDescription?.sdp ) ){
                // Reading the stats or waiting for the offer lock can span
                // a change of screen, codec or publishing connection.
                const current = () => uploadLooks.get( r ) === timer && connected( r, publisher, pc )
                    && r.engine?.pcManager?.publisher === publisher && publisher.pc === pc
                    && !! r.localParticipant?.getTrackPublication?.( 'screen_share' );
                const pair = selectedPair( await pc.getStats() );
                // A handover can change the ICE pair on the same publisher.
                if( route !== pair?.id ){
                    route = pair?.id;
                    wide = 0;
                }
                const estimate = pair?.availableOutgoingBitrate;
                wide = current() && Number.isFinite( estimate ) && estimate >= UPLOAD_WIDE_BPS ? wide + 1 : 0;
                if( wide >= UPLOAD_WIDE_LOOKS ){
                    wide = 0;
                    await raiseRoomUpload( publisher, current, route ).catch( () => { refused.add( pc ); } );
                }
            } else wide = 0;
        } catch {
            // a connection being remade has no estimate to give
            wide = 0;
        }
        if( uploadLooks.get( r ) === timer ) later();
    };
    later();
}
