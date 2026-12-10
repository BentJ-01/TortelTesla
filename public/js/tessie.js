// Tessie-adapter (draait in de browser). Zet API-antwoorden om naar een genormaliseerd model.
// LET OP: veldnamen zijn gebaseerd op de Tessie-docs en nog niet getest met een echt token.
// Controleer met de knop 'Ruwe data' in de app en pas normalize* aan indien nodig.

const BASE = 'https://api.tessie.com';

async function get(path, params, token) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Tessie ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

const ts = (s) => (typeof s === 'number' ? s * 1000 : Date.parse(s));

export function normalizeDrive(d) {
  return {
    at: ts(d.started_at),
    driver: d.driver ?? d.driver_name ?? d.tag ?? null, // TODO: verifieer waar het profiel staat
    km: d.odometer_distance != null ? d.odometer_distance * 1.609344 : d.distance_km ?? null, // Tessie: mijl
    startBattery: d.starting_battery,
    endBattery: d.ending_battery,
    energyKwh: d.energy_used ?? null,
  };
}

export function normalizeCharge(c) {
  return { at: ts(c.started_at), energyKwh: c.energy_added ?? c.energy_used, cost: c.cost ?? null };
}

export async function fetchMonth({ token, vin, from, to }) {
  // Laadbeurten ook van ervoor ophalen: een rit begin van de maand gebruikt de vorige laadprijs.
  const lookback = 45 * 86400000;
  const p = (f) => ({ from: Math.floor(f / 1000), to: Math.floor(to / 1000), format: 'json' });
  const [drives, charges] = await Promise.all([get(`/${vin}/drives`, p(from), token), get(`/${vin}/charges`, p(from - lookback), token)]);
  return { drives: drives.results.map(normalizeDrive), charges: charges.results.map(normalizeCharge) };
}

// Ruwe antwoorden (eerste items), om veldnamen te controleren.
export async function fetchRaw({ token, vin, from, to }) {
  const params = { from: Math.floor(from / 1000), to: Math.floor(to / 1000), format: 'json' };
  const [d, c] = await Promise.all([get(`/${vin}/drives`, params, token), get(`/${vin}/charges`, params, token)]);
  return { drive: d.results?.[0], charge: c.results?.[0] };
}
