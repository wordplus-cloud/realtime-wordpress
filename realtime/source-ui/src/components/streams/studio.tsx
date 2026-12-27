import {useCallback, useEffect, useId, useRef, useState, type ReactNode} from "react";
import {__, _nx, _x, sprintf} from "./i18n.ts";
import type {DeviceChoice, Devices, EasyStreamClient, EasyStreamState, MediaStats} from "@wordplus/realtime-client/streams";
import {CHOICE_KBPS, weightOf, type Detail, type Resolution} from "@wordplus/realtime-client/streams";
import {useClient, useStream} from "./context.tsx";
import {useConfirm} from "./dialog.tsx";
import {clock, count, relative, timeOfDay, whole} from "./format.ts";
import {Icon, type IconName} from "./icons.tsx";
import {MenuButton, MenuChoice, MenuHeading, MenuToggle} from "./menu.tsx";
import {pageUrl, usePlayer, useNow} from "./player.tsx";
import {isBoolean, oneOf, readPref, writePref} from "./prefs.ts";
import {useEncoderWay, useRtmpApp, waitingFor} from "./encoder-app.ts";
import {CopyField, obsSettings, RtmpFields, RtmpPrice, rtmpSettings, SettingsList, WayChoice} from "./encoder-steps.tsx";
import {errorText} from "./words.ts";
import {RecordingChip, RecordSetting, ReplayButton, useAutoRecord} from "./recording.tsx";
import {choiceCost, CostChip, takenBy} from "./cost.tsx";
import {LocalRecordingChip, LocalRecordingNote, RecordControl} from "./capture.tsx";
import {encoderMost} from "./local-capture.ts";
import {BackgroundRow, EffectRows, effectsShown, Glyph, NoiseRow, useStudioEffects} from "./effects.tsx";
import {chooseEffects, useEffectState, useEffectsChoice} from "../../inc/calls/effects.ts";
import {TestControls, TestPanel, TestStatus, TestSummary, testEnded, testRunning, testsRun} from "./test-stream.tsx";

// The host's studio, under the picture: choosing the source (camera or OBS), setting up the devices with
// the microphone's level, going live with a 3-2-1, then one bar of controls and a line of what matters
// while live (time on air, viewers and their peak, how the picture goes out), the guests, and at the end
// a summary.

type Result = { ok : boolean, error? : string } | void;

const STATS_EVERY_MS = 2000;
const SETTLING_MS = 10_000;
// OBS's key frames further apart than this are said (EncoderPanel).
const KEYFRAME_MOST_S = 3;
// OBS's picture arriving at fewer frames a second than this, SLOW_LOOKS looks in a row, is said (useSlowFrames): well
// under the 30 the steps ask for, and under the 24 or 25 some set on purpose.
const SLOW_FPS = 24;
const SLOW_LOOKS = 3;
const isString = ( v : unknown ) : v is string => typeof v === 'string';

// A quality's shorter side: 720p is 1280×720, or 720×1280 standing up.
const QUALITY_SIDE : Record<Resolution, number> = { '720p': 720, '1080p': 1080, '1440p': 1440, '2160p': 2160 };
const RESOLUTIONS : readonly Resolution[] = [ '720p', '1080p', '1440p', '2160p' ];
const qualityName = ( quality : Resolution ) => sprintf( _x( '%dp', 'a picture\'s height, as in 720p', 'wordplus-live-stream' ), QUALITY_SIDE[ quality ] );
// The biggest 16:9 picture of a quality, lying or standing: 1280×720, 720×1280.
const biggest = ( quality : Resolution, landscape : boolean ) => {
    const side = QUALITY_SIDE[ quality ];
    const long = Math.round( side * 16 / 9 );
    return landscape ? long + '×' + side : side + '×' + long;
};

// What this host may choose, and the detail they send: where the join says nothing of it (a cloud
// or an engine before it, or before the join), the best quality the cloud allows, in Standard.
const allowedOf = ( state : EasyStreamState ) : { quality : Resolution, detail : Detail } => state.allowed ?? { quality: state.topQuality, detail: 'standard' };
const detailOf = ( state : EasyStreamState ) : Detail => state.sendDetail ?? 'standard';
// A choice's bitrate, kbit/s (the engine's CHOICE_KBPS): the most its top layer takes, what OBS is told to send, and
// what each viewer is weighted by (weightOf()).
const kbpsOf = ( quality : Resolution, detail : Detail ) : number => CHOICE_KBPS[ quality ][ detail ];

// The most a host's connection sends for each choice, in Mbit/s: the bigger of the camera's and the screen's three
// layers on the engine's ladder (realtime-client, LADDER, in H.264), with the sound at about 0.2,
// rounded up. HD Standard: 2 + 1 + 0.6 of the screen, about 4. Full HD Standard: 4 + 2 + 0.6, 7. HD High: 4 + 2 + 0.8,
// 7. Full HD High and 1440p Standard: 7 + 3 + 0.8, 11. 1440p High: 9.5 + 3 + 0.8, 14. Ultra HD Standard:
// 11.5 + 4.5 + 0.8, 17, and High 16.5 + 6 + 0.8, 24.
const UPLOAD_MBPS : Record<`${ Resolution } ${ Detail }`, number> = {
    '720p standard': 4, '720p high': 7, '1080p standard': 7, '1080p high': 11, '1440p standard': 11, '1440p high': 14, '2160p standard': 17, '2160p high': 24
};
const uploadOf = ( quality : Resolution, detail : Detail ) => UPLOAD_MBPS[ `${ quality } ${ detail }` ];

// The devices this browser has, again when one comes or goes, and once devices open (when their names come).
function useDevices( client : EasyStreamClient, opened : boolean ) : Devices {
    const [ devices, setDevices ] = useState<Devices>( { cameras: [], microphones: [], speakers: [] } );

    useEffect( () => {
        let gone = false;
        const load = () => { void client.listDevices?.().then( ( d ) => { if( ! gone ) setDevices( d ); } ); };
        load();
        navigator.mediaDevices?.addEventListener?.( 'devicechange', load );
        return () => {
            gone = true;
            navigator.mediaDevices?.removeEventListener?.( 'devicechange', load );
        };
    }, [ client, opened ] );

    return devices;
}

// The device a track is on now.
export const deviceOf = ( track : MediaStreamTrack | null | undefined ) : string => track?.getSettings?.().deviceId ?? '';

export function deviceName( device : DeviceChoice, i : number, kind : 'camera' | 'microphone' | 'speaker' ) : string {
    if( device.label ) return device.label;
    if( kind === 'camera' ) return sprintf( _x( 'Camera %d', 'an unnamed camera', 'wordplus-live-stream' ), i + 1 );
    if( kind === 'microphone' ) return sprintf( _x( 'Microphone %d', 'an unnamed microphone', 'wordplus-live-stream' ), i + 1 );
    return sprintf( _x( 'Speakers %d', 'unnamed speakers', 'wordplus-live-stream' ), i + 1 );
}

// How loud the microphone is, drawn straight to the element each frame (no render per frame).
export function MicLevel( props : { track : MediaStreamTrack | null, compact? : boolean } ){
    const bar = useRef<HTMLSpanElement>( null );

    useEffect( () => {
        const element = bar.current;
        const AudioContextClass = window.AudioContext ?? ( window as unknown as { webkitAudioContext? : typeof AudioContext } ).webkitAudioContext;
        if( ! element || ! props.track || ! AudioContextClass ) return;

        let context : AudioContext;
        try {
            context = new AudioContextClass();
        } catch ( e ) {
            return;
        }

        const source = context.createMediaStreamSource( new MediaStream( [ props.track ] ) );
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        source.connect( analyser );
        const samples = new Float32Array( analyser.fftSize );
        let frame = 0;
        let level = 0;

        const draw = () => {
            analyser.getFloatTimeDomainData( samples );
            let sum = 0;
            for( const s of samples ) sum += s * s;
            // Loudness on a scale people read: quiet speech fills about a third, a raised voice most of it.
            const now = Math.min( 1, Math.sqrt( sum / samples.length ) * 4 );
            level = Math.max( now, level * 0.85 );
            element.style.setProperty( '--wplus-live-stream-level', ( level * 100 ).toFixed( 1 ) + '%' );
            frame = requestAnimationFrame( draw );
        };
        draw();

        return () => {
            cancelAnimationFrame( frame );
            source.disconnect();
            void context.close().catch( () => {} );
            element.style.setProperty( '--wplus-live-stream-level', '0%' );
        };
    }, [ props.track ] );

    return (
        <span className={ 'wplus-live-stream-level' + ( props.compact ? ' wplus-live-stream-level--compact' : '' ) } aria-hidden="true">
            <span ref={ bar } className="wplus-live-stream-level__bar" />
        </span>
    );
}

// The screen kept awake while live: a laptop or phone that sleeps ends the picture.
function useWakeLock( on : boolean ){
    useEffect( () => {
        const wake = ( navigator as Navigator & { wakeLock? : { request : ( type : 'screen' ) => Promise<{ release : () => Promise<void> }> } } ).wakeLock;
        if( ! on || ! wake ) return;

        let lock : { release : () => Promise<void> } | null = null;
        let gone = false;
        const take = () => { wake.request( 'screen' ).then( ( l ) => { if( gone ) void l.release(); else lock = l; } ).catch( () => {} ); };
        // A lock goes when the tab is hidden; it is taken again when it comes back.
        const back = () => { if( document.visibilityState === 'visible' ) take(); };

        take();
        document.addEventListener( 'visibilitychange', back );
        return () => {
            gone = true;
            document.removeEventListener( 'visibilitychange', back );
            void lock?.release().catch( () => {} );
        };
    }, [ on ] );
}

// Whether this window sends the stream while live, or has sent it with everything turned off for now: closing its
// studio takes the host's picture and sound off until they come back. Not for OBS, which goes on without it. A host
// app asks it before moving away from a studio in its own page (a route change, which no beforeunload warns of).
export function sendsHere( state : EasyStreamState ) : boolean {
    return state.stream?.state === 'live' && ( state.devices.camera || state.devices.microphone || state.screenSharing || state.sentHere );
}

// Leaving the page while live takes the host's picture off the stream: the browser asks first.
function useLeaveWarning( on : boolean ){
    useEffect( () => {
        if( ! on ) return;
        const warn = ( event : BeforeUnloadEvent ) => {
            event.preventDefault();
            event.returnValue = '';
        };
        window.addEventListener( 'beforeunload', warn );
        return () => window.removeEventListener( 'beforeunload', warn );
    }, [ on ] );
}

// ⌘/Ctrl+D the microphone, ⌘/Ctrl+E the camera, as in video calls, while they are open.
function useDeviceKeys( on : boolean, toggle : ( device : 'camera' | 'microphone' ) => void ){
    useEffect( () => {
        if( ! on ) return;
        const keys = ( event : KeyboardEvent ) => {
            if( ! ( event.metaKey || event.ctrlKey ) || event.altKey || event.shiftKey ) return;
            const key = event.key.toLowerCase();
            if( key !== 'd' && key !== 'e' ) return;
            event.preventDefault();
            toggle( key === 'd' ? 'microphone' : 'camera' );
        };
        document.addEventListener( 'keydown', keys );
        return () => document.removeEventListener( 'keydown', keys );
    }, [ on, toggle ] );
}

// What a picture's numbers say: 1280×720 · 30 fps · 2.4 Mbps.
// `chosen`: the quality the host chose, when less goes out: 720p of 1080p · 30 fps · 2.4 Mbps.
function statsText( stats : MediaStats, chosen? : string ) : string {
    const sent = sprintf( _x( '%dp', 'a picture\'s height, as in 720p', 'wordplus-live-stream' ), stats.height );
    const parts : string[] = [ chosen ? sprintf( _x( '%1$s of %2$s', 'the quality sent of the quality chosen, as 720p of 1080p', 'wordplus-live-stream' ), sent, chosen ) : sent ];
    if( stats.fps > 0 ) parts.push( sprintf( _x( '%d fps', 'frames per second', 'wordplus-live-stream' ), stats.fps ) );
    if( stats.kbps > 0 ) parts.push( sprintf( _x( '%s Mbps', 'megabits per second', 'wordplus-live-stream' ), ( stats.kbps / 1000 ).toLocaleString( undefined, { maximumFractionDigits: 1, minimumFractionDigits: 1 } ) ) );
    return parts.join( ' · ' );
}

// What goes out, as the studio says it: with the quality chosen while less goes out than it (Numbers). While nobody has
// the picture on screen the media server sends none of it (dynacast), which the host isn't told: viewers are what a
// stream costs (WordPlus Cloud's credits, a minute of one viewer each), and a stream said to be paused would raise
// questions. It says the quality chosen then, as when it goes out.
export function sentText( stats : MediaStats, state : EasyStreamState ) : string {
    if( stats.paused ) return qualityName( state.sendQuality );
    return stats.held && ! state.encoder ? statsText( stats, qualityName( state.sendQuality ) ) : encoderText( stats );
}

// `read` as the last render gave it: a studio reloaded while live from OBS starts reading the camera's picture and
// learns it streams from OBS a moment later, and kept reading the camera's, so the OBS panel had none of what arrives.
function useStats( read : () => Promise<MediaStats | null>, on : boolean ) : MediaStats | null {
    const [ stats, setStats ] = useState<MediaStats | null>( null );
    const reader = useRef( read );
    reader.current = read;

    useEffect( () => {
        if( ! on ){
            setStats( null );
            return;
        }
        let gone = false;
        const look = () => { void reader.current().then( ( s ) => { if( ! gone ) setStats( s ); } ).catch( () => {} ); };
        look();
        const timer = setInterval( look, STATS_EVERY_MS );
        return () => {
            gone = true;
            clearInterval( timer );
        };
    }, [ on ] );

    return stats;
}

// The frames a second of OBS's picture, once it has come at fewer than SLOW_FPS for SLOW_LOOKS looks in a row, or null:
// one slow look is a moment, as when a viewer's layer changes. No picture starts it again, and a look that has not
// counted frames yet (the first) counts for nothing either way.
function useSlowFrames( stats : MediaStats | null ) : number | null {
    const looks = useRef( 0 );
    const [ slow, setSlow ] = useState<number | null>( null );

    useEffect( () => {
        if( ! stats || stats.height === 0 ){
            looks.current = 0;
            setSlow( null );
            return;
        }
        const fps = stats.fps;
        if( fps === 0 ) return;
        looks.current = fps < SLOW_FPS ? looks.current + 1 : 0;
        setSlow( looks.current >= SLOW_LOOKS ? fps : null );
    }, [ stats ] );

    return slow;
}

// A figure or a state, with `tip` saying more (reached by the keyboard too).
function Chip( props : { icon? : IconName, tone? : 'live' | 'good' | 'warn', children : ReactNode, tip? : string } ){
    return (
        <span className={ 'wplus-live-stream-chip' + ( props.tone ? ' wplus-live-stream-chip--' + props.tone : '' ) } data-wplus-live-stream-tip={ props.tip } aria-description={ props.tip } tabIndex={ props.tip ? 0 : undefined }>
            { props.icon && <Icon name={ props.icon } /> }
            { props.children }
        </span>
    );
}

// How the picture goes out while live, in a word: null before anything is known. The computer first: short of it, the
// browser drops the larger sizes, and the media server then rates the connection poor too, though the network is fine
// (a viewer going full screen asks for Full HD, which the computer has to make). In its first seconds the browser is
// still raising what it sends, as it finds what the connection takes: not a connection holding the picture back. A
// picture brought down for this computer, or held to what its browser sends (the engine's `lowered`), is said for as
// long as it is so, since its viewers get less than the host chose.
export function sendingHealth( stats : MediaStats | null, state : EasyStreamState, now : number ) : { kind : 'cpu' | 'weak' | 'good', text : string } | null {
    const weak = state.connection === 'poor' || state.connection === 'lost';
    const settling = now - ( state.stream?.started_at ?? now ) < SETTLING_MS;

    if( stats?.limited === 'cpu' ) return { kind: 'cpu', text: __( 'Your computer is busy: the picture is reduced', 'wordplus-live-stream' ) };
    if( weak ) return { kind: 'weak', text: __( 'Weak connection', 'wordplus-live-stream' ) };
    if( stats?.limited === 'bandwidth' && ! settling ) return { kind: 'weak', text: __( 'Your connection is holding the picture back', 'wordplus-live-stream' ) };
    if( stats && state.lowered && ! state.encoder ) return { kind: 'cpu', text: sprintf( _x( 'This computer sends up to %s', 'the best quality a host\'s computer can send, as 1440p', 'wordplus-live-stream' ), qualityName( state.lowered ) ) };
    if( stats ) return { kind: 'good', text: __( 'Good connection', 'wordplus-live-stream' ) };
    return null;
}

// While live: how long, how many, and how the picture goes out, with the way to everything that goes out in detail.
// `tally`: the messages and reactions since going live too, where there is room for them (the studio page).
// `onViewers`: shows who is watching, which how many watch then opens (the studio page's Viewers tab).
export function StudioStatus( props : { stats : MediaStats | null, tally? : boolean, onViewers? : () => void } ){
    const state = useStream();
    const player = usePlayer();
    const now = useNow( 1000 );
    const started = state.stream?.started_at ?? now;
    const { stats } = props;
    const full = state.audience !== null && state.viewers >= state.audience;
    // The viewers at once the site streams to unmetered, who still join with no credits left; null where unsaid.
    const unmetered = typeof state.usage?.unmetered_viewers === 'number' && state.usage.unmetered_viewers > 0 ? state.usage.unmetered_viewers : null;
    const sent = sendingHealth( stats, state, now );
    const health = sent && <Chip icon={ sent.kind === 'cpu' ? 'alert' : 'signal' } tone={ sent.kind === 'good' ? 'good' : 'warn' }>{ sent.text }</Chip>;

    return (
        <div className="wplus-live-stream-studio__status">
            <Chip tone="live" tip={ __( 'Time on air', 'wordplus-live-stream' ) }>
                { _x( 'Live', 'a stream on air', 'wordplus-live-stream' ) } <span className="wplus-live-stream-chip__number">{ clock( now - started ) }</span>
            </Chip>
            <RecordingChip />
            <LocalRecordingChip />
            { /* How many watch; "full" while the cloud still caps a stream and it is reached, the rest waiting for a place. No
                 "up to N viewers" otherwise: credits limit streams instead. Where the page lists who, it opens the list. */ }
            { props.onViewers && ! player.preview ? (
                <button
                    type="button"
                    className={ 'wplus-live-stream-chip wplus-live-stream-chip--button' + ( full ? ' wplus-live-stream-chip--warn' : '' ) }
                    data-wplus-live-stream-tip={ full && state.audience !== null
                        ? sprintf( _nx( 'The stream is full: it takes %s viewer, and the next ones wait for a place.', 'The stream is full: it takes %s viewers, and the next ones wait for a place.', state.audience, 'the most viewers a stream takes', 'wordplus-live-stream' ), count( state.audience ) )
                        : __( 'See who is watching', 'wordplus-live-stream' ) }
                    onClick={ props.onViewers }
                >
                    <Icon name="eye" />
                    { sprintf( _nx( '%s watching', '%s watching', state.viewers, 'how many people watch', 'wordplus-live-stream' ), count( state.viewers ) ) }
                    { full && <span className="wplus-live-stream-chip__sub">{ _x( 'full', 'a stream with as many viewers as it takes', 'wordplus-live-stream' ) }</span> }
                </button>
            ) : (
                <Chip
                    icon="eye"
                    tone={ full ? 'warn' : undefined }
                    tip={ full && state.audience !== null
                        ? sprintf( _nx( 'The stream is full: it takes %s viewer, and the next ones wait for a place.', 'The stream is full: it takes %s viewers, and the next ones wait for a place.', state.audience, 'the most viewers a stream takes', 'wordplus-live-stream' ), count( state.audience ) )
                        : undefined }
                >
                    { sprintf( _nx( '%s watching', '%s watching', state.viewers, 'how many people watch', 'wordplus-live-stream' ), count( state.viewers ) ) }
                    { full && <span className="wplus-live-stream-chip__sub">{ _x( 'full', 'a stream with as many viewers as it takes', 'wordplus-live-stream' ) }</span> }
                </Chip>
            ) }
            { /* The most watching at once since going live, as the cloud keeps it: the same on every page, one opened
                 during the stream too, and always shown. */ }
            <Chip icon="peak" tip={ __( 'The most watching at once since you went live', 'wordplus-live-stream' ) }>
                { sprintf( _x( 'Peak %s', 'the most watching at once', 'wordplus-live-stream' ), count( Math.max( state.tally.peak, state.viewers ) ) ) }
            </Chip>
            { /* The plan's credits, the bought ones and a month's borrowing all used (the cloud's word, asked every two
                 minutes): those watching stay, and nobody new joins above the site's unmetered viewers, with the way to
                 buy more. A host the site tells nothing of what streams cost (`you.cost` false) has no credits to buy:
                 the site's are used up. */ }
            { state.usage && ! state.usage.admit && (
                <Chip icon="alert" tone="warn" tip={ state.you?.cost === false
                    ? __( 'The credits of this site are used up. Those watching stay, and new viewers may have to wait.', 'wordplus-live-stream' )
                    : unmetered === null
                    ? __( 'Your credits are used up, and so is what you may borrow. Those watching stay, and nobody new can join until you buy more.', 'wordplus-live-stream' )
                    : sprintf( _nx( 'Your credits are used up, and so is what you may borrow. Up to %s viewer at once still joins, and those above wait until you buy more. Those watching are never cut off.', 'Your credits are used up, and so is what you may borrow. Up to %s viewers at once still join, and those above wait until you buy more. Those watching are never cut off.', unmetered, 'the viewers at once a site streams to with no credits', 'wordplus-live-stream' ), count( unmetered ) ) }>
                    { unmetered === null
                        ? __( 'New viewers cannot join', 'wordplus-live-stream' )
                        : sprintf( _nx( 'Viewers above %s cannot join', 'Viewers above %s cannot join', unmetered, 'the viewers at once a site streams to with no credits', 'wordplus-live-stream' ), count( unmetered ) ) }
                    { state.usage.buy_url && state.you?.cost !== false && (
                        <a className="wplus-live-stream-chip__link" href={ state.usage.buy_url } target="_blank" rel="noopener noreferrer">{ __( 'Buy credits', 'wordplus-live-stream' ) }</a>
                    ) }
                </Chip>
            ) }
            <CostChip sends={ state.encoder !== null || sendsHere( state ) } />
            { props.tally && (
                <>
                    <Chip icon="chat">{ sprintf( _nx( '%s message', '%s messages', state.tally.messages, 'chat messages since going live', 'wordplus-live-stream' ), count( state.tally.messages ) ) }</Chip>
                    <Chip icon="smile">{ sprintf( _nx( '%s reaction', '%s reactions', state.tally.reactions, 'reactions since going live', 'wordplus-live-stream' ), count( state.tally.reactions ) ) }</Chip>
                </>
            ) }
            { health }
            { stats && ( stats.height > 0 || stats.paused ) && <Numbers stats={ stats } /> }
            { /* Everything that goes out, layer by layer, over the picture (stats.tsx), as the player's menu and its i key
                 open it. Not in a settings page's preview, where nothing goes out. */ }
            { ! player.preview && (
                <button type="button" className="wplus-live-stream-chip wplus-live-stream-chip--button" aria-pressed={ player.statsOpen } onClick={ player.toggleStats }>
                    <Icon name="stats" />
                    { player.statsOpen ? _x( 'Hide statistics', 'of the player', 'wordplus-live-stream' ) : __( 'Statistics', 'wordplus-live-stream' ) }
                </button>
            ) }
        </div>
    );
}

// How the picture goes out, and while no viewer's player needs the quality chosen, the smaller one it goes out at
// ("720p of 1080p"), with when the rest comes.
function Numbers( props : { stats : MediaStats } ){
    const state = useStream();
    const { stats } = props;

    // Nobody has the picture on screen: the quality chosen, nothing of a pause (sentText).
    if( stats.paused ) return <span className="wplus-live-stream-studio__numbers">{ sentText( stats, state ) }</span>;
    if( ! stats.held || state.encoder ) return <span className="wplus-live-stream-studio__numbers">{ encoderText( stats ) }</span>;

    const chosen = qualityName( state.sendQuality );
    const tip = sprintf( _x( 'Viewers get %s when one watches in a big window or full screen.', 'the quality chosen, as 1080p', 'wordplus-live-stream' ), chosen );
    return (
        <span className="wplus-live-stream-studio__numbers" data-wplus-live-stream-tip={ tip } aria-description={ tip } tabIndex={ 0 }>{ statsText( stats, chosen ) }</span>
    );
}

// A device's button: on or off, and a menu of the others where there are some. The microphone's menu has original
// sound too (`original`, `onOriginal`), so it is there with one microphone as well.
function DeviceButton( props : {
    kind : 'camera' | 'microphone';
    on : boolean;
    devices : DeviceChoice[];
    current : string;
    onToggle : () => void;
    onChoose : ( id : string ) => void;
    level? : MediaStreamTrack | null;
    original? : boolean;
    onOriginal? : ( on : boolean ) => void;
    // How music goes, where it goes out (Music chosen or a screen shared): its two switches in the menu, live too.
    music? : MusicChosen;
    onMusic? : ( choice : Partial<MusicChosen> ) => void;
    // AI noise removal offered here: in Voice, with the microphone on, where the site and the browser run it.
    noise? : boolean;
} ){
    const camera = props.kind === 'camera';
    const chosen = useEffectsChoice();
    const noiseState = useEffectState( 'noise' );
    // On as the host chose it, never by the app's default for calls (useStudioEffects).
    const noiseOn = chosen.noise && ! chosen.noiseAuto;
    // Video and Sound, as the setup before going live names them.
    const name = camera ? __( 'Video', 'wordplus-live-stream' ) : _x( 'Sound', 'how the microphone is sent, in the studio', 'wordplus-live-stream' );
    const icon : IconName = camera ? ( props.on ? 'camera' : 'camera-off' ) : ( props.on ? 'mic' : 'mic-off' );
    const tip = camera
        ? ( props.on ? __( 'Turn off the camera (⌘/Ctrl+E)', 'wordplus-live-stream' ) : __( 'Turn on the camera (⌘/Ctrl+E)', 'wordplus-live-stream' ) )
        : ( props.on ? __( 'Mute the microphone (⌘/Ctrl+D)', 'wordplus-live-stream' ) : __( 'Unmute the microphone (⌘/Ctrl+D)', 'wordplus-live-stream' ) );

    return (
        <div className={ 'wplus-live-stream-device' + ( props.on ? '' : ' wplus-live-stream-device--off' ) }>
            <button type="button" className="wplus-live-stream-device__toggle" aria-pressed={ props.on } data-wplus-live-stream-tip={ tip } onClick={ props.onToggle }>
                <Icon name={ icon } />
                <span className="wplus-live-stream-label">{ name }</span>
                { ! camera && props.on && <MicLevel track={ props.level ?? null } compact /> }
            </button>
            { ( props.devices.length > 1 || props.onOriginal ) && (
                <MenuButton icon="chevron-down" label={ camera ? __( 'Choose a camera', 'wordplus-live-stream' ) : __( 'Choose a microphone', 'wordplus-live-stream' ) } className="wplus-live-stream-device__menu" placement="up" align="start">
                    { ( close ) => (
                        <>
                            { props.devices.length > 1 && (
                                <>
                                    <MenuHeading>{ name }</MenuHeading>
                                    { props.devices.map( ( d, i ) => (
                                        <MenuChoice key={ d.id } checked={ d.id === props.current } onSelect={ () => { props.onChoose( d.id ); close(); } }>
                                            { deviceName( d, i, props.kind ) }
                                        </MenuChoice>
                                    ) ) }
                                </>
                            ) }
                            { props.onOriginal && (
                                <>
                                    <MenuHeading>{ __( 'Voice or music', 'wordplus-live-stream' ) }</MenuHeading>
                                    <MenuChoice checked={ ! props.original } onSelect={ () => { props.onOriginal!( false ); close(); } } note={ __( 'Clear speech, with echo and noise removed by the browser', 'wordplus-live-stream' ) }>
                                        { __( 'Voice', 'wordplus-live-stream' ) }
                                    </MenuChoice>
                                    <MenuChoice checked={ Boolean( props.original ) } onSelect={ () => { props.onOriginal!( true ); close(); } } note={ __( 'For music, in stereo. Use headphones.', 'wordplus-live-stream' ) }>
                                        { __( 'Music', 'wordplus-live-stream' ) }
                                    </MenuChoice>
                                </>
                            ) }
                            { /* What AI noise removal adds in Voice, live too. The
                                 studio follows the choice onto the microphone (useStudioEffects), as from Effects. Noise only: the
                                 model hears the microphone alone, so echo, which needs what the speakers play, is the browser's. */ }
                            { props.noise && (
                                <>
                                    { /* Under a heading of its own, as the studio's row: a check under Voice or music read as a third choice. */ }
                                    <MenuHeading>{ _x( 'Noise', 'the studio row of AI noise removal', 'wordplus-live-stream' ) }</MenuHeading>
                                    <MenuToggle checked={ noiseOn } onSelect={ () => { chooseEffects( { noise: ! noiseOn } ); close(); } }
                                        note={ noiseOn && noiseState === 'failed' ? __( 'The effect could not start on this device.', 'wordplus-live-stream' ) : _x( 'Typing, fans and other noise taken out', 'AI noise removal, in a menu', 'wordplus-live-stream' ) }>
                                        { __( 'AI noise removal', 'wordplus-live-stream' ) }
                                    </MenuToggle>
                                </>
                            ) }
                            { props.music && props.onMusic && (
                                <>
                                    <MenuHeading>{ _x( 'Music', 'the studio row of how music and the sound of a shared screen are sent', 'wordplus-live-stream' ) }</MenuHeading>
                                    <MenuToggle checked={ props.music.stereo } onSelect={ () => { props.onMusic!( { stereo: ! props.music!.stereo } ); close(); } }>
                                        { __( 'Stereo', 'wordplus-live-stream' ) }
                                    </MenuToggle>
                                    <MenuToggle checked={ props.music.red } onSelect={ () => { props.onMusic!( { red: ! props.music!.red } ); close(); } }
                                        note={ props.music.red ? _x( '96 kbps, a lost packet filled in', 'loss protection on, in a menu', 'wordplus-live-stream' ) : _x( '128 kbps', 'music without loss protection, in a menu', 'wordplus-live-stream' ) }>
                                        { __( 'Loss protection', 'wordplus-live-stream' ) }
                                    </MenuToggle>
                                </>
                            ) }
                        </>
                    ) }
                </MenuButton>
            ) }
        </div>
    );
}

function DeviceSelect( props : { label : string, kind : 'camera' | 'microphone' | 'speaker', devices : DeviceChoice[], value : string, onChange : ( id : string ) => void, children? : ReactNode } ){
    const id = useId();
    if( props.devices.length === 0 ) return null;

    return (
        <div className="wplus-live-stream-setup__row">
            <label htmlFor={ id }>{ props.label }</label>
            <div className="wplus-live-stream-setup__field">
                <select id={ id } className="wplus-live-stream-input" value={ props.devices.some( ( d ) => d.id === props.value ) ? props.value : '' } onChange={ ( e ) => props.onChange( e.target.value ) }>
                    { ! props.devices.some( ( d ) => d.id === props.value ) && <option value="">{ __( 'Chosen by the system', 'wordplus-live-stream' ) }</option> }
                    { props.devices.map( ( d, i ) => <option key={ d.id } value={ d.id }>{ deviceName( d, i, props.kind ) }</option> ) }
                </select>
                { props.children }
            </div>
        </div>
    );
}

// How the sound goes out, under the Sound row before going live: Voice, the microphone cleared for speech, or Music, as
// it hears, in stereo. Both shown, where a switch hid the music one behind its words.
function SoundChoice( props : { original : boolean, onChoose : ( original : boolean ) => void } ){
    const id = useId();
    const options = [
        { original: false, name: __( 'Voice', 'wordplus-live-stream' ), note: __( 'Clear speech, with echo and noise removed by the browser', 'wordplus-live-stream' ) },
        { original: true, name: __( 'Music', 'wordplus-live-stream' ), note: __( 'The microphone as it hears, in stereo, with no echo or noise removal. Use headphones, so the speakers do not echo into it.', 'wordplus-live-stream' ) }
    ];

    return (
        <div className="wplus-live-stream-setup__row" role="radiogroup" aria-label={ __( 'Voice or music', 'wordplus-live-stream' ) }>
            <span className="wplus-live-stream-setup__label" aria-hidden="true" />
            <div className="wplus-live-stream-setup__field wplus-live-stream-quality wplus-live-stream-quality--halves">
                { options.map( ( o ) => (
                    <label key={ String( o.original ) } className="wplus-live-stream-quality__option">
                        <input type="radio" name={ id } checked={ props.original === o.original } onChange={ () => props.onChoose( o.original ) } />
                        <span>
                            <strong>{ o.name }</strong>
                            <small>{ o.note }</small>
                        </span>
                    </label>
                ) ) }
            </div>
        </div>
    );
}

// How music goes, as chosen: in stereo or not, with loss protection or not.
export interface MusicChosen { stereo : boolean, red : boolean }

// The music choice where it acts, Music chosen or a screen shared, and the engine takes it: null otherwise.
function musicShown( client : EasyStreamClient, state : EasyStreamState ) : MusicChosen | null {
    if( typeof client.setMusicSound !== 'function' || ( ! state.originalSound && ! state.screenSharing ) ) return null;
    return { stereo: state.musicStereo !== false, red: state.musicRed !== false };
}

// How music goes out, the microphone in Music and a shared screen's sound, kept for the next stream: in stereo or not,
// and with loss protection or without. Loss protection is RED, each packet carrying the moment before it again, at
// 96 kbps, whose copy fits only so far at the mesh's 40 ms frames; without, at 128 kbps (realtime-client 1.0.123,
// setMusicSound()). Shown only where it acts, with Music chosen or a screen shared, as the studio stays simple:
// here in the setup, and
// while live in the menu of Sound in the bar ("it would be nice we can change settings during the stream", the same
// day; realtime-client 1.0.124 sends the sound again, and viewers miss a moment of it).
// Measured on the mesh that day: stereo off takes stereo out of the viewers' offer, and a sound in one channel alone
// comes out the same in both ears (the upload stays two channels at the same bitrate, so it saves nothing), which is
// what a microphone on one input of a two-channel interface needs. Without RED, the node asks the host and the viewer
// asks the node for a lost packet again (nack), in time or not.
function MusicChoice( props : { onChoose : ( choice : Partial<MusicChosen> ) => void } ){
    const music = musicShown( useClient(), useStream() );
    if( ! music ) return null;
    const { stereo, red } = music;
    const choose = props.onChoose;

    return (
        <div className="wplus-live-stream-setup__row wplus-live-stream-setup__row--top">
            <span className="wplus-live-stream-setup__label">{ _x( 'Music', 'the studio row of how music and the sound of a shared screen are sent', 'wordplus-live-stream' ) }</span>
            <div className="wplus-live-stream-setup__field wplus-live-stream-setup__field--stack wplus-live-stream-music">
                <label className="wplus-live-stream-switch">
                    <input type="checkbox" role="switch" checked={ stereo } onChange={ ( e ) => choose( { stereo: e.target.checked } ) } />
                    <span className="wplus-live-stream-switch__track" aria-hidden="true" />
                    { __( 'Stereo', 'wordplus-live-stream' ) }
                </label>
                <p className="wplus-live-stream-setup__note">{ __( 'Music and the sound of a shared screen in two channels. Turn it off if viewers hear you in one ear only.', 'wordplus-live-stream' ) }</p>
                <label className="wplus-live-stream-switch">
                    <input type="checkbox" role="switch" checked={ red } onChange={ ( e ) => choose( { red: e.target.checked } ) } />
                    <span className="wplus-live-stream-switch__track" aria-hidden="true" />
                    { __( 'Loss protection', 'wordplus-live-stream' ) }
                </label>
                <p className="wplus-live-stream-setup__note">{ red
                    ? __( 'Each packet also carries the moment before it, so a lost one is filled in. Music goes at 96 kbps, and takes about twice that to send and to receive.', 'wordplus-live-stream' )
                    : __( 'Music goes at 128 kbps, and a lost packet can be heard as a short gap.', 'wordplus-live-stream' ) }</p>
            </div>
        </div>
    );
}

// What the host sends, chosen before going live: the resolution, HD, Full HD, 1440p or Ultra HD, which each
// viewer gets up to as their player and connection need, and the detail, Standard or High, the bits each picture
// takes. A choice above what this host may choose (`allowed`, the site's) is not there,
// and without High no row of the detail, whose cost
// is then said under the resolution: nothing speaks of plans or prices. Each says what the host's connection carries at most
// with it (UPLOAD_MBPS), but in OBS's panel (`obs`), where OBS's own layers take what its bitrate step says. There
// nothing above Full HD can be chosen over WHIP (encoderMost()), each greyed saying what sends it, with the reason under
// them all: OBS's smallest copy of a larger picture is too large for a slow connection. Over RTMP the cloud makes one.
// From the browser, one above what the camera and the shared screen that are on give (the engine's `gives`) can be
// chosen for a screen shared later.
// The stream goes out in what they give until then, said under them all. Where no screen can be
// shared, on a phone, it stays greyed.
// Where the join says nothing of what this host may choose (`allowed` null: an older cloud, or before the
// join) and from an engine before it, the studio is as it was before it: HD, and Full HD where the cloud takes it,
// neither detail nor 1440p, nothing greyed. Ultra HD says, where the browser is to send it, that not every computer can.
function QualityChoice( props : { obs? : boolean } ){
    const client = useClient();
    const state = useStream();
    const rtmp = useRtmpApp( state );
    const most = encoderMost( state );
    // An app over RTMP may send more than OBS over WHIP, where the cloud says so.
    const overRtmp = state.encoder?.rtmpMost !== undefined;
    const id = useId();
    const tiers = state.allowed != null && typeof client.setSendDetail === 'function';
    const allowed = allowedOf( state );
    const detail = detailOf( state );
    const shares = state.canShareScreen;
    // The one chosen, which an engine before `chosenQuality` holds to what goes out.
    const picked = props.obs || ! shares ? state.sendQuality : state.chosenQuality ?? state.sendQuality;
    const above = RESOLUTIONS.indexOf( picked ) > RESOLUTIONS.indexOf( state.sendQuality );
    const upload = ( mbps : number ) => props.obs ? '' : sprintf( _x( 'Up to about %s Mbps of upload', 'megabits per second a host sends at most, as 7', 'wordplus-live-stream' ), String( mbps ) );

    const chooseQuality = ( quality : Resolution ) => {
        writePref( 'send-quality', quality );
        void client.setSendQuality( quality );
    };
    const chooseDetail = ( value : Detail ) => {
        writePref( 'send-detail', value );
        void client.setSendDetail?.( value );
    };

    const highest = tiers ? allowed.quality : state.topQuality === '1080p' ? '1080p' : '720p';
    const resolutions = RESOLUTIONS.slice( 0, RESOLUTIONS.indexOf( highest ) + 1 ).map( ( value ) => {
        const camera = props.obs === true && RESOLUTIONS.indexOf( value ) > RESOLUTIONS.indexOf( most );
        const more = ! props.obs && state.gives != null && RESOLUTIONS.indexOf( value ) > RESOLUTIONS.indexOf( state.gives );
        return {
            value,
            name: value === '720p' ? qualityName( value ) + ' · ' + __( 'HD', 'wordplus-live-stream' )
                : value === '1080p' ? qualityName( value ) + ' · ' + __( 'Full HD', 'wordplus-live-stream' )
                : value === '2160p' ? qualityName( value ) + ' · ' + __( 'Ultra HD', 'wordplus-live-stream' )
                : qualityName( value ),
            note: camera ? ( overRtmp ? __( 'Over RTMP or from the browser', 'wordplus-live-stream' ) : __( 'From the browser only', 'wordplus-live-stream' ) )
                : more ? ( shares ? __( 'With a larger shared screen', 'wordplus-live-stream' ) : __( 'More than your camera gives', 'wordplus-live-stream' ) )
                    : upload( uploadOf( value, detail ) ),
            off: camera || ( more && ! shares ),
            camera
        };
    } );
    const details = ( [ 'standard', 'high' ] as const ).map( ( value ) => ( {
        value,
        name: value === 'high' ? _x( 'High', 'the detail a stream is sent in', 'wordplus-live-stream' ) : _x( 'Standard', 'the detail a stream is sent in', 'wordplus-live-stream' ),
        note: upload( uploadOf( picked, value ) ),
        off: false
    } ) );

    // What the choice costs, said where it is chosen: the most its viewers get and what each of them
    // counts as toward the site's unmetered viewers, more than one or, in HD at Standard, a half, both in the page's
    // language (count()), to two decimals, and nothing for a choice that weighs 1. A host the site tells what streams cost
    // reads how many viewers take nothing in it and what each one above them takes, in credits and money (choiceCost());
    // one the site tells nothing of it, none of this. A larger one chosen for a screen shared later is what its viewers may
    // get, and counts from then on, not before.
    const kbps = kbpsOf( picked, detail );
    const weight = weightOf( kbps );
    const costs = choiceCost( state, weightOf( kbpsOf( state.sendQuality, detail ) ), above ? { name: qualityName( picked ), weight } : null ) ?? ( weight !== 1 && state.you?.cost !== false
        ? sprintf(
            _x( 'Viewers get up to %1$s Mbps, so each counts as %2$s toward the unmetered viewers.', 'the most a viewer of the stream gets in megabits per second (7.5), what each viewer counts as (1.5)', 'wordplus-live-stream' ),
            count( kbps / 1000 ),
            count( Math.round( weight * 100 ) / 100 )
        )
        : '' );

    const said = resolutions.some( ( r ) => r.camera )
        ? rtmp ? __( 'A stream from an app or device goes out in Full HD at most.', 'wordplus-live-stream' )
            : overRtmp ? __( 'Over WHIP a stream goes out in Full HD at most. The copies OBS makes of a larger picture are too large for viewers on slow connections. For more, connect over RTMP.', 'wordplus-live-stream' )
            : __( 'A stream from OBS goes out in Full HD at most. The copies OBS makes of a larger picture are too large for viewers on slow connections.', 'wordplus-live-stream' )
        : [
            above ? sprintf( _x( 'Your stream goes out in %1$s for now. When you share a larger screen, now or while live, it goes up to %2$s.', 'the resolution a stream goes out in now, and the larger one chosen, as 1080p and 1440p', 'wordplus-live-stream' ), qualityName( state.sendQuality ), qualityName( picked ) ) : '',
            picked === '2160p' && ! props.obs ? __( 'Ultra HD asks a lot of a computer. If yours cannot keep up, the stream goes out in a smaller picture.', 'wordplus-live-stream' ) : ''
        ].filter( Boolean ).join( ' ' );

    const both = tiers && allowed.detail === 'high';

    return (
        <>
            <Choices id={ id + 'q' } label={ __( 'Resolution', 'wordplus-live-stream' ) } options={ resolutions } chosen={ picked } onChoose={ chooseQuality } note={ both || ! tiers ? said : [ said, costs ].filter( Boolean ).join( ' ' ) } />
            { both && <Choices id={ id + 'd' } label={ _x( 'Detail', 'how much detail a stream is sent in: Standard or High', 'wordplus-live-stream' ) } options={ details } chosen={ detail } onChoose={ chooseDetail } note={ costs } halves /> }
        </>
    );
}

// How far behind live the stream's viewers watch, s, for its host to choose: Short unless they do. Two, each with what
// viewers get of it, where a slider of eleven delays left the host to guess,
// and named for the delay alone, as a stream may be anything (music, a lesson,
// a game). No Auto: whichever is chosen, each viewer's player goes further back by itself where their connection needs it.
const DELAYS = { short: 3, long: 10 } as const;

// Saved with the stream by the page (`onDelay`), and there on the next visit. Not offered where the page saves none.
export function DelayChoice(){
    const { delay, setDelay } = usePlayer();
    const id = useId();
    const [ failed, setFailed ] = useState( false );
    if( ! setDelay ) return null;

    return (
        <Choices
            id={ id }
            label={ _x( 'Delay', 'how far behind live a viewer watches', 'wordplus-live-stream' ) }
            options={ [
                { value: 'short', name: _x( 'Short', 'the delay viewers watch with', 'wordplus-live-stream' ), note: __( 'Viewers are about 3 seconds behind. Chat and reactions come sooner. On weak connections that cannot keep up, viewers can have more delay.', 'wordplus-live-stream' ), off: false },
                { value: 'long', name: _x( 'Long', 'the delay viewers watch with', 'wordplus-live-stream' ), note: __( 'Viewers are about 10 seconds behind. The video can play more smoothly on weak connections from the start.', 'wordplus-live-stream' ), off: false }
            ] }
            chosen={ delay >= DELAYS.long ? 'long' : 'short' }
            onChoose={ ( value ) => {
                setFailed( false );
                setDelay( DELAYS[ value ] ).catch( () => setFailed( true ) );
            } }
            error={ failed ? __( 'The setting was not saved. Try again.', 'wordplus-live-stream' ) : '' }
            halves
        />
    );
}

// A row of cards to choose one of, each with a line under its name, greyed where it cannot be chosen, and a line under
// them all where `note` says one, or `error` that the choice was not kept. With `halves`, the two
// cards share the whole width, half each, for lines too long to read in a narrow card.
function Choices<T extends string>( props : { id : string, label : string, options : Array<{ value : T, name : string, note : string, off : boolean }>, chosen : T, onChoose : ( value : T ) => void, note? : string, error? : string, halves? : boolean } ){
    return (
        <div className="wplus-live-stream-setup__row" role="radiogroup" aria-labelledby={ props.id + 'label' } aria-describedby={ props.note ? props.id + 'note' : undefined }>
            <span id={ props.id + 'label' } className="wplus-live-stream-setup__label">{ props.label }</span>
            <div className={ 'wplus-live-stream-setup__field wplus-live-stream-quality' + ( props.halves ? ' wplus-live-stream-quality--halves' : '' ) }>
                { props.options.map( ( o ) => (
                    <label key={ o.value } className={ 'wplus-live-stream-quality__option' + ( o.off ? ' wplus-live-stream-quality__option--off' : '' ) }>
                        <input type="radio" name={ props.id } value={ o.value } checked={ props.chosen === o.value } disabled={ o.off } onChange={ () => props.onChoose( o.value ) } />
                        <span>
                            <strong>{ o.name }</strong>
                            { o.note && <small>{ o.note }</small> }
                        </span>
                    </label>
                ) ) }
            </div>
            { props.note && <p id={ props.id + 'note' } className="wplus-live-stream-setup__note wplus-live-stream-quality__note">{ props.note }</p> }
            { props.error && <p className="wplus-live-stream-controls__error wplus-live-stream-quality__note" role="alert">{ props.error }</p> }
        </div>
    );
}

// The size OBS is to send over WHIP, for the resolution chosen: the whole of it, Full HD at most (encoderMost()), and
// above HD the single picture every viewer can take where OBS sends no layers.
function encoderSize( quality : Resolution ) : string {
    if( quality !== '720p' ) return __( 'In Settings → Video, set Output (Scaled) Resolution to 1920×1080 and 30 FPS. Without layers, 1280×720 lets viewers on slow connections keep up.', 'wordplus-live-stream' );
    return __( 'For everyone to watch smoothly, set Output (Scaled) Resolution to 1280×720 and 30 FPS in Settings → Video.', 'wordplus-live-stream' );
}

// The bitrate OBS is to send at, for the resolution and detail chosen: the choice's (kbpsOf(), the engine's CHOICE_KBPS),
// which the cloud weights each viewer by, so what the studio says and what is billed cannot drift apart: HD Standard
// 2,500, HD High and Full HD Standard 4,500, Full HD High 7,500, each about 500 kbps over the screen's top on the
// engine's ladder. Above HD Standard, 2,500 where OBS sends no layers, the single 720p picture every viewer can
// take, HD Standard's. Each number in full, in the page's language (whole()).
const ONE_SIZE_KBPS = CHOICE_KBPS[ '720p' ].standard;
function encoderBitrate( quality : Resolution, detail : Detail ) : string {
    const kbps = kbpsOf( quality, detail );
    if( kbps <= ONE_SIZE_KBPS ) return sprintf(
        _x( 'In Settings → Output, choose the Advanced output mode. Under Streaming, keep the video encoder Simple mode had, and set the bitrate to about %s kbps, Keyframe Interval to 1 s and Max B-frames to 0. Viewers coming in then get the picture within a second, and it plays smoothly in their browsers. Then press Start Streaming in OBS.', 'the bitrate to set in OBS in kilobits per second (2,500)', 'wordplus-live-stream' ),
        whole( kbps )
    );
    return sprintf(
        _x( 'In Settings → Output, choose the Advanced output mode. Under Streaming, keep the video encoder Simple mode had, and set the bitrate to about %1$s kbps (%2$s kbps without layers), Keyframe Interval to 1 s and Max B-frames to 0. Viewers coming in then get the picture within a second, and it plays smoothly in their browsers. Then press Start Streaming in OBS.', 'the bitrate to set in OBS in kilobits per second (4,500), the bitrate where OBS sends no layers (2,500)', 'wordplus-live-stream' ),
        whole( kbps ),
        whole( ONE_SIZE_KBPS )
    );
}

const sideOf = ( size : { width : number, height : number } ) => Math.min( size.width, size.height );

// The size of the picture OBS sends: the largest of its layers, where the media server has named them. What this window
// gets of it is as large as its player: a 1440p or Ultra HD OBS in three layers came as 720p or 1080p here, and went live.
const encoderSent = ( stats : MediaStats ) : { width : number, height : number } => stats.largest && sideOf( stats.largest ) > sideOf( stats ) ? stats.largest : stats;

// The biggest it may be: more with a small copy beside it, which viewers on slow connections take, as the cloud holds it to
// (its encoder.ts). One whose sizes are not all known yet is taken to have it.
const SMALL_SIDE = 360, SIDE_OVER = 1.02;
const mostSent = ( state : EasyStreamState, stats : MediaStats ) : Resolution =>
    encoderMost( state, stats.smallest ? sideOf( stats.smallest ) <= SMALL_SIDE * SIDE_OVER : ( stats.layers ?? 0 ) > 1 );

// What the app sends, said by the size it is, not by the smaller one this window's preview gets, whose bitrate is not its.
const encoderText = ( stats : MediaStats ) : string => {
    const sent = encoderSent( stats );
    return sent === stats ? statsText( stats ) : statsText( { ...stats, width: sent.width, height: sent.height, kbps: 0 } );
};

// Why an app or device that sends RTMP was turned away (the engine's EncoderRefused), and what to set in it: it only sees
// that it was cut off, and tries again by itself.
function refusedText( refused : NonNullable<NonNullable<EasyStreamState['encoder']>['refused']>, most : Resolution ) : string {
    switch( refused.reason ){
        case 'codec': return __( 'Your app connected, but its video is not H.264. Set its video codec to H.264 and start streaming again.', 'wordplus-live-stream' );
        case 'no_picture': return __( 'Your app connected, but it sends no picture. Add a camera or a scene in it and start streaming again.', 'wordplus-live-stream' );
        case 'too_big': return sprintf(
            _x( 'Your app connected, but its picture is larger than a stream takes. Set its resolution to %s and start streaming again.', 'the size to set (1920×1080)', 'wordplus-live-stream' ),
            biggest( most, ( refused.width ?? 1 ) >= ( refused.height ?? 1 ) )
        );
        case 'sound_codec': return __( 'Your app connected, but its sound is in a format a stream cannot take. Set its audio codec to AAC and start streaming again.', 'wordplus-live-stream' );
        case 'full': return __( 'The server has no room for your app right now. Your app tries again by itself. To go live at once, stream from OBS or from this browser.', 'wordplus-live-stream' );
        case 'no_credits': return __( 'Streaming over RTMP takes credits, and this site has none left. Stream from OBS over WHIP or from this browser, or ask the owner of the site to add credits.', 'wordplus-live-stream' );
        // A reason this kit does not know is a newer cloud's: nothing said is better than something wrong.
        default: return '';
    }
}

// Streaming from OBS: the steps, where it sends and with which key, and what arrives from it (`stats`). OBS sends its
// picture in layers where it is told to (Total Layers, OBS 32.1 and newer): the full picture and smaller ones, which
// viewers on slow connections step down to, so Full HD, where the cloud takes it, suits everyone. A single picture is
// the same to every viewer, so without layers the size all of them can take is the safe one. With layers OBS gives
// the smaller copies two thirds and one third of the bitrate set: 4,500 kbps is about 9 Mbit/s up in all. At 3,500
// (about 7) a busy picture, every part of it moving, pulsed visibly at each key frame, a second apart, its detail
// jumping as the key frame took its share of the bits, and 4,500 played it smoothly. What suits a stream depends on
// what it shows, the computer and the connection, so the last step says the numbers are a starting point to try.
// `over`: a bigger picture than Full HD or than the site allows (encoderMost()), not than the resolution chosen, as OBS is billed by the
// bitrate it sends; the words name no plan.
// OBS makes a key frame at its Keyframe Interval alone, never when a viewer asks, and each viewer coming in or back to
// the page waits for the next one: 1 s keeps that short, and key
// frames further apart than KEYFRAME_MOST_S are said. Simple output mode has no Keyframe Interval (auto there gave
// one every 8.2 s), Advanced has, and its own Max B-frames too, 2 for AMD's encoder where Simple sends none for WHIP.
// A browser skips what it cannot play of B-frames: an AMD stream with 2 arrived at about 22 frames a second, two
// frames apart, and played smoothly at 0. So does an encoder that cannot keep up, and both are said (useSlowFrames).
// A picture that comes in one size (`layers`) is said at any size, as the steps only ask for layers and nothing else
// shows whether OBS sends them: where OBS has them, and the size every viewer can take without them. The size and the
// bitrate follow what the host chose to send (encoderSize(), encoderBitrate()), which they choose
// here before going live, and the cloud weights each viewer by the choice's bitrate (CHOICE_KBPS).
// Where the cloud takes RTMP too (`encoder.rtmp`), the host first chooses between the two, kept in this browser: RTMP has
// fields and settings of its own (encoder-steps.tsx), and never the advice OBS's follow.
// The steps are done once its picture has come, so they fold away then, and open again when it stops. What to set is a list
// to go through in the app, and why, and what to do without layers, is a press away under it.
function EncoderPanel( props : { stats : MediaStats | null, over : boolean, run : ( work : () => Promise<Result> ) => Promise<void>, starting? : boolean } ){
    const client = useClient();
    const state = useStream();
    const confirm = useConfirm();
    const encoder = state.encoder;
    const { setDelay } = usePlayer();
    const receiving = state.tiles.some( ( t ) => t.encoder && t.camera );
    const { stats } = props;
    const sent = stats && encoderSent( stats );
    const live = state.stream?.state === 'live';
    const keyframes = stats?.keyframeSeconds !== undefined && stats.keyframeSeconds > KEYFRAME_MOST_S ? Math.round( stats.keyframeSeconds ) : null;
    const slow = useSlowFrames( stats );
    const rtmp = useRtmpApp( state );
    const id = useId();
    // As the host left them, until its picture comes or stops: by themselves they are open for a picture too big to go live.
    const [ unfolded, setUnfolded ] = useState<boolean | null>( null );
    const open = ! receiving || ( unfolded ?? props.over );
    const [ choosing, setChoosing ] = useState( false );
    useEffect( () => { setUnfolded( null ); }, [ receiving ] );
    if( ! encoder ) return null;

    // Not in Go live's 3, 2, 1, nor live: what is chosen is what the stream goes out with, and a new key cuts the app off
    // as the stream goes live from it.
    const before = ! live && ! props.starting;
    const most = encoderMost( state );
    const refused = encoder.refused && ! receiving ? refusedText( encoder.refused, most ) : '';
    const quality = RESOLUTIONS.indexOf( state.sendQuality ) > RESOLUTIONS.indexOf( most ) ? most : state.sendQuality;
    const detail = detailOf( state );
    const size = biggest( quality, true );
    const bitrate = whole( kbpsOf( quality, detail ) );

    const newKey = props.starting ? null : (
        <button type="button" className="wplus-live-stream-encoder__link" onClick={ async () => {
            const yes = await confirm( {
                title: __( 'Make a new key?', 'wordplus-live-stream' ),
                message: rtmp
                    ? __( 'Your app stops streaming until it has the new one. Do this if someone who should not have seen the key saw it.', 'wordplus-live-stream' )
                    : __( 'OBS stops streaming until it has the new one. Do this if someone who should not have seen the key saw it.', 'wordplus-live-stream' ),
                confirm: __( 'Make a new key', 'wordplus-live-stream' ),
                danger: true
            } );
            if( yes ) void props.run( () => client.useEncoder( true ) );
        } }>{ __( 'New key', 'wordplus-live-stream' ) }</button>
    );

    const steps = (
        <ol className="wplus-live-stream-encoder__steps">
            { encoder.rtmp !== undefined && before && (
                <li>
                    <h4 id={ id + 'way' }>{ __( 'Choose how to connect', 'wordplus-live-stream' ) }</h4>
                    <WayChoice rtmp={ rtmp } labelledBy={ id + 'way' } />
                    { rtmp && <RtmpPrice perMinute={ state.you?.cost ? state.usage?.rtmp_per_minute?.[ quality === '720p' ? '1080p' : quality ] : undefined } quality={ qualityName( quality ) } /> }
                </li>
            ) }
            <li>
                <h4>{ rtmp ? __( 'Connect your app', 'wordplus-live-stream' ) : __( 'Connect OBS', 'wordplus-live-stream' ) }</h4>
                { rtmp && encoder.rtmp ? <RtmpFields server={ encoder.rtmp } streamKey={ encoder.key } newKey={ newKey } /> : <>
                    <p>{ __( 'In OBS, open Settings → Stream and choose WHIP as the service.', 'wordplus-live-stream' ) }</p>
                    <CopyField label={ __( 'Server', 'wordplus-live-stream' ) } value={ encoder.url } />
                    <CopyField label={ __( 'Bearer token', 'wordplus-live-stream' ) } value={ encoder.key } secret action={ newKey } />
                </> }
            </li>
            <li>
                <h4>{ __( 'Check the settings', 'wordplus-live-stream' ) }</h4>
                { /* What it is to send, chosen before going live: the list follows it. */ }
                { before && (
                    <p className="wplus-live-stream-encoder__chosen">
                        <span>{ sprintf(
                            _x( 'For %1$s in %2$s detail', 'the resolution a stream goes out in (1080p), its detail (Standard)', 'wordplus-live-stream' ),
                            qualityName( quality ),
                            detail === 'high' ? _x( 'High', 'the detail a stream is sent in', 'wordplus-live-stream' ) : _x( 'Standard', 'the detail a stream is sent in', 'wordplus-live-stream' )
                        ) }</span>
                        <button type="button" className="wplus-live-stream-encoder__link" aria-expanded={ choosing } onClick={ () => setChoosing( ! choosing ) }>{ choosing ? __( 'Done', 'wordplus-live-stream' ) : _x( 'Change', 'the quality a stream goes out in', 'wordplus-live-stream' ) }</button>
                    </p>
                ) }
                { before && choosing && <div className="wplus-live-stream-setup"><QualityChoice obs /></div> }
                <SettingsList groups={ rtmp ? rtmpSettings( size, bitrate ) : obsSettings( size, bitrate ) } />
                { ! rtmp && (
                    <details className="wplus-live-stream-encoder__more">
                        <summary>{ __( 'Why these settings, and what to do without Total Layers', 'wordplus-live-stream' ) }</summary>
                        <p>{ __( 'In the same window, set Total Layers to 3 if your OBS has it (version 32.1 or newer). OBS then also sends smaller copies of the picture, so viewers on slow connections keep watching smoothly.', 'wordplus-live-stream' ) }</p>
                        <p>{ encoderSize( quality ) }</p>
                        <p>{ encoderBitrate( quality, detail ) }</p>
                        <p>{ __( 'These settings are a starting point. Try them on your own stream and connection: watch it from another device, and change the bitrate, Total Layers or the preset until it plays smoothly.', 'wordplus-live-stream' ) }</p>
                    </details>
                ) }
            </li>
            { ! receiving && (
                <li>
                    <h4>{ __( 'Start streaming', 'wordplus-live-stream' ) }</h4>
                    <p>{ live
                        ? __( 'Start streaming in the app, and its picture is back for everyone within seconds.', 'wordplus-live-stream' )
                        : __( 'Start streaming in the app. Its picture shows above within about 15 seconds, and only you see it until you press Go live.', 'wordplus-live-stream' ) }</p>
                    <p className="wplus-live-stream-encoder__status" role="status">{ waitingFor( rtmp, encoder.coming ) }</p>
                </li>
            ) }
        </ol>
    );

    return (
        <div className="wplus-live-stream-encoder">
            { receiving && <div className="wplus-live-stream-encoder__head">
                <p className="wplus-live-stream-encoder__status wplus-live-stream-encoder__status--on" role="status">{ rtmp ? __( 'Your app is connected', 'wordplus-live-stream' ) : __( 'OBS is connected', 'wordplus-live-stream' ) }</p>
                { stats && stats.height > 0 && <span className="wplus-live-stream-studio__numbers">{ encoderText( stats ) }</span> }
                { before && ! props.over && <p className="wplus-live-stream-encoder__hint">{ __( 'Only you see it. Press Go live when you are ready.', 'wordplus-live-stream' ) }</p> }
            </div> }
            { /* What is wrong with the picture as it arrives, right under what arrives: the steps below fill a window,
                 and a line under them is out of sight of a host who is live. */ }
            { refused && <p className="wplus-live-stream-controls__error" role="alert">{ refused }</p> }
            { slow !== null && ! rtmp && (
                <p className="wplus-live-stream-controls__error" role="status">
                    { sprintf(
                        _x( 'OBS sends %s frames a second, fewer than it should, and viewers see the picture stutter. In OBS, set Max B-frames to 0 under Settings → Output → Streaming, in the Advanced output mode, since browsers skip B-frames. If it is 0 already, the encoder cannot keep up: choose a faster preset or fewer Total Layers.', 'frames a second arriving from OBS (22)', 'wordplus-live-stream' ),
                        String( slow )
                    ) }
                </p>
            ) }
            { keyframes !== null && ! rtmp && (
                <p className="wplus-live-stream-controls__error" role="status">
                    { sprintf(
                        _x( 'OBS sends a keyframe every %s seconds, so viewers wait up to that long for the picture as they come in and when they come back to the page. In OBS, choose the Advanced output mode in Settings → Output and set Keyframe Interval to 1 s under Streaming.', 'seconds between the keyframes OBS sends (8)', 'wordplus-live-stream' ),
                        String( keyframes )
                    ) }
                </p>
            ) }
            { stats && stats.height > 0 && stats.layers === 1 && ! rtmp && (
                <p className="wplus-live-stream-controls__error" role="status">
                    { __( 'OBS sends the picture in one size, so every viewer gets all of it, whatever their connection. In OBS, set Total Layers to 3 in Settings → Stream if your OBS has it (version 32.1 or newer), and it also sends smaller copies for viewers on slow connections. Without Total Layers, set Output (Scaled) Resolution in Settings → Video to 720p at most.', 'wordplus-live-stream' ) }
                </p>
            ) }
            { props.over && sent && (
                <p className="wplus-live-stream-controls__error" role="alert">
                    { /* The biggest it may send (useStudio's encoderOver, mostSent()). */ }
                    { rtmp ? sprintf(
                        _x( 'Your app sends %1$s, more than the %2$s this stream takes. Set its resolution to %3$s.', 'the picture the app sends (3840×2160), the best quality the stream takes (1440p), the size to set (2560×1440)', 'wordplus-live-stream' ),
                        sent.width + '×' + sent.height,
                        qualityName( mostSent( state, stats! ) ),
                        biggest( mostSent( state, stats! ), sent.width >= sent.height )
                    ) : sprintf(
                        _x( 'OBS sends %1$s, more than the %2$s a stream takes from OBS. In OBS, set Settings → Video → Output (Scaled) Resolution to %3$s.', 'the picture OBS sends (2560×1440), the best quality a stream takes from OBS (1080p), the size to set (1920×1080)', 'wordplus-live-stream' ),
                        sent.width + '×' + sent.height,
                        qualityName( mostSent( state, stats! ) ),
                        biggest( mostSent( state, stats! ), sent.width >= sent.height )
                    ) }
                </p>
            ) }
            { receiving && (
                <button type="button" className="wplus-live-stream-encoder__fold" aria-expanded={ open } onClick={ () => setUnfolded( ! open ) }>
                    { __( 'Connection and settings', 'wordplus-live-stream' ) }
                    <Icon name="chevron-down" />
                </button>
            ) }
            { open && steps }
            { /* For its viewers, whatever the picture comes from: not a step of connecting. */ }
            { before && setDelay && <div className="wplus-live-stream-setup"><DelayChoice /></div> }
        </div>
    );
}

// Before anything is on: the camera here, or OBS, the way to go live, which the studio's picture points to.
function Sources( props : { busy : boolean, run : ( work : () => Promise<Result> ) => Promise<void>, again : boolean } ){
    const client = useClient();
    const state = useStream();

    return (
        <div className="wplus-live-stream-sources" role="group" aria-labelledby="wplus-live-stream-sources-title">
            <h4 id="wplus-live-stream-sources-title" className="wplus-live-stream-sources__title">
                { props.again ? __( 'Go live again', 'wordplus-live-stream' ) : __( 'How do you want to go live?', 'wordplus-live-stream' ) }
            </h4>
            <button type="button" className="wplus-live-stream-source" disabled={ props.busy } onClick={ () => props.run( () => client.startPreview() ) }>
                <span className="wplus-live-stream-source__icon"><Icon name="camera" /></span>
                <span className="wplus-live-stream-source__text">
                    <strong>{ __( 'Turn on camera and microphone', 'wordplus-live-stream' ) }</strong>
                    <span>{ __( 'Go live from this browser, and share your screen.', 'wordplus-live-stream' ) }</span>
                </span>
            </button>
            { /* The screen alone, the camera beside it later if wanted; only where the browser can share one. A
                closed picker is no error. */ }
            { state.canShareScreen && (
                <button type="button" className="wplus-live-stream-source" disabled={ props.busy } onClick={ () => props.run( async () => { await client.setScreenShare( true ); } ) }>
                    <span className="wplus-live-stream-source__icon"><Icon name="screen" /></span>
                    <span className="wplus-live-stream-source__text">
                        <strong>{ __( 'Share your screen', 'wordplus-live-stream' ) }</strong>
                        <span>{ __( 'Slides, a demo or a video, with its sound. Turn the camera on beside it if you like.', 'wordplus-live-stream' ) }</span>
                    </span>
                </button>
            ) }
            { /* OBS sends to the cloud: none before the site is connected. */ }
            { state.status !== 'unconnected' && (
                <button type="button" className="wplus-live-stream-source" disabled={ props.busy || state.status !== 'ready' } onClick={ () => props.run( () => client.useEncoder() ) }>
                    <span className="wplus-live-stream-source__icon"><Icon name="broadcast" /></span>
                    <span className="wplus-live-stream-source__text">
                        <strong>{ __( 'Stream from OBS or another app', 'wordplus-live-stream' ) }</strong>
                        <span>{ __( 'With its scenes, overlays and several cameras.', 'wordplus-live-stream' ) }</span>
                    </span>
                </button>
            ) }
        </div>
    );
}

// How long the cloud keeps a live stream whose encoder left its room, before it ends it.
const ENCODER_GRACE_MS = 5 * 60 * 1000;

// A live stream's encoder gone from its room (the stream's `encoder_lost_at`): when it stopped, and when the stream
// ends by itself unless it comes back, which takes this away. Or, where the cloud took it off the air for a larger picture
// than it takes from OBS (`encoder_over`), its size and what to set: a host who was live alone on OBS sees no other reason.
export function EncoderLost(){
    const state = useStream();
    const rtmp = useRtmpApp( state );
    const lost = state.stream?.state === 'live' ? state.stream.encoder_lost_at ?? null : null;
    if( ! lost ) return null;

    const over = state.stream?.encoder_over;
    if( over ) return (
        <p className="wplus-live-stream-controls__error" role="alert">
            { rtmp ? sprintf(
                _x( 'Your app sends %1$s, more than this stream takes, so viewers do not see it. Stop streaming in your app, set its resolution to %2$s and start again, or the stream ends by itself at %3$s.', 'the picture the app sends (1920×1080), the size to set (1280×720), a time of day', 'wordplus-live-stream' ),
                over.width + '×' + over.height,
                biggest( encoderMost( state ), over.width >= over.height ),
                timeOfDay( lost + ENCODER_GRACE_MS )
            ) : sprintf(
                _x( 'OBS sends %1$s, more than the %2$s a stream takes from OBS, so viewers do not see it. Stop streaming in OBS, set Settings → Video → Output (Scaled) Resolution to %3$s and start again, or the stream ends by itself at %4$s.', 'the picture OBS sends (2560×1440), the best quality a stream takes from OBS (1080p), the size to set (1920×1080) and a time of day', 'wordplus-live-stream' ),
                over.width + '×' + over.height,
                qualityName( encoderMost( state ) ),
                biggest( encoderMost( state ), over.width >= over.height ),
                timeOfDay( lost + ENCODER_GRACE_MS )
            ) }
        </p>
    );

    return (
        <p className="wplus-live-stream-controls__error" role="status">
            { rtmp
                ? sprintf( _x( 'Your app stopped sending at %1$s. Unless it comes back, the stream ends by itself at %2$s.', 'two times of day', 'wordplus-live-stream' ), timeOfDay( lost ), timeOfDay( lost + ENCODER_GRACE_MS ) )
                : sprintf( _x( 'OBS stopped sending at %1$s. Unless it comes back, the stream ends by itself at %2$s.', 'two times of day', 'wordplus-live-stream' ), timeOfDay( lost ), timeOfDay( lost + ENCODER_GRACE_MS ) ) }
        </p>
    );
}

// The stream this page took live, summed up once it has ended (the studio's picture says that it has). `messages`:
// false where its chat is somewhere else (a Better Messages room), whose messages it doesn't count.
export function Summary( props : { messages? : boolean } ){
    const state = useStream();
    const stream = state.stream;
    const ran = stream?.started_at && stream.ended_at ? stream.ended_at - stream.started_at : 0;
    const { tally } = state;
    // For a host the site tells what streams cost: the credits it took.
    const taken = takenBy( state );

    const figures : Array<[ string, string ]> = [
        [ clock( ran ), __( 'On air', 'wordplus-live-stream' ) ],
        [ count( tally.peak ), _nx( 'Watching at the peak', 'Watching at the peak', tally.peak, 'the most viewers at once', 'wordplus-live-stream' ) ],
        ...( props.messages === false ? [] : [ [ count( tally.messages ), _nx( 'Message', 'Messages', tally.messages, 'chat messages during the stream', 'wordplus-live-stream' ) ] as [ string, string ] ] ),
        [ count( tally.reactions ), _nx( 'Reaction', 'Reactions', tally.reactions, 'reactions during the stream', 'wordplus-live-stream' ) ],
        ...( taken ? [ [ taken.credits, __( 'Credits taken', 'wordplus-live-stream' ) + ( taken.price && ' · ' + taken.price ) ] as [ string, string ] ] : [] )
    ];

    return (
        <div className="wplus-live-stream-summary">
            <h4 className="wplus-live-stream-summary__title">{ __( 'Your last stream', 'wordplus-live-stream' ) }</h4>
            <dl className="wplus-live-stream-summary__figures">
                { figures.map( ( [ value, label ], i ) => (
                    <div key={ i } className="wplus-live-stream-summary__figure">
                        <dt>{ label }</dt>
                        <dd>{ value }</dd>
                    </div>
                ) ) }
            </dl>
        </div>
    );
}

// What everyone sees on stage: the host's choice, for all of them at once.
function LayoutMenu(){
    const client = useClient();
    const state = useStream();
    const { layout, tiles } = state;
    const rtmp = useRtmpApp( state );
    const choose = ( mode : 'grid' | 'speaker' | 'spotlight', close : () => void, identity? : string ) => {
        close();
        void client.setLayout( mode, identity );
    };

    return (
        <MenuButton icon={ layout.mode === 'spotlight' ? 'spotlight' : 'grid' } label={ __( 'Layout', 'wordplus-live-stream' ) } className="wplus-live-stream-studio__tool" placement="up" align="start">
            { ( close ) => (
                <>
                    <MenuHeading>{ __( 'What everyone sees', 'wordplus-live-stream' ) }</MenuHeading>
                    <MenuChoice checked={ layout.mode === 'grid' } onSelect={ () => choose( 'grid', close ) }>{ __( 'Everyone in a grid', 'wordplus-live-stream' ) }</MenuChoice>
                    <MenuChoice checked={ layout.mode === 'speaker' } onSelect={ () => choose( 'speaker', close ) }>{ __( 'The one speaking, large', 'wordplus-live-stream' ) }</MenuChoice>
                    <MenuHeading>{ __( 'One person alone', 'wordplus-live-stream' ) }</MenuHeading>
                    { tiles.map( ( t ) => (
                        <MenuChoice key={ t.identity } checked={ layout.mode === 'spotlight' && layout.identity === t.identity } onSelect={ () => choose( 'spotlight', close, t.identity ) }>
                            { t.encoder ? rtmp ? __( 'Your app', 'wordplus-live-stream' ) : __( 'OBS', 'wordplus-live-stream' ) : t.name }
                        </MenuChoice>
                    ) ) }
                </>
            ) }
        </MenuButton>
    );
}

// Only while live: viewers raise hands only then, so any listed before are left from another time. `empty` shows
// in their place when there are none.
export function Guests( props : { empty? : ReactNode } ){
    const client = useClient();
    const state = useStream();
    const now = useNow( 30000 );
    const guests = state.tiles.filter( ( tile ) => tile.role === 'guest' );

    if( state.stream?.state !== 'live' || ( state.hands.length === 0 && guests.length === 0 ) ) return props.empty ?? null;

    const initials = ( name : string ) => name.split( /\s+/ ).filter( Boolean ).slice( 0, 2 ).map( ( w ) => w[0]?.toUpperCase() ).join( '' ) || '?';

    return (
        <div className="wplus-live-stream-queue">
            { guests.length > 0 && (
                <>
                    <h4 className="wplus-live-stream-queue__title">{ __( 'On stage', 'wordplus-live-stream' ) }</h4>
                    <ul>
                        { guests.map( ( g ) => (
                            <li key={ g.identity }>
                                <span className="wplus-live-stream-queue__face" aria-hidden="true">{ initials( g.name ) }</span>
                                <span className="wplus-live-stream-queue__name">
                                    { g.name }
                                    { g.micMuted && <span className="wplus-live-stream-queue__note"><Icon name="mic-off" />{ __( 'Microphone off', 'wordplus-live-stream' ) }</span> }
                                </span>
                                { ! g.micMuted && (
                                    <button type="button" className="wplus-live-stream-button wplus-live-stream-button--small" onClick={ () => void client.muteGuest( g.identity ) }>
                                        <Icon name="mic-off" />
                                        { __( 'Mute', 'wordplus-live-stream' ) }
                                    </button>
                                ) }
                                <button type="button" className="wplus-live-stream-button wplus-live-stream-button--small" onClick={ () => void client.unstage( g.identity ) }>{ __( 'Remove from stage', 'wordplus-live-stream' ) }</button>
                            </li>
                        ) ) }
                    </ul>
                </>
            ) }
            { state.hands.length > 0 && (
                <>
                    <h4 className="wplus-live-stream-queue__title">
                        { __( 'Asking to join', 'wordplus-live-stream' ) }
                        <span className="wplus-live-stream-queue__count">{ count( state.hands.length ) }</span>
                    </h4>
                    <ul>
                        { state.hands.map( ( h ) => (
                            <li key={ h.identity }>
                                <span className="wplus-live-stream-queue__face" aria-hidden="true">{ initials( h.name ) }</span>
                                <span className="wplus-live-stream-queue__name">
                                    { h.name }
                                    <span className="wplus-live-stream-queue__note">{ sprintf( _x( 'asked %s', 'a time, as "2 minutes ago"', 'wordplus-live-stream' ), relative( h.at, now ) ) }</span>
                                </span>
                                <button type="button" className="wplus-live-stream-button wplus-live-stream-button--small wplus-live-stream-button--primary" onClick={ () => void client.invite( h.identity ) }>{ __( 'Invite', 'wordplus-live-stream' ) }</button>
                            </li>
                        ) ) }
                    </ul>
                </>
            ) }
        </div>
    );
}

export type StudioControls = ReturnType<typeof useStudio>;

// What the studio knows and does, for its card under the picture (Studio) and for the admin studio (screen.tsx).
export function useStudio(){
    const client = useClient();
    const state = useStream();
    const player = usePlayer();
    const confirm = useConfirm();
    const [ busy, setBusy ] = useState( false );
    const [ error, setError ] = useState( '' );
    const [ countdownOn, setCountdownOn ] = useState( () => readPref( 'countdown', true, isBoolean ) );
    const [ summary, setSummary ] = useState( false );
    const counting = useRef<ReturnType<typeof setInterval> | null>( null );
    // From Go live's press, through its 3, 2, 1, until going live is done or the countdown is cancelled: no other source
    // is offered meanwhile, so nothing switches mid-start: a source chosen during the countdown broke the stream (the
    // engine refuses it too, its `switching`).
    const [ starting, setStarting ] = useState( false );

    const live = state.stream?.state === 'live';
    const ended = state.stream?.state === 'ended';
    // A screen shared before going live counts as the camera does: there is something to go live with.
    const previewing = state.devices.camera || state.devices.microphone || state.screenSharing;
    const fromEncoder = state.encoder !== null;
    const encoderReady = state.tiles.some( ( t ) => t.encoder && t.camera );
    // Live from OBS that another window of the host's chose: this one offers no camera of its own into it.
    const encoderLive = live && ! fromEncoder && state.tiles.some( ( t ) => t.encoder );
    // The camera and microphone's buttons: while previewing, and all the time live, both off included; never into a
    // stream going out from OBS.
    const devicesOpen = ( previewing || live || testRunning( state ) !== null ) && ! fromEncoder && ! encoderLive;
    const devices = useDevices( client, previewing );
    // How the picture goes out while live: the camera's or screen's as sent, or OBS's as it arrives, which shows
    // before going live too.
    const sending = useStats( () => fromEncoder ? client.encoderStats() : client.sendingStats(), live || ( fromEncoder && encoderReady ) );
    useEncoderWay( client );
    // OBS sending a bigger picture than this host may send (mostSent()): it doesn't go live so.
    const encoderOver = fromEncoder && sending !== null && sideOf( encoderSent( sending ) ) > QUALITY_SIDE[ mostSent( state, sending ) ] * SIDE_OVER;
    const microphone = devicesOpen && state.devices.microphone ? client.localMedia?.( 'audio' ) ?? null : null;
    const camera = devicesOpen && state.devices.camera ? client.localMedia?.( 'video' ) ?? null : null;
    const coarse = typeof window !== 'undefined' && Boolean( window.matchMedia?.( '(pointer: coarse)' ).matches );

    // While this page sends the stream (sendsHere): leaving takes it off. Not in a settings page's preview, which is no
    // stream, nor on the stream's page while the host's studio sends it (`elsewhere`).
    const sends = sendsHere( state );
    useWakeLock( live && ! player.preview );
    useLeaveWarning( sends && ! player.preview );
    // A stream that records every time it goes live starts its recording from the page that took it live.
    useAutoRecord( sends && ! player.preview );
    // The host's background and AI noise removal, on what this window sends, before going live too (effects.tsx), and
    // whether the bar's Effects has them open while live.
    const effects = useStudioEffects( client, { sends: devicesOpen && ! player.preview, camera: state.devices.camera, microphone: state.devices.microphone, originalSound: state.originalSound } );
    const [ effectsOpen, setEffectsOpen ] = useState( false );

    // The devices, quality and sound chosen here before, for the next preview: Full HD Standard where it may be sent,
    // until another resolution or detail is chosen, and within what this host may choose (the engine's setSendQuality
    // and setSendDetail). Nothing above Full HD to an engine before it.
    useEffect( () => {
        const cameraId = readPref( 'camera', '', isString );
        const microphoneId = readPref( 'microphone', '', isString );
        if( cameraId ) void client.useDevice?.( 'camera', cameraId );
        if( microphoneId ) void client.useDevice?.( 'microphone', microphoneId );
        const quality = readPref( 'send-quality', '1080p', oneOf<Resolution>( '720p', '1080p', '1440p', '2160p' ) );
        const tiers = typeof client.setSendDetail === 'function';
        if( tiers ) void client.setSendDetail( readPref( 'send-detail', 'standard', oneOf<Detail>( 'standard', 'high' ) ) );
        void client.setSendQuality?.( quality !== '720p' && ! tiers ? '1080p' : quality );
        // Before original sound, so a microphone opened for it opens once, in the channels chosen.
        const stereo = readPref( 'music-stereo', true, isBoolean );
        const red = readPref( 'music-red', true, isBoolean );
        if( ! stereo || ! red ) void client.setMusicSound?.( { stereo, red } );
        if( readPref( 'original-sound', false, isBoolean ) ) void client.setOriginalSound?.( true );
    }, [ client ] );

    // A summary once a stream this page took live has ended.
    const wasLive = useRef( live );
    useEffect( () => {
        if( live ) wasLive.current = true;
        if( ended && wasLive.current ){
            wasLive.current = false;
            setSummary( true );
        }
    }, [ live, ended ] );

    useEffect( () => () => {
        if( counting.current ) clearInterval( counting.current );
    }, [] );

    const run = useCallback( async ( work : () => Promise<Result> ) => {
        setBusy( true );
        setError( '' );
        try {
            const result = await work();
            if( result && ! result.ok ) setError( errorText( result.error ?? '-', __( 'Something went wrong', 'wordplus-live-stream' ) ) );
        } catch ( e ) {
            setError( errorText( 'devices' ) );
        } finally {
            setBusy( false );
        }
    }, [] );

    const toggle = useCallback( ( device : 'camera' | 'microphone' ) => {
        const on = ! state.devices[ device ];
        void run( () => device === 'camera' ? client.setCamera( on ) : client.setMicrophone( on ) );
    }, [ client, run, state.devices ] );

    useDeviceKeys( devicesOpen && ! player.preview, toggle );

    const choose = ( kind : 'camera' | 'microphone', id : string ) => {
        writePref( kind, id );
        void run( async () => ( await client.useDevice( kind, id ) ) ? undefined : { ok: false, error: 'devices' } );
    };

    // Original sound, for music, kept for the next stream; a microphone that cannot be opened so says so.
    const chooseSound = ( on : boolean ) => {
        writePref( 'original-sound', on );
        void run( async () => ( await client.setOriginalSound( on ) ) === on ? undefined : { ok: false, error: 'devices' } );
    };

    // How music goes, from the setup or the bar while live: kept as the engine answers it is in effect, and said where
    // a sound could not be opened or sent again with it (the choice before then stays).
    const chooseMusic = ( choice : Partial<MusicChosen> ) => {
        void run( async () => {
            const asked = { stereo: choice.stereo ?? state.musicStereo, red: choice.red ?? state.musicRed };
            // An engine before 1.0.124 answers nothing: what was asked then holds.
            const now = ( await client.setMusicSound( choice ) ) ?? asked;
            writePref( 'music-stereo', now.stereo );
            writePref( 'music-red', now.red );
            return now.stereo === asked.stereo && now.red === asked.red ? undefined : { ok: false, error: 'devices' };
        } );
    };

    // Going live once the effects chosen are on, so the stream goes out with them from its first frame and the camera's
    // check measures the picture as it goes out. Waiting for them, the bar says so (`preparing`) and offers Cancel: the
    // first background on a computer takes 7 s or more as its GPU programs compile, the page frozen most of it, and a
    // disabled Go live under "Not live" looked broken. A background that could not start, or that this device cannot
    // run, keeps the stream from going out with the camera bare: the host chose it to hide what is behind them, and
    // only None from them sends the camera as it is.
    const [ preparing, setPreparing ] = useState( false );
    const stopPreparing = useRef<( () => void ) | null>( null );
    const start = async () : Promise<Result> => {
        const waiting = effects.ready();
        if( waiting ){
            setPreparing( true );
            const cancelled = await Promise.race( [
                waiting.then( () => false ),
                new Promise<boolean>( ( resolve ) => { stopPreparing.current = () => resolve( true ); } )
            ] );
            stopPreparing.current = null;
            setPreparing( false );
            if( cancelled ) return;
        }
        if( effects.bare() ) return { ok: false, error: 'background' };
        return client.goLive();
    };
    const cancelPreparing = () => stopPreparing.current?.();

    // Going live, `starting` until it is done, live or refused.
    const goNow = () => void run( async () => {
        try {
            return await start();
        } finally {
            setStarting( false );
        }
    } );

    const goLive = () => {
        setStarting( true );
        if( ! countdownOn ){
            goNow();
            return;
        }

        let n = 3;
        player.setCountdown( n );
        counting.current = setInterval( () => {
            n -= 1;
            if( n > 0 ){
                player.setCountdown( n );
                return;
            }
            if( counting.current ) clearInterval( counting.current );
            counting.current = null;
            player.setCountdown( null );
            goNow();
        }, 1000 );
    };

    const cancelCountdown = () => {
        if( counting.current ) clearInterval( counting.current );
        counting.current = null;
        player.setCountdown( null );
        setStarting( false );
    };

    const end = async () => {
        const yes = await confirm( {
            title: __( 'End the stream for everyone?', 'wordplus-live-stream' ),
            message: __( 'Everyone watching sees that it has ended. You can go live again on this page later.', 'wordplus-live-stream' ),
            confirm: __( 'End for everyone', 'wordplus-live-stream' ),
            danger: true
        } );
        if( yes ) void run( () => client.end() );
    };

    // Live from another window of the host's own, the admin studio beside the stream's page: this one shows it as
    // everyone sees it, and can end it.
    const elsewhere = live && state.elsewhere && ! sends;

    return {
        client, state, player, live, ended, previewing, fromEncoder, encoderReady, encoderOver, devicesOpen, devices, sending, microphone, camera, coarse,
        busy, error, countdownOn, setCountdownOn, summary, run, toggle, choose, chooseSound, chooseMusic, goLive, cancelCountdown, end, elsewhere,
        effects, effectsOpen, setEffectsOpen, starting, encoderLive, preparing, cancelPreparing
    };
}

// What the studio shows for the moment: the source to choose, the devices to set up, OBS's panel, the end's summary,
// or that it is live from another window. While a test stream runs, the way to watch it over the setup (test-stream.tsx):
// on `watchUrl`, the stream's page ('' for none yet), or the page the player is on.
export function StudioBody( props : { studio : StudioControls, watchUrl? : string } ){
    const { client, state, player, live, ended, previewing, fromEncoder, encoderOver, devices, sending, microphone, camera, coarse, busy, countdownOn,
        setCountdownOn, summary, run, choose, chooseSound, chooseMusic, elsewhere, effects, effectsOpen, devicesOpen, starting } = props.studio;
    let body : ReactNode = null;

    if( elsewhere ){
        body = (
            <p className="wplus-live-stream-studio__elsewhere" role="status">
                <Icon name="broadcast" />
                { __( 'You are live from another window. Your camera and microphone go out from there, and this one shows the stream as everyone sees it.', 'wordplus-live-stream' ) }
            </p>
        );
    } else if( fromEncoder ){
        body = <EncoderPanel stats={ sending } over={ encoderOver } run={ run } starting={ starting } />;
    } else if( ! previewing && ! live ){
        // and under them, where the page has a recording of the stream, the way to watch it
        body = (
            <>
                <Sources busy={ busy } run={ run } again={ ended } />
                <ReplayButton look="studio" />
            </>
        );
    } else if( ! live ){
        body = (
            <div className="wplus-live-stream-setup">
                <p className="wplus-live-stream-controls__hint">{ __( 'Preview: only you can see this', 'wordplus-live-stream' ) }</p>
                <DeviceSelect label={ __( 'Video', 'wordplus-live-stream' ) } kind="camera" devices={ devices.cameras } value={ deviceOf( camera ) } onChange={ ( id ) => choose( 'camera', id ) }>
                    { coarse && state.devices.camera && (
                        <button type="button" className="wplus-live-stream-button" onClick={ () => void client.flipCamera() } aria-label={ __( 'Switch camera', 'wordplus-live-stream' ) } data-wplus-live-stream-tip={ __( 'Switch camera', 'wordplus-live-stream' ) }><Icon name="flip-camera" /></button>
                    ) }
                </DeviceSelect>
                { /* What goes with the picture under Video, what goes with the sound under Sound. */ }
                <BackgroundRow effects={ effects } camera={ state.devices.camera } />
                <DeviceSelect label={ _x( 'Sound', 'how the microphone is sent, in the studio', 'wordplus-live-stream' ) } kind="microphone" devices={ devices.microphones } value={ deviceOf( microphone ) } onChange={ ( id ) => choose( 'microphone', id ) }>
                    <MicLevel track={ microphone } />
                </DeviceSelect>
                <SoundChoice original={ state.originalSound } onChoose={ chooseSound } />
                <MusicChoice onChoose={ chooseMusic } />
                <NoiseRow effects={ effects } microphone={ state.devices.microphone } original={ state.originalSound } />
                { typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype && (
                    <DeviceSelect label={ __( 'Speakers', 'wordplus-live-stream' ) } kind="speaker" devices={ devices.speakers } value={ player.speaker } onChange={ player.setSpeaker } />
                ) }
                <QualityChoice />
                <DelayChoice />
                <div className="wplus-live-stream-setup__row">
                    <span className="wplus-live-stream-setup__label">{ __( 'Countdown', 'wordplus-live-stream' ) }</span>
                    <div className="wplus-live-stream-setup__field">
                        <label className="wplus-live-stream-switch">
                            <input type="checkbox" role="switch" checked={ countdownOn } onChange={ ( e ) => { setCountdownOn( e.target.checked ); writePref( 'countdown', e.target.checked ); } } />
                            <span className="wplus-live-stream-switch__track" aria-hidden="true" />
                            { __( 'Count down 3, 2, 1 before going live', 'wordplus-live-stream' ) }
                        </label>
                    </div>
                </div>
                <RecordSetting />
            </div>
        );
    } else if( effectsOpen && devicesOpen && ! player.preview ){
        // Live, the bar's Effects open: the background and AI noise removal, which go out at once.
        body = <EffectRows effects={ effects } camera={ state.devices.camera } microphone={ state.devices.microphone } original={ state.originalSound } />;
    }

    // A test stream running: the way to watch it, over the setup while anything is on (with everything off, alone).
    if( testRunning( state ) && ! live ) body = <><TestPanel url={ props.watchUrl ?? pageUrl( player.url ) } />{ previewing ? body : null }</>;

    // Once a stream this page took live has ended, its figures above what comes next; once a test has, how long it ran.
    // Above all, a recording on this computer being saved, or saved.
    if( summary && ended && ! elsewhere ) return <><LocalRecordingNote /><Summary />{ body }</>;
    return <><LocalRecordingNote />{ testEnded( state ) && ! previewing ? <><TestSummary />{ body }</> : body }</>;
}

// What going live waits for, in the bar: the background, AI noise removal, both, or an effect being changed.
export function preparingText( loading : { camera : boolean, noise : boolean } ) : string {
    if( loading.camera && loading.noise ) return __( 'Preparing your background and AI noise removal…', 'wordplus-live-stream' );
    if( loading.camera ) return __( 'Preparing your background…', 'wordplus-live-stream' );
    if( loading.noise ) return __( 'Preparing AI noise removal…', 'wordplus-live-stream' );
    return __( 'Preparing to go live…', 'wordplus-live-stream' );
}

// One bar of controls: the devices, the screen, the layout, OBS, and going live or ending. Live from another
// window, only what this one may do without sending: the layout, and ending. A stream keeps the source it goes live with:
// from Go live's press (`starting`, its 3, 2, 1 included) and while live, neither OBS nor the camera's way back is
// offered, nor the camera and screen into a stream going out from OBS (`encoderLive`).
export function StudioBar( props : { studio : StudioControls } ){
    const { client, state, player, live, previewing, fromEncoder, encoderReady, encoderOver, devicesOpen, devices, microphone, camera, busy,
        run, toggle, choose, chooseSound, chooseMusic, goLive, cancelCountdown, end, elsewhere, effects, effectsOpen, setEffectsOpen, starting, encoderLive, preparing, cancelPreparing } = props.studio;
    const countingDown = player.countdown !== null;
    const sends = ! elsewhere;
    // Set up before the site is connected to the cloud: everything but going live and OBS, and the way to connect it.
    const unconnected = state.status === 'unconnected';
    // A test stream running there, its bar kept with everything turned off too, for its end and the devices.
    const testing = testRunning( state ) !== null;

    if( ! ( previewing || live || fromEncoder || testing ) ) return null;

    return (
        <div className="wplus-live-stream-studio__bar">
            { devicesOpen && sends && (
                <>
                    <DeviceButton kind="microphone" on={ state.devices.microphone } devices={ devices.microphones } current={ deviceOf( microphone ) } level={ microphone } onToggle={ () => toggle( 'microphone' ) } onChoose={ ( id ) => choose( 'microphone', id ) }
                        original={ state.originalSound } onOriginal={ chooseSound } music={ musicShown( client, state ) ?? undefined } onMusic={ chooseMusic }
                        noise={ effects.noise && state.devices.microphone && ! state.originalSound } />
                    <DeviceButton kind="camera" on={ state.devices.camera } devices={ devices.cameras } current={ deviceOf( camera ) } onToggle={ () => toggle( 'camera' ) } onChoose={ ( id ) => choose( 'camera', id ) } />
                </>
            ) }
            { /* Its name as a tip too, for a narrow bar that shows only the icon, the same for sharing and stopping. */ }
            { ( previewing || live || testing ) && ! fromEncoder && ! encoderLive && sends && state.canShareScreen && (
                <button type="button" className={ 'wplus-live-stream-button' + ( state.screenSharing ? ' wplus-live-stream-button--on' : '' ) } aria-pressed={ state.screenSharing }
                    data-wplus-live-stream-tip={ state.screenSharing ? __( 'Stop sharing', 'wordplus-live-stream' ) : __( 'Share screen', 'wordplus-live-stream' ) } onClick={ () => void client.setScreenShare( ! state.screenSharing ) }>
                    <Icon name="screen" />
                    <span className="wplus-live-stream-label">{ state.screenSharing ? __( 'Stop sharing', 'wordplus-live-stream' ) : __( 'Share screen', 'wordplus-live-stream' ) }</span>
                </button>
            ) }
            { /* Live, the background and AI noise removal open under the bar, where the setup had them. */ }
            { live && devicesOpen && sends && ! player.preview && effectsShown( effects, state.devices.camera, state.devices.microphone ) && (
                <button type="button" className={ 'wplus-live-stream-button' + ( effectsOpen ? ' wplus-live-stream-button--on' : '' ) } aria-expanded={ effectsOpen }
                    data-wplus-live-stream-tip={ __( 'Background and noise removal', 'wordplus-live-stream' ) } onClick={ () => setEffectsOpen( ! effectsOpen ) }>
                    <Glyph name="sparkle" />
                    <span className="wplus-live-stream-label">{ __( 'Effects', 'wordplus-live-stream' ) }</span>
                </button>
            ) }
            { live && state.tiles.length > 1 && <LayoutMenu /> }
            { /* Record, from the window that sends the stream: on the site, on this computer, or where both can, the two in
                 its menu (capture.tsx). Screenshot is over the picture, beside its full screen. */ }
            { sends && <RecordControl /> }
            { /* No Stream from OBS while live from the browser, and so no More menu, which held it alone. */ }
            { ! live && fromEncoder && ! starting && (
                // Back to the camera's preview, on again ("its reverting me back to main menu, not to camera screen").
                <button type="button" className="wplus-live-stream-button" disabled={ busy } onClick={ () => {
                    client.leaveEncoder();
                    void run( () => client.startPreview() );
                } }>
                    <Icon name="camera" />
                    { __( 'Use the camera instead', 'wordplus-live-stream' ) }
                </button>
            ) }
            { ! live && devicesOpen && ! unconnected && ! starting && (
                <button type="button" className="wplus-live-stream-button wplus-live-stream-button--quiet" disabled={ busy || state.status !== 'ready' } onClick={ () => run( () => client.useEncoder() ) }>
                    <Icon name="broadcast" />
                    { __( 'Stream from OBS or another app', 'wordplus-live-stream' ) }
                </button>
            ) }

            { unconnected && testsRun( client, state ) ? (
                // A test stream the host alone watches, beside the way to connect the site.
                <TestControls studio={ props.studio } />
            ) : unconnected ? (
                player.connectUrl ? (
                    <a className="wplus-live-stream-button wplus-live-stream-button--primary wplus-live-stream-button--large wplus-live-stream-studio__go" href={ player.connectUrl }>
                        <Icon name="broadcast" />
                        { __( 'Connect to go live', 'wordplus-live-stream' ) }
                    </a>
                ) : (
                    <button type="button" className="wplus-live-stream-button wplus-live-stream-button--primary wplus-live-stream-button--large wplus-live-stream-studio__go" disabled data-wplus-live-stream-tip={ __( 'Going live needs the site connected to WordPlus Cloud.', 'wordplus-live-stream' ) }>
                        <Icon name="broadcast" />
                        { __( 'Go live', 'wordplus-live-stream' ) }
                    </button>
                )
            ) : live ? (
                <button type="button" className="wplus-live-stream-button wplus-live-stream-button--danger-solid wplus-live-stream-studio__go" disabled={ busy } onClick={ () => void end() }>
                    <Icon name="stop" />
                    { __( 'End stream', 'wordplus-live-stream' ) }
                </button>
            ) : countingDown ? (
                <button type="button" className="wplus-live-stream-button wplus-live-stream-studio__go" onClick={ cancelCountdown }>{ __( 'Cancel', 'wordplus-live-stream' ) }</button>
            ) : preparing ? (
                // Go live waiting for the background or the noise removal to be on: what it waits for, its spinner turning
                // even while the page is busy (a transform), and the way to stop going live.
                <>
                    <button type="button" className="wplus-live-stream-button wplus-live-stream-studio__go" onClick={ cancelPreparing }>{ __( 'Cancel', 'wordplus-live-stream' ) }</button>
                    <span className="wplus-live-stream-button wplus-live-stream-button--primary wplus-live-stream-button--large wplus-live-stream-studio__preparing" role="status">
                        <span className="wplus-live-stream-spinner wplus-live-stream-spinner--small" aria-hidden="true" />
                        { preparingText( effects.loading ) }
                    </span>
                </>
            ) : (
                <button type="button" className="wplus-live-stream-button wplus-live-stream-button--primary wplus-live-stream-button--large wplus-live-stream-studio__go" disabled={ busy || state.status !== 'ready' || ( fromEncoder && ( ! encoderReady || encoderOver ) ) } onClick={ goLive }>
                    <Icon name="broadcast" />
                    { __( 'Go live', 'wordplus-live-stream' ) }
                </button>
            ) }
        </div>
    );
}

// The studio as a card under the picture: what matters while live, the moment's body, the bar, and the guests. A
// host on a page with a studio of the site's (the WordPress plugin's) is offered it, with more room.
export function Studio(){
    const studio = useStudio();
    const { player, live, sending, error, state } = studio;

    return (
        <section className="wplus-live-stream-studio wplus-live-stream-controls--studio" aria-label={ __( 'Studio', 'wordplus-live-stream' ) }>
            <header className="wplus-live-stream-studio__head">
                <h3 className="wplus-live-stream-studio__title">{ live ? __( 'You are live', 'wordplus-live-stream' ) : testRunning( state ) ? __( 'Test stream', 'wordplus-live-stream' ) : __( 'Studio', 'wordplus-live-stream' ) }</h3>
                { live ? <StudioStatus stats={ sending } /> : <TestStatus /> }
                { player.studioUrl && ! player.preview && (
                    <a className="wplus-live-stream-studio__open" href={ player.studioUrl }>{ __( 'Open the full studio', 'wordplus-live-stream' ) }</a>
                ) }
            </header>

            <EncoderLost />
            <StudioBody studio={ studio } />
            <StudioBar studio={ studio } />

            { error && <p className="wplus-live-stream-controls__error" role="alert">{ error }</p> }

            <Guests />
        </section>
    );
}
