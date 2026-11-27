/*
===========================================================================

wiring_vsrosilk.go - every account starts with silk (VSRO local)

LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1). Owner decision,
2026-11-27: each account starts with 100,000 silk so a player, and the AI
that plays for them, can buy anything in the Item Mall.
SRO_VSRO_STARTER_SILK sets the amount (default 100000; 0 or "off" turns
it off). The grant happens once per account (store.GrantSilkOnce): at
world entry, and before any mall balance read or purchase, so no mall
operation can come before it.

===========================================================================
*/
package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"

	log "github.com/sirupsen/logrus"

	"opensro.online/server/internal/domain"
	"opensro.online/server/internal/game/enterworld"
)

const (
	envVsroStarterSilk     = "SRO_VSRO_STARTER_SILK"
	vsroStarterSilkSource  = "vsro-starter-silk"
	vsroStarterSilkDefault = 100000
)

// silkOnceGranter is the store's one-time grant (store/vsrostartersilk.go).
type silkOnceGranter interface {
	GrantSilkOnce(accountID, source string, amount uint32) (bool, error)
}

/*
================
vsroStarterSilkAmount

The configured grant, 0 when it is off or the base is not VSRO.
================
*/
func vsroStarterSilkAmount() (uint32, error) {
	if os.Getenv("SRO_VSRO_BASE") != "1" {
		return 0, nil
	}
	raw := strings.ToLower(strings.TrimSpace(os.Getenv(envVsroStarterSilk)))
	switch raw {
	case "":
		return vsroStarterSilkDefault, nil
	case "0", "off", "false":
		return 0, nil
	}
	n, err := strconv.ParseUint(raw, 10, 32)
	if err != nil {
		return 0, fmt.Errorf("%s: %q is not a silk amount", envVsroStarterSilk, raw)
	}
	return uint32(n), nil
}

/*
================
vsroStarterSilk

The mall authority with the one-time grant in front of every balance
read and purchase.
================
*/
type vsroStarterSilk struct {
	inner  domain.MallAuthority
	store  silkOnceGranter
	amount uint32
}

func (v *vsroStarterSilk) grant(character *domain.Character) error {
	if character == nil || character.AccountID == "" {
		return nil
	}
	granted, err := v.store.GrantSilkOnce(character.AccountID, vsroStarterSilkSource, v.amount)
	if granted {
		log.Infof("item mall: account %s received the %d starter silk (%s)", character.AccountID, v.amount, envVsroStarterSilk)
	}
	return err
}

func (v *vsroStarterSilk) MallBalance(character *domain.Character) (domain.MallBalance, error) {
	if err := v.grant(character); err != nil {
		return domain.MallBalance{}, err
	}
	return v.inner.MallBalance(character)
}

func (v *vsroStarterSilk) PurchaseMall(character *domain.Character, cost domain.MallBalance,
	grant func(rows []domain.InventoryRow, earnedOnly bool) ([]domain.InventoryRow, error)) (domain.MallBalance, error) {
	if err := v.grant(character); err != nil {
		return domain.MallBalance{}, err
	}
	return v.inner.PurchaseMall(character, cost, grant)
}

func (v *vsroStarterSilk) SilkHistory(character *domain.Character, periodDays int, limit int) ([]domain.SilkHistoryRow, uint32, error) {
	return v.inner.SilkHistory(character, periodDays, limit)
}

/*
================
applyVsroStarterSilk

Wraps the mall authority and chains the grant onto world entry; the
authority is returned unchanged when the grant is off.
================
*/
func applyVsroStarterSilk(store silkOnceGranter, authority domain.MallAuthority, deps *enterworld.Deps) (domain.MallAuthority, error) {
	amount, err := vsroStarterSilkAmount()
	if err != nil || amount == 0 || authority == nil {
		return authority, err
	}
	wrapped := &vsroStarterSilk{inner: authority, store: store, amount: amount}
	entry := deps.EntryBetaSilk
	deps.EntryBetaSilk = func(character *enterworld.Character) {
		if entry != nil {
			entry(character)
		}
		if err := wrapped.grant(character); err != nil {
			log.Warnf("item mall: starter silk for %s: %v", character.AccountID, err)
		}
	}
	log.Infof("item mall: every account starts with %d silk (%s, LOCAL VSRO PATCH)", amount, envVsroStarterSilk)
	return wrapped, nil
}
