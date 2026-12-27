import {useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject} from "react";
import {Icon, type IconName} from "./icons.tsx";
import {sharedMenus} from "../../inc/shared-page.ts";

// A button that opens a menu above or below it: the player's settings, the studio's devices. It closes on
// a choice, on Escape (focus back on its button), on Tab (focus moving on from its button), and on a click elsewhere;
// the arrow keys move between its items, Home and End to the first and the last, and a letter to the next item
// starting with it.
//
// Where the page has the WordPlus SDK's menus (shared.ts), they place it, as every WordPlus plugin's menu: in the top
// layer, over the player in full screen and out of any box that would cut it off, inside the window, on the side of
// its button with room, with its button as the page moves; and they close it (a press outside, whose click goes
// nowhere, and Escape). Without them (a page without the SDK: an app, the script-tag embed) it places itself the same
// way (placeOwn), in the top layer where the browser has popovers, and otherwise by its own CSS beside its button, on
// the side with room.

// Between the button and its menu: above it, below it.
const GAP_UP = 8;
const GAP_DOWN = 6;
// The clearance from the window's edges.
const EDGE = 8;

// A menu without the SDK's menus, beside its button: on the side asked where it fits or has more room than the other,
// no taller than that side has room for (scrolling the rest), inside the window. Lifted into the top layer, it is
// placed at a fixed point; left where it is, it opens up or down from its button by its CSS.
function placeOwn( list : HTMLElement, anchor : HTMLElement, up : boolean, end : boolean, lifted : boolean ){
    const at = anchor.getBoundingClientRect();
    const doc = document.documentElement;
    const vw = doc.clientWidth || window.innerWidth;
    const vh = doc.clientHeight || window.innerHeight;
    const above = at.top - GAP_UP - EDGE;
    const below = vh - EDGE - at.bottom - GAP_DOWN;

    list.style.maxHeight = '';
    const h = list.offsetHeight;
    if( h > ( up ? above : below ) && ( up ? below : above ) > ( up ? above : below ) ) up = ! up;
    const room = Math.max( 0, up ? above : below );
    if( h > room ) list.style.maxHeight = room + 'px';

    if( lifted ){
        const w = list.offsetWidth;
        const left = end ? at.right - w : at.left;
        list.style.left = Math.round( Math.max( EDGE, Math.min( vw - EDGE - w, left ) ) ) + 'px';
        list.style.top = Math.round( up ? at.top - GAP_UP - list.offsetHeight : at.bottom + GAP_DOWN ) + 'px';
        return;
    }
    list.style.top = up ? 'auto' : 'calc(100% + ' + GAP_DOWN + 'px)';
    list.style.bottom = up ? 'calc(100% + ' + GAP_UP + 'px)' : 'auto';
}

// A menu or a card open beside its button: placed in the top layer, by the SDK's menus where the page has them, and here
// without them (placeOwn). `close` is told whether the focus was in it, so its button gets it back.
export function useBeside( open : boolean, button : RefObject<HTMLElement | null>, panel : RefObject<HTMLElement | null>, up : boolean, end : boolean, close : ( refocus : boolean ) => void ){
    // Handed to the SDK's menus, at the point beside its button where it opens, growing up from above it.
    useLayoutEffect( () => {
        const menus = sharedMenus();
        const list = panel.current;
        const anchor = button.current;
        if( ! open || ! menus || ! list || ! anchor ) return;

        // Measured as wide as it will be there: no wider than the window less its edges, as the SDK's menus cap it.
        // Measured at its CSS's narrower cap, its point was for a narrower menu: in Safari on an iPhone the Settings
        // menu in full screen then ran past the window's edge as it widened, and was drawn sliding back in for a fifth
        // of a second, its note dropping a line as it went.
        list.style.maxWidth = ( ( document.documentElement.clientWidth || window.innerWidth ) - EDGE * 2 ) + 'px';
        const at = anchor.getBoundingClientRect();
        const handle = menus.open( list, {
            anchor,
            x: end ? at.right - list.offsetWidth : at.left,
            y: up ? at.top - GAP_UP : at.bottom + GAP_DOWN,
            origin: up ? 'bottom' : 'top',
            lift: true,
            // Escape gives the button its focus back; a press elsewhere leaves it where the press puts it.
            onClose: () => close( list.contains( document.activeElement ) )
        } );
        return () => handle.close();
    }, [ open ] );

    // Without the SDK's menus: placed here (placeOwn), again as the page scrolls or the window changes.
    useLayoutEffect( () => {
        const list = panel.current;
        const anchor = button.current;
        if( ! open || sharedMenus() || ! list || ! anchor ) return;

        let lifted = false;
        if( typeof list.showPopover === 'function' ){
            list.setAttribute( 'popover', 'manual' );
            Object.assign( list.style, { position: 'fixed', inset: 'auto', margin: '0' } );
            try {
                list.showPopover();
                lifted = true;
            } catch {
                // Not in the top layer, then: placed by its CSS beside its button.
                list.removeAttribute( 'popover' );
                Object.assign( list.style, { position: '', inset: '', margin: '' } );
            }
        }

        const place = () => placeOwn( list, anchor, up, end, lifted );
        place();
        window.addEventListener( 'scroll', place, true );
        window.addEventListener( 'resize', place );
        return () => {
            window.removeEventListener( 'scroll', place, true );
            window.removeEventListener( 'resize', place );
            if( lifted ){
                try {
                    list.hidePopover();
                } catch {}
            }
        };
    }, [ open ] );
}

export function MenuButton( props : {
    icon : IconName;
    label : string;
    // Shown beside the icon; without it the button is the icon alone, named by `label`.
    text? : string;
    // A chevron after the text, where a button of the studio's bar opens a choice rather than doing it.
    chevron? : boolean;
    className? : string;
    // Which way it opens from the button (default up, as from the player's bar).
    placement? : 'up' | 'down';
    align? : 'start' | 'end';
    children : ( close : () => void ) => ReactNode;
} ){
    const [ open, setOpen ] = useState( false );
    const box = useRef<HTMLDivElement>( null );
    const button = useRef<HTMLButtonElement>( null );
    const menu = useRef<HTMLDivElement>( null );
    const id = useId();

    const close = ( refocus = true ) => {
        setOpen( false );
        if( refocus ) button.current?.focus();
    };

    useBeside( open, button, menu, ( props.placement ?? 'up' ) === 'up', ( props.align ?? 'end' ) === 'end', close );

    useEffect( () => {
        if( ! open ) return;

        // The checked item, or the first that can be done, takes focus.
        const items = menu.current ? [ ...menu.current.querySelectorAll<HTMLElement>( '[role^="menuitem"]:not([disabled])' ) ] : [];
        ( items.find( ( i ) => i.getAttribute( 'aria-checked' ) === 'true' ) ?? items[0] )?.focus();

        // The SDK's menus close it themselves.
        if( sharedMenus() ) return;

        const outside = ( event : PointerEvent ) => {
            if( box.current && ! box.current.contains( event.target as Node ) ) close( false );
        };
        document.addEventListener( 'pointerdown', outside );
        return () => document.removeEventListener( 'pointerdown', outside );
    }, [ open ] );

    const onKeyDown = ( event : KeyboardEvent ) => {
        if( event.key === 'Escape' ){
            event.preventDefault();
            event.stopPropagation();
            close();
            return;
        }

        // Tab leaves the menu as it leaves its button: closed, the focus going on from the button.
        if( event.key === 'Tab' ){
            close();
            return;
        }

        const items = menu.current ? [ ...menu.current.querySelectorAll<HTMLElement>( '[role^="menuitem"]:not([disabled])' ) ] : [];
        const at = items.indexOf( document.activeElement as HTMLElement );
        let next = -1;
        if( event.key === 'ArrowDown' ) next = ( at + 1 ) % items.length;
        else if( event.key === 'ArrowUp' ) next = ( at - 1 + items.length ) % items.length;
        else if( event.key === 'Home' ) next = 0;
        else if( event.key === 'End' ) next = items.length - 1;
        else if( event.key.length === 1 && /\S/.test( event.key ) && ! event.ctrlKey && ! event.metaKey && ! event.altKey ){
            // The next item after this one whose name starts with the letter.
            const letter = event.key.toLocaleLowerCase();
            const order = [ ...items.slice( at + 1 ), ...items.slice( 0, at + 1 ) ];
            const found = order.find( ( item ) => ( item.querySelector( '.wplus-live-stream-menu__label' )?.textContent ?? item.textContent ?? '' ).trim().toLocaleLowerCase().startsWith( letter ) );
            next = found ? items.indexOf( found ) : -1;
        }
        if( next < 0 ) return;
        event.preventDefault();
        items[ next ]?.focus();
    };

    return (
        <div ref={ box } className={ 'wplus-live-stream-menu' + ( props.className ? ' ' + props.className : '' ) }>
            <button
                ref={ button }
                type="button"
                className={ 'wplus-live-stream-menu__button' + ( props.text ? '' : ' wplus-live-stream-icon-button' ) + ( open ? ' wplus-live-stream-menu__button--open' : '' ) }
                aria-haspopup="menu"
                aria-expanded={ open }
                aria-controls={ open ? id : undefined }
                aria-label={ props.text ? undefined : props.label }
                data-wplus-live-stream-tip={ props.text || open ? undefined : props.label }
                onClick={ () => setOpen( ! open ) }
            >
                <Icon name={ props.icon } />
                { props.text && <span>{ props.text }</span> }
                { props.text && props.chevron && <span className="wplus-live-stream-menu__chevron" aria-hidden="true"><Icon name="chevron-down" /></span> }
            </button>
            { open && (
                <div
                    ref={ menu }
                    id={ id }
                    role="menu"
                    aria-label={ props.label }
                    className={ 'wplus-live-stream-menu__list wplus-live-stream-menu__list--' + ( props.placement ?? 'up' ) + ' wplus-live-stream-menu__list--' + ( props.align ?? 'end' ) }
                    onKeyDown={ onKeyDown }
                >
                    { props.children( () => close() ) }
                </div>
            ) }
        </div>
    );
}

export function MenuHeading( props : { children : ReactNode } ){
    return <div className="wplus-live-stream-menu__heading" role="presentation">{ props.children }</div>;
}

// One of a set of choices, ticked when chosen; `hint` beside its name, `note` under it. An empty `hint` keeps its room
// for one that comes while the menu is open (Auto's height), so the menu stays the size it opened at.
export function MenuChoice( props : { checked : boolean, onSelect : () => void, children : ReactNode, hint? : string, note? : string } ){
    return (
        <button type="button" role="menuitemradio" aria-checked={ props.checked } className="wplus-live-stream-menu__item" onClick={ props.onSelect }>
            <span className="wplus-live-stream-menu__tick">{ props.checked && <Icon name="check" /> }</span>
            <span className="wplus-live-stream-menu__label">
                { props.children }
                { props.note && <span className="wplus-live-stream-menu__note">{ props.note }</span> }
            </span>
            { props.hint !== undefined && <span className="wplus-live-stream-menu__hint">{ props.hint }</span> }
        </button>
    );
}

// Something on or off on its own, ticked while on (music's Stereo and Loss protection); `note` under its name.
export function MenuToggle( props : { checked : boolean, onSelect : () => void, children : ReactNode, note? : string } ){
    return (
        <button type="button" role="menuitemcheckbox" aria-checked={ props.checked } className="wplus-live-stream-menu__item" onClick={ props.onSelect }>
            <span className="wplus-live-stream-menu__tick">{ props.checked && <Icon name="check" /> }</span>
            <span className="wplus-live-stream-menu__label">
                { props.children }
                { props.note && <span className="wplus-live-stream-menu__note">{ props.note }</span> }
            </span>
        </button>
    );
}

// Something to do; `note` under its name saying what it does, `disabled` while it cannot be done yet.
export function MenuItem( props : { onSelect : () => void, children : ReactNode, icon? : IconName, danger? : boolean, note? : string, disabled? : boolean } ){
    return (
        <button type="button" role="menuitem" className={ 'wplus-live-stream-menu__item' + ( props.danger ? ' wplus-live-stream-menu__item--danger' : '' ) } disabled={ props.disabled } onClick={ props.onSelect }>
            <span className="wplus-live-stream-menu__tick">{ props.icon && <Icon name={ props.icon } /> }</span>
            <span className="wplus-live-stream-menu__label">
                { props.children }
                { props.note && <span className="wplus-live-stream-menu__note">{ props.note }</span> }
            </span>
        </button>
    );
}
