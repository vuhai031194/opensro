/*
===========================================================================

character_keys.go - the stored control keys and view codes

Port-only, not native (SRO_CHARACTER_KEYS). One row per character that was
ever given a key: the two hashes (security/characterkey) and the owner's two
switches. The table is created at open with no schema stamp, as the referral
tables are, so an older binary on the same file never notices it; the
character record is untouched.

===========================================================================
*/
package store

import (
	"database/sql"
	"errors"
	"fmt"

	"opensro.online/server/internal/domain"
)

const characterKeysSchema = `
CREATE TABLE IF NOT EXISTS character_keys (
  division          TEXT    NOT NULL,
  char_id           INTEGER NOT NULL,
  control_hash      TEXT    NOT NULL,
  view_hash         TEXT    NOT NULL,
  no_silk           INTEGER NOT NULL,
  show_private_chat INTEGER NOT NULL,
  PRIMARY KEY (division, char_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS character_keys_control ON character_keys (division, control_hash);
CREATE INDEX IF NOT EXISTS character_keys_view ON character_keys (division, view_hash);
CREATE TABLE IF NOT EXISTS character_key_texts (
  division TEXT    NOT NULL,
  char_id  INTEGER NOT NULL,
  role     TEXT    NOT NULL,
  sealed   BLOB    NOT NULL,
  PRIMARY KEY (division, char_id, role)
) WITHOUT ROWID;
`

/*
================
ensureCharacterKeys

Creates the key table when the store opens.
================
*/
func ensureCharacterKeys(db *sql.DB) error {
	if _, err := db.Exec(characterKeysSchema); err != nil {
		return fmt.Errorf("character keys: %w", err)
	}
	return nil
}

/*
================
CharacterKeys

The character's keys; the zero value when it never had one.
================
*/
func (s *Store) CharacterKeys(divisionID string, charID int64) (domain.CharacterKeys, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.characterKeysLocked(divisionID, charID)
}

/*
================
characterKeysLocked
================
*/
func (s *Store) characterKeysLocked(divisionID string, charID int64) (domain.CharacterKeys, error) {
	var keys domain.CharacterKeys
	if s.db == nil {
		return keys, fmt.Errorf("character keys: no database")
	}
	err := s.syncDBLocked().QueryRow(
		"SELECT control_hash, view_hash, no_silk, show_private_chat FROM character_keys WHERE division = ? AND char_id = ?",
		divisionID, charID).Scan(&keys.ControlHash, &keys.ViewHash, &keys.NoSilk, &keys.ShowPrivateChat)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.CharacterKeys{}, nil
	}
	if err != nil {
		return domain.CharacterKeys{}, fmt.Errorf("character keys: %w", err)
	}
	return keys, nil
}

/*
================
UpdateCharacterKeys

Reads, changes and writes the character's keys under one lock, and returns
what is stored.
================
*/
func (s *Store) UpdateCharacterKeys(divisionID string, charID int64, change func(*domain.CharacterKeys)) (domain.CharacterKeys, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	keys, err := s.characterKeysLocked(divisionID, charID)
	if err != nil {
		return keys, err
	}
	change(&keys)
	_, err = s.syncDBLocked().Exec(
		"INSERT OR REPLACE INTO character_keys (division, char_id, control_hash, view_hash, no_silk, show_private_chat) VALUES (?, ?, ?, ?, ?, ?)",
		divisionID, charID, keys.ControlHash, keys.ViewHash, keys.NoSilk, keys.ShowPrivateChat)
	if err != nil {
		return domain.CharacterKeys{}, fmt.Errorf("character keys: %w", err)
	}
	return keys, nil
}

/*
================
CharacterKeyHolder

The character whose control key (or view code) hashes to hash, with its
keys. False when none does.
================
*/
func (s *Store) CharacterKeyHolder(divisionID string, control bool, hash string) (int64, domain.CharacterKeys, bool, error) {
	if hash == "" {
		return 0, domain.CharacterKeys{}, false, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.db == nil {
		return 0, domain.CharacterKeys{}, false, fmt.Errorf("character keys: no database")
	}
	query := "SELECT char_id FROM character_keys WHERE division = ? AND view_hash = ?"
	if control {
		query = "SELECT char_id FROM character_keys WHERE division = ? AND control_hash = ?"
	}
	var charID int64
	err := s.syncDBLocked().QueryRow(query, divisionID, hash).Scan(&charID)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, domain.CharacterKeys{}, false, nil
	}
	if err != nil {
		return 0, domain.CharacterKeys{}, false, fmt.Errorf("character keys: %w", err)
	}
	keys, err := s.characterKeysLocked(divisionID, charID)
	return charID, keys, err == nil, err
}
