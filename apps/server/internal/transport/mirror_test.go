/*
===========================================================================

mirror_test.go - followers see the playing session and act only as allowed

===========================================================================
*/
package transport

import (
	"slices"
	"sync"
	"testing"
)

const (
	mirrorDivision = "global-official"
	mirrorName     = "alpha"
	// The test policy's requests and frames.
	mirrorPanelRequest   uint16 = 0x7100 // a co-operator may always make it
	mirrorControlRequest uint16 = 0x7200 // only with the controls taken
	mirrorSpendRequest   uint16 = 0x7300 // refused to a key without silk
	mirrorSpendRefusal   uint16 = 0xB300
	mirrorWorldFrame     uint16 = 0x30D7
	mirrorPrivateFrame   uint16 = 0x3667
	// Control frames of the game: goods, shown as another frame, and none.
	mirrorGoodsFrame  uint16 = 15
	mirrorGoodsShown  uint16 = 12
	mirrorWalletFrame uint16 = 17
	// A question the game answers to the co-operator that asked it.
	mirrorQuestion uint16 = 18
)

type testMirrorPolicy struct{}

func (testMirrorPolicy) Forward(f Frame, mayMove bool) bool {
	return f.Opcode == mirrorPanelRequest || f.Opcode == mirrorSpendRequest || mayMove && f.Opcode == mirrorControlRequest
}

func (testMirrorPolicy) Private(f Frame) bool { return f.Opcode == mirrorPrivateFrame }

func (testMirrorPolicy) Delivery(g Grant, f Frame) (Frame, bool) {
	if f.Opcode != mirrorGoodsFrame {
		return Frame{}, false
	}
	if g.Role != GrantView {
		return f, true
	}
	return Frame{Opcode: mirrorGoodsShown, Payload: f.Payload}, true
}

func (testMirrorPolicy) Refusal(g Grant, f Frame) []Frame {
	if g.NoSilk && f.Opcode == mirrorSpendRequest {
		return []Frame{{Opcode: mirrorSpendRefusal, Payload: []byte{2}}}
	}
	return nil
}

// mirrorFixture is a hub with a handler that records who each request ran as.
type mirrorFixture struct {
	t   *testing.T
	hub *Hub
	mu  sync.Mutex
	ran []uint64
}

/*
================
newMirrorFixture
================
*/
func newMirrorFixture(t *testing.T) *mirrorFixture {
	t.Helper()
	cfg := testCfg()
	cfg.Mirror = testMirrorPolicy{}
	fixture := &mirrorFixture{t: t, hub: newHub(cfg)}
	for _, opcode := range []uint16{mirrorPanelRequest, mirrorControlRequest, mirrorSpendRequest} {
		fixture.hub.Handle(opcode, func(s *Session, _ uint16, _ []byte) {
			fixture.mu.Lock()
			fixture.ran = append(fixture.ran, s.ID)
			fixture.mu.Unlock()
		})
	}
	t.Cleanup(func() {
		for _, session := range fixture.hub.Sessions() {
			fixture.hub.closeSession(session, nil)
		}
	})
	return fixture
}

/*
================
session

An attached session of the account; bound to the character when it plays.
================
*/
func (fixture *mirrorFixture) session(account string, grant Grant, plays bool) (*Session, *fakeConn) {
	fixture.t.Helper()
	s, err := fixture.hub.createSession()
	if err != nil {
		fixture.t.Fatal(err)
	}
	if !s.BindAdmissionIdentity(account, mirrorDivision) || !s.bindGrant(grant) {
		fixture.t.Fatal("identity refused")
	}
	conn := newFakeConn(false)
	if err := s.attach(conn, false, 0); err != nil {
		fixture.t.Fatal(err)
	}
	if plays {
		s.BindCharacter(mirrorDivision, mirrorName, 1)
	}
	return s, conn
}

/*
================
ranAs
================
*/
func (fixture *mirrorFixture) ranAs() []uint64 {
	fixture.mu.Lock()
	defer fixture.mu.Unlock()
	return slices.Clone(fixture.ran)
}

/*
================
opcodes
================
*/
func opcodes(conn *fakeConn) []uint16 {
	conn.mu.Lock()
	defer conn.mu.Unlock()
	out := make([]uint16, 0, len(conn.wrote))
	for _, f := range conn.wrote {
		out = append(out, f.Opcode)
	}
	return out
}

/*
================
expectFrame
================
*/
func expectFrame(t *testing.T, conn *fakeConn, opcode uint16) {
	t.Helper()
	waitUntil(t, "a frame", func() bool { return slices.Contains(opcodes(conn), opcode) })
}

/*
================
follow
================
*/
func (fixture *mirrorFixture) follow(s *Session, want MirrorOutcome) *Session {
	fixture.t.Helper()
	primary, outcome := fixture.hub.MirrorTarget(s, mirrorDivision, mirrorName)
	if outcome != want {
		fixture.t.Fatalf("MirrorTarget = %d, want %d", outcome, want)
	}
	if outcome == MirrorFollow && !fixture.hub.Follow(s, primary, mirrorDivision, mirrorName) {
		fixture.t.Fatal("Follow refused")
	}
	return primary
}

/*
================
TestMirrorTargetKeepsOwnerAndKeyOutOfEachOthersWay
================
*/
func TestMirrorTargetKeepsOwnerAndKeyOutOfEachOthersWay(t *testing.T) {
	account, control, view := Grant{}, Grant{Role: GrantControl, Character: mirrorName}, Grant{Role: GrantView, Character: mirrorName}
	cases := []struct {
		playing, entering Grant
		want              MirrorOutcome
	}{
		{account, account, MirrorEnter},
		{control, control, MirrorEnter},
		{control, account, MirrorFollow},
		{account, control, MirrorFollow},
		{account, view, MirrorFollow},
		{control, view, MirrorFollow},
	}
	for _, test := range cases {
		fixture := newMirrorFixture(t)
		fixture.session("alice", test.playing, true)
		entering, _ := fixture.session("alice", test.entering, false)
		if _, got := fixture.hub.MirrorTarget(entering, mirrorDivision, mirrorName); got != test.want {
			t.Errorf("playing %d, entering %d: %d, want %d", test.playing.Role, test.entering.Role, got, test.want)
		}
	}
	fixture := newMirrorFixture(t)
	alone, _ := fixture.session("alice", view, false)
	fixture.follow(alone, MirrorAbsent)
	fixture.session("bob", account, true)
	fixture.follow(alone, MirrorAbsent)
}

/*
================
TestViewerSeesFromAnEntryAndActsNowhere
================
*/
func TestViewerSeesFromAnEntryAndActsNowhere(t *testing.T) {
	fixture := newMirrorFixture(t)
	playing, playingConn := fixture.session("alice", Grant{}, true)
	viewer, viewerConn := fixture.session("alice", Grant{Role: GrantView, Character: mirrorName}, false)
	fixture.follow(viewer, MirrorFollow)
	expectFrame(t, playingConn, OpMirrorSync)

	// Before the entry the follower is shown nothing of the world.
	if err := playing.Send(mirrorWorldFrame, []byte{1}); err != nil {
		t.Fatal(err)
	}
	expectFrame(t, playingConn, mirrorWorldFrame)
	if slices.Contains(opcodes(viewerConn), mirrorWorldFrame) {
		t.Fatal("a waiting follower was shown a frame before an entry")
	}
	for _, frame := range []Frame{
		{Opcode: OpEnterWorldResult, Payload: []byte{1, 0}},
		{Opcode: mirrorPrivateFrame, Payload: []byte{2}},
		{Opcode: mirrorGoodsFrame, Payload: []byte{2}},
		{Opcode: mirrorWalletFrame, Payload: []byte{2}},
		{Opcode: mirrorWorldFrame, Payload: []byte{2}},
	} {
		if err := playing.Send(frame.Opcode, frame.Payload); err != nil {
			t.Fatal(err)
		}
	}
	expectFrame(t, viewerConn, mirrorWorldFrame)
	shown := opcodes(viewerConn)
	if !slices.Contains(shown, OpEnterWorldResult) || slices.Contains(shown, mirrorPrivateFrame) {
		t.Fatalf("viewer saw %04X: want the entry and no private frame", shown)
	}
	if !slices.Contains(shown, mirrorGoodsShown) || slices.Contains(shown, mirrorGoodsFrame) ||
		slices.Contains(shown, mirrorWalletFrame) {
		t.Fatalf("viewer saw %04X: want the goods as the policy shows them and no wallet", shown)
	}
	fixture.hub.dispatch(viewer, Frame{Opcode: mirrorPanelRequest})
	fixture.hub.dispatch(viewer, Frame{Opcode: OpMirrorPause, Payload: []byte{1}})
	if ran := fixture.ranAs(); len(ran) != 0 {
		t.Fatalf("a viewer's request ran: %v", ran)
	}
	if slices.Contains(opcodes(playingConn), OpMirrorRole) {
		t.Fatal("a viewer made the playing session shared")
	}
}

/*
================
TestAFollowerIsWelcomedAfterItsEntry
================
*/
func TestAFollowerIsWelcomedAfterItsEntry(t *testing.T) {
	fixture := newMirrorFixture(t)
	fixture.hub.OnMirrorJoin(func(*Session) []Frame {
		return []Frame{{Opcode: OpMirrorMoveMark, Payload: []byte{7, 0, 0, 0}}}
	})
	playing, _ := fixture.session("alice", Grant{Role: GrantControl, Character: mirrorName}, true)
	owner, ownerConn := fixture.session("alice", Grant{}, false)
	fixture.follow(owner, MirrorFollow)
	for range 2 {
		if err := playing.Send(OpEnterWorldResult, []byte{1}); err != nil {
			t.Fatal(err)
		}
	}
	if err := playing.Send(mirrorWorldFrame, []byte{1}); err != nil {
		t.Fatal(err)
	}
	expectFrame(t, ownerConn, mirrorWorldFrame)
	shown := opcodes(ownerConn)
	entry, mark := slices.Index(shown, OpEnterWorldResult), slices.Index(shown, OpMirrorMoveMark)
	if entry < 0 || mark != entry+1 || len(shown)-slices.Index(shown, OpMirrorMoveMark) != 3 {
		t.Fatalf("want the mark once, right after the first entry: %04X", shown)
	}
}

/*
================
TestAViewCodeRunsNothingAndCannotKeepThePlayerLoading
================
*/
func TestAViewCodeRunsNothingAndCannotKeepThePlayerLoading(t *testing.T) {
	fixture := newMirrorFixture(t)
	view := Grant{Role: GrantView, Character: mirrorName}
	waiting, _ := fixture.session("alice", view, false)
	fixture.hub.dispatch(waiting, Frame{Opcode: mirrorPanelRequest})
	fixture.hub.dispatch(waiting, Frame{Opcode: OpMirrorRefresh})
	if ran := fixture.ranAs(); len(ran) != 0 {
		t.Fatalf("a view code that follows nobody ran a request: %v", ran)
	}

	playing, _ := fixture.session("alice", Grant{}, true)
	viewer, _ := fixture.session("alice", view, false)
	fixture.follow(viewer, MirrorFollow)
	if err := playing.Send(OpEnterWorldResult, []byte{1}); err != nil {
		t.Fatal(err)
	}
	link := viewer.mirror.link.Load()
	waitUntil(t, "the viewer shown an entry", link.live.Load)
	fixture.hub.dispatch(viewer, Frame{Opcode: OpMirrorRefresh})
	if link.live.Load() {
		t.Fatal("the first refresh must wait for a new entry")
	}
	link.live.Store(true)
	fixture.hub.dispatch(viewer, Frame{Opcode: OpMirrorRefresh})
	if !link.live.Load() {
		t.Fatal("a second refresh at once must be ignored")
	}
}

/*
================
TestCooperatorActsAsThePlayingSession
================
*/
func TestCooperatorActsAsThePlayingSession(t *testing.T) {
	fixture := newMirrorFixture(t)
	playing, playingConn := fixture.session("alice", Grant{Role: GrantControl, Character: mirrorName}, true)
	owner, ownerConn := fixture.session("alice", Grant{}, false)
	fixture.follow(owner, MirrorFollow)
	expectFrame(t, playingConn, OpMirrorRole)

	fixture.hub.dispatch(owner, Frame{Opcode: mirrorPanelRequest})
	fixture.hub.dispatch(owner, Frame{Opcode: mirrorControlRequest})
	if ran := fixture.ranAs(); !slices.Equal(ran, []uint64{playing.ID}) {
		t.Fatalf("requests ran as %v, want only the panel one as session %d", ran, playing.ID)
	}
	fixture.hub.dispatch(owner, Frame{Opcode: OpMirrorPause, Payload: []byte{1}})
	fixture.hub.dispatch(owner, Frame{Opcode: mirrorControlRequest})
	if ran := fixture.ranAs(); len(ran) != 2 || ran[1] != playing.ID {
		t.Fatalf("with the controls taken the control request must run: %v", ran)
	}
	expectFrame(t, playingConn, OpMirrorPause)

	if err := playing.Send(OpEnterWorldResult, []byte{1}); err != nil {
		t.Fatal(err)
	}
	if err := playing.Send(mirrorPrivateFrame, []byte{1}); err != nil {
		t.Fatal(err)
	}
	expectFrame(t, ownerConn, mirrorPrivateFrame)

	fixture.hub.closeSession(owner, nil)
	waitUntil(t, "the controls returned", func() bool {
		playingConn.mu.Lock()
		defer playingConn.mu.Unlock()
		for _, f := range playingConn.wrote {
			if f.Opcode == OpMirrorRole && len(f.Payload) == 1 && f.Payload[0] == byte(MirrorAlone) {
				return true
			}
		}
		return false
	})
}

/*
================
TestACooperatorsQuestionIsAnsweredToItAlone

The owner opening the Item Mall beside the key got no catalogue: its
request was neither forwarded nor answered (play, 2026-12-06).
================
*/
func TestACooperatorsQuestionIsAnsweredToItAlone(t *testing.T) {
	fixture := newMirrorFixture(t)
	var mu sync.Mutex
	asked := 0
	fixture.hub.OnMirrorAnswer(mirrorQuestion, func(playing *Session, payload []byte) []Frame {
		mu.Lock()
		asked++
		mu.Unlock()
		return []Frame{{Opcode: mirrorQuestion, Payload: append([]byte{byte(playing.ID)}, payload...)}}
	})
	playing, playingConn := fixture.session("alice", Grant{Role: GrantControl, Character: mirrorName}, true)
	viewer, _ := fixture.session("alice", Grant{Role: GrantView, Character: mirrorName}, false)
	fixture.follow(viewer, MirrorFollow)
	fixture.hub.dispatch(viewer, Frame{Opcode: mirrorQuestion, Payload: []byte{9}})
	owner, ownerConn := fixture.session("alice", Grant{}, false)
	fixture.follow(owner, MirrorFollow)
	fixture.hub.dispatch(owner, Frame{Opcode: mirrorQuestion, Payload: []byte{9}})
	expectFrame(t, ownerConn, mirrorQuestion)
	ownerConn.mu.Lock()
	for _, f := range ownerConn.wrote {
		if f.Opcode == mirrorQuestion && !slices.Equal(f.Payload, []byte{byte(playing.ID), 9}) {
			t.Errorf("answer %v, want one from the playing session's character", f.Payload)
		}
	}
	ownerConn.mu.Unlock()
	mu.Lock()
	defer mu.Unlock()
	if asked != 1 {
		t.Fatalf("the question was answered %d times, want once: never to a viewer", asked)
	}
	if slices.Contains(opcodes(playingConn), mirrorQuestion) || len(fixture.ranAs()) != 0 {
		t.Fatal("the playing client heard the question or its answer")
	}
}

/*
================
TestCooperatorsSeeTheGoodsWholeAndViewersAsShown

A co-operator's purchase settles on the delivery it is shown: the goods
alone left its Item Mall waiting until the session resumed.
================
*/
func TestCooperatorsSeeTheGoodsWholeAndViewersAsShown(t *testing.T) {
	fixture := newMirrorFixture(t)
	playing, _ := fixture.session("alice", Grant{Role: GrantControl, Character: mirrorName}, true)
	owner, ownerConn := fixture.session("alice", Grant{}, false)
	fixture.follow(owner, MirrorFollow)
	viewer, viewerConn := fixture.session("alice", Grant{Role: GrantView, Character: mirrorName}, false)
	fixture.follow(viewer, MirrorFollow)
	for _, frame := range []Frame{
		{Opcode: OpEnterWorldResult, Payload: []byte{1}},
		{Opcode: mirrorGoodsFrame, Payload: []byte{3}},
		{Opcode: mirrorWorldFrame, Payload: []byte{3}},
	} {
		if err := playing.Send(frame.Opcode, frame.Payload); err != nil {
			t.Fatal(err)
		}
	}
	expectFrame(t, ownerConn, mirrorWorldFrame)
	expectFrame(t, viewerConn, mirrorWorldFrame)
	if shown := opcodes(ownerConn); !slices.Contains(shown, mirrorGoodsFrame) || slices.Contains(shown, mirrorGoodsShown) {
		t.Fatalf("co-operator saw %04X: want the delivery whole", shown)
	}
	if shown := opcodes(viewerConn); !slices.Contains(shown, mirrorGoodsShown) || slices.Contains(shown, mirrorGoodsFrame) {
		t.Fatalf("viewer saw %04X: want the goods as the policy shows them", shown)
	}
}

/*
================
TestAKeyBesideTheOwnerMovesUntilTheOwnerTakesTheControls
================
*/
func TestAKeyBesideTheOwnerMovesUntilTheOwnerTakesTheControls(t *testing.T) {
	fixture := newMirrorFixture(t)
	owner, ownerConn := fixture.session("alice", Grant{}, true)
	key, keyConn := fixture.session("alice", Grant{Role: GrantControl, Character: mirrorName}, false)
	fixture.follow(key, MirrorFollow)
	fixture.hub.dispatch(key, Frame{Opcode: mirrorControlRequest})
	if ran := fixture.ranAs(); !slices.Equal(ran, []uint64{owner.ID}) {
		t.Fatalf("the key must move through the owner's session: %v", ran)
	}
	fixture.hub.dispatch(key, Frame{Opcode: OpMirrorStatus, Payload: []byte("hunting")})
	expectFrame(t, ownerConn, OpMirrorStatus)
	fixture.hub.dispatch(key, Frame{Opcode: OpMirrorPause, Payload: []byte{1}})
	fixture.hub.dispatch(owner, Frame{Opcode: OpMirrorPause, Payload: []byte{1}})
	expectFrame(t, keyConn, OpMirrorPause)
	fixture.hub.dispatch(key, Frame{Opcode: mirrorControlRequest})
	fixture.hub.dispatch(key, Frame{Opcode: mirrorPanelRequest})
	if ran := fixture.ranAs(); len(ran) != 2 {
		t.Fatalf("with the controls taken the key may only use panels: %v", ran)
	}
}

/*
================
TestAKeyWithoutSilkIsRefusedItsPurchase
================
*/
func TestAKeyWithoutSilkIsRefusedItsPurchase(t *testing.T) {
	fixture := newMirrorFixture(t)
	playing, playingConn := fixture.session("alice", Grant{Role: GrantControl, Character: mirrorName, NoSilk: true}, true)
	fixture.hub.dispatch(playing, Frame{Opcode: mirrorSpendRequest})
	expectFrame(t, playingConn, mirrorSpendRefusal)
	if ran := fixture.ranAs(); len(ran) != 0 {
		t.Fatalf("a refused purchase ran: %v", ran)
	}
}

/*
================
TestALogoutLeavesKeySessionsAndABlockEndsThem
================
*/
func TestALogoutLeavesKeySessionsAndABlockEndsThem(t *testing.T) {
	fixture := newMirrorFixture(t)
	owner, _ := fixture.session("alice", Grant{}, true)
	key, _ := fixture.session("alice", Grant{Role: GrantControl, Character: mirrorName}, false)
	for _, s := range []*Session{owner, key} {
		fixture.hub.admitAccountSession("alice", s)
	}
	if n := fixture.hub.EvictAccount("alice"); n != 1 || !owner.Evicted() || key.Evicted() {
		t.Fatalf("logout ended %d sessions (owner %v, key %v)", n, owner.Evicted(), key.Evicted())
	}
	if n := fixture.hub.EvictAccountKeys("alice"); n != 1 || !key.Evicted() {
		t.Fatalf("a block ended %d key sessions", n)
	}
}

/*
================
TestTheFollowedSessionEndingEndsItsFollowers
================
*/
func TestTheFollowedSessionEndingEndsItsFollowers(t *testing.T) {
	fixture := newMirrorFixture(t)
	playing, _ := fixture.session("alice", Grant{Role: GrantControl, Character: mirrorName}, true)
	owner, ownerConn := fixture.session("alice", Grant{}, false)
	fixture.follow(owner, MirrorFollow)
	fixture.hub.closeSession(playing, nil)
	expectFrame(t, ownerConn, OpMirrorEnd)
	fixture.hub.dispatch(owner, Frame{Opcode: mirrorPanelRequest})
	if ran := fixture.ranAs(); len(ran) != 0 {
		t.Fatalf("a request ran after the watched session ended: %v", ran)
	}
}

/*
================
TestADroppedFollowerLeavesAtOnceAndFollowsAgain
================
*/
func TestADroppedFollowerLeavesAtOnceAndFollowsAgain(t *testing.T) {
	fixture := newMirrorFixture(t)
	playing, playingConn := fixture.session("alice", Grant{Role: GrantControl, Character: mirrorName}, true)
	owner, _ := fixture.session("alice", Grant{}, false)
	fixture.follow(owner, MirrorFollow)
	fixture.hub.dispatch(owner, Frame{Opcode: OpMirrorPause, Payload: []byte{1}})
	owner.mu.Lock()
	gen := owner.gen
	owner.mu.Unlock()
	owner.detachGen(gen, errIdle)
	waitUntil(t, "the controls returned", func() bool {
		playingConn.mu.Lock()
		defer playingConn.mu.Unlock()
		last := byte(1)
		for _, f := range playingConn.wrote {
			if f.Opcode == OpMirrorPause && len(f.Payload) == 1 {
				last = f.Payload[0]
			}
		}
		return last == 0
	})
	if playing.mirror.count.Load() != 0 {
		t.Fatal("the dropped follower is still listed")
	}
	fixture.follow(owner, MirrorFollow)
	if playing.mirror.count.Load() != 1 {
		t.Fatal("the follower could not follow again")
	}
}

/*
================
TestViewersAreCappedAndCountAgainstNoAccount
================
*/
func TestViewersAreCappedAndCountAgainstNoAccount(t *testing.T) {
	const viewerCap = 5
	fixture := newMirrorFixture(t)
	fixture.hub.cfg.MaxSessionsPerAccount = 2
	fixture.hub.cfg.MaxViewersPerCharacter = viewerCap
	playing, _ := fixture.session("alice", Grant{Role: GrantControl, Character: mirrorName}, true)
	fixture.hub.admitAccountSession("alice", playing)
	view := Grant{Role: GrantView, Character: mirrorName}
	for i := range viewerCap + 1 {
		viewer, _ := fixture.session("alice", view, false)
		fixture.hub.admitAccountSession("alice", viewer)
		if got := fixture.hub.Follow(viewer, playing, mirrorDivision, mirrorName); got != (i < viewerCap) {
			t.Fatalf("viewer %d followed = %v", i+1, got)
		}
	}
	if playing.Evicted() {
		t.Fatal("viewers evicted the playing session")
	}
	if n := fixture.hub.EvictGrant(GrantView, "ALPHA"); n != viewerCap+1 {
		t.Fatalf("revoking the view code ended %d sessions", n)
	}
	if playing.Evicted() {
		t.Fatal("revoking the view code ended the playing session")
	}
}

/*
================
TestViewersAreUnlimitedWithNoCap

The owner's choice (2026-11-30): with no cap set, every view-code follower
is let in.
================
*/
func TestViewersAreUnlimitedWithNoCap(t *testing.T) {
	const viewers = 25
	fixture := newMirrorFixture(t)
	fixture.hub.cfg.MaxViewersPerCharacter = 0
	playing, _ := fixture.session("alice", Grant{Role: GrantControl, Character: mirrorName}, true)
	view := Grant{Role: GrantView, Character: mirrorName}
	for i := range viewers {
		viewer, _ := fixture.session("alice", view, false)
		if !fixture.hub.Follow(viewer, playing, mirrorDivision, mirrorName) {
			t.Fatalf("viewer %d was refused with no cap", i+1)
		}
	}
	if got := playing.mirror.count.Load(); got != viewers {
		t.Fatalf("followers = %d, want %d", got, viewers)
	}
}

/*
================
TestCountViewersCountsThoseWatchingACharacter
================
*/
func TestCountViewersCountsThoseWatchingACharacter(t *testing.T) {
	fixture := newMirrorFixture(t)
	playing, _ := fixture.session("alice", Grant{Role: GrantControl, Character: mirrorName}, true)
	view := Grant{Role: GrantView, Character: mirrorName}
	first, _ := fixture.session("alice", view, false)
	second, _ := fixture.session("alice", view, false)
	// A code entered while nobody is followed is not watching yet.
	if n := fixture.hub.CountViewers(mirrorName); n != 0 {
		t.Fatalf("before anyone follows: %d", n)
	}
	for _, viewer := range []*Session{first, second} {
		if !fixture.hub.Follow(viewer, playing, mirrorDivision, mirrorName) {
			t.Fatal("a viewer was refused")
		}
	}
	// The owner sharing the controls is not a viewer.
	owner, _ := fixture.session("alice", Grant{}, false)
	fixture.hub.Follow(owner, playing, mirrorDivision, mirrorName)
	if n := fixture.hub.CountViewers("ALPHA"); n != 2 {
		t.Fatalf("two watching, counted %d", n)
	}
	if n := fixture.hub.CountViewers("someone"); n != 0 {
		t.Fatalf("another character counted %d", n)
	}
	fixture.hub.closeSession(first, nil)
	if n := fixture.hub.CountViewers(mirrorName); n != 1 {
		t.Fatalf("after one left: %d", n)
	}
}
