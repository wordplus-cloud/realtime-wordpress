import { useEffect, useRef, type RefObject } from "react";

/**
 * What fills the window from the browser's top layer (a popover the page shows) or the screen (the element in full
 * screen) hides whatever the page then opens on its body, whatever its z-index: a reaction strip, a tooltip or a menu
 * of a chat beside it, drawn by another script. While `active`, each element added to the body that is fixed to the
 * window is lifted into the top layer after `root`, so it shows over it, and carries `attribute`; each goes back among
 * the page's elements once `active` ends. What lifts itself (a popover of its own), what holds `root` and what is not
 * fixed to the window are left as they are. The live stream's player (streams/player.tsx) and a call filling the window
 * with the chat beside it (calls/call-screen.tsx) use it.
 */
export function useLiftOver( active: boolean, root: RefObject<Element | null> | ( () => Element | null ), attribute: string ) {
    const rootOf = useRef( root );
    rootOf.current = root;

    useEffect( () => {
        if ( ! active || typeof MutationObserver === 'undefined' || typeof HTMLElement === 'undefined' || ! ( 'showPopover' in HTMLElement.prototype ) ) return;

        const current = () => {
            const given = rootOf.current;
            return typeof given === 'function' ? given() : given.current;
        };
        const lifted = new Set<HTMLElement>();
        const lift = ( node: Node ) => {
            if ( ! ( node instanceof HTMLElement ) || node.hasAttribute( 'popover' ) ) return;
            const held = current();
            if ( held && node.contains( held ) ) return;
            if ( getComputedStyle( node ).position !== 'fixed' ) return;

            unboxLifted( attribute );
            node.setAttribute( 'popover', 'manual' );
            node.setAttribute( attribute, '' );
            try {
                node.showPopover();
                lifted.add( node );
            } catch {
                node.removeAttribute( 'popover' );
                node.removeAttribute( attribute );
            }
        };
        // Taken off the page by its own script, as a lightbox does as it closes: out of the page a popover is closed, and
        // the same element put back (the lightbox's next open) would stay hidden as a closed popover, so it is lifted
        // again as new.
        const drop = ( node: Node ) => {
            if ( ! ( node instanceof HTMLElement ) || ! lifted.has( node ) ) return;
            lifted.delete( node );
            try {
                node.hidePopover();
            } catch {
                // Closed already with its removal.
            }
            node.removeAttribute( 'popover' );
            node.removeAttribute( attribute );
        };
        const observer = new MutationObserver( ( records ) => {
            for ( const record of records ) {
                record.removedNodes.forEach( drop );
                record.addedNodes.forEach( lift );
            }
        } );
        observer.observe( document.body, { childList: true } );

        return () => {
            observer.disconnect();
            for ( const node of lifted ) {
                try {
                    node.hidePopover();
                } catch {
                    // Gone from the page, or no longer in the top layer.
                }
                node.removeAttribute( 'popover' );
                node.removeAttribute( attribute );
            }
        };
    }, [ active, attribute ] );
}

/**
 * The box, frame and colours the browser gives a popover, taken off what is lifted (`attribute`), so it is drawn as its
 * own styles draw it. Of no weight, so any rule of its own comes first.
 */
export function liftedStyle( attribute: string ): string {
    return ':where([' + attribute + ']){inset:auto;width:auto;height:auto;margin:0;padding:0;border:0;overflow:visible;color:inherit;background:transparent}';
}

const unboxed = new Set<string>();

function unboxLifted( attribute: string ) {
    if ( unboxed.has( attribute ) || typeof CSSStyleSheet === 'undefined' || ! ( 'adoptedStyleSheets' in document ) ) return;
    try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync( liftedStyle( attribute ) );
        document.adoptedStyleSheets = [ ...document.adoptedStyleSheets, sheet ];
        unboxed.add( attribute );
    } catch {
        // Drawn with a popover's frame, then, but over what fills the window.
    }
}
