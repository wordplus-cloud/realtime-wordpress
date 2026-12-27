import {useEffect, useRef, useState, useSyncExternalStore} from "react";
import {__, _x, sprintf} from "./i18n.ts";
import {useClient, useStream} from "./context.tsx";
import {clock} from "./format.ts";
import {Icon} from "./icons.tsx";
import {MenuButton, MenuItem} from "./menu.tsx";
import {usePlayer, useNow} from "./player.tsx";
import {RecordButton, useRecordingActions} from "./recording.tsx";
import {canRecord, canScreenshot, pictureOf, recorderOf, screenshot, type LocalRecorder} from "./local-capture.ts";

// The host's Screenshot and recording on their own computer (local-capture.ts): a picture of the stream, and a
// recording of it saved on the computer, both as viewers see it and neither through the cloud, so neither takes credits.
// Beside the cloud's recording (recording.tsx), which keeps it on the site for viewers to watch. Neither widens the
// studio's bar by a button of its own: Screenshot
// is an icon on the picture, beside its full screen, and where the site records too, Record opens the two.

// How long the Screenshot button says it was saved.
const SAVED_SHOWN_MS = 2000;
// How long a recording outlives the studio that drew it, for a studio drawn again (a narrower layout, a tab changed):
// past it, the studio is gone and the recording is saved.
const ORPHAN_MS = 1500;

// The studios drawing each recorder.
const mounted = new WeakMap<LocalRecorder, number>();

// The recorder of the studio's stream on this computer and its state, kept while a studio draws it, and given the
// stream's appearance (its names on the video, its logo) as it changes.
function useLocalRecorder(){
    const client = useClient();
    const { appearance } = usePlayer();
    const recorder = recorderOf( client );
    const state = useSyncExternalStore( recorder.subscribe, recorder.getState, recorder.getState );

    useEffect( () => recorder.setAppearance( appearance ), [ recorder, appearance ] );

    useEffect( () => {
        mounted.set( recorder, ( mounted.get( recorder ) ?? 0 ) + 1 );
        return () => {
            mounted.set( recorder, ( mounted.get( recorder ) ?? 1 ) - 1 );
            setTimeout( () => {
                if( ! mounted.get( recorder ) ) void recorder.stop();
            }, ORPHAN_MS );
        };
    }, [ recorder ] );

    return { recorder, state };
}

// Screenshot among the controls over the picture, for the hosts, whenever it shows one: the stage as viewers see it now,
// saved as a PNG. Its icon says it was saved, or that it could not be, and so does its line for a screen reader.
export function ScreenshotButton(){
    const client = useClient();
    const { tiles, you } = useStream();
    const player = usePlayer();
    const [ status, setStatus ] = useState<'idle' | 'taking' | 'saved' | 'failed'>( 'idle' );
    const timer = useRef<ReturnType<typeof setTimeout> | null>( null );

    useEffect( () => () => {
        if( timer.current ) clearTimeout( timer.current );
    }, [] );

    if( you?.role !== 'host' || player.preview || ! canScreenshot() || ! tiles.some( ( t ) => pictureOf( t.camera ) || pictureOf( t.screen ) ) ) return null;

    const take = async () => {
        if( status === 'taking' ) return;
        setStatus( 'taking' );
        try {
            await screenshot( client, player.appearance, player.title );
            setStatus( 'saved' );
            if( timer.current ) clearTimeout( timer.current );
            timer.current = setTimeout( () => setStatus( 'idle' ), SAVED_SHOWN_MS );
        } catch {
            setStatus( 'failed' );
        }
    };

    const said = status === 'saved' ? __( 'The screenshot is saved on this computer', 'wordplus-live-stream' )
        : status === 'failed' ? __( 'The screenshot could not be made. Try again.', 'wordplus-live-stream' ) : '';

    return (
        <>
            <button type="button" className="wplus-live-stream-icon-button wplus-live-stream-bar__screenshot" aria-label={ __( 'Screenshot', 'wordplus-live-stream' ) }
                disabled={ status === 'taking' } data-wplus-live-stream-tip={ said || __( 'Save a picture of the stream as viewers see it', 'wordplus-live-stream' ) }
                onClick={ () => void take() }>
                <Icon name={ status === 'saved' ? 'check' : status === 'failed' ? 'alert' : 'screenshot' } />
            </button>
            <span className="wplus-live-stream-studio__capture-said" role="status">{ said }</span>
        </>
    );
}

// Record in the studio's bar while live, from the window that sends the stream. Where the site records it too, one
// button with the two in its menu, each started or stopped there, their REC chips counting (RecordingChip,
// LocalRecordingChip). Where only one can, that one's own button: the site's Record (RecordButton), or this computer's.
export function RecordControl(){
    const { stream, you } = useStream();
    // Credits are said to those the site tells what streams cost, its administrators, and to no other host.
    const priced = you?.cost === true;
    const player = usePlayer();
    const { recording, start, stop, error } = useRecordingActions();
    const { recorder, state } = useLocalRecorder();
    const local = ! player.preview && canRecord();

    if( ! recording?.can || stream?.state !== 'live' ) return local ? <LocalRecordButton /> : null;
    if( ! local ) return <RecordButton />;

    const site = recording.state;
    const mine = state.state;
    const busy = ( s : string ) => s === 'starting' ? __( 'Starting recording…', 'wordplus-live-stream' ) : __( 'Saving recording…', 'wordplus-live-stream' );
    const label = __( 'Record', 'wordplus-live-stream' );

    return (
        <>
            <MenuButton icon="record" text={ label } label={ label } chevron placement="up" align="start"
                className={ 'wplus-live-stream-studio__record-menu' + ( site === 'on' || mine === 'on' ? ' wplus-live-stream-studio__record-menu--on' : '' ) }>
                { ( close ) => (
                    <>
                        { site === 'on' ? (
                            <MenuItem icon="stop" onSelect={ () => { close(); void stop(); } }>{ __( 'Stop recording on the site', 'wordplus-live-stream' ) }</MenuItem>
                        ) : (
                            <MenuItem icon="record" disabled={ site !== 'off' } note={ priced ? sprintf( _x( 'Kept on the site. It takes %d credits a minute.', 'credits, for a minute recorded', 'wordplus-live-stream' ), recording.transcript ? 20 : 10 ) : __( 'Kept on the site.', 'wordplus-live-stream' ) } onSelect={ () => { close(); void start(); } }>
                                { site === 'off' ? __( 'Record on the site', 'wordplus-live-stream' ) : busy( site ) }
                            </MenuItem>
                        ) }
                        { mine === 'on' ? (
                            <MenuItem icon="stop" onSelect={ () => { close(); void recorder.stop(); } }>{ __( 'Stop recording to this computer', 'wordplus-live-stream' ) }</MenuItem>
                        ) : (
                            <MenuItem icon="record-local" disabled={ mine !== 'off' } note={ priced ? __( 'Saved as a file on this computer. It takes no credits.', 'wordplus-live-stream' ) : __( 'Saved as a file on this computer.', 'wordplus-live-stream' ) } onSelect={ () => { close(); void recorder.start( player.title ); } }>
                                { mine === 'off' ? __( 'Record to computer', 'wordplus-live-stream' ) : busy( mine ) }
                            </MenuItem>
                        ) }
                    </>
                ) }
            </MenuButton>
            { error && <span className="wplus-live-stream-controls__error wplus-live-stream-studio__record-error" role="alert">{ error }</span> }
        </>
    );
}

// Where the site does not record, this computer's Record alone: how long it has recorded while it does, which stops it.
// Where the browser lets a page write a file, it asks first where to save it. No wider than the site's Record.
export function LocalRecordButton(){
    const { stream } = useStream();
    const player = usePlayer();
    const { recorder, state } = useLocalRecorder();
    const now = useNow( 1000, state.state === 'on' );

    if( player.preview || ! canRecord() ) return null;
    // While live, and while it saves after the stream ended.
    if( stream?.state !== 'live' && state.state === 'off' ) return null;

    if( state.state === 'on' ){
        const time = clock( now - ( state.since ?? now ) );
        return (
            <button type="button" className="wplus-live-stream-button wplus-live-stream-button--on wplus-live-stream-studio__record-local" aria-pressed="true"
                aria-label={ sprintf( _x( 'Recording to this computer, %s. Stop recording', 'how long the stream has been recorded on this computer, as 12:04', 'wordplus-live-stream' ), time ) }
                data-wplus-live-stream-tip={ __( 'Stop recording to this computer', 'wordplus-live-stream' ) }
                onClick={ () => void recorder.stop() }>
                <span className="wplus-live-stream-rec__dot" aria-hidden="true" />
                <span className="wplus-live-stream-chip__number">{ time }</span>
            </button>
        );
    }

    const busy = state.state === 'starting' || state.state === 'saving';
    return (
        <button type="button" className="wplus-live-stream-button wplus-live-stream-studio__record-local" disabled={ busy } aria-busy={ busy || undefined }
            aria-label={ __( 'Record to computer', 'wordplus-live-stream' ) }
            data-wplus-live-stream-tip={ __( 'Record the stream on this computer. It is free and nothing goes to the cloud.', 'wordplus-live-stream' ) }
            onClick={ () => void recorder.start( player.title ) }>
            { busy ? <span className="wplus-live-stream-spinner wplus-live-stream-spinner--small" aria-hidden="true" /> : <Icon name="record-local" /> }
            <span className="wplus-live-stream-label" aria-hidden="true">{ __( 'Record', 'wordplus-live-stream' ) }</span>
        </button>
    );
}

// Among the studio's figures while this computer records the stream, beside the site's REC: how long, with the
// computer's icon, which stops it. Where the site does not record, this computer's Record counts in the bar instead.
export function LocalRecordingChip(){
    const { recording } = usePlayer();
    const { recorder, state } = useLocalRecorder();
    const now = useNow( 1000, state.state === 'on' );

    if( state.state !== 'on' || ! recording?.can ) return null;

    const time = clock( now - ( state.since ?? now ) );
    return (
        <button type="button" className="wplus-live-stream-chip wplus-live-stream-chip--rec wplus-live-stream-chip--button wplus-live-stream-studio__record-chip" data-state="on"
            aria-label={ sprintf( _x( 'Recording to this computer, %s. Stop recording', 'how long the stream has been recorded on this computer, as 12:04', 'wordplus-live-stream' ), time ) }
            data-wplus-live-stream-tip={ __( 'Stop recording to this computer', 'wordplus-live-stream' ) }
            onClick={ () => void recorder.stop() }>
            <span className="wplus-live-stream-rec__dot" aria-hidden="true" />
            <Icon name="record-local" />
            <span className="wplus-live-stream-chip__number">{ time }</span>
        </button>
    );
}

// Over the studio's body: the recording on this computer being saved, saved (its file, until closed), or what went
// wrong with it.
export function LocalRecordingNote(){
    const { state } = useLocalRecorder();
    const [ closed, setClosed ] = useState<string | null>( null );

    if( state.error ){
        return <p className="wplus-live-stream-controls__error wplus-live-stream-studio__capture-note" role="alert">{ state.error }</p>;
    }
    if( state.state === 'on' && state.notice && closed !== `on:${ state.since }` ){
        const recording = `on:${ state.since }`;
        return (
            <p className="wplus-live-stream-studio__capture-note" role="status">
                <Icon name="alert" />
                <span>{ state.notice }</span>
                <button type="button" className="wplus-live-stream-icon-button" aria-label={ _x( 'Close', 'the note that a recording is saved', 'wordplus-live-stream' ) } onClick={ () => setClosed( recording ) }>
                    <Icon name="close" />
                </button>
            </p>
        );
    }
    if( state.state === 'saving' ){
        return (
            <p className="wplus-live-stream-studio__capture-note" role="status">
                <span className="wplus-live-stream-spinner wplus-live-stream-spinner--small" aria-hidden="true" />
                { __( 'Saving your recording on this computer…', 'wordplus-live-stream' ) }
            </p>
        );
    }
    if( state.state === 'off' && state.saved && closed !== state.saved ){
        return (
            <p className="wplus-live-stream-studio__capture-note" role="status">
                <Icon name="check" />
                <span>{ sprintf( _x( 'Your recording is saved on this computer as %s.', 'the file name of a recording', 'wordplus-live-stream' ), state.saved ) }</span>
                <button type="button" className="wplus-live-stream-icon-button" aria-label={ _x( 'Close', 'the note that a recording is saved', 'wordplus-live-stream' ) } onClick={ () => setClosed( state.saved ) }>
                    <Icon name="close" />
                </button>
            </p>
        );
    }
    return null;
}
