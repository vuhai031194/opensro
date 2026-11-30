/*
===========================================================================

character_keys.go - a character's stored control key and view code

Port-only, not native (SRO_CHARACTER_KEYS). Kept in their own table
(data/store/character_keys.go), never in the character record: the hashes
(security/characterkey) and the two switches the owner sets. The keys' texts
are kept sealed beside them (data/store/character_key_texts.go) so the
owner can read them again.

===========================================================================
*/
package domain

// CharacterKeys is the character's key slots and their permissions. An
// empty hash is an unused slot; the zero switches are the defaults: the
// control key may spend silk, and viewers do not see private chat.
type CharacterKeys struct {
	ControlHash     string
	ViewHash        string
	NoSilk          bool
	ShowPrivateChat bool
}
