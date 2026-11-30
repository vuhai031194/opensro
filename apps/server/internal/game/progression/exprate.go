/*
===========================================================================

exprate.go - flat EXP and SP rates (port-only, not native)

LOCAL VSRO PATCH (owner, 2026-11-28): "x100 EXP and SP from all sources".
SRO_EXP_RATE multiplies every character EXP gain and every attack pet's
gain; SRO_SP_RATE multiplies every skill EXP gain, which converts to SP at
SkillExpPerSP. Kills, party shares, PvP, quests, event rewards and the
Academy graduation all pass through here. Losses (the death penalty), a
resurrection's refund and job EXP stay native. Unset, invalid or 1 is
native. While the beta growth is on, these multiply on top of it.

The 0x30D2 delta is one signed dword, and a large quest reward at x100 is
past it. A rated gain is therefore committed in wire-sized steps, so the
character receives all of it and the client walks every step on the same
curve.

===========================================================================
*/
package progression

import (
	"math"
	"os"
	"strconv"
	"strings"

	"opensro.online/server/internal/game/enterworld"
	"opensro.online/server/internal/game/item/wire"
)

// EnvExpRate sets the flat character and attack-pet EXP rate (1..maxFlatRate).
const EnvExpRate = "SRO_EXP_RATE"

// EnvSkillExpRate sets the flat skill-EXP (SP) rate (1..maxFlatRate).
const EnvSkillExpRate = "SRO_SP_RATE"

// maxFlatRate bounds an operator rate.
const maxFlatRate = 10_000

// maxWireGain is the largest gain one 0x30D2 delta carries.
const maxWireGain int64 = math.MaxInt32

// maxRatedGain bounds a rated gain to a finite number of wire steps.
const maxRatedGain = 1024 * maxWireGain

/*
================
FlatRates

The operator's flat multipliers on positive gains. The zero value is native.
================
*/
type FlatRates struct {
	Exp      int64
	SkillExp int64
}

/*
================
FlatRatesFromEnv
================
*/
func FlatRatesFromEnv() FlatRates {
	return FlatRates{Exp: flatRateFromEnv(EnvExpRate), SkillExp: flatRateFromEnv(EnvSkillExpRate)}
}

/*
================
flatRateFromEnv

One rate the operator set, 1 (native) when unset or invalid.
================
*/
func flatRateFromEnv(env string) int64 {
	n, err := strconv.ParseInt(strings.TrimSpace(os.Getenv(env)), 10, 64)
	if err != nil || n < 1 || n > maxFlatRate {
		return 1
	}
	return n
}

/*
================
FlatRates.Active
================
*/
func (r FlatRates) Active() bool {
	return r.Exp > 1 || r.SkillExp > 1
}

/*
================
FlatRates.scale

Positive gains only: the death penalty stays native.
================
*/
func (r FlatRates) scale(expDelta, skillExpDelta int64) (int64, int64) {
	return rateGain(expDelta, r.Exp), rateGain(skillExpDelta, r.SkillExp)
}

/*
================
rateGain
================
*/
func rateGain(delta, rate int64) int64 {
	if delta <= 0 || rate <= 1 {
		return delta
	}
	if delta > maxRatedGain/rate {
		return maxRatedGain
	}
	return delta * rate
}

/*
================
FlatRates.PetPace

The attack pets' EXP multiplier at an owner level: the flat EXP rate over
the pace already installed (nil is native). Without an EXP rate the pace
comes back unchanged, so a nil pace keeps the native pet level loop.
================
*/
func (r FlatRates) PetPace(pace func(ownerLevel int64) float64) func(ownerLevel int64) float64 {
	if r.Exp <= 1 {
		return pace
	}
	rate := float64(r.Exp)
	return func(ownerLevel int64) float64 {
		if pace == nil {
			return rate
		}
		return rate * max(pace(ownerLevel), 1)
	}
}

/*
================
commitRated

commitExperience for a gain the flat rates may have raised past one wire
delta. With the rates off it is one native commit. The kill's gauge
animation rides the first step only. The caller owns the transaction.
================
*/
func (rt *Runtime) commitRated(
	character *enterworld.Character,
	expDelta, skillExpDelta int64,
	sourceGid uint32,
) ([]wire.Frame, bool, int64) {
	if !rt.Rates.Active() {
		return rt.commitExperience(character, expDelta, skillExpDelta, sourceGid)
	}
	var frames []wire.Frame
	changed := false
	spMinted := int64(0)
	for {
		expStep := min(expDelta, maxWireGain)
		skillStep := min(skillExpDelta, maxWireGain)
		stepFrames, ok, minted := rt.commitExperience(character, expStep, skillStep, sourceGid)
		if !ok {
			// Refused, or the level cap took the whole step.
			break
		}
		frames = append(frames, stepFrames...)
		changed = true
		spMinted += minted
		expDelta -= expStep
		skillExpDelta -= skillStep
		if expDelta <= 0 && skillExpDelta <= 0 {
			break
		}
		sourceGid = 0
	}
	return frames, changed, spMinted
}
