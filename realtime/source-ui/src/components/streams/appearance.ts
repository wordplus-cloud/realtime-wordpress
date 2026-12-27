import type {CSSProperties} from "react";

// How a stream looks, as a site configures it (the WordPress plugin's Appearance tab, which checks each
// value: WordPlus_Stream_Settings::clean_appearance). Every part is optional; what is left out keeps the
// stylesheet's look. The player checks again what reaches a style or an attribute.
export interface Appearance {
    // `auto` follows the visitor's system.
    theme? : 'light' | 'dark' | 'auto';
    // Buttons and highlights, and the Live badge, `#rrggbb`.
    accent? : string;
    live? : string;
    // Whether the Live badge shows over the picture while live (by default it does).
    liveBadge? : boolean;
    // Corners, in pixels.
    radius? : number;
    // The page's own font, or the device's.
    font? : 'theme' | 'system';
    // The player's shape: `auto` (the default) takes the picture's own, wide, standard or upright as from a phone, while
    // one picture fills the stage (several share a wide one); the others keep one shape whatever arrives.
    shape? : 'auto' | Shape;
    // Whether the player shows the stream's title, its time on air, and names on the video.
    title? : boolean;
    clock? : boolean;
    names? : boolean;
    // Whether viewers see how many are watching; hosts always do.
    viewers? : boolean;
    // A logo over the picture: an image's address, its corner and opacity in per cent, and its size and place as shares
    // of the picture, so it covers the same part of it in a player of any size: `logoWidth` in per cent of the
    // picture's width, its distance from the corner's side in per cent of the width (`logoInsetX`) and from its top or
    // bottom in per cent of the height (`logoInsetY`), each null or none for the player's own. The pixels of before
    // (`logoSize`, `logoX`, `logoY`) count as those of a picture LOGO_REFERENCE wide, where the shares are missing.
    logo? : string;
    logoPosition? : 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
    logoWidth? : number;
    logoInsetX? : number | null;
    logoInsetY? : number | null;
    logoOpacity? : number;
    logoSize? : number;
    logoX? : number | null;
    logoY? : number | null;
    // The image before a stream starts.
    cover? : string;
    // The chat's place on a computer's page: beside the stream when there is room, or always below it. Two more values
    // name a place on the page and one in the full screen at once, as sites saved them before each had its own:
    // `attached`, joined to the player beside it (chatJoined), and `over`, joined beside it on the page and over the
    // picture in the full screen (chatFull). Its height below the stream; what it shows.
    chat? : 'side' | 'below' | 'attached' | 'over';
    // Whether the chat is joined to the player on the page, with nothing between them: beside the picture and as tall as
    // it, or right under it, the details under both. Always where `chat` is `attached` or `over`.
    chatJoined? : boolean;
    // The chat in a computer's full screen: beside the picture (the default), or over its lower part. With it over the
    // picture there, an upright picture on the page has the chat over it too, where the chat is joined beside it. `chat`
    // `attached` or `over` says this one too.
    chatFull? : 'side' | 'over';
    // The chat's place on a phone's page: the same as on a computer (`same`, the default), under the picture and joined
    // to it (`under`), or over it (`over`), where the player is then most of the screen tall, the picture at its top and
    // the chat over its lower part. Over is Under on a phone held upright with a picture that is not upright (onScreen()).
    chatPhone? : 'same' | 'under' | 'over';
    // The chat in a phone's full screen: under the picture, or beside it held sideways (`under`), or over the picture
    // (`over`). By default, and where `chat` is `attached` or `over`, over it where a phone's page or a computer's full
    // screen has it over the picture, under it otherwise. Over is Under there too on a phone held upright with a picture
    // that is not upright.
    chatPhoneFull? : 'under' | 'over';
    // Where a computer's page shows the stream's details (its title, when it started, how many watch, the reactions and
    // sharing): under the player (`below`, the default), above the player and the chat (`above`), in the player with
    // its controls (`player`), as its full screen does, or nowhere (`none`), the reactions in the player's controls then.
    // A phone's page has them under the player, or nowhere with `none`. The full screen keeps its own.
    details? : 'below' | 'above' | 'player' | 'none';
    chatHeight? : number;
    avatars? : boolean;
    times? : boolean;
    emoji? : boolean;
    // The reactions viewers may send, each one emoji in the site's order, at most REACTIONS_MAX (none: no reactions; the
    // protocol's five without the setting), and whether they rise over the picture.
    reactions? : string[];
    floating? : boolean;
    // Whether viewers may also send any other emoji, from a picker after the offered reactions, and every emoji that
    // arrives rises over the picture (by default only the offered ones do).
    anyEmoji? : boolean;
}

// The player's shapes: wide, standard, upright.
export type Shape = '16:9' | '4:3' | '9:16';

// The shape a picture this size fits best: upright below square, standard up to about 3:2, wide above.
export function shapeOf( width : number, height : number ) : Shape {
    const ratio = width / height;
    if( ratio < 0.9 ) return '9:16';
    if( ratio < 1.5 ) return '4:3';
    return '16:9';
}

const HEX = /^#[0-9a-f]{6}$/i;

// Black or white, whichever reads better on the colour (WCAG's relative luminance).
export function contrastText( hex : string ) : string {
    const channel = ( i : number ) => {
        const c = parseInt( hex.slice( i, i + 2 ), 16 ) / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow( ( c + 0.055 ) / 1.055, 2.4 );
    };
    const luminance = 0.2126 * channel( 1 ) + 0.7152 * channel( 3 ) + 0.0722 * channel( 5 );

    // White wins down to a luminance of about 0.18, where both contrast equally.
    return luminance > 0.179 ? '#111111' : '#ffffff';
}

// An image's address the player may put in a style or an attribute: http or https, nothing that ends
// either. Null otherwise.
export function safeImage( url : unknown ) : string | null {
    if( typeof url !== 'string' || ! /^https?:\/\//i.test( url ) || /[\s"'()<>\\]/.test( url ) ) return null;
    return url;
}

const clamp = ( n : number, min : number, max : number ) => Math.min( max, Math.max( min, Math.round( n ) ) );

// Where the site puts the chat on each screen, and the details on a computer's page, every place its own: what a site
// saved before they were (`chat` alone, `attached` or `over`) read as it meant then, over the places of its own.
export interface Places {
    page : 'side' | 'below';
    joined : boolean;
    full : 'side' | 'over';
    phone : 'same' | 'under' | 'over';
    phoneFull : 'under' | 'over';
    details : 'below' | 'above' | 'player' | 'none';
}

export function placesOf( appearance : Appearance = {} ) : Places {
    const { chat } = appearance;
    // A place saved before says the page's and the full screens' at once, whatever else is there.
    const before = chat === 'attached' || chat === 'over';
    const full = before ? ( chat === 'over' ? 'over' : 'side' ) : appearance.chatFull === 'over' ? 'over' : 'side';
    const phone = appearance.chatPhone === 'under' || appearance.chatPhone === 'over' ? appearance.chatPhone : 'same';

    return {
        page: chat === 'below' ? 'below' : 'side',
        joined: before || appearance.chatJoined === true,
        full,
        phone,
        phoneFull: ! before && ( appearance.chatPhoneFull === 'under' || appearance.chatPhoneFull === 'over' ) ? appearance.chatPhoneFull
            : phone === 'over' || ( phone === 'same' && full === 'over' ) ? 'over' : 'under',
        details: appearance.details === 'above' || appearance.details === 'player' || appearance.details === 'none' ? appearance.details : 'below'
    };
}

// Whether a phone is held upright with a picture that is not upright: the shape the site fixes for the stream, or the
// picture's as it arrives (wide until then). There a phone's Over the picture is Under (onScreen()).
export function wideUpright( appearance : Appearance, picture : Shape, heldUpright : boolean ) : boolean {
    const shape = appearance.shape === '16:9' || appearance.shape === '4:3' || appearance.shape === '9:16' ? appearance.shape : picture;

    return heldUpright && shape !== '9:16';
}

// The appearance on this screen, a phone's or a computer's, on the page or in the player's full screen: `chat` and
// `chatJoined` where the chat is there, in the values the player and its stylesheet go by (`over` on the page joined
// beside the picture, over it where it is upright, as the full screen has it over the picture), and `details` where the
// details are. The same object where nothing changes.
// `wide`: a phone held upright with a picture that is not upright (wideUpright()), where the phone's Over the picture,
// on the page and in the full screen, is Under: such a picture fills only the
// top of the screen, and the chat over it would lie on the black under it.
export function onScreen( appearance : Appearance, phone : boolean, fullscreen = false, wide = false ) : Appearance {
    const places = placesOf( appearance );
    const under = phone && wide;
    const phonePage = under && places.phone === 'over' ? 'under' : places.phone;
    const phoneFull = under && places.phoneFull === 'over' ? 'under' : places.phoneFull;
    let chat : NonNullable<Appearance['chat']>;
    let joined = false;

    if( fullscreen ){
        chat = ( phone ? phoneFull : places.full ) === 'over' ? 'over' : 'side';
    } else if( phone && phonePage !== 'same' ){
        chat = phonePage === 'under' ? 'attached' : 'over';
        joined = true;
    } else {
        joined = places.joined;
        chat = places.page === 'below' ? 'below' : ! joined ? 'side' : places.full === 'over' ? 'over' : 'attached';
    }

    // A phone has them under the player, unless the site has none, and the full screen its own.
    const details = fullscreen ? 'below' : phone && places.details !== 'none' ? 'below' : places.details;
    if( chat === appearance.chat && joined === appearance.chatJoined && details === appearance.details ) return appearance;

    return { ...appearance, chat, chatJoined: joined, details };
}

// The appearance on a phone's page, or a computer's (onScreen()).
export const onPhone = ( appearance : Appearance, phone : boolean ) : Appearance => onScreen( appearance, phone );

// The classes on the theme root (.wplus-live-stream-theme), which the stylesheet keys the theme and layout to; and
// `wp-exclude-emoji`, which keeps WordPress from swapping the emoji inside for pictures of its own (with
// the WordPlus SDK's emoji guard, which the plugin loads before the player). `picture` is the shape of the picture as
// it arrives (the player's videoShape), which an `auto` shape takes.
export function themeClass( appearance : Appearance = {}, picture : Shape = '16:9' ) : string {
    const theme = appearance.theme === 'dark' || appearance.theme === 'auto' ? appearance.theme : 'light';
    const classes = [ 'wplus-live-stream-theme', 'wp-exclude-emoji', 'wplus-live-stream-theme--' + theme ];
    const shape = appearance.shape === '16:9' || appearance.shape === '4:3' || appearance.shape === '9:16' ? appearance.shape : picture;

    if( appearance.chat === 'below' ) classes.push( 'wplus-live-stream-theme--chat-below' );
    if( appearance.chat === 'attached' || appearance.chat === 'over' || appearance.chatJoined === true ) classes.push( 'wplus-live-stream-theme--chat-attached' );
    if( appearance.chat === 'over' ) classes.push( 'wplus-live-stream-theme--chat-over' );
    if( appearance.details === 'above' || appearance.details === 'player' ) classes.push( 'wplus-live-stream-theme--details-' + appearance.details );
    if( appearance.font === 'system' ) classes.push( 'wplus-live-stream-theme--system-font' );
    if( shape === '4:3' ) classes.push( 'wplus-live-stream-theme--standard' );
    if( shape === '9:16' ) classes.push( 'wplus-live-stream-theme--upright' );
    if( appearance.times === true ) classes.push( 'wplus-live-stream-theme--times' );
    if( appearance.avatars === false ) classes.push( 'wplus-live-stream-theme--no-avatars' );

    return classes.join( ' ' );
}

// The custom properties the colours, the corners and the chat's height set.
export function themeStyle( appearance : Appearance = {} ) : CSSProperties {
    const style : Record<string, string> = {};

    if( typeof appearance.accent === 'string' && HEX.test( appearance.accent ) ){
        style[ '--wplus-live-stream-accent' ] = appearance.accent;
        style[ '--wplus-live-stream-accent-text' ] = contrastText( appearance.accent );
    }

    if( typeof appearance.live === 'string' && HEX.test( appearance.live ) ){
        style[ '--wplus-live-stream-live' ] = appearance.live;
    }

    if( typeof appearance.radius === 'number' && Number.isFinite( appearance.radius ) ){
        style[ '--wplus-live-stream-radius' ] = clamp( appearance.radius, 0, 24 ) + 'px';
    }

    if( typeof appearance.chatHeight === 'number' && Number.isFinite( appearance.chatHeight ) ){
        style[ '--wplus-live-stream-chat-height' ] = clamp( appearance.chatHeight, 320, 900 ) + 'px';
    }

    return style as CSSProperties;
}

// How far a logo may sit from its corner's sides, in per cent of the picture's width or height: its middle is nearer
// that corner than any other.
export const LOGO_INSET_MAX = 50;

// How wide a logo may be, in per cent of the picture's width, and how wide it is unless the site says.
export const LOGO_WIDTH = { min: 2, max: 40, standard: 12 } as const;

// The picture the logo's pixels of before count in: as wide and as tall as a player that size.
export const LOGO_REFERENCE = { width: 800, height: 450 } as const;

// How far the pixels of before could set a logo from its corner's sides.
export const LOGO_OFFSET_MAX = 400;

// A share in per cent, to a tenth.
const tenth = ( value : number ) => Math.round( value * 10 ) / 10;

// The logo over the picture, where it goes and how it shows; null without one. `width`, `x` and `y` in per cent of the
// picture: its width, and its distance from the corner's side and from its top or bottom, null where the player keeps
// its own (14 pixels, and under the Live badge in the top left corner). Its opacity from 1 per cent, so a site can have
// it all but gone.
export function logoOf( appearance : Appearance = {} ) : { src : string, position : string, width : number, opacity : number, x : number | null, y : number | null } | null {
    const src = safeImage( appearance.logo );
    if( ! src ) return null;

    const positions = [ 'top-left', 'top-right', 'bottom-left', 'bottom-right' ];
    const number = ( value : unknown ) : value is number => typeof value === 'number' && Number.isFinite( value );
    // The share, else the pixels of before as their share of the reference picture.
    const share = ( value : unknown, pixels : unknown, across : number ) => number( value ) ? value : number( pixels ) ? pixels / across * 100 : null;
    const within = ( value : number, min : number, max : number ) => tenth( Math.min( max, Math.max( min, value ) ) );
    const inset = ( value : number | null ) => value === null ? null : within( value, 0, LOGO_INSET_MAX );
    const width = share( appearance.logoWidth, appearance.logoSize, LOGO_REFERENCE.width );

    return {
        src,
        position: positions.includes( appearance.logoPosition ?? '' ) ? appearance.logoPosition! : 'top-right',
        width: within( width ?? LOGO_WIDTH.standard, LOGO_WIDTH.min, LOGO_WIDTH.max ),
        opacity: clamp( number( appearance.logoOpacity ) ? appearance.logoOpacity : 80, 1, 100 ) / 100,
        x: inset( share( appearance.logoInsetX, appearance.logoX, LOGO_REFERENCE.width ) ),
        y: inset( share( appearance.logoInsetY, appearance.logoY, LOGO_REFERENCE.height ) )
    };
}
