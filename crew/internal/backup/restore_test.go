package backup

import (
	"strings"
	"testing"
)

// Every record a later crew adds goes on a restore; anything else made since
// (the server's notes) is the developer's and stays.
func TestPlanFiles(t *testing.T) {
	p := PlanFiles(
		[]string{"projects.json", "workspaces/ws.json", "chats.json"},
		[]string{"workspaces/ws.json", "schema.json", "tools.json", "workspaces/chat.json", "projects.json", "tasks/ws--main.json", "voiceos/notes/x.md", "voiceos/active.json"},
	)
	if strings.Join(p.Write, ",") != "chats.json,projects.json,workspaces/ws.json" {
		t.Errorf("write = %v", p.Write)
	}
	if strings.Join(p.Delete, ",") != "schema.json,tasks/ws--main.json,tools.json,workspaces/chat.json" {
		t.Errorf("delete = %v", p.Delete)
	}
}
