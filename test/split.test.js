import test from 'node:test';
import assert from 'node:assert/strict';
import { splitCosts, canonicalDriver, usageDays, isHome } from '../public/js/split.js';

const charges = [{ at: 0, energyKwh: 50, cost: 20 }, { at: 100, energyKwh: 40, cost: 22 }];
const d = (at, driver, s, e) => ({ at, driver, km: 10, startBattery: s, endBattery: e, energyKwh: null });
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('gebruikt prijs van de vorige laadbeurt', () => {
  const r = splitCosts({ charges, drives: [d(10, 'Bent', 80, 60), d(20, 'Hannah', 60, 54), d(110, 'Hannah', 90, 75)] }, { capacityKwh: 75 });
  close(r.totals.Bent.cost, 6); // 15 kWh à 0,40
  close(r.totals.Hannah.cost, 1.8 + 11.25 * 0.55); // 4,5 kWh à 0,40 + 11,25 kWh à 0,55
  close(r.perPerson.Hannah, r.totals.Hannah.cost);
});

test('Samen wordt 50/50 verdeeld', () => {
  const r = splitCosts({ charges, drives: [d(10, 'Bent', 80, 60), d(20, 'Samen', 60, 40)] }, { capacityKwh: 75 });
  close(r.totals.Samen.cost, 6);
  close(r.perPerson.Bent, 6 + 3);
  close(r.perPerson.Hannah, 3);
});

test('handmatige aanpassing wint van automatische herkenning', () => {
  const r = splitCosts({ charges, drives: [d(10, 'Bent', 80, 60)] }, { overrides: { 10: 'Hannah' } });
  assert.equal(r.rows[0].driver, 'Hannah');
  assert.equal(r.rows[0].overridden, true);
  close(r.perPerson.Bent, 0);
});

test('onbekende bestuurder telt niet mee in de afrekening', () => {
  const r = splitCosts({ charges, drives: [d(10, null, 80, 60)] });
  assert.equal(r.unassigned, 1);
  assert.ok(r.unassignedCost > 0);
  close(r.perPerson.Hannah, 0);
});

test('thuisladen zonder kosten valt terug op vaste prijs', () => {
  const r = splitCosts({ charges: [{ at: 0, energyKwh: 10, cost: null }], drives: [d(1, 'Bent', 100, 90)] }, { homePrice: 0.3, capacityKwh: 100 });
  close(r.totals.Bent.cost, 3);
});

test('range filtert ritten en werkelijke kosten op de maand', () => {
  const r = splitCosts({ charges, drives: [d(10, 'Bent', 80, 60), d(500, 'Bent', 80, 60)] }, { range: { from: 0, to: 200 } });
  assert.equal(r.rows.length, 1);
  close(r.actual, 42);
});

test('profielnamen worden herkend', () => {
  assert.equal(canonicalDriver('Bent J.'), 'Bent');
  assert.equal(canonicalDriver('HANNAH'), 'Hannah');
  assert.equal(canonicalDriver('Gast'), null);
});

test('gratis laadbeurt: ritten erna kosten niets en tellen niet mee als gefactureerd', () => {
  const ch = [{ at: 0, energyKwh: 50, cost: 20 }, { at: 100, energyKwh: 30, cost: null }];
  const dr = [d(10, 'Bent', 80, 60), d(110, 'Hannah', 60, 40)];
  const r = splitCosts({ charges: ch, drives: dr }, { capacityKwh: 75, homePrice: 0.3, freeCharges: { 100: true } });
  close(r.totals.Bent.cost, 6);
  close(r.totals.Hannah.cost, 0);
  assert.equal(r.rows[1].freePrice, true);
  close(r.actual, 20); // gratis laadbeurt telt niet mee
  const r2 = splitCosts({ charges: ch, drives: dr }, { capacityKwh: 75, homePrice: 0.3 });
  close(r2.actual, 20 + 9);
});

test('telt ritten en km per persoon, alleen in de gekozen maand', () => {
  const r = splitCosts({ charges, drives: [d(10, 'Bent', 80, 70), d(20, 'Bent', 70, 60), d(30, 'Samen', 60, 50), d(40, null, 50, 45), d(500, 'Hannah', 45, 40)] }, { range: { from: 0, to: 100 } });
  const n = (k) => [r.totals[k].drives, r.totals[k].km];
  assert.deepEqual([n('Bent'), n('Hannah'), n('Samen'), n('Onbekend')], [[2, 20], [0, 0], [1, 10], [1, 10]]);
});

test('Supercharger zonder factuur krijgt niet de thuisprijs', () => {
  const r = splitCosts({ charges: [charges[0], { at: 5, energyKwh: 30, cost: null, supercharger: true }], drives: [d(10, 'Bent', 80, 60)] }, { homePrice: 0.1 });
  close(r.rows[0].price, 0.4); close(r.actual, 20);
});

test('publieke paal: ingevuld bedrag bepaalt de prijs', () => {
  const allego = { at: 5, energyKwh: 40, cost: null, supercharger: false };
  const run = (o) => splitCosts({ charges: [charges[0], allego], drives: [d(10, 'Bent', 80, 60)] }, { capacityKwh: 75, ...o });
  assert.equal(run({}).missing, 1);
  const r = run({ chargeCosts: { 5: 24 } });
  assert.equal(r.missing, 0); close(r.rows[0].price, 0.6); close(r.actual, 44);
});

test('zelf toegevoegde laadbeurt telt mee', () => {
  const r = splitCosts({ charges: [], drives: [d(10, 'Bent', 80, 60)] }, { capacityKwh: 75, extraCharges: { 5: { kwh: 40, cost: 20 } } });
  close(r.rows[0].cost, 7.5); close(r.actual, 20); assert.equal(r.chargeRows[0].manual, true);
});

const H = 3600000;
const jan = { from: Date.UTC(2027, 0, 1), to: Date.UTC(2027, 1, 1) };

test('dagen: alleen tijd buiten de thuisplaatsen telt, voor wie het laatst reed', () => {
  const trip = (s, e, driver, from, to) => ({ at: Date.parse(s), endAt: Date.parse(e), km: 50, driver, from, to });
  const opts = { range: jan, now: Date.parse('2027-01-20T12:00+01:00'), homes: 'gent , Oostende' };
  const u = usageDays([
    trip('2027-01-02T10:00+01:00', '2027-01-02T10:10+01:00', 'Bent', 'Gent', 'Aalst'), trip('2027-01-02T10:40+01:00', '2027-01-02T10:50+01:00', 'Bent', 'Aalst', 'Gent'), // even weg
    trip('2027-01-04T08:00+01:00', '2027-01-04T09:00+01:00', 'Bent', 'Gent', 'Aalst'), trip('2027-01-04T17:00+01:00', '2027-01-04T18:00+01:00', 'Bent', 'Aalst', 'Oostende'), // werkdag, daarna het andere huis
    trip('2027-01-08T21:00+01:00', '2027-01-08T23:00+01:00', 'Hannah', 'Oostende', 'Luik'), trip('2027-01-10T18:00+01:00', '2027-01-10T20:00+01:00', 'Hannah', 'Luik', 'Gent'), // vrijdagavond tot zondag
    trip('2027-01-12T10:00+01:00', '2027-01-12T11:00+01:00', 'Hannah', 'Gent', null), // plaats onbekend
  ], opts);
  assert.deepEqual([u.Bent.days, u.Bent.weekend, u.Hannah.days, u.Hannah.weekend], [1, 0, 2, 2]);
  close(u.Bent.hours, 50 / 60 + 10); close(u.Hannah.hours, 48);
  assert.deepEqual(usageDays([], opts), {});
});

test('dagen: nu nog weg, en al weg bij het begin van de maand', () => {
  const { from } = jan, opts = { range: jan, homes: 'Gent', now: from + 16 * H };
  close(usageDays([{ at: from + 10 * H, endAt: from + 11 * H, km: 50, driver: 'Hannah', from: 'Gent', to: 'Luik' }], opts).Hannah.hours, 6);
  const before = { at: from - 30 * H, endAt: from - 29 * H, km: 50, driver: 'Hannah', to: 'Luik' };
  const u = usageDays([{ at: from + 10 * H, endAt: from + 11 * H, km: 50, driver: 'Bent', from: 'Luik', to: 'Gent' }], { ...opts, before });
  close(u.Hannah.hours, 10); close(u.Bent.hours, 1);
  close(usageDays([], { ...opts, before }).Hannah.hours, 16);
  assert.equal(usageDays([], { ...opts, before: { ...before, to: 'Gent' } }).Hannah.hours, 0);
});

test('dagen: te laat afgesloten rit telt niet als uren rijden, en je ziet waar de uren vandaan komen', () => {
  const { from } = jan, opts = { range: jan, homes: 'Gent', now: from + 40 * H };
  const u = usageDays([
    { at: from + 2 * H, endAt: from + 16 * H, km: 6, driver: 'Bent', to: 'Gent' },
    { at: from + 20 * H, endAt: from + 21 * H, km: 50, driver: 'Bent', to: 'Luik' }, { at: from + 24 * H, endAt: from + 25 * H, km: 50, driver: 'Bent', to: 'Gent' },
  ], opts).Bent;
  close(u.hours, 0.9 + 5);
  assert.deepEqual(u.places.map(([p]) => p), ['Luik', 'rijden']);
  close(u.places[0][1], 3);
});

test('thuisplaatsen: elke schrijfwijze werkt, een deel van een naam niet', () => {
  for (const homes of ['Gent, Oostende', 'gent en oostende', 'Gent/Oostende', 'Gent Oostende.', 'Gent;Oostende']) {
    assert.ok(isHome('Gent', homes) && isHome('Oostende', homes), homes);
    assert.ok(!isHome('Aalst', homes));
  }
  assert.ok(isHome('Sint-Niklaas', 'Sint-Niklaas, Gent'));
  assert.ok(!isHome('Gent', 'Gentbrugge') && !isHome('Genk', '') && !isHome('Brugge', 'Sint-Brugge'));
});
