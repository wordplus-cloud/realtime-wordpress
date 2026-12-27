import type {ChatMessage, Reaction} from "./protocol.js";

// A test stream: a host on a site whose streams the cloud doesn't take yet goes live in this browser alone, and watches
// it on the stream's page as its viewers will. The studio's window keeps the test (`window.wordplusLiveStreamTests`, by
// the stream's id), and a page opened from it with window.open reads it from its opener: the same origin, so the same
// MediaStreamTrack objects play there, with no network and no signalling. Nobody else can see it, and nothing of it
// leaves the browser.
//
// The two windows share one agent, so the page calls the test's methods and the test calls the page's listener at once.
// Nothing here uses instanceof on what the other window made, which is of another realm, and a listener that throws (a
// page that is gone) is let go.

export const TEST_REGISTRY = 'wordplusLiveStreamTests';

// The most chat messages a test keeps, as a stream's chat shows its last ones.
export const TEST_CHAT_MAX = 200;

// The longest message, as the cloud takes them.
const TEST_TEXT_MAX = 500;

// The person every message of a test is from: the host, in the studio and on the page alike.
export const TEST_IDENTITY = 'local';

// What the studio sends: its camera, its shared screen, and the microphone and the screen's sound, each the track its
// preview shows (an effect's picture where one is on).
export interface TestMedia {
    camera : MediaStreamTrack | null;
    screen : MediaStreamTrack | null;
    audio : MediaStreamTrack[];
    micMuted : boolean;
}

export type TestEvent = { type : 'change' } | { type : 'reaction', kind : Reaction };

const NO_MEDIA : TestMedia = { camera: null, screen: null, audio: [], micMuted: true };

const sameMedia = ( a : TestMedia, b : TestMedia ) =>
    a.camera === b.camera && a.screen === b.screen && a.micMuted === b.micMuted && a.audio.length === b.audio.length && a.audio.every( ( t, i ) => t === b.audio[ i ] );

export class TestFeed {
    endedAt : number | null = null;
    media : TestMedia = NO_MEDIA;
    chat : ChatMessage[] = [];
    // The pages watching it, as they come and go.
    watching = 0;
    private readonly listeners = new Set<( event : TestEvent ) => void>();
    private seq = 0;

    constructor( readonly stream : string, readonly host : { name : string, avatar : string | null }, readonly startedAt : number ){}

    listen( listener : ( event : TestEvent ) => void ) : () => void {
        this.listeners.add( listener );
        return () => { this.listeners.delete( listener ); };
    }

    update( media : TestMedia ){
        if( this.endedAt !== null || sameMedia( media, this.media ) ) return;
        this.media = { ...media, audio: [ ...media.audio ] };
        this.tell( { type: 'change' } );
    }

    end( at : number = Date.now() ){
        if( this.endedAt !== null ) return;
        this.endedAt = at;
        this.media = NO_MEDIA;
        this.tell( { type: 'change' } );
    }

    // A page watching, until the function it gets back is called (once).
    watch() : () => void {
        this.watching += 1;
        this.tell( { type: 'change' } );
        let left = false;
        return () => {
            if( left ) return;
            left = true;
            this.watching = Math.max( 0, this.watching - 1 );
            this.tell( { type: 'change' } );
        };
    }

    // A message from the host, in the studio or on the page: null for nothing to say, or once the test has ended.
    say( text : string ) : ChatMessage | null {
        const said = String( text ).trim().slice( 0, TEST_TEXT_MAX );
        if( ! said || this.endedAt !== null ) return null;
        const at = Date.now();
        const message : ChatMessage = { id: at + '-' + ++this.seq, from: { id: TEST_IDENTITY, name: this.host.name, avatar: this.host.avatar, role: 'host' }, text: said, at };
        this.chat = [ ...this.chat, message ].slice( -TEST_CHAT_MAX );
        this.tell( { type: 'change' } );
        return message;
    }

    react( kind : Reaction ){
        if( this.endedAt === null && typeof kind === 'string' && kind ) this.tell( { type: 'reaction', kind } );
    }

    private tell( event : TestEvent ){
        for( const listener of [ ...this.listeners ] ){
            try {
                listener( event );
            } catch ( e ) {
                this.listeners.delete( listener );
            }
        }
    }
}

type Scope = Record<string, unknown>;

const registry = ( scope : Scope, make : boolean ) : Record<string, TestFeed> | null => {
    const found = scope[ TEST_REGISTRY ];
    if( found && typeof found === 'object' ) return found as Record<string, TestFeed>;
    if( ! make ) return null;
    const made : Record<string, TestFeed> = {};
    scope[ TEST_REGISTRY ] = made;
    return made;
};

// The studio's test, where a page it opens finds it.
export function publishTest( feed : TestFeed, scope : Scope = globalThis as unknown as Scope ){
    registry( scope, true )![ feed.stream ] = feed;
}

export function withdrawTest( feed : TestFeed, scope : Scope = globalThis as unknown as Scope ){
    const tests = registry( scope, false );
    if( tests && tests[ feed.stream ] === feed ) delete tests[ feed.stream ];
}

// The test of this stream in the window that opened this page, or null: none, a closed one, or another origin's, which
// the browser keeps out of reach.
export function openerTest( stream : string, scope : Scope = globalThis as unknown as Scope ) : TestFeed | null {
    try {
        const opener = scope.opener as ( Scope & { closed? : boolean } ) | null | undefined;
        if( ! opener || opener.closed ) return null;
        const feed = registry( opener, false )?.[ stream ];
        return feed && typeof feed.listen === 'function' && typeof feed.watch === 'function' ? feed : null;
    } catch ( e ) {
        return null;
    }
}

// The browser's channel for this origin where a studio says that its test of a stream runs, and no longer does, and a
// page asks. A page that cannot reach the studio through its opener (typed in, opened some other way, or kept apart from
// the studio by the site's Cross-Origin-Opener-Policy) learns that a test runs, so it can say how to watch it, though it
// cannot show it.
export const TEST_CHANNEL = 'wplus-live-stream-test';

export interface TestWord {
    test : 'on' | 'off' | 'ask';
    stream : string;
}

export interface TestWords {
    say( word : TestWord ) : void;
    close() : void;
}

// The channel, or null in a browser without one.
export function testChannel( listen : ( word : TestWord ) => void, scope : Scope = globalThis as unknown as Scope ) : TestWords | null {
    const Channel = scope.BroadcastChannel as ( new ( name : string ) => BroadcastChannel ) | undefined;
    if( typeof Channel !== 'function' ) return null;

    let channel : BroadcastChannel;
    try {
        channel = new Channel( TEST_CHANNEL );
    } catch ( e ) {
        return null;
    }
    channel.onmessage = ( event : MessageEvent ) => {
        const word = event.data as Partial<TestWord> | null;
        if( word && ( word.test === 'on' || word.test === 'off' || word.test === 'ask' ) && typeof word.stream === 'string' ) listen( { test: word.test, stream: word.stream } );
    };

    return {
        say: ( word ) => {
            try {
                channel.postMessage( word );
            } catch ( e ) {}
        },
        close: () => channel.close()
    };
}

// A track of a test in the page's <video> and <audio>, attached as the RTC client's tracks are (the views call attach
// and detach). Sound waits for the host (`silent`, the page's "Turn sound on"): the studio's microphone is in the same
// room, and would hear itself.
export class TestTrack {
    readonly sid : string;
    private readonly attached = new Set<HTMLMediaElement>();
    private silent : boolean;

    constructor( readonly mediaStreamTrack : MediaStreamTrack, silent : boolean = false ){
        this.sid = 'test-' + mediaStreamTrack.id;
        this.silent = silent && mediaStreamTrack.kind === 'audio';
    }

    get kind() : string {
        return this.mediaStreamTrack.kind;
    }

    attach( element : HTMLMediaElement ) : HTMLMediaElement {
        this.attached.add( element );
        if( ! this.silent ) this.play( element );
        return element;
    }

    detach( element? : HTMLMediaElement ) : HTMLMediaElement[] {
        const elements = element ? [ element ] : [ ...this.attached ];
        for( const e of elements ){
            this.attached.delete( e );
            e.srcObject = null;
        }
        return elements;
    }

    setSilent( silent : boolean ){
        if( this.mediaStreamTrack.kind !== 'audio' || silent === this.silent ) return;
        this.silent = silent;
        for( const element of this.attached ){
            if( silent ) element.srcObject = null; else this.play( element );
        }
    }

    private play( element : HTMLMediaElement ){
        element.srcObject = new MediaStream( [ this.mediaStreamTrack ] );
        void element.play?.()?.catch?.( () => {} );
    }
}
