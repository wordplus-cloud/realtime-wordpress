import {createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type RefObject} from "react";
import {onScreen, wideUpright, type Appearance, type Shape} from "./appearance.ts";
import {useClient, useStream} from "./context.tsx";
import {soundControls} from "./sound.ts";
import {dropPref, isBoolean, isNumber, oneOf, readPref, writePref} from "./prefs.ts";
import {scheduleOf, type StreamSession} from "./sessions.ts";
import type {StreamRecording, StreamReplay} from "./recording.tsx";
import {liftedStyle, useLiftOver} from "../../inc/lift-over.ts";

// What the player knows beyond the stream's state: the stream as the page describes it, and what the
// viewer set here (sound, the chat hidden, full screen, picture-in-picture). The UI reads it with
// usePlayer(); without a PlayerProvider (a Stage on its own) it gets still defaults.

export interface StreamMeta {
    title? : string;
    // When the stream is to start, in ms. In the player's context, the start its countdown counts to now: the next
    // session's, and null while the viewers of a session that ended are thanked.
    scheduled? : number | null;
    // The stream's sessions, each a planned start and its own title (sessions.ts): the player says the title of the one
    // on air and counts down to the next. Without them, `scheduled` is the one session.
    sessions? : StreamSession[];
    // The page to share and to come back to: the page's own address by default.
    url? : string;
    // Where a visitor logs in to chat, and comes back here after.
    loginUrl? : string;
    // The image before the stream starts: the stream's own, or the site's.
    cover? : string;
    // A still stream drawn for a settings page: nothing that reaches beyond it (no wake lock, no warning
    // before leaving, no keys on the page).
    preview? : boolean;
    // The site's logo may be dragged into place and sized over the host's own picture before going live, and the page
    // saves where: the WordPress plugin's studio, for those who may change how streams look.
    placeLogo? : boolean;
    appearance : Appearance;
    // Where a host goes live: the WordPress plugin's studio, for those who host the stream.
    studioUrl? : string;
    // Where the site is connected to the cloud (the WordPress plugin's Licence page), for a host whose page is
    // unconnected: the studio offers it where Go live would be.
    connectUrl? : string;
    // The stream's Better Messages chat room, where that is its chat: Better Messages' placeholder for it, which
    // takes the light chat's place and Better Messages mounts the room into.
    room? : string;
    // The stream's chat is a Better Messages room this visitor may enter only once logged in: the chat asks them to.
    roomLogin? : boolean;
    // How far behind live its viewers watch, in seconds: as near as their connection allows without it. With `onDelay`,
    // which saves another with the stream, its host chooses it in the studio (DelayChoice).
    delay? : number;
    onDelay? : ( seconds : number ) => Promise<unknown>;
    // The stream's own words, each in place of the player's (StreamTexts).
    texts? : StreamTexts;
    // Its recording, where the page records streams (recording.tsx): Record in the studio, REC over the picture.
    recording? : StreamRecording;
    // A recording of it to play on its page once it has ended.
    replay? : StreamReplay;
}

// What viewers read at each moment, a stream's own in place of the player's: before it starts (`soon`, and a line of its
// own under it, `soon_note`), live with nobody's picture yet (`waiting`), past the audience it takes (`full`), after it
// (`ended`, `thanks`), and the light chat while closed before the start and after the end (`chat_before`,
// `chat_after`). Those it doesn't have are the player's.
export interface StreamTexts {
    soon? : string;
    soon_note? : string;
    waiting? : string;
    full? : string;
    ended? : string;
    thanks? : string;
    chat_before? : string;
    chat_after? : string;
}

// How the stream is laid out: `all` in one piece (the player, the chat beside it, the studio for a host), or
// `parts` placed apart on the page, each where the site put it (parts.tsx).
export type PlayerLayout = 'all' | 'parts';

export interface Player extends StreamMeta {
    // The session to come, while one is planned (sessions.ts): said under the thanks of the one that ended, and in a
    // host's studio.
    next : StreamSession | null;
    // How far behind live its viewers watch, s, and its host's choice of another, which the page saves with the stream:
    // only where it can.
    delay : number;
    setDelay? : ( seconds : number ) => Promise<unknown>;
    volume : number;
    muted : boolean;
    // Whether this device lets a page set the volume (iOS doesn't: only muting).
    volumeSettable : boolean;
    setVolume : ( volume : number ) => void;
    setMuted : ( muted : boolean ) => void;
    layout : PlayerLayout;
    // Whether the stream's chat shows with the player: beside it in one piece, and in its full screen.
    hasChat : boolean;
    chatHidden : boolean;
    // Whether the player offers to hide and show its chat: in one piece, laid out in parts where the page has the chat
    // as a part of its own, and in full screen, where the chat is the player's own.
    chatToggles : boolean;
    toggleChat : () => void;
    // What goes full screen: the player's theme root.
    root : RefObject<HTMLElement | null>;
    fullscreen : boolean;
    canFullscreen : boolean;
    toggleFullscreen : () => void;
    // The picture alone in iOS's own player, which takes the whole screen, where the player's full screen can only fill
    // the window: whether it can now (asked as a menu opens, as the picture must have loaded), and going there.
    canPictureFullscreen : () => boolean;
    pictureFullscreen : () => void;
    pip : boolean;
    canPip : boolean;
    togglePip : () => void;
    // The main picture's <video>, which picture-in-picture and iOS's full screen take.
    setPrimary : ( video : HTMLVideoElement | null ) => void;
    // How tall the main picture arrives, in pixels (0 before it has).
    height : number;
    setHeight : ( height : number ) => void;
    // The shape of the picture alone on the stage as it arrives, which the player takes where its shape is `auto`
    // (themeClass): wide until a picture says otherwise, and kept while none shows (the end, a moment without the host).
    videoShape : Shape;
    setVideoShape : ( shape : Shape ) => void;
    // The statistics over the picture, to debug how the stream plays (stats.tsx): from the settings menu, or i.
    statsOpen : boolean;
    toggleStats : () => void;
    // The list of the player's keys (shortcuts.tsx), from ?.
    keysOpen : boolean;
    setKeysOpen : ( open : boolean ) => void;
    // The speakers the stream's sound plays on, where the browser lets a page choose ('' for the system's).
    speaker : string;
    setSpeaker : ( id : string ) => void;
    // The 3, 2, 1 over the picture before going live.
    countdown : number | null;
    setCountdown : ( n : number | null ) => void;
    // Whether the player is on a phone (PHONE, or a settings page's preview drawn as one), where `appearance` is the
    // phone's (onScreen()), and whether the site puts the chat over the picture there (Appearance.chatPhone `over`): a
    // tall player on the page too, the picture at its top and the chat over its lower part.
    phone : boolean;
    phoneOver : boolean;
}

const noop = () => {};

const still : Player = {
    appearance: {},
    next: null,
    delay: 0,
    volume: 1,
    muted: false,
    volumeSettable: false,
    setVolume: noop,
    setMuted: noop,
    layout: 'all',
    hasChat: false,
    chatHidden: false,
    chatToggles: false,
    toggleChat: noop,
    root: { current: null },
    fullscreen: false,
    canFullscreen: false,
    toggleFullscreen: noop,
    canPictureFullscreen: () => false,
    pictureFullscreen: noop,
    pip: false,
    canPip: false,
    togglePip: noop,
    setPrimary: noop,
    height: 0,
    setHeight: noop,
    videoShape: '16:9',
    setVideoShape: noop,
    statsOpen: false,
    toggleStats: noop,
    keysOpen: false,
    setKeysOpen: noop,
    speaker: '',
    setSpeaker: noop,
    countdown: null,
    setCountdown: noop,
    phone: false,
    phoneOver: false
};

// A phone: a touch screen at most 600px wide, or at most 500px tall, held sideways. A tablet is not one.
export const PHONE = '(pointer: coarse) and (max-width: 600px), (pointer: coarse) and (max-height: 500px)';

const phoneQuery = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia( PHONE ) : null;

// Whether this is a phone, again as it turns or a window is sized (a desktop's devices emulating one).
function usePhoneMatch() : boolean {
    const subscribe = useCallback( ( listener : () => void ) => {
        const query = phoneQuery();
        if( ! query || typeof query.addEventListener !== 'function' ) return noop;
        query.addEventListener( 'change', listener );
        return () => query.removeEventListener( 'change', listener );
    }, [] );

    return useSyncExternalStore( subscribe, () => phoneQuery()?.matches === true, () => false );
}

const uprightQuery = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia( '(orientation: portrait)' ) : null;

// Whether the screen is held upright (as tall as wide or taller), again as it turns.
function useHeldUpright() : boolean {
    const subscribe = useCallback( ( listener : () => void ) => {
        const query = uprightQuery();
        if( ! query || typeof query.addEventListener !== 'function' ) return noop;
        query.addEventListener( 'change', listener );
        return () => query.removeEventListener( 'change', listener );
    }, [] );

    return useSyncExternalStore( subscribe, () => uprightQuery()?.matches === true, () => true );
}

const Context = createContext<Player>( still );

// The 3, 2, 1 before going live, one for every view of the stream on the page: a Studio part counts down, and the stream
// in one piece beside it, a player of its own, shows it over the picture.
const countdowns = new WeakMap<object, { n : number | null, listeners : Set<() => void> }>();

function useSharedCountdown( client : object ) : [ number | null, ( n : number | null ) => void ]{
    const shared = useMemo( () => {
        let one = countdowns.get( client );
        if( ! one ){
            one = { n: null, listeners: new Set() };
            countdowns.set( client, one );
        }
        return one;
    }, [ client ] );
    const subscribe = useCallback( ( listener : () => void ) => {
        shared.listeners.add( listener );
        return () => { shared.listeners.delete( listener ); };
    }, [ shared ] );
    const n = useSyncExternalStore( subscribe, () => shared.n, () => shared.n );
    const set = useCallback( ( value : number | null ) => {
        shared.n = value;
        for( const listener of shared.listeners ) listener();
    }, [ shared ] );

    return [ n, set ];
}

export const usePlayer = () : Player => useContext( Context );

// A part of the page that looks a little apart from the site's appearance: a Player block of its own shape.
export function WithAppearance( props : { appearance? : Partial<Appearance>, children : ReactNode } ){
    const player = usePlayer();
    const changes = props.appearance;
    const value = useMemo( () => changes && Object.keys( changes ).length > 0 ? { ...player, appearance: { ...player.appearance, ...changes } } : player, [ player, changes ] );

    return <Context.Provider value={ value }>{ props.children }</Context.Provider>;
}

// The stream's page: the one the page gave, or this one without its fragment.
export const pageUrl = ( url? : string ) : string => url ?? window.location.href.replace( /#.*$/, '' );

let volumeWorks : boolean | null = null;

// iOS keeps every element's volume at 1 whatever a page sets.
function canSetVolume() : boolean {
    if( volumeWorks === null ){
        try {
            const probe = document.createElement( 'audio' );
            probe.volume = 0.5;
            volumeWorks = probe.volume === 0.5;
        } catch ( e ) {
            volumeWorks = false;
        }
    }
    return volumeWorks;
}

type Prefixed = Document & { webkitFullscreenElement? : Element | null, webkitFullscreenEnabled? : boolean, webkitExitFullscreen? : () => void };
type PrefixedElement = HTMLElement & { webkitRequestFullscreen? : () => void };
type IosVideo = HTMLVideoElement & { webkitEnterFullscreen? : () => void, webkitSupportsFullscreen? : boolean };

const fullscreenElement = () => document.fullscreenElement ?? ( document as Prefixed ).webkitFullscreenElement ?? null;
const fullscreenEnabled = () => Boolean( document.fullscreenEnabled || ( document as Prefixed ).webkitFullscreenEnabled );

// Where full screen fills the browser's window rather than the screen, where the browser can lift the player over the
// whole page into its top layer (popovers): a desktop's (a pointer that hovers and aims finely), and a browser's that
// cannot put the player itself full screen, an iPhone's, whose own full screen is its video player with the picture
// alone, none of the player's controls or chat. A phone or a tablet that can take the screen with the player does.
const inWindow = () : boolean =>
    typeof window !== 'undefined' && typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype
    && ( ! fullscreenEnabled() || ( typeof window.matchMedia === 'function' && window.matchMedia( '(hover: hover) and (pointer: fine)' ).matches ) );

// The page under the player filling the window on a touch screen, held where it is: its body fixed to the window at the
// place it was scrolled to, so the page is no taller than the window. `overflow: hidden` keeps a finger from scrolling it,
// not the browser: an iPhone's Safari scrolled the page under the full screen as the keyboard rose for a field in it, and
// the full screen slid down and back up with it, the picture with it, over half a second. With nothing to scroll, the
// browser moves only the room above the keyboard, which the shell follows (keyboard.ts). Gives the page back where it was.
function holdPage() : () => void {
    const body = document.body;
    const y = window.scrollY;
    const before = { position: body.style.position, top: body.style.top, left: body.style.left, right: body.style.right };
    body.style.position = 'fixed';
    body.style.top = -y + 'px';
    body.style.left = '0';
    body.style.right = '0';

    return () => {
        Object.assign( body.style, before );
        // At once, whatever the theme says: a page gliding back from the top as the full screen closes is a scroll
        // nobody asked for. Inline and important, the one thing a theme's `html { scroll-behavior: smooth }` cannot
        // outrank.
        const html = document.documentElement;
        const behavior = [ html.style.getPropertyValue( 'scroll-behavior' ), html.style.getPropertyPriority( 'scroll-behavior' ) ] as const;
        html.style.setProperty( 'scroll-behavior', 'auto', 'important' );
        window.scrollTo( 0, y );
        html.style.setProperty( 'scroll-behavior', behavior[0], behavior[1] );
    };
}

// What the player lifted over the page carries while it fills the window: its styles' hook, and where the player's own
// tooltip goes then (tooltip.ts).
export const WINDOW_ATTRIBUTE = 'data-wplus-live-stream-window';

// What the page opens over the player while it fills the window or the screen carries this, lifted after it.
export const LIFTED_ATTRIBUTE = 'data-wplus-live-stream-lifted';

// The box, frame and colours the browser gives a popover, taken off what is lifted (inc/lift-over.ts), apart from the
// streams' stylesheet, whose every rule weighs two classes more.
export const LIFTED_STYLE = liftedStyle( LIFTED_ATTRIBUTE );

const VOLUME_STEP = 0.1;

// `chatBeside`: the stream in parts has its chat on the page with the player, in one block (a ready layout) or a block
// of its own, which the player shows and hides as the stream in one piece does, not only in its full screen.
// `phone`: drawn as on a phone whatever the screen (a settings page's preview of one); by default as PHONE says.
// `fullscreen`: drawn as in the full screen, in its place on the page (a settings page's preview of it).
export function PlayerProvider( props : StreamMeta & { chat : boolean, root : RefObject<HTMLElement | null>, layout? : PlayerLayout, chatBeside? : boolean, phone? : boolean, fullscreen? : boolean, children : ReactNode } ){
    const client = useClient();
    const { root } = props;
    const layout = props.layout ?? 'all';
    const phoneMatch = usePhoneMatch();
    const phone = props.phone ?? phoneMatch;
    const [ videoShape, setVideoShape ] = useState<Shape>( '16:9' );
    // A phone held upright with a picture that is not upright, where its Over the picture is Under (onScreen()): a
    // settings page's preview of a phone is drawn held upright.
    const uprightMatch = useHeldUpright();
    const wide = phone && wideUpright( props.appearance, videoShape, props.phone !== undefined || uprightMatch );
    const phoneOver = phone && props.appearance.chatPhone === 'over' && ! wide;

    const [ volume, setVolumeState ] = useState( () => readPref( 'volume', 1, isNumber ) );
    const [ muted, setMutedState ] = useState( () => readPref( 'muted', false, isBoolean ) );
    const [ chatHidden, setChatHidden ] = useState( () => { dropPref( 'chat-hidden' ); return readPref( 'chat-hidden', false, isBoolean, true ); } );
    // Full screen: the screen's (the browser's Fullscreen API), or the window's, on a desktop; or a preview's, drawn so
    // in its place, which never takes the screen or the window.
    const [ screenFull, setScreenFull ] = useState( false );
    const [ windowFull, setWindowFull ] = useState( false );
    const fullscreen = screenFull || windowFull || props.fullscreen === true;
    // The appearance on this screen (onScreen()): the chat and the details where the site puts them here.
    const appearance = useMemo( () => onScreen( props.appearance, phone, fullscreen, wide ), [ props.appearance, phone, fullscreen, wide ] );
    const [ pip, setPip ] = useState( false );
    const [ primary, setPrimary ] = useState<HTMLVideoElement | null>( null );
    const [ height, setHeight ] = useState( 0 );
    const [ speaker, setSpeakerState ] = useState( () => readPref( 'speaker', '', ( v ) : v is string => typeof v === 'string' ) );
    const [ countdown, setCountdown ] = useSharedCountdown( client );
    const setSpeaker = useCallback( ( id : string ) => {
        setSpeakerState( id );
        writePref( 'speaker', id );
    }, [] );
    // Drawn again once mounted, when the root's ref is there to go full screen.
    const [ , setMounted ] = useState( false );
    useEffect( () => setMounted( true ), [] );

    // The viewer's choice of picture, from before.
    useEffect( () => {
        const quality = readPref( 'quality', 'auto', oneOf( 'auto', 'high', 'medium', 'low' ) );
        if( quality !== 'auto' ) client.setQuality?.( quality );
    }, [ client ] );

    // How far behind live to watch is the stream's to say, never the viewer's to choose.
    // Its host's choice is back as it was
    // where the page could not save it, unless they chose again meanwhile.
    const [ delay, setDelayed ] = useState( props.delay ?? 0 );
    const { onDelay } = props;
    const saves = useRef<{ confirmed : number, pending : Promise<void> | null }>( { confirmed: delay, pending: null } );
    useEffect( () => {
        saves.current.confirmed = props.delay ?? 0;
        if( ! saves.current.pending ) setDelayed( saves.current.confirmed );
    }, [ props.delay ] );
    useEffect( () => {
        if( delay > 0 ) client.setDelay?.( delay );
    }, [ client, delay ] );
    const setDelay = useMemo( () => onDelay && ( ( seconds : number ) => {
        setDelayed( seconds );
        // The site tells everyone watching on each save. Finish one before sending the next, skipping any
        // choices already overtaken while it waited. Only a confirmed choice can be restored on failure.
        const state = saves.current;
        const save = async () => {
            if( state.pending !== next ) return;
            try {
                await onDelay( seconds );
                state.confirmed = seconds;
            } catch ( e ) {
                if( state.pending !== next ) return;
                setDelayed( state.confirmed );
                throw e;
            } finally {
                if( state.pending === next ) state.pending = null;
            }
        };
        const next : Promise<void> = ( state.pending ?? Promise.resolve() ).then( save, save );
        state.pending = next;
        return next;
    } ), [ onDelay ] );

    // The statistics over the picture, open or not (stats.tsx); not kept for the next visit. The list of the player's
    // keys (shortcuts.tsx), from ?.
    const [ statsOpen, setStatsOpen ] = useState( false );
    const toggleStats = useCallback( () => setStatsOpen( ( open ) => ! open ), [] );
    const [ keysOpen, setKeysOpen ] = useState( false );

    const setVolume = useCallback( ( value : number ) => {
        const v = Math.min( 1, Math.max( 0, Math.round( value * 100 ) / 100 ) );
        setVolumeState( v );
        writePref( 'volume', v );
        // Turning it up unmutes; down to nothing mutes.
        setMutedState( v === 0 );
        writePref( 'muted', v === 0 );
    }, [] );

    const setMuted = useCallback( ( m : boolean ) => {
        setMutedState( m );
        writePref( 'muted', m );
        // Unmuting at no volume brings it back to be heard.
        if( ! m && volume === 0 ) setVolume( 0.5 );
    }, [ volume, setVolume ] );

    const toggleChat = useCallback( () => {
        setChatHidden( ( hidden ) => {
            writePref( 'chat-hidden', ! hidden, true );
            return ! hidden;
        } );
    }, [] );

    useEffect( () => {
        const changed = () => setScreenFull( root.current !== null && fullscreenElement() === root.current );
        document.addEventListener( 'fullscreenchange', changed );
        document.addEventListener( 'webkitfullscreenchange', changed );
        return () => {
            document.removeEventListener( 'fullscreenchange', changed );
            document.removeEventListener( 'webkitfullscreenchange', changed );
        };
    }, [ root ] );

    // Filling the window: the root lifted over the page into the top layer as a popover, which nothing on the page can
    // cover or clip whatever it stacks or transforms, while it stays where it is among the page's elements; the page under
    // it kept from scrolling. Escape leaves it, after a menu or a dialog in it, which take theirs first. Before the
    // browser paints, so the player never shows stretched in its place on the page.
    useLayoutEffect( () => {
        const element = root.current;
        if( ! windowFull || ! element ) return;

        element.setAttribute( 'popover', 'manual' );
        element.setAttribute( WINDOW_ATTRIBUTE, '' );
        try {
            element.showPopover();
        } catch ( e ) {
            // Over the page by its styles alone, then.
        }

        const page = document.documentElement;
        const overflow = page.style.overflow;
        page.style.overflow = 'hidden';
        const release = window.matchMedia?.( '(pointer: coarse)' ).matches ? holdPage() : null;

        const escape = ( event : Event ) => {
            if( ( event as globalThis.KeyboardEvent ).key === 'Escape' && ! event.defaultPrevented ) setWindowFull( false );
        };
        document.addEventListener( 'keydown', escape );

        return () => {
            document.removeEventListener( 'keydown', escape );
            page.style.overflow = overflow;
            release?.();
            try {
                element.hidePopover();
            } catch ( e ) {
                // Not in the top layer.
            }
            element.removeAttribute( 'popover' );
            element.removeAttribute( WINDOW_ATTRIBUTE );
        };
    }, [ windowFull, root ] );

    // What the page opens on its body then, a reaction strip, a tooltip or a menu of a chat beside the stream, over it.
    useLiftOver( screenFull || windowFull, root, LIFTED_ATTRIBUTE );

    const ios = primary as IosVideo | null;
    const canFullscreen = ( ( fullscreenEnabled() || inWindow() ) && root.current !== null ) || Boolean( ios?.webkitEnterFullscreen && ios.webkitSupportsFullscreen !== false );

    const toggleFullscreen = useCallback( () => {
        const element = root.current as PrefixedElement | null;

        if( windowFull ){
            setWindowFull( false );
            return;
        }

        if( fullscreenElement() ){
            void ( document.exitFullscreen?.() ?? ( document as Prefixed ).webkitExitFullscreen?.() );
            return;
        }

        if( element && inWindow() ){
            setWindowFull( true );
            return;
        }

        if( element && fullscreenEnabled() ){
            const done = element.requestFullscreen ? element.requestFullscreen() : ( element.webkitRequestFullscreen?.(), undefined );
            // A phone turns to the picture's side where it may (Android, in full screen only).
            Promise.resolve( done ).then( () => {
                const orientation = screen.orientation as ScreenOrientation & { lock? : ( o : string ) => Promise<void> };
                if( window.matchMedia?.( '(pointer: coarse)' ).matches ) orientation?.lock?.( 'landscape' ).catch( noop );
            } ).catch( noop );
            return;
        }

        // An iPhone without popovers (before iOS 17): only a <video> goes full screen, the picture alone.
        ( primary as IosVideo | null )?.webkitEnterFullscreen?.();
    }, [ root, primary, windowFull ] );

    // Where the player's full screen fills the window and the browser cannot put an element full screen, an iPhone's
    // since iOS 17, the main picture alone in iOS's own player, which takes the whole screen, the browser's bars too, with
    // iOS's own controls and none of the player's or the chat. Only a picture that has loaded can go
    // (webkitSupportsFullscreen); desktop browsers have the method too and put the player itself full screen. Coming back,
    // iOS pauses the picture, which is played again (media.tsx over WebRTC, the chunks' clock in chunks), and the player
    // is as it was, filling the window or on the page.
    const canPictureFullscreen = useCallback( () => {
        const video = primary as IosVideo | null;
        return ! fullscreenEnabled() && inWindow() && typeof video?.webkitEnterFullscreen === 'function' && video.webkitSupportsFullscreen === true;
    }, [ primary ] );
    const pictureFullscreen = useCallback( () => {
        if( canPictureFullscreen() ) ( primary as IosVideo ).webkitEnterFullscreen!();
    }, [ primary, canPictureFullscreen ] );

    const canPip = typeof document !== 'undefined' && Boolean( document.pictureInPictureEnabled ) && primary !== null && ! primary.disablePictureInPicture;

    useEffect( () => {
        if( ! primary ) return;
        const enter = () => setPip( true );
        const leave = () => setPip( false );
        primary.addEventListener( 'enterpictureinpicture', enter );
        primary.addEventListener( 'leavepictureinpicture', leave );
        setPip( document.pictureInPictureElement === primary );
        return () => {
            primary.removeEventListener( 'enterpictureinpicture', enter );
            primary.removeEventListener( 'leavepictureinpicture', leave );
        };
    }, [ primary ] );

    const togglePip = useCallback( () => {
        if( document.pictureInPictureElement ){
            void document.exitPictureInPicture().catch( noop );
        } else if( primary ){
            void primary.requestPictureInPicture().catch( noop );
        }
    }, [ primary ] );

    // Where the stream is in its schedule: the session on air, or the one that just ended, names it, and the countdown
    // counts to the next; looked at again each minute while there is one, as the thanks give way to the countdown and
    // a session long past to the one after.
    const { stream } = useStream();
    const sessions = useMemo( () => props.sessions ?? ( props.scheduled ? [ { at: props.scheduled } ] : [] ), [ props.sessions, props.scheduled ] );
    const now = useNow( 60_000, sessions.length > 0 );
    const schedule = scheduleOf( sessions, stream, now );
    const session = stream?.state === 'live' || ( stream?.state === 'ended' && ! schedule.counting ) ? schedule.current : schedule.next;
    const title = session?.title || props.title;
    const scheduled = schedule.counting && schedule.next ? schedule.next.at : null;
    const next = schedule.next;

    const player = useMemo<Player>( () => ( {
        title,
        scheduled,
        sessions,
        next,
        url: props.url,
        loginUrl: props.loginUrl,
        cover: props.cover,
        preview: props.preview,
        placeLogo: props.placeLogo,
        appearance,
        studioUrl: props.studioUrl,
        connectUrl: props.connectUrl,
        room: props.room,
        roomLogin: props.roomLogin,
        texts: props.texts,
        delay,
        setDelay,
        recording: props.recording,
        replay: props.replay,
        volume,
        muted,
        volumeSettable: canSetVolume(),
        setVolume,
        setMuted,
        layout,
        hasChat: props.chat,
        chatHidden: props.chat && chatHidden,
        chatToggles: props.chat && ( layout === 'all' || fullscreen || Boolean( props.chatBeside ) ),
        toggleChat,
        root,
        fullscreen,
        canFullscreen,
        toggleFullscreen,
        canPictureFullscreen,
        pictureFullscreen,
        pip,
        canPip,
        togglePip,
        setPrimary,
        height,
        setHeight,
        videoShape,
        setVideoShape,
        statsOpen,
        toggleStats,
        keysOpen,
        setKeysOpen,
        speaker,
        setSpeaker,
        countdown,
        setCountdown,
        phone,
        phoneOver
    } ), [ title, scheduled, sessions, next, props.url, props.loginUrl, props.cover, props.preview, props.placeLogo, appearance, props.studioUrl, props.connectUrl, props.room, props.roomLogin, props.texts, delay, setDelay, props.recording, props.replay, props.chat, props.chatBeside, layout, root, volume, muted, setVolume, setMuted,
        chatHidden, toggleChat, fullscreen, canFullscreen, toggleFullscreen, canPictureFullscreen, pictureFullscreen, pip, canPip, togglePip, height, videoShape, statsOpen, toggleStats, keysOpen, speaker, setSpeaker, countdown, phone, phoneOver ] );

    return <Context.Provider value={ player }>{ props.children }</Context.Provider>;
}

// The player's keys, anywhere in it but a field being typed in: m mutes, f full screen, c the chat,
// p picture-in-picture, i the statistics, ? the list of them all (shortcuts.tsx); on the picture itself, the up and down
// arrows set the volume.
export function useShortcuts( player : Player ){
    const client = useClient();
    return useCallback( ( event : KeyboardEvent ) => {
        if( event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ) return;

        const target = event.target as HTMLElement;
        if( target.closest( 'input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"]' ) ) return;

        const onPicture = target.classList.contains( 'wplus-live-stream-stage' );
        let handled = true;

        switch( event.key.toLowerCase() ){
            case 'm':
                soundControls( player, client, client.getState().audioBlocked ).toggle();
                break;
            case 'f':
                if( player.canFullscreen ) player.toggleFullscreen(); else handled = false;
                break;
            case 'c':
                if( player.chatToggles ) player.toggleChat(); else handled = false;
                break;
            case 'p':
                if( player.canPip ) player.togglePip(); else handled = false;
                break;
            case 'i':
                player.toggleStats();
                break;
            case '?':
                player.setKeysOpen( true );
                break;
            case 'arrowup':
            case 'arrowdown': {
                if( ! onPicture || ! player.volumeSettable ) return;
                const { level, setVolume } = soundControls( player, client, client.getState().audioBlocked );
                if( event.key.toLowerCase() === 'arrowup' ) setVolume( level + VOLUME_STEP );
                else if( level > 0 ) setVolume( level - VOLUME_STEP );
                break;
            }
            default:
                handled = false;
        }

        if( handled ) event.preventDefault();
    }, [ player, client ] );
}

// Now, again every `everyMs` while `on`: for clocks.
export function useNow( everyMs : number, on : boolean = true ) : number {
    const [ now, setNow ] = useState( () => Date.now() );

    useEffect( () => {
        if( ! on ) return;
        setNow( Date.now() );
        const timer = setInterval( () => setNow( Date.now() ), everyMs );
        return () => clearInterval( timer );
    }, [ everyMs, on ] );

    return now;
}
