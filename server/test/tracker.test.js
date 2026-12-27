import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, signal, step, unreachable, active } from '../src/tracker.js';

const M = 60000;
const T0 = 1_800_000_000_000;
const rd = (min, km, soc, o = {}) => ({ at: T0 + min * M, km, soc, range: soc * 3, parked: true, present: false, charging: false, fast: false, added: 0, place: 'Thuis', ...o });
const drive = { parked: false, present: true };
const near = (a, b, e = 0.01) => assert.ok(Math.abs(a - b) < e, `${a} != ${b}`);
/** Speel een dag af: ['Bent', minuut] = signaal, ['x', minuut] = onbereikbaar, anders een meting. */
function play(events, state = emptyState()) {
  const trips = [], charges = [];
  for (const e of events) {
    if (!Array.isArray(e)) { const o = step(state, e); state = o.state; trips.push(...o.trips); charges.push(...o.charges); }
    else state = e[0] === 'x' ? unreachable(state, T0 + e[1] * M).state : signal(state, e[0], T0 + e[1] * M);
  }
  return { state, trips, charges };
}
const parkedAt = (km, soc) => ({ ...emptyState(), last: rd(-600, km, soc) });

test('gewone rit: van signaal tot twee keer geparkeerd', () => {
  const r = play([['Bent', 0], rd(0, 1000, 80, { present: true }), rd(5, 1004, 79, drive), rd(10, 1010, 78, { place: 'Turnhout' }), rd(15, 1010, 78)], parkedAt(1000, 80));
  assert.equal(r.trips.length, 1);
  const [t] = r.trips;
  assert.equal(t.at, T0); assert.equal(t.driver, 'Bent'); assert.equal(t.from, 'Thuis'); assert.equal(t.to, 'Turnhout');
  near(t.km, 10); near(t.kwh, 1.5);
  assert.equal(active(r.state), false);
  assert.equal(r.charges.length, 0);
});

test('korte stop splitst de rit niet', () => {
  const r = play([['Bent', 0], rd(0, 0, 80), rd(5, 5, 79, drive), rd(10, 8, 78), rd(15, 12, 77, drive), rd(20, 15, 76), rd(25, 15, 76)]);
  assert.equal(r.trips.length, 1); near(r.trips[0].km, 15);
});

test('eerste meting te laat: kilometers sinds het signaal tellen mee', () => {
  const r = play([['Hannah', 0], ['x', 1], ['x', 2], rd(6, 1006, 78, drive), rd(11, 1010, 77), rd(16, 1010, 77)], parkedAt(1000, 80));
  assert.equal(r.trips.length, 1); assert.equal(r.trips[0].driver, 'Hannah'); near(r.trips[0].km, 10); near(r.trips[0].kwh, 2.25);
});

test('gemist signaal wordt een rit zonder bestuurder', () => {
  const r = play([['Bent', 0], rd(0, 1040, 72), rd(5, 1045, 71, drive), rd(10, 1046, 70), rd(15, 1046, 70)], parkedAt(1000, 80));
  assert.deepEqual(r.trips.map((t) => [t.driver, Math.round(t.km)]), [[null, 40], ['Bent', 6]]);
  near(r.trips[0].kwh, 6);
});

test('beide telefoons: bestuurder onbekend', () => {
  const r = play([['Bent', 0], ['Hannah', 1], rd(1, 0, 80), rd(6, 5, 79, drive), rd(11, 9, 78), rd(16, 9, 78)]);
  assert.equal(r.trips[0].driver, null);
});

test('van bestuurder gewisseld voor het einde bevestigd was', () => {
  const r = play([['Bent', 0], rd(0, 0, 80), rd(5, 5, 79, drive), rd(10, 8, 78), ['Hannah', 12], rd(12, 8, 78), rd(17, 14, 76, drive), rd(22, 18, 75), rd(27, 18, 75)]);
  assert.deepEqual(r.trips.map((t) => [t.driver, Math.round(t.km)]), [['Bent', 8], ['Hannah', 10]]);
});

test('Supercharger onderweg, bestuurder blijft zitten', () => {
  const ch = (min, soc, added) => rd(min, 100, soc, { present: true, charging: true, fast: true, added });
  const r = play([['Bent', 0], rd(0, 0, 80), rd(5, 9, 77, drive), rd(60, 100, 50, drive), ch(65, 60, 7.5), ch(70, 72, 16.5), rd(75, 103, 80, drive), rd(80, 110, 78), rd(85, 110, 78)]);
  assert.deepEqual(r.trips.map((t) => [t.driver, Math.round(t.km)]), [['Bent', 100], ['Bent', 10]]);
  near(r.trips[0].kwh, 22.5); // 80 → 50%, de bijgeladen kWh zijn afgetrokken
  assert.equal(r.charges.length, 1); near(r.charges[0].kwh, 22.5);
  assert.ok(r.charges[0].at > r.trips[0].at && r.charges[0].at < r.trips[1].at);
});

test('thuis geladen tussen twee ritten', () => {
  const r = play([['Bent', 0], rd(0, 1000, 90), rd(5, 1004, 89, drive), rd(10, 1006, 88), rd(15, 1006, 88)], parkedAt(1000, 40));
  assert.equal(r.charges.length, 1); near(r.charges[0].kwh, 37.5); near(r.trips[0].kwh, 1.5);
});

test('ingestapt maar niet gereden: geen rit, meten stopt', () => {
  const r = play([['Bent', 0], rd(0, 0, 80), rd(5, 0, 80), rd(10, 0, 80), rd(25, 0, 80)]);
  assert.equal(r.trips.length, 0); assert.equal(active(r.state), false);
});

test('ondergrondse garage: rit wordt later afgesloten', () => {
  const start = [['Bent', 0], rd(0, 0, 80), rd(5, 5, 79, drive), ['x', 10], ['x', 60]];
  assert.equal(unreachable(play(start).state, T0 + 61 * M).retry, false);
  const r = play([...start, ['Hannah', 600], rd(600, 8, 78), rd(605, 12, 77, drive), rd(610, 14, 76), rd(615, 14, 76)]);
  assert.deepEqual(r.trips.map((t) => [t.driver, Math.round(t.km)]), [['Bent', 8], ['Hannah', 6]]);
});

test('publieke paal: kWh van de auto zelf, met de plaats', () => {
  const r = play([['Bent', 0], rd(0, 1000, 90, { added: 41 }), rd(5, 1004, 89, { ...drive, added: 41 }), rd(10, 1006, 88), rd(15, 1006, 88)], { ...emptyState(), last: rd(-600, 1000, 35, { place: 'Turnhout' }) });
  near(r.charges[0].kwh, 41); assert.equal(r.charges[0].place, 'Turnhout');
});
