import React, { useContext, useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { _x } from "../../inc/globals.ts";
import { CallContext, type CallContextInterface, type CallReaction, type CallReactions } from "./context.ts";
import { CallPopover, ModerationRow } from "./moderation-panels.tsx";
import { host } from "../../host.ts";
import Tooltip from "../helpers/tooltip.tsx";
import Icon from "../../primitives/icons.tsx";
import { EmojiGlyph } from "../helpers/emoji-glyph.tsx";
import { SHARED_PICKERS_TAG, sharedPickers, type SharedPickers } from "../../inc/shared-page.ts";

// Emoji reactions in a call (CallContextInterface.reactions): the dock's Reactions and the row of emoji it opens, the
// emoji rising over the stage with the name of who sent it, and the same emoji on the sender's tile for as long. The
// host sends and receives them and checks what arrives: these draw what `feed` holds and nothing else.

/** How long a reaction shows, rising and on its sender's tile. */
export const REACTION_SHOWN_MS = 4000;

// All layouts, including picture in picture, draw both kinds of emoji from the same feed.
export function useReactionDisplay( call: CallContextInterface ): CallContextInterface {
    const key = 'wordplus-call-hide-reactions-' + host().currentUserId();
    const [ hidden, setHidden ] = useState( () => {
        try { return localStorage.getItem( key ) === '1'; } catch { return false; }
    } );
    const [ since, setSince ] = useState( 0 );
    const { reactions } = call;
    if ( ! reactions ) return call;
    const toggle = () => {
        try { localStorage.setItem( key, hidden ? '0' : '1' ); } catch { /* This call only. */ }
        if ( hidden ) setSince( Date.now() );
        setHidden( ! hidden );
    };
    const feed = hidden ? [] : since ? reactions.feed.filter( item => item.at > since ) : reactions.feed;
    return { ...call, reactions: { ...reactions, display: { hidden, toggle }, feed } };
}

export function HideReactionsRow() {
    const display = useContext( CallContext ).reactions?.display;
    if ( ! display ) return null;
    return <ModerationRow icon="reaction" className="wplus-layout-hide-reactions" checked={ display.hidden } busy={ false }
        label={_x('Hide Reactions', 'Call Layout', 'bp-better-messages')}
        note={_x('Hide floating emoji and tile badges on your screen.', 'Call Layout', 'bp-better-messages')}
        onClick={ display.toggle } />;
}

/** Whether the dock offers Reactions: where the call has them and the user may send (an unseen watcher may not). */
export function reactionsOffered( call: Pick<CallContextInterface, 'reactions'> ): boolean {
    const reactions = call.reactions;
    return !! reactions && typeof reactions.send === 'function' && ( reactions.offered.length > 0 || reactions.any );
}

/**
 * The dock's Reactions, as an item the dock lays out and folds like its others (a Tooltip around a span). Latched while
 * its row is open.
 */
export function reactionsItem( open: boolean, toggle: () => void ) {
    return <Tooltip content={ reactionsLabel() }>
        <span onClick={ toggle } className="wplus-call-reactions-toggle" data-active={ open ? 1 : undefined } aria-haspopup="menu" aria-expanded={ open }>
            <Icon name="reaction" size={ 20 } />
        </span>
    </Tooltip>;
}

const reactionsLabel = () => _x( 'Reactions', 'Call Reactions', 'bp-better-messages' );

// Buttons to a line in the row: all of them up to seven, more in even lines of seven at most (thirteen, the twelve a
// site may offer and More Reactions, in seven and six), so More Reactions never sits on a line of its own.
export const reactionsPerLine = ( buttons: number ) => Math.ceil( buttons / Math.max( 1, Math.ceil( buttons / 7 ) ) ) || 1;

/**
 * The row the dock's Reactions opens, over the dock at its button, or at More where the dock folded it there: each
 * offered emoji sends itself to everyone in the call, and the row stays open for another. With `any`, More Reactions
 * after them opens the site's emoji picker, where the page has it. Escape and a press outside close it.
 */
export function ReactionsPanel( { stage, close }: { stage: RefObject<HTMLElement | null>, close: () => void } ) {
    const { reactions } = useContext<CallContextInterface>( CallContext );
    const pickers = reactions?.any ? sharedPickers() : null;

    if ( ! reactions || typeof reactions.send !== 'function' ) return null;

    const { send, paused = false } = reactions;
    const line = reactionsPerLine( reactions.offered.length + ( pickers ? 1 : 0 ) );

    // The picker is the SDK's element on the page, outside the row: a press in it is one in the row.
    return <CallPopover stage={ stage } anchor={ [ '.wplus-call-reactions-toggle', '.wplus-call-more' ] } side="above" align="start"
        label={ reactionsLabel() } close={ close } keep=".wplus-call-reactions-toggle" inside={ SHARED_PICKERS_TAG } className="wplus-call-moderation wplus-call-reactions">
        <div className="wplus-call-reactions-row" role="group" aria-label={ reactionsLabel() } style={ { '--wplus-call-reactions-line': line } as CSSProperties }>
            { reactions.offered.map( ( emoji ) =>
                <button key={ emoji } type="button" className="wplus-call-reaction" aria-label={ emoji } disabled={ paused } onClick={ () => send( emoji ) }>
                    <EmojiGlyph emoji={ emoji } />
                </button>
            ) }
            { pickers && <MoreReactions pickers={ pickers } send={ send } paused={ paused } /> }
        </div>
    </CallPopover>;
}

// The site's emoji picker for any other emoji (SharedPickers, the WordPlus SDK's), dark as the call screen is, open for
// several until a press elsewhere. Each picked is sent as the offered ones are.
function MoreReactions( { pickers, send, paused }: { pickers: SharedPickers, send: ( emoji: string ) => void, paused: boolean } ) {
    const button = useRef<HTMLButtonElement>( null );
    const closePicker = useRef<( () => void ) | null>( null );
    const mounted = useRef( true );
    const [ open, setOpen ] = useState( false );
    const [ failed, setFailed ] = useState( false );
    const latest = useRef( send );
    latest.current = send;
    const blocked = useRef( paused );
    blocked.current = paused;

    useEffect( () => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            closePicker.current?.();
        };
    }, [] );

    // Do not leave an active picker over the disabled row, including while the picker is loading.
    useEffect( () => {
        if ( paused ) closePicker.current?.();
    }, [ paused ] );

    if ( failed ) return null;

    const toggle = () => {
        if ( closePicker.current ) {
            closePicker.current();
            return;
        }
        if ( open || ! button.current ) return;

        setOpen( true );
        pickers.open( {
            anchor: button.current,
            emoji: true,
            gifs: false,
            dark: true,
            onInsert: ( emoji ) => { if ( ! blocked.current ) latest.current( emoji ); },
            onClose: () => {
                closePicker.current = null;
                if ( mounted.current ) setOpen( false );
            },
        } ).then( ( done ) => {
            if ( mounted.current && ! blocked.current ) closePicker.current = done;
            else done();
        }, () => {
            if ( ! mounted.current ) return;
            setOpen( false );
            setFailed( true );
        } );
    };

    const label = _x( 'More Reactions', 'Call Reactions', 'bp-better-messages' );

    return <button ref={ button } type="button" className="wplus-call-reaction wplus-call-reaction-more" aria-label={ label } title={ label } disabled={ paused }
        aria-haspopup="dialog" aria-expanded={ open } onClick={ toggle }>
        <Icon name="plus" size={ 18 } />
    </button>;
}

// The reactions of the feed still showing, and a render again as the oldest of them ends, so they go by themselves
// whether or not another arrives.
function useShowing( feed: readonly CallReaction[] | undefined, from?: string ): CallReaction[] {
    const [ , redraw ] = useState( 0 );
    const now = Date.now();
    const showing = ( feed ?? [] ).filter( ( reaction ) => now - reaction.at < REACTION_SHOWN_MS && now >= reaction.at - REACTION_SHOWN_MS && ( from === undefined || reaction.from === from ) );
    const next = showing.length > 0 ? Math.min( ...showing.map( ( reaction ) => reaction.at + REACTION_SHOWN_MS ) ) - now : 0;

    useEffect( () => {
        if ( next <= 0 ) return;
        const timer = setTimeout( () => redraw( ( n ) => n + 1 ), next + 20 );
        return () => clearTimeout( timer );
    }, [ next, showing.length ] );

    return showing;
}

// A negative delay catches up when a layout mounts partway through a reaction. Recomputing it on every
// call update also advances an animation already playing, making it skip forward and disappear early.
function useReactionDelay( at: number ) {
    const [ delay ] = useState( () => -Math.max( 0, Date.now() - at ) + 'ms' );
    return delay;
}

function RisingReaction( { reaction, placement }: { reaction: CallReaction, placement: CallReactions['placement'] } ) {
    const animationDelay = useReactionDelay( reaction.at );
    const [ path ] = useState( () => {
        // Spread a burst within the chosen band. Both ends of the path stay inside the stage.
        const start = placement === 'left' ? 0 : placement === 'center' ? 38 : placement === 'right' ? 76 : null;
        return {
            '--wplus-rise-x': ( start === null ? Math.random() * 100 : start + Math.random() * 24 ) + '%',
            '--wplus-rise-lift': Math.random() * 0.24,
            '--wplus-rise-drift': ( Math.random() * 32 - 16 ) + 'px',
        };
    } );

    return <span className="wplus-call-rising__item" style={ { ...path, animationDelay } as CSSProperties }>
        <span className="wplus-call-rising__emoji"><EmojiGlyph emoji={ reaction.emoji } /></span>
        { reaction.name && <span className="wplus-call-rising__name">{ reaction.name }</span> }
    </span>;
}

/** With reduced motion only the sender's tile shows the reaction. */
export function RisingReactions() {
    const { reactions } = useContext<CallContextInterface>( CallContext );
    const showing = useShowing( reactions?.feed );

    if ( ! reactions || showing.length === 0 ) return null;

    return <div className="wplus-call-rising" aria-hidden="true">
        { showing.map( ( reaction ) =>
            <RisingReaction key={ reaction.id } reaction={ reaction } placement={ reactions.placement } />
        ) }
    </div>;
}

/**
 * The last reaction of the participant of this tile (`tileKey`, as the participants' map keys it, `me` for the user),
 * in the tile's corner while it shows. For everyone, so a grid of many says who sent what, and the only mark of it with
 * reduced motion.
 */
export function TileReaction( { tileKey }: { tileKey: string } ) {
    const { reactions } = useContext<CallContextInterface>( CallContext );
    const showing = useShowing( reactions?.feed, tileKey );
    const last = showing[ showing.length - 1 ];

    if ( ! last ) return null;

    return <TileBadge key={ tileKey } reaction={ last } />;
}

function TileBadge( { reaction }: { reaction: CallReaction } ) {
    // Only the expiry moves when the same emoji arrives again. Even mid-fade the badge can return
    // to full opacity without ever replaying its entrance or moving the participant's tile.
    const [ fading, setFading ] = useState<number | null>( null );
    useEffect( () => {
        const delay = reaction.at + REACTION_SHOWN_MS - 400 - Date.now();
        const timer = setTimeout( () => setFading( reaction.id ), Math.max( 0, delay ) );
        return () => clearTimeout( timer );
    }, [ reaction.id, reaction.at ] );
    return <span className="wplus-tile-reaction" aria-hidden="true" data-fading={ fading === reaction.id ? 1 : undefined }>
        <span key={ reaction.emoji }><EmojiGlyph emoji={ reaction.emoji } /></span>
    </span>;
}
