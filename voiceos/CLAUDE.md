# crew's server (Bun, TypeScript)

`README.md` here is the map: modules, behaviours to know before changing them, the API, remotes, files on disk.

- **One pure reducer** (`src/state/`) is the only place state changes. Work happens in effects. What is on a
  screen is never in the state: two tabs can look at different sessions.
- **The page has one data door**, the chat API (`/api/v1`), and one for crew's own records (`/api/crew`), which runs
  the CLI. Do not add a third.
- **A click and the words that say it take one path.** A new card or button is a tool action in `src/web/os/tools/`,
  not a fetch of its own. Always allow and approving a secret stay clicks: they are refused when said.
- **Pane data reaches the voice providers and the log.** Put refs and names in it, never a value, a key or a
  pairing link; the card reads those itself.
- **One design at every size.** The layout follows the window (`src/web/small-screen.ts`), never the device. There
  is no phone version. Check 1280 and 390 px.
- **Provider keys stay in this process**, never in the page or a log. Everything but voice works without them.
- **A remote on another release is refused, then updated by the main.** So the hello, the refusal and the
  `crew voice …` lines that connect them must be understood by every release; the rest of the link need not be.
- What `src/app.ts` starts says how to end it with `onEnd`, or each edit under `bun --hot` leaves it running.

Format only the files you touched: `bunx biome check --write <files>`. UI tests run the real sessions with scripted
providers (`test/support/scripted-os.ts`).
