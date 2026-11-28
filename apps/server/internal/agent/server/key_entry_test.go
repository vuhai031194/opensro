/*
===========================================================================

key_entry_test.go - the Agent's side of a character key sign-in

===========================================================================
*/
package agentserver

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"testing"
)

/*
================
TestKeyEntrySignsForTheKeysAccountOnlyWhenItMaySignIn

The Agent resolves a key, then asks for a ticket with a session it signs
for the key's account; an account that resolves to no credential gets none.
The answer never names the account.
================
*/
func TestKeyEntrySignsForTheKeysAccountOnlyWhenItMaySignIn(t *testing.T) {
	var mu sync.Mutex
	var asked []string
	account := "tester"
	worker := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Ticket string `json:"ticket"`
		}
		_ = json.NewDecoder(r.Body).Decode(&request)
		signed := strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ")
		mu.Lock()
		defer mu.Unlock()
		if signed {
			asked = append(asked, request.Ticket+" signed")
		} else {
			asked = append(asked, request.Ticket)
		}
		answer := map[string]any{"ok": true, "accountId": account, "characterName": "Hero", "role": "view"}
		if request.Ticket != keyTicketResolve {
			answer["token"] = "ticket"
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(answer)
	})
	gameworld := newAgentFixture(t, worker, worker)
	publishFixtureLease(t, gameworld, "alpha", "worker-alpha", 1, 0)
	enter := func(ticket string) map[string]any {
		return decodeObject(t, performJSON(t, gameworld.handler, http.MethodPost, keyEntryPath,
			`{"key":"any","serverId":"alpha","ticket":"`+ticket+`"}`, ""))
	}
	minted := enter("transport")
	if minted["token"] != "ticket" || minted["characterName"] != "Hero" || minted["divisionId"] != "alpha" {
		t.Fatalf("key entry = %v", minted)
	}
	if _, named := minted["accountId"]; named {
		t.Fatalf("the answer names the account: %v", minted)
	}
	mu.Lock()
	if strings.Join(asked, ",") != "resolve,transport signed" {
		t.Fatalf("the shard was asked %v", asked)
	}
	asked, account = nil, "nobody"
	mu.Unlock()
	if refused := enter("transport"); refused["code"] != "ACCOUNT_BLOCKED" || refused["token"] != nil {
		t.Fatalf("an account that cannot sign in = %v", refused)
	}
	mu.Lock()
	defer mu.Unlock()
	if strings.Join(asked, ",") != "resolve" {
		t.Fatalf("a ticket was asked for a blocked account: %v", asked)
	}
}
