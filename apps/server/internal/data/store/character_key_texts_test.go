/*
===========================================================================

character_key_texts_test.go - the sealed copies of issued keys

===========================================================================
*/
package store

import (
	"os"
	"path/filepath"
	"testing"
)

/*
================
openKeyTextStore
================
*/
func openKeyTextStore(t *testing.T, dir string) *Store {
	t.Helper()
	s, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

/*
================
TestAKeyTextIsReadBackOnlyForTheSlotItWasSealedFor
================
*/
func TestAKeyTextIsReadBackOnlyForTheSlotItWasSealedFor(t *testing.T) {
	dir := t.TempDir()
	s := openKeyTextStore(t, dir)
	slot := CharacterKeySlot{Division: "d1", CharID: 7, Role: "view", Hash: "hash-1"}
	if err := s.SetCharacterKeyText(slot, "SROV-AAAAA"); err != nil {
		t.Fatal(err)
	}
	s.Close()

	s = openKeyTextStore(t, dir)
	defer s.Close()
	if text, ok, err := s.CharacterKeyText(slot); err != nil || !ok || text != "SROV-AAAAA" {
		t.Fatalf("after a reopen: %q, %v, %v", text, ok, err)
	}
	for name, other := range map[string]CharacterKeySlot{
		"a replaced key":    {Division: "d1", CharID: 7, Role: "view", Hash: "hash-2"},
		"the other role":    {Division: "d1", CharID: 7, Role: "control", Hash: "hash-1"},
		"another character": {Division: "d1", CharID: 8, Role: "view", Hash: "hash-1"},
	} {
		if text, ok, err := s.CharacterKeyText(other); err != nil || ok || text != "" {
			t.Fatalf("%s: %q, %v, %v", name, text, ok, err)
		}
	}

	if err := s.SetCharacterKeyText(slot, ""); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := s.CharacterKeyText(slot); err != nil || ok {
		t.Fatalf("a removed text is still read: %v, %v", ok, err)
	}
}

/*
================
TestAKeyTextNeedsTheSealFile

The database alone does not give a key away: without the seal file beside
it the copy reads as never stored.
================
*/
func TestAKeyTextNeedsTheSealFile(t *testing.T) {
	dir := t.TempDir()
	s := openKeyTextStore(t, dir)
	slot := CharacterKeySlot{Division: "d1", CharID: 7, Role: "control", Hash: "hash-1"}
	if err := s.SetCharacterKeyText(slot, "SROC-SECRET"); err != nil {
		t.Fatal(err)
	}
	s.Close()
	if err := os.Remove(filepath.Join(dir, keySealFileName)); err != nil {
		t.Fatalf("the seal file: %v", err)
	}
	s = openKeyTextStore(t, dir)
	defer s.Close()
	if text, ok, err := s.CharacterKeyText(slot); err != nil || ok || text != "" {
		t.Fatalf("without the seal file: %q, %v, %v", text, ok, err)
	}
}
