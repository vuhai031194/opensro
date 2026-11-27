/*
===========================================================================

wiring_vsrogold.go - every character starts with gold (VSRO local)

LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1), port-only, not native.
Owner decision, 2026-11-27: every character starts with 100,000 gold, so
the early game is not spent with no potions and no money.
SRO_VSRO_STARTER_GOLD sets the amount (default 100000; 0 or "off" turns
it off). The grant happens once per character: the store records it on
the grant-day rows (store/vsrostartergold.go) before the bootstrap
credits it (enterworld/startergold.go), so a character that existed
before the switch receives it at its next entry, and never again.

===========================================================================
*/
package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"

	log "github.com/sirupsen/logrus"

	"opensro.online/server/internal/game/enterworld"
)

const (
	envVsroStarterGold     = "SRO_VSRO_STARTER_GOLD"
	vsroStarterGoldSource  = "vsro-starter-gold"
	vsroStarterGoldItem    = "gold"
	vsroStarterGoldDefault = 100000
)

// grantMarker is the store's one-time grant record (store/vsrostartergold.go).
type grantMarker interface {
	MarkGrantOnce(accountID, source, item string, total int64) (bool, error)
}

/*
================
vsroStarterGoldAmount

The configured grant, 0 when it is off or the base is not VSRO.
================
*/
func vsroStarterGoldAmount() (int64, error) {
	if os.Getenv("SRO_VSRO_BASE") != "1" {
		return 0, nil
	}
	raw := strings.ToLower(strings.TrimSpace(os.Getenv(envVsroStarterGold)))
	switch raw {
	case "":
		return vsroStarterGoldDefault, nil
	case "0", "off", "false":
		return 0, nil
	}
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || n < 0 {
		return 0, fmt.Errorf("%s: %q is not a gold amount", envVsroStarterGold, raw)
	}
	return n, nil
}

/*
================
applyVsroStarterGold

Installs the entry hook that records each character's grant once and
answers the amount to credit; nothing is installed when the grant is off.
The grant is keyed on the account and the character's name, so a new
character on the same account gets its own.
================
*/
func applyVsroStarterGold(store grantMarker, deps *enterworld.Deps) error {
	amount, err := vsroStarterGoldAmount()
	if err != nil || amount == 0 || store == nil {
		return err
	}
	deps.EntryStarterGold = func(character *enterworld.Character) int64 {
		if character == nil || character.AccountID == "" || character.Name == "" {
			return 0
		}
		granted, err := store.MarkGrantOnce(character.AccountID, vsroStarterGoldSource+" "+character.Name, vsroStarterGoldItem, amount)
		if err != nil {
			log.Warnf("starter gold for %s: %v", character.Name, err)
			return 0
		}
		if !granted {
			return 0
		}
		log.Infof("starter gold: %s received %d gold (%s)", character.Name, amount, envVsroStarterGold)
		return amount
	}
	log.Infof("every character starts with %d gold (%s, LOCAL VSRO PATCH)", amount, envVsroStarterGold)
	return nil
}
