/*
===========================================================================

price_column.go - where a refpricepolicyofitem row keeps its amount

LOCAL VSRO PATCH (vsro-local, SRO_VSRO_BASE=1): a VSRO 1.188 price row
carries PreviousCost (always 0) at column 4 and Cost at column 5, where
v1.150's Cost is column 4 (scripts/mall_tables.py MALL_PRICE_AMOUNT).
Read at column 4, VSRO data priced every package at 0: the NPC shops
blocked all of them (every Blacksmith and Protector stood empty) and the
Item Mall sold everything for nothing. The port's own authored rows
(mallextra.go, test fixtures) keep v1.150's 13-column layout, so the
column is chosen per row: 14 columns or more is the VSRO layout.

===========================================================================
*/
package commerce

import "os"

/*
================
priceAmountColumn
================
*/
func priceAmountColumn(row []string) int {
	if len(row) >= vsroPriceColumns && os.Getenv("SRO_VSRO_BASE") == "1" {
		return 5
	}
	return 4
}

// vsroPriceColumns is a VSRO 1.188 price row's width; v1.150's is 13.
const vsroPriceColumns = 14
