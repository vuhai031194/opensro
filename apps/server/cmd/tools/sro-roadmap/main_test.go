/*
===========================================================================

main_test.go - the land around a town becomes one map

Hotan stands behind a moat: a lattice spot beside its bridges lies at the
bottom, 600 units of height under the road. The town and the fields outside
are joined by the walks walk-map.json knows.

===========================================================================
*/
package main

import (
	"math"
	"testing"

	"opensro.online/server/internal/game/world/movement"
	"opensro.online/server/internal/testsupport/gamedatatest"
)

/*
================
TestHotanIsJoinedToTheFieldOutside
================
*/
func TestHotanIsJoinedToTheFieldOutside(t *testing.T) {
	authority := movement.NewAuthorityValidator(gamedatatest.Paths(t).WorldAuthorityDir)
	if err := authority.ValidateSecurityAssets(); err != nil {
		t.Fatal(err)
	}
	l := &land{index: map[[2]int]int{}, asked: map[[2]int]bool{}}
	for i := 4; i <= 6; i++ {
		for j := -1; j <= 1; j++ {
			if s, ok := spotIn(authority, [2]int{i, j}); ok {
				l.index[s.cell] = len(l.spots)
				l.spots = append(l.spots, s)
			}
		}
	}
	lattice := len(l.spots)
	l.ask(authority, l.neighbourPairs(nil), probeBudget, 2)
	if len(l.ways) == 0 {
		t.Fatal("premise: no ways in the open field")
	}
	l.addPoints(authority, walkFile{
		Hubs:  [][2]float64{{50, 77}},
		Goals: [][2]float64{{550, 3}},
		Walks: [][][2]int{{{0, 515}}},
	}, 2)
	piece, _ := l.pieces()
	goal, hub := lattice, lattice+1
	if piece[goal] != piece[hub] {
		t.Fatal("the town is not joined to the field")
	}
	out := l.roads()
	reached := out.reached(hub, 1000)
	if len(reached) < 4 {
		t.Fatalf("from the town only %d spots are reached", len(reached))
	}
	if off := math.Abs(reached[goal] - 515); off > 0.5 {
		t.Fatalf("the walk to the field reads %.0f", reached[goal])
	}
}

/*
================
TestWirePoseIsTheMapsOwn

As apps/mcp src/geo.ts fromWorld has it: Hotan's smith.
================
*/
func TestWirePoseIsTheMapsOwn(t *testing.T) {
	pose := wirePose(50, 77)
	if pose.RegionID != 23687 || pose.X != 500 || pose.Z != 770 {
		t.Fatalf("got %+v", pose)
	}
	if pose := wirePose(-209, 674); pose.RegionID != 24453 || math.Abs(pose.X-1750) > 0.01 || math.Abs(pose.Z-980) > 0.01 {
		t.Fatalf("got %+v", pose)
	}
}
