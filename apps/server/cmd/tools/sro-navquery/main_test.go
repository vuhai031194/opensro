/*
===========================================================================

main_test.go - a smoothed route still walks

LOCAL VSRO PATCH test. In the Ravine of Death west of Donwhang a way runs
back along a rock ledge, drops off it and goes on beneath: the points under
the ledge lie straight below the ones on it. A smoothed route that forgets
which of the two the walker is on ends at the ledge's far edge.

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
TestSmoothRouteKeepsToTheSurfaceOfTheRoute
================
*/
func TestSmoothRouteKeepsToTheSurfaceOfTheRoute(t *testing.T) {
	authority := movement.NewAuthorityValidator(gamedatatest.Paths(t).WorldAuthorityDir)
	if err := authority.ValidateSecurityAssets(); err != nil {
		t.Fatal(err)
	}
	from := pose{Region: 0x5F90, X: 1840, Y: 1082, Z: 431}
	to := pose{Region: 0x5F93, X: 1060, Y: -196.6, Z: 1620}
	owner, _, ok := authority.ResolveNavOwner(spawn(from), simulation.NavOwner{})
	if !ok {
		t.Fatal("premise: no ground at the start")
	}
	reply := serve(authority, request{Op: "route", From: from, To: to, Smooth: true, Owner: &owner})
	if !reply.OK {
		t.Fatalf("premise: no route: %s %s", reply.Status, reply.Error)
	}
	at, dropped := spawn(from), false
	for i, p := range reply.Points {
		report := authority.ClipMovementPathFrom(at, owner, spawn(p))
		if !arrived(report, spawn(p)) {
			t.Fatalf("click %d of %d to %+v stops at %+v", i, len(reply.Points), p, report.Rest)
		}
		dropped = dropped || math.Abs(report.Rest.Y-at.Y) > 900 && report.RestOwner.Kind == simulation.NavOwnerTerrain
		at, owner = report.Rest, report.RestOwner
	}
	if !dropped {
		t.Fatal("premise: the way no longer leads off the ledge")
	}
}

/*
================
TestAStaleSurfaceIsNotBelieved

By Hotan (Ravine side, -209,674) with the surface of a rock 180 units off.
================
*/
func TestAStaleSurfaceIsNotBelieved(t *testing.T) {
	authority := movement.NewAuthorityValidator(gamedatatest.Paths(t).WorldAuthorityDir)
	at := pose{Region: 24453, X: 1753.3, Y: -172, Z: 980.01}
	truth := serve(authority, request{Op: "owner", At: at})
	if !truth.OK || truth.Owner == nil {
		t.Fatalf("premise: no ground there: %s", truth.Error)
	}
	stale := simulation.NavOwner{Kind: simulation.NavOwnerObject}
	stale.Object.Surface = 24453
	if kept, _, ok := authority.ResolveNavOwner(spawn(at), stale); !ok || kept.Kind != simulation.NavOwnerObject {
		t.Fatalf("premise: the resolver no longer keeps a wrong hint: %+v", kept)
	}
	if reply := serve(authority, request{Op: "owner", At: at, Owner: &stale}); reply.Owner == nil || *reply.Owner != *truth.Owner {
		t.Fatalf("the stale surface came back: %+v", reply.Owner)
	}
	if kept := walkerOwner(authority, at, truth.Owner); kept == nil {
		t.Fatal("the right surface is not believed")
	}
}
