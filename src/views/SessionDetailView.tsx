import { useState, useMemo, useCallback, memo } from 'react';
import { ArrowLeft, Users, Timer, BarChart3, LifeBuoy, AlertTriangle, Ban, ShieldAlert, UserCheck, EyeOff, Eye, Layers, MessageSquare, Zap, Share2, ImageDown, Image as ImageIcon, Link2 } from 'lucide-react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, BarChart, Bar, Legend, ReferenceLine } from 'recharts';
import { ClassBadge } from '../components/ClassBadge';
import { DataCardHeader } from '../components/DataCardHeader';
import { SortableTable, type Column } from '../components/SortableTable';
import { ExportButton } from '../components/ExportButton';
import { SessionLink } from '../components/SessionLink';
import { trackLabel } from '../lib/racepace';
import { getTireWearPerLap, getTopSpeed, isDnf, isDriverIncident, isOnline, isValidLap, lapTimeStats, MAX_INT32_SENTINEL, sessionKey } from '../lib/analytics';
import { formatFinishStatus, formatLapTime, formatSector, formatSpeed, formatEventTime, getChartTooltipStyle, getConsistencyColor, getSessionTypeStyle, CHART_AXIS_TICK, CHART_GRID_STROKE } from '../lib/formatting';
import { getStints, getClassGaps, usagePerLap, carDriverChanges, carDrivers, hasReliableDrivers, type Stint } from '../lib/stints';
import { useSessionMenu, type SessionRef } from '../lib/sessionMenu';
import { useSessionNotes, allTags } from '../lib/sessionNotes';
import { SessionNotesCard } from '../components/SessionNotesCard';
import { ContextMenu, type MenuState } from '../components/ContextMenu';
import { sessionCard, copyShareCard, downloadShareCard } from '../lib/shareCard';
import { buildShareLink } from '../lib/shareLink';
import { errorMessage } from '../lib/formatting';
import type { RaceFile, SessionData, DriverResult, LapData, ChatData, SectorBestData, CarClass } from '../lib/types';
import { TrackLink, CarLink } from '../components/EntityLinks';

type Tab = 'overview' | 'laps' | 'stints' | 'charts' | 'tyres' | 'incidents' | 'penalties' | 'tracklimits' | 'sectors' | 'chat';

interface SessionDetailViewProps {
  onNavigate?: (view: string, context?: string) => void;
  /** The app-level driver selection — defines who "me" is (the XML isPlayer flag is unreliable online). */
  playerNames?: string[];
  file: RaceFile;
  session: SessionData;
  driver: DriverResult;
  onBack: () => void;
  /** Opened from a #shared link: someone else's session, so no notes */
  shared?: boolean;
  /** Whether this session is left out of all stats, bests and benchmarks */
  excluded?: boolean;
  onToggleExcluded?: () => void;
}

export const SessionDetailView = memo(function SessionDetailView({ file, session, driver, onBack, onNavigate, playerNames, shared, excluded, onToggleExcluded }: SessionDetailViewProps) {
  const [activeTab, setActiveTab] = useState<Tab>('overview');
  const [notes, saveNote] = useSessionNotes();
  const noteKey = sessionKey(file.fileName, session.sessionIndex);
  const knownTags = useMemo(() => allTags(notes), [notes]);

  // Share: image card (clipboard or file) and a link that carries the session itself
  const [shareMenu, setShareMenu] = useState<MenuState | null>(null);
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  const closeShareMenu = useCallback(() => setShareMenu(null), []);
  const flash = (msg: string) => { setShareStatus(msg); setTimeout(() => setShareStatus(null), 3000); };
  const share = (action: () => Promise<string>) => () => { action().then(flash, e => flash(`Sharing failed: ${errorMessage(e)}`)); };
  const openShareMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const card = () => sessionCard(file, session, driver);
    setShareMenu({ x: r.left, y: r.bottom + 4, items: [
      { label: 'Copy image', icon: <ImageIcon className="w-3.5 h-3.5" />, onClick: share(async () => {
        if (await copyShareCard(card())) return 'Image copied';
        await downloadShareCard(card());
        return 'Image downloaded';
      }) },
      { label: 'Download image', icon: <ImageDown className="w-3.5 h-3.5" />, onClick: share(async () => { await downloadShareCard(card()); return 'Image downloaded'; }) },
      { label: 'Copy link', icon: <Link2 className="w-3.5 h-3.5" />, onClick: share(async () => {
        const url = await buildShareLink(file, session, driver);
        await navigator.clipboard.writeText(url);
        return `Link copied (${Math.ceil(url.length / 1024)} KB)`;
      }) },
    ] });
  };

  const validLaps = useMemo(() => driver.laps.filter(isValidLap), [driver.laps]);

  // Shared cars: events are logged under whoever was driving, so show the whole crew's
  const crew = useMemo(() => carDrivers(session, driver), [session, driver]);
  const driverIncidents = useMemo(() =>
    session.incidents.filter(i => isDriverIncident(i, crew)),
    [session.incidents, crew]
  );
  const driverPenalties = useMemo(() =>
    session.penalties.filter(p => crew.has(p.driver)),
    [session.penalties, crew]
  );
  const driverTrackLimits = useMemo(() =>
    session.trackLimits.filter(tl => crew.has(tl.driver)),
    [session.trackLimits, crew]
  );

  // Consistency stats
  const stats = useMemo(() => {
    if (validLaps.length === 0) return null;
    const times = validLaps.map(l => l.lapTime!);
    const best = Math.min(...times);
    const worst = Math.max(...times);
    const median = [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)];
    const { avg, stdDev, consistency } = lapTimeStats(times);

    // LMU records 0 km/h on some laps (often online) — leave those out instead of dragging the average down
    const speeds = validLaps.map(l => l.topSpeed).filter(v => v > 0);
    const avgSpeed = speeds.length ? speeds.reduce((s, v) => s + v, 0) / speeds.length : null;
    const topSpeed = speeds.length ? Math.max(...speeds) : null;

    // Fuel per lap — same median over lap 1/in/out-lap-free laps as the Stints tab and Fuel Calculator
    const fuelPerLap = usagePerLap(driver.laps).fuel;
    const avgFuelPerLap = fuelPerLap === null ? null : fuelPerLap * 100;

    return { best, worst, avg, median, stdDev, consistency, avgSpeed, topSpeed, avgFuelPerLap };
  }, [validLaps, driver.laps]);

  // The local player's entry in this session (for the "Select me" shortcut)
  const playerDriver = useMemo(() =>
    session.drivers.find(d => playerNames?.includes(d.name))
      ?? session.drivers.find(d => d.isPlayer)
      ?? null,
    [session.drivers, playerNames]);

  // Session standings (all drivers in this session), stats precomputed once per row
  const standings = useMemo(() => {
    const sorted = [...session.drivers].sort((a, b) => {
      if (session.type === 'Race') return a.position - b.position;
      return (a.bestLapTime ?? Infinity) - (b.bestLapTime ?? Infinity);
    });
    return sorted.map((d, i): StandingRow => ({
      ...d,
      rank: session.type === 'Race' && d.position > 0 ? d.position : i + 1,
      driverTopSpeed: getTopSpeed(d.laps),
      wearPerLap: getTireWearPerLap(d.laps),
    }));
  }, [session]);

  const TABS: { id: Tab; label: string; icon: React.ReactNode; count?: number }[] = [
    { id: 'overview', label: 'Standings', icon: <Users className="w-3.5 h-3.5" /> },
    { id: 'laps', label: 'Lap Details', icon: <Timer className="w-3.5 h-3.5" /> },
    { id: 'stints', label: 'Stints', icon: <Layers className="w-3.5 h-3.5" /> },
    { id: 'charts', label: 'Charts', icon: <BarChart3 className="w-3.5 h-3.5" /> },
    { id: 'tyres', label: 'Tyre Wear', icon: <LifeBuoy className="w-3.5 h-3.5" /> },
    { id: 'incidents', label: 'Incidents', icon: <AlertTriangle className="w-3.5 h-3.5" />, count: driverIncidents.length },
    { id: 'penalties', label: 'Penalties', icon: <Ban className="w-3.5 h-3.5" />, count: driverPenalties.length },
    { id: 'tracklimits', label: 'Track Limits', icon: <ShieldAlert className="w-3.5 h-3.5" />, count: driverTrackLimits.length },
    { id: 'sectors', label: 'Sector Bests', icon: <Zap className="w-3.5 h-3.5" /> },
    { id: 'chat', label: 'Chat', icon: <MessageSquare className="w-3.5 h-3.5" />, count: session.chat?.length ?? 0 },
  ];
  const lapRef = (driverName: string, lapTime: number | null): SessionRef =>
    ({ fileName: file.fileName, sessionIndex: session.sessionIndex, driverName, lapTime, current: driverName === driver.name });

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={onBack}
          className="p-2 rounded-lg text-racing-muted hover:text-white hover:bg-racing-highlight/20 transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        {/* min-w: on phones the title keeps the first row and the buttons wrap below */}
        <div className="flex-1 min-w-[16rem]">
          <div className="flex items-center gap-3">
            <span className={`px-2.5 py-1 rounded text-xs font-bold ${getSessionTypeStyle(session.type)}`}>
              {session.type}
            </span>
            <h1 className="font-racing text-lg font-bold text-white tracking-wider truncate"><TrackLink track={file.trackCourse} /></h1>
            <ClassBadge carClass={driver.carClass} />
          </div>
          <p className="text-racing-muted text-xs mt-0.5">
            {driver.name} &middot; <CarLink car={driver.carType} /> &middot; #{driver.carNumber} &middot; {session.dateTime || file.timeString}
            {isOnline(file) && <span className="text-racing-blue ml-2">Online</span>}
            {excluded && <span className="text-racing-orange ml-2">Excluded from stats</span>}
          </p>
        </div>
        {onNavigate && playerDriver && playerDriver.name !== driver.name && (
          <SessionLink fileName={file.fileName} sessionIndex={session.sessionIndex} driverName={playerDriver.name} onNavigate={onNavigate}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-racing-green/10 border border-racing-green/25 text-racing-green hover:bg-racing-green/20 transition-colors cursor-pointer whitespace-nowrap">
            <UserCheck className="w-3.5 h-3.5" /> Select me
          </SessionLink>
        )}
        {shareStatus && <span className="text-xs text-racing-green whitespace-nowrap">{shareStatus}</span>}
        <button onClick={openShareMenu} title="Share this session as an image or link"
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-racing-border text-racing-muted hover:text-white hover:bg-racing-highlight/20 transition-colors cursor-pointer whitespace-nowrap">
          <Share2 className="w-3.5 h-3.5" /> Share
        </button>
        {shareMenu && <ContextMenu menu={shareMenu} onClose={closeShareMenu} />}
        {onToggleExcluded && (
          <button onClick={onToggleExcluded}
            title={excluded ? 'Count this session in stats, bests and benchmarks again' : 'Leave this session out of all stats, bests and benchmarks'}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${excluded
              ? 'bg-racing-orange/10 border-racing-orange/25 text-racing-orange hover:bg-racing-orange/20'
              : 'border-racing-border text-racing-muted hover:text-white hover:bg-racing-highlight/20'}`}>
            {excluded ? <><Eye className="w-3.5 h-3.5" /> Include session</> : <><EyeOff className="w-3.5 h-3.5" /> Exclude this session</>}
          </button>
        )}
      </div>

      {/* Driver / session / performance context — always visible, independent of the active tab */}
      <DriverSessionCards file={file} session={session} driver={driver} stats={stats} />

      {/* key: reset the draft when navigating to another session */}
      {!shared && <SessionNotesCard key={noteKey} value={notes[noteKey] ?? { note: '', tags: [] }} knownTags={knownTags} onChange={v => saveNote(noteKey, v)} />}

      {/* Tabs */}
      <nav className="flex gap-0 border-b border-racing-border overflow-x-auto scrollbar-none">
        {TABS.map(tab => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`flex items-center gap-1.5 px-4 py-2.5 text-xs font-medium tracking-wider uppercase whitespace-nowrap transition-colors cursor-pointer border-b-2 -mb-px
              ${activeTab === tab.id
                ? 'border-racing-red text-white'
                : 'border-transparent text-racing-muted hover:text-racing-text'}`}
          >
            {tab.icon}
            {tab.label}
            {tab.count !== undefined && tab.count > 0 && (
              <span className={`ml-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold
                ${tab.id === 'incidents' ? 'bg-racing-orange/20 text-racing-orange' :
                  tab.id === 'penalties' ? 'bg-racing-red/20 text-racing-red' :
                  tab.id === 'chat' ? 'bg-racing-highlight/30 text-racing-text' :
                  'bg-racing-yellow/20 text-racing-yellow'}`}>
                {tab.count}
              </span>
            )}
          </button>
        ))}
      </nav>

      {/* Tab Content */}
      {activeTab === 'overview' && (
        <StandingsTab file={file} session={session} driver={driver} standings={standings} onNavigate={onNavigate} lapRef={lapRef} />
      )}
      {activeTab === 'laps' && <LapsTab driver={driver} validLaps={validLaps} lapRef={lapRef} />}
      {activeTab === 'stints' && <StintsTab session={session} driver={driver} />}
      {activeTab === 'charts' && <ChartsTab driver={driver} session={session} validLaps={validLaps} />}
      {activeTab === 'tyres' && <TyreWearTab driver={driver} />}
      {activeTab === 'incidents' && <IncidentsTab incidents={driverIncidents} />}
      {activeTab === 'penalties' && <PenaltiesTab penalties={driverPenalties} showDriver={crew.size > 1} />}
      {activeTab === 'tracklimits' && <TrackLimitsTab trackLimits={driverTrackLimits} showDriver={crew.size > 1} />}
      {activeTab === 'sectors' && <SectorBestsTab session={session} driver={driver} />}
      {activeTab === 'chat' && <ChatTab chat={session.chat ?? []} driver={driver} />}
    </div>
  );
});

// ── Overview Tab ──────────────────────────────────────────────────────────────

interface StatsData {
  best: number; worst: number; avg: number; median: number;
  stdDev: number; consistency: number; avgSpeed: number | null; topSpeed: number | null;
  avgFuelPerLap: number | null;
}

type StandingRow = DriverResult & { rank: number; driverTopSpeed: number | null; wearPerLap: number | null };

function DriverSessionCards({ file, session, driver, stats }: {
  file: RaceFile; session: SessionData; driver: DriverResult; stats: StatsData | null;
}) {
  return (
    <div className="space-y-4">
      {/* Session Info */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Driver Info */}
        <div className="data-card carbon-fiber p-5">
          <h3 className="text-xs uppercase tracking-wider text-racing-muted mb-3 font-medium">Driver Info — {driver.name}</h3>
          <div className="grid grid-cols-2 gap-y-2.5 gap-x-4 text-sm">
            <InfoRow label="Team" value={driver.teamName} />
            <InfoRow label="Car #" value={driver.carNumber} />
            <InfoRow label="Status" value={formatFinishStatus(driver)}
              valueClass={!isDnf(driver.finishStatus) ? 'text-racing-green' : 'text-racing-red'} />
            <InfoRow label="Pitstops" value={String(driver.pitstops)} />
            {session.type === 'Race' && (
              <>
                <InfoRow label="Position" value={`P${driver.position} / ${session.drivers.length}`} valueClass="text-racing-gold font-bold" />
                <InfoRow label="Class Pos" value={`P${driver.classPosition}`} valueClass="text-racing-gold font-bold" />
                {driver.gridPosition && (
                  <InfoRow label="Grid" value={`P${driver.gridPosition}`} />
                )}
                {driver.gridPosition && (
                  <InfoRow label="Gain"
                    value={`${driver.gridPosition - driver.position > 0 ? '+' : ''}${driver.gridPosition - driver.position}`}
                    valueClass={driver.gridPosition - driver.position > 0 ? 'text-racing-green' : driver.gridPosition - driver.position < 0 ? 'text-racing-red' : 'text-racing-muted'} />
                )}
              </>
            )}
            {driver.controlAndAids && (
              <div className="col-span-2">
                <span className="text-racing-muted">Aids:</span>{' '}
                <span className="text-racing-muted/70 text-xs">{driver.controlAndAids}</span>
              </div>
            )}
          </div>
        </div>

        {/* Session Settings */}
        <div className="data-card carbon-fiber p-5">
          <h3 className="text-xs uppercase tracking-wider text-racing-muted mb-3 font-medium">Session Settings</h3>
          <div className="grid grid-cols-2 gap-y-2.5 gap-x-4 text-sm">
            <InfoRow label="Track" value={`${file.trackVenue} — ${trackLabel(file.trackCourse)}`} />
            <InfoRow label="Setting" value={file.setting} />
            {file.serverName && <InfoRow label="Server" value={file.serverName} />}
            <InfoRow label="Track Length" value={`${(file.trackLength / 1000).toFixed(2)} km`} />
            {session.lapsLimit > 0 && <InfoRow label="Lap Limit" value={session.lapsLimit >= MAX_INT32_SENTINEL ? '∞' : String(session.lapsLimit)} />}
            {session.minutesLimit > 0 && <InfoRow label="Time Limit" value={`${session.minutesLimit} min`} />}
            <InfoRow label="Drivers" value={String(session.drivers.length)} />
            <InfoRow label="Game Version" value={file.gameVersion} />
            <InfoRow label="Damage" value={`${file.damageMult.toFixed(0)}%`} />
            {file.fixedSetups !== undefined && <InfoRow label="Setups" value={file.fixedSetups ? 'Fixed' : 'Open'} />}
            {file.fixedUpgrades !== undefined && <InfoRow label="Upgrades" value={file.fixedUpgrades ? 'Fixed' : 'Open'} />}
            {file.tireWarmers !== undefined && <InfoRow label="Tyre Warmers" value={file.tireWarmers ? 'On' : 'Off'} />}
            {file.fuelMult !== 1 && <InfoRow label="Fuel Rate" value={`${file.fuelMult}x`} />}
            {file.tireMult !== 1 && <InfoRow label="Tire Rate" value={`${file.tireMult}x`} />}
          </div>
        </div>
      </div>

      {/* Performance Stats */}
      {stats && (
        <div className="data-card carbon-fiber p-5">
          <h3 className="text-xs uppercase tracking-wider text-racing-muted mb-3 font-medium">Performance</h3>
          <div className="grid grid-cols-3 md:grid-cols-5 lg:grid-cols-9 gap-3">
            <MiniStat label="Best Lap" value={formatLapTime(stats.best)} accent="text-racing-green" />
            <MiniStat label="Worst Lap" value={formatLapTime(stats.worst)} />
            <MiniStat label="Average" value={formatLapTime(stats.avg)} />
            <MiniStat label="Median" value={formatLapTime(stats.median)} />
            <MiniStat label="Std Dev" value={`${stats.stdDev.toFixed(3)}s`} />
            <MiniStat label="Consistency" value={`${stats.consistency.toFixed(1)}%`}
              accent={getConsistencyColor(stats.consistency)} />
            <MiniStat label="Top Speed" value={formatSpeed(stats.topSpeed)} accent="text-racing-orange" />
            <MiniStat label="Avg Top Speed" value={formatSpeed(stats.avgSpeed)} />
            {stats.avgFuelPerLap !== null && (
              <MiniStat label="Fuel/Lap" value={`${stats.avgFuelPerLap.toFixed(2)}%`} accent="text-racing-yellow" />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function StandingsTab({ file, session, driver, standings, onNavigate, lapRef }: {
  file: RaceFile; session: SessionData; driver: DriverResult;
  standings: StandingRow[];
  onNavigate?: (view: string, context?: string) => void;
  lapRef: (driverName: string, lapTime: number | null) => SessionRef;
}) {
  const sessionMenu = useSessionMenu();
  const ownRow = standings.find(d => d.name === driver.name);

  const standingsColumns = useMemo<Column<StandingRow>[]>(() => [
    { key: 'pos', label: 'Pos', width: '50px', sortValue: r => r.rank,
      render: r => <span className={`font-bold ${r.rank === 1 ? 'text-racing-gold' : r.rank <= 3 ? 'text-racing-orange' : 'text-racing-muted'}`}>{r.rank}</span> },
    { key: 'name', label: 'Driver', width: '15%', sortValue: r => r.name,
      render: r => {
        const cls = `truncate block text-left ${r.name === driver.name ? 'text-racing-green font-bold' : 'text-white'}`;
        return onNavigate
          ? <SessionLink fileName={file.fileName} sessionIndex={session.sessionIndex} driverName={r.name} onNavigate={onNavigate}
              className={`${cls} hover:text-racing-red transition-colors cursor-pointer`}>{r.name}</SessionLink>
          : <span className={cls}>{r.name}</span>;
      } },
    { key: 'car', label: 'Car', width: '15%', sortValue: r => r.carType,
      render: r => <div className="flex items-center gap-1.5 truncate"><CarLink car={r.carType} className="text-racing-muted text-xs" /><ClassBadge carClass={r.carClass} /></div> },
    { key: 'best', label: 'Best Lap', align: 'right', mono: true, width: '120px', sortValue: r => r.bestLapTime ?? Infinity,
      render: r => <span className="text-racing-green">{formatLapTime(r.bestLapTime)}</span> },
    { key: 'laps', label: 'Laps', align: 'right', width: '55px', sortValue: r => r.totalLaps,
      render: r => <span className="text-racing-muted">{r.totalLaps}</span> },
    { key: 'topspeed', label: 'Top Speed', align: 'right', mono: true, width: '95px', sortValue: r => r.driverTopSpeed ?? 0,
      render: r => <span className="text-racing-muted">{r.driverTopSpeed ? formatSpeed(r.driverTopSpeed) : '--'}</span> },
    { key: 'wear', label: 'Wear/Lap', align: 'right', mono: true, width: '85px', sortValue: r => r.wearPerLap ?? 0,
      render: r => <span className="text-racing-muted">{r.wearPerLap !== null ? `${r.wearPerLap.toFixed(1)}%` : '--'}</span> },
    ...(session.type === 'Race' ? [
      { key: 'time', label: 'Total Time', align: 'right' as const, mono: true, width: '120px', sortValue: (r: DriverResult) => r.finishTime ?? Infinity,
        render: (r: DriverResult) => <span className="text-racing-muted">{r.finishTime ? formatEventTime(r.finishTime) : '--'}</span> },
      { key: 'pits', label: 'Pits', align: 'right' as const, width: '50px', sortValue: (r: DriverResult) => r.pitstops,
        render: (r: DriverResult) => <span className="text-racing-muted">{r.pitstops}</span> },
      { key: 'strategy', label: 'Strategy', width: '120px', sortValue: (r: DriverResult) => r.pitstops,
        render: (r: DriverResult) => <TireStrategy laps={r.laps} /> },
      { key: 'status', label: 'Status', width: '150px', sortValue: (r: DriverResult) => formatFinishStatus(r), exportValue: (r: DriverResult) => formatFinishStatus(r),
        render: (r: DriverResult) => <span className={`text-xs ${!isDnf(r.finishStatus) ? 'text-racing-green' : 'text-racing-red'}`} title={formatFinishStatus(r)}>{formatFinishStatus(r)}</span> },
    ] : []),
  ], [session, driver.name, file.fileName, onNavigate]);

  return (
    <div className="data-card carbon-fiber overflow-hidden">
      <DataCardHeader title={session.type === 'Race' ? 'RACE STANDINGS' : 'SESSION STANDINGS'}>
        <span className="ml-auto text-[10px] font-mono text-racing-muted/50">
          {session.drivers.length} drivers
          {ownRow && ` · You: P${ownRow.rank}`}
        </span>
        <ExportButton columns={standingsColumns} data={standings} filename={`lmu-standings-${file.trackCourse}-${session.type}`} />
      </DataCardHeader>
      <SortableTable<StandingRow>
        columns={standingsColumns}
        data={standings}
        rowKey={r => r.name}
        rowClass={r => r.name === driver.name ? 'bg-racing-green/[0.06]' : ''}
        rowMenu={r => sessionMenu(lapRef(r.name, r.bestLapTime))}
      />
    </div>
  );
}

const COMPOUND_STYLE: Record<string, { label: string; bg: string; text: string }> = {
  Soft: { label: 'S', bg: 'bg-red-600', text: 'text-white' },
  Medium: { label: 'M', bg: 'bg-yellow-500', text: 'text-black' },
  Hard: { label: 'H', bg: 'bg-white', text: 'text-black' },
  Wet: { label: 'W', bg: 'bg-blue-500', text: 'text-white' },
  Inter: { label: 'I', bg: 'bg-green-500', text: 'text-black' },
  Intermediate: { label: 'I', bg: 'bg-green-500', text: 'text-black' },
};

function TireStrategy({ laps }: { laps: LapData[] }) {
  if (!laps.length) return <span className="text-racing-muted">--</span>;

  const stints: { compound: string; startLap: number; endLap: number }[] = [];
  let current = laps[0].frontCompound || 'N/A';
  let start = 1;

  for (let i = 1; i < laps.length; i++) {
    const c = laps[i].frontCompound || 'N/A';
    if (c !== current && c !== 'N/A') {
      stints.push({ compound: current, startLap: start, endLap: i });
      current = c;
      start = i + 1;
    }
  }
  stints.push({ compound: current, startLap: start, endLap: laps.length });

  if (stints.length === 1 && stints[0].compound === 'N/A') {
    return <span className="text-racing-muted">--</span>;
  }

  return (
    <div className="flex items-center gap-0.5">
      {stints.map((stint, i) => {
        const style = COMPOUND_STYLE[stint.compound] ?? { label: stint.compound[0] ?? '?', bg: 'bg-racing-muted/30', text: 'text-white' };
        return (
          <div key={i} className="flex items-center gap-0.5">
            {i > 0 && <span className="text-racing-muted/40 text-[9px] font-mono">{stint.startLap}</span>}
            <span className={`inline-flex items-center justify-center w-4 h-4 rounded-full text-[9px] font-bold ${style.bg} ${style.text}`} title={`${stint.compound} (L${stint.startLap}–${stint.endLap})`}>
              {style.label}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function InfoRow({ label, value, valueClass }: { label: string; value: string; valueClass?: string }) {
  return (
    <div className="min-w-0">
      <span className="text-racing-muted">{label}:</span>{' '}
      <span className={valueClass ?? 'text-white'}>{value}</span>
    </div>
  );
}

function MiniStat({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="text-center">
      <p className="text-racing-muted text-[10px] uppercase tracking-wider">{label}</p>
      <p className={`font-mono text-sm font-bold ${accent ?? 'text-white'}`}>{value}</p>
    </div>
  );
}

// ── Laps Tab ─────────────────────────────────────────────────────────────────

function LapsTab({ driver, validLaps, lapRef }: { driver: DriverResult; validLaps: LapData[]; lapRef: (driverName: string, lapTime: number | null) => SessionRef }) {
  const sessionMenu = useSessionMenu();
  const { bestS1, bestS2, bestS3 } = useMemo(() => ({
    bestS1: Math.min(...validLaps.map(l => l.sector1 ?? Infinity)),
    bestS2: Math.min(...validLaps.map(l => l.sector2 ?? Infinity)),
    bestS3: Math.min(...validLaps.map(l => l.sector3 ?? Infinity)),
  }), [validLaps]);

  const columns: Column<LapData>[] = useMemo(() => [
    { key: 'lap', label: 'Lap', width: '50px', sortValue: r => r.num,
      render: r => <span className="text-racing-muted">{r.num}</span> },
    { key: 'time', label: 'Time', align: 'right', mono: true, width: '10%', sortValue: r => r.lapTime,
      render: r => {
        const isBest = r.lapTime !== null && r.lapTime === driver.bestLapTime;
        return <span className={isBest ? 'text-racing-green font-bold' : 'text-white'}>{formatLapTime(r.lapTime)}</span>;
      } },
    { key: 's1', label: 'S1', align: 'right', mono: true, width: '8%', sortValue: r => r.sector1,
      render: r => <span className={r.sector1 !== null && r.sector1 <= bestS1 ? 'text-racing-green font-medium' : 'text-racing-muted'}>{formatSector(r.sector1)}</span> },
    { key: 's2', label: 'S2', align: 'right', mono: true, width: '8%', sortValue: r => r.sector2,
      render: r => <span className={r.sector2 !== null && r.sector2 <= bestS2 ? 'text-racing-green font-medium' : 'text-racing-muted'}>{formatSector(r.sector2)}</span> },
    { key: 's3', label: 'S3', align: 'right', mono: true, width: '8%', sortValue: r => r.sector3,
      render: r => <span className={r.sector3 !== null && r.sector3 <= bestS3 ? 'text-racing-green font-medium' : 'text-racing-muted'}>{formatSector(r.sector3)}</span> },
    { key: 'speed', label: 'Top Speed', align: 'right', mono: true, width: '8%', sortValue: r => r.topSpeed,
      render: r => <span className="text-white/70">{formatSpeed(r.topSpeed)}</span> },
    { key: 'fuel', label: 'Fuel', align: 'right', mono: true, width: '6%', sortValue: r => r.fuel,
      render: r => <span className="text-racing-yellow">{(r.fuel * 100).toFixed(0)}%</span> },
    { key: 'fuelUsed', label: 'Used', align: 'right', mono: true, width: '6%', sortValue: r => r.fuelUsed,
      render: r => <span className="text-racing-yellow/60">{r.fuelUsed > 0 ? `${(r.fuelUsed * 100).toFixed(2)}%` : '--'}</span> },
    { key: 'tires', label: 'Tires (FL/FR/RL/RR)', align: 'right', mono: true, width: '14%',
      sortValue: r => (r.tireWear.fl + r.tireWear.fr + r.tireWear.rl + r.tireWear.rr) / 4,
      render: r => <span className="text-racing-muted">{(r.tireWear.fl*100).toFixed(0)}/{(r.tireWear.fr*100).toFixed(0)}/{(r.tireWear.rl*100).toFixed(0)}/{(r.tireWear.rr*100).toFixed(0)}</span> },
    { key: 'compound', label: 'Cmpd', align: 'center', width: '55px', sortValue: r => r.frontCompound,
      render: r => <span className="text-racing-muted">{r.frontCompound}</span> },
    { key: 'pit', label: 'Pit', align: 'center', width: '45px', sortValue: r => r.isPit ? 1 : 0,
      render: r => r.isPit ? <span className="text-racing-blue font-bold">PIT</span> : null },
  ], [driver.bestLapTime, bestS1, bestS2, bestS3]);

  return (
    <div className="data-card carbon-fiber overflow-hidden">
      <DataCardHeader title="LAP DETAILS">
        <span className="ml-auto text-[10px] font-mono text-racing-muted/50">{driver.laps.length} laps</span>
        <ExportButton columns={columns} data={driver.laps} filename="lmu-lap-details" />
      </DataCardHeader>
      <SortableTable<LapData>
        columns={columns}
        data={driver.laps}
        rowKey={r => String(r.num)}
        rowClass={r => r.lapTime !== null && r.lapTime === driver.bestLapTime ? 'bg-racing-green/[0.04]' : ''}
        rowMenu={r => sessionMenu(lapRef(driver.name, r.lapTime))}
      />
    </div>
  );
}

// ── Charts Tab ───────────────────────────────────────────────────────────────

// ── Tyre Wear Tab ─────────────────────────────────────────────────────────────

type WearRow = LapData & { avgWear: number; wearDelta: number | null };

function wearColor(pct: number): string {
  if (pct >= 75) return 'text-racing-green';
  if (pct >= 50) return 'text-racing-yellow';
  if (pct >= 25) return 'text-racing-orange';
  return 'text-racing-red';
}

function TyreWearTab({ driver }: { driver: DriverResult }) {
  const tireLaps = useMemo(() => driver.laps.filter(l => l.tireWear.fl > 0), [driver.laps]);

  const rows = useMemo((): WearRow[] => {
    const out: WearRow[] = [];
    let prev: LapData | null = null;
    for (const l of tireLaps) {
      const avg = (l.tireWear.fl + l.tireWear.fr + l.tireWear.rl + l.tireWear.rr) / 4;
      const prevAvg = prev ? (prev.tireWear.fl + prev.tireWear.fr + prev.tireWear.rl + prev.tireWear.rr) / 4 : null;
      const wearDelta = prevAvg !== null && prevAvg > avg ? (prevAvg - avg) * 100 : null;
      prev = l.isPit ? null : l;
      out.push({ ...l, avgWear: avg * 100, wearDelta });
    }
    return out;
  }, [tireLaps]);

  // Average wear per lap per corner (same stint rule as getTireWearPerLap)
  const rates = useMemo(() => {
    let n = 0;
    const s = { fl: 0, fr: 0, rl: 0, rr: 0 };
    let prev: LapData | null = null;
    for (const l of tireLaps) {
      if (prev) {
        const prevAvg = (prev.tireWear.fl + prev.tireWear.fr + prev.tireWear.rl + prev.tireWear.rr) / 4;
        const avg = (l.tireWear.fl + l.tireWear.fr + l.tireWear.rl + l.tireWear.rr) / 4;
        if (prevAvg > avg) {
          s.fl += (prev.tireWear.fl - l.tireWear.fl) * 100;
          s.fr += (prev.tireWear.fr - l.tireWear.fr) * 100;
          s.rl += (prev.tireWear.rl - l.tireWear.rl) * 100;
          s.rr += (prev.tireWear.rr - l.tireWear.rr) * 100;
          n++;
        }
      }
      prev = l.isPit ? null : l;
    }
    if (n === 0) return null;
    return { fl: s.fl / n, fr: s.fr / n, rl: s.rl / n, rr: s.rr / n, overall: (s.fl + s.fr + s.rl + s.rr) / (4 * n) };
  }, [tireLaps]);

  const chartData = useMemo(() => tireLaps.map(l => ({
    lap: l.num,
    FL: +(l.tireWear.fl * 100).toFixed(1),
    FR: +(l.tireWear.fr * 100).toFixed(1),
    RL: +(l.tireWear.rl * 100).toFixed(1),
    RR: +(l.tireWear.rr * 100).toFixed(1),
  })), [tireLaps]);

  const wearColumns: Column<WearRow>[] = useMemo(() => [
    { key: 'lap', label: 'Lap', width: '60px', sortValue: r => r.num,
      render: r => <span className="text-racing-muted font-mono">{r.num}{r.isPit && <span className="ml-1.5 px-1 py-0.5 rounded text-[9px] font-bold bg-racing-blue/20 text-racing-blue">PIT</span>}</span> },
    { key: 'compound', label: 'Compound', width: '110px', sortValue: r => r.frontCompound,
      render: r => <span className="text-racing-muted text-xs">{r.frontCompound === r.rearCompound ? r.frontCompound : `${r.frontCompound} / ${r.rearCompound}`}</span> },
    { key: 'fl', label: 'FL', align: 'right', mono: true, width: '9%', sortValue: r => r.tireWear.fl,
      render: r => <span className={wearColor(r.tireWear.fl * 100)}>{(r.tireWear.fl * 100).toFixed(1)}%</span> },
    { key: 'fr', label: 'FR', align: 'right', mono: true, width: '9%', sortValue: r => r.tireWear.fr,
      render: r => <span className={wearColor(r.tireWear.fr * 100)}>{(r.tireWear.fr * 100).toFixed(1)}%</span> },
    { key: 'rl', label: 'RL', align: 'right', mono: true, width: '9%', sortValue: r => r.tireWear.rl,
      render: r => <span className={wearColor(r.tireWear.rl * 100)}>{(r.tireWear.rl * 100).toFixed(1)}%</span> },
    { key: 'rr', label: 'RR', align: 'right', mono: true, width: '9%', sortValue: r => r.tireWear.rr,
      render: r => <span className={wearColor(r.tireWear.rr * 100)}>{(r.tireWear.rr * 100).toFixed(1)}%</span> },
    { key: 'avg', label: 'Avg', align: 'right', mono: true, width: '9%', sortValue: r => r.avgWear,
      render: r => <span className="text-white">{r.avgWear.toFixed(1)}%</span> },
    { key: 'delta', label: 'Wear', align: 'right', mono: true, width: '9%', sortValue: r => r.wearDelta ?? 0,
      render: r => <span className="text-racing-muted">{r.wearDelta !== null ? `-${r.wearDelta.toFixed(2)}%` : '--'}</span> },
  ], []);

  if (tireLaps.length === 0) {
    return <div className="text-center py-12 text-racing-muted text-sm">No tire data recorded for this session.</div>;
  }

  return (
    <div className="space-y-5">
      {rates && (
        <div className="data-card carbon-fiber p-5">
          <h3 className="text-xs uppercase tracking-wider text-racing-muted mb-3 font-medium">Wear per Lap</h3>
          <div className="grid grid-cols-3 md:grid-cols-5 gap-3">
            <MiniStat label="Overall" value={`${rates.overall.toFixed(2)}%`} accent="text-racing-orange" />
            <MiniStat label="Front Left" value={`${rates.fl.toFixed(2)}%`} />
            <MiniStat label="Front Right" value={`${rates.fr.toFixed(2)}%`} />
            <MiniStat label="Rear Left" value={`${rates.rl.toFixed(2)}%`} />
            <MiniStat label="Rear Right" value={`${rates.rr.toFixed(2)}%`} />
          </div>
        </div>
      )}

      {/* Remaining tire per corner over the session */}
      {chartData.length > 1 && (
        <div className="data-card carbon-fiber p-4">
          <h3 className="font-racing text-sm font-bold text-white tracking-wider mb-4">TIRE WEAR (%)</h3>
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_STROKE} />
              <XAxis dataKey="lap" tick={{ fill: CHART_AXIS_TICK, fontSize: 11 }} />
              <YAxis tick={{ fill: CHART_AXIS_TICK, fontSize: 11 }} domain={[(min: number) => Math.max(0, Math.floor(min / 5) * 5 - 5), (max: number) => Math.min(100, Math.ceil(max / 5) * 5 + 5)]} />
              <Tooltip contentStyle={getChartTooltipStyle()} formatter={(v: unknown) => `${v}%`} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Line type="monotone" dataKey="FL" stroke="#e10600" strokeWidth={1.5} dot={false} name="Front Left" />
              <Line type="monotone" dataKey="FR" stroke="#ff6d00" strokeWidth={1.5} dot={false} name="Front Right" />
              <Line type="monotone" dataKey="RL" stroke="#2196f3" strokeWidth={1.5} dot={false} name="Rear Left" />
              <Line type="monotone" dataKey="RR" stroke="#00c853" strokeWidth={1.5} dot={false} name="Rear Right" />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}


      <div className="data-card carbon-fiber overflow-hidden">
        <DataCardHeader title="TYRE WEAR PER LAP">
          <span className="ml-auto" />
          <ExportButton columns={wearColumns} data={rows} filename={`lmu-tyre-wear-${driver.name}`} />
        </DataCardHeader>
        <SortableTable<WearRow>
          columns={wearColumns}
          data={rows}
          rowKey={r => String(r.num)}
        />
      </div>
    </div>
  );
}

function ChartsTab({ driver, session, validLaps }: { driver: DriverResult; session: SessionData; validLaps: LapData[] }) {
  const gaps = useMemo(() => (session.type === 'Race' ? getClassGaps(driver, session) : []), [driver, session]);
  const hasRivals = gaps.some(g => g.ahead !== null || g.leader > 0);

  const lapChartData = useMemo(() => validLaps.map(l => ({
    lap: l.num,
    time: l.lapTime,
    s1: l.sector1,
    s2: l.sector2,
    s3: l.sector3,
  })), [validLaps]);

  const fuelData = useMemo(() => driver.laps.filter(l => l.fuel > 0).map(l => ({
    lap: l.num,
    fuel: +(l.fuel * 100).toFixed(1),
    used: +(l.fuelUsed * 100).toFixed(2),
  })), [driver.laps]);

  const speedData = useMemo(() => validLaps.filter(l => l.topSpeed > 0).map(l => ({
    lap: l.num,
    speed: l.topSpeed,
  })), [validLaps]);

  return (
    <div className="space-y-5">
      {/* Gaps (race) */}
      {hasRivals && gaps.length > 1 && (
        <div className="data-card carbon-fiber p-4">
          <h3 className="font-racing text-sm font-bold text-white tracking-wider mb-4">GAP TO CLASS LEADER &amp; CAR AHEAD</h3>
          <ResponsiveContainer width="100%" height={260}>
            <LineChart data={gaps}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_STROKE} />
              <XAxis dataKey="lap" type="number" domain={['dataMin', 'dataMax']} allowDecimals={false} tick={{ fill: CHART_AXIS_TICK, fontSize: 11 }} />
              <YAxis tick={{ fill: CHART_AXIS_TICK, fontSize: 11 }} reversed tickFormatter={v => `+${Number(v).toFixed(0)}s`} />
              <Tooltip contentStyle={getChartTooltipStyle()} labelFormatter={l => `Lap ${l}`}
                formatter={(v: unknown, name: unknown, entry: unknown) => {
                  const ahead = (entry as { payload: { aheadName: string | null } }).payload.aheadName;
                  return [`+${Number(v).toFixed(3)}s`, name === 'Car ahead' && ahead ? `Car ahead (${ahead})` : String(name)];
                }} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Line type="monotone" dataKey="leader" stroke="var(--color-racing-gold)" strokeWidth={2} dot={false} name="Class leader" />
              <Line type="monotone" dataKey="ahead" stroke="#2196f3" strokeWidth={1.5} dot={false} name="Car ahead" connectNulls={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Lap Times */}
      {lapChartData.length > 1 && (
        <div className="data-card carbon-fiber p-4">
          <h3 className="font-racing text-sm font-bold text-white tracking-wider mb-4">LAP TIMES</h3>
          <ResponsiveContainer width="100%" height={280}>
            <LineChart data={lapChartData}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_STROKE} />
              <XAxis dataKey="lap" tick={{ fill: CHART_AXIS_TICK, fontSize: 11 }} label={{ value: 'Lap', fill: CHART_AXIS_TICK, fontSize: 11, position: 'bottom' }} />
              <YAxis tick={{ fill: CHART_AXIS_TICK, fontSize: 11 }} domain={['auto', 'auto']} tickFormatter={v => formatLapTime(v)} />
              <Tooltip contentStyle={getChartTooltipStyle()}
                formatter={(v: unknown) => formatLapTime(v as number)} />
              <Line type="monotone" dataKey="time" stroke="#e10600" strokeWidth={2} dot={{ fill: '#e10600', r: 3 }} name="Lap Time" />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Sector Times */}
      {lapChartData.some(d => d.s1 && d.s2 && d.s3) && (
        <div className="data-card carbon-fiber p-4">
          <h3 className="font-racing text-sm font-bold text-white tracking-wider mb-4">SECTOR TIMES</h3>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={lapChartData.filter(d => d.s1 && d.s2 && d.s3)}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_STROKE} />
              <XAxis dataKey="lap" tick={{ fill: CHART_AXIS_TICK, fontSize: 11 }} />
              <YAxis tick={{ fill: CHART_AXIS_TICK, fontSize: 11 }} />
              <Tooltip contentStyle={getChartTooltipStyle()} formatter={(v: unknown) => `${Number(v).toFixed(3)}s`} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar dataKey="s1" fill="#9c27b0" name="S1" stackId="a" />
              <Bar dataKey="s2" fill="#2196f3" name="S2" stackId="a" />
              <Bar dataKey="s3" fill="#ff6d00" name="S3" stackId="a" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Top Speed */}
      {speedData.length > 1 && (
        <div className="data-card carbon-fiber p-4">
          <h3 className="font-racing text-sm font-bold text-white tracking-wider mb-4">TOP SPEED</h3>
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={speedData}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_STROKE} />
              <XAxis dataKey="lap" tick={{ fill: CHART_AXIS_TICK, fontSize: 11 }} />
              <YAxis tick={{ fill: CHART_AXIS_TICK, fontSize: 11 }} domain={['auto', 'auto']} />
              <Tooltip contentStyle={getChartTooltipStyle()} formatter={(v: unknown) => [`${Number(v).toFixed(1)} km/h`, 'Speed']} />
              <Line type="monotone" dataKey="speed" stroke="#ff6d00" strokeWidth={2} dot={{ fill: '#ff6d00', r: 3 }} name="Top Speed" />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Fuel */}
      {fuelData.length > 1 && (
        <div className="data-card carbon-fiber p-4">
          <h3 className="font-racing text-sm font-bold text-white tracking-wider mb-4">FUEL</h3>
          <ResponsiveContainer width="100%" height={180}>
            <LineChart data={fuelData}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_STROKE} />
              <XAxis dataKey="lap" tick={{ fill: CHART_AXIS_TICK, fontSize: 11 }} />
              <YAxis tick={{ fill: CHART_AXIS_TICK, fontSize: 11 }} domain={[(min: number) => Math.max(0, Math.floor(min / 5) * 5 - 5), (max: number) => Math.min(100, Math.ceil(max / 5) * 5 + 5)]} />
              <Tooltip contentStyle={getChartTooltipStyle()} formatter={(v: unknown) => `${v}%`} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Line type="monotone" dataKey="fuel" stroke="#ffd600" strokeWidth={2} dot={false} name="Fuel Level %" />
              <Line type="monotone" dataKey="used" stroke="#ff9800" strokeWidth={1.5} dot={false} name="Used per Lap %" />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      {lapChartData.length <= 1 && fuelData.length <= 1 && (
        <div className="text-center py-12 text-racing-muted">
          <BarChart3 className="w-12 h-12 mx-auto mb-4 opacity-30" />
          <p>Not enough lap data for charts.</p>
        </div>
      )}
    </div>
  );
}

// ── Incidents Tab ────────────────────────────────────────────────────────────

function IncidentsTab({ incidents }: { incidents: SessionDetailViewProps['session']['incidents'] }) {
  if (incidents.length === 0) {
    return (
      <div className="text-center py-12 text-racing-muted">
        <AlertTriangle className="w-12 h-12 mx-auto mb-4 opacity-30" />
        <p>No incidents recorded in this session.</p>
      </div>
    );
  }

  const columns: Column<typeof incidents[0]>[] = [
    { key: 'time', label: 'Time', width: '65px', mono: true, sortValue: r => r.time,
      render: r => <span className="text-racing-muted">{formatEventTime(r.time)}</span> },
    { key: 'desc', label: 'Description', width: '60%', sortValue: r => r.description,
      render: r => <span className="text-racing-text truncate block">{r.description}</span> },
    { key: 'driver2', label: 'Other Driver', width: '150px', sortValue: r => r.driver2 ?? '',
      render: r => r.driver2 ? <span className="text-racing-muted">{r.driver2}</span> : <span className="text-racing-muted/30">--</span> },
    { key: 'severity', label: 'Severity', align: 'right', width: '160px', mono: true, sortValue: r => r.severity,
      render: r => {
        if (r.severity <= 0) return <span className="text-racing-muted/30">--</span>;
        const color = r.severity >= 4000 ? 'text-racing-red' : r.severity >= 1000 ? 'text-racing-orange' : 'text-racing-green';
        const label = r.severity >= 4000 ? 'high' : r.severity >= 1000 ? 'medium' : 'low';
        return <span className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap"><span className={`${color} font-bold`}>{r.severity.toFixed(2)}</span><span className={`${color} text-[10px] w-10 text-right cursor-default`} title={"Low: < 1000\nMedium: 1000–4000\nHigh: > 4000"}>{label}</span></span>;
      } },
  ];

  return (
    <div className="data-card carbon-fiber overflow-hidden">
      <DataCardHeader title={<span className="text-racing-orange">INCIDENTS ({incidents.length})</span>}>
        <ExportButton columns={columns} data={incidents} filename="lmu-incidents" />
      </DataCardHeader>
      <SortableTable columns={columns} data={incidents} rowKey={(_, i) => String(i)}
        rowClass={() => 'bg-racing-orange/[0.02]'} />
    </div>
  );
}

// ── Penalties Tab ────────────────────────────────────────────────────────────

function PenaltiesTab({ penalties, showDriver }: { penalties: SessionDetailViewProps['session']['penalties']; showDriver: boolean }) {
  if (penalties.length === 0) {
    return (
      <div className="text-center py-12 text-racing-muted">
        <Ban className="w-12 h-12 mx-auto mb-4 opacity-30" />
        <p>No penalties in this session.</p>
      </div>
    );
  }

  const columns: Column<typeof penalties[0]>[] = [
    { key: 'time', label: 'Time', width: '120px', mono: true, sortValue: r => r.time,
      render: r => <span className="text-racing-muted">{formatEventTime(r.time)}</span> },
    ...(showDriver ? [{ key: 'driver', label: 'Driver', width: '150px', sortValue: (r: typeof penalties[0]) => r.driver,
      render: (r: typeof penalties[0]) => <span className="text-white truncate block">{r.driver}</span> }] : []),
    { key: 'type', label: 'Type', width: '130px', sortValue: r => r.type,
      render: r => <span className="text-racing-red font-bold">{r.type}</span> },
    { key: 'reason', label: 'Reason', width: '120px', sortValue: r => r.reason,
      render: r => <span className="text-racing-text">{r.reason}</span> },
    { key: 'details', label: 'Details', sortValue: r => r.description,
      render: r => <span className="text-racing-muted/70 whitespace-normal break-words">{r.description !== r.reason ? r.description : ''}</span> },
  ];

  return (
    <div className="data-card carbon-fiber overflow-hidden">
      <DataCardHeader title={<span className="text-racing-red">PENALTIES ({penalties.length})</span>}>
        <ExportButton columns={columns} data={penalties} filename="lmu-penalties" />
      </DataCardHeader>
      <SortableTable columns={columns} data={penalties} rowKey={(_, i) => String(i)}
        rowClass={() => 'bg-racing-red/[0.02]'} />
    </div>
  );
}

// ── Track Limits Tab ─────────────────────────────────────────────────────────

function TrackLimitsTab({ trackLimits, showDriver }: { trackLimits: SessionDetailViewProps['session']['trackLimits']; showDriver: boolean }) {
  if (trackLimits.length === 0) {
    return (
      <div className="text-center py-12 text-racing-muted">
        <ShieldAlert className="w-12 h-12 mx-auto mb-4 opacity-30" />
        <p>No track limit violations in this session.</p>
      </div>
    );
  }

  const columns: Column<typeof trackLimits[0]>[] = [
    { key: 'time', label: 'Time', width: '120px', mono: true, sortValue: r => r.time,
      render: r => <span className="text-racing-muted">{formatEventTime(r.time)}</span> },
    ...(showDriver ? [{ key: 'driver', label: 'Driver', width: '150px', sortValue: (r: typeof trackLimits[0]) => r.driver,
      render: (r: typeof trackLimits[0]) => <span className="text-white truncate block">{r.driver}</span> }] : []),
    { key: 'lap', label: 'Lap', align: 'right', width: '60px', sortValue: r => r.lap,
      render: r => <span className="text-white">{r.lap}</span> },
    { key: 'warning', label: 'Warning Pts', align: 'right', width: '90px', mono: true, sortValue: r => r.warningPoints,
      render: r => <span className="text-racing-yellow">{r.warningPoints}</span> },
    { key: 'current', label: 'Total Pts', align: 'right', width: '80px', mono: true, sortValue: r => r.currentPoints,
      render: r => <span className="text-racing-yellow font-bold">{r.currentPoints}</span> },
    { key: 'resolution', label: 'Resolution', sortValue: r => r.resolution,
      render: r => <span className="text-racing-muted">{r.resolution}</span> },
  ];

  return (
    <div className="data-card carbon-fiber overflow-hidden">
      <DataCardHeader title={<span className="text-racing-yellow">TRACK LIMITS ({trackLimits.length})</span>}>
        <ExportButton columns={columns} data={trackLimits} filename="lmu-track-limits" />
      </DataCardHeader>
      <SortableTable columns={columns} data={trackLimits} rowKey={(_, i) => String(i)}
        rowClass={() => 'bg-racing-yellow/[0.02]'} />
    </div>
  );
}

// ── Stints Tab ───────────────────────────────────────────────────────────────

const pct = (v: number | null, digits = 2) => (v === null ? '--' : `${(v * 100).toFixed(digits)}%`);

function StintsTab({ session, driver }: { session: SessionData; driver: DriverResult }) {
  const stints = useMemo(() => getStints(driver, session), [driver, session]);
  const changes = useMemo(() => carDriverChanges(session, driver), [session, driver]);
  // LMU's log often misses swaps; a partial log would credit stints to the wrong driver
  const hasDrivers = hasReliableDrivers(driver, changes);
  const pitLaps = stints.slice(0, -1).map(s => s.endLap);
  const chartData = useMemo(() => driver.laps.filter(isValidLap).map(l => ({ lap: l.num, time: l.lapTime })), [driver.laps]);

  const columns: Column<Stint>[] = useMemo(() => [
    { key: 'stint', label: 'Stint', width: '60px', sortValue: r => r.index,
      render: r => <span className="text-white font-bold">{r.index + 1}</span> },
    { key: 'laps', label: 'Laps', width: '95px', sortValue: r => r.laps.length, exportValue: r => `${r.startLap}-${r.endLap}`,
      render: r => <span className="text-racing-muted font-mono text-xs">L{r.startLap}–{r.endLap} <span className="text-racing-muted/50">({r.laps.length})</span></span> },
    ...(hasDrivers ? [{ key: 'driver', label: 'Driver', width: '15%', sortValue: (r: Stint) => r.driver ?? '',
      render: (r: Stint) => <span className={r.driver === driver.name ? 'text-racing-green' : 'text-white'}>{r.driver}</span> }] : []),
    { key: 'compound', label: 'Cmpd', width: '80px', sortValue: r => r.compound,
      render: r => <span className="text-racing-muted text-xs">{r.compound || '--'}</span> },
    { key: 'avg', label: 'Avg Pace', align: 'right', mono: true, width: '100px', sortValue: r => r.avgPace,
      render: r => <span className="text-white">{formatLapTime(r.avgPace)}</span> },
    { key: 'best', label: 'Best', align: 'right', mono: true, width: '100px', sortValue: r => r.bestLap,
      render: r => <span className={r.bestLap === driver.bestLapTime ? 'text-racing-green font-bold' : 'text-racing-muted'}>{formatLapTime(r.bestLap)}</span> },
    { key: 'trend', label: 'Trend', align: 'right', mono: true, width: '95px', sortValue: r => r.trend,
      render: r => r.trend === null ? <span className="text-racing-muted/40">--</span>
        : <span className={r.trend > 0.02 ? 'text-racing-orange' : r.trend < -0.02 ? 'text-racing-green' : 'text-racing-muted'}
            title="Lap time change per lap over the stint (clean laps only)">{r.trend > 0 ? '+' : ''}{r.trend.toFixed(3)}s/lap</span> },
    { key: 'fuel', label: 'Fuel/Lap', align: 'right', mono: true, width: '85px', sortValue: r => r.fuelPerLap,
      render: r => <span className="text-racing-yellow">{pct(r.fuelPerLap)}</span> },
    { key: 've', label: 'VE/Lap', align: 'right', mono: true, width: '80px', sortValue: r => r.vePerLap,
      render: r => <span className="text-racing-yellow/80">{pct(r.vePerLap)}</span> },
    { key: 'wear', label: 'Wear/Lap', align: 'right', mono: true, width: '85px', sortValue: r => r.wearPerLap,
      render: r => <span className="text-racing-muted">{r.wearPerLap === null ? '--' : `${r.wearPerLap.toFixed(2)}%`}</span> },
    { key: 'pit', label: 'Pit Loss', align: 'right', mono: true, width: '85px', sortValue: r => r.pitLoss,
      render: r => r.pitLoss === null ? <span className="text-racing-muted/40">--</span>
        : <span className="text-racing-blue" title="In-lap + out-lap minus two median clean laps">+{r.pitLoss.toFixed(1)}s</span> },
  ], [hasDrivers, driver.name, driver.bestLapTime]);

  if (stints.length === 0) {
    return <div className="text-center py-12 text-racing-muted text-sm">No laps recorded for this driver.</div>;
  }

  return (
    <div className="space-y-5">
      <div className="data-card carbon-fiber overflow-hidden">
        <DataCardHeader title="STINTS">
          <span className="ml-auto text-[10px] font-mono text-racing-muted/50">{stints.length} stints · pace from clean laps (no lap 1, in/out-laps or laps over 107%)</span>
          <ExportButton columns={columns} data={stints} filename={`lmu-stints-${driver.name}`} />
        </DataCardHeader>
        <SortableTable<Stint> columns={columns} data={stints} rowKey={r => String(r.index)} />
      </div>

      {chartData.length > 1 && (
        <div className="data-card carbon-fiber p-4">
          <h3 className="font-racing text-sm font-bold text-white tracking-wider mb-4">LAP TIMES BY STINT</h3>
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_STROKE} />
              <XAxis dataKey="lap" type="number" domain={['dataMin', 'dataMax']} tick={{ fill: CHART_AXIS_TICK, fontSize: 11 }} />
              <YAxis tick={{ fill: CHART_AXIS_TICK, fontSize: 11 }} domain={['auto', 'auto']} tickFormatter={v => formatLapTime(v)} />
              <Tooltip contentStyle={getChartTooltipStyle()} formatter={(v: unknown) => formatLapTime(v as number)} labelFormatter={l => `Lap ${l}`} />
              {pitLaps.map(l => <ReferenceLine key={l} x={l} stroke="#2196f3" strokeDasharray="4 3" label={{ value: 'PIT', fill: '#2196f3', fontSize: 10, position: 'top' }} />)}
              <Line type="monotone" dataKey="time" stroke="#e10600" strokeWidth={1.5} dot={{ r: 2 }} name="Lap Time" />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* The car's own <Swap> list says who drove which laps; otherwise fall back to the (often incomplete) event log */}
      {(driver.swaps?.length ?? 0) > 1 ? (
        <div className="data-card carbon-fiber overflow-hidden">
          <DataCardHeader title="DRIVERS" />
          <SortableTable columns={[
            { key: 'driver', label: 'Driver', sortValue: r => r.driver,
              render: r => <span className={r.driver === driver.name ? 'text-racing-green' : 'text-white'}>{r.driver}</span> },
            { key: 'laps', label: 'Laps', align: 'right', mono: true, width: '140px', sortValue: r => r.startLap,
              render: r => <span className="text-racing-muted">L{r.startLap}–{r.endLap} ({r.endLap - r.startLap + 1})</span> },
          ]} data={driver.swaps!} rowKey={(_, i) => String(i)} />
        </div>
      ) : (changes.length > 0 || (driver.numDriverChanges ?? 0) > 0) && (
        <div className="data-card carbon-fiber overflow-hidden">
          <DataCardHeader title="DRIVER CHANGES">
            <span className="ml-auto text-[10px] font-mono text-racing-muted/50">
              {driver.numDriverChanges ?? '?'} reported by LMU · {changes.length} in the event log
            </span>
          </DataCardHeader>
          {changes.length > 0 ? (
            <SortableTable columns={[
              { key: 'time', label: 'Time', width: '120px', mono: true, sortValue: r => r.time,
                render: r => <span className="text-racing-muted">{formatEventTime(r.time)}</span> },
              { key: 'out', label: 'Out', sortValue: r => r.oldDriver, render: r => <span className="text-racing-muted">{r.oldDriver}</span> },
              { key: 'in', label: 'In', sortValue: r => r.newDriver, render: r => <span className="text-white">{r.newDriver}</span> },
            ]} data={changes} rowKey={(_, i) => String(i)} />
          ) : (
            <p className="px-4 py-3 text-xs text-racing-muted">LMU counted swaps for this car but didn't log when they happened.</p>
          )}
        </div>
      )}
    </div>
  );
}

// ── Sector Bests Tab ─────────────────────────────────────────────────────────

type SectorBestRow = SectorBestData & { sectorTime: number | null; lap: number | null };

/** Find the sector time behind a "new best for sector N" event from the driver's laps (lap `et` is the lap start) */
function resolveSectorTime(session: SessionData, ev: SectorBestData): { sectorTime: number | null; lap: number | null } {
  const d = session.drivers.find(x => x.name === ev.driver);
  for (const lap of d?.laps ?? []) {
    const parts = [lap.sector1, lap.sector2, lap.sector3].slice(0, ev.sector);
    if (parts.some(p => p === null)) continue;
    const end = lap.elapsedTime + (parts as number[]).reduce((sum, p) => sum + p, 0);
    // The event's et is rounded and, after a rejoin, runs up to ~2.5s off the lap clock;
    // sectors are far longer than that, so the window can't pick the wrong one
    if (Math.abs(end - ev.time) < 3) return { sectorTime: parts[ev.sector - 1], lap: lap.num };
  }
  return { sectorTime: null, lap: null };
}

const NO_SECTOR_BESTS: SectorBestData[] = [];

function SectorBestsTab({ session, driver }: { session: SessionData; driver: DriverResult }) {
  const all = session.sectorBests ?? NO_SECTOR_BESTS;
  const classes = useMemo(() => Array.from(new Set(all.map(b => b.carClass))), [all]);
  const [pickedClass, setCarClass] = useState<CarClass | null>(null);
  // Ignore a pick from another session that this one doesn't have
  const carClass = pickedClass && classes.includes(pickedClass) ? pickedClass : classes.includes(driver.carClass) ? driver.carClass : classes[0];

  const rows = useMemo(() => all
    .filter(b => b.carClass === carClass)
    .map((b): SectorBestRow => ({ ...b, ...resolveSectorTime(session, b) })),
  [all, carClass, session]);
  // The fastest matched record per sector; LMU re-logs records out of order after a rejoin, so
  // "last event" isn't reliable. Fall back to the last event when no record could be matched to a lap.
  const holders = ([1, 2, 3] as const).map(n => {
    const sector = rows.filter(r => r.sector === n);
    const timed = sector.filter(r => r.sectorTime !== null);
    return timed.length ? timed.reduce((a, b) => (b.sectorTime! < a.sectorTime! ? b : a)) : sector.at(-1) ?? null;
  });

  const columns: Column<SectorBestRow>[] = useMemo(() => [
    { key: 'time', label: 'Time', width: '120px', mono: true, sortValue: r => r.time,
      render: r => <span className="text-racing-muted">{formatEventTime(r.time)}</span> },
    { key: 'sector', label: 'Sector', width: '70px', align: 'center', sortValue: r => r.sector,
      render: r => <span className="text-white font-bold">S{r.sector}</span> },
    { key: 'driver', label: 'Driver', sortValue: r => r.driver,
      render: r => <span className={r.driver === driver.name ? 'text-racing-green font-bold' : 'text-white'}>{r.driver}</span> },
    { key: 'lap', label: 'Lap', align: 'right', width: '60px', sortValue: r => r.lap,
      render: r => <span className="text-racing-muted">{r.lap ?? '--'}</span> },
    { key: 'sectorTime', label: 'Sector Time', align: 'right', mono: true, width: '110px', sortValue: r => r.sectorTime,
      render: r => <span className="text-racing-green">{formatSector(r.sectorTime)}</span> },
  ], [driver.name]);

  if (all.length === 0) {
    return (
      <div className="text-center py-12 text-racing-muted">
        <Zap className="w-12 h-12 mx-auto mb-4 opacity-30" />
        <p>No sector records logged in this session.</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {classes.length > 1 && (
        <div className="flex gap-2">
          {classes.map(c => (
            <button key={c} onClick={() => setCarClass(c)}
              className={`cursor-pointer rounded transition-opacity ${c === carClass ? '' : 'opacity-40 hover:opacity-80'}`}>
              <ClassBadge carClass={c} />
            </button>
          ))}
        </div>
      )}
      <div className="data-card carbon-fiber p-5">
        <h3 className="text-xs uppercase tracking-wider text-racing-muted mb-3 font-medium">Session-best sectors at the flag</h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {holders.map((h, i) => (
            <div key={i} className="text-center min-w-0">
              <p className="text-racing-muted text-[10px] uppercase tracking-wider">Sector {i + 1}</p>
              <p className="font-mono text-sm font-bold text-racing-green">{h ? formatSector(h.sectorTime) : '--'}</p>
              <p className={`text-xs truncate ${h?.driver === driver.name ? 'text-racing-green' : 'text-racing-muted'}`}>{h?.driver ?? '--'}</p>
            </div>
          ))}
        </div>
      </div>
      <div className="data-card carbon-fiber overflow-hidden">
        <DataCardHeader title="SECTOR RECORD TIMELINE">
          <span className="ml-auto text-[10px] font-mono text-racing-muted/50">{rows.length} improvements</span>
          <ExportButton columns={columns} data={rows} filename={`lmu-sector-bests-${carClass}`} />
        </DataCardHeader>
        <SortableTable<SectorBestRow> columns={columns} data={rows} rowKey={(_, i) => String(i)}
          rowClass={r => r.driver === driver.name ? 'bg-racing-green/[0.04]' : ''} />
      </div>
    </div>
  );
}

// ── Chat Tab ─────────────────────────────────────────────────────────────────

function ChatTab({ chat, driver }: { chat: ChatData[]; driver: DriverResult }) {
  if (chat.length === 0) {
    return (
      <div className="text-center py-12 text-racing-muted">
        <MessageSquare className="w-12 h-12 mx-auto mb-4 opacity-30" />
        <p>No chat messages in this session.</p>
      </div>
    );
  }

  const columns: Column<ChatData>[] = [
    { key: 'time', label: 'Time', width: '120px', mono: true, sortValue: r => r.time,
      render: r => <span className="text-racing-muted">{formatEventTime(r.time)}</span> },
    { key: 'sender', label: 'From', width: '180px', sortValue: r => r.sender,
      render: r => <span className={r.sender === driver.name ? 'text-racing-green font-bold' : 'text-white'}>{r.sender || '--'}</span> },
    { key: 'message', label: 'Message', sortValue: r => r.message,
      render: r => <span className="text-racing-text whitespace-normal break-words">{r.message}</span> },
  ];

  return (
    <div className="data-card carbon-fiber overflow-hidden">
      <DataCardHeader title={`CHAT (${chat.length})`}>
        <ExportButton columns={columns} data={chat} filename="lmu-chat" />
      </DataCardHeader>
      <SortableTable columns={columns} data={chat} rowKey={(_, i) => String(i)} />
    </div>
  );
}
