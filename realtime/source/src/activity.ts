/**
 * Whether anybody is using this browser's pages of the site, for Away without picking it:
 * the realtime server shows a user Away once every connection of theirs says nobody is, and online again the moment one
 * is used. It never learns after how long: the clock is here.
 *
 * - **`Activity`** is a page's part: it notices the page used and says so in marks (`ActivityMark`), a few a minute at
 *   most. Nothing listens until a product gives it a time with `set()`, as `rooms().activity` does.
 * - **`ActivityClock`** joins the marks of every tab on one connection, where the connection is: in the connector's
 *   SharedWorker, whose timers a hidden tab's throttling doesn't reach, or in the page. share.ts has one for each
 *   namespace tabs share, and Better Messages' own worker one for its socket.
 *
 * A tab that never sent a mark (an older copy of this package, a product that doesn't turn it on) keeps the connection
 * in use, as nobody can tell whether it is.
 */

/** What a page says of its use. Crosses between copies of this package: its fields only grow. */
export interface ActivityMark {
    /** When the page was last used, ms; 0 for not at all, as an app put away. */
    at: number;
    /** How long after the last use of any page nobody is using them, ms; 0 for never. */
    after: number;
    /** In use until then whatever `at` says, ms: a call, or a video watched with the hands off the mouse. */
    until?: number;
}

/** A page says again that it is used at most this often, or four times in the time Away takes, if that is sooner. */
export const ACTIVITY_WINDOW_MS = 10000;

/** How long a page's hold lasts unless said again, and how often it is: a hidden page's timers run once a minute. */
export const HOLD_MS = 150000;
const HOLD_AGAIN_MS = 60000;

const MAX_TIMER_MS = 2 ** 31 - 1;

const ms = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);

export class ActivityClock {
    /** Each tab on the connection with its last mark; null for one that hasn't sent any. */
    private readonly tabs = new Map<unknown, ActivityMark | null>();
    /** When a tab since closed was last used. */
    private past = 0;
    /** The time as the last tab to bring a new one has it, so an old page doesn't bring back what the user changed. */
    private after = 0;
    private last = false;
    private timer: ReturnType<typeof setTimeout> | null = null;

    /** `onChange` hears whether the pages are unused each time that changes. */
    constructor(private readonly onChange: (idle: boolean) => void) {}

    /** A tab on the connection, in use until its first mark says. */
    here(tab: unknown): void {
        if (this.tabs.has(tab)) return;
        this.tabs.set(tab, null);
        this.look();
    }

    mark(tab: unknown, mark: ActivityMark): void {
        const now = Date.now();
        const said = { at: Math.min(ms(mark?.at), now), after: ms(mark?.after), until: Math.min(ms(mark?.until), now + HOLD_MS) };
        if (this.tabs.get(tab)?.after !== said.after) this.after = said.after;
        this.tabs.set(tab, said);
        this.look();
    }

    gone(tab: unknown): void {
        const mark = this.tabs.get(tab);
        if (!this.tabs.delete(tab)) return;
        if (mark) this.past = Math.max(this.past, mark.at);
        this.look();
    }

    /** Whether nobody is using any of the pages, as of now. */
    get idle(): boolean {
        return this.idleIn() === 0;
    }

    stop(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.tabs.clear();
    }

    /** How long until nobody is using them if nothing more is said, ms: 0 already, null never. */
    private idleIn(): number | null {
        const marks = [...this.tabs.values()];
        if (this.after === 0 || marks.length === 0 || marks.some((mark) => !mark)) return null;
        const now = Date.now();
        // Where the computer's clock was set back since, a use after now counts as one now, and from now on.
        let used = this.past = Math.min(this.past, now), until = 0;
        for (const mark of marks as ActivityMark[]) {
            mark.at = Math.min(mark.at, now);
            mark.until = Math.min(mark.until ?? 0, now + HOLD_MS);
            used = Math.max(used, mark.at);
            until = Math.max(until, mark.until);
        }
        return Math.max(0, used === 0 ? 0 : used + this.after - now, until - now);
    }

    /** Looks at it now, and again when it would turn. */
    private look(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        const wait = this.idleIn();
        if (wait) this.timer = setTimeout(() => this.look(), Math.min(wait, MAX_TIMER_MS));
        const idle = wait === 0;
        if (idle === this.last) return;
        this.last = idle;
        this.onChange(idle);
    }
}

export interface ActivitySettings {
    /** How long without use until the user shows as Away, ms; 0 for never. */
    after: number;
    /** The page is an app's: put away (hidden), it is out of use at once, not after `after`. */
    app?: boolean;
}

interface Listened {
    addEventListener(event: string, fn: (event: any) => void, options?: unknown): void;
    removeEventListener(event: string, fn: (event: any) => void, options?: unknown): void;
}

/** As much of a page's window as `Activity` uses. */
export interface PageLike extends Listened {
    document?: Listened & { readonly visibilityState?: string };
}

/**
 * What a person does with a page. Not `scroll`: a page scrolls by itself as messages come. `wheel`, `touchmove` and
 * `keydown` are what people scroll with.
 */
const USES = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'touchmove', 'focus'];
const LISTEN = { capture: true, passive: true };

export class Activity {
    private settings: ActivitySettings | null = null;
    /** When the last mark went out that said the page is used. */
    private saidAt = 0;
    private holds = 0;
    private holdTimer: ReturnType<typeof setInterval> | null = null;
    private pointer = '';

    /** `send` gets each mark, for the clock of the page's connection. */
    constructor(private readonly send: (mark: ActivityMark) => void, private readonly page: PageLike | null = thisPage()) {}

    /**
     * Turns it on, or changes it: the site's setting or the user's own. The page counts as used now, as somebody just
     * opened it or changed the setting. With `after` 0 the user never shows as Away from here.
     */
    set(settings: ActivitySettings): this {
        if (this.settings && this.settings.after === ms(settings.after) && !!this.settings.app === !!settings.app) return this;
        if (!this.settings) this.listen(true);
        this.settings = { after: ms(settings.after), app: !!settings.app };
        if (this.settings.app && this.hidden && this.holds === 0) this.leave();
        else this.say();
        return this;
    }

    /** The page is used in a way its events don't show: in a frame, or on a device an app hears. */
    used(): void {
        if (!this.settings?.after) return;
        // A clock set back since counts as a window past.
        const since = Date.now() - this.saidAt;
        if (since < 0 || since >= Math.min(ACTIVITY_WINDOW_MS, this.settings.after / 4)) this.say();
    }

    /**
     * In use until the function it returns is called, with nobody touching the page: a call, a video. A page that is
     * gone without calling it lets go by itself.
     */
    hold(): () => void {
        let held = true;
        this.holds++;
        if (!this.holdTimer) this.holdTimer = setInterval(() => this.say(), HOLD_AGAIN_MS);
        this.say();
        return () => {
            if (!held) return;
            held = false;
            if (--this.holds > 0) return;
            this.letGo();
            if (this.settings?.app && this.hidden) this.leave();
            else this.say();
        };
    }

    /** Out of use now, as an app put away, until it is used again. Nothing while held. */
    leave(): void {
        if (!this.settings || this.holds > 0) return;
        this.saidAt = 0;
        this.send({ at: 0, after: this.settings.after });
    }

    /** Stops listening. The last mark stands. */
    stop(): void {
        if (this.settings) this.listen(false);
        this.settings = null;
        this.holds = 0;
        this.letGo();
    }

    private get hidden(): boolean {
        return this.page?.document?.visibilityState === 'hidden';
    }

    private letGo(): void {
        if (this.holdTimer) clearInterval(this.holdTimer);
        this.holdTimer = null;
    }

    /** Says the page is used now. */
    private say(): void {
        if (!this.settings) return;
        const now = this.saidAt = Date.now();
        this.send({ at: now, after: this.settings.after, ...(this.holds > 0 ? { until: now + HOLD_MS } : {}) });
    }

    private listen(on: boolean): void {
        if (!this.page) return;
        const change = on ? 'addEventListener' : 'removeEventListener';
        for (const event of USES) this.page[change](event, this.onUse, LISTEN);
        this.page.document?.[change]('visibilitychange', this.onVisible);
    }

    private readonly onUse = (event: any): void => {
        // One a script made isn't anybody's.
        if (event?.isTrusted === false) return;
        if (event?.type === 'pointermove') {
            // The browser sends one when what is under a still pointer changes.
            const pointer = event.screenX + ':' + event.screenY;
            if (pointer === this.pointer) return;
            this.pointer = pointer;
        }
        this.used();
    };

    private readonly onVisible = (): void => {
        if (!this.hidden) this.used();
        else if (this.settings?.app) this.leave();
    };
}

function thisPage(): PageLike | null {
    const scope = globalThis as { document?: unknown; addEventListener?: unknown };
    return scope.document && typeof scope.addEventListener === 'function' ? scope as unknown as PageLike : null;
}
