package workspace

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/debug"
)

// ChatProject holds the plain Claude sessions: workstreams with a folder and
// no repos, ref chat/<id>. Before 8.0 they were their own records in
// chats.json; the migration makes each one a workstream here, so the server's
// saved refs still match.
const ChatProject = "chat"

// Chat is a folder workstream in the old chat shape — what `crew ls chats`
// and `crew chat add` print, so a 7.x server keeps reading them.
type Chat struct {
	ID      string `json:"id"`
	Dir     string `json:"dir"`
	Name    string `json:"name"`
	Created string `json:"created"`
}

// Ref is how the server and the developer name it.
func (c Chat) Ref() string { return ChatProject + "/" + c.ID }

var validChatID = regexp.MustCompile(`^[0-9a-f]{6}$`)

// IsChatID is what chat rm takes, bare or as its ref.
func IsChatID(id string) bool { return validChatID.MatchString(id) }

// MaxChatName is the longest name a chat keeps; the server shows it in tabs and lists.
const MaxChatName = 60

// LegacyChatsFile is where chats lived before 8.0. Read only by the migration.
func LegacyChatsFile() string { return filepath.Join(config.ConfigDir, "chats.json") }

// ResolveFolder is the folder a folder workstream runs in: home when none is
// given, else the path made absolute (~ is home). It must already exist and
// be a folder: crew never creates one.
func ResolveFolder(dir, home string) (string, error) {
	dir = strings.TrimSpace(dir)
	switch {
	case dir == "" || dir == "~":
		dir = home
	case strings.HasPrefix(dir, "~/"):
		dir = filepath.Join(home, dir[2:])
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return "", fmt.Errorf("no folder %s on this machine", abs)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("%s is a file, not a folder", abs)
	}
	return abs, nil
}

// ListChats is every workstream of the chat project, in the old shape.
func ListChats() ([]Chat, error) {
	chats := []Chat{}
	ws, err := Load(ChatProject)
	if os.IsNotExist(err) {
		return chats, nil
	}
	if err != nil {
		return nil, err
	}
	for _, wt := range ws.Worktrees {
		chats = append(chats, chatOf(wt))
	}
	return chats, nil
}

func chatOf(wt Worktree) Chat {
	return Chat{ID: wt.Name, Dir: wt.Dir, Name: wt.Title, Created: wt.Created}
}

// AddChat records a new chat in an existing folder: a folder workstream of
// the chat project under a random id.
func AddChat(dir, name string) (Chat, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return Chat{}, err
	}
	resolved, err := ResolveFolder(dir, home)
	if err != nil {
		return Chat{}, err
	}
	name = strings.TrimSpace(name)
	if len([]rune(name)) > MaxChatName {
		return Chat{}, fmt.Errorf("a name of at most %d characters", MaxChatName)
	}
	id, err := randomHex(3)
	if err != nil {
		return Chat{}, err
	}
	wt := Worktree{Name: id, Dir: resolved, Title: name, Created: time.Now().UTC().Format(time.RFC3339)}
	if err := addFolderRecord(ChatProject, wt); err != nil {
		return Chat{}, err
	}
	debug.Log("chat", "added %s in %s", ChatProject+"/"+id, resolved)
	return chatOf(wt), nil
}

// RemoveChat drops a chat's record; its folder and its conversation are left
// as they are.
func RemoveChat(id string) (Chat, error) {
	id = strings.TrimPrefix(id, ChatProject+"/")
	if !IsChatID(id) {
		return Chat{}, fmt.Errorf("%q is not a chat (chat/<6 hex>)", id)
	}
	var removed Chat
	err := Update(ChatProject, func(ws *Workspace) error {
		kept := ws.Worktrees[:0:0]
		for _, wt := range ws.Worktrees {
			if wt.Name == id {
				removed = chatOf(wt)
				continue
			}
			kept = append(kept, wt)
		}
		if removed.ID == "" {
			return fmt.Errorf("no chat %s (crew ls chats)", id)
		}
		ws.Worktrees = kept
		return nil
	})
	if os.IsNotExist(err) {
		return Chat{}, fmt.Errorf("no chat %s (crew ls chats)", id)
	}
	if err != nil {
		return Chat{}, err
	}
	if ws, err := Load(ChatProject); err == nil && len(ws.Worktrees) == 0 {
		os.Remove(config.WorkspaceFile(ChatProject))
	}
	debug.Log("chat", "removed %s", removed.Ref())
	return removed, nil
}

// ensureProjectFile makes project's file when its first workstream is about
// to be recorded.
func ensureProjectFile(project string) error {
	if _, err := os.Stat(config.WorkspaceFile(project)); os.IsNotExist(err) {
		return Save(&Workspace{Name: project})
	}
	return nil
}

// addFolderRecord appends a folder workstream to project, making the
// project's file when it is the first. A name already there is
// ErrWorkstreamExists.
func addFolderRecord(project string, wt Worktree) error {
	if err := ensureProjectFile(project); err != nil {
		return err
	}
	return Update(project, func(ws *Workspace) error {
		if worktreeIndex(ws, wt.Name) >= 0 {
			return ErrWorkstreamExists
		}
		if err := WorktreeAddRefusal(*ws, wt.Name); err != nil {
			return err
		}
		ws.Worktrees = append(ws.Worktrees, wt)
		return nil
	})
}

// ErrWorkstreamExists is a folder workstream whose name is taken.
var ErrWorkstreamExists = errors.New("that workstream already exists")

// migrateChats makes every chat in the pre-8.0 chats.json a workstream of
// the chat project, keeping its id so the server's saved refs still match,
// then removes the file. A chat already there is skipped, so a rerun after
// a crash converges.
func migrateChats() error {
	data, err := os.ReadFile(LegacyChatsFile())
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	var chats []Chat
	if err := json.Unmarshal(data, &chats); err != nil {
		return fmt.Errorf("%s is not valid JSON: %w", LegacyChatsFile(), err)
	}
	for _, c := range chats {
		wt := Worktree{Name: c.ID, Dir: c.Dir, Title: c.Name, Created: c.Created}
		if err := addFolderRecord(ChatProject, wt); err != nil && !errors.Is(err, ErrWorkstreamExists) {
			return fmt.Errorf("chat %s: %w", c.ID, err)
		}
	}
	debug.Log("chat", "migrated %d chats into the %s project", len(chats), ChatProject)
	return os.Remove(LegacyChatsFile())
}

func randomHex(n int) (string, error) {
	raw := make([]byte, n)
	if _, err := rand.Read(raw); err != nil {
		return "", errors.New("no randomness for an id: " + err.Error())
	}
	return hex.EncodeToString(raw), nil
}
