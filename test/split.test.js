import test from 'node:test';
import assert from 'node:assert/strict';
import { shortPlace } from '../public/js/tessie.js';
import { splitCosts, settlement, canonicalDriver } from '../public/js/split.js';

const charges = [{ at: 0, energyKwh: 50, cost: 20 }, { at: 100, energyKwh: 40, cost: 22 }];
const d = (at, driver, s, e) => ({ at, driver, km: 10, startBattery: s, endBattery: e, energyKwh: null });
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('gebruikt prijs van de vorige laadbeurt', () => {
  const r = splitCosts({ charges, drives: [d(10, 'Bent', 80, 60), d(20, 'Hannah', 60, 54), d(110, 'Hannah', 90, 75)] }, { capacityKwh: 75 });
  close(r.totals.Bent.cost, 6); // 15 kWh à 0,40
  close(r.totals.Hannah.cost, 1.8 + 11.25 * 0.55); // 4,5 kWh à 0,40 + 11,25 kWh à 0,55
  close(settlement(r).amount, r.perPerson.Hannah);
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
  close(settlement(r).amount, 0);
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

test('korte plaatsnaam uit adres of opgeslagen naam', () => {
  assert.equal(shortPlace('Thuis', 'Kerkstraat 1, 2350 Vosselaar, België'), 'Thuis');
  assert.equal(shortPlace(null, 'Kerkstraat 1, 2350 Vosselaar, België'), 'Vosselaar');
  assert.equal(shortPlace(null, 'Rue X 5, Brussels'), 'Brussels');
  assert.equal(shortPlace(null, null), null);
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
