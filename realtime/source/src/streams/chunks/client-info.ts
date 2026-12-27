// The browser a viewer watches in, for its `played` report (protocol.ts, ChunkClient): what a mesh node tells of a
// WebRTC client from its User-Agent ("Chrome 143", "macOS 15", the device), here from the page itself, as a viewer in
// chunks reaches no node's signalling. The User-Agent Client Hints where the browser has them (Chromium), which tell
// Windows 11 from 10 and a Mac's real version, which the User-Agent string froze; the string otherwise. Names and
// versions only.

import type {ChunkClient} from "../protocol.js";

interface Hints {
    brands? : Array<{ brand : string, version : string }>;
    mobile? : boolean;
    platform? : string;
    getHighEntropyValues?( hints : string[] ) : Promise<{ platformVersion? : string, model? : string, fullVersionList? : Array<{ brand : string, version : string }> }>;
}

const major = ( v : string ) => v.split( '.' )[ 0 ] ?? v;
const match = ( re : RegExp, s : string ) => s.match( re )?.[ 1 ] ?? '';
const clip = ( s : string | undefined ) => s ? s.slice( 0, 60 ) : undefined;

// The browser and its major version from a User-Agent string: the first that names itself, as browsers put the ones
// they are built on after their own.
export function browserOf( ua : string ) : string {
    const tests : Array<[ RegExp, string ]> = [
        [ /edg(?:e|ios|a)?\/([\d.]+)/i, 'Edge' ],
        [ /opr\/([\d.]+)/i, 'Opera' ],
        [ /samsungbrowser\/([\d.]+)/i, 'Samsung Internet' ],
        [ /(?:firefox|fxios)\/([\d.]+)/i, 'Firefox' ],
        [ /(?:chrome|crios)\/([\d.]+)/i, 'Chrome' ],
        [ /version\/([\d.]+).*safari/i, 'Safari' ],
    ];
    for( const [ re, name ] of tests ){
        const v = match( re, ua );
        if( v ) return name + ' ' + major( v );
    }
    // an app's web view on iOS says no browser
    return /applewebkit/i.test( ua ) ? 'WebKit' : '';
}

// The system and its version from a User-Agent string, as far as it still tells: Windows 10 and 11 both say NT 10.0,
// and a Mac says 10.15.7 whatever it runs (osOf() asks the hints first).
export function systemOf( ua : string, touch = 0 ) : { os : string, device : string, type : ChunkClient[ 'deviceType' ] } {
    const ios = match( /(?:iphone os|cpu os) ([\d_]+)/i, ua ).replace( /_/g, '.' );
    if( /iphone|ipod/i.test( ua ) ) return { os: 'iOS ' + ios, device: 'iPhone', type: 'phone' };
    if( /ipad/i.test( ua ) ) return { os: 'iPadOS ' + ios, device: 'iPad', type: 'tablet' };
    // an iPad asking for the desktop site says it is a Mac, but has a touch screen
    if( /macintosh/i.test( ua ) && touch > 1 ) return { os: 'iPadOS', device: 'iPad', type: 'tablet' };
    const android = match( /android ([\d.]+)/i, ua );
    if( /android/i.test( ua ) ){
        const model = match( /android [\d.]+; (?:[a-z]{2}[-_][a-z]{2}; )?([^;)]+?)(?: build\/[^;)]*)?\)/i, ua ).trim();
        return { os: ( 'Android ' + major( android ) ).trim(), device: model === 'K' ? '' : model, type: /mobile/i.test( ua ) ? 'phone' : 'tablet' };
    }
    if( /windows nt/i.test( ua ) ) return { os: 'Windows ' + ( match( /windows nt ([\d.]+)/i, ua ) === '10.0' ? '10' : match( /windows nt ([\d.]+)/i, ua ) ), device: '', type: 'desktop' };
    if( /cros/i.test( ua ) ) return { os: 'ChromeOS', device: '', type: 'desktop' };
    if( /mac os x/i.test( ua ) ) return { os: 'macOS ' + match( /mac os x ([\d_]+)/i, ua ).replace( /_/g, '.' ), device: 'Mac', type: 'desktop' };
    if( /linux/i.test( ua ) ) return { os: 'Linux', device: '', type: 'desktop' };
    return { os: '', device: '', type: undefined };
}

// The page's browser and network now, and what the hints add where there are any: a Mac's and Windows' real versions,
// an Android phone's model. `app`: the product showing the stream and its version, `client`: this client's version.
export async function describeClient( app? : { name : string, version : string }, client? : string ) : Promise<ChunkClient> {
    const nav = ( globalThis as any ).navigator as ( Navigator & { userAgentData? : Hints, connection? : any } ) | undefined;
    const ua = nav?.userAgent ?? '';
    const sys = systemOf( ua, nav?.maxTouchPoints ?? 0 );
    let os = sys.os, device = sys.device;
    const hints = nav?.userAgentData;
    if( hints?.getHighEntropyValues ){
        try {
            const high = await Promise.race( [
                hints.getHighEntropyValues( [ 'platformVersion', 'model' ] ),
                new Promise<null>( ( resolve ) => setTimeout( () => resolve( null ), 300 ) ),
            ] );
            const v = high?.platformVersion ?? '';
            if( hints.platform === 'Windows' && v ) os = 'Windows ' + ( Number( major( v ) ) >= 13 ? '11' : '10' );
            else if( hints.platform === 'macOS' && v ) os = 'macOS ' + v.split( '.' ).slice( 0, 2 ).join( '.' );
            else if( hints.platform === 'Android' && v ) os = 'Android ' + major( v );
            if( high?.model ) device = high.model;
        } catch {}
    }
    const out : ChunkClient = {
        browser: clip( browserOf( ua ) ),
        os: clip( os.trim() ),
        device: clip( device ),
        deviceType: sys.type,
    };
    const conn = nav?.connection;
    if( conn ){
        if( typeof conn.type === 'string' && conn.type !== 'unknown' ) out.network = clip( conn.type );
        if( typeof conn.effectiveType === 'string' ) out.netQuality = clip( [ conn.effectiveType, conn.downlink ?? '', conn.rtt ?? '' ].join( ',' ) );
    }
    if( app ){
        out.app = clip( app.name );
        out.appVersion = clip( app.version );
    }
    if( client ) out.realtimeClient = clip( client );
    for( const k of Object.keys( out ) as Array<keyof ChunkClient> ) if( out[ k ] === undefined || out[ k ] === '' ) delete out[ k ];
    return out;
}
