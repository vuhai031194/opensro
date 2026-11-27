/*
===========================================================================

droprate_test.go - the drop-only rate's setting (droprate.go)

Unset and every invalid value are native (1); a valid value is the rate.

===========================================================================
*/
package progression

import "testing"

/*
================
TestDropRateFromEnv
================
*/
func TestDropRateFromEnv(t *testing.T) {
	cases := []struct {
		raw  string
		want int
	}{
		{"", 1},
		{"5", 5},
		{" 5 ", 5},
		{"1", 1},
		{"0", 1},
		{"-3", 1},
		{"abc", 1},
		{"101", 1},
		{"100", 100},
	}
	for _, c := range cases {
		t.Setenv(EnvDropRate, c.raw)
		if got := DropRateFromEnv(); got != c.want {
			t.Fatalf("%s=%q: rate %d, want %d", EnvDropRate, c.raw, got, c.want)
		}
	}
}
