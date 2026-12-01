package workspace

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func chatHome(t *testing.T) string {
	t.Helper()
	setupTestConfig(t)
	home := t.TempDir()
	t.Setenv("HOME", home)
	return home
}

func TestChats_AddListRemove(t *testing.T) {
	home := chatHome(t)
	notes := filepath.Join(home, "notes")
	if err := os.Mkdir(notes, 0o755); err != nil {
		t.Fatal(err)
	}

	inHome, err := AddChat("", "  research ")
	if err != nil || inHome.Dir != home || inHome.Name != "research" || !IsChatID(inHome.ID) || inHome.Created == "" {
		t.Fatalf("added %+v (%v)", inHome, err)
	}
	inNotes, err := AddChat("~/notes", "")
	if err != nil || inNotes.Dir != notes {
		t.Fatalf("added %+v (%v)", inNotes, err)
	}

	chats, err := ListChats()
	if err != nil || len(chats) != 2 || chats[0].Ref() != "chat/"+inHome.ID {
		t.Fatalf("listed %+v (%v)", chats, err)
	}
	// A chat is a workstream: it resolves, with its folder and no repos.
	res, err := Resolve(Ref{Workspace: ChatProject, Worktree: inNotes.ID})
	if err != nil || len(res.Projects) != 0 {
		t.Fatalf("resolve %+v (%v)", res, err)
	}

	removed, err := RemoveChat("chat/" + inHome.ID)
	if err != nil || removed.ID != inHome.ID {
		t.Fatalf("removed %+v (%v)", removed, err)
	}
	if chats, _ := ListChats(); len(chats) != 1 || chats[0].ID != inNotes.ID {
		t.Errorf("left %+v", chats)
	}
	if _, err := os.Stat(home); err != nil {
		t.Error("the folder went with the record")
	}
	RemoveChat(inNotes.ID)
	if chats, err := ListChats(); err != nil || len(chats) != 0 {
		t.Errorf("after the last chat: %+v (%v)", chats, err)
	}
}

func TestChats_RefuseWhatIsNotAFolderHere(t *testing.T) {
	home := chatHome(t)
	file := filepath.Join(home, "a.txt")
	os.WriteFile(file, []byte("x"), 0o600)

	for dir, want := range map[string]string{
		filepath.Join(home, "missing"): "no folder",
		file:                           "is a file",
	} {
		if _, err := AddChat(dir, ""); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", dir, err)
		}
	}
	if _, err := AddChat("", strings.Repeat("n", MaxChatName+1)); err == nil {
		t.Error("a name too long was kept")
	}
	if chats, _ := ListChats(); len(chats) != 0 {
		t.Errorf("recorded %+v", chats)
	}
}

func TestRemoveChat_UnknownOrMalformed(t *testing.T) {
	chatHome(t)
	for id, want := range map[string]string{"zz": "not a chat", "abcdef": "no chat abcdef"} {
		if _, err := RemoveChat(id); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", id, err)
		}
	}
}

// The migration keeps each chat's id, so Voice OS's saved refs still match,
// and a rerun after a crash adds nothing twice.
func TestMigrateChats_KeepsIdsAndConverges(t *testing.T) {
	home := chatHome(t)
	old := []Chat{{ID: "3fa9c1", Dir: home, Name: "research", Created: "2026-10-02T15:00:00Z"}, {ID: "77aa01", Dir: home}}
	data, _ := json.Marshal(old)
	if err := os.WriteFile(LegacyChatsFile(), data, 0o644); err != nil {
		t.Fatal(err)
	}
	if !MigrationPending() {
		t.Fatal("a chats.json alone is something to migrate")
	}
	if err := Migrate8(t.TempDir()); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if MigrationPending() {
		t.Error("still pending after the migration")
	}
	chats, _ := ListChats()
	if len(chats) != 2 || chats[0] != old[0] || chats[1].ID != "77aa01" {
		t.Fatalf("chats = %+v", chats)
	}
	if _, err := os.Stat(LegacyChatsFile()); !os.IsNotExist(err) {
		t.Error("chats.json should be gone")
	}
	os.WriteFile(LegacyChatsFile(), data, 0o644)
	if err := Migrate8(t.TempDir()); err != nil {
		t.Fatalf("rerun: %v", err)
	}
	if chats, _ := ListChats(); len(chats) != 2 {
		t.Errorf("a rerun added twice: %+v", chats)
	}
}
