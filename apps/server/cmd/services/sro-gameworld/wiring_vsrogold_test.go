/*
===========================================================================

wiring_vsrogold_test.go - the starter gold switch (LOCAL VSRO PATCH)

===========================================================================
*/
package main

import (
	"testing"

	"opensro.online/server/internal/game/enterworld"
)

/*
================
fakeGrantMarker

Records each (account, source) once, as the store does.
================
*/
type fakeGrantMarker struct{ seen map[string]bool }

func (f *fakeGrantMarker) MarkGrantOnce(accountID, source, _ string, total int64) (bool, error) {
	key := accountID + "|" + source
	if total <= 0 || f.seen[key] {
		return false, nil
	}
	f.seen[key] = true
	return true, nil
}

/*
================
TestVsroStarterGoldSwitch

Off unless the base is VSRO; default 100000; "off" and 0 turn it off; a
bad value is an error. Installed, the hook answers the amount once per
character and 0 afterwards.
================
*/
func TestVsroStarterGoldSwitch(t *testing.T) {
	t.Setenv("SRO_VSRO_BASE", "")
	t.Setenv(envVsroStarterGold, "")
	if amount, err := vsroStarterGoldAmount(); err != nil || amount != 0 {
		t.Fatalf("native base: %d, %v", amount, err)
	}
	t.Setenv("SRO_VSRO_BASE", "1")
	if amount, err := vsroStarterGoldAmount(); err != nil || amount != vsroStarterGoldDefault {
		t.Fatalf("default: %d, %v", amount, err)
	}
	for _, off := range []string{"off", "0", "false"} {
		t.Setenv(envVsroStarterGold, off)
		if amount, err := vsroStarterGoldAmount(); err != nil || amount != 0 {
			t.Fatalf("%q: %d, %v", off, amount, err)
		}
	}
	t.Setenv(envVsroStarterGold, "lots")
	if _, err := vsroStarterGoldAmount(); err == nil {
		t.Fatal("a bad amount must be an error")
	}

	t.Setenv(envVsroStarterGold, "5000")
	deps := &enterworld.Deps{}
	if err := applyVsroStarterGold(&fakeGrantMarker{seen: map[string]bool{}}, deps); err != nil || deps.EntryStarterGold == nil {
		t.Fatalf("apply: hook=%v err=%v", deps.EntryStarterGold != nil, err)
	}
	alpha := &enterworld.Character{}
	alpha.AccountID, alpha.Name = "acct", "Alpha"
	beta := &enterworld.Character{}
	beta.AccountID, beta.Name = "acct", "Beta"
	if got := deps.EntryStarterGold(alpha); got != 5000 {
		t.Fatalf("first entry = %d; want 5000", got)
	}
	if got := deps.EntryStarterGold(alpha); got != 0 {
		t.Fatalf("second entry = %d; want 0", got)
	}
	if got := deps.EntryStarterGold(beta); got != 5000 {
		t.Fatalf("another character on the account = %d; want 5000", got)
	}

	t.Setenv(envVsroStarterGold, "off")
	off := &enterworld.Deps{}
	if err := applyVsroStarterGold(&fakeGrantMarker{seen: map[string]bool{}}, off); err != nil || off.EntryStarterGold != nil {
		t.Fatalf("off: hook=%v err=%v", off.EntryStarterGold != nil, err)
	}
}
