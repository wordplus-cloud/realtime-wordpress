/**
 * Whether this computer keeps up with a picture of more than Full HD while it goes out:
 * 1440p and Ultra HD, a camera's or a shared screen's. An encoder that cannot gives a few frames a second and says
 * nothing of it: Chrome on an M1 Max sending three sizes of a 3840 by 2160 picture in H.264, all in VideoToolbox, gave its
 * largest 5 to 13 frames a second of 30 with no limit named, and a page of text scrolled at 1440p in software came at
 * about one. Every viewer of that size then watches a slide show, where the size below plays. So the picture that keeps
 * falling short is brought down a size, Ultra HD to 1440p and 1440p to Full HD, and never up again while it is out: each
 * step is a change every viewer sees. Its viewers then count as that size does, as the cloud goes by what is sent.
 *
 * Full HD and under stay with the browser's own adaptation and the screen's pace (screen-pace.ts).
 */
import type {PaceLook} from "./screen-pace.js";

/** How often a picture above Full HD is looked at. */
export const TALL_LOOK_MS = 2000;
/** From its first frames, or a step down, until its frames count: the encoder starts, and the bandwidth estimate climbs. */
export const TALL_SETTLE_MS = 8000;
/** So many looks in a row short of frames bring it down. */
const SHORT_LOOKS = 3;
/** Short: under this share of the frames captured, of which a stream needs no more than 30. An M1 Max's hardware gave 5 to
 * 13 of 30 at Ultra HD in some runs and all 30 in others (2026-12-22), and nothing between them has been seen. */
const SHORT = 0.6;
const ENOUGH_FPS = 30;
/** Fewer captured than this, a still page, say nothing of the encoder. */
const LEAST_FPS = 10;

/** The lines a picture is brought down to from `lines`, its shorter side, or null at Full HD and under. */
export function lowerLines( lines : number ) : number | null {
    return lines > 1440 * 1.02 ? 1440 : lines > 1080 * 1.02 ? 1080 : null;
}

export class TallPace {
    private since : number | null = null;
    private was : { at : number, rid : string, captured : number, sent : number } | null = null;
    private short = 0;

    /** One look at its sender. Answers whether to bring it down a size now. */
    look( now : number, look : PaceLook | null ) : boolean {
        const rid = look?.largest?.rid;
        const sent = rid === undefined ? undefined : look!.encoded[ rid ];
        // Sent to nobody, or nothing said of its largest size: it starts again with the next frames.
        if( ! look || rid === undefined || sent === undefined ){
            this.restart();
            return false;
        }
        this.since ??= now;
        const was = this.was;
        this.was = { at: now, rid, captured: look.captured, sent };
        // Another size the largest, or an encoder begun again, is another count.
        if( ! was || was.rid !== rid || sent < was.sent || look.captured < was.captured || now <= was.at ) return false;
        if( now - this.since < TALL_SETTLE_MS ) return false;

        const seconds = ( now - was.at ) / 1000;
        const captured = Math.min( ENOUGH_FPS, ( look.captured - was.captured ) / seconds );
        this.short = captured >= LEAST_FPS && ( sent - was.sent ) / seconds < captured * SHORT ? this.short + 1 : 0;
        if( this.short < SHORT_LOOKS ) return false;
        this.restart();
        return true;
    }

    private restart(){
        this.since = this.was = null;
        this.short = 0;
    }
}
