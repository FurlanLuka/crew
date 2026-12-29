package transcript

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func keep(t *testing.T, config, folder, id string, lines ...string) {
	t.Helper()
	path := filepath.Join(config, "projects", folder, id+".jsonl")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
}

func said(cwd, at, more string) string {
	return `{"type":"user","cwd":"` + cwd + `","timestamp":"` + at + `"` + more + `,"message":{"content":"x"}}`
}

func TestFind(t *testing.T) {
	config := t.TempDir()
	const dir, folder = "/w/shop/main", "-w-shop-main"
	const at = "2026-03-02T09:00:00Z"
	head := `{"type":"mode","mode":"normal"}`
	keep(t, config, folder, "own", head, said(dir, "2026-03-02T08:59:00Z", `,"isMeta":true`), said(dir, at, ""))
	keep(t, config, folder, "forked", said("/w/other", "2026-01-01T00:00:00Z", `,"forkedFrom":{"sessionId":"a"}`), said(dir, at, ""))
	keep(t, config, folder, "same-name", said("/w/shop-main", at, ""))
	keep(t, config, folder, "no-words", head)
	keep(t, config, folder, "agent-1", said(dir, at, ""))
	keep(t, config, "-w-shop-main-api", "elsewhere", said("/w/shop/main/api", at, ""))
	var got []string
	for _, c := range Find(config, dir) {
		got = append(got, c.ID+" "+c.From.Format("2006-01-02T15:04Z"))
	}
	if want := "forked 2026-03-02T09:00Z|own 2026-03-02T09:00Z"; strings.Join(got, "|") != want {
		t.Fatalf("%v, want %s", got, want)
	}
}

func TestFind_ALongPathAndALink(t *testing.T) {
	config, base := t.TempDir(), t.TempDir()
	base, err := filepath.EvalSymlinks(base)
	if err != nil {
		t.Fatal(err)
	}
	long := filepath.Join(base, strings.Repeat("d", 120), strings.Repeat("e", 120))
	if err := os.MkdirAll(long, 0o700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(base, "link")
	if err := os.Symlink(long, link); err != nil {
		t.Fatal(err)
	}
	name := notInFolderName.ReplaceAllString(long, "-")[:maxFolderName] + "-1a2b"
	keep(t, config, name, "own", said(long, "2026-03-02T09:00:00Z", ""))
	for _, dir := range []string{long, link} {
		if found := Find(config, dir); len(found) != 1 || found[0].ID != "own" {
			t.Fatalf("%s: %+v", dir, found)
		}
	}
}
