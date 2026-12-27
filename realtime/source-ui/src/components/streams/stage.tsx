import {createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject} from "react";
import {chosenMaxSide, type Corner, type LayerQuality, type Layout, type PictureLayer, type Tile, type VideoChoice} from "@wordplus/realtime-client/streams";
import {__, _nx, _x, sprintf} from "./i18n.ts";
import {useClient, useStream} from "./context.tsx";
import {clock, count} from "./format.ts";
import {Icon, type IconName} from "./icons.tsx";
import {writePref} from "./prefs.ts";
import {AudioTracks, startSound, VideoTrack} from "./media.tsx";
import {soundControls} from "./sound.ts";
import {MenuButton, MenuChoice, MenuHeading, MenuItem} from "./menu.tsx";
import {usePlayer, useNow} from "./player.tsx";
import {screenFor} from "./screens.tsx";
import {LOGO_INSET_MAX, LOGO_WIDTH, logoOf, safeImage} from "./appearance.ts";
import {StatsPanel} from "./stats.tsx";
import {offeredReactions, reactionIcon, rises} from "./reactions.ts";
import {EmojiPicker, useSharedPicker} from "./chat.tsx";
import {sharedPickers} from "../../inc/shared-page.ts";
import {EmojiGlyph} from "../helpers/emoji-glyph.tsx";
import {RecMark} from "./recording.tsx";
import {TestBadge, testRunning} from "./test-stream.tsx";
import {reactionName} from "./words.ts";
import {detailsHidden, inPlayer, ShareButton} from "./info.tsx";
import {ScreenshotButton} from "./capture.tsx";

// The controls hide this long after the pointer stops.
const IDLE_MS = 3000;

// A button's name with its key, for its tooltip: "Mute (m)".
const withKey = ( label : string, key : string ) => sprintf( _x( '%1$s (%2$s)', 'a button\'s name, then its keyboard key', 'wordplus-live-stream' ), label, key );

function Initials( props : { name : string } ){
    const letters = props.name.split( /\s+/ ).filter( Boolean ).slice( 0, 2 ).map( ( w ) => w[0]?.toUpperCase() ).join( '' );
    return <div className="wplus-live-stream-initials" aria-hidden="true">{ letters || '?' }</div>;
}

// Someone on stage without a picture (the camera off, or a microphone alone): their avatar, or their initials where
// they have none or it doesn't load, and their name under it.
function Person( props : { name : string, avatar? : string | null } ){
    const [ broken, setBroken ] = useState( false );
    const src = broken ? null : safeImage( props.avatar );

    return (
        <div className="wplus-live-stream-person">
            { src
                ? <img className="wplus-live-stream-person__avatar" src={ src } alt="" draggable={ false } onError={ () => setBroken( true ) } />
                : <Initials name={ props.name } /> }
            <span className="wplus-live-stream-person__name">{ props.name }</span>
        </div>
    );
}

// What a tile says over its picture, who it is (`named`) and that their microphone is off, drawn by a frame of its own
// in its own look (a Better Messages conversation's, better-messages.tsx).
export type TileInfo = ( tile : Tile, named : boolean ) => ReactNode;

const TileInfoContext = createContext<TileInfo | null>( null );

// `mic`: whether this tile says that the microphone is off (by default). Not a shared screen whose sharer's camera shows
// too, in its corner or beside it: that camera says it, once for the person. Both said it, two red microphones for one
// host. Nor a screen that
// plays a sound of its own (`screenSound`, from realtime-client 1.0.151): its viewers hear it, and the mark over it says
// the stream has no sound.
function TileView( props : { tile : Tile & { screenSound? : boolean }, main? : boolean, primary? : boolean, named : boolean, alone? : boolean, corner? : boolean, mic? : boolean } ){
    const heard = props.main === true && props.tile.screen !== null && props.tile.screenSound === true;
    const tile = ( props.mic === false || heard ) && props.tile.micMuted ? { ...props.tile, micMuted: false } : props.tile;
    const info = useContext( TileInfoContext );
    const track = props.main && tile.screen ? tile.screen : tile.camera;
    // Without a picture the person shows with their name, so the name over the picture would say it twice.
    const named = props.named && track !== null;
    // The speaker's ring tells people apart: one alone on the stage, or with their camera in the corner, needs none.
    const ringed = tile.speaking && ! props.alone && ! props.corner;

    // A screen and an encoder's picture are shown whole: what they hold reaches to their edges. So is a
    // camera alone on the stage, which may be a phone's upright picture; cameras side by side fill their tiles.
    // Never mirrored, the host's or a guest's own camera neither: they see themselves as their viewers do, as the
    // studio's Screenshot saves it and as a call shows its own tile.
    return (
        <div className={ 'wplus-live-stream-tile' + ( ringed ? ' wplus-live-stream-tile--speaking' : '' ) }>
            { track
                ? <VideoTrack track={ track } primary={ props.primary } fills={ props.alone } fit={ track === tile.screen || tile.encoder || props.alone ? 'contain' : 'cover' } />
                : <Person name={ tile.name } avatar={ tile.avatar } /> }
            { info ? info( tile, named ) : ( named || tile.micMuted ) && (
                <div className="wplus-live-stream-tile__name">
                    { tile.micMuted && <span className="wplus-live-stream-tile__muted" role="img" aria-label={ __( 'Microphone off', 'wordplus-live-stream' ) }><Icon name="mic-off" /></span> }
                    { named && <span>{ tile.name }</span> }
                </div>
            ) }
        </div>
    );
}

// How far an arrow key moves the camera over the screen, as a share of the room the stage leaves it; with Shift, less.
const CORNER_STEP = 0.05;
const CORNER_FINE_STEP = 0.01;

// The camera of the one sharing a screen, over it: in its bottom corner until the host moves it (the layout's
// `corner`, which the cloud gives everyone), with the pointer or, once it has the focus, the arrow keys, and Home
// for the corner again. While it moves only here, then for everyone as it is let go.
function CornerCamera( props : { tile : Tile, side : 'left' | 'right' } ){
    const { layout, you } = useStream();
    const client = useClient();
    const movable = you?.role === 'host' && typeof client.setCorner === 'function';
    const [ moving, setMoving ] = useState<Corner | null>( null );
    const box = useRef<HTMLDivElement>( null );
    const grab = useRef<{ dx : number, dy : number, at : Corner | null } | null>( null );
    const at = moving ?? layout.corner ?? null;

    // Where the pointer puts it, as shares of the room the stage leaves it.
    const pointedAt = ( x : number, y : number ) : Corner | null => {
        const el = box.current;
        const stage = el?.parentElement;
        if( ! el || ! stage || ! grab.current ) return null;
        const s = stage.getBoundingClientRect();
        const own = el.getBoundingClientRect();
        const share = ( n : number, room : number ) => room > 0 ? Math.min( 1, Math.max( 0, n / room ) ) : 0;
        return { x: share( x - grab.current.dx - s.left, s.width - own.width ), y: share( y - grab.current.dy - s.top, s.height - own.height ) };
    };

    const place = ( corner : Corner | null ) => {
        setMoving( null );
        void client.setCorner( corner );
    };

    const handlers = movable ? {
        tabIndex: 0,
        role: 'group',
        'aria-label': __( 'Camera over the shared screen. Drag it, or move it with the arrow keys.', 'wordplus-live-stream' ),
        onPointerDown: ( e : ReactPointerEvent<HTMLDivElement> ) => {
            // The main button, or a finger
            if( e.button > 0 ) return;
            e.stopPropagation();
            e.preventDefault();
            const own = e.currentTarget.getBoundingClientRect();
            grab.current = { dx: e.clientX - own.left, dy: e.clientY - own.top, at: null };
            e.currentTarget.setPointerCapture?.( e.pointerId );
            e.currentTarget.focus( { preventScroll: true } );
        },
        onPointerMove: ( e : ReactPointerEvent<HTMLDivElement> ) => {
            if( ! grab.current ) return;
            const next = pointedAt( e.clientX, e.clientY );
            if( next ){
                grab.current.at = next;
                setMoving( next );
            }
        },
        onPointerUp: ( e : ReactPointerEvent<HTMLDivElement> ) => {
            if( ! grab.current ) return;
            e.stopPropagation();
            const moved = grab.current.at;
            grab.current = null;
            if( moved ) place( moved );
        },
        onPointerCancel: () => {
            grab.current = null;
            setMoving( null );
        },
        // Not full screen, as a double click elsewhere on the picture is.
        onDoubleClick: ( e : ReactMouseEvent ) => e.stopPropagation(),
        onKeyDown: ( e : ReactKeyboardEvent<HTMLDivElement> ) => {
            if( e.key === 'Home' ){
                e.preventDefault();
                place( null );
                return;
            }
            const by = { ArrowLeft: [ -1, 0 ], ArrowRight: [ 1, 0 ], ArrowUp: [ 0, -1 ], ArrowDown: [ 0, 1 ] }[ e.key as string ] as [ number, number ] | undefined;
            if( ! by ) return;
            e.preventDefault();
            e.stopPropagation();
            const step = e.shiftKey ? CORNER_FINE_STEP : CORNER_STEP;
            const from = at ?? { x: props.side === 'left' ? 0 : 1, y: 1 };
            place( { x: Math.min( 1, Math.max( 0, from.x + by[0] * step ) ), y: Math.min( 1, Math.max( 0, from.y + by[1] * step ) ) } );
        }
    } : {};

    // Anywhere in the stage, its left from 0 to all the room the stage leaves it, and its top the same: its own size
    // taken back off by the translation, which goes by its size.
    const style : CSSProperties | undefined = at ? {
        left: at.x * 100 + '%', top: at.y * 100 + '%', right: 'auto', bottom: 'auto', transform: 'translate(' + -at.x * 100 + '%, ' + -at.y * 100 + '%)'
    } : undefined;

    return (
        <div
            ref={ box }
            className={ 'wplus-live-stream-tiles__corner wplus-live-stream-tiles__corner--' + props.side + ( movable ? ' wplus-live-stream-tiles__corner--movable' : '' ) + ( moving ? ' wplus-live-stream-tiles__corner--moving' : '' ) }
            style={ style }
            { ...handlers }
        >
            <TileView tile={ { ...props.tile, screen: null } } named={ false } corner />
        </div>
    );
}

// A tile's key: its identity, or for one's own tile the same key throughout. Before going live it is the preview's,
// the person's identity, and from then the room's, the identity of their place in it (the person's and the tab's), on
// the same picture: keyed by identity, React made its <video> again, and the picture blinked as the host went live.
const tileKey = ( tile : Tile ) => tile.local ? 'local' : tile.identity;

// The picture, as the host laid it out: one person alone in the spotlight; otherwise a screen share across
// the stage with its sharer's camera in the corner, or large with the cameras beside it when others are on
// stage too; the one speaking large, as the last one who spoke while nobody does; or everyone in a grid.
// Names show once there is more than one person to tell apart.
function Tiles( props : { tiles : Tile[] } ){
    const { appearance } = usePlayer();
    const { layout } = useStream();
    const lastSpeaker = useRef<string | null>( null );
    const sharing = props.tiles.find( ( t ) => t.screen );
    const named = props.tiles.length > 1 && appearance.names !== false;

    const spotlit = layout.mode === 'spotlight' ? props.tiles.find( ( t ) => t.identity === layout.identity ) : undefined;
    if( spotlit ){
        return (
            <div className="wplus-live-stream-tiles wplus-live-stream-tiles--n1">
                <TileView tile={ spotlit } main primary named={ false } alone />
            </div>
        );
    }

    const speaking = props.tiles.find( ( t ) => t.speaking );
    if( speaking ) lastSpeaker.current = speaking.identity;

    if( ! sharing && layout.mode === 'speaker' && props.tiles.length > 1 ){
        const main = props.tiles.find( ( t ) => t.identity === lastSpeaker.current ) ?? props.tiles[0]!;
        return (
            <div className="wplus-live-stream-tiles wplus-live-stream-tiles--share wplus-live-stream-tiles--speaker">
                <div className="wplus-live-stream-tiles__main"><TileView tile={ main } primary named={ named } /></div>
                <div className="wplus-live-stream-tiles__strip">
                    { props.tiles.filter( ( t ) => t !== main ).map( ( t ) => <TileView key={ tileKey( t ) } tile={ t } named={ named } /> ) }
                </div>
            </div>
        );
    }

    if( sharing ){
        const others = props.tiles.filter( ( t ) => t !== sharing || t.camera );
        // A screen shared with no camera beside it fills the stage, with no empty strip at its side. With the sharer's
        // own camera alone, the screen fills it still and the camera sits in its bottom corner over it, as a stream
        // of a screen and a face is laid out, on the left where the site's logo takes the right.
        if( others.length === 0 || ( others.length === 1 && others[0] === sharing ) ){
            const side = logoOf( appearance )?.position === 'bottom-right' ? 'left' : 'right';
            return (
                <div className="wplus-live-stream-tiles wplus-live-stream-tiles--n1">
                    <TileView tile={ sharing } main primary named={ false } alone mic={ others.length === 0 } />
                    { others.length > 0 && <CornerCamera tile={ sharing } side={ side } /> }
                </div>
            );
        }
        return (
            <div className="wplus-live-stream-tiles wplus-live-stream-tiles--share">
                <div className="wplus-live-stream-tiles__main"><TileView tile={ sharing } main primary named={ false } mic={ ! others.includes( sharing ) } /></div>
                <div className="wplus-live-stream-tiles__strip">
                    { others.map( ( t ) => <TileView key={ tileKey( t ) } tile={ t.screen ? { ...t, screen: null } : t } named={ appearance.names !== false } /> ) }
                </div>
            </div>
        );
    }

    return (
        <div className={ 'wplus-live-stream-tiles wplus-live-stream-tiles--n' + Math.min( props.tiles.length, 4 ) }>
            { props.tiles.map( ( t, i ) => <TileView key={ tileKey( t ) } tile={ t } primary={ i === 0 } named={ named } alone={ props.tiles.length === 1 } /> ) }
        </div>
    );
}

// The reactions rising over the picture: only those the site offers, so an emoji it didn't choose never shows, whoever
// sent it, or every emoji where the site lets viewers send any (Appearance.anyEmoji).
function Floating(){
    const { reactions } = useStream();
    const { appearance } = usePlayer();

    return (
        <div className="wplus-live-stream-floating" aria-hidden="true">
            { reactions.filter( ( r ) => rises( appearance, r.kind ) ).map( ( r ) => (
                <span key={ r.id } className="wplus-live-stream-floating__item" style={ {
                    left: ( ( r.id * 37 ) % 60 + 30 ) + '%',
                    animationDelay: Math.max( 0, r.at - Date.now() ) + 'ms',
                    '--wplus-live-stream-drift': ( ( r.id * 53 ) % 41 - 20 ) + 'px'
                } as CSSProperties }>
                    <EmojiGlyph emoji={ reactionIcon( r.kind ) } />
                </span>
            ) ) }
        </div>
    );
}

// How long it has been on air.
function OnAir( props : { since : number } ){
    const now = useNow( 1000 );
    return <span className="wplus-live-stream-bar__time" aria-label={ __( 'Time on air', 'wordplus-live-stream' ) }>{ clock( now - props.since ) }</span>;
}

// An icon alone, named by `label`; its tooltip says the label, or `tip` (with its key).
export function IconButton( props : { icon : IconName, label : string, tip? : string, onClick : () => void, pressed? : boolean } ){
    return (
        <button
            type="button"
            className="wplus-live-stream-icon-button"
            aria-label={ props.label }
            aria-pressed={ props.pressed }
            data-wplus-live-stream-tip={ props.tip ?? props.label }
            onClick={ props.onClick }
        >
            <Icon name={ props.icon } />
        </button>
    );
}

function Volume(){
    const player = usePlayer();
    const client = useClient();
    const state = useStream();
    const { silent, level, toggle, setVolume } = soundControls( player, client, state.audioBlocked );

    return (
        <div className="wplus-live-stream-volume">
            <IconButton
                icon={ silent ? 'volume-off' : player.volume < 0.5 ? 'volume-low' : 'volume' }
                label={ silent ? __( 'Unmute', 'wordplus-live-stream' ) : __( 'Mute', 'wordplus-live-stream' ) }
                tip={ withKey( silent ? __( 'Unmute', 'wordplus-live-stream' ) : __( 'Mute', 'wordplus-live-stream' ), 'm' ) }
                onClick={ toggle }
            />
            { player.volumeSettable && (
                <input
                    type="range"
                    className="wplus-live-stream-volume__slider"
                    min={ 0 }
                    max={ 1 }
                    step={ 0.05 }
                    value={ level }
                    aria-label={ __( 'Volume', 'wordplus-live-stream' ) }
                    aria-valuetext={ Math.round( level * 100 ) + '%' }
                    style={ { '--wplus-live-stream-level': level * 100 + '%' } as CSSProperties }
                    onChange={ ( e ) => setVolume( Number( e.target.value ) ) }
                />
            ) }
        </div>
    );
}

// The picture the stage shows largest, as Tiles lays it out: the one in the spotlight, a shared screen, else the first
// camera. Its layers are those the quality menu offers.
export function mainTrack( tiles : Tile[], layout : Layout ) : Tile['camera'] {
    const remote = tiles.filter( ( t ) => ! t.local );
    const spotlit = layout.mode === 'spotlight' ? remote.find( ( t ) => t.identity === layout.identity ) : undefined;
    if( spotlit ) return spotlit.camera ?? spotlit.screen;
    return remote.find( ( t ) => t.screen )?.screen ?? remote.find( ( t ) => t.camera )?.camera ?? null;
}

const heightName = ( height : number ) => sprintf( _x( '%dp', 'a picture\'s height, as in 720p', 'wordplus-live-stream' ), height );

function qualityWord( quality : LayerQuality ) : string {
    if( quality === 'high' ) return _x( 'High', 'picture quality', 'wordplus-live-stream' );
    if( quality === 'medium' ) return _x( 'Medium', 'picture quality', 'wordplus-live-stream' );
    return _x( 'Low', 'picture quality', 'wordplus-live-stream' );
}

// The pictures a viewer may choose beside Auto: each layer the sender sends by its height (720p, 540p, 360p), the
// smallest saving data; by a word where the sender doesn't say its sizes (an encoder over WHIP), or before the layers
// are known. None above 720p by its short side, or above Full HD under a bigger picture (the protocol's
// chosenMaxSide(), which the engine holds a choice to): the largest comes on Auto alone. Asked as a menu opens, as the sender sends them then.
export function qualityChoices( client : ReturnType<typeof useClient>, state : ReturnType<typeof useStream> ) : { quality : LayerQuality, label : string, saves : boolean }[] {
    const all = client.pictureLayers?.( mainTrack( state.tiles, state.layout ) ) ?? [];
    const side = ( l : PictureLayer ) => Math.min( l.width, l.height );
    const choosable = all.filter( ( l ) => l.height === 0 || side( l ) <= chosenMaxSide( all.map( side ) ) );
    const layers = choosable.length > 0 ? choosable : all;
    const sized = layers.length > 0 && layers.every( ( l ) => l.height > 0 );
    const offered : LayerQuality[] = layers.length > 0 ? layers.map( ( l ) => l.quality ) : [ 'high', 'medium', 'low' ];
    const smallest = offered[ offered.length - 1 ];

    return offered.map( ( quality ) => ( {
        quality,
        label: sized ? heightName( layers.find( ( l ) => l.quality === quality )!.height ) : qualityWord( quality ),
        saves: quality === smallest && offered.length > 1
    } ) );
}

// The choice a menu marks: the viewer's, or where it was a layer no longer offered (Full HD, chosen before it was
// left out), the largest offered, which the engine sends instead.
export function shownQuality( quality : VideoChoice, choices : { quality : LayerQuality }[] ) : VideoChoice {
    return quality === 'auto' || choices.some( ( c ) => c.quality === quality ) ? quality : choices[ 0 ]?.quality ?? quality;
}

// Auto, then the pictures to choose (qualityChoices), on an iPhone full screen with the picture alone, then the
// statistics. `quality`: whether a picture arrives to
// choose for; a host whose picture is this window's own has the statistics alone.
function Settings( props : { quality : boolean } ){
    const client = useClient();
    const state = useStream();
    const { quality } = state;
    const { height, statsOpen, toggleStats, canPictureFullscreen, pictureFullscreen } = usePlayer();
    const choose = ( q : VideoChoice, close : () => void ) => {
        client.setQuality( q );
        writePref( 'quality', q );
        close();
    };

    return (
        <MenuButton icon="sliders" label={ __( 'Settings', 'wordplus-live-stream' ) } className="wplus-live-stream-bar__settings">
            { ( close ) => {
                const choices = props.quality ? qualityChoices( client, state ) : [];
                const shown = shownQuality( quality, choices );
                return (
                    <>
                        { props.quality && (
                            <>
                                <MenuHeading>{ __( 'Quality', 'wordplus-live-stream' ) }</MenuHeading>
                                <MenuChoice
                                    checked={ quality === 'auto' }
                                    onSelect={ () => choose( 'auto', close ) }
                                    hint={ quality === 'auto' ? ( height > 0 ? heightName( height ) : '' ) : undefined }
                                    note={ __( 'Follows the size of the player and your connection', 'wordplus-live-stream' ) }
                                >
                                    { _x( 'Auto', 'picture quality', 'wordplus-live-stream' ) }
                                </MenuChoice>
                            </>
                        ) }
                        { choices.map( ( c ) => (
                            <MenuChoice
                                key={ c.quality }
                                checked={ shown === c.quality }
                                onSelect={ () => choose( c.quality, close ) }
                                hint={ c.saves ? __( 'Saves data', 'wordplus-live-stream' ) : undefined }
                            >
                                { c.label }
                            </MenuChoice>
                        ) ) }
                        { /* An iPhone's: the picture alone in iOS's player, the whole screen (player.tsx). Within the tap, which iOS asks. */ }
                        { canPictureFullscreen() && (
                            <MenuItem icon="fullscreen" onSelect={ () => { pictureFullscreen(); close(); } }>
                                { __( 'Full screen, picture only', 'wordplus-live-stream' ) }
                            </MenuItem>
                        ) }
                        <MenuItem icon="stats" onSelect={ () => { close(); toggleStats(); } }>
                            { statsOpen ? _x( 'Hide statistics', 'of the player', 'wordplus-live-stream' ) : __( 'Statistics', 'wordplus-live-stream' ) }
                        </MenuItem>
                    </>
                );
            } }
        </MenuButton>
    );
}

// A viewer's reactions in full screen, which hides the line under the player that has them (Info, ViewerControls): a
// menu of the same ones beside the settings, open for more until a press outside it or Escape. None for the host, and
// none while the stream takes none, as there.
function FullScreenReactions(){
    const client = useClient();
    const state = useStream();
    const { appearance } = usePlayer();
    const viewing = state.status === 'ready' && state.stream?.state !== 'ended' && state.you?.role !== 'host' && state.reactionsOn;
    const kinds = viewing ? offeredReactions( appearance ) : [];
    const any = viewing && appearance.anyEmoji === true;
    // Any other emoji from the SDK's picker, opened from the menu's button once the menu closes, as a press on the picker
    // (not the menu's) closed the menu, and a picker opened in it with it, before the emoji was taken, so no reaction was
    // sent. Where the page has none, or it cannot load, the few of the chat's own, in the menu (its press inside it).
    const [ failed, setFailed ] = useState( false );
    const pickers = any && ! failed ? sharedPickers() : null;
    const picker = useSharedPicker( pickers, ( emoji ) => client.react( emoji ), () => setFailed( true ) );

    if( kinds.length === 0 && ! any ) return null;

    const more = __( 'More reactions', 'wordplus-live-stream' );

    return (
        <MenuButton icon="smile" label={ __( 'Reactions', 'wordplus-live-stream' ) } className="wplus-live-stream-bar__reactions" align="end">
            { ( close ) => (
                <div className="wplus-live-stream-reactions">
                    { kinds.map( ( kind ) => (
                        <button key={ kind } type="button" role="menuitem" className="wplus-live-stream-reaction" aria-label={ reactionName( kind ) } onClick={ () => client.react( kind ) }>
                            <EmojiGlyph emoji={ kind } />
                        </button>
                    ) ) }
                    { any && ( pickers ? (
                        <button
                            type="button"
                            role="menuitem"
                            className="wplus-live-stream-reaction wplus-live-stream-reaction--more"
                            aria-label={ more }
                            aria-haspopup="dialog"
                            onClick={ ( event ) => {
                                // The menu's button: the menu's list is in it (the SDK's menus lift it where it is).
                                const anchor = event.currentTarget.closest( '.wplus-live-stream-bar__reactions' )?.querySelector<HTMLElement>( '.wplus-live-stream-menu__button' );
                                close();
                                picker.toggle( anchor );
                            } }
                        >
                            <Icon name="plus" />
                        </button>
                    ) : <EmojiPicker onPick={ ( emoji ) => client.react( emoji ) } label={ more } icon="plus" className="wplus-live-stream-reaction wplus-live-stream-reaction--more" /> ) }
                </div>
            ) }
        </MenuButton>
    );
}

// The controls along the bottom of the picture.
function Bar( props : { shown : boolean, picture : boolean } ){
    const player = usePlayer();
    const state = useStream();
    const live = state.stream?.state === 'live';
    const remote = state.tiles.some( ( t ) => ! t.local );
    // This window sends into the stream: its statistics say how it goes out.
    const sending = state.media === 'live' && state.tiles.some( ( t ) => t.local );
    // The details in the player on the page: its reactions and sharing here, as in the full screen. With none on the page,
    // its reactions alone.
    const details = inPlayer( player, props.picture );
    const hidden = detailsHidden( player );

    return (
        <div className={ 'wplus-live-stream-bar' + ( props.shown ? '' : ' wplus-live-stream-bar--hidden' ) }>
            { remote && <Volume /> }
            { live && state.stream?.started_at && player.appearance.clock !== false ? <OnAir since={ state.stream.started_at } /> : null }
            <span className="wplus-live-stream-bar__spacer" />
            { ( player.fullscreen || details || hidden ) && <FullScreenReactions /> }
            { details && state.status === 'ready' && <ShareButton /> }
            { /* For the hosts, a picture of the stream as viewers see it, saved on their computer (capture.tsx). */ }
            <ScreenshotButton />
            { ( remote || sending ) && <Settings quality={ remote } /> }
            { player.chatToggles && (
                <IconButton
                    icon={ player.chatHidden ? 'chat' : 'chat-off' }
                    label={ player.chatHidden ? __( 'Show chat', 'wordplus-live-stream' ) : __( 'Hide chat', 'wordplus-live-stream' ) }
                    tip={ withKey( player.chatHidden ? __( 'Show chat', 'wordplus-live-stream' ) : __( 'Hide chat', 'wordplus-live-stream' ), 'c' ) }
                    onClick={ player.toggleChat }
                />
            ) }
            { player.canPip && (
                <IconButton
                    icon="pip"
                    label={ player.pip ? __( 'Exit picture-in-picture', 'wordplus-live-stream' ) : __( 'Picture-in-picture', 'wordplus-live-stream' ) }
                    tip={ withKey( player.pip ? __( 'Exit picture-in-picture', 'wordplus-live-stream' ) : __( 'Picture-in-picture', 'wordplus-live-stream' ), 'p' ) }
                    onClick={ player.togglePip }
                />
            ) }
            { player.canFullscreen && (
                <IconButton
                    icon={ player.fullscreen ? 'fullscreen-exit' : 'fullscreen' }
                    label={ player.fullscreen ? __( 'Exit full screen', 'wordplus-live-stream' ) : __( 'Full screen', 'wordplus-live-stream' ) }
                    tip={ withKey( player.fullscreen ? __( 'Exit full screen', 'wordplus-live-stream' ) : __( 'Full screen', 'wordplus-live-stream' ), 'f' ) }
                    onClick={ player.toggleFullscreen }
                />
            ) }
        </div>
    );
}

// Along the top: the Live badge, with the time on air where there is no bar along the bottom to show it (`bare`), and
// in full screen the title and the count the page around it showed, as on the page where the details are in the player.
function Top( props : { shown : boolean, picture : boolean, bare? : boolean } ){
    const state = useStream();
    const player = usePlayer();
    const details = player.fullscreen || inPlayer( player, props.picture );
    // Live however far behind the newest a viewer plays: a slow connection needs a delay to play smoothly, and the
    // engine brings a viewer back by itself once its connection holds again.
    const live = state.stream?.state === 'live';
    const counted = player.appearance.viewers !== false || state.you?.role === 'host';
    // Not while the picture says its connection is too slow for it: one message, in the middle.
    const weak = ( state.connection === 'poor' || state.connection === 'lost' ) && ! ( props.picture && state.tooSlow && state.media === 'live' );
    const since = live && props.bare && player.appearance.clock !== false ? state.stream?.started_at ?? null : null;

    // The host's own picture before going live, but for a test stream running from it, which says so (TestBadge).
    const preview = ! live && state.tiles.some( ( t ) => t.local || t.encoder ) && ! testRunning( state );
    // A logo in the top right corner keeps the full screen's title off it: the row ends where the logo starts, its width
    // and its distance from the side being shares of the picture's width (the stage's, the picture filling its width).
    // The title ran under it on a phone.
    const logo = details ? logoOf( player.appearance ) : null;
    const room = logo && logo.position === 'top-right' ? 'calc(' + tenth( logo.width + ( logo.x ?? 0 ) ) + '% + ' + ( logo.x === null ? 22 : 8 ) + 'px)' : undefined;

    return (
        <div className="wplus-live-stream-top" style={ room ? { paddingRight: room } : undefined }>
            { live && player.appearance.liveBadge !== false && <span className="wplus-live-stream-badge wplus-live-stream-badge--live">{ _x( 'Live', 'a stream on air', 'wordplus-live-stream' ) }</span> }
            <RecMark />
            <TestBadge />
            { since !== null && <span className="wplus-live-stream-badge wplus-live-stream-top__time"><OnAir since={ since } /></span> }
            { preview && <span className="wplus-live-stream-badge wplus-live-stream-badge--preview">{ _x( 'Preview', 'a host\'s own picture before going live', 'wordplus-live-stream' ) }</span> }
            { live && details && counted && (
                <span className="wplus-live-stream-badge wplus-live-stream-top__count">
                    <Icon name="eye" />
                    { sprintf( _nx( '%s watching', '%s watching', state.viewers, 'how many people watch', 'wordplus-live-stream' ), count( state.viewers ) ) }
                </span>
            ) }
            { details && player.title && player.appearance.title !== false && <span className={ 'wplus-live-stream-top__title' + ( props.shown ? '' : ' wplus-live-stream-top__title--hidden' ) }>{ player.title }</span> }
            <span className="wplus-live-stream-bar__spacer" />
            { weak && state.tiles.length > 0 && (
                <span className={ 'wplus-live-stream-badge wplus-live-stream-top__weak' + ( state.connection === 'lost' ? ' wplus-live-stream-top__weak--lost' : '' ) } role="status">
                    { __( 'Weak connection', 'wordplus-live-stream' ) }
                </span>
            ) }
        </div>
    );
}

// For a few seconds after the host muted a guest's microphone, the guest is told.
const MUTED_SHOWN_MS = 6000;

function MutedByHost( props : { at : number | null } ){
    const recent = props.at !== null && Date.now() - props.at < MUTED_SHOWN_MS;
    const now = useNow( 1000, recent );
    if( props.at === null || now - props.at >= MUTED_SHOWN_MS ) return null;

    return (
        <div className="wplus-live-stream-reconnecting" role="status">
            <Icon name="mic-off" />
            { __( 'The host muted your microphone', 'wordplus-live-stream' ) }
        </div>
    );
}

// Where a logo was let go where it moves (a settings page's preview, a studio that places it), which the page hears as
// `wplus-live-stream-logo-move` on its element: the corner nearest it, and its distance from that corner's side and from its top
// or bottom, in per cent of the picture's width and height, to a tenth.
export interface LogoPlace {
    position : 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
    x : number;
    y : number;
}

// How wide a logo was made with its handle where it moves, which the page hears as `wplus-live-stream-logo-size` on its element,
// in per cent of the picture's width, to a tenth.
export interface LogoSize {
    width : number;
}

// To a tenth: of a pixel, or of a per cent.
const tenth = ( value : number ) => Math.round( value * 10 ) / 10;

// The main picture's video: alone on the stage, or the one beside the strip of the others, never a camera in a corner.
const MAIN_VIDEO = '.wplus-live-stream-tiles--n1 > .wplus-live-stream-tile > video, .wplus-live-stream-tiles__main video';

// Where the picture shows in the stage, in the stage's own pixels, and how far its foot is above the stage's: the main
// video without the bars a picture of another shape leaves at its sides (a screen not the player's shape, the player in
// full screen), which the logo keeps to so that it covers the same part of the picture in every player.
interface PictureBox {
    left : number;
    top : number;
    width : number;
    height : number;
    below : number;
    // From its right edge to the stage's.
    right : number;
}

// Where a picture shown whole sits in its <video>, across and down, each 0 to 1 of the room it leaves: its computed
// object-position in per cent, or 0 (Safari computes a 0 as 0px), the middle for anything else (another length, or no
// styles at all).
export function objectPosition( video : HTMLElement ) : [ number, number ] {
    const parts = ( typeof getComputedStyle === 'function' ? getComputedStyle( video ).objectPosition : '' ).trim().split( /\s+/ );
    const share = ( part : string | undefined ) => part === undefined ? 0.5
        : /^-?[\d.]+%$/.test( part ) ? Math.min( 1, Math.max( 0, parseFloat( part ) / 100 ) )
        : /^-?0(\.0+)?(px)?$/.test( part ) ? 0
        : 0.5;

    return [ share( parts[0] ), share( parts[1] ) ];
}

function pictureBox( stage : HTMLElement, video : HTMLVideoElement ) : PictureBox | null {
    const s = stage.getBoundingClientRect();
    const v = video.getBoundingClientRect();
    // A stage drawn scaled (a settings page's preview) in its own pixels, which the screen's measures are not.
    const scale = stage.offsetWidth > 0 && s.width > 0 ? s.width / stage.offsetWidth : 1;
    let left = ( v.left - s.left ) / scale;
    let top = ( v.top - s.top ) / scale;
    let width = v.width / scale;
    let height = v.height / scale;

    // Shown whole, it leaves bars at its sides, or above and below it, where its shape isn't its tile's: as much on each
    // side as its object-position says, in the middle, or at the top of a tall player with the chat over the picture.
    if( video.classList.contains( 'wplus-live-stream-video--contain' ) && video.videoWidth > 0 && video.videoHeight > 0 && width > 0 && height > 0 ){
        const ratio = video.videoWidth / video.videoHeight;
        const [ x, y ] = objectPosition( video );
        if( width / height > ratio ){
            left += ( width - height * ratio ) * x;
            width = height * ratio;
        } else {
            top += ( height - width / ratio ) * y;
            height = width / ratio;
        }
    }

    if( width < 1 || height < 1 ) return null;
    return { left: tenth( left ), top: tenth( top ), width: tenth( width ), height: tenth( height ), below: tenth( Math.max( 0, s.height / scale - top - height ) ),
        right: tenth( Math.max( 0, s.width / scale - left - width ) ) };
}

const sameBox = ( a : PictureBox | null, b : PictureBox | null ) =>
    a === b || ( a !== null && b !== null && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height && a.below === b.below && a.right === b.right );

// The picture's box as the stage, the picture and its shape change, null where the stage shows no one picture (a
// screen, or pictures side by side), and the logo keeps to the stage. `shown` changes with what the stage shows.
function usePictureBox( stage : RefObject<HTMLDivElement | null>, shown : string ) : PictureBox | null {
    const [ box, setBox ] = useState<PictureBox | null>( null );

    useLayoutEffect( () => {
        const el = stage.current;
        const video = el?.querySelector<HTMLVideoElement>( MAIN_VIDEO ) ?? null;
        const measure = () => {
            const next = el && video ? pictureBox( el, video ) : null;
            setBox( ( was ) => sameBox( was, next ) ? was : next );
        };
        measure();
        if( ! el || ! video ) return;

        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver( measure ) : null;
        observer?.observe( el );
        observer?.observe( video );
        video.addEventListener( 'resize', measure );
        video.addEventListener( 'loadedmetadata', measure );
        return () => {
            observer?.disconnect();
            video.removeEventListener( 'resize', measure );
            video.removeEventListener( 'loadedmetadata', measure );
        };
    }, [ stage, shown ] );

    return box;
}

// Whether the chat beside the stage in its app starts at or below the picture's foot, measured as either moves: a wide
// picture at the top of a phone held upright, with the chat over the stage, has the chat on the dark under the picture
// rather than on it. The stylesheet says what that changes, and only where the chat lies over the stage. `chat`: whether
// the chat shows, which a hidden chat shown again draws anew, the chat then measured is the new one.
function useChatBelowPicture( stage : RefObject<HTMLDivElement | null>, box : PictureBox | null, chat : boolean ) : boolean {
    const [ below, setBelow ] = useState( false );

    useLayoutEffect( () => {
        const el = stage.current;
        const app = el?.closest( '.wplus-live-stream-app' );
        const side = app ? Array.from( app.children ).find( ( c ) => c.classList.contains( 'wplus-live-stream-app__side' ) ) ?? null : null;
        if( ! el || ! side || ! box || ! chat ){
            setBelow( false );
            return;
        }
        const measure = () => {
            if( ! side.isConnected ) return;
            const s = el.getBoundingClientRect();
            const scale = el.offsetWidth > 0 && s.width > 0 ? s.width / el.offsetWidth : 1;
            setBelow( box.top + box.height <= ( side.getBoundingClientRect().top - s.top ) / scale + 1 );
        };
        measure();
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver( measure ) : null;
        observer?.observe( el );
        observer?.observe( side );
        return () => observer?.disconnect();
    }, [ stage, box, chat ] );

    return below;
}

// The logo over the picture, in its corner at the distance the site set, else at the player's own, as wide as the site
// set, each a share of the picture, so it covers the same part of it however large the player. Where it moves (a
// settings page's preview, a studio that places it) it is dragged anywhere over the picture, and where it is let go
// goes to the page (LogoPlace), which saves it as the logo's corner and distance; and it has a handle at the corner
// away from the one it keeps to, pulled out to make it bigger and in to make it smaller (LogoSize). It stays where it
// was let go, as wide as it was made, until the site's settings change, for a page that saves them without drawing
// the player again.
function Logo( props : { logo : NonNullable<ReturnType<typeof logoOf>>, movable : boolean } ){
    const [ placed, setPlaced ] = useState<LogoPlace | null>( null );
    const [ sized, setSized ] = useState<number | null>( null );
    useEffect( () => {
        setPlaced( null );
        setSized( null );
    }, [ props.logo.position, props.logo.x, props.logo.y, props.logo.width ] );
    const logo = { ...props.logo, ...placed, width: sized ?? props.logo.width };

    const ref = useRef<HTMLElement>( null );
    // Where it was held, and where the press began.
    const grab = useRef<{ dx : number, dy : number, x : number, y : number } | null>( null );
    const sizing = useRef<{ x : number, y : number, width : number, ratio : number, scale : number, room : number } | null>( null );
    const [ at, setAt ] = useState<{ left : number, top : number } | null>( null );
    const [ width, setWidth ] = useState<number | null>( null );
    const right = logo.position.endsWith( 'right' );
    const top = logo.position.startsWith( 'top' );

    // The picture's box it keeps to, as wide and as tall as it is in its own pixels: a settings page may draw its
    // preview scaled down, which the screen's measures are not.
    const frameOf = () => {
        const frame = ref.current?.parentElement;
        if( ! frame ) return null;
        const f = frame.getBoundingClientRect();
        const scale = frame.offsetWidth > 0 && f.width > 0 ? f.width / frame.offsetWidth : 1;
        return { box: f, scale, width: f.width / scale, height: f.height / scale };
    };

    // Where the pointer puts it in the picture, held inside it, in the picture's own pixels.
    const pointedAt = ( x : number, y : number ) => {
        const el = ref.current;
        const frame = frameOf();
        if( ! el || ! frame || ! grab.current ) return null;
        const own = el.getBoundingClientRect();
        const size = { width: own.width / frame.scale, height: own.height / frame.scale };
        return {
            left: Math.min( Math.max( 0, ( x - grab.current.dx - frame.box.left ) / frame.scale ), Math.max( 0, frame.width - size.width ) ),
            top: Math.min( Math.max( 0, ( y - grab.current.dy - frame.box.top ) / frame.scale ), Math.max( 0, frame.height - size.height ) ),
            room: { width: frame.width, height: frame.height },
            own: size
        };
    };

    // The width the handle has been pulled to, in per cent of the picture's: away from the corner the logo keeps to
    // makes it bigger, across or down as much as along, whichever moved more.
    const sizedTo = ( x : number, y : number ) => {
        const s = sizing.current;
        if( ! s || s.room <= 0 ) return null;
        const across = ( x - s.x ) / s.scale * ( right ? -1 : 1 );
        const down = ( y - s.y ) / s.scale * ( top ? 1 : -1 ) * s.ratio;
        const pulled = Math.abs( across ) >= Math.abs( down ) ? across : down;
        return tenth( Math.min( LOGO_WIDTH.max, Math.max( LOGO_WIDTH.min, ( s.width + pulled ) / s.room * 100 ) ) );
    };

    const sizeHandlers = {
        onPointerDown: ( e : ReactPointerEvent<HTMLSpanElement> ) => {
            if( e.button > 0 ) return;
            e.stopPropagation();
            e.preventDefault();
            const el = ref.current;
            const frame = frameOf();
            if( ! el || ! frame ) return;
            const own = el.getBoundingClientRect();
            sizing.current = { x: e.clientX, y: e.clientY, width: own.width / frame.scale, ratio: own.height > 0 ? own.width / own.height : 1, scale: frame.scale, room: frame.width };
            e.currentTarget.setPointerCapture?.( e.pointerId );
        },
        onPointerMove: ( e : ReactPointerEvent<HTMLSpanElement> ) => {
            const next = sizedTo( e.clientX, e.clientY );
            if( next !== null ) setWidth( next );
        },
        onPointerUp: ( e : ReactPointerEvent<HTMLSpanElement> ) => {
            if( ! sizing.current ) return;
            e.stopPropagation();
            const next = sizedTo( e.clientX, e.clientY );
            sizing.current = null;
            setWidth( null );
            if( next === null ) return;
            setSized( next );
            ref.current?.dispatchEvent( new CustomEvent<LogoSize>( 'wplus-live-stream-logo-size', { bubbles: true, detail: { width: next } } ) );
        },
        onPointerCancel: () => {
            sizing.current = null;
            setWidth( null );
        }
    };

    const handlers = props.movable ? {
        onPointerDown: ( e : ReactPointerEvent<HTMLElement> ) => {
            // The main button, or a finger
            if( e.button > 0 ) return;
            e.stopPropagation();
            e.preventDefault();
            const own = e.currentTarget.getBoundingClientRect();
            grab.current = { dx: e.clientX - own.left, dy: e.clientY - own.top, x: e.clientX, y: e.clientY };
            e.currentTarget.setPointerCapture?.( e.pointerId );
        },
        onPointerMove: ( e : ReactPointerEvent<HTMLElement> ) => {
            const next = grab.current ? pointedAt( e.clientX, e.clientY ) : null;
            if( next ) setAt( { left: next.left, top: next.top } );
        },
        onPointerUp: ( e : ReactPointerEvent<HTMLElement> ) => {
            const held = grab.current;
            if( ! held ) return;
            e.stopPropagation();
            const p = pointedAt( e.clientX, e.clientY );
            grab.current = null;
            setAt( null );
            // A press without a move leaves it where it is.
            if( ! p || Math.abs( e.clientX - held.x ) + Math.abs( e.clientY - held.y ) < 3 ) return;
            // The corner its middle is nearest, and how far it is from that corner's side and from its top or bottom.
            const right = p.left + p.own.width / 2 > p.room.width / 2;
            const bottom = p.top + p.own.height / 2 > p.room.height / 2;
            const away = ( n : number, room : number ) => room > 0 ? tenth( Math.min( LOGO_INSET_MAX, Math.max( 0, n / room * 100 ) ) ) : 0;
            const place : LogoPlace = {
                position: ( ( bottom ? 'bottom-' : 'top-' ) + ( right ? 'right' : 'left' ) ) as LogoPlace['position'],
                x: away( right ? p.room.width - p.left - p.own.width : p.left, p.room.width ),
                y: away( bottom ? p.room.height - p.top - p.own.height : p.top, p.room.height )
            };
            setPlaced( place );
            ref.current?.dispatchEvent( new CustomEvent<LogoPlace>( 'wplus-live-stream-logo-move', { bubbles: true, detail: place } ) );
        },
        onPointerCancel: () => {
            grab.current = null;
            setAt( null );
        }
    } : {};

    const style : Record<string, string | number> = { width: ( width ?? logo.width ) + '%' };
    if( logo.x !== null ) style[ '--wplus-live-stream-logo-x' ] = logo.x + '%';
    if( logo.y !== null ) style[ '--wplus-live-stream-logo-y' ] = logo.y + '%';
    if( at ) Object.assign( style, { left: at.left, top: at.top, right: 'auto', bottom: 'auto', transition: 'none' } );
    const className = 'wplus-live-stream-logo wplus-live-stream-logo--' + logo.position + ( logo.x !== null ? ' wplus-live-stream-logo--x' : '' ) + ( logo.y !== null ? ' wplus-live-stream-logo--y' : '' );

    if( ! props.movable ){
        return <img ref={ ref as RefObject<HTMLImageElement> } className={ className } src={ logo.src } alt="" style={ { ...style, opacity: logo.opacity } as CSSProperties } draggable={ false } />;
    }

    // Where it moves, the image in a frame that also holds its handle, which keeps its own opacity however faint the
    // logo, and says how it moves.
    const tip = __( 'Drag the logo to place it. Pull its round handle to size it.', 'wordplus-live-stream' );
    return (
        <span ref={ ref } className={ className + ' wplus-live-stream-logo--movable' + ( width !== null ? ' wplus-live-stream-logo--sizing' : '' ) } style={ style as CSSProperties } role="img" aria-label={ tip } data-wplus-live-stream-tip={ tip } { ...handlers }>
            <img className="wplus-live-stream-logo__image" src={ logo.src } alt="" style={ { opacity: logo.opacity } } draggable={ false } />
            <span className={ 'wplus-live-stream-logo__size wplus-live-stream-logo__size--' + ( top ? 'bottom-' : 'top-' ) + ( right ? 'left' : 'right' ) } aria-hidden="true" { ...sizeHandlers } />
        </span>
    );
}

// Whether the stage holds a keyboard's focus, which keeps the controls showing as focus in them does. The stage takes
// keys (its tabIndex), so a tap or a click on the picture gives it the focus too, and that held them up for good: the
// tap woke them, they never rested, and the next tap could not hide them, nor a mouse leaving (seen in a phone's full
// screen, where the chat over an upright picture stands on them). A browser without :focus-visible keeps them as before.
function keyboardFocus( el : Element ) : boolean {
    try {
        return el.matches( ':focus-visible' );
    } catch {
        return true;
    }
}

// Whether focus in the stage keeps the controls showing: a keyboard's, which shows where it is, or any in an open menu
// of theirs, which would hide with them. A button pressed with a mouse keeps its focus in most browsers, and that held
// them up until a click elsewhere: Full screen, pressed to open the full screen, kept them over the picture there.
function holdsControls( el : Element ) : boolean {
    return keyboardFocus( el ) || el.closest( '[role="menu"]' ) !== null;
}

// Whether a point under the mouse is on the chat of the stage's own stream while that chat lies over its picture.
function onChatOver( stage : HTMLElement | null, target : EventTarget | null ) : boolean {
    if( ! stage || ! ( target instanceof Element ) ) return false;
    const side = target.closest( '.wplus-live-stream-app__side' );
    return side !== null && side.parentElement === stage.closest( '.wplus-live-stream-app' ) && side.closest( '.wplus-live-stream-theme--chat-on-picture' ) !== null;
}

// What the viewer sees: the stream with its controls, or a screen saying why there is nothing to see. `studio`: the
// host's own view in a studio, whose screens say what to do next. `bare`: without the controls along the bottom, for a
// frame that has its own (a Better Messages conversation's stage, better-messages.tsx). `screen`: a screen of the
// frame's own in place of the moment's. `tileInfo`: what each tile says over its picture, in the frame's look.
export function Stage( props : { scheduled? : number | null, studio? : boolean, bare? : boolean, screen? : ReactNode, tileInfo? : TileInfo } ){
    const state = useStream();
    const client = useClient();
    const player = usePlayer();
    const moment = screenFor( state, props.scheduled !== undefined ? props.scheduled : player.scheduled, props.studio );
    const screen = moment !== null && props.screen ? props.screen : moment;
    const picture = screen === null;
    const logo = logoOf( player.appearance );
    // The cover behind the screen before the start and after the end.
    const cover = ! picture && state.status === 'ready' && state.stream?.state !== 'live' && ! state.encoder ? safeImage( player.cover ) : null;
    // A connection too slow for the picture: said over its last frame, with the sound going on, and Try again. Turning
    // the sound on, where the browser kept it off, is among its buttons then.
    const slow = picture && state.tooSlow && state.media === 'live' && ! state.offline;
    // A picture back after it was too slow (Try again, or the connection carries it again), not moving yet: on its way,
    // as a picture that stopped is, never a black picture with nothing said.
    const coming = picture && state.pictureComing && ! state.tooSlow && ! state.stalled && state.media === 'live' && ! state.offline;
    const unmute = state.audioBlocked && state.tiles.some( ( t ) => t.audio.length > 0 );
    const soundOn = () => { startSound( client ); player.setMuted( false ); };

    // The controls show while the pointer moves, while anything in them has a keyboard's focus or an open menu of theirs
    // has any (holdsControls), and on a tap; they hide once it rests, but for a mouse resting on them, which is there to
    // press one.
    const [ awake, setAwake ] = useState( true );
    const [ focused, setFocused ] = useState( false );
    const timer = useRef<ReturnType<typeof setTimeout> | null>( null );
    const stage = useRef<HTMLDivElement>( null );
    // Where the mouse last moved over the stage, in the window's coordinates.
    const mouse = useRef<{ x : number, y : number } | null>( null );

    // The picture the logo keeps to, measured again whenever who shows, with what, or how they are laid out changes; on a
    // phone too, where the controls stand at its foot when the chat is over the picture (--wplus-live-stream-picture-bottom).
    const showing = picture ? state.tiles.map( ( t ) => tileKey( t ) + ( t.screen ? ':screen' : '' ) + ( t.camera ? ':camera' : '' ) ).join( ' ' ) + '|' + state.layout.mode + '|' + ( state.layout.identity ?? '' ) : '';
    const box = usePictureBox( stage, logo || player.phone ? showing : '' );
    const chatBelow = useChatBelowPicture( stage, player.phone ? box : null, player.hasChat && ! player.chatHidden );
    // The host places the logo over their own picture before going live, where the page saves it.
    const logoMoves = Boolean( player.preview ) || ( Boolean( player.placeLogo ) && picture && state.stream?.state !== 'live' );

    const wake = useCallback( () => {
        setAwake( true );
        if( timer.current ) clearTimeout( timer.current );
        timer.current = setTimeout( () => {
            // Measured as it rests, the bar showing: hidden, it takes no pointer, so what is under the mouse says nothing.
            const bar = stage.current?.querySelector( '.wplus-live-stream-bar' )?.getBoundingClientRect();
            const at = mouse.current;
            if( bar && at && at.x >= bar.left && at.x < bar.right && at.y >= bar.top && at.y < bar.bottom ) return;
            setAwake( false );
        }, IDLE_MS );
    }, [] );

    useEffect( () => {
        wake();
        return () => { if( timer.current ) clearTimeout( timer.current ); };
    }, [ wake ] );

    // The chat laid over the picture is the stage's neighbour, not inside it, so a mouse on its messages or its field
    // has left the stage while still over the picture. Moving there never brings the controls back: the stylesheet
    // lowers that chat into their room while they rest, and it moved under the mouse as they came and went. Showing,
    // they rest as the mouse rests anywhere, so that someone reading or writing in the chat has the picture without
    // them. A move on the picture wakes them as before, and leaving the two of them hides them at once.
    useEffect( () => {
        const app = stage.current?.closest( '.wplus-live-stream-app' );
        if( ! app ) return;
        const move = ( event : PointerEvent ) => {
            if( event.pointerType !== 'mouse' ) return;
            // Where it is, for the rest measured against the bar (wake).
            if( onChatOver( stage.current, event.target ) ) mouse.current = { x: event.clientX, y: event.clientY };
        };
        const out = ( event : PointerEvent ) => {
            if( event.pointerType !== 'mouse' || ! onChatOver( stage.current, event.target ) ) return;
            const to = event.relatedTarget;
            if( onChatOver( stage.current, to ) ) return;
            if( to instanceof Node && stage.current?.contains( to ) ) return;
            mouse.current = null;
            setAwake( false );
        };
        app.addEventListener( 'pointermove', move as EventListener );
        app.addEventListener( 'pointerout', out as EventListener );
        return () => {
            app.removeEventListener( 'pointermove', move as EventListener );
            app.removeEventListener( 'pointerout', out as EventListener );
        };
    }, [ wake ] );

    // On a computer, typing in the chat over the picture keeps the controls up while they show (a move on the picture
    // brought them back while its field had the focus): the stylesheet lowers that chat into their room while they
    // rest, and it moved under the words being typed. Typing
    // never brings them back, so a chat that went down stays down as more is typed, and a field that keeps its focus
    // after a message is sent keeps nothing up. Not on a phone, where the controls rest as before and leave the room
    // above the keyboard to the chat.
    const up = useRef( false );
    useEffect( () => {
        const app = stage.current?.closest( '.wplus-live-stream-app' );
        if( ! app || player.phone ) return;
        const typed = ( event : KeyboardEvent ) => {
            if( up.current && onChatOver( stage.current, event.target ) ) wake();
        };
        app.addEventListener( 'keydown', typed as EventListener );
        return () => app.removeEventListener( 'keydown', typed as EventListener );
    }, [ wake, player.phone ] );

    // A field of the chat over the picture taking the focus rests the controls at once: someone writing in the chat has
    // the picture without them, and the chat goes down into their room at the click, not later under the words being
    // typed. On a phone, over an upright picture, the chat stands on them while they show (the stylesheet), and the
    // keyboard rising moves the chat anyway.
    useEffect( () => {
        const app = stage.current?.closest( '.wplus-live-stream-app' );
        if( ! app ) return;
        const focus = ( event : FocusEvent ) => {
            const field = event.target;
            if( ! ( field instanceof HTMLElement ) || ! ( field.matches( 'input, textarea' ) || field.isContentEditable ) || ! onChatOver( stage.current, field ) ) return;
            if( timer.current ) clearTimeout( timer.current );
            setAwake( false );
        };
        app.addEventListener( 'focusin', focus as EventListener );
        return () => app.removeEventListener( 'focusin', focus as EventListener );
    }, [] );

    // A settings page's preview, which nothing wakes, shows them where the details are in them: in the player, and in
    // the full screen; and with no details, where the reactions are in them.
    const shown = ! picture || awake || focused || ( Boolean( player.preview ) && ( player.fullscreen || inPlayer( player, picture ) || detailsHidden( player ) ) );
    up.current = shown;

    const onPointerUp = ( event : ReactPointerEvent ) => {
        if( event.pointerType === 'mouse' || ( event.target as HTMLElement ).closest( 'button, input, [role="menu"]' ) ) return;
        // A tap on the picture shows the controls, or hides them when they show.
        if( shown && ! focused ){
            if( timer.current ) clearTimeout( timer.current );
            setAwake( false );
        } else {
            wake();
        }
    };

    // A touch on the picture while the controls rest lands under them, since they take no pointer then, and waking
    // them put a button where the finger was: the click that ended the touch pressed it, play, mute or full screen
    // (from a support report). So a click on the bar is a press of its own only when its touch began on it.
    const touchBegan = useRef<{ at : number, onBar : boolean } | null>( null );
    const onBar = ( target : EventTarget | null ) => target instanceof Element && target.closest( '.wplus-live-stream-bar' ) !== null;
    const onPointerDown = ( event : ReactPointerEvent ) => {
        if( event.pointerType === 'mouse' ) return;
        touchBegan.current = { at: Date.now(), onBar: onBar( event.target ) };
        // A screen that also has a mouse: once touched, where the mouse rests keeps nothing.
        mouse.current = null;
    };
    const onClickCapture = ( event : ReactMouseEvent ) => {
        const began = touchBegan.current;
        touchBegan.current = null;
        if( ! began || began.onBar || Date.now() - began.at > 1000 || ! onBar( event.target ) ) return;
        event.stopPropagation();
        event.preventDefault();
    };

    return (
        <div
            ref={ stage }
            className={ 'wplus-live-stream-stage' + ( picture ? ' wplus-live-stream-stage--picture' : '' ) + ( shown ? '' : ' wplus-live-stream-stage--idle' ) + ( chatBelow ? ' wplus-live-stream-stage--chat-below' : '' ) + ( slow ? ' wplus-live-stream-stage--slow' : '' ) }
            style={ box ? { [ '--wplus-live-stream-picture-bottom' as string ]: tenth( box.top + box.height ) + 'px', [ '--wplus-live-stream-picture-right' as string ]: box.right + 'px' } : undefined }
            tabIndex={ picture ? 0 : undefined }
            role="region"
            aria-label={ __( 'Live stream player', 'wordplus-live-stream' ) }
            onPointerMove={ ( e ) => {
                if( e.pointerType !== 'mouse' ) return;
                mouse.current = { x: e.clientX, y: e.clientY };
                wake();
            } }
            onPointerLeave={ ( e ) => {
                if( e.pointerType !== 'mouse' || onChatOver( stage.current, e.relatedTarget ) ) return;
                mouse.current = null;
                setAwake( false );
            } }
            onPointerDown={ onPointerDown }
            onPointerUp={ onPointerUp }
            onClickCapture={ onClickCapture }
            onDoubleClick={ ( e ) => {
                if( picture && player.canFullscreen && ! ( e.target as HTMLElement ).closest( '.wplus-live-stream-bar, .wplus-live-stream-top' ) ) player.toggleFullscreen();
            } }
            onFocus={ ( e ) => setFocused( holdsControls( e.target ) ) }
            onBlur={ ( e ) => { if( ! e.currentTarget.contains( e.relatedTarget as Node | null ) ) setFocused( false ); } }
        >
            { cover && <div className="wplus-live-stream-cover" style={ { backgroundImage: 'url("' + cover + '")' } } aria-hidden="true" /> }
            { picture ? <TileInfoContext.Provider value={ props.tileInfo ?? null }><Tiles tiles={ state.tiles } /></TileInfoContext.Provider> : screen }
            <AudioTracks tiles={ state.tiles } />
            { player.appearance.floating !== false && <Floating /> }
            { logo && (
                <div
                    className="wplus-live-stream-logo-frame"
                    style={ box ? { left: box.left, top: box.top, width: box.width, height: box.height, '--wplus-live-stream-picture-below': box.below + 'px' } as CSSProperties : undefined }
                >
                    <Logo logo={ logo } movable={ logoMoves } />
                </div>
            ) }
            <Top shown={ shown } picture={ picture } bare={ props.bare } />
            { /* Over a screen in place of the picture (before the start, after the end, waiting) the controls that still
                 apply: the way out of full screen, which a phone has no key for, and the chat while it is hidden, which
                 nothing else would bring back before the picture. */ }
            { ( picture || player.fullscreen || player.chatHidden ) && ! props.bare && <Bar shown={ shown } picture={ picture } /> }
            { player.countdown !== null && (
                <div className="wplus-live-stream-going" role="status" aria-live="assertive">
                    <span key={ player.countdown } className="wplus-live-stream-going__number">{ player.countdown }</span>
                    <span className="wplus-live-stream-going__label">{ __( 'Going live', 'wordplus-live-stream' ) }</span>
                </div>
            ) }
            <MutedByHost at={ state.mutedByHost } />
            { state.offline ? (
                <div className="wplus-live-stream-reconnecting" role="status"><Icon name="signal" />{ __( 'You are offline', 'wordplus-live-stream' ) }</div>
            ) : state.media === 'reconnecting' && (
                <div className="wplus-live-stream-reconnecting" role="status"><span className="wplus-live-stream-spinner wplus-live-stream-spinner--small" />{ __( 'Reconnecting…', 'wordplus-live-stream' ) }</div>
            ) }
            { picture && state.stalled && state.media === 'live' && ! state.offline && (
                <div className="wplus-live-stream-buffering" role="status">
                    <span className="wplus-live-stream-spinner" />
                    <span className="wplus-live-stream-buffering__text">{ _x( 'The picture stopped. Waiting for it.', 'a stalled video, for screen readers', 'wordplus-live-stream' ) }</span>
                </div>
            ) }
            { coming && (
                <div className="wplus-live-stream-buffering" role="status">
                    <span className="wplus-live-stream-spinner" />
                    <span className="wplus-live-stream-buffering__text">{ __( 'Loading…', 'wordplus-live-stream' ) }</span>
                </div>
            ) }
            { slow && (
                <div className="wplus-live-stream-slow" role="status">
                    <Icon name="signal" />
                    <p className="wplus-live-stream-slow__text">{ __( 'Your connection is too slow for the picture right now. The sound goes on.', 'wordplus-live-stream' ) }</p>
                    <div className="wplus-live-stream-slow__actions">
                        { unmute && <button type="button" className="wplus-live-stream-slow__button" onClick={ soundOn }><Icon name="volume-off" />{ __( 'Turn sound on', 'wordplus-live-stream' ) }</button> }
                        <button type="button" className="wplus-live-stream-slow__button" onClick={ () => client.retryPicture() }>
                            { _x( 'Try again', 'the picture, on a slow connection', 'wordplus-live-stream' ) }
                        </button>
                    </div>
                </div>
            ) }
            { picture && <StatsPanel /> }
            { unmute && ! slow && (
                <button type="button" className="wplus-live-stream-unmute" onClick={ soundOn }>
                    <Icon name="volume-off" />
                    { __( 'Turn sound on', 'wordplus-live-stream' ) }
                </button>
            ) }
        </div>
    );
}
