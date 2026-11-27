/*
===========================================================================

skilldata_vsro_test.go - the tomb skill overlay on a VSRO base

LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1). The Qin-Shi tomb overlay
maps its skills into v1.150's free skill IDs, which a VSRO base already
fills with its own skills: MSKILL_TQ_SNAKEDEMON_CLON2_ATTACK06 took 10625,
SKILL_EU_WAND_WARLOCK_BASE_01's ID, and European character creation then
refused to seed a level-94 row. On a VSRO base the shipped row wins; off,
the overlay merges exactly as before.

===========================================================================
*/
package enterworld

import (
	"os"
	"path/filepath"
	"testing"

	"opensro.online/server/internal/game/world/monster"
)

const (
	warlockBaseID       = "10625"
	warlockBaseCodename = "SKILL_EU_WAND_WARLOCK_BASE_01"
	tombSnakeCodename   = "MSKILL_TQ_SNAKEDEMON_CLON2_ATTACK06"
)

/*
================
warlockSkillDir

A skilldata projection shipping only the VSRO Warlock base skill: a
level-1, 0-SP ladder root at ID 10625.
================
*/
func warlockSkillDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "skilldata.txt"), []byte("shard_a.txt\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	row := syntheticSkillRow(map[int]string{1: warlockBaseID, 2: "674", 3: warlockBaseCodename, 7: "1", 9: "0", 46: "0"})
	if err := os.WriteFile(filepath.Join(dir, "shard_a.txt"), []byte(row+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

/*
================
freeTombSkill

A tomb overlay codename whose ID the Warlock-only table leaves free.
================
*/
func freeTombSkill(t *testing.T) string {
	t.Helper()
	for _, fields := range monster.SplitTabbedText(qinshiTombSkillDataTSV) {
		if len(fields) > skilldataColCodename && fields[skilldataColID] != warlockBaseID {
			return fields[skilldataColCodename]
		}
	}
	t.Fatal("the tomb overlay has no row outside ID 10625")
	return ""
}

/*
================
TestTombOverlayKeepsTheVSROSkills
================
*/
func TestTombOverlayKeepsTheVSROSkills(t *testing.T) {
	t.Setenv("SRO_VSRO_BASE", "1")
	skills := NewTextdataSkillsWithTomb(warlockSkillDir(t), true)
	if err := skills.Load(); err != nil {
		t.Fatalf("Load: %v", err)
	}
	row, ok := skills.SkillByCodename(warlockBaseCodename)
	// DefaultSkillRows' seed rule: a level-1, 0-SP row that is no chain sub-row.
	if !ok || row.Codename != warlockBaseCodename || row.Level != 1 || row.SPCost != 0 || row.ChainSub {
		t.Fatalf("%s = %+v (ok %v), want the shipped level-1 0-SP ladder root", warlockBaseCodename, row, ok)
	}
	if _, ok := skills.SkillByCodename(tombSnakeCodename); ok {
		t.Fatalf("%s replaced or duplicated the shipped ID 10625", tombSnakeCodename)
	}
	if free := freeTombSkill(t); free != "" {
		if _, ok := skills.SkillByCodename(free); !ok {
			t.Fatalf("tomb skill %s at a free ID did not merge", free)
		}
	}
}

/*
================
TestTombOverlayMergesAsBeforeOffVSRO
================
*/
func TestTombOverlayMergesAsBeforeOffVSRO(t *testing.T) {
	t.Setenv("SRO_VSRO_BASE", "")
	skills := NewTextdataSkillsWithTomb(warlockSkillDir(t), true)
	if err := skills.Load(); err != nil {
		t.Fatalf("Load: %v", err)
	}
	row, ok := skills.SkillByCodename(tombSnakeCodename)
	if !ok || row.ID != 10625 {
		t.Fatalf("%s = %+v (ok %v), want the overlay row at 10625 as before", tombSnakeCodename, row, ok)
	}
}
