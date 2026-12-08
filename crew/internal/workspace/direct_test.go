package workspace

import (
	"errors"
	"strings"
	"testing"
)

func TestDirectRefusal(t *testing.T) {
	owners := map[string]string{"api": "ops/main"}
	for _, tt := range []struct {
		name     string
		proj, ws string
		repoErr  error
		want     string
	}{
		{"held by another workstream", "api", "ops/wrk1", nil, "already used directly by ops/main"},
		{"held by this workstream", "api", "ops/main", nil, ""},
		{"a second workstream of the same project may hold another repo directly", "web", "ops/wrk1", nil, ""},
		{"not a repo", "web", "feature/main", errors.New("path /x is not a git repository"), "repo 'web' cannot be used in direct mode: path /x is not a git repository"},
	} {
		got := directRefusal(tt.proj, tt.ws, owners, tt.repoErr)
		if !strings.Contains(got, tt.want) || (tt.want == "" && got != "") {
			t.Errorf("%s: %q, want %q", tt.name, got, tt.want)
		}
	}
}
