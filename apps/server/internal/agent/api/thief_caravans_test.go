/*
===========================================================================

thief_caravans_test.go - /auth/thief-caravans: off by default, control key only

===========================================================================
*/
package agentapi

import (
	"testing"
)

/*
================
TestThiefCaravansNeedTheReaderAndAControlKey

Without the GameWorld's reader (SRO_THIEF_CARAVANS off) the route answers
DISABLED, the native default. With it, a view code reads nothing, the
control key reads its own character's list, and the world's refusal is
passed on as given.
================
*/
func TestThiefCaravansNeedTheReaderAndAControlKey(t *testing.T) {
	api, _ := newTestAPI(t)
	api.characterKeys = true
	handler := authenticatedHandler(t, api, testAccount)
	postJSON(t, handler, "/character/create", createBody("KeyHero"))
	issue := func(role string) string {
		answer := postJSON(t, handler, CharacterKeysPath, map[string]any{"characterName": "KeyHero", "action": "issue", "role": role})
		key, _ := answer["key"].(string)
		return key
	}
	control, view := issue("control"), issue("view")
	ask := func(key string) map[string]any {
		return postJSON(t, handler, ThiefCaravansPath, map[string]any{"key": key})
	}
	if off := ask(control); off["code"] != "DISABLED" {
		t.Fatalf("with no reader installed: %v", off)
	}

	var asked string
	api.InstallThiefCaravans(func(_, name string) ([]ThiefCaravan, string) {
		asked = name
		return []ThiefCaravan{{Alias: "Merchant", Stars: 3, RegionID: 0x5d87, X: 100, Z: 200}}, ""
	})
	if refused := ask(view); refused["code"] != "CONTROL_KEY_REQUIRED" || asked != "" {
		t.Fatalf("a view code read the caravans: %v", refused)
	}
	if bad := ask("not a key"); bad["code"] != "UNKNOWN_KEY" {
		t.Fatalf("garbage = %v", bad)
	}
	answer := ask(control)
	rows, _ := answer["caravans"].([]any)
	if answer["ok"] != true || len(rows) != 1 || asked != "KeyHero" {
		t.Fatalf("the control key's answer = %v (asked for %q)", answer, asked)
	}
	row, _ := rows[0].(map[string]any)
	if row["alias"] != "Merchant" || row["stars"] != float64(3) || row["regionId"] != float64(0x5d87) || row["x"] != float64(100) || row["z"] != float64(200) {
		t.Fatalf("row = %v", row)
	}

	api.InstallThiefCaravans(func(string, string) ([]ThiefCaravan, string) { return nil, "NO_SUIT" })
	if refused := ask(control); refused["code"] != "NO_SUIT" || refused["caravans"] != nil {
		t.Fatalf("the world's refusal = %v", refused)
	}
	api.InstallThiefCaravans(func(string, string) ([]ThiefCaravan, string) { return nil, "" })
	if empty, _ := ask(control)["caravans"].([]any); empty == nil || len(empty) != 0 {
		t.Fatal("no caravans must answer an empty list, not null")
	}
}
