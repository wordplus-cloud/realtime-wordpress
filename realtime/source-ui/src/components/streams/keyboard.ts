import {useEffect, useLayoutEffect, useState, type RefObject} from "react";
import {flushSync} from "react-dom";
import {createFixedProbe, fixedOrigin} from "../../primitives/viewport.ts";

// The on-screen keyboard while someone types in the stream on a phone. Seen in an iPhone's Safari: a field tapped on
// the page scrolled the picture and
// every message out of sight, and in the full screen the whole player slid up by the keyboard's height, its badge and
// the top of the picture off the screen. The player keeps what matters in the room the keyboard leaves, the visual
// viewport, instead (useKeyboardFit()).

export interface Typing {
    // The room above the keyboard: its height, its top where a fixed box's `top` counts from (the layout viewport), and
    // its top and bottom in getBoundingClientRect()'s numbers, which WebKit on iOS counts from the visual viewport while
    // the keyboard is up and Chrome from the layout one (a fixed probe says where they start).
    height : number;
    top : number;
    rectTop : number;
    rectBottom : number;
    // The field typed in.
    field : HTMLElement;
    // Whether the keyboard is up, the room some way shorter than before the field took the focus (it never is with a
    // hardware keyboard), and how many times it rose, so that the page is laid out once each time.
    up : boolean;
    rises : number;
}

// Shorter than this by more than a keyboard's bar of words: the keyboard itself.
const KEYBOARD_MIN = 120;

// The room a keyboard leaves, as a share of the room before it, guessed at the tap before the keyboard rises (useTyping):
// the last one seen on this device, held upright or sideways, kept for the session, else about what an iPhone's Safari
// leaves (385 of 695 on an iPhone 16 upright), a little less, as a room grown after is smoother than a field the
// keyboard covers. The keyboard takes up to 900ms to rise; one that never does (plugged in) gives the guess back.
const ROOM_SHARE = { upright: 0.54, sideways: 0.4 };
const GUESS_MS = 900;

const shareKey = ( upright : boolean ) => 'wplus-live-stream-keyboard-room-' + ( upright ? 'upright' : 'sideways' );

function roomShare( upright : boolean ) : number {
    try {
        const kept = Number( window.sessionStorage.getItem( shareKey( upright ) ) );
        if( kept > 0.2 && kept < 0.95 ) return kept;
    } catch {
        // No storage here (a private window): the usual share.
    }
    return upright ? ROOM_SHARE.upright : ROOM_SHARE.sideways;
}

function keepShare( upright : boolean, share : number ) : void {
    try {
        window.sessionStorage.setItem( shareKey( upright ), share.toFixed( 3 ) );
    } catch {
        // Not kept: guessed again from the usual share next time.
    }
}

const heldUpright = () => window.innerHeight >= window.innerWidth;

// The field and what rises with it drawn from where they were to where the keyboard's room puts them, over about the
// keyboard's own time and curve, so it moves smoothly. A transform, which iOS animates
// itself: Safari draws nothing of the page while the keyboard rises, so a change of height, laid out by the page, showed
// at once at the tap. Over the picture the chat moves whole; elsewhere the field's row, the stream's own or a Better
// Messages room's composer.
const GLIDE : KeyframeAnimationOptions = { duration: 280, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' };

// An iPhone shows the page's first frame after the keyboard starts to go down about 100ms after the page laid it out,
// while the glide's clock runs from the layout: most of the way through before it showed, the field was seen to drop.
// Going down, the field waits that long at its old place first. Never going up: Safari scrolls to show the field from
// where it is drawn as the keyboard comes, and a field still held at its old place, under the keyboard, made it slide
// the whole full screen up, the picture out of sight.
const LAG_MS = 100;

const ios = () => typeof navigator !== 'undefined' && ( /iPhone|iPad|iPod/.test( navigator.userAgent ) || ( /Macintosh/.test( navigator.userAgent ) && navigator.maxTouchPoints > 1 ) );

const glides = new WeakMap<Element, Animation>();

function glide( field : HTMLElement, by : number, down = false ) : void {
    if( Math.abs( by ) < 4 || typeof field.animate !== 'function' ) return;
    const over = field.closest( '.wplus-live-stream-theme--chat-on-picture' ) ? field.closest<HTMLElement>( '.wplus-live-stream-app__side' ) : null;
    const moving = over ?? field.closest<HTMLElement>( '.wplus-live-stream-chat__form, .wplus-composer' ) ?? field;
    // A glide still on its way (the keyboard's real height comes after the guess at the tap) is let go first, and the way
    // it had still to go is taken into this one: the field goes on from where it is drawn. Read while it ran, its
    // transform passed for the one the field rests with, and the field ended that far off, then stepped there.
    const running = glides.get( moving );
    if( running ){
        const seen = field.getBoundingClientRect().bottom;
        running.cancel();
        by += seen - field.getBoundingClientRect().bottom;
    }
    // From and to where it rests, its own transform kept: the chat over the picture rests lower while the controls do
    // (_chat-layouts.scss), and a glide to none ended that far off it, then stepped there.
    const own = getComputedStyle( moving ).transform;
    const rest = own && own !== 'none' ? own : '';
    const animation = moving.animate( [ { transform: ( 'translateY(' + Math.round( by ) + 'px) ' + rest ).trim() }, { transform: rest || 'translateY(0)' } ], down && ios() ? { ...GLIDE, delay: LAG_MS, fill: 'backwards' } : GLIDE );
    glides.set( moving, animation );
}

// The caret at the end of what the field holds, as a tap on it puts it for a short line.
function caretAtEnd( field : HTMLElement ) : void {
    if( field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ){
        const end = field.value.length;
        try {
            field.setSelectionRange( end, end );
        } catch {
            // A field without a caret of its own.
        }
        return;
    }
    const selection = window.getSelection();
    if( ! selection ) return;
    const range = document.createRange();
    range.selectNodeContents( field );
    range.collapse( false );
    selection.removeAllRanges();
    selection.addRange( range );
}

const typable = ( el : EventTarget | null ) : el is HTMLElement =>
    el instanceof HTMLElement && ( el.isContentEditable || ( el.matches( 'textarea, input' ) && ! el.matches( '[type=checkbox], [type=radio], [type=range], [type=button], [type=submit], [type=file], [type=color]' ) ) );

// While a field inside `within` is typed in, on a phone (`on`): the room the keyboard leaves, followed as it rises,
// settles and the browser moves the page; null otherwise.
export function useTyping( within : RefObject<HTMLElement | null>, on : boolean ) : Typing | null {
    const [ typing, setTyping ] = useState<Typing | null>( null );

    useEffect( () => {
        const view = typeof window !== 'undefined' ? window.visualViewport : null;
        if( ! on || ! view ) return;

        let probe : HTMLElement | null = null;
        let field : HTMLElement | null = null;
        // The room with no keyboard, followed while nothing is typed in (a phone turned).
        let rest = view.height;
        let up = false;
        let rises = 0;
        let frame = 0;
        // The room guessed at the tap, until the keyboard has risen (or never does).
        let guessed = false;
        let guessTimer : ReturnType<typeof setTimeout> | null = null;

        const read = () => {
            frame = 0;
            if( ! field || ! probe ) return;
            const now = rest - view.height > KEYBOARD_MIN;
            // Still rising: the guess stands.
            if( guessed && ! now ) return;
            // The keyboard up after a guess: the guess corrected, the field gliding the few pixels it moves.
            const settling = guessed && now;
            guessed = false;
            // The room this keyboard leaves, for the next tap's guess.
            if( now ) keepShare( heldUpright(), view.height / rest );
            if( now && ! up ) rises++;
            up = now;
            const rectTop = fixedOrigin( probe ).top + view.offsetTop;
            const next = { height: Math.round( view.height ), top: Math.round( view.offsetTop ), rectTop: Math.round( rectTop ), rectBottom: Math.round( rectTop + view.height ), field, up, rises };
            // The same room as before keeps the same state: the reader scrolling the page with the keyboard up draws
            // nothing of the player again.
            const update = () => setTyping( ( was ) => was && was.field === next.field && was.up === next.up && was.rises === next.rises && was.height === next.height
                && was.top === next.top && was.rectTop === next.rectTop ? was : next );
            if( ! settling ){
                update();
                return;
            }
            const before = field.getBoundingClientRect().bottom;
            flushSync( update );
            glide( field, before - field.getBoundingClientRect().bottom );
        };
        const soon = () => {
            if( ! field ){
                rest = view.height;
                return;
            }
            if( ! frame ) frame = requestAnimationFrame( read );
        };
        // At the tap, before the keyboard rises: the player laid out at once for the room it will leave, so that the browser
        // finds the field already in sight. Otherwise Safari slid the page (or the whole full screen) up as the keyboard
        // rose, by 750px on the page, and the player was put back down once it had: a jolt up and down at every tap.
        const guess = () => {
            if( ! field || ! probe || rest - view.height > KEYBOARD_MIN ) return;
            const height = Math.round( rest * roomShare( heldUpright() ) );
            const rectTop = Math.round( fixedOrigin( probe ).top + view.offsetTop );
            guessed = true;
            up = true;
            rises++;
            const next = { height, top: Math.round( view.offsetTop ), rectTop, rectBottom: rectTop + height, field, up, rises };
            flushSync( () => setTyping( next ) );
            if( guessTimer ) clearTimeout( guessTimer );
            guessTimer = setTimeout( () => {
                guessTimer = null;
                if( ! guessed ) return;
                guessed = false;
                up = false;
                read();
            }, GUESS_MS );
        };
        // A field the browser gave the focus (a Better Messages room's, or after a tap the player did not take over): laid
        // out for the keyboard at once all the same, the field gliding up from where it was as the keyboard rises, not
        // jumping there at the tap.
        const focusIn = ( event : FocusEvent ) => {
            if( ! typable( event.target ) || ! within.current?.contains( event.target ) ) return;
            const taken = guessed && field === event.target;
            field = event.target;
            probe ??= createFixedProbe();
            if( ! taken ){
                const before = field.getBoundingClientRect().bottom;
                guess();
                glide( field, before - field.getBoundingClientRect().bottom );
            }
            soon();
        };

        // The tap that opens the keyboard on the stream's own field, taken over: the player laid out for the keyboard
        // first, then the field focused without scrolling, so that it is already above where the keyboard will be. Safari
        // works out how far to slide the page from where the field was as the tap began, and laid out only once the field
        // had the focus, the page still swung up and back down over 150 to 200ms. A drag that starts on the field, a tap in
        // a field that already has the focus (to move the caret) and a Better Messages room's own field stay the browser's.
        let tap : { x : number, y : number, field : HTMLElement } | null = null;
        const ownField = ( target : EventTarget | null ) : HTMLElement | null => {
            const el = target instanceof Element ? target.closest<HTMLElement>( '.wplus-live-stream-input' ) : null;
            return el && typable( el ) && within.current?.contains( el ) && document.activeElement !== el ? el : null;
        };
        const touchStart = ( event : TouchEvent ) => {
            const own = event.touches.length === 1 ? ownField( event.target ) : null;
            tap = own ? { x: event.touches[0]!.clientX, y: event.touches[0]!.clientY, field: own } : null;
        };
        const touchMove = ( event : TouchEvent ) => {
            const t = event.touches[0];
            if( tap && t && Math.hypot( t.clientX - tap.x, t.clientY - tap.y ) > 10 ) tap = null;
        };
        const touchEnd = ( event : TouchEvent ) => {
            const was = tap;
            tap = null;
            if( ! was || ! was.field.isConnected || document.activeElement === was.field ) return;
            event.preventDefault();
            field = was.field;
            probe ??= createFixedProbe();
            const before = was.field.getBoundingClientRect().bottom;
            guess();
            glide( was.field, before - was.field.getBoundingClientRect().bottom );
            was.field.focus( { preventScroll: true } );
            caretAtEnd( was.field );
        };
        // Moving on to another field of the stream's keeps the keyboard up: that field's focusin follows. Leaving it, the
        // player takes its whole room back at once and the field glides down to its place as the keyboard goes down,
        // rather than dropping there while the keyboard still covers it.
        const focusOut = ( event : FocusEvent ) => {
            const was = field;
            if( ! was || event.target !== was ) return;
            if( typable( event.relatedTarget ) && within.current?.contains( event.relatedTarget ) ) return;
            field = null;
            up = false;
            guessed = false;
            if( guessTimer ) clearTimeout( guessTimer );
            guessTimer = null;
            probe?.remove();
            probe = null;
            if( ! was.isConnected ){
                setTyping( null );
                return;
            }
            const before = was.getBoundingClientRect().bottom;
            flushSync( () => setTyping( null ) );
            glide( was, before - was.getBoundingClientRect().bottom, true );
        };

        document.addEventListener( 'focusin', focusIn, true );
        document.addEventListener( 'focusout', focusOut, true );
        document.addEventListener( 'touchstart', touchStart, { capture: true, passive: true } );
        document.addEventListener( 'touchmove', touchMove, { capture: true, passive: true } );
        document.addEventListener( 'touchend', touchEnd, { capture: true, passive: false } );
        view.addEventListener( 'resize', soon );
        view.addEventListener( 'scroll', soon );

        return () => {
            document.removeEventListener( 'focusin', focusIn, true );
            document.removeEventListener( 'focusout', focusOut, true );
            document.removeEventListener( 'touchstart', touchStart, true );
            document.removeEventListener( 'touchmove', touchMove, true );
            document.removeEventListener( 'touchend', touchEnd, true );
            view.removeEventListener( 'resize', soon );
            view.removeEventListener( 'scroll', soon );
            if( frame ) cancelAnimationFrame( frame );
            if( guessTimer ) clearTimeout( guessTimer );
            probe?.remove();
            setTyping( null );
        };
    }, [ on, within ] );

    return typing;
}

// What the player does while the keyboard is up, the view of the stream with its picture (`stage`) and its chat (`side`),
// on a phone:
// - in its full screen, its shell fills the room above the keyboard (shellStyle), so the badge, the picture, the chat and
//   the field are all in sight: the window's full screen (an iPhone's) is a fixed box the browser slides up, and a
//   phone's own full screen sizes its element itself, so the shell inside it is what changes;
// - on the page, the picture moved as little as can be: the player (where it is most of the screen, `tall`, the chat over
//   it) or the chat right under the picture (sideHeight) reaching from the picture to the keyboard, the page scrolled
//   only to bring a picture cut at the top into the room, or up as far as the chat needs for a few messages and the
//   field, never the picture's top past the room's; or else the field just above the keyboard, the newest messages over
//   it, the page moved only as far as that takes, rather than the field in the middle of the room with what comes after
//   the chat under it (the browser's own).
export interface KeyboardFit {
    // The shell's own style in the full screen, while typing.
    shellStyle : { height : string, transform : string } | undefined;
    // The shell's class, `--typing` while it is fitted to the room above the keyboard.
    shellClass : string;
    // The tall player's height, while typing in it on the page.
    tallHeight : number | null;
    // The chat's height under the picture, while typing in it on the page.
    sideHeight : number | null;
}

// The least room for the chat with the keyboard up: a few messages and the field.
const CHAT_ROOM = 140;

// The tall player's least height for that: its chat is over its lower three fifths (_chat-layouts.scss, a phone held
// upright), over the picture's foot where the player is short.
const TALL_ROOM = Math.ceil( CHAT_ROOM / 0.58 );

const NO_SIZES = { side: null, tall: null };

export function useKeyboardFit( typing : Typing | null, view : { fullscreen : boolean, tall : boolean, stage : () => HTMLElement | null, side : () => HTMLElement | null } ) : KeyboardFit {
    const [ sizes, setSizes ] = useState<{ side : number | null, tall : number | null }>( NO_SIZES );
    const page = typing !== null && typing.up && ! view.fullscreen;

    // On the page, as the keyboard rises and until it settles (the room shrinks over several frames, and the first one
    // shorter than a keyboard's bar is not yet its height): what goes where, measured as the browser has laid it out, and
    // the page scrolled only as far as it must. All in one commit, so that at a tap taken over (useTyping) it is done
    // before the field has the focus. The room keeps its height while the reader scrolls, so nothing here follows their
    // scrolling. The picture used to be brought to the room's top at every tap, a jump of the video up wherever it stood a
    // little lower, under a site's header.
    useLayoutEffect( () => {
        if( ! page || ! typing ){
            setSizes( NO_SIZES );
            return;
        }

        const stage = view.stage();
        const side = view.side();
        const s = stage?.getBoundingClientRect();
        const c = side?.getBoundingClientRect();
        const under = Boolean( ! view.tall && s && c && side?.contains( typing.field ) && Math.abs( c.top - s.bottom ) < 2 && Math.abs( c.left - s.left ) < 2 );

        if( s && ( view.tall || under ) ){
            // Where the stage's top goes in the room: where it is, in the room where it was cut at the top, or up as far as
            // leaves the chat its least (never past the room's top, where the room has not that much under the picture).
            const least = view.tall ? TALL_ROOM : s.height + CHAT_ROOM;
            const top = Math.min( Math.max( s.top, typing.rectTop ), Math.max( typing.rectTop, typing.rectBottom - least ) );
            // The tall player from there to the keyboard, or the chat from the picture's foot to it.
            const reach = typing.rectBottom - top;
            setSizes( view.tall ? { side: null, tall: Math.round( reach ) } : { side: Math.round( Math.max( CHAT_ROOM, reach - s.height ) ), tall: null } );
            if( Math.abs( s.top - top ) > 1 ) window.scrollBy( 0, s.top - top );
            return;
        }

        setSizes( NO_SIZES );
        const by = typing.field.getBoundingClientRect().bottom - ( typing.rectBottom - 8 );
        if( by > 1 ) window.scrollBy( 0, by );
    }, [ page, typing?.rises, typing?.height, view.tall ] );

    const full = typing !== null && view.fullscreen;

    return {
        shellStyle: full && typing ? { height: typing.height + 'px', transform: 'translateY(' + typing.top + 'px)' } : undefined,
        shellClass: 'wplus-live-stream-shell' + ( full ? ' wplus-live-stream-shell--typing' : '' ),
        tallHeight: page ? sizes.tall : null,
        sideHeight: page ? sizes.side : null
    };
}
