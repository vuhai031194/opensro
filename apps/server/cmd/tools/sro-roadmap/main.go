/*
===========================================================================

sro-roadmap - the ways of the open world, worked out beforehand

Local tool for Silkroad MCP (apps/mcp), not part of the game. The route
planner answers a walk of some hundred map units in well under a second and
floods its budget on one of two thousand: the AI then walked toward the goal
in a straight line, north of Hotan into a dead end and back (play,
2026-12-03). This tool lays a lattice of spots over the land around the
hunting fields and towns and asks the planner, once, which neighbours a walk
joins. The MCP finds a long way on that map in milliseconds and asks the
planner for the next few hundred units of it only (apps/mcp src/road-map.ts).

The land is what lies within reach of the points of walk-map.json, whose
hubs and goals are the towns and every field of the spawn atlas. Searches
run hubs and goals are the towns and every field of the spawn atlas; they are
spots too, joined by the short walks that file already knows: a lattice spot
by Hotan's bridges lies in the moat under them. Searches run with a small
budget first. Neighbours it leaves far apart on the map are asked again with a
larger one, then pieces of land still apart from a few cells off, and last
spots a few cells from each other that the map goes far round between.

Usage:

	sro-roadmap -world-authority <game-data>/1.150/server/world-authority \
		-walks apps/mcp/walk-map.json -out apps/mcp/road-map.json [-jobs N]

Exit status: 0 when the map is written, 2 on usage or unusable data.

===========================================================================
*/
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"math"
	"os"
	"runtime"
	"sort"
	"sync"
	"sync/atomic"

	"opensro.online/server/internal/game/world/monster"
	"opensro.online/server/internal/game/world/movement"
	"opensro.online/server/internal/game/world/simulation"
)

const (
	// step is the lattice's side and reach how far from a field or a town
	// the land is mapped, in map units.
	step  = 100.0
	reach = 450.0
	// probeBudget bounds one search between two neighbours; an open one
	// takes some hundred probes.
	probeBudget = 6000
	// gateBudget bounds the second search, for neighbours farther apart on the
	// map than farApart map units.
	gateBudget = 30000
	farApart   = 500.0
	// Pieces of at least pieceLeast spots are joined across up to gapCells
	// cells, gapTries pairs of spots each.
	pieceLeast = 3
	gapCells   = 3
	gapTries   = 4
	// Spots up to gapCells cells apart are asked about when the map goes more
	// than roundMost times the straight line and roundSpare units round between
	// them: the nearest farBatch of them at a time, for each way found makes
	// others needless, farRounds times at most.
	roundMost  = 4.0
	roundSpare = 200.0
	farBatch   = 1500
	farRounds  = 40
	// A field or town is joined to this many lattice spots about it, and to a
	// town by a known walk up to knownMost long that goes no farther round than
	// knownRound times the straight line.
	pointJoins = 5
	knownMost  = 900.0
	knownRound = 1.6
	// longestDetour is how much longer than the straight line a way between
	// neighbours may be and still be one.
	longestDetour = 4.0
	// regionUnits is a region's side in map units, unitScale the wire's
	// units in one; the origin is the region the map coordinates start at
	// (apps/mcp src/geo.ts).
	regionUnits   = 192.0
	unitScale     = 10.0
	regionOriginX = 135
	regionOriginY = 92
	progressEvery = 4000
)

// neighbours are the lattice steps a spot is joined by; the other four are
// theirs.
var neighbours = [4][2]int{{1, 0}, {0, 1}, {1, 1}, {1, -1}}

// spotRings are the distances from a cell's middle its spot is looked for at.
var spotRings = []float64{0, 25, 42}

/*
================
walkFile

The part of walk-map.json read here.
================
*/
type walkFile struct {
	Hubs  [][2]float64 `json:"hubs"`
	Goals [][2]float64 `json:"goals"`
	// Per hub, goal index and length; -1 where none leads.
	Walks [][][2]int `json:"walks"`
}

/*
================
roadFile

Spots in map units, and the ways between them: two spots and a length.
================
*/
type roadFile struct {
	Format  string   `json:"format"`
	Version int      `json:"version"`
	Step    float64  `json:"step"`
	Spots   [][2]int `json:"spots"`
	Ways    [][3]int `json:"ways"`
}

type spot struct {
	cell [2]int
	x, y float64
	pose monster.Pose
}

/*
================
main
================
*/
func main() {
	dir := flag.String("world-authority", "", "the game-data world-authority directory a GameWorld loads")
	walks := flag.String("walks", "", "apps/mcp/walk-map.json")
	out := flag.String("out", "", "the road map to write")
	jobs := flag.Int("jobs", max(1, runtime.NumCPU()/2), "searches at once")
	flag.Parse()
	if *dir == "" || *walks == "" || *out == "" {
		fmt.Fprintln(os.Stderr, "usage: sro-roadmap -world-authority <dir> -walks <walk-map.json> -out <road-map.json> [-jobs N]")
		os.Exit(2)
	}
	if err := run(*dir, *walks, *out, *jobs); err != nil {
		fmt.Fprintln(os.Stderr, "sro-roadmap:", err)
		os.Exit(2)
	}
}

/*
================
run
================
*/
func run(dir, walksPath, outPath string, jobs int) error {
	raw, err := os.ReadFile(walksPath)
	if err != nil {
		return err
	}
	var walks walkFile
	if err := json.Unmarshal(raw, &walks); err != nil {
		return err
	}
	authority := movement.NewAuthorityValidator(dir)
	if err := authority.ValidateSecurityAssets(); err != nil {
		return err
	}
	land := joinSpots(authority, walks, jobs)
	fmt.Fprintf(os.Stderr, "%d spots, %d ways\n", len(land.spots), len(land.ways))
	file := roadFile{Format: "sro-road-map", Version: 1, Step: step, Ways: land.ways}
	for _, s := range land.spots {
		file.Spots = append(file.Spots, [2]int{int(math.Round(s.x)), int(math.Round(s.y))})
	}
	data, err := json.Marshal(file)
	if err != nil {
		return err
	}
	return os.WriteFile(outPath, data, 0o644)
}

/*
================
findSpots

One walkable spot a lattice cell within reach of a point, in lattice order.
================
*/
func findSpots(authority *movement.WaterValidator, points [][2]float64) []spot {
	wanted := map[[2]int]bool{}
	around := int(math.Ceil(reach / step))
	low, high := [2]int{math.MaxInt32, math.MaxInt32}, [2]int{math.MinInt32, math.MinInt32}
	for _, p := range points {
		cx, cy := int(math.Round(p[0]/step)), int(math.Round(p[1]/step))
		for i := cx - around; i <= cx+around; i++ {
			for j := cy - around; j <= cy+around; j++ {
				if math.Hypot(float64(i)*step-p[0], float64(j)*step-p[1]) > reach {
					continue
				}
				wanted[[2]int{i, j}] = true
				low = [2]int{min(low[0], i), min(low[1], j)}
				high = [2]int{max(high[0], i), max(high[1], j)}
			}
		}
	}
	var spots []spot
	for i := low[0]; i <= high[0]; i++ {
		for j := low[1]; j <= high[1]; j++ {
			if !wanted[[2]int{i, j}] {
				continue
			}
			if s, ok := spotIn(authority, [2]int{i, j}); ok {
				spots = append(spots, s)
			}
		}
	}
	return spots
}

/*
================
spotIn

The walkable spot nearest a cell's middle, on whole map units (as the file
keeps them).
================
*/
func spotIn(authority *movement.WaterValidator, cell [2]int) (spot, bool) {
	for _, ring := range spotRings {
		turns := 8
		if ring == 0 {
			turns = 1
		}
		for turn := range turns {
			angle := float64(turn) * 2 * math.Pi / 8
			x := math.Round(float64(cell[0])*step + ring*math.Cos(angle))
			y := math.Round(float64(cell[1])*step + ring*math.Sin(angle))
			pose := wirePose(x, y)
			height, ok := authority.WalkableTerrainHeightAt(pose.RegionID, pose.X, pose.Z)
			if !ok {
				continue
			}
			pose.Y = height
			return spot{cell: cell, x: x, y: y, pose: pose}, true
		}
	}
	return spot{}, false
}

/*
================
wirePose
================
*/
func wirePose(x, y float64) monster.Pose {
	sx, sy := math.Floor(x/regionUnits), math.Floor(y/regionUnits)
	region := uint16(int(sy)+regionOriginY)<<8 | uint16(int(sx)+regionOriginX)
	return monster.Pose{RegionID: region, X: (x - sx*regionUnits) * unitScale, Z: (y - sy*regionUnits) * unitScale}
}

/*
================
land

The spots and the ways found between them so far. The lattice's spots come
first, one a cell (index); the fields and towns after them.
================
*/
type land struct {
	spots []spot
	index map[[2]int]int
	ways  [][3]int
	// The pairs asked with the larger budget.
	asked map[[2]int]bool
}

// link is a pair of spots to ask about, and the length found.
type link struct {
	a, b   int
	length float64
}

/*
================
joinSpots

The spots and all their ways, in the rounds the file header tells.
================
*/
func joinSpots(authority *movement.WaterValidator, walks walkFile, jobs int) *land {
	l := &land{spots: findSpots(authority, append(append([][2]float64{}, walks.Hubs...), walks.Goals...)),
		index: map[[2]int]int{}, asked: map[[2]int]bool{}}
	for i, s := range l.spots {
		l.index[s.cell] = i
	}
	l.ask(authority, l.neighbourPairs(nil), probeBudget, jobs)
	l.addPoints(authority, walks, jobs)
	piece, _ := l.pieces()
	near := l.roads()
	l.ask(authority, l.neighbourPairs(func(a, b int) bool {
		if piece[a] != piece[b] {
			return true
		}
		_, ok := near.reached(a, farApart)[b]
		return !ok
	}), gateBudget, jobs)
	for range gapTries {
		l.ask(authority, l.acrossGaps(), gateBudget, jobs)
	}
	for range farRounds {
		links := l.farRound()
		if len(links) == 0 {
			break
		}
		l.ask(authority, links, gateBudget, jobs)
	}
	return l
}

/*
================
land.addPoints

The towns and fields as spots of their own, joined to the lattice about them
and to each other by the walks already known.
================
*/
func (l *land) addPoints(authority *movement.WaterValidator, walks walkFile, jobs int) {
	var links []link
	add := func(p [2]float64) int {
		pose := wirePose(p[0], p[1])
		height, ok := authority.WalkableTerrainHeightAt(pose.RegionID, pose.X, pose.Z)
		if !ok {
			return -1
		}
		pose.Y = height
		cell := [2]int{int(math.Round(p[0] / step)), int(math.Round(p[1] / step))}
		var about []link
		for i := -1; i <= 1; i++ {
			for j := -1; j <= 1; j++ {
				if b, ok := l.index[[2]int{cell[0] + i, cell[1] + j}]; ok {
					about = append(about, link{a: len(l.spots), b: b, length: math.Hypot(p[0]-l.spots[b].x, p[1]-l.spots[b].y)})
				}
			}
		}
		sort.Slice(about, func(i, j int) bool { return about[i].length < about[j].length })
		links = append(links, about[:min(len(about), pointJoins)]...)
		l.spots = append(l.spots, spot{cell: cell, x: p[0], y: p[1], pose: pose})
		return len(l.spots) - 1
	}
	goals := make([]int, len(walks.Goals))
	for i, p := range walks.Goals {
		goals[i] = add(p)
	}
	for h, p := range walks.Hubs {
		hub := add(p)
		if hub < 0 {
			continue
		}
		for _, walk := range walks.Walks[h] {
			goal, length := goals[walk[0]], float64(walk[1])
			if goal < 0 || length <= 0 || length > knownMost {
				continue
			}
			if length <= knownRound*math.Hypot(p[0]-l.spots[goal].x, p[1]-l.spots[goal].y) {
				l.ways = append(l.ways, [3]int{goal, hub, walk[1]})
			}
		}
	}
	l.ask(authority, links, probeBudget, jobs)
}

/*
================
land.ask

The way of every pair, searched by jobs at once and written down in order.
================
*/
func (l *land) ask(authority *movement.WaterValidator, links []link, budget, jobs int) {
	var next atomic.Int64
	var running sync.WaitGroup
	for range jobs {
		running.Add(1)
		go func() {
			defer running.Done()
			for {
				i := int(next.Add(1)) - 1
				if i >= len(links) {
					return
				}
				links[i].length = way(authority, l.spots[links[i].a], l.spots[links[i].b], budget)
				if i%progressEvery == progressEvery-1 {
					fmt.Fprintf(os.Stderr, "%d of %d pairs asked\n", i+1, len(links))
				}
			}
		}()
	}
	running.Wait()
	before := len(l.ways)
	for _, k := range links {
		if length := int(math.Round(k.length)); length > 0 {
			l.ways = append(l.ways, [3]int{k.a, k.b, length})
		}
	}
	fmt.Fprintf(os.Stderr, "%d pairs asked, %d ways\n", len(links), len(l.ways)-before)
}

/*
================
land.neighbourPairs

The lattice's neighbours want says (all without it) that no way joins yet.
================
*/
func (l *land) neighbourPairs(want func(a, b int) bool) []link {
	joined := make(map[[2]int]bool, len(l.ways))
	for _, w := range l.ways {
		joined[[2]int{w[0], w[1]}] = true
	}
	var out []link
	for a, s := range l.spots {
		if i, ok := l.index[s.cell]; !ok || i != a {
			continue
		}
		for _, by := range neighbours {
			b, ok := l.index[[2]int{s.cell[0] + by[0], s.cell[1] + by[1]}]
			if ok && !joined[[2]int{a, b}] && (want == nil || want(a, b)) {
				out = append(out, link{a: a, b: b})
			}
		}
	}
	return out
}

/*
================
land.farRound

The nearest farBatch pairs of lattice spots that are no neighbours, lie
within gapCells cells of each other, and are far apart on the map; none
asked before.
================
*/
func (l *land) farRound() []link {
	ways := l.roads()
	var out []link
	for a, s := range l.spots {
		if i, ok := l.index[s.cell]; !ok || i != a || len(ways[a]) == 0 {
			continue
		}
		var reached map[int]float64
		for i := -gapCells; i <= gapCells; i++ {
			for j := -gapCells; j <= gapCells; j++ {
				b, ok := l.index[[2]int{s.cell[0] + i, s.cell[1] + j}]
				if !ok || b <= a || len(ways[b]) == 0 || max(i, -i, j, -j) == 1 || l.asked[[2]int{a, b}] {
					continue
				}
				if reached == nil {
					reached = ways.reached(a, roundMost*gapCells*math.Sqrt2*step+roundSpare)
				}
				off := math.Hypot(s.x-l.spots[b].x, s.y-l.spots[b].y)
				if length, ok := reached[b]; !ok || length > roundMost*off+roundSpare {
					out = append(out, link{a: a, b: b, length: off})
				}
			}
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].length < out[j].length })
	fmt.Fprintf(os.Stderr, "%d pairs far round\n", len(out))
	out = out[:min(len(out), farBatch)]
	for i := range out {
		l.asked[[2]int{out[i].a, out[i].b}] = true
		out[i].length = 0
	}
	return out
}

/*
================
roads

Every spot's ways, both directions.
================
*/
type roads [][]link

func (l *land) roads() roads {
	out := make(roads, len(l.spots))
	for _, w := range l.ways {
		out[w[0]] = append(out[w[0]], link{a: w[0], b: w[1], length: float64(w[2])})
		out[w[1]] = append(out[w[1]], link{a: w[1], b: w[0], length: float64(w[2])})
	}
	return out
}

/*
================
roads.reached

The spots the ways lead to from a in at most most map units, and how far.
================
*/
func (r roads) reached(a int, most float64) map[int]float64 {
	best := map[int]float64{a: 0}
	open := []int{a}
	for len(open) > 0 {
		at := open[0]
		open = open[1:]
		for _, k := range r[at] {
			length := best[at] + k.length
			if known, ok := best[k.b]; length <= most && (!ok || length < known) {
				best[k.b] = length
				open = append(open, k.b)
			}
		}
	}
	return best
}

/*
================
land.pieces

The piece of land each spot lies on, and each piece's spots.
================
*/
func (l *land) pieces() ([]int, [][]int) {
	ways, piece := l.roads(), make([]int, len(l.spots))
	for i := range piece {
		piece[i] = -1
	}
	var all [][]int
	for i := range piece {
		if piece[i] >= 0 {
			continue
		}
		piece[i] = len(all)
		members := []int{i}
		for next := 0; next < len(members); next++ {
			for _, k := range ways[members[next]] {
				if piece[k.b] < 0 {
					piece[k.b] = len(all)
					members = append(members, k.b)
				}
			}
		}
		all = append(all, members)
	}
	return piece, all
}

/*
================
land.acrossGaps

For every two pieces of land still apart that come within gapCells cells of
each other, the nearest pair of spots not asked yet.
================
*/
func (l *land) acrossGaps() []link {
	piece, all := l.pieces()
	nearest := map[[2]int]link{}
	for a, s := range l.spots {
		if len(all[piece[a]]) < pieceLeast {
			continue
		}
		for i := -gapCells; i <= gapCells; i++ {
			for j := -gapCells; j <= gapCells; j++ {
				b, ok := l.index[[2]int{s.cell[0] + i, s.cell[1] + j}]
				if !ok || b <= a || piece[a] == piece[b] || len(all[piece[b]]) < pieceLeast ||
					max(i, -i, j, -j) == 1 || l.asked[[2]int{a, b}] {
					continue
				}
				key := [2]int{min(piece[a], piece[b]), max(piece[a], piece[b])}
				off := math.Hypot(s.x-l.spots[b].x, s.y-l.spots[b].y)
				if known, ok := nearest[key]; !ok || off < known.length {
					nearest[key] = link{a: a, b: b, length: off}
				}
			}
		}
	}
	out := make([]link, 0, len(nearest))
	for _, k := range nearest {
		l.asked[[2]int{k.a, k.b}] = true
		k.length = 0
		out = append(out, k)
	}
	// Map order is random; the file should not be.
	sort.Slice(out, func(i, j int) bool {
		return out[i].a < out[j].a || out[i].a == out[j].a && out[i].b < out[j].b
	})
	return out
}

/*
================
way

The length in map units of the walk from one spot to another, tried from
both ends (a ledge lets a walker down, not up: one direction is enough only
when the other goes too); 0 when the budget finds none or it goes far round.
================
*/
func way(authority *movement.WaterValidator, a, b spot, budget int) float64 {
	there := planned(authority, a, b, budget)
	if there == 0 {
		return 0
	}
	back := planned(authority, b, a, budget)
	if back == 0 {
		return 0
	}
	length := max(there, back)
	if length > longestDetour*math.Hypot(a.x-b.x, a.y-b.y) {
		return 0
	}
	return length
}

/*
================
planned
================
*/
func planned(authority *movement.WaterValidator, a, b spot, budget int) float64 {
	route := authority.PlanMonsterRouteWithBudget(a.pose, b.pose, budget)
	if route.Status() != monster.NavigationRouteReady {
		return 0
	}
	length, at := 0.0, a.pose
	for i := range route.Len() {
		p := route.Point(i)
		length += simulation.WorldDistance2D(
			simulation.Spawn{RegionID: at.RegionID, X: at.X, Z: at.Z},
			simulation.Spawn{RegionID: p.RegionID, X: p.X, Z: p.Z},
		) / unitScale
		at = p
	}
	return max(1, length)
}
