/*
===========================================================================

vsropetrow.go - the attack pet's hunger column on a VSRO base

===========================================================================
*/
package enterworld

import "os"

/*
================
satietyMinutesColumn

An attack pet's hunger column: 113 in the v1.150 table.

LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1): the VSRO 1.188 row, with the
resistance columns the build inserts, is 110 wide and keeps it at 103, the
only column there that is 5 on every attack pet's row (1,260 of them) and 0
on every other companion's. Read at 113 the whole row was refused, and no
attack pet bought in the Item Mall could be summoned.
================
*/
func satietyMinutesColumn(fields []string) int {
	const native, vsroWidth, vsro = 113, 110, 103
	if len(fields) == vsroWidth && os.Getenv("SRO_VSRO_BASE") == "1" {
		return vsro
	}
	return native
}
