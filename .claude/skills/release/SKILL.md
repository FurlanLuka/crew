---
name: release
description: Releasing crew, and putting an unreleased build on the developer's machines (a dev install or dev push). Use when the developer asks for a release, a new version, "deploy it", a dev install, or whether something is released or installed.
---

# Release and dev install

Merged, released, installed and restarted are four different things. Say which one was asked for, and which are done.
Each needs its own yes: a yes to merging is not one to releasing.

## Release

1. **Main is green**: `git fetch`, then `gh run list --branch main --limit 6`. The release runs only the unit tests,
   so the browser tests must have passed on main.
2. **The version**: the newest tag is `git tag --sort=-v:refname | head -1`. A fix moves the last number, a feature
   the middle one.
3. **The notes**: `docs/releases/v<version>.md`, on main before the tag. The first line, `# v<version>: <title>`, is the
   release's title. Write what changed for a user, in their words; `git log v<last>..origin/main --merges` is the
   list to go through. Without the file, GoReleaser lists the merged PRs.
4. **Tag main's commit and push the tag.** `.github/workflows/release.yml` tests, builds and publishes.
5. **Follow it** with `gh run watch`, then `gh release view v<version>`: crew for each platform, and the four `voiceos_…` archives.

**Always a new tag.** Never delete one and tag again: crew downloads the server that matches its own version, so machines
that already updated would keep the old build under the same number. A bad release gets the next number.

Then the developer runs `crew update` and `crew server restart`. `crew update` does not update the
plugin; `claude plugin update crew@crew` does.

## Dev install

From a checkout, on any machine:

```
crew server dev push --dry-run    which machines get it
crew server dev push              builds crew and the server, installs them everywhere, restarts
crew server dev status            how far it is
```

It restarts crew's server, which ends every running session, this one too when it runs in Chat. Say so when you ask.
`crew update` puts the release back.

Copying a build over an installed `crew` by hand gets it killed on macOS, because the signature no longer fits: `rm` it first,
`cp`, then `codesign --sign - <file>`.
