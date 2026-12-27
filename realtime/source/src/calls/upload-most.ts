// The most a connection's upload may be tried for, said to this side's own browser: a direct call's (peer.ts) and a
// room's (room-upload.ts).

/**
 * The description that arrived, with the most the connection's upload may be tried for (kbit/s), which is where
 * libwebrtc takes it from: the probes that raise its estimate stop at 5 Mbit/s on a connection that names no maximum,
 * and a shared screen that mostly stands still never sends enough to raise it otherwise.
 *
 * Said on Opus alone, as one section sets the whole connection's maximum and the last one applied wins: a video codec
 * whose format line changed is a different codec to Chrome, which then drops the one a sender was given
 * (encodings[].codec) and takes the first of the list. A Mac's screen went from VP9 to H.265 that way in the middle of a
 * call, and Safari's picture of it stood still 3 to 7 seconds (25 Dec 2026). Not RED, whose format line is a list of
 * payload types.
 */
export function withUploadMost( sdp: string, mostKbps: number ): string {
    const param = 'x-google-max-bitrate=' + mostKbps;

    return sdp.split( /(?=^m=)/m ).map( ( section ) => {
        if( ! usableAudio( section ) ) return section;

        for( const [ line, payload ] of Array.from( section.matchAll( /^a=rtpmap:(\d+) opus\/[^\r\n]*/gmi ) ) ){
            const fmtp = new RegExp( '^a=fmtp:' + payload + ' ([^\\r\\n]*)', 'm' );
            const existing = fmtp.exec( section );

            if( ! existing ){
                section = section.replace( line, line + '\r\na=fmtp:' + payload + ' ' + param );
            } else if( ! existing[1].includes( 'x-google-max-bitrate=' ) ){
                section = section.replace( fmtp, existing[0] + ( existing[1].trim() ? ';' : '' ) + param );
            }
        }

        return section;
    } ).join( '' );
}

// A zero port rejects this section unless it shares a bundled transport (RFC 9143).
function usableAudio( section: string ): boolean {
    return section.startsWith( 'm=audio ' ) && ( ! /^m=audio 0\s/.test( section ) || /^a=bundle-only\r?$/m.test( section ) );
}

/** Avoid a local offer when nothing in the current description can take the maximum. */
export function canMarkUpload( sdp?: string ): boolean {
    return !! sdp && ! sdp.includes( 'x-google-max-bitrate=' ) && sdp.split( /(?=^m=)/m )
        .some( section => usableAudio( section ) && /^a=rtpmap:\d+ opus\//im.test( section ) );
}

/** A description the connection holds, to be applied to it again: the candidates it lists are the connection's already. */
export function heldAgain( sdp: string ): string {
    return sdp.replace( /^a=(?:candidate:|end-of-candidates)[^\r\n]*\r?\n/gm, '' );
}
