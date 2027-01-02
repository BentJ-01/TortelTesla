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
    rows.push({ at: d.at, endAt: d.endAt ?? null, driver, detected, overridden: overrides[d.at] != null, km: d.km ?? 0, kwh, price, cost, freePrice: prev?.free ?? false, from: d.from ?? null, to: d.to ?? null });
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
const QUARTER = 15 * 60000;
/** Zo lang moet de auto op één dag van huis zijn om als dag te tellen. */
export const DAY_HOURS = 4;
/** Naam voor rijtijd in de lijst van plaatsen. */
export const DRIVING = 'rijden';
/** Staat deze plaats in de ingevulde thuisplaatsen? Maakt niet uit of er een komma, "en" of spatie tussen staat. */
export function isHome(place, homes) {
  const words = (t) => ` ${t.toLowerCase().replace(/[^\p{L}\p{N}-]+/gu, ' ').trim()} `;
  return words(homes).includes(words(place));
}

/**
 * Hoelang de auto per persoon van huis was, want alleen dan kan de ander hem niet gebruiken.
 * Rijden telt altijd. Staat hij geparkeerd buiten alle thuisplaatsen, dan telt die tijd voor wie er
 * het laatst mee reed. Een onbekende plaats telt niet.
 * Zonder bereik na het parkeren sluit de server een rit te laat af; daarom is de rijtijd begrensd.
 * homes = bv. "Gent, Oostende"; before = de laatste rit vóór de periode (met km).
 */
export function usageDays(rows, { range, homes, before = null, now = Date.now() }) {
  const until = Math.min(now, range.to);
  const trips = [...(before ? [before] : []), ...rows].sort((a, b) => a.at - b.at);
  const away = {}; // persoon → dag → ms
  trips.forEach((r, i) => {
    const next = trips[i + 1]?.at ?? until;
    const km = r.km ?? 0;
    const end = Math.min(r.endAt ?? r.at + (km / 50) * 3600000, r.at + (km / 15 + 0.5) * 3600000, next, until);
    const { days, places } = (away[r.driver ?? 'Onbekend'] ??= { days: {}, places: {} });
    const count = (from, to, place) => {
      for (let t = Math.max(from, range.from); t < to; t += QUARTER) {
        const day = dayFormat.format(t); // kalenderdag in België
        const ms = Math.min(QUARTER, to - t);
        days[day] = (days[day] ?? 0) + ms;
        places[place] = (places[place] ?? 0) + ms / 3600000;
      }
    };
    count(r.at, end, DRIVING);
    if (r.to && !isHome(r.to, homes)) count(end, Math.min(next, until), r.to);
  });
  return Object.fromEntries(Object.entries(away).map(([who, { days: perDay, places }]) => {
    const days = Object.keys(perDay).filter((d) => perDay[d] >= DAY_HOURS * 3600000);
    return [who, {
      places: Object.entries(places).sort((a, b) => b[1] - a[1]), // [plaats, uren], langste eerst
      hours: Object.values(perDay).reduce((n, ms) => n + ms, 0) / 3600000,
      days: days.length, weekend: days.filter((d) => [0, 6].includes(new Date(d).getUTCDay())).length,
    }];
  }));
}
