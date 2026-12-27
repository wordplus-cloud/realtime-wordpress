import {useEffect, useRef, type CSSProperties, type RefObject} from "react";
import {useKeyboardFit, useTyping, type KeyboardFit} from "./keyboard.ts";
import type {EasyStreamClient} from "@wordplus/realtime-client/streams";
import {EasyStreamProvider, chatReached, useStream} from "./context.tsx";
import {Stage} from "./stage.tsx";
import {Chat} from "./chat.tsx";
import {HostNote} from "./host-note.tsx";
import {Info} from "./info.tsx";
import {InviteDialog} from "./controls.tsx";
import {Studio} from "./studio.tsx";
import {PlayerProvider, usePlayer, useShortcuts, type StreamTexts} from "./player.tsx";
import {ConfirmProvider} from "./dialog.tsx";
import {ShortcutList} from "./shortcuts.tsx";
import {themeClass, themeStyle, type Appearance} from "./appearance.ts";
import type {StreamSession} from "./sessions.ts";
import type {StreamRecording, StreamReplay} from "./recording.tsx";

export interface EasyStreamAppProps {
    client : EasyStreamClient;
    title? : string;
    scheduled? : number | null;
    // Its sessions, each a planned start and its own title (sessions.ts), in place of `scheduled` alone.
    sessions? : StreamSession[];
    // The stream's page, to share and put in calendars: the page's own address by default.
    url? : string;
    // Where a visitor who may not write logs in to chat.
    loginUrl? : string;
    // The image before the stream starts.
    cover? : string;
    // A still stream for a settings page (the embed's preview): nothing reaches beyond the player.
    preview? : boolean;
    // The site's logo may be dragged into place and sized over the host's own picture before going live, and the page
    // saves where (the logo's `wplus-live-stream-logo-move` and `wplus-live-stream-logo-size`): the WordPress plugin's studio, for those
    // who may change how streams look.
    placeLogo? : boolean;
    // Whether viewers may ask to come on stage (default false: guests on stage aren't in the first release).
    guests? : boolean;
    // Whether the stream has chat (default true).
    chat? : boolean;
    appearance? : Appearance;
    // Drawn as on a phone whatever the screen, a settings page's preview of one; by default as the screen is (PHONE).
    phone? : boolean;
    // Drawn as in the player's full screen, in its place, a settings page's preview of it.
    fullscreen? : boolean;
    // Where a host goes live with more room: the WordPress plugin's studio, for those who host the stream.
    studioUrl? : string;
    // Where the site is connected to the cloud, for a host whose page is unconnected (the WordPress plugin's Licence page).
    connectUrl? : string;
    // The stream's Better Messages chat room, where that is its chat: Better Messages' placeholder for it.
    room? : string;
    // The room takes only members, and this visitor isn't logged in: the chat asks them to log in.
    roomLogin? : boolean;
    // How far behind live its viewers watch, in seconds: as near as their connection allows without it. With `onDelay`,
    // which saves another with the stream, its host chooses it in the studio (DelayChoice).
    delay? : number;
    onDelay? : ( seconds : number ) => Promise<unknown>;
    // The stream's own words in place of the player's.
    texts? : StreamTexts;
    // Its recording, where the page records streams, and a recording of it to play once it has ended (recording.tsx).
    recording? : StreamRecording;
    replay? : StreamReplay;
    // Start the client on mount and stop it on unmount (default true).
    manage? : boolean;
}

interface FrameProps {
    root : RefObject<HTMLDivElement | null>;
    guests : boolean;
    studioHere? : boolean;
}

// The theme root's classes for a phone (PlayerProvider's `phone`): `--phone`, and `--phone-over` where the site puts the
// chat over the picture there, a tall player on the page. A preview of a phone's full screen is drawn as one held
// upright (`--portrait`), whatever the shape of the window it is in.
export const phoneClasses = ( player : { phone : boolean, phoneOver : boolean, preview? : boolean, fullscreen? : boolean } ) : string =>
    ( player.phone ? ' wplus-live-stream-theme--phone' : '' ) + ( player.phoneOver ? ' wplus-live-stream-theme--phone-over' : '' ) +
    ( player.phone && player.preview && player.fullscreen ? ' wplus-live-stream-theme--portrait' : '' );

// While typing with the keyboard up (useKeyboardFit()): the tall player as tall as the room above the keyboard, and the
// chat under the picture as tall as what the picture leaves of it, each by the height the stylesheet takes for it (the
// chat under the picture is the site's chat height, the light chat and a Better Messages room alike).
export const tallStyle = ( fit : KeyboardFit ) : CSSProperties =>
    fit.tallHeight !== null ? { [ '--wplus-live-stream-phone-height' as string ]: fit.tallHeight + 'px' } : {};

export const sideStyle = ( fit : KeyboardFit ) : CSSProperties | undefined =>
    fit.sideHeight !== null ? { [ '--wplus-live-stream-chat-height' as string ]: fit.sideHeight + 'px' } : undefined;

function Frame( props : FrameProps ){
    const state = useStream();
    const player = usePlayer();
    const shortcuts = useShortcuts( player );
    // A host goes live in the studio the page names (the WordPress plugin's, in the admin), shown the way to it over
    // the stream, or in the page's own Studio part, which their picture then shows the host's moments for; only a page
    // that names no studio (another platform's) carries the studio in the stream itself.
    const hosting = state.you?.role === 'host';
    const host = hosting && ! player.studioUrl;
    const hostScreens = host || ( hosting && Boolean( props.studioHere ) );
    const chat = player.hasChat && ! player.chatHidden;
    // The appearance as this screen has it: a phone's, where the site puts the chat apart for phones.
    const theme = themeClass( player.appearance, player.videoShape );
    // The chat over the picture (Appearance.chat `over`): in the full screen, and on the page over an upright picture,
    // a phone's, or on a phone where the site puts it over the picture there (a tall player), with the light chat. A
    // wide picture on the page is too low for words over it, and a Better Messages room keeps its own colours there.
    const onPicture = player.appearance.chat === 'over' && chat && ( player.fullscreen || ( ! player.room && ( player.phoneOver || theme.includes( 'wplus-live-stream-theme--upright' ) ) ) );
    // The details above the player and the chat, where the site puts them there on a computer's page (onScreen()).
    const above = player.appearance.details === 'above';
    // Typing on a phone, the keyboard up: what stays in sight above it (keyboard.ts). Not in a settings page's preview of
    // a phone, where no keyboard rises: its window's room took the preview's full screen as tall as the window, out of the
    // phone's frame, at a click in its field.
    const typing = useTyping( props.root, player.phone && ! player.preview );
    const fit = useKeyboardFit( typing, {
        fullscreen: player.fullscreen,
        tall: onPicture && player.phoneOver && ! player.fullscreen,
        stage: () => props.root.current?.querySelector<HTMLElement>( '.wplus-live-stream-stage' ) ?? null,
        side: () => props.root.current?.querySelector<HTMLElement>( '.wplus-live-stream-app__side' ) ?? null
    } );

    // The theme root carries the colours, so the dialog has them too, and it is what goes full screen, the
    // dialog with it. The dialog sits outside the shell: a container-query box would confine a fixed
    // overlay to itself.
    return (
        <div
            ref={ props.root }
            className={ theme + phoneClasses( player ) + ( player.fullscreen ? ' wplus-live-stream-theme--full' : '' ) + ( onPicture ? ' wplus-live-stream-theme--chat-on-picture' : '' ) }
            style={ { ...themeStyle( player.appearance ), ...tallStyle( fit ) } }
            onKeyDown={ shortcuts }
        >
            <ConfirmProvider>
                <HostNote hidden={ props.studioHere } />
                <div className={ fit.shellClass } style={ fit.shellStyle }>
                    <div className={ 'wplus-live-stream-app' + ( host ? ' wplus-live-stream-app--host' : '' ) + ( chat ? '' : ' wplus-live-stream-app--no-chat' ) }>
                        { above && <Info guests={ props.guests } /> }
                        <div className="wplus-live-stream-app__main">
                            <Stage studio={ hostScreens } />
                            { ! above && <Info guests={ props.guests } /> }
                            { host && <Studio /> }
                        </div>
                        { chat && <aside className="wplus-live-stream-app__side" style={ sideStyle( fit ) }><Chat /></aside> }
                    </div>
                </div>
                <InviteDialog />
                <ShortcutList />
            </ConfirmProvider>
        </div>
    );
}

// The stream in one piece, inside an EasyStreamProvider: on its own (EasyStreamApp), or among parts of the same
// stream on a page (parts.tsx).
// `studioHere`: the page has the stream's studio as a part of its own (the Studio block), which a host goes live from.
export function AllInOne( props : Omit<EasyStreamAppProps, 'client' | 'manage'> & { guests : boolean, chat : boolean, appearance : Appearance, studioHere? : boolean } ){
    const state = useStream();
    const root = useRef<HTMLDivElement>( null );

    return (
        <PlayerProvider
            root={ root }
            title={ props.title }
            scheduled={ props.scheduled }
            sessions={ props.sessions }
            url={ props.url }
            loginUrl={ props.loginUrl }
            cover={ props.cover }
            preview={ props.preview }
            placeLogo={ props.placeLogo }
            appearance={ props.appearance }
            studioUrl={ props.studioUrl }
            connectUrl={ props.connectUrl }
            room={ props.room }
            roomLogin={ props.roomLogin }
            texts={ props.texts }
            delay={ props.delay }
            onDelay={ props.onDelay }
            recording={ props.recording }
            replay={ props.replay }
            chat={ props.chat && chatReached( state ) }
            phone={ props.phone }
            fullscreen={ props.fullscreen }
        >
            <Frame root={ root } guests={ props.guests } studioHere={ props.studioHere } />
        </PlayerProvider>
    );
}

// The whole thing: the stream, chat beside it, and the studio for a host.
export function EasyStreamApp( props : EasyStreamAppProps ){
    const { client, manage = true } = props;

    useEffect( () => {
        if( ! manage ) return;
        void client.start();
        return () => client.stop();
    }, [ client, manage ] );

    return (
        <EasyStreamProvider client={ client }>
            <AllInOne
                title={ props.title }
                scheduled={ props.scheduled }
                sessions={ props.sessions }
                url={ props.url }
                loginUrl={ props.loginUrl }
                cover={ props.cover }
                preview={ props.preview }
                placeLogo={ props.placeLogo }
                guests={ props.guests ?? false }
                chat={ props.chat ?? true }
                appearance={ props.appearance ?? {} }
                studioUrl={ props.studioUrl }
                connectUrl={ props.connectUrl }
                room={ props.room }
                roomLogin={ props.roomLogin }
                texts={ props.texts }
                delay={ props.delay }
                onDelay={ props.onDelay }
                recording={ props.recording }
                replay={ props.replay }
                phone={ props.phone }
                fullscreen={ props.fullscreen }
            />
        </EasyStreamProvider>
    );
}
