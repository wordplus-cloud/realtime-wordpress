// The camera of a private call made smaller the moment its upload cannot carry the size it is sent at.
//
// The browser does it by itself, and late. Measured 25 Dec 2026 (Chrome, a 720-line camera; calls/README.md has the figures): on an
// upload that fell from 3 Mbit/s to 200 kbit/s it went on at 540 lines for six seconds and at 360 for two more, frames
// of five times what the line takes, so none came whole and the other side's picture stood still for 11 to 15 s. On a
// line of 150 kbit/s from the start it stood nearly still for the first 13 to 15 s. At 180 lines the same lines carried
// 30 frames a second. A line that is only narrow, 300 to 600 kbit/s, did not freeze.
//
// So a size is given up as soon as two things are said at once: the sender's estimate is under what that size takes, and
// the picture suffers: its frames are dropped before the encoder, or, on a line with less than half of what the size
// takes, its packets wait to go out. Either alone says little: a still picture fits in far less than its size takes, and a
// slow computer drops frames on any line.
//
// It is only ever the size, never the bitrate. A ceiling on the bitrate kept a camera starved after the line was back
// (4 Nov 2026), as the estimate grows only while there is something to send; a small picture may take all it can use, so
// the estimate finds the line again. The way back is a size at a time, each after the estimate has held what the next
// one takes, and one that brings the trouble back doubles the wait for the next.

/** The sizes, by their shorter side, and the estimate from which each is sent, kbps. */
export const PICTURE_SIZES: ReadonlyArray<{ lines: number, from: number }> = [
    { lines: 180, from: 0 },
    { lines: 270, from: 170 },
    { lines: 360, from: 230 },
    { lines: 540, from: 450 },
    { lines: 720, from: 1100 },
];

/** Of the frames that were to go out, the share encoded under which the picture suffers. */
export const PICTURE_FRAMES_SHARE = 0.6;
/** How long its packets wait before they go out, ms, from which it suffers. */
export const PICTURE_WAIT_MS = 300;
/** Under this share of what the size takes, packets waiting are enough to give it up. */
export const PICTURE_FAR = 0.5;
/** How much over what the next size takes the estimate has to be, and for how long, before the picture grows. */
export const PICTURE_ROOM = 1.1;
export const PICTURE_GROW_MS = 4_000;
/** Trouble within this of having grown was the growing's, and doubles the wait, up to PICTURE_GROW_MAX_MS. */
export const PICTURE_GREW_MS = 10_000;
export const PICTURE_GROW_MAX_MS = 60_000;

export interface PictureFlow {
    /** Frames that were to go out since the last reading (framesAsked), and those encoded of them; null not known. */
    produced: number | null;
    encoded: number;
    /** How long a packet waited since the last reading before it went out, ms, on average; null not known. */
    waitMs: number | null;
}

export interface PictureReading extends PictureFlow {
    /** The sender's estimate, kbps; null where the browser gives none: then nothing is done. */
    estimate: number | null;
    /** The shorter side of what is encoded now, lines; 0 not known. */
    lines: number;
}

/**
 * Of the frames the camera made, those that were to go out: a small tile asks for 15 a second, and half of a camera's 30
 * left out for it are not dropped. `rate` is the most a second that may go out: null no limit, 0 a paused picture.
 */
export function framesAsked( made: number | null, rate: number | null, overMs: number ): number | null {
    return made === null || rate === null ? made : Math.min( made, rate * overMs / 1000 );
}

/** Whether the picture's frames are dropped before the encoder. */
export function pictureDrops( r: PictureFlow ): boolean {
    return r.produced !== null && r.produced > 0 && r.encoded < r.produced * PICTURE_FRAMES_SHARE;
}

/** Whether the picture suffers: its frames dropped, or its packets waiting to go out. */
export function pictureSuffers( r: PictureFlow ): boolean {
    return pictureDrops( r ) || ( r.waitMs !== null && r.waitMs >= PICTURE_WAIT_MS );
}

/**
 * How much smaller than its capture the camera has to be sent for `most` lines, from the scale it is sent at now and the
 * lines that come out of it. Measured from there, as the other side may have asked for a smaller picture already and the
 * browser makes it smaller by itself on top: 540 lines by a third and by a half were 90.
 */
export function shrinkFor( most: number, scale: number, lines: number ): number {
    return most > 0 && lines > 0 ? Math.max( 1, scale * lines / most ) : 1;
}

export class PictureSize {
    private at = 0;
    private roomSince: number | null = null;
    private grewAt: number | null = null;
    private wait = PICTURE_GROW_MS;

    /** The most lines the shorter side may have; 0 no limit. */
    get lines(): number {
        return this.at;
    }

    /** One reading. Answers whether `lines` changed. */
    review( now: number, r: PictureReading ): boolean {
        if( r.estimate === null || ! Number.isFinite( r.estimate ) || r.estimate < 0 ){
            this.interrupt();
            return false;
        }

        const estimate = r.estimate;
        // A relapse shortly after returning to full size still counts.
        // Chrome may send no eligible readings until the next slowdown.
        if( this.at === 0 && this.grewAt !== null && now - this.grewAt > PICTURE_GREW_MS ){
            this.wait = PICTURE_GROW_MS;
            this.grewAt = null;
        }

        // Only by its frames: a line of 300 kbit/s had packets wait 415 ms once, with every frame going out, and a picture
        // made smaller for that stayed smaller for the whole call, where it had never stood still.
        //
        // But where the line carries less than half of what the size takes, packets waiting are a queue that only grows, and
        // the frames follow a reading later: that reading, 2 s, was 4 to 5 s of the other side's picture.
        const takes = PICTURE_SIZES.filter( ( size ) => size.lines <= r.lines ).pop()?.from ?? 0;
        const suffers = pictureDrops( r ) || ( pictureSuffers( r ) && estimate < takes * PICTURE_FAR );
        const fits = PICTURE_SIZES.filter( ( size ) => size.from <= estimate ).pop()!;
        const sent = r.lines > 0 && this.at > 0 ? Math.min( r.lines, this.at ) : r.lines || this.at;

        if( suffers ){
            this.roomSince = null;

            if( sent > 0 && fits.lines < sent ){
                if( this.grewAt !== null && now - this.grewAt <= PICTURE_GREW_MS ) this.wait = Math.min( this.wait * 2, PICTURE_GROW_MAX_MS );

                this.grewAt = null;
                this.at = fits.lines;

                return true;
            }

            return false;
        }

        if( this.at === 0 ) return false;

        const next = PICTURE_SIZES.find( ( size ) => size.lines > this.at );

        if( next && estimate < next.from * PICTURE_ROOM ){
            this.roomSince = null;
            return false;
        }

        if( this.roomSince === null ) this.roomSince = now;

        if( now - this.roomSince < this.wait ) return false;

        // Past the largest there is no limit left to say.
        const last = PICTURE_SIZES[ PICTURE_SIZES.length - 1 ];
        this.at = next && next.lines < last.lines ? next.lines : 0;
        this.grewAt = now;
        this.roomSince = null;

        return true;
    }

    /** A missing or ineligible reading breaks the run of good ones. */
    interrupt(): void {
        this.roomSince = null;
    }

    /** The camera was turned off, or another took its place. */
    reset(): void {
        this.at = 0;
        this.roomSince = null;
        this.grewAt = null;
        this.wait = PICTURE_GROW_MS;
    }
}
