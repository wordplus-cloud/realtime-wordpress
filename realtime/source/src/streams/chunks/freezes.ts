// A picture's frames as they are shown, for the viewer's `played` report (protocol.ts, ChunkPlayedTrack): frames a
// second and freezes, as a WebRTC client counts them from its receiver (libwebrtc's freeze: a frame shown at least
// three times the average gap after the one before it, or the average and 150 ms, whichever is more; the average over
// the last 30 ordinary gaps). Read from requestVideoFrameCallback, which the browser calls as it shows each frame. A gap
// while the page was hidden, the clock held the picture (a stall, a pause, a seek) or nothing was meant to play is no
// freeze: the page's own, said apart as hidden ms, as rtc-client says its hidden gaps apart (1.0.17). A browser without
// requestVideoFrameCallback says no frames and no freezes, as one without the stats says none over WebRTC.

const FREEZE_FACTOR = 3;
const FREEZE_MIN_EXTRA_MS = 150;
// A shared screen's gap is no freeze under this: it goes from 30 frames a second to five as it stands still, each of
// those 200 ms, which the average of 30 takes for a freeze, and, a freeze taking no part in the average, every one after.
// The longest a screen that comes steadily leaves, as its node judges it (WordPlus Mesh, liveScreenGap).
export const SCREEN_GAP_MS = 600;
const AVERAGE_OF = 30;
// so few gaps say no average yet
const AVERAGE_FROM = 5;

type Frames = HTMLVideoElement & {
    requestVideoFrameCallback? : ( cb : ( now : number, meta : { presentedFrames? : number } ) => void ) => number;
    cancelVideoFrameCallback? : ( handle : number ) => void;
};

export interface FrameReading {
    frames : number;
    freezes : number;
    freezeMs : number;
    hiddenMs : number;
}

export class FreezeWatch {
    private el : Frames | null = null;
    private handle : number | null = null;
    private playing : () => boolean = () => true;
    private last : number | null = null;
    private lastPresented : number | null = null;
    private gaps : number[] = [];
    private interrupted = false;
    private hiddenAt : number | null = null;
    private r : FrameReading = { frames: 0, freezes: 0, freezeMs: 0, hiddenMs: 0 };
    // every freeze since it was made, which no reading starts over: the viewer's statistics
    private all = { freezes: 0, freezeMs: 0 };

    // `least`: a gap under it is never a freeze, ms
    constructor( private readonly now : () => number = () => performance.now(), private readonly least = 0 ){}

    // Its freezes since it was made, for the viewer's statistics (playback.ts), as WebRTC's are counted since the
    // picture arrived.
    totals() : { freezes : number, freezeMs : number } {
        return { freezes: this.all.freezes, freezeMs: Math.round( this.all.freezeMs ) };
    }

    // Whether this browser can count a picture's frames at all.
    static supported( el : HTMLMediaElement ) : boolean {
        return typeof ( el as Frames ).requestVideoFrameCallback === 'function';
    }

    start( el : HTMLMediaElement, playing : () => boolean ){
        this.stop();
        const v = el as Frames;
        if( typeof v.requestVideoFrameCallback !== 'function' ) return;
        this.el = v;
        this.playing = playing;
        this.last = null;
        this.lastPresented = null;
        for( const e of [ 'pause', 'waiting', 'seeking', 'emptied' ] ) v.addEventListener( e, this.interrupt );
        if( typeof document !== 'undefined' ){
            document.addEventListener( 'visibilitychange', this.visibility );
            this.visibility();
        }
        this.handle = v.requestVideoFrameCallback( this.tick );
    }

    stop(){
        const v = this.el;
        if( ! v ) return;
        if( this.handle !== null ) v.cancelVideoFrameCallback?.( this.handle );
        for( const e of [ 'pause', 'waiting', 'seeking', 'emptied' ] ) v.removeEventListener( e, this.interrupt );
        if( typeof document !== 'undefined' ) document.removeEventListener( 'visibilitychange', this.visibility );
        if( this.hiddenAt !== null ) this.r.hiddenMs += this.now() - this.hiddenAt;
        this.hiddenAt = null;
        this.handle = null;
        this.el = null;
    }

    // What was shown since the last reading, and the counts started over.
    take() : FrameReading {
        const now = this.now();
        const out = { ...this.r, hiddenMs: Math.round( this.r.hiddenMs + ( this.hiddenAt !== null ? now - this.hiddenAt : 0 ) ), freezeMs: Math.round( this.r.freezeMs ) };
        if( this.hiddenAt !== null ) this.hiddenAt = now;
        this.r = { frames: 0, freezes: 0, freezeMs: 0, hiddenMs: 0 };
        return out;
    }

    // A frame shown at `at`: a gap since the last, judged; `presented`, the browser's count of frames it gave to be
    // shown, when it says it (a frame the screen skipped is still shown in the count).
    frame( at : number, presented? : number ){
        const shown = presented !== undefined && this.lastPresented !== null ? Math.max( 1, presented - this.lastPresented ) : 1;
        if( presented !== undefined ) this.lastPresented = presented;
        if( this.last !== null && ! this.interrupted && this.hiddenAt === null && this.playing() ){
            const gap = at - this.last;
            const avg = this.gaps.length >= AVERAGE_FROM ? this.gaps.reduce( ( a, b ) => a + b, 0 ) / this.gaps.length : null;
            if( avg !== null && gap >= Math.max( this.least, FREEZE_FACTOR * avg, avg + FREEZE_MIN_EXTRA_MS ) ){
                this.r.freezes++;
                this.r.freezeMs += gap;
                this.all.freezes++;
                this.all.freezeMs += gap;
            } else {
                // a gap of several frames the screen skipped counts as their own gaps
                for( let i = 0; i < shown; i++ ) this.gaps.push( gap / shown );
                while( this.gaps.length > AVERAGE_OF ) this.gaps.shift();
            }
        }
        this.r.frames += shown;
        this.interrupted = false;
        this.last = at;
    }

    // The page hidden or shown: a gap across it is the page's, and its time said apart.
    visibilityChanged( hidden : boolean, at = this.now() ){
        if( hidden && this.hiddenAt === null ){
            this.hiddenAt = at;
            this.interrupted = true;
        } else if( ! hidden && this.hiddenAt !== null ){
            this.r.hiddenMs += at - this.hiddenAt;
            this.hiddenAt = null;
            this.interrupted = true;
        }
    }

    // The clock held the picture: the next gap is no freeze.
    interrupt = () => {
        this.interrupted = true;
    };

    private visibility = () => {
        if( typeof document !== 'undefined' ) this.visibilityChanged( document.visibilityState === 'hidden' );
    };

    private tick = ( now : number, meta : { presentedFrames? : number } ) => {
        const v = this.el;
        if( ! v ) return;
        this.frame( now, typeof meta?.presentedFrames === 'number' ? meta.presentedFrames : undefined );
        this.handle = v.requestVideoFrameCallback!( this.tick );
    };
}
