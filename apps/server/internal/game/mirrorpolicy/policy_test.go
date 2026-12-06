/*
===========================================================================

policy_test.go - panels pass, the body waits, private stays private

===========================================================================
*/
package mirrorpolicy

import (
	"encoding/json"
	"strings"
	"testing"

	"opensro.online/server/internal/game/enterworld"
	"opensro.online/server/internal/game/item/wire"
	"opensro.online/server/internal/game/social/chat"
	"opensro.online/server/internal/game/world/simulation"
	"opensro.online/server/internal/transport"
)

/*
================
TestPanelsPassAndTheBodyWaitsForTheControls
================
*/
func TestPanelsPassAndTheBodyWaitsForTheControls(t *testing.T) {
	cases := []struct {
		name           string
		frame          transport.Frame
		running, taken bool
	}{
		{"item move", transport.Frame{Opcode: wire.OpItemMoveRequest, Payload: []byte{0}}, true, true},
		{"chat", transport.Frame{Opcode: chat.OpChatRequest}, true, true},
		{"walk", transport.Frame{Opcode: simulation.OpClientMovementRequest}, false, true},
		{"predicted walk", transport.Frame{Opcode: transport.OpPredictedMove}, false, true},
		{"attack", transport.Frame{Opcode: wire.OpTargetInteract}, false, true},
		{"logout", transport.Frame{Opcode: opDepartureRequest}, false, false},
		{"load signal", transport.Frame{Opcode: enterworld.OpcodeGameReady}, false, false},
		{"friend answer", transport.Frame{Opcode: enterworld.OpcodeGameReady, Payload: make([]byte, 9)}, true, true},
		{"reset ack", transport.Frame{Opcode: enterworld.OpcodeResetClientAck}, false, false},
		{"transport control", transport.Frame{Opcode: transport.OpStructuredSidecar}, false, false},
	}
	for _, test := range cases {
		if got := (Policy{}).Forward(test.frame, false); got != test.running {
			t.Errorf("%s while the other client plays: %v, want %v", test.name, got, test.running)
		}
		if got := (Policy{}).Forward(test.frame, true); got != test.taken {
			t.Errorf("%s with the controls taken: %v, want %v", test.name, got, test.taken)
		}
	}
}

/*
================
TestPrivateChatIsPrivate
================
*/
func TestPrivateChatIsPrivate(t *testing.T) {
	line := func(kind uint8) transport.Frame {
		return transport.Frame{Opcode: chat.OpChatBroadcast, Payload: []byte{kind}}
	}
	for kind, private := range map[uint8]bool{
		chat.ChatTypeAll: false, chat.ChatTypeGM: false, chat.ChatTypeGlobal: false, chat.ChatTypeStall: false,
		chat.ChatTypeWhisper: true, chat.ChatTypeParty: true, chat.ChatTypeGuild: true, chat.ChatTypeUnion: true,
	} {
		if got := (Policy{}).Private(line(kind)); got != private {
			t.Errorf("chat type %d private = %v", kind, got)
		}
	}
}

/*
================
TestOnlyAKeyBarredFromSilkIsRefusedTheMall
================
*/
func TestOnlyAKeyBarredFromSilkIsRefusedTheMall(t *testing.T) {
	buy := transport.Frame{Opcode: wire.OpItemMoveRequest, Payload: []byte{wire.MoveTypeMallBuy}}
	barred := transport.Grant{Role: transport.GrantControl, NoSilk: true}
	if refusal := (Policy{}).Refusal(barred, buy); len(refusal) != 1 || refusal[0].Opcode != wire.OpItemMoveResponse {
		t.Fatalf("a barred key bought: %v", refusal)
	}
	for _, grant := range []transport.Grant{{}, {Role: transport.GrantControl}} {
		if refusal := (Policy{}).Refusal(grant, buy); refusal != nil {
			t.Fatalf("grant %+v was refused", grant)
		}
	}
	move := transport.Frame{Opcode: wire.OpItemMoveRequest, Payload: []byte{0}}
	if refusal := (Policy{}).Refusal(barred, move); refusal != nil {
		t.Fatal("a barred key must still move items")
	}
}

/*
================
TestViewersSeeTheGoodsAndNotTheSilk

A co-operator is the account's own sign-in or its control key: it sees a
purchase whole, so its own purchase settles on it (play, 2026-12-06). A
viewer sees the goods alone.
================
*/
func TestViewersSeeTheGoodsAndNotTheSilk(t *testing.T) {
	viewer := transport.Grant{Role: transport.GrantView}
	cooperators := []transport.Grant{{}, {Role: transport.GrantControl}, {Role: transport.GrantControl, NoSilk: true}}
	shop := transport.Frame{Opcode: opShopInventory, Payload: []byte(`{"items":[]}`)}
	for _, grant := range append(cooperators, viewer) {
		if shown, ok := (Policy{}).Delivery(grant, shop); !ok || shown.Opcode != opShopInventory {
			t.Fatalf("a shop's goods to %+v: %v %v", grant, shown, ok)
		}
	}
	mall := transport.Frame{Opcode: opMallCatalog,
		Payload: []byte(`{"version":1,"silk":4321,"offers":[{"silk":20}],"items":[{"slot":13,"refObjId":3630,"body":[1,2]}]}`)}
	shown, ok := (Policy{}).Delivery(viewer, mall)
	if !ok || shown.Opcode != opShopInventory || strings.Contains(string(shown.Payload), "silk") {
		t.Fatalf("a mall delivery: %v %s", ok, shown.Payload)
	}
	var goods shopDelivery
	if err := json.Unmarshal(shown.Payload, &goods); err != nil || len(goods.Items) != 1 ||
		!strings.Contains(string(goods.Items[0]), "3630") {
		t.Fatalf("goods %s: %v", shown.Payload, err)
	}
	for _, grant := range cooperators {
		if whole, ok := (Policy{}).Delivery(grant, mall); !ok || whole.Opcode != opMallCatalog ||
			string(whole.Payload) != string(mall.Payload) {
			t.Fatalf("a co-operator %+v was shown %v %s", grant, ok, whole.Payload)
		}
	}
	for _, grant := range append(cooperators, viewer) {
		for _, hidden := range []transport.Frame{
			{Opcode: opMallCatalog, Payload: []byte(`{"version":1,"silk":4321,"offers":[]}`)},
			{Opcode: 17, Payload: []byte(`{"silk":4321}`)},
		} {
			if _, ok := (Policy{}).Delivery(grant, hidden); ok {
				t.Errorf("frame %d was shown to %+v", hidden.Opcode, grant)
			}
		}
	}
}
