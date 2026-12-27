import { useLayoutEffect, type RefObject } from "react";

/** Whether a field holds nothing, as :empty reads it: no element in it and no text. */
export function isEmptyField( field: Node ): boolean {
    for( let node = field.firstChild; node; node = node.nextSibling ){
        if( node.nodeType === Node.ELEMENT_NODE ) return false;
        if( node.nodeType === Node.TEXT_NODE && ( node as Text ).length > 0 ) return false;
    }
    return true;
}

/**
 * Keeps `data-empty` on a typed field while it holds nothing, for its placeholder (`[data-empty]::before`).
 *
 * Not `:empty`, though it says the same. A rule with `:empty` on the field has Chromium check its emptiness again at
 * every change of a lone text node in it, which is every key typed, and a page whose stylesheet has `:empty` anywhere
 * inside a `:has()` then has its whole style recalculated for each: 18 ms a key on www.wordplus.org's Messages page,
 * whose theme has `.poly-contact-way-label:has(+ .poly-contact-way-text:not(:empty))`, against 0.1 ms with the field
 * matched by no `:empty`. The attribute changes only when the field empties or fills.
 */
export default function useEmptyMark( ref: RefObject<HTMLElement | null> ): void {
    useLayoutEffect( () => {
        const field = ref.current;
        if( ! field ) return;

        const mark = () => {
            field.toggleAttribute( "data-empty", isEmptyField( field ) );
        };
        mark();

        // A batch of changes is read once, before the page is drawn again.
        const watch = new MutationObserver( mark );
        watch.observe( field, { childList: true, characterData: true, subtree: true } );
        return () => watch.disconnect();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [] );
}
