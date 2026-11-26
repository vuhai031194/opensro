/*
===========================================================================

register.go - account registration from the title login screen

Port-only, not native (SRO_ACCOUNT_REGISTRATION). The retail title has
no registration: accounts came from the operator's website, which here
is the provisioning API (internal/agent/provisioning). With the switch
on, the login screen's Register popup creates an account through the
same store the provisioning API writes, so a new account logs in at once.

	GET  /title/register                     -> 200 {"enabled"}
	POST /title/register {"id","password"}   -> 200 {"ok","id"} or a refusal

Refusals are JSON {"ok":false,"code","message"}; the codes are stable
API (the client maps them), the messages are for the player. Off, GET
answers enabled false and POST answers 404 REGISTRATION_DISABLED, so an
Agent without the switch serves exactly the native title.

A registration id is stricter than a stored id (domain.AccountIDValid
admits any trimmed Unicode): ASCII letters, digits and '_', the shape
the native login edit accepts and a player can retype on any keyboard.
The shape is checked before the per-address allowance is spent, so a
typo costs nothing; the allowance then bounds what a client learns about
taken ids and how much bcrypt work it can cause. A whole-Agent ceiling
behind it bounds a client that rotates its address key; it charges only
created accounts, so refused attempts cannot lock everyone out.

===========================================================================
*/

package agentserver

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"opensro.online/server/internal/domain"
	"opensro.online/server/internal/platform/history"
	"opensro.online/server/internal/platform/pacer"
	"opensro.online/server/internal/security/auth"
)

const (
	// registerPath is the title registration route.
	registerPath = "/title/register"

	// RegisterIDMinBytes and RegisterIDMaxBytes bound a registered id.
	RegisterIDMinBytes = 4
	RegisterIDMaxBytes = 16

	// registerAttemptBurst registrations per client address, then one
	// every registerAttemptRefill: a player retrying a taken id is never
	// stopped, a script filling the store is.
	registerAttemptBurst  = 5
	registerAttemptRefill = 10 * time.Minute

	// registerCeilingBurst registrations for the whole Agent, then one
	// every registerCeilingRefill, whatever addresses they come from. The
	// per-address key is only as good as the edge's forwarding header
	// (clientIP trusts X-Forwarded-For from the loopback edge, and an edge
	// that appends lets a client choose it): rotating keys must still not
	// fill the store.
	registerCeilingBurst  = 20
	registerCeilingRefill = 30 * time.Second
	registerCeilingKey    = "all"
)

// Stable registration refusal codes.
const (
	registerCodeDisabled  = "REGISTRATION_DISABLED"
	registerCodeBadInput  = "BAD_REQUEST"
	registerCodeIDInvalid = "ACCOUNT_ID_INVALID"
	registerCodePassword  = "PASSWORD_INVALID"
	registerCodeExists    = "ACCOUNT_EXISTS"
	registerCodeLimited   = "RATE_LIMITED"
	registerCodeInternal  = "INTERNAL"
)

/*
================
accountCreator

What registration needs from the account authority: auth.Accounts in
service. A store without it (a fixed test catalog) answers disabled.
================
*/
type accountCreator interface {
	Create(ctx context.Context, accountID, password string) (auth.AccountInfo, error)
}

/*
================
newRegisterLimiter

The registration pacer: the login limiter's buckets with the slower
registerAttempt allowance.
================
*/
func newRegisterLimiter(now func() time.Time) *loginLimiter {
	return &loginLimiter{keyed: pacer.New(pacer.Config{
		Burst:   registerAttemptBurst,
		Refill:  registerAttemptRefill,
		MaxKeys: maxLoginClientBuckets,
		Now:     now,
	})}
}

/*
================
newRegisterCeiling

The whole Agent's registration allowance: one bucket, registerCeilingKey.
================
*/
func newRegisterCeiling(now func() time.Time) *loginLimiter {
	return &loginLimiter{keyed: pacer.New(pacer.Config{
		Burst:   registerCeilingBurst,
		Refill:  registerCeilingRefill,
		MaxKeys: 1,
		Now:     now,
	})}
}

/*
================
registerIDValid

ASCII letters, digits and '_', RegisterIDMinBytes to RegisterIDMaxBytes,
and never the reserved sentinel. Every such id also satisfies
domain.AccountIDValid.
================
*/
func registerIDValid(id string) bool {
	if len(id) < RegisterIDMinBytes || len(id) > RegisterIDMaxBytes || id == domain.ReservedAccountID {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		letter := ('a' <= c && c <= 'z') || ('A' <= c && c <= 'Z')
		if !letter && !('0' <= c && c <= '9') && c != '_' {
			return false
		}
	}
	return true
}

/*
================
handleRegister
================
*/
func (server *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	creator, creates := server.accounts.(accountCreator)
	enabled := server.accountRegistration && creates
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, map[string]any{"enabled": enabled})
		return
	case http.MethodPost:
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	refuse := func(status int, code, message string) {
		server.logRefusal(r, refusal{Route: registerPath, Code: code, Status: status})
		writeJSON(w, status, map[string]any{"ok": false, "code": code, "message": message})
	}
	if !enabled {
		refuse(http.StatusNotFound, registerCodeDisabled, "Registration is not available on this server.")
		return
	}
	var request struct {
		ID       string `json:"id"`
		Password string `json:"password"`
	}
	if err := decodeJSON(r, &request); err != nil {
		refuse(http.StatusBadRequest, registerCodeBadInput, "Malformed registration request.")
		return
	}
	if !registerIDValid(request.ID) {
		refuse(http.StatusOK, registerCodeIDInvalid, "The ID must be "+strconv.Itoa(RegisterIDMinBytes)+" to "+
			strconv.Itoa(RegisterIDMaxBytes)+" letters, digits or _.")
		return
	}
	if len(request.Password) < auth.MinPasswordBytes || len(request.Password) > auth.MaxPasswordBytes {
		refuse(http.StatusOK, registerCodePassword, "The password must be "+strconv.Itoa(auth.MinPasswordBytes)+
			" to "+strconv.Itoa(auth.MaxPasswordBytes)+" characters.")
		return
	}
	if !server.registerAttempts.Allow(clientIP(r)) {
		w.Header().Set("Retry-After", strconv.Itoa(int(registerAttemptRefill/time.Second)))
		refuse(http.StatusTooManyRequests, registerCodeLimited, "Too many registrations. Try again later.")
		return
	}
	if !server.registerCeiling.Allow(registerCeilingKey) {
		w.Header().Set("Retry-After", strconv.Itoa(int(registerCeilingRefill/time.Second)))
		refuse(http.StatusTooManyRequests, registerCodeLimited, "Registrations are paused for a moment. Try again later.")
		return
	}
	// The ceiling charges created accounts only: a refused create (a taken
	// id, a busy server, a store error) gives its token back, so a client
	// rotating addresses cannot drain everyone's allowance without
	// creating the accounts the ceiling exists to bound.
	created := false
	defer func() {
		if !created {
			server.registerCeiling.Return(registerCeilingKey)
		}
	}()
	// Account creation hashes with bcrypt: it shares the login's slots so
	// a registration burst can never starve logins of CPU.
	select {
	case server.passwordSlots <- struct{}{}:
		defer func() { <-server.passwordSlots }()
	default:
		w.Header().Set("Retry-After", "6")
		refuse(http.StatusTooManyRequests, registerCodeLimited, "The server is busy. Try again shortly.")
		return
	}
	info, err := creator.Create(r.Context(), request.ID, request.Password)
	switch {
	case errors.Is(err, auth.ErrAccountExists):
		refuse(http.StatusOK, registerCodeExists, "That ID is already taken.")
		return
	case errors.Is(err, auth.ErrAccountIDInvalid):
		refuse(http.StatusOK, registerCodeIDInvalid, "That ID cannot be used.")
		return
	case errors.Is(err, auth.ErrPasswordInvalid):
		refuse(http.StatusOK, registerCodePassword, "That password cannot be used.")
		return
	case err != nil:
		refuse(http.StatusInternalServerError, registerCodeInternal, "The account could not be created.")
		return
	}
	created = true
	server.history.Record(history.Event{
		Kind:     "account_registered",
		Category: "expected",
		Account:  info.ID,
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": info.ID})
}
