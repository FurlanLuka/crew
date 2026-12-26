---
name: status
description: >
  What crew has right now: workstreams, running dev servers with their check verdict and URLs, open
  tasks, recorded failures, in one short summary. Use when the user asks what is running, what they
  have checked out, whether the servers are up, which tasks are open, or "crew status". Not for
  "status" or "is it done?" about the work of this session: that is the where-are-we skill.
user-invocable: true
---

$ARGUMENTS is nothing, a `<project>` or a `<project>/<workstream>`.

1. Run together: `crew ls workstreams --json` (it takes a `<project>`, never a full ref),
   `crew dev status $ARGUMENTS --json`, `crew task ls $ARGUMENTS --json` and
   `crew server status --json | grep -o '"healthy": *[a-z]*'` (the whole
   status carries a link that signs in: do not read it). In a task (`echo $CREW_TASK` prints one) every
   `crew dev` and `crew setup` is refused: leave the servers out and say so.
2. For each workstream marked `installing`: `crew setup status <ref>`. For each with `dev_running`:
   `crew dev check <ref>`, one look, no `--wait`.

Answer with what needs the user first, and leave out a part that has nothing in it:

1. **Needs you**: recorded issues (`install failed`, `server died`, …) each with its line,
   `crew fix <ref> --print` or `crew verify <ref> <repo>`; tasks at `needs_you` with their summary.
2. **Working**: runners and the step each is at; tasks at `working`.
3. **Running**: each workstream with its servers, the check's verdict and clickable URLs.
4. **Idle**: the other workstreams, on one line. A folder workstream has no servers; name its folder.

crew's server is one word, up or down. Do not guess; if a
command fails, show its error.
