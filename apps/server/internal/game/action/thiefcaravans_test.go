/*
===========================================================================

thiefcaravans_test.go - the trade transports an AI thief may see

Port-only, not native (SRO_THIEF_CARAVANS): only a thief in the world
wearing the thief suit gets a list, and the list holds each loaded
transport of a suited trader by alias, stars and pose.

===========================================================================
*/
package action

import (
	"testing"

	"opensro.online/server/internal/domain"
	"opensro.online/server/internal/game/enterworld"
)

/*
================
thiefCaravanFixture

The caravan fixture's trader, with the alias "Merchant", and a second
character in the same division who has joined the thieves, both online.
Neither wears a suit yet.
================
*/
func thiefCaravanFixture(t *testing.T) (*Runtime, *enterworld.Character, *enterworld.Character) {
	t.Helper()
	rt, _, trader := caravanFixture(t)
	trader.Job.Alias = "Merchant"
	thief := *trader
	thief.ID, thief.Name = 4, "robber"
	thief.ActiveCOS = nil
	thief.MissionInventory = nil
	thief.Job = domain.CharacterJob{Type: domain.JobThief, Grade: 1, Alias: "Shade"}
	world := *trader.World
	spawn := *world.Spawn
	world.Spawn = &spawn
	thief.World = &world
	deps := rt.deps.(*enterworld.Deps)
	fixtureCharacters(deps.Characters)[testDivision] = append(fixtureCharacters(deps.Characters)[testDivision], &thief)
	rt.BindPetSession(testDivision, &thief, 2)
	return rt, trader, &thief
}

/*
================
TestThiefCaravansAnswerOnlyASuitedThief
================
*/
func TestThiefCaravansAnswerOnlyASuitedThief(t *testing.T) {
	rt, trader, thief := thiefCaravanFixture(t)
	if _, refusal := rt.ThiefCaravans(testDivision, "nobody"); refusal != ThiefSightNotInWorld {
		t.Fatalf("a character out of the world: %q", refusal)
	}
	if _, refusal := rt.ThiefCaravans(testDivision, trader.Name); refusal != ThiefSightNotThief {
		t.Fatalf("a trader: %q", refusal)
	}
	if _, refusal := rt.ThiefCaravans(testDivision, thief.Name); refusal != ThiefSightNoSuit {
		t.Fatalf("a thief out of the suit: %q", refusal)
	}
	dressJobSuit(t, rt, thief, domain.JobThief)
	if _, refusal := rt.ThiefCaravans(testDivision, thief.Name); refusal != "" {
		t.Fatalf("a suited thief was refused: %q", refusal)
	}
}

/*
================
TestThiefCaravansListLoadedTransportsOfSuitedTraders

A trader out of the suit cannot be attacked and an empty transport has
nothing to rob: neither is listed. A listed transport carries its
trader's alias, the load's stars and the transport's own pose, and
never the trader's name.
================
*/
func TestThiefCaravansListLoadedTransportsOfSuitedTraders(t *testing.T) {
	rt, trader, thief := thiefCaravanFixture(t)
	dressJobSuit(t, rt, thief, domain.JobThief)
	if sightings, _ := rt.ThiefCaravans(testDivision, thief.Name); len(sightings) != 0 {
		t.Fatalf("a trader out of the suit was listed: %+v", sightings)
	}
	dressJobSuit(t, rt, trader, domain.JobTrader)
	sightings, refusal := rt.ThiefCaravans(testDivision, thief.Name)
	if refusal != "" || len(sightings) != 1 {
		t.Fatalf("a suited trader's loaded transport: %+v %q", sightings, refusal)
	}
	_, stars := rt.caravanTier(trader)
	pose := rt.cosLiveSpawn(testDivision, trader, rt.Now().UnixMilli())
	if got := sightings[0]; got.Alias != "Merchant" || got.Stars != stars || got.Pose != pose {
		t.Fatalf("sighting %+v, want Merchant, %d stars at %+v", got, stars, pose)
	}
	trader.ActiveCOS.Container.Rows = nil
	if sightings, _ := rt.ThiefCaravans(testDivision, thief.Name); len(sightings) != 0 {
		t.Fatalf("an empty transport was listed: %+v", sightings)
	}
}
