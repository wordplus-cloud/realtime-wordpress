import {useEffect, useSyncExternalStore} from "react";
import type {EasyStreamClient, EasyStreamState} from "@wordplus/realtime-client/streams";
import {__} from "./i18n.ts";
import {oneOf, readPref, writePref} from "./prefs.ts";

// How a host streams from outside the browser, as they last said it here: OBS over WHIP, or any app or device over RTMP,
// an older OBS among them. Asked only where the cloud takes RTMP (`encoder.rtmp`), and everywhere else it is OBS.

export type EncoderApp = 'obs' | 'rtmp';

const valid = oneOf<EncoderApp>( 'obs', 'rtmp' );
const listeners = new Set<() => void>();
// The choice where the browser keeps nothing (a private window): it holds for this page.
let unkept : EncoderApp | null = null;

const chosen = () : EncoderApp => unkept ?? readPref( 'encoder', 'obs', valid );

export function chooseEncoderApp( app : EncoderApp ){
    unkept = null;
    writePref( 'encoder', app );
    if( chosen() !== app ) unkept = app;
    listeners.forEach( ( tell ) => tell() );
}

const subscribe = ( tell : () => void ) => {
    listeners.add( tell );
    return () => { listeners.delete( tell ); };
};

// Whether the stream's encoder is an app or device that sends RTMP, for the words that name it.
export const rtmpApp = ( state : EasyStreamState ) : boolean => state.encoder?.rtmp !== undefined && chosen() === 'rtmp';
export function useRtmpApp( state : EasyStreamState ) : boolean {
    useSyncExternalStore( subscribe, chosen, chosen );
    return rtmpApp( state );
}

// The engine knows the way too, from before the host streams from an app: the cloud is told it with the key, as more may be
// sent over RTMP. An engine before it sends Full HD at most either way.
export function useEncoderWay( client : EasyStreamClient ){
    const app = useSyncExternalStore( subscribe, chosen, chosen );
    useEffect( () => { client.setEncoderWay?.( app === 'rtmp' ? 'rtmp' : 'whip' ); }, [ client, app ] );
}

// Its picture has not come yet. An app over RTMP is heard of as it connects (`coming`), seconds before.
export const waitingFor = ( rtmp : boolean, coming = false ) : string => coming ? __( 'Your app is connected. Its picture is on its way…', 'wordplus-live-stream' ) : rtmp ? __( 'Waiting for your app…', 'wordplus-live-stream' ) : __( 'Waiting for OBS…', 'wordplus-live-stream' );
