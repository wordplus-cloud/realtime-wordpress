// A size of the camera or the shared screen whose encoder hangs, turned off and on again.
//
// Chrome gives each size of a picture an encoder of its own, the computer's hardware where it can. One of them can hang:
// its size is on, has bits to send and is given every frame, and gives none, with no word of it to the page, and the
// others go on. Viewers of that size have their picture stop and move to another, and where every size of a shared
// screen hung in turn it was gone from the stream. On a Mac that shared its screen beside an iPhone's simulator, whose
// player uses the same hardware, it came in most runs, a size or more within 12 s of the player's beginning, for 12 to 67 s
// each (2026-12-20); without it, in none. Any other program that uses that hardware may do as much. Turned off and on,
// which gives it a new encoder, it sent again 1.2 to 2.7 s later, nine times of nine. The same track set on the sender
// anew did nothing for it.
import {isHardwareEncoder, layerEncoders} from "../calls/encoder-watch.js";

const LOOK_MS = 1000;
// No frame for so long, with so many captured meanwhile. A shared screen that stands still has five a second.
const HUNG_MS = 3000;
const HUNG_FRAMES = 10;
// One that hangs again is tried after twice as long each time, up to the most, until it has gone on for KEPT_MS: each try
// is a key frame, and its viewers may have left it for another by then.
const AGAIN_MS = 10_000;
const AGAIN_MOST_MS = 5 * 60_000;
const KEPT_MS = 60_000;

/** A sender's frames captured so far, and those encoded so far in each size that is on and has bits to send. */
export interface SizeLook { captured : number, encoded : Record<string, number> }

// Null where its source says no count. Only the sizes hardware encodes: a software encoder may leave frames out for seconds
// to pay for a large one (screen-pace.ts), and a new one would begin with a large one again. Chrome names the encoders of
// all the sizes that are on (`rids`, smallest first) on each, and may have the smallest in software beside the others.
export function sizeLook( report : RTCStatsReport, rids : string[] = [] ) : SizeLook | null {
    let captured : number | null = null;
    const encoded : Record<string, number> = {};
    report.forEach( ( stat : any ) => {
        if( stat.type === 'media-source' && typeof stat.frames === 'number' ) captured = stat.frames;
        if( stat.type !== 'outbound-rtp' || typeof stat.framesEncoded !== 'number' ) return;
        const rid = String( stat.rid ?? '' );
        if( stat.active === false || ! ( stat.targetBitrate > 0 ) ) return;
        if( isHardwareEncoder( layerEncoders( String( stat.encoderImplementation ?? '' ), rids ).get( rid ) ?? '' ) ) encoded[ rid ] = stat.framesEncoded;
    } );
    return captured === null ? null : { captured, encoded };
}

export class HungSizes {
    private sizes = new Map<string, { frames : number, captured : number, at : number }>();
    private tried = new Map<string, { at : number, wait : number }>();

    /** One look, about a second after the one before. Answers the sizes to turn off and on again. */
    look( now : number, look : SizeLook ) : string[] {
        for( const rid of this.sizes.keys() ) if( ! ( rid in look.encoded ) ) this.sizes.delete( rid );
        const hung : string[] = [];
        for( const [ rid, frames ] of Object.entries( look.encoded ) ){
            const was = this.sizes.get( rid );
            if( ! was || frames !== was.frames ){
                this.sizes.set( rid, { frames, captured: look.captured, at: now } );
                continue;
            }
            if( now - was.at < HUNG_MS || look.captured - was.captured < HUNG_FRAMES ) continue;
            const tried = this.tried.get( rid );
            if( tried && now - tried.at < tried.wait ) continue;
            const again = tried && was.at - tried.at < KEPT_MS;
            this.tried.set( rid, { at: now, wait: again ? Math.min( tried.wait * 2, AGAIN_MOST_MS ) : AGAIN_MS } );
            hung.push( rid );
        }
        return hung;
    }
}

const REFUSED_MS = 100;
const REFUSED_MOST = 20;

/**
 * A size turned off and on again, the rest of what it goes out with untouched. The RTC client writes the same parameters
 * as the node turns sizes on and off, and a write is refused where another came since the parameters were read. Refused
 * before it is off, it is left for another look. Once it is off, on again is tried until it is. Answers whether it was.
 */
export async function putOnAgain( sender : RTCRtpSender, rid : string ) : Promise<boolean> {
    const to = async ( active : boolean ) => {
        const params = sender.getParameters();
        const size = params.encodings.find( ( e ) => ( e.rid ?? '' ) === rid );
        if( ! size || ( size.active !== false ) === active ) return false;
        size.active = active;
        await sender.setParameters( params );
        return true;
    };
    try {
        if( ! await to( false ) ) return false;
    } catch ( e ) {
        return false;
    }
    for( let i = 0; i < REFUSED_MOST; i++ ){
        try {
            await to( true );
            return true;
        } catch ( e ) {
            await new Promise( ( done ) => setTimeout( done, REFUSED_MS ) );
        }
    }
    return false;
}

/** The sizes of each picture that goes out (senders), looked at each second until the answer is called. */
export function watchSizes( senders : () => RTCRtpSender[], onHung : ( sender : RTCRtpSender, rid : string ) => void = () => {} ) : () => void {
    let watched = new Map<RTCRtpSender, HungSizes>();
    let busy = false;
    const look = async () => {
        const now = senders();
        watched = new Map( now.map( ( sender ) => [ sender, watched.get( sender ) ?? new HungSizes() ] ) );
        for( const [ sender, sizes ] of watched ){
            try {
                const on = sender.getParameters().encodings.filter( ( e ) => e.active !== false ).map( ( e ) => e.rid ?? '' );
                const seen = sizeLook( await sender.getStats(), on );
                if( ! seen ) continue;
                for( const rid of sizes.look( Date.now(), seen ) ) if( await putOnAgain( sender, rid ) ) onHung( sender, rid );
            } catch ( e ) {}
        }
    };
    const timer = setInterval( () => {
        if( busy ) return;
        busy = true;
        void look().finally( () => { busy = false; } );
    }, LOOK_MS );
    return () => clearInterval( timer );
}
