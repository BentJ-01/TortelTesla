// Pure logic: verdeel laadkosten over bestuurders.
// Elke rit krijgt de prijs/kWh van de laatste laadbeurt vóór die rit.

const DEFAULT_CAPACITY_KWH = 75;

export function pricePerKwh(charge, homePrice) {
  if (charge.energyKwh > 0 && charge.cost != null) return charge.cost / charge.energyKwh;
  return homePrice ?? null; // thuisladen zonder kosten: vaste prijs uit config
}

export function driveEnergyKwh(drive, capacityKwh = DEFAULT_CAPACITY_KWH) {
  if (drive.energyKwh != null) return drive.energyKwh;
  const delta = drive.startBattery - drive.endBattery; // procentpunten
  return Math.max(0, (delta / 100) * capacityKwh);
}

/**
 * @param {{charges: Array, drives: Array}} data  genormaliseerd (zie tessie.js)
 * @param {{capacityKwh?: number, homePrice?: number, defaultDriver?: string}} opts
 */
export function splitCosts({ charges, drives }, opts = {}) {
  const { capacityKwh = DEFAULT_CAPACITY_KWH, homePrice = null, defaultDriver = 'Onbekend' } = opts;
  const priced = charges
    .map((c) => ({ at: c.at, price: pricePerKwh(c, homePrice) }))
    .filter((c) => c.price != null)
    .sort((a, b) => a.at - b.at);

  const totals = {};
  const rows = [];
  for (const d of [...drives].sort((a, b) => a.at - b.at)) {
    const prev = [...priced].reverse().find((c) => c.at <= d.at) ?? priced[0] ?? null;
    const kwh = driveEnergyKwh(d, capacityKwh);
    const price = prev?.price ?? 0;
    const cost = kwh * price;
    const driver = d.driver || defaultDriver;
    totals[driver] ??= { driver, km: 0, kwh: 0, cost: 0, drives: 0 };
    const t = totals[driver];
    t.km += d.km ?? 0; t.kwh += kwh; t.cost += cost; t.drives += 1;
    rows.push({ at: d.at, driver, km: d.km ?? 0, kwh, price, cost });
  }
  const list = Object.values(totals);
  const allocated = list.reduce((s, t) => s + t.cost, 0);
  const actual = charges.reduce((s, c) => s + (c.cost ?? (c.energyKwh * (homePrice ?? 0))), 0);
  return { totals: list, rows, allocated, actual };
}

/** Wie betaalt wie: eigenaar betaalt de factuur, de ander betaalt zijn/haar deel terug. */
export function settlement(result, owner) {
  return result.totals.filter((t) => t.driver !== owner).map((t) => ({ from: t.driver, to: owner, amount: t.cost }));
}
