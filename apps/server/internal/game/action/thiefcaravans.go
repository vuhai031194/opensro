/*
===========================================================================

thiefcaravans.go - the trade transports an AI thief may see (port-only)

Port-only, not native (SRO_THIEF_CARAVANS). Owner, 2026-12-08: a thief's AI
may list every trade transport out on its division so that it can go and
rob one, where a player only sees the caravans in sight. The GameWorld
installs this reader on the Agent API only with the flag on
(cmd/services/sro-gameworld thief_caravans.go); without it the route
answers DISABLED, the native default.

The reader answers only for a character in the world who is a thief
wearing the thief suit, and tells each transport by its trader's job
alias, the run's stars and where it stands: never by a character or an
account name.

===========================================================================
*/
package action

import (
	"os"
	"strings"

	"opensro.online/server/internal/domain"
	"opensro.online/server/internal/game/enterworld"
	"opensro.online/server/internal/game/world/simulation"
)

// EnvThiefCaravans turns the reader on ("on", "1", "true", "yes"); unset or
// "off" is native.
const EnvThiefCaravans = "SRO_THIEF_CARAVANS"

/*
================
ThiefCaravansFromEnv
================
*/
func ThiefCaravansFromEnv() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(EnvThiefCaravans))) {
	case "on", "1", "true", "yes":
		return true
	}
	return false
}

// CaravanSighting is one trade transport as a thief may see it.
type CaravanSighting struct {
	Alias string
	Stars uint32
	Pose  simulation.Spawn
}

// The refusals ThiefCaravans answers, in the Agent's refusal vocabulary.
const (
	ThiefSightNotInWorld = "NOT_IN_WORLD"
	ThiefSightNotThief   = "NOT_THIEF"
	ThiefSightNoSuit     = "NO_SUIT"
)

/*
================
ThiefCaravans

Every transport that carries trade goods (vehicleCarriesGoods) for a
trader in the trader suit: out of the suit a trader's transport cannot be
attacked, and an empty one has nothing to rob. The owner roster is the
admitted online characters (the pet sessions keyed with gid 0, as the
mercenary clock walks them). The division lock holds the lane still and
the character door is taken once for the whole walk; inside it the pose
read takes only petMu, as companionPresentationsInDoor does.
================
*/
func (rt *Runtime) ThiefCaravans(division, name string) ([]CaravanSighting, string) {
	now := rt.Now().UnixMilli()
	unlock := rt.lockDivision(division)
	defer unlock()
	rt.petMu.Lock()
	self := rt.petSessions[petOwnerKey{division: division, name: strings.ToLower(name)}]
	inWorld := self != nil && self.ready
	var owners []*enterworld.Character
	for key, state := range rt.petSessions {
		if key.division == division && key.gid == 0 && state.ready {
			owners = append(owners, state.character)
		}
	}
	rt.petMu.Unlock()
	if !inWorld {
		return nil, ThiefSightNotInWorld
	}
	var sightings []CaravanSighting
	refusal := ""
	rt.deps.Read(division, func() {
		thief := self.character
		if thief.Job.Type != domain.JobThief {
			refusal = ThiefSightNotThief
			return
		}
		if enterworld.DressedJob(thief) != domain.JobThief {
			refusal = ThiefSightNoSuit
			return
		}
		for _, trader := range owners {
			if enterworld.DressedJob(trader) != domain.JobTrader || !vehicleCarriesGoods(rt, trader) {
				continue
			}
			_, stars := rt.caravanTier(trader)
			sightings = append(sightings, CaravanSighting{
				Alias: trader.Job.Alias,
				Stars: stars,
				Pose:  rt.companionLiveSpawn(division, trader, trader.ActiveCOS, now),
			})
		}
	})
	if refusal != "" {
		return nil, refusal
	}
	return sightings, ""
}
