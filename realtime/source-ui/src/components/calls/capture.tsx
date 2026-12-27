import React, { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { _n, _x, sprintf } from "../../inc/globals.ts";
import Icon from "../../primitives/icons.tsx";
import Tooltip from "../helpers/tooltip.tsx";
import pressable from "./pressable.ts";
import { DockMore } from "./call-dock.tsx";
import { CallContext, type CallContextInterface } from "./context.ts";
import { RECORDING_OFF, type LocalRecordingState } from "../capture/media-capture.ts";
import { callHasPicture, callLive, callScreenshot, canRecordCall, canScreenshot, CallRecorder } from "./local-capture.ts";
import { askedOf, cardShown, leftOut, LocalCaptureAsk, mayRecord } from "./capture-ask.tsx";
import type { CallLayout } from "./call-screen.tsx";

// The call recorded and its screenshots taken on the user's own computer (local-capture.ts), as whoever runs the call
// allows them (CallContextInterface.localCapture): Record on This Computer and Take Screenshot in the dock's More, the
// recording's REC beside the connection status with its time (which stops it), and the others' doing so, as they said.
// Neither takes a button of its own in the dock's row: both are used now and then, as picture in picture is.

// How long a note over the call stays: a screenshot saved, someone else's taken.
const NOTE_MS = 5000;
// How long the note that a recording was saved stays, unless closed first.
const SAVED_MS = 12000;

type Shot = 'idle' | 'taking' | 'saved' | 'failed';

export interface LocalCaptureLayer {
    /** The recording's state on this computer. */
    state: LocalRecordingState,
    /** Whether Record on This Computer is offered now, and Take Screenshot. */
    record: boolean,
    screenshot: boolean,
    start: () => void,
    stop: () => void,
    shoot: () => void,
    shot: Shot,
    /** The others are asked before the user records (capture-ask.tsx): the question stands and nothing records yet. */
    asking: boolean,
    /** A call between two, which records only once the other person agreed. */
    between: boolean,
    /** Whether the recording may start now, by the answers. */
    ready: boolean,
    /** Starts the recording asked for. */
    begin: () => void,
    /** Takes the question back. */
    cancel: () => void,
    /** Who took their agreement back and so stopped the recording of a call between two, for a note. */
    takenBack: string | null,
    /** The others' questions whose answer the user is changing, by id; opened from the others' REC, and closed one by one. */
    changing: readonly string[],
    change: ( ids: readonly string[] ) => void,
    changed: ( id: string ) => void,
}

const NONE: LocalCaptureLayer = {
    state: RECORDING_OFF,
    record: false,
    screenshot: false,
    start: () => undefined,
    stop: () => undefined,
    shoot: () => undefined,
    shot: 'idle',
    asking: false,
    between: false,
    ready: false,
    begin: () => undefined,
    cancel: () => undefined,
    takenBack: null,
    changing: [],
    change: () => undefined,
    changed: () => undefined,
};

export const LocalCaptureContext = createContext<LocalCaptureLayer>( NONE );

/**
 * The recording's side of a call screen, for its context (call-screen.tsx): one recorder for as long as the screen is
 * drawn, whichever layout it shows (full screen, the window, picture in picture), saved as the call ends or the
 * screen goes. It reads the call on every render, and tells the others in it, where the app asks for that.
 */
export function useLocalCapture( call: CallContextInterface, layout: CallLayout | null ): LocalCaptureLayer {
    const allowed = call.localCapture;
    const recorder = useRef<CallRecorder | null>( null );
    if ( ! recorder.current ) recorder.current = new CallRecorder( call, layout );
    const own = recorder.current;
    own.update( call, layout );
    const state = useSyncExternalStore( own.subscribe, own.getState, own.getState );
    const [ shot, setShot ] = useState<Shot>( 'idle' );
    const timer = useRef<ReturnType<typeof setTimeout> | null>( null );
    const live = callLive( call, layout );
    const tell = allowed?.tell ?? 'none';

    // Every change of the call: who comes and goes, its sounds, its end.
    useEffect( () => own.changed() );

    // Saved as the screen goes, and as the call ends or the user may no longer record it.
    useEffect( () => () => { void own.stop(); }, [ own ] );
    useEffect( () => {
        if ( ( state.state === 'starting' || state.state === 'on' ) && ( ! live || ! allowed?.record ) ) void own.stop();
    }, [ live, allowed?.record, state.state ] );

    // The others told that the user records, and that they stopped, where the app tells them.
    const said = useRef( false );
    useEffect( () => {
        const on = state.state === 'on';
        if ( on === said.current ) return;
        said.current = on;
        if ( tell !== 'none' ) allowed?.announce?.( on ? 'recording' : 'stopped' );
        // The question stood for this recording alone.
        if ( ! on ) withdraw();
    }, [ state.state ] );

    // The others asked first (capture-ask.tsx): the question stands from the press on Record until the recording stops
    // or its user cancels it, so whoever joins meanwhile is asked too. Closing the window that asks where to save the
    // file leaves it standing: its answers still count.
    const asks = tell === 'ask';
    const [ asked, setAsked ] = useState( false );
    const standing = useRef<{ on: boolean, end?: ( on: boolean ) => void }>( { on: false } );
    standing.current.end = allowed?.ask;
    const withdraw = () => {
        if ( ! standing.current.on ) return;
        standing.current.on = false;
        setAsked( false );
        standing.current.end?.( false );
    };
    const between = layout === 'private';
    const others = askedOf( call );
    const ready = asks && mayRecord( call, layout );
    const refuses = asks && between ? others.find( ( key ) => allowed?.consent?.[ key ] === 'no' ) : undefined;
    const [ takenBack, setTakenBack ] = useState<string | null>( null );
    const [ changing, setChanging ] = useState<readonly string[]>( [] );

    useEffect( () => {
        if ( ! live || ! allowed?.record || ! asks ) withdraw();
    }, [ live, allowed?.record, asks ] );
    useEffect( () => () => {
        if ( standing.current.on ) standing.current.end?.( false );
        standing.current.on = false;
    }, [] );

    // Between two, the other person taking their agreement back stops the recording. In a group they are left out of the
    // rest of it (recordedIn).
    useEffect( () => {
        if ( ! refuses || ( state.state !== 'starting' && state.state !== 'on' ) ) return;
        if ( state.state === 'on' ) setTakenBack( call.participants.get( refuses )?.name || '' );
        void own.stop();
    }, [ refuses, state.state ] );

    useEffect( () => () => {
        if ( timer.current ) clearTimeout( timer.current );
    }, [] );

    const video = call.callInfo?.type === 'video' || callHasPicture( call );
    const record = live && !! allowed?.record && canRecordCall( video );
    const screenshot = live && !! allowed?.screenshot && canScreenshot() && callHasPicture( call );

    return {
        state,
        record: record || state.state !== 'off',
        screenshot,
        start: () => {
            setTakenBack( null );
            if ( ! asks ) {
                void own.start();
                return;
            }
            if ( ! standing.current.on ) {
                standing.current.on = true;
                setAsked( true );
                allowed?.ask?.( true );
            }
            // Nobody to ask yet: it starts at once, and has whoever joins only once they agree.
            if ( ready && ! others.length ) void own.start();
        },
        stop: () => { void own.stop(); },
        shoot: () => {
            if ( shot === 'taking' ) return;
            setShot( 'taking' );
            callScreenshot( call ).then( () => {
                setShot( 'saved' );
                if ( tell === 'all' || asks ) allowed?.announce?.( 'screenshot' );
            }, () => setShot( 'failed' ) ).finally( () => {
                if ( timer.current ) clearTimeout( timer.current );
                timer.current = setTimeout( () => setShot( 'idle' ), NOTE_MS );
            } );
        },
        shot,
        asking: asked,
        between,
        ready,
        begin: () => {
            if ( asked && ready ) void own.start();
        },
        cancel: () => {
            void own.stop();
            withdraw();
        },
        takenBack,
        changing,
        change: setChanging,
        changed: ( id ) => setChanging( ( now ) => now.filter( ( one ) => one !== id ) ),
    };
}

/** m:ss, h:mm:ss past an hour. */
function clock( ms: number ): string {
    const s = Math.max( 0, Math.floor( ms / 1000 ) );
    const h = Math.floor( s / 3600 );
    const m = Math.floor( ( s % 3600 ) / 60 );
    const rest = String( s % 60 ).padStart( 2, "0" );
    return h > 0 ? h + ":" + String( m ).padStart( 2, "0" ) + ":" + rest : m + ":" + rest;
}

/**
 * Record on This Computer, or its Stop while it records, and Take Screenshot, in the dock's More whatever the room, for
 * a call screen's dock (as picture in picture is): nothing where neither is offered.
 */
export function captureItems( layer: LocalCaptureLayer ) {
    const { state } = layer;
    const busy = state.state === 'starting' || state.state === 'saving';
    const record = layer.record && ( state.state === 'on'
        ? <Tooltip content={ _x( 'Stop Recording on This Computer', 'Call Controls', 'bp-better-messages' ) }>
            <span onClick={ layer.stop } className="wplus-call-record-local" data-active={ 1 }>
                <Icon name="recordLocal" size={ 20 } />
            </span>
        </Tooltip>
        : <Tooltip content={ state.state === 'saving' ? _x( 'Saving Recording', 'Call Controls', 'bp-better-messages' ) : _x( 'Record on This Computer', 'Call Controls', 'bp-better-messages' ) }>
            <span onClick={ busy ? undefined : layer.start } className="wplus-call-record-local" data-busy={ busy ? 1 : undefined } aria-disabled={ busy || undefined }>
                { busy ? <Icon name="spinner" size={ 20 } className="wplus-svg-animate" /> : <Icon name="recordLocal" size={ 20 } /> }
            </span>
        </Tooltip> );
    const screenshot = layer.screenshot &&
        <Tooltip content={ _x( 'Take Screenshot', 'Call Controls', 'bp-better-messages' ) }>
            <span onClick={ layer.shoot } className="wplus-call-screenshot" data-busy={ layer.shot === 'taking' ? 1 : undefined }>
                <Icon name="screenshot" size={ 20 } />
            </span>
        </Tooltip>;

    if ( ! record && ! screenshot ) return null;
    return <DockMore>{ record }{ screenshot }</DockMore>;
}

// The names of the others in the call who record it on their computer, as they said.
function othersRecording( call: CallContextInterface ): string[] {
    return ( call.localCapture?.recording ?? [] )
        .filter( ( key ) => key !== 'me' )
        .map( ( key ) => call.participants.get( key )?.name || '' );
}

/**
 * The REC mark of a recording on a computer, beside the call's connection status (and the site's REC): the user's own,
 * with the computer, its time and Stop, which stops it at once, the file being theirs; and the others', each named, for
 * as long as they record, where the app tells of them.
 */
export function LocalCapturePill() {
    const call = useContext( CallContext );
    const layer = useContext( LocalCaptureContext );
    const { state } = layer;
    const [ now, setNow ] = useState( () => Date.now() );

    useEffect( () => {
        if ( state.state !== 'on' ) return undefined;
        const timer = setInterval( () => setNow( Date.now() ), 1000 );
        return () => clearInterval( timer );
    }, [ state.state ] );

    const others = othersRecording( call );
    const mine = state.state === 'on';
    if ( ! mine && ! others.length ) return null;

    // Whoever records asked the user first: their REC says whether the user is in it, and pressed, takes another answer.
    const recorders = call.localCapture?.recording ?? [];
    const answers = ( call.localCapture?.asked ?? [] ).filter( ( one ) => one.answer && recorders.includes( one.key ) );
    const inIt = answers.length && answers.every( ( one ) => one.answer === answers[0]!.answer ) ? answers[0]!.answer : null;
    const mySide = ! answers.length ? '' : ' ' + ( inIt === 'yes'
        ? _x( 'You are in the recording. Press to change your answer.', 'Call recording on a computer', 'bp-better-messages' )
        : inIt === 'no'
            ? _x( 'You are not in the recording. Press to change your answer.', 'Call recording on a computer', 'bp-better-messages' )
            : _x( 'Press to change your answers.', 'Call recording on a computer', 'bp-better-messages' ) );

    const time = clock( now - ( state.since ?? now ) );
    const othersSaid = others.length === 1 && others[0]
        ? sprintf( /* translators: %s: who records the call on their computer */ _x( '%s is recording this call on their computer', 'Call recording on a computer', 'bp-better-messages' ), others[0] )
        : sprintf( /* translators: %d: how many people record the call on their computer */ _n( '%d person is recording this call on their computer', '%d people are recording this call on their computer', others.length, 'bp-better-messages' ), others.length );

    return <span className="wplus-call-rec-region wplus-call-capture-region">
        { mine &&
            <Tooltip content={ _x( 'Stop Recording on This Computer', 'Call Controls', 'bp-better-messages' ) }>
                <span { ...pressable( layer.stop ) } className="wplus-call-rec-pill wplus-call-rec-pill--local" data-state="on"
                    aria-label={ sprintf( /* translators: %s: how long it has recorded, such as 12:04 */ _x( 'Recording on this computer, %s. Stop recording', 'Call recording on a computer', 'bp-better-messages' ), time ) }>
                    <span className="wplus-call-rec-dot" aria-hidden="true" />
                    <Icon name="recordLocal" size={ 14 } />
                    <span className="wplus-call-rec-time" aria-hidden="true">{ time }</span>
                    <span className="wplus-call-rec-stop" aria-hidden="true"><i /><span className="wplus-call-rec-stop-word">{ _x( 'Stop', 'Call recording', 'bp-better-messages' ) }</span></span>
                </span>
            </Tooltip> }
        { others.length > 0 &&
            <Tooltip content={ othersSaid + mySide }>
                <span { ...( answers.length ? pressable( () => layer.change( answers.map( ( one ) => one.id ) ) ) : { role: 'img' } ) } className="wplus-call-rec-pill wplus-call-rec-pill--others" data-state="on" data-mine={ inIt ?? undefined } aria-label={ othersSaid + mySide }>
                    <span className="wplus-call-rec-dot" aria-hidden="true" />
                    <span className="wplus-call-rec-label" aria-hidden="true">{ _x( 'REC', 'Call recording mark', 'bp-better-messages' ) }</span>
                    <span className="wplus-call-rec-name" aria-hidden="true">{ others.length === 1 ? others[0] : String( others.length ) }</span>
                </span>
            </Tooltip> }
        <span className="wplus-call-recording-announce" aria-live="polite">{ others.length > 0 ? othersSaid : '' }</span>
    </span>;
}

/**
 * Notes over the call, for a few seconds each: the user's screenshot saved or not, their recording being saved, saved
 * (its file, until closed) or what went wrong with it, who is not in it where the others are asked first, and a
 * screenshot someone else took, as they said. The card that asks the others is above them (capture-ask.tsx).
 */
export function LocalCaptureNotes() {
    const call = useContext( CallContext );
    const layer = useContext( LocalCaptureContext );
    const { state, shot } = layer;
    const [ closed, setClosed ] = useState<string | null>( null );
    // The last screenshot told of, by its id: the app may keep only the last few.
    const shots = call.localCapture?.screenshots ?? [];
    const lastShot = shots.length ? shots[ shots.length - 1 ]! : null;
    const [ seenShot, setSeenShot ] = useState<string | null>( () => lastShot?.id ?? null );
    const [ shotBy, setShotBy ] = useState<string | null>( null );

    // Someone else's screenshot, as they said, once each.
    useEffect( () => {
        if ( ! lastShot || lastShot.id === seenShot ) return undefined;
        const last = lastShot;
        setSeenShot( last.id );
        if ( last.key === 'me' ) return undefined;
        setShotBy( call.participants.get( last.key )?.name || '' );
        const timer = setTimeout( () => setShotBy( null ), NOTE_MS );
        return () => clearTimeout( timer );
    }, [ lastShot?.id ] );

    // The saved recording's note goes by itself after a while.
    useEffect( () => {
        if ( state.state !== 'off' || ! state.saved ) return undefined;
        const saved = state.saved;
        const timer = setTimeout( () => setClosed( saved ), SAVED_MS );
        return () => clearTimeout( timer );
    }, [ state.state, state.saved ] );

    // Who is not in the user's own recording, said again as it changes: someone joined, answered, or took a yes back.
    const out = state.state === 'on' && call.localCapture?.tell === 'ask' ? leftOut( call ) : [];
    const missing = out.length ? `out:${ state.since }:${ out.join( '\n' ) }` : null;
    const [ missingClosed, setMissingClosed ] = useState<string | null>( null );
    useEffect( () => {
        if ( ! missing ) return undefined;
        const timer = setTimeout( () => setMissingClosed( missing ), SAVED_MS );
        return () => clearTimeout( timer );
    }, [ missing ] );

    const notes: React.ReactNode[] = [];

    if ( layer.takenBack !== null && ( state.state === 'saving' || ( state.state === 'off' && state.saved && closed !== state.saved ) ) ) {
        notes.push( <p key="taken-back" className="wplus-call-capture-note" role="status">
            <Icon name="warning" size={ 14 } />
            <span>{ layer.takenBack
                ? sprintf( /* translators: %s: the other person in the call */ _x( '%s no longer allows the recording, so it stopped.', 'Call recording on a computer', 'bp-better-messages' ), layer.takenBack )
                : _x( 'The other person no longer allows the recording, so it stopped.', 'Call recording on a computer', 'bp-better-messages' ) }</span>
        </p> );
    }

    if ( missing && missingClosed !== missing ) {
        notes.push( <p key="missing" className="wplus-call-capture-note" role="status">
            <Icon name="warning" size={ 14 } />
            <span>{ sprintf( /* translators: %s: names of people, with commas between them */ _x( 'Not in your recording: %s', 'Call recording on a computer', 'bp-better-messages' ), out.join( ', ' ) ) }</span>
            <span { ...pressable( () => setMissingClosed( missing ) ) } className="wplus-call-capture-note-close" aria-label={ _x( 'Close', 'The note that a recording is saved', 'bp-better-messages' ) }>
                <Icon name="x" size={ 14 } />
            </span>
        </p> );
    }

    if ( state.error ) {
        notes.push( <p key="error" className="wplus-call-capture-note" data-tone="error" role="alert">{ state.error }</p> );
    } else if ( state.state === 'on' && state.notice && closed !== `on:${ state.since }` ) {
        const recording = `on:${ state.since }`;
        notes.push( <p key="notice" className="wplus-call-capture-note" role="status">
            <Icon name="warning" size={ 14 } />
            <span>{ state.notice }</span>
            <span { ...pressable( () => setClosed( recording ) ) } className="wplus-call-capture-note-close" aria-label={ _x( 'Close', 'The note that a recording is saved', 'bp-better-messages' ) }>
                <Icon name="x" size={ 14 } />
            </span>
        </p> );
    } else if ( state.state === 'saving' ) {
        notes.push( <p key="saving" className="wplus-call-capture-note" role="status">
            <Icon name="spinner" size={ 14 } className="wplus-svg-animate" />
            <span>{ _x( 'Saving your recording on this computer…', 'Call recording on a computer', 'bp-better-messages' ) }</span>
        </p> );
    } else if ( state.state === 'off' && state.saved && closed !== state.saved ) {
        const saved = state.saved;
        notes.push( <p key="saved" className="wplus-call-capture-note" role="status">
            <Icon name="check" size={ 14 } />
            <span>{ sprintf( /* translators: %s: the file name of a recording */ _x( 'Your recording is saved on this computer as %s.', 'Call recording on a computer', 'bp-better-messages' ), saved ) }</span>
            <span { ...pressable( () => setClosed( saved ) ) } className="wplus-call-capture-note-close" aria-label={ _x( 'Close', 'The note that a recording is saved', 'bp-better-messages' ) }>
                <Icon name="x" size={ 14 } />
            </span>
        </p> );
    }

    if ( shot === 'saved' || shot === 'failed' ) {
        notes.push( <p key="shot" className="wplus-call-capture-note" data-tone={ shot === 'failed' ? 'error' : undefined } role={ shot === 'failed' ? 'alert' : 'status' }>
            <Icon name={ shot === 'failed' ? 'warning' : 'check' } size={ 14 } />
            <span>{ shot === 'saved'
                ? _x( 'The screenshot is saved on this computer.', 'Call screenshot', 'bp-better-messages' )
                : _x( 'The screenshot could not be made. Try again.', 'Call screenshot', 'bp-better-messages' ) }</span>
        </p> );
    }

    if ( shotBy !== null ) {
        notes.push( <p key="shot-by" className="wplus-call-capture-note" role="status">
            <Icon name="screenshot" size={ 14 } />
            <span>{ shotBy
                ? sprintf( /* translators: %s: who took a screenshot of the call */ _x( '%s took a screenshot', 'Call screenshot', 'bp-better-messages' ), shotBy )
                : _x( 'Someone took a screenshot', 'Call screenshot', 'bp-better-messages' ) }</span>
        </p> );
    }

    if ( ! notes.length && ! cardShown( layer ) ) return null;
    return <div className="wplus-call-capture-notes"><LocalCaptureAsk />{ notes }</div>;
}

/** A call screen's own place for both, over its picture at the top, where it has no bar for the REC mark (a call between two). */
export function LocalCaptureOverlay() {
    return <div className="wplus-call-capture-top">
        <LocalCapturePill />
        <LocalCaptureNotes />
    </div>;
}
