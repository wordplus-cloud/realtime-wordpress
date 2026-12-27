// The playlists a mesh node serves of a stream's chunks (WordPlus Mesh, pkg/recording/live_playlist.go): a camera's
// master playlist, its sizes, and each size's or a microphone's media playlist, low-latency HLS on fMP4. Only what the
// node writes is read, and only what the chunk player uses.

// A size of a camera, as its master playlist lists it.
export interface Variant {
    // Its media playlist, relative to the master's: `0/index.m3u8`.
    uri : string;
    width : number;
    height : number;
    // Its picture's codec, without the sound's: `avc1.42e01f`.
    codec : string;
    // Bits a second, its picture's and its sound's, with the node's tenth on top. A shared screen's: what its size may
    // take as it moves.
    bandwidth : number;
    // What a shared screen's size takes now, the same way (AVERAGE-BANDWIDTH, WordPlus Mesh 1.0.90); null where not said.
    average : number | null;
}

// Sizes, largest first, as the node lists them.
export function parseMaster( text : string ) : Variant[] {
    const out : Variant[] = [];
    const lines = text.split( '\n' ).map( ( l ) => l.trim() );
    for( let i = 0; i < lines.length; i++ ){
        const line = lines[i];
        if( ! line.startsWith( '#EXT-X-STREAM-INF:' ) ) continue;
        const attrs = attributes( line.slice( '#EXT-X-STREAM-INF:'.length ) );
        const uri = lines.slice( i + 1 ).find( ( l ) => l !== '' && ! l.startsWith( '#' ) );
        if( ! uri ) continue;
        const [ width, height ] = ( attrs.RESOLUTION ?? '' ).split( 'x' ).map( ( n ) => parseInt( n, 10 ) || 0 );
        const codec = ( attrs.CODECS ?? '' ).split( ',' ).map( ( c ) => c.trim() ).find( ( c ) => c !== '' && c !== 'opus' && ! c.startsWith( 'mp4a' ) ) ?? '';
        out.push( { uri, width, height, codec, bandwidth: parseInt( attrs.BANDWIDTH ?? '', 10 ) || 0,
            average: parseInt( attrs[ 'AVERAGE-BANDWIDTH' ] ?? '', 10 ) || null } );
    }
    return out;
}

export interface Part {
    msn : number;
    // Its place in its segment, from 0.
    index : number;
    uri : string;
    // Seconds.
    duration : number;
    // Starts on a key frame: the picture can begin here.
    independent : boolean;
}

export interface Segment {
    msn : number;
    // The init segment its parts follow: `init-0.mp4`.
    map : string | null;
    // When it starts, on the chunks' clock: seconds since 2026-01-01T00:00:00Z, as its parts' decode times are.
    start : number;
    // Its parts, as far as it is cut; none listed for a segment older than the node lists parts of.
    parts : Part[];
    // Cut to its end: its duration is known.
    done : boolean;
    duration : number;
    // Nothing was cut of it (the camera's picture stopped): a hole in the timeline.
    gap : boolean;
}

export interface MediaPlaylist {
    mediaSequence : number;
    partTarget : number;
    segments : Segment[];
    // The part the node cuts next, which it holds a request for until it is cut.
    hint : { msn : number, index : number } | null;
    // A delta update left out the oldest segments (EXT-X-SKIP).
    skipped : number;
    // A picture's other sizes, by their playlists (`1/index.m3u8`, as the master names them), each with the newest part
    // cut of it (EXT-X-RENDITION-REPORT).
    others : Array<{ uri : string, msn : number, part : number }>;
}

// The chunks' clock's zero: 2026-01-01T00:00:00Z, in ms since 1970.
export const CHUNK_EPOCH_MS = Date.UTC( 2026, 0, 1 );

// The node writes each segment as: its init when it changes (EXT-X-MAP), when it starts (EXT-X-PROGRAM-DATE-TIME,
// always), then a gap's EXT-X-GAP, or its parts (the newest few segments' alone); and once cut to its end, its EXTINF
// and `s<msn>.m4s`. The newest, still being cut, has its parts alone. Its number is in its URIs.
export function parseMedia( text : string ) : MediaPlaylist {
    const out : MediaPlaylist = { mediaSequence: 0, partTarget: 0, segments: [], hint: null, skipped: 0, others: [] };
    let map : string | null = null;
    let open : { start : number, gap : boolean, parts : Part[], duration : number | null } | null = null;

    const push = ( msn : number, done : boolean ) => {
        if( ! open ) return;
        const duration = open.duration ?? open.parts.reduce( ( s, p ) => s + p.duration, 0 );
        out.segments.push( { msn, map, start: open.start, parts: open.parts, done, duration, gap: open.gap } );
        open = null;
    };

    for( const raw of text.split( '\n' ) ){
        const line = raw.trim();
        if( line.startsWith( '#EXT-X-MEDIA-SEQUENCE:' ) ){
            out.mediaSequence = parseInt( line.slice( 22 ), 10 ) || 0;
        } else if( line.startsWith( '#EXT-X-SKIP:' ) ){
            out.skipped = parseInt( attributes( line.slice( 12 ) )[ 'SKIPPED-SEGMENTS' ] ?? '', 10 ) || 0;
        } else if( line.startsWith( '#EXT-X-PART-INF:' ) ){
            out.partTarget = parseFloat( attributes( line.slice( 16 ) )[ 'PART-TARGET' ] ?? '' ) || 0;
        } else if( line.startsWith( '#EXT-X-MAP:' ) ){
            map = attributes( line.slice( 11 ) ).URI ?? null;
        } else if( line.startsWith( '#EXT-X-PROGRAM-DATE-TIME:' ) ){
            open = { start: ( Date.parse( line.slice( 25 ) ) - CHUNK_EPOCH_MS ) / 1000, gap: false, parts: [], duration: null };
        } else if( line === '#EXT-X-GAP' ){
            if( open ) open.gap = true;
        } else if( line.startsWith( '#EXT-X-PART:' ) ){
            const a = attributes( line.slice( 12 ) );
            const m = /^p(\d+)\.(\d+)\.m4s$/.exec( a.URI ?? '' );
            if( m && open ) open.parts.push( { msn: Number( m[1] ), index: Number( m[2] ), uri: a.URI!, duration: parseFloat( a.DURATION ?? '' ) || 0, independent: a.INDEPENDENT === 'YES' } );
        } else if( line.startsWith( '#EXTINF:' ) ){
            if( open ) open.duration = parseFloat( line.slice( 8 ) ) || 0;
        } else if( line.startsWith( '#EXT-X-PRELOAD-HINT:' ) ){
            const m = /p(\d+)\.(\d+)\.m4s/.exec( attributes( line.slice( 20 ) ).URI ?? '' );
            if( m ) out.hint = { msn: Number( m[1] ), index: Number( m[2] ) };
        } else if( line.startsWith( '#EXT-X-RENDITION-REPORT:' ) ){
            const a = attributes( line.slice( 24 ) );
            const m = /^\.\.\/(\d+\/index\.m3u8)$/.exec( a.URI ?? '' );
            if( m ) out.others.push( { uri: m[1], msn: parseInt( a[ 'LAST-MSN' ] ?? '', 10 ) || 0, part: parseInt( a[ 'LAST-PART' ] ?? '', 10 ) || 0 } );
        } else if( ! line.startsWith( '#' ) ){
            const m = /^s(\d+)\.m4s$/.exec( line );
            if( m ) push( Number( m[1] ), true );
        }
    }
    // the newest, still being cut
    const last = open as { parts : Part[] } | null;
    if( last && last.parts.length > 0 ) push( last.parts[0].msn, false );
    return out;
}

// The newest point cut, on the chunks' clock: the end of the newest part listed.
export function edgeOf( playlist : MediaPlaylist ) : number | null {
    const last = playlist.segments[ playlist.segments.length - 1 ];
    if( ! last ) return null;
    return last.start + ( last.done ? last.duration : last.parts.reduce( ( s, p ) => s + p.duration, 0 ) );
}

// How far, s, each other size of a picture has been cut past the newest of this one, by its playlist; negative for one
// behind it. Its sizes' segments start together, `segment` s apart. A size nothing was cut of yet is as far as the part
// it cuts next; with neither, nothing is said. Nothing said for the first, a size whose first frame did not come was
// taken for one going on (2026-12-20).
export function aheadOfThis( playlist : MediaPlaylist, segment : number ) : Map<string, number> {
    const out = new Map<string, number>();
    const own = [ ...playlist.segments ].reverse().find( ( s ) => ! s.gap );
    const msn = own?.msn ?? playlist.hint?.msn;
    if( msn === undefined ) return out;
    const had = ! own ? playlist.hint!.index * playlist.partTarget : own.done ? own.duration : own.parts.reduce( ( s, p ) => s + p.duration, 0 );
    for( const o of playlist.others ){
        out.set( o.uri, ( o.msn - msn ) * segment + Math.min( segment, ( o.part + 1 ) * playlist.partTarget ) - had );
    }
    return out;
}

function attributes( list : string ) : Record<string, string> {
    const out : Record<string, string> = {};
    const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
    let m : RegExpExecArray | null;
    while( ( m = re.exec( list ) ) ){
        out[ m[1] ] = m[2].startsWith( '"' ) ? m[2].slice( 1, -1 ) : m[2];
    }
    return out;
}
