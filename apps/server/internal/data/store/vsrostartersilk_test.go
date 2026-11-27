/*
===========================================================================

vsrostartersilk_test.go - the one-time silk grant (LOCAL VSRO PATCH)

===========================================================================
*/
package store

import "testing"

/*
================
TestGrantSilkOnceGrantsOncePerAccount

A fresh account and one that already has a wallet each receive the grant
exactly once, across a reopen; another source is a separate grant.
================
*/
func TestGrantSilkOnceGrantsOncePerAccount(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	s := openTest(t, dir, newTestClock())
	if _, err := s.GrantSilk("old", 40); err != nil {
		t.Fatal(err)
	}
	for _, account := range []string{"fresh", "old"} {
		if granted, err := s.GrantSilkOnce(account, "vsro-starter-silk", 100000); err != nil || !granted {
			t.Fatalf("%s first grant: granted=%v err=%v", account, granted, err)
		}
		if granted, err := s.GrantSilkOnce(account, "vsro-starter-silk", 100000); err != nil || granted {
			t.Fatalf("%s second grant must not land: granted=%v err=%v", account, granted, err)
		}
	}
	s.Close()
	reopened := openTest(t, dir, newTestClock())
	defer reopened.Close()
	if granted, err := reopened.GrantSilkOnce("fresh", "vsro-starter-silk", 100000); err != nil || granted {
		t.Fatalf("after reopen: granted=%v err=%v", granted, err)
	}
	for account, want := range map[string]uint32{"fresh": 100000, "old": 100040} {
		var silk uint32
		if err := reopened.db.QueryRow(`SELECT silk FROM mall_accounts WHERE account_id = ?`, account).Scan(&silk); err != nil || silk != want {
			t.Fatalf("%s silk = %d, %v; want %d", account, silk, err, want)
		}
	}
	if granted, err := reopened.GrantSilkOnce("fresh", "another", 5); err != nil || !granted {
		t.Fatalf("another source: granted=%v err=%v", granted, err)
	}
	if granted, err := reopened.GrantSilkOnce("fresh", "vsro-starter-silk", 0); err != nil || granted {
		t.Fatalf("zero amount: granted=%v err=%v", granted, err)
	}
}
