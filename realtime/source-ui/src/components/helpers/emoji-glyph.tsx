// Shared by the live streams and the calls' reactions, so outside streams/, which the call screens' script never takes
// in (scripts/build.mjs). React by name: Better Messages builds the call screens with the classic JSX runtime, where
// JSX is React.createElement (test/call-reactions.test.tsx).
import React, {useEffect, useState} from "react";
import {host} from "../../host.ts";
import {sharedEmoji, type EmojiImage} from "../../inc/shared-page.ts";

// One emoji, as the chat draws its emoji: a reaction on its button and rising over the picture. The app's own drawing
// where it has one (UiHost.Emoji: Better Messages', from the sheet its chat draws), whatever other plugins put on the
// page; else the page's shared set.
export function EmojiGlyph( props : { emoji : string } ){
    const { Emoji } = host();

    return Emoji ? <Emoji emoji={ props.emoji } /> : <SharedEmojiGlyph emoji={ props.emoji } />;
}

// In the site's set where the page has one (window.wordplusEmoji, the WordPlus SDK's). The device's own until the set's
// index has loaded, and where the site draws the device's own.
function SharedEmojiGlyph( props : { emoji : string } ){
    const emoji = sharedEmoji();
    const [ ready, setReady ] = useState( false );

    useEffect( () => {
        if( ! emoji || ready ) return;
        let current = true;
        void emoji.ready().then( ( ok ) => {
            if( current && ok ) setReady( true );
        } );
        return () => {
            current = false;
        };
    }, [ emoji, ready ] );

    const image = emoji && ready ? emoji.split( props.emoji ).find( ( part ) : part is EmojiImage => typeof part !== 'string' ) : undefined;

    return image
        ? <img className="wplus-live-stream-emoji-image" src={ image.src } alt={ props.emoji } draggable={ false } />
        : <>{ props.emoji }</>;
}
