import React, { useContext, useEffect, useRef, useState } from "react";
import {__, _x} from "../../inc/globals.ts";
import { offersHand } from "./moderation.ts";
import DevicePanel, { ConfigureBadge, JoinPrompt, NoiseAutoNotice, useConfigureCall, useDevicesBlocked, useJoinPrompt } from "./device-panel.tsx";
import TurnOnAskPrompt from "./ask-prompt.tsx";
import { screenShareSupport, useConfigAvailable } from "../../inc/calls/permissions.ts";
import {CallContext, CallContextInterface} from "./context.ts";
import ConnectionStatus from "../parts/connection-status.tsx";
import Tooltip from "../helpers/tooltip.tsx";
import GroupAudioGrid from "./group-audio-grid.tsx";
import { host } from "../../host.ts";
import Icon, { IconName } from "../../primitives/icons.tsx";
import CallDock, { DockMore } from "./call-dock.tsx";
import { AddPersonPanel } from "./add-person.tsx";
import usePendingActions from "../../inc/calls/pending.ts";
import { Piece } from "../../pieces.tsx";
import { CallViewContext, fullScreenItems } from "./call-view.tsx";
import HostToasts from "./host-toasts.tsx";
import { FreshHandsContext, useFreshHandsState } from "./fresh-hands.ts";
import {
    ModerationPanelContext, PersonPanel, RoomPanel, hostControlsItem, lockedMicItem, roomModerated, useModerationPanel,
    useModeratorNotice,
} from "./moderation-panels.tsx";
import { addPersonItem } from "./people-panel.tsx";
import { RecordingLayerView, RecordingPill } from "./recording.tsx";
import { BanDialog } from "./ban-dialog.tsx";
import { HideReactionsRow, ReactionsPanel, reactionsItem, reactionsOffered, RisingReactions } from "./reactions.tsx";
import { captureItems, LocalCaptureContext, LocalCaptureNotes, LocalCapturePill } from "./capture.tsx";

/**
 * A group audio call, from the CallContext: its roster (GroupAudioGrid) and its dock. The dock holds the user's own
 * controls (microphone, locked while a moderator keeps it off, raised hand for someone who can't send, the settings
 * with the devices, leaving), Participants with how many are in the call (people-panel.tsx), Show Chat / Hide Chat
 * where the call has a chat beside it, Add Person where the call can add people, and a moderator's Host Controls, as in
 * the video room (moderation-panels.tsx).
 */
export default function GroupAudioCallLayout() {
    const {
        thread,
        statusMessage,
        participants,
        action,
        errorMessages,
        iconsReverted,
        endCall,
        answerCall,
        activeCameraDevice,
        selectedCameraDevice,
        selectedMicrophoneDevice,
        selectedSpeakerDevice,
        setSelectedCameraDevice,
        setSelectedMicrophoneDevice,
        setSelectedSpeakerDevice,
        myCameraTrack,
        myCameraTrackRef,
        myMicrophoneTrack,
        myMicrophoneTrackRef,
        myScreenVideoTrack,
        myScreenVideoTrackRef,
        enableCamera,
        disableCamera,
        enableMic,
        disableMic,
        microphoneTurningOn,
        enableShareScreen,
        disableShareScreen,
        enableFullScreen,
        disableFullScreen,
        fullScreenAvailable,
        fullScreenEnabled,
        setFullScreenEnabled,
        connectionState,
        uploadJammed,
        canPublish,
        adminMode,
        callInfo,
        roomLocked,
        setRoomLocked,
        roomMuted,
        setRoomMuted,
        raiseHand,
        lowerAllHands,
        myHandRaised,
        myMicMuted,
        callMode,
        setCallMode,
        moderate,
        moderation,
        chatShown,
        chatToggle,
        callDurationRef,
        turnOnAsks
    } = useContext<CallContextInterface>( CallContext );
    const call = useContext<CallContextInterface>( CallContext );
    // Filling the window or the screen alone (call-view.tsx): the chat beside the call is out of reach then. Not where
    // the host's element fills them with the chat in it.
    const view = useContext( CallViewContext );
    const chatAway = ( view.windowed || fullScreenEnabled ) && ! view.chatInWindow;
    // Record on This Computer, its sound alone unless a screen is shared as it starts, and Take Screenshot while a
    // screen is shared (capture.tsx).
    const capture = useContext( LocalCaptureContext );

    const [ configOpen, setConfigOpen ] = useState( false );
    // Opened from the prompt of the join's Test Microphone, or an ask's (ask-prompt.tsx): the microphone's test runs
    // from the start, once.
    const [ previewOnOpen, setPreviewOnOpen ] = useState( false );
    useEffect( () => { if ( ! configOpen ) setPreviewOnOpen( false ); }, [ configOpen ] );
    const turnOnAsk = turnOnAsks?.received ?? null;
    const [ addOpen, setAddOpen ] = useState( false );
    // The dock's Reactions row (reactions.tsx).
    const [ reactionsOpen, setReactionsOpen ] = useState( false );
    const { panel, from, setPanel, close: closePanel } = useModerationPanel();
    const stageRef = useRef<HTMLDivElement>( null );
    const { notice, remind } = useModeratorNotice( myMicMuted );
    const status = statusMessage || notice;
    // As the video call's: someone who can't send, and with `handsForAll` everyone, a moderator too (moderation.ts).
    const handOffered = offersHand( call );

    // The user's own hand shows a spinner while its request is out (see pending.ts).
    const [ isPending, run ] = usePendingActions();
    const busy = ( key: string ) => isPending( key ) ? 1 : undefined;
    const glyph = ( key: string, name: IconName ) => isPending( key )
        ? <Icon name="spinner" size={ 20 } className="wplus-svg-animate" />
        : <Icon name={ name } size={ 20 } />;
    // The microphone spins as they do while it turns on (turning-on.ts).
    const micGlyph = ( name: IconName ) => microphoneTurningOn
        ? <Icon name="spinner" size={ 20 } className="wplus-svg-animate" />
        : <Icon name={ name } size={ 20 } />;
    const controlsRef = useRef<HTMLDivElement>(null);

    const configAvailable = useConfigAvailable();
    // A mark on Configure while the browser blocks the microphone of someone who may send it: the settings say why.
    const devicesBlocked = useDevicesBlocked( false ) && canPublish;
    const configure = useConfigureCall();
    const [ joinPrompt, dismissJoinPrompt, holdJoinPrompt ] = useJoinPrompt( configOpen );
    // The tiles whose hand just went up, marked for a moderator beside the hand's toast (fresh-hands.ts).
    const freshHands = useFreshHandsState();

    const localParticipant = participants.has('me') ? participants.get('me') : null;
    // Someone who only listens has no tile of their own, and sends nothing to measure: connected, they read as good.
    const quality = localParticipant ? localParticipant.quality : connectionState === 'connected' ? 'good' : 'connecting';

    // Only once in the call: until then nothing has said what this side may send.
    useEffect(() => {
        if( connectionState === 'connected' && ! canPublish ){
            if( myCameraTrackRef.current ){
                disableCamera();
            }

            if( myMicrophoneTrackRef.current ){
                disableMic();
            }

            if( myScreenVideoTrackRef.current ) {
                disableShareScreen();
            }
        }
    }, [ canPublish, connectionState ])

    useEffect(() => {
        if( myMicMuted && myMicrophoneTrackRef.current ){
            disableMic();
        }
    }, [ myMicMuted ])

    return (<ModerationPanelContext.Provider value={ { panel, setPanel, from } }>
        <FreshHandsContext.Provider value={ freshHands }>
        <div ref={ stageRef } className="wplus-group-call-container wplus-call-container" style={{display: "block"}}>
        <GroupAudioGrid />

        {/* Reactions rising over the tiles (reactions.tsx). */}
        <RisingReactions />

        <Piece name="CallStatus" props={ { layout: 'group-audio', action, text: status, duration: callDurationRef?.current ?? 0 } }>
            { status && <div className="wplus-group-call-status" role="status" part="call-status">{ status }</div> }
        </Piece>

        {/* A raised hand and who joined, for a moderator (host-toasts.tsx). */}
        { adminMode && <HostToasts /> }

        {/* Joined with the microphone off, and Test Microphone (device-panel.tsx). */}
        { turnOnAsk
            ? <TurnOnAskPrompt video={ false } preview={ () => { setPreviewOnOpen( true ); setConfigOpen( true ); } } />
            : joinPrompt && <JoinPrompt video={ false } preview={ () => { setPreviewOnOpen( true ); setConfigOpen( true ); } } dismiss={ dismissJoinPrompt } hold={ holdJoinPrompt } /> }

        {/* The recording's notice and dialogs, and its pill in the bar, as in the video room. */}
        <RecordingLayerView audio />
        <LocalCaptureNotes />
        <BanDialog />

        {/* AI Noise Removal turned on by the app's default, once a call (device-panel.tsx). */}
        <NoiseAutoNotice />

            <div ref={controlsRef} className="wplus-group-call-controls-v2" part="call-controls">
                { configOpen === true && <DevicePanel video={ false } start={ previewOnOpen ? 'microphone' : undefined } close={ () => setConfigOpen( false ) } /> }
                { addOpen && <AddPersonPanel close={ () => setAddOpen( false ) } /> }
                <ConnectionStatus state={connectionState} quality={quality} jammed={ !! uploadJammed }></ConnectionStatus>
                <RecordingPill />
                <LocalCapturePill />

                <CallDock className="wplus-group-call-controls-buttons" pinned={ 1 } menu={ connectionState === 'connected' && call.reactions ? <HideReactionsRow /> : undefined }>
                    {/* The lean dock, as in the video room: the chat beside the call and the device settings at its
                        start, then the microphone, sharing, a hand for someone who can't send, Participants, the
                        call's size, Host Controls, and Add Person in More whatever the room. */}

                    {/* Show / hide the conversation, before the call is connected too — see the video room. */}
                    { ( chatToggle && ! chatAway ) &&
                        <Tooltip content={ chatShown ? _x('Hide Chat', 'Call Controls', 'bp-better-messages') : _x('Show Chat', 'Call Controls', 'bp-better-messages') }>
                            <span onClick={ () => chatToggle( ( shown: boolean ) => ! shown ) } className="wplus-toggle-chat" data-active={ chatShown ? 1 : undefined }>
                                <Icon name="thread" size={ 20 } />
                            </span>
                        </Tooltip>
                    }

                    { ( connectionState === 'connected' && configAvailable ) &&
                        <Tooltip content={ configure.label }>
                            <span onClick={() => { setConfigOpen(!configOpen) }} className="wplus-configure-call" aria-label={ configure.label } aria-expanded={ configOpen } data-warning={ devicesBlocked ? 1 : undefined } data-noise={ configure.noise ? 1 : undefined }>
                                <Icon name="settings" size={ 20 } />
                                <ConfigureBadge noise={ configure.noise } />
                            </span>
                        </Tooltip>
                    }

                    { connectionState === 'connected' &&
                        <>
                            { ( canPublish && ! myMicMuted ) &&
                                <>
                                    { myMicrophoneTrack &&
                                        <Tooltip content={_x('Disable Microphone', 'Group Video Chat', 'bp-better-messages')}>
                                            <span onClick={disableMic} className="wplus-disable-mic">
                                                { ! iconsReverted && <Icon name="micOff" size={ 20 } />}
                                                { iconsReverted && <Icon name="mic" size={ 20 } />}
                                            </span>
                                        </Tooltip>
                                    }
                                    {! myMicrophoneTrack &&
                                        <Tooltip content={_x('Enable Microphone', 'Group Video Chat', 'bp-better-messages')}>
                                            <span onClick={enableMic} data-busy={ microphoneTurningOn ? 1 : undefined } className="wplus-enable-mic">
                                                { micGlyph( iconsReverted ? 'micOff' : 'mic' ) }
                                            </span>
                                        </Tooltip>
                                    }
                                </>
                            }
                            { ( canPublish && myMicMuted ) && lockedMicItem( remind ) }

                            { ( canPublish && screenShareSupport && call.screenShareAllowed !== false ) &&
                                <>
                                    { ! myScreenVideoTrack &&
                                        <Tooltip content={_x('Share Screen', 'Group Video Chat', 'bp-better-messages')}>
                                            <span onClick={enableShareScreen} className="wplus-switch-share-screen">
                                                <Icon name="screenShare" size={ 20 } />
                                            </span>
                                        </Tooltip>
                                    }

                                    { myScreenVideoTrack &&
                                        <Tooltip content={_x('Stop Screen Sharing', 'Group Video Chat', 'bp-better-messages')}>
                                            <span onClick={disableShareScreen} className="wplus-switch-share-screen" data-active="1">
                                                <Icon name="screenShareOff" size={ 20 } />
                                            </span>
                                        </Tooltip>
                                    }
                                </>
                            }

                            { handOffered && <>
                                { ! myHandRaised &&
                                    <Tooltip content={_x('Raise Hand', 'Group Audio Chat', 'bp-better-messages')}>
                                        <span onClick={() => run( 'own-hand', raiseHand )} data-busy={ busy( 'own-hand' ) } className="wplus-raise-hand">
                                            { glyph( 'own-hand', 'raisehand' ) }
                                        </span>
                                    </Tooltip>
                                }
                                { myHandRaised &&
                                    <Tooltip content={_x('Lower Hand', 'Group Audio Chat', 'bp-better-messages')}>
                                        <span onClick={() => run( 'own-hand', raiseHand )} data-busy={ busy( 'own-hand' ) } className="wplus-lower-hand wplus-hand-active">
                                            { glyph( 'own-hand', 'raisehand' ) }
                                        </span>
                                    </Tooltip>
                                }
                            </> }

                            {/* An emoji to everyone in the call, listeners too (reactions.tsx). */}
                            { reactionsOffered( call ) && reactionsItem( reactionsOpen, () => setReactionsOpen( ! reactionsOpen ) ) }

                            {/* No Participants: the roster is the list of everyone. Add Person, where the call can add
                                people, is in More, as in a call between two. */}
                            <DockMore>{ addPersonItem( call, addOpen, () => setAddOpen( ! addOpen ) ) }</DockMore>

                            {/* Expand to the window, then the whole screen (call-view.tsx). */}
                            { fullScreenItems( call, view ) }

                            {/* Record on This Computer and Take Screenshot, in More (capture.tsx). */}
                            { captureItems( capture ) }

                            {/* The room's rules in one panel — see the video room. */}
                            { ( adminMode && roomModerated( moderation, call.recording ) ) &&
                                hostControlsItem( panel === 'room', roomMuted || roomLocked || callMode === 'broadcast', () => setPanel( panel === 'room' ? null : 'room' ) )
                            }
                        </>
                    }
                    <Tooltip content={_x('Exit Chat', 'Group Audio Chat', 'bp-better-messages')}>
                        <span onClick={ () => endCall() } className="wplus-exit-room">
                            <Icon name="logout" size={ 20 } />
                        </span>
                    </Tooltip>
                </CallDock>
            </div>

            {/* The emoji of the dock's Reactions, at its button (reactions.tsx). */}
            { ( reactionsOpen && connectionState === 'connected' && reactionsOffered( call ) ) && <ReactionsPanel stage={ stageRef } close={ () => setReactionsOpen( false ) } /> }

            {/* The moderator's menus, at the button that opened them (moderation-panels.tsx). */}
            { ( adminMode && panel === 'room' ) && <RoomPanel stage={ stageRef } close={ closePanel } /> }
            { ( adminMode && panel !== null && panel !== 'room' ) && <PersonPanel key={ panel + from } stage={ stageRef } tileKey={ panel } type="audio" from="tile" close={ closePanel } /> }
        </div>
        </FreshHandsContext.Provider>
    </ModerationPanelContext.Provider>
    )
}
