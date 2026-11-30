/*
===========================================================================

characterkey.go - the two keys one character can hand out

Port-only, not native (SRO_CHARACTER_KEYS; owner decision, 2026-11-28).
A character has at most one control key and one view code. The control key
is a secret for the program that plays the character (an AI); the view code
is for people who may watch. Neither is an account credential: the server
turns a key into short-lived admission tickets for that one character, so a
key holder never gets an account session.

A key is 16 random bytes in Crockford base32 behind a role prefix, grouped
for typing. A key is matched by its SHA-256; its text is stored only sealed,
for the owner to read again. The two keys are independent, so a view code
says nothing about the control key.

===========================================================================
*/
package characterkey

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"strings"
)

// EnvEnabled switches character keys on; unset or anything else is off,
// the native game.
const EnvEnabled = "SRO_CHARACTER_KEYS"

// Role is what a key lets its holder do.
type Role string

const (
	RoleControl Role = "control"
	RoleView    Role = "view"
)

const (
	secretBytes   = 16
	controlPrefix = "SROC"
	viewPrefix    = "SROV"
	groupLength   = 5
	// maxInputLength bounds what Parse reads: a grouped key is far shorter.
	maxInputLength = 64
)

// crockford is base32 without the letters read as digits (I, L, O, U).
var crockford = base32.NewEncoding("0123456789ABCDEFGHJKMNPQRSTVWXYZ").WithPadding(base32.NoPadding)

// secretLength is the encoded length of secretBytes.
var secretLength = crockford.EncodedLen(secretBytes)

// ErrMalformed is any input that is not a character key.
var ErrMalformed = errors.New("characterkey: not a character key")

/*
================
Enabled

The process's reading of EnvEnabled.
================
*/
func Enabled() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(EnvEnabled))) {
	case "1", "on", "true":
		return true
	}
	return false
}

/*
================
New

A fresh key of the role: the text shown to the owner once, and the hash to
store.
================
*/
func New(role Role) (text, hash string, err error) {
	prefix, err := prefixOf(role)
	if err != nil {
		return "", "", err
	}
	secret := make([]byte, secretBytes)
	if _, err := rand.Read(secret); err != nil {
		return "", "", fmt.Errorf("characterkey: reading randomness: %w", err)
	}
	encoded := crockford.EncodeToString(secret)
	groups := []string{prefix}
	for len(encoded) > groupLength {
		groups = append(groups, encoded[:groupLength])
		encoded = encoded[groupLength:]
	}
	groups = append(groups, encoded)
	return strings.Join(groups, "-"), hashOf(prefix, crockford.EncodeToString(secret)), nil
}

/*
================
Parse

The role and hash of a typed or pasted key. Case, spaces and hyphens do
not matter, and the letters people confuse with digits read as the digits.
================
*/
func Parse(input string) (Role, string, error) {
	if len(input) > maxInputLength {
		return "", "", ErrMalformed
	}
	cleaned := strings.ToUpper(strings.NewReplacer(" ", "", "-", "", "\t", "", "\n", "", "\r", "").Replace(input))
	if len(cleaned) != len(controlPrefix)+secretLength {
		return "", "", ErrMalformed
	}
	prefix, secret := cleaned[:len(controlPrefix)], cleaned[len(controlPrefix):]
	var role Role
	switch prefix {
	case controlPrefix:
		role = RoleControl
	case viewPrefix:
		role = RoleView
	default:
		return "", "", ErrMalformed
	}
	secret = strings.NewReplacer("O", "0", "I", "1", "L", "1").Replace(secret)
	decoded, err := crockford.DecodeString(secret)
	if err != nil || len(decoded) != secretBytes {
		return "", "", ErrMalformed
	}
	// The canonical form: unused trailing bits never make a second spelling.
	return role, hashOf(prefix, crockford.EncodeToString(decoded)), nil
}

/*
================
Match

Whether a stored hash is the presented one, in constant time. An empty
stored hash matches nothing.
================
*/
func Match(stored, presented string) bool {
	return stored != "" && subtle.ConstantTimeCompare([]byte(stored), []byte(presented)) == 1
}

/*
================
prefixOf
================
*/
func prefixOf(role Role) (string, error) {
	switch role {
	case RoleControl:
		return controlPrefix, nil
	case RoleView:
		return viewPrefix, nil
	}
	return "", fmt.Errorf("characterkey: unknown role %q", role)
}

/*
================
hashOf

The stored form. The prefix is hashed with the secret, so one role's key
never matches the other's slot.
================
*/
func hashOf(prefix, secret string) string {
	sum := sha256.Sum256([]byte(prefix + secret))
	return hex.EncodeToString(sum[:])
}
