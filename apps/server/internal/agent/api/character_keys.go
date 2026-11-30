/*
===========================================================================

character_keys.go - issuing a character's keys and entering the world with one

Port-only, not native (SRO_CHARACTER_KEYS; owner decision, 2026-11-28).
Two routes. /character/keys is the owner's, under the account session: read,
issue, show again and revoke the control key and the view code, set their
switches, and count who watches.
/auth/key-entry is the key holder's, with no session: the key itself buys
the same short-lived transport and EnterWorld tickets a session would, for
its one character. The shard remembers which transport tickets came from a
key (the grant), so the world knows what that connection may do. A key
holder never gets an account session, so no account route is open to it.

===========================================================================
*/
package agentapi

import (
	"crypto/sha256"
	"net/http"
	"strings"
	"sync"
	"time"

	log "github.com/sirupsen/logrus"

	"opensro.online/server/internal/data/store"
	"opensro.online/server/internal/domain"
	"opensro.online/server/internal/security/auth"
	"opensro.online/server/internal/security/characterkey"
)

// The routes, and the actions and tickets they accept. reveal answers an
// issued key's text again, to the owner only.
const (
	CharacterKeysPath = "/character/keys"
	KeyEntryPath      = "/auth/key-entry"

	keyActionStatus  = "status"
	keyActionIssue   = "issue"
	keyActionRevoke  = "revoke"
	keyActionOptions = "options"
	keyActionReveal  = "reveal"

	keyTicketResolve    = "resolve"
	keyTicketTransport  = "transport"
	keyTicketEnterWorld = "enterworld"
)

// KeyGrant is what a transport ticket bought with a key allows: one
// character, in the key's role, under the owner's switches.
type KeyGrant struct {
	Role            characterkey.Role
	Character       string
	NoSilk          bool
	ShowPrivateChat bool
}

// keyGrantEntry is one minted ticket's grant, kept until the ticket expires.
type keyGrantEntry struct {
	grant   KeyGrant
	account string
	expiry  int64
}

// keyBook remembers the grants of outstanding key tickets.
type keyBook struct {
	mu     sync.Mutex
	grants map[[sha256.Size]byte]keyGrantEntry
}

// keyHolder is the character a presented key belongs to.
type keyHolder struct {
	account string
	grant   KeyGrant
}

type characterKeysRequest struct {
	CharacterName   string `json:"characterName"`
	DivisionID      string `json:"divisionId"`
	Action          string `json:"action"`
	Role            string `json:"role"`
	SpendSilk       *bool  `json:"spendSilk"`
	ShowPrivateChat *bool  `json:"showPrivateChat"`
}

/*
================
TicketGrant

The grant of a transport ticket bought with a key; false for a ticket an
account session minted.
================
*/
func (api *API) TicketGrant(token string) (KeyGrant, bool) {
	digest := sha256.Sum256([]byte(token))
	api.keys.mu.Lock()
	defer api.keys.mu.Unlock()
	entry, ok := api.keys.grants[digest]
	return entry.grant, ok
}

/*
================
rememberGrant
================
*/
func (api *API) rememberGrant(token, account string, grant KeyGrant, expiresAt time.Time) {
	digest := sha256.Sum256([]byte(token))
	now := api.now().Unix()
	api.keys.mu.Lock()
	defer api.keys.mu.Unlock()
	if api.keys.grants == nil {
		api.keys.grants = make(map[[sha256.Size]byte]keyGrantEntry)
	}
	for prior, entry := range api.keys.grants {
		if entry.expiry <= now {
			delete(api.keys.grants, prior)
		}
	}
	api.keys.grants[digest] = keyGrantEntry{grant: grant, account: account, expiry: expiresAt.Unix()}
}

/*
================
revokeGrants

Refuses every outstanding ticket of the character's role. The entries stay:
a ticket with no grant would read as an account ticket, so a revoked one
must be refused, never forgotten.
================
*/
func (api *API) revokeGrants(character string, role characterkey.Role) {
	api.keys.mu.Lock()
	defer api.keys.mu.Unlock()
	for digest, entry := range api.keys.grants {
		if entry.grant.Role != role || !strings.EqualFold(entry.grant.Character, character) {
			continue
		}
		api.revokeTicket(digest, entry.expiry)
	}
}

/*
================
handleCharacterKeys
================
*/
func (api *API) handleCharacterKeys(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var request characterKeysRequest
	if err := decodeJSONRequest(r.Body, &request); err != nil || strings.TrimSpace(request.CharacterName) == "" {
		writeKeyRefusal(w, "BAD_REQUEST")
		return
	}
	if !api.characterKeys {
		writeKeyRefusal(w, "DISABLED")
		return
	}
	division := requestShardID(r)
	character := api.findCharacter(division, requestAccountID(r), request.CharacterName)
	if character == nil {
		writeKeyRefusal(w, "UNKNOWN_CHARACTER")
		return
	}
	role := characterkey.Role(request.Role)
	var issued, hash string
	switch request.Action {
	case keyActionStatus, keyActionOptions:
	case keyActionIssue, keyActionRevoke, keyActionReveal:
		if role != characterkey.RoleControl && role != characterkey.RoleView {
			writeKeyRefusal(w, "BAD_REQUEST")
			return
		}
		if request.Action == keyActionIssue {
			var err error
			if issued, hash, err = characterkey.New(role); err != nil {
				log.WithError(err).Error("agentapi: character key mint failed")
				writeKeyRefusal(w, "INTERNAL")
				return
			}
		}
	default:
		writeKeyRefusal(w, "BAD_REQUEST")
		return
	}

	var name string
	var charID int64
	var pending bool
	api.store.ReadCharacters(division, func([]*domain.Character) {
		name, charID, pending = character.Name, character.ID, character.DeletePending
	})
	var keys domain.CharacterKeys
	var err error
	if request.Action == keyActionStatus || request.Action == keyActionReveal || pending {
		keys, err = api.store.CharacterKeys(division, charID)
	} else {
		keys, err = api.store.UpdateCharacterKeys(division, charID, func(next *domain.CharacterKeys) {
			switch {
			case request.Action == keyActionOptions:
				if request.SpendSilk != nil {
					next.NoSilk = !*request.SpendSilk
				}
				if request.ShowPrivateChat != nil {
					next.ShowPrivateChat = *request.ShowPrivateChat
				}
			case role == characterkey.RoleControl:
				next.ControlHash = hash
			default:
				next.ViewHash = hash
			}
		})
	}
	if err != nil {
		log.WithError(err).Error("agentapi: character keys unavailable")
		writeKeyRefusal(w, "INTERNAL")
		return
	}

	slot := store.CharacterKeySlot{Division: division, CharID: charID, Role: string(role), Hash: keys.ViewHash}
	if role == characterkey.RoleControl {
		slot.Hash = keys.ControlHash
	}
	if request.Action == keyActionReveal {
		if slot.Hash == "" {
			writeKeyRefusal(w, "NOT_ISSUED")
			return
		}
		text, found, err := api.store.CharacterKeyText(slot)
		if err != nil {
			log.WithError(err).Error("agentapi: character key text unavailable")
			writeKeyRefusal(w, "INTERNAL")
			return
		}
		if !found {
			writeKeyRefusal(w, "NOT_STORED")
			return
		}
		issued = text
		log.WithFields(log.Fields{"character": name, "role": role}).Info("agentapi: the owner read a character key again")
	}
	if !pending && (request.Action == keyActionIssue || request.Action == keyActionRevoke) {
		// A key that cannot be kept for showing again still works.
		if err := api.store.SetCharacterKeyText(slot, issued); err != nil {
			log.WithError(err).Warn("agentapi: character key text not stored")
		}
	}

	// A replaced or revoked key ends its sessions; changed switches make
	// them enter again under the new ones.
	for _, ended := range endedRoles(request, role) {
		api.revokeGrants(name, ended)
		if api.keyRevoked != nil {
			api.keyRevoked(division, name, ended)
		}
	}
	response := map[string]any{
		"ok":              true,
		"characterName":   name,
		"controlKey":      keys.ControlHash != "",
		"viewKey":         keys.ViewHash != "",
		"spendSilk":       !keys.NoSilk,
		"showPrivateChat": keys.ShowPrivateChat,
	}
	if issued != "" {
		response["key"] = issued
	}
	if api.viewerCount != nil {
		response["viewers"] = api.viewerCount(division, name)
	}
	writeJSON(w, http.StatusOK, response)
}

/*
================
endedRoles

Which roles' sessions a key change ends.
================
*/
func endedRoles(request characterKeysRequest, role characterkey.Role) []characterkey.Role {
	switch request.Action {
	case keyActionIssue, keyActionRevoke:
		return []characterkey.Role{role}
	case keyActionOptions:
		var roles []characterkey.Role
		if request.SpendSilk != nil {
			roles = append(roles, characterkey.RoleControl)
		}
		if request.ShowPrivateChat != nil {
			roles = append(roles, characterkey.RoleView)
		}
		return roles
	}
	return nil
}

/*
================
keyHolderOf

The startable character on the shard whose slot for the role holds the hash.
================
*/
func (api *API) keyHolderOf(division string, role characterkey.Role, hash string) (keyHolder, bool) {
	charID, keys, found, err := api.store.CharacterKeyHolder(division, role == characterkey.RoleControl, hash)
	if err != nil {
		log.WithError(err).Error("agentapi: character keys unavailable")
		return keyHolder{}, false
	}
	if !found {
		return keyHolder{}, false
	}
	stored := keys.ViewHash
	if role == characterkey.RoleControl {
		stored = keys.ControlHash
	}
	if !characterkey.Match(stored, hash) {
		return keyHolder{}, false
	}
	var holder keyHolder
	found = false
	api.store.ReadCharacters(division, func(characters []*domain.Character) {
		for _, c := range characters {
			if c.ID != charID || c.DeletePending {
				continue
			}
			holder = keyHolder{account: c.AccountID, grant: KeyGrant{
				Role: role, Character: c.Name,
				NoSilk: keys.NoSilk, ShowPrivateChat: keys.ShowPrivateChat,
			}}
			found = true
			return
		}
	})
	return holder, found
}

/*
================
handleKeyEntry

The Agent relays this route. It first resolves the key, checks that the
account may sign in, and asks for each ticket with a session it signs for
that account: the shard mints none without it, so a block or a revocation
holds even for a caller that reaches the shard itself. The account id in
the answer is for the Agent and never reaches the browser.
================
*/
func (api *API) handleKeyEntry(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var request struct {
		Key    string `json:"key"`
		Ticket string `json:"ticket"`
	}
	if err := decodeJSONRequest(r.Body, &request); err != nil {
		writeKeyRefusal(w, "BAD_REQUEST")
		return
	}
	if !api.characterKeys {
		writeKeyRefusal(w, "DISABLED")
		return
	}
	role, hash, err := characterkey.Parse(request.Key)
	if err != nil {
		writeKeyRefusal(w, "UNKNOWN_KEY")
		return
	}
	api.store.ReapMaturedDeletions()
	holder, ok := api.keyHolderOf(api.workerShardID, role, hash)
	if !ok {
		writeKeyRefusal(w, "UNKNOWN_KEY")
		return
	}
	if !maintenanceAdmits(api.maintenanceGatePath, holder.account) {
		writeKeyRefusal(w, "SHARD_OFFLINE")
		return
	}
	response := map[string]any{
		"ok":            true,
		"accountId":     holder.account,
		"characterName": holder.grant.Character,
		"role":          string(holder.grant.Role),
	}
	if request.Ticket == keyTicketResolve {
		writeJSON(w, http.StatusOK, response)
		return
	}
	if !api.agentAttests(r, holder.account) {
		writeKeyRefusal(w, "UNAUTHORIZED")
		return
	}
	var ticket string
	var expiresAt time.Time
	var kind TicketKind
	// Each key paces its own tickets: a viewer reconnecting never spends
	// the budget of the account or of the key that plays.
	pace := holder.account + "#" + string(holder.grant.Role) + "#" + holder.grant.Character
	switch request.Ticket {
	case keyTicketTransport:
		kind, expiresAt = TicketTransport, api.now().Add(transportAdmissionTokenTTL)
		if !api.admitTicket(w, kind, pace) {
			return
		}
		if ticket, err = auth.MintTransportAdmission(api.enterWorldAuthSecret, holder.account, api.workerShardID, expiresAt); err == nil {
			// Recorded before it is answered: a ticket is never usable
			// without its grant.
			api.rememberGrant(ticket, holder.account, holder.grant, expiresAt)
		}
	case keyTicketEnterWorld:
		kind, expiresAt = TicketEnterWorld, api.now().Add(enterWorldTokenTTL)
		if !api.admitTicket(w, kind, pace) {
			return
		}
		ticket, err = auth.Mint(api.enterWorldAuthSecret, api.workerShardID, holder.grant.Character, expiresAt)
	default:
		writeKeyRefusal(w, "BAD_REQUEST")
		return
	}
	if err != nil {
		log.WithError(err).Error("agentapi: key ticket mint failed")
		writeKeyRefusal(w, "INTERNAL")
		return
	}
	api.recordIssuedTicket(holder.account, ticket, expiresAt)
	api.noteTicket(pace, kind, true)
	response["token"] = ticket
	response["expiresAtUnix"] = expiresAt.Unix()
	writeJSON(w, http.StatusOK, response)
}

/*
================
agentAttests

Whether the request carries a live Agent session for the account on this
shard: the Agent signs one only for an account that may sign in.
================
*/
func (api *API) agentAttests(r *http.Request, account string) bool {
	const prefix = "Bearer "
	authorization := r.Header.Get("Authorization")
	if !strings.HasPrefix(authorization, prefix) {
		return false
	}
	claims, err := api.agentSessionVerifier.Verify(strings.TrimSpace(strings.TrimPrefix(authorization, prefix)), api.now())
	return err == nil && claims.ShardID == api.workerShardID && claims.AccountID == account && api.sessionAllowed(claims)
}

/*
================
writeKeyRefusal
================
*/
func writeKeyRefusal(w http.ResponseWriter, code string) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": false, "code": code})
}
