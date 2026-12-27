import {tick, type Ticker} from "../../inc/ticker.ts";

// A screenshot and a recording made in the person's own browser and saved as a file on their computer, neither going
// through the cloud: the parts a live stream's studio (streams/local-capture.ts) and a call (calls/local-capture.ts)
// share. Each draws its own picture on a canvas and gives its own sounds; this keeps the canvas moving on a worker's
// beat, mixes the sounds onto one track, records them with the browser's MediaRecorder and writes the file. It carries
// no words of its own: each caller passes its own (CaptureWords), in its own text domain.

export interface Box {
    x : number;
    y : number;
    w : number;
    h : number;
}

export interface Frame {
    w : number;
    h : number;
}

// The frames a second a recording is drawn at.
export const FPS = 30;
// How long a recording waits for its sound to flow; the wait ends as it does. Chrome runs a context it lets start as
// it is made, a microphone open or not (158 and 159), but Firefox took 1.0 to 1.05 s with a microphone open (162 on
// macOS, 2026-12-14), and a slower machine or a Bluetooth output more. A context held never runs, and only that
// recording starts this much later, without sound. Firefox's getAutoplayPolicy cannot tell the two apart: it said
// "allowed" where its sound never started, on a machine with no sound output.
export const SOUND_WAIT_MS = 5000;
export const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
// The colours a tile is painted in: one with a picture, one without, and a person's initials.
export const BLACK = '#000';
export const TILE = '#1b1d21';
export const INITIALS = '#3a3f47';

// Video needs even sizes and places: 4:2:0 has no odd pixels.
export const even = ( n : number ) => Math.max( 2, Math.round( n / 2 ) * 2 );
// A place on the frame, from its edge on.
export const evenAt = ( n : number ) => Math.max( 0, Math.round( n / 2 ) * 2 );

// Sizes a canvas to a frame.
export function sizeTo( canvas : HTMLCanvasElement, frame : Frame ){
    canvas.width = frame.w;
    canvas.height = frame.h;
}

// The media of a picture or a sound as the room client gives it (a track with its browser track under it): for one's
// own, the processed track, its effect applied. Null for a stream watched in chunks: its tracks play in an element
// (`element`), with no browser track under them.
export function mediaOf( track : unknown ) : MediaStreamTrack | null {
    const given = track as { mediaStreamTrack? : MediaStreamTrack } | null | undefined;
    return given && ! ( 'element' in given ) ? given.mediaStreamTrack ?? null : null;
}

// What a picture is drawn from: its media, or in chunks the video it plays in.
export type PictureMedia = MediaStreamTrack | HTMLVideoElement;

const isVideo = ( media : unknown ) : media is HTMLVideoElement => typeof HTMLVideoElement === 'function' && media instanceof HTMLVideoElement;

export function pictureOf( track : unknown ) : PictureMedia | null {
    const element = ( track as { element? : unknown } | null | undefined )?.element;
    return isVideo( element ) ? element : mediaOf( track );
}

// A file's name: its title, the day and the time, as "My show 2026-12-11 08-45-03.mp4". `fallback` names it where the
// title is empty, or has nothing a file system takes.
export function fileName( title : string | undefined, at : Date, extension : string, fallback : string ) : string {
    const clean = ( text : string ) => text.replace( /[\\/:*?"<>|\u0000-\u001f]+/g, ' ' ).replace( /\s+/g, ' ' ).trim().slice( 0, 80 ).trim();
    const name = clean( title ?? '' ) || clean( fallback );
    const two = ( n : number ) => String( n ).padStart( 2, '0' );
    const day = at.getFullYear() + '-' + two( at.getMonth() + 1 ) + '-' + two( at.getDate() );
    const time = two( at.getHours() ) + '-' + two( at.getMinutes() ) + '-' + two( at.getSeconds() );
    return name + ' ' + day + ' ' + time + '.' + extension;
}

// The first letters of the first two words of a name, as a tile shows someone without a picture.
export function initialsOf( name : string ) : string {
    return name.trim().split( /\s+/ ).slice( 0, 2 ).map( ( word ) => Array.from( word )[0] ?? '' ).join( '' ).toUpperCase() || '?';
}

// The picture fitted in a box: whole inside it, or filling it with its edges cut, in the middle either way.
export function fitted( width : number, height : number, box : Box, contain : boolean ) : Box {
    const scale = contain ? Math.min( box.w / width, box.h / height ) : Math.max( box.w / width, box.h / height );
    const w = width * scale;
    const h = height * scale;
    return { x: box.x + ( box.w - w ) / 2, y: box.y + ( box.h - h ) / 2, w, h };
}

export function rounded( context : CanvasRenderingContext2D, box : Box, radius : number ){
    if( radius > 0 && typeof context.roundRect === 'function' ) context.roundRect( box.x, box.y, box.w, box.h, radius );
    else context.rect( box.x, box.y, box.w, box.h );
}

// A name at the bottom left of its picture, on a dark label, cut to the width there is. `k`: the frame's height over 720.
export function drawName( context : CanvasRenderingContext2D, name : string, box : Box, k : number ){
    const size = Math.max( 10, Math.round( 13 * k ) );
    const pad = 6 * k;
    const margin = 8 * k;
    context.font = '500 ' + size + 'px ' + FONT;
    context.textBaseline = 'middle';
    context.textAlign = 'left';
    let text = name;
    const room = box.w - margin * 2 - pad * 2;
    if( room <= 0 ) return;
    while( text.length > 1 && context.measureText( text ).width > room ) text = text.slice( 0, -2 ) + '…';
    const w = context.measureText( text ).width + pad * 2;
    const h = size + pad * 1.2;
    const x = box.x + margin;
    const y = box.y + box.h - margin - h;
    context.fillStyle = 'rgba(0, 0, 0, 0.55)';
    context.beginPath();
    rounded( context, { x, y, w, h }, 5 * k );
    context.fill();
    context.fillStyle = '#fff';
    context.fillText( text, x + pad, y + h / 2 );
}

// What a canvas draws from: a video element of its own playing each picture, and the images a page gives (avatars, a
// logo), loaded as CORS allows so the canvas stays readable. One that may not be read is left out, the initials in an
// avatar's place. Elements no longer drawn are let go (`keep`).
export class Pictures {
    private readonly videos = new Map<MediaStreamTrack, HTMLVideoElement>();
    private readonly images = new Map<string, HTMLImageElement | false>();

    video( track : MediaStreamTrack ) : HTMLVideoElement | null {
        const had = this.videos.get( track );
        if( had ) return had;
        if( typeof document === 'undefined' || typeof MediaStream !== 'function' ) return null;
        const video = document.createElement( 'video' );
        video.muted = true;
        video.playsInline = true;
        video.autoplay = true;
        video.srcObject = new MediaStream( [ track ] );
        void video.play()?.catch( () => null );
        this.videos.set( track, video );
        return video;
    }

    // A video playing its first frame on, else null. One the page plays the picture in is drawn from as it is.
    playing( media : PictureMedia | null ) : HTMLVideoElement | null {
        const video = isVideo( media ) ? media : media ? this.video( media ) : null;
        return video && video.readyState >= 2 && video.videoWidth > 0 ? video : null;
    }

    // The size a picture arrives at, as its video has it, or its track says: null before it is known.
    size( media : PictureMedia ) : Frame | null {
        const video = isVideo( media ) ? media : this.videos.get( media );
        if( video && video.videoWidth > 0 && video.videoHeight > 0 ) return { w: video.videoWidth, h: video.videoHeight };
        const settings = isVideo( media ) ? {} : media.getSettings?.() ?? {};
        return settings.width && settings.height ? { w: settings.width, h: settings.height } : null;
    }

    // An image as CORS allows it: null while it loads, and for good once it failed (a server that doesn't allow it).
    image( src : string ) : HTMLImageElement | null {
        const had = this.images.get( src );
        if( had !== undefined ) return had && had.complete && had.naturalWidth > 0 ? had : null;
        if( typeof Image !== 'function' ) return null;
        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.decoding = 'async';
        image.onerror = () => this.images.set( src, false );
        image.src = src;
        this.images.set( src, image );
        return null;
    }

    // Once every picture drawn has its first frame and every image has loaded or failed, or `most` ms have passed.
    async ready( most : number ){
        const until = Date.now() + most;
        const done = () => Array.from( this.videos.values() ).every( ( v ) => v.readyState >= 2 && v.videoWidth > 0 )
            && Array.from( this.images.values() ).every( ( i ) => i === false || i.complete );
        while( ! done() && Date.now() < until ) await new Promise( ( resolve ) => setTimeout( resolve, 50 ) );
    }

    // Lets go of the videos of every picture not drawn this time.
    keep( drawn : Set<MediaStreamTrack> ){
        for( const [ track, video ] of this.videos ){
            if( drawn.has( track ) ) continue;
            video.pause();
            video.srcObject = null;
            this.videos.delete( track );
        }
    }

    stop(){
        this.keep( new Set() );
    }
}

// Someone with no picture: their avatar in a circle, or their initials, in the middle of their box.
export function drawPerson( context : CanvasRenderingContext2D, pictures : Pictures, person : { name : string, avatar? : string | null }, box : Box, k : number ){
    const size = Math.min( box.w, box.h ) * 0.36;
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const avatar = person.avatar ? pictures.image( person.avatar ) : null;
    context.save();
    context.beginPath();
    context.arc( cx, cy, size / 2, 0, Math.PI * 2 );
    context.fillStyle = INITIALS;
    context.fill();
    context.clip();
    if( avatar ){
        const at = fitted( avatar.naturalWidth, avatar.naturalHeight, { x: cx - size / 2, y: cy - size / 2, w: size, h: size }, false );
        context.drawImage( avatar, at.x, at.y, at.w, at.h );
    } else {
        context.fillStyle = '#fff';
        context.font = '600 ' + Math.round( size * 0.38 ) + 'px ' + FONT;
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText( initialsOf( person.name ), cx, cy + k );
    }
    context.restore();
}

// The sounds of a recording mixed into one track: followed as they come and go, the track the same throughout, silent
// while there is nothing to hear (a recorder takes no track added after it starts).
//
// Silent, not empty: a source of silence plays into it all along. With nothing else connected (every microphone off,
// or nobody else there yet) Chrome sends no sound at all down the track, and its MP4 recorder, waiting for sound to
// interleave the picture with, drops nearly every frame and writes no sound track: a call recorded with the
// microphones off kept about a second of video in a minute and a half (Chrome 159 on macOS, 2026-12-14).
export class SoundMix {
    readonly context : AudioContext;
    private readonly out : MediaStreamAudioDestinationNode;
    private readonly sources = new Map<MediaStreamTrack, MediaStreamAudioSourceNode>();
    private readonly silence : ConstantSourceNode | null = null;

    constructor( Context : typeof AudioContext = globalThis.AudioContext ){
        this.context = new Context();
        this.out = this.context.createMediaStreamDestination();
        if( typeof this.context.createConstantSource === 'function' ){
            const silence = this.silence = this.context.createConstantSource();
            silence.offset.value = 0;
            silence.connect( this.out );
            silence.start();
        }
    }

    get track() : MediaStreamTrack {
        return this.out.stream.getAudioTracks()[0]!;
    }

    // Whether the sound flows, within `most` ms: the context running and its clock moving. One the browser holds
    // suspended (it counted no press), or whose output stalls, sends the track nothing.
    async flowing( most : number ) : Promise<boolean> {
        const context = this.context;
        const from = context.currentTime;
        const moving = () => context.state === 'running' && context.currentTime > from;
        const until = Date.now() + most;
        while( ! moving() && Date.now() < until ) await new Promise( ( resolve ) => setTimeout( resolve, 50 ) );
        return moving();
    }

    follow( tracks : MediaStreamTrack[] ){
        const wanted = new Set( tracks.filter( ( t ) => t.readyState !== 'ended' ) );
        for( const [ track, node ] of this.sources ){
            if( wanted.has( track ) ) continue;
            node.disconnect();
            this.sources.delete( track );
        }
        for( const track of wanted ){
            if( this.sources.has( track ) ) continue;
            const node = this.context.createMediaStreamSource( new MediaStream( [ track ] ) );
            node.connect( this.out );
            this.sources.set( track, node );
        }
    }

    stop(){
        for( const node of this.sources.values() ) node.disconnect();
        this.sources.clear();
        this.silence?.disconnect();
        void this.context.close().catch( () => null );
    }
}

export interface RecordingType {
    mime : string;
    extension : 'mp4' | 'webm' | 'm4a';
}

// MP4 where the browser records it (Safari, Chrome since 126), which every player opens and seeks in; WebM otherwise
// (Firefox). Bare video/mp4 ranks above WebM: a Chromium without H.264 records VP9 in MP4, which seeks, where its WebM
// has no duration.
const VIDEO : RecordingType[] = [
    { mime: 'video/mp4;codecs=avc1.640028,mp4a.40.2', extension: 'mp4' },
    { mime: 'video/mp4;codecs=avc1,mp4a.40.2', extension: 'mp4' },
    { mime: 'video/mp4', extension: 'mp4' },
    { mime: 'video/webm;codecs=vp9,opus', extension: 'webm' },
    { mime: 'video/webm;codecs=vp8,opus', extension: 'webm' },
    { mime: 'video/webm', extension: 'webm' }
];

// Sound alone, for a call with no picture: AAC in MP4 (.m4a) where the browser records it, Opus in WebM otherwise.
const AUDIO : RecordingType[] = [
    { mime: 'audio/mp4;codecs=mp4a.40.2', extension: 'm4a' },
    { mime: 'audio/mp4', extension: 'm4a' },
    { mime: 'audio/webm;codecs=opus', extension: 'webm' },
    { mime: 'audio/webm', extension: 'webm' }
];

// What the browser can record as, or null where it cannot record that at all: a canvas's picture with sound, or sound.
export function recordingType( Recorder : typeof MediaRecorder | undefined = globalThis.MediaRecorder, kind : 'video' | 'audio' = 'video' ) : RecordingType | null {
    if( typeof Recorder?.isTypeSupported !== 'function' ) return null;
    if( kind === 'video' && ( typeof HTMLCanvasElement === 'undefined' || typeof HTMLCanvasElement.prototype.captureStream !== 'function' ) ) return null;
    return ( kind === 'video' ? VIDEO : AUDIO ).find( ( t ) => Recorder.isTypeSupported( t.mime ) ) ?? null;
}

// The same type for the picture alone, its sound's codec left out, where the browser records that.
export function pictureOnly( mime : string, Recorder : typeof MediaRecorder ) : string {
    const alone = mime.replace( /,\s*(mp4a[^,;]*|opus|vorbis)/i, '' );
    return alone !== mime && Recorder.isTypeSupported( alone ) ? alone : mime;
}

// Hands a file to the browser to save, as a download.
export function download( blob : Blob, name : string ){
    const url = URL.createObjectURL( blob );
    const link = document.createElement( 'a' );
    link.href = url;
    link.download = name;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild( link );
    link.click();
    link.remove();
    // Long enough for a download of gigabytes to have taken the file.
    setTimeout( () => URL.revokeObjectURL( url ), 5 * 60 * 1000 );
}

interface SaveHandle {
    createWritable() : Promise<{ write( data : Blob ) : Promise<void>, close() : Promise<void>, abort() : Promise<void> }>;
}
type SavePicker = ( options : { suggestedName : string, types : Array<{ description : string, accept : Record<string, string[]> }> } ) => Promise<SaveHandle>;

// What the browser offers, stand-ins where a test gives them.
export interface CaptureEnvironment {
    MediaRecorder? : typeof MediaRecorder;
    AudioContext? : typeof AudioContext;
    // How long a recording waits for its sound to flow before it records the picture alone, in ms (SOUND_WAIT_MS).
    soundWait? : number;
    // Chromium's showSaveFilePicker: the recording written into a file the person picks, as it records. Null for none.
    savePicker? : SavePicker | null;
    download? : ( blob : Blob, name : string ) => void;
    canvas? : () => HTMLCanvasElement;
    now? : () => number;
}

// Where a recording goes: into the file the person picked, a second at a time, so an hour of it never sits in the page;
// or, where the browser picks no file for a page, kept by the browser (which keeps large ones on its disk) and
// downloaded as it stops.
interface Sink {
    write( chunk : Blob ) : Promise<void>;
    close() : Promise<void>;
    abort() : Promise<void>;
}

function picker( env : CaptureEnvironment ) : SavePicker | null {
    if( env.savePicker !== undefined ) return env.savePicker;
    const found = typeof window !== 'undefined' ? ( window as unknown as { showSaveFilePicker? : SavePicker } ).showSaveFilePicker : undefined;
    return typeof found === 'function' ? found.bind( window ) : null;
}

async function openSink( name : string, type : RecordingType, description : string, env : CaptureEnvironment ) : Promise<Sink> {
    const pick = picker( env );
    const mime = type.mime.split( ';' )[0]!;
    if( pick ){
        const handle = await pick( { suggestedName: name, types: [ { description, accept: { [ mime ]: [ '.' + type.extension ] } } ] } );
        const file = await handle.createWritable();
        return { write: ( chunk ) => file.write( chunk ), close: () => file.close(), abort: () => file.abort() };
    }
    const chunks : Blob[] = [];
    return {
        write: async ( chunk ) => { chunks.push( chunk ); },
        close: async () => ( env.download ?? download )( new Blob( chunks, { type: mime } ), name ),
        abort: async () => { chunks.length = 0; }
    };
}

const isAbort = ( e : unknown ) => ( e as { name? : string } | null )?.name === 'AbortError';

export interface LocalRecordingState {
    state : 'off' | 'starting' | 'on' | 'saving';
    // When it started, in milliseconds since the epoch.
    since : number | null;
    // The file of the last recording saved, and what went wrong with the last one.
    saved : string | null;
    error : string | null;
    // What to know of the recording going on, which goes on all the same: its picture recorded without sound.
    notice : string | null;
}

export const RECORDING_OFF : LocalRecordingState = { state: 'off', since: null, saved: null, error: null, notice: null };

// The words a recording says, in its caller's own text domain.
export interface CaptureWords {
    // The kind of file, for the browser's question of where to save it: "Video", "Audio".
    video : string;
    audio : string;
    startFailed : string;
    stoppedEarly : string;
    saveFailed : string;
    // A picture recorded without sound, as the browser would not start sound on the page.
    noSound : string;
}

// What a recording is made of, given by its caller: whether there is still something to record (the stream live, the
// call going), the picture (sized, then drawn frame after frame on the recorder's canvas; none for sound alone), every
// sound to mix now, a way to hear of changes (who comes and goes, the end), and the pictures held coming as in sight
// while the page is hidden.
export interface CaptureSource {
    live() : boolean;
    picture? : {
        // Sizes the canvas and draws the first frame, once the pictures have their first frames.
        prepare( canvas : HTMLCanvasElement ) : Promise<void>;
        draw( canvas : HTMLCanvasElement ) : void;
        stop() : void;
    } | null;
    sounds() : MediaStreamTrack[];
    subscribe( listener : () => void ) : () => void;
    hold?( on : boolean ) : void;
}

// A recording on the person's own computer, until they stop it or its source ends: the picture drawn on a worker's beat
// (so it keeps moving while the page is behind another tab or window, as it is while a screen is shared), every sound
// mixed onto one track. The browser asks before the page closes while it records, as the file is complete only once it
// stops.
export class MediaRecording {
    private current : LocalRecordingState = RECORDING_OFF;
    private readonly listeners = new Set<() => void>();
    private stopping : Promise<void> | null = null;
    private run : {
        recorder : MediaRecorder, sink : Sink, ticker : Ticker | null, source : CaptureSource, mix : SoundMix | null, picture : MediaStreamTrack | null,
        unsubscribe : () => void, writing : Promise<void>, failed : string | null, name : string
    } | null = null;

    constructor( private readonly words : CaptureWords, private readonly env : CaptureEnvironment = {} ){}

    getState = () : LocalRecordingState => this.current;

    subscribe = ( listener : () => void ) => {
        this.listeners.add( listener );
        return () => { this.listeners.delete( listener ); };
    };

    // Closing the page before the recording is saved loses it in every browser, a picked file too, which the browser
    // completes only as it closes: the browser asks first, from the start until it is saved.
    private readonly leave = ( event : BeforeUnloadEvent ) => {
        event.preventDefault();
        event.returnValue = '';
    };

    private guard( on : boolean ){
        if( typeof window === 'undefined' ) return;
        if( on ) window.addEventListener( 'beforeunload', this.leave );
        else window.removeEventListener( 'beforeunload', this.leave );
    }

    private set( next : Partial<LocalRecordingState> ){
        this.current = { ...this.current, ...next };
        this.listeners.forEach( ( l ) => l() );
    }

    // Starts it, asking first where to save it where the browser can write the file as it records: the question comes
    // before anything else is awaited, while the press that started it still counts. Closing it starts nothing.
    // `name`: the file's name for its extension, as the browser records.
    //
    // The sound's context is made and started in the same press, right after the question: a browser starts sound only
    // for a page the person pressed, and Safari only within the press. The recorder starts once that sound flows. Sound
    // the recorder never hears holds the picture back for good (Chrome's MP4 recorder keeps about a second of it, and
    // no sound track), so where the browser will not start it the picture is recorded alone and the person is told. A
    // recording of sound alone has nothing to keep, and does not start.
    async start( source : CaptureSource, name : ( extension : string ) => string ){
        if( this.current.state !== 'off' ) return;
        const env = this.env;
        const words = this.words;
        const type = recordingType( env.MediaRecorder, source.picture ? 'video' : 'audio' );
        if( ! type ){
            this.set( { error: words.startFailed } );
            return;
        }
        const now = env.now ?? Date.now;
        const file = name( type.extension );
        this.set( { state: 'starting', error: null, saved: null } );

        const sinking = openSink( file, type, source.picture ? words.video : words.audio, env );
        let mix : SoundMix | null = null;
        try {
            mix = new SoundMix( env.AudioContext );
            void mix.context.resume?.().catch( () => null );
        } catch {
            mix = null;
        }

        let sink : Sink;
        try {
            sink = await sinking;
        } catch ( e ) {
            mix?.stop();
            this.set( { state: 'off', error: isAbort( e ) ? null : words.startFailed } );
            return;
        }

        const drawing = source.picture ?? null;
        let canvas : HTMLCanvasElement | null = null;
        let picture : MediaStreamTrack | null = null;
        let held = false;
        try {
            if( ! source.live() ) throw new Error( 'ended' );
            if( drawing ){
                canvas = env.canvas?.() ?? document.createElement( 'canvas' );
                await drawing.prepare( canvas );
                if( ! source.live() ) throw new Error( 'ended' );
                picture = canvas.captureStream( FPS ).getVideoTracks()[0]!;
            }
            mix?.follow( source.sounds() );
            const heard = !! mix && await mix.flowing( env.soundWait ?? SOUND_WAIT_MS );
            if( ! source.live() ) throw new Error( 'ended' );
            if( ! heard ){
                // Sound the recorder never hears holds its picture: the picture alone, or nothing.
                mix?.stop();
                mix = null;
                if( ! picture ) throw new Error( 'no sound' );
            }
            const mixing = mix;

            const Recorder = env.MediaRecorder ?? MediaRecorder;
            const large = !! canvas && Math.min( canvas.width, canvas.height ) >= 1080;
            const tracks = [ ...( picture ? [ picture ] : [] ), ...( mixing ? [ mixing.track ] : [] ) ];
            const recorder = new Recorder( new MediaStream( tracks ), {
                mimeType: mixing ? type.mime : pictureOnly( type.mime, Recorder ),
                ...( picture ? { videoBitsPerSecond: large ? 8_000_000 : 5_000_000 } : {} ),
                ...( mixing ? { audioBitsPerSecond: 160_000 } : {} )
            } );

            const drawn = canvas;
            const run : NonNullable<MediaRecording['run']> = {
                recorder, sink, source, mix: mixing, picture, name: file, failed: null, writing: Promise.resolve(),
                ticker: drawing && drawn ? tick( Math.round( 1000 / FPS ), () => drawing.draw( drawn ) ) : null,
                unsubscribe: source.subscribe( () => {
                    mixing?.follow( source.sounds() );
                    // It ended, or the page let it go: saved as it is.
                    if( ! source.live() ) void this.stop();
                } )
            };
            recorder.ondataavailable = ( e : BlobEvent ) => {
                if( ! e.data?.size ) return;
                run.writing = run.writing.then( () => sink.write( e.data ) ).catch( () => {
                    run.failed = words.stoppedEarly;
                    void this.stop();
                } );
            };
            recorder.onerror = () => {
                run.failed = words.stoppedEarly;
                void this.stop();
            };
            this.run = run;
            held = true;
            source.hold?.( true );
            recorder.start( 1000 );
            this.guard( true );
            this.set( { state: 'on', since: now(), notice: mixing ? null : words.noSound } );
        } catch ( e ) {
            this.guard( false );
            this.run?.ticker?.stop();
            this.run?.unsubscribe();
            this.run = null;
            picture?.stop();
            mix?.stop();
            drawing?.stop();
            if( held ) source.hold?.( false );
            await sink.abort().catch( () => null );
            this.set( { state: 'off', error: ( e as Error )?.message === 'ended' ? null : words.startFailed } );
        }
    }

    // Stops it and saves it: the file closed, or downloaded.
    stop() : Promise<void> {
        if( this.stopping ) return this.stopping;
        const run = this.run;
        if( ! run || this.current.state !== 'on' ) return Promise.resolve();
        this.set( { state: 'saving' } );
        this.stopping = ( async () => {
            run.ticker?.stop();
            run.unsubscribe();
            run.source.hold?.( false );
            // The recorder hands its last piece before it says it stopped.
            if( run.recorder.state !== 'inactive' ){
                await new Promise<void>( ( resolve ) => {
                    run.recorder.addEventListener( 'stop', () => resolve(), { once: true } );
                    run.recorder.stop();
                } );
            }
            await run.writing;
            let error = run.failed;
            let saved : string | null = run.name;
            try {
                await run.sink.close();
            } catch {
                error = this.words.saveFailed;
                saved = null;
            }
            run.picture?.stop();
            run.mix?.stop();
            run.source.picture?.stop();
            this.run = null;
            this.stopping = null;
            this.guard( false );
            this.set( { state: 'off', since: null, saved, error, notice: null } );
        } )();
        return this.stopping;
    }
}

// A canvas's picture saved as a PNG file. Throws where the browser could not make it.
export async function savePng( canvas : HTMLCanvasElement, name : string, env : CaptureEnvironment = {} ) : Promise<string> {
    const blob = await new Promise<Blob | null>( ( resolve ) => canvas.toBlob( resolve, 'image/png' ) );
    if( ! blob ) throw new Error( 'screenshot' );
    ( env.download ?? download )( blob, name );
    return name;
}

// Whether this browser can take a screenshot (any that draws a video on a canvas) and record a picture with sound, or
// sound alone.
export const canScreenshot = () => typeof document !== 'undefined' && typeof HTMLCanvasElement !== 'undefined' && typeof HTMLCanvasElement.prototype.toBlob === 'function';
export const canRecord = ( env : CaptureEnvironment = {}, kind : 'video' | 'audio' = 'video' ) =>
    recordingType( env.MediaRecorder, kind ) !== null && typeof ( env.AudioContext ?? globalThis.AudioContext ) === 'function';
