// A picture that hurries stands still meanwhile. A page back in sight has a shared screen seconds behind its sound, which
// runs through what it missed at up to 16 times its speed (clock.ts, chaseRate): on a big picture that took a second or
// more, and was seen as a video played fast. The frame
// it hurries from is drawn over it until it is there: the viewer sees that frame, then the stream where it is.

// From how fast it is covered, and the speed at or under which it is seen again.
export const STILL = { from: 3, until: 2 };

const covers = new WeakMap<HTMLVideoElement, HTMLCanvasElement>();

// Its last frame over a picture, exactly where it is drawn, under whatever the page has over it.
export function cover( video : HTMLVideoElement ){
    if( covers.has( video ) || typeof document === 'undefined' || ! video.parentNode || ! video.videoWidth || ! video.offsetWidth ) return;
    const canvas = document.createElement( 'canvas' );
    const scale = Math.min( 1, video.offsetWidth * ( window.devicePixelRatio || 1 ) / video.videoWidth );
    canvas.width = Math.max( 1, Math.round( video.videoWidth * scale ) );
    canvas.height = Math.max( 1, Math.round( video.videoHeight * scale ) );
    try {
        const pen = canvas.getContext( '2d' );
        if( ! pen ) return;
        pen.drawImage( video, 0, 0, canvas.width, canvas.height );
    } catch ( e ) {
        return;
    }
    const is = getComputedStyle( video );
    Object.assign( canvas.style, {
        position: 'absolute', margin: '0', boxSizing: 'border-box', pointerEvents: 'none',
        left: video.offsetLeft + 'px', top: video.offsetTop + 'px', width: video.offsetWidth + 'px', height: video.offsetHeight + 'px',
        objectFit: is.objectFit, objectPosition: is.objectPosition, borderRadius: is.borderRadius, transform: is.transform, zIndex: is.zIndex,
    } );
    canvas.setAttribute( 'aria-hidden', 'true' );
    video.parentNode.insertBefore( canvas, video.nextSibling );
    covers.set( video, canvas );
}

export function uncover( video : HTMLVideoElement ){
    covers.get( video )?.remove();
    covers.delete( video );
}
