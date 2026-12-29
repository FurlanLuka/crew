package workspace

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	osexec "os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/dev"
	"github.com/FurlanLuka/crew/crew/internal/exec"
	"github.com/FurlanLuka/crew/crew/internal/project"
)

func TestHealthSummaryAndIssues(t *testing.T) {
	if healthOf(nil) != nil {
		t.Error("no issues should be nil health")
	}
	one := healthOf([]Issue{{Stage: StageInstall, Project: "api", Detail: "uv sync: no solution"}})
	if one.Summary() != "install failed: api" {
		t.Errorf("Summary = %q", one.Summary())
	}
	if got := healthOf([]Issue{{Stage: StageCheckout, Project: "web"}}).Summary(); got != "checkout failed: web" {
		t.Errorf("checkout Summary = %q", got)
	}
	if got := healthOf(smokeIssues([]SmokeResult{
		{Project: "api", Server: "api", Alive: true},
		{Project: "web", Server: "web", Alive: false, Tail: "short", Evidence: "trace\nError: X is not set"},
	})); got.Summary() != "server died: web/web" || got.Issues[0].Detail != "trace\nError: X is not set" {
		t.Errorf("smoke health = %+v", got)
	}
	if len(smokeIssues([]SmokeResult{{Project: "api", Server: "api", Alive: true}})) != 0 {
		t.Error("all alive should be no issues")
	}
	many := healthOf([]Issue{{Stage: StageCheckout, Project: "a"}, {Stage: StageSmoke, Project: "b", Server: "b"}})
	if many.Summary() != "2 issues" {
		t.Errorf("Summary for two = %q", many.Summary())
	}
	var none *Health
	if none.Summary() != "" {
		t.Error("nil Summary should be empty")
	}
	if got := many.installIssues(); len(got) != 0 {
		t.Errorf("installIssues = %v", got)
	}
	if got := one.installIssues(); !got["api"] {
		t.Errorf("installIssues = %v", got)
	}
}

// The shape an unreleased build wrote — stage on top, none on the issues —
// still reads, with the stage where it lives now.
func TestHealthUnmarshal_BackFillsStage(t *testing.T) {
	var h Health
	if err := json.Unmarshal([]byte(`{"stage":"smoke","at":"2026-09-07T10:00:00Z","issues":[{"project":"api","server":"api","detail":"x"}]}`), &h); err != nil {
		t.Fatal(err)
	}
	if len(h.Issues) != 1 || h.Issues[0].Stage != StageSmoke || h.Summary() != "server died: api/api" {
		t.Errorf("unmarshalled = %+v", h)
	}
	var unreached Health
	json.Unmarshal([]byte(`{"at":"2026-09-07T10:00:00Z","issues":[{"stage":"smoke","project":"api","server":"api","reason":"not listening","detail":"x"}]}`), &unreached)
	if unreached.Summary() != "server not listening: api/api" {
		t.Errorf("reason lost on the way back: %+v", unreached)
	}
	var fresh Health
	json.Unmarshal([]byte(`{"at":"2026-09-07T10:00:00Z","issues":[{"stage":"checkout","project":"web","detail":"x"}]}`), &fresh)
	if fresh.Issues[0].Stage != StageCheckout {
		t.Errorf("current shape = %+v", fresh)
	}
}

func TestRecordHealth_RoundTripsAndClears(t *testing.T) {
	newRepoWorkspace(t, "ws", "api")
	ref := Ref{Workspace: "ws", Worktree: DefaultWorktree}

	h := &Health{At: time.Now(), Issues: []Issue{{Stage: StageSmoke, Project: "api", Server: "api", Detail: "boom"}}}
	if err := RecordHealth(ref, h); err != nil {
		t.Fatal(err)
	}
	res, _ := Resolve(ref)
	if res.Health == nil || res.Health.Issues[0].Detail != "boom" {
		t.Fatalf("Resolved.Health = %+v", res.Health)
	}
	data, _ := os.ReadFile(config.WorkspaceFile("ws"))
	if !strings.Contains(string(data), `"health"`) {
		t.Error("health should be in the workspace file")
	}

	if err := RecordHealth(ref, nil); err != nil {
		t.Fatal(err)
	}
	res, _ = Resolve(ref)
	if res.Health != nil {
		t.Error("a nil verdict should clear it")
	}
	data, _ = os.ReadFile(config.WorkspaceFile("ws"))
	if strings.Contains(string(data), `"health"`) {
		t.Error("cleared health should not be in the file")
	}
}

// The reload discipline: a health write after a sibling's override write
// keeps both, even though the caller of RecordHealth loaded nothing itself.
func TestRecordHealth_KeepsSiblingWrites(t *testing.T) {
	newRepoWorkspace(t, "ws", "api")
	if err := AddWorktree("ws", "wrk2", CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	main, wrk2 := Ref{Workspace: "ws", Worktree: DefaultWorktree}, Ref{Workspace: "ws", Worktree: "wrk2"}

	if err := SetOverride(wrk2, "K", "v"); err != nil {
		t.Fatal(err)
	}
	if err := RecordHealth(main, &Health{At: time.Now(), Issues: []Issue{{Stage: StageInstall, Project: "api"}}}); err != nil {
		t.Fatal(err)
	}
	ws, _ := Load("ws")
	if got, _ := selectWorktree(ws, "wrk2"); got.Overrides["K"] != "v" {
		t.Error("the sibling's override was lost")
	}
	if got, _ := selectWorktree(ws, DefaultWorktree); got.Health == nil {
		t.Error("health was not recorded")
	}
}

func TestSetupFailureRecordsHealthAndPassClears(t *testing.T) {
	newRepoWorkspace(t, "ws", "api")
	project.SetSetup("api", "exit 7")
	ref := Ref{Workspace: "ws", Worktree: "wrk2"}

	if err := AddWorktree("ws", "wrk2", CheckoutOptions{Install: true}); err != nil {
		t.Fatalf("a failed install is not an error any more: %v", err)
	}
	h := recorded(t, ref)
	if h == nil || h.Issues[0].Stage != StageInstall || h.Issues[0].Project != "api" || h.Summary() != "install failed: api" {
		t.Fatalf("Health after a failed install = %+v", h)
	}

	project.SetSetup("api", "true")
	if err := Setup(ref, CheckoutOptions{Install: true}, nil); err != nil {
		t.Fatal(err)
	}
	if h := recorded(t, ref); h != nil {
		t.Errorf("a passing install should clear, got %+v", h)
	}
}

// A project that cannot be checked out is a recorded issue, not a rollback:
// the sibling's checkout stays, the worktree is listed, and nothing is left
// behind for the retry to trip on.
func TestAddWorktree_CheckoutFailureIsRecorded(t *testing.T) {
	newRepoWorkspace(t, "ws", "api")
	ws, _ := Load("ws")
	ws.Worktrees[0].Projects = append(ws.Worktrees[0].Projects, WorkspaceProject{Name: "ghost"})
	Save(ws)

	if err := AddWorktree("ws", "wrk2", CheckoutOptions{}); err != nil {
		t.Fatalf("err = %v, want none", err)
	}
	ref := Ref{Workspace: "ws", Worktree: "wrk2"}
	if _, err := os.Stat(filepath.Join(WorktreePath(ref, "api"), ".git")); err != nil {
		t.Error("api's checkout should exist")
	}
	if _, err := os.Stat(WorktreePath(ref, "ghost")); !os.IsNotExist(err) {
		t.Error("ghost left a directory behind")
	}
	if h := recorded(t, ref); h == nil || h.Summary() != "checkout failed: ghost" || !strings.Contains(h.Issues[0].Detail, "not in the project pool") {
		t.Errorf("Health = %+v", h)
	}
	loaded, _ := Load("ws")
	if _, err := selectWorktree(loaded, "wrk2"); err != nil {
		t.Error("worktree should be recorded")
	}
}

// Verify finishes what is missing: a checkout that failed before is made
// now, and a project with a recorded install failure is installed again.
func TestVerify_FinishesMissingCheckoutsAndInstalls(t *testing.T) {
	if !exec.HasTmux() {
		t.Skip("tmux not available")
	}
	newRepoWorkspace(t, "ws", "api", "web")
	project.AddDevServer("api", project.DevServer{Name: "api", Port: 3000, Command: "sleep 30"})
	ref := Ref{Workspace: "ws", Worktree: "wrk2"}
	t.Cleanup(func() { dev.StopAll("ws--wrk2") })

	// Make the worktree with web's checkout removed and an install issue on api.
	if err := AddWorktree("ws", "wrk2", CheckoutOptions{}); err != nil {
		t.Fatal(err)
	}
	cleanupWorktree(ref, WorkspaceProject{Name: "web"})
	RecordHealth(ref, &Health{At: time.Now(), Issues: []Issue{
		{Stage: StageCheckout, Project: "web", Detail: "x"},
		{Stage: StageInstall, Project: "api", Detail: "x"},
	}})
	project.SetSetup("api", "true")
	project.SetSetup("web", "true")

	res, _ := Resolve(ref)
	if err := Verify(res, CheckoutOptions{Install: true}, nil); err != nil {
		t.Fatalf("Verify: %v", err)
	}
	if _, err := os.Stat(filepath.Join(WorktreePath(ref, "web"), ".git")); err != nil {
		t.Error("web should have been checked out by verify")
	}
	if got := strings.Join(stepsOf(t, ref), ","); got != "api:true,api:smoke api,web:checkout,web:true" {
		t.Errorf("steps = %s, want api installed (recorded) and web checked out and installed (just made)", got)
	}
	if h := recorded(t, ref); h != nil {
		t.Errorf("everything passed, got %+v", h)
	}
}

// verifyJobs: an install only where the checkout is missing or its last
// install failed; the smoke everywhere; nothing at all without install.
func TestVerifyJobs(t *testing.T) {
	got := verifyJobs([]string{"api", "web", "worker"}, map[string]bool{"web": true}, map[string]bool{"api": true}, true)
	want := []ProjectJob{{Project: "api", Install: true, Smoke: true}, {Project: "web", Install: true, Smoke: true}, {Project: "worker", Smoke: true}}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Errorf("jobs = %+v, want %+v", got, want)
	}
	if got := verifyJobs([]string{"api"}, nil, map[string]bool{"api": true}, false); got[0].Install {
		t.Errorf("no install asked: %+v", got)
	}
}

func fixFixture(t *testing.T) *Resolved {
	t.Helper()
	newRepoWorkspace(t, "store-front", "store-api")
	project.AddDevServer("store-api", project.DevServer{Name: "store-api", Port: 3000, Command: "npm start"})
	res, err := Resolve(Ref{Workspace: "store-front", Worktree: DefaultWorktree})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func TestRenderFixPrompt_Golden(t *testing.T) {
	res := fixFixture(t)
	h := &Health{Issues: []Issue{
		{Stage: StageCheckout, Project: "infra-ops", Detail: "fatal: a branch named 'crew/store-front/main/infra-ops' already exists"},
		{Stage: StageSmoke, Project: "store-api", Server: "store-api", Detail: "  at loadConfig (src/config.ts:12)\nError: STORE_DB_URL is not set"},
		{Stage: StageSmoke, Project: "store-app", Server: "web", Reason: ReasonNotListening, Detail: "running but nothing listens on :54003\nvite ready"},
	}}
	got := RenderFixPrompt(res, h, "  store-api\n    API_URL  left alone — tutor is not in this workstream\n")
	orientation := RenderPrompt(res, directBranches(res))
	if !strings.HasPrefix(got, orientation) {
		t.Fatalf("the fix prompt must start with the orientation prompt:\n%s", got)
	}
	want := strings.Join([]string{
		"",
		"## What failed",
		"",
		"What crew found wrong on this worktree — at creation, on a verify, or looking at the servers as they run:",
		"",
		"infra-ops — the git checkout failed:",
		"    fatal: a branch named 'crew/store-front/main/infra-ops' already exists",
		"",
		"store-api/store-api — the server died within seconds of starting:",
		"      at loadConfig (src/config.ts:12)",
		"    Error: STORE_DB_URL is not set",
		"",
		"store-app/web — the server kept running but never listened on its port — something points at that port (does its command bind $PORT?):",
		"    running but nothing listens on :54003",
		"    vite ready",
		"",
		"Env anomalies for this worktree (bindings crew could not resolve — a plain var missing from .env shows in the log above, not here):",
		"    store-api",
		"    API_URL  left alone — tutor is not in this workstream",
		"",
		"Fix the cause in this checkout — .env, an override (crew add override store-front/main VAR=value), code, or git — then run: crew verify store-front/main",
		"verify checks out anything still missing, re-runs the installs that failed, starts the servers and records what it finds; the worktree page stays locked until it passes.",
		"",
	}, "\n")
	if tail := strings.TrimPrefix(got, orientation); tail != want {
		t.Errorf("fix prompt tail =\n%s\nwant\n%s", tail, want)
	}
	got = strings.TrimPrefix(RenderFixPrompt(res, &Health{Issues: []Issue{{Stage: StageInstall, Project: "store-api", Detail: "make sync:\nuv sync: No solution found"}}}, ""), orientation)
	if !strings.Contains(got, "store-api — the install failed:\n    make sync:\n    uv sync: No solution found") || strings.Contains(got, "Env anomalies") {
		t.Errorf("install prompt =\n%s", got)
	}
}

// A single-project worktree gets the fix prompt too: the orientation prompt's
// gate does not apply to a failure.
func TestFixCommand_AlwaysPassesThePrompt(t *testing.T) {
	if !exec.HasClaude() {
		t.Skip("claude not installed")
	}
	res := fixFixture(t)
	if _, err := FixCommandFor(res, res.Health, ""); err == nil {
		t.Error("nothing recorded must be refused")
	}
	res.Health = &Health{Issues: []Issue{{Stage: StageSmoke, Project: "store-api", Server: "store-api", Detail: "died"}}}
	cmd, err := FixCommandFor(res, res.Health, "")
	if err != nil {
		t.Fatal(err)
	}
	script := strings.Join(cmd.Args, " ")
	if !strings.Contains(script, "$(cat ") || !strings.Contains(script, PromptFilePath(res.Ref)) {
		t.Errorf("fix command does not pass the prompt: %s", script)
	}
	data, _ := os.ReadFile(PromptFilePath(res.Ref))
	if !strings.Contains(string(data), "## What failed") {
		t.Error("prompt file should hold the fix prompt")
	}
}

func TestVerify_RecordsADeathAndRefusesWhileRunning(t *testing.T) {
	if !exec.HasTmux() {
		t.Skip("tmux not available")
	}
	newRepoWorkspace(t, "ws", "api")
	// A server that prints why and exits: the evidence is the log tail.
	project.AddDevServer("api", project.DevServer{Name: "api", Port: 3000, Command: "sh -c 'echo trace line; echo Error: DB_URL is not set; exit 1'"})
	ref := Ref{Workspace: "ws", Worktree: DefaultWorktree}
	t.Cleanup(func() { dev.StopAll("ws--main") })

	res, _ := Resolve(ref)
	if err := Verify(res, CheckoutOptions{}, nil); err != nil {
		t.Fatalf("Verify: %v", err)
	}
	st, _ := SetupStatus(ref)
	if len(st.Projects) != 1 || st.Projects[0].State != StateFailed || !strings.HasSuffix(st.Projects[0].Steps[len(st.Projects[0].Steps)-1].Detail, "died") {
		t.Fatalf("status = %+v, want one death", st.Projects)
	}
	res, _ = Resolve(ref)
	if res.Health == nil || res.Health.Issues[0].Stage != StageSmoke || !strings.Contains(res.Health.Issues[0].Detail, "DB_URL is not set") {
		t.Fatalf("Health after a death = %+v", res.Health)
	}
	// The smoke's output is the runner's evidence, not the dev log.
	if _, err := os.Stat(dev.LogFile(ref.Slug(), "api")); !os.IsNotExist(err) {
		t.Error("a smoke must not write the dev log")
	}

	// Fixed: a server that stays up clears it.
	project.AddDevServer("api", project.DevServer{Name: "api", Port: 3000, Command: "sleep 30"})
	res, _ = Resolve(ref)
	if err := Verify(res, CheckoutOptions{}, nil); err != nil {
		t.Fatal(err)
	}
	res, _ = Resolve(ref)
	if res.Health != nil {
		t.Errorf("a passing verify should clear health, got %+v", res.Health)
	}
	if exec.TmuxSessionExists(dev.SetupSessionName(ref.Slug())) {
		t.Error("the smoke's windows must be gone when the runner is")
	}

	// Running servers: verify refuses rather than restarting them.
	if _, err := StartDev(res, true, false); err != nil {
		t.Fatal(err)
	}
	if err := Verify(res, CheckoutOptions{}, nil); !errors.Is(err, ErrServersRunning) {
		t.Errorf("Verify while running = %v, want ErrServersRunning", err)
	}
	if !dev.Running(res.Slug) {
		t.Error("the refused verify must leave the session alone")
	}
}

func TestWorktreeListShowsHealth(t *testing.T) {
	newRepoWorkspace(t, "ws", "api")
	ref := Ref{Workspace: "ws", Worktree: DefaultWorktree}
	RecordHealth(ref, &Health{At: time.Now(), Issues: []Issue{{Stage: StageSmoke, Project: "api", Server: "api", Detail: "x"}}})

	summaries, _ := ListSummaries()
	if len(summaries) != 1 || summaries[0].Health != "server died: api/api" {
		t.Errorf("summaries = %+v", summaries)
	}
}

// Creation smokes when asked, and what it finds is on the worktree it
// returns — the page opens on exactly that.
func TestAddWorktree_SmokeDeathIsRecorded(t *testing.T) {
	if !exec.HasTmux() {
		t.Skip("tmux not available")
	}
	newRepoWorkspace(t, "ws", "api")
	project.AddDevServer("api", project.DevServer{Name: "api", Port: 3000, Command: "sh -c 'echo Error: DB_URL is not set; exit 1'"})
	t.Cleanup(func() { dev.StopAll("ws--wrk2") })

	ref := Ref{Workspace: "ws", Worktree: "wrk2"}
	if err := AddWorktree("ws", "wrk2", CheckoutOptions{Smoke: true}); err != nil {
		t.Fatal(err)
	}
	if h := recorded(t, ref); h == nil || h.Summary() != "server died: api/api" || !strings.Contains(h.Issues[0].Detail, "DB_URL is not set") {
		t.Errorf("Health = %+v", h)
	}
	if got := strings.Join(stepsOf(t, ref), ","); got != "api:checkout,api:smoke api" {
		t.Errorf("steps = %s", got)
	}
}

// A duplicate carries the source's overrides and the creation's verdict.
func TestDuplicateWorktree_CarriesHealth(t *testing.T) {
	newRepoWorkspace(t, "ws", "api")
	src := Ref{Workspace: "ws", Worktree: DefaultWorktree}
	SetOverride(src, "K", "v")
	project.SetSetup("api", "exit 5")

	if err := DuplicateWorktree(src, "wrk2", CheckoutOptions{Install: true}); err != nil {
		t.Fatal(err)
	}
	res, _ := Resolve(Ref{Workspace: "ws", Worktree: "wrk2"})
	if res.Overrides["K"] != "v" || res.Health == nil || res.Health.Summary() != "install failed: api" {
		t.Errorf("overrides=%v health=%+v", res.Overrides, res.Health)
	}
}

func TestSetup_RefusesWhileServersRun(t *testing.T) {
	if !exec.HasTmux() {
		t.Skip("tmux not available")
	}
	newRepoWorkspace(t, "ws", "api")
	project.AddDevServer("api", project.DevServer{Name: "api", Port: 3000, Command: "sleep 30"})
	ref := Ref{Workspace: "ws", Worktree: DefaultWorktree}
	t.Cleanup(func() { dev.StopAll("ws--main") })
	res, _ := Resolve(ref)
	if _, err := StartDev(res, true, false); err != nil {
		t.Fatal(err)
	}
	if err := Setup(ref, CheckoutOptions{Install: true, Smoke: true}, nil); !errors.Is(err, ErrServersRunning) {
		t.Errorf("Setup with smoke while running = %v", err)
	}
	if !dev.Running(res.Slug) {
		t.Error("the refused setup must leave the session alone")
	}
	if err := Setup(ref, CheckoutOptions{Install: true}, nil); err != nil {
		t.Errorf("Setup without smoke should proceed: %v", err)
	}
	if h := recorded(t, ref); h != nil {
		t.Errorf("the install passed: %+v", h)
	}
}

// A server that runs but never binds is a failure only when a binding
// depends on it; an unreferenced worker is a note.
func TestAddWorktree_NotListeningIsRecordedOnlyWhenReferenced(t *testing.T) {
	if !exec.HasTmux() {
		t.Skip("tmux not available")
	}
	shortCeiling(t)
	newRepoWorkspace(t, "ws", "api", "web")
	project.AddDevServer("api", project.DevServer{Name: "api", Port: 3000, Command: "sleep 30"})
	t.Cleanup(func() { dev.StopAll("ws--wrk2"); dev.StopAll("ws--wrk3") })

	if err := AddWorktree("ws", "wrk2", CheckoutOptions{Smoke: true}); err != nil {
		t.Fatal(err)
	}
	if h := recorded(t, Ref{Workspace: "ws", Worktree: "wrk2"}); h != nil {
		t.Errorf("unreferenced and alive should pass, got %+v", h)
	}

	project.AddBinding("web", project.Binding{Var: "API_URL", Value: "{{api}}"})
	ref := Ref{Workspace: "ws", Worktree: "wrk3"}
	if err := AddWorktree("ws", "wrk3", CheckoutOptions{Smoke: true}); err != nil {
		t.Fatal(err)
	}
	h := recorded(t, ref)
	if h == nil || h.Summary() != "server not listening: api/api" || h.Issues[0].Reason != ReasonNotListening ||
		!strings.Contains(h.Issues[0].Detail, "nothing listens on :") {
		t.Errorf("Health = %+v", h)
	}
	st, _ := SetupStatus(ref)
	var failed []string
	for _, p := range st.Projects {
		for _, s := range p.Steps {
			if s.Status == StepFailed {
				failed = append(failed, p.Project+":"+s.Name+":"+s.Detail)
			}
		}
	}
	if len(failed) != 1 || !strings.HasPrefix(failed[0], "api:smoke api:not listening on :") {
		t.Errorf("failed steps = %v", failed)
	}
}

// A server that binds its port reads as listening — the green path exists
// live, not only in hand-built structs (a wrong port field here would mark
// every referenced server red with all the pure tests green).
func TestAddWorktree_ListeningServerPasses(t *testing.T) {
	if !exec.HasTmux() {
		t.Skip("tmux not available")
	}
	if _, err := osexec.LookPath("python3"); err != nil {
		t.Skip("python3 not available")
	}
	newRepoWorkspace(t, "ws", "api", "web")
	project.AddDevServer("api", project.DevServer{Name: "api", Port: 3000, Command: "python3 -m http.server $PORT"})
	project.AddBinding("web", project.Binding{Var: "API_URL", Value: "{{api}}"})
	t.Cleanup(func() { dev.StopAll("ws--wrk2") })

	if err := AddWorktree("ws", "wrk2", CheckoutOptions{Smoke: true}); err != nil {
		t.Fatal(err)
	}
	if h := recorded(t, Ref{Workspace: "ws", Worktree: "wrk2"}); h != nil {
		t.Errorf("a listening, referenced server must pass: %+v", h)
	}
}

func TestHealthWithout(t *testing.T) {
	h := &Health{Issues: []Issue{{Stage: StageInstall, Project: "a"}, {Stage: StageSmoke, Project: "b", Server: "b"}}}
	if got := h.without("a"); len(got.Issues) != 1 || got.Issues[0].Project != "b" {
		t.Errorf("without a = %+v", got)
	}
	if got := h.without("a").without("b"); got != nil {
		t.Errorf("nothing left should be nil, got %+v", got)
	}
	var none *Health
	if none.without("a") != nil {
		t.Error("nil stays nil")
	}
}

func TestMergeHealth(t *testing.T) {
	recorded := &Health{Issues: []Issue{{Stage: StageSmoke, Project: "api", Server: "api", Reason: ReasonDied}}}
	check := &Health{Issues: []Issue{
		{Stage: StageSmoke, Project: "api", Server: "api", Reason: ReasonNotListening}, // already covered
		{Stage: StageSmoke, Project: "web", Server: "web", Reason: ReasonNotListening},
	}}
	got := MergeHealth(recorded, check)
	if len(got.Issues) != 2 || got.Issues[0].Reason != ReasonDied || got.Issues[1].Project != "web" {
		t.Errorf("merged = %+v", got)
	}
	if MergeHealth(nil, check) != check || MergeHealth(recorded, nil) != recorded || MergeHealth(nil, nil) != nil {
		t.Error("nil sides pass the other through")
	}
}

// Removing a project takes its record with it.
func TestRemoveProject_DropsItsIssues(t *testing.T) {
	newRepoWorkspace(t, "ws", "api", "web")
	ref := Ref{Workspace: "ws", Worktree: DefaultWorktree}
	RecordHealth(ref, &Health{At: time.Now(), Issues: []Issue{{Stage: StageInstall, Project: "web"}, {Stage: StageInstall, Project: "api"}}})
	if err := RemoveProject("ws", "web"); err != nil {
		t.Fatal(err)
	}
	res, _ := Resolve(ref)
	if res.Health == nil || len(res.Health.Issues) != 1 || res.Health.Issues[0].Project != "api" {
		t.Errorf("health after remove = %+v", res.Health)
	}
	RemoveProject("ws", "api")
	if res, _ := Resolve(ref); res.Health != nil {
		t.Errorf("last issue gone should clear health: %+v", res.Health)
	}
}

// shortCeiling keeps a test that needs a "never listened" verdict from
// waiting the real minute. Eight seconds, not three: the shell-start cap is
// twice the ceiling, and under the whole suite's load an interactive shell
// has taken more than six to take its command.
func shortCeiling(t *testing.T) {
	t.Helper()
	prev := SmokeCeiling
	SmokeCeiling = 8 * time.Second
	t.Cleanup(func() { SmokeCeiling = prev })
}
