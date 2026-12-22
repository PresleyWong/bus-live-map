import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Timetable, clockDiff } from '../js/timetable.js';
import { Route, bearingBetween } from '../js/route.js';
import { hasPlausibleTime } from '../js/gtfsrt.js';

const services = {
  wk: { days: [1, 1, 1, 1, 1, 0, 0], start: '20261222', end: '20270122', removed: ['20261225'] },
  we: { days: [0, 0, 0, 0, 1, 1, 1], start: '20261225', end: '20270124', removed: ['20270108'], added: ['20261228'] },
};
const trips = { '1S2': ['wk', 100, 2040], '1S10': ['wk', 9000, 2400], '1S3': ['wk', 5000, 2100], '2S1': ['we', 200, 1500] };
const tt = new Timetable(services, trips);
const deps = (ymd, dow) => tt.departures({ ymd, dow }).map(t => t.dep);

test('a Friday runs one service, not weekday and weekend together', () => {
  assert.deepEqual(deps('20261225', 4), [200]);              // holiday
  assert.deepEqual(deps('20270108', 4), [100, 5000, 9000]);  // ordinary Friday
});
test('an added date runs a service outside its weekly pattern', () => assert.ok(deps('20261228', 0).includes(200)));
test('nothing runs outside the service dates', () => assert.deepEqual(deps('20270201', 0), []));
test('trips of one bus are linked in time order (S10 after S3)', () => {
  assert.equal(tt.trip('1S2').next.id, '1S3');
  assert.equal(tt.trip('1S3').next.id, '1S10');
  assert.equal(tt.trip('1S10').next, null);
  assert.equal(tt.trip('unknown'), null);
});
test('clock differences work across midnight', () => {
  assert.equal(clockDiff(300, 85800), 900);
  assert.equal(clockDiff(85800, 300), -900);
});
test('fixes with a broken clock are rejected', () => {
  assert.equal(hasPlausibleTime({ timestamp: 1000 }, 1030, 1200), true);
  assert.equal(hasPlausibleTime({ timestamp: 90001000 }, 1030, 1200), false);
  assert.equal(hasPlausibleTime({ timestamp: 1000 }, 9000, 1200), false);
});

// A road used twice in the same direction: out to the east, back round, and east again.
const leg = [[101.50, 3.10], [101.51, 3.10], [101.51, 3.12], [101.50, 3.12], [101.50, 3.10], [101.51, 3.10], [101.51, 3.08]];
let d = 0;
const shape = leg.map((p, i) => {
  if (i) d += Math.hypot((p[0] - leg[i - 1][0]) * 111.03, (p[1] - leg[i - 1][1]) * 111.19);
  return [...p, d];
});
const route = new Route({ shape, stops: [{ id: 'a', dist: 0, t: 0 }, { id: 'b', dist: d, t: 2400 }] });
const second = shape[4][2] + 0.5, at = route.pointAt(0.5), brg = bearingBetween(101.50, 3.10, 101.51, 3.10);
const locate = (prev, elapsed, scale = 1) => route.project(at.lon, at.lat, brg, 30, prev, elapsed == null ? null : { elapsed, scale }).dist;

test('trip timing picks the right pass of a road used twice', () => {
  assert.ok(Math.abs(locate(null, route.timeAt(0.5)) - 0.5) < 0.05);
  assert.ok(Math.abs(locate(null, route.timeAt(second)) - second) < 0.05);
  assert.ok(Math.abs(locate(null, route.timeAt(0.5) + 480) - 0.5) < 0.05);       // 8 min late
  assert.ok(Math.abs(locate(null, route.timeAt(second) * 1.2, 1.2) - second) < 0.05); // slow peak trip
});
test('a known previous position outranks the timetable', () => {
  assert.ok(Math.abs(locate(second - 0.3, 0) - second) < 0.05);
});
test('a bus cannot jump back to the start of the loop on the same trip', () => {
  const loop = JSON.parse(readFileSync(new URL('../data/T801.json', import.meta.url))).patterns[0];
  const r = new Route(loop), p = r.pointAt(0.03);
  assert.ok(r.project(p.lon, p.lat, 0, 0, r.length - 0.2, { elapsed: 3000, scale: 1 }).dist > r.length - 0.3);
});
test('a stopped, very late bus stays on its side of the road', () => {
  const loop = JSON.parse(readFileSync(new URL('../data/T801.json', import.meta.url))).patterns[0], r = new Route(loop);
  for (const km of [5.7, 6.0]) {
    const p = r.pointAt(km), late = r.timeAt(km) + 15 * 60;
    assert.ok(Math.abs(r.project(p.lon, p.lat, p.bearing, 0, null, { elapsed: late, scale: 1 }).dist - km) < 0.1, `km ${km}`);
  }
});
test('the shipped data links every trip to a service', () => {
  const data = JSON.parse(readFileSync(new URL('../data/T801.json', import.meta.url)));
  const list = Object.values(data.patterns[0].trips);
  assert.ok(list.length > 0 && list.every(([s, , dur]) => data.services[s] && dur > 0));
});
