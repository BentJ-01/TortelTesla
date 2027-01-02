// Tesla Fleet API. Alleen uitlezen; deze server stuurt nooit commando's naar de auto.
import PLACES from './places.js';
import BELGIUM from './belgium.js';

// Elk Tesla-account hoort bij één regio; een andere regio antwoordt met fout 421.
export const EU = 'https://fleet-api.prd.eu.vn.cloud.tesla.com';
const NA = 'https://fleet-api.prd.na.vn.cloud.tesla.com';
const TOKEN_URL = 'https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token';
const AUTHORIZE_URL = 'https://auth.tesla.com/oauth2/v3/authorize';
// Voor de laadhistoriek vraagt Tesla vehicle_charging_cmds.
const SCOPES = 'openid offline_access vehicle_device_data vehicle_location vehicle_charging_cmds';
const KM = 1.609344;

export class TeslaError extends Error {
  constructor(what, status, detail) { super(`${what}: Tesla antwoordde met fout ${status}${detail ? ` (${detail})` : ''}.`); this.status = status; }
}

/** showReason alleen bij koppelen: daar bevat Tesla's uitleg geen VIN of locatie. */
async function call(what, url, init, showReason = false) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(25000) });
  if (!res.ok) {
    if (!showReason) { await res.body?.cancel(); throw new TeslaError(what, res.status); }
    const j = await res.json().catch(() => null);
    const why = j?.error_description || j?.error || j?.message;
    throw new TeslaError(what, res.status, typeof why === 'string' ? why.slice(0, 200) : null);
  }
  return res.json();
}

const token = (body) => call('Aanmelden', TOKEN_URL, {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body),
}, true);
/** api = { base, spend }: spend telt elke aanvraag mee in het maandbudget, ook mislukte. */
const get = (api, what, path, access) => { api.spend(); return call(what, api.base + path, { headers: { authorization: `Bearer ${access}` } }); };

export function authorizeUrl(env, redirect, state) {
  const u = new URL(AUTHORIZE_URL);
  u.search = new URLSearchParams({ response_type: 'code', client_id: env.TESLA_CLIENT_ID, redirect_uri: redirect, scope: SCOPES, state, locale: 'nl-BE' });
  return u.href;
}
export const exchangeCode = (env, base, code, redirect) => token({
  grant_type: 'authorization_code', client_id: env.TESLA_CLIENT_ID, client_secret: env.TESLA_CLIENT_SECRET, code, redirect_uri: redirect, audience: base,
});
export const refresh = (env, refreshToken) => token({ grant_type: 'refresh_token', client_id: env.TESLA_CLIENT_ID, refresh_token: refreshToken });

/** Eenmalig: maak het domein van deze server bekend bij Tesla. */
export async function registerDomain(env, base, domain) {
  const t = await token({ grant_type: 'client_credentials', client_id: env.TESLA_CLIENT_ID, client_secret: env.TESLA_CLIENT_SECRET, scope: SCOPES, audience: base });
  await call('Domein registreren', `${base}/api/1/partner_accounts`, {
    method: 'POST', headers: { authorization: `Bearer ${t.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify({ domain }),
  }, true);
}

/** Vraag Tesla bij welke regio dit account hoort. Lukt dat niet, dan is het de andere. */
export async function findRegion(api, access) {
  const { base } = api;
  try {
    const url = (await get(api, 'Regio opvragen', '/api/1/users/region', access)).response?.fleet_api_base_url?.replace(/\/+$/, '');
    if ([EU, NA].includes(url) && url !== base) return url; // nooit een onbekend adres: daar gaat het token naartoe
  } catch (e) { console.error(e.message); }
  return base === EU ? NA : EU;
}
export async function firstVin(api, access) {
  return (await get(api, 'Auto zoeken', '/api/1/vehicles', access)).response?.[0]?.vin ?? null;
}
export async function vehicleData(api, access, vin) {
  const endpoints = encodeURIComponent('charge_state;drive_state;location_data;vehicle_state');
  return (await get(api, 'Auto uitlezen', `/api/1/vehicles/${vin}/vehicle_data?endpoints=${endpoints}`, access)).response;
}
export async function chargingHistory(api, access, vin, from, to) {
  const all = [];
  for (let page = 1; page <= 10; page++) {
    const q = new URLSearchParams({ vin, startTime: new Date(from).toISOString(), endTime: new Date(to).toISOString(), pageNo: page, pageSize: 50 });
    const j = await get(api, 'Laadbeurten ophalen', `/api/1/dx/charging/history?${q}`, access);
    const list = j.data ?? j.response?.data ?? [];
    all.push(...list);
    if (list.length < 50) break;
  }
  return all;
}

// Gemeentegrenzen klaarzetten: per gemeente alle ringen [lon, lat, lon, lat, ...] en het omhullende vak
const { scale, translate } = BELGIUM;
const arcs = BELGIUM.arcs.map((a) => {
  let x = 0, y = 0;
  return Array.from({ length: a.length / 2 }, (_, i) => [(x += a[2 * i]) * scale[0] + translate[0], (y += a[2 * i + 1]) * scale[1] + translate[1]]);
});
const towns = BELGIUM.towns.map(([name, rings]) => {
  const points = rings.map((ring) => ring.flatMap((i) => (i < 0 ? arcs[~i].toReversed() : arcs[i])));
  const xs = points.flat().map((p) => p[0]), ys = points.flat().map((p) => p[1]);
  return { name, points, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
});

/** De Belgische gemeente waar dit punt in ligt, of null. */
function townAt(lat, lon) {
  for (const { name, points, box } of towns) {
    if (lon < box[0] || lat < box[1] || lon > box[2] || lat > box[3]) continue;
    let inside = false; // even-oneven, dus een gat (enclave) telt vanzelf niet mee
    for (const ring of points) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [x1, y1] = ring[i], [x2, y2] = ring[j];
        if ((y1 > lat) !== (y2 > lat) && lon < ((x2 - x1) * (lat - y1)) / (y2 - y1) + x1) inside = !inside;
      }
    }
    if (inside) return name;
  }
  return null;
}

/** Plaatsnaam: in België de gemeente, daarbuiten het dichtstbijzijnde centrum. */
export function nearestPlace(lat, lon) {
  if (lat == null || lon == null) return null;
  const town = townAt(lat, lon);
  if (town) return town;
  const kx = Math.cos((lat * Math.PI) / 180) * 111.3;
  let best = null, bd = 20 ** 2; // verder dan 20 km: liever niets
  for (const p of PLACES) {
    const d = ((p[1] - lat) * 111.3) ** 2 + ((p[2] - lon) * kx) ** 2;
    if (d < bd) { bd = d; best = p[0]; }
  }
  return best;
}

/** Tesla-antwoord naar een meting voor de tracker. Coördinaten worden meteen een plaatsnaam en niet bewaard. */
export function toReading(v, at) {
  const c = v.charge_state ?? {}, d = v.drive_state ?? {}, s = v.vehicle_state ?? {};
  if (s.odometer == null || c.battery_level == null) return null;
  return {
    at, km: s.odometer * KM, soc: c.battery_level, range: c.battery_range ?? null,
    parked: d.shift_state == null || d.shift_state === 'P',
    present: Boolean(s.is_user_present),
    plugged: ['Charging', 'Complete'].includes(c.charging_state), fast: c.charging_state === 'Charging' && Boolean(c.fast_charger_present),
    added: c.charge_energy_added ?? 0,
    place: nearestPlace(d.latitude, d.longitude),
  };
}

/** Eén Supercharger-beurt. LET OP: Tesla documenteert dit formaat niet; controleren met /raw. */
export function toCharge(x) {
  const at = Date.parse(x.chargeStartDateTime);
  const fees = x.fees ?? [];
  const kwh = fees.filter((f) => String(f.uom).toLowerCase() === 'kwh')
    .reduce((n, f) => n + (f.usageBase || ['usageTier1', 'usageTier2', 'usageTier3', 'usageTier4'].reduce((m, k) => m + (f[k] || 0), 0)), 0);
  if (!Number.isFinite(at) || !(kwh > 0)) return null;
  const billed = fees.filter((f) => f.totalDue != null);
  return {
    id: String(x.sessionId ?? x.chargeSessionId ?? at), at, until: Date.parse(x.chargeStopDateTime) || at, kwh,
    cost: billed.length ? billed.reduce((n, f) => n + f.totalDue, 0) : null,
    currency: billed[0]?.currencyCode ?? null, place: x.siteLocationName ?? null,
  };
}
