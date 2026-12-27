import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";

/**
 * How long a moderator sees the tile of someone whose hand just went up marked, beside the hand's toast: in a big
 * room the toast alone names the person, and the tile says where they are.
 */
export const HAND_HIGHLIGHT_MS = 10000;

export interface FreshHands {
    /** The tiles (participant keys) marked now. */
    fresh: ReadonlySet<string>,
    /** Marks a tile for HAND_HIGHLIGHT_MS, from now. */
    mark: ( key: string ) => void,
    /** Takes a tile's mark down: their hand was lowered, or they left. */
    unmark: ( key: string ) => void,
}

const NONE: FreshHands = { fresh: new Set(), mark: () => {}, unmark: () => {} };

/**
 * The tiles marked for a fresh hand, given by a group call's layout to its grid and its moderator's toasts. Only the
 * toasts mark one (host-toasts.tsx), so it is what they announce: a hand that went up while the moderator watched,
 * never one already up when they came in, and none when a tile is only drawn again.
 */
export const FreshHandsContext = createContext<FreshHands>( NONE );

/** The state a layout gives FreshHandsContext. */
export function useFreshHandsState(): FreshHands {
    const [ fresh, setFresh ] = useState<ReadonlySet<string>>( () => new Set() );
    const timers = useRef( new Map<string, ReturnType<typeof setTimeout>>() );

    useEffect( () => () => {
        timers.current.forEach( ( timer ) => clearTimeout( timer ) );
        timers.current.clear();
    }, [] );

    return useMemo( () => {
        const unmark = ( key: string ) => {
            clearTimeout( timers.current.get( key ) );
            timers.current.delete( key );
            setFresh( ( now ) => {
                if ( ! now.has( key ) ) return now;
                const next = new Set( now );
                next.delete( key );
                return next;
            } );
        };
        const mark = ( key: string ) => {
            clearTimeout( timers.current.get( key ) );
            timers.current.set( key, setTimeout( () => unmark( key ), HAND_HIGHLIGHT_MS ) );
            setFresh( ( now ) => now.has( key ) ? now : new Set( now ).add( key ) );
        };
        return { fresh, mark, unmark };
    }, [ fresh ] );
}

/** Whether a tile is marked for a fresh hand. */
export function useFreshHand( key: string ): boolean {
    return useContext( FreshHandsContext ).fresh.has( key );
}
