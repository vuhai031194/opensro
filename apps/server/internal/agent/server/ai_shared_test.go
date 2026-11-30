/*
===========================================================================

ai_shared_test.go - /title/ai-shared, the AI players' shared board

===========================================================================
*/
package agentserver

import (
	"encoding/json"
	"net/http"
	"sync"
	"testing"
	"time"

	"opensro.online/server/internal/agent/aishared"
)

/*
================
newAISharedFixture

A shard that answers every key as Zin's control key (or as role says),
counting the questions, and an Agent with the board on unless off.
================
*/
func newAISharedFixture(t *testing.T, on bool, role *string) (agentFixture, *int) {
	t.Helper()
	var mu sync.Mutex
	asked := 0
	worker := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		asked++
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "accountId": "tester", "characterName": "Zin",
			"role": *role})
	})
	fixture := newAgentFixture(t, worker, worker, func(config *Config) {
		if !on {
			return
		}
		board, err := aishared.New(config.Now)
		if err != nil {
			t.Fatal(err)
		}
		config.AIShared = board
	})
	publishFixtureLease(t, fixture, "alpha", "worker-alpha", 1, 0)
	return fixture, &asked
}

/*
================
TestAISharedFilesUnderTheKeysCharacter

The character is the shard's, never the body's; a second call within the
key's lifetime asks the shard nothing; a view code is refused; off is 404.
================
*/
func TestAISharedFilesUnderTheKeysCharacter(t *testing.T) {
	role := "control"
	fixture, asked := newAISharedFixture(t, true, &role)
	post := func(body string) map[string]any {
		return decodeObject(t, performJSON(t, fixture.handler, http.MethodPost, aiSharedPath, body, ""))
	}
	if forged := post(`{"key":"SROC-1","serverId":"alpha","spot":{"x":0,"y":0,"kind":"death","who":"AI_NInt"}}`); forged["code"] != "BAD_REQUEST" {
		t.Fatalf("a body naming a character = %v", forged)
	}
	answer := post(`{"key":"SROC-1","serverId":"alpha","spot":{"x":-4084,"y":-1158,"kind":"death"}}`)
	spots, _ := answer["spots"].([]any)
	if answer["ok"] != true || len(spots) != 1 {
		t.Fatalf("post = %v", answer)
	}
	if spot := spots[0].(map[string]any); spot["mine"] != true || spot["who"] != nil || spot["by"] == "tester" {
		t.Fatalf("spot = %v", spot)
	}
	*fixture.now = fixture.now.Add(time.Minute)
	if read := post(`{"key":"SROC-1","serverId":"alpha"}`); read["ok"] != true || *asked != 1 {
		t.Fatalf("read = %v, shard asked %d times", read, *asked)
	}
	if bad := post(`{"key":"SROC-1","serverId":"alpha","spot":{"x":0,"y":0,"kind":"loot"}}`); bad["code"] != "INVALID_ENTRY" {
		t.Fatalf("a kind no AI sends = %v", bad)
	}
	role = "view"
	if viewer := post(`{"key":"SROV-2","serverId":"alpha"}`); viewer["code"] != "CONTROL_KEY_REQUIRED" {
		t.Fatalf("a view code = %v", viewer)
	}
	if missing := post(`{"serverId":"alpha"}`); missing["code"] != "BAD_REQUEST" {
		t.Fatalf("no key = %v", missing)
	}
	off, _ := newAISharedFixture(t, false, &role)
	response := performJSON(t, off.handler, http.MethodPost, aiSharedPath, `{"key":"SROC-1","serverId":"alpha"}`, "")
	if response.Code != http.StatusNotFound || decodeObject(t, response)["code"] != "AI_SHARED_DISABLED" {
		t.Fatalf("off = %d %s", response.Code, response.Body.String())
	}
}
