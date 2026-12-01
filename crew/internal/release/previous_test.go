package release

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/config"
)

func previousConfig(t *testing.T) string {
	t.Helper()
	saved := config.ConfigDir
	config.ConfigDir = t.TempDir()
	t.Cleanup(func() { config.ConfigDir = saved })
	src := t.TempDir()
	os.WriteFile(filepath.Join(src, "crew"), []byte("crew bytes"), 0o755)
	os.WriteFile(filepath.Join(src, "voiceos"), []byte("voice bytes"), 0o755)
	return src
}

// stash keeps version and backdates it, so the newest-first order is the
// order the test stashes in.
func stash(t *testing.T, src, version string, age time.Duration) {
	t.Helper()
	StashPrevious(version, filepath.Join(src, "crew"), filepath.Join(src, "voiceos"))
	at := time.Now().Add(-age)
	os.Chtimes(filepath.Join(PreviousDir(), version), at, at)
}

func TestStashPrevious_KeepsOnceAndPrunes(t *testing.T) {
	src := previousConfig(t)
	stash(t, src, "6.9.0", 4*time.Hour)
	stash(t, src, "7.0.5", 3*time.Hour)
	stash(t, src, "7.0.6", 2*time.Hour)

	os.WriteFile(filepath.Join(src, "crew"), []byte("rebuilt"), 0o755)
	stash(t, src, "7.0.6", 2*time.Hour)
	if data, _ := os.ReadFile(filepath.Join(PreviousDir(), "7.0.6", "crew")); string(data) != "crew bytes" {
		t.Errorf("a kept version was overwritten: %q", data)
	}

	stash(t, src, "8.0.0", time.Hour)
	var versions []string
	for _, p := range ListPrevious() {
		versions = append(versions, p.Version)
	}
	if len(versions) != 3 || versions[0] != "8.0.0" || versions[2] != "7.0.5" {
		t.Errorf("kept = %v, want the newest three", versions)
	}

	prev, ok := NewestBefore(8)
	if !ok || prev.Version != "7.0.6" || prev.Crew == "" || prev.Voice == "" {
		t.Errorf("NewestBefore(8) = %+v, %v", prev, ok)
	}
}

func TestNewestBefore_NoneKept(t *testing.T) {
	previousConfig(t)
	if p, ok := NewestBefore(8); ok {
		t.Errorf("got %+v", p)
	}
}

func TestIsReleaseVersion(t *testing.T) {
	for v, want := range map[string]bool{"7.0.6": true, "10.2.0": true, "pre-8.0": false, "dev": false, "dev-abc": false, "7.0": false, "": false} {
		if got := IsReleaseVersion(v); got != want {
			t.Errorf("%q: %v", v, got)
		}
	}
}

// InstallFile replaces target whole and leaves nothing staged; a source that
// cannot be read leaves target as it was.
func TestInstallFile(t *testing.T) {
	dir := t.TempDir()
	src, target := "/usr/bin/true", filepath.Join(dir, "bin", "crew")
	os.MkdirAll(filepath.Dir(target), 0o755)
	os.WriteFile(target, []byte("old"), 0o755)

	if err := InstallFile(filepath.Join(dir, "missing"), target); err == nil {
		t.Error("a missing source installed")
	}
	if data, _ := os.ReadFile(target); string(data) != "old" {
		t.Errorf("a failed install changed target: %q", data)
	}

	if err := InstallFile(src, target); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(target); err != nil || info.Size() < 100 || info.Mode()&0o100 == 0 {
		t.Errorf("target = %v, %v", info, err)
	}
	if _, err := os.Stat(target + ".new"); !os.IsNotExist(err) {
		t.Error("the staged copy was left behind")
	}
}
