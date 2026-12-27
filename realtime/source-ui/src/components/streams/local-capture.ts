import {ENCODER_MOST, type EasyStreamClient, type EasyStreamState, type Resolution, type Tile} from "@wordplus/realtime-client/streams";
import {logoOf, LOGO_REFERENCE, type Appearance} from "./appearance.ts";
import {rtmpApp} from "./encoder-app.ts";
import {__} from "./i18n.ts";
import {
    BLACK, canRecord as canRecordMedia, canScreenshot, drawName, drawPerson, even, evenAt, fileName as sharedFileName, fitted, mediaOf, MediaRecording,
    pictureOf, Pictures, rounded, savePng, sizeTo, TILE, type Box, type CaptureEnvironment, type CaptureSource, type CaptureWords, type Frame, type LocalRecordingState
} from "../capture/media-capture.ts";

// The pieces any recording shares, as this module gave them before they moved to media-capture.ts (a call records
// with them too, calls/local-capture.ts).
export {download, fitted, initialsOf, mediaOf, pictureOf, recordingType, SoundMix, type Box, type CaptureEnvironment, type Frame, type LocalRecordingState, type RecordingType} from "../capture/media-capture.ts";
export {canScreenshot};

// The stream as its viewers see it, drawn on a canvas in the host's own browser: a screenshot of it, and a recording
// saved on the host's computer, neither going through the cloud (the studio's Screenshot and Record to computer,
// capture.tsx). The stage is laid out as the player lays it out (stage.tsx, Tiles; styles/streams/_streams.scss), as
// the cloud's recording does too (better-messages-server inc/recording/layout.ts, audienceAt): the one in the
// spotlight alone, a shared screen with its sharer's camera in a corner or beside a strip of the cameras, the one
// speaking large beside the others, or everyone in a grid; names once there is more than one person, and the site's
// logo. Each picture is drawn as it goes out, never mirrored: the host's own camera with its effect (the room client's
// local track gives the processed picture), never the mirror image the host sees of themselves. The canvas, the
// recorder, the sound mix and the file are media-capture.ts's.

type Layout = EasyStreamState['layout'];

// One picture on the frame: whose, which of theirs (their shared screen, or their camera), where, and how: whole
// inside its box (`contain`), else filling it; the sharer's camera over their screen (`corner`); their name on it.
export interface Piece extends Box {
    tile : Tile;
    screen : boolean;
    contain : boolean;
    corner : boolean;
    named : boolean;
}

// The player's sizes are for a stage some 720 pixels high: a frame's are those times its height over this.
const STAGE_HEIGHT = 720;
const GAP = 4;
// The strip of cameras beside a shared screen or the one speaking: its share of the width, each camera 16:9.
const STRIP = 0.22;
// The sharer's camera over their screen: clamp(96px, 22%, 360px) wide, 14 pixels from the edges.
const CORNER = { min: 96, share: 0.22, max: 360, margin: 14 };

// The stage on a frame, as Tiles lays it out on the player. `speaker`: who spoke last, the large one of the speaker
// layout. `names`: whether the site shows names on the video. `cornerSide`: where the sharer's camera sits over their
// screen until the host moves it, left where the logo takes the bottom right.
export function piecesOf( tiles : Tile[], layout : Layout, frame : Frame, options : { speaker? : string | null, names? : boolean, cornerSide? : 'left' | 'right' } = {} ) : Piece[] {
    if( ! tiles.length ) return [];
    const k = frame.h / STAGE_HEIGHT;
    const gap = even( GAP * k );
    const all : Box = { x: 0, y: 0, w: frame.w, h: frame.h };
    const piece = ( tile : Tile, box : Box, how : Partial<Pick<Piece, 'screen' | 'contain' | 'corner' | 'named'>> = {} ) : Piece => (
        { tile, ...box, screen: false, contain: tile.encoder, corner: false, named: false, ...how }
    );
    const named = tiles.length > 1 && options.names !== false;

    // The main picture beside a strip of the others' cameras, as many as fit, in the middle of its height.
    const withStrip = ( main : Piece, others : Tile[], strip : { named : boolean } ) : Piece[] => {
        const stripW = even( frame.w * STRIP );
        const th = even( stripW * 9 / 16 );
        const fits = Math.max( 1, Math.floor( ( frame.h + gap ) / ( th + gap ) ) );
        const shown = others.slice( 0, fits );
        const column = shown.length * th + ( shown.length - 1 ) * gap;
        return [
            { ...main, x: 0, y: 0, w: even( frame.w - stripW - gap ), h: frame.h },
            ...shown.map( ( t, i ) => piece( t, { x: frame.w - stripW, y: even( ( frame.h - column ) / 2 + i * ( th + gap ) ), w: stripW, h: th }, { named: strip.named } ) )
        ];
    };

    const spotlit = layout.mode === 'spotlight' ? tiles.find( ( t ) => t.identity === layout.identity ) : undefined;
    if( spotlit ) return [ piece( spotlit, all, { screen: Boolean( spotlit.screen ), contain: true } ) ];

    const sharing = tiles.find( ( t ) => t.screen );
    if( sharing ){
        const others = tiles.filter( ( t ) => t !== sharing || t.camera );
        const screen = piece( sharing, all, { screen: true, contain: true } );
        if( ! others.length || ( others.length === 1 && others[0] === sharing ) ){
            if( ! others.length ) return [ screen ];
            const w = even( Math.min( CORNER.max * k, Math.max( CORNER.min * k, frame.w * CORNER.share ) ) );
            const h = even( w * 9 / 16 );
            const m = even( CORNER.margin * k );
            const at = layout.corner;
            const box = at
                ? { x: evenAt( at.x * ( frame.w - w ) ), y: evenAt( at.y * ( frame.h - h ) ), w, h }
                : { x: options.cornerSide === 'left' ? m : frame.w - w - m, y: frame.h - h - m, w, h };
            return [ screen, piece( sharing, box, { corner: true } ) ];
        }
        return withStrip( screen, others, { named: options.names !== false } );
    }

    if( layout.mode === 'speaker' && tiles.length > 1 ){
        const main = tiles.find( ( t ) => t.identity === options.speaker ) ?? tiles[0]!;
        return withStrip( piece( main, all, { named } ), tiles.filter( ( t ) => t !== main ), { named } );
    }

    // The grid: one alone, whole; two side by side; then two columns of rows sharing the height.
    const cols = tiles.length === 1 ? 1 : 2;
    const rows = Math.ceil( tiles.length / cols );
    const cw = even( ( frame.w - gap * ( cols - 1 ) ) / cols );
    const ch = even( ( frame.h - gap * ( rows - 1 ) ) / rows );
    return tiles.map( ( t, i ) => piece( t, { x: ( i % cols ) * ( cw + gap ), y: Math.floor( i / cols ) * ( ch + gap ), w: cw, h: ch }, {
        contain: tiles.length === 1 || t.encoder,
        named
    } ) );
}

// The frame for a picture of the stage: the shape of the one picture alone on it (`picture`, its size), no bigger than
// `most` on its short side and 16:9 of it on its long one (what the stream sends, for a recording); otherwise 16:9.
export function frameFor( picture : Frame | null, most : number ) : Frame {
    if( ! picture || picture.w <= 0 || picture.h <= 0 ) return { w: even( most * 16 / 9 ), h: even( most ) };
    const scale = Math.min( 1, most / Math.min( picture.w, picture.h ), most * 16 / 9 / Math.max( picture.w, picture.h ) );
    return { w: even( picture.w * scale ), h: even( picture.h * scale ) };
}

// A file's name: the stream's title, the day and the time, as "My show 2026-12-11 08-45-03.mp4".
export function fileName( title : string | undefined, at : Date, extension : string ) : string {
    return sharedFileName( title, at, extension, __( 'Live stream', 'wordplus-live-stream' ) );
}

// Draws the stage, frame after frame, from video elements of its own playing each picture and the images the site
// gives (avatars, the logo), loaded as CORS allows so the canvas stays readable: one that may not be read is left out,
// the initials in an avatar's place. Elements no longer drawn are let go.
export class Compositor {
    private readonly pictures = new Pictures();
    private speaker : string | null = null;

    constructor( readonly canvas : HTMLCanvasElement ){}

    draw( state : EasyStreamState, appearance : Appearance ){
        const context = this.canvas.getContext( '2d' );
        if( ! context ) return;
        const frame = { w: this.canvas.width, h: this.canvas.height };
        const k = frame.h / STAGE_HEIGHT;
        const speaking = state.tiles.find( ( t ) => t.speaking );
        if( speaking ) this.speaker = speaking.identity;
        const logo = logoOf( appearance );

        const pieces = piecesOf( state.tiles, state.layout, frame, {
            speaker: this.speaker,
            names: appearance.names !== false,
            cornerSide: logo?.position === 'bottom-right' ? 'left' : 'right'
        } );

        context.fillStyle = BLACK;
        context.fillRect( 0, 0, frame.w, frame.h );
        const drawn = new Set<MediaStreamTrack>();
        for( const p of pieces ) this.drawPiece( context, p, k, drawn );
        if( logo ) this.drawLogo( context, logo, frame );
        this.pictures.keep( drawn );
    }

    // The size the one picture alone on the stage arrives at, as its video has it, or its track says: null for a stage
    // of several, or before it is known.
    pictureSize( state : EasyStreamState ) : Frame | null {
        const pieces = piecesOf( state.tiles, state.layout, { w: 1920, h: 1080 } ).filter( ( p ) => ! p.corner );
        if( pieces.length !== 1 ) return null;
        const picture = pictureOf( pieces[0]!.screen ? pieces[0]!.tile.screen : pieces[0]!.tile.camera );
        return picture ? this.pictures.size( picture ) : null;
    }

    // Once every picture drawn has its first frame and every image has loaded or failed, or `most` has passed.
    ready( most : number ){
        return this.pictures.ready( most );
    }

    stop(){
        this.pictures.stop();
    }

    private drawPiece( context : CanvasRenderingContext2D, p : Piece, k : number, drawn : Set<MediaStreamTrack> ){
        const given = p.screen ? p.tile.screen : p.tile.camera;
        const picture = pictureOf( given );
        const video = this.pictures.playing( picture );
        const track = mediaOf( given );
        if( track ) drawn.add( track );

        context.save();
        if( p.corner ){
            context.shadowColor = 'rgba(0, 0, 0, 0.45)';
            context.shadowBlur = 12 * k;
            context.shadowOffsetY = 2 * k;
        }
        context.beginPath();
        rounded( context, p, p.corner ? 9 * k : 0 );
        context.fillStyle = picture ? BLACK : TILE;
        context.fill();
        context.shadowColor = 'transparent';
        context.clip();

        if( video ){
            const at = fitted( video.videoWidth, video.videoHeight, p, p.contain );
            context.drawImage( video, at.x, at.y, at.w, at.h );
        } else if( ! picture ){
            drawPerson( context, this.pictures, p.tile, p, k );
        }
        if( p.named && ! p.corner ) drawName( context, p.tile.name, p, k );
        context.restore();
    }

    private drawLogo( context : CanvasRenderingContext2D, logo : NonNullable<ReturnType<typeof logoOf>>, frame : Frame ){
        const image = this.pictures.image( logo.src );
        if( ! image || ! image.naturalWidth ) return;
        const w = frame.w * logo.width / 100;
        const h = w * image.naturalHeight / image.naturalWidth;
        // From its corner's sides: as the site set it, a share of the picture, else the player's 14 pixels (46 from the
        // top at the top left, below the LIVE badge) of a picture LOGO_REFERENCE wide.
        const left = logo.position.endsWith( 'left' );
        const top = logo.position.startsWith( 'top' );
        const x = ( logo.x ?? 14 / LOGO_REFERENCE.width * 100 ) / 100 * frame.w;
        const y = ( logo.y ?? ( top && left ? 46 : 14 ) / LOGO_REFERENCE.height * 100 ) / 100 * frame.h;
        context.save();
        context.globalAlpha = logo.opacity;
        context.drawImage( image, left ? x : frame.w - x - w, top ? y : frame.h - y - h, w, h );
        context.restore();
    }
}

// Every sound of the stream: the host's as sent (their microphone as it goes out, a shared screen's sound), and those
// of everyone else on the stage.
export function soundsOf( client : EasyStreamClient, state : EasyStreamState ) : MediaStreamTrack[] {
    const own = client.sendingSound?.() ?? [];
    const others = state.tiles.flatMap( ( t ) => t.audio.map( ( a ) => mediaOf( a ) ) ).filter( ( t ) : t is MediaStreamTrack => Boolean( t ) );
    return [ ...own, ...others ];
}

// The words of a recording on the host's computer, in the stream's text domain.
const words = () : CaptureWords => ( {
    video: __( 'Video', 'wordplus-live-stream' ),
    audio: __( 'Video', 'wordplus-live-stream' ),
    startFailed: __( 'The recording could not start. Try again.', 'wordplus-live-stream' ),
    stoppedEarly: __( 'Recording stopped early. What was recorded until then is saved.', 'wordplus-live-stream' ),
    saveFailed: __( 'The recording could not be saved. Try again.', 'wordplus-live-stream' ),
    noSound: __( 'Recording without sound: the browser did not start sound on this page.', 'wordplus-live-stream' )
} );

// How long a recording waits for the room's media, in a studio that watched in chunks.
const ROOM_WAIT_MS = 5000;

// A recording of the stream on the host's own computer (media-capture.ts, MediaRecording): the stage drawn as viewers
// see it, its pictures held coming while the studio is hidden (the engine's holdPictures), with every sound of the
// stream, until the host stops it or the stream ends. One for each client, kept by it (recorderOf), so a studio drawn
// again keeps it.
export class LocalRecorder {
    private appearance : Appearance = {};
    private readonly recording : MediaRecording;

    constructor( private readonly client : EasyStreamClient, private readonly env : CaptureEnvironment = {} ){
        this.recording = new MediaRecording( words(), env );
    }

    getState = () : LocalRecordingState => this.recording.getState();

    subscribe = ( listener : () => void ) => this.recording.subscribe( listener );

    setAppearance( appearance : Appearance ){
        this.appearance = appearance;
    }

    // Starts it, asking first where to save it where the browser can write the file as it records. Closing that
    // question starts nothing.
    async start( title? : string ) : Promise<void> {
        const client = this.client;
        const now = this.env.now ?? Date.now;
        const live = () => client.getState().stream?.state === 'live';
        let compositor : Compositor | null = null;
        // A studio that only watches, in chunks, which have no media to record: held, its client goes to the room, whose
        // first media is waited for.
        let moved = false;
        const toTheRoom = async () => {
            if( ! client.getState().chunks ) return;
            moved = true;
            client.holdPictures?.( true );
            const there = () => client.getState().tiles.some( ( t ) => [ t.camera, t.screen, ...t.audio ].some( ( m ) => mediaOf( m ) ) );
            const until = Date.now() + ROOM_WAIT_MS;
            while( live() && ! there() && Date.now() < until ) await new Promise( ( resolve ) => setTimeout( resolve, 50 ) );
        };
        const source : CaptureSource = {
            live,
            picture: {
                // The pictures started, their first frames waited for (a second at most), and the frame then the shape of
                // the one picture alone on the stage, no bigger than what the stream sends.
                prepare: async ( canvas ) => {
                    await toTheRoom();
                    if( ! live() ) return;
                    sizeTo( canvas, frameFor( null, 1080 ) );
                    const drawing = compositor = new Compositor( canvas );
                    drawing.draw( client.getState(), this.appearance );
                    await drawing.ready( 1000 );
                    if( ! live() ) return;
                    sizeTo( canvas, frameFor( drawing.pictureSize( client.getState() ), mostOf( client.getState() ) ) );
                    drawing.draw( client.getState(), this.appearance );
                },
                draw: () => compositor?.draw( client.getState(), this.appearance ),
                stop: () => compositor?.stop()
            },
            sounds: () => soundsOf( client, client.getState() ),
            subscribe: ( listener ) => client.subscribe( listener ),
            hold: ( on ) => client.holdPictures?.( on )
        };
        await this.recording.start( source, ( extension ) => fileName( title, new Date( now() ), extension ) );
        // it did not start: nothing else lets the pictures go
        if( moved && this.recording.getState().state === 'off' ) client.holdPictures?.( false );
    }

    // Stops it and saves it: the file closed, or downloaded.
    stop() : Promise<void> {
        return this.recording.stop();
    }
}

const QUALITY_SIDE : Readonly<Record<string, number>> = { '720p': 720, '1080p': 1080, '1440p': 1440, '2160p': 2160 };

// The biggest picture OBS or an app may send: the largest this host may choose (the join's `allowed`, from
// a cloud before it the best quality it takes), and Full HD at most (the engine's ENCODER_MOST) where no small copy goes
// beside it (`small`), as OBS over WHIP makes none of a larger one. The cloud makes one of what comes over RTMP. Not the resolution chosen: OBS is billed by the bitrate it sends, whatever size it sends at
// it, so a stream set to 720p takes OBS's Full HD where the site allows that.
export function encoderMost( state : EasyStreamState, small : boolean = rtmpApp( state ) ) : Resolution {
    const allowed = state.allowed?.quality ?? state.topQuality;
    const most = small ? state.encoder?.rtmpMost ?? ENCODER_MOST : ENCODER_MOST;
    return QUALITY_SIDE[ allowed ]! > QUALITY_SIDE[ most ]! ? most : allowed;
}

// How large a recording's frame may be on its short side: the resolution the host sends from the camera, and the
// biggest OBS may send (encoderMost()), as each goes out.
export function mostOf( state : EasyStreamState ) : number {
    return QUALITY_SIDE[ state.encoder ? encoderMost( state ) : state.sendQuality ] ?? 720;
}

const recorders = new WeakMap<EasyStreamClient, LocalRecorder>();

// The client's recorder on the host's computer, the same however often the studio is drawn.
export function recorderOf( client : EasyStreamClient, env? : CaptureEnvironment ) : LocalRecorder {
    let recorder = recorders.get( client );
    if( ! recorder ){
        recorder = new LocalRecorder( client, env );
        recorders.set( client, recorder );
    }
    return recorder;
}

// A picture of the stage as viewers see it now, at the size of the one picture alone on it (or Full HD for several),
// saved as a PNG file. Throws where the browser could not make it.
export async function screenshot( client : EasyStreamClient, appearance : Appearance, title? : string, env : CaptureEnvironment = {} ) : Promise<string> {
    const canvas = env.canvas?.() ?? document.createElement( 'canvas' );
    sizeTo( canvas, frameFor( null, 1080 ) );
    const compositor = new Compositor( canvas );
    try {
        compositor.draw( client.getState(), appearance );
        await compositor.ready( 2000 );
        sizeTo( canvas, compositor.pictureSize( client.getState() ) ?? frameFor( null, 1080 ) );
        compositor.draw( client.getState(), appearance );
        return await savePng( canvas, fileName( title, new Date( ( env.now ?? Date.now )() ), 'png' ), env );
    } finally {
        compositor.stop();
    }
}

// Whether this browser can record the stream: a canvas's picture with sound.
export const canRecord = ( env : CaptureEnvironment = {} ) => canRecordMedia( env, 'video' );
