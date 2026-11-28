/*
===========================================================================

skilldata_activity.go - what a skill row's cast does with its caster

The action actor's lifetime and the activity that says whether a cast is
queued and halts a walk (the rows are skilldata.go's).

===========================================================================
*/

package enterworld

/*
==================
ActionLifecycleMs

ActionLifecycleMs returns the complete authored action-actor lifetime.
The sum is widened before addition so valid u32 source cells cannot wrap.
This is the server B505/behavior deadline contract; BAN duration remains a
client presentation input and is never consulted here.
==================
*/
func (r SkillRow) ActionLifecycleMs() (uint64, bool) {
	if !r.ActionCastingTimePinned || !r.ActionDurationPinned {
		return 0, false
	}
	return uint64(r.ActionCastingTimeMs) + uint64(r.ActionDurationMs), true
}

// continueBasicAttackColumn is ref +0x90 (_RefSkill Action_AutoAttackType).
// The server's auto-command actor resumes the basic attack only
// when the byte is exactly 1 (cmp byte [ref+0x90], 1); the 2 that
// 371 retail rows author (the bow buffs among them) and 0 end the attack.
// The chain-latency reader's nonzero test only returns the borrowed chain latency.
const continueBasicAttackColumn = 19

// resumesBasicAttack is the one value the resume check accepts.
const resumesBasicAttack = 1

// skillActivityQueued is the activity (column 8) of an ordinary cast;
// the server's cast start compares ref +0x65 with 2.
const skillActivityQueued uint8 = 2

/*
==================
HaltsWalk

Whether a cast of this row stops its caster's walk: the server's cast
start calls StopMove for activity 2. Instant
activities (imbues, speed skills) run beside the walk.
==================
*/
func (r SkillRow) HaltsWalk() bool {
	return r.QueuedActivity()
}

/*
==================
QueuedActivity

Whether the row is an ordinary queued cast (activity 2). The reference
server's skill-cast command starts only these; any other activity - 0 on
every passive - is consumed there with no frame (#4152 cites the read).
==================
*/
func (r SkillRow) QueuedActivity() bool {
	return r.ActionKind == skillActivityQueued
}
