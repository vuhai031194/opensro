/*
===========================================================================

gmskillpoints.go - the GM's /SETSP, a test cheat

Port-only, not native (owner, 2026-11-27: SP for testing without stopping
the shard). SRO_GM_SETSP, off by default. The GM names a character and the
SP it shall hold; the record changes under the division lock and an online
character is pushed its new total, as any other SP change shows it.

===========================================================================
*/
package action

import (
	"os"
	"strings"

	log "github.com/sirupsen/logrus"

	"opensro.online/server/internal/game/item/wire"
)

// EnvGMSetSP turns /SETSP on ("on", "1", "true"). Default off.
const EnvGMSetSP = "SRO_GM_SETSP"

// MaxGMSkillPoints bounds one /SETSP: far past what any build spends.
const MaxGMSkillPoints = 10_000_000

/*
================
GMSetSPFromEnv

"on", "1" or "true" enable; everything else reads off, the native direction.
================
*/
func GMSetSPFromEnv() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(EnvGMSetSP))) {
	case "on", "1", "true":
		return true
	}
	return false
}

/*
================
SetGMSkillPoints

The gmcommand port: set the skill points of the character named name.
False with the switch off, an unknown or deleting character, or points
past MaxGMSkillPoints.
================
*/
func (rt *Runtime) SetGMSkillPoints(division, sender, name string, points uint32) bool {
	if !rt.GMSetSP || points > MaxGMSkillPoints {
		return false
	}
	unlock := rt.lockDivision(division)
	defer unlock()
	c := rt.findCharacter(division, name)
	if c == nil {
		return false
	}
	var before int64
	if !rt.deps.Update(c, "gm-set-skill-points", func() bool {
		if c.DeletePending {
			return false
		}
		if c.SkillPoints != nil {
			before = *c.SkillPoints
		}
		after := int64(points)
		c.SkillPoints = &after
		return true
	}) {
		return false
	}
	log.WithFields(log.Fields{"gm": sender, "character": c.Name, "before": before, "after": points}).Info("sp: GM set")
	if rt.PushCharacterFrames != nil {
		rt.PushCharacterFrames(division, c.Name,
			[]wire.Frame{{Opcode: wire.OpPointsUpdate, Payload: wire.EncodePointsSkillUpdate(points, true)}})
	}
	return true
}
