import React, { useId, useRef, useState } from "react";
import Btn from "../../inc/helpers/btn.tsx";
import Icon from "../../primitives/icon.tsx";
import { host } from "../../host.ts";
import { checkDefinition, lengthOf, POLL_LIMITS, type PollDefinition, type PollError } from "./core.ts";
import { _n, _x, sprintf } from "./i18n.ts";

// PollForm: what a poll is made of, before it is sent. The host puts it where it asks things (Better Messages in its
// modal, an app in its own) and sends what onSubmit gives it: a definition already checked by core.ts, so a form that
// passes is one the server takes, and the server checks it again all the same.
//
// The options grow as they are filled: typing in the last one adds another, as many as a contest has entrants
// (POLL_LIMITS.maxOptions), and empty ones are left out when it is sent. A list pasted into an option, one per line,
// fills it and adds the rest after it. A filled option moves by its grip, dragged or with the arrow keys, or with Alt
// and the arrows from its field. A quiz marks its right option with the round mark in front of it. A multiple-answer
// poll may limit how many options one person chooses.
//
// It opens filled with a poll (value) to change one: all of it while nobody has voted, or, once people have, only its
// words (wordingOnly): the question, the options' texts in their places and a quiz's explanation.
//
// Styles: styles/polls/_polls.scss.

export interface PollFormFeatures {
    anonymous?   : boolean;
    multiple?    : boolean;
    /** How many options one person may choose, under Multiple answers. */
    maxPicks?    : boolean;
    quiz?        : boolean;
    deadline?    : boolean;
    addOptions?  : boolean;
    hideResults? : boolean;
}

export interface PollFormProps {
    /** Which switches the form shows: every one by default. One left out keeps its default. */
    features?: PollFormFeatures;
    /** How the switches start: anonymous by default, one answer. */
    defaults?: { anonymous?: boolean; multiple?: boolean };
    /** The server's clock in unix seconds, which a deadline is held to: the page's by default. */
    now?: () => number;
    /**
     * A poll to start from, as checkDefinition() gives one: the form opens filled, to change a poll. Its deadline comes
     * back as a time chosen. Read once, when the form is first drawn.
     */
    value?: PollDefinition | null;
    /**
     * Only the words of value change: its question, its options' texts and a quiz's explanation, for a poll people voted
     * in. Its options stay as many and in their places, its settings and deadline as value has them, and onSubmit gets
     * value with the new words.
     */
    wordingOnly?: boolean;
    /** The words on the button that sends it: "Create poll" by default. */
    submitLabel?: string;
    /** The spans the deadline offers, in the order shown: an hour, a day and a week by default. */
    spans?: PollSpan[];
    onSubmit: ( definition: PollDefinition ) => Promise<unknown> | void;
    onCancel?: () => void;
}

export type PollSpan = "hour" | "day" | "3days" | "week";

type Ends = "never" | PollSpan | "custom";

const SPANS: Record<PollSpan, number> = { hour: 3600, day: 86400, "3days": 3 * 86400, week: 7 * 86400 };

const spanText = ( span: PollSpan ): string => {
    switch ( span ) {
        case "hour":
            return _x( "In 1 hour", "Poll form, when voting stops", "wordplus-polls" );
        case "day":
            return _x( "In 1 day", "Poll form, when voting stops", "wordplus-polls" );
        case "3days":
            return _x( "In 3 days", "Poll form, when voting stops", "wordplus-polls" );
        default:
            return _x( "In 1 week", "Poll form, when voting stops", "wordplus-polls" );
    }
};

// A datetime-local field's value for a time: local, to the minute.
const localValue = ( seconds: number ): string => {
    const d = new Date( seconds * 1000 );
    const pad = ( n: number ) => String( n ).padStart( 2, "0" );
    return `${ d.getFullYear() }-${ pad( d.getMonth() + 1 ) }-${ pad( d.getDate() ) }T${ pad( d.getHours() ) }:${ pad( d.getMinutes() ) }`;
};

/** What a problem with a field says, in a line under it. */
export function pollErrorText( error: PollError ): string {
    switch ( error.code ) {
        case "empty":
            return error.field === "question" ? _x( "Write a question.", "Poll form error", "wordplus-polls" ) : _x( "Write the option, or remove it.", "Poll form error", "wordplus-polls" );
        case "too_long":
            return sprintf( _x( "Keep it under %d characters.", "Poll form error", "wordplus-polls" ), error.field === "question" ? POLL_LIMITS.question : error.field === "explanation" ? POLL_LIMITS.explanation : POLL_LIMITS.option );
        case "too_few":
            return sprintf( _x( "Add at least %d options.", "Poll form error", "wordplus-polls" ), POLL_LIMITS.minOptions );
        case "too_many":
            return sprintf( _x( "A poll takes up to %d options.", "Poll form error", "wordplus-polls" ), POLL_LIMITS.maxOptions );
        case "duplicate":
            return _x( "This option is there already.", "Poll form error", "wordplus-polls" );
        case "unknown_answer":
            return _x( "Mark the right answer.", "Poll form error", "wordplus-polls" );
        case "past":
            return _x( "Pick a time at least a minute from now.", "Poll form error", "wordplus-polls" );
        case "too_far":
            return _x( "Pick a time within a year.", "Poll form error", "wordplus-polls" );
        default:
            return _x( "Check this field.", "Poll form error", "wordplus-polls" );
    }
}

export function PollForm( props: PollFormProps ) {
    const features = { anonymous: true, multiple: true, maxPicks: true, quiz: true, deadline: true, addOptions: true, hideResults: true, ...props.features };
    const clock = props.now ?? ( () => Date.now() / 1000 );
    const id = useId();
    const spans = props.spans ?? [ "hour", "day", "week" ];
    const from = props.value ?? null;
    // Only the words, of a poll to start from: its options fixed, its settings shown as they are.
    const wording = !! ( props.wordingOnly && from );

    const [ question, setQuestion ] = useState( from?.question ?? "" );
    // A poll's options, with the empty field typing would have opened after the last (none when only words change).
    const [ options, setOptions ] = useState<string[]>( () => {
        if ( ! from ) return [ "", "" ];
        const texts = from.options.map( ( o ) => o.text );
        return texts.length < POLL_LIMITS.maxOptions && ! wording ? [ ...texts, "" ] : texts;
    } );
    const [ anonymous, setAnonymous ] = useState( from?.anonymous ?? props.defaults?.anonymous ?? true );
    const [ multiple, setMultiple ] = useState( from?.multiple ?? props.defaults?.multiple ?? false );
    // The most options one person chooses, 0 for any number.
    const [ maxPicks, setMaxPicks ] = useState( from?.maxPicks ?? 0 );
    const [ quiz, setQuiz ] = useState( !! from?.quiz );
    const [ addOptions, setAddOptions ] = useState( !! from?.addOptions );
    const [ hideResults, setHideResults ] = useState( !! from?.hideResults );
    // The right option, by its field's place in the list.
    const [ answer, setAnswer ] = useState<number | null>( from?.quiz ? from.quiz.answer - 1 : null );
    const [ explanation, setExplanation ] = useState( from?.quiz?.explanation ?? "" );
    const [ ends, setEnds ] = useState<Ends>( from?.closesAt ? "custom" : "never" );
    const [ custom, setCustom ] = useState( () => localValue( from?.closesAt ?? clock() + 86400 ) );
    const [ errors, setErrors ] = useState<PollError[]>( [] );
    const [ busy, setBusy ] = useState( false );
    const fields = useRef<Array<HTMLInputElement | null>>( [] );

    const filled = options.map( ( text, field ) => ( { text: text.trim(), field } ) ).filter( ( o ) => o.text !== "" );
    // The limits a person can choose: from 2 to one fewer than the options, as every option is no limit at all; to as
    // many as there are on a poll members add options to, which grows. A limit the options shrank under is none.
    const mostPicks = features.addOptions && addOptions && ! quiz ? filled.length : filled.length - 1;
    const picksLimit = maxPicks >= 2 && maxPicks <= mostPicks ? maxPicks : 0;
    // Only the words: every option keeps its place, so none may be left empty.
    const ready = question.trim() !== "" && filled.length >= POLL_LIMITS.minOptions && ( ! wording || filled.length === options.length )
        && ( ! quiz || ( answer !== null && options[ answer ]?.trim() !== "" ) ) && ! busy;

    const errorOf = ( field: PollError[ "field" ], index?: number ) => errors.find( ( e ) => e.field === field && ( index === undefined || e.index === index ) );

    const setOption = ( field: number, text: string ) => {
        setOptions( ( list ) => {
            const next = [ ...list ];
            next[ field ] = text;
            // The last field taking text opens the next one.
            if ( ! wording && field === next.length - 1 && text.trim() !== "" && next.length < POLL_LIMITS.maxOptions ) next.push( "" );
            return next;
        } );
        setErrors( ( list ) => list.filter( ( e ) => e.field !== "option" && e.field !== "options" ) );
    };

    // A list pasted into an option, one per line: its first line where the paste went, the others as options after it,
    // as many as there is room for. One line is pasted as the field pastes it.
    const pasteOptions = ( e: React.ClipboardEvent<HTMLInputElement>, field: number ) => {
        if ( wording ) return;
        const lines = e.clipboardData.getData( "text" ).split( /\r\n|\r|\n/ ).map( ( l ) => l.trim() ).filter( ( l ) => l !== "" );
        if ( lines.length < 2 ) return;

        e.preventDefault();

        const input = e.currentTarget;
        const list = live.current;
        const start = input.selectionStart ?? list[ field ].length;
        const end = input.selectionEnd ?? start;
        const next = [ ...list ];

        next[ field ] = list[ field ].slice( 0, start ) + lines[ 0 ] + list[ field ].slice( end );
        // The empty field typing opened stays last.
        if ( next.length - 1 > field && next[ next.length - 1 ].trim() === "" ) next.pop();
        const added = lines.slice( 1, 1 + Math.max( 0, POLL_LIMITS.maxOptions - next.length ) );
        next.splice( field + 1, 0, ...added );
        if ( next.length < POLL_LIMITS.maxOptions ) next.push( "" );

        live.current = next;
        setOptions( next );
        setAnswer( ( a ) => ( a !== null && a > field ? a + added.length : a ) );
        setErrors( ( l ) => l.filter( ( x ) => x.field !== "option" && x.field !== "options" ) );
        // The caret after the last option pasted, once its field is there.
        requestAnimationFrame( () => fields.current[ field + added.length ]?.focus() );
    };

    const removeOption = ( field: number ) => {
        setOptions( ( list ) => ( list.length > POLL_LIMITS.minOptions ? list.filter( ( _, i ) => i !== field ) : list.map( ( t, i ) => ( i === field ? "" : t ) ) ) );
        setAnswer( ( a ) => ( a === null || a === field ? null : a > field ? a - 1 : a ) );
    };

    // The fields that move: all but the empty one typing opens at the end.
    const live = useRef( options );
    live.current = options;
    const movable = ( list: string[] ) => wording ? 0 : list.length - ( list.length > 0 && list[ list.length - 1 ].trim() === "" ? 1 : 0 );

    // An option to another place; the right answer goes with it.
    const moveOption = ( start: number, to: number ): boolean => {
        const most = movable( live.current );

        if ( start === to || start < 0 || to < 0 || start >= most || to >= most ) return false;

        const next = [ ...live.current ];
        const [ text ] = next.splice( start, 1 );
        next.splice( to, 0, text );
        live.current = next;
        setOptions( next );
        setAnswer( ( a ) => ( a === null ? null : a === start ? to : start < a && a <= to ? a - 1 : to <= a && a < start ? a + 1 : a ) );

        return true;
    };

    const grips = useRef<Array<HTMLElement | null>>( [] );
    const rows = useRef<Array<HTMLElement | null>>( [] );
    const [ dragging, setDragging ] = useState<number | null>( null );

    // The arrows up and down, the focus following the option to its new place. Rows are kept by their place, so the
    // control there now is the one the option moves into: focused at once, a second key press moves it again.
    const moveByKey = ( e: React.KeyboardEvent<HTMLElement>, field: number, to: React.MutableRefObject<Array<HTMLElement | null>> ) => {
        const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;

        if ( ! step ) return;

        e.preventDefault();

        if ( moveOption( field, field + step ) ) to.current[ field + step ]?.focus();
    };

    // Dragged by its grip: it takes the place of the row the pointer is over.
    const dragOption = ( e: React.PointerEvent<HTMLElement>, field: number ) => {
        if ( e.button !== 0 ) return;

        e.preventDefault();

        const grip = e.currentTarget;
        let at = field;

        grip.setPointerCapture?.( e.pointerId );
        setDragging( at );

        const move = ( event: PointerEvent ) => {
            const over = rows.current.findIndex( ( row, i ) => {
                if ( ! row || i >= movable( live.current ) ) return false;
                const box = row.getBoundingClientRect();
                return event.clientY >= box.top && event.clientY < box.bottom;
            } );

            if ( over >= 0 && moveOption( at, over ) ) {
                at = over;
                setDragging( at );
            }
        };

        const end = () => {
            grip.removeEventListener( "pointermove", move );
            grip.removeEventListener( "pointerup", end );
            grip.removeEventListener( "pointercancel", end );
            setDragging( null );
            grips.current[ at ]?.focus();
        };

        grip.addEventListener( "pointermove", move );
        grip.addEventListener( "pointerup", end );
        grip.addEventListener( "pointercancel", end );
    };

    const closesAt = (): number | null => {
        if ( ends === "never" || ! features.deadline ) return null;
        if ( ends === "custom" ) {
            const at = new Date( custom ).getTime();
            return Number.isNaN( at ) ? -1 : Math.floor( at / 1000 );
        }
        return Math.floor( clock() ) + SPANS[ ends ];
    };

    const submit = async () => {
        if ( ! ready ) return;
        // The quiz's answer is a field's place; the definition counts the filled options only.
        const position = answer === null ? 0 : filled.findIndex( ( o ) => o.field === answer ) + 1;
        // Only the words: the poll's own settings, and no deadline to hold to (it may be past, or the poll ended).
        const checked = wording && from ? checkDefinition( {
            ...from,
            question,
            options  : filled.map( ( o ) => o.text ),
            quiz     : from.quiz ? { answer: from.quiz.answer, explanation } : null,
            closesAt : null,
        }, clock() ) : checkDefinition( {
            question,
            options   : filled.map( ( o ) => o.text ),
            anonymous : features.anonymous ? anonymous : undefined,
            multiple  : features.multiple ? multiple : undefined,
            maxPicks  : features.multiple && features.maxPicks && multiple && ! quiz && picksLimit ? picksLimit : undefined,
            quiz        : features.quiz && quiz ? { answer: position, explanation } : null,
            closesAt    : closesAt(),
            addOptions  : features.addOptions && addOptions && ! quiz,
            hideResults : features.hideResults && hideResults,
        }, clock() );

        if ( ! checked.ok ) {
            // An option's error names its place among the filled ones: point it back at its field.
            setErrors( checked.errors.map( ( e ) => ( e.field === "option" && e.index ? { ...e, index: filled[ e.index - 1 ]?.field } : e ) ) );
            return;
        }

        setBusy( true );
        try {
            await props.onSubmit( wording && from ? { ...checked.value, closesAt: from.closesAt } : checked.value );
        } catch ( error ) {
            host().showError( error );
        } finally {
            setBusy( false );
        }
    };

    const line = ( error: PollError | undefined ) => error ? <span className="wplus-poll-form__error" role="alert">{ pollErrorText( error ) }</span> : null;
    const counter = ( text: string, most: number ) => lengthOf( text ) > most * 0.8 ? <span className="wplus-poll-form__counter">{ most - lengthOf( text ) }</span> : null;

    const explanationField = (
        <>
            <div className="wplus-poll-form__field">
                <textarea className="wplus-poll-form__input" rows={ 2 } value={ explanation } aria-label={ _x( "Explanation", "Poll form, quiz", "wordplus-polls" ) }
                          placeholder={ _x( "Explain the answer (optional)", "Poll form, quiz", "wordplus-polls" ) }
                          aria-invalid={ errorOf( "explanation" ) ? true : undefined }
                          onChange={ ( e ) => { setExplanation( e.target.value ); setErrors( ( l ) => l.filter( ( x ) => x.field !== "explanation" ) ); } } />
                { counter( explanation, POLL_LIMITS.explanation ) }
            </div>
            { line( errorOf( "explanation" ) ) }
        </>
    );

    return (
        <div className="wplus-poll-form" data-wording={ wording ? 1 : undefined } onKeyDown={ ( e ) => { if ( e.key === "Enter" && ( e.metaKey || e.ctrlKey ) ) void submit(); } }>
            { wording && <p className="wplus-poll-form__note wplus-poll-form__wording">{ _x( "People have voted in this poll, so only its words can change.", "Poll form", "wordplus-polls" ) }</p> }
            <label className="wplus-poll-form__label" htmlFor={ id + "-q" }>{ _x( "Question", "Poll form", "wordplus-polls" ) }</label>
            <div className="wplus-poll-form__field">
                <textarea id={ id + "-q" } className="wplus-poll-form__input wplus-poll-form__question" rows={ 2 } value={ question } autoFocus
                          placeholder={ _x( "Ask a question", "Poll form", "wordplus-polls" ) } aria-invalid={ errorOf( "question" ) ? true : undefined }
                          onChange={ ( e ) => { setQuestion( e.target.value ); setErrors( ( l ) => l.filter( ( x ) => x.field !== "question" ) ); } } />
                { counter( question, POLL_LIMITS.question ) }
            </div>
            { line( errorOf( "question" ) ) }

            <div className="wplus-poll-form__label" id={ id + "-o" }>{ _x( "Options", "Poll form", "wordplus-polls" ) }</div>
            <div className="wplus-poll-form__options" role="group" aria-labelledby={ id + "-o" }>
                { options.map( ( text, field ) => (
                    <div key={ field } ref={ ( el ) => { rows.current[ field ] = el; } } className="wplus-poll-form__option"
                         data-answer={ quiz && answer === field ? 1 : undefined } data-dragging={ dragging === field ? 1 : undefined }>
                        { movable( options ) > 1 && ( field < movable( options ) ? (
                            <Btn ref={ ( el ) => { grips.current[ field ] = el; } } className="wplus-poll-form__grip"
                                 aria-label={ sprintf( _x( "Move option %d", "Poll form", "wordplus-polls" ), field + 1 ) } aria-keyshortcuts="ArrowUp ArrowDown"
                                 onKeyDown={ ( e ) => moveByKey( e, field, grips ) } onPointerDown={ ( e ) => dragOption( e, field ) }>
                                <Icon name="grip" size={ 16 } strokeWidth={ 2.6 } />
                            </Btn>
                        ) : <span className="wplus-poll-form__grip" aria-hidden="true" data-idle="1" /> ) }
                        { quiz && (
                            <Btn className="wplus-poll-form__answer" role="radio" aria-checked={ answer === field } disabled={ wording }
                                 aria-label={ _x( "The right answer", "Poll form, quiz", "wordplus-polls" ) } onClick={ () => setAnswer( field ) }>
                                { answer === field && <Icon name="check" size={ 12 } strokeWidth={ 3 } /> }
                            </Btn>
                        ) }
                        <div className="wplus-poll-form__field">
                            <input ref={ ( el ) => { fields.current[ field ] = el; } } type="text" className="wplus-poll-form__input" value={ text }
                                   placeholder={ sprintf( _x( "Option %d", "Poll form, an empty option", "wordplus-polls" ), field + 1 ) }
                                   aria-invalid={ errorOf( "option", field ) ? true : undefined }
                                   onChange={ ( e ) => setOption( field, e.target.value ) }
                                   onPaste={ ( e ) => pasteOptions( e, field ) }
                                   onKeyDown={ ( e ) => {
                                       if ( e.altKey ) {
                                           moveByKey( e, field, fields as React.MutableRefObject<Array<HTMLElement | null>> );
                                           return;
                                       }
                                       if ( e.key !== "Enter" || e.metaKey || e.ctrlKey ) return;
                                       e.preventDefault();
                                       fields.current[ field + 1 ]?.focus();
                                   } } />
                            { counter( text, POLL_LIMITS.option ) }
                        </div>
                        { ! wording && ( options.length > POLL_LIMITS.minOptions || text !== "" ) && (
                            <Btn className="wplus-poll-form__remove" aria-label={ _x( "Remove option", "Poll form", "wordplus-polls" ) } onClick={ () => removeOption( field ) }>
                                <Icon name="x" size={ 14 } />
                            </Btn>
                        ) }
                        { line( errorOf( "option", field ) ) }
                    </div>
                ) ) }
            </div>
            { line( errorOf( "options" ) ) }

            { wording && from?.quiz && (
                <>
                    { /* Without the Quiz mode switch above it, the field says what it is. */ }
                    <div className="wplus-poll-form__label" aria-hidden="true">{ _x( "Explanation", "Poll form, quiz", "wordplus-polls" ) }</div>
                    <div className="wplus-poll-form__settings">
                        <div className="wplus-poll-form__setting">{ explanationField }</div>
                    </div>
                </>
            ) }

            { ! wording && <div className="wplus-poll-form__settings">
                { features.anonymous && (
                    <div className="wplus-poll-form__setting">
                        <label className="wplus-poll-form__switch">
                            <input type="checkbox" role="switch" checked={ anonymous } onChange={ ( e ) => setAnonymous( e.target.checked ) } />
                            <span className="wplus-poll-form__track" aria-hidden="true" />
                            { _x( "Anonymous voting", "Poll form", "wordplus-polls" ) }
                        </label>
                        <p className="wplus-poll-form__note">{ anonymous
                            ? _x( "No one sees who voted for what. Each vote is still recorded, so each person votes once.", "Poll form", "wordplus-polls" )
                            : _x( "Everyone sees who voted for each option.", "Poll form", "wordplus-polls" ) }</p>
                    </div>
                ) }
                { features.multiple && (
                    <div className="wplus-poll-form__setting">
                        <label className="wplus-poll-form__switch" data-disabled={ quiz ? 1 : undefined }>
                            <input type="checkbox" role="switch" checked={ multiple && ! quiz } disabled={ quiz } onChange={ ( e ) => setMultiple( e.target.checked ) } />
                            <span className="wplus-poll-form__track" aria-hidden="true" />
                            { _x( "Multiple answers", "Poll form", "wordplus-polls" ) }
                        </label>
                        { features.maxPicks && multiple && ! quiz && mostPicks >= 2 && (
                            <div className="wplus-poll-form__picks">
                                <label className="wplus-poll-form__note" htmlFor={ id + "-m" }>{ _x( "Choices per person", "Poll form, how many options one person may choose", "wordplus-polls" ) }</label>
                                <select id={ id + "-m" } className="wplus-poll-form__input wplus-poll-form__select" value={ picksLimit }
                                        onChange={ ( e ) => setMaxPicks( Number( e.target.value ) ) }>
                                    <option value={ 0 }>{ _x( "Any number", "Poll form, how many options one person may choose", "wordplus-polls" ) }</option>
                                    { Array.from( { length: mostPicks - 1 }, ( _, i ) => i + 2 ).map( ( n ) => (
                                        <option key={ n } value={ n }>{ sprintf( _n( "Up to %d option", "Up to %d options", n, "wordplus-polls" ), n ) }</option>
                                    ) ) }
                                </select>
                            </div>
                        ) }
                    </div>
                ) }
                { features.addOptions && (
                    <div className="wplus-poll-form__setting">
                        <label className="wplus-poll-form__switch" data-disabled={ quiz ? 1 : undefined }>
                            <input type="checkbox" role="switch" checked={ addOptions && ! quiz } disabled={ quiz } onChange={ ( e ) => setAddOptions( e.target.checked ) } />
                            <span className="wplus-poll-form__track" aria-hidden="true" />
                            { _x( "Let members add options", "Poll form", "wordplus-polls" ) }
                        </label>
                        { addOptions && ! quiz && <p className="wplus-poll-form__note">{ sprintf( _x( "Anyone who can vote adds an option while the poll is open, up to %d in all.", "Poll form", "wordplus-polls" ), POLL_LIMITS.maxOptions ) }</p> }
                    </div>
                ) }
                { features.hideResults && (
                    <div className="wplus-poll-form__setting">
                        <label className="wplus-poll-form__switch">
                            <input type="checkbox" role="switch" checked={ hideResults } onChange={ ( e ) => setHideResults( e.target.checked ) } />
                            <span className="wplus-poll-form__track" aria-hidden="true" />
                            { _x( "Hide results until the poll ends", "Poll form", "wordplus-polls" ) }
                        </label>
                        { hideResults && <p className="wplus-poll-form__note">{ _x( "Everyone sees how many voted, and the results once the poll ends, so early votes do not sway later ones.", "Poll form", "wordplus-polls" ) }</p> }
                    </div>
                ) }
                { features.quiz && (
                    <div className="wplus-poll-form__setting">
                        <label className="wplus-poll-form__switch">
                            <input type="checkbox" role="switch" checked={ quiz } onChange={ ( e ) => { setQuiz( e.target.checked ); setErrors( ( l ) => l.filter( ( x ) => x.field !== "quiz" ) ); } } />
                            <span className="wplus-poll-form__track" aria-hidden="true" />
                            { _x( "Quiz mode", "Poll form", "wordplus-polls" ) }
                        </label>
                        { quiz && <p className="wplus-poll-form__note">{ _x( "Mark the right answer with the circle beside it. Each person answers once.", "Poll form, quiz", "wordplus-polls" ) }</p> }
                        { quiz && line( errorOf( "quiz" ) ) }
                        { quiz && explanationField }
                    </div>
                ) }
                { features.deadline && (
                    <div className="wplus-poll-form__setting">
                        <label className="wplus-poll-form__label" htmlFor={ id + "-e" }>{ _x( "Ends", "Poll form, when voting stops", "wordplus-polls" ) }</label>
                        <select id={ id + "-e" } className="wplus-poll-form__input wplus-poll-form__select" value={ ends }
                                onChange={ ( e ) => { setEnds( e.target.value as Ends ); setErrors( ( l ) => l.filter( ( x ) => x.field !== "closesAt" ) ); } }>
                            <option value="never">{ _x( "Never", "Poll form, when voting stops", "wordplus-polls" ) }</option>
                            { spans.map( ( span ) => <option key={ span } value={ span }>{ spanText( span ) }</option> ) }
                            <option value="custom">{ _x( "At a time I choose", "Poll form, when voting stops", "wordplus-polls" ) }</option>
                        </select>
                        { ends === "custom" && (
                            <input type="datetime-local" className="wplus-poll-form__input" value={ custom } min={ localValue( clock() + POLL_LIMITS.soonest ) }
                                   aria-label={ _x( "End time", "Poll form", "wordplus-polls" ) } aria-invalid={ errorOf( "closesAt" ) ? true : undefined }
                                   onChange={ ( e ) => { setCustom( e.target.value ); setErrors( ( l ) => l.filter( ( x ) => x.field !== "closesAt" ) ); } } />
                        ) }
                        { line( errorOf( "closesAt" ) ) }
                    </div>
                ) }
            </div> }

            <div className="wplus-poll-form__actions">
                { props.onCancel && <Btn className="wplus-poll__action" onClick={ props.onCancel }>{ _x( "Cancel", "Poll form", "wordplus-polls" ) }</Btn> }
                <Btn className="wplus-poll__action" data-primary={ 1 } disabled={ ! ready } onClick={ submit }>
                    { props.submitLabel ?? _x( "Create poll", "Poll form", "wordplus-polls" ) }
                </Btn>
            </div>
        </div>
    );
}
