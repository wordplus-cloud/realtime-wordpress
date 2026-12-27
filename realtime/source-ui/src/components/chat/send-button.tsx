import React, { useEffect, useRef, useState, type KeyboardEvent } from "react";
import Icon from "../../primitives/icon.tsx";
import Btn, { keepPointerFocus } from "../../inc/helpers/btn.tsx";
import { isMobile } from "../../inc/functions/browser-info.ts";

// Send with its word, and a split beside it for the other ways to send (Send, and
// behind its arrow Send and close on ⌘ Enter). A host puts it in ComposerRow's `sendSlot`, in place of the accent icon
// button, so Better Messages keeps its icon unless it opts in, and a host that never draws it never carries it.
//
// Styles: styles/chat/_composer.scss (.wplus-composer__send-split).

export interface SendOption {
    id      : string;
    label   : string;
    /** The keys that do the same, at the end of the line ("⌘ Enter"). */
    keys?   : string;
    onSelect: () => void;
}

export interface SendOptions {
    /** The name of the arrow that opens them ("More ways to send"). */
    label: string;
    items: SendOption[];
}

export interface SendButtonProps {
    label    : string;
    onSend   : () => void;
    canSend  : boolean;
    sending? : boolean;
    tone?    : "accent" | "note";
    options? : SendOptions;
}

export function SendButton( { label, onSend, canSend, sending, tone = "accent", options }: SendButtonProps ) {
    const [ open, setOpen ] = useState( false );
    const wrap = useRef<HTMLSpanElement | null>( null );
    const arrow = useRef<HTMLElement | null>( null );
    const items = useRef<( HTMLElement | null )[]>( [] );
    const off = ! canSend;
    const split = !! options && options.items.length > 0;

    useEffect( () => {
        if ( off ) setOpen( false );
    }, [ off ] );

    // An outside press closes the menu.
    useEffect( () => {
        if ( ! open ) return;
        const away = ( e: Event ) => {
            if ( wrap.current && ! wrap.current.contains( e.target as Node ) ) setOpen( false );
        };
        document.addEventListener( "pointerdown", away, true );
        return () => document.removeEventListener( "pointerdown", away, true );
    }, [ open ] );

    // The first item takes the focus as the menu opens.
    useEffect( () => {
        if ( open ) items.current[ 0 ]?.focus();
    }, [ open ] );

    const close = ( focus: boolean ) => {
        setOpen( false );
        if ( focus ) arrow.current?.focus();
    };

    const walk = ( e: KeyboardEvent<HTMLElement> ) => {
        const list = items.current.filter( Boolean ) as HTMLElement[];
        const at = list.indexOf( document.activeElement as HTMLElement );
        if ( e.key === "Escape" ) {
            e.preventDefault();
            e.stopPropagation();
            close( true );
        } else if ( e.key === "ArrowDown" || e.key === "ArrowUp" ) {
            e.preventDefault();
            const next = e.key === "ArrowDown" ? ( at + 1 ) % list.length : ( at - 1 + list.length ) % list.length;
            list[ next ]?.focus();
        } else if ( e.key === "Home" || e.key === "End" ) {
            e.preventDefault();
            list[ e.key === "Home" ? 0 : list.length - 1 ]?.focus();
        } else if ( e.key === "Tab" ) {
            close( false );
        }
    };

    const onArrowKey = ( e: KeyboardEvent<HTMLElement> ) => {
        if ( off ) return;
        if ( e.key === "ArrowDown" || e.key === "ArrowUp" ) {
            e.preventDefault();
            setOpen( true );
        }
    };

    return (
        <span ref={ wrap } className="wplus-composer__send-split" data-tone={ tone } data-split={ split ? 1 : undefined } data-off={ off ? 1 : undefined }>
            <Btn className="wplus-composer__send-word" disabled={ off } aria-busy={ sending ? true : undefined }
                 onMouseDown={ isMobile() ? undefined : keepPointerFocus } onClick={ onSend }>
                <Icon name={ sending ? "spinner" : "send" } size={ 14 } />
                <span>{ label }</span>
            </Btn>
            { split && (
                <Btn ref={ arrow } className="wplus-composer__send-more" disabled={ off } aria-label={ options!.label } title={ options!.label }
                     aria-haspopup="menu" aria-expanded={ open } onClick={ () => setOpen( ! open ) } onKeyDown={ onArrowKey }>
                    <Icon name="chevronD" size={ 14 } />
                </Btn>
            ) }
            { split && open && (
                <span className="wplus-composer__send-menu" role="menu" aria-label={ options!.label } onKeyDown={ walk }>
                    { options!.items.map( ( item, index ) => (
                        <Btn key={ item.id } ref={ ( el: HTMLElement | null ) => { items.current[ index ] = el; } } role="menuitem"
                             className="wplus-composer__send-item" tabIndex={ -1 }
                             onClick={ () => {
                                 close( true );
                                 item.onSelect();
                             } }>
                            <span>{ item.label }</span>
                            { item.keys ? <kbd className="wplus-composer__send-keys">{ item.keys }</kbd> : null }
                        </Btn>
                    ) ) }
                </span>
            ) }
        </span>
    );
}
