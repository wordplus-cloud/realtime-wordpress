// How many frames a second a shared screen is captured at, at most and at least.
//
// Chrome spends its captures on whatever changes in the tab. At 30 a second, a video of 24 or 30 frames leaves none to
// spare, so each other change on its page (YouTube's glow round the player, its time, a chat) costs the video a frame or
// makes one late, and the stream's frames came 16 to 84 ms apart where the film's are 42. A YouTube film of 24 frames, in
// Chrome on a Mac's 120 Hz screen (2026-12-20), by the limit: at 30, of 143 frames shown 77 were captured on time, 33 late
// and 33 never; at 60, of 145, 133, 5 and 7 (two refreshes of that screen are just 60 a second, and rounding loses some);
// at 66, of 216, 211, 1 and 4; at 120 all 216, for 37 captures a second in place of 35. So that is the limit,
// SCREEN_ROOM_FPS, and what is captured under it is what changes.
//
// A page that changes at every refresh of such a screen would go out at 120 frames a second, for nothing a viewer sees
// and more than many a phone decodes. It goes at SCREEN_MOST_FPS, 60 and a little over for that rounding.
//
// And a picture that changes whole more than 30 times a second (a fast video of 60 frames, a busy trading screen) is
// short of bits for them all: the encoder drops frames here and there, 28 to 34 a second left and those softer, where 30
// went out evenly. So while it sends well under what is captured, the screen goes at SCREEN_LEAST_FPS, as it always did.
//
// It can be short of them and drop nothing, with each frame softer for it: a trading page's chart dragged about at 1920 by
// 972 and 3 Mbit/s had a quantizer of 34 at 59 frames a second and 28 at 30, VMAF 82 in place of 89 on a page (2026-12-20).
// So while that many frames take all the largest size may spend, it goes at 30 too. What is sharp is worth more on a
// shared screen than what is twice as smooth, and a film, with all else on its page, is well under that many.
//
// The capture is held to these (steadyScreen()), never the encoder: Chrome's keeps the limit it was made with. Told 30 as
// its sizes changed, it went on at 28 of the 61 captured once told 120 again (1.0.154 and 1.0.155; 2026-12-20).
export const SCREEN_ROOM_FPS = 120;
export const SCREEN_MOST_FPS = 66;
export const SCREEN_LEAST_FPS = 30;
// At least, so many: a screen that stands still gives a frame a second by itself (steadyScreen()). Fifteen since 1.0.157,
// five before. A still page of text is still dear: each key frame the mesh asks of it, one each 4 s, is paid for by
// frames left out, a number of them, so the fewer captured the longer it goes without one. A page of small print still
// for a minute after two scrolls, through a real node (eight shares each, 2026-12-21): at five, runs of up to six gaps of
// more than 0.6 s with no frame in any size, gaps up to 4.1 s, and one share whose viewer went to WebRTC 0.8 s after the
// fifth such gap on end, which the mesh takes as a screen that does not come steadily, its first one 3 s, which the mesh
// takes as one that stopped (the viewer's log was not kept); at fifteen, two at most and 2.6 s (four more shares with
// MOVED_FPS as it is); at thirty, two and 2.0 s. A page that changes on its own fewer than fifteen times a second is
// padded to it: a trading page went out at 19 to 20 frames a second in 992p where it had 12 to 14, each as sharp (a
// quantizer of 21 to 23 and 20 to 24, six shares each), for about a third more of the upload.
export const SCREEN_STILL_FPS = 15;

// And SCREEN_LEAST_FPS at least while the encoder owes frames. Chrome's software encoder pays for a picture larger than its
// share, a page of text as it is first shared or scrolled, by leaving out frames it is given, however few those are. At
// five a second the first picture of such a page stood for 3.4 s in each of nine shares, at 30 a second for 0.9 s in the
// median (1.0.149, 2.4 s; the lab, 1920 by 1080, 2026-12-20), so viewers' players had nothing to begin with till then. So
// as the screen goes out, and once a page that moved left the encoder short, until it sends what it is given for
// CAUGHT_LOOKS or for CATCH_UP_MS: a page of small print, still, can take every bit for as long as it is shown. At 8 s it
// was over as a page stopped that had been scrolled for that long, and the last of it was paid at five a second: 3.2 s
// without a frame, a viewer's picture standing for 5.75 s (the lab, the same day). Not while the processor is short.
const CATCH_UP_MS = 30_000;
const CAUGHT_LOOKS = 2;
// More than a still screen's frames: it moved. Looked at from the second look after a catching up ends, as the one before
// has some of its frames. Three over its least: a still page asked for fifteen gave 14.8 a second in the median and more
// than 16.5 in 1.7 % of seconds, more than 18 in 1.4 %, mostly a catching up beginning or ending within it (the lab's
// sharer, sixteen shares, 2026-12-21). Half as much again, as at five, would have left a page that moves at 16 to 22 a
// second unhelped.
export const MOVED_FPS = SCREEN_STILL_FPS + 3;

// The encoder is short when some size sends fewer than SHORT of the frames captured, for SHORT_LOOKS looks on end (a
// look a second), with more captured than SPARE_FPS: at fewer, the lower limit would hold nothing back. Or when the
// browser holds it back for the processor.
const SHORT = 0.85;
const SHORT_LOOKS = 2;
const SPARE_FPS = 33;
// The encoder and the bandwidth's estimate find their feet first: no look counts for so long after the screen goes out.
const SETTLE_MS = 5000;
// More frames captured a second than any film and its page take, and the part of its bitrate the largest size then spends
// when it has none to spare.
const FAST_FPS = 50;
const SPENT = 0.85;
// Up again once the hold is over, whatever the page does: at 30 a page that always moves looks the same whether it was a
// moment's narrow upload or the page itself that was too much, so only trying tells. Not while the processor is short, nor
// for CALM_LOOKS after. The hold doubles each time that did not last KEPT_MS, so a screen too busy for more is tried for
// two seconds each five minutes.
const CALM_LOOKS = 3;
// A page changes all the time from CROWDED_FPS on, for as long as SHORT_LOOKS, and no longer does under ROOMY_FPS for
// CALM_LOOKS. Going between these two costs the picture nothing, so it has no hold.
const CROWDED_FPS = 70;
const ROOMY_FPS = 50;
const HOLD_MS = 10_000;
const HOLD_MOST_MS = 5 * 60_000;
const KEPT_MS = 60_000;

/**
 * A look at the sender: frames captured so far, and encoded so far by each size that is being sent, and whether the
 * browser holds one back for the processor's sake. It then captures fewer by itself, so the two counts agree. And the
 * largest size being sent, where the browser says so: its bytes so far, and the bits a second it may take.
 */
export interface PaceLook { captured : number, encoded : Record<string, number>, cpu : boolean, largest? : { rid : string, bytes : number, target : number } }

export function paceLook( report : RTCStatsReport ) : PaceLook | null {
    let captured : number | null = null;
    let cpu = false;
    const encoded : Record<string, number> = {};
    let largest : PaceLook['largest'];
    let width = 0;
    report.forEach( ( stat : any ) => {
        if( stat.type === 'media-source' && typeof stat.frames === 'number' ) captured = stat.frames;
        if( stat.type !== 'outbound-rtp' || stat.active === false || typeof stat.framesEncoded !== 'number' ) return;
        encoded[ stat.rid ?? '' ] = stat.framesEncoded;
        if( stat.qualityLimitationReason === 'cpu' ) cpu = true;
        if( ! ( stat.frameWidth > width ) ) return;
        width = stat.frameWidth;
        largest = stat.targetBitrate > 0 && typeof stat.bytesSent === 'number' ? { rid: stat.rid ?? '', bytes: stat.bytesSent, target: stat.targetBitrate } : undefined;
    } );
    return captured === null ? null : { captured, encoded, cpu, ...( largest ? { largest } : {} ) };
}

export class ScreenPace {
    limit = SCREEN_ROOM_FPS;
    /** How many a second to capture at least. */
    least = SCREEN_LEAST_FPS;
    private until = 0;
    private caught = 0;
    private fresh = false;
    private since : number | null = null;
    private was : { at : number, look : PaceLook } | null = null;
    private short = 0;
    private soft = 0;
    private crowded = 0;
    private calm = 0;
    private hold = HOLD_MS;
    private fell : number | null = null;
    private rose : number | null = null;

    /** One look, about a second after the one before. Answers the limit to go by from here. */
    look( now : number, look : PaceLook ) : number {
        // Sent to nobody: its encoder starts again with the next viewer, and so does this.
        if( Object.keys( look.encoded ).length === 0 ){
            this.since = this.was = null;
            this.least = SCREEN_STILL_FPS;
            return this.limit;
        }
        if( this.since === null ){
            this.since = now;
            this.catchUp( now );
        }
        const was = this.was;
        this.was = { at: now, look };
        if( ! was || now <= was.at ) return this.limit;

        const seconds = ( now - was.at ) / 1000;
        const captured = ( look.captured - was.look.captured ) / seconds;
        // Only sizes sent at both looks: one just turned on, or off, says nothing of the encoder.
        const sent = Object.keys( look.encoded ).filter( ( rid ) => rid in was.look.encoded ).map( ( rid ) => ( look.encoded[ rid ]! - was.look.encoded[ rid ]! ) / seconds );
        if( captured < 0 || sent.length === 0 ) return this.limit;
        this.owing( now, captured, Math.min( ...sent ) < captured * SHORT, look.cpu );
        if( now - this.since < SETTLE_MS ) return this.limit;

        if( this.limit === SCREEN_LEAST_FPS ){
            this.calm = look.cpu ? 0 : this.calm + 1;
            if( this.calm >= CALM_LOOKS && now - this.fell! >= this.hold ){
                this.rose = now;
                this.to( SCREEN_ROOM_FPS );
            }
            return this.limit;
        }

        this.short = look.cpu || ( captured > SPARE_FPS && Math.min( ...sent ) < captured * SHORT ) ? this.short + 1 : 0;
        const a = was.look.largest, b = look.largest;
        const spent = a && b && a.rid === b.rid ? ( b.bytes - a.bytes ) * 8 / seconds / b.target : 0;
        this.soft = captured > FAST_FPS && spent >= SPENT ? this.soft + 1 : 0;
        this.crowded = captured > CROWDED_FPS ? this.crowded + 1 : 0;
        this.calm = captured < ROOMY_FPS ? this.calm + 1 : 0;
        if( this.short >= SHORT_LOOKS || this.soft >= SHORT_LOOKS ){
            this.hold = this.rose !== null && now - this.rose < KEPT_MS ? Math.min( this.hold * 2, HOLD_MOST_MS ) : HOLD_MS;
            this.fell = now;
            this.to( SCREEN_LEAST_FPS );
        } else if( this.limit === SCREEN_ROOM_FPS && this.crowded >= SHORT_LOOKS ) this.to( SCREEN_MOST_FPS );
        else if( this.limit === SCREEN_MOST_FPS && this.calm >= CALM_LOOKS ) this.to( SCREEN_ROOM_FPS );
        return this.limit;
    }

    private catchUp( now : number ){
        this.least = SCREEN_LEAST_FPS;
        this.until = now + CATCH_UP_MS;
        this.caught = 0;
    }

    private owing( now : number, captured : number, owes : boolean, cpu : boolean ){
        if( this.least === SCREEN_LEAST_FPS ){
            this.caught = owes ? 0 : this.caught + 1;
            if( ! cpu && now < this.until && this.caught < CAUGHT_LOOKS ) return;
            this.least = SCREEN_STILL_FPS;
            this.fresh = true;
        } else if( this.fresh ) this.fresh = false;
        else if( owes && ! cpu && captured > MOVED_FPS ) this.catchUp( now );
    }

    private to( limit : number ){
        this.limit = limit;
        this.short = this.soft = this.crowded = this.calm = 0;
    }
}
