/*
===========================================================================

vsrostartersilk.go - a one-time silk grant per account

LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1). Owner decision,
2026-11-27: every account starts with 100,000 silk, so a player and the
AI playing for them can buy anything in the Item Mall. The grant is keyed
on its own grant-day row (grant_days.go keeps every row, no retention),
not on the wallet's existence, so an account that already has a wallet is
topped up exactly once too.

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
GrantSilkOnce

Credit amount to the account's granted silk unless a grant of this source
was ever recorded for it. One transaction: the credit, its silk history
row and the grant-day marker land together. Reports whether it granted.
================
*/
func (s *Store) GrantSilkOnce(accountID, source string, amount uint32) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if accountID == "" || source == "" || s.db == nil {
		return false, fmt.Errorf("silk grant: account unavailable")
	}
	if amount == 0 {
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
	atMs := s.now().UnixMilli()
	if _, err := creditSilkTx(tx, accountID, amount, atMs); err != nil {
		return false, err
	}
	if err := addGrantDayTx(tx, atMs, accountID, source, grantItemSilk, int64(amount)); err != nil {
		return false, err
	}
	return true, tx.Commit()
}
