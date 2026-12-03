/*
===========================================================================

walker_route.go - the route helper's detour search from a walker's own surface

LOCAL VSRO PATCH, port-only, not native: no GameWorld path calls this. The
route helper for AI players (cmd/tools/sro-navquery) asks it when it knows
the surface the walker stands on.

The monster search (monster_route.go) probes every step with no owner, so
each probe resolves its surface afresh by the teleport rule (nearest height,
terrain wins ties). A player is not moved that way: the server walks every
move from the cell it stored (ClipMovementPathFrom, navowner.go). Where an
object's floor lies at about terrain height - the Karakoram gate's west
floor stands at 554 over terrain at 552-554 - the two disagree: the search
plans as if on open ground, and the server stops each click at the
object's edge (Zin, 2026-12-01: ten minutes at (-770, 89)). This search
carries the surface each step reached into the next, as the server does.

===========================================================================
*/
package movement

import (
	"container/heap"
	"math"

	worldgeom "opensro.online/server/internal/game/world"
	"opensro.online/server/internal/game/world/monster"
	"opensro.online/server/internal/game/world/simulation"
)

// A blocked step that still went this far (wire units) leaves a node where
// it stopped, so the search slides along edges (PlanWalkerRouteWithBudget).
const walkerSlideMinUnits = 5.0

/*
================
walkerGridIndex

The search grid cell (monsterRouteGrid, counted from the start) a pose
falls in.
================
*/
func walkerGridIndex(from, p monster.Pose) (int, int) {
	dx := float64(simulation.SectorX(p.RegionID)-simulation.SectorX(from.RegionID))*worldgeom.OutdoorRegionSize + p.X - from.X
	dz := float64(simulation.SectorY(p.RegionID)-simulation.SectorY(from.RegionID))*worldgeom.OutdoorRegionSize + p.Z - from.Z
	return int(math.Round(dx / monsterRouteGrid)), int(math.Round(dz / monsterRouteGrid))
}

/*
================
walkerSurface

The identity of a surface for the search's visited set: an object's
cells are one surface, so its cell number is left out.
================
*/
type walkerSurface struct {
	kind         simulation.NavOwnerKind
	region       uint16
	dx, dz       int8
	object, mesh int32
}

/*
================
surfaceOf
================
*/
func surfaceOf(owner simulation.NavOwner) walkerSurface {
	if owner.Kind != simulation.NavOwnerObject {
		return walkerSurface{kind: owner.Kind}
	}
	o := owner.Object
	return walkerSurface{kind: owner.Kind, region: o.Surface, dx: o.DX, dz: o.DZ, object: o.Object, mesh: o.Mesh}
}

/*
================
SameWalkerSurface

Whether two owners name the same surface (one object, or the terrain),
whatever cell of it.
================
*/
func SameWalkerSurface(a, b simulation.NavOwner) bool {
	return surfaceOf(a) == surfaceOf(b)
}

/*
================
OwnerLaneSealed

Whether an object owner stands on a lane with no way off onto terrain
(objectDeckStandSealed): the Karakoram gate's low west floor is one. A
walker there leaves by a scroll, not by walking.
================
*/
func (v *WaterValidator) OwnerLaneSealed(owner simulation.NavOwner) bool {
	stand := v.standForOwner(owner)
	return stand != nil && v.objectDeckStandSealed(stand)
}

/*
================
walkerNode
================
*/
type walkerNode struct {
	pose           monster.Pose
	owner          simulation.NavOwner
	x, z           int
	slid           bool
	cost, priority float64
	parent         *walkerNode
	order          int
}

/*
================
walkerQueue
================
*/
type walkerQueue []*walkerNode

func (q walkerQueue) Len() int { return len(q) }

func (q walkerQueue) Less(i, j int) bool {
	if q[i].priority == q[j].priority {
		return q[i].order < q[j].order
	}
	return q[i].priority < q[j].priority
}

func (q walkerQueue) Swap(i, j int) { q[i], q[j] = q[j], q[i] }

func (q *walkerQueue) Push(v any) { *q = append(*q, v.(*walkerNode)) }

func (q *walkerQueue) Pop() any { n := len(*q) - 1; v := (*q)[n]; *q = (*q)[:n]; return v }

/*
================
walkerStep

One straight move from a pose on its surface, as the server walks a
player's click: where it stops, the surface there, whether it reached
the goal, and whether the geometry could answer at all (the monster
probe's rules, probeMonsterRouteStep).
================
*/
func (v *WaterValidator) walkerStep(from monster.Pose, owner simulation.NavOwner, goal monster.Pose) (monster.Pose, simulation.NavOwner, bool, bool) {
	fromSpawn := simulation.Spawn{RegionID: from.RegionID, X: from.X, Y: from.Y, Z: from.Z}
	goalSpawn := simulation.Spawn{RegionID: goal.RegionID, X: goal.X, Y: goal.Y, Z: goal.Z}
	report, _ := v.clipMovementPathFromWithWalk(fromSpawn, owner, goalSpawn)
	if report.Truncated || report.TilesUncovered != 0 || report.Outcome == ClipNoCoverage || report.Outcome == ClipDungeonExempt || report.Outcome == ClipStartBlocked {
		return from, owner, false, false
	}
	rest := monster.Pose{RegionID: report.Rest.RegionID, X: report.Rest.X, Y: report.Rest.Y, Z: report.Rest.Z}
	clear := report.NativeResult&(monster.NavResultBlocked|monster.NavResultClipped) == 0 && routeDistance(rest, goal) < .01
	return rest, report.RestOwner, clear, true
}

/*
================
PlanWalkerRouteWithBudget

The monster detour search's grid, order and budget
(findMonsterRouteWithBudget), with each node on the surface its step
reached: a probe leaves from that surface, and the same grid point on two
surfaces (a deck and the ground under it) are two nodes. An unresolved
fromOwner is the teleport rule's, as for a monster.
================
*/
func (v *WaterValidator) PlanWalkerRouteWithBudget(from monster.Pose, fromOwner simulation.NavOwner, goal monster.Pose, budget int) *monster.NavigationRoute {
	goal = routeNormalize(goal)
	_, _, firstClear, firstAvailable := v.walkerStep(from, fromOwner, goal)
	if !firstAvailable {
		return monster.UnresolvedNavigationRoute(goal, monster.NavigationGeometryUnavailable).WithProbes(1)
	}
	if firstClear {
		return monster.NewNavigationRoute(goal, []monster.Pose{goal}).WithProbes(1)
	}
	count := 1
	start := &walkerNode{pose: from, owner: fromOwner, priority: routeDistance(from, goal)}
	open := walkerQueue{start}
	// A slid node (where a blocked step stopped) is kept apart from the
	// grid point of its cell: it stands against an edge, not on the grid.
	type key struct {
		x, z, y int
		surface walkerSurface
		slid    bool
	}
	best := map[key]float64{{0, 0, int(math.Round(from.Y)), surfaceOf(fromOwner), false}: 0}
	directions := [8][2]int{{1, 0}, {0, 1}, {-1, 0}, {0, -1}, {1, 1}, {-1, 1}, {-1, -1}, {1, -1}}
	for open.Len() > 0 && count < budget {
		n := heap.Pop(&open).(*walkerNode)
		if n.cost > best[key{n.x, n.z, int(math.Round(n.pose.Y)), surfaceOf(n.owner), n.slid}] {
			continue
		}
		if n != start {
			count++
			if _, _, clear, _ := v.walkerStep(n.pose, n.owner, goal); clear {
				points := []monster.Pose{goal}
				for at := n; at != start; at = at.parent {
					points = append(points, at.pose)
				}
				for i, j := 0, len(points)-1; i < j; i, j = i+1, j-1 {
					points[i], points[j] = points[j], points[i]
				}
				return monster.NewNavigationRoute(goal, points).WithProbes(count)
			}
		}
		for _, d := range directions {
			if count >= budget {
				break
			}
			x, z := n.x+d[0], n.z+d[1]
			p := from
			p.X += float64(x) * monsterRouteGrid
			p.Z += float64(z) * monsterRouteGrid
			p.Y = n.pose.Y
			p = routeNormalize(p)
			count++
			rest, owner, clear, _ := v.walkerStep(n.pose, n.owner, p)
			if !clear {
				// Stopped against an edge after some way: the walker can
				// stand where it stopped, and the next probes go on from
				// there along the edge. A gap narrower than the grid (the
				// Karakoram gate floor's one way off, at (-770, 89)) is
				// found this way, as a player finds it.
				if routeDistance(n.pose, rest) < walkerSlideMinUnits {
					continue
				}
				p = rest
			} else {
				p.Y = rest.Y
			}
			cost := n.cost + routeDistance(n.pose, p)
			k := key{x, z, int(math.Round(p.Y)), surfaceOf(owner), false}
			if !clear {
				k.x, k.z = walkerGridIndex(from, p)
				k.slid = true
			}
			if previous, ok := best[k]; ok && previous <= cost {
				continue
			}
			best[k] = cost
			heap.Push(&open, &walkerNode{pose: p, owner: owner, x: k.x, z: k.z, slid: k.slid, cost: cost, priority: cost + routeDistance(p, goal), parent: n, order: count})
		}
	}
	status := monster.NavigationRouteBlocked
	if count >= budget {
		status = monster.NavigationSearchExhausted
	}
	return monster.UnresolvedNavigationRoute(goal, status).WithProbes(count)
}
