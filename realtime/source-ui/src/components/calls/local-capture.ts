import { _x } from "../../inc/globals.ts";
import {
    BLACK, canRecord, canScreenshot, drawName, drawPerson, even, fileName, fitted, mediaOf, MediaRecording, Pictures, rounded, savePng, sizeTo, TILE,
    type Box, type CaptureEnvironment, type CaptureSource, type CaptureWords, type Frame, type LocalRecordingState
} from "../capture/media-capture.ts";
import type { CallContextInterface, CallParticipant } from "./context.ts";
import type { CallLayout } from "./call-screen.tsx";

// A call recorded and its screenshots taken in the user's own browser, saved as files on their computer, nothing going
// through the cloud (capture.tsx draws the controls; the shared recorder is ../capture/media-capture.ts, as a live
// stream's studio records with it). Whoever runs the call decides who may (CallContextInterface.localCapture).
//
// The picture is the call laid out as the site's own recording lays out its gallery (better-messages-server
// inc/recording/layout.ts): everyone in the biggest 16:9 tiles that fit, in the order they came, up to GALLERY_MAX, those
// with a picture first past it; a shared screen whole in the main area with the cameras in a strip beside it. Names on
// the tiles once there are two people, a ring round whoever speaks. Each picture as it goes out, never mirrored: the
// user's own camera with its effect (the room client's local track gives the processed picture). The user's own pins
// and hidden tiles are theirs alone, so the file does not follow them. A call with no picture (an audio call) records
// its sound alone.
//
// Where the others are asked first (`tell: 'ask'`), a recording has the user and whoever agreed to it, and nothing of
// anyone else: no picture, no sound, no screen, no name (recordedIn). A screenshot has everyone, as its own setting says.

export interface CallPiece extends Box {
    key : string;
    person : CallParticipant;
    screen : boolean;
    contain : boolean;
    named : boolean;
}

// At 720p, a 1080p frame scales them (the recording's LOOK).
const LOOK = { pad: 16, gap: 10, strip: 0.22 };
const GALLERY_MAX = 25;
const STRIP_MAX = 5;
// The recording's frame: what a call sends most of the time, and the files an hour of it makes (5 Mbps, some 2 GB).
export const RECORDING_FRAME : Frame = { w: 1280, h: 720 };
// A screenshot's.
export const SCREENSHOT_FRAME : Frame = { w: 1920, h: 1080 };
// The ring round whoever speaks.
const SPEAKING = '#3ecf6f';

// The picture of someone's in the call: their shared screen, or their camera. The user's own from the call's tracks
// where the participant's are not given.
function pictureOf( call : CallContextInterface, key : string, person : CallParticipant, screen : boolean ) : MediaStreamTrack | null {
    const mine = key === 'me';
    const track = screen ? person.screen ?? ( mine ? call.myScreenVideoTrack : null ) : person.video ?? ( mine ? call.myCameraTrack : null );
    const media = mediaOf( track );
    return media && media.readyState !== 'ended' ? media : null;
}

// Everyone in the call, in the order they came, the user too: their tile key and themselves. A call between two that
// runs directly holds the other side alone, and the user is drawn first from their own camera, screen and microphone
// (pictureOf, callSoundsOf), named as the app says (localCapture.self).
function peopleOf( call : CallContextInterface ) : Array<[ string, CallParticipant ]> {
    const people = Array.from( ( call.participantsRef?.current ?? call.participants ).entries() );
    if( people.some( ( [ key ] ) => key === 'me' ) ) return people;
    const self = call.localCapture?.self;
    const me = {
        identity: 'me', name: self?.name ?? '', avatar: self?.avatar ?? '', link: '', audioLevel: 0, isSpeaking: false, isPinned: false,
        quality: 'good', video: null, videoPub: null, audio: null, audioPub: null, screen: null, screenPub: null, screenAudio: null,
        screenAudioPub: null, canPublish: true, canAdmin: false, handRaised: false, micMuted: !! call.myMicMuted,
    } as unknown as CallParticipant;
    return [ [ 'me', me ], ...people ];
}

/** Whether someone, by their tile key, is in a picture or a file of the call. */
export type Included = ( key : string ) => boolean;
const everyone : Included = () => true;

// Who is in a recording: everyone, or where the others are asked first, the user and whoever said yes to this one. Any
// other answer, and none, is a no.
export function recordedIn( call : CallContextInterface ) : Included {
    const own = call.localCapture;
    if( own?.tell !== 'ask' ) return everyone;
    const consent = own.consent ?? {};
    return ( key ) => key === 'me' || consent[ key ] === 'yes';
}

// The biggest 16:9 tiles n of them make in an area, their rows centred.
function grid( n : number, area : Box, gap : number ) : Box[] {
    if( ! n ) return [];
    let best = { cols: 1, rows: n, tw: 0 };
    for( let cols = 1; cols <= n; cols++ ){
        const rows = Math.ceil( n / cols );
        const tw = Math.min( ( area.w - gap * ( cols - 1 ) ) / cols, ( ( area.h - gap * ( rows - 1 ) ) / rows ) * 16 / 9 );
        if( tw > best.tw ) best = { cols, rows, tw };
    }
    const tw = even( best.tw );
    const th = even( tw * 9 / 16 );
    const total = best.rows * th + ( best.rows - 1 ) * gap;
    return Array.from( { length: n }, ( _, i ) => {
        const r = Math.floor( i / best.cols );
        const c = i % best.cols;
        const inRow = Math.min( best.cols, n - r * best.cols );
        const rowW = inRow * tw + ( inRow - 1 ) * gap;
        return { x: Math.round( area.x + ( area.w - rowW ) / 2 + c * ( tw + gap ) ), y: Math.round( area.y + ( area.h - total ) / 2 + r * ( th + gap ) ), w: tw, h: th };
    } );
}

// The call on a frame: whose picture goes where, of the people in it (`included`, everyone unless given).
export function callPiecesOf( call : CallContextInterface, frame : Frame, included : Included = everyone ) : CallPiece[] {
    const people = peopleOf( call ).filter( ( [ key ] ) => included( key ) );
    if( ! people.length ) return [];
    const k = frame.h / 720;
    const pad = Math.round( LOOK.pad * k );
    const gap = Math.round( LOOK.gap * k );
    const area : Box = { x: pad, y: pad, w: frame.w - 2 * pad, h: frame.h - 2 * pad };
    const named = people.length > 1;
    const piece = ( [ key, person ] : [ string, CallParticipant ], box : Box, screen = false ) : CallPiece => ( {
        key, person, screen, named: named && ! screen, ...box,
        // A camera fills its 16:9 tile, a screen and a picture held upright are whole.
        contain: screen
    } );
    // Past the most there is room for, those with a picture first, in the order they came.
    const first = ( list : Array<[ string, CallParticipant ]>, most : number ) => list.length <= most ? list
        : [ ...list.filter( ( [ key, p ] ) => pictureOf( call, key, p, false ) ), ...list.filter( ( [ key, p ] ) => ! pictureOf( call, key, p, false ) ) ].slice( 0, most );

    const sharing = people.find( ( [ key, p ] ) => pictureOf( call, key, p, true ) );
    if( sharing ){
        const strip = first( people, STRIP_MAX );
        const stripW = even( area.w * LOOK.strip );
        const main = { x: area.x, y: area.y, w: area.w - stripW - gap, h: area.h };
        const column = { x: area.x + area.w - stripW, y: area.y, w: stripW, h: area.h };
        const th = Math.min( even( stripW * 9 / 16 ), even( ( column.h - gap * ( strip.length - 1 ) ) / strip.length ) );
        const tw = even( th * 16 / 9 );
        const total = strip.length * th + ( strip.length - 1 ) * gap;
        return [
            piece( sharing, main, true ),
            ...strip.map( ( entry, i ) => piece( entry, { x: Math.round( column.x + ( column.w - tw ) / 2 ), y: Math.round( column.y + ( column.h - total ) / 2 + i * ( th + gap ) ), w: tw, h: th } ) )
        ];
    }

    const shown = first( people, GALLERY_MAX );
    return grid( shown.length, area, gap ).map( ( box, i ) => piece( shown[i]!, box ) );
}

// Draws the call, frame after frame, from video elements of its own playing each picture (media-capture.ts, Pictures).
export class CallCompositor {
    private readonly pictures = new Pictures();

    constructor( readonly canvas : HTMLCanvasElement ){}

    // The tile keys drawn last, for the pictures held coming while it records.
    drawnKeys : string[] = [];

    draw( call : CallContextInterface, included : Included = everyone ){
        const context = this.canvas.getContext( '2d' );
        if( ! context ) return;
        const frame = { w: this.canvas.width, h: this.canvas.height };
        const k = frame.h / 720;
        const pieces = callPiecesOf( call, frame, included );
        context.fillStyle = BLACK;
        context.fillRect( 0, 0, frame.w, frame.h );
        const drawn = new Set<MediaStreamTrack>();
        for( const p of pieces ) this.drawPiece( context, call, p, k, drawn );
        this.pictures.keep( drawn );
        this.drawnKeys = Array.from( new Set( pieces.map( ( p ) => p.key ) ) );
    }

    ready( most : number ){
        return this.pictures.ready( most );
    }

    stop(){
        this.pictures.stop();
    }

    private drawPiece( context : CanvasRenderingContext2D, call : CallContextInterface, p : CallPiece, k : number, drawn : Set<MediaStreamTrack> ){
        const track = pictureOf( call, p.key, p.person, p.screen );
        const video = this.pictures.playing( track );
        if( track ) drawn.add( track );

        context.save();
        context.beginPath();
        rounded( context, p, p.screen ? 0 : 8 * k );
        context.fillStyle = track ? BLACK : TILE;
        context.fill();
        context.clip();
        if( video ){
            // A picture held upright (a phone's) whole, as the call shows it, a camera of the tile's shape filling it.
            const upright = video.videoHeight > video.videoWidth;
            const at = fitted( video.videoWidth, video.videoHeight, p, p.contain || upright );
            context.drawImage( video, at.x, at.y, at.w, at.h );
        } else if( ! track ){
            drawPerson( context, this.pictures, p.person, p, k );
        }
        if( p.named && p.person.name ) drawName( context, p.person.name, p, k );
        context.restore();

        if( ! p.screen && p.person.isSpeaking && ! p.person.micMuted ){
            context.save();
            context.strokeStyle = SPEAKING;
            context.lineWidth = Math.max( 2, Math.round( 3 * k ) );
            context.beginPath();
            const inset = context.lineWidth / 2;
            rounded( context, { x: p.x + inset, y: p.y + inset, w: p.w - inset * 2, h: p.h - inset * 2 }, 8 * k );
            context.stroke();
            context.restore();
        }
    }
}

// Every sound of the call: the user's own microphone as it goes out (never while it is muted: a microphone kept open
// to notice talking while muted is never sent, so never recorded) and their shared screen's sound, and everyone else's,
// of the people in it (`included`, everyone unless given).
export function callSoundsOf( call : CallContextInterface, included : Included = everyone ) : MediaStreamTrack[] {
    const sounds : MediaStreamTrack[] = [];
    for( const [ key, person ] of peopleOf( call ) ){
        if( ! included( key ) ) continue;
        const mine = key === 'me';
        const voice = mine ? person.audio ?? call.myMicrophoneTrack : person.audio;
        if( voice && ! ( mine && ( call.myMicMuted || person.micMuted ) ) ) sounds.push( mediaOf( voice )! );
        if( person.screenAudio ) sounds.push( mediaOf( person.screenAudio )! );
    }
    return sounds.filter( ( t ) => !! t && t.readyState !== 'ended' );
}

// Whether the call shows a picture to record or to screenshot: a video call's, or a screen shared in any call.
export function callHasPicture( call : CallContextInterface, included : Included = everyone ) : boolean {
    return peopleOf( call ).some( ( [ key, p ] ) => included( key ) && !! ( pictureOf( call, key, p, false ) || pictureOf( call, key, p, true ) ) );
}

// Whether the call is going, so worth recording, as the screen draws it (`layout`, none once it ended): a call between two
// while it is in progress (its action), a group chat, which has no action, once joined, and either through a reconnect,
// until it is disconnected.
export const callLive = ( call : CallContextInterface, layout : CallLayout | null ) => !! layout
    && call.connectionState !== 'disconnected'
    && ( layout === 'private' ? call.action === 'call_in_progress' : call.connectionState !== 'connecting' );

const words = () : CaptureWords => ( {
    video: _x( 'Video', 'A recording of a call saved on the computer', 'bp-better-messages' ),
    audio: _x( 'Audio', 'A recording of a call saved on the computer', 'bp-better-messages' ),
    startFailed: _x( 'The recording could not start. Try again.', 'A recording of a call saved on the computer', 'bp-better-messages' ),
    stoppedEarly: _x( 'Recording stopped early. What was recorded until then is saved.', 'A recording of a call saved on the computer', 'bp-better-messages' ),
    saveFailed: _x( 'The recording could not be saved. Try again.', 'A recording of a call saved on the computer', 'bp-better-messages' ),
    noSound: _x( 'Recording without sound: the browser did not start sound on this page.', 'A recording of a call saved on the computer', 'bp-better-messages' ),
} );

// The name a call's files start with: the app's, or "Call".
const titleOf = ( call : CallContextInterface ) => call.localCapture?.title || _x( 'Call', 'The start of the name of a file a call is saved as', 'bp-better-messages' );

/**
 * A recording of the call on the user's computer: its picture laid out on a canvas with every sound mixed in, or the
 * sound alone for a call with no picture as it starts (an audio call), until they stop it or the call ends. It reads
 * the call each time it draws (`update`, from the screen on each render) and is told of changes (`changed`), so it
 * follows who comes and goes, and who agrees to be in it (recordedIn). The pictures it draws are received whatever the
 * screen shows (`showTiles`), and held coming while the page is hidden (`localCapture.hold`).
 */
export class CallRecorder {
    private call : CallContextInterface;
    private readonly recording : MediaRecording;
    private readonly listeners = new Set<() => void>();
    private held : string[] = [];
    private generation = 0;

    // `layout`: the screen's for the call, none once it ended (callLive).
    constructor( call : CallContextInterface, private layout : CallLayout | null, private readonly env : CaptureEnvironment = {} ){
        this.call = call;
        this.recording = new MediaRecording( words(), env );
    }

    getState = () : LocalRecordingState => this.recording.getState();

    subscribe = ( listener : () => void ) => this.recording.subscribe( listener );

    // The call as the screen has it now: what the next frame draws, and whether it still goes.
    update( call : CallContextInterface, layout : CallLayout | null ){
        this.call = call;
        this.layout = layout;
    }

    // The call changed: its sounds followed, and a call that ended saves the recording.
    changed(){
        this.listeners.forEach( ( l ) => l() );
    }

    // Holds the pictures drawn, and lets go of those no longer drawn.
    private hold( keys : string[] | null ){
        const next = keys ?? [];
        if( next.length === this.held.length && next.every( ( k, i ) => k === this.held[i] ) ) return;
        this.held = next;
        this.call.showTiles?.( 'local-recording', next );
        this.call.localCapture?.hold?.( keys ? next : null );
    }

    start() : Promise<void> {
        // The file picker may outlive the screen. A stopped request must never start on a later call.
        const generation = this.generation;
        const now = this.env.now ?? Date.now;
        const at = new Date( now() );
        const title = titleOf( this.call );
        // A video call's picture, its cameras off too, or an audio call's where someone shares a screen as it starts.
        const picture = this.call.callInfo?.type === 'video' || callHasPicture( this.call, recordedIn( this.call ) );
        let compositor : CallCompositor | null = null;
        const source : CaptureSource = {
            live: () => this.generation === generation && callLive( this.call, this.layout ),
            picture: picture ? {
                prepare: async ( canvas ) => {
                    sizeTo( canvas, RECORDING_FRAME );
                    const drawing = compositor = new CallCompositor( canvas );
                    drawing.draw( this.call, recordedIn( this.call ) );
                    this.hold( drawing.drawnKeys );
                    await drawing.ready( 1000 );
                    drawing.draw( this.call, recordedIn( this.call ) );
                },
                draw: () => {
                    if( ! compositor ) return;
                    compositor.draw( this.call, recordedIn( this.call ) );
                    this.hold( compositor.drawnKeys );
                },
                stop: () => {
                    compositor?.stop();
                    this.hold( null );
                },
            } : null,
            sounds: () => callSoundsOf( this.call, recordedIn( this.call ) ),
            subscribe: ( listener ) => {
                this.listeners.add( listener );
                return () => { this.listeners.delete( listener ); };
            },
            hold: ( on ) => {
                if( ! on ) this.hold( null );
            },
        };
        return this.recording.start( source, ( extension ) => fileName( title, at, extension, title ) );
    }

    stop() : Promise<void> {
        this.generation++;
        return this.recording.stop();
    }
}

// A picture of the call as it shows now, laid out as its recording is, in Full HD, saved as a PNG file. Throws where the
// browser could not make it.
export async function callScreenshot( call : CallContextInterface, env : CaptureEnvironment = {} ) : Promise<string> {
    const canvas = env.canvas?.() ?? document.createElement( 'canvas' );
    sizeTo( canvas, SCREENSHOT_FRAME );
    const compositor = new CallCompositor( canvas );
    try {
        compositor.draw( call );
        await compositor.ready( 2000 );
        compositor.draw( call );
        const title = titleOf( call );
        return await savePng( canvas, fileName( title, new Date( ( env.now ?? Date.now )() ), 'png', title ), env );
    } finally {
        compositor.stop();
    }
}

// Whether this browser records a call (its picture with sound, or sound alone) and takes its screenshots.
export const canRecordCall = ( video : boolean, env : CaptureEnvironment = {} ) => canRecord( env, video ? 'video' : 'audio' );
export { canScreenshot };
