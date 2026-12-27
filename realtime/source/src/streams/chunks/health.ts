// How the machine and the page playing a stream in chunks are doing, for the viewer's `played` report (protocol.ts,
// ChunkHealth): what a WebRTC viewer's client tells its node of the same (rtc-client's MeshHealthWatch, its
// meshHealth.ts), counted the same way, so the operators' live view judges both alike. A viewer in chunks loads no RTC
// client, so this is its own copy of the part that has nothing to do with WebRTC: the CPU pressure the system reports
// (Compute Pressure API), the main thread's long tasks (Long Tasks API), the page going hidden and shown, the battery
// charging or not, and the machine once. Each an event the browser raises anyway, adding to a counter: no timer of its
// own. A browser that has none of an API gives none of its numbers.

import type {ChunkHealth} from "../protocol.js";

type Pressure = NonNullable<ChunkHealth[ 'cpu' ]>;
const PRESSURE_RANK : Record<Pressure, number> = { nominal: 0, fair: 1, serious: 2, critical: 3 };

// A main-thread task this long or longer is a hang worth telling (the Long Tasks API reports from 50 ms), as rtc-client.
export const HANG_MS = 200;

// The PressureObserver's sample interval: it raises an event only when the state changes.
const PRESSURE_SAMPLE_MS = 2000;

interface Counters {
    cpu? : Pressure;
    cpuMs : number;
    pressure? : Pressure;
    pressureAt : number;
    hangs : number;
    hangMs : number;
    hiddenMs : number;
    hiddenAt? : number;
}

export class ChunkHealthWatch {
    private c : Counters;
    private battery? : boolean;
    private stops : Array<() => void> = [];
    private machineSaid = false;
    private static gpu? : Promise<string | undefined>;

    constructor( private readonly now : () => number = Date.now ){
        this.c = this.fresh();
    }

    // Starts counting: every listener and observer the browser has, none it hasn't.
    start(){
        if( this.stops.length ) return;
        this.c = this.fresh();
        const g = globalThis as any;
        if( typeof g.PressureObserver === 'function' ){
            try {
                const observer = new g.PressureObserver( ( records : Array<{ state : Pressure }> ) => {
                    for( const r of records ) this.pressureChanged( r.state );
                } );
                Promise.resolve( observer.observe( 'cpu', { sampleInterval: PRESSURE_SAMPLE_MS } ) ).catch( () => {} );
                this.stops.push( () => observer.disconnect() );
            } catch {
                // not allowed here (a frame without the permission policy)
            }
        }
        if( typeof g.PerformanceObserver === 'function' && g.PerformanceObserver.supportedEntryTypes?.includes( 'longtask' ) ){
            try {
                const observer = new g.PerformanceObserver( ( list : { getEntries() : Array<{ duration : number }> } ) => {
                    for( const e of list.getEntries() ) this.longTask( e.duration );
                } );
                observer.observe( { type: 'longtask' } );
                this.stops.push( () => observer.disconnect() );
            } catch {
                // no long tasks here
            }
        }
        if( typeof document !== 'undefined' && typeof document.addEventListener === 'function' ){
            const visibility = () => this.visibilityChanged( document.visibilityState === 'hidden' );
            visibility();
            document.addEventListener( 'visibilitychange', visibility );
            this.stops.push( () => document.removeEventListener( 'visibilitychange', visibility ) );
        }
        if( typeof g.navigator?.getBattery === 'function' ){
            Promise.resolve( g.navigator.getBattery() ).then( ( b : any ) => {
                const charging = () => { this.battery = ! b.charging; };
                charging();
                b.addEventListener?.( 'chargingchange', charging );
                this.stops.push( () => b.removeEventListener?.( 'chargingchange', charging ) );
            } ).catch( () => {} );
        }
    }

    stop(){
        this.stops.forEach( ( s ) => s() );
        this.stops = [];
    }

    longTask( ms : number ){
        if( ms < HANG_MS ) return;
        this.c.hangs++;
        this.c.hangMs = Math.max( this.c.hangMs, Math.round( ms ) );
    }

    pressureChanged( state : Pressure, now = this.now() ){
        if( ! ( state in PRESSURE_RANK ) ) return;
        this.accountPressure( now );
        this.c.pressure = state;
        if( ! this.c.cpu || PRESSURE_RANK[ state ] > PRESSURE_RANK[ this.c.cpu ] ) this.c.cpu = state;
    }

    visibilityChanged( hidden : boolean, now = this.now() ){
        if( hidden && this.c.hiddenAt === undefined ) this.c.hiddenAt = now;
        else if( ! hidden && this.c.hiddenAt !== undefined ){
            this.c.hiddenMs += now - this.c.hiddenAt;
            this.c.hiddenAt = undefined;
        }
    }

    // Whether something since the last reading can't wait for the next: CPU under serious pressure, a hang of a second.
    troubled() : boolean {
        return ( this.c.cpu !== undefined && PRESSURE_RANK[ this.c.cpu ] >= PRESSURE_RANK.serious ) || this.c.hangMs >= 1000;
    }

    // What happened since the last reading, and the counters started over. Only what there is to say: a quiet page on a
    // fine machine says almost nothing. The machine once, in the first reading.
    async reading( now = this.now() ) : Promise<ChunkHealth> {
        this.accountPressure( now );
        const c = this.c;
        const out : ChunkHealth = {};
        if( c.cpu && c.cpu !== 'nominal' ) out.cpu = c.cpu;
        if( c.cpuMs > 0 ) out.cpuMs = c.cpuMs;
        if( c.hangs > 0 ){
            out.hangs = c.hangs;
            out.hangMs = c.hangMs;
        }
        const hiddenMs = c.hiddenMs + ( c.hiddenAt !== undefined ? now - c.hiddenAt : 0 );
        if( hiddenMs > 0 ) out.hiddenMs = hiddenMs;
        if( this.battery !== undefined ) out.battery = this.battery;
        if( ! this.machineSaid ){
            const machine = await ChunkHealthWatch.machine();
            if( machine ) out.machine = machine;
            this.machineSaid = true;
        }
        // what carries on (a pressure state, a hidden page) starts the next reading as it is now
        this.c = { ...this.fresh(), cpu: c.pressure, pressure: c.pressure, pressureAt: now, hiddenAt: c.hiddenAt !== undefined ? now : undefined };
        return out;
    }

    private fresh() : Counters {
        return { cpuMs: 0, pressureAt: this.now(), hangs: 0, hangMs: 0, hiddenMs: 0 };
    }

    private accountPressure( now : number ){
        if( this.c.pressure && PRESSURE_RANK[ this.c.pressure ] >= PRESSURE_RANK.serious ) this.c.cpuMs += now - this.c.pressureAt;
        this.c.pressureAt = now;
    }

    // The machine: its cores and memory as the browser rounds them, and its graphics adapter where WebGPU names it.
    private static async machine() : Promise<ChunkHealth[ 'machine' ] | undefined> {
        const nav = ( globalThis as any ).navigator;
        if( ! nav ) return undefined;
        const out : NonNullable<ChunkHealth[ 'machine' ]> = {};
        if( typeof nav.hardwareConcurrency === 'number' ) out.cores = nav.hardwareConcurrency;
        if( typeof nav.deviceMemory === 'number' ) out.memGb = nav.deviceMemory;
        const gpu = await ChunkHealthWatch.gpuName( nav );
        if( gpu ) out.gpu = gpu;
        return Object.keys( out ).length ? out : undefined;
    }

    // The graphics adapter's vendor and architecture (WebGPU's adapter info), once a page and at most 300 ms: a
    // low-power adapter asked for, so a laptop's second GPU isn't woken for it.
    private static gpuName( nav : any ) : Promise<string | undefined> {
        if( ! ChunkHealthWatch.gpu ){
            const ask = async () : Promise<string | undefined> => {
                if( ! nav.gpu || typeof nav.gpu.requestAdapter !== 'function' ) return undefined;
                const adapter = await nav.gpu.requestAdapter( { powerPreference: 'low-power' } );
                const info = adapter?.info;
                const name = [ info?.vendor, info?.architecture ].filter( ( s : unknown ) => typeof s === 'string' && s ).join( ' ' );
                return name ? name.slice( 0, 60 ) : undefined;
            };
            ChunkHealthWatch.gpu = Promise.race( [
                ask().catch( () => undefined ),
                new Promise<undefined>( ( resolve ) => setTimeout( () => resolve( undefined ), 300 ) ),
            ] );
        }
        return ChunkHealthWatch.gpu;
    }
}
