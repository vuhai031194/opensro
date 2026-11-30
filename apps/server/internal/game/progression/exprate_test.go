/*
===========================================================================

exprate_test.go - the flat EXP and SP rates (exprate.go)

Unset and invalid settings are native. A rated gain is multiplied once,
losses and refunds are not, and a gain past one wire delta arrives whole.

===========================================================================
*/
package progression

import (
	"encoding/binary"
	"testing"

	"opensro.online/server/internal/game/enterworld"
	"opensro.online/server/internal/game/item/wire"
)

/*
================
TestFlatRatesFromEnv
================
*/
func TestFlatRatesFromEnv(t *testing.T) {
	cases := []struct {
		raw  string
		want int64
	}{
		{"", 1},
		{"100", 100},
		{" 100 ", 100},
		{"1", 1},
		{"0", 1},
		{"-3", 1},
		{"abc", 1},
		{"10001", 1},
		{"10000", 10_000},
	}
	for _, c := range cases {
		t.Setenv(EnvExpRate, c.raw)
		t.Setenv(EnvSkillExpRate, c.raw)
		want := FlatRates{Exp: c.want, SkillExp: c.want}
		if got := FlatRatesFromEnv(); got != want || got.Active() != (c.want > 1) {
			t.Fatalf("%q: rates %+v, want %+v", c.raw, got, want)
		}
	}
}

/*
================
TestFlatRatesScaleGainsOnly
================
*/
func TestFlatRatesScaleGainsOnly(t *testing.T) {
	rates := FlatRates{Exp: 100, SkillExp: 50}
	if exp, sp := rates.scale(123, 4); exp != 12_300 || sp != 200 {
		t.Fatalf("gain %d/%d", exp, sp)
	}
	if exp, sp := rates.scale(-500, 0); exp != -500 || sp != 0 {
		t.Fatalf("loss %d/%d, want the native loss", exp, sp)
	}
	if exp, _ := (FlatRates{}).scale(123, 4); exp != 123 {
		t.Fatalf("zero value %d, want native", exp)
	}
	if exp, _ := rates.scale(1<<62, 0); exp != maxRatedGain {
		t.Fatalf("saturation %d", exp)
	}
}

/*
================
TestFlatRatesPetPace
================
*/
func TestFlatRatesPetPace(t *testing.T) {
	if pace := (FlatRates{SkillExp: 100}).PetPace(nil); pace != nil {
		t.Fatal("no EXP rate must keep the native pet loop")
	}
	rates := FlatRates{Exp: 100}
	if got := rates.PetPace(nil)(40); got != 100 {
		t.Fatalf("pet pace %v, want 100", got)
	}
	if got := rates.PetPace(func(int64) float64 { return 3 })(40); got != 300 {
		t.Fatalf("pet pace over a beta pace %v, want 300", got)
	}
}

/*
================
ratedFixture

A level-50 character in a world whose curve prices every level.
================
*/
func ratedFixture(rates FlatRates) (*Runtime, *enterworld.Character) {
	character := levelupTestCharacter()
	character.Level = int64Ptr(50)
	character.MaxLevel = int64Ptr(50)
	character.Experience = int64Ptr(0)
	character.SkillExp = int64Ptr(0)
	character.SkillPoints = int64Ptr(0)
	rt := NewRuntime(&enterworld.Deps{
		Characters: enterworld.StaticCharacterSource{testDivision: {character}},
		Items:      emptyItemRefs{},
		Levels:     growthLevels{},
	})
	rt.Rates = rates
	return rt, character
}

/*
================
TestFlatRatesRaiseEveryGrant

The shared updater (kills, parties, quests, events) and the fixed Academy
grant both pay the rate; a resurrection's refund does not.
================
*/
func TestFlatRatesRaiseEveryGrant(t *testing.T) {
	rt, character := ratedFixture(FlatRates{Exp: 100, SkillExp: 100})
	if _, ok := rt.ExperienceUpdater()(character, 10, 6, 0); !ok {
		t.Fatal("grant refused")
	}
	if *character.Experience != 1_000 || *character.SkillPoints != 1 || *character.SkillExp != 200 {
		t.Fatalf("exp %d, sp %d, skill exp %d; want 1000, 1, 200",
			*character.Experience, *character.SkillPoints, *character.SkillExp)
	}

	rt, character = ratedFixture(FlatRates{Exp: 100})
	rt.GrantUnscaledExperience(character, 10)
	if *character.Experience != 1_000 {
		t.Fatalf("fixed grant landed as %d, want 1000", *character.Experience)
	}

	rt, character = ratedFixture(FlatRates{Exp: 100})
	if _, ok := rt.ExperienceRefundUpdater()(character, 10); !ok || *character.Experience != 10 {
		t.Fatalf("refund landed as %d, want 10", *character.Experience)
	}
}

/*
================
TestFlatRatesPayAGainPastOneWireDelta

Two billion x100 is far past one signed dword: every step is sent and the
character receives the whole gain.
================
*/
func TestFlatRatesPayAGainPastOneWireDelta(t *testing.T) {
	const native, rate = 2_000_000_000, 100
	rt, character := ratedFixture(FlatRates{Exp: rate, SkillExp: rate})
	frames, ok := rt.ExperienceUpdater()(character, 0, native, 7)
	if !ok {
		t.Fatal("grant refused")
	}
	if want := int64(native*rate) / SkillExpPerSP; *character.SkillPoints != min(want, clampSkillPoints(want)) {
		t.Fatalf("sp %d, want %d", *character.SkillPoints, want)
	}

	var sent int64
	animated := 0
	for _, frame := range frames {
		if frame.Opcode != wire.OpExpUpdate {
			continue
		}
		source := binary.LittleEndian.Uint32(frame.Payload)
		if source != 0 {
			animated++
		}
		// source u32, EXP delta s32, skill-EXP delta s32.
		sent += int64(int32(binary.LittleEndian.Uint32(frame.Payload[8:])))
	}
	if sent != native*rate || animated != 1 {
		t.Fatalf("frames carried %d with %d animations, want %d with 1", sent, animated, int64(native*rate))
	}
}

/*
================
capLevels

The curve with only the native cap's row: a crossing past it would refuse.
================
*/
type capLevels struct{ growthLevels }

/*
================
capLevels.ExpRequired
================
*/
func (capLevels) ExpRequired(level int64) (int64, bool) {
	return 400_000, level == LevelCap
}

/*
================
TestFlatRatesStopAtTheLevelCap

At the cap the EXP freezes below the next level on the first step while the
SP of every step is still paid.
================
*/
func TestFlatRatesStopAtTheLevelCap(t *testing.T) {
	const native, rate = 2_000_000_000, 100
	rt, character := ratedFixture(FlatRates{Exp: rate, SkillExp: rate})
	rt.deps = &enterworld.Deps{
		Characters: enterworld.StaticCharacterSource{testDivision: {character}},
		Items:      emptyItemRefs{},
		Levels:     capLevels{},
	}
	character.Level = int64Ptr(LevelCap)
	character.MaxLevel = int64Ptr(LevelCap)
	if _, ok := rt.ExperienceUpdater()(character, native, native, 0); !ok {
		t.Fatal("grant refused")
	}
	if *character.Level != LevelCap || *character.Experience != 400_000-1 {
		t.Fatalf("level %d exp %d, want the frozen cap", *character.Level, *character.Experience)
	}
	if want := clampSkillPoints(int64(native*rate) / SkillExpPerSP); *character.SkillPoints != want {
		t.Fatalf("sp %d, want %d", *character.SkillPoints, want)
	}
}
