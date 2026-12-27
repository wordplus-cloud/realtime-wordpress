import React, { forwardRef, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ConsentField, FilesField, ParagraphField, TextField } from "../chat/form-fields.tsx";
import { useStagedFiles, type ChatUploader, type StagedFilesState } from "../../sdk/chat-files.tsx";
import { _nx, _x, sprintf } from "./i18n.ts";
import {
    AddressField, ChecksField, CountryField, DateField, Divider, EmailField, Heading, HiddenField, ManyOfField, NameField, NumberField, OneOfField,
    PhoneField, RatingField, ScaleField, TextBlock, TimeField, UrlField, type AddressValue, type NameValue,
} from "./fields.tsx";
import {
    LAYOUT_KINDS, checkAnswers, isEmpty, nextPage, pagesOf, sentAnswers, visible, type AnswerError, type FormAnswers, type FormDefinition,
    type FormField,
} from "./core.ts";

// A whole form of the builder, drawn from its definition: its pages one at a time with their steps, Next checking the
// page and Back going where the visitor came from, every condition live, the errors after a send or after leaving a
// field and gone once fixed, the answers kept in the browser for 7 days. The builder's canvas draws the same form
// (`builder`): every field shown, the one chosen marked, the builder's chips under each.
//
// Styles: styles/forms/_forms.scss. The form's own width lays it out (a container query): half and third widths become
// full under 600 pixels of the form, wherever it is placed.

// ─── WORDS OF THE ERRORS ───────────────────────────────────────────────

const PICKED = [ "one", "dropdown", "checkboxes", "many", "rating", "scale", "country" ];

/** What an error of an answer says, in the visitor's words: the field's own message where it has one. */
export function errorText( field: FormField, error: AnswerError | string ): string {
    const own = field.checks?.message?.trim();
    if ( own && error !== "required" ) return own;
    const min = field.checks?.min ?? 0, max = field.checks?.max ?? 0;
    switch ( error ) {
        case "required":
            if ( field.kind === "consent" ) return _x( "Agree to send", "Form error: a box to agree to, not ticked", "bp-better-messages" );
            if ( field.kind === "files" ) return _x( "Add a file", "Form error: a field of files, none added", "bp-better-messages" );
            if ( PICKED.includes( field.kind ) ) return _x( "Choose an answer", "Form error: a choice, none picked", "bp-better-messages" );
            return _x( "Fill this in", "Form error: a field left empty", "bp-better-messages" );
        case "too_short": return sprintf( _nx( "Write at least %d character", "Write at least %d characters", min, "Form error", "bp-better-messages" ), min );
        case "too_long": return sprintf( _nx( "Write at most %d character", "Write at most %d characters", max, "Form error", "bp-better-messages" ), max );
        case "too_low": return sprintf( _x( "The lowest is %s", "Form error: a number under the lowest", "bp-better-messages" ), String( min ) );
        case "too_high": return sprintf( _x( "The highest is %s", "Form error: a number over the highest", "bp-better-messages" ), String( max ) );
        case "too_few": return sprintf( _nx( "Choose at least %d answer", "Choose at least %d answers", min, "Form error", "bp-better-messages" ), min );
        case "too_many": return sprintf( _nx( "Choose at most %d answer", "Choose at most %d answers", max, "Form error", "bp-better-messages" ), max );
        case "letters": return _x( "Use letters only", "Form error", "bp-better-messages" );
        case "digits": return _x( "Use numbers only", "Form error", "bp-better-messages" );
        case "postcode": return _x( "Check the postcode", "Form error", "bp-better-messages" );
        case "pattern": return _x( "Check how this is written", "Form error: an answer not in the shape asked", "bp-better-messages" );
        case "email": return _x( "Check the address, it does not look like an email", "Form error", "bp-better-messages" );
        case "phone": return _x( "Check the number, with its country code if it is not local", "Form error", "bp-better-messages" );
        case "website": return _x( "Check the address of the website", "Form error", "bp-better-messages" );
        case "number": return _x( "Write a number", "Form error", "bp-better-messages" );
        case "date": return _x( "Choose a day", "Form error", "bp-better-messages" );
        case "time": return _x( "Choose a time", "Form error", "bp-better-messages" );
        case "option": return _x( "Choose one of the answers", "Form error", "bp-better-messages" );
        case "country": return _x( "Choose a country", "Form field of a country", "bp-better-messages" );
        case "rating": return _x( "Choose a rating", "Form error", "bp-better-messages" );
        case "scale": return _x( "Choose a number on the scale", "Form error", "bp-better-messages" );
        case "files": return _x( "A file did not go up, add it again", "Form error", "bp-better-messages" );
        case "files_most": {
            const most = field.checks?.most ?? 5;
            return sprintf( _nx( "Add at most %d file", "Add at most %d files", most, "Form error", "bp-better-messages" ), most );
        }
        default: return _x( "Check this answer", "Form error: any other", "bp-better-messages" );
    }
}

// ─── STEPS ─────────────────────────────────────────────────────────────

export interface StepsProps {
    /** The pages the visitor goes through, by their names. */
    names: string[];
    /** The page shown, from 0. */
    at: number;
    /** One bar filling as the visitor goes, in place of a bar each (the form's `steps.progress` bar). */
    bar?: boolean;
    /** The next page's name on the right: true by default (the form's `steps.names`). */
    next?: boolean;
}

/** Where the visitor is among the pages: a bar each, "Step 2 of 3, What happened", and the next page's name. */
export function Steps( { names, at, bar = false, next = true }: StepsProps ) {
    const of = names.length;
    const name = names[ at ] ?? "";
    const step = sprintf( _x( "Step %1$d of %2$d", "Form steps", "bp-better-messages" ), at + 1, of );
    return (
        <div className={ "wplus-form-steps" + ( bar ? " is-bar" : "" ) }>
            <div className="wplus-form-steps__bars" aria-hidden="true">
                { names.map( ( _, i ) => <i key={ i } className={ i < at ? "is-done" : i === at ? "is-on" : undefined } /> ) }
            </div>
            <div className="wplus-form-steps__words">
                <span className="wplus-form-steps__here" aria-live="polite">{ step }{ name ? <>{ ", " }<b>{ name }</b></> : null }</span>
                { next && (
                    <span className="wplus-form-steps__next">
                        { at + 1 < of
                            ? ( names[ at + 1 ] ? sprintf( _x( "Next: %s", "Form steps: the name of the next page", "bp-better-messages" ), names[ at + 1 ] ) : null )
                            : _x( "Last step", "Form steps", "bp-better-messages" ) }
                    </span>
                ) }
            </div>
        </div>
    );
}

// ─── THE SUMMARY OF ERRORS ─────────────────────────────────────────────

export interface FormErrorsProps {
    /** Each answer to look at: the control to go to, the field's label and what is wrong. */
    errors: Array<{ id: string; label: string; message: string }>;
}

/**
 * Over the form after a send that did not go: how many answers need a look, and a link to each, which takes the focus to
 * its control. An alert, so it is read out when it comes, and focusable, so the form gives it the focus.
 */
export const FormErrors = forwardRef<HTMLDivElement, FormErrorsProps>( function FormErrors( { errors }, ref ) {
    if ( errors.length === 0 ) return null;
    const go = ( event: React.MouseEvent, id: string ) => {
        const target = typeof document !== "undefined" ? document.getElementById( id ) : null;
        if ( ! target ) return;
        event.preventDefault();
        target.focus();
        target.scrollIntoView?.( { block: "center" } );
    };
    return (
        <div ref={ ref } className="wplus-form-errors" role="alert" tabIndex={ -1 }>
            <strong className="wplus-form-errors__title">
                { sprintf( _nx( "%d answer needs a look before sending", "%d answers need a look before sending", errors.length, "Form errors: their summary", "bp-better-messages" ), errors.length ) }
            </strong>
            <ul className="wplus-form-errors__list">
                { errors.map( ( one ) => (
                    <li key={ one.id }><a href={ "#" + one.id } onClick={ ( e ) => go( e, one.id ) }>{ one.label ? `${ one.label }: ${ one.message }` : one.message }</a></li>
                ) ) }
            </ul>
        </div>
    );
} );

// ─── THE FORM ──────────────────────────────────────────────────────────

/** What a field of an owner's kind is given to draw itself (Live Support's order and product). */
export interface FormFieldContext {
    id: string;
    name: string;
    value: unknown;
    onChange: ( value: unknown ) => void;
    error?: string;
    onLeave: () => void;
}

export interface FormViewProps {
    form: FormDefinition;
    /** The answers to start from: the defaults the server filled (a query parameter, the visitor, the page). */
    initial?: FormAnswers;
    /** Each answer as it changes. */
    onChange?: ( answers: FormAnswers ) => void;
    /**
     * The sending: the answers that show, none hidden. A promise that ends in `{ errors }` (an answer the server
     * refused, by field id, as checkAnswer() keys them) keeps the form open with them, else the thanks show.
     */
    onSubmit?: ( answers: FormAnswers ) => void | Promise<void | { errors?: Record<string, string> }>;
    /** The ids of the controls start with it: `wplus-form-{key}-` by default. */
    idPrefix?: string;
    /** The names the controls post under: `{prefix}[{id}]`, `wplus_form` by default. */
    namePrefix?: string;
    /** Where the answers are kept in the browser, 7 days: by the owner, key and version by default, null for nowhere. */
    storageKey?: string | null;
    /** The route or uploader the files go up through, as the chat's do. */
    uploader?: string | ChatUploader;
    /** A field of a kind the kit does not draw: the owner's own (Live Support's order and product). */
    renderField?: ( field: FormField, context: FormFieldContext ) => ReactNode;
    /** The words of the consent: its field's `text`, a link to the privacy policy among them where the owner adds one. */
    consentText?: ( field: FormField ) => ReactNode;
    /** The words of the send button: Send by default. */
    send?: string;
    /** Under the send button: where the answer goes. */
    note?: ReactNode;
    /** What shows once it is sent: the form's thanks by default. */
    thanks?: ReactNode;
    /** The language of the names of countries: the page's by default. */
    language?: string;
    /** The builder's canvas: every field shown, none checked, `selected` marked, `onSelect` on a press, `chips` under each. */
    builder?: { selected?: string | null; onSelect?: ( id: string ) => void; chips?: ( field: FormField ) => ReactNode };
    className?: string;
}

const KEPT_FOR = 7 * 24 * 3600 * 1000;

const storageOf = () => {
    try {
        return typeof window !== "undefined" ? window.localStorage : null;
    } catch {
        return null;
    }
};

function readKept( key: string | null ): { answers: FormAnswers; page: string | null; back: string[] } | null {
    if ( ! key ) return null;
    try {
        const raw = storageOf()?.getItem( key );
        if ( ! raw ) return null;
        const kept = JSON.parse( raw ) as { at?: number; answers?: FormAnswers; page?: string | null; back?: unknown };
        if ( typeof kept.at !== "number" || Date.now() - kept.at > KEPT_FOR || typeof kept.answers !== "object" || ! kept.answers ) {
            storageOf()?.removeItem( key );
            return null;
        }
        const back = Array.isArray( kept.back ) ? kept.back.filter( ( one ): one is string => typeof one === "string" ) : [];
        return { answers: kept.answers, page: typeof kept.page === "string" ? kept.page : null, back };
    } catch {
        return null;
    }
}

function keep( key: string | null, answers: FormAnswers, page: string | null, back: string[] ) {
    if ( ! key ) return;
    try {
        storageOf()?.setItem( key, JSON.stringify( { at: Date.now(), answers, page, back } ) );
    } catch {
        // A private window or a full store: the form goes on without it.
    }
}

function forget( key: string | null ) {
    if ( ! key ) return;
    try {
        storageOf()?.removeItem( key );
    } catch {
        // Nothing kept to forget.
    }
}

/** The id of the control an error of a field takes the focus to. */
function controlId( field: FormField, base: string ): string {
    switch ( field.kind ) {
        case "name": return field.parts === 2 ? base + "-first" : base;
        case "address": return base + "-line";
        case "one": return field.shown === "dropdown" ? base : base + "-0";
        case "checkboxes": return base + "-0";
        case "many": return ( field.options?.length ?? 0 ) >= 8 ? base + "-search" : base + "-0";
        case "rating": return base + "-1";
        case "scale": return `${ base }-${ Math.trunc( field.from ?? 0 ) }`;
        default: return base;
    }
}

/**
 * The files of a field, going up as they are picked, kept for the life of the form wherever the field is drawn: drawn
 * once, in one place, outside the pages, so going to another page and back, or a condition hiding the field a moment,
 * loses none of them. It hands its staging up to the cell that draws it, and the ids of those that went up are the
 * field's answer.
 */
function FilesKeeper( { field, uploader, onState, onFiles }: {
    field: FormField; uploader?: string | ChatUploader; onState: ( state: StagedFilesState ) => void; onFiles: ( ids: string[] ) => void;
} ) {
    const files = useStagedFiles( uploader, { maxFiles: field.checks?.most ?? 5, maxFileSize: ( field.checks?.size ?? 10 ) * 1024 * 1024 } );
    const ids = files.staged.filter( ( one ) => one.status === "done" && one.file ).map( ( one ) => one.file!.id ).join( "\n" );
    const told = useRef( { onState, onFiles, files } );
    told.current = { onState, onFiles, files };
    useEffect( () => { told.current.onState( told.current.files ); }, [ files.staged, files.uploading, files.can ] );
    const first = useRef( true );
    useEffect( () => {
        // Nothing went up yet: the answer the form started with stays.
        if ( first.current ) { first.current = false; if ( ! ids ) return; }
        told.current.onFiles( ids ? ids.split( "\n" ) : [] );
    }, [ ids ] );
    return null;
}

const acceptOf = ( field: FormField ) => ( field.checks?.types ?? [] ).map( ( type ) => ( type.startsWith( "." ) || type.includes( "/" ) ? type : "." + type ) ).join( "," ) || undefined;

/** Files that cannot be picked yet: the keeper has not handed its staging up. */
const NO_FILES: StagedFilesState = { can: false, uploader: undefined, staged: [], add: () => {}, remove: () => {}, ready: () => [], sent: () => {}, uploading: false };

/** A whole form of the builder, from its definition. */
export function FormView( props: FormViewProps ) {
    const { form, initial, onChange, onSubmit, uploader, renderField, consentText, builder, language, className } = props;
    const key = form.key ?? "form";
    const prefix = props.idPrefix ?? `wplus-form-${ key }-`;
    const namePrefix = props.namePrefix ?? "wplus_form";
    // Nothing kept on the builder's canvas, nor for a form whose pages say keep nothing (steps.keep off).
    const storageKey = builder || form.steps?.keep === false ? null : props.storageKey === undefined ? `wplus-form:${ form.owner ?? "" }:${ key }:${ form.version ?? 0 }` : props.storageKey;
    const inside = form.look?.labels === "inside";

    const kept = useMemo( () => readKept( storageKey ), [ storageKey ] );
    // What the browser kept goes over the defaults, but never over a hidden value: the server fills those on every visit.
    const [ answers, setAnswers ] = useState<FormAnswers>( () => {
        const start: FormAnswers = { ...initial, ...kept?.answers };
        for ( const field of form.fields ?? [] ) if ( field.kind === "hidden" ) { if ( initial && field.id in initial ) start[ field.id ] = initial[ field.id ]; else delete start[ field.id ]; }
        return start;
    } );
    const pages = pagesOf( form );
    const shown = useMemo( () => visible( form, answers ), [ form, answers ] );
    const [ page, setPage ] = useState<string | null>( () => ( kept?.page && shown.pages.includes( kept.page ) ? kept.page : shown.pages[ 0 ] ?? null ) );
    const [ back, setBack ] = useState<string[]>( () => ( kept?.page ? kept.back.filter( ( one ) => shown.pages.includes( one ) ) : [] ) );
    const [ staging, setStaging ] = useState<Record<string, StagedFilesState>>( {} );
    const [ left, setLeft ] = useState<Record<string, boolean>>( {} );
    const [ tried, setTried ] = useState<Record<string, boolean>>( {} );
    const [ refused, setRefused ] = useState<Record<string, string>>( {} );
    const [ sending, setSending ] = useState( false );
    const [ done, setDone ] = useState( false );
    const summary = useRef<HTMLDivElement>( null );
    const [ focusSummary, setFocusSummary ] = useState( 0 );

    // A page the answers no longer reach: the first that shows.
    const at = page !== null && shown.pages.includes( page ) ? page : shown.pages[ 0 ] ?? null;
    const errors = useMemo( () => ( builder ? {} : checkAnswers( form, answers ) ), [ builder, form, answers ] );

    useEffect( () => {
        if ( focusSummary ) summary.current?.focus();
    }, [ focusSummary ] );

    const change = ( id: string, value: unknown ) => {
        setAnswers( ( was ) => {
            const next = { ...was, [ id ]: value };
            onChange?.( next );
            return next;
        } );
        if ( refused[ id ] ) setRefused( ( was ) => { const next = { ...was }; delete next[ id ]; return next; } );
    };

    useEffect( () => {
        if ( done ) return;
        // Only what shows is kept, and no files: they went up to this visit alone.
        const keptAnswers = sentAnswers( form, answers );
        for ( const field of form.fields ?? [] ) if ( field.kind === "files" || field.kind === "hidden" ) delete keptAnswers[ field.id ];
        if ( Object.values( keptAnswers ).some( ( value ) => ! isEmpty( value ) ) ) keep( storageKey, keptAnswers, at, back );
    }, [ answers, at, back, done, form, storageKey ] );

    const fieldsOn = ( pageId: string | null ) => pages.find( ( one ) => one.id === pageId )?.fields ?? [];
    const errorOf = ( field: FormField ): string | undefined => {
        if ( refused[ field.id ] ) return errorText( field, refused[ field.id ] );
        const error = errors[ field.id ];
        if ( ! error ) return undefined;
        const pageOfIt = pages.find( ( one ) => one.fields.includes( field ) )?.id ?? "";
        // Said once the visitor tried to go on, or left the field (study 3.5), never while they are first typing.
        return tried[ pageOfIt ] || tried[ "*" ] || left[ field.id ] ? errorText( field, error ) : undefined;
    };

    const pageErrors = ( pageId: string | null ) => fieldsOn( pageId ).filter( ( field ) => shown.fields.includes( field.id ) && ( errors[ field.id ] || refused[ field.id ] ) );

    const listed = ( list: FormField[] ) => list.map( ( field ) => ( {
        id: controlId( field, prefix + field.id ),
        label: field.label || ( field.kind === "consent" ? _x( "Agreement", "Form errors: a box to agree to, in the summary", "bp-better-messages" ) : "" ),
        message: refused[ field.id ] ? errorText( field, refused[ field.id ] ) : errorText( field, errors[ field.id ] ),
    } ) );

    const stop = ( pageId: string | null ) => {
        setTried( ( was ) => ( { ...was, [ pageId ?? "" ]: true } ) );
        setFocusSummary( ( n ) => n + 1 );
    };

    const next = () => {
        if ( at === null ) return;
        if ( pageErrors( at ).length ) { stop( at ); return; }
        const to = nextPage( form, at, answers );
        if ( to === null ) return;
        setBack( ( was ) => [ ...was, at ] );
        setPage( to );
    };

    const previous = () => {
        const to = back[ back.length - 1 ];
        if ( to === undefined ) return;
        setBack( ( was ) => was.slice( 0, -1 ) );
        setPage( to );
    };

    const submit = async ( event?: React.FormEvent ) => {
        event?.preventDefault();
        if ( builder || sending ) return;
        if ( at !== null && nextPage( form, at, answers ) !== null ) { next(); return; }
        // Every page the visitor went through, checked again: the first with an error comes back.
        const wrong = shown.pages.find( ( one ) => pageErrors( one ).length );
        if ( wrong !== undefined ) {
            if ( wrong !== at ) setPage( wrong );
            stop( wrong );
            return;
        }
        setSending( true );
        try {
            const result = await onSubmit?.( sentAnswers( form, answers ) );
            if ( result && result.errors && Object.keys( result.errors ).length ) {
                setRefused( result.errors );
                const first = shown.pages.find( ( one ) => fieldsOn( one ).some( ( field ) => result.errors![ field.id ] ) );
                if ( first !== undefined && first !== at ) setPage( first );
                setTried( ( was ) => ( { ...was, "*": true } ) );
                setFocusSummary( ( n ) => n + 1 );
                return;
            }
            forget( storageKey );
            setDone( true );
        } finally {
            setSending( false );
        }
    };

    if ( done ) {
        return (
            <div className={ "wplus-form wplus-form--done" + ( className ? " " + className : "" ) } role="status">
                <div className="wplus-form__done">{ props.thanks ?? ( form.after?.thanks || _x( "Thank you, we have your answers", "Form: after sending", "bp-better-messages" ) ) }</div>
            </div>
        );
    }

    const draw = ( field: FormField ): ReactNode => {
        const id = prefix + field.id;
        const name = `${ namePrefix }[${ field.id }]`;
        const value = answers[ field.id ];
        const error = builder ? undefined : errorOf( field );
        const mark = field.required ? "required" as const : undefined;
        const base = {
            id, name, label: field.label ?? "", help: field.help || undefined, error, required: field.required, mark,
            className: field.css || undefined, data: { field: field.id },
        };
        const text = typeof value === "string" ? value : value === undefined || value === null ? "" : String( value );
        // A label inside the line moves up once it holds words: the stylesheet reads that from a placeholder shown.
        const line = { ...base, value: text, placeholder: field.placeholder || ( inside ? " " : undefined ), onChange: ( v: string ) => change( field.id, v ) };
        const otherName = `${ namePrefix }_other[${ field.id }]`;
        const checks = field.checks ?? {};
        switch ( field.kind ) {
            case "text": return <TextField { ...line } maxLength={ checks.max ?? undefined } />;
            case "paragraph": return <ParagraphField { ...line } maxLength={ checks.max ?? undefined } />;
            case "email": return <EmailField { ...line } />;
            case "phone": return <PhoneField { ...line } />;
            case "website": return <UrlField { ...line } />;
            case "number": return <NumberField { ...line } min={ checks.min } max={ checks.max } />;
            case "date": return <DateField { ...line } />;
            case "time": return <TimeField { ...line } />;
            case "dropdown":
            case "one":
                return <OneOfField { ...base } options={ field.options ?? [] } value={ text } placeholder={ field.placeholder || undefined }
                                   shown={ field.kind === "dropdown" ? "dropdown" : field.shown } kind={ field.kind } onChange={ ( v ) => change( field.id, v ) }
                                   other={ field.kind === "one" && field.other === true } otherName={ otherName } />;
            case "checkboxes":
                return <ChecksField { ...base } options={ field.options ?? [] } value={ Array.isArray( value ) ? value.map( String ) : [] } onChange={ ( v ) => change( field.id, v ) }
                                    other={ field.other === true } otherName={ otherName } />;
            case "many":
                return <ManyOfField { ...base } options={ field.options ?? [] } value={ Array.isArray( value ) ? value.map( String ) : [] } onChange={ ( v ) => change( field.id, v ) } />;
            case "name":
                return <NameField { ...base } parts={ field.parts === 2 ? 2 : 1 } value={ value as string | NameValue | undefined } placeholder={ line.placeholder }
                                  onChange={ ( v ) => change( field.id, v ) } />;
            case "address":
                return <AddressField { ...base } value={ ( value ?? {} ) as AddressValue } language={ language } onChange={ ( v ) => change( field.id, v ) } />;
            case "country":
                return <CountryField { ...base } value={ text } language={ language } onChange={ ( v ) => change( field.id, v ) } />;
            case "rating":
                return <RatingField { ...base } most={ field.most } value={ typeof value === "number" ? value : null } onChange={ ( v ) => change( field.id, v ) } />;
            case "scale":
                return <ScaleField { ...base } from={ field.from } to={ field.to } ends={ field.ends } value={ typeof value === "number" ? value : null } onChange={ ( v ) => change( field.id, v ) } />;
            case "files":
                return <FilesField { ...base } files={ staging[ field.id ] ?? NO_FILES } accept={ acceptOf( field ) } single={ ( checks.most ?? 5 ) === 1 } />;
            case "consent": {
                const agreed = value === true || ( typeof value === "object" && value !== null && ( value as { agreed?: boolean } ).agreed === true );
                return <ConsentField { ...base } checked={ agreed } value="1"
                                     onChange={ ( on ) => change( field.id, on ? { agreed: true, words: field.text ?? "", at: Math.floor( Date.now() / 1000 ) } : { agreed: false, words: field.text ?? "", at: 0 } ) }>
                    { consentText ? consentText( field ) : field.text || field.label }
                </ConsentField>;
            }
            case "heading": return <Heading id={ id } level={ field.level }>{ field.text || field.label }</Heading>;
            case "textblock": return <TextBlock id={ id } text={ field.text ?? "" } />;
            case "divider": return <Divider />;
            case "hidden":
                return builder ? <span className="wplus-form__hidden" data-field={ field.id }>{ field.label || field.id }</span> : <HiddenField id={ id } name={ name } value={ text } />;
            case "page":
                return <div className="wplus-form__page-name">{ field.name || field.label || field.id }</div>;
            default:
                return renderField?.( field, { id, name, value, error, onChange: ( v ) => change( field.id, v ), onLeave: () => setLeft( ( was ) => ( { ...was, [ field.id ]: true } ) ) } ) ?? null;
        }
    };

    const cell = ( field: FormField ): ReactNode => {
        const width = field.width === "half" || field.width === "third" ? field.width : "full";
        const full = LAYOUT_KINDS.includes( field.kind ) || field.kind === "hidden";
        const content = draw( field );
        if ( builder ) {
            const selected = builder.selected === field.id;
            return (
                <div key={ field.id } className={ `wplus-form__cell is-${ full ? "full" : width } is-built` + ( selected ? " is-selected" : "" ) } data-field={ field.id }>
                    <div className="wplus-form__pick" role="button" tabIndex={ 0 } aria-pressed={ selected }
                         aria-label={ field.label || field.text || field.name || field.id }
                         onClick={ () => builder.onSelect?.( field.id ) }
                         onKeyDown={ ( e ) => { if ( e.key === "Enter" || e.key === " " ) { e.preventDefault(); builder.onSelect?.( field.id ); } } }>
                        <Inert>{ content }</Inert>
                    </div>
                    { builder.chips && <div className="wplus-form__chips">{ builder.chips( field ) }</div> }
                </div>
            );
        }
        if ( field.kind === "hidden" ) return <React.Fragment key={ field.id }>{ content }</React.Fragment>;
        return (
            <Cell key={ field.id } className={ `wplus-form__cell is-${ full ? "full" : width }` }
                  onLeave={ () => setLeft( ( was ) => ( was[ field.id ] ? was : { ...was, [ field.id ]: true } ) ) }>
                { content }
            </Cell>
        );
    };

    const names = shown.pages.map( ( id ) => pages.find( ( one ) => one.id === id )?.name ?? "" );
    const index = at === null ? 0 : shown.pages.indexOf( at );
    const last = at === null || nextPage( form, at, answers ) === null;
    const summaryErrors = listed( tried[ at ?? "" ] || tried[ "*" ] ? pageErrors( at ) : [] );
    // What the form says of its pages and its look, as classes a page drawn on its server carries too.
    const steps = form.steps ?? {};
    const progress = steps.progress === "bar" || steps.progress === "none" ? steps.progress : "steps";
    const look = [
        progress === "bar" && "wplus-form--bar", progress === "none" && "wplus-form--no-steps", steps.names === false && "wplus-form--no-names",
        steps.back === false && "wplus-form--no-back", inside && "wplus-form--inside",
    ].filter( Boolean ).map( ( one ) => " " + one ).join( "" );
    const words = form.words ?? {};

    if ( builder ) {
        // Every page one under the other, each field shown, as the builder lays them.
        return (
            <div className={ "wplus-form wplus-form--builder" + look + ( className ? " " + className : "" ) }>
                { pages.map( ( one ) => (
                    <section key={ one.id || "start" } className="wplus-form__page" data-page={ one.id }>
                        { one.field && cell( one.field ) }
                        <div className="wplus-form__grid">{ one.fields.map( cell ) }</div>
                    </section>
                ) ) }
            </div>
        );
    }

    return (
        <form className={ "wplus-form" + look + ( className ? " " + className : "" ) } noValidate onSubmit={ submit } data-form={ key }>
            { shown.pages.length > 1 && progress !== "none" && <Steps names={ names } at={ index } bar={ progress === "bar" } next={ steps.names !== false } /> }
            <FormErrors ref={ summary } errors={ summaryErrors } />
            <div className="wplus-form__grid">
                { fieldsOn( at ).filter( ( field ) => shown.fields.includes( field.id ) ).map( cell ) }
            </div>
            <div className="wplus-form__send">
                { back.length > 0 && steps.back !== false && (
                    <button type="button" className="wplus-form__button is-second" onClick={ previous }>{ words.back || _x( "Back", "Form: the button to the page before", "bp-better-messages" ) }</button>
                ) }
                <button type="submit" className="wplus-form__button" disabled={ sending || undefined } aria-busy={ sending || undefined }>
                    { last
                        ? props.send || words.send || _x( "Send", "Form: the button that sends it", "bp-better-messages" )
                        : words.next || _x( "Next", "Form: the button to the next page", "bp-better-messages" ) }
                </button>
                { props.note && <span className="wplus-form__note">{ props.note }</span> }
            </div>
            { ( form.fields ?? [] ).filter( ( field ) => field.kind === "files" ).map( ( field ) => (
                <FilesKeeper key={ field.id } field={ field } uploader={ uploader }
                             onState={ ( state ) => setStaging( ( was ) => ( { ...was, [ field.id ]: state } ) ) }
                             onFiles={ ( ids ) => change( field.id, ids ) } />
            ) ) }
        </form>
    );
}

/**
 * A field's cell, which says when the focus leaves it for somewhere outside it: by the page's own focusout, which
 * bubbles on React and on Preact alike (Preact's onBlur is the blur of the element itself).
 */
function Cell( { className, onLeave, children }: { className: string; onLeave: () => void; children: ReactNode } ) {
    const box = useRef<HTMLDivElement>( null );
    const left = useRef( onLeave );
    left.current = onLeave;
    useEffect( () => {
        const el = box.current;
        if ( ! el ) return undefined;
        const out = ( event: FocusEvent ) => {
            if ( event.relatedTarget instanceof Node && el.contains( event.relatedTarget ) ) return;
            left.current();
        };
        el.addEventListener( "focusout", out );
        return () => el.removeEventListener( "focusout", out );
    }, [] );
    return <div ref={ box } className={ className }>{ children }</div>;
}

/** What a field draws on the builder's canvas, out of the keyboard's and the pointer's way: the field is the button. */
function Inert( { children }: { children: ReactNode } ) {
    const box = useRef<HTMLDivElement>( null );
    useEffect( () => { box.current?.setAttribute( "inert", "" ); }, [] );
    return <div ref={ box } className="wplus-form__inert">{ children }</div>;
}
