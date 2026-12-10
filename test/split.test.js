import test from 'node:test';
import assert from 'node:assert/strict';
import { splitCosts, settlement } from '../public/js/split.js';
import sample from '../public/sample.json' with { type: 'json' };

test('gebruikt prijs van de vorige laadbeurt', () => {
  const r = splitCosts(sample, { capacityKwh: 75 });
  const bent = r.totals.find((t) => t.driver === 'Bent');
  const partner = r.totals.find((t) => t.driver === 'Partner');
  // Bent: 20% van 75 = 15 kWh à 0,40 = 6,00
  assert.ok(Math.abs(bent.cost - 6) < 1e-9);
  // Partner: 4,5 kWh à 0,40 + 11,25 kWh à 0,55 = 1,80 + 6,1875
  assert.ok(Math.abs(partner.cost - 7.9875) < 1e-9);
});

test('settlement: alleen niet-eigenaar betaalt', () => {
  const s = settlement(splitCosts(sample), 'Bent');
  assert.equal(s.length, 1);
  assert.equal(s[0].from, 'Partner');
});

test('thuisladen zonder kosten valt terug op vaste prijs', () => {
  const r = splitCosts({ charges: [{ at: 0, energyKwh: 10, cost: null }], drives: [{ at: 1, driver: 'A', km: 1, startBattery: 100, endBattery: 90 }] }, { homePrice: 0.3, capacityKwh: 100 });
  assert.ok(Math.abs(r.totals[0].cost - 3) < 1e-9);
});
