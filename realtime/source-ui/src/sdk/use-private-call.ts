import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { CallOptionsContext } from "./call-options.ts";
import type { CallAction, CallContextInterface, CallParticipant } from "../components/calls/context.ts";
import { callInfoDefaults } from "../components/calls/context.ts";
import { _x } from "../inc/globals.ts";
import { setUiUsers } from "../host.ts";
import { useLocalMedia } from "./local-media.ts";
import { useFullScreen } from "./fullscreen.ts";
import { remoteTrack } from "./tracks.ts";
import type { SdkCall, SdkMediaSource, SdkRemoteMedia } from "./types.ts";

/** What the private call screen shows of someone, as Better Messages' participants are. */
export function blankParticipant( identity: string, name = '', avatar = '' ): CallParticipant {
    return {
        identity, name, avatar, link: '', audioLevel: 0, isSpeaking: false, isPinned: false, quality: 'unknown',
        video: null, videoPub: null, audio: null, audioPub: null, screen: null, screenPub: null, screenAudio: null,
        screenAudioPub: null, canPublish: true, canAdmin: false, handRaised: false, micMuted: false,
    };
}

const nothing = async () => undefined;

const noModeration = () => Promise.reject( Object.assign( new Error( 'not_moderated' ), { code: 'not_moderated' } ) );

/**
 * A call between two people made with the SDK (`calls.start()`, or an incoming call accepted), as the private call
 * screen reads it: ringing out, connecting, then connected with the other side's pictures and sound, this page's
 * camera, microphone and screen, and its end. `close` is called once it is over, with what to say about it, if
 * anything.
 *
 * `allowed`, what the app's settings let the call have (Live Support's Video off and Screen sharing off): with `camera`
 * false it is a voice call whatever was asked, its camera never opened nor sent, and the other side's camera never
 * shown, should their page send one; with `screen` false the same for a shared screen and its sound. The screen draws
 * no control for either (the context's `cameraAllowed` and `screenShareAllowed`). Both allowed unless said.
 */
export function usePrivateCall(
    call: SdkCall,
    peer: { name: string; avatar?: string },
    close: ( notice: string | null ) => void,
    adding: Pick<CallContextInterface, 'people' | 'addPerson'> = {},
    allowed: { camera?: boolean; screen?: boolean } = {},
): CallContextInterface {
    const wrapper = useRef<HTMLDivElement | null>( null );
    const options = useContext( CallOptionsContext );
    const camera = allowed.camera !== false;
    const screen = allowed.screen !== false;
    const refused = ( source: SdkMediaSource ) => source === 'camera' ? ! camera : source === 'screen_share' || source === 'screen_share_audio' ? ! screen : false;
    // Nothing refused leaves this page, whatever opened it: the track is stopped, never handed to the call.
    const media = useLocalMedia( ( source, track ) => {
        if ( track && refused( source ) ) {
            track.stop();
            return;
        }
        return call.setTrack( source, track );
    } );
    const full = useFullScreen( wrapper );
    const peerKey = 'user_' + call.peer.user;

    useEffect( () => {
        setUiUsers( [ [ call.peer.user, { name: peer.name, avatar: peer.avatar } ] ] );
    }, [ call.peer.user, peer.name, peer.avatar ] );

    const actionOf = ( state: SdkCall[ 'state' ] ): CallAction =>
        state === 'ringing' ? 'outgoing_call' : state === 'connecting' ? 'connecting' : 'call_in_progress';

    const [ action, setAction ] = useState<CallAction>( actionOf( call.state ) );
    const [ remote, setRemote ] = useState<SdkRemoteMedia>( call.remote );
    const [ statusMessage, setStatusMessage ] = useState( '' );
    const callDurationRef = useRef( 0 );
    const connectedAt = useRef<number | null>( null );
    const zero = useRef( 0 );

    useEffect( () => {
        const onState = ( state: SdkCall[ 'state' ] ) => {
            if ( state === 'ended' ) return;
            setAction( actionOf( state ) );
            if ( state === 'connected' ) {
                connectedAt.current ??= Date.now();
                setStatusMessage( '' );
            }
            if ( state === 'connecting' ) setStatusMessage( _x( 'Connecting...', 'Call Screen', 'bp-better-messages' ) );
            if ( state === 'reconnecting' ) setStatusMessage( _x( 'Connecting...', 'Call Screen', 'bp-better-messages' ) );
        };
        const onRemote = ( next: SdkRemoteMedia ) => setRemote( { ...next } );
        const onWaiting = () => setStatusMessage( _x( 'Waiting for a free place in the call...', 'Call Screen', 'bp-better-messages' ) );
        const onEnded = ( reason: string ) => {
            media.stopAll();
            // A call that became a group call goes on there: the window that holds it opens the group call.
            if ( reason === 'group' ) return;
            close( noticeFor( reason ) );
        };

        call.on( 'state', onState );
        call.on( 'remote', onRemote );
        call.on( 'waiting', onWaiting );
        call.on( 'ended', onEnded );
        if ( call.state === 'ended' ) onEnded( call.endReason ?? 'hangup' );

        // What a call starts with: the microphone, and the camera on a video call, asked for together so the browser
        // asks once.
        void ( call.type === 'video' && camera ? media.enableMicAndCamera() : media.enableMic() );

        const tick = window.setInterval( () => {
            callDurationRef.current = connectedAt.current === null ? 0 : Date.now() - connectedAt.current;
        }, 250 );

        return () => {
            window.clearInterval( tick );
            call.off( 'state', onState );
            call.off( 'remote', onRemote );
            call.off( 'waiting', onWaiting );
            call.off( 'ended', onEnded );
        };
    }, [ call ] );

    const participants = useMemo( () => {
        const other = blankParticipant( peerKey, peer.name, peer.avatar ?? '' );
        // What the call refuses is not shown, should the other side's page send it all the same.
        other.video = camera ? remoteTrack( remote.camera ) : null;
        other.audio = remoteTrack( remote.microphone );
        other.screen = screen ? remoteTrack( remote.screen ) : null;
        other.screenAudio = screen ? remoteTrack( remote.screenAudio ) : null;
        other.micMuted = ! remote.media.microphone;
        other.quality = remote.quality;

        return new Map<string, CallParticipant>( [ [ 'me', blankParticipant( 'me' ) ], [ peerKey, other ] ] );
    }, [ remote, peerKey, peer.name, peer.avatar, camera, screen ] );

    const participantsRef = useRef( participants );
    participantsRef.current = participants;

    const endCall = async () => {
        call.end();
        media.stopAll();
        close( null );
    };

    return {
        wrapper,
        thread: { thread_id: 0, participants: [ call.peer.user ] },
        callInfo: { ...callInfoDefaults, type: camera ? call.type : 'audio', user_ids: [ call.peer.user ] },
        adminMode: false,
        canPublish: true,
        statusMessage,
        participants,
        participantsRef,
        action,
        errorMessages: [],
        callDurationRef,
        bytesReceivedRef: zero,
        bytesSentRef: zero,
        connectionState: action === 'call_in_progress' ? 'connected' : 'connecting',
        endCall,
        answerCall: async () => true,
        activeCameraDevice: media.activeCameraDevice,
        setActiveCameraDevice: media.setActiveCameraDevice,
        selectedCameraDevice: media.selectedCameraDevice,
        setSelectedCameraDevice: media.setSelectedCameraDevice,
        selectedMicrophoneDevice: media.selectedMicrophoneDevice,
        setSelectedMicrophoneDevice: media.setSelectedMicrophoneDevice,
        selectedSpeakerDevice: media.selectedSpeakerDevice,
        setSelectedSpeakerDevice: media.setSelectedSpeakerDevice,
        ...full,
        myCameraTrack: media.camera,
        myCameraTrackRef: media.cameraRef,
        myMicrophoneTrack: media.microphone,
        myMicrophoneTrackRef: media.microphoneRef,
        myScreenVideoTrack: media.screen,
        myScreenVideoTrackRef: media.screenRef,
        switchingCamera: media.switchingCamera,
        // What is refused turns on nothing (allowed-media.ts does the same for any app's call on the screen).
        switchCamera: camera ? media.switchCamera : nothing,
        enableCamera: camera ? media.enableCamera : nothing,
        disableCamera: media.disableCamera,
        enableMic: media.enableMic,
        disableMic: media.disableMic,
        enableShareScreen: screen ? media.enableShareScreen : nothing,
        disableShareScreen: media.disableShareScreen,
        cameraAllowed: camera,
        screenShareAllowed: screen,
        roomLocked: false,
        setRoomLocked: () => {},
        roomMuted: false,
        setRoomMuted: () => {},
        raiseHand: async () => {},
        lowerHand: async () => {},
        lowerAllHands: async () => {},
        myHandRaised: false,
        myMicMuted: false,
        callMode: 'participatory',
        setCallMode: async () => {},
        promoteParticipant: async () => {},
        demoteParticipant: async () => {},
        moderate: noModeration,
        ...adding,
        iconsReverted: false,
        mutedHint: options.mutedHint,
        // local-media.ts sends the camera and the microphone with the effects chosen.
        effects: true,
    } as CallContextInterface;
}

/** What to say once a call ends, by the reason the relay or the call gave: nothing for a hang-up. */
export function noticeFor( reason: string ): string | null {
    switch ( reason ) {
        case 'rejected':
        case 'declined':
            return _x( 'User rejected your call', 'Private Call Screen', 'bp-better-messages' );
        case 'busy':
            return _x( 'The user is busy in another call', 'Private Call Screen', 'bp-better-messages' );
        case 'no_answer':
            return _x( 'The user did not answer', 'Private Call Screen', 'bp-better-messages' );
        case 'answered_elsewhere':
            return _x( 'This call was answered on another device', 'Private Call Screen', 'bp-better-messages' );
        case 'peer_lost':
        case 'room_lost':
            return _x( 'The other side did not reconnect', 'Call Screen', 'bp-better-messages' );
        // The server refused to start it, or the page's connection was down; or it became a group call whose room
        // this page couldn't join, or this browser can't encrypt a room's media.
        case 'not_started':
        case 'not_included':
        case 'forbidden':
        case 'bad_token':
        case 'expired':
        case 'signaling_unavailable':
        case 'connection_failed':
        case 'group_failed':
        case 'encryption_unsupported':
            return _x( 'This call could not be connected', 'Call Screen', 'bp-better-messages' );
        default:
            return null;
    }
}
