/*
===========================================================================

sro-questdump - the quests this shard really runs, as JSON

Local tool for Silkroad MCP (apps/mcp), not part of the game: the MCP
build runs it once and bundles the answer. The client's quest text shows
another version's counts and rewards, and many questdata rows never load
on the server (on VSRO data, LOCAL VSRO PATCH, an incomplete quest is
dropped rather than fatal). An AI that plans quests must read what the
server enforces, so this loads the same definitions a GameWorld loads
(quest.LoadDefinitions) and writes the fields a player needs: who gives
and takes the quest, what it asks, what it pays, what it needs first.

Usage:

	sro-questdump -textdata <game-data>/1.150/server/textdata -out quests.json

Exit status: 0 on success, 2 on usage or unusable data.

===========================================================================
*/
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"

	"opensro.online/server/internal/game/enterworld"
	"opensro.online/server/internal/game/quest"
)

type item struct {
	Codename string `json:"codename"`
	Count    uint32 `json:"count"`
}

type drop struct {
	Item     string   `json:"item"`
	Monsters []string `json:"monsters,omitempty"`
	Any      bool     `json:"any,omitempty"`
	Chance   float32  `json:"chance"`
}

type objective struct {
	Kind         int      `json:"kind"`
	Kill         []string `json:"kill,omitempty"`
	KillCount    uint32   `json:"killCount,omitempty"`
	KillRanks    []uint8  `json:"killRanks,omitempty"`
	Collect      string   `json:"collect,omitempty"`
	CollectCount uint32   `json:"collectCount,omitempty"`
	Drop         *drop    `json:"drop,omitempty"`
	Start        string   `json:"start,omitempty"`
	End          string   `json:"end,omitempty"`
	HandOver     string   `json:"handOver,omitempty"`
	// Wear is an item the stage needs worn when its NPC is spoken to (the
	// Chinese tutorial's ring): without it the talk does not advance.
	Wear string `json:"wear,omitempty"`
}

type entry struct {
	ID             uint32      `json:"id"`
	Codename       string      `json:"codename"`
	Level          uint8       `json:"level"`
	MinLevel       uint8       `json:"minLevel,omitempty"`
	Country        uint8       `json:"country"`
	Kind           uint8       `json:"kind"`
	Start          string      `json:"start"`
	End            string      `json:"end"`
	Delivery       string      `json:"delivery,omitempty"`
	HandOver       string      `json:"handOver,omitempty"`
	Objectives     []objective `json:"objectives"`
	Staged         bool        `json:"staged,omitempty"`
	Exp            int64       `json:"exp"`
	SP             int64       `json:"sp"`
	Gold           int64       `json:"gold"`
	Items          []item      `json:"items,omitempty"`
	Choices        [][]item    `json:"choices,omitempty"`
	SelectionCount int         `json:"selectionCount,omitempty"`
	Requires       []string    `json:"requires,omitempty"`
	RequiresAny    []string    `json:"requiresAny,omitempty"`
	RequiresActive []string    `json:"requiresActive,omitempty"`
	Unavailable    string      `json:"unavailable,omitempty"`
	Repeatable     bool        `json:"repeatable,omitempty"`
	MaxCompletions uint32      `json:"maxCompletions,omitempty"`
}

func items(leads []quest.RewardItemLead) []item {
	out := make([]item, 0, len(leads))
	for _, l := range leads {
		out = append(out, item{Codename: l.ItemCodename, Count: l.Count})
	}
	return out
}

func dropOf(rule *quest.MonsterDropRule) *drop {
	if rule == nil {
		return nil
	}
	return &drop{Item: rule.ItemCodename, Monsters: rule.MonsterCodenames, Any: rule.AnyMonster, Chance: rule.ChancePercent}
}

/*
================
objectivesOf

A quest's objectives as one list: its parallel missions, its stages, or
its one objective.
================
*/
func objectivesOf(d *quest.Definition) []objective {
	var out []objective
	switch {
	case len(d.Objectives) > 0:
		for _, m := range d.Objectives {
			out = append(out, objective{Kind: int(m.Objective), Kill: m.KillMonsterCodenames, KillCount: m.KillCount,
				KillRanks: m.KillRanks, Collect: m.CollectItemCodename, CollectCount: m.CollectCount,
				Drop: dropOf(m.MonsterDrop), HandOver: m.HandOverNpcCodename})
		}
	case len(d.Stages) > 0:
		for _, s := range d.Stages {
			out = append(out, objective{Kind: int(s.Objective), Kill: s.KillMonsterCodenames, KillCount: s.KillCount,
				Collect: s.CollectItemCodename, CollectCount: s.CollectCount, Start: s.StartNpcCodename, End: s.EndNpcCodename,
				Wear: s.EquippedItem})
		}
	default:
		out = append(out, objective{Kind: int(d.Objective), Kill: d.KillMonsterCodenames, KillCount: d.KillCount,
			KillRanks: d.KillRanks, Collect: d.CollectItemCodename, CollectCount: d.CollectCount, Drop: dropOf(d.MonsterDrop)})
	}
	return out
}

func main() {
	textdata := flag.String("textdata", "", "the server game-data textdata folder")
	outPath := flag.String("out", "", "where to write the JSON (default stdout)")
	flag.Parse()
	if *textdata == "" {
		fmt.Fprintln(os.Stderr, "usage: sro-questdump -textdata <dir> [-out <file>]")
		os.Exit(2)
	}
	defs, err := quest.LoadDefinitions(quest.NewCatalog(*textdata), enterworld.NewTextdataItems(*textdata))
	if err != nil {
		fmt.Fprintln(os.Stderr, "sro-questdump:", err)
		os.Exit(2)
	}
	out := []entry{}
	for _, d := range defs.All() {
		e := entry{ID: d.RefID, Codename: d.Codename, Level: d.Level, MinLevel: d.MinLevel, Country: d.CountryByte,
			Kind: d.KindByte, Start: d.StartNpcCodename, End: d.EndNpcCodename, Delivery: d.DeliveryNpcCodename,
			HandOver: d.HandOverNpcCodename, Objectives: objectivesOf(d), Staged: len(d.Stages) > 0,
			Exp: d.RewardExp, SP: d.RewardSkillExp, Gold: d.RewardGold, Items: items(d.RewardItems),
			SelectionCount: d.RewardSelectionCount, Requires: d.RequiredQuests, RequiresAny: d.RequiredAnyQuests,
			RequiresActive: d.RequiredActiveQuests, Unavailable: d.AcceptanceUnavailable, Repeatable: d.Repeatable,
			MaxCompletions: d.MaxCompletions}
		for _, c := range d.RewardChoices {
			e.Choices = append(e.Choices, items(c.Items))
		}
		out = append(out, e)
	}
	data, err := json.Marshal(out)
	if err != nil {
		fmt.Fprintln(os.Stderr, "sro-questdump:", err)
		os.Exit(2)
	}
	if *outPath == "" {
		_, _ = os.Stdout.Write(data)
		return
	}
	if err := os.WriteFile(*outPath, data, 0o644); err != nil {
		fmt.Fprintln(os.Stderr, "sro-questdump:", err)
		os.Exit(2)
	}
	fmt.Fprintf(os.Stderr, "sro-questdump: %d live quests\n", len(out))
}
