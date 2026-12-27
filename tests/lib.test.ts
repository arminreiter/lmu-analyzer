import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableClasses, CLASS_SPEED_ORDER, deduplicateSessions, filterFilesByClasses, isDriverIncident, restoreClasses } from '../src/lib/analytics';
import { csvCell } from '../src/lib/download';
import { formatLapTime } from '../src/lib/formatting';
import { resolveCarClass } from '../src/lib/parser';
import { buildShareLink, parseShareLink } from '../src/lib/shareLink';
import { carDrivers } from '../src/lib/stints';
import type { CarClass, DriverResult, LapData, RaceFile, SessionData } from '../src/lib/types';

const lap = (num: number, elapsedTime: number, lapTime: number | null): LapData => ({
  num, elapsedTime, lapTime, position: 1, sector1: null, sector2: null, sector3: null, topSpeed: 0, fuel: 1, fuelUsed: 0,
  vehicleEnergy: 1, vehicleEnergyUsed: 0, tireWear: { fl: 1, fr: 1, rl: 1, rr: 1 }, frontCompound: '', rearCompound: '', isPit: false,
});
const driver = (name: string, laps: LapData[], extra: Partial<DriverResult> = {}): DriverResult => ({
  name, laps, totalLaps: laps.length, vehicleFile: '', vehicleName: 'Team #1', category: '', carType: 'Car', carClass: 'GT3', carNumber: '1',
  teamName: '', isPlayer: false, gridPosition: 1, position: 1, classGridPosition: 1, classPosition: 1, bestLapTime: null, finishTime: null,
  pitstops: 0, finishStatus: 'Finished Normally', controlAndAids: '', ...extra,
});
const session = (drivers: DriverResult[], extra: Partial<SessionData> = {}): SessionData => ({
  type: 'Race', sourceTag: 'Race', sessionIndex: 0, dateTime: '', lapsLimit: 0, minutesLimit: 0, mostLapsCompleted: 0, drivers,
  incidents: [], penalties: [], trackLimits: [], ...extra,
});
const file = (fileName: string, s: SessionData): RaceFile => ({
  fileName, sessions: [s], setting: 'Multiplayer', serverName: '', dateTime: '', timeString: '2026/01/01 20:00:00', trackVenue: 'Spa', trackCourse: 'Spa',
  trackEvent: 'Spa', trackLength: 7000, gameVersion: '1', raceLaps: 0, raceTime: 0, mechFailRate: 0, damageMult: 100, fuelMult: 1, tireMult: 1,
  freeSettings: 0, vehiclesAllowed: [],
});
const incident = (driver1: string, driver2: string | null) =>
  ({ time: 1, driver1, driver2, severity: 1, description: `${driver1}(5) reported contact (1.00) with ${driver2 ? `another vehicle ${driver2}(6)` : 'Immovable'}` });

const swaps = [{ driver: 'Ann', startLap: 1, endLap: 1 }, { driver: 'Bob', startLap: 2, endLap: 2 }];

test('the same file imported twice counts its laps once and keeps its driver swaps', () => {
  const make = () => session([driver('Ann', [lap(1, 0, 100), lap(2, 100, 99)], { swaps })]);
  const merged = deduplicateSessions([file('a.xml', make()), file('a (1).xml', make())]);
  assert.equal(merged.length, 1);
  const ann = merged[0].sessions[0].drivers[0];
  assert.equal(ann.laps.length, 2);
  assert.equal(ann.totalLaps, 2);
  assert.deepEqual(ann.swaps, swaps);
});

test('overlapping rejoin fragments keep each lap once', () => {
  const merged = deduplicateSessions([
    file('a.xml', session([driver('Ann', [lap(1, 0, 100), lap(2, 100, 99)])])),
    file('b.xml', session([driver('Ann', [lap(1, 0, 100), lap(2, 100, 99), lap(3, 199, 98)])])),
  ]);
  const ann = merged[0].sessions[0].drivers[0];
  assert.deepEqual(ann.laps.map(l => l.lapTime), [100, 99, 98]);
  assert.equal(ann.totalLaps, 3);
  assert.equal(ann.bestLapTime, 98);
});

test('rejoin fragments with restarted lap numbers are appended, untimed laps included', () => {
  const merged = deduplicateSessions([
    file('a.xml', session([driver('Ann', [lap(1, 0, null), lap(2, 100, 99)])])),
    file('b.xml', session([driver('Ann', [lap(1, 0, null), lap(2, 300, 97)])])),
  ]);
  const ann = merged[0].sessions[0].drivers[0];
  assert.deepEqual(ann.laps.map(l => l.num), [1, 2, 3, 4]);
  assert.equal(ann.totalLaps, 4);
});

test('a car includes everyone who drove it, from its swaps or else the change log', () => {
  const plain = driver('Ann', []);
  assert.deepEqual([...carDrivers(session([plain]), plain)], ['Ann']);
  assert.deepEqual([...carDrivers(session([plain]), driver('Ann', [], { swaps }))], ['Ann', 'Bob']);
  const logged = session([plain], { driverChanges: [
    { time: 5, slot: 1, vehicle: 'Team #1', oldDriver: 'Ann', newDriver: 'Cid' },
    { time: 6, slot: 2, vehicle: 'Team #1', oldDriver: 'Dan', newDriver: 'Eve' },
  ] });
  assert.deepEqual([...carDrivers(logged, plain)], ['Ann', 'Cid']);
});

test('a share link carries the whole car\'s events and nobody else\'s', async () => {
  Object.assign(globalThis, { location: { origin: 'https://example.test', pathname: '/' } });
  const ann = driver('Ann', [lap(1, 0, 100)], { swaps });
  const tl = (name: string) => ({ time: 1, driver: name, lap: 1, warningPoints: 1, currentPoints: 1, resolution: '' });
  const pen = (name: string) => ({ time: 1, driver: name, type: 'Drive Through', reason: '', description: '' });
  const s = session([ann, driver('Zed', [lap(1, 0, 101)])], {
    incidents: [incident('Bob', 'Zed'), incident('Zed', null)],
    penalties: [pen('Bob'), pen('Zed')],
    trackLimits: [tl('Ann'), tl('Bob'), tl('Zed')],
  });
  const url = await buildShareLink(file('a.xml', s), s, ann);
  const shared = await parseShareLink(url.split('#shared/')[1]);
  assert.equal(shared.driver.name, 'Ann');
  assert.deepEqual(shared.session.incidents.map(i => i.driver1), ['Bob']);
  assert.deepEqual(shared.session.penalties.map(p => p.driver), ['Bob']);
  assert.deepEqual(shared.session.trackLimits.map(t => t.driver), ['Ann', 'Bob']);
});

test('incidents match full driver names only, on either side of the contact', () => {
  assert.equal(isDriverIncident(incident('Jan Bergmann', null), new Set(['Jan Berg'])), false);
  assert.equal(isDriverIncident(incident('Zed', 'Jan Bergmann'), new Set(['Jan Berg'])), false);
  assert.equal(isDriverIncident(incident('Jan Berg', null), new Set(['Jan Berg'])), true);
  assert.equal(isDriverIncident(incident('Zed', 'Jan Berg'), new Set(['Jan Berg'])), true);
});

test('cars of a class the app does not know stay visible by default', () => {
  const known = [file('a.xml', session([driver('Ann', [])]))];
  const withNew = [file('b.xml', session([driver('Ann', [], { carClass: resolveCarClass('GT4') })]))];
  assert.deepEqual(availableClasses(known), CLASS_SPEED_ORDER);
  assert.deepEqual(availableClasses(withNew), [...CLASS_SPEED_ORDER, 'Unknown']);
  assert.equal(filterFilesByClasses(withNew, availableClasses(withNew)).length, 1);
});

test('restored class filter: "all known classes" also takes in unknown ones, a narrower choice stays', () => {
  const available: CarClass[] = [...CLASS_SPEED_ORDER, 'Unknown'];
  assert.deepEqual(restoreClasses([...CLASS_SPEED_ORDER], available), available);
  assert.deepEqual(restoreClasses(['GT3'], available), ['GT3']);
  assert.deepEqual(restoreClasses([], available), available);
  assert.deepEqual(restoreClasses(['Unknown'], CLASS_SPEED_ORDER), CLASS_SPEED_ORDER);
});

test('lap times round to milliseconds before splitting off minutes', () => {
  assert.equal(formatLapTime(119.9996), '2:00.000');
  assert.equal(formatLapTime(59.9997), '1:00.000');
  assert.equal(formatLapTime(83.456), '1:23.456');
  assert.equal(formatLapTime(9.5), '09.500');
  assert.equal(formatLapTime(null), '--:--.---');
});

test('CSV text cannot start a formula, numbers stay numbers', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell('@name'), "'@name");
  assert.equal(csvCell(-1.5), '-1.5');
  assert.equal(csvCell('-1.5'), '-1.5');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell(null), '');
});
