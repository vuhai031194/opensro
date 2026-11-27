/*
===========================================================================

vsrostartergold_test.go - the one-time grant marker (LOCAL VSRO PATCH)

===========================================================================
*/
package store

import "testing"

/*
================
TestMarkGrantOnceRecordsOncePerSource

Each source (one per character) is recorded exactly once, across a
reopen; another character on the same account is its own grant, and a
grant of nothing records nothing.
================
*/
func TestMarkGrantOnceRecordsOncePerSource(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	s := openTest(t, dir, newTestClock())
	for _, source := range []string{"vsro-starter-gold Alpha", "vsro-starter-gold Beta"} {
		if marked, err := s.MarkGrantOnce("acct", source, "gold", 100000); err != nil || !marked {
			t.Fatalf("%s first: marked=%v err=%v", source, marked, err)
		}
		if marked, err := s.MarkGrantOnce("acct", source, "gold", 100000); err != nil || marked {
			t.Fatalf("%s second must not mark: marked=%v err=%v", source, marked, err)
		}
	}
	s.Close()
	reopened := openTest(t, dir, newTestClock())
	defer reopened.Close()
	if marked, err := reopened.MarkGrantOnce("acct", "vsro-starter-gold Alpha", "gold", 100000); err != nil || marked {
		t.Fatalf("after reopen: marked=%v err=%v", marked, err)
	}
	if marked, err := reopened.MarkGrantOnce("acct", "vsro-starter-gold Gamma", "gold", 0); err != nil || marked {
		t.Fatalf("zero amount: marked=%v err=%v", marked, err)
	}
	var total int64
	if err := reopened.db.QueryRow(`SELECT SUM(total) FROM grant_account_days WHERE account_id = 'acct'`).Scan(&total); err != nil || total != 200000 {
		t.Fatalf("recorded total = %d, %v; want 200000", total, err)
	}
}
