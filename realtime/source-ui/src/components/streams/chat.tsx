import {createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode} from "react";
import {__, _n, _nx, _x, sprintf} from "./i18n.ts";
import {CHAT_MAX, type Banned, type ChatMessage, type Person} from "@wordplus/realtime-client/streams";
import {useClient, useStream} from "./context.tsx";
import {useConfirm} from "./dialog.tsx";
import {Icon, type IconName} from "./icons.tsx";
import {MenuButton, MenuChoice, MenuHeading, MenuItem} from "./menu.tsx";
import {pageUrl, usePlayer, useNow} from "./player.tsx";
import {sharedEmoji, sharedPickers, type SharedEmoji, type SharedPickers} from "../../inc/shared-page.ts";
import {EmojiField, type EmojiFieldHandle} from "./emoji-field.tsx";
import {clock, pageLocale} from "./format.ts";

// A touch screen first, a phone's or a tablet's, whose keyboard has emoji of its own: the media query, not the browser's
// name, which would bring a table of them into the streams' script (10 KB).
const touchFirst = () : boolean => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia( '(hover: none) and (pointer: coarse)' ).matches;

// The chat beside the stream: messages with who sent them and when, links that open safely, the ones
// that mention you standing out; "New messages" when scrolled up; emoji, the length left near the
// limit, slow mode's wait; who is here; and for moderators, a menu on each message and person, and the chat's
// settings.

const SLOW_CHOICES = [ 0, 5, 10, 30, 60 ];
// How long a moderator mutes someone in the chat: a minute, ten, an hour, a day (the cloud's longest).
const TIMEOUTS = [ 60, 600, 3600, 86400 ];
// How often the list of who is here is asked for again while it shows.
const PEOPLE_EVERY_MS = 10_000;
// The length left shows once a message is this close to the limit.
const COUNT_FROM = 50;
// Following new messages while the reader is this close to the bottom.
const PINNED_PX = 40;

const EMOJI = [
    '😀', '😂', '🤣', '😊', '😍', '🥰', '😎', '🤩', '🤔', '😮', '😢', '😭', '😡', '🥳', '😴', '🙃',
    '👍', '👎', '👏', '🙌', '🙏', '💪', '👋', '🤝', '✌️', '🤞', '👀', '🫶',
    '❤️', '🧡', '💛', '💚', '💙', '💜', '🔥', '✨', '🎉', '🎊', '💯', '✅', '❓', '❗', '⭐', '🚀', '🎵', '☕'
];

// Chat ids are Redis stream ids, "<ms>-<seq>".
function after( a : string, b : string ) : boolean {
    const [ am = 0, as = 0 ] = a.split( '-' ).map( Number );
    const [ bm = 0, bs = 0 ] = b.split( '-' ).map( Number );
    return am !== bm ? am > bm : as > bs;
}

const LINK = /\bhttps?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]}]/gi;

// A piece of text with its emoji as the site's set draws them, once its index has loaded (useEmojiImages).
function withEmoji( text : string, emoji : SharedEmoji | null, key : string ) : ReactNode[] {
    if( ! emoji || ! emoji.has( text ) ) return [ text ];

    return emoji.split( text ).map( ( part, i ) => typeof part === 'string'
        ? part
        : <img key={ key + '-' + i } className="wplus-live-stream-emoji-image" src={ part.src } alt={ part.emoji } draggable={ false } /> );
}

// The site's emoji set, once a text among these has an emoji and the set's index has loaded; null meanwhile, and
// where the site draws the device's own.
function useEmojiImages( texts : string[] ) : SharedEmoji | null {
    const emoji = sharedEmoji();
    const [ ready, setReady ] = useState( false );
    const wanted = emoji !== null && ! ready && texts.some( ( text ) => emoji.has( text ) );

    useEffect( () => {
        if( ! wanted || ! emoji ) return;
        let current = true;
        void emoji.ready().then( ( ok ) => {
            if( current && ok ) setReady( true );
        } );
        return () => {
            current = false;
        };
    }, [ wanted, emoji ] );

    return ready ? emoji : null;
}

// The message's text, its web addresses as links, and its emoji drawn in the site's set where it has one. Only http
// and https become links; the rest stays text.
export function linkify( text : string, emoji : SharedEmoji | null = null ) : ReactNode[] {
    const parts : ReactNode[] = [];
    let at = 0;

    for( const match of text.matchAll( LINK ) ){
        const start = match.index ?? 0;
        let href : string | null = null;
        try {
            const url = new URL( match[0] );
            if( url.protocol === 'http:' || url.protocol === 'https:' ) href = url.href;
        } catch ( e ) {
        }
        if( href === null ) continue;

        if( start > at ) parts.push( ...withEmoji( text.slice( at, start ), emoji, 't' + at ) );
        parts.push( <a key={ start } href={ href } target="_blank" rel="nofollow ugc noopener noreferrer">{ match[0] }</a> );
        at = start + match[0].length;
    }

    if( at < text.length ) parts.push( ...withEmoji( text.slice( at ), emoji, 't' + at ) );
    return parts;
}

const escapeRegExp = ( s : string ) => s.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' );

// The login page, coming back to the stream after: WordPress's redirect_to, unless the page set one.
export function backTo( loginUrl : string | undefined, page : string ) : string | undefined {
    if( ! loginUrl ) return undefined;

    try {
        const url = new URL( loginUrl, window.location.href );
        if( ! url.searchParams.has( 'redirect_to' ) ) url.searchParams.set( 'redirect_to', page );
        return url.href;
    } catch ( e ) {
        return loginUrl;
    }
}

// Whether the text names you with an @.
export function mentions( text : string, name : string | undefined ) : boolean {
    if( ! name ) return false;
    return new RegExp( '(^|[^\\p{L}\\p{N}_])@' + escapeRegExp( name ) + '(?![\\p{L}\\p{N}_])', 'iu' ).test( text );
}

// Someone's face: their avatar, or without one, their initials on a colour of their own.
function Avatar( props : { who : { id : string, name : string, avatar : string | null } } ){
    const from = props.who;
    if( from.avatar ) return <img className="wplus-live-stream-message__avatar" src={ from.avatar } alt="" loading="lazy" />;

    let hash = 0;
    for( const c of from.id ) hash = ( hash * 31 + c.charCodeAt( 0 ) ) | 0;
    const letters = from.name.split( /\s+/ ).filter( Boolean ).slice( 0, 2 ).map( ( w ) => w[0]?.toUpperCase() ).join( '' );

    return (
        <span className="wplus-live-stream-message__avatar wplus-live-stream-message__avatar--initials" style={ { background: 'hsl(' + ( Math.abs( hash ) % 360 ) + ' 45% 46%)' } } aria-hidden="true">
            { letters || '?' }
        </span>
    );
}

function time( at : number ) : { short : string, full : string } {
    try {
        return {
            short: new Intl.DateTimeFormat( pageLocale(), { hour: 'numeric', minute: '2-digit' } ).format( at ),
            full: new Intl.DateTimeFormat( pageLocale(), { dateStyle: 'medium', timeStyle: 'medium' } ).format( at )
        };
    } catch ( e ) {
        const d = new Date( at );
        return { short: d.toLocaleTimeString(), full: d.toLocaleString() };
    }
}

function RoleBadge( props : { role : ChatMessage['from']['role'] } ){
    if( props.role === 'host' ) return <span className="wplus-live-stream-role wplus-live-stream-role--host">{ _x( 'Host', 'a role in chat', 'wordplus-live-stream' ) }</span>;
    if( props.role === 'guest' ) return <span className="wplus-live-stream-role wplus-live-stream-role--guest">{ _x( 'Guest', 'a role in chat', 'wordplus-live-stream' ) }</span>;
    return null;
}

function Message( props : { message : ChatMessage, canModerate : boolean, self : boolean, mentioned : boolean, pinned : boolean, emoji : SharedEmoji | null } ){
    const client = useClient();
    const confirm = useConfirm();
    const { message } = props;
    const when = time( message.at );
    const canBan = ! props.self && message.from.role !== 'host';

    return (
        <li className={ 'wplus-live-stream-message' + ( message.from.role === 'host' ? ' wplus-live-stream-message--host' : '' ) + ( props.mentioned ? ' wplus-live-stream-message--mention' : '' ) }>
            <Avatar who={ message.from } />
            <div className="wplus-live-stream-message__body">
                <span className="wplus-live-stream-message__name">{ message.from.name }</span>
                <RoleBadge role={ message.from.role } />
                <time className="wplus-live-stream-message__time" dateTime={ new Date( message.at ).toISOString() } data-wplus-live-stream-tip={ when.full }>{ when.short }</time>
                <span className="wplus-live-stream-message__text">{ linkify( message.text, props.emoji ) }</span>
            </div>
            { props.canModerate && (
                <MenuButton icon="more" label={ sprintf( _x( 'Moderate the message of %s', 'a name in chat', 'wordplus-live-stream' ), message.from.name ) } className="wplus-live-stream-message__actions" placement="down">
                    { ( close ) => (
                        <>
                            <MenuItem icon="pin" onSelect={ () => { close(); void ( props.pinned ? client.unpin() : client.pin( message.id ) ); } }>
                                { props.pinned ? __( 'Unpin message', 'wordplus-live-stream' ) : __( 'Pin message', 'wordplus-live-stream' ) }
                            </MenuItem>
                            <MenuItem icon="close" onSelect={ () => { close(); void client.deleteMessage( message.id ); } }>
                                { __( 'Delete message', 'wordplus-live-stream' ) }
                            </MenuItem>
                            { canBan && <ModerateItems who={ message.from } close={ close } confirm={ confirm } /> }
                        </>
                    ) }
                </MenuButton>
            ) }
        </li>
    );
}

function muteFor( seconds : number ) : string {
    if( seconds === 3600 ) return __( 'Mute for an hour', 'wordplus-live-stream' );
    if( seconds === 86400 ) return __( 'Mute for a day', 'wordplus-live-stream' );
    return sprintf( _nx( 'Mute for %d minute', 'Mute for %d minutes', seconds / 60, 'kept from writing in the chat', 'wordplus-live-stream' ), seconds / 60 );
}

// What a moderator does to someone, from a message of theirs or the list of who is here: mute them in the chat for a
// while or let them write again, put them out of the stream for now, or ban them from it. `done` follows each.
function ModerateItems( props : {
    who : { id : string, name : string, avatar : string | null },
    close : () => void,
    confirm : ReturnType<typeof useConfirm>,
    mutedUntil? : number | null,
    done? : () => void
} ){
    const client = useClient();
    const { who, close } = props;
    const then = ( work : Promise<unknown> ) => { void work.then( () => props.done?.() ); };

    return (
        <>
            { props.mutedUntil ? (
                <MenuItem icon="chat" onSelect={ () => { close(); then( client.liftTimeout( who.id ) ); } }>
                    { __( 'Unmute', 'wordplus-live-stream' ) }
                </MenuItem>
            ) : TIMEOUTS.map( ( seconds ) => (
                <MenuItem key={ seconds } icon="clock" onSelect={ () => { close(); then( client.timeOut( who.id, seconds ) ); } }>
                    { muteFor( seconds ) }
                </MenuItem>
            ) ) }
            <MenuItem icon="arrow-left" onSelect={ async () => {
                close();
                const yes = await props.confirm( {
                    title: sprintf( _x( 'Remove %s from this stream?', 'a name in chat', 'wordplus-live-stream' ), who.name ),
                    message: __( 'They leave the stream now. They can join it again.', 'wordplus-live-stream' ),
                    confirm: __( 'Remove', 'wordplus-live-stream' )
                } );
                if( yes ) then( client.kick( who.id ) );
            } }>
                { __( 'Remove from the stream', 'wordplus-live-stream' ) }
            </MenuItem>
            <MenuItem icon="alert" danger onSelect={ async () => {
                close();
                const yes = await props.confirm( {
                    title: sprintf( _x( 'Ban %s from this stream?', 'a name in chat', 'wordplus-live-stream' ), who.name ),
                    message: __( 'They leave the stream and cannot come back to it or write in its chat, until a moderator lets them back.', 'wordplus-live-stream' ),
                    confirm: __( 'Ban', 'wordplus-live-stream' ),
                    danger: true
                } );
                if( yes ) then( client.ban( who.id, { name: who.name, avatar: who.avatar } ) );
            } }>
                { __( 'Ban from this stream', 'wordplus-live-stream' ) }
            </MenuItem>
        </>
    );
}

// Someone anonymous in the list, as the host reads them: a guest of the site's chat by their name, with a word saying
// what they are, and a visitor nobody knows as "Visitor" with the end of their identity, which tells two apart and
// stays theirs while they watch.
function visitorName( person : Person ) : string {
    return sprintf( _x( 'Visitor %s', 'someone watching nobody knows, then a short code telling them apart', 'wordplus-live-stream' ), person.identity.slice( -4 ).toUpperCase() );
}

// Who is here: the signed-in people watching or on the stream, with their names and avatars, and how many visitors
// besides; for a moderator, a menu on each, and the banned, each with a way back. Asked for again while it shows.
// A moderator asks for everyone: from a cloud that keeps them, the chat's guests and the visitors are listed after the
// signed-in, one by one, and only those past the cloud's list are counted. A cloud before them answers as before.
// `empty`: what shows while nobody is listed or counted (the studio's Viewers tab); nothing without it.
export function People( props : { empty? : ReactNode } = {} ){
    const client = useClient();
    const { you } = useStream();
    const confirm = useConfirm();
    const mod = Boolean( you?.mod );
    const [ people, setPeople ] = useState<Person[] | null>( null );
    const [ watching, setWatching ] = useState( 0 );
    const [ banned, setBanned ] = useState<Banned[]>( [] );
    const [ failed, setFailed ] = useState( false );

    const load = useCallback( async () => {
        const [ here, bans ] = await Promise.all( [ client.people( { everyone: mod } ), mod ? client.bans() : Promise.resolve( null ) ] );
        if( here.ok ){
            setPeople( here.people ?? [] );
            setWatching( here.watching ?? 0 );
            setFailed( false );
        } else {
            setFailed( true );
        }
        if( bans?.ok ) setBanned( bans.bans ?? [] );
    }, [ client, mod ] );

    useEffect( () => {
        void load();
        const every = setInterval( () => void load(), PEOPLE_EVERY_MS );
        return () => clearInterval( every );
    }, [ load ] );

    // Those watching the list leaves out: every visitor from a cloud that lists only the signed-in, and from one that lists
    // everyone, those past its list's length.
    const listed = ( people ?? [] ).filter( ( p ) => p.role === 'viewer' ).length;
    const rest = Math.max( 0, watching - listed );
    const everyone = ( people ?? [] ).some( ( p ) => p.kind !== undefined );

    return (
        <div className="wplus-live-stream-people">
            <h4 className="wplus-live-stream-people__heading">{ __( 'Who is here', 'wordplus-live-stream' ) }</h4>
            { people === null ? (
                <p className="wplus-live-stream-chat__note">{ failed ? __( 'Who is here cannot be shown right now', 'wordplus-live-stream' ) : __( 'Loading…', 'wordplus-live-stream' ) }</p>
            ) : (
                <ul className="wplus-live-stream-people__list" aria-label={ __( 'Who is here', 'wordplus-live-stream' ) }>
                    { people.map( ( person ) => {
                        const name = person.kind === 'visitor' ? visitorName( person ) : person.name;
                        return (
                            <li key={ person.identity } className={ 'wplus-live-stream-person' + ( person.kind && person.kind !== 'member' ? ' wplus-live-stream-person--' + person.kind.replace( '_', '-' ) : '' ) }>
                                <Avatar who={ { id: person.identity, name: person.kind === 'visitor' ? '' : name, avatar: person.avatar } } />
                                <span className="wplus-live-stream-person__name">{ name }</span>
                                <RoleBadge role={ person.role } />
                                { person.kind === 'chat_guest' && (
                                    <span className="wplus-live-stream-person__kind">{ _x( 'Chat guest', 'someone watching who is not a member of the site but gave its chat a name', 'wordplus-live-stream' ) }</span>
                                ) }
                                { person.timeoutUntil ? <span className="wplus-live-stream-person__muted" data-wplus-live-stream-tip={ __( 'Muted in the chat', 'wordplus-live-stream' ) }><Icon name="clock" /></span> : null }
                                { /* Moderated by their account: someone anonymous is someone new at their next visit, so a ban or a
                                     timeout would not hold. */ }
                                { mod && person.identity.startsWith( 'u:' ) && person.identity !== you?.identity && person.role !== 'host' && (
                                    <MenuButton icon="more" label={ sprintf( _x( 'Moderate %s', 'a name in chat', 'wordplus-live-stream' ), person.name ) } className="wplus-live-stream-person__actions" placement="down" align="end">
                                        { ( close ) => (
                                            <ModerateItems who={ { id: person.identity, name: person.name, avatar: person.avatar } } mutedUntil={ person.timeoutUntil ?? null } close={ close } confirm={ confirm } done={ () => void load() } />
                                        ) }
                                    </MenuButton>
                                ) }
                            </li>
                        );
                    } ) }
                </ul>
            ) }
            { people !== null && rest > 0 && (
                <p className="wplus-live-stream-people__more">
                    { everyone
                        ? sprintf( _n( 'and %d more', 'and %d more', rest, 'wordplus-live-stream' ), rest )
                        : people.length > 0
                            ? sprintf( _n( 'and %d visitor', 'and %d visitors', rest, 'wordplus-live-stream' ), rest )
                            : sprintf( _n( '%d visitor', '%d visitors', rest, 'wordplus-live-stream' ), rest ) }
                </p>
            ) }
            { people !== null && people.every( ( p ) => p.identity === you?.identity ) && rest === 0 && props.empty }
            { mod && banned.length > 0 && (
                <>
                    <h4 className="wplus-live-stream-people__heading">{ __( 'Banned', 'wordplus-live-stream' ) }</h4>
                    <ul className="wplus-live-stream-people__list" aria-label={ __( 'Banned', 'wordplus-live-stream' ) }>
                        { banned.map( ( b ) => (
                            <li key={ b.identity } className="wplus-live-stream-person wplus-live-stream-person--banned">
                                <Avatar who={ { id: b.identity, name: b.name || '?', avatar: b.avatar } } />
                                <span className="wplus-live-stream-person__name">{ b.name || __( 'Someone', 'wordplus-live-stream' ) }</span>
                                <button type="button" className="wplus-live-stream-button wplus-live-stream-button--small" onClick={ () => void client.unban( b.identity ).then( () => load() ) }>
                                    { __( 'Let back', 'wordplus-live-stream' ) }
                                </button>
                            </li>
                        ) ) }
                    </ul>
                </>
            ) }
        </div>
    );
}

// Why a message wasn't sent.
function sendError( code : string ) : string {
    switch( code ){
        case 'slow':
            return __( 'Wait a moment before sending again', 'wordplus-live-stream' );
        case 'too_long':
            return __( 'That message is too long', 'wordplus-live-stream' );
        case 'ended':
            return __( 'The stream has ended', 'wordplus-live-stream' );
        case 'not_live':
            return __( 'The chat opens when the stream goes live', 'wordplus-live-stream' );
        case 'links':
            return __( 'Only moderators can post links here', 'wordplus-live-stream' );
        case 'banned':
            return __( 'You cannot write in this chat', 'wordplus-live-stream' );
        case 'timeout':
            return __( 'A moderator timed you out for a while', 'wordplus-live-stream' );
        default:
            return __( 'Something went wrong', 'wordplus-live-stream' );
    }
}

// The emoji: the picker every WordPlus plugin on the page shares, with search, the ones used lately and skin
// tones; or a few of the most used, where the page has no such picker or it can't load.
// `label` and `icon` name the button where it isn't the chat's (a viewer's other reactions, Appearance.anyEmoji).
export function EmojiPicker( props : { onPick : ( emoji : string ) => void, label? : string, icon? : IconName, className? : string } ){
    const [ failed, setFailed ] = useState( false );
    const pickers = failed ? null : sharedPickers();

    return pickers
        ? <SharedEmojiPicker pickers={ pickers } onPick={ props.onPick } onFail={ () => setFailed( true ) } label={ props.label } icon={ props.icon } className={ props.className } />
        : <OwnEmojiPicker onPick={ props.onPick } label={ props.label } icon={ props.icon } className={ props.className } />;
}

// Whether it is dark where the button is: over the picture, the controls' (the bar's Reactions) and a chat laid over
// it, which are dark whatever the theme, a light picker standing out on the picture in the full screen; elsewhere the
// dark theme, or the visitor's system's with `auto`. A chat beside the picture keeps the theme's.
function darkAt( el : HTMLElement ) : boolean {
    const theme = el.closest( '.wplus-live-stream-theme' );
    if( el.closest( '.wplus-live-stream-stage' ) ) return true;
    if( theme?.classList.contains( 'wplus-live-stream-theme--chat-on-picture' ) && el.closest( '.wplus-live-stream-app__side' ) ) return true;
    if( theme?.classList.contains( 'wplus-live-stream-theme--dark' ) ) return true;
    return Boolean( theme?.classList.contains( 'wplus-live-stream-theme--auto' ) && globalThis.matchMedia?.( '(prefers-color-scheme: dark)' ).matches );
}

// The site's accent where the button is, as the picker takes its colours: `r, g, b`. The theme root's own style
// holds the site's, where the computed one isn't there (a test's DOM).
function accentAt( el : HTMLElement ) : string | null {
    const hex = ( getComputedStyle( el ).getPropertyValue( '--wplus-live-stream-accent' )
        || el.closest<HTMLElement>( '.wplus-live-stream-theme' )?.style.getPropertyValue( '--wplus-live-stream-accent' ) || '' ).trim();
    return /^#[0-9a-f]{6}$/i.test( hex ) ? [ 1, 3, 5 ].map( ( i ) => parseInt( hex.slice( i, i + 2 ), 16 ) ).join( ', ' ) : null;
}

// The SDK's picker, opened from `anchor` (or closed, where it is open), open for several emoji until a press elsewhere,
// Escape or the component holding it goes. A component that outlives the button opening it holds it where that button
// goes with the press that picks: a menu's, which a press on the picker (not the menu's) closes, and the picker with it
// before the emoji was taken (stage.tsx, FullScreenReactions).
export function useSharedPicker( pickers : SharedPickers | null, onPick : ( emoji : string ) => void, onFail : () => void ){
    const close = useRef<( () => void ) | null>( null );
    const mounted = useRef( true );
    const [ open, setOpen ] = useState( false );
    // The picker stays open for several emoji and keeps the function it opened with: the latest goes through here.
    const pick = useRef( onPick );
    pick.current = onPick;

    useEffect( () => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            close.current?.();
        };
    }, [] );

    const toggle = ( anchor : HTMLElement | null | undefined ) => {
        if( close.current ){
            close.current();
            return;
        }
        if( open || ! anchor || ! pickers ) return;

        setOpen( true );
        const accent = accentAt( anchor );
        pickers.open( {
            anchor,
            emoji: true,
            gifs: false,
            dark: darkAt( anchor ),
            ...( accent ? { style: { '--wplus-picker-accent': accent } } : {} ),
            onInsert: ( emoji ) => pick.current( emoji ),
            onClose: () => {
                close.current = null;
                if( mounted.current ) setOpen( false );
            }
        } ).then( ( done ) => {
            if( mounted.current ) close.current = done;
            else done();
        }, () => {
            if( ! mounted.current ) return;
            setOpen( false );
            onFail();
        } );
    };

    return { open, toggle };
}

function SharedEmojiPicker( props : { pickers : SharedPickers, onPick : ( emoji : string ) => void, onFail : () => void, label? : string, icon? : IconName, className? : string } ){
    const button = useRef<HTMLButtonElement>( null );
    const { open, toggle } = useSharedPicker( props.pickers, props.onPick, props.onFail );
    const label = props.label ?? __( 'Emoji', 'wordplus-live-stream' );

    return (
        <span className="wplus-live-stream-emoji">
            <button
                ref={ button }
                type="button"
                className={ props.className ?? 'wplus-live-stream-icon-button' }
                aria-label={ label }
                aria-haspopup="dialog"
                aria-expanded={ open }
                data-wplus-live-stream-tip={ open ? undefined : label }
                onClick={ () => toggle( button.current ) }
            >
                <Icon name={ props.icon ?? 'smile' } />
            </button>
        </span>
    );
}

function OwnEmojiPicker( props : { onPick : ( emoji : string ) => void, label? : string, icon? : IconName, className? : string } ){
    return (
        <MenuButton icon={ props.icon ?? 'smile' } label={ props.label ?? __( 'Emoji', 'wordplus-live-stream' ) } className={ 'wplus-live-stream-emoji' + ( props.className ? ' ' + props.className : '' ) } placement="up" align="end">
            { ( close ) => (
                <div className="wplus-live-stream-emoji__grid">
                    { EMOJI.map( ( e ) => (
                        <button key={ e } type="button" role="menuitem" className="wplus-live-stream-emoji__item" onClick={ () => { props.onPick( e ); close(); } }>{ e }</button>
                    ) ) }
                </div>
            ) }
        </MenuButton>
    );
}

// For moderators: the chat's settings.
function ChatSettings(){
    const client = useClient();
    const confirm = useConfirm();
    const { slow } = useStream();

    return (
        <MenuButton icon="sliders" label={ __( 'Chat settings', 'wordplus-live-stream' ) } placement="down" align="end">
            { ( close ) => (
                <>
                    <MenuHeading>{ __( 'Slow mode', 'wordplus-live-stream' ) }</MenuHeading>
                    { SLOW_CHOICES.map( ( s ) => (
                        <MenuChoice key={ s } checked={ slow === s } onSelect={ () => { void client.setSlow( s ); close(); } }>
                            { s === 0 ? _x( 'Off', 'slow mode', 'wordplus-live-stream' ) : sprintf( _nx( 'One message every %d second', 'One message every %d seconds', s, 'slow mode: the wait between messages', 'wordplus-live-stream' ), s ) }
                        </MenuChoice>
                    ) ) }
                    <MenuItem icon="close" danger onSelect={ async () => {
                        close();
                        const yes = await confirm( {
                            title: __( 'Clear the chat for everyone?', 'wordplus-live-stream' ),
                            message: __( 'Every message goes, the pinned one too. This cannot be undone.', 'wordplus-live-stream' ),
                            confirm: __( 'Clear', 'wordplus-live-stream' ),
                            danger: true
                        } );
                        if( yes ) void client.clearChat();
                    } }>
                        { __( 'Clear the chat', 'wordplus-live-stream' ) }
                    </MenuItem>
                </>
            ) }
        </MenuButton>
    );
}

// The stream's chat: its Better Messages chat room where that is its chat, the light chat otherwise. `home`: the room
// the page keeps (the chat part's), which the player's full screen borrows.
export function Chat( props : { loginUrl? : string, home? : boolean } ){
    const player = usePlayer();

    if( player.room ) return <BetterMessagesRoom markup={ player.room } home={ props.home } />;

    return player.roomLogin ? <RoomLogin loginUrl={ props.loginUrl } /> : <LightChat loginUrl={ props.loginUrl } />;
}

// In place of a Better Messages room that takes only members, for a visitor: the way to log in and back.
function RoomLogin( props : { loginUrl? : string } ){
    const player = usePlayer();
    const loginUrl = backTo( props.loginUrl ?? player.loginUrl, pageUrl( player.url ) );

    return (
        <section className="wplus-live-stream-chat wplus-live-stream-chat--login" aria-label={ __( 'Chat', 'wordplus-live-stream' ) }>
            <div className="wplus-live-stream-chat__login">
                <span className="wplus-live-stream-chat__login-icon" aria-hidden="true"><Icon name="chat" /></span>
                <p className="wplus-live-stream-chat__login-title">{ __( 'Join the chat', 'wordplus-live-stream' ) }</p>
                <p className="wplus-live-stream-chat__login-text">{ __( 'Log in to chat with everyone watching.', 'wordplus-live-stream' ) }</p>
                { loginUrl && <a className="wplus-live-stream-button wplus-live-stream-button--primary" href={ loginUrl }>{ __( 'Log in to chat', 'wordplus-live-stream' ) }</a> }
            </div>
        </section>
    );
}

// Where a stream in parts keeps its Better Messages room on the page, for the player's full screen to take it in while
// it shows and give it back as it ends: one room, with what was typed in it and where it was read to.
export interface RoomHome {
    current : HTMLElement | null;
}

export const RoomHomeContext = createContext<RoomHome | null>( null );

// Better Messages draws its rooms light or dark by a class of the page's body alone (wplus-messages-dark, and
// wplus-messages-light against the system's choice): dark while a room is in the player's full screen, which is dark, and
// the page's own classes back by the function returned.
function darkRooms( body : HTMLElement ) : () => void {
    const had = { dark: body.classList.contains( 'wplus-messages-dark' ), light: body.classList.contains( 'wplus-messages-light' ) };
    body.classList.add( 'wplus-messages-dark' );
    body.classList.remove( 'wplus-messages-light' );
    return () => {
        body.classList.toggle( 'wplus-messages-dark', had.dark );
        body.classList.toggle( 'wplus-messages-light', had.light );
    };
}

// What the stream's own Better Messages room carries wherever Better Messages takes it, a phone's room opened over the
// whole page outside the stream's parts too, so that the stream draws nothing of its own into it there either.
export const ROOM_ATTRIBUTE = 'data-wplus-live-stream-room';

// A Better Messages chat room in the chat's place: Better Messages' own placeholder for it, put in an element React
// leaves alone. Better Messages' script mounts the room into any placeholder that lands on the page, and takes it down
// a second after it leaves; one moved in that second keeps its room.
export function BetterMessagesRoom( props : { markup : string, home? : boolean } ){
    const box = useRef<HTMLDivElement>( null );
    const { fullscreen } = usePlayer();
    const home = useContext( RoomHomeContext );

    useEffect( () => {
        const element = box.current;
        if( ! element ) return;
        element.innerHTML = props.markup;
        for( const child of element.children ) child.setAttribute( ROOM_ATTRIBUTE, '' );
        return () => { element.innerHTML = ''; };
    }, [ props.markup ] );

    useEffect( () => {
        const element = box.current;
        if( ! props.home || ! home || ! element ) return;
        home.current = element;
        return () => {
            if( home.current === element ) home.current = null;
        };
    }, [ home, props.home ] );

    useEffect( () => {
        const body = box.current?.ownerDocument.body;
        if( ! fullscreen || ! body || ! box.current?.closest( '.wplus-live-stream-theme--full' ) ) return;
        return darkRooms( body );
    }, [ fullscreen ] );

    return <div className="wplus-live-stream-bm-room" ref={ box } />;
}

// The room in the player's full screen, for a stream in parts: the page's own room, moved in as the full screen opens
// and back as it closes, or, where the page has none, a room of its own while it shows.
export function FullScreenRoom( props : { markup : string } ){
    const home = useContext( RoomHomeContext );
    const box = useRef<HTMLDivElement>( null );
    // The page's room as the full screen opened, if it has one.
    const [ page ] = useState( () => home?.current ?? null );

    useLayoutEffect( () => {
        const here = box.current;
        if( ! page || ! here ) return;
        const moved = [ ...page.childNodes ];
        here.append( ...moved );
        const light = darkRooms( here.ownerDocument.body );
        return () => {
            light();
            const back = moved.filter( ( node ) => node.parentNode === here );
            if( page.isConnected ) page.append( ...back );
        };
    }, [ page ] );

    return page ? <div className="wplus-live-stream-bm-room" ref={ box } /> : <BetterMessagesRoom markup={ props.markup } />;
}

// The cloud's own chat, kept light: for the moment, never saved.
function LightChat( props : { loginUrl? : string } ){
    const client = useClient();
    const state = useStream();
    const player = usePlayer();
    const [ text, setText ] = useState( '' );
    const [ error, setError ] = useState( '' );
    const [ sentAt, setSentAt ] = useState( 0 );
    const [ unseen, setUnseen ] = useState( 0 );
    const list = useRef<HTMLOListElement>( null );
    const input = useRef<HTMLInputElement>( null );
    const form = useRef<HTMLFormElement>( null );
    const pinned = useRef( true );
    // The last message read: at the bottom, everything was.
    const seen = useRef<string | null>( null );

    const you = state.you;
    const canModerate = Boolean( you?.mod );
    const ended = state.stream?.state === 'ended';
    const live = state.stream?.state === 'live';
    // The emoji picker beside the field where the site offers it, but on a phone or a tablet, whose own keyboard has its
    // emoji, as Better Messages has it, so people use their own keyboard's there; a settings page's preview of a phone too.
    const picker = player.appearance.emoji !== false && ! player.phone && ! touchFirst();
    // The chat while the stream isn't live, as its rules say for this person: open, closed, or from a cloud before
    // the rule, open before the start and closed after the end. A moderator's is always open.
    const offline = you?.offline ?? null;
    const closed = ! live && ( offline === 'closed' || ( offline === null && ended ) );
    const canWrite = you?.chat === 'write' && ! closed;
    // Who is here, beside the chat, for those the stream shows it to.
    const [ showPeople, setShowPeople ] = useState( false );
    const anonymous = Boolean( you?.identity.startsWith( 'a:' ) );
    const loginUrl = backTo( props.loginUrl ?? player.loginUrl, pageUrl( player.url ) );
    const placeholder = __( 'Say something…', 'wordplus-live-stream' );
    const emoji = useEmojiImages( state.pinned ? [ state.pinned.text, ...state.chat.map( ( m ) => m.text ) ] : state.chat.map( ( m ) => m.text ) );

    // The cloud takes one message a second from everyone but moderators, or one per slow mode's wait: Send
    // waits as long after the last, counting down only a slow mode's wait.
    const gapMs = canModerate ? 0 : Math.max( 1, state.slow ) * 1000;
    const now = useNow( 250, sentAt > 0 && Date.now() - sentAt < gapMs + 250 );
    const waitMs = sentAt > 0 ? Math.max( 0, gapMs - ( now - sentAt ) ) : 0;
    const wait = state.slow > 0 ? Math.ceil( waitMs / 1000 ) : 0;

    const toBottom = () => {
        const el = list.current;
        if( el ) el.scrollTop = el.scrollHeight;
        pinned.current = true;
        seen.current = state.chat[ state.chat.length - 1 ]?.id ?? null;
        setUnseen( 0 );
    };

    // Follow new messages while the reader is at the bottom; leave them be when they scrolled up, and count
    // what came since.
    useLayoutEffect( () => {
        if( pinned.current ){
            toBottom();
        } else {
            const last = seen.current;
            setUnseen( last === null ? state.chat.length : state.chat.filter( ( m ) => after( m.id, last ) ).length );
        }
    }, [ state.chat ] );

    // A list made shorter (a phone's keyboard up while typing, the window sized) keeps its newest message in sight while
    // the reader was at the bottom.
    useEffect( () => {
        const el = list.current;
        if( ! el || typeof ResizeObserver === 'undefined' ) return;
        const observer = new ResizeObserver( () => { if( pinned.current ) el.scrollTop = el.scrollHeight; } );
        observer.observe( el );
        return () => observer.disconnect();
    }, [ showPeople ] );

    useEffect( () => {
        if( ! error ) return;
        const timer = setTimeout( () => setError( '' ), 5000 );
        return () => clearTimeout( timer );
    }, [ error ] );

    // Sends the field's text: from the form, or Enter in the field that draws emoji in the site's set. On a phone the
    // keyboard goes down with it, as a Better Messages room's does: up, it covers most of the picture, all but a strip
    // of it on a phone held sideways. The press on Send keeps the focus until here (the button, below), so the tap sends.
    const send = async () => {
        const message = text.trim();
        if( ! message || waitMs > 0 ) return;

        if( player.phone || touchFirst() ){
            const typing = document.activeElement;
            if( typing instanceof HTMLElement && form.current?.contains( typing ) ) typing.blur();
        }
        const reply = await client.sendChat( message );
        if( reply.ok ){
            setText( '' );
            setError( '' );
            setSentAt( Date.now() );
            toBottom();
        } else {
            setError( sendError( reply.error ) );
        }
    };

    const submit = ( event : FormEvent ) => {
        event.preventDefault();
        void send();
    };

    // The site's emoji set, where it has one: the field draws its emoji as the set's images (EmojiField).
    const emojiSet = sharedEmoji();
    const field = useRef<EmojiFieldHandle>( null );

    // An emoji at the caret, read from the field itself, since the shared picker stays open for several. One that
    // would go past the limit isn't half put in.
    const caret = useRef<number | null>( null );
    const insert = ( emoji : string ) => {
        if( field.current ){
            field.current.insert( emoji );
            return;
        }
        const el = input.current;
        const value = el?.value ?? text;
        const start = el?.selectionStart ?? value.length;
        const end = el?.selectionEnd ?? value.length;
        const next = value.slice( 0, start ) + emoji + value.slice( end );
        if( next.length > CHAT_MAX ) return;
        caret.current = start + emoji.length;
        setText( next );
    };

    // The caret after the emoji once the field shows it, as the new text puts it at the end; and the focus back in
    // the field, after a menu's closing gave it to its button.
    useLayoutEffect( () => {
        const el = input.current;
        if( caret.current === null || ! el ) return;
        el.focus();
        el.setSelectionRange( caret.current, caret.current );
        caret.current = null;
    }, [ text ] );

    const left = CHAT_MAX - text.length;

    // A moderator's timeout: no writing until it ends, counted down.
    const clockNow = useNow( 1000, state.timeoutUntil !== null );
    const timedOut = state.timeoutUntil !== null && clockNow < state.timeoutUntil;
    const slowly = sprintf( _nx( 'Slow mode: one message every %d second', 'Slow mode: one message every %d seconds', state.slow, 'how long each waits between messages', 'wordplus-live-stream' ), state.slow );

    return (
        <section className="wplus-live-stream-chat" aria-label={ __( 'Chat', 'wordplus-live-stream' ) }>
            <header className="wplus-live-stream-chat__header">
                <h3 className="wplus-live-stream-chat__title">{ __( 'Chat', 'wordplus-live-stream' ) }</h3>
                { state.slow > 0 && (
                    <span className="wplus-live-stream-chat__slow" tabIndex={ 0 } data-wplus-live-stream-tip={ slowly } aria-description={ slowly }>
                        <Icon name="clock" />
                        { sprintf( _x( '%ds', 'slow mode\'s wait, in seconds', 'wordplus-live-stream' ), state.slow ) }
                    </span>
                ) }
                <span className="wplus-live-stream-chat__spacer" />
                { you?.people && (
                    <button
                        type="button"
                        className="wplus-live-stream-icon-button wplus-live-stream-chat__people"
                        aria-pressed={ showPeople }
                        aria-label={ __( 'Who is here', 'wordplus-live-stream' ) }
                        data-wplus-live-stream-tip={ showPeople ? __( 'Back to the chat', 'wordplus-live-stream' ) : __( 'Who is here', 'wordplus-live-stream' ) }
                        onClick={ () => setShowPeople( ! showPeople ) }
                    >
                        <Icon name="people" />
                    </button>
                ) }
                { canModerate && <ChatSettings /> }
            </header>

            { state.pinned && (
                <div className="wplus-live-stream-chat__pinned" role="note" aria-label={ __( 'Pinned message', 'wordplus-live-stream' ) }>
                    <Icon name="pin" />
                    <div className="wplus-live-stream-chat__pinned-body">
                        <span className="wplus-live-stream-message__name">{ state.pinned.from.name }</span>
                        <span>{ linkify( state.pinned.text, emoji ) }</span>
                    </div>
                    { canModerate && (
                        <button type="button" className="wplus-live-stream-icon-button" aria-label={ __( 'Unpin message', 'wordplus-live-stream' ) } data-wplus-live-stream-tip={ __( 'Unpin message', 'wordplus-live-stream' ) } onClick={ () => void client.unpin() }>
                            <Icon name="close" />
                        </button>
                    ) }
                </div>
            ) }

            { showPeople ? <div className="wplus-live-stream-chat__body"><People /></div> : <div className="wplus-live-stream-chat__body">
                <ol className="wplus-live-stream-chat__list" ref={ list } aria-live="polite" aria-relevant="additions" onScroll={ ( e ) => {
                    const el = e.currentTarget;
                    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < PINNED_PX;
                    pinned.current = atBottom;
                    if( atBottom && unseen > 0 ){
                        seen.current = state.chat[ state.chat.length - 1 ]?.id ?? null;
                        setUnseen( 0 );
                    }
                } }>
                    { state.chat.length === 0 && (
                        <li className="wplus-live-stream-chat__empty">
                            <Icon name="chat" />
                            <span>{ __( 'No messages yet', 'wordplus-live-stream' ) }</span>
                            { canWrite && <span className="wplus-live-stream-chat__empty-sub">{ __( 'Say hello to get things going', 'wordplus-live-stream' ) }</span> }
                        </li>
                    ) }
                    { state.chat.map( ( m ) => (
                        <Message
                            key={ m.id }
                            message={ m }
                            canModerate={ canModerate }
                            self={ m.from.id === you?.identity }
                            mentioned={ m.from.id !== you?.identity && mentions( m.text, you?.name ) }
                            pinned={ state.pinned?.id === m.id }
                            emoji={ emoji }
                        />
                    ) ) }
                </ol>

                { unseen > 0 && (
                    <button type="button" className="wplus-live-stream-chat__unseen" onClick={ toBottom }>
                        <Icon name="arrow-down" />
                        { sprintf( _nx( '%d new message', '%d new messages', unseen, 'messages that came while scrolled up', 'wordplus-live-stream' ), unseen ) }
                    </button>
                ) }
            </div> }

            { ! state.chatConnected && state.status === 'ready' && ! ended && (
                <p className="wplus-live-stream-chat__note">{ __( 'Reconnecting to the chat…', 'wordplus-live-stream' ) }</p>
            ) }
            { error && <p className="wplus-live-stream-chat__note wplus-live-stream-chat__note--error" role="alert">{ error }</p> }

            { canWrite && timedOut ? (
                <p className="wplus-live-stream-chat__note wplus-live-stream-chat__note--error" role="status">
                    { sprintf( _x( 'A moderator timed you out. You can write again in %s', 'a time left, as 4:32', 'wordplus-live-stream' ), clock( state.timeoutUntil! - clockNow ) ) }
                </p>
            ) : canWrite ? (
                <form ref={ form } className="wplus-live-stream-chat__form" onSubmit={ submit }>
                    <div className={ 'wplus-live-stream-chat__field' + ( picker ? '' : ' wplus-live-stream-chat__field--bare' ) }>
                        { emojiSet ? (
                            <EmojiField ref={ field } value={ text } onChange={ setText } onSubmit={ () => void send() } placeholder={ placeholder } maxLength={ CHAT_MAX } emoji={ emojiSet } />
                        ) : (
                            <input
                                ref={ input }
                                className="wplus-live-stream-input"
                                value={ text }
                                maxLength={ CHAT_MAX }
                                placeholder={ placeholder }
                                onChange={ ( e ) => setText( e.target.value ) }
                                aria-label={ placeholder }
                            />
                        ) }
                        { picker && <EmojiPicker onPick={ insert } /> }
                    </div>
                    { left <= COUNT_FROM && <span className={ 'wplus-live-stream-chat__left' + ( left <= 10 ? ' wplus-live-stream-chat__left--low' : '' ) } aria-live="polite">{ left }</span> }
                    { /* The press keeps the focus in the field until the message goes (send, above). Given to the button,
                        the field let go, the chat laid out for the keyboard took its own height back at once (keyboard.ts)
                        and Send went down the page under the finger before its click, which a message then took: a tap on
                        Send on a phone sent nothing. */ }
                    <button
                        type="submit"
                        className="wplus-live-stream-button wplus-live-stream-button--primary wplus-live-stream-chat__send"
                        onMouseDown={ ( e ) => e.preventDefault() }
                        disabled={ ! text.trim() || ! state.chatConnected || waitMs > 0 }
                        aria-label={ __( 'Send', 'wordplus-live-stream' ) }
                        data-wplus-live-stream-tip={ wait > 0 ? sprintf( _nx( 'You can send again in %d second', 'You can send again in %d seconds', wait, 'slow mode\'s wait', 'wordplus-live-stream' ), wait ) : __( 'Send', 'wordplus-live-stream' ) }
                    >
                        { wait > 0 ? <span className="wplus-live-stream-chat__wait">{ wait }</span> : <Icon name="send" /> }
                    </button>
                </form>
            ) : closed && you?.chat === 'write' ? (
                <p className="wplus-live-stream-chat__note">
                    { ended
                        ? player.texts?.chat_after || __( 'The chat closed when the stream ended', 'wordplus-live-stream' )
                        : player.texts?.chat_before || __( 'The chat opens when the stream goes live', 'wordplus-live-stream' ) }
                </p>
            ) : you && ! ended ? (
                anonymous && loginUrl ? (
                    <p className="wplus-live-stream-chat__note wplus-live-stream-chat__note--action">
                        <a className="wplus-live-stream-button wplus-live-stream-button--primary" href={ loginUrl }>{ __( 'Log in to chat', 'wordplus-live-stream' ) }</a>
                    </p>
                ) : (
                    <p className="wplus-live-stream-chat__note">{ __( 'Chat is read-only for you', 'wordplus-live-stream' ) }</p>
                )
            ) : null }
        </section>
    );
}
