# src/lib: data format, stints, live telemetry, persistence

## LMU XML files

- Files are named like `2026_03_14_13_23_07-86P1.xml`: timestamp plus session code (P = Practice, Q = Qualifying, R = Race). Sample files belong in `data/`, which is gitignored and may be missing.
- rFactor format: `<RaceResults>` holds session elements (`<Practice1>`, `<Qualify>`, `<Race>`), each with `<Driver>` elements holding `<Lap>` elements whose attributes carry sectors, tire wear, fuel and speed.
- `<Stream>` holds incidents, penalties, track limits, `<DriverChange>`, `<ChatMessage>` and `<Sector>` (a new class-best sector). A `<Sector>` `et` can run about 2 s off the lap clock after a rejoin, and records get re-logged out of order.
- `loadFolder()` and `parseUploadedFiles()` return `{ files, failedFiles }`: a corrupt file is skipped and reported, not fatal.
- `deduplicateSessions()` merges rejoin fragments (same timestamp, track and source tag).
- Drop repeated stream events with `dropRepeats()`, both when parsing and when merging fragments. Sector records use a 45 s window per file but 5 s when merging, because fragment clocks can restart.
- Fields added later are optional on `SessionData`, because older caches lack them. `loadCachedFiles()` flags such caches as `legacy` so the re-import notice shows.
- Missing is not zero: a missing `<NumDriverChanges>` means unknown, and `FixedSetups`, `FixedUpgrades` and `TireWarmers` are undefined when absent.

## Driver changes

- Prefer each car's own `<Swap startLap endLap>` list; it is authoritative. `<DriverChange>` is often incomplete, so compare it with the driver's `<NumDriverChanges>`.
- A swap is logged during the stop, after the out-lap's `et` (lap start).
- A `<Swap>` range ends on the in-lap or on the out-lap after it, depending on where the stop falls. Attribute a stint by its in-lap.
- A leading `1-1` swap on an untimed lap 1 is the livery's placeholder driver; parsing folds it away.
- The stream logs incidents, penalties and track limits under whoever was driving: match them against `carDrivers()`, not the entry's name.
- Stints also split at swaps away from a stop (garage swaps).
- Several cars can share a livery name, which is what the stream log uses. `carDriverChanges()` filters by the entry's `Slot=`, or for older caches by the swap chain linked to the entry's driver.

## Laps, stints and fuel (`stints.ts`)

- The pit flag is on the in-lap.
- LMU books the refuel into the out-lap's `fuelUsed`/`veUsed`, so usage skips lap 1, in-laps and out-laps. Run `usageLaps()` on a driver's whole lap list, never on a stint slice: it needs the previous lap to spot an out-lap.
- `truePace()` is the median of the 5 fastest laps. `getClassGaps()` works from lap completion times.
- The Fuel Calculator takes its median use per lap from sessions with 1x fuel rate only.

## Live telemetry and overlay (desktop only)

- `lmu_live` in `src-tauri/src/lib.rs` proxies LMU's REST API (`localhost:6397/rest/watch/{standings,sessionInfo}`), because the game sends no CORS headers. The app polls it every 100 ms.
- The overlay is a second window (`index.html?overlay`, routed in `src/main.tsx`), styled after LMU's timing widget. It loads the cached files itself and resizes to its card. The game must run borderless or windowed for it to be visible.
- Main window and overlay share targets and settings through localStorage and the `storage` event (`useSyncedLocal`, `useSyncedSet`), not through React state.
- `LapClock` writes the DOM directly every frame so the clock does not re-render the view.
- `sessionNotifications.ts` compares the datasets before and after a folder-watch refresh to notify about new PBs and sessions.

## Persistence, backup, sharing

- IndexedDB holds the parsed files (versioned cache) and the folder handle; localStorage holds filters, profile and settings. If IndexedDB is unavailable, files fall back to localStorage.
- Session notes, excluded sessions and the theme survive a data reload (`KEEP_ON_CLEAR`); all other keys are wiped.
- A backup is the cached files plus every `KEYS` value except `files` and `dataSource`. Restore validates the file shapes, writes storage and detaches the results folder, because re-reading it would replace the restored results. Then the page reloads.
- A share link is one session deflated into `#shared/<base64url>`: the shared driver's full laps, class rivals as lap tuples, and no chat, because those are other people's words. Links from the desktop app point to lmu.a31.at. `SharedSessionView` renders without any loaded data, inside an error boundary.
- Share images (`shareCard.ts`) are 1200x630 and always dark, whatever the theme.
