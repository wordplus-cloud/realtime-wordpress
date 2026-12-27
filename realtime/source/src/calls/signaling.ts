import type {CallId, CallTransport} from "./transport.js";
import {
    AliveAck,
    FailedAck,
    IceAck,
    JoinAck,
    PulseAck,
    PulseBody,
    randomId,
    SealedSignal,
    ServerMessage,
    SignalAck,
    SignalBody,
    SyncAck
} from "./types.js";
import type {QualityReading} from "./quality.js";

const ACK_TIMEOUT = 8000;

// How long a signal waits for the socket to come back. It used to count
// every second the socket was down as one of its five attempts, so a signal
// made during an outage of more than four seconds was dropped for good — and
// an ICE restart offer lost that way left its side with an offer nobody would
// answer, from which no restart makes another. The relay gives a side whose
// socket has gone this long to return, and a signal waits for it as long.
const SIGNAL_OFFLINE_WAIT = 45000;

// How long joining a call waits for the socket to come back. Answered a moment
// after a dropout, the join gave it two seconds where a reconnect takes one to
// five, and the call ended as one that could not be connected (25 Dec 2026).
const JOIN_OFFLINE_WAIT = 20000;

// How long a signal waits for the one before it to be acknowledged, once
// that one is on the wire (P2PSignaling.signal).
const SIGNAL_PIPELINE_MS = 250;

// A socket that still says it is connected but answers nothing: a request has
// waited this long and nothing at all has been answered meanwhile. The socket
// only finds out at its ping timeout, up to three quarters of a minute later,
// and until then whatever this side sends sits in it. A Firefox caller's
// socket stalled for 47 s on 31 Oct 2026 while its audio kept flowing, its
// ICE restart offer waited in it all that time, and the restart arrived after
// the connection had come back on its own (a call of 31 Oct 2026). A slow socket
// that does answer, however late each answer, is not stalled: the clock runs
// from the last answer.
const SOCKET_STALL = 5000;

// How many of the latest round trips the estimate is taken from.
const ROUND_TRIPS_KEPT = 5;

// A callee that accepted and then could not join tells the relay, which ends
// the call at the caller as well: the caller stops ringing and waits once the
// acceptance arrives, and it waited on a join that was never coming until it
// hung up. The relay takes a leave from a participant that has not joined,
// so a throwaway session does.
export function leaveUnjoined( transport: CallTransport, callId: CallId, reason: string ): void {
    try {
        transport.send( { op: 'leave', call_id: callId, session: randomId( 16 ), reason } );
    } catch (e) {}
}

// A test switch that has this page hear the relay late, its messages and its
// answers alike, as a side on a slow link does: bm_p2p_lag = milliseconds.
// It walks the road of a caller that heard everything five seconds late
// (ppl.travel, 30 Oct 2026) on a working network.
function signalLag(): number {
    try {
        const ms = Number( window.localStorage.getItem( 'bm_p2p_lag' ) );

        return Number.isFinite( ms ) && ms > 0 ? Math.min( ms, 20000 ) : 0;
    } catch (e) {
        return 0;
    }
}

// A test switch that has this page's socket stall the way a TCP connection on
// a broken uplink does, still connected while nothing it sends gets through:
// bm_p2p_stall = the time, in milliseconds since 1970, until which it stalls,
// read as each request goes, so a test can stall a call already running. What
// is sent until then goes out at that time, and is answered then.
function stalledUntil( now: number ): number {
    try {
        const until = Number( window.localStorage.getItem( 'bm_p2p_stall' ) );

        return Number.isFinite( until ) && until > now ? Math.min( until, now + 120000 ) : 0;
    } catch (e) {
        return 0;
    }
}

export class P2PSignaling {
    readonly session: string = randomId( 16 );
    private queue: Promise<unknown> = Promise.resolve();
    private closed = false;
    private readonly stopListening: () => void;
    private readonly lag = signalLag();
    // The requests on the wire, by when each went, and when anything was last
    // answered: what tells a stalled socket from a quiet one (stalledFor).
    // A stall, once seen, lasts until something is answered: the requests
    // that found it time out and are retried, or given up, and that is not
    // the socket coming back.
    private readonly inflight = new Map<number, number>();
    private inflightSeq = 0;
    private lastAnswerAt = 0;
    private stalledSince = 0;
    private readonly roundTrips: number[] = [];
    // A stall a test switch asked for (stallForTest), beside bm_p2p_stall.
    private testStallUntil = 0;

    constructor(
        readonly transport: CallTransport,
        readonly callId: CallId,
        private readonly onMessage: ( message: ServerMessage ) => void
    ) {
        this.stopListening = transport.listen( callId, this.session, ( message ) => {
            if( this.closed ) return;

            if( this.lag > 0 ){
                window.setTimeout( () => {
                    if( ! this.closed ) this.onMessage( message as unknown as ServerMessage );
                }, this.lag );
                return;
            }

            this.onMessage( message as unknown as ServerMessage );
        } );
    }

    get connected(): boolean {
        return this.transport.connected;
    }

    get isClosed(): boolean {
        return this.closed;
    }

    // How long the socket has sat on a request with nothing at all answered,
    // once that is SOCKET_STALL or more; 0 otherwise. A socket that is down
    // is `connected` false, which the session reads first.
    stalledFor( now = Date.now() ): number {
        if( this.closed || ! this.connected ) return 0;

        if( this.stalledSince === 0 && this.inflight.size > 0 ){
            let oldest = Infinity;

            for( const at of this.inflight.values() ){
                if( at < oldest ) oldest = at;
            }

            const since = Math.max( oldest, this.lastAnswerAt );

            if( now - since >= SOCKET_STALL ) this.stalledSince = since;
        }

        return this.stalledSince > 0 ? now - this.stalledSince : 0;
    }

    // The longest of the latest round trips to the relay and back, in
    // milliseconds: 0 before any. A side waiting for the other side's offer
    // waits that much longer on a slow socket.
    roundTrip(): number {
        return this.roundTrips.length > 0 ? Math.max( ...this.roundTrips ) : 0;
    }

    // For a test switch (bm_p2p_hold_sdp): this socket stalls from now, as
    // bm_p2p_stall has it, for `ms`.
    stallForTest( ms: number ): void {
        this.testStallUntil = Date.now() + Math.min( Math.max( 0, ms ), 120000 );
    }

    // One request on the wire, counted there until it is answered or given
    // up on (the returned function).
    private sendNow( payload: Record<string, unknown>, onAnswer: ( response: any ) => void ): () => void {
        const id = ++this.inflightSeq;
        const sentAt = Date.now();
        const message = { ...payload, call_id: this.callId, session: this.session };

        this.inflight.set( id, sentAt );

        // A late answer, after the request was given up on, still says the
        // socket carries answers again.
        const answered = ( response: any ) => {
            const now = Date.now();

            this.inflight.delete( id );
            this.lastAnswerAt = now;
            this.stalledSince = 0;
            this.roundTrips.push( now - sentAt + this.lag );

            if( this.roundTrips.length > ROUND_TRIPS_KEPT ) this.roundTrips.shift();

            onAnswer( response );
        };

        const until = Math.max( stalledUntil( sentAt ), this.testStallUntil > sentAt ? this.testStallUntil : 0 );

        if( until > 0 ){
            window.setTimeout( () => {
                if( ! this.closed ) this.transport.send( message, answered );
            }, until - sentAt );
        } else {
            this.transport.send( message, answered );
        }

        // Given up on with nothing answered since it went: the stall it waited
        // through is one, whether or not anyone asked meanwhile.
        return () => {
            this.inflight.delete( id );

            if( this.stalledSince === 0 ){
                const since = Math.max( sentAt, this.lastAnswerAt );

                if( Date.now() - since >= SOCKET_STALL ) this.stalledSince = since;
            }
        };
    }

    // `offlineWait` is how long the request may sit out a socket that is down
    // before the seconds start counting as attempts; `onSent` is told once,
    // when it first goes out on a connected socket; `outlives`: it goes on
    // once this signaling is closed.
    private request<T extends { ok: boolean }>( payload: Record<string, unknown>, attempts = 3, offlineWait = 0, onSent?: () => void, outlives = false ): Promise<T> {
        return new Promise<T>( ( resolve, reject ) => {
            let waited = 0;
            let told = false;

            const attempt = ( n: number ) => {
                if( this.closed && ! outlives ){
                    reject( new Error( 'closed' ) );
                    return;
                }

                if( ! this.connected ){
                    if( waited < offlineWait ){
                        waited += 1000;
                        window.setTimeout( () => attempt( n ), 1000 );
                    } else if( n < attempts ){
                        window.setTimeout( () => attempt( n + 1 ), 1000 );
                    } else {
                        reject( new Error( 'socket_disconnected' ) );
                    }

                    return;
                }

                let settled = false;
                let giveUp: () => void = () => {};

                const timer = window.setTimeout( () => {
                    if( settled ) return;
                    settled = true;
                    giveUp();

                    if( n < attempts ){
                        attempt( n + 1 );
                    } else {
                        reject( new Error( 'ack_timeout' ) );
                    }
                }, ACK_TIMEOUT );

                giveUp = this.sendNow( payload, ( response: T ) => {
                    if( settled ) return;
                    settled = true;
                    window.clearTimeout( timer );

                    if( this.lag > 0 ){
                        window.setTimeout( () => resolve( response ), this.lag );
                    } else {
                        resolve( response );
                    }
                } );

                if( ! told && onSent ){
                    told = true;
                    onSent();
                }
            };

            attempt( 1 );
        } );
    }

    // Whether the relay handles this session's signals in their order, which its join says (`ordered`): only then may a
    // signal go without waiting for the one before to be acknowledged. The relay waits on its store before it relays
    // each, and one before 30 Oct 2026 relayed two that came together the other way round: a camera's last two size
    // wishes reversed left it at the smaller.
    private ordered = false;

    join( params: { epoch: number; last_id: string | null; resume?: boolean; fresh?: boolean } ): Promise<JoinAck> {
        // A rejoin is asked for as the socket comes back, and again after that.
        return this.request<JoinAck>( { op: 'join', ...params }, 3, params.resume ? 0 : JOIN_OFFLINE_WAIT ).then( ( ack ) => {
            if( ack && ( ack as { ordered?: unknown } ).ordered === true ) this.ordered = true;

            return ack;
        } );
    }

    // Signals go out in their order. To a relay that handles them in order
    // (`ordered`), each goes once the one before it is on the wire, which a
    // connected socket keeps in order; to any other, once the one before it
    // is acknowledged, as before. Waiting for each acknowledgement, a side
    // that heard the relay late sent one signal a round trip: six seconds
    // behind, a caller's answer to the other side's restart sat behind its
    // own candidates until the restart was given up (bm_p2p_lag, 30 Oct
    // 2026). A quick acknowledgement still goes first, up to
    // SIGNAL_PIPELINE_MS, and a signal that is not answered is sent again by
    // itself, as before; the relay drops a repeat by its nonce. While the
    // socket is down they wait in order for it.
    signal( generation: number, body: SignalBody | SealedSignal ): Promise<SignalAck> {
        const nonce = randomId( 16 );

        if( ! this.ordered ){
            const task = () => this.request<SignalAck>( { op: 'signal', generation, nonce, body }, 5, SIGNAL_OFFLINE_WAIT );
            const next = this.queue.then( task, task );

            this.queue = next.catch( () => undefined );

            return next;
        }

        let release: () => void = () => {};
        const onWire = new Promise<void>( ( resolve ) => { release = resolve; } );
        const task = () => {
            const sent = this.request<SignalAck>( { op: 'signal', generation, nonce, body }, 5, SIGNAL_OFFLINE_WAIT, () => window.setTimeout( release, SIGNAL_PIPELINE_MS ) );

            sent.then( release, release );

            return sent;
        };
        const next = this.queue.then( task, task );

        this.queue = onWire;

        return next;
    }

    // A signal worth something only now (an app's data, P2PCallSession.sendData): one attempt, beside the queue the
    // call's own signals keep their order in, and none while the socket is down. In that queue each would hold the next
    // for SIGNAL_PIPELINE_MS, an offer behind a few reactions included, and one that waited out an outage would arrive
    // long after it meant anything.
    signalNow( generation: number, body: SignalBody | SealedSignal ): Promise<SignalAck> {
        return this.request<SignalAck>( { op: 'signal', generation, nonce: randomId( 16 ), body }, 1 );
    }

    sync( lastId: string | null ): Promise<SyncAck> {
        return this.request<SyncAck>( { op: 'sync', last_id: lastId } );
    }

    // Asked for on the way into an ICE restart, which must not wait on it:
    // one attempt, and the restart races it against a short clock and goes
    // on with the credentials it has.
    iceServers(): Promise<IceAck> {
        return this.request<IceAck>( { op: 'ice_servers' }, 1 );
    }

    alive(): Promise<AliveAck> {
        return this.request<AliveAck>( { op: 'alive' }, 1 );
    }

    // This side's counters, every couple of seconds while the direct path
    // runs; the reply carries the other side's and, when the relay has
    // judged the path dead, the room. One attempt: the next pulse is two
    // seconds away. A quality reading rides on one when it is due.
    pulse( pulse: PulseBody, quality?: QualityReading ): Promise<PulseAck> {
        return this.request<PulseAck>( quality ? { op: 'pulse', pulse, quality } : { op: 'pulse', pulse }, 1 );
    }

    // What this side is running the call on, for the call record. Best
    // effort: a call is not worth failing over its own bookkeeping.
    report( report: unknown ): Promise<{ ok: boolean }> {
        return this.request<{ ok: boolean }>( { op: 'report', report }, 1 );
    }

    // What this side saw, for the call's readable trace. A report only exists
    // for a call that got far enough to have one, and the calls worth reading
    // about are the ones that did not: this goes out while it is happening.
    // Nothing waits on it, but a batch that a hiccup swallows is the account
    // of the very seconds worth reading, so it is tried three times and the
    // session puts a batch that still failed back in front of the next one.
    trace( lines: string[] ): Promise<{ ok: boolean }> {
        return this.request<{ ok: boolean }>( { op: 'trace', lines }, 3 );
    }

    // Waits out an outage like a signal: the relay learning of it is what
    // moves the other side, and a side that gave up while its socket was
    // down used to leave the other one on a dead direct path.
    failed( reason: string ): Promise<FailedAck> {
        return this.request<FailedAck>( { op: 'failed', reason }, 3, SIGNAL_OFFLINE_WAIT );
    }

    // Hanging up closes this signaling in the same breath, and the other side
    // waits on this word alone: made while the socket was down it was thrown
    // away, and the other side sat in a silent call for 33 to 41 s, until it
    // gave the connection up (25 Dec 2026). So it waits out an outage like a
    // signal, closed or not. The call is over on this side, and its id is no
    // other call's, so a late one ends nothing else.
    leave( reason: string ): Promise<{ ok: boolean }> {
        return this.request<{ ok: boolean }>( { op: 'leave', reason }, 3, SIGNAL_OFFLINE_WAIT, undefined, true );
    }

    close(): void {
        this.closed = true;
        this.stopListening();
    }
}
