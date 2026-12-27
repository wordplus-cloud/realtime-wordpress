// What a viewer chose in this browser (the volume, the chat hidden, the picture's quality), kept in
// localStorage. A private window, blocked storage or a preview may have none: then nothing is kept and
// the player starts from its defaults.

const PREFIX = 'wordplus-stream:';

// `visit`: kept for this visit alone, in sessionStorage, which the tab's reloads keep and its closing ends. The chat
// hidden is one: hidden for good, a viewer who tapped its button once would find no chat on any later visit.
const store = ( visit : boolean ) : Storage => visit ? window.sessionStorage : window.localStorage;

export function readPref<T>( key : string, fallback : T, valid : ( value : unknown ) => value is T, visit = false ) : T {
    try {
        const raw = store( visit ).getItem( PREFIX + key );
        if( raw === null ) return fallback;
        const value : unknown = JSON.parse( raw );
        return valid( value ) ? value : fallback;
    } catch ( e ) {
        return fallback;
    }
}

export function writePref( key : string, value : unknown, visit = false ){
    try {
        store( visit ).setItem( PREFIX + key, JSON.stringify( value ) );
    } catch ( e ) {
        // Not kept: it holds for this page only.
    }
}

// What a version before kept for good and this one keeps for the visit: taken away, so it no longer hides anything.
export function dropPref( key : string ){
    try {
        window.localStorage.removeItem( PREFIX + key );
    } catch ( e ) {
        // Nothing was kept.
    }
}

export const isNumber = ( v : unknown ) : v is number => typeof v === 'number' && Number.isFinite( v );
export const isBoolean = ( v : unknown ) : v is boolean => typeof v === 'boolean';
export const oneOf = <T extends string>( ...values : T[] ) => ( v : unknown ) : v is T => typeof v === 'string' && ( values as string[] ).includes( v );
