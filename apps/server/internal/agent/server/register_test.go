/*
===========================================================================

register_test.go - title account registration (SRO_ACCOUNT_REGISTRATION)

Both switch settings: off serves the native title (GET says disabled,
POST refuses and creates nothing); on creates an account the login path
accepts at once, refuses a taken id case-insensitively, rejects a bad id
or password before the per-address allowance is spent, and paces the
rest per address and, for rotating addresses, for the whole Agent.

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
TestRegisterCeilingChargesOnlyCreatedAccounts

Refused creates give the ceiling's token back: a client rotating
addresses and replaying a taken id, far past the burst, leaves the
whole Agent's allowance for the next real registration.
================
*/
func TestRegisterCeilingChargesOnlyCreatedAccounts(t *testing.T) {
	fixture, accounts := registerFixture(t, true)
	if _, err := accounts.Create(context.Background(), "taken", "password1"); err != nil {
		t.Fatal(err)
	}
	for i := range 3 * registerCeilingBurst {
		response := spoofedRegister(fixture, "taken", i)
		if response.Code != http.StatusOK || decodeObject(t, response)["code"] != registerCodeExists {
			t.Fatalf("taken id %d = %d %s, want %s", i, response.Code, response.Body.String(), registerCodeExists)
		}
	}
	response := spoofedRegister(fixture, "realplayer", 3*registerCeilingBurst)
	if response.Code != http.StatusOK || decodeObject(t, response)["ok"] != true {
		t.Fatalf("a real registration after the replays = %d %s", response.Code, response.Body.String())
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
