/*
===========================================================================

characterkey_test.go - keys round-trip, tolerate typing, keep roles apart

===========================================================================
*/
package characterkey

import (
	"strings"
	"testing"
)

/*
================
TestNewKeyParsesBackToItsRoleAndHash
================
*/
func TestNewKeyParsesBackToItsRoleAndHash(t *testing.T) {
	for _, role := range []Role{RoleControl, RoleView} {
		text, hash, err := New(role)
		if err != nil {
			t.Fatal(err)
		}
		typed := " " + strings.ToLower(strings.ReplaceAll(text, "-", " ")) + " "
		for _, input := range []string{text, typed, strings.ReplaceAll(text, "-", "")} {
			gotRole, gotHash, err := Parse(input)
			if err != nil || gotRole != role || gotHash != hash {
				t.Fatalf("Parse(%q) = %q, %v; want role %q and the issued hash", input, gotRole, err, role)
			}
		}
		if !Match(hash, hash) || Match("", "") {
			t.Fatal("Match must accept the stored hash and never an empty slot")
		}
	}
}

/*
================
TestDigitLookalikesReadAsDigits
================
*/
func TestDigitLookalikesReadAsDigits(t *testing.T) {
	const canonical = "SROV-01000-00000-00000-00000-00000-0"
	_, want, err := Parse(canonical)
	if err != nil {
		t.Fatal(err)
	}
	_, got, err := Parse("SROV-oIooo-OOOOO-OOOOO-OOOOO-OOOOO-O")
	if err != nil || got != want {
		t.Fatalf("look-alike letters must read as digits: %v", err)
	}
	_, other, err := Parse(strings.Replace(canonical, "SROV", "SROC", 1))
	if err != nil || other == want {
		t.Fatalf("the same secret under another role must hash differently: %v", err)
	}
}

/*
================
TestParseRefusesOtherText
================
*/
func TestParseRefusesOtherText(t *testing.T) {
	for _, input := range []string{"", "password", "SROX-00000-00000-00000-00000-00000-0",
		"SROV-00000", "SROV-UUUUU-00000-00000-00000-00000-0", strings.Repeat("SROV", 100)} {
		if _, _, err := Parse(input); err == nil {
			t.Fatalf("Parse(%q) accepted", input)
		}
	}
	if _, _, err := New("admin"); err == nil {
		t.Fatal("an unknown role must not mint a key")
	}
}
