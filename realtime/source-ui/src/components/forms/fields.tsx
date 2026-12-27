import React, { useMemo, useState, type ReactNode } from "react";
import { CheckboxesField, ChoiceField, TextField, type CheckboxesFieldProps, type FormFieldBase, type FormOption, type TextFieldProps } from "../chat/form-fields.tsx";
import { LIMITS, OTHER } from "./core.ts";
import { _nx, _x, sprintf } from "./i18n.ts";
import { addressLayout, countryOptions, pageLanguage, type AddressPart } from "./countries.ts";

// The fields of a form of the builder, beside the chat's (form-fields.tsx: a line, a paragraph, a choice, checkboxes, a
// box to agree to, files), which they take where a kind is one of those. Each is the browser's own control in its
// label, so a form of them posts with no script, and a page drawn on the server (the SDK's no-script drawing) gives the
// same markup and takes the same stylesheet:
//
// - the field's box `.wplus-form-field[data-kind]`, its kind the contract's (`phone`, `website`, `rating`…);
// - its control's id the app's, `{id}-hint` its words under it, the control's aria-describedby;
// - a field of several controls (a name of two boxes, an address, a rating, a scale, many of) a `fieldset` with its
//   `legend`, each control `{id}-{part}` (`{id}-first`, `{id}-city`) or `{id}-{n}`, posted as `{name}[{part}]`.
//
// Styles: styles/forms/_forms.scss, on the custom properties of the chat's fields (--wplus-form-field-…).

const hintId = ( id: string ) => id + "-hint";

function Mark( { mark }: { mark?: FormFieldBase[ "mark" ] } ) {
    if ( mark === "required" ) return <span className="wplus-form-field__mark" aria-hidden="true"> *</span>;
    if ( mark === "optional" ) return <span className="wplus-form-field__optional"> { _x( "(optional)", "Form field", "bp-better-messages" ) }</span>;
    return null;
}

function Hint( { id, help, error }: { id: string; help?: ReactNode; error?: ReactNode } ) {
    const shown = error || help;
    if ( ! shown ) return null;
    return <span id={ hintId( id ) } className={ "wplus-form-field__hint" + ( error ? " is-error" : "" ) }>{ shown }</span>;
}

function boxProps( kind: string, base: FormFieldBase ) {
    const data: Record<string, string> = {};
    for ( const [ key, value ] of Object.entries( base.data ?? {} ) ) if ( value !== undefined ) data[ "data-" + key ] = value;
    return {
        className: "wplus-form-field" + ( base.invalid || base.error ? " is-invalid" : "" ) + ( base.className ? " " + base.className : "" ),
        "data-kind": kind,
        ...data,
    };
}

const described = ( base: FormFieldBase, ...more: Array<string | false | undefined> ) => {
    const ids = [ base.help || base.error ? hintId( base.id ) : "", ...more ].filter( Boolean ).join( " " );
    return ids || undefined;
};
const invalid = ( base: FormFieldBase ) => ( base.invalid || base.error ? true : undefined );

// ─── LINES OF A KIND ───────────────────────────────────────────────────

export type LineFieldProps = Omit<TextFieldProps, "type" | "kind">;

/** An email address: the browser's email keyboard and its autofill. */
export function EmailField( props: LineFieldProps ) {
    return <TextField autoComplete="email" inputMode="email" { ...props } type="email" kind="email" />;
}

/** A phone number, with the phone keyboard. */
export function PhoneField( props: LineFieldProps ) {
    return <TextField autoComplete="tel" inputMode="tel" { ...props } type="tel" kind="phone" />;
}

/** The address of a website. */
export function UrlField( props: LineFieldProps ) {
    return <TextField autoComplete="url" inputMode="url" { ...props } type="url" kind="website" />;
}

export interface NumberFieldProps extends LineFieldProps {
    min?: number | null;
    max?: number | null;
    step?: number | "any";
}

/** A number, as the browser's own number box, its lowest and highest the field's checks. */
export function NumberField( { min, max, step = "any", inputProps, ...props }: NumberFieldProps ) {
    return <TextField inputMode="decimal" { ...props } type="number" kind="number"
                      inputProps={ { ...inputProps, min: min ?? undefined, max: max ?? undefined, step } } />;
}

export interface MomentFieldProps extends LineFieldProps {
    min?: string;
    max?: string;
}

/** A day, by the browser's own date picker: the answer is YYYY-MM-DD. */
export function DateField( { min, max, inputProps, ...props }: MomentFieldProps ) {
    return <TextField { ...props } type="date" kind="date" inputProps={ { ...inputProps, min, max } } />;
}

/** A time of day, by the browser's own: the answer is HH:MM. */
export function TimeField( { min, max, inputProps, ...props }: MomentFieldProps ) {
    return <TextField { ...props } type="time" kind="time" inputProps={ { ...inputProps, min, max } } />;
}

// ─── CHOICES ───────────────────────────────────────────────────────────

export interface DropdownFieldProps extends FormFieldBase {
    options: FormOption[];
    value?: string;
    onChange?: ( value: string ) => void;
    /** The first line, picking nothing: Choose one by default. */
    placeholder?: string;
    autoComplete?: string;
    /** The field's `data-kind`: dropdown by default. */
    kind?: string;
    /** After the control, inside the field: the line of an answer Other. */
    children?: ReactNode;
}

const optionOf = ( option: FormOption ) => ( typeof option === "string" ? { value: option, label: option as ReactNode } : option );

/** One answer of a list, as the browser's own select. */
export function DropdownField( props: DropdownFieldProps ) {
    const { id, label, help, error, required, mark, name, options, value, onChange, placeholder, autoComplete, kind = "dropdown", children } = props;
    return (
        <div { ...boxProps( kind, props ) }>
            <label className="wplus-form-field__label" htmlFor={ id }>{ label }<Mark mark={ mark } /></label>
            <select id={ id } className="wplus-form-field__control wplus-form-field__select" name={ name } value={ value ?? "" } autoComplete={ autoComplete }
                    onChange={ onChange ? ( e ) => onChange( e.currentTarget.value ) : undefined } required={ required || undefined }
                    aria-describedby={ described( props ) } aria-invalid={ invalid( props ) }>
                <option value="">{ placeholder || _x( "Choose one", "Form field: the first line of a dropdown", "bp-better-messages" ) }</option>
                { options.map( optionOf ).map( ( option ) => <option key={ option.value } value={ option.value }>{ typeof option.label === "string" ? option.label : option.value }</option> ) }
            </select>
            { children }
            <Hint id={ id } help={ help } error={ error } />
        </div>
    );
}

// ─── OTHER, WITH A LINE TO TYPE ────────────────────────────────────────

/** The answer Other among the options: its value is OTHER, which a page with no script posts beside its words. */
const otherOption = () => ( { value: OTHER, label: _x( "Other", "Form field: the answer Other of a choice, with a line to type", "bp-better-messages" ) } );

/**
 * The line of Other, under the answers: shown by the stylesheet while Other is picked (`:has(:checked)`), so a page
 * with no script shows it too, and posted as `otherName`.
 */
function OtherLine( { id, name, value, onChange }: { id: string; name?: string; value: string; onChange: ( text: string ) => void } ) {
    return (
        <input type="text" id={ id + "-other" } className="wplus-form-field__control wplus-form-field__other" name={ name } value={ value }
               maxLength={ LIMITS.other } onChange={ ( e ) => onChange( e.currentTarget.value ) }
               aria-label={ _x( "Other, in your words", "Form field: the line of the answer Other", "bp-better-messages" ) }
               placeholder={ _x( "Your answer", "Form field: the line of the answer Other, before anything is typed", "bp-better-messages" ) } />
    );
}

export interface OneOfFieldProps extends DropdownFieldProps {
    /** Buttons side by side (the default), a list of rows, or a dropdown. */
    shown?: "buttons" | "list" | "dropdown";
    /** An answer Other with a line to type: the field's value is then the words typed, when none of the options. */
    other?: boolean;
    /** The name the words of Other post under, beside the choice OTHER: `{prefix}_other[{id}]`. */
    otherName?: string;
}

/** One answer of several, shown as the builder says: buttons, a list or a dropdown, and Other with its line. */
export function OneOfField( { shown = "buttons", other = false, otherName, ...props }: OneOfFieldProps ) {
    const values = props.options.map( ( option ) => optionOf( option ).value );
    const given = props.value ?? "";
    // The words of Other: an answer that is none of the options. Picked with nothing typed yet, Other stays picked.
    const typed = other && given !== "" && given !== OTHER && ! values.includes( given ) ? given : "";
    const [ open, setOpen ] = useState( false );
    const on = other && ( ( open && ! values.includes( given ) ) || typed !== "" || given === OTHER );
    if ( ! other ) {
        if ( shown === "dropdown" ) return <DropdownField { ...props } />;
        const { placeholder: _placeholder, autoComplete: _autoComplete, kind = "one", ...rest } = props;
        return <ChoiceField { ...rest } kind={ kind } look={ shown === "list" ? "rows" : "pills" } />;
    }
    const pick = ( value: string ) => {
        setOpen( value === OTHER );
        props.onChange?.( value === OTHER ? typed : value );
    };
    const line = <OtherLine id={ props.id } name={ otherName } value={ typed } onChange={ ( text ) => { setOpen( true ); props.onChange?.( text ); } } />;
    const options = [ ...props.options, otherOption() ];
    const value = on ? OTHER : props.value;
    if ( shown === "dropdown" ) return <DropdownField { ...props } options={ options } value={ value } onChange={ pick }>{ line }</DropdownField>;
    const { placeholder: _placeholder, autoComplete: _autoComplete, kind = "one", ...rest } = props;
    return <ChoiceField { ...rest } options={ options } value={ value } onChange={ pick } kind={ kind } look={ shown === "list" ? "rows" : "pills" }>{ line }</ChoiceField>;
}

export interface ChecksFieldProps extends CheckboxesFieldProps {
    /** An answer Other with a line to type: one item of the value is then the words typed. */
    other?: boolean;
    /** The name the words of Other post under, beside the box OTHER: `{prefix}_other[{id}]`. */
    otherName?: string;
}

/** Checkboxes of the builder: the chat's, with Other and its line where the field asks it. */
export function ChecksField( { other = false, otherName, ...props }: ChecksFieldProps ) {
    const values = props.options.map( ( option ) => optionOf( option ).value );
    const list = props.value ?? [];
    const typed = other ? list.find( ( one ) => one !== OTHER && ! values.includes( one ) ) ?? "" : "";
    const [ open, setOpen ] = useState( false );
    if ( ! other ) return <CheckboxesField { ...props } />;
    const on = open || typed !== "" || list.includes( OTHER );
    const picked = list.filter( ( one ) => values.includes( one ) );
    const change = ( next: string[] ) => {
        const ticked = next.includes( OTHER );
        setOpen( ticked );
        props.onChange?.( [ ...next.filter( ( one ) => values.includes( one ) ), ...( ticked && typed ? [ typed ] : [] ) ] );
    };
    const words = ( text: string ) => {
        setOpen( true );
        props.onChange?.( [ ...picked, ...( text ? [ text ] : [] ) ] );
    };
    return (
        <CheckboxesField { ...props } options={ [ ...props.options, otherOption() ] } value={ on ? [ ...picked, OTHER ] : picked } onChange={ change }>
            <OtherLine id={ props.id } name={ otherName } value={ typed } onChange={ words } />
        </CheckboxesField>
    );
}

export interface ManyOfFieldProps extends FormFieldBase {
    options: FormOption[];
    value?: string[];
    onChange?: ( value: string[] ) => void;
    /** A search over the answers: from 8 answers by default. */
    search?: boolean;
}

/**
 * Any of a long list: a search over the answers, the boxes it finds, and how many are chosen. A box the search hides
 * stays in the form, hidden, so what was chosen still posts.
 */
export function ManyOfField( props: ManyOfFieldProps ) {
    const { id, label, help, error, mark, name, options, value = [], onChange } = props;
    const all = useMemo( () => options.map( optionOf ), [ options ] );
    const [ query, setQuery ] = useState( "" );
    const searched = props.search ?? all.length >= 8;
    const words = query.trim().toLowerCase();
    const matches = ( option: { value: string; label: ReactNode } ) => ! words || String( typeof option.label === "string" ? option.label : option.value ).toLowerCase().includes( words );
    const found = all.filter( matches ).length;
    const flip = ( option: string, on: boolean ) => onChange?.( on ? [ ...value.filter( ( one ) => one !== option ), option ] : value.filter( ( one ) => one !== option ) );
    return (
        <fieldset { ...boxProps( "many", props ) } aria-describedby={ described( props, id + "-count" ) }>
            <legend className="wplus-form-field__label">{ label }<Mark mark={ mark } /></legend>
            { searched && (
                <input type="search" id={ id + "-search" } className="wplus-form-field__control wplus-form-field__search" value={ query }
                       placeholder={ _x( "Search the answers", "Form field of many answers", "bp-better-messages" ) }
                       aria-label={ _x( "Search the answers", "Form field of many answers", "bp-better-messages" ) } aria-controls={ id + "-list" }
                       onChange={ ( e ) => setQuery( e.currentTarget.value ) } />
            ) }
            <div className="wplus-form-field__checks wplus-form-field__many" id={ id + "-list" }>
                { all.map( ( option, i ) => (
                    <label key={ option.value } className="wplus-form-field__check" hidden={ ! matches( option ) || undefined }>
                        <input type="checkbox" className="wplus-form-field__input" id={ id + "-" + i } name={ ( name ?? id ) + "[]" } value={ option.value }
                               checked={ value.includes( option.value ) } onChange={ ( e ) => flip( option.value, e.currentTarget.checked ) } aria-invalid={ invalid( props ) } />
                        <span className="wplus-form-field__box" aria-hidden="true"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg></span>
                        <span className="wplus-form-field__check-text">{ option.label }</span>
                    </label>
                ) ) }
                { found === 0 && <span className="wplus-form-field__none">{ _x( "No answers match", "Form field of many answers: the search found none", "bp-better-messages" ) }</span> }
            </div>
            <span className="wplus-form-field__count" id={ id + "-count" } aria-live="polite">
                { sprintf( _nx( "%d chosen", "%d chosen", value.length, "Form field of many answers: how many are ticked", "bp-better-messages" ), value.length ) }
            </span>
            <Hint id={ id } help={ help } error={ error } />
        </fieldset>
    );
}

// ─── PEOPLE AND PLACES ─────────────────────────────────────────────────

export interface NameValue {
    first?: string;
    last?: string;
}

export interface NameFieldProps extends FormFieldBase {
    /** One box (the default), or first and last. */
    parts?: 1 | 2;
    /** A string with one box, first and last with two. */
    value?: string | NameValue;
    onChange?: ( value: string | NameValue ) => void;
    placeholder?: string;
}

/** A person's name: one box, or first and last side by side. */
export function NameField( props: NameFieldProps ) {
    const { id, label, help, error, required, mark, name, parts = 1, value, onChange, placeholder } = props;
    if ( parts !== 2 ) {
        const { parts: _parts, value: _value, onChange: _onChange, ...base } = props;
        return <TextField { ...base } kind="name" type="text" autoComplete="name" value={ typeof value === "string" ? value : [ value?.first, value?.last ].filter( Boolean ).join( " " ) }
                          onChange={ onChange ? ( text ) => onChange( text ) : undefined } placeholder={ placeholder } />;
    }
    const both: NameValue = typeof value === "object" && value ? value : {};
    const part = ( key: "first" | "last", words: string, autoComplete: string ) => (
        <label className="wplus-form-field__sub" htmlFor={ `${ id }-${ key }` }>
            <span className="wplus-form-field__sub-label">{ words }</span>
            <input id={ `${ id }-${ key }` } className="wplus-form-field__control" name={ `${ name ?? id }[${ key }]` } autoComplete={ autoComplete }
                   value={ both[ key ] ?? "" } required={ required || undefined } aria-describedby={ described( props ) } aria-invalid={ invalid( props ) }
                   onChange={ onChange ? ( e ) => onChange( { ...both, [ key ]: e.currentTarget.value } ) : undefined } />
        </label>
    );
    return (
        <fieldset { ...boxProps( "name", props ) }>
            <legend className="wplus-form-field__label">{ label }<Mark mark={ mark } /></legend>
            <div className="wplus-form-field__row">
                { part( "first", _x( "First name", "Form field of a name", "bp-better-messages" ), "given-name" ) }
                { part( "last", _x( "Last name", "Form field of a name", "bp-better-messages" ), "family-name" ) }
            </div>
            <Hint id={ id } help={ help } error={ error } />
        </fieldset>
    );
}

export interface CountryFieldProps extends FormFieldBase {
    value?: string;
    onChange?: ( value: string ) => void;
    /** The language of the names: the page's by default. */
    language?: string;
}

/** A country, by its code, named in the page's language. */
export function CountryField( { language, ...props }: CountryFieldProps ) {
    const options = useMemo( () => countryOptions( language ?? pageLanguage() ), [ language ] );
    return <DropdownField { ...props } options={ options } autoComplete="country" kind="country"
                          placeholder={ _x( "Choose a country", "Form field of a country", "bp-better-messages" ) } />;
}

export interface AddressValue {
    line?: string;
    city?: string;
    postcode?: string;
    region?: string;
    country?: string;
}

export interface AddressFieldProps extends FormFieldBase {
    value?: AddressValue;
    onChange?: ( value: AddressValue ) => void;
    /** The country when none is chosen yet: the visitor's, as the server has it. */
    country?: string;
    language?: string;
}

/** An address, its lines in the order its country writes them, the country last. */
export function AddressField( props: AddressFieldProps ) {
    const { id, label, help, error, required, mark, name, value = {}, onChange, country: fallback = "", language } = props;
    const country = value.country || fallback;
    const layout = addressLayout( country );
    const options = useMemo( () => countryOptions( language ?? pageLanguage() ), [ language ] );
    const words: Record<AddressPart, string> = {
        line: _x( "Street and number", "Form field of an address", "bp-better-messages" ),
        city: _x( "City", "Form field of an address", "bp-better-messages" ),
        postcode: layout.postcode === "zip" ? _x( "ZIP code", "Form field of an address", "bp-better-messages" )
            : layout.postcode === "postal" ? _x( "Postal code", "Form field of an address", "bp-better-messages" )
                : _x( "Postcode", "Form field of an address", "bp-better-messages" ),
        region: layout.region === "state" ? _x( "State", "Form field of an address", "bp-better-messages" )
            : layout.region === "province" ? _x( "Province", "Form field of an address", "bp-better-messages" )
                : layout.region === "county" ? _x( "County", "Form field of an address", "bp-better-messages" )
                    : _x( "Region", "Form field of an address", "bp-better-messages" ),
    };
    const AUTO: Record<AddressPart | "country", string> = { line: "street-address", city: "address-level2", postcode: "postal-code", region: "address-level1", country: "country" };
    const set = ( key: keyof AddressValue, text: string ) => onChange?.( { ...value, country, [ key ]: text } );
    const needed = ( key: AddressPart ) => required && ( key === "line" || key === "city" );
    return (
        <fieldset { ...boxProps( "address", props ) }>
            <legend className="wplus-form-field__label">{ label }<Mark mark={ mark } /></legend>
            { layout.rows.map( ( row, r ) => (
                <div key={ r } className="wplus-form-field__row" data-parts={ row.length }>
                    { row.map( ( key ) => (
                        <label key={ key } className="wplus-form-field__sub" htmlFor={ `${ id }-${ key }` } data-part={ key }>
                            <span className="wplus-form-field__sub-label">{ words[ key ] }</span>
                            <input id={ `${ id }-${ key }` } className="wplus-form-field__control" name={ `${ name ?? id }[${ key }]` } autoComplete={ AUTO[ key ] }
                                   value={ value[ key ] ?? "" } required={ needed( key ) || undefined } aria-describedby={ described( props ) } aria-invalid={ invalid( props ) }
                                   onChange={ ( e ) => set( key, e.currentTarget.value ) } />
                        </label>
                    ) ) }
                </div>
            ) ) }
            <label className="wplus-form-field__sub" htmlFor={ `${ id }-country` } data-part="country">
                <span className="wplus-form-field__sub-label">{ _x( "Country", "Form field of an address", "bp-better-messages" ) }</span>
                <select id={ `${ id }-country` } className="wplus-form-field__control wplus-form-field__select" name={ `${ name ?? id }[country]` } autoComplete={ AUTO.country }
                        value={ country } required={ required || undefined } aria-describedby={ described( props ) } aria-invalid={ invalid( props ) }
                        onChange={ ( e ) => set( "country", e.currentTarget.value ) }>
                    <option value="">{ _x( "Choose a country", "Form field of a country", "bp-better-messages" ) }</option>
                    { options.map( ( option ) => <option key={ option.value } value={ option.value }>{ option.label }</option> ) }
                </select>
            </label>
            <Hint id={ id } help={ help } error={ error } />
        </fieldset>
    );
}

// ─── FEEDBACK ──────────────────────────────────────────────────────────

const STAR = "m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z";

export interface RatingFieldProps extends FormFieldBase {
    /** How many stars: 5 by default, 10 at most. */
    most?: number;
    value?: number | null;
    onChange?: ( value: number ) => void;
}

/**
 * Stars to give: the browser's radios, one a star, so the arrows move between them and each says "3 stars of 5". The
 * stars up to the one chosen are filled.
 */
export function RatingField( props: RatingFieldProps ) {
    const { id, label, help, error, required, mark, name, value, onChange } = props;
    const most = Math.max( 1, Math.min( 10, Math.trunc( props.most ?? 5 ) ) );
    return (
        <fieldset { ...boxProps( "rating", props ) } aria-describedby={ described( props ) }>
            <legend className="wplus-form-field__label">{ label }<Mark mark={ mark } /></legend>
            <div className="wplus-form-field__stars">
                { Array.from( { length: most }, ( _, i ) => i + 1 ).map( ( n ) => (
                    <label key={ n } className={ "wplus-form-field__star" + ( value && n <= value ? " is-on" : "" ) }>
                        <input type="radio" className="wplus-form-field__input" id={ `${ id }-${ n }` } name={ name ?? id } value={ n } checked={ value === n }
                               required={ required || undefined } aria-invalid={ invalid( props ) } onChange={ () => onChange?.( n ) }
                               aria-label={ sprintf( _nx( "%1$d star of %2$d", "%1$d stars of %2$d", n, "Form field of a rating", "bp-better-messages" ), n, most ) } />
                        <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d={ STAR } /></svg>
                    </label>
                ) ) }
            </div>
            <Hint id={ id } help={ help } error={ error } />
        </fieldset>
    );
}

export interface ScaleFieldProps extends FormFieldBase {
    /** The lowest and the highest: 0 and 10 by default. */
    from?: number;
    to?: number;
    /** The words under the two ends: "Not likely", "Very likely". */
    ends?: string[];
    value?: number | null;
    onChange?: ( value: number ) => void;
}

/** A number on a scale, 0 to 10 by default: the browser's radios in a row, the words of its ends under them. */
export function ScaleField( props: ScaleFieldProps ) {
    const { id, label, help, error, required, mark, name, value, onChange, ends = [] } = props;
    const from = Math.trunc( props.from ?? 0 ), to = Math.max( from + 1, Math.trunc( props.to ?? 10 ) );
    const numbers = Array.from( { length: Math.min( 21, to - from + 1 ) }, ( _, i ) => from + i );
    const [ low, high ] = [ ends[ 0 ] ?? "", ends[ 1 ] ?? "" ];
    return (
        <fieldset { ...boxProps( "scale", props ) } aria-describedby={ described( props ) }>
            <legend className="wplus-form-field__label">{ label }<Mark mark={ mark } /></legend>
            <div className="wplus-form-field__scale" style={ { "--wplus-form-scale-count": numbers.length } as React.CSSProperties }>
                { numbers.map( ( n, i ) => (
                    <label key={ n } className="wplus-form-field__step">
                        <input type="radio" className="wplus-form-field__input" id={ `${ id }-${ n }` } name={ name ?? id } value={ n } checked={ value === n }
                               required={ required || undefined } aria-invalid={ invalid( props ) } onChange={ () => onChange?.( n ) }
                               aria-label={ i === 0 && low ? `${ n }, ${ low }` : i === numbers.length - 1 && high ? `${ n }, ${ high }` : undefined } />
                        <span className="wplus-form-field__step-text" aria-hidden={ ( i === 0 && low ) || ( i === numbers.length - 1 && high ) ? true : undefined }>{ n }</span>
                    </label>
                ) ) }
            </div>
            { ( low || high ) && <div className="wplus-form-field__ends" aria-hidden="true"><span>{ low }</span><span>{ high }</span></div> }
            <Hint id={ id } help={ help } error={ error } />
        </fieldset>
    );
}

// ─── LAYOUT AND HIDDEN ─────────────────────────────────────────────────

export interface HeadingProps {
    id?: string;
    /** 2 to 4: a form is under its page's own heading. */
    level?: number;
    children: ReactNode;
    className?: string;
}

/** The heading of a section: the fields after it, until the next heading or page. */
export function Heading( { id, level = 2, children, className }: HeadingProps ) {
    const Tag = ( "h" + Math.max( 2, Math.min( 4, Math.trunc( level ) ) ) ) as "h2" | "h3" | "h4";
    return <Tag id={ id } className={ "wplus-form-heading" + ( className ? " " + className : "" ) }>{ children }</Tag>;
}

export interface TextBlockProps {
    id?: string;
    /** Plain words: a blank line starts a paragraph. */
    text: string;
    className?: string;
}

/** Words between the fields, as plain text: a blank line starts a paragraph. */
export function TextBlock( { id, text, className }: TextBlockProps ) {
    const paragraphs = text.split( /\n\s*\n/ ).map( ( one ) => one.trim() ).filter( Boolean );
    return (
        <div id={ id } className={ "wplus-form-text" + ( className ? " " + className : "" ) }>
            { paragraphs.map( ( one, i ) => <p key={ i }>{ one }</p> ) }
        </div>
    );
}

/** A line between the fields. */
export function Divider( { className }: { className?: string } ) {
    return <hr className={ "wplus-form-divider" + ( className ? " " + className : "" ) } />;
}

/** A value filled for the visitor, sent and never shown: the server fills it again on a cached page. */
export function HiddenField( { id, name, value }: { id: string; name?: string; value?: string } ) {
    return <input type="hidden" id={ id } name={ name ?? id } value={ value ?? "" } data-kind="hidden" />;
}
