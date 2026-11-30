/*
===========================================================================

character_keys_test.go - issuing, entering with and revoking character keys

===========================================================================
*/
package agentapi

import (
	"slices"
	"testing"

	"opensro.online/server/internal/domain"
	"opensro.online/server/internal/security/characterkey"
)

/*
================
TestCharacterKeysAreOffByDefault
================
*/
func TestCharacterKeysAreOffByDefault(t *testing.T) {
	api, _ := newTestAPI(t)
	handler := authenticatedHandler(t, api, testAccount)
	postJSON(t, handler, "/character/create", createBody("KeyHero"))
	issue := postJSON(t, handler, CharacterKeysPath, map[string]any{"characterName": "KeyHero", "action": "issue", "role": "view"})
	entry := postJSON(t, handler, KeyEntryPath, map[string]any{"key": "SROV-00000-00000-00000-00000-00000-0", "ticket": "resolve"})
	if issue["code"] != "DISABLED" || entry["code"] != "DISABLED" {
		t.Fatalf("with keys off: issue %v, entry %v", issue, entry)
	}
}

/*
================
TestAViewCodeBuysItsCharactersTicketsUntilRevoked
================
*/
func TestAViewCodeBuysItsCharactersTicketsUntilRevoked(t *testing.T) {
	api, _ := newTestAPI(t)
	api.characterKeys = true
	var ended []characterkey.Role
	api.keyRevoked = func(_, name string, role characterkey.Role) {
		if name == "KeyHero" {
			ended = append(ended, role)
		}
	}
	handler := authenticatedHandler(t, api, testAccount)
	postJSON(t, handler, "/character/create", createBody("KeyHero"))
	manage := func(account string, body map[string]any) map[string]any {
		body["characterName"] = "KeyHero"
		return postJSON(t, authenticatedHandler(t, api, account), CharacterKeysPath, body)
	}
	issued := manage(testAccount, map[string]any{"action": "issue", "role": "view"})
	code, _ := issued["key"].(string)
	if issued["ok"] != true || code == "" || issued["viewKey"] != true || issued["controlKey"] != false ||
		issued["spendSilk"] != true || issued["showPrivateChat"] != false {
		t.Fatalf("issue = %v", issued)
	}
	if foreign := manage("someone-else", map[string]any{"action": "issue", "role": "control"}); foreign["code"] != "UNKNOWN_CHARACTER" {
		t.Fatalf("another account managed the keys: %v", foreign)
	}
	if status := manage(testAccount, map[string]any{"action": "status"}); status["key"] != nil || status["viewKey"] != true {
		t.Fatalf("status = %v", status)
	}

	enter := func(key, ticket string) map[string]any {
		return postJSON(t, handler, KeyEntryPath, map[string]any{"key": key, "ticket": ticket})
	}
	resolved := enter(code, "resolve")
	if resolved["ok"] != true || resolved["characterName"] != "KeyHero" || resolved["role"] != "view" || resolved["token"] != nil {
		t.Fatalf("resolve = %v", resolved)
	}
	transportTicket, _ := enter(code, "transport")["token"].(string)
	grant, ok := api.TicketGrant(transportTicket)
	if !ok || grant.Role != characterkey.RoleView || grant.Character != "KeyHero" || grant.ShowPrivateChat {
		t.Fatalf("transport ticket grant = %+v, %v", grant, ok)
	}
	if entry := enter(code, "enterworld"); entry["ok"] != true || entry["token"] == "" {
		t.Fatalf("enterworld ticket = %v", entry)
	}

	if shown := manage(testAccount, map[string]any{"action": "options", "showPrivateChat": true}); shown["showPrivateChat"] != true {
		t.Fatalf("options = %v", shown)
	}
	if !api.TicketRevoked(transportTicket) {
		t.Fatal("a changed switch must refuse the ticket minted under the old one")
	}
	again, _ := enter(code, "transport")["token"].(string)
	if grant, _ := api.TicketGrant(again); !grant.ShowPrivateChat {
		t.Fatalf("the new switch is not in the grant: %+v", grant)
	}

	manage(testAccount, map[string]any{"action": "revoke", "role": "view"})
	if refused := enter(code, "resolve"); refused["code"] != "UNKNOWN_KEY" {
		t.Fatalf("a revoked code still enters: %v", refused)
	}
	if !api.TicketRevoked(again) {
		t.Fatal("revoking must refuse the outstanding ticket")
	}
	// The issue, the changed switch and the revocation each ended the view
	// code's sessions, and nothing touched the control key's.
	if !slices.Equal(ended, []characterkey.Role{characterkey.RoleView, characterkey.RoleView, characterkey.RoleView}) {
		t.Fatalf("ended sessions = %v", ended)
	}
	if bad := enter("not a key", "resolve"); bad["code"] != "UNKNOWN_KEY" {
		t.Fatalf("garbage = %v", bad)
	}
}

/*
================
TestKeyTicketsNeedTheAgentsAttestation

A caller reaching the shard itself, without the Agent's session for the
key's account, resolves nothing it could play with.
================
*/
func TestKeyTicketsNeedTheAgentsAttestation(t *testing.T) {
	api, _ := newTestAPI(t)
	api.characterKeys = true
	handler := authenticatedHandler(t, api, testAccount)
	postJSON(t, handler, "/character/create", createBody("KeyHero"))
	answer := postJSON(t, handler, CharacterKeysPath, map[string]any{"characterName": "KeyHero", "action": "issue", "role": "control"})
	key, _ := answer["key"].(string)
	stranger := authenticatedHandler(t, api, "someone-else")
	for _, ticket := range []string{"transport", "enterworld"} {
		refused := postJSON(t, stranger, KeyEntryPath, map[string]any{"key": key, "ticket": ticket})
		if refused["code"] != "UNAUTHORIZED" || refused["token"] != nil {
			t.Fatalf("%s without the account's attestation = %v", ticket, refused)
		}
	}
	// A revoked account: its attestation from before no longer counts.
	api.RevokeAccount(testAccount, 5)
	if revoked := postJSON(t, handler, KeyEntryPath, map[string]any{"key": key, "ticket": "transport"}); revoked["code"] != "UNAUTHORIZED" {
		t.Fatalf("a revoked account's ticket = %v", revoked)
	}
}

/*
================
TestAReplacedControlKeyStopsWorking
================
*/
func TestAReplacedControlKeyStopsWorking(t *testing.T) {
	api, _ := newTestAPI(t)
	api.characterKeys = true
	handler := authenticatedHandler(t, api, testAccount)
	postJSON(t, handler, "/character/create", createBody("KeyHero"))
	issue := func() string {
		answer := postJSON(t, handler, CharacterKeysPath, map[string]any{"characterName": "KeyHero", "action": "issue", "role": "control"})
		key, _ := answer["key"].(string)
		return key
	}
	first, second := issue(), issue()
	enter := func(key string) map[string]any {
		return postJSON(t, handler, KeyEntryPath, map[string]any{"key": key, "ticket": "resolve"})
	}
	if enter(first)["ok"] != false || enter(second)["role"] != "control" {
		t.Fatal("only the newest control key may work")
	}
}

/*
================
TestTheOwnerSeesAnIssuedCodeAgain
================
*/
func TestTheOwnerSeesAnIssuedCodeAgain(t *testing.T) {
	api, _ := newTestAPI(t)
	api.characterKeys = true
	handler := authenticatedHandler(t, api, testAccount)
	postJSON(t, handler, "/character/create", createBody("KeyHero"))
	manage := func(account string, body map[string]any) map[string]any {
		body["characterName"] = "KeyHero"
		return postJSON(t, authenticatedHandler(t, api, account), CharacterKeysPath, body)
	}
	if none := manage(testAccount, map[string]any{"action": "reveal", "role": "view"}); none["code"] != "NOT_ISSUED" {
		t.Fatalf("reveal before any code = %v", none)
	}
	code, _ := manage(testAccount, map[string]any{"action": "issue", "role": "view"})["key"].(string)
	shown := manage(testAccount, map[string]any{"action": "reveal", "role": "view"})
	if shown["ok"] != true || shown["key"] != code || code == "" {
		t.Fatalf("reveal = %v, issued %q", shown, code)
	}
	if foreign := manage("someone-else", map[string]any{"action": "reveal", "role": "view"}); foreign["code"] != "UNKNOWN_CHARACTER" || foreign["key"] != nil {
		t.Fatalf("another account read the code: %v", foreign)
	}
	if bad := manage(testAccount, map[string]any{"action": "reveal"}); bad["code"] != "BAD_REQUEST" {
		t.Fatalf("reveal without a role = %v", bad)
	}
	// Showing a code ends nobody's session.
	var ended int
	api.keyRevoked = func(string, string, characterkey.Role) { ended++ }
	manage(testAccount, map[string]any{"action": "reveal", "role": "view"})
	if ended != 0 {
		t.Fatalf("a reveal ended %d sessions", ended)
	}
	manage(testAccount, map[string]any{"action": "revoke", "role": "view"})
	if gone := manage(testAccount, map[string]any{"action": "reveal", "role": "view"}); gone["code"] != "NOT_ISSUED" {
		t.Fatalf("a revoked code is still shown: %v", gone)
	}
}

/*
================
TestACodeWithNoStoredTextSaysSo

A code issued before texts were kept (or whose copy is gone) can only be
replaced.
================
*/
func TestACodeWithNoStoredTextSaysSo(t *testing.T) {
	api, authority := newTestAPI(t)
	api.characterKeys = true
	handler := authenticatedHandler(t, api, testAccount)
	postJSON(t, handler, "/character/create", createBody("KeyHero"))
	var charID int64
	var division string
	for _, shard := range authority.DivisionIDs() {
		authority.ReadCharacters(shard, func(characters []*domain.Character) {
			for _, c := range characters {
				if c.Name == "KeyHero" {
					charID, division = c.ID, shard
				}
			}
		})
	}
	if _, err := authority.UpdateCharacterKeys(division, charID, func(keys *domain.CharacterKeys) {
		keys.ViewHash = "a-hash-with-no-copy"
	}); err != nil {
		t.Fatal(err)
	}
	answer := postJSON(t, handler, CharacterKeysPath, map[string]any{"characterName": "KeyHero", "action": "reveal", "role": "view"})
	if answer["code"] != "NOT_STORED" || answer["key"] != nil {
		t.Fatalf("reveal = %v", answer)
	}
}

/*
================
TestTheStatusCountsTheViewers
================
*/
func TestTheStatusCountsTheViewers(t *testing.T) {
	api, _ := newTestAPI(t)
	api.characterKeys = true
	api.viewerCount = func(_, name string) int {
		if name == "KeyHero" {
			return 3
		}
		return 0
	}
	handler := authenticatedHandler(t, api, testAccount)
	postJSON(t, handler, "/character/create", createBody("KeyHero"))
	status := postJSON(t, handler, CharacterKeysPath, map[string]any{"characterName": "KeyHero", "action": "status"})
	if status["viewers"] != float64(3) {
		t.Fatalf("status = %v", status)
	}
}
