/*
===========================================================================

follow.go - a world entry that follows the session already playing

Port-only, not native (SRO_CHARACTER_KEYS; transport/mirror.go). A view
code, or the owner beside a control key (and the other way round), does not
take the character over: its entry attaches to the playing session, which
then enters again so the follower starts from that same entry.

===========================================================================
*/
package enterworld

import "opensro.online/server/internal/transport"

/*
================
followEntry

Handles the entry when it follows or cannot yet; true means the caller is
done. Otherwise the payload to enter with: an entry that waiting followers
will be shown states no held constants, since they hold none.
================
*/
func followEntry(hub *transport.Hub, deps *Deps, s *transport.Session, payload []byte) ([]byte, bool) {
	request, err := transport.DecodeEnterWorld(payload)
	if err != nil {
		return payload, false
	}
	division := resolveBootstrapDivision(deps, request.Division)
	playing, outcome := hub.MirrorTarget(s, division, request.CharName)
	switch outcome {
	case transport.MirrorFollow:
		if !hub.Follow(s, playing, division, request.CharName) {
			hub.RefuseFollow(s, transport.RefusalViewersFull)
		}
		return nil, true
	case transport.MirrorAbsent:
		hub.RefuseFollow(s, transport.RefusalNobodyPlaying)
		return nil, true
	}
	if request.SessionConstants != "" && s.MirrorWaiting() {
		request.SessionConstants = ""
		return transport.EncodeEnterWorld(request), false
	}
	return payload, false
}
