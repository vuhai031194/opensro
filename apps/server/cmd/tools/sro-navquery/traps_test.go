/*
===========================================================================

traps_test.go - a route keeps off the rocks a walker is shut in on

West of Jangan the walk from (4508, 1895) to (4200, 2100) led over a flat rock
in the hillside: the live server left the walker at region 0x659E (829.42,
1750.8), y -15.823, every further click refused (play, 2026-12-04).

===========================================================================
*/
package main

import (
	"math"
	"testing"

	"opensro.online/server/internal/game/world/movement"
	"opensro.online/server/internal/game/world/simulation"
	"opensro.online/server/internal/testsupport/gamedatatest"
)

/*
================
TestStepWalkEndsWhereTheServerShutTheWalkerIn
================
*/
func TestStepWalkEndsWhereTheServerShutTheWalkerIn(t *testing.T) {
	authority := movement.NewAuthorityValidator(gamedatatest.Paths(t).WorldAuthorityDir)
	if err := authority.ValidateSecurityAssets(); err != nil {
		t.Fatal(err)
	}
	from := spawn(pose{Region: 0x659E, X: 923.96, Y: -11.9, Z: 1669.9})
	goal := spawn(pose{Region: 0x659E, X: 757, Y: -15, Z: 1813})
	if report := authority.ClipMovementPathFrom(from, simulation.TerrainOwner(), goal); !arrived(report, goal) {
		t.Fatalf("premise: one clip of the whole click sees nothing: %+v", report)
	}
	walk := stepWalk(authority, from, simulation.TerrainOwner(), goal)
	if !walk.trap || walk.arrived || math.Abs(walk.rest.Y+15.823) > 0.01 {
		t.Fatalf("the click ends shut in on the rock, got %+v", walk)
	}
	// Along its edge the ground is open.
	if side := stepWalk(authority, from, simulation.TerrainOwner(), spawn(pose{Region: 0x659E, X: 780, Y: -10, Z: 1660})); side.trap || !side.arrived {
		t.Fatalf("open ground read as a trap: %+v", side)
	}
}

/*
================
TestRouteGoesRoundTheRock
================
*/
func TestRouteGoesRoundTheRock(t *testing.T) {
	authority := movement.NewAuthorityValidator(gamedatatest.Paths(t).WorldAuthorityDir)
	if err := authority.ValidateSecurityAssets(); err != nil {
		t.Fatal(err)
	}
	from := pose{Region: 0x659E, X: 1595, Y: 95.5, Z: 1031}
	to := pose{Region: 0x669C, X: 1680, Y: 0, Z: 1800}
	if height, ok := authority.WalkableTerrainHeightAt(to.Region, to.X, to.Z); ok {
		to.Y = height
	}
	reply := serve(authority, request{Op: "route", From: from, To: to, Smooth: true})
	if !reply.OK {
		t.Fatalf("no route: %s %s", reply.Status, reply.Error)
	}
	at := spawn(from)
	owner, _, _ := authority.ResolveNavOwner(at, simulation.NavOwner{})
	for i, p := range reply.Points {
		walk := stepWalk(authority, at, owner, spawn(p))
		if walk.trap || !walk.arrived {
			t.Fatalf("leg %d of %d to %+v: %+v", i, len(reply.Points), p, walk)
		}
		at, owner = walk.rest, walk.owner
	}
}
