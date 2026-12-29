# crew's server (Bun, TypeScript)

`README.md` here is the map: modules, behaviours to know before changing them, the API, remotes, files on disk.

- **One pure reducer** (`src/state/`) is the only place state changes. Work happens in effects. What is on a
  screen is never in the state: two tabs can look at different sessions.
- **The page's data comes through the chat API** (`/api/v1`) and crew's own records through `/api/crew`, which runs the
  CLI. Beside them there is only the upload (`/api/attach`) and the tab's socket. Add no other way in.
- **A click and the words that say it take one path.** A new button is a tool action in `src/web/os/tools/`. The cards
  that show crew itself and Settings run commands from the component instead (`runCrew`, `useCrewAction`), so that no
  value enters a pane. Always allow and approving a secret stay clicks: they are refused when said.
- **Pane data reaches the voice providers and the log.** Put refs and names in it, never a value, a key or a
  pairing link; the card reads those itself.
- **One design at every size.** The layout follows the window's size (`src/web/small-screen.ts`), not which device it
  is. There is no phone version. Check 1280 and 390 px.
- **Everything but voice works without a provider key.** Keys stay in this process and never reach the page.
- **Main and remote connect only on the same release.** One that is behind is updated by the main, a newer one never
  downgraded. So the hello, the refusal and the `crew voice …` lines that connect them must be understood by every
  release; the rest of the link need not be.
- What `src/app.ts` starts says how to end it with `onEnd`, or each edit under `bun --hot` leaves it running.

Format only the files you touched: `bunx biome check --write <files>`. UI tests run the real sessions with scripted
providers (`test/support/scripted-os.ts`).
