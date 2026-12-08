/*
===========================================================================

thief_caravans.go - the thief's caravan list on the Agent API (port-only)

Port-only, not native (SRO_THIEF_CARAVANS, owner 2026-12-08). With the
flag on, the Agent API's /auth/thief-caravans route reads the gameplay
runtime's ThiefCaravans (action/thiefcaravans.go) for the character a
control key plays; off, nothing is installed and the route answers
DISABLED, the native default.

===========================================================================
*/
package main

import (
	agentapi "opensro.online/server/internal/agent/api"
	"opensro.online/server/internal/game/action"
)

/*
================
installThiefCaravans
================
*/
func installThiefCaravans(api *agentapi.API, items *action.Runtime) {
	if api == nil || items == nil || !action.ThiefCaravansFromEnv() {
		return
	}
	api.InstallThiefCaravans(func(division, name string) ([]agentapi.ThiefCaravan, string) {
		return thiefCaravanRows(items.ThiefCaravans(division, name))
	})
}

/*
================
thiefCaravanRows

The runtime's sightings as the API's rows: region-local poses, which the
MCP turns into map coordinates as it does the monster query's.
================
*/
func thiefCaravanRows(sightings []action.CaravanSighting, refusal string) ([]agentapi.ThiefCaravan, string) {
	if refusal != "" {
		return nil, refusal
	}
	rows := make([]agentapi.ThiefCaravan, 0, len(sightings))
	for _, sighting := range sightings {
		rows = append(rows, agentapi.ThiefCaravan{
			Alias:    sighting.Alias,
			Stars:    int(sighting.Stars),
			RegionID: sighting.Pose.RegionID,
			X:        sighting.Pose.X,
			Z:        sighting.Pose.Z,
		})
	}
	return rows, ""
}
