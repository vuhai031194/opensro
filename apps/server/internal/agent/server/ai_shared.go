/*
===========================================================================

ai_shared.go - /title/ai-shared, the AI players' shared board

Port-only, not native (SRO_AI_SHARED=on; aishared/board.go says what the
board holds and why). The Silkroad MCP's AI plays with the character's
control key, so the key is the credential here too: the Agent resolves it
at the shard as a key sign-in does (key_entry.go), and the board files
what the AI posts under the character the shard names, never one the body
names, on the shard the key resolved at. A view code reads nothing and
posts nothing. A resolved key is remembered for aiSharedKeyLifetime by its
hash, so a read a minute does not ask the shard each time; the account is
still checked on every call, so a blocked account stops at once and a
revoked key within aiSharedKeyLifetime. The key is never logged or kept.

One POST both posts (a spot, a seat, or neither) and answers the board.
With caravans set it also asks the shard for the trade transports a thief
in its suit may hunt (owner, 2026-12-08; the shard's SRO_THIEF_CARAVANS,
agent/api thief_caravans.go): the shard resolves the key itself and decides,
and its refusal comes back as caravansCode beside the board.

===========================================================================
*/
package agentserver

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"opensro.online/server/internal/agent/aishared"
	"opensro.online/server/internal/security/characterkey"
)

const (
	aiSharedPath = "/title/ai-shared"
	// A resolved key's account and character are trusted this long: a key
	// revoked meanwhile still reads and posts this long at most.
	aiSharedKeyLifetime = 2 * time.Minute
	aiSharedKeysKept    = 1024
)

// aiSharedKnown is one resolved key: whose AI it is, where, until when.
type aiSharedKnown struct {
	shard     string
	account   string
	character string
	until     time.Time
}

/*
================
handleAIShared
================
*/
func (server *Server) handleAIShared(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if server.aiShared == nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "code": "AI_SHARED_DISABLED"})
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var request struct {
		Key      string         `json:"key"`
		ServerID string         `json:"serverId"`
		Spot     *aishared.Spot `json:"spot"`
		Seat     *aishared.Seat `json:"seat"`
		Caravans bool           `json:"caravans"`
	}
	if err := decodeJSON(r, &request); err != nil || request.Key == "" || len(request.Key) > maxKeyBytes {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "code": "BAD_REQUEST"})
		return
	}
	known, status, code := server.aiSharedIdentity(w, r, request.Key, request.ServerID)
	if code != "" {
		writeJSON(w, status, map[string]any{"ok": false, "code": code})
		return
	}
	refuse := func(err error) {
		if errors.Is(err, aishared.ErrRateLimited) {
			w.Header().Set("Retry-After", "60")
			writeJSON(w, http.StatusTooManyRequests, map[string]any{"ok": false, "code": "RATE_LIMITED"})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "code": "INVALID_ENTRY"})
	}
	if err := server.aiShared.Post(known.shard, known.account, known.character, request.Spot, request.Seat); err != nil {
		refuse(err)
		return
	}
	view, err := server.aiShared.Read(known.shard, known.account, known.character)
	if err != nil {
		refuse(err)
		return
	}
	result := map[string]any{"ok": true, "now": view.Now, "spots": view.Spots, "seats": view.Seats}
	if request.Caravans {
		caravans, code := server.thiefCaravans(w, r, request.Key, request.ServerID)
		if code != "" {
			result["caravansCode"] = code
		} else {
			result["caravans"] = caravans
		}
	}
	writeJSON(w, http.StatusOK, result)
}

/*
================
thiefCaravans

The shard's trade transport list for the key's character, or the code it
refused with. The shard checks the key and the character again: the board's
remembered answer says nothing about the character's job.
================
*/
func (server *Server) thiefCaravans(w http.ResponseWriter, r *http.Request, key, serverID string) (json.RawMessage, string) {
	definition, ok := server.catalog.Resolve(serverID)
	if !ok || !definition.Enabled {
		return nil, "UNKNOWN_SHARD"
	}
	answer, _, ok := server.askShardKey(w, keyAsk{r: r, definition: definition, key: key, path: shardThiefCaravansPath})
	if !ok {
		return nil, answer.Code
	}
	if len(answer.Caravans) == 0 {
		return json.RawMessage("[]"), ""
	}
	return answer.Caravans, ""
}

/*
================
aiSharedIdentity

The account and character of a control key, from the remembered answer
or the shard's. A non-empty code is the refusal, with its status.
================
*/
func (server *Server) aiSharedIdentity(w http.ResponseWriter, r *http.Request, key, serverID string) (aiSharedKnown, int, string) {
	sum := sha256.Sum256([]byte(serverID + "\x00" + key))
	id := hex.EncodeToString(sum[:])
	now := server.now()
	server.aiSharedMu.Lock()
	known, found := server.aiSharedKeys[id]
	server.aiSharedMu.Unlock()
	if found && now.Before(known.until) {
		// A blocked account resolves to no credential: its AI stops now,
		// not when the remembered answer runs out.
		if _, _, live := server.accounts.Credential(known.account); !live {
			server.aiSharedMu.Lock()
			delete(server.aiSharedKeys, id)
			server.aiSharedMu.Unlock()
			return aiSharedKnown{}, http.StatusOK, "ACCOUNT_BLOCKED"
		}
		return known, http.StatusOK, ""
	}
	definition, ok := server.catalog.Resolve(serverID)
	if !ok || !definition.Enabled {
		return aiSharedKnown{}, http.StatusOK, "UNKNOWN_SHARD"
	}
	// Guessing keys here costs what guessing them at the sign-in does.
	if !server.keyAttempts.Allow(clientIP(r)) {
		w.Header().Set("Retry-After", "6")
		return aiSharedKnown{}, http.StatusTooManyRequests, "RATE_LIMITED"
	}
	answer, status, ok := server.askShardKey(w, keyAsk{r: r, definition: definition, key: key, ticket: keyTicketResolve})
	if !ok {
		return aiSharedKnown{}, status, answer.Code
	}
	if _, _, found := server.accounts.Credential(answer.AccountID); !found {
		return aiSharedKnown{}, http.StatusOK, "ACCOUNT_BLOCKED"
	}
	if answer.Role != string(characterkey.RoleControl) || answer.CharacterName == "" {
		return aiSharedKnown{}, http.StatusForbidden, "CONTROL_KEY_REQUIRED"
	}
	server.keyAttempts.Return(clientIP(r))
	known = aiSharedKnown{shard: definition.ID, account: answer.AccountID, character: answer.CharacterName,
		until: now.Add(aiSharedKeyLifetime)}
	server.aiSharedMu.Lock()
	defer server.aiSharedMu.Unlock()
	if len(server.aiSharedKeys) >= aiSharedKeysKept {
		for old, entry := range server.aiSharedKeys {
			if !now.Before(entry.until) {
				delete(server.aiSharedKeys, old)
			}
		}
	}
	if len(server.aiSharedKeys) < aiSharedKeysKept {
		server.aiSharedKeys[id] = known
	}
	return known, http.StatusOK, ""
}
