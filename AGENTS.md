# LMU Analyzer

Analyzes Le Mans Ultimate (sim racing) XML result files: a web app (lmu.a31.at, Cloudflare Workers static assets, `wrangler.jsonc`) and a Windows desktop build of the same code (Tauri, `src-tauri/`). By Armin Reiter (axrider) at a31 Labs. There is no backend: results are parsed in the browser and never uploaded, so do not add one or send race data anywhere. The only requests are ohne_speed's benchmark sheet and, on desktop, LMU's local API and the updater.

## Commands

Use `pnpm`.

- `pnpm run lint && pnpm run test && pnpm run build` - run before reporting a change as done (the build includes the type check). Tests are in `tests/lib.test.ts` and run on Node's built-in runner, without a DOM. CI runs all of this plus `cargo test` on every push.
- `cargo test --manifest-path src-tauri/Cargo.toml` - tests of the Rust commands.
- `pnpm run dev` - web app on http://localhost:5173. `pnpm tauri dev` - desktop app.
- Releasing the desktop app: follow "Creating a Release" in `README.md`.

## Architecture

- `src/App.tsx` holds the state and applies the class filter and excluded sessions before passing `files` to the views. Views receive already filtered `files` plus `driverNames`; do not filter by class again.
- `src/lib/analytics.ts` - all data computations. Functions take `driverNames: string | string[]`, because several drivers can be selected. Use the shared predicates `isDnf()`, `isValidLap()`, `isOnline()`, `isRatedRace()`.
- `src/lib/storage.ts` - register every localStorage key in `KEYS`, or `clearAll()` and the backup miss it.
- `src/lib/racepace.ts` - single source for benchmark tier order (`RATING_ORDER`), tier colors and lookup (`buildBenchmarkMap()`).
- `src/lib/useDataIndex.ts` - precomputed indices (sessions per driver, all laps, sector minimums).
- The Live view and the overlay are desktop only: guard Tauri calls with `isTauri()`, because the browser runs the same bundle.

## Conventions

Reuse these instead of building new ones:

- **Tables**: `SortableTable` for all data tables; `rowMenu` adds a right-click menu. Rows that point at a session use `useSessionMenu()`. Lap columns shared by Tracks and Cars are in `lapColumns.tsx`.
- **Stats and cards**: `StatCard` (variants `default`, `tile`, `center`), `DataCardHeader` for card headers, the `data-card` CSS class for cards.
- **Filters**: `SearchableMultiSelect`, `SearchableSelect`, `PillSelector`, `FilterButtonGroup`; `PaceSubNav` for the tabs of Race Pace and Track Mode.
- **Names, links, badges**: `TrackLink`/`CarLink` wherever a track or car name is shown, `SessionLink` for sessions, `ClassBadge`, `RatingBadge`.
- **Export**: `ExportButton` slugifies `filename` itself, so pass raw names.
- **Dropdowns**: `useClickOutside()`; do not hand-roll listeners.
- **Formatting and charts**: time and number formatters, `errorMessage()`, `CHART_AXIS_TICK` and `CHART_GRID_STROKE` are in `src/lib/formatting.ts`.
- **Styling**: Tailwind v4 with the theme in `src/index.css` (`@theme`, plus light overrides under `html.light`). Orbitron for headings, Geist and Geist Mono for body text. Use the class color tokens there (`hyper`, `gt3`, `gte`, `lmp3`, `lmp2wec`, `lmp2elms`).
- **Animations**: CSS only, no animation library.

### Racing colors

F1/WEC timing screen semantics, tokens `--color-racing-*`:

- **Purple**: theoretical best only (best individual sectors combined). Do not use it to highlight a "best" in general. Live, it marks a sector that beats the reference the user picked (`PurpleMode` in `src/lib/live.ts`). The Alien benchmark tier also has it, as a tier color.
- **Gold**: fastest actual lap at a track.
- **Green**: session best lap or sector, positive status (finished normally, position gained).
- **Yellow**: fuel data, caution.
- **Red**: brand accent, penalties, DNFs, danger.
- **Orange**: incidents, warnings, invalidated live laps.
- **White**: normal values in tables.

## Read before you change

- Parsing, driver changes, stints, fuel, live telemetry, the overlay, storage, backup or share links, also when the change is in `src/views/` or `src-tauri/`: `src/lib/AGENTS.md`

## How to work
- **Decide small things yourself.** Pick the sensible option for anything small and reversible, and list those decisions at the end. Ask first about database schema, auth, privacy, money, new dependencies and anything that cannot be undone. Say so when a simpler approach exists.
- **Simplicity.** Minimum code that solves the problem: no features, abstractions, configurability or error handling for cases that weren't asked for or can't happen.
- **Surgical changes.** Every changed line traces to the request. Match the existing style. Remove what your change made unused; list other problems you notice at the end and leave them alone.
- **Verify.** Turn the task into a check (a bug fix starts with a failing test) and loop until it passes. Test what you changed, then run the full check once at the end and report its result.
- No em dashes (U+2014): use a hyphen, comma, colon or parentheses. No filler or pleasantries.
- No git commands or commits unless explicitly asked. The user handles git.
