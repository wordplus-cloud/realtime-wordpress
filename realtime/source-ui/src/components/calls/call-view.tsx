import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, type MutableRefObject } from "react";
import { _x } from "../../inc/globals.ts";
import { CallContext, type CallContextInterface } from "./context.ts";
import Tooltip from "../helpers/tooltip.tsx";
import Icon from "../../primitives/icons.tsx";
import type { PipControl } from "./group-pip.tsx";
import { DockMore } from "./call-dock.tsx";

/**
 * How big the call is drawn: in its place on the page, filling the browser window (`windowed`), or the whole screen
 * (the call's own full screen, `fullScreenEnabled`). Expand fills the window first, where a call on a phone or beside a
 * chat is big enough without leaving the browser, and from there Full Screen takes the whole screen; leaving the whole
 * screen (the browser's Escape among the ways) comes back to the window, and Collapse or Escape to the page. The window
 * needs nothing from the browser, so a page without full screen (Safari on an iPhone) expands too. The call screen
 * keeps `windowed` (call-screen.tsx); the layouts draw the controls (`fullScreenItems`). `pip`, a group call's window
 * over the others (group-pip.tsx), where the browser has one to offer.
 *
 * Where the host has the chat beside the call in an element of its own (the context's `windowElement`), that element
 * fills the window with the call in it, and `chatInWindow` keeps the dock's Show Chat / Hide Chat while the call is
 * expanded. On Full Screen it stays over the page in the top layer, and the host takes the whole page to the screen.
 */
export interface CallView {
    windowed: boolean,
    setWindowed: ( on: boolean ) => void,
    pip?: PipControl | null,
    chatInWindow?: boolean,
}

/** What the host's element carries while it fills the window, or the screen from there, with the call in it. */
export const CALL_WINDOW_ATTRIBUTE = 'data-wplus-call-window';

/** What the page opens on its body over that element carries, lifted after it (inc/lift-over.ts). */
export const CALL_LIFTED_ATTRIBUTE = 'data-wplus-call-lifted';

export const CallViewContext = createContext<CallView>( {
    windowed: false,
    setWindowed: () => {},
} );

/**
 * Whether the call covers the page, filling the window or the screen: no chat beside it to show or hide then, but where
 * the host's element fills the window with the chat in it (`CallView.chatInWindow`).
 */
export function useCallExpanded(): boolean {
    const { fullScreenEnabled } = useContext<CallContextInterface>( CallContext );
    return useContext( CallViewContext ).windowed || !! fullScreenEnabled;
}

/**
 * The call over everything on the page, in the browser's top layer: a popover the page shows. Fixed and at the top of
 * the z-order alone, it stayed under a site's header, sidebar and headings wherever an element around the messenger
 * made a stacking context of its own, which no z-index inside it can leave. Without popovers (a browser older than
 * 2024) the fixed position is all there is. `drop` takes it out again: before Full Screen too, as a popover showing is
 * hidden by the browser's full screen and would stay hidden.
 */
export function liftCall( element: HTMLElement | null | undefined ) {
    if ( ! element || typeof element.showPopover !== 'function' ) return;
    element.setAttribute( 'popover', 'manual' );
    try {
        if ( ! element.matches( ':popover-open' ) ) element.showPopover();
    } catch {
        element.removeAttribute( 'popover' );
    }
}

export function dropCall( element: HTMLElement | null | undefined ) {
    if ( ! element || ! element.hasAttribute( 'popover' ) ) return;
    try {
        if ( element.matches( ':popover-open' ) ) element.hidePopover();
    } catch {}
    element.removeAttribute( 'popover' );
}

/**
 * The call in the top layer exactly while it fills the window and is not the whole screen: lifted on Expand and on
 * coming back from the whole screen, dropped on Collapse and at the call's end. `host`, the host's element that fills
 * the window in its place, the chat beside the call in it (the context's `windowElement`).
 */
export function useLiftedCall( wrapper: MutableRefObject<HTMLElement | null>, lifted: boolean, host: HTMLElement | null = null ) {
    const last = useRef<HTMLElement | null>( null );

    useLayoutEffect( () => {
        const element = host ?? wrapper.current;
        if ( last.current && last.current !== element ) dropCall( last.current );
        last.current = element;
        if ( lifted ) liftCall( element );
        else dropCall( element );
    }, [ lifted, host ] );

    useLayoutEffect( () => () => {
        dropCall( last.current );
        dropCall( wrapper.current );
    }, [] );
}

/**
 * While the call fills the window: the page under it doesn't scroll, and Escape collapses it (a menu open in the call
 * takes its Escape first, moderation-panels.tsx, and a dialog the app draws over it, UiHost.confirm, keeps its own).
 * Not an Escape taken already, nor one pressed while typing: a field's own (a search cleared, the chat's reply or
 * edit given up, with the chat beside the call). Nor one pressed in what the page opened over the call (lifted,
 * `CALL_LIFTED_ATTRIBUTE`), which takes it: a picture's lightbox, which has the focus while open, closes on Escape and
 * leaves it to others.
 */
export function useWindowedPage( windowed: boolean, collapse: () => void ) {
    useEffect( () => {
        if ( ! windowed || typeof document === 'undefined' ) return;
        const root = document.documentElement;
        root.classList.add( 'wplus-call-windowed' );

        const onKey = ( event: KeyboardEvent ) => {
            if ( event.key !== 'Escape' || event.defaultPrevented || document.fullscreenElement ) return;
            const target = event.target as Element | null;
            if ( target?.closest?.( '[role="dialog"], [role="alertdialog"], [aria-modal="true"]' ) ) return;
            if ( target?.closest?.( 'input, textarea, select, [contenteditable]:not([contenteditable="false"])' ) ) return;
            if ( target?.closest?.( '[' + CALL_LIFTED_ATTRIBUTE + ']' ) ) return;
            collapse();
        };
        document.addEventListener( 'keydown', onKey );

        return () => {
            root.classList.remove( 'wplus-call-windowed' );
            document.removeEventListener( 'keydown', onKey );
        };
    }, [ windowed ] );
}

/**
 * The dock's size controls, as items the dock lays out and folds like its others (call-dock.tsx reads each label from
 * its tooltip): Expand on the page; Collapse and, where the browser has it, Full Screen in the window; Exit Full Screen
 * on the whole screen, which leaves the window too. A group call's Picture in Picture, where it has one, is in More: a
 * control used now and then, which the lean dock keeps out of the row (asked on 2026-10-30).
 */
export function fullScreenItems( call: CallContextInterface, view: CallView ) {
    const pip = view.pip &&
        <Tooltip content={_x('Picture in Picture', 'Call Controls', 'bp-better-messages')}>
            <span onClick={ view.pip.toggle } className="wplus-pic-in-pic" data-active={ view.pip.open ? 1 : undefined }>
                <Icon name="pip" size={ 20 } />
            </span>
        </Tooltip>;

    return <>{ pip && <DockMore>{ pip }</DockMore> }{ sizeItems( call, view ) }</>;
}

function sizeItems( call: CallContextInterface, view: CallView ) {
    if ( call.fullScreenEnabled ) {
        return <Tooltip content={_x('Exit Full Screen Mode', 'Group Video Chat', 'bp-better-messages')}>
            <span onClick={ () => { call.disableFullScreen(); view.setWindowed( false ); } } className="wplus-fs-disable">
                <Icon name="minimize" size={ 20 } />
            </span>
        </Tooltip>;
    }

    if ( view.windowed ) {
        return <>
            <Tooltip content={_x('Collapse', 'Call Controls', 'bp-better-messages')}>
                <span onClick={ () => view.setWindowed( false ) } className="wplus-fs-disable wplus-fs-collapse">
                    <Icon name="minimize" size={ 20 } />
                </span>
            </Tooltip>
            { call.fullScreenAvailable &&
                <Tooltip content={_x('Full Screen', 'Call Controls', 'bp-better-messages')}>
                    <span onClick={ () => {
                        // With the chat beside the call, the host's element stays over the page and the host takes
                        // the whole page to the screen: an element in full screen leaves the rest of the page out of
                        // the pointer's reach in Chromium, what is lifted over it (a menu, the picture viewer) too.
                        if ( view.chatInWindow ) {
                            call.enableFullScreen();
                            return;
                        }
                        // The call alone: out of the top layer first, in the same press the browser takes full screen
                        // from; back in if it refused, the call still filling the window.
                        const element = call.wrapper.current;
                        dropCall( element );
                        call.enableFullScreen();
                        setTimeout( () => {
                            if ( ! document.fullscreenElement && element?.matches( '.wplus-call-wrap--window, [' + CALL_WINDOW_ATTRIBUTE + ']' ) ) liftCall( element );
                        }, 600 );
                    } } className="wplus-fs-screen">
                        <Icon name="maximize" size={ 20 } />
                    </span>
                </Tooltip>
            }
        </>;
    }

    return <Tooltip content={_x('Expand', 'Call Controls', 'bp-better-messages')}>
        <span onClick={ () => view.setWindowed( true ) } className="wplus-fs-enable">
            <Icon name="maximize" size={ 20 } />
        </span>
    </Tooltip>;
}
