/*
===========================================================================

itemtransfer.go - no item or gold changes hands between players

Port-only, not native (owner, 2026-11-27: "Chặn mọi tính năng chuyển đồ
giữa các người chơi, kể cả ném đồ ra bên ngoài cũng ko cho, chỉ có thể
bán vào shop"). With the live tunable SRO_NO_ITEM_TRANSFER at 1 the
server refuses every road an item or gold takes from one player to
another:

  - the trade window: its request (exchange.go) and the item and gold
    moves into it (0x706D types 0x04, 0x05, 0x0D);
  - stalls: opening one, and buying from one in person or through the
    stall network (stall.go, stall_network.go);
  - the guild warehouse: its NPC row (npcaction.go, mask 0x4000), its
    claim (npcguildstorage.go) and its moves (types 0x1D..0x21);
  - the ground: dropping an item or gold (types 0x07, 0x0A) and a
    companion's drop (0x12), which another player may pick up.

NPC shops (buy, sell, buyback), the account storage, pets and pickups
stay as they are. At 0 every path is native. The switch is read at each
request, so the staff console turns it on or off without a restart.

===========================================================================
*/

package action

import (
	"opensro.online/server/internal/game/item/wire"
	"opensro.online/server/internal/game/tunables"
)

/*
================
itemTransferBlocked

Whether the shard refuses item and gold transfers between players now.
================
*/
func itemTransferBlocked() bool {
	return tunables.Current().Int(tunables.NoItemTransfer) == 1
}

/*
================
transferMoveRefused

Whether a 0x706D movement type carries an item or gold to another player
(the trade window, the guild warehouse) or to the ground, while the
switch is on.
================
*/
func transferMoveRefused(moveType uint8) bool {
	if !itemTransferBlocked() {
		return false
	}
	switch moveType {
	case wire.MoveTypeExchangePut, wire.MoveTypeExchangeTake, wire.MoveTypeExchangeGold,
		wire.MoveTypeGroundDrop, wire.MoveTypeGoldDrop, wire.MoveTypeCosDrop,
		wire.MoveTypeGuildStorage, wire.MoveTypeGuildStorageDeposit, wire.MoveTypeGuildStorageWithdraw,
		wire.MoveTypeGuildStorageGoldDeposit, wire.MoveTypeGuildStorageGoldWithdraw:
		return true
	}
	return false
}
