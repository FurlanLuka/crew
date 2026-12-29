package voice

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/FurlanLuka/crew/crew/internal/config"
)

func isolateKeys(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("VOICEOS_KEYS_DIR", filepath.Join(dir, "keys"))
	t.Setenv("SONIOX_API_KEY", "")
	t.Setenv("ANTHROPIC_API_KEY", "")
	savedDir := config.ConfigDir
	config.ConfigDir = t.TempDir()
	t.Cleanup(func() { config.ConfigDir = savedDir })
	return filepath.Join(dir, "keys")
}

func TestSaveKey_OwnerOnlyAndTrimmed(t *testing.T) {
	dir := isolateKeys(t)

	if err := SaveKey("anthropic", "  sk-test \n"); err != nil {
		t.Fatal(err)
	}

	data, err := os.ReadFile(filepath.Join(dir, "anthropic.key"))
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "sk-test\n" {
		t.Errorf("saved %q, want %q", data, "sk-test\n")
	}
	info, _ := os.Stat(filepath.Join(dir, "anthropic.key"))
	if info.Mode().Perm() != 0o600 {
		t.Errorf("key file mode %v, want 0600", info.Mode().Perm())
	}
	dirInfo, _ := os.Stat(dir)
	if dirInfo.Mode().Perm() != 0o700 {
		t.Errorf("keys dir mode %v, want 0700", dirInfo.Mode().Perm())
	}
}

func TestSaveKey_Refusals(t *testing.T) {
	isolateKeys(t)

	for _, name := range []string{"openai", "discord"} {
		if err := SaveKey(name, "x"); err == nil {
			t.Errorf("%s, an unknown key name, was saved", name)
		}
	}
	if err := SaveKey("soniox", "   "); err == nil {
		t.Error("an empty key was saved")
	}
}

func TestInspectKeys_FileThenEnvThenMissing(t *testing.T) {
	isolateKeys(t)

	if got := MissingKeys(); len(got) != 1 || got[0] != "soniox" {
		t.Fatalf("missing = %v, want soniox", got)
	}

	if err := SaveKey("soniox", "from-file"); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SONIOX_API_KEY", "from-env")

	statuses := InspectKeys()
	if len(statuses) != 3 || !statuses[0].Set || statuses[0].Source != "file" {
		t.Errorf("statuses = %+v, want soniox set from file", statuses)
	}
	if err := os.Remove(KeyPath("soniox")); err != nil {
		t.Fatal(err)
	}
	if st := InspectKeys()[0]; !st.Set || st.Source != "env" {
		t.Errorf("soniox = %+v, want set from env", st)
	}
	if got := MissingKeys(); len(got) != 0 {
		t.Errorf("missing = %v, want none", got)
	}
}

// Chat's own keys are listed as optional, so Settings can say whether each
// is set, but never asked for or reported missing.
func TestKeys_AnthropicIsListedButNeverMissing(t *testing.T) {
	isolateKeys(t)
	t.Setenv("SONIOX_API_KEY", "from-env")

	if got := MissingKeys(); len(got) != 0 {
		t.Errorf("missing = %v, want none with only soniox set", got)
	}
	listed := false
	for _, st := range InspectKeys() {
		if st.Name == "anthropic" {
			listed = true
			if !st.Optional || st.Set {
				t.Errorf("anthropic = %+v, want optional, not set", st)
			}
		}
	}
	if !listed {
		t.Error("anthropic is not listed")
	}
	if !IsKeyName("anthropic") {
		t.Error("crew server keys set anthropic is refused")
	}
	if err := SaveKey("anthropic", "sk-test"); err != nil {
		t.Errorf("save anthropic: %v", err)
	}
	// The server reads anthropic.key alone: an env name here would promise what nothing reads.
	if names, ok := keyEnv["anthropic"]; ok {
		t.Errorf("anthropic has env names %v", names)
	}
}

func pointCheckAt(t *testing.T, url string) {
	t.Helper()
	saved := keyCheckURL["anthropic"]
	keyCheckURL["anthropic"] = url
	t.Cleanup(func() { keyCheckURL["anthropic"] = saved })
}

func TestSaveChecked(t *testing.T) {
	status := func(code int) string {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(code)
		}))
		t.Cleanup(server.Close)
		return server.URL
	}
	closed := httptest.NewServer(http.NotFoundHandler())
	closedURL := closed.URL
	closed.Close()

	cases := []struct {
		name         string
		url          string
		wantSaved    bool
		wantVerified bool
		wantErr      error
	}{
		{"accepted → saved, verified", status(http.StatusOK), true, true, nil},
		{"rejected → not saved", status(http.StatusUnauthorized), false, false, ErrKeyRejected},
		{"an outage → saved unverified", status(http.StatusServiceUnavailable), true, false, nil},
		{"offline → saved unverified", closedURL, true, false, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := isolateKeys(t)
			pointCheckAt(t, tc.url)

			verified, err := SaveChecked("anthropic", " sk-test ")

			if !errors.Is(err, tc.wantErr) || (tc.wantErr == nil && err != nil) {
				t.Errorf("err = %v, want %v", err, tc.wantErr)
			}
			if verified != tc.wantVerified {
				t.Errorf("verified = %v, want %v", verified, tc.wantVerified)
			}
			_, statErr := os.Stat(filepath.Join(dir, "anthropic.key"))
			if saved := statErr == nil; saved != tc.wantSaved {
				t.Errorf("saved = %v, want %v", saved, tc.wantSaved)
			}
		})
	}
}

func TestCheckKey(t *testing.T) {
	cases := []struct {
		name    string
		status  int
		wantErr error
		wantOK  bool
	}{
		{"accepted", http.StatusOK, nil, true},
		{"401 → rejected", http.StatusUnauthorized, ErrKeyRejected, false},
		{"403 → rejected", http.StatusForbidden, ErrKeyRejected, false},
		{"an outage → could not verify, not rejected", http.StatusServiceUnavailable, nil, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var gotAuth string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				gotAuth = r.Header.Get("x-api-key")
				w.WriteHeader(tc.status)
			}))
			defer server.Close()
			saved := keyCheckURL["anthropic"]
			keyCheckURL["anthropic"] = server.URL
			defer func() { keyCheckURL["anthropic"] = saved }()

			err := CheckKey("anthropic", "sk-test")

			if gotAuth != "sk-test" {
				t.Errorf("sent x-api-key %q", gotAuth)
			}
			switch {
			case tc.wantOK && err != nil:
				t.Errorf("err = %v, want nil", err)
			case tc.wantErr != nil && !errors.Is(err, tc.wantErr):
				t.Errorf("err = %v, want %v", err, tc.wantErr)
			case !tc.wantOK && tc.wantErr == nil && (err == nil || errors.Is(err, ErrKeyRejected)):
				t.Errorf("err = %v, want a could-not-verify error", err)
			}
		})
	}
}

func TestCheckKey_SonioxBearer(t *testing.T) {
	var gotAuth string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
	}))
	defer server.Close()
	saved := keyCheckURL["soniox"]
	keyCheckURL["soniox"] = server.URL
	defer func() { keyCheckURL["soniox"] = saved }()

	if err := CheckKey("soniox", "so-test"); err != nil {
		t.Fatal(err)
	}
	if gotAuth != "Bearer so-test" {
		t.Errorf("Authorization = %q", gotAuth)
	}
}

// Chat's keys are listed and settable, never asked for: a first
// start without them is not missing anything.
func TestKeys_TheTabsKeysAreListedButNeverMissing(t *testing.T) {
	isolateKeys(t)
	t.Setenv("SONIOX_API_KEY", "from-env")

	if got := MissingKeys(); len(got) != 0 {
		t.Errorf("missing = %v, want none without the tab's keys", got)
	}
	listed := map[string]KeyStatus{}
	for _, st := range InspectKeys() {
		listed[st.Name] = st
	}
	for _, name := range []string{JevKey, "anthropic"} {
		st, ok := listed[name]
		if !ok || !st.Optional || st.Set {
			t.Errorf("%s = %+v (listed %v), want listed, optional, not set", name, st, ok)
		}
		if !IsKeyName(name) {
			t.Errorf("crew server keys set %s is refused", name)
		}
	}
	if listed["soniox"].Optional {
		t.Error("soniox is marked optional")
	}
}

// No check costs nothing for Jev's key: it is saved as given.
func TestSaveChecked_JevKeyIsSavedUnchecked(t *testing.T) {
	isolateKeys(t)

	verified, err := SaveChecked(JevKey, "jev-test")
	if err != nil || !verified {
		t.Fatalf("SaveChecked = %v, %v; want verified", verified, err)
	}
	if got := readKey(JevKey); got != "jev-test" {
		t.Errorf("saved %q", got)
	}
}

// The keys of the hosted service the tab used before it ran inside crew.
func TestKeys_TheRetiredKeysAreRefused(t *testing.T) {
	isolateKeys(t)

	for _, name := range []string{"genui", "genui-announce"} {
		if IsKeyName(name) || SaveKey(name, "old") == nil {
			t.Errorf("crew server keys set %s is still taken", name)
		}
	}
}

func TestRemoveBesideKeys_TakesItsFileAndKeepsTheKeys(t *testing.T) {
	for name, remove := range map[string]func() error{"push.json": RemovePushFile, "discord.key": RemoveDiscordToken} {
		t.Run(name, func(t *testing.T) {
			isolateKeys(t)

			if err := remove(); err != nil {
				t.Fatalf("with no file: %v", err)
			}
			if err := SaveKey("soniox", "kept"); err != nil {
				t.Fatal(err)
			}
			file := filepath.Join(KeysDir(), name)
			if err := os.WriteFile(file, []byte("{}"), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := remove(); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(file); !os.IsNotExist(err) {
				t.Errorf("%s is still there: %v", name, err)
			}
			if got := readKey("soniox"); got != "kept" {
				t.Errorf("the Soniox key is %q", got)
			}
		})
	}
}
