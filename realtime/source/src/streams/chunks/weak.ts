// Whether the viewer's device draws the picture it is given. A phone that decodes 1080p in software, or a machine busy
// with other work, gets every part in time and still shows a few frames a second: no stall, its connection good, so
// abr.ts has nothing to go by. The browser counts the frames it dropped, and where they leave the picture uneven the next
// size down is the largest one loaded, until it is tried again a while later.
//
// A device weaker still drops few, as it decodes few. Sent to the sound it takes seconds to decode from the key frame
// before that, is far behind the sound or ahead of it by then, and is sent again. So the other sign is the time its
// picture stood with all it needs loaded. Of any ten seconds, a browser with a tenth of a processor stood 3.6 to 10 of
// them in 24 runs of 28 of the mesh's lab, and none with all it wants over 2.5 (694 viewers' recordings, 2026-12-20).
//
// One in between drops its frames for 2 s, stands for 2 s and is sent on, again and again. So the looks at what it dropped
// are counted through that: one where its picture stood, or while it was sent on, says nothing, and only one where it
// played on and dropped few begins the count again. Before, each began it again, and such a device stayed on 1080p for 40 s
// at 4 to 10 frames a second.

export const WEAK = {
    // looked at this often, ms, and so many looks in the last so many ms before it counts, with none between that it kept up
    everyMs: 2000,
    looks: 3,
    looksMs: 20_000,
    // this share of the frames dropped, and fewer than these shown a second: half of a 60 frames video still looks smooth
    dropped: 0.25,
    shownFps: 20,
    // fewer frames a second than this, as a screen that stands still sends, are no sign of it
    fewFps: 8,
    // it played on where it played this share of the time
    played: 0.8,
    // after a change of size its first frames are late by themselves, and so are those after it was sent to another place
    settleMs: 4000,
    sentMs: 1500,
    // faster than this it hurries to the sound (CLOCK.chaseRate); speech catches up at 1.05
    hurries: 1.5,
    // so long stood, ms, in the last so many, where it had this much loaded, s. Two looks further apart than this say
    // nothing: the page slept.
    stoodMs: 3500,
    // and so long with not one frame drawn, where no size of it is worth loading
    blankMs: 5000,
    stoodOfMs: 10_000,
    loaded: 0.8,
    apartMs: 1500,
    // One sent to another place once in stoodOfMs may take this long to land: a shared screen's decodes from its last key
    // frame, up to 30 s before (WordPlus Mesh 1.0.90), which any device takes a moment for. Sent again and again it is weak.
    landMs: 5000,
    // the larger size tried again after this long, twice as long each time it soon did not do
    holdMs: 60_000,
    holdMaxMs: 10 * 60_000,
    keptMs: 2 * 60_000,
};

export interface WeakLook {
    now : number;
    // frames the element was given so far, the dropped among them, and those dropped
    total : number;
    dropped : number;
    // the size it loads now, of sizes largest first, the smallest's index, when it went to it, and when it was last on
    // its way to another place in the stream
    size : number;
    smallest : number;
    sizedAt : number;
    sentAt : number;
    // the picture is to play, and some of it is in sight
    playing : boolean;
    // where its element is, s, how much it has loaded past that, s, and the speed it is told to play at
    time : number;
    ahead : number;
    rate : number;
    // on its way to where it was sent
    seeking? : boolean;
}

export class DeviceWatch {
    /** The largest size this device draws, an index of sizes largest first: 0, any of them. */
    floor = 0;
    /** Its browser drew not one frame of it, at whatever size, in as long as tells a device too weak for its size. */
    blank = false;
    /** What it went down by, for the log. */
    sign = '';
    private was : { at : number, time : number, total : number, dropped : number } | null = null;
    // when its looks were bad
    private bad : number[] = [];
    // ... and the last bad one, until one where it kept up, through a stall too
    private badAt = -Infinity;
    private seen = '';
    private last : { at : number, time : number, ahead : number } | null = null;
    private late : Array<{ at : number, ms : number }> = [];
    // when it was sent to where it is on its way to, null not on any, whether it was soon after the one before, and when
    // that one landed
    private sent : number | null = null;
    private again = false;
    private landed = -Infinity;
    private until = 0;
    private hold = WEAK.holdMs;
    private lifted : number | null = null;

    /** @param of the sizes it judges, by name */
    constructor( readonly of = '' ){}

    /** Answers the size it went down from here, or null. */
    look( l : WeakLook ) : number | null {
        if( this.floor > 0 && l.now >= this.until ){
            this.floor--;
            this.until = l.now + this.hold;
            this.lifted = l.now;
        }
        if( ! l.playing || l.now - l.sizedAt < WEAK.settleMs ){
            this.forget();
            return null;
        }
        // never drawn, it waits for that: a smaller size would begin the count again
        const never = l.total === 0;
        const stood = this.stood( l ) >= ( never ? WEAK.blankMs : WEAK.stoodMs ), drops = this.drops( l );
        this.blank = stood && never;
        if( ! stood && ! drops || l.size >= l.smallest ) return null;
        this.sign = stood ? 'stood ' + ( this.late.reduce( ( sum, s ) => sum + s.ms, 0 ) / 1000 ).toFixed( 1 ) + ' s with ' + l.ahead.toFixed( 1 ) + ' s loaded' : this.seen;

        this.forget();
        this.hold = this.lifted !== null && l.now - this.lifted < WEAK.keptMs ? Math.min( this.hold * 2, WEAK.holdMaxMs ) : WEAK.holdMs;
        this.lifted = null;
        this.until = l.now + this.hold;
        this.floor = l.size + 1;
        return this.floor;
    }

    /** It dropped frames just now, too few times yet for a smaller size: a stall by then is the device's, whatever its
     * connection carries. */
    struggles( now : number ) : boolean {
        return now - this.badAt < WEAK.looksMs;
    }

    private forget(){
        this.was = this.last = null;
        this.bad = [];
        this.late = [];
    }

    private stood( l : WeakLook ) : number {
        const last = this.last;
        this.last = { at: l.now, time: l.time, ahead: l.ahead };
        if( l.seeking && this.sent === null ){
            this.sent = l.now;
            this.again = l.now - this.landed < WEAK.stoodOfMs;
        } else if( ! l.seeking && this.sent !== null ){
            this.sent = null;
            this.landed = l.now;
        }
        // once: one never drawn yet is looked at all the same (blank)
        const lands = this.sent !== null && ! this.again && l.now - this.sent < WEAK.landMs && l.total > 0;
        const ms = last ? l.now - last.at : 0;
        if( last && ! lands && ms <= WEAK.apartMs && Math.min( last.ahead, l.ahead ) >= WEAK.loaded ){
            // sent on it went further than it plays, which makes up for nothing
            const late = ms * Math.min( 1, l.rate ) - Math.max( 0, l.time - last.time ) * 1000;
            if( late > -ms ) this.late.push( { at: l.now, ms: late } );
        }
        this.late = this.late.filter( ( s ) => l.now - s.at < WEAK.stoodOfMs );
        return this.late.reduce( ( sum, s ) => sum + s.ms, 0 );
    }

    private drops( l : WeakLook ) : boolean {
        // on its way its frames are decoded and not shown, and so are most of a shared screen's that hurries to the sound
        if( l.now - l.sentAt < WEAK.sentMs || l.rate > WEAK.hurries ){
            this.was = null;
            return false;
        }
        const was = this.was;
        if( was && l.now - was.at < WEAK.everyMs && l.total >= was.total ) return false;
        this.was = { at: l.now, time: l.time, total: l.total, dropped: l.dropped };
        // another element's count, or one begun again
        if( ! was ) return false;
        if( l.total < was.total || l.dropped < was.dropped ){
            this.bad = [];
            return false;
        }
        const seconds = ( l.now - was.at ) / 1000;
        const total = l.total - was.total, dropped = l.dropped - was.dropped;
        if( total / seconds >= WEAK.fewFps && dropped / total >= WEAK.dropped && ( total - dropped ) / seconds < WEAK.shownFps ){
            this.bad.push( l.now );
            this.badAt = l.now;
            this.seen = Math.round( dropped / seconds ) + ' of ' + Math.round( total / seconds ) + ' a second dropped';
        } else if( l.time - was.time >= WEAK.played * seconds * Math.min( 1, l.rate ) ){
            this.bad = [];
            this.badAt = -Infinity;
        }
        this.bad = this.bad.filter( ( at ) => l.now - at < WEAK.looksMs );
        return this.bad.length >= WEAK.looks;
    }
}
