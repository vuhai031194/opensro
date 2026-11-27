/*
===========================================================================

vsrostartergold.go - the marker of a one-time grant whose credit lands elsewhere

LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1). Owner decision,
2026-11-27: every character starts with 100,000 gold, so the early game is
not spent with no potions and no money. The gold itself is credited by
the character's own commit door at world entry (enterworld/bootstrap.go,
door "vsro-starter-gold"); this file only records, once, that the grant
was made, on the same grant-day rows the silk grants keep (grant_days.go,
no retention), so a character is never granted twice.

===========================================================================
*/
package store

import (
	"database/sql"
	"errors"
	"fmt"
)

/*
================
MarkGrantOnce

Record one grant of source for the account unless one was ever recorded,
and report whether this call recorded it. The caller credits the grant
only on true, after the marker is committed: a failed credit then loses
the grant instead of granting it twice.
================
*/
func (s *Store) MarkGrantOnce(accountID, source, item string, total int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if accountID == "" || source == "" || s.db == nil {
		return false, fmt.Errorf("grant marker: account unavailable")
	}
	if total <= 0 {
		return false, nil
	}
	if err := s.flushDeferredLocked(); err != nil {
		return false, err
	}
	tx, err := s.beginTxLocked()
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()
	var seen int
	err = tx.QueryRow(`SELECT 1 FROM grant_account_days WHERE account_id = ? AND source = ? LIMIT 1`, accountID, source).Scan(&seen)
	if err == nil {
		return false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	if err := addGrantDayTx(tx, s.now().UnixMilli(), accountID, source, item, total); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}
