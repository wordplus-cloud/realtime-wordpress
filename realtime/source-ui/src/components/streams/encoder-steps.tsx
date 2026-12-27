import {useId, useState, type ReactNode} from "react";
import {chooseEncoderApp, type EncoderApp} from "./encoder-app.ts";
import {many} from "./cost.tsx";
import {count} from "./format.ts";
import {__, _nx, _x, sprintf} from "./i18n.ts";
import {Icon} from "./icons.tsx";

// What a host does in OBS, or in another app or device, to stream from it: how it connects, its address and key, what to set and
// the start. The panel that shows them, with what arrives, is the studio's (studio.tsx, EncoderPanel).

export function CopyField( props : { label : string, value : string, secret? : boolean, action? : ReactNode } ){
    const id = useId();
    const [ shown, setShown ] = useState( ! props.secret );
    const [ copied, setCopied ] = useState( false );

    const copy = async () => {
        try {
            await navigator.clipboard.writeText( props.value );
            setCopied( true );
            setTimeout( () => setCopied( false ), 2000 );
        } catch ( e ) {
            // No clipboard here (a page that isn't https): the field can still be selected and copied.
        }
    };

    return (
        <div className="wplus-live-stream-encoder__field">
            <div className="wplus-live-stream-encoder__label">
                <label htmlFor={ id }>{ props.label }</label>
                { props.action }
            </div>
            <div className="wplus-live-stream-controls__row">
                <input id={ id } className="wplus-live-stream-input" type={ shown ? 'text' : 'password' } readOnly autoComplete="off" value={ props.value } onFocus={ ( e ) => e.currentTarget.select() } />
                { props.secret && (
                    <button type="button" className="wplus-live-stream-button wplus-live-stream-button--small" onClick={ () => setShown( ! shown ) }>{ shown ? __( 'Hide', 'wordplus-live-stream' ) : __( 'Show', 'wordplus-live-stream' ) }</button>
                ) }
                <button type="button" className="wplus-live-stream-button wplus-live-stream-button--small" onClick={ () => void copy() }>
                    <Icon name={ copied ? 'check' : 'copy' } />
                    { copied ? __( 'Copied', 'wordplus-live-stream' ) : __( 'Copy', 'wordplus-live-stream' ) }
                </button>
            </div>
        </div>
    );
}

// How the host's app connects, where the cloud takes RTMP. WHIP first: OBS sends its picture as it is, with the smaller
// copies viewers on slow connections need. RTMP is what every other app and device has, and an OBS before version 30.
export function WayChoice( props : { rtmp : boolean, labelledBy : string } ){
    const id = useId();
    const way = ( app : EncoderApp, name : string, about : string ) => (
        <label className="wplus-live-stream-ways__one">
            <input type="radio" name={ id } value={ app } checked={ props.rtmp === ( app === 'rtmp' ) } onChange={ () => chooseEncoderApp( app ) } />
            <strong>{ name }</strong>
            <small>{ about }</small>
        </label>
    );
    return (
        <div className="wplus-live-stream-ways" role="radiogroup" aria-labelledby={ props.labelledBy }>
            { way( 'obs', 'WHIP', __( 'OBS version 30 and newer', 'wordplus-live-stream' ) ) }
            { way( 'rtmp', 'RTMP', __( 'Any other app or device, and older OBS', 'wordplus-live-stream' ) ) }
        </div>
    );
}

// What a live minute over RTMP takes, for a host who is told what the stream costs, before it is live (cost.tsx says it then).
export function RtmpPrice( props : { perMinute : number | undefined, quality : string } ){
    const { perMinute, quality } = props;
    if( ! perMinute ) return null;
    return (
        <p className="wplus-live-stream-encoder__price">{ sprintf(
            _nx( 'While you are live, RTMP takes %1$s credit a minute in %2$s, besides your viewers. WHIP takes none.', 'While you are live, RTMP takes %1$s credits a minute in %2$s, besides your viewers. WHIP takes none.',
                many( perMinute ), 'what streaming over RTMP takes, and the resolution (15, 1440p)', 'wordplus-live-stream' ),
            count( perMinute ), quality
        ) }</p>
    );
}

// Where each setting is in the apps people stream with, a page an app.
const GUIDES = 'https://stream.wordplus.cloud/docs/apps/';

const withKey = ( server : string, key : string ) => server.replace( /\/+$/, '' ) + '/' + key;

// Some apps have a field for each, others one for both, with the key after the address (Larix Broadcaster).
export function RtmpFields( props : { server : string, streamKey : string, newKey : ReactNode } ){
    const { server, streamKey, newKey } = props;
    const [ one, setOne ] = useState( false );

    return (
        <>
            <p>{ __( 'In your app or device, choose a custom RTMP server. In OBS, open Settings → Stream and choose Custom as the service.', 'wordplus-live-stream' ) }</p>
            <p><a className="wplus-live-stream-encoder__link" href={ GUIDES } target="_blank" rel="noopener noreferrer">{ __( 'Guides with pictures for OBS, Streamlabs, Ecamm Live and other apps', 'wordplus-live-stream' ) }</a></p>
            { one ? <CopyField key="one" label={ __( 'Address with the stream key', 'wordplus-live-stream' ) } value={ withKey( server, streamKey ) } secret action={ newKey } /> : <>
                <CopyField key="server" label={ __( 'Server', 'wordplus-live-stream' ) } value={ server } />
                <CopyField key="key" label={ __( 'Stream key', 'wordplus-live-stream' ) } value={ streamKey } secret action={ newKey } />
            </> }
            <button type="button" className="wplus-live-stream-encoder__link" onClick={ () => setOne( ! one ) }>
                { one ? __( 'My app has a field for each', 'wordplus-live-stream' ) : __( 'My app has one field for both', 'wordplus-live-stream' ) }
            </button>
        </>
    );
}

// What to set, a name and its value each, under where it is set in OBS (`at`).
export interface Settings { at? : string; rows : ReadonlyArray<readonly [ string, string ]>; }

export function SettingsList( props : { groups : readonly Settings[] } ){
    return (
        <div className="wplus-live-stream-settings">
            { props.groups.map( ( group, i ) => (
                <div key={ i } className="wplus-live-stream-settings__group">
                    { group.at && <p className="wplus-live-stream-settings__at">{ group.at }</p> }
                    <dl>
                        { group.rows.map( ( [ name, value ] ) => <div key={ name }><dt>{ name }</dt><dd>{ value }</dd></div> ) }
                    </dl>
                </div>
            ) ) }
        </div>
    );
}

export const kbps = ( n : string ) => sprintf( _x( '%s kbps', 'kilobits per second', 'wordplus-live-stream' ), n );
export const seconds = ( n : number ) => sprintf( _x( '%d s', 'seconds', 'wordplus-live-stream' ), n );
const fps = ( n : number ) => sprintf( _x( '%d fps', 'frames per second', 'wordplus-live-stream' ), n );

// An app or device that sends RTMP sends one picture, and the cloud makes the smaller ones viewers on slow connections
// need: no layers to set, nor B-frames, which the cloud takes out.
export const rtmpSettings = ( size : string, bitrate : string ) : Settings[] => [ { rows: [
    [ __( 'Resolution', 'wordplus-live-stream' ), size ],
    [ __( 'Frame rate', 'wordplus-live-stream' ), fps( 30 ) ],
    [ __( 'Bitrate', 'wordplus-live-stream' ), kbps( bitrate ) ],
    [ __( 'Keyframe interval', 'wordplus-live-stream' ), seconds( 2 ) ],
    [ __( 'Video codec', 'wordplus-live-stream' ), 'H.264' ],
    [ __( 'Audio codec', 'wordplus-live-stream' ), 'AAC' ]
] } ];

// OBS over WHIP: its settings under their own names, by the page of its Settings each is on.
export const obsSettings = ( size : string, bitrate : string ) : Settings[] => [
    { at: _x( 'Settings → Stream', 'a page of the settings of OBS, as OBS names it', 'wordplus-live-stream' ), rows: [
        [ _x( 'Total Layers', 'a setting of OBS, as OBS names it', 'wordplus-live-stream' ), '3' ]
    ] },
    { at: _x( 'Settings → Video', 'a page of the settings of OBS, as OBS names it', 'wordplus-live-stream' ), rows: [
        [ _x( 'Output (Scaled) Resolution', 'a setting of OBS, as OBS names it', 'wordplus-live-stream' ), size ],
        [ 'FPS', '30' ]
    ] },
    { at: _x( 'Settings → Output, Advanced mode', 'a page of the settings of OBS, as OBS names it', 'wordplus-live-stream' ), rows: [
        [ __( 'Bitrate', 'wordplus-live-stream' ), kbps( bitrate ) ],
        [ _x( 'Keyframe Interval', 'a setting of OBS, as OBS names it', 'wordplus-live-stream' ), seconds( 1 ) ],
        [ _x( 'Max B-frames', 'a setting of OBS, as OBS names it', 'wordplus-live-stream' ), '0' ]
    ] }
];
