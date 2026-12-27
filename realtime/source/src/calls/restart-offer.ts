// An ICE restart offered to Firefox while the old route still works (25 Dec
// 2026, Chrome and Firefox on one machine with nothing of ours between them).
//
// Chrome pairs its new addresses with the other side's old ones the moment it
// applies its offer. Firefox still answers checks there, for the restart is
// not done on its side, so the pair proves itself and Chrome sends the call
// down it, and Firefox drops all of it: that old connection knows only
// Chrome's old address. Neither side sees anything wrong, and Firefox hears
// and sees nothing until somebody restarts again. The offer is therefore kept
// unapplied until its answer is here (`P2PPeer.waitingOffer`), when the other
// side's new addresses are a moment away.
//
// And Firefox answers a restart with `a=setup:active` whatever its role was.
// In a call Firefox began it is the passive one, so Chrome refused every
// answer to a restart of its own ("Failed to set SSL role for the transport").
// An offer may name the role its side already has, and then the answer keeps
// to the other one.

const SETUP = /^a=setup:(\S+)/m;

/** Whether Firefox wrote this description. */
export function fromFirefox( sdp: string | null | undefined ): boolean {
    return /^o=mozilla/m.test( sdp ?? '' );
}

/** An offer that names the DTLS role this side has by the two descriptions in force, or the offer as it was when they do not say. */
export function inItsRole( offer: string, local: string | null | undefined, remote: string | null | undefined ): string {
    const own = SETUP.exec( local ?? '' )?.[1];
    const other = SETUP.exec( remote ?? '' )?.[1];
    const role = own === 'active' || own === 'passive' ? own
        : other === 'active' ? 'passive'
        : other === 'passive' ? 'active'
        : null;

    return role ? offer.replace( /^a=setup:actpass/gm, 'a=setup:' + role ) : offer;
}
