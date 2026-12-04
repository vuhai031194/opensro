/*
===========================================================================

sro-navquery - the server's own movement authority as a path service

Local tool for Silkroad MCP (apps/mcp), not part of the game: the MCP
build compiles it next to its bundle. An AI player walks through the real client, and the server stops
a click-to-move at the first wall; the AI therefore needs routes the
server will accept. This tool loads the same world-authority movement
data a GameWorld loads and answers with the same planner the server's
own monsters use (PlanMonsterGlobalRoute), so every route edge has
already passed the server's clip.

Protocol: one JSON request per stdin line, one JSON answer per stdout
line, matched by id: answers come as each search ends, not in order of
asking (serveAll).

	{"id":1,"op":"route","from":P,"to":P,"smooth":true,"owner":O}
	{"id":2,"op":"clip","from":P,"to":P,"owner":O}
	{"id":3,"op":"height","at":P}
	{"id":4,"op":"owner","at":P,"owner":O}
	{"id":5,"op":"steps","from":P,"to":P,"owner":O}

P is a wire pose {"region":25256,"x":960.4,"y":20,"z":458.2}. A route
answer carries "points" (the walk, goal last) and a "status"; with
"smooth" only the corners a straight click must turn at remain. A clip
answer carries "rest" (where a straight click would stop) and "clear".
A "steps" answer is a clip's, walked in short steps as the server walks a
click, and says "trap" where the walk would end shut in (traps.go).
Every answer carries "ms", the time it took here.

O, optional, is the surface the walker stands on, as an earlier answer's
"owner" gave it (opaque to the caller). The server walks a player from the
surface it keeps, never one guessed from the height (navowner.go), and the
client hears that height as an int16: on the Hotan gate deck (243.99 over
terrain at 243.04) the guess is the terrain. A route asked with O plans
from it (PlanWalkerRouteWithBudget); a clip with O walks from it, and its
answer's "owner" is the surface where the click stops, so a caller replaying
its own moves keeps the surface as the server does. "owner" answers the
surface at a point, the hint O kept while it still covers the point, else
the teleport rule's. A route's status is "sealed" when the walker stands on
an object lane with no way off onto terrain (a scroll gets it out).

Usage:

	sro-navquery -world-authority <game-data>/1.150/server/world-authority

Exit status: 0 when stdin closes, 2 on usage or unusable data.

===========================================================================
*/
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math"
	"os"
	"sync"
	"time"

	worldgeom "opensro.online/server/internal/game/world"
	"opensro.online/server/internal/game/world/monster"
	"opensro.online/server/internal/game/world/movement"
	"opensro.online/server/internal/game/world/simulation"
)

// maxRequestBytes bounds one request line; a pose request is tiny.
const maxRequestBytes = 1 << 16

// maxRouteSearches bounds the route searches run at once. One search that
// floods its budget took 20-30 s while every walk's next leg waited
// behind it: walk tasks stood silent for minutes (playtest, 2026-11-30).
// Each search holds its own open set (tens of MB at the full budget), so
// only a few run together; clip and height answers never wait for them.
// The movement authority is shared server-wide by design (its mutex
// guards the caches only).
const maxRouteSearches = 4

// goalRingUnits and goalRingSteps place the stand-in goals tried around an
// enclosed goal (region-local units: 3 and 6 map units, eight directions).
var goalRingUnits = []float64{30, 60}

const goalRingSteps = 8

// quickProbeBudget bounds the first search from each end: an ordinary
// route around Jangan takes under 30,000 probes (about 2 s), while the
// wrong end of a walk into a walled town floods the whole budget (262,144
// probes, 17-20 s) although the other end finds it in a few.
const quickProbeBudget = 40000

// walkerProbeBudget bounds the walker search from a kept surface once the
// quick budget runs out (the server's homing budget, monster_route.go).
const walkerProbeBudget = 262144

// sealedStatus is a route's status when the walker stands on an object
// lane with no way off (movement.OwnerLaneSealed).
const sealedStatus = "sealed"

// standInProbeBudget bounds the search from each ground spot around an
// enclosed goal. With the full budget sixteen of them took 74-144 s for a
// town no walk reaches, and every route asked meanwhile timed out
// (playtest, 2026-11-28: quest NPCs in another town).
const standInProbeBudget = 10000

// A walk between viaMinUnits and viaMaxUnits (800 to 2000 map units) is
// also tried in two halves, through walkable spots at or beside its middle
// (viaOffsetUnits apart) until viaProbeCap probes are spent: the search
// from Jangan to its ferry floods its budget in one piece (75-90 s, no
// route) and ends in a few seconds in two (playtest, 2026-11-28). Longer
// walks cross to another town and would only cost the caller its wait.
const (
	viaMinUnits    = 8000.0
	viaMaxUnits    = 20000.0
	viaOffsetUnits = 600.0
	viaProbeCap    = 600000
)

// regionSpanUnits is an outdoor region's side in region-local units.
const regionSpanUnits = 1920.0

// sameHeightUnits is how far apart two heights on one surface may be read
// (a floor's own steps and slopes between two ways to one point).
const sameHeightUnits = 15.0

// staleOwnerUnits is how far a walk on the spot may end from it on the right
// surface (wire quantization, an edge).
const staleOwnerUnits = 20.0

// maxLegUnits caps one smoothed leg (region-local units, 10 per map
// unit): a click the AI sends stays within what a player sees on screen.
const maxLegUnits = 600.0

/*
================
pose

The wire position both directions speak: a region and region-local units.
================
*/
type pose struct {
	Region uint16  `json:"region"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Z      float64 `json:"z"`
}

/*
================
request
================
*/
type request struct {
	ID   int    `json:"id"`
	Op   string `json:"op"`
	From pose   `json:"from"`
	To   pose   `json:"to"`
	At   pose   `json:"at"`
	// Smooth keeps only the turning points of a route (smoothRoute).
	Smooth bool `json:"smooth"`
	// Owner is the walker's surface, when the caller keeps it.
	Owner *simulation.NavOwner `json:"owner,omitempty"`
}

/*
================
answer

Fields a given op does not produce stay empty and are omitted.
================
*/
type answer struct {
	ID     int      `json:"id"`
	OK     bool     `json:"ok"`
	Error  string   `json:"error,omitempty"`
	Status string   `json:"status,omitempty"`
	Points []pose   `json:"points,omitempty"`
	Probes int      `json:"probes,omitempty"`
	Rest   *pose    `json:"rest,omitempty"`
	Clear  bool     `json:"clear,omitempty"`
	Trap   bool     `json:"trap,omitempty"`
	Height *float64 `json:"height,omitempty"`
	// Owner is the surface a clip stops on, or the one at an owner's point.
	Owner *simulation.NavOwner `json:"owner,omitempty"`
	// Ms is how long the answer took here, for the caller's trace.
	Ms int64 `json:"ms"`
}

/*
================
main
================
*/
func main() {
	dir := flag.String("world-authority", "", "the game-data world-authority directory a GameWorld loads")
	flag.Parse()
	if *dir == "" {
		fmt.Fprintln(os.Stderr, "usage: sro-navquery -world-authority <dir>")
		os.Exit(2)
	}
	authority := movement.NewAuthorityValidator(*dir)
	if err := authority.ValidateSecurityAssets(); err != nil {
		fmt.Fprintln(os.Stderr, "sro-navquery:", err)
		os.Exit(2)
	}

	serveAll(authority, os.Stdin, os.Stdout)
}

/*
================
serveAll

Answer each request line as its own goroutine, written whole under one
lock as it ends. Route searches take one of maxRouteSearches slots; a
request asked while all are taken waits for one, and the reading with it.
Returns when the input closes and every answer is out.
================
*/
func serveAll(authority *movement.WaterValidator, input io.Reader, output io.Writer) {
	in := bufio.NewScanner(input)
	in.Buffer(make([]byte, 0, 4096), maxRequestBytes)
	out := json.NewEncoder(output)
	var writing sync.Mutex
	write := func(reply answer) {
		writing.Lock()
		defer writing.Unlock()
		_ = out.Encode(reply)
	}
	searches := make(chan struct{}, maxRouteSearches)
	var running sync.WaitGroup
	for in.Scan() {
		var req request
		if err := json.Unmarshal(in.Bytes(), &req); err != nil {
			write(answer{Error: "bad request: " + err.Error()})
			continue
		}
		if req.Op == "route" {
			searches <- struct{}{}
		}
		running.Add(1)
		go func() {
			defer running.Done()
			started := time.Now()
			reply := serve(authority, req)
			reply.Ms = time.Since(started).Milliseconds()
			if req.Op == "route" {
				<-searches
			}
			write(reply)
		}()
	}
	running.Wait()
}

/*
================
serve
================
*/
func serve(authority *movement.WaterValidator, req request) answer {
	reply := answer{ID: req.ID}
	switch req.Op {
	case "route":
		owner := walkerOwner(authority, req.From, req.Owner)
		points, status, probes := planRouteFrom(authority, req.From, req.To, owner)
		reply.Status = routeStatus(status)
		reply.Probes = probes
		reply.OK = status == monster.NavigationRouteReady
		reply.Points = points
		if req.Smooth && reply.OK {
			reply.Points = smoothRoute(authority, req.From, owner, reply.Points)
		}
		if !reply.OK && owner != nil && authority.OwnerLaneSealed(*owner) {
			reply.Status = sealedStatus
		}
	case "clip":
		var report movement.ClipReport
		if owner := walkerOwner(authority, req.From, req.Owner); owner != nil {
			report = authority.ClipMovementPathFrom(spawn(req.From), *owner, spawn(req.To))
		} else {
			report = authority.ClipMovementPath(spawn(req.From), spawn(req.To))
		}
		rest := pose{Region: report.Rest.RegionID, X: report.Rest.X, Y: report.Rest.Y, Z: report.Rest.Z}
		reply.Rest = &rest
		reply.Status = string(report.Outcome)
		reply.Clear = report.NativeResult&(monster.NavResultBlocked|monster.NavResultClipped) == 0
		if report.RestOwner.Resolved() {
			reply.Owner = &report.RestOwner
		}
		reply.OK = true
	case "steps":
		owner := walkerOwner(authority, req.From, req.Owner)
		if owner == nil {
			guessed, _, _ := authority.ResolveNavOwner(spawn(req.From), simulation.NavOwner{})
			owner = &guessed
		}
		walk := stepWalk(authority, spawn(req.From), *owner, spawn(req.To))
		rest := poseOf(walk.rest)
		reply.Rest, reply.Clear, reply.Trap, reply.OK = &rest, walk.arrived, walk.trap, true
		if walk.owner.Resolved() {
			reply.Owner = &walk.owner
		}
	case "owner":
		hint := simulation.NavOwner{}
		if owner := walkerOwner(authority, req.At, req.Owner); owner != nil {
			hint = *owner
		}
		owner, height, ok := authority.ResolveNavOwner(spawn(req.At), hint)
		reply.OK = ok && owner.Resolved()
		if reply.OK {
			reply.Owner = &owner
			reply.Height = &height
		} else {
			reply.Error = "no walkable surface there"
		}
	case "height":
		height, ok := authority.WalkableTerrainHeightAt(req.At.Region, req.At.X, req.At.Z)
		reply.Height = &height
		reply.OK = ok
		if !ok {
			reply.Error = "no walkable ground there"
		}
	default:
		reply.Error = "unknown op " + req.Op
	}
	return reply
}

/*
================
walkerOwner

The caller's surface, when it names one that lies under the point. The
server's resolver keeps a hint wherever the point is, pulled into the named
cell: a caller that once named the wrong surface heard it back for ever. A
rider by Hotan was planned from a ledge 600 units off and stood three minutes
(play, 2026-12-03). A walk to where it stands tells: from a wrong surface it
ends on that surface.
================
*/
func walkerOwner(authority *movement.WaterValidator, at pose, owner *simulation.NavOwner) *simulation.NavOwner {
	if owner == nil || !owner.Resolved() {
		return nil
	}
	here := spawn(at)
	report := authority.ClipMovementPathFrom(here, *owner, here)
	if report.Outcome == movement.ClipNoCoverage || simulation.WorldDistance2D(report.Rest, here) > staleOwnerUnits {
		return nil
	}
	return owner
}

/*
================
planRouteFrom

A route from the walker's own surface. Where the teleport rule finds the
same surface at the walker's point, the ordinary search (planRoute) starts
where the walker stands and is used as before; where it does not (the
Hotan gate deck heard at an int16 height), the walker search plans from
the kept surface (PlanWalkerRouteWithBudget), first within the quick
budget, then the homing one.
================
*/
func planRouteFrom(authority *movement.WaterValidator, from, to pose, owner *simulation.NavOwner) ([]pose, monster.NavigationRouteStatus, int) {
	if owner == nil {
		return planRoute(authority, from, to)
	}
	if guessed, _, ok := authority.ResolveNavOwner(spawn(from), simulation.NavOwner{}); ok && movement.SameWalkerSurface(guessed, *owner) {
		return planRoute(authority, from, to)
	}
	probes := 0
	for _, budget := range []int{quickProbeBudget, walkerProbeBudget} {
		route := authority.PlanWalkerRouteWithBudget(monsterPose(from), *owner, monsterPose(to), budget)
		probes += route.Probes()
		if route.Status() != monster.NavigationSearchExhausted {
			return routePoints(route), route.Status(), probes
		}
	}
	return nil, monster.NavigationSearchExhausted, probes
}

/*
================
planRoute

A cheap search (quickProbeBudget) from the walker to the goal, then from
the goal to the walker, then, for a long walk, two halves through its
middle (viaRoute), then the server's homing search; when its probe budget
runs out, that search the other way round (and, for an enclosed goal,
from open ground around it). Into a walled town the forward search
floods the open field before it finds a gate, while from inside the town
the gate is close, so the reverse search ends long before the budget -
and run first in full it took longer than the caller waits (playtest,
2026-11-28: a walk to Jangan's village chief walked blind and stuck). A
reverse route's points are turned around to run start to goal;
smoothRoute then checks every click in the walking direction.
================
*/
func planRoute(authority *movement.WaterValidator, from, to pose) ([]pose, monster.NavigationRouteStatus, int) {
	points, status, probes := quickRoute(authority, from, to)
	if status != monster.NavigationSearchExhausted {
		return points, status, probes
	}
	via, spent := viaRoute(authority, from, to)
	probes += spent
	if via != nil {
		return via, monster.NavigationRouteReady, probes
	}
	points, status, spent = homingRoute(authority, from, to)
	probes += spent
	if status != monster.NavigationSearchExhausted {
		return points, status, probes
	}
	// A goal no search reaches is usually enclosed (behind a stall's
	// counter, inside an object): the nearest open ground around it will do.
	for _, goal := range goalsAround(to) {
		near := authority.PlanMonsterRouteWithBudget(monsterPose(goal), monsterPose(from), standInProbeBudget)
		probes += near.Probes()
		if near.Status() == monster.NavigationRouteReady {
			return reverseRoute(routePoints(near), goal), monster.NavigationRouteReady, probes
		}
	}
	return nil, status, probes
}

/*
================
quickRoute

The cheap search from the walker, then from the goal. Exhausted means
neither budget settled it.
================
*/
func quickRoute(authority *movement.WaterValidator, from, to pose) ([]pose, monster.NavigationRouteStatus, int) {
	quick := authority.PlanMonsterRouteWithBudget(monsterPose(from), monsterPose(to), quickProbeBudget)
	if quick.Status() != monster.NavigationSearchExhausted {
		return routePoints(quick), quick.Status(), quick.Probes()
	}
	probes := quick.Probes()
	back := authority.PlanMonsterRouteWithBudget(monsterPose(to), monsterPose(from), quickProbeBudget)
	probes += back.Probes()
	if back.Status() == monster.NavigationRouteReady {
		return reverseRoute(routePoints(back), to), monster.NavigationRouteReady, probes
	}
	return nil, quick.Status(), probes
}

/*
================
homingRoute

The server's homing search from the walker, then from the goal.
================
*/
func homingRoute(authority *movement.WaterValidator, from, to pose) ([]pose, monster.NavigationRouteStatus, int) {
	route := authority.PlanMonsterGlobalRoute(monsterPose(from), monsterPose(to))
	if route.Status() != monster.NavigationSearchExhausted {
		return routePoints(route), route.Status(), route.Probes()
	}
	probes := route.Probes()
	back := authority.PlanMonsterGlobalRoute(monsterPose(to), monsterPose(from))
	probes += back.Probes()
	if back.Status() == monster.NavigationRouteReady {
		return reverseRoute(routePoints(back), to), monster.NavigationRouteReady, probes
	}
	return nil, route.Status(), probes
}

/*
================
outdoor

The open world, by the plane owner (simulation.PlaneKindOf).
================
*/
func outdoor(region uint16) bool {
	return simulation.PlaneKindOf(region) == simulation.PlaneOutdoor
}

/*
================
viaRoute

A long outdoor walk in two halves through a spot at its middle. Nil when
the walk is short or too long, indoors, or no spot joins both halves.
================
*/
func viaRoute(authority *movement.WaterValidator, from, to pose) ([]pose, int) {
	if !outdoor(from.Region) || !outdoor(to.Region) {
		return nil, 0
	}
	if length := legUnits(from, to); length < viaMinUnits || length > viaMaxUnits {
		return nil, 0
	}
	half := func(a, b pose) ([]pose, bool, int) {
		points, status, probes := quickRoute(authority, a, b)
		if status == monster.NavigationSearchExhausted {
			var spent int
			points, status, spent = homingRoute(authority, a, b)
			probes += spent
		}
		return points, status == monster.NavigationRouteReady, probes
	}
	probes := 0
	for _, mid := range middleSpots(from, to) {
		if probes >= viaProbeCap {
			break
		}
		height, ok := authority.WalkableTerrainHeightAt(mid.Region, mid.X, mid.Z)
		if !ok {
			continue
		}
		mid.Y = height
		first, ok, spent := half(from, mid)
		probes += spent
		if ok {
			second, ok, spent := half(mid, to)
			probes += spent
			if ok {
				return append(first, second...), probes
			}
		}
	}
	return nil, probes
}

/*
================
middleSpots

The middle of an outdoor walk, then the spots one and two offsets to each
side of it.
================
*/
func middleSpots(from, to pose) []pose {
	global := func(p pose) (float64, float64) {
		return float64(p.Region&0xff)*regionSpanUnits + p.X, float64(p.Region>>8)*regionSpanUnits + p.Z
	}
	ax, az := global(from)
	bx, bz := global(to)
	length := math.Hypot(bx-ax, bz-az)
	if length == 0 {
		return nil
	}
	sideX, sideZ := -(bz-az)/length, (bx-ax)/length
	var out []pose
	for _, step := range []float64{0, 1, -1, 2, -2} {
		x := (ax+bx)/2 + sideX*step*viaOffsetUnits
		z := (az+bz)/2 + sideZ*step*viaOffsetUnits
		sx, sz := math.Floor(x/regionSpanUnits), math.Floor(z/regionSpanUnits)
		region := uint16(sz)<<8 | uint16(sx)
		out = append(out, pose{Region: region, X: x - sx*regionSpanUnits, Z: z - sz*regionSpanUnits})
	}
	return out
}

/*
================
reverseRoute

A route planned from the goal back to the walker, run the other way: the
walker's own point is dropped and the goal ends the walk.
================
*/
func reverseRoute(back []pose, goal pose) []pose {
	points := make([]pose, 0, len(back))
	for i := len(back) - 2; i >= 0; i-- {
		points = append(points, back[i])
	}
	return append(points, goal)
}

/*
================
goalsAround

Stand-in goals on rings around an enclosed goal, nearest ring first.
================
*/
func goalsAround(goal pose) []pose {
	var out []pose
	for _, radius := range goalRingUnits {
		for step := 0; step < goalRingSteps; step++ {
			angle := float64(step) * 2 * math.Pi / goalRingSteps
			out = append(out, pose{Region: goal.Region, X: goal.X + radius*math.Cos(angle), Y: goal.Y, Z: goal.Z + radius*math.Sin(angle)})
		}
	}
	return out
}

/*
================
routePoints
================
*/
func routePoints(route *monster.NavigationRoute) []pose {
	points := make([]pose, 0, route.Len())
	for i := 0; i < route.Len(); i++ {
		p := route.Point(i)
		points = append(points, pose{Region: p.RegionID, X: p.X, Y: p.Y, Z: p.Z})
	}
	return points
}

/*
================
stand

Where a walker that followed the route stands at one of its points, and on
which surface. Known only while every step so far arrived.
================
*/
type stand struct {
	at    simulation.Spawn
	owner simulation.NavOwner
	known bool
}

/*
================
walkStands

The route walked step by step with the player's own rules, from the
walker's surface.
================
*/
func walkStands(authority *movement.WaterValidator, at simulation.Spawn, owner simulation.NavOwner, points []pose) []stand {
	stands := make([]stand, len(points))
	for i, p := range points {
		goal := surfacePoint(authority, p, at.Y, owner)
		report := authority.ClipMovementPathFrom(at, owner, goal)
		if !arrived(report, goal) {
			break
		}
		at, owner = report.Rest, report.RestOwner
		stands[i] = stand{at: at, owner: owner, known: true}
	}
	return stands
}

/*
================
sameStand

Whether a click ended where the route has the walker at that point: on the
same surface, at the same height. An unknown point says nothing.
================
*/
func sameStand(s stand, rest simulation.Spawn, owner simulation.NavOwner) bool {
	return !s.known || movement.SameWalkerSurface(s.owner, owner) && math.Abs(s.at.Y-rest.Y) <= sameHeightUnits
}

/*
================
smoothRoute

Greedy string pulling with the player's own rules: from where the walker
stands, the farthest route point one click reaches unclipped becomes the
next leg. Each candidate takes its height from the surface the walker is
on (ResolveNavOwner with the walker's owner as the hint: inside a town
that is the town floor, not the terrain under it), and the clip runs
from the walker's retained owner (ClipMovementPathFrom), as the server
clips a player's click: the caller's surface when it keeps one, else the
teleport rule's. A point no single click reaches is kept as it
is, so the result is never worse than the route itself.

A click counts only when it ends on the surface the route itself is on
there (walkStands). West of Donwhang a way leads back off a rock ledge and
on under it: the points below lie straight under the ledge, one click along
the ledge "reached" them, the loop was cut out and the walker stuck at the
ledge's end (play, 2026-12-03, Death Canyon).
================
*/
func smoothRoute(authority *movement.WaterValidator, from pose, owner *simulation.NavOwner, points []pose) []pose {
	// Dungeon walks keep the planner's own points.
	if !outdoor(from.Region) {
		return points
	}
	var legs []pose
	at := spawn(from)
	atOwner, _, _ := authority.ResolveNavOwner(at, simulation.NavOwner{})
	if owner != nil {
		atOwner = *owner
	}
	stands := walkStands(authority, at, atOwner, points)
	for next := 0; next < len(points); {
		far, farPose, farOwner := -1, spawn(points[next]), atOwner
		for j := next; j < len(points); j++ {
			if legUnits(poseOf(at), points[j]) > maxLegUnits && j > next {
				break
			}
			goal := surfacePoint(authority, points[j], at.Y, atOwner)
			report := authority.ClipMovementPathFrom(at, atOwner, goal)
			if !arrived(report, goal) || !sameStand(stands[j], report.Rest, report.RestOwner) || stepWalk(authority, at, atOwner, goal).trap {
				if j > next {
					break
				}
				continue
			}
			far, farPose, farOwner = j, report.Rest, report.RestOwner
		}
		if far < 0 {
			if side, past, j := aroundTrap(authority, at, atOwner, points, next); j >= 0 {
				legs = append(legs, poseOf(side.rest), poseOf(past.rest))
				at, atOwner = past.rest, past.owner
				next = j + 1
				continue
			}
			// Not one click from here: keep the planner's point and its height.
			far, farPose = next, surfacePoint(authority, points[next], at.Y, atOwner)
			if stands[next].known {
				farPose, farOwner = stands[next].at, stands[next].owner
			}
		}
		legs = append(legs, poseOf(farPose))
		at, atOwner = farPose, farOwner
		next = far + 1
	}
	return legs
}

/*
================
surfacePoint

A route point lifted onto the walkable surface nearest the walker's
height, keeping the walker's owner where it still covers the point.
================
*/
func surfacePoint(authority *movement.WaterValidator, p pose, walkerY float64, owner simulation.NavOwner) simulation.Spawn {
	at := spawn(p)
	at.Y = walkerY
	if _, height, ok := authority.ResolveNavOwner(at, owner); ok {
		at.Y = height
		return at
	}
	at.Y = p.Y
	return at
}

/*
================
arrived

Whether a clip report says the click ends where it was aimed.
================
*/
func arrived(report movement.ClipReport, goal simulation.Spawn) bool {
	if report.NativeResult&(monster.NavResultBlocked|monster.NavResultClipped) != 0 {
		return false
	}
	return report.Rest.RegionID == goal.RegionID && math.Abs(report.Rest.X-goal.X) < 0.5 && math.Abs(report.Rest.Z-goal.Z) < 0.5
}

/*
================
poseOf
================
*/
func poseOf(s simulation.Spawn) pose {
	return pose{Region: s.RegionID, X: s.X, Y: s.Y, Z: s.Z}
}

/*
================
legUnits

Field distance between two outdoor poses in region-local units.
================
*/
func legUnits(a, b pose) float64 {
	return worldgeom.Distance(worldgeom.RegionXZ{RegionID: a.Region, X: a.X, Z: a.Z}, worldgeom.RegionXZ{RegionID: b.Region, X: b.X, Z: b.Z})
}

/*
================
monsterPose
================
*/
func monsterPose(p pose) monster.Pose {
	return monster.Pose{RegionID: p.Region, X: p.X, Y: p.Y, Z: p.Z}
}

/*
================
spawn
================
*/
func spawn(p pose) simulation.Spawn {
	return simulation.Spawn{RegionID: p.Region, X: p.X, Y: p.Y, Z: p.Z}
}

/*
================
routeStatus
================
*/
func routeStatus(status monster.NavigationRouteStatus) string {
	switch status {
	case monster.NavigationRouteReady:
		return "ready"
	case monster.NavigationGeometryUnavailable:
		return "no-geometry"
	case monster.NavigationRouteBlocked:
		return "blocked"
	case monster.NavigationSearchExhausted:
		return "search-exhausted"
	}
	return "unknown"
}
