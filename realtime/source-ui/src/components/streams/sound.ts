import type {EasyStreamClient} from "@wordplus/realtime-client/streams";
import type {Player} from "./player.tsx";

// A browser can have refused sound even when the viewer last left it on. Show silence and use that first
// gesture to start sound, without saving the refusal as a preference. The bar, call dock and keys do the same.
export function soundControls( player : Player, client : EasyStreamClient, blocked : boolean ){
    const silent = blocked || player.muted || player.volume === 0;
    const toggle = () => {
        if( blocked ) startSound( client );
        player.setMuted( ! silent );
    };
    const setVolume = ( volume : number ) => {
        if( blocked && volume > 0 ) startSound( client );
        player.setVolume( volume );
    };
    return { silent, level: silent ? 0 : player.volume, toggle, setVolume };
}

// Sound elements made ahead of the sounds that play in them, so one tap is enough for every sound of a stream.
//
// Safari plays a sound only in an element that was there as the person tapped, or within a few seconds of the tap. A
// sound that came later (a guest's, a shared tab's, and the host's own as a stream moves between the chunks and WebRTC,
// where each is a new element) was refused, and Turn sound on came back over the picture (seen in iOS 27's Safari,
// 2026-12-19). So the tap that turns the sound on makes spare elements, and later sounds play in those.

// More than the sounds that come at once, a move to WebRTC with a few people on the stage.
const SPARE_SOUNDS = 6;

const spares : HTMLAudioElement[] = [];
const tapped = new WeakSet<HTMLAudioElement>();
let turnedOn = false;

// Where the spares wait, out of the page. In an element of their own, as the RTC client gives a sound element it knows
// that is in none to the next track that asks for one.
let home : HTMLElement | null = null;

function keepSound( element : HTMLAudioElement ){
    home ??= document.createElement( 'div' );
    home.append( element );
    spares.push( element );
}

// Within a tap, before anything is awaited: the browser takes the elements made and loaded in it as played by the person.
export function spareSounds(){
    if( ! turnedOn ) return;
    while( spares.length < SPARE_SOUNDS ){
        const element = document.createElement( 'audio' );
        element.load();
        tapped.add( element );
        keepSound( element );
    }
}

// The person's tap that turns the sound on, every one that comes later with it. For a Turn sound on of your own too, in
// its click handler, in place of client.startAudio().
export function startSound( client : EasyStreamClient ){
    turnedOn = true;
    spareSounds();
    void client.startAudio();
}

// The element the next sound plays in: a spare, or a new one, which the browser may refuse until a tap.
export function takeSound() : HTMLAudioElement {
    const element = spares.shift() ?? document.createElement( 'audio' );
    element.autoplay = true;
    return element;
}

// A sound that ended, its track taken off. An element made in a tap is kept for the next one, as new.
export function returnSound( element : HTMLAudioElement ){
    element.remove();
    if( ! tapped.has( element ) || spares.length >= SPARE_SOUNDS ) return;
    element.muted = false;
    element.volume = 1;
    element.playbackRate = 1;
    keepSound( element );
}
