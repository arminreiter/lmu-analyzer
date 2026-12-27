import type {
  RaceFile, SessionData, SessionType, DriverResult, LapData,
  CarClass, IncidentData, PenaltyData, TrackLimitData, ResultsFolder,
  DriverChangeData, ChatData, SectorBestData,
} from './types';
import { invoke } from '@tauri-apps/api/core';
import { dropRepeats, changeKey, sectorRecordKey, SECTOR_REPEAT_WINDOW } from './analytics';

function getText(el: Element, tag: string): string {
  return el.getElementsByTagName(tag)[0]?.textContent?.trim() ?? '';
}

function getNum(el: Element, tag: string): number {
  const val = parseFloat(getText(el, tag));
  return isNaN(val) ? 0 : val;
}

/** A 0/1 setting; undefined when the element is missing so the UI doesn't invent a value */
function getFlag(el: Element, tag: string): boolean | undefined {
  const text = getText(el, tag);
  return text === '' ? undefined : text === '1';
}

function getAttr(el: Element, attr: string): string {
  return el.getAttribute(attr) ?? '';
}

function getAttrNum(el: Element, attr: string): number {
  const val = parseFloat(getAttr(el, attr));
  return isNaN(val) ? 0 : val;
}

export function resolveCarClass(raw: string): CarClass {
  const lower = raw.toLowerCase();
  if (lower === 'hyper' || lower === 'hypercar') return 'Hyper';
  if (lower === 'gt3' || lower === 'lmgt3') return 'GT3';
  if (lower === 'gte' || lower === 'lmgte') return 'GTE';
  if (lower.includes('lmp2') && lower.includes('elms')) return 'LMP2-ELMS';
  if (lower.includes('lmp2') && lower.includes('wec')) return 'LMP2-WEC';
  if (lower === 'lmp2') return 'LMP2-WEC';
  if (lower === 'lmp3') return 'LMP3';
  return 'Unknown';
}

function parseLapTime(raw: string): number | null {
  if (!raw || raw.includes('--')) return null;
  const val = parseFloat(raw);
  return isNaN(val) ? null : val;
}

function parseSectorTime(raw: string | null): number | null {
  if (!raw) return null;
  const val = parseFloat(raw);
  return isNaN(val) || val < 0 ? null : val;
}

function parseLap(lapEl: Element): LapData {
  const lapTimeRaw = lapEl.textContent?.trim() ?? '';
  return {
    num: parseInt(getAttr(lapEl, 'num')) || 0,
    position: parseInt(getAttr(lapEl, 'p')) || 0,
    elapsedTime: getAttrNum(lapEl, 'et'),
    sector1: parseSectorTime(getAttr(lapEl, 's1') || null),
    sector2: parseSectorTime(getAttr(lapEl, 's2') || null),
    sector3: parseSectorTime(getAttr(lapEl, 's3') || null),
    lapTime: parseLapTime(lapTimeRaw),
    topSpeed: getAttrNum(lapEl, 'topspeed'),
    fuel: getAttrNum(lapEl, 'fuel'),
    fuelUsed: getAttrNum(lapEl, 'fuelUsed'),
    vehicleEnergy: getAttrNum(lapEl, 've'),
    vehicleEnergyUsed: getAttrNum(lapEl, 'veUsed'),
    tireWear: {
      fl: getAttrNum(lapEl, 'twfl'),
      fr: getAttrNum(lapEl, 'twfr'),
      rl: getAttrNum(lapEl, 'twrl'),
      rr: getAttrNum(lapEl, 'twrr'),
    },
    frontCompound: getAttr(lapEl, 'fcompound').replace(/^\d+,/, ''),
    rearCompound: getAttr(lapEl, 'rcompound').replace(/^\d+,/, ''),
    isPit: getAttr(lapEl, 'pit') === '1',
  };
}

// <Swap startLap="1" endLap="24">Goia Cristian</Swap>
function parseSwaps(driverEl: Element, laps: LapData[]): DriverResult['swaps'] {
  const els = driverEl.getElementsByTagName('Swap');
  if (els.length === 0) return undefined;
  const swaps = Array.from(els, el => ({
    driver: el.textContent?.trim() ?? '',
    startLap: parseInt(getAttr(el, 'startLap')) || 0,
    endLap: parseInt(getAttr(el, 'endLap')) || 0,
  }));
  // A livery's placeholder driver often "drives" lap 1 — the untimed garage lap — before you take
  // over: that's not a swap, so give lap 1 to the real first driver
  const lap1 = laps.find(l => l.num === 1);
  if (swaps.length > 1 && swaps[0].startLap === 1 && swaps[0].endLap === 1 && !lap1?.lapTime) {
    return [{ ...swaps[1], startLap: 1 }, ...swaps.slice(2)];
  }
  return swaps;
}

function parseDriver(driverEl: Element): DriverResult {
  const laps: LapData[] = [];
  const lapEls = driverEl.getElementsByTagName('Lap');
  for (let i = 0; i < lapEls.length; i++) {
    laps.push(parseLap(lapEls[i]));
  }

  const bestLapRaw = getText(driverEl, 'BestLapTime');
  const finishTimeRaw = getText(driverEl, 'FinishTime');

  return {
    name: getText(driverEl, 'Name'),
    vehicleFile: getText(driverEl, 'VehFile'),
    vehicleName: getText(driverEl, 'VehName'),
    category: getText(driverEl, 'Category'),
    carType: getText(driverEl, 'CarType'),
    carClass: resolveCarClass(getText(driverEl, 'CarClass')),
    carNumber: getText(driverEl, 'CarNumber'),
    teamName: getText(driverEl, 'TeamName'),
    isPlayer: getText(driverEl, 'isPlayer') === '1',
    gridPosition: parseInt(getText(driverEl, 'GridPos')) || null,
    position: parseInt(getText(driverEl, 'Position')) || 0,
    classGridPosition: parseInt(getText(driverEl, 'ClassGridPos')) || null,
    classPosition: parseInt(getText(driverEl, 'ClassPosition')) || 0,
    bestLapTime: parseLapTime(bestLapRaw),
    finishTime: finishTimeRaw ? parseFloat(finishTimeRaw) || null : null,
    totalLaps: parseInt(getText(driverEl, 'Laps')) || laps.length,
    pitstops: parseInt(getText(driverEl, 'Pitstops')) || 0,
    finishStatus: getText(driverEl, 'FinishStatus'),
    controlAndAids: getText(driverEl, 'ControlAndAids'),
    numDriverChanges: getText(driverEl, 'NumDriverChanges') ? parseInt(getText(driverEl, 'NumDriverChanges')) || 0 : undefined,
    swaps: parseSwaps(driverEl, laps),
    dnfReason: getText(driverEl, 'DNFReason') || undefined,
    laps,
  };
}

const SESSION_TAG_MAP: Record<string, SessionType> = {
  Practice1: 'Practice', Practice2: 'Practice', Practice3: 'Practice', Practice4: 'Practice',
  Qualify: 'Qualifying', Qualify1: 'Qualifying', Qualify2: 'Qualifying',
  Warmup: 'Warmup',
  Race: 'Race', Race1: 'Race', Race2: 'Race',
};

const SESSION_TAGS = Object.keys(SESSION_TAG_MAP);

function parseStreamEvents(streamEl: Element | null) {
  const incidents: IncidentData[] = [];
  const penalties: PenaltyData[] = [];
  const trackLimits: TrackLimitData[] = [];
  const driverChanges: DriverChangeData[] = [];
  const chat: ChatData[] = [];
  const sectorBests: SectorBestData[] = [];

  if (!streamEl) return { incidents, penalties, trackLimits, driverChanges, chat, sectorBests };

  for (let i = 0; i < streamEl.children.length; i++) {
    const child = streamEl.children[i];
    const tag = child.tagName;
    const et = getAttrNum(child, 'et');
    const text = child.textContent?.trim() ?? '';

    if (tag === 'Incident') {
      const severityMatch = text.match(/contact\s+\((\d+\.?\d*)\)/);
      incidents.push({
        time: et,
        description: text,
        driver1: getAttr(child, 'Driver') || text.split('(')[0].trim(),
        driver2: text.includes('with another vehicle') ? text.split('with another vehicle ')[1]?.split('(')[0]?.trim() ?? null : null,
        severity: severityMatch ? parseFloat(severityMatch[1]) : 0,
      });
    } else if (tag === 'Penalty') {
      penalties.push({
        time: et,
        driver: getAttr(child, 'Driver'),
        type: getAttr(child, 'Penalty'),
        reason: getAttr(child, 'Reason'),
        description: text,
      });
    } else if (tag === 'TrackLimits') {
      const resolution = text;
      trackLimits.push({
        time: et,
        driver: getAttr(child, 'Driver'),
        lap: parseInt(getAttr(child, 'Lap')) || 0,
        warningPoints: parseFloat(getAttr(child, 'WarningPoints')) || 0,
        currentPoints: parseFloat(getAttr(child, 'CurrentPoints')) || 0,
        resolution,
      });
    } else if (tag === 'DriverChange') {
      // Slot=0 Vehicle="Garage 59 2026 #10:WEC" Old="Armin Reiter" New="Christopher Sperl"
      const field = (name: string) => text.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? '';
      const slot = text.match(/Slot=(\d+)/)?.[1];
      const change = { time: et, slot: slot === undefined ? undefined : Number(slot), vehicle: field('Vehicle'), oldDriver: field('Old'), newDriver: field('New') };
      driverChanges.push(change);
    } else if (tag === 'ChatMessage') {
      const sep = text.indexOf(': ');
      chat.push(sep === -1
        ? { time: et, sender: '', message: text }
        : { time: et, sender: text.slice(0, sep), message: text.slice(sep + 2) });
    } else if (tag === 'Sector') {
      const sector = parseInt(getAttr(child, 'Sector'));
      if (sector === 1 || sector === 2 || sector === 3) {
        sectorBests.push({ time: et, driver: getAttr(child, 'Driver'), sector, carClass: resolveCarClass(getAttr(child, 'Class')) });
      }
    }
  }
  return {
    incidents, penalties, trackLimits, chat,
    driverChanges: dropRepeats(driverChanges, changeKey),
    sectorBests: dropRepeats(sectorBests, sectorRecordKey, SECTOR_REPEAT_WINDOW),
  };
}

function parseSession(sessionEl: Element, sourceTag: string, type: SessionType, index: number): SessionData {
  const streamEl = sessionEl.getElementsByTagName('Stream')[0] ?? null;
  const { incidents, penalties, trackLimits, driverChanges, chat, sectorBests } = parseStreamEvents(streamEl);

  const drivers: DriverResult[] = [];
  const driverEls = sessionEl.getElementsByTagName('Driver');
  for (let i = 0; i < driverEls.length; i++) {
    drivers.push(parseDriver(driverEls[i]));
  }

  return {
    type,
    sourceTag,
    sessionIndex: index,
    dateTime: getText(sessionEl, 'TimeString'),
    lapsLimit: parseInt(getText(sessionEl, 'Laps')) || 0,
    minutesLimit: parseInt(getText(sessionEl, 'Minutes')) || 0,
    mostLapsCompleted: parseInt(getText(sessionEl, 'MostLapsCompleted')) || 0,
    drivers,
    incidents,
    penalties,
    trackLimits,
    driverChanges,
    chat,
    sectorBests,
  };
}

export function parseRaceFile(xmlString: string, fileName: string): RaceFile {
  // LMU sometimes writes stray bytes after the closing root tag (e.g. a lone "4"),
  // which makes DOMParser reject the whole document — truncate at the root close tag
  const rootEnd = xmlString.lastIndexOf('</rFactorXML>');
  if (rootEnd !== -1) xmlString = xmlString.slice(0, rootEnd + '</rFactorXML>'.length);
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlString, 'text/xml');
  // DOMParser signals malformed XML via a <parsererror> element instead of throwing
  if (doc.querySelector('parsererror')) throw new Error(`Invalid race file: ${fileName}`);
  const root = doc.getElementsByTagName('RaceResults')[0];

  if (!root) throw new Error(`Invalid race file: ${fileName}`);

  const sessions: SessionData[] = [];
  let sessionIdx = 0;
  for (const tag of SESSION_TAGS) {
    const els = root.getElementsByTagName(tag);
    for (let i = 0; i < els.length; i++) {
      sessions.push(parseSession(els[i], tag, SESSION_TAG_MAP[tag], sessionIdx++));
    }
  }

  const vehiclesAllowed = getText(root, 'VehiclesAllowed')
    .split(',')
    .map(v => v.trim())
    .filter(Boolean);

  return {
    fileName,
    setting: getText(root, 'Setting'),
    serverName: getText(root, 'ServerName'),
    dateTime: getText(root, 'DateTime'),
    timeString: getText(root, 'TimeString'),
    trackVenue: getText(root, 'TrackVenue'),
    trackCourse: getText(root, 'TrackCourse') || getText(root, 'TrackVenue'),
    trackEvent: getText(root, 'TrackEvent'),
    trackLength: getNum(root, 'TrackLength'),
    gameVersion: getText(root, 'GameVersion'),
    raceLaps: getNum(root, 'RaceLaps'),
    raceTime: getNum(root, 'RaceTime'),
    mechFailRate: getNum(root, 'MechFailRate'),
    damageMult: getNum(root, 'DamageMult'),
    fuelMult: getNum(root, 'FuelMult'),
    tireMult: getNum(root, 'TireMult'),
    freeSettings: getNum(root, 'FreeSettings'),
    fixedSetups: getFlag(root, 'FixedSetups'),
    fixedUpgrades: getFlag(root, 'FixedUpgrades'),
    tireWarmers: getFlag(root, 'TireWarmers'),
    vehiclesAllowed,
    sessions,
  };
}

export interface ParseResult {
  files: RaceFile[];
  /** Names of files that failed to parse (corrupt/invalid XML) — skipped, not fatal */
  failedFiles: string[];
}

// Result files are write-once, so refresh only needs to parse new/changed ones.
// ponytail: in-memory only — first load after a page reload still parses everything
const parseCache = new Map<string, { stamp: string; file: RaceFile }>();

async function parseCached(name: string, stamp: string, getText: () => Promise<string>): Promise<RaceFile> {
  const hit = parseCache.get(name);
  if (hit?.stamp === stamp) return hit.file;
  const file = parseRaceFile(await getText(), name);
  parseCache.set(name, { stamp, file });
  return file;
}

export async function loadFolder(dir: ResultsFolder): Promise<ParseResult> {
  const files: RaceFile[] = [];
  const failedFiles: string[] = [];

  if (typeof dir === 'string') {
    // Tauri: Rust reads the folder (webview has no FS Access API)
    const known = Object.fromEntries([...parseCache].map(([name, { stamp }]) => [name, stamp]));
    for (const [name, stamp, text] of await invoke<[string, string, string | null][]>('read_results', { dir, known })) {
      try {
        // No text: unchanged since we parsed it
        files.push(text === null ? parseCache.get(name)!.file : await parseCached(name, stamp, async () => text));
      } catch (e) {
        console.warn(`Failed to parse ${name}:`, e);
        failedFiles.push(name);
      }
    }
    files.sort((a, b) => a.timeString.localeCompare(b.timeString));
    return { files, failedFiles };
  }

  const dirHandle = dir;
  for await (const entry of dirHandle.values()) {
    if (entry.kind === 'file' && entry.name.endsWith('.xml')) {
      try {
        const file = await entry.getFile();
        files.push(await parseCached(entry.name, `${file.lastModified}:${file.size}`, () => file.text()));
      } catch (e) {
        console.warn(`Failed to parse ${entry.name}:`, e);
        failedFiles.push(entry.name);
      }
    }
  }

  files.sort((a, b) => a.timeString.localeCompare(b.timeString));
  return { files, failedFiles };
}

export async function parseUploadedFiles(fileList: File[]): Promise<ParseResult> {
  const files: RaceFile[] = [];
  const failedFiles: string[] = [];

  for (const file of fileList) {
    if (!file.name.endsWith('.xml')) continue;
    try {
      const text = await file.text();
      files.push(parseRaceFile(text, file.name));
    } catch (e) {
      console.warn(`Failed to parse ${file.name}:`, e);
      failedFiles.push(file.name);
    }
  }

  files.sort((a, b) => a.timeString.localeCompare(b.timeString));
  return { files, failedFiles };
}
