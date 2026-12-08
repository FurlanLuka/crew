// Package tool keeps saved prompts: a name and the prompt it sends. Where
// one runs (the main session, or a new task) is picked when it is used, and
// the last pick is remembered. ~/.crew/tools.json, one list per machine.
package tool

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/task"
)

// Where a tool last ran.
const (
	InMain = "main"
	InTask = "task"
)

// Tool is one saved prompt.
type Tool struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Prompt string `json:"prompt"`
	Last   string `json:"last,omitempty"`
}

// MaxName keeps a tool's name a label, not a sentence — and within the
// title of the task it becomes when run as one.
const MaxName = 40

// MaxPrompt is the body limit of the task a tool becomes when run as one:
// a longer prompt would be a tool that cannot run there.
var MaxPrompt = task.Limits.Body

func path() string { return filepath.Join(config.ConfigDir, "tools.json") }

// List is every tool, in the order they were added.
func List() ([]Tool, error) {
	data, err := os.ReadFile(path())
	if errors.Is(err, os.ErrNotExist) {
		return []Tool{}, nil
	}
	if err != nil {
		return nil, err
	}
	var tools []Tool
	if err := json.Unmarshal(data, &tools); err != nil {
		return nil, fmt.Errorf("%s: %w", path(), err)
	}
	if tools == nil {
		tools = []Tool{}
	}
	return tools, nil
}

// Find is the tool with that id, or that name in any case.
func Find(tools []Tool, key string) (int, error) {
	for i, t := range tools {
		if t.ID == key || strings.EqualFold(t.Name, key) {
			return i, nil
		}
	}
	return -1, fmt.Errorf("no tool '%s' (crew ls tools)", key)
}

// Add saves a new tool; names are unique.
func Add(name, prompt string) (Tool, error) {
	var added Tool
	err := update(func(tools []Tool) ([]Tool, error) {
		if err := validate(name, prompt); err != nil {
			return nil, err
		}
		if _, err := Find(tools, name); err == nil {
			return nil, fmt.Errorf("a tool named '%s' already exists", name)
		}
		b := make([]byte, 3)
		rand.Read(b)
		added = Tool{ID: hex.EncodeToString(b), Name: name, Prompt: prompt}
		return append(tools, added), nil
	})
	return added, err
}

// Set changes a tool; a nil field is left as it is.
func Set(key string, name, prompt, last *string) (Tool, error) {
	var changed Tool
	err := update(func(tools []Tool) ([]Tool, error) {
		i, err := Find(tools, key)
		if err != nil {
			return nil, err
		}
		t := tools[i]
		if name != nil {
			if j, err := Find(tools, *name); err == nil && j != i {
				return nil, fmt.Errorf("a tool named '%s' already exists", *name)
			}
			if err := validateName(*name); err != nil {
				return nil, err
			}
			t.Name = *name
		}
		if prompt != nil {
			if err := validatePrompt(*prompt); err != nil {
				return nil, err
			}
			t.Prompt = *prompt
		}
		if last != nil {
			if *last != InMain && *last != InTask {
				return nil, fmt.Errorf("--last is %s or %s", InMain, InTask)
			}
			t.Last = *last
		}
		// Only what changes is checked: a tool saved over the limits by an
		// older build still records where it ran.
		tools[i], changed = t, t
		return tools, nil
	})
	return changed, err
}

// Remove deletes a tool.
func Remove(key string) (Tool, error) {
	var removed Tool
	err := update(func(tools []Tool) ([]Tool, error) {
		i, err := Find(tools, key)
		if err != nil {
			return nil, err
		}
		removed = tools[i]
		return append(tools[:i], tools[i+1:]...), nil
	})
	return removed, err
}

func validate(name, prompt string) error {
	if err := validateName(name); err != nil {
		return err
	}
	return validatePrompt(prompt)
}

func validateName(name string) error {
	switch {
	case strings.TrimSpace(name) == "":
		return errors.New("a tool needs a name")
	case strings.ContainsAny(name, "\r\n"):
		return errors.New("a tool's name is one line")
	case task.Length(name) > MaxName:
		return fmt.Errorf("a tool's name is at most %d characters", MaxName)
	}
	return nil
}

func validatePrompt(prompt string) error {
	switch {
	case strings.TrimSpace(prompt) == "":
		return errors.New("a tool needs a prompt")
	case task.Length(prompt) > MaxPrompt:
		return fmt.Errorf("a tool's prompt is %d characters — at most %d, what a task's body takes", task.Length(prompt), MaxPrompt)
	}
	return nil
}

func update(fn func([]Tool) ([]Tool, error)) error {
	if err := os.MkdirAll(config.ConfigDir, 0o755); err != nil {
		return err
	}
	f, err := os.OpenFile(path()+".lock", os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	defer syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
	tools, err := List()
	if err != nil {
		return err
	}
	tools, err = fn(tools)
	if err != nil {
		return err
	}
	data, _ := json.MarshalIndent(tools, "", "  ")
	tmp := path() + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path())
}
