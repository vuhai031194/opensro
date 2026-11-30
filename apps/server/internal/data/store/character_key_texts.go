/*
===========================================================================

character_key_texts.go - sealed copies of issued keys, for showing again

Port-only, not native (SRO_CHARACTER_KEYS; owner decision, 2026-11-30). The
hashes (character_keys.go) still decide what a key opens. Beside them this
keeps each issued key's text so the character's owner can read it again,
sealed with AES-256-GCM under a random key kept in its own file next to the
database: a copy of the database alone gives no key away. A copy is bound to
its character, role and hash, so one left behind by a replaced key never
opens. A copy that cannot be opened reads as never stored, and the owner
replaces the key.

===========================================================================
*/
package store

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
)

const (
	// keySealFileName holds the sealing key, in the authority directory.
	keySealFileName = "character-keys.seal"
	keySealBytes    = 32
	keySealFileMode = 0o600
)

// CharacterKeySlot names one issued key: whose, which role, and the stored
// hash it was issued under.
type CharacterKeySlot struct {
	Division string
	CharID   int64
	Role     string
	Hash     string
}

/*
================
SetCharacterKeyText

Stores the slot's sealed text; an empty text removes the role's copy.
================
*/
func (s *Store) SetCharacterKeyText(slot CharacterKeySlot, text string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.db == nil {
		return fmt.Errorf("character key texts: no database")
	}
	if text == "" {
		_, err := s.syncDBLocked().Exec(
			"DELETE FROM character_key_texts WHERE division = ? AND char_id = ? AND role = ?",
			slot.Division, slot.CharID, slot.Role)
		if err != nil {
			return fmt.Errorf("character key texts: %w", err)
		}
		return nil
	}
	seal, err := s.keySealLocked(true)
	if err != nil {
		return err
	}
	nonce := make([]byte, seal.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return fmt.Errorf("character key texts: reading randomness: %w", err)
	}
	sealed := seal.Seal(nonce, nonce, []byte(text), slot.bound())
	_, err = s.syncDBLocked().Exec(
		"INSERT OR REPLACE INTO character_key_texts (division, char_id, role, sealed) VALUES (?, ?, ?, ?)",
		slot.Division, slot.CharID, slot.Role, sealed)
	if err != nil {
		return fmt.Errorf("character key texts: %w", err)
	}
	return nil
}

/*
================
CharacterKeyText

The slot's key text. False when no copy opens for exactly this slot.
================
*/
func (s *Store) CharacterKeyText(slot CharacterKeySlot) (string, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.db == nil {
		return "", false, fmt.Errorf("character key texts: no database")
	}
	var sealed []byte
	err := s.syncDBLocked().QueryRow(
		"SELECT sealed FROM character_key_texts WHERE division = ? AND char_id = ? AND role = ?",
		slot.Division, slot.CharID, slot.Role).Scan(&sealed)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("character key texts: %w", err)
	}
	seal, err := s.keySealLocked(false)
	if err != nil || seal == nil || len(sealed) < seal.NonceSize() {
		return "", false, err
	}
	text, openErr := seal.Open(nil, sealed[:seal.NonceSize()], sealed[seal.NonceSize():], slot.bound())
	if openErr != nil {
		// Another key's copy, or another seal file: not an authority fault.
		return "", false, nil
	}
	return string(text), true, nil
}

/*
================
bound

What a sealed copy is tied to, as the cipher's additional data.
================
*/
func (slot CharacterKeySlot) bound() []byte {
	return fmt.Appendf(nil, "%q/%d/%q/%q", slot.Division, slot.CharID, slot.Role, slot.Hash)
}

/*
================
keySealLocked

The sealing cipher. The file is made on the first store (create); without it
and without create there is nothing to open, and the cipher is nil.
================
*/
func (s *Store) keySealLocked(create bool) (cipher.AEAD, error) {
	path := filepath.Join(s.dir, keySealFileName)
	secret, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		if !create {
			return nil, nil
		}
		secret, err = newKeySealFile(path)
	}
	if err != nil {
		return nil, fmt.Errorf("character key texts: seal file: %w", err)
	}
	if len(secret) != keySealBytes {
		return nil, fmt.Errorf("character key texts: seal file %s is not %d bytes", path, keySealBytes)
	}
	block, err := aes.NewCipher(secret)
	if err != nil {
		return nil, fmt.Errorf("character key texts: %w", err)
	}
	return cipher.NewGCM(block)
}

/*
================
newKeySealFile

Writes a fresh sealing key. An existing file is never overwritten: its
copies would be lost.
================
*/
func newKeySealFile(path string) (secret []byte, err error) {
	secret = make([]byte, keySealBytes)
	if _, err := rand.Read(secret); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, keySealFileMode)
	if err != nil {
		return nil, err
	}
	defer func() {
		err = errors.Join(err, file.Close())
	}()
	if _, err := file.Write(secret); err != nil {
		return nil, err
	}
	return secret, file.Sync()
}
