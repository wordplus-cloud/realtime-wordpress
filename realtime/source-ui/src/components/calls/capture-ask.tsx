import React, { useContext, useEffect, useRef, useState } from "react";
import { _x, sprintf } from "../../inc/globals.ts";
import Icon from "../../primitives/icons.tsx";
import pressable from "./pressable.ts";
import { CallContext, type CallContextInterface, type CaptureQuestion } from "./context.ts";
import { LocalCaptureContext, type LocalCaptureLayer } from "./capture.tsx";
import { CallDialog } from "./recording.tsx";
import type { CallLayout } from "./call-screen.tsx";

// The others asked before a call is recorded on the user's computer (CallLocalCapture.tell, 'ask'): the card of whoever
// records, with each answer as it comes and Start Recording, and the question to everyone else.
//
// Start Recording is a press of its own after the answers. A browser opens the window that asks where to save the file,
// and starts sound, only right after a press, and the answers take longer than that.
//
// Only a yes puts someone in the recording (local-capture.ts, recordedIn): a no, and no answer, leave them out of it.

// How long the question waits before the card says why an answer may never come.
const LATE_MS = 20000;

/** Everyone else in the call, by their tile key. */
export function askedOf( call: CallContextInterface ): string[] {
    return Array.from( call.participants.keys() ).filter( ( key ) => key !== 'me' );
}

/** Whether the recording may start: between two once the other person agreed, in a group whenever its user likes. */
export function mayRecord( call: CallContextInterface, layout: CallLayout | null ): boolean {
    if ( layout !== 'private' ) return true;
    const others = askedOf( call );
    return others.length > 0 && others.every( ( key ) => call.localCapture?.consent?.[ key ] === 'yes' );
}

const nameOf = ( call: CallContextInterface, key: string ) => call.participants.get( key )?.name
    || _x( 'Someone', 'Call recording on a computer, a person whose name is not known', 'bp-better-messages' );

/** The names of the people in the call who are not in the user's recording. */
export function leftOut( call: CallContextInterface ): string[] {
    return askedOf( call ).filter( ( key ) => call.localCapture?.consent?.[ key ] !== 'yes' ).map( ( key ) => nameOf( call, key ) );
}

/** Whether the card shows: from the press on Record until the recording runs. The question itself stands on after it. */
export const cardShown = ( { asking, state }: LocalCaptureLayer ) => asking && ( state.state === 'off' || state.state === 'starting' );

/**
 * The card of whoever records, over the call at its top, until the recording starts: who agreed, who did not and who has
 * not answered, Start Recording and Cancel. It leaves the call as it is: they go on talking while the answers come.
 */
export function LocalCaptureAsk() {
    const call = useContext( CallContext );
    const layer = useContext( LocalCaptureContext );
    const { asking, between, ready, state } = layer;
    const shown = cardShown( layer );
    const [ late, setLate ] = useState( false );
    const card = useRef<HTMLDivElement>( null );

    useEffect( () => {
        if ( ! asking ) return undefined;
        const timer = setTimeout( () => setLate( true ), LATE_MS );
        return () => {
            clearTimeout( timer );
            setLate( false );
        };
    }, [ asking ] );

    // The keyboard's next stop is its buttons. The card itself is no control, so held Space still talks.
    useEffect( () => {
        if ( shown ) card.current?.focus( { preventScroll: true } );
    }, [ shown ] );

    if ( ! shown ) return null;

    const others = askedOf( call );
    const consent = call.localCapture?.consent ?? {};
    const agreed = others.filter( ( key ) => consent[ key ] === 'yes' ).length;
    const waiting = others.some( ( key ) => ! consent[ key ] );
    const busy = state.state === 'starting';
    const one = between && others.length === 1 ? others[0]! : null;

    const said = one
        ? ( consent[ one ] === 'yes'
            ? sprintf( /* translators: %s: the other person in the call */ _x( '%s allows the recording. You can start it now.', 'Call recording on a computer', 'bp-better-messages' ), nameOf( call, one ) )
            : consent[ one ] === 'no'
                ? sprintf( /* translators: %s: the other person in the call */ _x( '%s does not allow the recording.', 'Call recording on a computer', 'bp-better-messages' ), nameOf( call, one ) )
                : sprintf( /* translators: %s: the other person in the call */ _x( 'Waiting for %s to allow the recording.', 'Call recording on a computer', 'bp-better-messages' ), nameOf( call, one ) ) )
        : others.length
            ? sprintf( /* translators: 1: how many people agreed to be recorded, 2: how many people were asked */ _x( '%1$d of %2$d agreed. Only people who agree are in the recording.', 'Call recording on a computer', 'bp-better-messages' ), agreed, others.length )
            : _x( 'Nobody else is in the call. Anyone who joins is asked first.', 'Call recording on a computer', 'bp-better-messages' );

    return <div ref={ card } tabIndex={ -1 } className="wplus-call-capture-ask" role="group" aria-label={ _x( 'Asking before recording', 'Call recording on a computer', 'bp-better-messages' ) }>
        <span className="wplus-call-capture-ask-badge" aria-hidden="true"><Icon name="recordLocal" size={ 16 } /></span>
        <div className="wplus-call-capture-ask-text">
            <span className="wplus-call-capture-ask-title">{ _x( 'Asking before recording', 'Call recording on a computer', 'bp-better-messages' ) }</span>
            <span className="wplus-call-capture-ask-said" role="status">{ said }</span>
        </div>
        { ! one && others.length > 0 && <ul className="wplus-call-capture-ask-people">
            { others.map( ( key ) => <li key={ key } data-answer={ consent[ key ] ?? 'none' }>
                <span className="wplus-call-capture-ask-mark" aria-hidden="true">{ consent[ key ] && <Icon name={ consent[ key ] === 'yes' ? 'check' : 'x' } size={ 12 } /> }</span>
                <span className="wplus-call-capture-ask-name">{ nameOf( call, key ) }</span>
                <span className="wplus-call-capture-ask-answer">{ consent[ key ] === 'yes'
                    ? _x( 'Agreed', 'Call recording on a computer, an answer', 'bp-better-messages' )
                    : consent[ key ] === 'no'
                        ? _x( 'Left out', 'Call recording on a computer, an answer', 'bp-better-messages' )
                        : _x( 'No answer yet', 'Call recording on a computer, an answer', 'bp-better-messages' ) }</span>
            </li> ) }
        </ul> }
        { late && waiting && <p className="wplus-call-capture-ask-late">{ _x( 'People who use the mobile app do not see this question yet.', 'Call recording on a computer', 'bp-better-messages' ) }</p> }
        <div className="wplus-call-capture-ask-actions">
            <span { ...pressable( layer.cancel ) } className="wplus-call-dialog-button wplus-call-dialog-no wplus-call-capture-ask-cancel">{ _x( 'Cancel', 'Call recording', 'bp-better-messages' ) }</span>
            <span { ...pressable( () => { if ( ready && ! busy ) layer.begin(); } ) } className="wplus-call-dialog-button wplus-call-dialog-yes wplus-call-capture-ask-start" aria-disabled={ ready && ! busy ? undefined : true }>{ _x( 'Start Recording', 'Call recording', 'bp-better-messages' ) }</span>
        </div>
    </div>;
}

// The question to show: the first not answered, or one whose answer the user is changing (from the others' REC).
function questionOf( asked: readonly CaptureQuestion[], changing: readonly string[] ): CaptureQuestion | null {
    return asked.find( ( one ) => ! one.answer ) ?? asked.find( ( one ) => changing.includes( one.id ) ) ?? null;
}

/**
 * Someone's question whether they may record the user, over the call: one after another where several people ask. With
 * nothing focused that a key could press, as someone who holds Space to talk would agree without having read it.
 */
export function LocalCaptureQuestion( { layout }: { layout: CallLayout | null } ) {
    const call = useContext( CallContext );
    const layer = useContext( LocalCaptureContext );
    const own = call.localCapture;
    const question = layout ? questionOf( own?.asked ?? [], layer.changing ) : null;
    if ( ! question || ! own?.answer ) return null;

    const between = layout === 'private';
    const name = nameOf( call, question.key );
    const answer = ( yes: boolean ) => {
        layer.changed( question.id );
        own.answer!( question.id, yes );
    };

    const lead = question.answer === 'yes'
        ? sprintf( /* translators: %s: who records the call on their computer */ _x( 'You agreed to be in the recording that %s makes on their computer.', 'Call recording on a computer', 'bp-better-messages' ), name )
        : question.answer === 'no'
            ? sprintf( /* translators: %s: who records the call on their computer */ _x( 'You are not in the recording that %s makes on their computer.', 'Call recording on a computer', 'bp-better-messages' ), name )
            : sprintf( /* translators: %s: who wants to record the call on their computer */ _x( '%s wants to record this call and save it on their computer.', 'Call recording on a computer', 'bp-better-messages' ), name );
    const note = question.answer === 'yes'
        ? ( between
            ? _x( 'If you no longer allow it, the recording stops. What is recorded until then stays on their computer.', 'Call recording on a computer', 'bp-better-messages' )
            : _x( 'If you no longer agree, you are left out from now on. What is recorded until then stays on their computer.', 'Call recording on a computer', 'bp-better-messages' ) )
        : between
            ? _x( 'It is recorded only if you allow it. You can change your answer during the recording.', 'Call recording on a computer', 'bp-better-messages' )
            : _x( 'If you do not agree, you stay in the call, and your picture, sound and shared screen are left out of the recording. You can change your answer during the recording.', 'Call recording on a computer', 'bp-better-messages' );

    return <CallDialog
        key={ question.id }
        title={ question.answer
            ? _x( 'Change your answer?', 'Call recording on a computer', 'bp-better-messages' )
            : _x( 'May this call be recorded?', 'Call recording on a computer', 'bp-better-messages' ) }
        no={ between ? _x( 'Do Not Allow', 'Call recording on a computer', 'bp-better-messages' ) : _x( 'Leave Me Out', 'Call recording on a computer', 'bp-better-messages' ) }
        yes={ between ? _x( 'Allow', 'Call recording on a computer', 'bp-better-messages' ) : _x( 'I Agree', 'Call recording', 'bp-better-messages' ) }
        third={ question.answer
            ? { label: _x( 'Cancel', 'Call recording', 'bp-better-messages' ), press: () => layer.changed( question.id ) }
            : { label: _x( 'Leave Call', 'Call recording', 'bp-better-messages' ), press: () => void call.endCall() } }
        onNo={ () => answer( false ) }
        onYes={ () => answer( true ) }
        escape={ false }
        icon="recordLocal"
        quiet
    >
        <p className="wplus-call-dialog-lead">{ lead }</p>
        <p className="wplus-call-dialog-note">{ note }</p>
    </CallDialog>;
}
