/*
===========================================================================

startergold_test.go - the one-time starter gold credit (LOCAL VSRO PATCH)

===========================================================================
*/
package enterworld

import "testing"

/*
================
TestCreditStarterGoldAddsAndCaps

The grant adds to what the record holds (none counts as 0) and never
passes the record's ceiling; a non-positive amount changes nothing.
================
*/
func TestCreditStarterGoldAddsAndCaps(t *testing.T) {
	t.Parallel()

	fresh := &Character{}
	CreditStarterGold(fresh, 100000)
	if fresh.Gold == nil || *fresh.Gold != 100000 {
		t.Fatalf("fresh gold = %v; want 100000", fresh.Gold)
	}
	held := int64(250)
	rich := &Character{}
	rich.Gold = &held
	CreditStarterGold(rich, 100000)
	if *rich.Gold != 100250 {
		t.Fatalf("held gold = %d; want 100250", *rich.Gold)
	}
	near := starterGoldCeiling - 5
	capped := &Character{}
	capped.Gold = &near
	CreditStarterGold(capped, 100000)
	if *capped.Gold != starterGoldCeiling {
		t.Fatalf("capped gold = %d; want %d", *capped.Gold, starterGoldCeiling)
	}
	CreditStarterGold(fresh, 0)
	if *fresh.Gold != 100000 {
		t.Fatalf("a zero grant changed gold to %d", *fresh.Gold)
	}
}
