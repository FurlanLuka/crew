package main

import (
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/FurlanLuka/crew/crew/internal/tool"
)

// crew tool … — saved prompts. A tool is a name and its prompt; where it
// runs is picked when it is used (--last remembers the pick).

const toolUsage = `Usage: crew tool add <name> --prompt=<text>|-
       crew tool ls
       crew tool set <name|id> [--name=<n>] [--prompt=<text>|-] [--last=main|task]
       crew tool rm <name|id>`

func cmdTool() {
	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, toolUsage)
		os.Exit(1)
	}
	pos, flags := taskArgs(os.Args[3:])
	switch os.Args[2] {
	case "add":
		if err := checkFlags(flags, "prompt"); err != nil {
			taskFail(err)
		}
		prompt, _, err := textFlag(flags, "prompt")
		if err != nil {
			taskFail(err)
		}
		if len(pos) != 1 {
			taskFail(errors.New("crew tool add <name> --prompt=<text>"))
		}
		t, err := tool.Add(pos[0], prompt)
		reportTool(t, err, "Added")
	case "ls":
		if err := checkFlags(flags); err != nil {
			taskFail(err)
		}
		tools, err := tool.List()
		if err != nil {
			taskFail(err)
		}
		if jsonOutput {
			printJSON(tools)
			return
		}
		for _, t := range tools {
			fmt.Println(toolRow(t))
		}
	case "set":
		if err := checkFlags(flags, "name", "prompt", "last"); err != nil {
			taskFail(err)
		}
		if len(pos) != 1 || len(flags) == 0 {
			taskFail(errors.New("crew tool set <name|id> [--name=<n>] [--prompt=<text>] [--last=main|task]"))
		}
		var name, prompt, last *string
		if v, ok := lastFlag(flags, "name"); ok {
			name = &v
		}
		if v, ok, err := textFlag(flags, "prompt"); err != nil {
			taskFail(err)
		} else if ok {
			prompt = &v
		}
		if v, ok := lastFlag(flags, "last"); ok {
			last = &v
		}
		t, err := tool.Set(pos[0], name, prompt, last)
		reportTool(t, err, "Updated")
	case "rm":
		if err := checkFlags(flags); err != nil {
			taskFail(err)
		}
		if len(pos) != 1 {
			taskFail(errors.New("crew tool rm <name|id>"))
		}
		t, err := tool.Remove(pos[0])
		reportTool(t, err, "Removed")
	default:
		fmt.Fprintln(os.Stderr, toolUsage)
		os.Exit(1)
	}
}

func reportTool(t tool.Tool, err error, verb string) {
	if err != nil {
		taskFail(err)
	}
	if jsonOutput {
		printJSON(t)
		return
	}
	fmt.Fprintf(human, "%s tool %s\n", verb, t.Name)
}

// toolRow is one line of crew tool ls: id, name, where it last ran, and the
// prompt's first line. Pure.
func toolRow(t tool.Tool) string {
	last := t.Last
	if last == "" {
		last = "-"
	}
	first, _, _ := strings.Cut(t.Prompt, "\n")
	return strings.Join([]string{t.ID, t.Name, last, first}, "\t")
}
