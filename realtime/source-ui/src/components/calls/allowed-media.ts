import { useEffect, useMemo } from "react";
import type { CallContextInterface } from "./context.ts";

/**
 * The call as the app's settings let it be (the context's `cameraAllowed` and `screenShareAllowed`): with the camera
 * refused, turning it on or switching it does nothing, from the dock, a key, a moderator's ask or the
 * picture-in-picture window alike, and a camera already on is turned off; with screen sharing refused, the same for
 * sharing. The docks draw no control for what is refused. Everything else, and a call that refuses nothing, is as given.
 */
export function useAllowedMedia( call: CallContextInterface ): CallContextInterface {
    const camera = call.cameraAllowed !== false;
    const screen = call.screenShareAllowed !== false;

    useEffect( () => {
        if ( ! camera && call.myCameraTrackRef?.current ) void call.disableCamera();
        if ( ! screen && call.myScreenVideoTrackRef?.current ) void call.disableShareScreen();
    }, [ camera, screen, call.myCameraTrack, call.myScreenVideoTrack ] );

    return useMemo( () => {
        if ( camera && screen ) return call;
        const nothing = async () => undefined;
        return {
            ...call,
            ...( camera ? {} : { enableCamera: nothing, switchCamera: nothing } ),
            ...( screen ? {} : { enableShareScreen: nothing } ),
        };
    }, [ call, camera, screen ] );
}
