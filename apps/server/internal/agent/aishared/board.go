/*
===========================================================================

board.go - the AI players' shared board: trouble spots and hunt seats

Port-only, not native (SRO_AI_SHARED=on; off, the Agent answers 404 and
nothing changes). The Silkroad MCP's AI players note where a character
died, stuck or met a pack, which ranked species killed, and where each
hunts now (apps/mcp runtime-escape.ts). On one machine they share a file;
this board shares them between every player's AI on the shard, so one
character's bad run warns the others (owner, 2026-11-30).

The board trusts no poster: the character comes from the key the Agent
resolved (ai_shared.go), never the body; each account holds at most
SpotsPerAccount live spots and SeatsPerAccount seats; repeated spots of
one cell, kind and species refresh one row; entries carry an opaque tag of
their account (By) so a reader can ask that two accounts agree before it
trusts one. Kept in memory only: a restart empties it, and each MCP still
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
	// live: an account at the write pace would otherwise hold a third of
	// the board (sro-62 review, 2026-11-30).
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
	maxWho     = 40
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

A place one character found deadly or impassable. Layer 0 is outdoors;
another is a dungeon's own coordinate space, kept apart. Who, By and At
are the board's, never the poster's.
================
*/
type Spot struct {
	X       float64 `json:"x"`
	Y       float64 `json:"y"`
	Layer   int     `json:"layer"`
	Kind    string  `json:"kind"`
	Species int     `json:"species,omitempty"`
	Who     string  `json:"who"`
	By      string  `json:"by"`
	At      int64   `json:"at"`
	account string
}

/*
================
Seat

Where one character hunts now: other AIs count the field as crowded.
================
*/
type Seat struct {
	X       float64 `json:"x"`
	Y       float64 `json:"y"`
	Layer   int     `json:"layer"`
	Radius  float64 `json:"radius"`
	Who     string  `json:"who"`
	By      string  `json:"by"`
	At      int64   `json:"at"`
	account string
}

/*
================
View

What a reader gets: the live entries and the board's clock, so a reader
on another machine measures ages against it, not its own.
================
*/
type View struct {
	Now   int64  `json:"now"`
	Spots []Spot `json:"spots"`
	Seats []Seat `json:"seats"`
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
	spots  []Spot
	seats  map[string]Seat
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

The salt makes By a tag that names no account and changes with each
process.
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
		seats:  make(map[string]Seat),
		writes: make(map[string][]time.Time),
		reads:  make(map[string][]time.Time),
	}, nil
}

/*
================
Read

The live entries, for one account's AI.
================
*/
func (b *Board) Read(account string) (View, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	now := b.now()
	if !paced(b.reads, account, ReadsPerHour, now) {
		return View{}, ErrRateLimited
	}
	b.prune(now)
	seats := make([]Seat, 0, len(b.seats))
	for _, seat := range b.seats {
		seats = append(seats, seat)
	}
	return View{Now: now.UnixMilli(), Spots: append([]Spot(nil), b.spots...), Seats: seats}, nil
}

/*
================
Post

One spot or one seat (either may be nil) from character who of account.
================
*/
func (b *Board) Post(account, who string, spot *Spot, seat *Seat) error {
	if account == "" || who == "" || utf8.RuneCountInString(who) > maxWho {
		return ErrInvalid
	}
	if spot != nil && !validSpot(*spot) || seat != nil && !validSeat(*seat) {
		return ErrInvalid
	}
	if spot == nil && seat == nil {
		return nil
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	now := b.now()
	if !paced(b.writes, account, WritesPerHour, now) {
		return ErrRateLimited
	}
	b.prune(now)
	by := b.tag(account)
	if spot != nil {
		b.addSpot(Spot{X: spot.X, Y: spot.Y, Layer: spot.Layer, Kind: spot.Kind, Species: spot.Species,
			Who: who, By: by, At: now.UnixMilli(), account: account})
	}
	if seat != nil {
		b.setSeat(Seat{X: seat.X, Y: seat.Y, Layer: seat.Layer, Radius: seat.Radius,
			Who: who, By: by, At: now.UnixMilli(), account: account})
	}
	return nil
}

/*
================
addSpot

A spot of the same account, kind, species, layer and cell refreshes that
row; else it is added, the account's oldest going past SpotsPerAccount and
the board's oldest past maxSpots.
================
*/
func (b *Board) addSpot(spot Spot) {
	for i, old := range b.spots {
		if old.account == spot.account && old.Kind == spot.Kind && old.Species == spot.Species &&
			old.Layer == spot.Layer && sameCell(old.X, old.Y, spot.X, spot.Y) {
			b.spots[i] = spot
			return
		}
	}
	held, oldest := 0, -1
	for i, old := range b.spots {
		if old.account != spot.account {
			continue
		}
		held++
		if oldest < 0 || old.At < b.spots[oldest].At {
			oldest = i
		}
	}
	if held >= SpotsPerAccount {
		b.spots = append(b.spots[:oldest], b.spots[oldest+1:]...)
	}
	b.spots = append(b.spots, spot)
	if len(b.spots) > maxSpots {
		b.spots = b.spots[len(b.spots)-maxSpots:]
	}
}

/*
================
setSeat

One seat per character; an account's oldest seat goes past
SeatsPerAccount.
================
*/
func (b *Board) setSeat(seat Seat) {
	delete(b.seats, seat.Who)
	held, oldest := 0, ""
	for who, old := range b.seats {
		if old.account != seat.account {
			continue
		}
		held++
		if oldest == "" || old.At < b.seats[oldest].At {
			oldest = who
		}
	}
	if held >= SeatsPerAccount {
		delete(b.seats, oldest)
	}
	b.seats[seat.Who] = seat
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
	for _, spot := range b.spots {
		kept := spotKept
		if spot.Kind == "pack" {
			kept = packKept
		}
		if ms-spot.At < kept.Milliseconds() {
			live = append(live, spot)
		}
	}
	b.spots = live
	for who, seat := range b.seats {
		if ms-seat.At >= seatKept.Milliseconds() {
			delete(b.seats, who)
		}
	}
}

func (b *Board) tag(account string) string {
	sum := sha256.Sum256([]byte(b.salt + "\x00" + account))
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
