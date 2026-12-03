/*
===========================================================================

walker_route_test.go - PlanWalkerRouteWithBudget from the surface the
server keeps

LOCAL VSRO PATCH test. On the Hotan gate deck (region 0x5B87) the deck
plane lies at 243.99 over terrain at 243.02-243.08. The client hears its
height as the int16 243, and the teleport rule then puts it on the
terrain (navowner.go). A route planned from that guess leaves the deck
where the server, keeping the walker on the deck, stops the click; the
walker search plans from the deck and every click of its route walks.

===========================================================================
*/
package movement

import (
	"math"
	"testing"

	"opensro.online/server/internal/game/world/monster"
	"opensro.online/server/internal/game/world/simulation"
)

// The Hotan gate deck and its south edge (region-local wire units).
const (
	hotanGateRegion   = uint16(0x5B87)
	hotanGateDeckX    = 1122
	hotanGateDeckZ    = 1330
	hotanGateDeckY    = 243.99
	hotanGateSouthZ   = 1300.01
	walkerTestBudget  = 4096
	walkerArriveUnits = 1
)

func spawnOf(p monster.Pose) simulation.Spawn {
	return simulation.Spawn{RegionID: p.RegionID, X: p.X, Y: p.Y, Z: p.Z}
}

func poseOfSpawn(s simulation.Spawn) monster.Pose {
	return monster.Pose{RegionID: s.RegionID, X: s.X, Y: s.Y, Z: s.Z}
}

func routePointsOf(route *monster.NavigationRoute) []monster.Pose {
	points := make([]monster.Pose, route.Len())
	for i := range points {
		points[i] = route.Point(i)
	}
	return points
}

/*
================
walkRoute

Walks a route's points as one click each from the walker's surface, as
the server would; the index of the first click that stops short, or -1.
================
*/
func walkRoute(v *WaterValidator, from monster.Pose, owner simulation.NavOwner, points []monster.Pose) int {
	at := spawnOf(from)
	for i, p := range points {
		report := v.ClipMovementPathFrom(at, owner, spawnOf(p))
		if routeDistance(poseOfSpawn(report.Rest), p) > walkerArriveUnits {
			return i
		}
		at, owner = report.Rest, report.RestOwner
	}
	return -1
}

/*
================
TestWalkerRouteFromTheHotanGateDeck
================
*/
func TestWalkerRouteFromTheHotanGateDeck(t *testing.T) {
	v := realAuthorityValidator(t)
	if _, err := v.PreloadOutdoorNavigation(); err != nil {
		t.Fatalf("preload outdoor navigation: %v", err)
	}
	deck := simulation.Spawn{RegionID: hotanGateRegion, X: hotanGateDeckX, Y: hotanGateDeckY, Z: hotanGateDeckZ}
	deckOwner, deckY, ok := v.ResolveNavOwner(deck, simulation.NavOwner{})
	if !ok || deckOwner.Kind != simulation.NavOwnerObject {
		t.Fatalf("premise: no gate deck at %+v: %+v", deck, deckOwner)
	}
	deck.Y = deckY
	// Walked to the deck's south edge, the server keeping the deck.
	walked := v.ClipMovementPathFrom(deck, deckOwner, simulation.Spawn{RegionID: hotanGateRegion, X: hotanGateDeckX, Y: math.Trunc(deckY), Z: hotanGateSouthZ})
	edge, edgeOwner := poseOfSpawn(walked.Rest), walked.RestOwner
	if edgeOwner.Kind != simulation.NavOwnerObject {
		t.Fatalf("premise: the walk left the deck: %+v", edgeOwner)
	}
	// What the client hears: the height as an int16.
	heard := edge
	heard.Y = math.Trunc(edge.Y)
	if guessed, _, _ := v.ResolveNavOwner(spawnOf(heard), simulation.NavOwner{}); guessed.Kind != simulation.NavOwnerTerrain {
		t.Fatalf("premise: the teleport rule finds the deck from the heard height: %+v", guessed)
	}
	for _, goalX := range []float64{900, 1400} {
		y, ok := v.TerrainHeightAt(hotanGateRegion, goalX, hotanGateSouthZ)
		if !ok {
			t.Fatalf("no terrain at the goal x=%v", goalX)
		}
		goal := monster.Pose{RegionID: hotanGateRegion, X: goalX, Y: y, Z: hotanGateSouthZ}

		guessedRoute := v.PlanMonsterRouteWithBudget(heard, goal, walkerTestBudget)
		if guessedRoute.Status() != monster.NavigationRouteReady {
			t.Fatalf("premise: no route from the heard pose to x=%v: %v", goalX, guessedRoute.Status())
		}
		if walkRoute(v, edge, edgeOwner, routePointsOf(guessedRoute)) < 0 {
			t.Fatalf("premise: the guessed route to x=%v walks from the deck; nothing to prove", goalX)
		}

		route := v.PlanWalkerRouteWithBudget(edge, edgeOwner, goal, walkerTestBudget)
		if route.Status() != monster.NavigationRouteReady {
			t.Fatalf("no walker route from the deck to x=%v: %v", goalX, route.Status())
		}
		if stop := walkRoute(v, edge, edgeOwner, routePointsOf(route)); stop >= 0 {
			t.Fatalf("the walker route to x=%v stops at click %d", goalX, stop)
		}
	}
}
