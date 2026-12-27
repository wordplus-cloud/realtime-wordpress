import {useEffect, useRef, useState, type ReactNode} from "react";
import type {AudioIn, AudioOut, EasyStreamState, MediaStats, PictureIn, PlaybackEvent, PlaybackStats, SendingStats, SendLimit, SoundIn, VideoIn, VideoOut} from "@wordplus/realtime-client/streams";
import {__, _x, sprintf} from "./i18n.ts";
import {useClient, useStream} from "./context.tsx";
import {clock, count} from "./format.ts";
import {Icon} from "./icons.tsx";
import {usePlayer} from "./player.tsx";
import {sentText} from "./studio.tsx";
import {effectOffered, useEffectsChoice, type EffectsChoice} from "../../inc/calls/effects.ts";

// The player's statistics, to debug a stream that plays or goes out badly: what arrives and how, read from the engine
// (playbackStats()) once a second while open, over the picture, and for a host what goes out, each picture layer by
// layer and the sound (sendingDetail()). Copy puts all of it, with the browser's name, on the clipboard as JSON, to
// paste into a support request. Nothing is sent anywhere.

const EVERY_MS = 1000;

const ms = ( n : number ) => sprintf( _x( '%s ms', 'a length of time in milliseconds', 'wordplus-live-stream' ), count( n ) );
const seconds = ( n : number ) => sprintf( _x( '%s s', 'a length of time in seconds', 'wordplus-live-stream' ), ( Math.round( n / 100 ) / 10 ).toLocaleString() );
const percent = ( n : number ) => sprintf( _x( '%s%%', 'a percentage', 'wordplus-live-stream' ), n.toLocaleString() );
const kbps = ( n : number ) => sprintf( _x( '%s kbps', 'kilobits a second', 'wordplus-live-stream' ), count( n ) );
const height = ( n : number ) => sprintf( _x( '%dp', 'a picture\'s height, as in 720p', 'wordplus-live-stream' ), n );

function eventName( kind : PlaybackEvent['kind'] ) : string {
    switch( kind ){
        case 'joining': return _x( 'Joining', 'a stream\'s video, in the statistics', 'wordplus-live-stream' );
        case 'joined': return _x( 'Joined', 'a stream\'s video, in the statistics', 'wordplus-live-stream' );
        case 'first-frame': return _x( 'First picture', 'in the statistics', 'wordplus-live-stream' );
        case 'stalled': return _x( 'Picture stopped', 'in the statistics', 'wordplus-live-stream' );
        case 'resumed': return _x( 'Picture back', 'in the statistics', 'wordplus-live-stream' );
        case 'reconnecting': return __( 'Reconnecting…', 'wordplus-live-stream' );
        case 'reconnected': return _x( 'Reconnected', 'in the statistics', 'wordplus-live-stream' );
        case 'rejoined': return _x( 'Joined again', 'a stream\'s video, in the statistics', 'wordplus-live-stream' );
        case 'offline': return __( 'You are offline', 'wordplus-live-stream' );
        case 'online': return _x( 'Online again', 'in the statistics', 'wordplus-live-stream' );
        case 'quality': return _x( 'Quality chosen', 'in the statistics', 'wordplus-live-stream' );
        case 'error': return _x( 'Error', 'in the statistics', 'wordplus-live-stream' );
        case 'published': return _x( 'Started sending', 'the camera, microphone or screen, in the statistics', 'wordplus-live-stream' );
        case 'unpublished': return _x( 'Stopped sending', 'the camera, microphone or screen, in the statistics', 'wordplus-live-stream' );
        case 'too-slow': return _x( 'Connection too slow for the picture', 'in the statistics', 'wordplus-live-stream' );
        case 'picture-off': return _x( 'Picture off', 'on a slow connection, in the statistics', 'wordplus-live-stream' );
        case 'picture-retry': return _x( 'Picture tried again', 'on a slow connection, in the statistics', 'wordplus-live-stream' );
        // The viewer's hold on arrivals moved, by how its connection carries the stream: the buffer's new length.
        case 'hold': return _x( 'Buffer', 'how long frames wait to play, in the statistics', 'wordplus-live-stream' );
        default: return _x( 'Left', 'a stream\'s video, in the statistics', 'wordplus-live-stream' );
    }
}

// What sends, by the RTC client's name for it, or the engine's.
function sourceName( source : string ) : string {
    switch( source ){
        case 'camera': return __( 'Camera', 'wordplus-live-stream' );
        case 'microphone': return __( 'Microphone', 'wordplus-live-stream' );
        case 'screen':
        case 'screen_share': return _x( 'Screen', 'a shared screen, in the statistics', 'wordplus-live-stream' );
        default: return source;
    }
}

// What a moment is, as an event says it: a length for the first picture, a picture back and the buffer, what began or
// stopped going out.
function eventDetail( event : PlaybackEvent ) : string {
    if( ! event.detail ) return '';
    if( event.kind === 'first-frame' || event.kind === 'resumed' || event.kind === 'hold' ) return seconds( Number( event.detail ) );
    if( event.kind === 'published' || event.kind === 'unpublished' ) return sourceName( event.detail );
    return event.detail;
}

function limitName( limit : SendLimit ) : string {
    switch( limit ){
        case 'cpu': return _x( 'The computer', 'what holds a picture back, in the statistics', 'wordplus-live-stream' );
        case 'bandwidth': return _x( 'The connection', 'what holds a picture back, in the statistics', 'wordplus-live-stream' );
        case 'other': return _x( 'Something else', 'what holds a picture back, in the statistics', 'wordplus-live-stream' );
        default: return '–';
    }
}

const size = ( width : number, height : number ) => width + '×' + height;
const fps = ( n : number ) => sprintf( _x( '%d fps', 'frames a second', 'wordplus-live-stream' ), n );

type Row = [ string, ReactNode ] | null;

function Section( props : { title : string, rows : Row[] } ){
    const rows = props.rows.filter( ( r ) : r is [ string, ReactNode ] => r !== null );
    if( rows.length === 0 ) return null;

    return (
        <section className="wplus-live-stream-stats__section">
            <h3 className="wplus-live-stream-stats__heading">{ props.title }</h3>
            <dl className="wplus-live-stream-stats__rows">
                { rows.map( ( [ label, value ] ) => (
                    <div key={ label } className="wplus-live-stream-stats__row">
                        <dt>{ label }</dt>
                        <dd>{ value }</dd>
                    </div>
                ) ) }
            </dl>
        </section>
    );
}

// A picture going out: what the camera or screen gives, how it is encoded, each layer the media server may pass on (the
// largest first, those it turned off for want of a viewer who needs them), what holds it back, and what the server
// says of it.
function PictureOut( props : { video : VideoOut } ){
    const { video } = props;
    const on = video.layers.filter( ( l ) => l.active );
    const top = on[ 0 ] ?? video.layers[ 0 ];
    const encoder = video.layers.find( ( l ) => l.encoder );
    const sum = ( pick : ( l : VideoOut['layers'][number] ) => number ) => video.layers.reduce( ( n, l ) => n + pick( l ), 0 );

    return (
        <Section title={ video.source === 'screen' ? _x( 'Sending the screen', 'in the statistics', 'wordplus-live-stream' ) : _x( 'Sending the camera', 'in the statistics', 'wordplus-live-stream' ) } rows={ [
            video.capture ? [ _x( 'Captured', 'the picture a camera or screen gives, in the statistics', 'wordplus-live-stream' ), size( video.capture.width, video.capture.height ) + ' · ' + fps( video.capture.fps ) ] : null,
            video.codec ? [ _x( 'Codec', 'in the statistics', 'wordplus-live-stream' ), [ video.codec, encoder?.encoder, encoder?.hardware ? _x( 'in hardware', 'a video encoded by the device chip', 'wordplus-live-stream' ) : null ].filter( Boolean ).join( ', ' ) ] : null,
            [ _x( 'Bitrate', 'in the statistics', 'wordplus-live-stream' ), kbps( video.kbps ) ],
            ...video.layers.map( ( l ) : Row => [
                sprintf( _x( 'Layer %s', 'a simulcast layer by its height, as 720p, in the statistics', 'wordplus-live-stream' ), l.height > 0 ? height( l.height ) : ( l.rid ?? '' ) ),
                ! l.active ? _x( 'Off, no viewer needs it', 'a simulcast layer, in the statistics', 'wordplus-live-stream' )
                    : l.height > 0 ? [ size( l.width, l.height ), fps( l.fps ), kbps( l.kbps ) ].join( ' · ' )
                        : '–'
            ] ),
            top ? [ _x( 'Held back by', 'in the statistics', 'wordplus-live-stream' ), limitName( top.limited ) ] : null,
            video.limitedMs.cpu + video.limitedMs.bandwidth > 0 ? [
                _x( 'Time held back', 'in the statistics', 'wordplus-live-stream' ),
                sprintf( _x( 'Computer %1$s, connection %2$s', 'how long the picture was held back by each, in the statistics', 'wordplus-live-stream' ), seconds( video.limitedMs.cpu ), seconds( video.limitedMs.bandwidth ) )
            ] : null,
            [ _x( 'Packet loss', 'in the statistics', 'wordplus-live-stream' ), percent( Math.max( 0, ...on.map( ( l ) => l.lossPct ) ) ) ],
            top?.rttMs ? [ _x( 'Round trip', 'in the statistics', 'wordplus-live-stream' ), ms( top.rttMs ) ] : null,
            [ _x( 'Sent again', 'what was lost and sent once more, in the statistics', 'wordplus-live-stream' ), kbps( sum( ( l ) => l.resentKbps ) ) ],
            [ _x( 'Repairs asked', 'NACK and PLI requests, in the statistics', 'wordplus-live-stream' ), sprintf( _x( '%1$s NACK, %2$s PLI, %3$s FIR', 'counts of three kinds of repair requests', 'wordplus-live-stream' ), count( sum( ( l ) => l.nacks ) ), count( sum( ( l ) => l.plis ) ), count( sum( ( l ) => l.firs ) ) ) ]
        ] } />
    );
}

// Each sound that goes out, the microphone and a shared screen's on their own (realtime-client 1.0.124): its codec, in
// RED or not, in how many channels viewers are offered it, and its cap, as it goes out now, so a change made while
// live shows here once it has.
function SoundOut( props : { audio : AudioOut } ){
    const { audio } = props;
    const screen = audio.source === 'screen';
    const codec = audio.codec && audio.red
        ? sprintf( _x( '%s in RED', 'a sound codec, each packet carrying the moment before it too, in the statistics', 'wordplus-live-stream' ), audio.codec )
        : audio.codec;
    return (
        <Section title={ screen ? _x( 'Sending the sound of the screen', 'in the statistics', 'wordplus-live-stream' ) : _x( 'Sending the sound', 'in the statistics', 'wordplus-live-stream' ) } rows={ [
            codec ? [ _x( 'Codec', 'in the statistics', 'wordplus-live-stream' ), codec ] : null,
            audio.stereo === true || audio.stereo === false ? [
                _x( 'Channels', 'of a sound, in the statistics', 'wordplus-live-stream' ),
                audio.stereo ? __( 'Stereo', 'wordplus-live-stream' ) : _x( 'Mono', 'a sound in one channel, in the statistics', 'wordplus-live-stream' )
            ] : null,
            screen ? null : [ _x( 'Level', 'how loud the microphone is, in the statistics', 'wordplus-live-stream' ), audio.muted ? _x( 'Muted', 'the microphone, in the statistics', 'wordplus-live-stream' ) : percent( Math.round( ( audio.level ?? 0 ) * 100 ) ) ],
            audio.maxKbps ? [ _x( 'Cap', 'the most a sound may send, in the statistics', 'wordplus-live-stream' ), kbps( audio.maxKbps ) ] : null,
            [ _x( 'Bitrate', 'in the statistics', 'wordplus-live-stream' ), kbps( audio.kbps ) ],
            [ _x( 'Packet loss', 'in the statistics', 'wordplus-live-stream' ), percent( audio.lossPct ) ],
            [ _x( 'Jitter', 'in the statistics', 'wordplus-live-stream' ), ms( audio.jitterMs ) ],
            audio.rttMs ? [ _x( 'Round trip', 'in the statistics', 'wordplus-live-stream' ), ms( audio.rttMs ) ] : null
        ] } />
    );
}

// What arrives: each picture and each sound in a section of its own, a shared screen's beside the camera's.
// `of`: which it is, and whose where several send.
// In chunks (HTTPS) no packets are lost, there is no jitter and no repairs to count.
const titled = ( title : string, of : string[] ) => [ title, ...of ].join( ' · ' );

function PictureArriving( props : { video : VideoIn, chunks : boolean, of : string[] } ){
    const { video, chunks } = props;
    const layers = video.layers.filter( ( l ) => l.height > 0 ).map( ( l ) => height( l.height ) ).join( ', ' );

    return (
        <Section title={ titled( _x( 'Picture', 'the video, in the statistics', 'wordplus-live-stream' ), props.of ) } rows={ [
            [ _x( 'Resolution', 'in the statistics', 'wordplus-live-stream' ), video.width > 0 ? video.width + '×' + video.height : '' ],
            video.layer && layers ? [ _x( 'Layer', 'a simulcast layer, in the statistics', 'wordplus-live-stream' ), sprintf( _x( '%1$s, of %2$s sent', 'the layer arriving, then the layers sent', 'wordplus-live-stream' ), height( video.height ), layers ) ] : null,
            [ _x( 'Frame rate', 'in the statistics', 'wordplus-live-stream' ), sprintf( _x( '%d fps', 'frames a second', 'wordplus-live-stream' ), video.fps ) ],
            [ _x( 'Bitrate', 'in the statistics', 'wordplus-live-stream' ), kbps( video.kbps ) ],
            video.codec ? [ _x( 'Codec', 'in the statistics', 'wordplus-live-stream' ), [ video.codec, video.decoder, video.hardware ? _x( 'in hardware', 'a video decoded by the device chip', 'wordplus-live-stream' ) : null ].filter( Boolean ).join( ', ' ) ] : null,
            chunks ? null : [ _x( 'Packet loss', 'in the statistics', 'wordplus-live-stream' ), percent( video.lossPct ) ],
            chunks ? null : [ _x( 'Jitter', 'in the statistics', 'wordplus-live-stream' ), ms( video.jitterMs ) ],
            video.bufferMs > 0 ? [ _x( 'Buffer', 'how long frames wait to play, in the statistics', 'wordplus-live-stream' ), ms( video.bufferMs ) ] : null,
            [ _x( 'Dropped frames', 'in the statistics', 'wordplus-live-stream' ), count( video.dropped ) ],
            [ _x( 'Freezes', 'in the statistics', 'wordplus-live-stream' ), sprintf( _x( '%1$s, %2$s in all', 'how many times the picture froze, then for how long', 'wordplus-live-stream' ), count( video.freezes ), seconds( video.frozenMs ) ) ],
            chunks ? null : [ _x( 'Repairs asked', 'NACK and PLI requests, in the statistics', 'wordplus-live-stream' ), sprintf( _x( '%1$s NACK, %2$s PLI', 'counts of two kinds of repair requests', 'wordplus-live-stream' ), count( video.nacks ), count( video.plis ) ) ]
        ] } />
    );
}

function SoundArriving( props : { audio : AudioIn, chunks : boolean, of : string[] } ){
    const { audio, chunks } = props;
    return (
        <Section title={ titled( _x( 'Sound', 'the audio, in the statistics', 'wordplus-live-stream' ), props.of ) } rows={ [
            audio.codec ? [ _x( 'Codec', 'in the statistics', 'wordplus-live-stream' ), audio.codec ] : null,
            [ _x( 'Bitrate', 'in the statistics', 'wordplus-live-stream' ), kbps( audio.kbps ) ],
            chunks ? null : [ _x( 'Packet loss', 'in the statistics', 'wordplus-live-stream' ), percent( audio.lossPct ) ],
            chunks ? null : [ _x( 'Jitter', 'in the statistics', 'wordplus-live-stream' ), ms( audio.jitterMs ) ],
            chunks ? null : [ _x( 'Concealed', 'sound made up for what did not arrive, in the statistics', 'wordplus-live-stream' ), percent( audio.concealedPct ) ]
        ] } />
    );
}

// What the host chose, for one place to see it all while live:
// the sound and how music goes, the best quality and its detail, the background and AI noise removal where offered, and a
// screen shared. As chosen: what goes out is in the sections under it. The engine writes the same into the stream's
// trace for the mesh's panel (realtime-client 1.0.124, `settings:`).
export function settingsOf( state : EasyStreamState, effects : EffectsChoice, offered : { camera : boolean, noise : boolean } ){
    const on = ( yes : boolean ) => yes ? _x( 'On', 'a setting, in the statistics', 'wordplus-live-stream' ) : _x( 'Off', 'a setting, in the statistics', 'wordplus-live-stream' );
    const music = state.originalSound || state.screenSharing;
    const background = effects.camera === 'none' ? __( 'None', 'wordplus-live-stream' )
        : effects.camera === 'blur' ? __( 'Blur', 'wordplus-live-stream' )
        : _x( 'A picture', 'a background, in the statistics', 'wordplus-live-stream' );
    return [
        [ _x( 'Sound', 'how the microphone is sent, in the studio', 'wordplus-live-stream' ), state.originalSound ? __( 'Music', 'wordplus-live-stream' ) : __( 'Voice', 'wordplus-live-stream' ) ],
        music ? [ __( 'Stereo', 'wordplus-live-stream' ), on( state.musicStereo !== false ) ] : null,
        music ? [ __( 'Loss protection', 'wordplus-live-stream' ), on( state.musicRed !== false ) ] : null,
        [ __( 'Best quality', 'wordplus-live-stream' ), height( Number.parseInt( state.sendQuality, 10 ) ) ],
        // Standard or High, from an engine that sends either.
        state.sendDetail ? [ _x( 'Detail', 'how much detail a stream is sent in: Standard or High', 'wordplus-live-stream' ),
            state.sendDetail === 'high' ? _x( 'High', 'the detail a stream is sent in', 'wordplus-live-stream' ) : _x( 'Standard', 'the detail a stream is sent in', 'wordplus-live-stream' ) ] : null,
        offered.camera ? [ __( 'Background', 'wordplus-live-stream' ), background ] : null,
        // In Music the microphone goes as it hears, and a stream never takes the app's default for calls.
        offered.noise ? [ __( 'AI noise removal', 'wordplus-live-stream' ), on( effects.noise && ! effects.noiseAuto && ! state.originalSound ) ] : null,
        [ _x( 'Screen', 'a shared screen, in the statistics', 'wordplus-live-stream' ), on( state.screenSharing ) ]
    ] satisfies Row[];
}

function Settings(){
    const state = useStream();
    const effects = useEffectsChoice();
    return <Section title={ _x( 'Your settings', 'what the host chose, in the statistics', 'wordplus-live-stream' ) }
        rows={ settingsOf( state, effects, { camera: effectOffered( 'camera' ), noise: effectOffered( 'noise' ) } ) } />;
}

// What the stats say, and for a host what goes out, as last read: in detail, and as the studio says it.
function useReadings( on : boolean ){
    const client = useClient();
    const state = useStream();
    const host = state.you?.role === 'host' || state.onStage;
    const [ stats, setStats ] = useState<PlaybackStats | null>( null );
    const [ sending, setSending ] = useState<MediaStats | null>( null );
    const [ detail, setDetail ] = useState<SendingStats | null>( null );

    useEffect( () => {
        if( ! on ) return;
        let gone = false;
        const look = () => {
            setStats( client.playbackStats?.() ?? null );
            if( ! host ) return;
            void client.sendingStats?.().then( ( s ) => { if( ! gone ) setSending( s ); } ).catch( () => {} );
            void client.sendingDetail?.().then( ( d ) => { if( ! gone ) setDetail( d ); } ).catch( () => {} );
        };
        look();
        const timer = setInterval( look, EVERY_MS );
        return () => {
            gone = true;
            clearInterval( timer );
        };
    }, [ on, client, host ] );

    return { stats, sending, detail };
}

export function StatsPanel(){
    const client = useClient();
    const state = useStream();
    const player = usePlayer();
    const { stats, sending, detail } = useReadings( player.statsOpen );
    const effects = useEffectsChoice();
    const [ copied, setCopied ] = useState( false );
    const panel = useRef<HTMLDivElement>( null );

    // Opened from the menu, the panel takes the focus, and gives it back to the picture as it closes.
    useEffect( () => {
        if( ! player.statsOpen ) return;
        panel.current?.focus();
    }, [ player.statsOpen ] );

    if( ! player.statsOpen ) return null;

    const video = stats?.video ?? null;
    // The way in, or for a host who receives nothing the way out: the same connection to the media server.
    const transport = stats?.transport ?? detail?.transport ?? null;
    const upload = detail?.transport?.availableKbps ?? null;
    const session = stats?.session ?? null;
    const server = stats?.server ?? null;
    // Watching in chunks (HTTPS): no packets lost, no jitter, no repairs to count, and how far behind live in place of
    // the delay after the server. Its freezes are counted as the frames are shown (realtime-client 1.0.109).
    const chunks = stats?.chunks ?? null;

    const copy = () => {
        const all = {
            at: new Date().toISOString(),
            browser: globalThis.navigator?.userAgent ?? '',
            stream: state.stream?.id ?? null,
            role: state.you?.role ?? null,
            media: state.media,
            quality: state.quality,
            connection: state.connection,
            offline: state.offline,
            stalled: state.stalled,
            playback: client.playbackStats?.() ?? null,
            sending,
            sendingDetail: detail,
            // What a host sending chose, as the panel's Your settings says it.
            settings: detail ? {
                originalSound: state.originalSound, musicStereo: state.musicStereo, musicRed: state.musicRed, sendQuality: state.sendQuality, sendDetail: state.sendDetail, gives: state.gives ?? null, lowered: state.lowered ?? null,
                background: effects.camera, noise: effects.noise && ! effects.noiseAuto && ! state.originalSound, screenSharing: state.screenSharing
            } : null
        };
        void globalThis.navigator?.clipboard?.writeText( JSON.stringify( all, null, 2 ) ).then( () => {
            setCopied( true );
            setTimeout( () => setCopied( false ), 2000 );
        } ).catch( () => {} );
    };

    const close = () => {
        player.toggleStats();
        ( player.root.current?.querySelector( '.wplus-live-stream-stage' ) as HTMLElement | null )?.focus();
    };

    const transportText = transport?.protocol
        ? transport.relayed
            ? sprintf( _x( '%1$s, through a relay (%2$s)', 'the network protocol, then the relay protocol', 'wordplus-live-stream' ), transport.protocol.toUpperCase(), ( transport.relayProtocol ?? '' ).toUpperCase() )
            : transport.protocol.toUpperCase()
        : null;

    // Behind the server: the hold before frames play, and half the round trip. Over WebRTC alone.
    const delay = ! chunks && video && video.bufferMs > 0 ? video.bufferMs + Math.round( ( transport?.rttMs ?? 0 ) / 2 ) : null;

    // Every picture and every sound that arrives, or the main ones alone from an engine that tells no more.
    const pictures : Array<VideoIn | PictureIn> = stats?.videos ?? ( video ? [ video ] : [] );
    const sounds : Array<AudioIn | SoundIn> = stats?.sounds ?? ( stats?.audio ? [ stats.audio ] : [] );
    const senders = new Set( [ ...pictures, ...sounds ].map( ( one ) => 'from' in one ? one.from : '' ) );
    const whose = ( one : VideoIn | PictureIn | AudioIn | SoundIn ) => {
        if( ! ( 'from' in one ) ) return [];
        const name = senders.size > 1 ? state.tiles.find( ( t ) => t.identity === one.from )?.name : null;
        return [ sourceName( one.source ), ...( name ? [ name ] : [] ) ];
    };

    return (
        <div
            ref={ panel }
            className="wplus-live-stream-stats"
            role="region"
            aria-label={ __( 'Statistics', 'wordplus-live-stream' ) }
            tabIndex={ -1 }
            onKeyDown={ ( e ) => { if( e.key === 'Escape' ){ e.stopPropagation(); close(); } } }
        >
            <div className="wplus-live-stream-stats__head">
                <h2 className="wplus-live-stream-stats__title">{ __( 'Statistics', 'wordplus-live-stream' ) }</h2>
                <button type="button" className="wplus-live-stream-stats__button" onClick={ copy }>
                    <Icon name={ copied ? 'check' : 'copy' } />
                    { copied ? __( 'Copied', 'wordplus-live-stream' ) : __( 'Copy', 'wordplus-live-stream' ) }
                </button>
                <button type="button" className="wplus-live-stream-stats__button wplus-live-stream-stats__close" aria-label={ _x( 'Close', 'the statistics', 'wordplus-live-stream' ) } onClick={ close }>
                    <Icon name="close" />
                </button>
            </div>
            <div className="wplus-live-stream-stats__body" aria-live="off">
                { /* For a host, what goes out first, what a host debugs, after what they chose. */ }
                { detail && <Settings /> }
                { detail?.video.map( ( v ) => <PictureOut key={ v.source } video={ v } /> ) }
                { ( detail?.sounds ?? ( detail?.audio ? [ detail.audio ] : [] ) ).map( ( a ) => <SoundOut key={ a.source ?? 'microphone' } audio={ a } /> ) }
                { ! detail && sending && (
                    <Section title={ _x( 'Sending', 'what a host sends, in the statistics', 'wordplus-live-stream' ) } rows={ [
                        [ _x( 'Picture', 'the video, in the statistics', 'wordplus-live-stream' ), sentText( sending, state ) ]
                    ] } />
                ) }
                { pictures.map( ( v, i ) => <PictureArriving key={ 'from' in v ? v.from + v.source : i } video={ v } chunks={ chunks !== null } of={ whose( v ) } /> ) }
                { sounds.map( ( a, i ) => <SoundArriving key={ 'from' in a ? a.from + a.source : i } audio={ a } chunks={ chunks !== null } of={ whose( a ) } /> ) }
                <Section title={ _x( 'Connection', 'in the statistics', 'wordplus-live-stream' ) } rows={ [
                    server ? [ __( 'Server', 'wordplus-live-stream' ), [ server.node, server.region ].filter( Boolean ).join( ', ' ) || ( server.url ?? '' ).replace( /^wss?:\/\//, '' ) ] : null,
                    transportText ? [ _x( 'Transport', 'in the statistics', 'wordplus-live-stream' ), transportText ] : null,
                    transport?.rttMs ? [ _x( 'Round trip', 'in the statistics', 'wordplus-live-stream' ), ms( transport.rttMs ) ] : null,
                    upload !== null ? [ _x( 'Upload estimate', 'what the browser estimates it can send, in the statistics', 'wordplus-live-stream' ), kbps( upload ) ] : null,
                    delay !== null ? [ _x( 'Delay after the server', 'the buffer and half the round trip, in the statistics', 'wordplus-live-stream' ), ms( delay ) ] : null,
                    chunks?.behindMs != null ? [ _x( 'Behind live', 'how far behind the newest moment of a live stream it plays, in the statistics', 'wordplus-live-stream' ), seconds( chunks.behindMs ) ] : null,
                    state.connection !== 'unknown' ? [ _x( 'Rated', 'how the media server rates the connection, in the statistics', 'wordplus-live-stream' ), state.connection === 'good' ? __( 'Good connection', 'wordplus-live-stream' ) : __( 'Weak connection', 'wordplus-live-stream' ) ] : null
                ] } />
                <Section title={ _x( 'Session', 'in the statistics', 'wordplus-live-stream' ) } rows={ session ? [
                    [ _x( 'Picture in', 'how long the first picture took, in the statistics', 'wordplus-live-stream' ), session.startupMs !== null ? seconds( session.startupMs ) : '–' ],
                    [ _x( 'Watched', 'how long, in the statistics', 'wordplus-live-stream' ), clock( session.watchedMs ) ],
                    [ _x( 'Stalls', 'in the statistics', 'wordplus-live-stream' ), sprintf( _x( '%1$s, %2$s in all', 'how many times the picture froze, then for how long', 'wordplus-live-stream' ), count( session.stalls ), seconds( session.stalledMs ) ) ],
                    [ _x( 'Reconnects', 'in the statistics', 'wordplus-live-stream' ), count( session.reconnects ) ],
                    [ _x( 'Joined again', 'a stream\'s video, in the statistics', 'wordplus-live-stream' ), count( session.rejoins ) ],
                    [ _x( 'Errors', 'in the statistics', 'wordplus-live-stream' ), count( session.errors ) ]
                ] : [] } />
                { stats && stats.events.length > 0 && (
                    <section className="wplus-live-stream-stats__section">
                        <h3 className="wplus-live-stream-stats__heading">{ _x( 'What happened', 'the last events, in the statistics', 'wordplus-live-stream' ) }</h3>
                        <ol className="wplus-live-stream-stats__events">
                            { [ ...stats.events ].reverse().slice( 0, 12 ).map( ( event, i ) => (
                                <li key={ event.at + ':' + i }>
                                    <time>{ new Date( event.at ).toLocaleTimeString() }</time>
                                    { ' ' + eventName( event.kind ) }
                                    { event.detail ? ' · ' + eventDetail( event ) : '' }
                                </li>
                            ) ) }
                        </ol>
                    </section>
                ) }
                { ! stats && ! detail && <p className="wplus-live-stream-stats__empty">{ _x( 'Nothing arrives yet', 'in the statistics', 'wordplus-live-stream' ) }</p> }
            </div>
        </div>
    );
}
