import {useState} from "react";
import {__, _x} from "./i18n.ts";
import {useClient, useStream} from "./context.tsx";
import {Icon, type IconName} from "./icons.tsx";
import {DialogBox} from "./dialog.tsx";
import {offeredReactions} from "./reactions.ts";
import {EmojiGlyph} from "../helpers/emoji-glyph.tsx";
import {EmojiPicker} from "./chat.tsx";
import {usePlayer} from "./player.tsx";
import {errorText, reactionName} from "./words.ts";

// What a viewer does under the picture, and the host's invitation on stage. The host's studio is
// studio.tsx.

function Toggle( props : { on : boolean, label : string, icon? : IconName, onChange : ( on : boolean ) => void, disabled? : boolean } ){
    return (
        <button
            type="button"
            className={ 'wplus-live-stream-button' + ( props.on ? ' wplus-live-stream-button--on' : ' wplus-live-stream-button--off' ) }
            aria-pressed={ props.on }
            disabled={ props.disabled }
            onClick={ () => props.onChange( ! props.on ) }
        >
            { props.icon && <Icon name={ props.icon } /> }
            { props.label }
        </button>
    );
}


// Whether a viewer has something to do with the stage here: their camera, sound and leaving while on it, or asking to
// come on it, where the stream takes guests (the page's word, and the cloud's, which holds to the grant: `stage`).
export function onStageControls( state : ReturnType<typeof useStream>, guests? : boolean ) : boolean {
    if( state.status !== 'ready' || state.stream?.state === 'ended' ) return false;
    if( state.onStage ) return true;

    return Boolean( state.you?.identity.startsWith( 'u:' ) ) && state.stream?.state === 'live' && guests !== false && state.you?.stage !== false;
}

// A viewer's controls: reactions (unless the player has them, `reactions` false), asking to come on stage (when the
// stream takes guests), and on stage, their devices.
export function ViewerControls( props : { guests? : boolean, reactions? : boolean } ){
    const client = useClient();
    const state = useStream();
    const { appearance } = usePlayer();

    if( state.status !== 'ready' || state.stream?.state === 'ended' ) return null;

    const signedIn = state.you?.identity.startsWith( 'u:' );
    const live = state.stream?.state === 'live';
    // The page's word, and the cloud's, which holds to the grant (`stage`).
    const guests = props.guests !== false && state.you?.stage !== false;
    // None while the stream takes none (its setting, which can change during it).
    const reactions = state.reactionsOn && props.reactions !== false ? offeredReactions( appearance ) : [];
    // Any other emoji too, from the picker after them, where the site lets viewers send any.
    const any = state.reactionsOn && props.reactions !== false && appearance.anyEmoji === true;

    return (
        <>
            { ( reactions.length > 0 || any ) && (
                <div className="wplus-live-stream-reactions" role="group" aria-label={ __( 'Reactions', 'wordplus-live-stream' ) }>
                    { reactions.map( ( kind ) => (
                        <button key={ kind } type="button" className="wplus-live-stream-reaction" aria-label={ reactionName( kind ) } data-wplus-live-stream-tip={ reactionName( kind ) } onClick={ () => client.react( kind ) }>
                            <EmojiGlyph emoji={ kind } />
                        </button>
                    ) ) }
                    { any && <EmojiPicker onPick={ ( emoji ) => client.react( emoji ) } label={ __( 'More reactions', 'wordplus-live-stream' ) } icon="plus" className="wplus-live-stream-reaction wplus-live-stream-reaction--more" /> }
                </div>
            ) }

            { state.onStage ? (
                <>
                    <Toggle on={ state.devices.camera } icon={ state.devices.camera ? 'camera' : 'camera-off' } label={ __( 'Video', 'wordplus-live-stream' ) } onChange={ ( on ) => void client.setCamera( on ) } />
                    <Toggle on={ state.devices.microphone } icon={ state.devices.microphone ? 'mic' : 'mic-off' } label={ _x( 'Sound', 'how the microphone is sent, in the studio', 'wordplus-live-stream' ) } onChange={ ( on ) => void client.setMicrophone( on ) } />
                    <button type="button" className="wplus-live-stream-button wplus-live-stream-button--danger" onClick={ () => void client.leaveStage() }>{ __( 'Leave stage', 'wordplus-live-stream' ) }</button>
                </>
            ) : signedIn && live && guests ? (
                <button type="button" className={ 'wplus-live-stream-button' + ( state.handRaised ? ' wplus-live-stream-button--on' : '' ) } aria-pressed={ state.handRaised } onClick={ () => void client.raiseHand( ! state.handRaised ) }>
                    <Icon name="hand" />
                    { state.handRaised ? __( 'Lower hand', 'wordplus-live-stream' ) : __( 'Ask to join on stage', 'wordplus-live-stream' ) }
                </button>
            ) : null }
        </>
    );
}

export function InviteDialog(){
    const client = useClient();
    const state = useStream();
    const [ error, setError ] = useState( '' );

    if( ! state.invited && ! error ) return null;

    if( error ){
        return (
            <DialogBox
                labelId="wplus-live-stream-invite-title"
                title={ __( 'You could not join the stage', 'wordplus-live-stream' ) }
                onCancel={ () => setError( '' ) }
                actions={ <button type="button" className="wplus-live-stream-button" onClick={ () => setError( '' ) }>{ __( 'OK', 'wordplus-live-stream' ) }</button> }
            >
                <p>{ error }</p>
            </DialogBox>
        );
    }

    return (
        <DialogBox
            labelId="wplus-live-stream-invite-title"
            title={ __( 'The host invites you on stage', 'wordplus-live-stream' ) }
            onCancel={ () => client.declineStage() }
            actions={ (
                <>
                    <button type="button" className="wplus-live-stream-button" onClick={ () => client.declineStage() }>{ __( 'Not now', 'wordplus-live-stream' ) }</button>
                    <button type="button" className="wplus-live-stream-button wplus-live-stream-button--primary" onClick={ async () => {
                        const reply = await client.acceptStage();
                        if( ! reply.ok ) setError( errorText( reply.error, __( 'Something went wrong', 'wordplus-live-stream' ) ) );
                    } }>{ __( 'Join stage', 'wordplus-live-stream' ) }</button>
                </>
            ) }
        >
            <p>{ __( 'Your camera and microphone will be live for everyone watching.', 'wordplus-live-stream' ) }</p>
        </DialogBox>
    );
}
