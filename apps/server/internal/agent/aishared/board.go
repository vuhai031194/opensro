/*
===========================================================================

board.go - the AI players' shared board: trouble spots and hunt seats

Port-only, not native (SRO_AI_SHARED=on; off, the Agent answers 404 and
nothing changes). The Silkroad MCP's AI players note where a character
died, stuck or met a pack, which ranked species killed, and where each
hunts now (apps/mcp runtime-escape.ts). On one machine they share a file;
this board shares them between every player's AI on the shard, so one
character's bad run warns the others (owner, 2026-11-30).

The board trusts no poster: the character and shard come from the key the
Agent resolved (ai_shared.go), never the body; each shard has its own
entries; each account holds at most SpotsPerAccount live spots and
SeatsPerAccount seats; repeated spots of one cell, kind and species refresh
one row. A reader never learns who posted: no character names, and each
spot carries a tag of its account that differs for every reader (By),
enough to ask that two accounts agree, not to follow anyone; a seat
carries no tag at all, so where a named player hunts is never told (PvP
is on). Kept in memory only: a restart empties it, and each MCP still
keeps its own. Entries lapse as the MCP's own do.

===========================================================================
*/
package aishared

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"math"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// EnvEnabled turns the board on with "on".
const EnvEnabled = "SRO_AI_SHARED"

const (
	// How long entries count (apps/mcp store.ts TROUBLE_KEPT_MS,
	// PACK_KEPT_MS, SEAT_KEPT_MS).
	spotKept = 6 * time.Hour
	packKept = 90 * time.Minute
	seatKept = 20 * time.Minute
	// SpotsPerAccount and SeatsPerAccount bound what one account holds
	// live on a shard: an account at the write pace would otherwise hold a
	// third of the board (sro-62 review, 2026-11-30).
	SpotsPerAccount = 60
	SeatsPerAccount = 3
	maxSpots        = 4000
	// Per account and hour: a read a minute per AI and its notes.
	WritesPerHour = 240
	ReadsPerHour  = 600
	// Spots of one account, kind and species within one cell are one row.
	cellSize = 40.0
	// World units (apps/mcp geo.ts toWorld) stay well inside this.
	maxCoordinate = 100000.0
	// A hunt's radius (apps/mcp HuntPlan.radius) beyond this is no seat.
	maxRadius  = 150.0
	maxSpecies = 1 << 24
	maxLayer   = 65535
	maxName    = 40
	tagBytes   = 4
)

var (
	// ErrInvalid is an entry the board does not take.
	ErrInvalid = errors.New("aishared: invalid entry")
	// ErrRateLimited is an account past its hourly pace.
	ErrRateLimited = errors.New("aishared: rate limited")
)

// The kinds of trouble (apps/mcp runtime-escape.ts noteTrouble).
var spotKinds = map[string]bool{"death": true, "pack": true, "stuck": true, "deadly": true}

/*
================
Spot

A place one character found deadly or impassable, as posted. Layer 0 is
outdoors; another is a dungeon's own coordinate space, kept apart.
================
*/
type Spot struct {
	X       float64 `json:"x"`
	Y       float64 `json:"y"`
	Layer   int     `json:"layer"`
	Kind    string  `json:"kind"`
	Species int     `json:"species,omitempty"`
}

// heldSpot is a Spot as the board holds it.
type heldSpot struct {
	Spot
	shard, account, character string
	at                        int64
}

/*
================
SpotView

A spot as one reader sees it: By tells accounts apart for this reader
only; Mine marks the reader's own character's.
================
*/
type SpotView struct {
	Spot
	By   string `json:"by"`
	Mine bool   `json:"mine"`
	At   int64  `json:"at"`
}

/*
================
Seat

Where one character hunts now, as posted: other AIs count the field as
crowded.
================
*/
type Seat struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Layer  int     `json:"layer"`
	Radius float64 `json:"radius"`
}

// heldSeat is a Seat as the board holds it.
type heldSeat struct {
	Seat
	shard, account, character string
	at                        int64
}

// SeatView is a seat as a reader sees it: no tag, no name.
type SeatView struct {
	Seat
	Mine bool  `json:"mine"`
	At   int64 `json:"at"`
}

/*
================
View

What a reader gets: the shard's live entries and the board's clock, so a
reader on another machine measures ages against it, not its own.
================
*/
type View struct {
	Now   int64      `json:"now"`
	Spots []SpotView `json:"spots"`
	Seats []SeatView `json:"seats"`
}

/*
================
Board
================
*/
type Board struct {
	mu     sync.Mutex
	now    func() time.Time
	salt   string
	spots  []heldSpot
	seats  map[string]heldSeat
	writes map[string][]time.Time
	reads  map[string][]time.Time
}

/*
================
Enabled
================
*/
func Enabled(getenv func(string) string) bool {
	return strings.EqualFold(strings.TrimSpace(getenv(EnvEnabled)), "on")
}

/*
================
New

The salt makes the tags name no account and change with each process.
================
*/
func New(now func() time.Time) (*Board, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	return &Board{
		now:    now,
		salt:   hex.EncodeToString(salt),
		seats:  make(map[string]heldSeat),
		writes: make(map[string][]time.Time),
		reads:  make(map[string][]time.Time),
	}, nil
}

/*
================
Read

The live entries of one shard, as the AI of character (of account) sees
them.
================
*/
func (b *Board) Read(shard, account, character string) (View, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	now := b.now()
	if !paced(b.reads, account, ReadsPerHour, now) {
		return View{}, ErrRateLimited
	}
	b.prune(now)
	view := View{Now: now.UnixMilli(), Spots: []SpotView{}, Seats: []SeatView{}}
	for _, s := range b.spots {
		if s.shard == shard {
			view.Spots = append(view.Spots, SpotView{Spot: s.Spot, By: b.tag(account, s.account),
				Mine: s.character == character, At: s.at})
		}
	}
	for _, s := range b.seats {
		if s.shard == shard {
			view.Seats = append(view.Seats, SeatView{Seat: s.Seat, Mine: s.character == character, At: s.at})
		}
	}
	return view, nil
}

/*
================
Post

One spot or one seat (either may be nil) from character of account, on
shard.
================
*/
func (b *Board) Post(shard, account, character string, posted *Spot, sitting *Seat) error {
	if shard == "" || account == "" || character == "" || utf8.RuneCountInString(character) > maxName {
		return ErrInvalid
	}
	if posted != nil && !validSpot(*posted) || sitting != nil && !validSeat(*sitting) {
		return ErrInvalid
	}
	if posted == nil && sitting == nil {
		return nil
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	now := b.now()
	if !paced(b.writes, account, WritesPerHour, now) {
		return ErrRateLimited
	}
	b.prune(now)
	if posted != nil {
		b.addSpot(heldSpot{Spot: *posted, shard: shard, account: account, character: character, at: now.UnixMilli()})
	}
	if sitting != nil {
		b.setSeat(heldSeat{Seat: *sitting, shard: shard, account: account, character: character, at: now.UnixMilli()})
	}
	return nil
}

/*
================
addSpot

A spot of the same shard, account, kind, species, layer and cell
refreshes that row; else it is added, the account's oldest going past
SpotsPerAccount and the board's oldest past maxSpots.
================
*/
func (b *Board) addSpot(added heldSpot) {
	for i, old := range b.spots {
		if old.shard == added.shard && old.account == added.account && old.Kind == added.Kind &&
			old.Species == added.Species && old.Layer == added.Layer && sameCell(old.X, old.Y, added.X, added.Y) {
			b.spots[i] = added
			return
		}
	}
	held, oldest := 0, -1
	for i, old := range b.spots {
		if old.shard != added.shard || old.account != added.account {
			continue
		}
		held++
		if oldest < 0 || old.at < b.spots[oldest].at {
			oldest = i
		}
	}
	if held >= SpotsPerAccount {
		b.spots = append(b.spots[:oldest], b.spots[oldest+1:]...)
	}
	b.spots = append(b.spots, added)
	if len(b.spots) > maxSpots {
		b.spots = b.spots[len(b.spots)-maxSpots:]
	}
}

/*
================
setSeat

One seat per character of a shard; an account's oldest seat there goes
past SeatsPerAccount.
================
*/
func (b *Board) setSeat(added heldSeat) {
	key := added.shard + "\x00" + added.character
	delete(b.seats, key)
	held, oldest := 0, ""
	for k, old := range b.seats {
		if old.shard != added.shard || old.account != added.account {
			continue
		}
		held++
		if oldest == "" || old.at < b.seats[oldest].at {
			oldest = k
		}
	}
	if held >= SeatsPerAccount {
		delete(b.seats, oldest)
	}
	b.seats[key] = added
}

/*
================
prune

Drops the entries past their time.
================
*/
func (b *Board) prune(now time.Time) {
	ms := now.UnixMilli()
	live := b.spots[:0]
	for _, s := range b.spots {
		kept := spotKept
		if s.Kind == "pack" {
			kept = packKept
		}
		if ms-s.at < kept.Milliseconds() {
			live = append(live, s)
		}
	}
	b.spots = live
	for k, s := range b.seats {
		if ms-s.at >= seatKept.Milliseconds() {
			delete(b.seats, k)
		}
	}
}

// tag is the author's account as one reader sees it: stable for that
// reader, different for every other.
func (b *Board) tag(reader, author string) string {
	sum := sha256.Sum256([]byte(b.salt + "\x00" + reader + "\x00" + author))
	return hex.EncodeToString(sum[:tagBytes])
}

/*
================
paced

Whether account may act again within limit an hour; counts the act.
================
*/
func paced(acts map[string][]time.Time, account string, limit int, now time.Time) bool {
	recent := acts[account][:0]
	for _, at := range acts[account] {
		if now.Sub(at) < time.Hour {
			recent = append(recent, at)
		}
	}
	if len(recent) >= limit {
		acts[account] = recent
		return false
	}
	acts[account] = append(recent, now)
	return true
}

func validPoint(x, y float64, layer int) bool {
	return !math.IsNaN(x) && !math.IsNaN(y) && math.Abs(x) <= maxCoordinate && math.Abs(y) <= maxCoordinate &&
		layer >= 0 && layer <= maxLayer
}

func validSpot(spot Spot) bool {
	if !validPoint(spot.X, spot.Y, spot.Layer) || !spotKinds[spot.Kind] {
		return false
	}
	if spot.Kind == "deadly" {
		return spot.Species >= 1 && spot.Species <= maxSpecies
	}
	return spot.Species >= 0 && spot.Species <= maxSpecies
}

func validSeat(seat Seat) bool {
	return validPoint(seat.X, seat.Y, seat.Layer) && seat.Radius >= 1 && seat.Radius <= maxRadius
}

func sameCell(ax, ay, bx, by float64) bool {
	return math.Floor(ax/cellSize) == math.Floor(bx/cellSize) && math.Floor(ay/cellSize) == math.Floor(by/cellSize)
}
