/*
===========================================================================

key_entry.go - signing in with a character key

Port-only, not native (SRO_CHARACTER_KEYS; the GameWorld decides whether
keys are on). The client sends the character's control key or view code and
the server it plays on. The Agent forwards it to that shard, which knows
the characters and mints the one-use tickets, checks that the key's account
may still sign in, and adds the transport route. No account session and no
cookie come of it. Attempts are paced per address like the title login; the
key is never logged.

===========================================================================
*/
package agentserver

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"opensro.online/server/internal/cluster/shard"
	"opensro.online/server/internal/releaseprotocol"
)

const (
	keyEntryPath = "/title/key-entry"
	// shardKeyEntryPath is the GameWorld's side (agent/api character_keys.go).
	shardKeyEntryPath = "/auth/key-entry"
	// shardThiefCaravansPath is the GameWorld's caravan list for a control
	// key (agent/api thief_caravans.go). Port-only, not native.
	shardThiefCaravansPath = "/auth/thief-caravans"
	maxKeyBytes            = 64
	keyTicketResolve       = "resolve"
	// keyAttestationLifetime is how long the shard has to use the Agent's
	// session for one ticket.
	keyAttestationLifetime = 30 * time.Second
)

// keyAsk is one question to a shard about a key; session is the Agent's
// signed session for the key's account, empty while resolving. path is the
// shard's route, the key entry when empty.
type keyAsk struct {
	r          *http.Request
	definition shard.Definition
	key        string
	ticket     string
	session    string
	path       string
}

// shardKeyAnswer is the part of the GameWorld's answer the Agent reads.
type shardKeyAnswer struct {
	OK            bool   `json:"ok"`
	Code          string `json:"code"`
	AccountID     string `json:"accountId"`
	CharacterName string `json:"characterName"`
	Role          string `json:"role"`
	Token         string `json:"token"`
	ExpiresAtUnix int64  `json:"expiresAtUnix"`
	// Caravans is the thief caravan list (shardThiefCaravansPath), passed on
	// as the shard wrote it.
	Caravans json.RawMessage `json:"caravans"`
}

/*
================
handleKeyEntry
================
*/
func (server *Server) handleKeyEntry(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var request struct {
		Key      string `json:"key"`
		ServerID string `json:"serverId"`
		Ticket   string `json:"ticket"`
	}
	refuse := func(status int, code string) {
		server.logRefusal(r, refusal{Route: keyEntryPath, Code: code, Status: status,
			Shard: server.loggableShard(request.ServerID)})
		writeJSON(w, status, map[string]any{"ok": false, "code": code})
	}
	if err := decodeJSON(r, &request); err != nil || request.Key == "" || len(request.Key) > maxKeyBytes {
		refuse(http.StatusOK, "BAD_REQUEST")
		return
	}
	if !server.keyAttempts.Allow(clientIP(r)) {
		w.Header().Set("Retry-After", "6")
		refuse(http.StatusTooManyRequests, "RATE_LIMITED")
		return
	}
	definition, ok := server.catalog.Resolve(request.ServerID)
	if !ok || !definition.Enabled {
		refuse(http.StatusOK, "UNKNOWN_SHARD")
		return
	}
	operating := false
	for _, status := range server.directory.Snapshot(server.now()) {
		if status.ID == definition.ID {
			operating = status.Operating
			break
		}
	}
	if !operating {
		code, _ := server.admissionOffline()
		refuse(http.StatusOK, code)
		return
	}
	ask := keyAsk{r: r, definition: definition, key: request.Key, ticket: keyTicketResolve}
	answer, status, ok := server.askShardKey(w, ask)
	if !ok {
		refuse(status, answer.Code)
		return
	}
	// A blocked account resolves to no credential: its keys stop with it.
	if _, _, found := server.accounts.Credential(answer.AccountID); !found {
		refuse(http.StatusOK, "ACCOUNT_BLOCKED")
		return
	}
	// A working key spends nothing of the guessing budget: a reconnecting
	// client asks again, and the shard paces its tickets.
	server.keyAttempts.Return(clientIP(r))
	if request.Ticket != keyTicketResolve {
		// The shard mints a ticket only for an account this Agent signs
		// for, so a revocation holds there too. The session never leaves
		// the two servers.
		session, err := server.sessionSigner.MintWithEpoch(answer.AccountID, definition.ID,
			server.now().Add(keyAttestationLifetime), server.accountEpoch(answer.AccountID))
		if err != nil {
			refuse(http.StatusInternalServerError, "INTERNAL")
			return
		}
		ask.ticket, ask.session = request.Ticket, session
		if answer, status, ok = server.askShardKey(w, ask); !ok {
			refuse(status, answer.Code)
			return
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	result := map[string]any{
		"ok":               true,
		"characterName":    answer.CharacterName,
		"role":             answer.Role,
		"divisionId":       definition.ID,
		"nativeServerId":   definition.NativeServerID,
		"nativeServerName": definition.Name,
		"transportUrl":     definition.AdvertisedTransportURL(),
		"transportRoute":   definition.TransportEdgeRoute(),
	}
	if answer.Token != "" {
		result["token"] = answer.Token
		result["expiresAtUnix"] = answer.ExpiresAtUnix
	}
	writeJSON(w, http.StatusOK, result)
}

/*
================
askShardKey

False with the status and code to refuse with; a shard's own Retry-After is
passed on.
================
*/
func (server *Server) askShardKey(w http.ResponseWriter, ask keyAsk) (shardKeyAnswer, int, bool) {
	failed := func(code string) (shardKeyAnswer, int, bool) {
		return shardKeyAnswer{Code: code}, http.StatusBadGateway, false
	}
	// The key entry takes the key and its ticket; the thief caravan route
	// (no ticket) the key alone, as the shard's strict decoder requires.
	request := map[string]string{"key": ask.key}
	if ask.ticket != "" {
		request["ticket"] = ask.ticket
	}
	body, err := json.Marshal(request)
	if err != nil {
		return failed("INTERNAL")
	}
	path := ask.path
	if path == "" {
		path = shardKeyEntryPath
	}
	forward, err := http.NewRequestWithContext(ask.r.Context(), http.MethodPost,
		strings.TrimSuffix(ask.definition.ControlURL, "/")+path, bytes.NewReader(body))
	if err != nil {
		return failed("SHARD_FAILED")
	}
	forward.Header.Set("Content-Type", "application/json")
	forward.Header.Set(releaseprotocol.Header, ask.r.Header.Get(releaseprotocol.Header))
	if ask.session != "" {
		forward.Header.Set("Authorization", "Bearer "+ask.session)
	}
	response, err := server.client.Do(forward)
	if err != nil {
		return failed("SHARD_UNREACHABLE")
	}
	defer response.Body.Close()
	payload, err := io.ReadAll(io.LimitReader(response.Body, maxResponseBytes+1))
	if err != nil || int64(len(payload)) > maxResponseBytes {
		return failed("SHARD_RESPONSE_INVALID")
	}
	var answer shardKeyAnswer
	if err := json.Unmarshal(payload, &answer); err != nil {
		return failed("SHARD_RESPONSE_INVALID")
	}
	if !answer.OK {
		if seconds, ok := relayedRetryAfter(response.Header.Get("Retry-After")); ok {
			w.Header().Set("Retry-After", seconds)
		}
		if answer.Code == "" {
			answer.Code = "SHARD_FAILED"
		}
		return answer, response.StatusCode, false
	}
	return answer, http.StatusOK, true
}
