package voice

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/debug"
)

// Voice OS reads its API keys from files, never from the shell: an exported
// ANTHROPIC_API_KEY would switch every Claude Code session to per-token billing.
// KeyNames are the keys Voice OS uses today: the ones listed, asked for and
// reported missing.
var KeyNames = []string{"soniox"}

// OptionalKeyNames are taken by crew server keys set but never asked for or
// reported missing: the announcer's Anthropic key (it words the news without
// one), and the Voice OS tab's two generative-ui keys — genui reaches the page
// (the session server binds it to the page's origin), genui-announce never
// leaves the server.
var OptionalKeyNames = []string{"anthropic", GenuiKey, GenuiAnnounceKey}

const (
	GenuiKey         = "genui"
	GenuiAnnounceKey = "genui-announce"
)

// listedKeyNames are the keys crew server keys lists: the ones Voice OS reads.
// The Anthropic key stays out of the list while nothing but the announcer's
// wording reads it.
func listedKeyNames() []string {
	return append(append([]string{}, KeyNames...), GenuiKey, GenuiAnnounceKey)
}

// SettableKeyNames is every key crew server keys set takes.
func SettableKeyNames() []string {
	return append(append([]string{}, KeyNames...), OptionalKeyNames...)
}

// keyEnv is what Voice OS also accepts in its own environment, per key. Voice OS reads the Anthropic
// key from its file alone, so it has no entry.
var keyEnv = map[string][]string{
	"soniox": {"SONIOX_API_KEY"},
}

var keyUse = map[string]string{
	"anthropic":      "words the Voice OS tab's announcements (Claude API); plain lines without it",
	"soniox":         "speech-to-text for dictation (Soniox)",
	GenuiKey:         "the Voice OS tab's generative-ui session server (browser key)",
	GenuiAnnounceKey: "news to the Voice OS tab through generative-ui (server key, never sent to the page)",
}

// ErrKeyRejected is the service saying no: the key is wrong, not the network.
var ErrKeyRejected = errors.New("the key was rejected")

type KeyStatus struct {
	Name string `json:"name"`
	Set  bool   `json:"set"`
	// Optional keys are listed but never asked for or reported missing.
	Optional bool `json:"optional,omitempty"`
	// file or env; empty when not set.
	Source string `json:"source"`
	Path   string `json:"path"`
	Use    string `json:"use"`
}

// KeysDir matches Voice OS's own lookup (src/config.ts).
func KeysDir() string {
	if dir := os.Getenv("VOICEOS_KEYS_DIR"); dir != "" {
		return dir
	}
	home, err := os.UserHomeDir()
	if err != nil {
		home = os.Getenv("HOME")
	}
	return filepath.Join(home, ".config", "crew-voiceos")
}

func KeyPath(name string) string { return filepath.Join(KeysDir(), name+".key") }

// IsKeyName says whether crew server keys set takes the name.
func IsKeyName(name string) bool {
	for _, known := range SettableKeyNames() {
		if name == known {
			return true
		}
	}
	return false
}

func readKey(name string) string {
	data, err := os.ReadFile(KeyPath(name))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func InspectKeys() []KeyStatus {
	names := listedKeyNames()
	statuses := make([]KeyStatus, 0, len(names))
	for _, name := range names {
		st := KeyStatus{Name: name, Path: KeyPath(name), Use: keyUse[name], Optional: !isRequired(name)}
		switch {
		case readKey(name) != "":
			st.Set, st.Source = true, "file"
		case envKey(name) != "":
			st.Set, st.Source = true, "env"
		}
		statuses = append(statuses, st)
	}
	return statuses
}

func envKey(name string) string {
	for _, variable := range keyEnv[name] {
		if value := os.Getenv(variable); value != "" {
			return value
		}
	}
	return ""
}

func isRequired(name string) bool {
	for _, required := range KeyNames {
		if name == required {
			return true
		}
	}
	return false
}

// MissingKeys names the keys Voice OS would start without.
func MissingKeys() []string {
	var missing []string
	for _, st := range InspectKeys() {
		if !st.Set && !st.Optional {
			missing = append(missing, st.Name)
		}
	}
	return missing
}

// SaveKey writes the key readable by its owner only; the directory likewise.
// The optional Discord token goes through it too, without being one of KeyNames.
func SaveKey(name, value string) error {
	value = strings.TrimSpace(value)
	if !IsKeyName(name) && name != DiscordKey {
		return fmt.Errorf("unknown key %q (want %s)", name, strings.Join(SettableKeyNames(), " or "))
	}
	if value == "" {
		return errors.New("the key is empty")
	}
	if err := os.MkdirAll(KeysDir(), 0o700); err != nil {
		return err
	}
	debug.Log("voice", "save %s key to %s", name, KeyPath(name))
	return os.WriteFile(KeyPath(name), []byte(value+"\n"), 0o600)
}

// keyCheckURL is a var so tests point the check at a local server.
var keyCheckURL = map[string]string{
	"anthropic": "https://api.anthropic.com/v1/models?limit=1",
	"soniox":    "https://api.soniox.com/v1/models",
}

var keyCheckClient = &http.Client{Timeout: 10 * time.Second}

// CheckKey asks the service whether it takes the key. Only a 401 or 403 is
// ErrKeyRejected; anything else (offline, an outage) is a plain error, so the
// caller can keep a key it could not verify.
func CheckKey(name, value string) error {
	if keyCheckURL[name] == "" {
		return errNoCheck
	}
	req, err := http.NewRequest(http.MethodGet, keyCheckURL[name], nil)
	if err != nil {
		return err
	}
	switch name {
	case "anthropic":
		req.Header.Set("x-api-key", value)
		req.Header.Set("anthropic-version", "2023-06-01")
	case "soniox":
		req.Header.Set("Authorization", "Bearer "+value)
	}
	// The key itself is never logged.
	debug.Log("voice", "check %s key: GET %s", name, keyCheckURL[name])
	resp, err := keyCheckClient.Do(req)
	if err != nil {
		debug.Log("voice", "check %s key: %v", name, err)
		return err
	}
	defer resp.Body.Close()
	debug.Log("voice", "check %s key: %d", name, resp.StatusCode)
	switch {
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return ErrKeyRejected
	case resp.StatusCode >= 200 && resp.StatusCode < 300:
		return nil
	default:
		return fmt.Errorf("could not verify: %s answered %d", name, resp.StatusCode)
	}
}

// errNoCheck: the generative-ui keys have no check that costs nothing — the
// only question the session server answers is a new session.
var errNoCheck = errors.New("no check for this key")

// SaveChecked keeps a key the service accepts, or one it could not be asked
// about (offline, an outage): verified says which. A key with no check (the
// generative-ui ones) is saved as given. A rejected key is not written —
// ErrKeyRejected.
func SaveChecked(name, value string) (verified bool, err error) {
	value = strings.TrimSpace(value)
	checkErr := CheckKey(name, value)
	if errors.Is(checkErr, errNoCheck) {
		checkErr = nil
	}
	if errors.Is(checkErr, ErrKeyRejected) {
		return false, checkErr
	}
	if err := SaveKey(name, value); err != nil {
		return false, err
	}
	return checkErr == nil, nil
}
