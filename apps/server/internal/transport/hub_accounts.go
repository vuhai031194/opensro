/*
===========================================================================

hub_accounts.go - the sessions each account holds

The per-account session limit, and ending an account's sessions when it is
revoked. Split from hub.go, which keeps session ownership and routing.

===========================================================================
*/
package transport

import log "github.com/sirupsen/logrus"

/*
================
admitAccountSession

Records a fresh session under its admission account and, when the account
now holds more than MaxSessionsPerAccount, evicts its oldest sessions the
way single-bind replacement does: lame duck first, then BYE Replaced and
teardown once drained. Sessions are ordered by ID, which only increases.
================
*/
func (h *Hub) admitAccountSession(account string, s *Session) {
	var evict []*Session
	h.mu.Lock()
	owned := h.accountSessions[account]
	if owned == nil {
		owned = make(map[uint64]*Session)
		h.accountSessions[account] = owned
	}
	owned[s.ID] = s
	h.sessionAccount[s.ID] = account
	s.account.Store(&account)
	// Sessions already evicted stay indexed until their drain finishes; only
	// the ones still live count against the limit.
	// A view code's session (mirror.go) is a guest: it neither counts
	// against the account nor evicts a player.
	counts := func(candidate *Session) bool {
		return !candidate.evicted.Load() && candidate.Grant().Role != GrantView
	}
	live := 0
	for _, candidate := range owned {
		if counts(candidate) {
			live++
		}
	}
	for ; live > h.cfg.MaxSessionsPerAccount; live-- {
		var oldest *Session
		for id, candidate := range owned {
			if id == s.ID || !counts(candidate) {
				continue
			}
			if oldest == nil || id < oldest.ID {
				oldest = candidate
			}
		}
		if oldest == nil {
			break
		}
		oldest.markEvicted(ByeReasonReplaced)
		evict = append(evict, oldest)
	}
	h.mu.Unlock()
	for _, victim := range evict {
		h.metrics.accountSessionEvictions.Add(1)
		log.WithFields(log.Fields{"account": account, "old": victim.ID, "new": s.ID, "limit": h.cfg.MaxSessionsPerAccount}).
			Warn("transport: account session limit reached, evicting its oldest session")
		victim.CloseWhenDrained(ByeReasonReplaced)
	}
}

/*
================
EvictAccount

Marks every live session owned by account as evicted, removes its resume
token immediately so it cannot reattach, and closes it with
ByeReasonUnauthorized. Exclusive character bindings remain registered until
BindExclusive replaces them or retireSession finishes teardown. A session
admitted with a character key (mirror.go) is not the account's sign-in and
stays; EvictAccountKeys ends those.
================
*/
func (h *Hub) EvictAccount(account string) int {
	return h.evictAccountSessions(account, false)
}

/*
================
EvictAccountKeys

Ends the character-key sessions of a blocked account (port-only).
================
*/
func (h *Hub) EvictAccountKeys(account string) int {
	return h.evictAccountSessions(account, true)
}

/*
================
evictAccountSessions
================
*/
func (h *Hub) evictAccountSessions(account string, keys bool) int {
	if account == "" {
		return 0
	}
	var evict []*Session
	h.mu.Lock()
	for _, candidate := range h.accountSessions[account] {
		if (candidate.Grant().Role != GrantAccount) != keys {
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
