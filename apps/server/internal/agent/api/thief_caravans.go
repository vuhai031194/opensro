/*
===========================================================================

thief_caravans.go - /auth/thief-caravans, the trade transports a thief hunts

Port-only, not native (SRO_THIEF_CARAVANS, off by default; off is native:
the route answers DISABLED). Owner, 2026-12-08: an AI playing a thief may
see every trade transport on the shard, so that it can rob one; a player
only sees the caravans in sight. The Agent relays this route from its
/title/ai-shared (agent/server ai_shared.go) with the control key the AI
plays with, and the key is the credential here as on the key entry: a view
code reads nothing. The character must be in the world as a thief wearing
the job suit (the GameWorld's hook decides). A transport is told by its
trader's job alias, the run's stars (the danger its load carries) and the
transport's position, never by an account or a character name.

===========================================================================
*/
package agentapi

import (
	"net/http"

	"opensro.online/server/internal/security/characterkey"
)

// ThiefCaravansPath is the shard's route (agent/server key_entry.go
// shardThiefCaravansPath).
const ThiefCaravansPath = "/auth/thief-caravans"

// ThiefCaravan is one trade transport as a thief may see it: the trader's
// job alias, the run's stars, and where the transport stands, region-local
// as LiveMonsterPosition is (the MCP turns it into map coordinates).
type ThiefCaravan struct {
	Alias    string  `json:"alias"`
	Stars    int     `json:"stars"`
	RegionID uint16  `json:"regionId"`
	X        float64 `json:"x"`
	Z        float64 `json:"z"`
}

// ThiefCaravansQuery lists the trade transports the named character may
// see, or answers a refusal code (NOT_IN_WORLD, NOT_THIEF, NO_SUIT).
type ThiefCaravansQuery func(divisionID, characterName string) ([]ThiefCaravan, string)

/*
================
InstallThiefCaravans

Composition installs before Start, and only under SRO_THIEF_CARAVANS
(cmd/services/sro-gameworld thief_caravans.go); left nil, the route
answers DISABLED, the native default.
================
*/
func (api *API) InstallThiefCaravans(query ThiefCaravansQuery) { api.thiefCaravans = query }

/*
================
handleThiefCaravans
================
*/
func (api *API) handleThiefCaravans(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var request struct {
		Key string `json:"key"`
	}
	if err := decodeJSONRequest(r.Body, &request); err != nil {
		writeKeyRefusal(w, "BAD_REQUEST")
		return
	}
	if !api.characterKeys || api.thiefCaravans == nil {
		writeKeyRefusal(w, "DISABLED")
		return
	}
	role, hash, err := characterkey.Parse(request.Key)
	if err != nil {
		writeKeyRefusal(w, "UNKNOWN_KEY")
		return
	}
	if role != characterkey.RoleControl {
		writeKeyRefusal(w, "CONTROL_KEY_REQUIRED")
		return
	}
	holder, ok := api.keyHolderOf(api.workerShardID, role, hash)
	if !ok {
		writeKeyRefusal(w, "UNKNOWN_KEY")
		return
	}
	if !maintenanceAdmits(api.maintenanceGatePath, holder.account) {
		writeKeyRefusal(w, "SHARD_OFFLINE")
		return
	}
	caravans, code := api.thiefCaravans(api.workerShardID, holder.grant.Character)
	if code != "" {
		writeKeyRefusal(w, code)
		return
	}
	if caravans == nil {
		caravans = []ThiefCaravan{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "caravans": caravans})
}
