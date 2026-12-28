import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, upgrade, signal, step, unreachable, nextMinutes } from '../src/tracker.js';

const M = 60000, T0 = 1_800_000_000_000, CAP = 75, cap = { cap: CAP };
const rd = (min, km, soc, o = {}) => ({ at: T0 + min * M, km, soc, range: soc * 3, parked: true, present: false, plugged: false, fast: false, added: 0, place: 'Thuis', ...o });
const drive = { parked: false, present: true };
const near = (a, b, e = 0.01) => assert.ok(Math.abs(a - b) < e, `${a} != ${b}`);
/** Speel een dag af: ['Hannah', minuut] = signaal, ['x', minuut] = onbereikbaar, anders een meting. */
function play(events, state = emptyState()) {
  const trips = [];
  for (const e of events) {
    if (Array.isArray(e) && e[0] !== 'x') { state = signal(state, e[0], T0 + e[1] * M); continue; }
    const o = Array.isArray(e) ? unreachable(state, T0 + e[1] * M, cap) : step(state, e, cap);
    state = o.state; trips.push(...o.trips);
  }
  return { state, trips };
}
const who = (r) => r.trips.map((t) => [t.driver, Math.round(t.km)]);
const home = rd(-60, 1000, 80);

test('rit zonder signaal is van Bent', () => {
  const r = play([home, rd(0, 1004, 79, drive), rd(5, 1010, 78, { place: 'Turnhout' }), rd(10, 1010, 78)]);
  assert.deepEqual(who(r), [['Bent', 10]]);
  near(r.trips[0].kwh, 1.5);
  assert.equal(r.trips[0].from, 'Thuis'); assert.equal(r.trips[0].to, 'Turnhout');
  assert.ok(r.trips[0].at < T0 && r.trips[0].at > T0 - 10 * M); // begin geschat uit de afstand
});

test('rit na signaal van Hannah is van Hannah, de volgende weer van Bent', () => {
  const r = play([home, ['Hannah', 0], rd(0, 1000, 80), rd(5, 1005, 79, drive), rd(10, 1008, 78), rd(15, 1008, 78), rd(60, 1012, 77, drive), rd(65, 1014, 76), rd(70, 1014, 76)]);
  assert.deepEqual(who(r), [['Hannah', 8], ['Bent', 6]]);
  assert.equal(r.trips[0].at, T0);
});

test('Bent reed ongezien vlak voor Hannah instapt: elk zijn km', () => {
  const r = play([home, ['Hannah', 0], rd(0, 1006, 78), rd(5, 1010, 77, drive), rd(10, 1012, 76), ['x', 15]]);
  assert.deepEqual(who(r), [['Bent', 6], ['Hannah', 6]]);
});

test('auto wordt pas na enkele minuten wakker: km horen bij het signaal', () => {
  const r = play([home, ['Hannah', 0], ['x', 1], ['x', 2], rd(6, 1006, 78, drive), rd(11, 1010, 77), rd(16, 1010, 77)]);
  assert.deepEqual(who(r), [['Hannah', 10]]);
});

test('heen en terug tussen twee metingen: één rit, geen km kwijt', () => {
  const r = play([home, rd(0, 1007, 78), rd(5, 1007, 78)]);
  assert.deepEqual(who(r), [['Bent', 7]]);
});

test('korte stop splitst niet; slapen na het parkeren sluit de rit af', () => {
  const r = play([home, rd(0, 1005, 79, drive), rd(5, 1008, 78), rd(10, 1012, 77, drive), rd(15, 1015, 76), ['x', 20]]);
  assert.deepEqual(who(r), [['Bent', 15]]);
});

test('wissel onderweg na een stop', () => {
  const r = play([home, rd(0, 1005, 79, drive), rd(5, 1008, 78), ['Hannah', 7], rd(7, 1008, 78), rd(12, 1014, 76, drive), rd(17, 1018, 75), rd(22, 1018, 75)]);
  assert.deepEqual(who(r), [['Bent', 8], ['Hannah', 10]]);
});

test('beide telefoons sturen een signaal: Samen', () => {
  const r = play([home, ['Bent', 0], ['Hannah', 1], rd(1, 1000, 80), rd(6, 1005, 79, drive), rd(11, 1009, 78), rd(16, 1009, 78)]);
  assert.equal(r.trips[0].driver, 'Samen');
});

test('verlies tijdens stilstand zit in de volgende rit', () => {
  const r = play([home, rd(0, 1000, 78), rd(2000, 1000, 75), rd(2010, 1005, 74, drive), rd(2015, 1010, 73), rd(2020, 1010, 73)]);
  near(r.trips[0].kwh, (80 - 73) / 100 * CAP);
});

test('verlies, dan laden, dan weer verlies: alles wordt toegewezen', () => {
  const r = play([home, rd(0, 1000, 76), rd(60, 1000, 60 + 16), rd(500, 1000, 90, { plugged: true, added: 10 }), rd(3000, 1000, 88), rd(3010, 1005, 87, drive), rd(3015, 1010, 86), rd(3020, 1010, 86)]);
  const [t] = r.trips;
  near(t.drain, 3); // 80 → 76, aan de oude prijs
  near(t.charge.kwh, 10.5); // 76 → 90
  near(t.kwh, 3); // 90 → 86, met het verlies na het laden
  assert.equal(t.charge.place, 'Thuis');
  assert.ok(t.charge.at < t.at);
});

test('Supercharger onderweg, bestuurder blijft zitten', () => {
  const ch = (min, soc, added) => rd(min, 1100, soc, { present: true, plugged: true, fast: true, added });
  const r = play([home, ['Hannah', 0], rd(0, 1000, 80), rd(60, 1097, 51, drive), ch(65, 60, 7.5), ch(70, 72, 16.5), rd(75, 1103, 79, drive), rd(80, 1110, 77), rd(85, 1110, 77)]);
  assert.deepEqual(who(r), [['Hannah', 100], ['Hannah', 10]]);
  near(r.trips[0].kwh, 22.5); // 80 → 50
  near(r.trips[1].charge.kwh - r.trips[1].kwh, (77 - 50) / 100 * CAP);
});

test('ondergrondse garage, en daar ook geladen', () => {
  const r = play([home, rd(0, 1005, 79, drive), ['x', 5], ['x', 60], rd(600, 1008, 95), rd(610, 1012, 94, drive), rd(615, 1014, 93), rd(620, 1014, 93)]);
  assert.deepEqual(who(r), [['Bent', 8], ['Bent', 6]]);
  assert.ok(r.trips[0].kwh > 0.7 && r.trips[0].kwh < 2);
  assert.ok(r.trips[1].charge.kwh > 11);
});

test('ingestapt maar niet gereden: signaal vervalt', () => {
  const r = play([home, ['Hannah', 0], rd(0, 1000, 80), rd(5, 1000, 80), rd(25, 1000, 80), rd(60, 1005, 79, drive), rd(65, 1006, 78), rd(70, 1006, 78)]);
  assert.deepEqual(who(r), [['Bent', 6]]);
});

test('oude toestand wordt overgenomen zonder km te verliezen', () => {
  const r = play([rd(0, 1010, 78), rd(5, 1010, 78)], upgrade({ last: { at: T0 - 60 * M, km: 1000, soc: 80, range: 240, place: 'Thuis' }, session: null, trip: null, pending: null }));
  assert.deepEqual(who(r), [['Bent', 10]]);
  assert.deepEqual(upgrade(null), emptyState());
});

test('willekeurige weken: elke km en elk procent zit in precies één rit', () => {
  for (let seed = 1; seed <= 400; seed++) {
    let x = seed * 7919; const rnd = () => ((x = (x * 48271) % 2147483647) / 2147483647);
    let min = 0, km = 5000, soc = 70, added = 0, s = emptyState();
    const trips = [];
    const look = (o = {}) => { const e = rd(min, km, soc, { added, ...o }); const out = rnd() < 0.25 ? unreachable(s, e.at, cap) : step(s, e, cap); s = out.state; trips.push(...out.trips); };
    s = step(s, rd(0, km, soc), cap).state;
    const p0 = 70, km0 = km;
    for (let i = 0; i < 60; i++) {
      const what = rnd();
      if (what < 0.5) { // rijden, met of zonder signaal, met of zonder tussenmetingen
        min += 5; if (rnd() < 0.4) { s = signal(s, rnd() < 0.8 ? 'Hannah' : 'Bent', T0 + min * M); if (rnd() < 0.7) look(); }
        for (let k = 0, n = 1 + rnd() * 5; k < n && soc > 12; k++) { min += 5; km += rnd() * 8; soc -= rnd() * 2; if (rnd() < 0.6) look(drive); }
        for (let k = 0; k < rnd() * 4; k++) { min += 5; look(); }
      } else if (what < 0.75) { min += 60 + rnd() * 2000; soc = Math.max(5, soc - rnd() * 2); look(); } // stilstaan
      else if (soc < 85) { const up = Math.min(95 - soc, 5 + rnd() * 40); added = up / 100 * CAP; min += 60; soc += up; if (rnd() < 0.6) look({ plugged: rnd() < 0.5 }); }
    }
    min += 100; for (let k = 0; k < 3; k++) { min += 50; s = step(s, rd(min, km, soc), cap).state && (() => { const o = step(s, rd(min, km, soc), cap); trips.push(...o.trips); return o.state; })(); }
    near(trips.reduce((n, t) => n + t.km, 0), s.last.km - km0, 1e-6);
    assert.ok(km - s.last.km <= 0.21, `seed ${seed}: ${km - s.last.km} km niet toegewezen`);
    const used = trips.reduce((n, t) => n + t.kwh + t.drain, 0), charged = trips.reduce((n, t) => n + (t.charge?.kwh ?? 0), 0);
    near(used, (p0 - s.last.p) / 100 * CAP + charged, 1e-6);
    const at = trips.map((t) => t.at); assert.deepEqual(at, [...new Set(at)].sort((a, b) => a - b));
    assert.ok(trips.every((t) => t.driver && t.kwh >= 0));
  }
});

test('meettempo blijft binnen het budget, ook in een drukke maand', () => {
  for (const busyMinutes of [60, 180, 400]) { // minuten rijden per dag
    let left = 3850, stopped = null;
    for (let m = 0; m < 31 * 1440 && !stopped;) {
      const dayMin = m % 1440, driving = dayMin >= 480 && dayMin < 480 + busyMinutes;
      const awake = driving || (dayMin >= 480 && dayMin < 540 + busyMinutes);
      const now = T0 + m * M;
      const s = { ...emptyState(), last: { at: now - 30 * M }, trip: driving ? { latest: { at: now } } : null };
      if (left <= 0) stopped = m;
      left--;
      m += nextMinutes(s, { now, hour: Math.floor(dayMin / 60), reading: awake ? {} : null, left, days: 31 - m / 1440 });
    }
    assert.ok(left >= 0 && !stopped, `${busyMinutes} min/dag: budget op na ${stopped / 1440} dagen`);
  }
  // rustige dag: een slapende auto wordt overdag minstens elk kwartier bekeken
  assert.ok(nextMinutes({ ...emptyState(), last: { at: T0 } }, { now: T0 + 100 * M, hour: 12, reading: null, left: 3850, days: 31 }) <= 15);
});
