/*
===========================================================================

register_test.go - title account registration (SRO_ACCOUNT_REGISTRATION)

Both switch settings: off serves the native title (GET says disabled,
POST refuses and creates nothing); on creates an account the login path
accepts at once, refuses a taken id case-insensitively, rejects a bad id
or password before the per-address allowance is spent, and paces the
rest per address and, for rotating addresses, with the whole Agent's
taken-id and creation ceilings.

===========================================================================
*/

package agentserver

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"
	"opensro.online/server/internal/security/auth"
)

/*
================
registerFixture

An Agent over the real account store, with the registration switch set.
================
*/
func registerFixture(t *testing.T, enabled bool) (agentFixture, *auth.Accounts) {
	t.Helper()
	accounts, err := auth.OpenAccountsWith(
		filepath.Join(t.TempDir(), "accounts.db"),
		auth.AccountsOptions{BcryptCost: bcrypt.MinCost},
	)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = accounts.Close() })
	fixture := newAgentFixture(
		t,
		http.NotFoundHandler(),
		http.NotFoundHandler(),
		func(config *Config) {
			config.Accounts = accounts
			config.AccountRegistration = enabled
		},
	)
	return fixture, accounts
}

/*
================
registerAnswer

One POST /title/register; the status and the decoded body.
================
*/
func registerAnswer(t *testing.T, fixture agentFixture, body string) (int, map[string]any) {
	t.Helper()
	response := performJSON(t, fixture.handler, http.MethodPost, registerPath, body, "")
	return response.Code, decodeObject(t, response)
}

/*
================
registerEnabled

What GET /title/register says.
================
*/
func registerEnabled(t *testing.T, fixture agentFixture) bool {
	t.Helper()
	response := performJSON(t, fixture.handler, http.MethodGet, registerPath, "", "")
	if response.Code != http.StatusOK {
		t.Fatalf("GET status = %d, body = %s", response.Code, response.Body.String())
	}
	enabled, ok := decodeObject(t, response)["enabled"].(bool)
	if !ok {
		t.Fatalf("GET body has no enabled flag: %s", response.Body.String())
	}
	return enabled
}

/*
================
TestRegisterOffIsNative
================
*/
func TestRegisterOffIsNative(t *testing.T) {
	fixture, accounts := registerFixture(t, false)
	if registerEnabled(t, fixture) {
		t.Fatal("GET reports registration enabled with the switch off")
	}
	status, body := registerAnswer(t, fixture, `{"id":"newbie","password":"password1"}`)
	if status != http.StatusNotFound || body["code"] != registerCodeDisabled {
		t.Fatalf("POST = %d %v, want 404 %s", status, body, registerCodeDisabled)
	}
	if _, err := accounts.Lookup("newbie"); err == nil {
		t.Fatal("a disabled registration created an account")
	}
}

/*
================
TestRegisterCreatesLoginAccount
================
*/
func TestRegisterCreatesLoginAccount(t *testing.T) {
	fixture, accounts := registerFixture(t, true)
	if !registerEnabled(t, fixture) {
		t.Fatal("GET reports registration disabled with the switch on")
	}
	status, body := registerAnswer(t, fixture, `{"id":"Newbie_01","password":"password1"}`)
	if status != http.StatusOK || body["ok"] != true || body["id"] != "Newbie_01" {
		t.Fatalf("POST = %d %v, want ok for Newbie_01", status, body)
	}
	valid, err := accounts.Verify(context.Background(), "Newbie_01", "password1")
	if err != nil || !valid {
		t.Fatalf("the new account does not verify: valid=%v err=%v", valid, err)
	}
	// The login path resolves the typed id case-insensitively to the stored one.
	if stored, _, found := accounts.Credential("newbie_01"); !found || stored != "Newbie_01" {
		t.Fatalf("Credential(newbie_01) = %q %v", stored, found)
	}
	status, body = registerAnswer(t, fixture, `{"id":"NEWBIE_01","password":"password2"}`)
	if status != http.StatusOK || body["ok"] != false || body["code"] != registerCodeExists {
		t.Fatalf("taken id = %d %v, want %s", status, body, registerCodeExists)
	}
}

/*
================
TestRegisterRejectsShapeBeforeAllowance

A bad id or password is refused without spending the address's
allowance: after more shape refusals than the burst, a valid
registration still succeeds.
================
*/
func TestRegisterRejectsShapeBeforeAllowance(t *testing.T) {
	fixture, _ := registerFixture(t, true)
	cases := []struct {
		body string
		code string
	}{
		{`{"id":"abc","password":"password1"}`, registerCodeIDInvalid},
		{`{"id":"seventeen_chars_x","password":"password1"}`, registerCodeIDInvalid},
		{`{"id":"has space","password":"password1"}`, registerCodeIDInvalid},
		{`{"id":"trần","password":"password1"}`, registerCodeIDInvalid},
		{`{"id":"__open_dev__","password":"password1"}`, registerCodeIDInvalid},
		{`{"id":"shortpw","password":"seven77"}`, registerCodePassword},
	}
	for _, c := range cases {
		status, body := registerAnswer(t, fixture, c.body)
		if status != http.StatusOK || body["code"] != c.code {
			t.Fatalf("%s = %d %v, want %s", c.body, status, body, c.code)
		}
	}
	status, body := registerAnswer(t, fixture, `{"id":"__open_dev_","password":"password1"}`)
	if status != http.StatusOK || body["ok"] != true {
		t.Fatalf("valid registration after shape refusals = %d %v", status, body)
	}
	status, body = registerAnswer(t, fixture, `{"id":"newbie","password":"password1","email":"x"}`)
	if status != http.StatusBadRequest || body["code"] != registerCodeBadInput {
		t.Fatalf("unknown field = %d %v, want 400 %s", status, body, registerCodeBadInput)
	}
}

/*
================
TestRegisterPacesPerAddress
================
*/
func TestRegisterPacesPerAddress(t *testing.T) {
	fixture, _ := registerFixture(t, true)
	for i := range registerAttemptBurst {
		// Taken ids spend the allowance as well: they reveal what exists.
		status, body := registerAnswer(t, fixture, `{"id":"repeat","password":"password1"}`)
		if status != http.StatusOK {
			t.Fatalf("attempt %d = %d %v", i, status, body)
		}
	}
	status, body := registerAnswer(t, fixture, `{"id":"another","password":"password1"}`)
	if status != http.StatusTooManyRequests || body["code"] != registerCodeLimited {
		t.Fatalf("attempt past the burst = %d %v, want 429 %s", status, body, registerCodeLimited)
	}
}

/*
================
spoofedRegister

One registration of id through the loopback edge, claiming the i-th
address in X-Forwarded-For: a client rotating its per-address key.
================
*/
func spoofedRegister(fixture agentFixture, id string, i int) *httptest.ResponseRecorder {
	body := fmt.Sprintf(`{"id":%q,"password":"password1"}`, id)
	request := httptest.NewRequest(http.MethodPost, registerPath, strings.NewReader(body))
	request.RemoteAddr = "127.0.0.1:40000"
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-Forwarded-For", fmt.Sprintf("203.0.113.%d", i%250+1))
	declareBrowser(request)
	response := httptest.NewRecorder()
	fixture.handler.ServeHTTP(response, request)
	return response
}

/*
================
TestRegisterCeilingBoundsRotatingAddresses

A client behind the loopback edge that rotates its X-Forwarded-For gets
a fresh per-address bucket each time; the whole-Agent ceiling still
stops it after registerCeilingBurst accounts.
================
*/
func TestRegisterCeilingBoundsRotatingAddresses(t *testing.T) {
	fixture, accounts := registerFixture(t, true)
	post := func(i int) *httptest.ResponseRecorder {
		return spoofedRegister(fixture, fmt.Sprintf("spoof%03d", i), i)
	}
	for i := range registerCeilingBurst {
		if response := post(i); response.Code != http.StatusOK {
			t.Fatalf("registration %d = %d %s", i, response.Code, response.Body.String())
		}
	}
	response := post(registerCeilingBurst)
	if response.Code != http.StatusTooManyRequests || decodeObject(t, response)["code"] != registerCodeLimited {
		t.Fatalf("registration past the ceiling = %d %s, want 429 %s",
			response.Code, response.Body.String(), registerCodeLimited)
	}
	if _, err := accounts.Lookup(fmt.Sprintf("spoof%03d", registerCeilingBurst)); err == nil {
		t.Fatal("the registration past the ceiling created an account")
	}
}

/*
================
TestRegisterProbeCeilingBoundsTakenIDReplays

A client rotating addresses and replaying a taken id learns the answer
registerProbeBurst times across the whole Agent, then is refused: which
ids exist is never an unbounded oracle.
================
*/
func TestRegisterProbeCeilingBoundsTakenIDReplays(t *testing.T) {
	fixture, accounts := registerFixture(t, true)
	if _, err := accounts.Create(context.Background(), "taken", "password1"); err != nil {
		t.Fatal(err)
	}
	for i := range registerProbeBurst {
		response := spoofedRegister(fixture, "taken", i)
		if response.Code != http.StatusOK || decodeObject(t, response)["code"] != registerCodeExists {
			t.Fatalf("taken id %d = %d %s, want %s", i, response.Code, response.Body.String(), registerCodeExists)
		}
	}
	response := spoofedRegister(fixture, "taken", registerProbeBurst)
	if response.Code != http.StatusTooManyRequests || decodeObject(t, response)["code"] != registerCodeLimited {
		t.Fatalf("taken id past the probe ceiling = %d %s, want 429 %s",
			response.Code, response.Body.String(), registerCodeLimited)
	}
}

/*
================
TestRegisterTakenIDsNeverSpendCreations

Taken-id replays charge only the probe ceiling: after them the whole
creation burst is still there for new accounts, and the creation
ceiling alone then refuses.
================
*/
func TestRegisterTakenIDsNeverSpendCreations(t *testing.T) {
	fixture, accounts := registerFixture(t, true)
	if _, err := accounts.Create(context.Background(), "taken", "password1"); err != nil {
		t.Fatal(err)
	}
	replays := registerProbeBurst - registerCeilingBurst - 1
	for i := range replays {
		if response := spoofedRegister(fixture, "taken", i); response.Code != http.StatusOK {
			t.Fatalf("taken id %d = %d %s", i, response.Code, response.Body.String())
		}
	}
	for i := range registerCeilingBurst {
		response := spoofedRegister(fixture, fmt.Sprintf("fresh%03d", i), replays+i)
		if response.Code != http.StatusOK || decodeObject(t, response)["ok"] != true {
			t.Fatalf("new account %d after the replays = %d %s", i, response.Code, response.Body.String())
		}
	}
	response := spoofedRegister(fixture, "onemore", replays+registerCeilingBurst)
	if response.Code != http.StatusTooManyRequests || decodeObject(t, response)["code"] != registerCodeLimited {
		t.Fatalf("account past the creation ceiling = %d %s, want 429", response.Code, response.Body.String())
	}
	if _, err := accounts.Lookup("onemore"); err == nil {
		t.Fatal("the creation ceiling let an account through")
	}
}

/*
================
TestRegisterClientKeyIsTheEdgesHop

Behind the loopback edge the key is the right-most X-Forwarded-For
entry (the one an appending edge wrote); a network peer is keyed on
itself whatever it claims; an unusable hop falls back to X-Real-IP,
then the peer.
================
*/
func TestRegisterClientKeyIsTheEdgesHop(t *testing.T) {
	cases := []struct {
		remote, forwarded, realIP, want string
	}{
		{"127.0.0.1:40000", "203.0.113.9, 198.51.100.7", "", "198.51.100.7"},
		{"127.0.0.1:40000", "198.51.100.7", "", "198.51.100.7"},
		{"192.0.2.5:5000", "203.0.113.9", "203.0.113.8", "192.0.2.5"},
		{"127.0.0.1:40000", "203.0.113.9, not-an-ip", "198.51.100.8", "198.51.100.8"},
		{"[::1]:40000", "", "", "::1"},
	}
	for _, c := range cases {
		request := httptest.NewRequest(http.MethodPost, registerPath, nil)
		request.RemoteAddr = c.remote
		if c.forwarded != "" {
			request.Header.Set("X-Forwarded-For", c.forwarded)
		}
		if c.realIP != "" {
			request.Header.Set("X-Real-IP", c.realIP)
		}
		if got := registerClientKey(request); got != c.want {
			t.Fatalf("registerClientKey(%s, XFF %q, X-Real-IP %q) = %q, want %q",
				c.remote, c.forwarded, c.realIP, got, c.want)
		}
	}
	// An edge that appends its hop as a field line of its own, after the
	// client's: the edge's line is still the right-most hop.
	request := httptest.NewRequest(http.MethodPost, registerPath, nil)
	request.RemoteAddr = "127.0.0.1:40000"
	request.Header.Add("X-Forwarded-For", "203.0.113.9")
	request.Header.Add("X-Forwarded-For", "198.51.100.7")
	if got := registerClientKey(request); got != "198.51.100.7" {
		t.Fatalf("two X-Forwarded-For lines keyed %q, want the edge's 198.51.100.7", got)
	}
}

/*
================
TestRegisterPrependedAddressesShareTheEdgesBucket

A client behind an appending edge that rotates the X-Forwarded-For
entries it sends itself still lands in the bucket of the address the
edge appended, so the per-address pacer stops it after the burst.
================
*/
func TestRegisterPrependedAddressesShareTheEdgesBucket(t *testing.T) {
	fixture, _ := registerFixture(t, true)
	post := func(i int) *httptest.ResponseRecorder {
		body := fmt.Sprintf(`{"id":"edge%03d","password":"password1"}`, i)
		request := httptest.NewRequest(http.MethodPost, registerPath, strings.NewReader(body))
		request.RemoteAddr = "127.0.0.1:40000"
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("X-Forwarded-For", fmt.Sprintf("203.0.113.%d, 198.51.100.7", i+1))
		declareBrowser(request)
		response := httptest.NewRecorder()
		fixture.handler.ServeHTTP(response, request)
		return response
	}
	for i := range registerAttemptBurst {
		if response := post(i); response.Code != http.StatusOK {
			t.Fatalf("registration %d = %d %s", i, response.Code, response.Body.String())
		}
	}
	response := post(registerAttemptBurst)
	if response.Code != http.StatusTooManyRequests || decodeObject(t, response)["code"] != registerCodeLimited {
		t.Fatalf("rotated prepended address = %d %s, want 429 %s",
			response.Code, response.Body.String(), registerCodeLimited)
	}
}

/*
================
TestRegisterNeedsCreatingStore

A store that cannot create accounts (a fixed catalog) keeps
registration off whatever the switch says.
================
*/
func TestRegisterNeedsCreatingStore(t *testing.T) {
	fixture := newAgentFixture(
		t,
		http.NotFoundHandler(),
		http.NotFoundHandler(),
		func(config *Config) { config.AccountRegistration = true },
	)
	if registerEnabled(t, fixture) {
		t.Fatal("GET reports registration enabled over a store that cannot create")
	}
}
