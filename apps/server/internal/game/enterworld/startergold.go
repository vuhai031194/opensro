/*
===========================================================================

startergold.go - the one-time starter gold, credited at world entry

LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1), port-only, not native.
Owner decision, 2026-11-27: every character starts with 100,000 gold, so
a new player, and the AI that plays for one, does not spend its first
hour with no potions and no money. The bootstrap credits it through the
domain.DoorVsroStarterGold door after Deps.EntryStarterGold has recorded
the grant as made (cmd/services/sro-gameworld/wiring_vsrogold.go), so an
existing character receives it at its next entry, once. Off (nil hook)
the entry is native.

===========================================================================
*/
package enterworld

// starterGoldCeiling is the largest gold a record holds (the coerce bound
// the starting-gold seed uses, equiproster.go).
const starterGoldCeiling int64 = 1<<53 - 1

/*
================
CreditStarterGold

Adds amount to the character's gold, capped at starterGoldCeiling.
================
*/
func CreditStarterGold(character *Character, amount int64) {
	if character == nil || amount <= 0 {
		return
	}
	gold := int64(0)
	if character.Gold != nil {
		gold = *character.Gold
	}
	if amount > starterGoldCeiling-gold {
		gold = starterGoldCeiling
	} else {
		gold += amount
	}
	character.Gold = &gold
}
