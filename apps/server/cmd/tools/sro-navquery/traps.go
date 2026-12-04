/*
===========================================================================

traps.go - rocks a click ends shut in on

The server walks a click in finite steps, each from the surface the last one
reached (simulation/groundwalk.go). A flat rock in a hillside has a nav floor
of its own with a wall all round and no way off (OwnerLaneSealed). Walked over
where it is buried, the next step finds the walker inside its cells, level with
its floor, and seats it there (navowner.go, the resident seat): from then on
every click ends at the wall, and only a scroll leads out. A single clip of the
whole click never sees it. Three characters were shut in so in three minutes
west of Jangan (play, 2026-12-04).

===========================================================================
*/
package main

import (
	"math"

	worldgeom "opensro.online/server/internal/game/world"
	"opensro.online/server/internal/game/world/movement"
	"opensro.online/server/internal/game/world/simulation"
)

// walkStepUnits is one step of a click: a runner's tenth of a second. Shut in
// or not did not depend on it between 1 and 30.
const walkStepUnits = 8.0

// trapSideUnits are how far to each side of a trap the way round is tried, and
// trapPastMost how many route points on it may join again.
var trapSideUnits = []float64{40, -40, 80, -80, 120, -120, 180, -180}

const trapPastMost = 12

/*
================
walkEnd

Where a click ends, walked in steps: on which surface, whether where it was
aimed, and whether the walker is shut in there.
================
*/
type walkEnd struct {
	rest    simulation.Spawn
	owner   simulation.NavOwner
	arrived bool
	trap    bool
}

/*
================
stepWalk
================
*/
func stepWalk(authority *movement.WaterValidator, at simulation.Spawn, owner simulation.NavOwner, goal simulation.Spawn) walkEnd {
	end := walkEnd{rest: at, owner: owner}
	if !outdoor(at.RegionID) || !outdoor(goal.RegionID) || !owner.Resolved() {
		return end
	}
	// One that stands shut in already walks as it can.
	inside := owner.Kind == simulation.NavOwnerObject && authority.OwnerLaneSealed(owner)
	most := int(simulation.WorldDistance2D(at, goal)/walkStepUnits) + 2
	for step := 0; step < most; step++ {
		dx, dz := worldgeom.Delta(
			worldgeom.RegionXZ{RegionID: end.rest.RegionID, X: end.rest.X, Z: end.rest.Z},
			worldgeom.RegionXZ{RegionID: goal.RegionID, X: goal.X, Z: goal.Z},
		)
		left := math.Hypot(dx, dz)
		if left < 0.5 {
			end.arrived = true
			return end
		}
		share := math.Min(1, walkStepUnits/left)
		to := simulation.NormalizeSpawnFrame(simulation.Spawn{
			RegionID: end.rest.RegionID, X: end.rest.X + dx*share, Y: end.rest.Y, Z: end.rest.Z + dz*share,
		})
		report := authority.ClipMovementPathFrom(end.rest, end.owner, to)
		moved := simulation.WorldDistance2D(end.rest, report.Rest)
		boarded := report.RestOwner.Kind == simulation.NavOwnerObject && !movement.SameWalkerSurface(end.owner, report.RestOwner)
		end.rest, end.owner = report.Rest, report.RestOwner
		if boarded && !inside && authority.OwnerLaneSealed(end.owner) {
			end.trap = true
			return end
		}
		if !arrived(report, to) || moved < 0.01 {
			return end
		}
	}
	end.arrived = simulation.WorldDistance2D(end.rest, goal) < 0.5
	return end
}

/*
================
aroundTrap

Where the way to the next route point ends shut in: a spot to one side and the
route point behind the trap, each one click from the last. j is that point's
index, -1 where the way is no trap or none round it was found.
================
*/
func aroundTrap(authority *movement.WaterValidator, at simulation.Spawn, owner simulation.NavOwner, points []pose, next int) (walkEnd, walkEnd, int) {
	if !stepWalk(authority, at, owner, surfacePoint(authority, points[next], at.Y, owner)).trap {
		return walkEnd{}, walkEnd{}, -1
	}
	for j := next; j < len(points) && j < next+trapPastMost; j++ {
		ax, az := float64(at.RegionID&0xff)*regionSpanUnits+at.X, float64(at.RegionID>>8)*regionSpanUnits+at.Z
		bx, bz := float64(points[j].Region&0xff)*regionSpanUnits+points[j].X, float64(points[j].Region>>8)*regionSpanUnits+points[j].Z
		length := math.Hypot(bx-ax, bz-az)
		if length < 1 {
			continue
		}
		for _, off := range trapSideUnits {
			x, z := (ax+bx)/2-(bz-az)/length*off, (az+bz)/2+(bx-ax)/length*off
			sx, sz := math.Floor(x/regionSpanUnits), math.Floor(z/regionSpanUnits)
			spot := pose{Region: uint16(sz)<<8 | uint16(sx), X: x - sx*regionSpanUnits, Z: z - sz*regionSpanUnits}
			side := stepWalk(authority, at, owner, surfacePoint(authority, spot, at.Y, owner))
			if !side.arrived || side.trap {
				continue
			}
			past := stepWalk(authority, side.rest, side.owner, surfacePoint(authority, points[j], side.rest.Y, side.owner))
			if past.arrived && !past.trap {
				return side, past, j
			}
		}
	}
	return walkEnd{}, walkEnd{}, -1
}
