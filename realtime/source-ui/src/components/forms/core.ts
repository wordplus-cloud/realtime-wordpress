// Forms: the rules of a form of the builder, pure, with no React and no DOM. Which fields, sections and pages show,
// where a page goes next, whether an answer is taken, and what is wrong with a definition before it is saved. The
// WordPlus SDK's part `forms` (PHP, WordPlus_SDK_Forms_Rules) follows this file, and both pass vectors.json case for
// case, as polls do. The shapes are those of the forms contract (forms.contract.md): a definition, a field, a
// condition and the answers.
//
// What the contract leaves open, decided here and held by the vectors:
//
// - **Pages.** A field of kind `page` starts a page, its id the page's. Fields before the first `page` field are on an
//   opening page whose id is "" and whose name is "" (a form with no page field is that page alone). A form with no
//   fields has no page.
// - **Hidden.** A field is hidden when its own `show` is false, when the heading of its section is hidden, or when its
//   page is hidden by the page's `show`. A hidden field reads as empty in every condition. A field on a page the
//   visitor never reaches, as a `next` jumped over it, is not shown either (visible()), but conditions still read it as
//   it is: what the visitor reaches cannot hang on what it skipped.
// - **Loops.** A condition that comes back to the field it decides (a field shown when itself is filled, two fields
//   each shown by the other) reads that field as hidden, so both end hidden.
// - **Jumps.** A page's `next` goes only forward: a jump to itself, to an earlier page or to a page that is not there or
//   is hidden is passed over, and the next rule is tried, then the page after it in order.
// - **Comparing.** `is`, `not`, `in` and `contains` compare as numbers when both sides read as numbers ("50" is 50.0),
//   else as text, trimmed and in lower case. On a list answer (checkboxes, many), `is` and `contains` ask whether the
//   list has the value, `in` whether it has any of the values, `over` and `under` count its items. An object answer
//   (a name, an address) is compared by its parts only (`name.first`). `before` and `after` compare dates
//   (YYYY-MM-DD), times (HH:MM or HH:MM:SS) or both (YYYY-MM-DDTHH:MM), each only with its own kind.
// - **Patterns.** A pattern of one's own is at most LIMITS.pattern characters, and is refused when JavaScript and PCRE
//   might read it apart (lookbehind, named groups, back references) or when it could take a long time (a repeated
//   group with a quantifier or a bar anywhere inside it, as `(a+)+`, `((a*))*` or `(a|aa)+`). A refused pattern checks
//   nothing on the page and is an error of the definition. An answer longer than LIMITS.patternInput is not tested
//   against it, and fails it.
// - **Kinds of an owner** (Live Support's `order` and `product`): a condition reads them as any answer, by a part too
//   (`order.total`), and an answer of them is checked only for being given when required.
// - **Other.** A `one` or `checkboxes` field with `other` takes an answer that is none of its options: the words the
//   visitor typed on its line, at most LIMITS.other characters (`too_long` past them), one such item in a list (a
//   second is `option`). A page with no script posts the choice OTHER and the words apart, and its site folds them
//   into that answer before these rules read it, so OTHER alone is an answer too: the site, not the page, finds its
//   words missing. Without `other`, an answer that is no option is `option`, as ever.
// - **Defaults.** Every key of a field has its default, so `{ "id": "a", "kind": "text" }` is a whole field.
// - **Lengths** are counted in code points, as people count them: an emoji is one.

// ─── LIMITS AND KINDS ──────────────────────────────────────────────────

export const LIMITS = {
    /** Forms of one owner. */
    forms: 50,
    /** Fields of a form. */
    fields: 100,
    /** Options of one field. */
    options: 50,
    /** Characters of a form's key and a field's id. */
    key: 64,
    /** Characters of a pattern of one's own. */
    pattern: 200,
    /** Characters of an answer a pattern is tested against. */
    patternInput: 1000,
    /** Characters of a line and of a paragraph, when the field says no longest of its own. */
    text: 1000,
    paragraph: 10000,
    /** Characters of an email address. */
    email: 254,
    /** Stars of a rating at most. */
    stars: 10,
    /** How deep a condition's groups go. */
    conditionDepth: 8,
    /** Characters of the words typed on the line of Other. */
    other: 200,
} as const;

/** What a page posts for Other picked, its words posted apart: `lsf_other[{id}]` on Live Support's page. */
export const OTHER = '__other';

/** Every kind of field the part knows. An owner adds its own (Live Support: `order`, `product`). */
export const KINDS = [
    'text', 'paragraph', 'email', 'phone', 'number', 'website', 'dropdown', 'one', 'checkboxes', 'many', 'date', 'time',
    'name', 'address', 'country', 'rating', 'scale', 'files', 'consent', 'heading', 'textblock', 'divider', 'page',
    'hidden',
] as const;

export type FormKind = typeof KINDS[ number ];

/** Kinds that take no answer. */
export const LAYOUT_KINDS: readonly string[] = [ 'heading', 'textblock', 'divider', 'page' ];

/** Kinds whose answer is one of their options, and those whose answer is a list of them. */
export const CHOICE_KINDS: readonly string[] = [ 'dropdown', 'one' ];
export const LIST_KINDS: readonly string[] = [ 'checkboxes', 'many' ];

/** The tests of a condition. */
export const TESTS = [ 'is', 'not', 'in', 'contains', 'empty', 'filled', 'over', 'under', 'before', 'after' ] as const;

/** What checkAnswer() says is wrong with an answer. */
export const ANSWER_ERRORS = [
    'required', 'too_short', 'too_long', 'too_low', 'too_high', 'too_few', 'too_many', 'letters', 'digits', 'postcode',
    'pattern', 'email', 'phone', 'website', 'number', 'date', 'time', 'option', 'country', 'rating', 'scale', 'files',
    'files_most', 'invalid',
] as const;

export type AnswerError = typeof ANSWER_ERRORS[ number ];

/** The errors of a definition, which stop a save, and its warnings, which do not. */
export const DEFINITION_ERRORS = [
    'form_key', 'fields_most', 'field_id', 'field_twice', 'condition_field', 'condition_loop', 'no_email', 'page_empty',
    'jump_missing', 'options_none', 'options_most', 'option_twice', 'pattern', 'range',
] as const;

export const DEFINITION_WARNINGS = [ 'kind', 'no_label', 'jump_back', 'condition_test' ] as const;

export type DefinitionError = typeof DEFINITION_ERRORS[ number ];
export type DefinitionWarning = typeof DEFINITION_WARNINGS[ number ];

// ─── SHAPES ────────────────────────────────────────────────────────────

export type FormTestName = typeof TESTS[ number ];

/** One test: a field (or a part of one, by a dot), a test, a value. */
export interface FormTest {
    field : string;
    test  : FormTestName | string;
    value?: unknown;
}

/** All or any of its tests and groups. An empty condition is true. */
export interface FormCondition {
    all?: Array<FormTest | FormCondition>;
    any?: Array<FormTest | FormCondition>;
}

export interface FormOption {
    value : string;
    label : string;
}

export interface FormFieldChecks {
    min?     : number | null;
    max?     : number | null;
    shape?   : '' | 'letters' | 'digits' | 'postcode' | 'custom' | string;
    pattern? : string;
    message? : string;
    /** Files: the kinds taken, as extensions. */
    types?   : string[];
    /** Files: how many at most. */
    most?    : number;
    /** Files: the largest, in MB. */
    size?    : number;
}

export interface FormFieldDefault {
    from  : 'fixed' | 'query' | 'visitor' | 'page' | 'user' | '';
    value : string;
    /** What the default gives when its source has nothing: "Direct" for a campaign not in the address. */
    none? : string;
}

/** A field of a form, every key but `id` and `kind` with its default. */
export interface FormField {
    id           : string;
    kind         : FormKind | string;
    label?       : string;
    placeholder? : string;
    help?        : string;
    required?    : boolean;
    default?     : FormFieldDefault;
    checks?      : FormFieldChecks;
    width?       : 'full' | 'half' | 'third';
    css?         : string;
    side?        : boolean;
    private?     : boolean;
    show?        : FormCondition | null;
    options?     : FormOption[];
    /** One of and checkboxes: an answer Other, with a line to type. */
    other?       : boolean;
    shown?       : 'buttons' | 'list' | 'dropdown';
    parts?       : 1 | 2;
    most?        : number;
    from?        : number;
    to?          : number;
    ends?        : [ string, string ] | string[];
    text?        : string;
    level?       : number;
    name?        : string;
    next?        : Array<{ when: FormCondition | null; to: string }>;
}

export interface FormDefinition {
    key?      : string;
    owner?    : string;
    name?     : string;
    version?  : number;
    updated?  : number;
    template? : string;
    fields?   : FormField[];
    after?    : { shows?: 'thanks' | 'page' | 'address'; thanks?: string; page?: number; address?: string };
    becomes?  : { as?: 'ticket' | 'chat' | 'note'; department?: number; priority?: string; assignee?: number; tags?: string[]; subject?: string; words?: string };
    rules?    : Array<{ id: string; when: FormCondition | null; set: Record<string, unknown> }>;
    emails?   : { copy?: { on?: boolean; subject?: string; text?: string; files?: 'links' | 'out' }; team?: Array<{ to: string; when: FormCondition | null }> };
    spam?     : Record<string, unknown>;
    /** The look: `labels` above the controls or inside them, moving up; `choices` how new choice fields show. */
    look?     : Record<string, unknown> & { labels?: 'above' | 'inside'; choices?: 'buttons' | 'list' };
    /** The pages: their progress as steps, a bar or none, the next page's name, Back, and the answers kept in the browser. */
    steps?    : { progress?: 'steps' | 'bar' | 'none'; names?: boolean; back?: boolean; keep?: boolean };
    /** The form's own words of its buttons, empty for the owner's: Send (the last page's), Next and Back. */
    words?    : { send?: string; next?: string; back?: string };
    where?    : { websites?: number[]; departments?: number[] };
    extras?   : Record<string, unknown>;
}

/** The answers of a sending, by field id. */
export type FormAnswers = Record<string, unknown>;

/** A field's defaults, as a definition from an older version reads them. */
export const FIELD_DEFAULTS = {
    label: '', placeholder: '', help: '', required: false, default: { from: '', value: '', none: '' },
    checks: { min: null, max: null, shape: '', pattern: '', message: '', types: [] as string[], most: 5, size: 10 },
    width: 'full', css: '', side: false, private: false, show: null, options: [] as FormOption[], other: false, shown: 'buttons',
    parts: 1, most: 5, from: 0, to: 10, ends: [ '', '' ], text: '', level: 2, name: '', next: [] as Array<{ when: FormCondition | null; to: string }>,
} as const;

/** A field with every key its default where it has none. */
export function withDefaults( field: FormField ): Required<FormField> {
    const out = { ...FIELD_DEFAULTS, ...field } as unknown as Required<FormField>;
    out.checks = { ...FIELD_DEFAULTS.checks, ...( field.checks ?? {} ) };
    out.default = { ...FIELD_DEFAULTS.default, ...( field.default ?? {} ) };
    return out;
}

// ─── READING VALUES ────────────────────────────────────────────────────

/** Characters as a person counts them: an emoji is one, not two UTF-16 units. */
export const lengthOf = ( text: string ): number => [ ...text ].length;

const isObject = ( v: unknown ): v is Record<string, unknown> => typeof v === 'object' && v !== null && ! Array.isArray( v );

const own = ( map: object, key: string ) => Object.prototype.hasOwnProperty.call( map, key );

/** Whether an answer is empty: nothing, blank text, an empty list, a box not ticked, an answer of blank parts. */
export function isEmpty( v: unknown ): boolean {
    if ( v === null || v === undefined ) return true;
    if ( typeof v === 'string' ) return v.trim() === '';
    if ( typeof v === 'number' ) return ! Number.isFinite( v );
    if ( typeof v === 'boolean' ) return ! v;
    if ( Array.isArray( v ) ) return v.every( isEmpty );
    if ( isObject( v ) ) {
        if ( 'agreed' in v ) return v.agreed !== true;
        return Object.values( v ).every( isEmpty );
    }
    return true;
}

/** A number as an answer gives it: a number, or text that is one ("12", "-3.5", ".5"). Else null. */
export function numberOf( v: unknown ): number | null {
    if ( typeof v === 'number' ) return Number.isFinite( v ) ? v : null;
    if ( typeof v === 'string' && /^\s*-?(\d+(\.\d*)?|\.\d+)\s*$/.test( v ) ) return parseFloat( v );
    return null;
}

const textOf = ( v: unknown ): string => {
    if ( typeof v === 'string' ) return v.trim();
    if ( typeof v === 'number' ) return Number.isFinite( v ) ? String( v ) : '';
    if ( v === true ) return '1';
    return '';
};

const same = ( a: unknown, b: unknown ): boolean => {
    const na = numberOf( a ), nb = numberOf( b );
    if ( na !== null && nb !== null ) return na === nb;
    return textOf( a ).toLowerCase() === textOf( b ).toLowerCase();
};

/** A date, a time or both, as its kind and a key that sorts as it goes. */
const momentOf = ( v: unknown ): [ string, string ] | null => {
    const s = typeof v === 'string' ? v.trim() : '';
    let m = /^(\d{4}-\d{2}-\d{2})$/.exec( s );
    if ( m ) return [ 'date', m[ 1 ] ];
    m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec( s );
    if ( m ) return [ 'time', `${ m[ 1 ] }:${ m[ 2 ] }:${ m[ 3 ] ?? '00' }` ];
    m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec( s );
    if ( m ) return [ 'datetime', `${ m[ 1 ] }T${ m[ 2 ] }:${ m[ 3 ] }:${ m[ 4 ] ?? '00' }` ];
    return null;
};

function runTest( test: string, answer: unknown, value: unknown ): boolean {
    const list = Array.isArray( answer ) ? answer : null;
    switch ( test ) {
        case 'empty': return isEmpty( answer );
        case 'filled': return ! isEmpty( answer );
        case 'is':
            if ( list ) return list.some( ( item ) => same( item, value ) );
            if ( isObject( answer ) ) return false;
            return same( answer, value );
        case 'not': return ! runTest( 'is', answer, value );
        case 'in': {
            const values = Array.isArray( value ) ? value : [ value ];
            if ( list ) return list.some( ( item ) => values.some( ( one ) => same( item, one ) ) );
            if ( isObject( answer ) ) return false;
            return values.some( ( one ) => same( answer, one ) );
        }
        case 'contains':
            if ( list ) return list.some( ( item ) => same( item, value ) );
            if ( isObject( answer ) ) return false;
            return textOf( answer ).toLowerCase().includes( textOf( value ).toLowerCase() );
        case 'over':
        case 'under': {
            const a = list ? list.filter( ( item ) => ! isEmpty( item ) ).length : numberOf( answer );
            const b = numberOf( value );
            if ( a === null || b === null ) return false;
            return test === 'over' ? a > b : a < b;
        }
        case 'before':
        case 'after': {
            const a = momentOf( answer ), b = momentOf( value );
            if ( ! a || ! b || a[ 0 ] !== b[ 0 ] ) return false;
            return test === 'before' ? a[ 1 ] < b[ 1 ] : a[ 1 ] > b[ 1 ];
        }
        default: return false;
    }
}

// ─── THE FORM'S LAYOUT ─────────────────────────────────────────────────

export interface FormPage {
    /** The page field's id, or "" for the opening page before any page field. */
    id     : string;
    name   : string;
    /** The page field, none for the opening page. */
    field  : FormField | null;
    /** The fields on it, the page field left out. */
    fields : FormField[];
}

interface Layout {
    pages     : FormPage[];
    byId      : Map<string, FormField>;
    pageOf    : Map<string, string>;
    sectionOf : Map<string, string | null>;
}

// Built again on every call: a builder changes its definition in place between two calls.
function layoutOf( form: FormDefinition ): Layout {
    const pages: FormPage[] = [];
    const byId = new Map<string, FormField>();
    const pageOf = new Map<string, string>();
    const sectionOf = new Map<string, string | null>();
    let section: string | null = null;
    for ( const field of Array.isArray( form.fields ) ? form.fields : [] ) {
        if ( ! field || typeof field.id !== 'string' ) continue;
        if ( ! byId.has( field.id ) ) byId.set( field.id, field );
        if ( field.kind === 'page' ) {
            pages.push( { id: field.id, name: field.name ?? '', field, fields: [] } );
            section = null;
            continue;
        }
        if ( pages.length === 0 ) pages.push( { id: '', name: '', field: null, fields: [] } );
        const page = pages[ pages.length - 1 ];
        page.fields.push( field );
        if ( field.kind === 'heading' ) section = field.id;
        if ( ! pageOf.has( field.id ) ) {
            pageOf.set( field.id, page.id );
            sectionOf.set( field.id, field.kind === 'heading' ? null : section );
        }
    }
    return { pages, byId, pageOf, sectionOf };
}

/** The pages of a form, in order: the opening page ("") first when fields come before any page field. */
export function pagesOf( form: FormDefinition ): FormPage[] {
    return layoutOf( form ).pages;
}

/** A field of the form by its id. */
export function fieldOf( form: FormDefinition, id: string ): FormField | null {
    return layoutOf( form ).byId.get( id ) ?? null;
}

/** The page a field is on: its id, "" for the opening page, null for a field not in the form. */
export function pageOfField( form: FormDefinition, id: string ): string | null {
    const layout = layoutOf( form );
    const field = layout.byId.get( id );
    if ( ! field ) return null;
    return field.kind === 'page' ? id : layout.pageOf.get( id ) ?? null;
}

// ─── THE READER: WHAT SHOWS, WHAT A CONDITION READS ────────────────────

class Reader {
    private memo = new Map<string, boolean>();

    constructor( readonly form: FormDefinition, readonly answers: FormAnswers, readonly layout = layoutOf( form ) ) {}

    /** Whether a field of the form shows by the conditions: its own, its section's heading's and its page's. */
    shown( id: string ): boolean {
        const known = this.memo.get( id );
        if ( known !== undefined ) return known;
        const field = this.layout.byId.get( id );
        if ( ! field ) return false;
        // Coming back to a field whose condition is being read: it reads hidden.
        this.memo.set( id, false );
        let shown = true;
        if ( field.kind !== 'page' ) {
            const page = this.layout.pageOf.get( id );
            if ( page ) shown = this.shown( page );
            const section = this.layout.sectionOf.get( id );
            if ( shown && section ) shown = this.shown( section );
        }
        if ( shown ) shown = this.holds( field.show ?? null, 0 );
        this.memo.set( id, shown );
        return shown;
    }

    /** The answer a test reads by `field` (dotted for a part), empty when hidden or not in the form. */
    read( path: string ): unknown {
        const dot = path.indexOf( '.' );
        const base = dot < 0 ? path : path.slice( 0, dot );
        if ( ! this.layout.byId.has( base ) || ! this.shown( base ) || ! own( this.answers, base ) ) return undefined;
        const value = this.answers[ base ];
        if ( dot < 0 ) return value;
        const part = path.slice( dot + 1 );
        return isObject( value ) && own( value, part ) ? value[ part ] : undefined;
    }

    holds( condition: FormCondition | null | undefined, depth: number ): boolean {
        if ( ! condition || ! isObject( condition ) ) return true;
        if ( depth > LIMITS.conditionDepth ) return false;
        const one = ( item: FormTest | FormCondition ): boolean => {
            if ( ! isObject( item ) ) return false;
            if ( 'all' in item || 'any' in item ) return this.holds( item as FormCondition, depth + 1 );
            const test = item as unknown as FormTest;
            if ( typeof test.field !== 'string' || typeof test.test !== 'string' ) return false;
            return runTest( test.test, this.read( test.field ), test.value );
        };
        if ( Array.isArray( condition.all ) ) return condition.all.every( one );
        if ( Array.isArray( condition.any ) ) return condition.any.length === 0 || condition.any.some( one );
        return true;
    }
}

// ─── CONDITIONS AND PAGES ──────────────────────────────────────────────

/**
 * Whether a condition holds for the answers: all or any of its tests and groups, an empty one true. A field hidden by
 * its own condition, its section or its page reads as empty.
 */
export function evaluate( condition: FormCondition | null | undefined, answers: FormAnswers, form: FormDefinition ): boolean {
    return new Reader( form, answers ).holds( condition, 0 );
}

/**
 * Where a page goes after Next: the first of its `next` rules that holds and names a page further on that shows, else
 * the next page in order that shows. null when it is the last, and Next is Send.
 */
export function nextPage( form: FormDefinition, pageId: string, answers: FormAnswers ): string | null {
    return nextOf( new Reader( form, answers ), pageId );
}

function nextOf( reader: Reader, pageId: string ): string | null {
    const pages = reader.layout.pages;
    const at = pages.findIndex( ( page ) => page.id === pageId );
    if ( at < 0 ) return null;
    const pageShows = ( index: number ) => ( pages[ index ].field ? reader.shown( pages[ index ].id ) : true );
    for ( const rule of pages[ at ].field?.next ?? [] ) {
        if ( ! isObject( rule ) || typeof rule.to !== 'string' ) continue;
        const to = pages.findIndex( ( page ) => page.id === rule.to );
        if ( to <= at || ! pageShows( to ) ) continue;
        if ( reader.holds( rule.when, 0 ) ) return pages[ to ].id;
    }
    for ( let i = at + 1; i < pages.length; i++ ) if ( pageShows( i ) ) return pages[ i ].id;
    return null;
}

/** What shows: the pages the visitor goes through, in order, and the fields shown on them. */
export interface FormVisible {
    pages  : string[];
    /** Ids of the fields that show, in order, layout fields among them, page fields not. */
    fields : string[];
}

/** Which pages and fields show for these answers. Only what shows is checked, sent and kept. */
export function visible( form: FormDefinition, answers: FormAnswers ): FormVisible {
    return visibleOf( new Reader( form, answers ) );
}

function visibleOf( reader: Reader ): FormVisible {
    const pages = reader.layout.pages;
    const path: string[] = [];
    const first = pages.findIndex( ( page ) => ! page.field || reader.shown( page.id ) );
    let at: string | null = first < 0 ? null : pages[ first ].id;
    while ( at !== null && ! path.includes( at ) && path.length < pages.length ) {
        path.push( at );
        at = nextOf( reader, at );
    }
    const fields: string[] = [];
    for ( const page of pages ) {
        if ( ! path.includes( page.id ) ) continue;
        for ( const field of page.fields ) if ( reader.shown( field.id ) && ! fields.includes( field.id ) ) fields.push( field.id );
    }
    return { pages: path, fields };
}

// ─── ANSWERS ───────────────────────────────────────────────────────────

const PATTERN_UNSAFE = [
    /\(\?<[=!]/,                                     // lookbehind
    /\(\?<[a-z]/i, /\(\?P/, /\\k</,                  // named groups
    /\\[1-9]/,                                       // back references
];

/**
 * Whether a pattern has a repeated group with a quantifier or an alternation anywhere inside it, as `(a+)+`, `((a*))*`
 * or `(a|aa)+`, which can take seconds on an answer of a few dozen characters. Character classes are passed over.
 */
function slowPattern( pattern: string ): boolean {
    const opens: number[] = [];
    // Where each quantifier or bar is, outside classes.
    const marks: number[] = [];
    for ( let i = 0; i < pattern.length; i++ ) {
        const c = pattern[ i ];
        if ( c === '\\' ) { i++; continue; }
        if ( c === '[' ) {
            for ( i++; i < pattern.length && pattern[ i ] !== ']'; i++ ) if ( pattern[ i ] === '\\' ) i++;
            continue;
        }
        if ( c === '(' ) { opens.push( i ); continue; }
        if ( c === '+' || c === '*' || c === '{' || c === '|' ) { marks.push( i ); continue; }
        if ( c === ')' ) {
            const open = opens.pop();
            const next = pattern[ i + 1 ];
            if ( open !== undefined && ( next === '+' || next === '*' || next === '{' ) && marks.some( ( at ) => at > open && at < i ) ) return true;
        }
    }
    return false;
}

/**
 * A pattern of one's own as a whole-answer test, or null when it is refused: too long, not portable (lookbehind, named
 * groups, back references), slow (a repeated group with a quantifier or a bar inside), or broken.
 */
export function patternOf( pattern: unknown ): RegExp | null {
    if ( typeof pattern !== 'string' || pattern === '' || lengthOf( pattern ) > LIMITS.pattern ) return null;
    if ( PATTERN_UNSAFE.some( ( unsafe ) => unsafe.test( pattern ) ) || slowPattern( pattern ) ) return null;
    try {
        return new RegExp( '^(?:' + pattern + ')$', 'u' );
    } catch {
        return null;
    }
}

const SHAPES: Record<string, RegExp> = {
    letters: /^[\p{L}\p{M}\s'’.-]+$/u,
    digits: /^[0-9]+$/,
    postcode: /^[A-Za-z0-9](?:[A-Za-z0-9 -]{0,8}[A-Za-z0-9])?$/,
};

const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/u;
const WEBSITE = /^(https?:\/\/)?[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+(:\d{1,5})?([/?#]\S*)?$/u;
const PHONE = /^\+?[0-9 ().-]+$/;

/** Whether text is a date of the calendar, YYYY-MM-DD. */
export const validDate = ( s: string ): boolean => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec( s );
    if ( ! m ) return false;
    const y = +m[ 1 ], mo = +m[ 2 ], d = +m[ 3 ];
    if ( mo < 1 || mo > 12 || d < 1 ) return false;
    const days = [ 31, ( y % 4 === 0 && y % 100 !== 0 ) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31 ][ mo - 1 ];
    return d <= days;
};

const validTime = ( s: string ) => /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test( s );

const minOf = ( field: FormField ) => numberOf( field.checks?.min ?? null );
const maxOf = ( field: FormField ) => numberOf( field.checks?.max ?? null );
const wholeIn = ( n: number | null, from: number, to: number ) => n !== null && Number.isInteger( n ) && n >= from && n <= to;

/** Whether a field takes an answer Other: `one` and `checkboxes` alone, with `other` on. */
const otherTaken = ( field: FormField ) => field.other === true && ( field.kind === 'one' || field.kind === 'checkboxes' );

function checkText( field: FormField, value: unknown ): AnswerError | null {
    if ( typeof value !== 'string' && typeof value !== 'number' ) return 'invalid';
    const text = String( value ).trim();
    const length = lengthOf( text );
    const min = minOf( field ), max = maxOf( field );
    const most = field.kind === 'paragraph' ? LIMITS.paragraph : LIMITS.text;
    if ( min !== null && length < min ) return 'too_short';
    if ( length > ( max !== null ? Math.min( max, most ) : most ) ) return 'too_long';
    const shape = field.checks?.shape ?? '';
    if ( shape === 'custom' ) {
        const pattern = patternOf( field.checks?.pattern );
        if ( pattern && ( length > LIMITS.patternInput || ! pattern.test( text ) ) ) return 'pattern';
    } else if ( own( SHAPES, shape ) && ! SHAPES[ shape ].test( text ) ) {
        return shape as AnswerError;
    }
    return null;
}

/**
 * What is wrong with one answer of a field, as an error key (ANSWER_ERRORS), or null when it is taken. The field is
 * taken to show: hidden fields are not checked (checkAnswers() asks visible()).
 */
export function checkAnswer( field: FormField, value: unknown ): AnswerError | null {
    const kind = field.kind;
    if ( LAYOUT_KINDS.includes( kind ) || kind === 'hidden' ) return null;
    const empty = kind === 'name' && field.parts === 2 && field.required
        ? ! isObject( value ) || isEmpty( value.first ) || isEmpty( value.last )
        : kind === 'address' && field.required
            ? ! isObject( value ) || isEmpty( value.line ) || isEmpty( value.city ) || isEmpty( value.country )
            : isEmpty( value );
    if ( empty ) return field.required ? 'required' : null;
    if ( ! ( KINDS as readonly string[] ).includes( kind ) ) return null;

    switch ( kind ) {
        case 'text':
        case 'paragraph':
            return checkText( field, value );
        case 'email': {
            if ( typeof value !== 'string' ) return 'invalid';
            const text = value.trim();
            return lengthOf( text ) > LIMITS.email || ! EMAIL.test( text ) ? 'email' : null;
        }
        case 'phone': {
            if ( typeof value !== 'string' ) return 'invalid';
            const text = value.trim();
            const digits = text.replace( /[^0-9]/g, '' ).length;
            return ! PHONE.test( text ) || digits < 6 || digits > 15 ? 'phone' : null;
        }
        case 'website': {
            if ( typeof value !== 'string' ) return 'invalid';
            const text = value.trim();
            return text.length > 2000 || ! WEBSITE.test( text ) ? 'website' : null;
        }
        case 'number': {
            const n = numberOf( value );
            if ( n === null ) return 'number';
            const min = minOf( field ), max = maxOf( field );
            if ( min !== null && n < min ) return 'too_low';
            if ( max !== null && n > max ) return 'too_high';
            return null;
        }
        case 'date':
            return typeof value === 'string' && validDate( value.trim() ) ? null : 'date';
        case 'time':
            return typeof value === 'string' && validTime( value.trim() ) ? null : 'time';
        case 'dropdown':
        case 'one': {
            if ( typeof value !== 'string' && typeof value !== 'number' ) return 'invalid';
            const options = field.options ?? [];
            if ( ! options.length || options.some( ( option ) => option.value === String( value ) ) ) return null;
            if ( ! otherTaken( field ) ) return 'option';
            return lengthOf( String( value ).trim() ) > LIMITS.other ? 'too_long' : null;
        }
        case 'checkboxes':
        case 'many': {
            if ( ! Array.isArray( value ) ) return 'invalid';
            const picked = value.filter( ( item ) => ! isEmpty( item ) );
            const options = field.options ?? [];
            if ( picked.some( ( item ) => typeof item !== 'string' && typeof item !== 'number' ) ) return 'option';
            const others = options.length > 0 ? picked.filter( ( item ) => ! options.some( ( option ) => option.value === String( item ) ) ) : [];
            if ( others.length > ( otherTaken( field ) ? 1 : 0 ) ) return 'option';
            if ( others.some( ( item ) => lengthOf( String( item ).trim() ) > LIMITS.other ) ) return 'too_long';
            const min = minOf( field ), max = maxOf( field );
            if ( min !== null && picked.length < min ) return 'too_few';
            if ( max !== null && picked.length > max ) return 'too_many';
            return null;
        }
        case 'name': {
            if ( typeof value === 'string' ) return lengthOf( value.trim() ) > 200 ? 'too_long' : null;
            if ( ! isObject( value ) ) return 'invalid';
            for ( const part of [ value.first, value.last ] ) {
                if ( part !== undefined && part !== null && typeof part !== 'string' ) return 'invalid';
                if ( typeof part === 'string' && lengthOf( part.trim() ) > 100 ) return 'too_long';
            }
            return null;
        }
        case 'address': {
            if ( ! isObject( value ) ) return 'invalid';
            for ( const part of [ 'line', 'city', 'postcode', 'region', 'country' ] ) {
                const one = value[ part ];
                if ( one !== undefined && one !== null && typeof one !== 'string' ) return 'invalid';
                if ( typeof one === 'string' && lengthOf( one.trim() ) > 200 ) return 'too_long';
            }
            const country = typeof value.country === 'string' ? value.country.trim() : '';
            return country !== '' && ! /^[A-Z]{2}$/.test( country ) ? 'country' : null;
        }
        case 'country':
            return typeof value === 'string' && /^[A-Z]{2}$/.test( value.trim() ) ? null : 'country';
        case 'rating':
            return wholeIn( numberOf( value ), 1, Math.max( 1, Math.min( LIMITS.stars, field.most ?? 5 ) ) ) ? null : 'rating';
        case 'scale':
            return wholeIn( numberOf( value ), field.from ?? 0, field.to ?? 10 ) ? null : 'scale';
        case 'files': {
            if ( ! Array.isArray( value ) ) return 'invalid';
            if ( value.some( ( id ) => ! ( ( typeof id === 'number' && Number.isInteger( id ) && id > 0 ) || ( typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test( id ) ) ) ) ) return 'files';
            return value.length > ( field.checks?.most ?? 5 ) ? 'files_most' : null;
        }
        case 'consent':
            return value === true || ( isObject( value ) && value.agreed === true ) ? null : 'invalid';
        default:
            return null;
    }
}

/** The errors of the answers, by field id, for the fields that show (of one page with `pageId`). */
export function checkAnswers( form: FormDefinition, answers: FormAnswers, pageId?: string ): Record<string, AnswerError> {
    const reader = new Reader( form, answers );
    const errors: Record<string, AnswerError> = {};
    for ( const id of visibleOf( reader ).fields ) {
        if ( pageId !== undefined && reader.layout.pageOf.get( id ) !== pageId ) continue;
        const error = checkAnswer( reader.layout.byId.get( id )!, own( answers, id ) ? answers[ id ] : undefined );
        if ( error ) errors[ id ] = error;
    }
    return errors;
}

/** The answers as a sending carries them and an entry keeps them: only the fields that show, none of the layout. */
export function sentAnswers( form: FormDefinition, answers: FormAnswers ): FormAnswers {
    const reader = new Reader( form, answers );
    const out: FormAnswers = {};
    for ( const id of visibleOf( reader ).fields ) {
        if ( LAYOUT_KINDS.includes( reader.layout.byId.get( id )!.kind ) ) continue;
        if ( own( answers, id ) && answers[ id ] !== undefined ) out[ id ] = answers[ id ];
    }
    return out;
}

// ─── THE DEFINITION ────────────────────────────────────────────────────

/** A problem of a definition: what it is, and the field, page, rule or email it is on. */
export interface DefinitionProblem {
    code    : DefinitionError | DefinitionWarning;
    field?  : string;
    /** The field a condition reads that is not there, the page a jump names, the id given twice. */
    reads?  : string;
    rule?   : string;
}

const FIELD_ID = /^[a-z0-9_-]{1,64}$/;
const FORM_KEY = /^[a-z0-9-]{1,64}$/;

function testsOf( condition: FormCondition | null | undefined, depth = 0 ): FormTest[] {
    if ( ! condition || ! isObject( condition ) || depth > LIMITS.conditionDepth ) return [];
    const items = Array.isArray( condition.all ) ? condition.all : Array.isArray( condition.any ) ? condition.any : [];
    return items.flatMap( ( item ) => ( isObject( item ) && ( 'all' in item || 'any' in item ) ? testsOf( item as FormCondition, depth + 1 ) : isObject( item ) ? [ item as unknown as FormTest ] : [] ) );
}

/**
 * What a definition gets wrong before it is saved: `errors` stop the save (a condition on a field that is not there, a
 * ticket with no email field, two fields with one id, an empty page, a jump to a page that is not there, and the
 * limits), `warnings` do not (an owner's kind the part does not know, a field without a label, a jump backwards). Each
 * with the field it is on, field by field in order, then the pages, the email, the rules and the emails of the team.
 * `kinds` are the owner's kinds, which raise no warning.
 */
export function checkDefinition( form: FormDefinition, kinds: readonly string[] = [] ): { errors: DefinitionProblem[]; warnings: DefinitionProblem[] } {
    const errors: DefinitionProblem[] = [];
    const warnings: DefinitionProblem[] = [];
    const fields = Array.isArray( form.fields ) ? form.fields : [];
    const layout = layoutOf( form );
    const known = [ ...KINDS, ...kinds ] as string[];

    if ( typeof form.key === 'string' && ! FORM_KEY.test( form.key ) ) errors.push( { code: 'form_key' } );
    if ( fields.length > LIMITS.fields ) errors.push( { code: 'fields_most' } );

    const conditionOf = ( condition: FormCondition | null | undefined, where: Omit<DefinitionProblem, 'code'>, self?: string ) => {
        for ( const test of testsOf( condition ) ) {
            if ( typeof test.field !== 'string' || ! layout.byId.has( test.field.split( '.' )[ 0 ] ) ) errors.push( { code: 'condition_field', ...where, reads: String( test.field ?? '' ) } );
            else if ( self !== undefined && test.field.split( '.' )[ 0 ] === self ) errors.push( { code: 'condition_loop', ...where, reads: test.field } );
            if ( ! ( TESTS as readonly string[] ).includes( test.test ) ) warnings.push( { code: 'condition_test', ...where, reads: String( test.field ?? '' ) } );
        }
    };
    const pageIds = layout.pages.map( ( page ) => page.id );
    const seen = new Set<string>();

    for ( const field of fields ) {
        const id = field?.id;
        if ( typeof id !== 'string' || ! FIELD_ID.test( id ) ) { errors.push( { code: 'field_id', field: String( id ?? '' ) } ); continue; }
        if ( seen.has( id ) ) errors.push( { code: 'field_twice', field: id, reads: id } );
        seen.add( id );
        if ( ! known.includes( field.kind ) ) warnings.push( { code: 'kind', field: id } );
        if ( ! LAYOUT_KINDS.includes( field.kind ) && field.kind !== 'hidden' && field.kind !== 'consent' && ( field.label ?? '' ).trim() === '' ) {
            warnings.push( { code: 'no_label', field: id } );
        }
        conditionOf( field.show, { field: id }, id );

        if ( [ ...CHOICE_KINDS, ...LIST_KINDS ].includes( field.kind ) ) {
            const options = Array.isArray( field.options ) ? field.options : [];
            if ( options.length === 0 ) errors.push( { code: 'options_none', field: id } );
            if ( options.length > LIMITS.options ) errors.push( { code: 'options_most', field: id } );
            const values = new Set<string>();
            for ( const option of options ) {
                if ( values.has( option?.value ) ) errors.push( { code: 'option_twice', field: id, reads: option.value } );
                values.add( option?.value );
            }
        }
        if ( field.checks?.shape === 'custom' && ! patternOf( field.checks.pattern ) ) errors.push( { code: 'pattern', field: id } );
        const min = numberOf( field.checks?.min ?? null ), max = numberOf( field.checks?.max ?? null );
        if ( min !== null && max !== null && min > max ) errors.push( { code: 'range', field: id } );
        if ( field.kind === 'scale' && ( field.from ?? 0 ) >= ( field.to ?? 10 ) ) errors.push( { code: 'range', field: id } );
        if ( field.kind === 'page' ) {
            for ( const rule of field.next ?? [] ) {
                const to = pageIds.indexOf( rule?.to );
                if ( to < 0 ) errors.push( { code: 'jump_missing', field: id, reads: String( rule?.to ?? '' ) } );
                else if ( to <= pageIds.indexOf( id ) ) warnings.push( { code: 'jump_back', field: id, reads: rule.to } );
                conditionOf( rule?.when, { field: id } );
            }
        }
    }

    for ( const page of layout.pages ) {
        if ( page.field === null && page.fields.length === 0 ) continue;
        if ( ! page.fields.some( ( field ) => ! LAYOUT_KINDS.includes( field.kind ) ) ) errors.push( { code: 'page_empty', field: page.id } );
    }

    if ( ( form.becomes?.as ?? 'ticket' ) === 'ticket' && ! fields.some( ( field ) => field?.kind === 'email' ) ) errors.push( { code: 'no_email' } );

    for ( const rule of form.rules ?? [] ) conditionOf( rule?.when, { rule: String( rule?.id ?? '' ) } );
    ( form.emails?.team ?? [] ).forEach( ( team, index ) => conditionOf( team?.when, { rule: 'email-' + index } ) );

    return { errors, warnings };
}
