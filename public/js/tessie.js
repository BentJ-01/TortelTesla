// Tessie-adapter (draait in de browser). Zet API-antwoorden om naar een genormaliseerd model.
// LET OP: veldnamen zijn gebaseerd op de Tessie-docs en nog niet getest met een echt token.
// Controleer met de knop 'Ruwe data' in de app en pas normalize* aan indien nodig.

const BASE = 'https://api.tessie.com';

function explain(status) {
  if (status === 401 || status === 403) return 'Het token is ongeldig of verlopen. Controleer je instellingen.';
  if (status === 404) return 'Auto niet gevonden. Controleer de VIN in je instellingen.';
  if (status === 429) return 'Te veel verzoeken bij Tessie. Probeer het over een minuut opnieuw.';
  return `Tessie antwoordde met fout ${status}.`;
}

async function get(path, params, token) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  let res;
  try { res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } }); }
  catch { throw new Error('Geen verbinding met Tessie. Controleer je internet; als dat klopt, blokkeert de browser het verzoek.'); }
  if (!res.ok) throw new Error(explain(res.status)); // geen pad of VIN in de melding
  return res.json();
}

const ts = (s) => (typeof s === 'number' ? s * 1000 : Date.parse(s));

/** Korte plaatsnaam: opgeslagen naam (bv. "Thuis") of anders de gemeente uit het adres. */
export function shortPlace(saved, address) {
  if (saved) return String(saved).trim();
  if (!address) return null;
  const parts = String(address).split(',').map((x) => x.trim()).filter(Boolean);
  for (const part of parts) {
    const m = part.match(/^\d{4}\s*[A-Z]{0,2}\s+(.+)$/i) || part.match(/^[A-Z]{1,2}-?\d{4,5}\s+(.+)$/i);
    if (m) return m[1];
  }
  return parts.length > 1 ? parts[1] : parts[0];
}

export function normalizeDrive(d) {
  return {
    at: ts(d.started_at),
    driver: d.driver ?? d.driver_name ?? d.tag ?? null, // TODO: verifieer waar het profiel staat
    km: d.odometer_distance != null ? d.odometer_distance * 1.609344 : d.distance_km ?? null, // Tessie: mijl
    startBattery: d.starting_battery,
    endBattery: d.ending_battery,
    energyKwh: d.energy_used ?? null,
    from: shortPlace(d.starting_saved_location, d.starting_location), // TODO: veldnamen verifiëren met echte data
    to: shortPlace(d.ending_saved_location, d.ending_location),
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
