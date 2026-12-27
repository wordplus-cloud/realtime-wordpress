import React, {useContext, useEffect, useRef, useState } from "react";
import {CallContext, CallContextInterface, CallParticipant} from "./context.ts";
import {isMobile} from "../../inc/functions/browser-info.ts";
import { deepFocus, focusBack } from "./focus-return.ts";
import UserAvatar from "../users/user-avatar.tsx";
import {__, _x} from "../../inc/globals.ts";
import DevicePanel, { ConfigureBadge, EffectsSlowNotice, NoiseAutoNotice, useConfigureCall, useDevicesBlocked } from "./device-panel.tsx";
import Tooltip from "../helpers/tooltip.tsx";
import {
    pictureInPictureSupport as pictureInPicture,
    screenShareSupport,
    useConfigAvailable
} from "../../inc/calls/permissions.ts";
import {formatSize, msToTime} from "../../inc/functions.ts";
import useStateRef from "../../inc/hooks/state-ref.ts";
import Resizable from "../helpers/resizable.tsx";
import Icon, { IconName } from "../../primitives/icons.tsx";
import CallDock, { DockMore } from "./call-dock.tsx";
import { AddPersonPanel } from "./add-person.tsx";
import { addPersonItem } from "./people-panel.tsx";
import { cssRatio, useMediaRatio, usePictureDrawn } from "../../inc/calls/ratio.ts";
import useHeld, { PAUSED_NOTICE_MS } from "../../inc/hooks/held.ts";
import { Piece } from "../../pieces.tsx";
import { CallViewContext, fullScreenItems } from "./call-view.tsx";
import { CameraOptimizingNotice, useCameraOptimizing } from "./optimizing.tsx";
import { pictureless, stalledShown, STALLED_VIDEO_CLASS, VideoInterruptedNotice } from "./stalled.tsx";
import UploadJamChip from "./upload-jam.tsx";
import { HideReactionsRow, ReactionsPanel, reactionsItem, reactionsOffered, RisingReactions } from "./reactions.tsx";
import { captureItems, LocalCaptureContext, LocalCaptureOverlay } from "./capture.tsx";

/**
 * A call between two people, from the CallContext: ringing out (the other side's picture, Calling..., cancel) or in
 * (Answer and Reject), then their camera or shared screen with the user's own picture in a corner that can be resized,
 * the call's time, and the dock (microphone, camera, turning it, sharing the screen, Show Chat / Hide Chat beside a
 * chat, the settings with the devices, full screen, hanging up, and in More picture in picture and Add Person).
 */
export default function PrivateCallLayout() {
    const {
        thread,
        callInfo,
        statusMessage,
        participants,
        action,
        errorMessages,
        bytesSentRef,
        bytesReceivedRef,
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
        switchingCamera,
        myMicrophoneTrack,
        myMicrophoneTrackRef,
        myScreenVideoTrack,
        switchCamera,
        enableCamera,
        disableCamera,
        cameraChecking,
        cameraTurningOn,
        optimizingMaxMs,
        enableMic,
        disableMic,
        microphoneTurningOn,
        enableShareScreen,
        disableShareScreen,
        enableFullScreen,
        disableFullScreen,
        callDurationRef,
        fullScreenAvailable,
        fullScreenEnabled,
        setFullScreenEnabled,
        chatShown,
        chatToggle
    } = useContext<CallContextInterface>( CallContext );
    const call = useContext<CallContextInterface>( CallContext );
    // Filling the window or the screen alone (call-view.tsx): the chat beside the call is out of reach then. Not where
    // the host's element fills them with the chat in it.
    const view = useContext( CallViewContext );
    const chatAway = ( view.windowed || fullScreenEnabled ) && ! view.chatInWindow;
    // Record on This Computer and Take Screenshot (capture.tsx).
    const capture = useContext( LocalCaptureContext );
    // What the app's settings let this call have (allowed-media.ts): no control for a camera or a screen it refuses.
    const cameraAllowed = call.cameraAllowed !== false;
    const screenAllowed = call.screenShareAllowed !== false;

    const [, setTick] = useState(0);
    useEffect(() => {
        const id = setInterval(() => setTick(t => t + 1), 1000);
        return () => clearInterval(id);
    }, []);

    const callDuration = callDurationRef ? callDurationRef.current : 0;
    const bytesSent = bytesSentRef ? bytesSentRef.current : 0;
    const bytesReceived = bytesReceivedRef ? bytesReceivedRef.current : 0;

    const configAvailable = useConfigAvailable();
    // A mark on Configure while the browser blocks the camera or the microphone: the settings say why.
    const devicesBlocked = useDevicesBlocked( cameraAllowed );
    const configure = useConfigureCall();

    const [ configOpen, setConfigOpen ] = useState( false );
    const [ addOpen, setAddOpen ] = useState( false );
    // The dock's Reactions row (reactions.tsx).
    const [ reactionsOpen, setReactionsOpen ] = useState( false );

    // The camera spins while it turns on (turning-on.ts) and while it is checked before it goes out (context.ts), as a
    // group call's controls do while their request is out, and the microphone while it turns on. The camera still takes
    // a press: turning it off wins over its check at once.
    const cameraBusy = cameraChecking || cameraTurningOn;
    const cameraGlyph = ( name: IconName ) => cameraBusy
        ? <Icon name="spinner" size={ 20 } className="wplus-svg-animate" />
        : <Icon name={ name } size={ 20 } />;
    const micGlyph = ( name: IconName ) => microphoneTurningOn
        ? <Icon name="spinner" size={ 20 } className="wplus-svg-animate" />
        : <Icon name={ name } size={ 20 } />;

    const [ myCameraVideo, setMyCameraVideo ] = useStateRef<HTMLVideoElement | null>(null);

    // The own-camera chip is kept invisible until the browser has drawn a
    // frame of the camera, so it fades in at its real proportions instead of
    // jumping from the element's default box to the video's — and on a phone
    // it waits for WebKit to have the frame in hand before the picture takes
    // the chip's size, or the picture comes out a fraction of it (see
    // usePictureDrawn). A picture shown before the browser counted a frame
    // of it is sized once more when it does.
    const selfPicture = usePictureDrawn( myCameraVideo, myCameraTrack );

    const selfPreviewClass = "wplus-call-small-video"
        + ( selfPicture ? " wplus-call-small-video--ready" : "" )
        + ( selfPicture === 'counted' ? " wplus-call-small-video--counted" : "" );
    const [ myScreen, setMyScreen ] = useStateRef<HTMLVideoElement | null>(null);

    const [ primaryVideo, setPrimaryVideo ] = useState<'screen' | 'camera'>('screen');

    const [ otherParticipant, setOtherParticipant ] = useState<CallParticipant | null>(null);

    useEffect(() => {
        let otherParticipant : CallParticipant | null = null;

        if( participants.size > 0 ){
            for (const [key, participant] of participants.entries()) {
                if (key !== 'me') {
                    otherParticipant = participant;
                    break; // Exit the loop after setting the other participant
                }
            }
        }

        setOtherParticipant( otherParticipant );
    }, [ participants ]);

    // The track attached is the one detached. The ref read at cleanup is
    // already empty when a call ends, so the preview never detached its
    // track, and a device switch keeps the element while the track under it
    // changes, so the new camera never reached the preview at all.
    useEffect(() => {
        const track = myCameraTrack;

        if( ! myCameraVideo || ! track ) return;

        if ( ! track.attachedElements.includes(myCameraVideo)) {
            track.attach(myCameraVideo);
        }

        return () => {
            if (track.attachedElements.includes(myCameraVideo)) {
                track.detach(myCameraVideo);
            }
        }
    }, [ myCameraVideo, myCameraTrack ])

    useEffect(() => {
        const track = myScreenVideoTrack;

        if( ! myScreen || ! track ) return;

        if ( ! track.attachedElements.includes(myScreen)) {
            track.attach(myScreen);
        }

        return () => {
            if (track.attachedElements.includes(myScreen)) {
                track.detach(myScreen);
            }
        }
    }, [ myScreen, myScreenVideoTrack ])

    const [ isTapped, setIsTapped ] = useState( false );
    const tappedTimeout = useRef<number | undefined>(undefined);
    const onTapped = () => {
        clearTimeout(tappedTimeout.current);

        setIsTapped( true );

        tappedTimeout.current = window.setTimeout( () => {
            setIsTapped( false );
        }, 5000 )
    }

    // While the controls are hidden on a phone, a touch lands on the picture under them, and showing them at once put
    // a button where the finger was: the click that ended the touch pressed it. A tap meant only to bring the controls
    // back ended the call when it fell on End Call (from a support report). So a click on the controls is
    // a press of theirs only when its touch began on them.
    const controlsRef = useRef<HTMLDivElement | null>( null );
    const touchBegan = useRef<{ at: number, onControls: boolean } | null>( null );
    const onTouchStart = ( e: React.TouchEvent ) => {
        touchBegan.current = { at: Date.now(), onControls: !! controlsRef.current?.contains( e.target as Node ) };
        onTapped();
    };
    const onClickCapture = ( e: React.MouseEvent ) => {
        const began = touchBegan.current;
        touchBegan.current = null;
        if ( ! began || began.onControls || Date.now() - began.at > 1000 ) return;
        if ( ! controlsRef.current?.contains( e.target as Node ) ) return;
        e.stopPropagation();
        e.preventDefault();
    };

    const [ videoElement, setVideoElement, videoElementRef ] = useStateRef<HTMLVideoElement | null>(null);
    const [ audioElement, setAudioElement ] = useState<HTMLAudioElement | null>(null);
    const [ screenElement, setScreenElement ] = useStateRef<HTMLVideoElement | null>(null);
    const [ screenAudioElement, setScreenAudioElement ] = useState<HTMLAudioElement | null>(null);

    // What each corner chip is shaped like. The same two elements carry the
    // other side's camera and screen whether they are on the stage or in a
    // chip, so reading them here covers both places they can be shown.
    //
    // Resizable hands the answer to CSS as --wplus-chip-ratio, so these are the
    // written form; the group grids take the same reading as a number and do
    // arithmetic with it.
    const myCameraRatio = cssRatio( useMediaRatio( myCameraVideo ) );
    const myScreenRatio = cssRatio( useMediaRatio( myScreen ) );
    const peerCameraRatio = cssRatio( useMediaRatio( videoElement ) );
    const peerScreenRatio = cssRatio( useMediaRatio( screenElement ) );

    useEffect(() => {
        if( !! audioElement && audioElement.setSinkId ){
            audioElement.setSinkId(selectedSpeakerDevice);
        }
    }, [ audioElement, selectedSpeakerDevice ]);

    useEffect(() => {
        if( !! screenAudioElement && screenAudioElement.setSinkId ){
            screenAudioElement.setSinkId(selectedSpeakerDevice);
        }
    }, [ screenAudioElement, selectedSpeakerDevice ]);

    const [ picInPic, setPicInPic ] = useState( false );

    const switchPicInPic = async () => {
        let video = videoElementRef.current;

        if (video) {
            if (video !== document.pictureInPictureElement) {
                await video.requestPictureInPicture();

                setPicInPic( true );
            } else {
                await document.exitPictureInPicture();
                setPicInPic( false );
            }
        }
    }

    const switchVideos = () => {
        setPrimaryVideo( (primaryVideo) => primaryVideo === 'screen' ? 'camera' : 'screen' );
    }

    // These run before the element is there too, and attach nothing to a
    // track then: as 2.0's did, kept as they were when typed.
    useEffect(() => {
        if ( !! otherParticipant && !! otherParticipant.video && ! otherParticipant.video.attachedElements.includes(videoElement!) ) {
            otherParticipant.video.attach(videoElement!);
        }
    }, [ videoElement, otherParticipant ]);

    useEffect(() => {
        if ( !! otherParticipant && !! otherParticipant.audio && ! otherParticipant.audio.attachedElements.includes(audioElement!) ) {
            otherParticipant.audio.attach(audioElement!);
        }
    }, [ audioElement, otherParticipant ]);

    useEffect(() => {
        if ( !! otherParticipant && !! otherParticipant.screen && ! otherParticipant.screen.attachedElements.includes(screenElement!) ) {
            otherParticipant.screen.attach(screenElement!);
        }
    }, [ screenElement, otherParticipant ]);

    useEffect(() => {
        if ( !! otherParticipant && !! otherParticipant.screenAudio && ! otherParticipant.screenAudio.attachedElements.includes(screenAudioElement!) ) {
            otherParticipant.screenAudio.attach(screenAudioElement!);
        }
    }, [ screenAudioElement, otherParticipant ]);

    useEffect(() => {
        if( !! audioElement && audioElement.setSinkId ){
            audioElement.setSinkId(selectedSpeakerDevice);
        }
    }, [ audioElement, selectedSpeakerDevice ]);

    useEffect(() => {
        if( !! screenAudioElement && screenAudioElement.setSinkId ){
            screenAudioElement.setSinkId(selectedSpeakerDevice);
        }
    }, [ screenAudioElement, selectedSpeakerDevice ]);

    const [ justConnected, setJustConnected ] = useState( false );
    const justConnectedTimeout = useRef<number | undefined>(undefined);

    useEffect(() => {
        if( action === 'call_in_progress' ){
            setJustConnected( true );

            clearTimeout(justConnectedTimeout.current);

            justConnectedTimeout.current = window.setTimeout( () => {
                setJustConnected( false );
            }, 15000 );
        }
    }, [action]);

    // The other side's microphone. A direct call reports the peer's media
    // state as it changes, so a muted microphone shows at once; on a LiveKit
    // call the missing track only counts once the first tracks have had
    // time to arrive.
    // A peer away for a moment keeps its place (call-container's participantAway), not its microphone state.
    const peerPresent = !! otherParticipant && otherParticipant.quality !== 'lost' && ! otherParticipant.reconnecting;
    const peerMicOff = action === 'call_in_progress' && peerPresent && ! otherParticipant.audio && ( otherParticipant.micMuted || ! justConnected );
    const peerHasPicture = !! otherParticipant && ( !! otherParticipant.video || !! otherParticipant.screen );
    // Their picture paused by the media server for this page's download (a call on the room; a direct call has no
    // server between them): frozen on its last frame, so the call says why once it has stayed so for a moment.
    // Their camera moving to another codec on the room shows "Optimizing video quality..." instead (optimizing.tsx),
    // only while the stage shows their camera: never over a screen they share.
    const peerOptimizing = useCameraOptimizing( otherParticipant, videoElement, optimizingMaxMs );
    const peerOptimizingShown = peerOptimizing.shown && peerPresent && ( ! otherParticipant.screen || primaryVideo === 'camera' );
    const peerPaused = useHeld( action === 'call_in_progress' && peerPresent && ! peerOptimizingShown
        && ( ( !! otherParticipant.video && !! otherParticipant.videoPaused ) || ( !! otherParticipant.screen && !! otherParticipant.screenPaused ) ), PAUSED_NOTICE_MS );
    // Their media stopped arriving while they are still in the call (stalled.tsx): their camera's last frame blurred,
    // and their screen's when nothing of theirs arrives, which the call says as "The other side lost connection";
    // "Video interrupted" while their camera alone stopped and the stage shows it, unless the call says why it holds it.
    const peerStalled = action === 'call_in_progress' && peerPresent ? stalledShown( otherParticipant, false ) : null;
    const peerInterrupted = peerStalled === 'video' && ! peerOptimizingShown && ! peerPaused;
    const peerCameraClass = ( base: string ) => base + ( peerStalled === 'all' || peerInterrupted ? ' ' + STALLED_VIDEO_CLASS : '' );
    const peerScreenClass = ( base: string ) => base + ( peerStalled === 'all' ? ' ' + STALLED_VIDEO_CLASS : '' );
    // Their camera on the stage never showed a frame here, so there is no last frame to blur: their face on it.
    const peerFaceShown = ( peerStalled === 'all' || peerInterrupted ) && !! otherParticipant?.video
        && ( ! otherParticipant.screen || primaryVideo === 'camera' ) && pictureless( videoElement );
    const peerFace = peerFaceShown && <div className="wplus-call-animation wplus-animation-pause">
        <UserAvatar user_id={ thread.participants[0] } link={ false } size={ 100 } fromThread={ thread } presence={ false } />
    </div>;

    // A keyboard reaches the call (an SDK review, 2026-10-14): the window is a stop in the Tab order and takes the focus
    // as it opens, so the next Tab is on its controls, which show while it or one of them has the keyboard (call-stage
    // .scss). The focus goes back where it was as it closes.
    const callRef = useRef<HTMLDivElement | null>( null );
    useEffect( () => {
        const before = deepFocus();
        callRef.current?.focus( { preventScroll: true } );
        return () => focusBack( before );
    }, [] );

    // The other side's sound, inside their tile, and after an app's own tile in its place (pieces.tsx).
    const sound = !! otherParticipant && <>
        { ( otherParticipant.audio ) &&
            <audio ref={ setAudioElement } autoPlay playsInline className={'audio1'} muted={false} style={{display: 'none'}} />
        }
        { ( otherParticipant.screenAudio ) &&
            <audio ref={ setScreenAudioElement } autoPlay playsInline className={'audio2'} muted={false} style={{display: 'none'}} />
        }
    </>;

    // A dialog named by the other person, so a screen reader says whom the call is with as it opens.
    return <div ref={ callRef } tabIndex={ 0 } role="dialog" aria-label={ otherParticipant?.name || undefined } onTouchStart={ onTouchStart } onClickCapture={ onClickCapture } className={((isMobile() && isTapped) ? "wplus-tapped " : '') + "wplus-video-container wplus-private-call wplus-call-container"}>
        { ( action === 'outgoing_call' || action === 'incoming_call' ) && <>
            { ( !! myCameraTrack && !! myScreenVideoTrack ) &&
                <Resizable className={ selfPreviewClass } resizeDirection={"top-left"} aspectRatio={ myCameraRatio }>
                    <video ref={setMyCameraVideo} datatype={'camera'} autoPlay={true} playsInline muted={true}/>
                </Resizable>
            }

            <div className="wplus-main-placeholder">
                { ( !! myCameraTrack && ! myScreenVideoTrack ) &&
                    <div className="wplus-placeholder-video">
                        <video ref={setMyCameraVideo} datatype={'camera'} autoPlay={true} playsInline muted={true}/>
                    </div>
                }
                {( !! myScreenVideoTrack ) &&
                    <div className="wplus-placeholder-video wplus-video-contain">
                        <video ref={setMyScreen} datatype={'screen'} autoPlay={true} playsInline muted={true}/>
                    </div>
                }

                <div className={ "wplus-call-animation " } >
                    <UserAvatar user_id={thread.participants[0]} link={false} size={100} fromThread={thread}/>
                </div>

                <Piece name="CallStatus" props={ { layout: 'private', action, text: statusMessage, duration: callDuration } }>
                <div className="wplus-placeholder-message" part="call-status">
                    { statusMessage && <span className="wplus-placeholder-status">{statusMessage}</span> }

                    { ! statusMessage && <>
                        {action === "incoming_call" && <span className="wplus-placeholder-incoming-text">{_x('Incoming Call', 'Private Call Screen', 'bp-better-messages')}</span>}
                        {action === "outgoing_call" && <span className="wplus-placeholder-outgoing-text">{_x('Calling...', 'Private Call Screen', 'bp-better-messages')}</span>}
                    </>}
                </div>
                </Piece>

                {errorMessages.length > 0 &&
                    <div className="wplus-placeholder-no-access-message">
                        <div className="wplus-placeholder-no-access-message-icon">
                            <Icon name="alert" size={ 28 } />
                        </div>
                        <div className="wplus-placeholder-no-access-message-text">
                            {errorMessages.map((error, index) => (
                                <p key={"error_" + index} style={{margin: 0}}>{error}</p>
                            ))}
                        </div>
                    </div>
                }
            </div>
        </>}


        { ( action === 'call_in_progress' || action === 'connecting' ) && <>
            {/* The 1:1 screen has no connection badge to carry the jam's mark: it stands alone in the stage's top end corner. */}
            <UploadJamChip />
            {/* A recording on this computer, the other person's, and their notes, at the top of the picture: no bar to
                carry them here (capture.tsx). */}
            <LocalCaptureOverlay />
            <Piece name="VideoTile" props={ { participant: otherParticipant, action } } always={ sound }>
            <div className="wplus-main-video" part="video-tile">
                { ( ! otherParticipant || ( ! otherParticipant.video && ! otherParticipant.screen ) ) &&
                    <div className="wplus-main-placeholder">
                        <div className="wplus-call-animation wplus-animation-pause">
                            {/* Answered: they are plainly there, and the dot says so no more (it does while it rings). */}
                            <UserAvatar user_id={thread.participants[0]} link={false} size={100} fromThread={thread} presence={false}/>
                        </div>
                        <Piece name="CallStatus" props={ { layout: 'private', action, text: statusMessage, duration: callDuration } }>
                        <div className={"wplus-placeholder-message"} part="call-status">
                            {action === 'connecting' &&
                                <span className={"wplus-placeholder-status"}>{statusMessage}</span>}
                            {action === 'call_in_progress' &&
                                <span className={"wplus-timer"}>{msToTime(callDuration)}</span>}
                        </div>
                        </Piece>

                        { peerMicOff &&
                            <div className="wplus-placeholder-no-source-message">
                                <Icon name="micOff" size={ 24 } />

                                <div className="wplus-placeholder-participant-no-source-message-text">
                                    { callInfo.type === 'video'
                                        ? _x('The microphone and camera not enabled at the other side', 'Call Screen', 'bp-better-messages')
                                        : _x('The microphone is not enabled at the other side', 'Call Screen', 'bp-better-messages') }
                                </div>
                            </div>}
                    </div>
                }

                { ( peerMicOff && peerHasPicture ) &&
                    <div className="wplus-placeholder-participant-muted-message">
                        <Icon name="micOff" size={ 20 } />

                        <div className="wplus-placeholder-participant-muted-message-text">
                            {_x('The microphone is not enabled at the other side', 'Call Screen', 'bp-better-messages')}
                        </div>
                    </div>
                }

                { ( ( ! justConnected && otherParticipant && otherParticipant.quality === 'lost' ) || peerStalled === 'all' ) && <>
                    <div className="wplus-placeholder-participant-lost-message">
                        <Icon name="wifiOff" size={ 24 } />

                        <div className="wplus-placeholder-participant-lost-message-text">
                            {_x('The other side lost connection', 'Call Screen', 'bp-better-messages')}
                        </div>
                    </div>
                </> }

                {( !! otherParticipant ) && <>
                    { ( otherParticipant.video && ! otherParticipant.screen ) &&
                        <video ref={setVideoElement} datatype="camera" autoPlay playsInline className={ peerCameraClass( 'video1' ) } muted={false}/>
                    }

                    { otherParticipant.screen && <>
                        { ( primaryVideo === 'screen' ) && <video ref={setScreenElement} datatype="screen" autoPlay playsInline className={ peerScreenClass( 'video2' ) } muted={false}/> }
                        { ( primaryVideo === 'camera' ) && <video ref={setVideoElement} datatype="camera" autoPlay playsInline className={ peerCameraClass( 'video1' ) } muted={false}/> }
                    </> }

                    { peerOptimizingShown && <CameraOptimizingNotice state={ peerOptimizing } avatar={ otherParticipant.avatar } main /> }

                    { ( peerInterrupted && !! otherParticipant.video && ( ! otherParticipant.screen || primaryVideo === 'camera' ) ) && <VideoInterruptedNotice main face={ peerFace || undefined } /> }

                    { ( peerFaceShown && peerStalled === 'all' ) && <div className="wplus-call-stalled-face-main" aria-hidden="true">{ peerFace }</div> }

                    { peerPaused &&
                        <div className="wplus-call-paused wplus-call-paused-main" part="video-paused">
                            <div className="wplus-call-paused-notice">
                                <Icon name="wifiWeak" size={ 22 } />
                                <div>
                                    <p>{ _x('Paused: weak connection', 'Call Screen', 'bp-better-messages') }</p>
                                    <p>{ _x('Your connection cannot carry this video right now. The sound goes on and the video comes back by itself.', 'Call Screen', 'bp-better-messages') }</p>
                                </div>
                            </div>
                        </div>
                    }

                    { sound }
                </> }
            </div>
            </Piece>

            { ( !! myCameraTrack ) &&
                <Piece name="SelfView" props={ { track: myCameraTrack } }>
                    <Resizable className={ selfPreviewClass } resizeDirection={"top-left"} aspectRatio={ myCameraRatio } part="self-view">
                        <video ref={setMyCameraVideo} datatype={'camera'} autoPlay playsInline muted={true}/>
                    </Resizable>
                </Piece>
            }

            { ( !! otherParticipant && otherParticipant.video && otherParticipant.screen )  && <>
                { primaryVideo === 'screen' &&
                    <Resizable className={"wplus-call-small-video-2"} resizeDirection={"top-right"} aspectRatio={ peerCameraRatio }>
                        <span className="wplus-switch-videos" onClick={switchVideos}><Icon name="swapVideos" size={ 14 } /></span>
                        <video ref={ setVideoElement } className={ peerCameraClass( '' ).trim() || undefined } autoPlay playsInline muted={true} />
                    </Resizable>
                }

                { primaryVideo === 'camera' &&
                    <Resizable className={"wplus-call-small-video-2"} resizeDirection={"top-right"} aspectRatio={ peerScreenRatio }>
                        <span className="wplus-switch-videos" onClick={switchVideos}><Icon name="swapVideos" size={ 14 } /></span>
                        <video ref={ setScreenElement } className={ peerScreenClass( '' ).trim() || undefined } autoPlay playsInline muted={true} />
                    </Resizable>
                }
                </>
            }

            { ( myScreenVideoTrack )  &&
                <Resizable className="wplus-call-small-video-3" resizeDirection="bottom-left" aspectRatio={ myScreenRatio }>
                    <video ref={ setMyScreen } datatype={'screen'} autoPlay playsInline muted={true} />
                </Resizable>
            }

        </>
        }

        <div className={(( ( action === 'call_in_progress' || action === 'connecting' ) && !isMobile()) ? "wplus-show-on-hover " : '') +
            ( ( ( action === 'call_in_progress' || action === 'connecting' ) && isMobile()) ? "show-on-tap " : '') +
            "wplus-call-controls"} part="call-controls" ref={ controlsRef }
        >
            {configOpen === true &&
                <DevicePanel video={ cameraAllowed } group={ false } close={ () => setConfigOpen( false ) }>
                    <div className="wplus-call-traffic" aria-label={__('Statistics', 'bp-better-messages')}>
                        <span>{__('Downloaded', 'bp-better-messages')}: {formatSize(bytesReceived)}</span>
                        <span>{__('Uploaded', 'bp-better-messages')}: {formatSize(bytesSent)}</span>
                    </div>
                </DevicePanel>
            }

            { addOpen && <AddPersonPanel close={ () => setAddOpen( false ) } /> }

            {/* The camera's background slowing this device, once a call, with Turn Off (device-panel.tsx). */}
            <EffectsSlowNotice />

            {/* AI Noise Removal turned on by the app's default, once a call (device-panel.tsx). */}
            <NoiseAutoNotice />

            {/* The lean dock (asked on 2026-10-30: "i feel like there is alot of buttons now"): the chat beside the
                call and the devices at its start, where they were before it ("configure button should be on left
                side after chat, like it was before"), then the microphone, the camera, the screen and the size in
                the row, in that order, so the size folds first on a narrow stage; what is used now and then in More
                whatever the room (DockMore): picture in picture and Add Person, the one of them alone its own button. */}
            <CallDock className="wplus-call-buttons" pinned={ 1 } menu={ action === 'call_in_progress' && call.reactions ? <HideReactionsRow /> : undefined }>
                {action === 'incoming_call' &&
                    <Tooltip content={_x('Answer', 'Private Call Screen', 'bp-better-messages')}>
                        <span onTouchStart={answerCall} onClick={answerCall} className="wplus-answer">
                            <Icon name="phone" size={ 20 } />
                        </span>
                    </Tooltip>
                }

                {/* Show / hide the conversation beside the call: see the group video room. */}
                { ( chatToggle && ! chatAway ) &&
                    <Tooltip content={ chatShown ? _x('Hide Chat', 'Call Controls', 'bp-better-messages') : _x('Show Chat', 'Call Controls', 'bp-better-messages') }>
                        <span onClick={ () => chatToggle( ( shown: boolean ) => ! shown ) } className="wplus-toggle-chat" data-active={ chatShown ? 1 : undefined }>
                            <Icon name="thread" size={ 20 } />
                        </span>
                    </Tooltip>
                }

                { configAvailable &&
                    <Tooltip content={ configure.label }>
                        <span onClick={ () => { setConfigOpen(!configOpen) }} className="wplus-configure-call" aria-label={ configure.label } aria-expanded={ configOpen } data-warning={ devicesBlocked ? 1 : undefined } data-noise={ configure.noise ? 1 : undefined }>
                            <Icon name="settings" size={ 20 } />
                            <ConfigureBadge noise={ configure.noise } />
                        </span>
                    </Tooltip>
                }

                {myMicrophoneTrack &&
                    <Tooltip content={_x('Disable Microphone', 'Private Call Screen', 'bp-better-messages')}>
                                <span onClick={disableMic} className="wplus-disable-mic">
                                    { ! iconsReverted && <Icon name="micOff" size={ 20 } />}
                                    { iconsReverted && <Icon name="mic" size={ 20 } />}
                                </span>
                    </Tooltip>
                }

                { ! myMicrophoneTrack &&
                    <Tooltip content={_x('Enable Microphone', 'Private Call Screen', 'bp-better-messages')}>
                            <span onClick={enableMic} data-busy={ microphoneTurningOn ? 1 : undefined } className="wplus-enable-mic">
                                { micGlyph( iconsReverted ? 'micOff' : 'mic' ) }
                            </span>
                    </Tooltip>
                }

                { ( cameraAllowed && myCameraTrack ) &&
                    <Tooltip content={_x('Disable Camera', 'Private Call Screen', 'bp-better-messages')}>
                        <span onClick={ disableCamera } data-busy={ cameraBusy ? 1 : undefined } className="wplus-disable-video">
                            { cameraGlyph( iconsReverted ? 'video' : 'videoOff' ) }
                        </span>
                    </Tooltip>
                }

                { ( cameraAllowed && ! myCameraTrack ) &&
                    <Tooltip content={_x('Enable Camera', 'Private Call Screen', 'bp-better-messages')}>
                            <span onClick={ enableCamera } data-busy={ cameraBusy ? 1 : undefined } className="wplus-enable-video">
                                { cameraGlyph( iconsReverted ? 'videoOff' : 'video' ) }
                            </span>
                    </Tooltip>}

                {/* A phone's front and back cameras, beside the camera they turn. */}
                { ( cameraAllowed && ! selectedCameraDevice && ( myCameraTrack || switchingCamera ) && isMobile() ) &&
                <Tooltip content={_x('Switch Camera', 'Private Call Screen', 'bp-better-messages')}>
                        <span onClick={switchCamera} className="wplus-switch-camera-video">
                            <Icon name="switchCamera" size={ 20 } />
                        </span>
                </Tooltip> }

                { ( screenShareSupport && screenAllowed ) &&
                    <>
                        { ! myScreenVideoTrack &&
                            <Tooltip content={_x('Share Screen', 'Private Call Screen', 'bp-better-messages')}>
                                <span onClick={enableShareScreen} className="wplus-switch-share-screen">
                                    <Icon name="screenShare" size={ 20 } />
                                </span>
                            </Tooltip>
                        }

                        { myScreenVideoTrack &&
                            <Tooltip
                                content={_x('Stop Screen Sharing', 'Private Call Screen', 'bp-better-messages')}>
                                <span onClick={disableShareScreen} className="wplus-switch-share-screen" data-active="1">
                                    <Icon name="screenShareOff" size={ 20 } />
                                </span>
                            </Tooltip>
                        }
                    </>
                }

                {/* An emoji to the other side (reactions.tsx). */}
                { ( action === 'call_in_progress' && reactionsOffered( call ) ) && reactionsItem( reactionsOpen, () => setReactionsOpen( ! reactionsOpen ) ) }

                {/* Expand to the window, then the whole screen (call-view.tsx). */}
                { fullScreenItems( call, view ) }

                <DockMore>
                    { ( action === 'call_in_progress' && pictureInPicture && !! otherParticipant && ( otherParticipant.video || otherParticipant.screen ) ) &&
                        <Tooltip content={_x('Picture in Picture', 'Call Controls', 'bp-better-messages')}>
                            <span onClick={switchPicInPic} className="wplus-pic-in-pic" data-active={ picInPic ? 1 : undefined }>
                                <Icon name="pip" size={ 20 } />
                            </span>
                        </Tooltip>
                    }

                    { action === 'call_in_progress' && addPersonItem( call, addOpen, () => setAddOpen( ! addOpen ) ) }
                </DockMore>

                {/* Record on This Computer and Take Screenshot, in More too (capture.tsx). */}
                { action === 'call_in_progress' && captureItems( capture ) }

                {action === 'outgoing_call' &&
                    <Tooltip content={_x('Cancel', 'Private Call Screen', 'bp-better-messages')}>
                        <span onTouchStart={() => endCall('abort')} onClick={() => endCall('abort')}
                              className="wplus-cancel">
                            <Icon name="phone" size={ 20 } />
                        </span>
                    </Tooltip>
                }

                {action === 'incoming_call' &&
                    <Tooltip content={_x('Reject', 'Private Call Screen', 'bp-better-messages')}>
                        <span onTouchStart={() => endCall('reject')} onClick={() => endCall('reject')}
                              className="wplus-cancel">
                            <Icon name="phone" size={ 20 } />
                        </span>
                    </Tooltip>
                }

                { ( action === 'call_in_progress' || action === 'connecting' )  &&
                    <Tooltip content={_x('End Call', 'Private Call Screen', 'bp-better-messages')}>
                        <span
                            onTouchStart={() => endCall()}
                            onClick={() => endCall()}
                            className="wplus-cancel">
                            <Icon name="phone" size={ 20 } />
                        </span>
                    </Tooltip>
                }
            </CallDock>

        </div>

        {/* Reactions rising over the call, and the emoji of the dock's Reactions at its button (reactions.tsx). In the
            call itself, not in the dock, as on the group screens: the row places itself against the call (callRef),
            and inside the dock, which is placed on its own, it opened that far below its button, out of sight;
            the reactions rise within the
            box they are drawn in, which in the dock was the dock's height ("staying at bottom of screen instead of
            animating to top"). */}
        { action === 'call_in_progress' && <RisingReactions /> }
        { ( reactionsOpen && action === 'call_in_progress' && reactionsOffered( call ) ) && <ReactionsPanel stage={ callRef } close={ () => setReactionsOpen( false ) } /> }

    </div>
}
