import React, { useState, type ReactNode } from "react";
import Icon from "../../primitives/icon.tsx";
import { _x } from "../../inc/globals.ts";
import { DropStrip, ImageViewer, StagedFiles, useFileDrop, type StagedFilesState, type ViewedImage } from "../../sdk/chat-files.tsx";

// The fields of a form an app asks a visitor to fill in: a line (text, email, a number, a date), a paragraph, a choice
// of one, checkboxes of several, a box to agree to, and files, those on the chat's own staging (StagedFiles, DropStrip,
// useStagedFiles and its routeUploader). Live Support's forms on a page and its pre-chat form draw with them.
//
// Each is the plain control of the browser inside its label, so a form of them posts with no script at all, a field an
// answer shows can follow a radio by CSS alone (`#id-0:checked`), and a page that draws the same markup on its server
// (`wplus-form-field…`, the names below) takes the same stylesheet. The control's `id` is the app's: its hint or error is
// `{id}-hint`, the control's aria-describedby, and a choice's answers are `{id}-0`, `{id}-1`… An error takes the hint's
// place (`error`), or the field is only marked (`invalid`) where the form says what is wrong elsewhere, over its button.
//
// Styles: styles/chat/_fields.scss. Its colours are custom properties a host sets on any element around the fields
// (--wplus-form-field-ink, -muted, -line, -fill, -soft, -accent, -on-accent, -bad), each falling back to the kit's
// tokens, so a form on a page can take the colour of the text around it.

/** What every field has: its control's id, its label, the words under it, and how it is marked. */
export interface FormFieldBase {
    /** The control's id, the app's own: `{id}-hint` names the words under it. */
    id: string;
    label: ReactNode;
    /** The words under the control, until an error takes their place. */
    help?: ReactNode;
    /** What is wrong, in the help's place, in the colour of an error. */
    error?: ReactNode;
    /** Marked as not taken, its words said elsewhere (a form's line over its button). */
    invalid?: boolean;
    /** The control is required to send. */
    required?: boolean;
    /** After the label: an asterisk for a required field, or "(optional)". None by default. */
    mark?: "required" | "optional";
    /** The control's name, for a form that posts. */
    name?: string;
    className?: string;
    /** On the field's box, for an app that finds its fields by them (data-field="email"). */
    data?: Record<string, string | undefined>;
}

const hintId = ( id: string ) => id + "-hint";

function Mark( { mark }: { mark?: FormFieldBase[ "mark" ] } ) {
    if ( mark === "required" ) return <span className="wplus-form-field__mark" aria-hidden="true"> *</span>;
    if ( mark === "optional" ) return <span className="wplus-form-field__optional"> { _x( "(optional)", "Form field", "bp-better-messages" ) }</span>;
    return null;
}

/** The words under a field: its error in place of its help, or nothing. */
function Hint( { id, help, error }: { id: string; help?: ReactNode; error?: ReactNode } ) {
    const shown = error || help;
    if ( ! shown ) return null;
    return <span id={ hintId( id ) } className={ "wplus-form-field__hint" + ( error ? " is-error" : "" ) }>{ shown }</span>;
}

/** The box of a field: its kind, whether it is marked, and the app's own class and data. */
function boxProps( kind: string, base: FormFieldBase ) {
    const data: Record<string, string> = {};
    for ( const [ key, value ] of Object.entries( base.data ?? {} ) ) if ( value !== undefined ) data[ "data-" + key ] = value;
    return {
        className: "wplus-form-field" + ( base.invalid || base.error ? " is-invalid" : "" ) + ( base.className ? " " + base.className : "" ),
        "data-kind": kind,
        ...data,
    };
}

/** What a control is described by, and whether it reads as not taken. */
function aria( base: FormFieldBase ) {
    return {
        "aria-describedby": base.help || base.error ? hintId( base.id ) : undefined,
        "aria-invalid": base.invalid || base.error ? true : undefined,
    };
}

// ─── A LINE AND A PARAGRAPH ────────────────────────────────────────────

export interface TextFieldProps extends FormFieldBase {
    /** The browser's own kind of line: text by default. */
    type?: "text" | "email" | "number" | "date" | "time" | "tel" | "url";
    /** The field's `data-kind`, its type by default: a form of the builder names its own kinds (phone for tel). */
    kind?: string;
    value?: string;
    defaultValue?: string;
    onChange?: ( value: string ) => void;
    autoComplete?: string;
    inputMode?: React.HTMLAttributes<HTMLInputElement>[ "inputMode" ];
    maxLength?: number;
    placeholder?: string;
    /** The id of a datalist of answers to offer as the visitor types, which the app draws beside the field. */
    list?: string;
    /** More of the input's own attributes (step, min, autoFocus). */
    inputProps?: React.InputHTMLAttributes<HTMLInputElement>;
    /** After the control, inside the field: a datalist, a button of the app's. */
    children?: ReactNode;
}

/** One line: text, an email, a number, a date. */
export function TextField( props: TextFieldProps ) {
    const { id, label, help, error, required, mark, name, type = "text", kind, value, defaultValue, onChange, autoComplete, inputMode, maxLength, placeholder, list, inputProps, children } = props;
    return (
        <div { ...boxProps( kind ?? type, props ) }>
            <label className="wplus-form-field__label" htmlFor={ id }>{ label }<Mark mark={ mark } /></label>
            <input { ...inputProps } id={ id } className="wplus-form-field__control" type={ type } name={ name } value={ value } defaultValue={ defaultValue }
                   onChange={ onChange ? ( e ) => onChange( e.currentTarget.value ) : undefined } autoComplete={ autoComplete } inputMode={ inputMode }
                   maxLength={ maxLength } placeholder={ placeholder } list={ list } required={ required || undefined } { ...aria( props ) } />
            { children }
            <Hint id={ id } help={ help } error={ error } />
        </div>
    );
}

export interface ParagraphFieldProps extends FormFieldBase {
    value?: string;
    defaultValue?: string;
    onChange?: ( value: string ) => void;
    rows?: number;
    maxLength?: number;
    placeholder?: string;
}

/** Several lines: a message. */
export function ParagraphField( props: ParagraphFieldProps ) {
    const { id, label, help, error, required, mark, name, value, defaultValue, onChange, rows = 5, maxLength, placeholder } = props;
    return (
        <div { ...boxProps( "paragraph", props ) }>
            <label className="wplus-form-field__label" htmlFor={ id }>{ label }<Mark mark={ mark } /></label>
            <textarea id={ id } className="wplus-form-field__control wplus-form-field__area" name={ name } rows={ rows } value={ value } defaultValue={ defaultValue }
                      onChange={ onChange ? ( e ) => onChange( e.currentTarget.value ) : undefined } maxLength={ maxLength } placeholder={ placeholder }
                      required={ required || undefined } { ...aria( props ) } />
            <Hint id={ id } help={ help } error={ error } />
        </div>
    );
}

// ─── A CHOICE AND CHECKBOXES ───────────────────────────────────────────

/** An answer to pick: its words alone, or its value, its words and a line under them. */
export type FormOption = string | { value: string; label: ReactNode; hint?: ReactNode };

const optionOf = ( option: FormOption ) => ( typeof option === "string" ? { value: option, label: option as ReactNode, hint: undefined as ReactNode } : option );

export interface ChoiceFieldProps extends FormFieldBase {
    options: FormOption[];
    value?: string;
    defaultValue?: string;
    onChange?: ( value: string ) => void;
    /** Pills side by side (a short answer each), or rows under each other with a ring and a line under each answer. */
    look?: "pills" | "rows";
    /** The field's `data-kind`, choice by default: a form of the builder names its own (one). */
    kind?: string;
    /** After the answers, inside the field: the line of an answer Other (forms/fields.tsx). */
    children?: ReactNode;
}

/** One answer of several: radios in the field's set, drawn as pills or as rows. */
export function ChoiceField( props: ChoiceFieldProps ) {
    const { id, label, help, error, required, mark, name, options, value, defaultValue, onChange, look = "pills", kind = "choice", children } = props;
    const shown = aria( props );
    return (
        <fieldset { ...boxProps( kind, props ) } aria-describedby={ shown[ "aria-describedby" ] }>
            <legend className="wplus-form-field__label" id={ id + "-label" }>{ label }<Mark mark={ mark } /></legend>
            <div className="wplus-form-field__options" data-look={ look }>
                { options.map( optionOf ).map( ( option, i ) => (
                    <label key={ option.value } className="wplus-form-field__option">
                        <input type="radio" className="wplus-form-field__input" id={ id + "-" + i } name={ name ?? id } value={ option.value }
                               checked={ value === undefined ? undefined : value === option.value }
                               defaultChecked={ defaultValue === undefined ? undefined : defaultValue === option.value }
                               onChange={ onChange ? () => onChange( option.value ) : undefined }
                               required={ required || undefined } aria-invalid={ shown[ "aria-invalid" ] } />
                        { look === "rows" && <span className="wplus-form-field__ring" aria-hidden="true" /> }
                        <span className="wplus-form-field__option-text">
                            { look === "rows" ? <strong>{ option.label }</strong> : option.label }
                            { look === "rows" && option.hint ? <span className="wplus-form-field__option-hint">{ option.hint }</span> : null }
                        </span>
                    </label>
                ) ) }
            </div>
            { children }
            <Hint id={ id } help={ help } error={ error } />
        </fieldset>
    );
}

export interface CheckboxesFieldProps extends FormFieldBase {
    options: FormOption[];
    value?: string[];
    defaultValue?: string[];
    onChange?: ( value: string[] ) => void;
    /** After the answers, inside the field: the line of an answer Other (forms/fields.tsx). */
    children?: ReactNode;
}

/** Any of several answers: checkboxes in the field's set, each `{name}[]` for a form that posts. */
export function CheckboxesField( props: CheckboxesFieldProps ) {
    const { id, label, help, error, mark, name, options, value, defaultValue, onChange, children } = props;
    const shown = aria( props );
    const flip = ( option: string, on: boolean ) => onChange?.( on ? [ ...( value ?? [] ).filter( ( one ) => one !== option ), option ] : ( value ?? [] ).filter( ( one ) => one !== option ) );
    return (
        <fieldset { ...boxProps( "checkboxes", props ) } aria-describedby={ shown[ "aria-describedby" ] }>
            <legend className="wplus-form-field__label" id={ id + "-label" }>{ label }<Mark mark={ mark } /></legend>
            <div className="wplus-form-field__checks">
                { options.map( optionOf ).map( ( option, i ) => (
                    <label key={ option.value } className="wplus-form-field__check">
                        <input type="checkbox" className="wplus-form-field__input" id={ id + "-" + i } name={ ( name ?? id ) + "[]" } value={ option.value }
                               checked={ value === undefined ? undefined : value.includes( option.value ) }
                               defaultChecked={ defaultValue === undefined ? undefined : defaultValue.includes( option.value ) }
                               onChange={ onChange ? ( e ) => flip( option.value, e.currentTarget.checked ) : undefined } aria-invalid={ shown[ "aria-invalid" ] } />
                        <span className="wplus-form-field__box" aria-hidden="true"><Icon name="check" size={ 12 } strokeWidth={ 3.5 } /></span>
                        <span className="wplus-form-field__check-text">{ option.label }</span>
                    </label>
                ) ) }
            </div>
            { children }
            <Hint id={ id } help={ help } error={ error } />
        </fieldset>
    );
}

export interface ConsentFieldProps extends Omit<FormFieldBase, "label" | "mark"> {
    /** Its words: what the visitor agrees to, a link to the privacy policy among them. */
    children: ReactNode;
    checked?: boolean;
    defaultChecked?: boolean;
    onChange?: ( checked: boolean ) => void;
    /** What it posts when ticked: 1 by default. */
    value?: string;
}

/** One box to tick, with its words beside it: consent to keep what is sent, terms to agree to. */
export function ConsentField( props: ConsentFieldProps ) {
    const { id, help, error, required, name, children, checked, defaultChecked, onChange, value = "1" } = props;
    return (
        <div { ...boxProps( "consent", { ...props, label: null } ) }>
            <label className="wplus-form-field__check wplus-form-field__consent">
                <input type="checkbox" className="wplus-form-field__input" id={ id } name={ name } value={ value } checked={ checked } defaultChecked={ defaultChecked }
                       onChange={ onChange ? ( e ) => onChange( e.currentTarget.checked ) : undefined } required={ required || undefined } { ...aria( { ...props, label: null } ) } />
                <span className="wplus-form-field__box" aria-hidden="true"><Icon name="check" size={ 12 } strokeWidth={ 3.5 } /></span>
                <span className="wplus-form-field__check-text">{ children }</span>
            </label>
            <Hint id={ id } help={ help } error={ error } />
        </div>
    );
}

// ─── FILES ─────────────────────────────────────────────────────────────

export interface FilesFieldProps extends FormFieldBase {
    /** The files picked, as useStagedFiles() keeps them: each goes up as it is picked, through the app's uploader. */
    files: StagedFilesState;
    /** The file input's accept: extensions or types. */
    accept?: string;
    /** One file at a time, where the field takes one. */
    single?: boolean;
}

/**
 * Files to send with the form: a box to choose them from or drop them on, the strip a drag shows over it, and the files
 * picked under it, each going up at once as the chat's do, a picture opening large.
 */
export function FilesField( props: FilesFieldProps ) {
    const { id, label, help, error, required, mark, name, files, accept, single } = props;
    const { dragging, dropping } = useFileDrop( files.add, files.can );
    const [ viewing, setViewing ] = useState<{ images: ViewedImage[]; index: number } | null>( null );
    return (
        <div { ...boxProps( "files", props ) }>
            <span className="wplus-form-field__label" id={ id + "-label" }>{ label }<Mark mark={ mark } /></span>
            <div className="wplus-form-field__drop" { ...dropping }>
                <Icon name="upload" size={ 22 } className="wplus-form-field__drop-icon" />
                <span className="wplus-form-field__drop-text">
                    <span>
                        <label className="wplus-form-field__choose" htmlFor={ id }>{ _x( "Choose files", "Form field of files", "bp-better-messages" ) }</label>
                        { " " + _x( "or drop them here", "Form field of files: after Choose files", "bp-better-messages" ) }
                    </span>
                    <Hint id={ id } help={ help } error={ error } />
                </span>
                <input type="file" id={ id } className="wplus-attachments-input wplus-form-field__file" name={ name } multiple={ ! single } accept={ accept }
                       aria-labelledby={ id + "-label" } required={ required && files.staged.length === 0 ? true : undefined } { ...aria( props ) }
                       onChange={ ( e ) => {
                           const picked = Array.from( e.currentTarget.files ?? [] );
                           e.currentTarget.value = "";
                           if ( picked.length ) files.add( picked );
                       } } />
                { dragging && <DropStrip over /> }
            </div>
            <StagedFiles staged={ files.staged } onRemove={ files.remove } onOpen={ ( images, index ) => setViewing( { images, index } ) } />
            { viewing && <ImageViewer images={ viewing.images } index={ viewing.index } onClose={ () => setViewing( null ) } /> }
        </div>
    );
}
