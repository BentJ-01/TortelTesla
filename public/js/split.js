// Pure logica: verdeel laadkosten over Bent en Hannah.
// Elke rit krijgt de prijs/kWh van de laatste laadbeurt vóór die rit.
// Een rit "Samen" wordt 50/50 verdeeld.

export const OWNER = 'Bent';
export const PARTNER = 'Hannah';
export const SHARED = 'Samen';
export const DEFAULT_CAPACITY_KWH = 62; // Model 3 basis (2026); bronnen zeggen 60,5 tot 64

/** Zet een bestuurdersnaam om naar Bent/Hannah, of null als we het niet herkennen. */
export function canonicalDriver(raw) {
  if (!raw) return null;
  const s = String(raw).trim().toLowerCase();
  if (s.startsWith('bent')) return OWNER;
  if (s.startsWith('hannah')) return PARTNER;
  if (s === 'samen') return SHARED;
  return null;
}

export function pricePerKwh(charge, homePrice) {
  if (charge.energyKwh > 0 && charge.cost != null) return charge.cost / charge.energyKwh;
  if (charge.supercharger) return null; // factuur nog niet binnen
  return homePrice ?? null; // thuisladen zonder kosten: vaste prijs uit instellingen
}

export function driveEnergyKwh(drive, capacityKwh = DEFAULT_CAPACITY_KWH) {
  if (drive.energyKwh != null) return drive.energyKwh;
  const delta = drive.startBattery - drive.endBattery; // procentpunten
  return Math.max(0, (delta / 100) * capacityKwh);
}

const inRange = (t, r) => !r || (t >= r.from && t < r.to);
const blank = () => ({ km: 0, kwh: 0, cost: 0, drives: 0 });

/**
 * @param {{charges: Array, drives: Array}} data  genormaliseerd (zie server/)
 * @param {{capacityKwh?: number, homePrice?: number|null, overrides?: Record<string,string>, range?: {from:number,to:number}}} opts
 */
export function splitCosts({ charges, drives }, opts = {}) {
  const { capacityKwh = DEFAULT_CAPACITY_KWH, homePrice = null, overrides = {}, freeCharges = {}, chargeCosts = {}, extraCharges = {}, range = null } = opts;

  const manual = Object.entries(extraCharges).map(([at, x]) => ({ at: Number(at), energyKwh: x.kwh, cost: x.cost, manual: true }));
  const chargeRows = [...charges, ...manual]
    .map((raw) => {
      // Bij een lader die Tesla niet kent (Allego, ...) vullen we het bedrag zelf in.
      const askCost = raw.cost == null;
      const c = { ...raw, askCost, cost: raw.cost ?? chargeCosts[raw.at] ?? null };
      const free = Boolean(freeCharges[c.at]); // gratis (bv. bij de ouders): niet gefactureerd
      return { ...c, free, price: free ? 0 : pricePerKwh(c, homePrice) };
    })
    .sort((a, b) => a.at - b.at);
  const priced = chargeRows.filter((c) => c.price != null);

  const totals = { [OWNER]: blank(), [PARTNER]: blank(), [SHARED]: blank(), Onbekend: blank() };
  const rows = [];
  for (const d of drives.filter((x) => inRange(x.at, range)).sort((a, b) => a.at - b.at)) {
    const prev = [...priced].reverse().find((c) => c.at <= d.at) ?? priced[0] ?? null;
    const kwh = driveEnergyKwh(d, capacityKwh);
    const price = prev?.price ?? 0;
    const cost = kwh * price;
    const detected = canonicalDriver(d.driver);
    const driver = overrides[d.at] ?? detected;
    const t = totals[driver ?? 'Onbekend'];
    t.km += d.km ?? 0; t.kwh += kwh; t.cost += cost; t.drives += 1;
    rows.push({ at: d.at, driver, detected, overridden: overrides[d.at] != null, km: d.km ?? 0, kwh, price, cost, freePrice: prev?.free ?? false, from: d.from ?? null, to: d.to ?? null });
  }

  const perPerson = {
    [OWNER]: totals[OWNER].cost + totals[SHARED].cost / 2,
    [PARTNER]: totals[PARTNER].cost + totals[SHARED].cost / 2,
  };
  const monthCharges = chargeRows.filter((c) => inRange(c.at, range));
  const actual = monthCharges.reduce((s, c) => s + (c.free ? 0 : (c.cost ?? c.energyKwh * (c.price ?? 0))), 0); // alleen gefactureerd
  return {
    rows, totals, perPerson,
    allocated: perPerson[OWNER] + perPerson[PARTNER],
    unassigned: totals.Onbekend.drives,
    unassignedCost: totals.Onbekend.cost,
    actual,
    missing: monthCharges.filter((c) => c.price == null).length,
    chargeRows: monthCharges,
  };
}

const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels', year: 'numeric', month: '2-digit', day: '2-digit' });
const DAY_MS = 86400000;

/**
 * Dagen en weekenddagen waarop iemand de auto gebruikte. Dagen waarop hij tussen twee ritten van
 * dezelfde persoon ergens anders dan thuis stond, tellen mee: dan had niemand anders hem.
 * Thuis = de plaats waar de dag het vaakst begint.
 */
export function usageDays(rows) {
  const sorted = [...rows].sort((a, b) => a.at - b.at);
  const day = (t) => Date.parse(dayFormat.format(t)); // kalenderdag in België, als middernacht UTC
  const starts = {};
  let previous = null;
  for (const r of sorted) {
    if (day(r.at) !== previous && r.from) starts[r.from] = (starts[r.from] ?? 0) + 1;
    previous = day(r.at);
  }
  const home = Object.entries(starts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  const sets = {};
  sorted.forEach((r, i) => {
    const days = (sets[r.driver ?? 'Onbekend'] ??= new Set());
    days.add(day(r.at));
    const next = sorted[i + 1];
    if (next && next.driver === r.driver && r.to && r.to !== home) for (let t = day(r.at); t < day(next.at); t += DAY_MS) days.add(t);
  });
  return Object.fromEntries(Object.entries(sets).map(([who, days]) => [who, {
    days: days.size, weekend: [...days].filter((t) => [0, 6].includes(new Date(t).getUTCDay())).length,
  }]));
}
