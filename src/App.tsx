import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useDesktopUpdate } from './lib/useDesktopUpdate';
import { FolderPicker } from './components/FolderPicker';
import { Header } from './components/Header';
import { Footer } from './components/Footer';
import { OverviewView } from './views/OverviewView';
import { PersonalBestsView } from './views/PersonalBestsView';
import { SessionsView } from './views/SessionsView';
import { SessionDetailView } from './views/SessionDetailView';
import { TracksView } from './views/TracksView';
import { TrackModeView } from './views/TrackModeView';
import { CarsView } from './views/CarsView';
import { RaceResultsView } from './views/RaceResultsView';
import { DriverProfileView } from './views/DriverProfileView';
import { RacePaceView } from './views/RacePaceView';
import { AboutView } from './views/AboutView';
import { LiveView } from './views/LiveView';
import { FuelCalculatorView } from './views/FuelCalculatorView';
import { SharedSessionView } from './views/SharedSessionView';
import { loadFolder, parseUploadedFiles } from './lib/parser';
import { getAllDrivers, detectPlayerDrivers, filterFilesByClasses, excludeSessions, sessionKey, deduplicateSessions, availableClasses, restoreClasses } from './lib/analytics';
import { useExcludedSessions } from './lib/live';
import { errorMessage } from './lib/formatting';
import { parseSessionContext } from './lib/sessionContext';
import { DataIndexProvider } from './lib/DataIndexContext';
import { SessionActionsContext, NotifyContext } from './lib/sessionMenu';
import * as storage from './lib/storage';
import { useTheme } from './lib/useTheme';
import { notifyNewSessions } from './lib/sessionNotifications';
import type { RaceFile, DriverSummary, CarClass, ResultsFolder } from './lib/types';

// The Live view needs the desktop app's LMU connection — a #live link in the browser lands on Overview
const desktopOnlyFallback = (view: string) => (view === 'live' && !isTauri() ? 'overview' : view);

// Views that can be restored without a context ('session' needs one, 'shared' is never an app view)
const RESTORABLE_VIEWS = new Set(['live', 'overview', 'bests', 'sessions', 'tracks', 'cars', 'races', 'fuel', 'profile', 'benchmarks', 'trackmode', 'about']);
const restoredView = (view: string | undefined) => desktopOnlyFallback(view && RESTORABLE_VIEWS.has(view) ? view : 'overview');

// History entry of a share link: `viaHistory` = pasted into this tab, so the app's own entry is behind it
type SharedHistoryState = { view: 'shared'; context: string | null; viaHistory?: boolean; direct?: boolean };

// Build a URL hash from view + context
const buildHash = (view: string, context: string | null) =>
  '#' + view + (context ? '/' + encodeURIComponent(context) : '');

// Short summary line for files that failed to parse
const LEGACY_CACHE_NOTICE =
  'Cached data was saved by an older app version — refresh from your folder or re-import your files for best results.';

const NO_FILES_NOTICE = 'No valid XML race files found.';

const failedFilesNotice = (failed: string[]) =>
  `${failed.length} file${failed.length === 1 ? '' : 's'} could not be parsed and ${failed.length === 1 ? 'was' : 'were'} skipped: ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? ', …' : ''}`;

// Parse a URL hash back into view + context
const parseHash = (hash: string): { view: string; context: string | null } | null => {
  if (!hash || hash === '#') return null;
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const slash = raw.indexOf('/');
  if (slash === -1) return { view: raw, context: null };
  try {
    return { view: raw.slice(0, slash), context: decodeURIComponent(raw.slice(slash + 1)) };
  } catch {
    return null; // malformed %-escape (e.g. a truncated pasted link) — land on the default view
  }
};

function App() {
  // A #shared/<payload> link shows that session on its own, whatever data is (or isn't) loaded
  const [sharedPayload, setSharedPayload] = useState(() => {
    const h = parseHash(window.location.hash);
    return h?.view === 'shared' ? h.context : null;
  });
  const [files, setFiles] = useState<RaceFile[]>([]);
  const [drivers, setDrivers] = useState<DriverSummary[]>([]);
  const [playerDrivers, setPlayerDrivers] = useState<string[]>([]);
  const [selectedDrivers, setSelectedDrivers] = useState<string[]>([]);
  const [selectedClasses, setSelectedClasses] = useState<CarClass[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Non-blocking warning (skipped files, stale cache, caching failure) — dismissible toast
  const [notices, setNotices] = useState<string[]>([]);
  const addNotice = useCallback((msg: string) => {
    setNotices(prev => (prev.includes(msg) ? prev : [...prev, msg]));
  }, []);
  const dismissNotice = useCallback((msg: string) => {
    setNotices(prev => prev.filter(n => n !== msg));
  }, []);
  const [activeView, setActiveView] = useState('overview');
  const [viewContext, setViewContext] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [hasCachedData, setHasCachedData] = useState(false);
  const [racePaceEnabled, setRacePaceEnabled] = useState(() => {
    const v = storage.lsGet(storage.KEYS.benchmarks);
    return v === null || v === '1';
  });
  const [dirHandle, setDirHandle] = useState<ResultsFolder | null>(null);
  const [notificationsEnabled, setNotificationsEnabled] = useState(() => storage.lsGet(storage.KEYS.notifications) !== '0');
  // Latest dataset for the folder watcher's before/after diff, without re-subscribing on every load
  const filesRef = useRef<RaceFile[]>([]);
  useEffect(() => { filesRef.current = files; }, [files]);
  const { theme, toggle: toggleTheme } = useTheme();
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      // Check for updates every 5 minutes
      if (registration) {
        setInterval(() => registration.update(), 5 * 60 * 1000);
      }
    },
  });
  const desktopUpdate = useDesktopUpdate();
  const updateAvailable = needRefresh || desktopUpdate.available;

  // Applies a parsed dataset to app state; returns the deduplicated array (or null if empty)
  // so callers can persist the deduplicated data instead of the raw parse.
  const applyParsedData = useCallback((rawParsed: RaceFile[], restoreFilters = false): RaceFile[] | null => {
    if (rawParsed.length === 0) {
      setError(NO_FILES_NOTICE);
      setLoading(false);
      return null;
    }
    const parsed = deduplicateSessions(rawParsed);
    setFiles(parsed);
    const classes = availableClasses(parsed);
    const allDriversList = getAllDrivers(parsed);
    setDrivers(allDriversList);
    const detected = detectPlayerDrivers(parsed);
    setPlayerDrivers(detected);

    const savedFilters = restoreFilters ? storage.loadFilters() : null;
    if (savedFilters) {
      // Restore saved filters, but only keep values that still exist in the data
      const validDrivers = savedFilters.selectedDrivers.filter(d => allDriversList.some(dl => dl.name === d));
      setSelectedDrivers(validDrivers.length > 0 ? validDrivers : detected);
      setSelectedClasses(restoreClasses(savedFilters.selectedClasses, classes));
    } else {
      setSelectedClasses(classes);
      setSelectedDrivers(detected);
    }
    // URL hash wins over saved view so deep links / reloads land on the right view
    const fromHash = parseHash(window.location.hash);
    if (fromHash && fromHash.view !== 'shared') {
      setActiveView(fromHash.view === 'session' && fromHash.context ? 'session' : restoredView(fromHash.view));
      setViewContext(fromHash.context);
    } else if (savedFilters) {
      setActiveView(restoredView(savedFilters.activeView));
    }
    setLoaded(true);
    return parsed;
  }, []);

  // Persist a dataset for resume; caching failure is non-fatal but worth surfacing
  const persistFiles = useCallback((parsed: RaceFile[]) => {
    storage.saveFiles(parsed).then(ok => {
      if (!ok) {
        console.warn('Failed to cache parsed files');
        addNotice('Could not cache your data — "Resume last session" will not be available.');
      }
    });
  }, [addNotice]);

  // Persist filters whenever they change (skip initial empty state)
  useEffect(() => {
    if (loaded) {
      storage.saveFilters(selectedDrivers, selectedClasses, activeView === 'session' ? 'sessions' : activeView);
    }
  }, [selectedDrivers, selectedClasses, activeView, loaded]);

  const handleFolderSelected = useCallback(async (handle: ResultsFolder) => {
    setLoading(true);
    setError(null);
    setDirHandle(handle);
    try {
      const { files: parsed, failedFiles } = await loadFolder(handle);
      const deduped = applyParsedData(parsed, true);
      if (deduped) {
        persistFiles(deduped);
        storage.saveDataSource('directory');
        storage.saveDirectoryHandle(handle);
      }
      if (failedFiles.length > 0) addNotice(failedFilesNotice(failedFiles));
    } catch (e) {
      setError(`Failed to load data: ${errorMessage(e)}`);
    } finally {
      setLoading(false);
    }
  }, [applyParsedData, persistFiles, addNotice]);

  // Auto-restore cached data on mount
  useEffect(() => {
    (async () => {
      const [cached, handle] = await Promise.all([storage.loadCachedFiles(), storage.loadDirectoryHandle()]);
      if (!cached || cached.files.length === 0) {
        // Desktop first run: load the LMU results folder straight away if it's in a Steam library
        if (isTauri()) {
          const found = await invoke<string | null>('find_results_dir').catch(() => null);
          if (found) handleFolderSelected(found);
        }
        return;
      }
      setHasCachedData(true);
      applyParsedData(cached.files, true);
      let legacyCache = cached.legacy;
      // Directory handle enables the refresh button
      if (handle) {
        setDirHandle(handle);
        // If data came from a directory, try to re-read fresh data
        if (storage.loadDataSource() === 'directory') {
          try {
            // Permission not granted needs a user gesture (refresh button) — stay silent
            const perm = typeof handle === 'string' ? 'granted' : await handle.queryPermission({ mode: 'read' });
            if (perm === 'granted') {
              const { files: fresh, failedFiles } = await loadFolder(handle);
              const deduped = applyParsedData(fresh, true);
              if (deduped) {
                persistFiles(deduped);
                legacyCache = false; // fresh parse replaced the stale cache
              } else {
                addNotice(NO_FILES_NOTICE);
              }
              if (failedFiles.length > 0) addNotice(failedFilesNotice(failedFiles));
            }
          } catch {
            addNotice('Showing cached data — folder could not be re-read.');
          }
        }
      }
      if (legacyCache) addNotice(LEGACY_CACHE_NOTICE);
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleFilesUploaded = useCallback(async (uploadedFiles: File[]) => {
    setLoading(true);
    setError(null);
    setDirHandle(null);
    try {
      const { files: parsed, failedFiles } = await parseUploadedFiles(uploadedFiles);
      const deduped = applyParsedData(parsed, true);
      if (deduped) {
        persistFiles(deduped);
        storage.saveDataSource('upload');
        storage.clearDirectoryHandle();
      }
      if (failedFiles.length > 0) addNotice(failedFilesNotice(failedFiles));
    } catch (e) {
      setError(`Failed to load data: ${errorMessage(e)}`);
    } finally {
      setLoading(false);
    }
  }, [applyParsedData, persistFiles, addNotice]);

  // Resolves to the refreshed dataset (null on failure) so the folder watcher can diff it.
  // Failures are notices: `error` only shows on the start screen, and the old data is still up here
  const handleRefresh = useCallback(async (): Promise<RaceFile[] | null> => {
    const handle = dirHandle;
    if (!handle) return null;
    setLoading(true);
    try {
      const perm = typeof handle === 'string' ? 'granted' : await handle.requestPermission({ mode: 'read' });
      if (perm !== 'granted') {
        addNotice('Permission to read folder was denied.');
        return null;
      }
      const { files: parsed, failedFiles } = await loadFolder(handle);
      const deduped = applyParsedData(parsed, true);
      if (deduped) persistFiles(deduped);
      else addNotice(NO_FILES_NOTICE);
      if (failedFiles.length > 0) addNotice(failedFilesNotice(failedFiles));
      return deduped;
    } catch (e) {
      addNotice(`Failed to refresh data: ${errorMessage(e)}`);
      return null;
    } finally {
      setLoading(false);
    }
  }, [applyParsedData, persistFiles, dirHandle, addNotice]);

  // Desktop: re-read the folder whenever LMU writes a results XML, and notify about what's new
  useEffect(() => {
    if (typeof dirHandle !== 'string') return;
    invoke('watch_results', { dir: dirHandle }).catch(e => console.warn('Folder watch failed:', e));
    let timer: number | undefined;
    const unlisten = listen('results-changed', () => {
      clearTimeout(timer);
      // LMU writes the XML in several chunks — wait until it settles
      timer = window.setTimeout(async () => {
        const prev = filesRef.current;
        const next = await handleRefresh();
        if (next && notificationsEnabled) notifyNewSessions(prev, next);
      }, 2000);
    });
    return () => {
      clearTimeout(timer);
      unlisten.then(off => off());
    };
  }, [dirHandle, handleRefresh, notificationsEnabled]);

  const handleToggleNotifications = useCallback(() => {
    setNotificationsEnabled(prev => {
      storage.lsSet(storage.KEYS.notifications, prev ? '0' : '1');
      return !prev;
    });
  }, []);

  const handleResumeCached = useCallback(async () => {
    const cached = await storage.loadCachedFiles();
    if (!cached || cached.files.length === 0) return;
    applyParsedData(cached.files, true);
    if (cached.legacy) addNotice(LEGACY_CACHE_NOTICE);
    const handle = await storage.loadDirectoryHandle();
    if (handle) setDirHandle(handle);
  }, [applyParsedData, addNotice]);

  const handleReload = useCallback(() => {
    if (!window.confirm('This clears the cached data, filters, and your driver profile. Session notes and excluded sessions are kept. Continue?')) return;
    setFiles([]);
    setDrivers([]);
    setSelectedDrivers([]);
    setSelectedClasses([]);
    setLoaded(false);
    setError(null);
    setNotices([]);
    storage.clearAll();
    setRacePaceEnabled(true); // matches the default when the cleared key is absent
    setDirHandle(null);
    setHasCachedData(false);
  }, []);

  const handleToggleRacePace = useCallback(() => {
    setRacePaceEnabled(prev => {
      const next = !prev;
      storage.lsSet(storage.KEYS.benchmarks, next ? '1' : '0');
      if (!next && activeView === 'benchmarks') setActiveView('overview');
      return next;
    });
  }, [activeView]);

  const isPoppingRef = useRef(false);
  // "Analyze your own races" on a pasted link walks back through history to the app's entry
  const exitingSharedRef = useRef(false);
  const currentViewRef = useRef({ activeView, viewContext });
  useEffect(() => { currentViewRef.current = { activeView, viewContext }; });

  // A share link opened directly: mark its entry so popstate and exit can tell it from a pasted one
  // (history.state survives reloads, a ref wouldn't)
  useEffect(() => {
    const h = parseHash(window.location.hash);
    if (h?.view === 'shared' && !window.history.state) {
      window.history.replaceState({ view: 'shared', context: h.context, direct: true } satisfies SharedHistoryState, '');
    }
  }, []);

  // Push history entry when view changes (unless triggered by popstate)
  useEffect(() => {
    if (!loaded || sharedPayload) return;
    if (isPoppingRef.current) {
      isPoppingRef.current = false;
      return;
    }
    window.scrollTo(0, 0);
    const hash = buildHash(activeView, viewContext);
    const state = { view: activeView, context: viewContext };
    if (window.location.hash !== hash) {
      window.history.pushState(state, '', hash);
    } else if (!window.history.state) {
      window.history.replaceState(state, '', hash);
    }
  }, [activeView, viewContext, loaded, sharedPayload]);

  // Listen for browser back/forward
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const state = (e.state as { view: string; context: string | null } | null) ?? parseHash(window.location.hash);
      if (state?.view === 'shared') {
        const entry = e.state as SharedHistoryState | null;
        if (exitingSharedRef.current) {
          // Leaving: skip over earlier pasted links; a directly opened one becomes the app's entry
          if (entry?.viaHistory) {
            window.history.back();
            return;
          }
          exitingSharedRef.current = false;
          const { activeView, viewContext } = currentViewRef.current;
          window.history.replaceState({ view: activeView, context: viewContext }, '', buildHash(activeView, viewContext));
          setSharedPayload(null);
          return;
        }
        // A link pasted into this tab arrives as a fresh entry without state
        if (!entry) window.history.replaceState({ view: 'shared', context: state.context, viaHistory: true } satisfies SharedHistoryState, '');
        setSharedPayload(state.context);
        return;
      }
      exitingSharedRef.current = false;
      setSharedPayload(null);
      if (!state) return;
      isPoppingRef.current = true;
      setActiveView(state.view === 'session' ? 'session' : restoredView(state.view));
      setViewContext(state.context);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigateTo = useCallback((view: string, context?: string) => {
    setActiveView(view);
    setViewContext(context ?? null);
  }, []);

  const classes = useMemo(() => availableClasses(files), [files]);
  const classFiles = useMemo(
    () => filterFilesByClasses(files, selectedClasses),
    [files, selectedClasses]
  );
  const [excludedIds, toggleExcluded] = useExcludedSessions();
  const filteredFiles = useMemo(() => excludeSessions(classFiles, excludedIds), [classFiles, excludedIds]);
  const sessionActions = useMemo(() => ({ onNavigate: navigateTo, excludedIds, toggleExcluded }), [navigateTo, excludedIds, toggleExcluded]);
  // Excluded sessions stay reachable (Session Detail, Sessions view list) so they can be included again
  const excludedSessions = useMemo(() => classFiles.flatMap(file => file.sessions
    .filter(session => excludedIds.has(sessionKey(file.fileName, session.sessionIndex)))
    .map(session => ({ file, session, driver: session.drivers.find(d => selectedDrivers.includes(d.name)) ?? session.drivers[0] }))),
  [classFiles, excludedIds, selectedDrivers]);

  // Resolve session detail from viewContext "fileName::sessionIndex[::driverName]"
  const sessionDetail = useMemo(() => {
    if (activeView !== 'session' || !viewContext) return null;
    const { fileName, sessionIndex, driverName } = parseSessionContext(viewContext);
    // All classes, whatever the filter: positions and gaps only make sense in the full field
    const file = files.find(f => f.fileName === fileName);
    if (!file) return null;
    const session = file.sessions.find(s => s.sessionIndex === sessionIndex);
    if (!session) return null;
    const driver = driverName
      ? session.drivers.find(d => d.name === driverName)
      : session.drivers.find(d => selectedDrivers.includes(d.name));
    if (!driver) return null;
    return { file, session, driver };
  }, [activeView, viewContext, files, selectedDrivers]);

  const handleSessionBack = useCallback(() => {
    window.history.back();
  }, []);

  // One stacked container so update + warning toasts never overlap
  const toasts = (updateAvailable || notices.length > 0) && (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex flex-col items-center gap-2">
      {updateAvailable && (
        <div className="flex items-center gap-3 bg-racing-card border border-racing-red/50 px-4 py-3 rounded-lg shadow-lg shadow-racing-red/20">
          <span className="text-sm text-racing-light">A new version is available</span>
          <button
            onClick={() => (desktopUpdate.available ? desktopUpdate.install() : updateServiceWorker(true))}
            disabled={desktopUpdate.installing}
            className="px-3 py-1 text-sm font-bold bg-racing-red text-white rounded hover:bg-racing-red/80 transition-colors disabled:opacity-50"
          >
            {desktopUpdate.installing ? 'Updating…' : 'Update'}
          </button>
        </div>
      )}
      {/* Non-blocking warnings (skipped files, stale cache, caching failure) */}
      {notices.map(msg => (
        <div key={msg} className="flex items-center gap-3 bg-racing-card border border-racing-yellow/50 px-4 py-3 rounded-lg shadow-lg">
          <span className="text-sm text-racing-light">{msg}</span>
          <button
            onClick={() => dismissNotice(msg)}
            className="px-3 py-1 text-sm font-bold bg-racing-yellow/20 text-racing-yellow rounded hover:bg-racing-yellow/30 transition-colors"
          >
            Dismiss
          </button>
        </div>
      ))}
    </div>
  );


  if (sharedPayload) {
    return (
      // key: a new link starts from a fresh view (no stale session, error or slow earlier parse)
      <SharedSessionView key={sharedPayload} encoded={sharedPayload} onExit={() => {
        if ((window.history.state as SharedHistoryState | null)?.viaHistory) {
          // Pasted into this tab: walk back to the app's own entry (popstate clears the link)
          exitingSharedRef.current = true;
          window.history.back();
          return;
        }
        // Opened directly: replace with the app's own entry so the history-push effect finds it and adds nothing
        window.history.replaceState({ view: activeView, context: viewContext }, '', buildHash(activeView, viewContext));
        setSharedPayload(null);
      }} />
    );
  }

  if (!loaded) {
    return (
      <>
        <FolderPicker
          onFolderSelected={handleFolderSelected}
          onFilesUploaded={handleFilesUploaded}
          onResumeCached={hasCachedData ? handleResumeCached : undefined}
          loading={loading}
          error={error}
        />
        {toasts}
      </>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-racing-black">
      <Header
        selectedDrivers={selectedDrivers}
        drivers={drivers}
        playerDrivers={playerDrivers}
        onDriverChange={setSelectedDrivers}
        classes={classes}
        selectedClasses={selectedClasses}
        onClassChange={setSelectedClasses}
        onReload={handleReload}
        onRefresh={dirHandle ? handleRefresh : undefined}
        refreshing={loading}
        activeView={activeView === 'session' ? 'sessions' : activeView}
        onViewChange={(view: string) => { setActiveView(view); setViewContext(null); }}
        racePaceEnabled={racePaceEnabled}
        onToggleRacePace={handleToggleRacePace}
        notificationsEnabled={notificationsEnabled}
        onToggleNotifications={isTauri() ? handleToggleNotifications : undefined}
        theme={theme}
        onToggleTheme={toggleTheme}
      />

      <main className="flex-1 max-w-[1600px] w-full mx-auto px-4 py-6">
        {activeView === 'about' ? (
          <AboutView />
        ) : selectedDrivers.length === 0 ? (
          <div className="text-center py-20 text-racing-muted">
            <p className="text-lg">No drivers selected</p>
            <p className="text-sm mt-1">Select at least one driver from the dropdown above.</p>
          </div>
        ) : (
          <NotifyContext.Provider value={addNotice}>
          <SessionActionsContext.Provider value={sessionActions}>
          <DataIndexProvider files={filteredFiles} driverNames={selectedDrivers}>
            {activeView === 'overview' && <OverviewView files={filteredFiles} driverNames={selectedDrivers} onNavigate={navigateTo} />}
            {activeView === 'bests' && <PersonalBestsView files={filteredFiles} driverNames={selectedDrivers} onNavigate={navigateTo} />}
            {activeView === 'sessions' && <SessionsView files={filteredFiles} driverNames={selectedDrivers} onNavigate={navigateTo} excluded={excludedSessions} onToggleExcluded={toggleExcluded} />}
            {activeView === 'session' && sessionDetail && (
              <SessionDetailView file={sessionDetail.file} session={sessionDetail.session} driver={sessionDetail.driver} onBack={handleSessionBack} onNavigate={navigateTo} playerNames={selectedDrivers}
                excluded={excludedIds.has(sessionKey(sessionDetail.file.fileName, sessionDetail.session.sessionIndex))}
                onToggleExcluded={() => toggleExcluded(sessionKey(sessionDetail.file.fileName, sessionDetail.session.sessionIndex))} />
            )}
            {activeView === 'session' && !sessionDetail && (
              <div className="text-center py-20 text-racing-muted">
                <p className="text-lg">Session not found</p>
                <p className="text-sm mt-1">It isn't in the loaded results, or none of the selected drivers took part.</p>
                <button onClick={() => navigateTo('sessions')}
                  className="mt-4 px-4 py-2 rounded-lg text-xs font-medium border border-racing-border hover:text-white transition-colors cursor-pointer">
                  Back to sessions
                </button>
              </div>
            )}
            {activeView === 'tracks' && <TracksView files={filteredFiles} driverNames={selectedDrivers} initialTrack={viewContext} onNavigate={navigateTo} />}
            {activeView === 'cars' && <CarsView files={filteredFiles} driverNames={selectedDrivers} initialCar={viewContext} onNavigate={navigateTo} />}
            {activeView === 'benchmarks' && <RacePaceView files={filteredFiles} driverNames={selectedDrivers} onNavigate={navigateTo} onViewChange={setActiveView} />}
            {activeView === 'trackmode' && <TrackModeView files={filteredFiles} driverNames={selectedDrivers} initialTrack={viewContext} onNavigate={navigateTo} onViewChange={setActiveView} />}
            {activeView === 'fuel' && <FuelCalculatorView />}
            {activeView === 'races' && <RaceResultsView files={filteredFiles} driverNames={selectedDrivers} onNavigate={navigateTo} />}
            {activeView === 'live' && isTauri() && <LiveView files={filteredFiles} driverNames={selectedDrivers} benchmarksEnabled={racePaceEnabled} />}
            {activeView === 'profile' && <DriverProfileView files={filteredFiles} driverNames={selectedDrivers} />}
          </DataIndexProvider>
          </SessionActionsContext.Provider>
          </NotifyContext.Provider>
        )}
      </main>

      <Footer />
      {toasts}
    </div>
  );
}

export default App;
