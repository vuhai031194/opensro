/*
===========================================================================

policy.go - what a co-operator may do and what a viewer may see

Package mirrorpolicy is the game's reading of a shared character
(transport/mirror.go; port-only, not native, SRO_CHARACTER_KEYS).

A co-operator uses every panel while the other client plays: items, shops,
storage, skills, quests, chat and the rest. Moving and fighting would
fight that client for the body, so they pass only when the co-operator may
move (transport/mirror.go decides from who holds the controls). Leaving
the game and the client's own load
acknowledgements never pass: they belong to the playing client.

A viewer sees public chat only, unless the owner shares the private kind.
A control key the owner has barred from silk cannot buy in the Item Mall.

Everyone sharing the character sees what it buys arrive in the bag. The
Item Mall's delivery also carries the account's silk: a co-operator (the
account's own sign-in or its control key) is shown it whole, so a purchase
it made settles; a viewer gets its goods alone, as a shop's. A
co-operator's catalogue is answered to it alone (action itemmall.go).

===========================================================================
*/
package mirrorpolicy

import (
	"encoding/json"

	"opensro.online/server/internal/game/enterworld"
	"opensro.online/server/internal/game/item/wire"
	"opensro.online/server/internal/game/progression"
	"opensro.online/server/internal/game/quest"
	"opensro.online/server/internal/game/social/chat"
	"opensro.online/server/internal/game/social/community"
	"opensro.online/server/internal/game/world/simulation"
	"opensro.online/server/internal/transport"
)

// Requests their lanes keep unexported, by their wire values.
const (
	opFortressReturn        uint16 = 0x7025
	opDepartureRequest      uint16 = 0x70B7
	opReturnCancel          uint16 = 0x72DD
	opDepartureCancel       uint16 = 0x731F
	opBerserk               uint16 = 0x7341
	opPortal                uint16 = 0x7495
	opCosCancel             uint16 = 0x756C
	lastTransportControlOpc uint16 = 0x00FF
)

// The goods of a purchase, sent before its receipt (game/action commerce.go
// opShopInventory, itemmall.go opMallCatalog).
const (
	opShopInventory uint16 = 12
	opMallCatalog   uint16 = 15
)

// shopDelivery is opShopInventory's payload for a purchase at no shop.
type shopDelivery struct {
	Version  int               `json:"version"`
	Npc      uint32            `json:"npc"`
	Tab      uint8             `json:"tab"`
	Slot     uint8             `json:"slot"`
	Quantity uint16            `json:"quantity"`
	Items    []json.RawMessage `json:"items"`
}

// Policy implements transport.MirrorPolicy.
type Policy struct{}

/*
================
Forward
================
*/
func (Policy) Forward(f transport.Frame, mayMove bool) bool {
	switch f.Opcode {
	case enterworld.OpcodeResetClientAck, enterworld.OpcodeEventGuideAck,
		opDepartureRequest, opDepartureCancel, progression.OpDevGrantExp:
		return false
	case enterworld.OpcodeGameReady:
		// The same value carries the friend prompt's answer, which has a
		// body; the empty one is the client's load signal.
		return len(f.Payload) > 0
	case transport.OpPredictedMove, simulation.OpClientMovementRequest, simulation.OpMotionStateRequest,
		wire.OpTargetInteract, wire.OpObjectSelectRequest, wire.OpTargetReleaseRequest,
		wire.OpCosCommandRequest, wire.OpCosRideRequest, wire.OpLocalRebirthRequest, quest.OpQuestGatherCancel,
		opFortressReturn, opReturnCancel, opBerserk, opPortal, opCosCancel:
		return mayMove
	}
	return f.Opcode > lastTransportControlOpc
}

/*
================
Private
================
*/
func (Policy) Private(f transport.Frame) bool {
	switch f.Opcode {
	case community.OpLetterListAnswer, community.OpLetterReadBodyAnswer:
		return true
	case chat.OpChatBroadcast:
		if len(f.Payload) == 0 {
			return true
		}
		switch f.Payload[0] {
		case chat.ChatTypeWhisper, chat.ChatTypeParty, chat.ChatTypeGuild, chat.ChatTypeUnion:
			return true
		}
	}
	return false
}

/*
================
Delivery

A catalogue without goods answers the playing client's own request and is
shown to nobody.
================
*/
func (Policy) Delivery(g transport.Grant, f transport.Frame) (transport.Frame, bool) {
	switch f.Opcode {
	case opShopInventory:
		return f, true
	case opMallCatalog:
		var bought struct {
			Items []json.RawMessage `json:"items"`
		}
		if json.Unmarshal(f.Payload, &bought) != nil || len(bought.Items) == 0 {
			return transport.Frame{}, false
		}
		if g.Role != transport.GrantView {
			return f, true
		}
		payload, err := json.Marshal(shopDelivery{Version: 1, Items: bought.Items})
		return transport.Frame{Opcode: opShopInventory, Payload: payload}, err == nil
	}
	return transport.Frame{}, false
}

/*
================
Refusal

The native Item Mall refusal, so the buyer's client settles its request.
================
*/
func (Policy) Refusal(g transport.Grant, f transport.Frame) []transport.Frame {
	if g.Role != transport.GrantControl || !g.NoSilk || f.Opcode != wire.OpItemMoveRequest ||
		len(f.Payload) == 0 || f.Payload[0] != wire.MoveTypeMallBuy {
		return nil
	}
	return []transport.Frame{{
		Opcode:  wire.OpItemMoveResponse,
		Payload: wire.EncodeItemMoveError(wire.ErrCodeMallInsufficientCurrency),
	}}
}
