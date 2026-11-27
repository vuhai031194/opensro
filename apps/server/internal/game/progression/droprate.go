/*
===========================================================================

droprate.go - a drop-only rate outside the beta growth (port-only, not native)

The beta growth (growth.go) raises drops together with EXP, skill EXP and
gold. SRO_DROP_RATE raises the drops alone: a kill makes every drop
DropRate times over, exactly as the beta's drop passes do (action
runtime DropPassRate), while every other grant stays native. Owner,
2026-11-27: "tôi muốn tỉ lệ rơi gấp 5 hiện tại" (five times the drops on
the shard). Unset, invalid or 1 is native. While the beta growth is on,
its own SRO_BETA_DROP_RATE decides and this one is not read.

===========================================================================
*/
package progression

import (
	"os"
	"strings"
)

// EnvDropRate sets the drop-only rate (1..maxBetaDropRate).
const EnvDropRate = "SRO_DROP_RATE"

/*
================
DropRateFromEnv

The drop-only rate the operator set, 1 (native) when unset or invalid.
================
*/
func DropRateFromEnv() int {
	text := strings.TrimSpace(os.Getenv(EnvDropRate))
	if text == "" {
		return 1
	}
	n, err := ParseBetaGrowthSetting(EnvDropRate, text)
	if err != nil {
		return 1
	}
	return int(n)
}
