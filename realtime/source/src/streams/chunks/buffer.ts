// Where the key frames of a picture's buffer are, read from its fragments as they go into it (WordPlus Mesh,
// pkg/recording/live_fmp4.go: a moof with one track's tfdt and trun, each sample its duration, size and flags, then its
// mdat), and what its size takes now, bits a second.
//
// A browser drops frames from a buffer up to the next key frame after the time it is told, and with none after it all of
// them, the one on the screen too: what comes after that decodes from nothing and is dropped as it comes, until the next
// key frame (measured in Chromium, Chrome and WebKit, 2026-12-23: a picture with one key frame in 60 s, remove( 0, 30 )
// as it played at 50 s, an empty buffer). So what is long behind goes up to a key frame, never past the newest one
// (track.ts, trim). A shared screen has one only when a viewer needs one, or each 30 s (WordPlus Mesh 1.0.90).

// What a size takes now is said by the newest this many seconds of it, and by its newest two parts alone where they take
// more, as a page that stood still begins to move.
const TAKES_S = 2;
const TAKES_PARTS = 2;

// How far apart two times of the same frame may read, s: less than a frame.
const SAME = 0.005;

const text = ( b : Uint8Array, at : number ) => String.fromCharCode( b[ at ], b[ at + 1 ], b[ at + 2 ], b[ at + 3 ] );
const u32 = ( b : Uint8Array, at : number ) => b[ at ] * 0x1000000 + ( ( b[ at + 1 ] << 16 ) | ( b[ at + 2 ] << 8 ) | b[ at + 3 ] );

// The boxes of b from `from` to `to`: their type, where what they hold begins, and where they end.
function* boxes( b : Uint8Array, from : number, to : number ) : Generator<[ string, number, number ]> {
    for( let at = from; at + 8 <= to; ){
        const size = u32( b, at );
        if( size < 8 || at + size > to ) return;
        yield [ text( b, at + 4 ), at + 8, at + size ];
        at += size;
    }
}

export class PictureBuffer {
    // the key frames in the buffer, s, in order
    private times : number[] = [];
    private timescale = 0;
    // whether any fragment was read: a buffer nothing is known of is trimmed as it always was
    known = false;
    // a request's bytes not read yet, the start of a box, and how many of the box before are still to come
    private rest : Uint8Array = new Uint8Array( 0 );
    private skip = 0;
    // the newest fragments of the size it loads: how long each plays, s, and its bytes
    private parts : Array<{ s : number, bytes : number }> = [];

    // Its init segment: the time its fragments count in (mdhd).
    init( data : ArrayBuffer ){
        const b = new Uint8Array( data );
        this.begin();
        for( let i = 0; i + 24 < b.length; i++ ){
            if( text( b, i ) !== 'mdhd' ) continue;
            this.timescale = u32( b, i + 4 + ( b[ i + 4 ] === 1 ? 20 : 12 ) );
            return;
        }
        this.timescale = 0;
    }

    // A request's first bytes come next, at the start of a box.
    begin(){
        this.rest = new Uint8Array( 0 );
        this.skip = 0;
    }

    // Bytes of a request, as they go into the buffer.
    push( data : ArrayBuffer | Uint8Array ){
        let b = data instanceof Uint8Array ? data : new Uint8Array( data );
        if( this.rest.length > 0 ){
            const whole = new Uint8Array( this.rest.length + b.length );
            whole.set( this.rest );
            whole.set( b, this.rest.length );
            b = whole;
        }
        let at = 0;
        for( ;; ){
            const over = Math.min( this.skip, b.length - at );
            at += over;
            this.skip -= over;
            if( b.length - at < 8 ) break;
            const size = u32( b, at );
            if( size < 8 ){
                // not what a node writes: nothing more of this request
                this.skip = Infinity;
                at = b.length;
                break;
            }
            if( text( b, at + 4 ) === 'moof' ){
                if( b.length - at < size ) break; // the rest of it with the next bytes
                this.fragment( b, at + 8, at + size );
                at += size;
                continue;
            }
            const last = this.parts[ this.parts.length - 1 ];
            if( last && text( b, at + 4 ) === 'mdat' ) last.bytes += size;
            this.skip = size;
        }
        this.rest = b.slice( at );
    }

    private fragment( b : Uint8Array, from : number, to : number ){
        if( this.timescale === 0 ) return;
        for( const [ traf, start, end ] of boxes( b, from, to ) ){
            if( traf !== 'traf' ) continue;
            let time : number | null = null;
            for( const [ type, at, over ] of boxes( b, start, end ) ){
                if( type === 'tfdt' ) time = b[ at ] === 1 ? u32( b, at + 4 ) * 0x100000000 + u32( b, at + 8 ) : u32( b, at + 4 );
                if( type !== 'trun' || time === null ) continue;
                const flags = u32( b, at ) & 0xffffff;
                if( ( flags & 0x700 ) !== 0x700 ) return; // its samples' durations, sizes and flags, as a node writes them
                const count = u32( b, at + 4 );
                let p = at + 8 + ( flags & 0x1 ? 4 : 0 ) + ( flags & 0x4 ? 4 : 0 );
                const each = 12 + ( flags & 0x800 ? 4 : 0 );
                if( p + count * each > over ) return;
                const first = time;
                const keys : number[] = [];
                for( let i = 0; i < count; i++, p += each ){
                    if( ( u32( b, p + 8 ) & 0x10000 ) === 0 ) keys.push( time / this.timescale );
                    time += u32( b, p );
                }
                this.add( first / this.timescale, time / this.timescale, keys );
            }
        }
    }

    // Frames from `start` to `end`, those of `keys` key frames, took the place of what the buffer had there.
    private add( start : number, end : number, keys : number[] ){
        this.known = true;
        this.parts.push( { s: end - start, bytes: 0 } );
        if( this.parts.length > 12 ) this.parts.shift();
        this.times = [ ...this.times.filter( ( t ) => t < start - SAME ), ...keys, ...this.times.filter( ( t ) => t >= end - SAME ) ];
    }

    // Another size from here on.
    sized(){
        this.parts = [];
    }

    // What the size it loads takes now, bits a second; null before its first two parts.
    takes() : number | null {
        if( this.parts.length < TAKES_PARTS ) return null;
        const over = ( parts : Array<{ s : number, bytes : number }> ) =>
            parts.reduce( ( n, p ) => n + p.bytes, 0 ) * 8 / Math.max( 0.001, parts.reduce( ( n, p ) => n + p.s, 0 ) );
        let from = this.parts.length;
        for( let s = 0; from > 0 && s < TAKES_S; ) s += this.parts[ --from ].s;
        return Math.max( over( this.parts.slice( from ) ), over( this.parts.slice( -TAKES_PARTS ) ) );
    }

    // The newest key frame at or before t; null with none.
    before( t : number ) : number | null {
        let newest : number | null = null;
        for( const k of this.times ) if( k <= t ) newest = k;
        return newest;
    }

    // The first key frame after t; null with none.
    after( t : number ) : number | null {
        return this.times.find( ( k ) => k > t + SAME ) ?? null;
    }

    // The buffer begins at t now.
    from( t : number ){
        this.times = this.times.filter( ( k ) => k >= t - SAME );
    }

    // Another buffer, or nothing left in this one.
    clear(){
        this.times = [];
        this.parts = [];
        this.begin();
    }
}

// Just before a key frame, so that a browser told to drop what is before it keeps the frame itself.
export const upTo = ( key : number ) => key - SAME;
