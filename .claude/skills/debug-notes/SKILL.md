---
name: debug-notes
description: >
  Works through the debug notes the developer leaves in Chat with /debug: finds the ones not handled yet, the
  cause of each in the logs and the code, and fixes them. Use on "check the debug notes", "fix the debug
  notes", "any new notes?", or when the developer says they left or dictated a note about crew's page.
---

# Debug notes

A note is a line or two the developer typed or dictated the moment something went wrong. Asked only to check or
list them, stop after step 2 and report. Asked to fix them, go to the end.

## 1. Which are new

```
crew server debug-notes --lines=100 --json
git log --all --format='%h %s%n%(trailers:key=Debug-note)' --grep='^Debug-note:'
crew task ls $CREW_REF
```

- A handled note has its time in a commit's `Debug-note:` trailer. Match on the time (`at`, to the second),
  never on `n`: `n` is the line in the file and starts over with a new file.
- A trailer on a branch that is not in `origin/main` means fixed but not merged. One merged but newer than the
  running build (`crew --version`) means fixed but not installed. Report both that way; do not fix them again.
- A note an open task already covers belongs to that task. Leave it there and say so.
- No trailer: look for the fix in the code and `docs/releases/` before calling it new.

## 2. What each one says

- Dictation splits a sentence over several notes seconds apart: read those as one note.
- It also mishears words. Read for the meaning, with the screen it was left on (`view`) and the log beside it.
- Drop try-outs ("can you add debug notes?"). Two notes with one cause are one fix.
- A wish ("it should…") is a note too. If it can mean two different things on the page, ask which; otherwise decide.

## 3. What happened

```
crew server debug-notes show <n> | awk -F'\t' '$4 !~ /^(api|store|crew|crew-api)$/'
crew server logs --machine=main --since=<at − 3m> --until=<at> --cat=os,os-turn,narrator --lines=300
```

The note comes after the problem, so look back from it. `os-turn` has what was picked, how surely and from
what; `os` what ran and what was said; `api`, `store` and `crew` are left out as noise unless the page itself is the suspect. "Since the update" means
comparing with the release before: `git log v<old>..v<new> -- voiceos`. If the log has rotated out, say so.

Name the cause at `file:line` before changing anything. Reproduce it in a failing test when one can hold it. If the
evidence does not settle it, say what is missing instead of fixing a guess.

## 4. Fix

- One branch from `origin/main` for the batch, one commit per cause, each with a test that failed before.
- Follow `CLAUDE.md` and `voiceos/CLAUDE.md`: Chat's look at every size, `docs/guides/chat-commands.md` when what can be said changes.
- From `voiceos/`: `bun run typecheck`, `bun run check`, the specs of the folders touched. Screenshots at 1280 and
  390 px for anything visible.
- End each commit message with one trailer per note it settles, split parts and try-outs included:
  `Debug-note: 2026-01-31T09:15:42Z`
- The repo is public. Describe the problem in your own words; never copy a note, a log line or a session's name into
  a commit, test, fixture or PR.

No push, PR, merge, release, install, restart or paid model call without a yes.

## 5. Report

One row per note, in the developer's words shortened: fixed, already fixed, in a task, or not fixed and why. Say what
only a try on the real page or with real voice can show, then ask about the next step (push, PR).
