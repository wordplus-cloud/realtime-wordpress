import React, { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import IconButton from "../../primitives/icon-button.tsx";
import { isFirefox, isMobile } from "../../inc/functions/browser-info.ts";
import { __, _nx, _x, sprintf } from "../../inc/globals.ts";
import useEmptyMark from "../../inc/hooks/empty-mark.ts";

// The composer's row, Better Messages' (its composer.tsx): the attachment button, the editor, the counter, the
// formatting and picker buttons, the camera, and the accent slot that is the microphone with nothing to send and Send
// once there is. A view: whoever draws it owns the editor's content and what each button does. Better Messages keeps
// its editor (mentions, formatting, drafts, emoji images), its recorders, its attachments and its pickers; an app's
// Chat (src/sdk/chat.tsx) types plain text into it.
//
// Styles: styles/chat/_composer.scss.

/** The counter shows from 60% of the length limit. */
const COUNTER_THRESHOLD = 0.6;

export interface ComposerRowProps {
    hostRef        : React.RefObject<HTMLDivElement | null>;
    /** The editable element itself, for a host that reads or sets its content. */
    editableRef?   : React.RefObject<HTMLDivElement | null>;
    onInput        : ( e: React.FormEvent<HTMLDivElement> ) => void;
    onCompositionEnd? : ( e: React.CompositionEvent<HTMLDivElement> ) => void;
    // The native beforeinput, for its inputType: React's onBeforeInput is a polyfill built on other events and does
    // not carry one.
    onBeforeInput? : ( e: InputEvent ) => void;
    placeholder    : string;
    disabled?      : boolean;
    maxLength      : number;
    charCount      : number;
    onKeyDown      : ( e: KeyboardEvent<HTMLDivElement> ) => void;
    onPaste?       : ( e: React.ClipboardEvent<HTMLDivElement> ) => void;
    onSend         : () => void;
    canSend        : boolean;
    hasContent     : boolean;
    sending?       : boolean;
    isEdit?        : boolean;
    limited        : boolean;
    attachCount?   : number;
    canRecordVoice : boolean;
    canRecordVideo : boolean;
    onStartVoice?  : () => void;
    onStartVideo?  : () => void;
    onAttachClick? : ( e: React.MouseEvent ) => void;
    /** The attachment button's name and tooltip in an app's words, however many are added: the package's by default. */
    attachLabel?   : string;
    /** Send's name and tooltip in an app's words, while the message is within its length: the package's by default. */
    sendLabel?     : string;
    /**
     * What stands in the accent slot instead of the microphone and the icon Send, while not editing and within the
     * length: a host's own Send, such as the kit's SendButton with its word and split.
     * A slot rather than SendButton's props, so a host that never draws it (the visitor panel) never carries it.
     */
    sendSlot?      : ReactNode;
    // Absent when no picker is available at all: the button is then not drawn.
    onEmojiClick?  : ( e: React.MouseEvent ) => void;
    pickerLabel?   : string;
    // What the picker opens with, so the button says so: the smile while it has emoji, the sticker or the GIF badge
    // where it has none (a phone, whose keyboard carries the emoji, or a site with the emoji picker off). The smile
    // over a GIF search read as an emoji button that opened the wrong thing.
    pickerIcon?    : "smile" | "sticker" | "gif";
    /** A points balance beside the buttons (Better Messages' myCRED and GamiPress), the host's. */
    points?        : ReactNode;
    afterButtonHtml? : string;
    // Present when the formatting bar lives behind a button of its own.
    formatToggle?  : { open: boolean; onToggle: () => void };
}

export function ComposerRow( {
    hostRef,
    editableRef: givenEditableRef,
    onInput,
    onCompositionEnd,
    onBeforeInput,
    placeholder,
    disabled,
    maxLength,
    charCount,
    onKeyDown,
    onPaste,
    onSend,
    canSend,
    hasContent,
    sending,
    isEdit,
    limited,
    attachCount = 0,
    canRecordVoice,
    canRecordVideo,
    onStartVoice,
    onStartVideo,
    onAttachClick,
    attachLabel: givenAttachLabel,
    sendLabel,
    sendSlot,
    onEmojiClick,
    pickerLabel,
    pickerIcon = "smile",
    points,
    afterButtonHtml,
    formatToggle,
}: ComposerRowProps ) {
    const ownEditableRef = useRef<HTMLDivElement | null>( null );
    const editableRef = givenEditableRef ?? ownEditableRef;
    // For the placeholder, in place of :empty (the hook says why).
    useEmptyMark( editableRef );
    const beforeInputRef = useRef( onBeforeInput );
    beforeInputRef.current = onBeforeInput;
    useEffect( () => {
        const el = editableRef.current;
        if ( ! el ) return;
        const listener = ( e: Event ) => beforeInputRef.current?.( e as InputEvent );
        el.addEventListener( "beforeinput", listener );
        return () => el.removeEventListener( "beforeinput", listener );
    }, [] );
    // Integrations key their mobile layout off this body class: while the on-screen keyboard is up, FluentCommunity
    // hides its bottom nav and hands the messenger that space. The teardown matters as much as the handlers:
    // unmounting while focused fires no blur, and the page would stay in the keyboard layout with its nav gone.
    //
    // A blur gives the class up a task later, not in the blur itself. A tap on one of this row's buttons takes the
    // focus at its press, and the browser hit-tests the release at the same point in the same task: dropped there and
    // then, the class brought FluentCommunity's nav back and gave an installed app's composer back its bottom band, so
    // the button had moved off the finger and the click went to whatever was under it. The first tap on Send only
    // folded the keyboard (from a support report). The class stays while the focus is in any composer's editor, the next one
    // included.
    const unfocusTimer = useRef<ReturnType<typeof setTimeout> | undefined>( undefined );
    useEffect( () => () => {
        clearTimeout( unfocusTimer.current );
        document.body.classList.remove( "wplus-reply-area-focused" );
    }, [] );
    const onEditableFocus = () => {
        clearTimeout( unfocusTimer.current );
        document.body.classList.add( "wplus-reply-area-focused" );
    };
    const onEditableBlur = () => {
        clearTimeout( unfocusTimer.current );
        unfocusTimer.current = setTimeout( () => {
            const active = document.activeElement;
            if ( document.hasFocus() && active instanceof HTMLElement && active.classList.contains( "wplus-composer__editable" ) ) return;
            document.body.classList.remove( "wplus-reply-area-focused" );
        }, 0 );
    };
    // Firefox leaves the caret of a click past a mention inside the chip, where nothing can be typed, and at the end
    // of a field that ends in one every click there lands that way: the caret moves to just after the chip.
    const onEditableClick = () => {
        if ( ! isFirefox() ) return;
        const sel = window.getSelection();
        const node = sel && sel.isCollapsed ? sel.anchorNode : null;
        const chip = ( node instanceof Element ? node : node?.parentElement )?.closest( ".wplus-inline-mention" );
        if ( ! sel || ! chip || ! editableRef.current?.contains( chip ) ) return;
        const range = document.createRange();
        range.setStartAfter( chip );
        range.collapse( true );
        sel.removeAllRanges();
        sel.addRange( range );
    };
    const showCounter = limited && charCount / maxLength >= COUNTER_THRESHOLD;
    const counterWarn = limited && charCount > maxLength * 0.9;
    const overLimit = limited && charCount > maxLength;
    const attachLabel = givenAttachLabel ? givenAttachLabel : attachCount > 0
        ? sprintf(
            _nx(
                "%s attachment added, click to add more attachments",
                "%s attachments added, click to add more attachments",
                attachCount,
                "\"Add attachment\" button tooltip with added files",
                "bp-better-messages",
            ),
            attachCount,
        )
        : _x( "Add attachment", "\"Add attachment\" button tooltip", "bp-better-messages" );

    return (
        <div className="wplus-composer__row" data-edit={ isEdit ? 1 : undefined }>
            { onAttachClick && (
                <div className="wplus-composer__attach-wrap">
                    { /* A paperclip, as 2.0's. keepFocus: the press opens a menu about the editor, so it must not take
                         the editor's caret, which on a phone is the on-screen keyboard. */ }
                    <IconButton icon="paperclip" label={ attachLabel } size={ 18 } keepFocus
                                onClick={ onAttachClick } />
                    { attachCount > 0 && (
                        <span className="wplus-composer__attach-badge">{ attachCount }</span>
                    ) }
                </div>
            ) }

            { /* 2.0's wplus-editor DOM shape: wrapper + div.wplus-editor-content. */ }
            <div ref={ hostRef } className="wplus-editor wplus-composer__editor">
                { /* A text field to a screen reader, named by its placeholder: a bare contenteditable is read as a
                     group with no name, or not at all. */ }
                <div
                    ref={ editableRef }
                    className="wplus-editor-content wplus-composer__editable notranslate wp-exclude-emoji"
                    { ...( { placeholder } as Record<string, string> ) }
                    role="textbox"
                    aria-multiline="true"
                    aria-label={ placeholder || undefined }
                    aria-disabled={ disabled ? "true" : undefined }
                    contentEditable={ ! disabled }
                    suppressContentEditableWarning
                    data-no-translation={ true }
                    onInput={ onInput }
                    onCompositionEnd={ onCompositionEnd }
                    onKeyDown={ onKeyDown }
                    onPaste={ onPaste }
                    onClick={ onEditableClick }
                    onFocus={ onEditableFocus }
                    onBlur={ onEditableBlur }
                />
            </div>

            { showCounter && (
                <span className="wplus-composer__counter" data-warn={ counterWarn ? 1 : undefined }>
                    { charCount }/{ maxLength }
                </span>
            ) }

            { points && (
                <span className="wplus-composer__points">{ points }</span>
            ) }

            { /* keepFocus: the bar it opens acts on the editor's selection. */ }
            { formatToggle && (
                <IconButton icon="textFormat" className="wplus-composer__format"
                            label={ formatToggle.open
                                ? _x( "Hide formatting", "Composer formatting button tooltip", "bp-better-messages" )
                                : _x( "Formatting", "Composer formatting button tooltip", "bp-better-messages" ) }
                            size={ 18 } keepFocus active={ formatToggle.open }
                            onClick={ formatToggle.onToggle } />
            ) }

            { /* keepFocus on a computer, as 2.0's smile button had it: a picked emoji goes in at the caret. */ }
            { onEmojiClick && (
                <IconButton icon={ pickerIcon } className="wplus-composer__picker" label={ pickerLabel ?? "" }
                            size={ 18 } keepFocus={ ! isMobile() } onClick={ onEmojiClick } />
            ) }

            { /* The camera beside the microphone while nothing is typed: one click records a video message. */ }
            { ! hasContent && ! isEdit && canRecordVideo && (
                <IconButton icon="video" label={ __( "Record Video Message", "bp-better-messages" ) }
                            size={ 18 } onClick={ onStartVideo } />
            ) }

            { /* The accent slot: with nothing to send it is the microphone, once there is text or files it is Send.
                 Over the length limit it stays Send, greyed, and a press still reaches onSend, which says why.
                 keepFocus on a computer, so the next message can be typed at once. */ }
            { ( sendSlot && ! isEdit && ! overLimit ) ? (
                // The host's own Send, such as SendButton with its word and split.
                sendSlot
            ) : ( ! hasContent && ! isEdit && ! sending && canRecordVoice ) ? (
                <IconButton icon="mic"
                            label={ __( "Record Voice Message", "bp-better-messages" ) }
                            emphasis="accent" size={ 18 }
                            onClick={ onStartVoice } />
            ) : (
                <IconButton icon={ sending ? "spinner" : ( isEdit ? "check" : "send" ) }
                            label={ overLimit
                                ? ( isEdit
                                    ? sprintf( _x( "Message is too long. Maximum allowed length is %d characters", "Save button tooltip when over limit", "bp-better-messages" ), maxLength )
                                    : sprintf( _x( "Message is too long. Maximum allowed length is %d characters", "Send button tooltip when over limit", "bp-better-messages" ), maxLength ) )
                                : ( isEdit
                                    ? _x( "Save Message", "\"Edit message\" button tooltip", "bp-better-messages" )
                                    : sendLabel || __( "Send Message", "bp-better-messages" ) ) }
                            emphasis="accent" size={ 18 }
                            className={ overLimit ? "wplus-composer__send--over" : undefined }
                            disabled={ ! canSend && ! isEdit && ! overLimit }
                            keepFocus={ ! isMobile() }
                            onClick={ onSend } />
            ) }

            { /* Add-ons put controls next to Send (better_messages_send_button_after in Better Messages). */ }
            { afterButtonHtml ? (
                <span className="wplus-composer__after" dangerouslySetInnerHTML={{ __html: afterButtonHtml }} />
            ) : null }
        </div>
    );
}
