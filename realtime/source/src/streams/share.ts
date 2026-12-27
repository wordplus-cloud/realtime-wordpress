// What several pictures on stage may take of a viewer together. A viewer counts by the largest picture of a stream, once
// (protocol.ts, weightOf): the price has the camera, a shared screen and everyone on stage in it, so they share what that
// one picture may take. Each picture used to load the size its own element shows, and two hosts side by side, each as tall
// as one alone, took twice as much.
// - The limit is the top of the level the stream counts at (shareLimit): what its host chose, which the cloud says
//   (StreamState.chosen), at the size the largest picture has. Never what the pictures take at the moment, which goes up and
//   down with what is in them.
// - One picture alone is never made smaller, nor is the one shown larger than every other: a shared screen beside its
//   cameras, the one speaking beside the others. Each keeps its smallest size whatever the limit.
// - What that leaves goes to the picture whose size falls shortest of what its element shows. Pictures shown as large as
//   each other go up together or not at all: of two people side by side, neither is the soft one.
// - A size going up asks the sender for a key frame, which every viewer sees as a short dip, so what the pictures got
//   stays until the stage or the player changes by more than a few pixels (Shared).

import {CHOICE_KBPS, INCLUDED_KBPS, WEIGHTS, type Chosen, type Resolution} from "./protocol.js";

export interface SharedPicture {
    id : string;
    // Its sizes, largest first: the lines of each and what it takes, kbit/s.
    sizes : ReadonlyArray<{ lines : number, kbps : number }>;
    // The size it would load alone, by its element or the viewer's choice.
    wants : number;
    // How large its element shows it, in pixels.
    width : number;
    height : number;
}

export const SHARE = {
    // shown as large as another within this much of its height and width: a tile rounded to a pixel less, a strip's
    alike: 0.1,
    // Sizes that fitted stay while they take no more than this much over the limit: a camera's bitrate goes up and down
    // with what is in front of it, and its size does not go with it.
    over: 0.1
};

// What a size this tall takes about, kbit/s, where its sender says nothing of it: a browser's own at Standard detail.
export const usualKbps = ( lines : number ) : number => lines <= 400 ? 600 : lines <= 600 ? 1200 : lines <= 800 ? 1800 : lines <= 1100 ? 3500 : lines <= 1500 ? 6000 : 10_000;

// The lines of each resolution, a picture's shorter side, and how far over them one still is of it, as the cloud reads
// what the nodes measured (its measured.ts).
const LINES : ReadonlyArray<readonly [ Resolution, number ]> = [ [ '720p', 720 ], [ '1080p', 1080 ], [ '1440p', 1440 ], [ '2160p', 2160 ] ];
const LINES_OVER = 1.02;

// The most a viewer's pictures take together, kbit/s: the top of the level a stream counts at that goes out with this
// choice, its largest picture having this many lines. A choice nobody said, of a site that hasn't updated or by a cloud
// before it, counts each viewer once.
export function shareLimit( chosen : Chosen | null | undefined, lines : number ) : number {
    if( ! chosen ) return INCLUDED_KBPS;
    const at = LINES.findIndex( ( [ name ] ) => name === chosen.quality );
    const real = LINES.findIndex( ( [ , most ] ) => lines <= most * LINES_OVER );
    const quality = LINES[ real >= 0 && real < at ? real : at ]?.[0] ?? '1080p';
    const kbps = CHOICE_KBPS[ quality ][ chosen.detail ];
    return WEIGHTS.find( ( [ most ] ) => kbps <= most )?.[0] ?? kbps;
}

const alike = ( a : SharedPicture, b : SharedPicture ) : boolean =>
    Math.abs( a.height - b.height ) <= Math.max( a.height, b.height ) * SHARE.alike
    && Math.abs( a.width - b.width ) <= Math.max( a.width, b.width ) * SHARE.alike;

const take = ( pictures : readonly SharedPicture[], at : ReadonlyMap<string, number> ) : number =>
    pictures.reduce( ( sum, p ) => sum + p.sizes[ at.get( p.id )! ]!.kbps, 0 );

// The largest size each picture may load, as an index of its sizes, never above what it wants, and what that went by.
export interface Shared {
    at : ReadonlyMap<string, number>;
    limit : number;
    pictures : readonly SharedPicture[];
}

// Shared out within `limit` kbit/s; `held`: how it was before.
export function shareOut( pictures : readonly SharedPicture[], limit : number, held? : Shared | null ) : Shared {
    const known = pictures.filter( ( p ) => p.sizes.length > 0 );
    const at = known.length < 2 ? new Map( known.map( ( p ) => [ p.id, p.wants ] ) ) : within( known, limit );
    return held && stays( held, known, limit, at ) ? { ...held, at: held.at } : { at, limit, pictures: known };
}

// Whether what they got before still does: the same pictures shown about as large, each with the sizes it had, within the
// limit or little over it, and `at` better for none without being worse for another.
function stays( held : Shared, known : readonly SharedPicture[], limit : number, at : ReadonlyMap<string, number> ) : boolean {
    if( held.limit !== limit || held.pictures.length !== known.length || known.length < 2 ) return false;
    for( const p of known ){
        const before = held.pictures.find( ( b ) => b.id === p.id );
        if( ! before || before.wants !== p.wants || ! alike( before, p ) || before.sizes.length !== p.sizes.length
            || before.sizes.some( ( size, i ) => size.lines !== p.sizes[ i ]!.lines ) ) return false;
    }
    const gains = known.some( ( p ) => at.get( p.id )! < held.at.get( p.id )! ) && known.every( ( p ) => at.get( p.id )! <= held.at.get( p.id )! );
    return ! gains && ( take( known, held.at ) <= limit * ( 1 + SHARE.over ) || known.every( ( p ) => at.get( p.id )! === held.at.get( p.id )! ) );
}

function within( known : readonly SharedPicture[], limit : number ) : Map<string, number> {
    const at = new Map( known.map( ( p ) => [ p.id, Math.max( p.wants, p.sizes.length - 1 ) ] ) );

    // those shown alike go up together, the first of each group the one on stage first
    const groups : SharedPicture[][] = [];
    for( const p of known ){
        const group = groups.find( ( g ) => alike( g[0]!, p ) );
        if( group ) group.push( p ); else groups.push( [ p ] );
    }

    // the one shown larger than every other has what it wants, as alone
    const area = ( p : SharedPicture ) => p.width * p.height;
    const [ first ] = [ ...groups ].sort( ( a, b ) => area( b[0]! ) - area( a[0]! ) );
    const done = new Set<SharedPicture[]>();
    if( first!.length === 1 ){
        at.set( first![0]!.id, first![0]!.wants );
        done.add( first! );
    }
    while( done.size < groups.length ){
        // the group whose size falls shortest of what its elements show, the larger one of two alike in that
        let next : SharedPicture[] | null = null;
        let short = 0;
        for( const group of groups ){
            if( done.has( group ) ) continue;
            const by = Math.max( ...group.map( ( p ) => p.height / Math.max( 1, p.sizes[ at.get( p.id )! ]!.lines ) ) );
            if( next === null || by > short || by === short && group[0]!.height > next[0]!.height ){
                next = group;
                short = by;
            }
        }
        const rising = next!.filter( ( p ) => at.get( p.id )! > p.wants );
        if( rising.length === 0 ){
            done.add( next! );
            continue;
        }
        // those with the smallest picture of the group first: one person's camera may have other sizes than another's
        const lines = Math.min( ...rising.map( ( p ) => p.sizes[ at.get( p.id )! ]!.lines ) );
        const up = rising.filter( ( p ) => p.sizes[ at.get( p.id )! ]!.lines <= lines * ( 1 + SHARE.alike ) );
        for( const p of up ) at.set( p.id, at.get( p.id )! - 1 );
        if( take( known, at ) <= limit ) continue;
        for( const p of up ) at.set( p.id, at.get( p.id )! + 1 );
        done.add( next! );
    }
    return at;
}
