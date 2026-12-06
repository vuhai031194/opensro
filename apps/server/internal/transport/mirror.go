/*
===========================================================================

mirror.go - other connections that watch, or help play, one character

Port-only, not native (SRO_CHARACTER_KEYS; owner decision, 2026-11-28).
One session still plays a character: it is bound to it and the world knows
only it. Others may follow it: every game frame it writes is written to
them too. A follower is never bound, never counted and never evicts it.

A follower with a view code only watches: nothing it sends reaches the
game, before it follows or after, but its world entry. A co-operator (the owner's own sign-in beside a control key's
session, or the control key beside the owner's) may also act: its requests
run as the playing session, one at a time with that session's own, and the
answers reach both. A question the playing client did not ask (the Item
Mall's catalogue) is answered to the co-operator alone (OnMirrorAnswer).

The controls: the control key moves and fights unless the owner holds the
controls (OpMirrorPause, from the owner's session, following or playing).
So the owner beside the key's session moves only while holding them, and
the key beside the owner's session only while the owner does not.

A follower starts from a world entry. When one attaches, the playing client
is asked to enter again (OpMirrorSync); the answer and everything after it
is what the follower is shown, so it starts from the same snapshot.

What a frame means is the game's (MirrorPolicy): which requests a
co-operator may make, which frames are private, what a key may not buy.

===========================================================================
*/
package transport

import (
	"strings"
	"sync"
	"sync/atomic"
	"time"

	log "github.com/sirupsen/logrus"
)

// The mirror's control frames, in the transport control range.
const (
	// OpMirrorRole (S->C) [u8 role]: what this session is now.
	OpMirrorRole uint16 = 0x0020
	// OpMirrorSync (S->C): the playing client enters again, in full, for a
	// follower that is waiting.
	OpMirrorSync uint16 = 0x0021
	// OpMirrorPause [u8 paused]: the owner takes or returns the controls
	// (C->S), and everyone is told (S->C).
	OpMirrorPause uint16 = 0x0022
	// OpMirrorStatus (both) [utf-8]: a status line from the playing client
	// or a control key, for everyone else sharing the character.
	OpMirrorStatus uint16 = 0x0023
	// OpMirrorEnd (S->C): the watched session is gone; enter again.
	OpMirrorEnd uint16 = 0x0024
	// OpMirrorRefresh (C->S): this client saw an answer it could not apply
	// and asks for the state again.
	OpMirrorRefresh uint16 = 0x0025
	// OpMirrorMoveMark (S->C) [u32 id]: the playing session's newest move
	// command, so a follower numbers its own after it (world/movement).
	OpMirrorMoveMark uint16 = 0x0026

	// opReferenceRows carries reference rows a later frame needs.
	opReferenceRows uint16 = 0x000E
)

// MirrorRole is a session's part in a shared character (OpMirrorRole).
type MirrorRole uint8

const (
	// MirrorAlone: a playing session nobody helps.
	MirrorAlone MirrorRole = 0
	// MirrorShared: a playing session a co-operator also acts through.
	MirrorShared MirrorRole = 1
	// MirrorCooperator follows and may act.
	MirrorCooperator MirrorRole = 2
	// MirrorViewer follows and only watches.
	MirrorViewer MirrorRole = 3
)

const (
	maxMirrorStatusBytes = 512
	// A waiting follower asks for another entry this often, this many
	// times: a playing client still loading ignores the request.
	mirrorSyncRetry   = 4 * time.Second
	mirrorSyncRetries = 12
	// A playing client is not made to enter again more often than this.
	mirrorSyncSpacing = 2 * time.Second
	// One follower may ask for the state again no more often than this: an
	// entry costs the playing client, so a follower cannot keep it loading.
	mirrorRefreshSpacing = 30 * time.Second
	// A viewer acts on nothing it sees, so a stale panel can wait longer.
	viewerRefreshSpacing = 2 * time.Minute
)

// Entry refusals of a follower, in the EnterWorld result's error code.
const (
	// RefusalNobodyPlaying: a view code, and nobody plays the character.
	RefusalNobodyPlaying uint32 = 0x5301
	// RefusalViewersFull: the character has its most viewers.
	RefusalViewersFull uint32 = 0x5302
)

// GrantRole is what a session's admission allows.
type GrantRole uint8

const (
	// GrantAccount is an account sign-in, the native admission.
	GrantAccount GrantRole = iota
	// GrantControl plays one character with its control key.
	GrantControl
	// GrantView watches one character with its view code.
	GrantView
)

// Grant is the key a session was admitted with; the zero value is an
// account session.
type Grant struct {
	Role            GrantRole
	Character       string
	NoSilk          bool
	ShowPrivateChat bool
}

// MirrorPolicy is the game's reading of the frames a shared character
// carries. A hub without one never mirrors.
type MirrorPolicy interface {
	// Forward reports whether a co-operator's request runs as the watched
	// character, one that may move and fight now or not.
	Forward(f Frame, mayMove bool) bool
	// Private reports a frame a viewer sees only when the owner shares it.
	Private(f Frame) bool
	// Delivery is what a follower with grant g is shown of a game control
	// frame that brings the character goods; false for one that does not.
	Delivery(g Grant, f Frame) (Frame, bool)
	// Refusal is the answer to a request the sender's grant does not
	// allow; empty allows it.
	Refusal(g Grant, f Frame) []Frame
}

// MirrorOutcome is what a world entry becomes.
type MirrorOutcome int

const (
	// MirrorEnter: the session enters and plays, the native path.
	MirrorEnter MirrorOutcome = iota
	// MirrorFollow: it follows the session already playing.
	MirrorFollow
	// MirrorAbsent: a view code, and nobody is playing the character.
	MirrorAbsent
)

// mirrorLink ties one follower to the session it follows.
type mirrorLink struct {
	primary, follower *Session
	division, name    string
	operate           bool
	// live: the follower has been shown a world entry and receives every
	// frame after it.
	live  atomic.Bool
	ended atomic.Bool
	// refreshedMs is when this follower last asked for the state again.
	refreshedMs atomic.Int64
}

// sessionMirror is a session's part in sharing: the followers of a playing
// session, or the link of a following one.
type sessionMirror struct {
	link atomic.Pointer[mirrorLink]
	// count mirrors len(followers) for the writer's fast path.
	count atomic.Int32

	mu        sync.Mutex
	followers []*mirrorLink
	paused    bool
	syncedAt  time.Time
	retry     *time.Timer
	retries   int
}

/*
================
Grant

The key this session was admitted with.
================
*/
func (s *Session) Grant() Grant {
	if g := s.grant.Load(); g != nil {
		return *g
	}
	return Grant{}
}

/*
================
bindGrant

Installs the admission's grant; false when a resumed session's ticket
names another.
================
*/
func (s *Session) bindGrant(g Grant) bool {
	if s.grant.CompareAndSwap(nil, &g) {
		return true
	}
	return s.Grant() == g
}

/*
================
Following

Whether the session follows another rather than playing.
================
*/
func (s *Session) Following() bool {
	return s.mirror.link.Load() != nil
}

/*
================
MirrorWaiting

Whether followers of this session still wait for an entry: its next one
must carry every constant section, since they hold none.
================
*/
func (s *Session) MirrorWaiting() bool {
	s.mirror.mu.Lock()
	defer s.mirror.mu.Unlock()
	for _, link := range s.mirror.followers {
		if !link.live.Load() {
			return true
		}
	}
	return false
}

/*
================
MirrorTarget

What the session's entry of the character becomes, and the session it would
follow. A view code only ever follows. A control key and an account
sign-in follow each other, so neither throws the other out; two of the same
kind replace each other as the native game does.
================
*/
func (h *Hub) MirrorTarget(s *Session, divisionID, characterName string) (*Session, MirrorOutcome) {
	if h.cfg.Mirror == nil {
		return nil, MirrorEnter
	}
	role := s.Grant().Role
	account, _, _ := s.AdmissionIdentity()
	var primary *Session
	for _, candidate := range h.CharacterSessions(divisionID, characterName) {
		if candidate == s || candidate.Evicted() || candidate.Following() {
			continue
		}
		if owner, _, _ := candidate.AdmissionIdentity(); owner != account {
			continue
		}
		if primary == nil || primary.Kind() == "detached" {
			primary = candidate
		}
	}
	if role == GrantView {
		if primary == nil {
			return nil, MirrorAbsent
		}
		return primary, MirrorFollow
	}
	// A session that already plays the character enters again as itself.
	if _, bound, ok := s.CharacterBinding(); ok && strings.EqualFold(bound, characterName) && !s.Following() {
		return nil, MirrorEnter
	}
	if primary == nil || primary.Kind() == "detached" {
		return nil, MirrorEnter
	}
	other := primary.Grant().Role
	if role == GrantControl && other == GrantAccount || role == GrantAccount && other == GrantControl {
		return primary, MirrorFollow
	}
	return nil, MirrorEnter
}

/*
================
Follow

Attaches the session to the one playing the character and asks that client
to enter again, so the follower starts from a fresh entry. False when the
character already has its most viewers (Config.MaxViewersPerCharacter; 0
is no cap).
================
*/
func (h *Hub) Follow(s, primary *Session, divisionID, characterName string) bool {
	operate := s.Grant().Role != GrantView
	if current := s.mirror.link.Load(); current != nil {
		if current.primary == primary && !current.ended.Load() {
			// The follower entering again waits for the next entry.
			current.live.Store(false)
			h.requestMirrorSync(primary)
			return true
		}
		h.unfollow(current)
	}
	link := &mirrorLink{primary: primary, follower: s, division: divisionID, name: characterName, operate: operate}
	primary.mirror.mu.Lock()
	viewers, cooperators := countFollowersLocked(primary)
	if limit := h.cfg.MaxViewersPerCharacter; !operate && limit > 0 && viewers >= limit {
		primary.mirror.mu.Unlock()
		return false
	}
	s.mirror.link.Store(link)
	primary.mirror.followers = append(primary.mirror.followers, link)
	primary.mirror.count.Store(int32(len(primary.mirror.followers)))
	paused := primary.mirror.paused
	primary.mirror.mu.Unlock()

	role := MirrorViewer
	if operate {
		role = MirrorCooperator
		if cooperators == 0 {
			_ = primary.Send(OpMirrorRole, []byte{byte(MirrorShared)})
		}
	}
	_ = s.Send(OpMirrorRole, []byte{byte(role)})
	_ = s.Send(OpMirrorPause, pausePayload(paused))
	log.WithFields(log.Fields{"character": characterName, "playing": primary.ID, "follower": s.ID, "cooperator": operate}).
		Info("transport: a session follows the character")
	h.requestMirrorSync(primary)
	return true
}

/*
================
RefuseFollow

Answers a follower's entry with why it cannot follow now; the client asks
again later.
================
*/
func (h *Hub) RefuseFollow(s *Session, code uint32) {
	_ = s.Send(OpEnterWorldResult, EncodeEnterWorldResult(EnterWorldResult{NativeErrorCode: code}))
}

/*
================
countFollowersLocked
================
*/
func countFollowersLocked(primary *Session) (viewers, cooperators int) {
	for _, link := range primary.mirror.followers {
		if link.operate {
			cooperators++
		} else {
			viewers++
		}
	}
	return viewers, cooperators
}

/*
================
requestMirrorSync

Asks the playing client to enter again, no more often than
mirrorSyncSpacing, and asks again while a follower still waits.
================
*/
func (h *Hub) requestMirrorSync(primary *Session) {
	primary.mirror.mu.Lock()
	primary.mirror.retries = 0
	send := h.armMirrorSyncLocked(primary)
	primary.mirror.mu.Unlock()
	if send {
		_ = primary.Send(OpMirrorSync, nil)
	}
}

/*
================
armMirrorSyncLocked

True when the request may go out now; a retry is armed either way.
================
*/
func (h *Hub) armMirrorSyncLocked(primary *Session) bool {
	m := &primary.mirror
	now := primary.now()
	send := m.syncedAt.IsZero() || now.Sub(m.syncedAt) >= mirrorSyncSpacing
	if send {
		m.syncedAt = now
	}
	if m.retry == nil {
		m.retry = time.AfterFunc(mirrorSyncRetry, func() { h.retryMirrorSync(primary) })
	}
	return send
}

/*
================
retryMirrorSync
================
*/
func (h *Hub) retryMirrorSync(primary *Session) {
	if !primary.MirrorWaiting() {
		primary.mirror.mu.Lock()
		primary.mirror.retry = nil
		primary.mirror.mu.Unlock()
		return
	}
	primary.mirror.mu.Lock()
	primary.mirror.retry = nil
	primary.mirror.retries++
	send := primary.mirror.retries <= mirrorSyncRetries && h.armMirrorSyncLocked(primary)
	primary.mirror.mu.Unlock()
	if send {
		_ = primary.Send(OpMirrorSync, nil)
	}
}

/*
================
mirrorWritten

Shows the followers one frame the playing session put on the wire. A
waiting follower starts at a successful entry answer.
================
*/
func (s *Session) mirrorWritten(f Frame, ordered bool) {
	if s.mirror.count.Load() == 0 {
		return
	}
	policy := s.hub.cfg.Mirror
	game := mirrored(f)
	s.mirror.mu.Lock()
	links := append([]*mirrorLink(nil), s.mirror.followers...)
	s.mirror.mu.Unlock()
	_, bound, ok := s.CharacterBinding()
	for _, link := range links {
		if link.ended.Load() {
			continue
		}
		if !ok || !strings.EqualFold(bound, link.name) {
			// The playing session moved to another character.
			s.hub.endFollow(link)
			continue
		}
		joined := false
		if !link.live.Load() {
			if f.Opcode != OpEnterWorldResult {
				continue
			}
			link.live.Store(true)
			joined = true
		}
		grant := link.follower.Grant()
		if grant.Role == GrantView && !grant.ShowPrivateChat && policy.Private(f) {
			continue
		}
		shown := f
		if !game {
			var ok bool
			if shown, ok = policy.Delivery(grant, f); !ok {
				continue
			}
		}
		// A follower that cannot keep up closes itself (slow consumer).
		if ordered {
			_ = link.follower.Send(shown.Opcode, shown.Payload)
		} else {
			_ = link.follower.SendUnreliable(shown.Opcode, shown.Payload)
		}
		if joined {
			s.hub.welcomeFollower(s, link.follower)
		}
	}
}

/*
================
OnMirrorJoin

Registers what a follower needs beyond the entry it was just shown. Call
while registering handlers, before sessions connect.
================
*/
func (h *Hub) OnMirrorJoin(frames func(playing *Session) []Frame) {
	h.mirrorJoins = append(h.mirrorJoins, frames)
}

/*
================
OnMirrorAnswer

Registers the game's answer to a co-operator's question on opcode: run
for the playing session's character and sent to the co-operator alone,
never to the playing client, which did not ask it. Call while registering
handlers, before sessions connect.
================
*/
func (h *Hub) OnMirrorAnswer(opcode uint16, answer func(playing *Session, payload []byte) []Frame) {
	if h.mirrorAnswers == nil {
		h.mirrorAnswers = map[uint16]func(*Session, []byte) []Frame{}
	}
	h.mirrorAnswers[opcode] = answer
}

/*
================
welcomeFollower
================
*/
func (h *Hub) welcomeFollower(playing, follower *Session) {
	for _, frames := range h.mirrorJoins {
		for _, f := range frames(playing) {
			_ = follower.Send(f.Opcode, f.Payload)
		}
	}
}

/*
================
mirrored

The frames a follower is shown: the game's own, a successful entry answer
and the control frames that carry game state.
================
*/
func mirrored(f Frame) bool {
	switch f.Opcode {
	case OpEnterWorldResult:
		return len(f.Payload) > 0 && f.Payload[0] == 1
	case OpStructuredSidecar, OpPredictedMoveResult, opReferenceRows:
		return true
	}
	return f.Opcode > maxControlOpcode
}

/*
================
handleMirrorFrame

The mirror's part of a dispatched frame. True when it is dealt with here:
a follower's frames never reach the game as the follower's own, except its
world entry.
================
*/
func (h *Hub) handleMirrorFrame(s *Session, f Frame) bool {
	policy := h.cfg.Mirror
	if policy == nil {
		return false
	}
	link := s.mirror.link.Load()
	if link == nil {
		// A view code runs no handler but its entry, even before it follows:
		// it carries the account's identity, not its rights.
		if s.Grant().Role == GrantView && f.Opcode != OpEnterWorld {
			return true
		}
		switch f.Opcode {
		case OpMirrorStatus:
			h.shareStatus(s, s, f.Payload)
			return true
		case OpMirrorRefresh:
			noteRefresh(s)
			h.requestMirrorSync(s)
			return true
		case OpMirrorPause:
			// The owner playing beside the control key takes the controls.
			if s.Grant().Role == GrantAccount && len(f.Payload) == 1 {
				h.setPaused(s, f.Payload[0] != 0)
			}
			return true
		}
		if refusal := policy.Refusal(s.Grant(), f); len(refusal) > 0 {
			_ = s.SendBatch(refusal)
			return true
		}
		return false
	}
	// The entry passes the identity gate and the game's handler, which
	// follows again.
	if f.Opcode == OpEnterWorld {
		return false
	}
	if link.ended.Load() {
		return true
	}
	switch f.Opcode {
	case OpMirrorRefresh:
		now := s.now().UnixMilli()
		last, spacing := link.refreshedMs.Load(), mirrorRefreshSpacing
		if !link.operate {
			spacing = viewerRefreshSpacing
		}
		if last != 0 && now-last < spacing.Milliseconds() || !link.refreshedMs.CompareAndSwap(last, now) {
			return true
		}
		noteRefresh(s)
		link.live.Store(false)
		h.requestMirrorSync(link.primary)
	case OpMirrorPause:
		if s.Grant().Role == GrantAccount && len(f.Payload) == 1 {
			h.setPaused(link.primary, f.Payload[0] != 0)
		}
	case OpMirrorStatus:
		if s.Grant().Role == GrantControl {
			h.shareStatus(link.primary, s, f.Payload)
		}
	default:
		if !link.operate {
			return true
		}
		if answer := h.mirrorAnswers[f.Opcode]; answer != nil {
			h.answerAs(link.primary, s, answer, f.Payload)
			return true
		}
		link.primary.mirror.mu.Lock()
		paused := link.primary.mirror.paused
		link.primary.mirror.mu.Unlock()
		// The key moves unless the owner holds the controls; the owner
		// following the key moves only while holding them.
		if !policy.Forward(f, paused != (s.Grant().Role == GrantControl)) {
			return true
		}
		if refusal := policy.Refusal(s.Grant(), f); len(refusal) > 0 {
			_ = s.SendBatch(refusal)
			return true
		}
		h.dispatchAs(link.primary, f)
	}
	return true
}

/*
================
answerAs

A co-operator's question answered from the playing session's character,
between that session's own requests as dispatchAs runs one.
================
*/
func (h *Hub) answerAs(primary, asker *Session, answer func(*Session, []byte) []Frame, payload []byte) {
	primary.dispatchMu.Lock()
	frames := answer(primary, payload)
	primary.dispatchMu.Unlock()
	if len(frames) > 0 {
		_ = asker.SendBatch(frames)
	}
}

/*
================
noteRefresh

A sharing client could not apply an answer: how often tells whether the
sharing needs more than a fresh entry.
================
*/
func noteRefresh(s *Session) {
	log.WithFields(log.Fields{"session": s.ID}).Info("transport: a sharing client asked for the state again")
}

/*
================
dispatchAs

Runs a co-operator's request as the playing session, between that session's
own frames. The follower's budget already paid for it.
================
*/
func (h *Hub) dispatchAs(primary *Session, f Frame) {
	primary.dispatchMu.Lock()
	defer primary.dispatchMu.Unlock()
	if primary.Evicted() || sessionClosed(primary) {
		return
	}
	h.route(primary, f)
}

/*
================
shareStatus

Everyone sharing the character but the sender hears the line.
================
*/
func (h *Hub) shareStatus(primary, sender *Session, status []byte) {
	if len(status) > maxMirrorStatusBytes {
		return
	}
	primary.mirror.mu.Lock()
	links := append([]*mirrorLink(nil), primary.mirror.followers...)
	primary.mirror.mu.Unlock()
	if primary != sender {
		_ = primary.Send(OpMirrorStatus, status)
	}
	for _, link := range links {
		if link.follower != sender {
			_ = link.follower.Send(OpMirrorStatus, status)
		}
	}
}

/*
================
setPaused
================
*/
func (h *Hub) setPaused(primary *Session, paused bool) {
	primary.mirror.mu.Lock()
	primary.mirror.paused = paused
	links := append([]*mirrorLink(nil), primary.mirror.followers...)
	primary.mirror.mu.Unlock()
	_ = primary.Send(OpMirrorPause, pausePayload(paused))
	for _, link := range links {
		_ = link.follower.Send(OpMirrorPause, pausePayload(paused))
	}
}

/*
================
pausePayload
================
*/
func pausePayload(paused bool) []byte {
	if paused {
		return []byte{1}
	}
	return []byte{0}
}

/*
================
unfollow

Removes a follower. The playing session hears when its last co-operator
leaves, and gets the controls back.
================
*/
func (h *Hub) unfollow(link *mirrorLink) {
	primary := link.primary
	link.ended.Store(true)
	primary.mirror.mu.Lock()
	kept := primary.mirror.followers[:0:0]
	for _, other := range primary.mirror.followers {
		if other != link {
			kept = append(kept, other)
		}
	}
	removed := len(kept) != len(primary.mirror.followers)
	primary.mirror.followers = kept
	primary.mirror.count.Store(int32(len(kept)))
	_, cooperators := countFollowersLocked(primary)
	alone := removed && link.operate && cooperators == 0
	if alone {
		primary.mirror.paused = false
	}
	if len(kept) == 0 && primary.mirror.retry != nil {
		primary.mirror.retry.Stop()
		primary.mirror.retry = nil
	}
	primary.mirror.mu.Unlock()
	if alone {
		_ = primary.Send(OpMirrorRole, []byte{byte(MirrorAlone)})
		_ = primary.Send(OpMirrorPause, pausePayload(false))
	}
}

/*
================
endFollow

The watched session is gone: the follower keeps its connection, hears so,
and its requests are dropped until it enters again.
================
*/
func (h *Hub) endFollow(link *mirrorLink) {
	if link.ended.Swap(true) {
		return
	}
	h.unfollow(link)
	_ = link.follower.Send(OpMirrorEnd, nil)
}

/*
================
followerDetached
================
*/
func (h *Hub) followerDetached(s *Session) {
	if link := s.mirror.link.Load(); link != nil {
		h.unfollow(link)
	}
}

/*
================
mirrorSessionClosed

A closed session leaves the sharing, as follower or as the one followed.
Runs outside the hub lock.
================
*/
func (h *Hub) mirrorSessionClosed(s *Session) {
	if link := s.mirror.link.Load(); link != nil {
		h.unfollow(link)
	}
	if s.mirror.count.Load() == 0 {
		return
	}
	s.mirror.mu.Lock()
	links := append([]*mirrorLink(nil), s.mirror.followers...)
	s.mirror.mu.Unlock()
	for _, link := range links {
		h.endFollow(link)
	}
}

/*
================
CountViewers

How many sessions admitted with the character's view code follow it now. A
code entered while nobody plays waits, and does not count yet.
================
*/
func (h *Hub) CountViewers(characterName string) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	viewers := 0
	for _, candidate := range h.sessions {
		grant := candidate.Grant()
		if grant.Role == GrantView && strings.EqualFold(grant.Character, characterName) && candidate.Following() {
			viewers++
		}
	}
	return viewers
}

/*
================
EvictGrant

Ends every session admitted with the character's key of the role: the owner
replaced or revoked it, or changed its switches.
================
*/
func (h *Hub) EvictGrant(role GrantRole, characterName string) int {
	if role == GrantAccount {
		return 0
	}
	var evict []*Session
	h.mu.Lock()
	for _, candidate := range h.sessions {
		grant := candidate.Grant()
		if grant.Role != role || !strings.EqualFold(grant.Character, characterName) {
			continue
		}
		delete(h.byToken, candidate.resumeToken)
		if candidate.evicted.Load() {
			continue
		}
		candidate.markEvicted(ByeReasonUnauthorized)
		evict = append(evict, candidate)
	}
	h.mu.Unlock()
	for _, victim := range evict {
		victim.CloseWhenDrained(ByeReasonUnauthorized)
	}
	return len(evict)
}
