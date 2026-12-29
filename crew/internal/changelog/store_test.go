package changelog

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/FurlanLuka/crew/crew/internal/config"
)

func onDisk(t *testing.T) {
	t.Helper()
	prev := config.ConfigDir
	config.ConfigDir = t.TempDir()
	t.Cleanup(func() { config.ConfigDir = prev })
}

const key = "store-front--main"

func record(t *testing.T, id string, evs ...Event) {
	t.Helper()
	release, err := Lock(key)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if err := UpdateLocked(key, "store-front/main", func(f *File) error {
		f.Record(Main, Batch{ID: id, Events: evs})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, key string) string {
	t.Helper()
	f, err := Load(key, "")
	if err != nil {
		t.Fatal(err)
	}
	items, err := Items(key, f)
	if err != nil {
		t.Fatal(err)
	}
	return (&play{t: t, f: f, items: items}).shape()
}

// A write that stopped between the two files leaves lines nobody counts: the
// next one takes their place.
func TestStore_AnUnfinishedWriteIsCutOff(t *testing.T) {
	onDisk(t)
	record(t, "1", you("A"), begins("Alerts"), said("a1"), ended("A"))
	file, _ := os.OpenFile(itemsPath(key, 0), os.O_APPEND|os.O_WRONLY, 0)
	file.WriteString(`{"seq":3,"kind":"said","text":"lost"}` + "\n" + `{"seq":4,"te`)
	file.Close()
	if got := read(t, key); got != "1 open* Alerts: A, a1" {
		t.Fatal(got)
	}
	record(t, "2", you("B"), mark("same"), ended("B"))
	if got := read(t, key); got != "1 open* Alerts: A, a1, B" {
		t.Fatal(got)
	}
}

func TestStore_IsPrivate(t *testing.T) {
	onDisk(t)
	record(t, "1", you("A"), begins("Alerts"), ended("A"))
	SetPaused("limit", start)
	filepath.Walk(Dir(), func(path string, info os.FileInfo, err error) error {
		if info.Mode().Perm()&0o077 != 0 {
			t.Errorf("%s is %v", path, info.Mode())
		}
		return nil
	})
	if ReadPaused() != "limit" || SetPaused("", start) != nil || SetPaused("", start) != nil || ReadPaused() != "" {
		t.Fatal("paused not kept or not cleared")
	}
}

func TestStore_DroppedWordsAreOffTheDisk(t *testing.T) {
	onDisk(t)
	record(t, "1", you("secret plan"), begins("Alerts"), ended("secret plan"))
	record(t, "2", you("B"), begins("Retries"), ended("B"))
	if err := UpdateLocked(key, "store-front/main", func(f *File) error { _, err := f.Rename(1, "Mine"); return err }); err != nil {
		t.Fatal(err)
	}
	if _, err := DropEntryLocked(key, "store-front/main", 1); err != nil {
		t.Fatal(err)
	}
	if got := read(t, key); got != "2 open* Retries: B" {
		t.Fatal(got)
	}
	filepath.Walk(Dir(), func(path string, info os.FileInfo, err error) error {
		if data, err := os.ReadFile(path); err == nil && strings.Contains(string(data), "secret") {
			t.Errorf("%s still holds it: %s", path, data)
		}
		return nil
	})
	record(t, "3", you("C"), mark("same"), ended("C"))
	if got := read(t, key); got != "2 open* Retries: B, C" {
		t.Fatal(got)
	}
}

func TestStore_LeftoversOfAnEarlierWriteAreCleared(t *testing.T) {
	onDisk(t)
	record(t, "1", you("A"), begins("Alerts"), ended("A"))
	left := itemsPath(key, 7)
	if err := os.WriteFile(left, []byte("deleted words"), 0o600); err != nil {
		t.Fatal(err)
	}
	record(t, "2", you("B"), mark("same"), ended("B"))
	if _, err := os.Stat(left); !os.IsNotExist(err) {
		t.Fatalf("still there: %v", err)
	}
}

func TestStore_AnEntryWithNothingRecordedIsDeleted(t *testing.T) {
	onDisk(t)
	if err := UpdateLocked(key, "store-front/main", func(f *File) error { _, err := f.Add("By hand", start); return err }); err != nil {
		t.Fatal(err)
	}
	if _, err := DropEntryLocked(key, "store-front/main", 1); err != nil {
		t.Fatal(err)
	}
	if got := read(t, key); got != "" {
		t.Fatal(got)
	}
}

func TestArchive(t *testing.T) {
	onDisk(t)
	record(t, "1", you("A"), begins("Alerts"), ended("A"))
	if err := Archive(key, start); err != nil {
		t.Fatal(err)
	}
	if Exists(key) || len(Keys()) != 1 || !IsArchived(Keys()[0]) {
		t.Fatalf("%v", Keys())
	}
	if got := read(t, Keys()[0]); got != "1 left Alerts: A" {
		t.Fatal(got)
	}
	record(t, "1", you("B"), begins("Anew"), ended("B"))
	if got := read(t, key); got != "1 open* Anew: B" {
		t.Fatal(got)
	}
	for _, bad := range []string{key, "../x~20260302T090000Z", "~20260302T090000Z", key + "~x"} {
		if IsArchived(bad) {
			t.Errorf("%q taken for a removed changelog", bad)
		}
	}
}
