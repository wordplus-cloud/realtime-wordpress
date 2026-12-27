import {useState} from "react";
import {__, _nx, _x, sprintf} from "./i18n.ts";
import type {EasyStreamState} from "@wordplus/realtime-client/streams";
import {useStream} from "./context.tsx";
import {count, relative} from "./format.ts";
import {Icon} from "./icons.tsx";
import {pageUrl, usePlayer, useNow} from "./player.tsx";
import {onStageControls, ViewerControls} from "./controls.tsx";
import {screenFor} from "./screens.tsx";

// Under the picture: the stream's title, when it went live and how many watch, and what a viewer can do
// (react, share, ask to come on stage). Above the player and the chat where the site puts the details there, and in
// the player where it puts them in it (inPlayer()).

// Sharing the page: the device's own share sheet where there is one, else the link copied, said for two seconds.
function useShare() : { share : () => void, copied : boolean } {
    const { title, url } = usePlayer();
    const [ copied, setCopied ] = useState( false );

    const share = async () => {
        const link = pageUrl( url );

        if( typeof navigator.share === 'function' ){
            try {
                await navigator.share( { title: title || undefined, url: link } );
                return;
            } catch ( e ) {
                // Closed, or not allowed here: a copied link instead, unless the person closed it.
                if( ( e as Error ).name === 'AbortError' ) return;
            }
        }

        try {
            await navigator.clipboard.writeText( link );
            setCopied( true );
            setTimeout( () => setCopied( false ), 2000 );
        } catch ( e ) {
            // No clipboard either (a page that isn't https): nothing more to try.
        }
    };

    return { share: () => void share(), copied };
}

function Share(){
    const { share, copied } = useShare();

    return (
        <button type="button" className="wplus-live-stream-button wplus-live-stream-button--quiet" onClick={ share } aria-live="polite">
            <Icon name={ copied ? 'check' : 'share' } />
            { copied ? __( 'Link copied', 'wordplus-live-stream' ) : __( 'Share', 'wordplus-live-stream' ) }
        </button>
    );
}

// Sharing from the player's bar, where the details are in the player.
export function ShareButton(){
    const { share, copied } = useShare();
    const label = copied ? __( 'Link copied', 'wordplus-live-stream' ) : __( 'Share', 'wordplus-live-stream' );

    return (
        <button type="button" className="wplus-live-stream-icon-button" aria-label={ label } data-wplus-live-stream-tip={ label } onClick={ share } aria-live="polite">
            <Icon name={ copied ? 'check' : 'share' } />
        </button>
    );
}

// Whether the player shows the details on this screen (Appearance.details `player`, a computer's page) while it shows
// the picture: the title and how many watch over the picture with its controls, the reactions and sharing in its bar,
// as its full screen has them. A screen in place of the picture (before the start, waiting, after the end) has no bar
// for them, so there they stay under the player, sharing with them.
export const inPlayer = ( player : { appearance : { details? : string }, fullscreen : boolean }, picture : boolean ) : boolean =>
    player.appearance.details === 'player' && ! player.fullscreen && picture;

// Whether the site shows no details on this screen's page (Appearance.details `none`): nothing of them under the player
// at any moment, the reactions in the player's controls. The full screen keeps its own.
export const detailsHidden = ( player : { appearance : { details? : string }, fullscreen : boolean } ) : boolean =>
    player.appearance.details === 'none' && ! player.fullscreen;

// Whether the stage shows the picture rather than a screen of the moment (Stage's own, for the parts around it).
export const showsPicture = ( state : EasyStreamState, player : { scheduled? : number | null } ) : boolean =>
    screenFor( state, player.scheduled ) === null;

// Which of it shows (a Stream details block's choice): all of it by default.
export interface InfoShows {
    title? : boolean;
    meta? : boolean;
    actions? : boolean;
}

export function Info( props : { guests : boolean, show? : InfoShows } ){
    const state = useStream();
    const player = usePlayer();
    const now = useNow( 30000 );
    const stream = state.stream;
    const host = state.you?.role === 'host';
    const show = props.show ?? {};
    const titled = show.title !== false && Boolean( player.title ) && player.appearance.title !== false;
    const counted = show.meta !== false && ( player.appearance.viewers !== false || host ) && state.status === 'ready' && stream?.state !== 'ended';

    // The details in the player, or none: under it only what a viewer does on stage, while there is something; nothing
    // else.
    if( detailsHidden( player ) || inPlayer( player, showsPicture( state, player ) ) ){
        if( host || show.actions === false || ! onStageControls( state, props.guests ) ) return null;

        return (
            <div className="wplus-live-stream-info wplus-live-stream-info--stage">
                <div className="wplus-live-stream-info__actions"><ViewerControls guests={ props.guests } reactions={ false } /></div>
            </div>
        );
    }

    const when = show.meta === false ? ''
        : stream?.state === 'live' && stream.started_at
            ? sprintf( _x( 'Started %s', 'a time, as "12 minutes ago"', 'wordplus-live-stream' ), relative( stream.started_at, now ) )
            : stream?.state === 'ended' && stream.ended_at
                ? sprintf( _x( 'Ended %s', 'a time, as "5 minutes ago"', 'wordplus-live-stream' ), relative( stream.ended_at, now ) )
                : '';

    return (
        <div className="wplus-live-stream-info">
            <div className="wplus-live-stream-info__text">
                { titled && <h2 className="wplus-live-stream-info__title">{ player.title }</h2> }
                { ( when || counted ) && (
                    <p className="wplus-live-stream-info__meta">
                        { when && <span>{ when }</span> }
                        { counted && (
                            <span className="wplus-live-stream-info__count">
                                { sprintf( _nx( '%s watching', '%s watching', state.viewers, 'how many people watch', 'wordplus-live-stream' ), count( state.viewers ) ) }
                            </span>
                        ) }
                    </p>
                ) }
            </div>
            { state.status === 'ready' && show.actions !== false && (
                <div className="wplus-live-stream-info__actions">
                    { ! host && <ViewerControls guests={ props.guests } /> }
                    <Share />
                </div>
            ) }
        </div>
    );
}
