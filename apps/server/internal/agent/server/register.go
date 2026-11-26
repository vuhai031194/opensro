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
taken ids and how much bcrypt work it can cause. Behind it, for a client
that rotates its address key, two whole-Agent ceilings: one charged for
every taken-id check (what all clients may learn), one charged only for
created accounts (how fast the store fills; refused attempts cannot
spend it). A taken id is answered by lookup, before any bcrypt work.

===========================================================================
*/

package agentserver

import (
	"context"
	"errors"
	"net"
	"net/http"
	"strconv"
	"strings"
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

	// The per-address key is only as good as the edge's forwarding header
	// (registerClientKey: an edge that passes a client's X-Forwarded-For
	// through lets the client choose it), so two whole-Agent ceilings
	// stand behind it, whatever addresses requests claim:
	//
	// registerProbeBurst attempts that reach the taken-id check, then one
	// every registerProbeRefill. Charged for every such attempt and never
	// given back: it bounds what all clients together learn about which
	// ids exist.
	registerProbeBurst  = 60
	registerProbeRefill = 5 * time.Second

	// registerCeilingBurst created accounts, then one every
	// registerCeilingRefill. Charged only for an account actually created
	// (a failed create gives its token back), so replaying taken ids can
	// never spend it; it bounds how fast the store can be filled.
	registerCeilingBurst  = 20
	registerCeilingRefill = 30 * time.Second

	// registerGlobalKey is the one bucket of each whole-Agent ceiling.
	registerGlobalKey = "all"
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
newRegisterGlobal

A whole-Agent registration ceiling: one bucket, registerGlobalKey.
================
*/
func newRegisterGlobal(now func() time.Time, burst int, refill time.Duration) *loginLimiter {
	return &loginLimiter{keyed: pacer.New(pacer.Config{
		Burst:   burst,
		Refill:  refill,
		MaxKeys: 1,
		Now:     now,
	})}
}

/*
================
registerClientKey

The per-address key for registration. From a network peer it is the
peer itself. From the loopback edge it is the right-most X-Forwarded-For
entry, the one the edge appended: a client can prepend entries but not
replace the edge's own (clientIP takes the left-most, which an appending
edge leaves to the client). An edge that passes the client's header
through untouched still lets the client choose; such an edge must set
X-Forwarded-For itself, and the whole-Agent ceilings bound it meanwhile.
================
*/
func registerClientKey(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	if peer := net.ParseIP(host); peer == nil || !peer.IsLoopback() {
		return host
	}
	// Every field line counts: an edge may append its hop as a line of its
	// own after the client's, and Header.Get would read only the first.
	if forwarded := strings.TrimSpace(strings.Join(r.Header.Values("X-Forwarded-For"), ",")); forwarded != "" {
		hops := strings.Split(forwarded, ",")
		if ip := net.ParseIP(strings.TrimSpace(hops[len(hops)-1])); ip != nil {
			return ip.String()
		}
	}
	if realIP := net.ParseIP(strings.TrimSpace(r.Header.Get("X-Real-IP"))); realIP != nil {
		return realIP.String()
	}
	return host
}

/*
================
registerIDTaken

Whether id (ASCII case ignored) names a stored account, a disabled one
included. A plain lookup: a taken id is answered without bcrypt work,
so replaying taken ids never holds the password slots logins need.
================
*/
func (server *Server) registerIDTaken(id string) bool {
	if store, ok := server.accounts.(blockAuthority); ok {
		_, _, found := store.CredentialAny(id)
		return found
	}
	_, _, found := server.accounts.Credential(id)
	return found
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
	if !server.registerAttempts.Allow(registerClientKey(r)) {
		w.Header().Set("Retry-After", strconv.Itoa(int(registerAttemptRefill/time.Second)))
		refuse(http.StatusTooManyRequests, registerCodeLimited, "Too many registrations. Try again later.")
		return
	}
	if !server.registerProbes.Allow(registerGlobalKey) {
		w.Header().Set("Retry-After", strconv.Itoa(int(registerProbeRefill/time.Second)))
		refuse(http.StatusTooManyRequests, registerCodeLimited, "Registrations are paused for a moment. Try again later.")
		return
	}
	if server.registerIDTaken(request.ID) {
		refuse(http.StatusOK, registerCodeExists, "That ID is already taken.")
		return
	}
	if !server.registerCeiling.Allow(registerGlobalKey) {
		w.Header().Set("Retry-After", strconv.Itoa(int(registerCeilingRefill/time.Second)))
		refuse(http.StatusTooManyRequests, registerCodeLimited, "Registrations are paused for a moment. Try again later.")
		return
	}
	// The creation ceiling charges created accounts only: a create that
	// fails (a busy server, a racing registration, a store error) gives its
	// token back.
	created := false
	defer func() {
		if !created {
			server.registerCeiling.Return(registerGlobalKey)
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
		// Another registration took the id between the check and the insert.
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
