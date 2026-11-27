/*
===========================================================================

itemtransfer_test.go - SRO_NO_ITEM_TRANSFER refuses every hand-over

With the switch on, a trade request, a stall, a guild warehouse move and
a drop on the ground are refused, while NPC shop moves and the account
storage pass the gate; with it off the gate refuses nothing.

===========================================================================
*/

package action

import (
	"bytes"
	"testing"

	"opensro.online/server/internal/game/enterworld"
	"opensro.online/server/internal/game/item/wire"
	"opensro.online/server/internal/game/tunables"
)

/*
================
itemTransferSwitch

Installs settings with SRO_NO_ITEM_TRANSFER at value for the test.
================
*/
func itemTransferSwitch(t *testing.T, value string) {
	t.Helper()
	settings, err := tunables.Parse(func(env string) string {
		if env == "SRO_NO_ITEM_TRANSFER" {
			return value
		}
		return ""
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(tunables.Swap(settings))
}

/*
================
TestItemTransferMovesRefused

The trade window's, the guild warehouse's and the ground's movement
types are refused while the switch is on; shops, the account storage,
pets and pickups are not, and nothing is with the switch off.
================
*/
func TestItemTransferMovesRefused(t *testing.T) {
	refused := []uint8{
		wire.MoveTypeExchangePut, wire.MoveTypeExchangeTake, wire.MoveTypeExchangeGold,
		wire.MoveTypeGroundDrop, wire.MoveTypeGoldDrop, wire.MoveTypeCosDrop,
		wire.MoveTypeGuildStorage, wire.MoveTypeGuildStorageDeposit, wire.MoveTypeGuildStorageWithdraw,
		wire.MoveTypeGuildStorageGoldDeposit, wire.MoveTypeGuildStorageGoldWithdraw,
	}
	kept := []uint8{
		wire.MoveTypeInventory, wire.MoveTypePickup, wire.MoveTypeShopBuy, wire.MoveTypeShopSell,
		wire.MoveTypeCosShopSell, wire.MoveTypeStorage, wire.MoveTypeStorageDeposit, wire.MoveTypeStorageWithdraw,
		wire.MoveTypeStorageGoldDeposit, wire.MoveTypeStorageGoldWithdraw, wire.MoveTypeCosToPlayer,
		wire.MoveTypePlayerToCos,
	}
	itemTransferSwitch(t, "0")
	for _, move := range append(append([]uint8{}, refused...), kept...) {
		if transferMoveRefused(move) {
			t.Fatalf("switch off: type 0x%02X refused", move)
		}
	}
	itemTransferSwitch(t, "1")
	for _, move := range refused {
		if !transferMoveRefused(move) {
			t.Fatalf("switch on: type 0x%02X passed", move)
		}
	}
	for _, move := range kept {
		if transferMoveRefused(move) {
			t.Fatalf("switch on: type 0x%02X refused", move)
		}
	}
	// A drop reaches the gate before anything else: "You cannot move items
	// or trade at the moment."
	drop := (&Runtime{}).HandleItemMove(testDivision, nil, []byte{wire.MoveTypeGroundDrop, 13, 1, 0})
	want := failureResult(wire.ErrCodeStorageOperationBlocked)
	if len(drop.Frames) != 1 || !bytes.Equal(drop.Frames[0].Payload, want.Frames[0].Payload) {
		t.Fatalf("drop answered %+v", drop.Frames)
	}
}

/*
================
TestItemTransferTradeAndStallRefused

A trade request is answered "cannot trade" and a stall "market closed"
while the switch is on; the partner is never asked.
================
*/
func TestItemTransferTradeAndStallRefused(t *testing.T) {
	itemTransferSwitch(t, "1")
	rt, a, b, pushed := exchangeFixture(t)
	answer := rt.HandleExchangeRequest(testDivision, a, wire.NewWriter(4).U32(enterworld.ObjectIDForCharacter(b)).Payload())
	if len(answer.Frames) != 1 || !bytes.Equal(answer.Frames[0].Payload, wire.EncodeExchangeResult(wire.ExchangeErrCannotTrade)) {
		t.Fatalf("trade answered %+v", answer.Frames)
	}
	if len(pushed[b.Name]) != 0 {
		t.Fatalf("the partner was asked: %+v", pushed[b.Name])
	}
	srt, host, _, _ := stallFixture(t)
	stallAnswered := srt.HandleStallCreate(testDivision, host, wire.NewWriter(8).WStr("shop").Payload())
	if len(stallAnswered.Frames) != 1 ||
		!bytes.Equal(stallAnswered.Frames[0].Payload, wire.EncodeStallResult(wire.StallErrMarketClosed)) {
		t.Fatalf("stall answered %+v", stallAnswered.Frames)
	}
}
