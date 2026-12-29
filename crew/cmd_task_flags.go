package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"

	"github.com/FurlanLuka/crew/crew/internal/task"
	"github.com/FurlanLuka/crew/crew/internal/workspace"
)

// The flag half of crew task: how its arguments split, what each flag
// reads into, and what a task's own session may not set.

// taskArgs splits a command's arguments into positionals and --flag=value
// pairs; a flag with no = is "true". A flag given twice keeps every value.
// "--" ends the flags: a title may start with dashes.
func taskArgs(args []string) ([]string, map[string][]string) {
	var pos []string
	flags := map[string][]string{}
	for i, a := range args {
		if a == "--" {
			pos = append(pos, args[i+1:]...)
			break
		}
		if !strings.HasPrefix(a, "--") {
			pos = append(pos, a)
			continue
		}
		k, v, ok := strings.Cut(strings.TrimPrefix(a, "--"), "=")
		if !ok {
			v = "true"
		}
		flags[k] = append(flags[k], v)
	}
	return pos, flags
}

// checkFlags refuses a flag the command does not take.
func checkFlags(flags map[string][]string, allowed ...string) error {
	ok := map[string]bool{}
	for _, a := range allowed {
		ok[a] = true
	}
	for k := range flags {
		if !ok[k] {
			return fmt.Errorf("unknown flag '--%s'", k)
		}
	}
	return nil
}

func lastFlag(flags map[string][]string, k string) (string, bool) {
	v := flags[k]
	if len(v) == 0 {
		return "", false
	}
	return v[len(v)-1], true
}

// textFlag reads a text flag; "-" is stdin.
func textFlag(flags map[string][]string, k string) (string, bool, error) {
	v, ok := lastFlag(flags, k)
	if !ok || v != "-" {
		return v, ok, nil
	}
	data, err := io.ReadAll(os.Stdin)
	return strings.TrimRight(string(data), "\n"), true, err
}

// ownedFlags are what a task's own session may not set on itself: its
// limits and spend are the developer's, reports and the open session crew's
// server's. A nudge, not a boundary — the agent could edit the file itself, an
// accepted risk: nothing crew must enforce may rest on it.
var ownedFlags = []struct{ flag, what string }{
	{"budget", "budget"},
	{"rounds", "rounds"},
	{"spent-run", "spend"},
	{"about", "reports"},
	{"reported", "reports"},
	{"attached", "open session"},
	{"detached", "open session"},
	{"session", "session"},
}

// voiceOSCommands are crew task's claims, which only the server makes: a task
// session starting or stopping a run would fake its own claim.
var voiceOSCommands = map[string]bool{"start": true, "stop": true}

// taskCommandRefusal refuses, under CREW_TASK, a crew task command only
// The server runs. Pure.
func taskCommandRefusal(sub string, inTask bool) error {
	if inTask && voiceOSCommands[sub] {
		return fmt.Errorf("crew task %s is the server's — a task cannot claim or release its own runs", sub)
	}
	return nil
}

// taskSetRefusal refuses, under CREW_TASK, a flag a task may not set on
// itself. Pure.
func taskSetRefusal(flags map[string][]string, inTask bool) error {
	if !inTask {
		return nil
	}
	for _, o := range ownedFlags {
		if _, ok := flags[o.flag]; ok {
			return fmt.Errorf("a task cannot change its own %s (--%s) — the developer or crew's server sets it", o.what, o.flag)
		}
	}
	return nil
}

func inTask() bool { return os.Getenv("CREW_TASK") != "" }

func oneTask(pos []string) workspace.TaskRef {
	if len(pos) != 1 {
		taskFail(errors.New("name one task: <project>/<workstream>#<n>"))
	}
	tr, err := workspace.ParseTaskRef(pos[0], true)
	if err != nil {
		taskFail(err)
	}
	return tr
}

// readFacts reads every --fact=<label>=<value>.
func readFacts(flags map[string][]string) ([]task.Fact, error) {
	var facts []task.Fact
	for _, v := range flags["fact"] {
		label, value, ok := strings.Cut(v, "=")
		if !ok || strings.TrimSpace(label) == "" {
			return nil, fmt.Errorf("--fact is <label>=<value>: %s", v)
		}
		facts = append(facts, task.Fact{Label: strings.TrimSpace(label), Value: strings.TrimSpace(value)})
	}
	return facts, nil
}

// readLimits reads --budget and --rounds into budget and rounds.
func readLimits(flags map[string][]string, budget *float64, rounds *int) error {
	if v, ok := lastFlag(flags, "budget"); ok {
		f, err := strconv.ParseFloat(strings.TrimPrefix(v, "$"), 64)
		if err != nil || f < 0 {
			return fmt.Errorf("--budget is dollars: %s", v)
		}
		*budget = f
	}
	if v, ok := lastFlag(flags, "rounds"); ok {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			return fmt.Errorf("--rounds is a count: %s", v)
		}
		*rounds = n
	}
	return nil
}

// parseEdit reads crew task set's flags into one edit; --body=- reads stdin.
func parseEdit(flags map[string][]string) (task.Edit, error) {
	var e task.Edit
	if v, ok := lastFlag(flags, "status"); ok {
		st, err := task.ParseStatus(v)
		if err != nil {
			return e, err
		}
		e.Status = &st
	}
	facts, err := readFacts(flags)
	if err != nil {
		return e, err
	}
	e.Facts = facts
	_, e.ReplaceFacts = flags["replace-facts"]
	_, e.Reported = flags["reported"]
	for k, dst := range map[string]**string{"summary": &e.Summary, "title": &e.Title, "session": &e.Session} {
		if v, ok := lastFlag(flags, k); ok {
			*dst = &v
		}
	}
	body, hasBody, err := textFlag(flags, "body")
	if err != nil {
		return e, err
	}
	if hasBody {
		e.Body = &body
	}
	budget, rounds := -1.0, -1
	if err := readLimits(flags, &budget, &rounds); err != nil {
		return e, err
	}
	if budget >= 0 {
		e.BudgetLimit = &budget
	}
	if rounds >= 0 {
		e.RoundsLimit = &rounds
	}
	if v, ok := lastFlag(flags, "spent-run"); ok {
		spent, err := strconv.ParseFloat(v, 64)
		if err != nil || spent < 0 {
			return e, fmt.Errorf("--spent-run is dollars: %s", v)
		}
		e.SpentRun = &spent
	}
	_, detached := flags["detached"]
	v, attached := lastFlag(flags, "attached")
	switch {
	case attached && detached:
		return e, errors.New("--attached and --detached: give one")
	case attached:
		pid, err := strconv.Atoi(v)
		if err != nil || pid <= 0 {
			return e, fmt.Errorf("--attached is the pid of the server worker: %s", v)
		}
		e.Attached = &pid
	case detached:
		none := 0
		e.Attached = &none
	}
	return e, nil
}

// readForkMain reads --fork-main: the first run starts from the main
// session's conversation. A report is done on arrival and never runs. Pure.
func readForkMain(flags map[string][]string, isReport bool) (bool, error) {
	v, ok := lastFlag(flags, "fork-main")
	if !ok {
		return false, nil
	}
	if v != "true" {
		return false, fmt.Errorf("--fork-main takes no value: %s", v)
	}
	if isReport {
		return false, errors.New("a report never runs: --fork-main is not one of its flags")
	}
	return true, nil
}
