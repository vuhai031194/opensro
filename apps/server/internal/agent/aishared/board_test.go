/*
===========================================================================

board_test.go - the AI players' shared board

===========================================================================
*/
package aishared

import (
	"encoding/json"
	"errors"
	"math"
	"strings"
	"testing"
	"time"
)

func newTestBoard(t *testing.T) (*Board, *time.Time) {
	t.Helper()
	now := time.Date(2026, 11, 30, 21, 0, 0, 0, time.UTC)
	board, err := New(func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	return board, &now
}

func read(t *testing.T, board *Board, shard, account, character string) View {
	t.Helper()
	view, err := board.Read(shard, account, character)
	if err != nil {
		t.Fatal(err)
	}
	return view
}

/*
================
TestBoardNamesNoOne

A reader sees no character name, its own entries marked, and each
author's account under a tag that is its own: two readers cannot match
tags to follow one player (security review, 2026-11-30: PvP is on).
================
*/
func TestBoardNamesNoOne(t *testing.T) {
	board, now := newTestBoard(t)
	if err := board.Post("alpha", "acc1", "Zin", &Spot{X: -4084, Y: -1158, Kind: "death"},
		&Seat{X: 100, Y: 200, Radius: 80}); err != nil {
		t.Fatal(err)
	}
	if err := board.Post("alpha", "acc2", "Hero", &Spot{X: 10, Y: 10, Kind: "deadly", Species: 1977}, nil); err != nil {
		t.Fatal(err)
	}
	zin := read(t, board, "alpha", "acc1", "Zin")
	other := read(t, board, "alpha", "acc3", "Other")
	if len(zin.Spots) != 2 || len(zin.Seats) != 1 || zin.Now != now.UnixMilli() {
		t.Fatalf("view = %+v", zin)
	}
	if !zin.Spots[0].Mine || zin.Spots[1].Mine || !zin.Seats[0].Mine || other.Seats[0].Mine {
		t.Fatalf("mine marks: %+v / %+v", zin, other)
	}
	if zin.Spots[0].By == zin.Spots[1].By {
		t.Fatal("two accounts share one tag")
	}
	if zin.Spots[1].By == other.Spots[1].By {
		t.Fatal("two readers see one author under the same tag")
	}
	encoded, err := json.Marshal(other)
	if err != nil {
		t.Fatal(err)
	}
	for _, leak := range []string{"Zin", "Hero", "acc1", "acc2", "who"} {
		if strings.Contains(string(encoded), leak) {
			t.Fatalf("the view tells %q: %s", leak, encoded)
		}
	}
}

/*
================
TestBoardKeepsShardsApart
================
*/
func TestBoardKeepsShardsApart(t *testing.T) {
	board, _ := newTestBoard(t)
	if err := board.Post("alpha", "acc", "Zin", &Spot{Kind: "death"}, &Seat{Radius: 80}); err != nil {
		t.Fatal(err)
	}
	if view := read(t, board, "beta", "acc", "Zin"); len(view.Spots) != 0 || len(view.Seats) != 0 {
		t.Fatalf("another shard reads %+v", view)
	}
}

/*
================
TestBoardRefusesWhatNoAIWouldSend
================
*/
func TestBoardRefusesWhatNoAIWouldSend(t *testing.T) {
	board, _ := newTestBoard(t)
	for name, spot := range map[string]Spot{
		"kind":             {Kind: "loot"},
		"far":              {X: 2e5, Kind: "death"},
		"not a number":     {X: math.NaN(), Kind: "death"},
		"deadly unnamed":   {Kind: "deadly"},
		"negative layer":   {Kind: "stuck", Layer: -1},
		"negative species": {Kind: "pack", Species: -3},
	} {
		if err := board.Post("alpha", "acc", "Zin", &spot, nil); !errors.Is(err, ErrInvalid) {
			t.Fatalf("%s: err = %v", name, err)
		}
	}
	if err := board.Post("alpha", "acc", "Zin", nil, &Seat{Radius: 400}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("a seat wider than a hunt: err = %v", err)
	}
	if err := board.Post("alpha", "acc", "", &Spot{Kind: "death"}, nil); !errors.Is(err, ErrInvalid) {
		t.Fatalf("no character: err = %v", err)
	}
}

/*
================
TestBoardHoldsLittlePerAccount

Repeats of one cell refresh one row; an account keeps its newest
SpotsPerAccount spots and SeatsPerAccount seats (sro-62 review,
2026-11-30: one account could hold a third of the board).
================
*/
func TestBoardHoldsLittlePerAccount(t *testing.T) {
	board, now := newTestBoard(t)
	for i := 0; i < 5; i++ {
		*now = now.Add(time.Second)
		if err := board.Post("alpha", "acc", "Zin", &Spot{X: 100 + float64(i), Y: 100, Kind: "death"}, nil); err != nil {
			t.Fatal(err)
		}
	}
	if view := read(t, board, "alpha", "acc", "Zin"); len(view.Spots) != 1 || view.Spots[0].At != now.UnixMilli() {
		t.Fatalf("one cell = %+v", view.Spots)
	}
	for i := 0; i < SpotsPerAccount+10; i++ {
		*now = now.Add(time.Second)
		if err := board.Post("alpha", "acc", "Zin", &Spot{X: float64(i) * 100, Y: 0, Kind: "stuck"}, nil); err != nil {
			t.Fatal(err)
		}
	}
	if view := read(t, board, "alpha", "acc", "Zin"); len(view.Spots) != SpotsPerAccount {
		t.Fatalf("an account holds %d spots", len(view.Spots))
	}
	for i, who := range []string{"A", "B", "C", "D"} {
		*now = now.Add(time.Second)
		if err := board.Post("alpha", "acc", who, nil, &Seat{X: float64(i), Y: 1, Radius: 80}); err != nil {
			t.Fatal(err)
		}
	}
	view := read(t, board, "alpha", "acc", "Zin")
	if len(view.Seats) != SeatsPerAccount {
		t.Fatalf("an account holds %d seats", len(view.Seats))
	}
	for _, seat := range view.Seats {
		if seat.X == 0 {
			t.Fatal("the oldest seat stayed")
		}
	}
}

/*
================
TestBoardForgetsAsTheMCPDoes

A pack after 90 minutes, a seat after 20, other trouble after 6 hours.
================
*/
func TestBoardForgetsAsTheMCPDoes(t *testing.T) {
	board, now := newTestBoard(t)
	if err := board.Post("alpha", "acc", "Zin", &Spot{Kind: "pack"}, &Seat{Radius: 80}); err != nil {
		t.Fatal(err)
	}
	if err := board.Post("alpha", "acc", "Zin", &Spot{X: 500, Kind: "death"}, nil); err != nil {
		t.Fatal(err)
	}
	*now = now.Add(21 * time.Minute)
	if view := read(t, board, "alpha", "acc", "Zin"); len(view.Seats) != 0 || len(view.Spots) != 2 {
		t.Fatalf("after 21 minutes = %+v", view)
	}
	*now = now.Add(70 * time.Minute)
	if view := read(t, board, "alpha", "acc", "Zin"); len(view.Spots) != 1 || view.Spots[0].Kind != "death" {
		t.Fatalf("after 91 minutes = %+v", view.Spots)
	}
	*now = now.Add(5 * time.Hour)
	if view := read(t, board, "alpha", "acc", "Zin"); len(view.Spots) != 0 {
		t.Fatalf("after 6 hours = %+v", view.Spots)
	}
}

/*
================
TestBoardPacesEachAccount
================
*/
func TestBoardPacesEachAccount(t *testing.T) {
	board, now := newTestBoard(t)
	for i := 0; i < WritesPerHour; i++ {
		if err := board.Post("alpha", "acc", "Zin", nil, &Seat{Radius: 80}); err != nil {
			t.Fatal(err)
		}
	}
	if err := board.Post("alpha", "acc", "Zin", nil, &Seat{Radius: 80}); !errors.Is(err, ErrRateLimited) {
		t.Fatalf("past the pace: err = %v", err)
	}
	if err := board.Post("alpha", "other", "Hero", nil, &Seat{Radius: 80}); err != nil {
		t.Fatalf("another account: err = %v", err)
	}
	*now = now.Add(time.Hour)
	if err := board.Post("alpha", "acc", "Zin", nil, &Seat{Radius: 80}); err != nil {
		t.Fatalf("an hour on: err = %v", err)
	}
}

/*
================
TestBoardIsOffUnlessSaidOn
================
*/
func TestBoardIsOffUnlessSaidOn(t *testing.T) {
	for value, want := range map[string]bool{"": false, "off": false, "on": true, " ON ": true, "1": false} {
		if got := Enabled(func(string) string { return value }); got != want {
			t.Fatalf("Enabled(%q) = %t", value, got)
		}
	}
}
