// Kleine server voor de laadkosten-app: ontvangt telefoonsignalen, volgt ritten en deelt de gegevens.
// Eén Durable Object bewaart alles en heeft een wekker, dus er wordt alleen gemeten rond een rit.
import { DurableObject } from 'cloudflare:workers';
import { emptyState, signal, step, unreachable, active } from './tracker.js';
import * as tesla from './tesla.js';

const DAY = 86400000;
const KEY_PATH = '/.well-known/appspecific/com.tesla.3p.public-key.pem';

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const page = (text, status = 200) => new Response(
  `<!DOCTYPE html><html lang="nl"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>TortelTesla</title><body style="font:18px system-ui;max-width:28em;margin:20vh auto;padding:0 20px"><p>${text}</p>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

const escapeHtml = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function sameKey(a, b) {
  const h = (x) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(x));
  return crypto.subtle.timingSafeEqual(await h(a), await h(b));
}
async function whoIs(req, env) {
  const key = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim();
  if (!key) return null;
  for (const [name, k] of [['Bent', env.KEY_BENT], ['Hannah', env.KEY_HANNAH]]) if (k?.length >= 20 && await sameKey(key, k)) return name;
  return null;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const car = env.CAR.getByName('car');
    if (req.method === 'GET' && url.pathname === KEY_PATH) return new Response(await car.publicKey(), { headers: { 'content-type': 'application/x-pem-file' } });
    if (req.method === 'GET' && url.pathname === '/tesla/callback') {
      const error = await car.finishLogin(url.searchParams.get('state'), url.searchParams.get('code'), `${url.origin}/tesla/callback`);
      return error ? page(`Koppelen is niet gelukt. ${escapeHtml(error)} Start opnieuw vanuit de app.`, 400) : page('Gelukt, de auto is gekoppeld. Je mag dit venster sluiten.');
    }

    const cors = { 'access-control-allow-origin': env.APP_ORIGIN, 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, PUT', 'access-control-max-age': '86400', vary: 'origin' };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let res;
    const who = await whoIs(req, env);
    if (!who) res = json({ error: 'Onbekende sleutel.' }, 401);
    else {
      try { res = await this.route(req, url, car, who); }
      catch (e) { console.error(e); res = json({ error: 'Er ging iets mis op de server.' }, 500); }
    }
    res = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  },

  async route(req, url, car, who) {
    const is = (method, path) => req.method === method && url.pathname === path;
    if (is('POST', '/start')) { await car.start(who); return json({ ok: true, driver: who }); }
    if (is('GET', '/data')) {
      const from = Number(url.searchParams.get('from')), to = Number(url.searchParams.get('to'));
      if (!(from > 0 && to > from)) return json({ error: 'Ongeldige periode.' }, 400);
      return json(await car.read(from, to));
    }
    if (is('PUT', '/pref')) {
      const b = await req.json().catch(() => null);
      return (await car.setPref(b?.kind, b?.key, b?.value)) ? json({ ok: true }) : json({ error: 'Ongeldige instelling.' }, 400);
    }
    if (is('POST', '/tesla/connect')) return result(await car.beginLogin(url.origin));
    if (is('POST', '/sync')) return result(await car.sync());
    if (is('GET', '/raw')) return result(await car.raw());
    return json({ error: 'Niet gevonden.' }, 404);
  },

  async scheduled(_event, env) { await env.CAR.getByName('car').sync(); },
};
const result = (r) => json(r, r.error ? 502 : 200);

const amount = (v) => Number.isFinite(v) && v >= 0 && v < 1000;
const PREFS = {
  overrides: (k, v) => /^\d{1,15}$/.test(k) && ['Bent', 'Hannah', 'Samen'].includes(v),
  freeCharges: (k, v) => /^\d{1,15}$/.test(k) && v === true,
  chargeCosts: (k, v) => /^\d{1,15}$/.test(k) && amount(v), // betaald bij een lader die Tesla niet kent
  extraCharges: (k, v) => /^\d{1,15}$/.test(k) && amount(v?.kwh) && v.kwh > 0 && amount(v.cost) && Object.keys(v).length === 2,
  cfg: (k, v) => ['cap', 'home'].includes(k) && typeof v === 'string' && v.length < 10,
};

export class Car extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.queue = Promise.resolve();
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS trips (at INTEGER PRIMARY KEY, end_at INTEGER, driver TEXT, km REAL, kwh REAL, estimated INTEGER, from_place TEXT, to_place TEXT);
      CREATE TABLE IF NOT EXISTS detected (at INTEGER PRIMARY KEY, since INTEGER, kwh REAL);
      CREATE TABLE IF NOT EXISTS superchargers (id TEXT PRIMARY KEY, at INTEGER, until INTEGER, kwh REAL, cost REAL, currency TEXT, place TEXT);
      CREATE TABLE IF NOT EXISTS prefs (kind TEXT, k TEXT, v TEXT, PRIMARY KEY (kind, k));`);
    if (!this.sql.exec("SELECT 1 FROM pragma_table_info('detected') WHERE name = 'place'").toArray().length) this.sql.exec('ALTER TABLE detected ADD COLUMN place TEXT');
    this.rescale();
  }
  get(k, d = null) { const r = this.sql.exec('SELECT v FROM kv WHERE k = ?', k).toArray()[0]; return r ? JSON.parse(r.v) : d; }
  put(k, v) { this.sql.exec('INSERT OR REPLACE INTO kv VALUES (?, ?)', k, JSON.stringify(v)); }
  /** Eén ding tegelijk: een Tesla-refreshtoken is maar één keer bruikbaar. */
  serial(fn) { const p = this.queue.then(fn); this.queue = p.catch(() => {}); return p; }

  // --- Koppelen met Tesla ---
  async publicKey() {
    if (!this.get('publicKey')) {
      // Tesla eist een publieke sleutel op dit domein. De private helft dient om commando's te
      // ondertekenen; die sturen we nooit, dus ze wordt niet bewaard.
      const { publicKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
      const b64 = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('spki', publicKey))));
      if (!this.get('publicKey')) this.put('publicKey', `-----BEGIN PUBLIC KEY-----\n${b64.match(/.{1,64}/g).join('\n')}\n-----END PUBLIC KEY-----\n`);
    }
    return this.get('publicKey');
  }
  base() { return this.get('base', tesla.EU); }
  /** Tesla wil het domein in elke gebruikte regio apart geregistreerd zien. */
  async register(domain) {
    const id = `${this.base()} ${domain}`;
    if (this.get('registered') === id) return;
    await this.publicKey();
    await tesla.registerDomain(this.env, this.base(), domain);
    this.put('registered', id);
  }
  async beginLogin(origin) {
    if (!this.env.TESLA_CLIENT_ID || !this.env.TESLA_CLIENT_SECRET) return { error: 'De Tesla-gegevens ontbreken nog op de server.' };
    try {
      const domain = new URL(origin).hostname;
      await this.register(domain);
    } catch (e) { return { error: this.explain(e, true) }; }
    const state = crypto.randomUUID();
    this.put('login', { state, until: Date.now() + 15 * 60000 });
    return { url: tesla.authorizeUrl(this.env, `${origin}/tesla/callback`, state) };
  }
  /** Geeft null terug als het lukt, anders de reden. */
  finishLogin(state, code, redirect) {
    return this.serial(async () => {
      const login = this.get('login');
      if (!login || !state || !code || state !== login.state || Date.now() > login.until) return 'De aanmelding is verlopen of al gebruikt.';
      this.put('login', null);
      try {
        this.saveTokens(await tesla.exchangeCode(this.env, this.base(), code, redirect));
        const access = await this.access();
        let vin;
        try { vin = await tesla.firstVin(this.base(), access); } catch (e) {
          if (e.status !== 421) throw e;
          this.put('base', await tesla.findRegion(this.base(), access)); // blijft bewaard voor een volgende poging
          await this.register(new URL(redirect).hostname);
          vin = await tesla.firstVin(this.base(), access);
        }
        if (!vin) throw new Error('Geen auto gevonden op dit Tesla-account.');
        this.put('vin', vin);
        this.put('error', null);
        return null;
      } catch (e) { return this.explain(e, true); }
    });
  }
  saveTokens(t) {
    const old = this.get('tokens');
    this.put('tokens', { access: t.access_token, refresh: t.refresh_token ?? old?.refresh, until: Date.now() + (t.expires_in - 300) * 1000 });
  }
  async access() {
    const t = this.get('tokens');
    if (!t) throw new Error('De auto is nog niet gekoppeld.');
    if (Date.now() >= t.until) this.saveTokens(await tesla.refresh(this.env, t.refresh));
    return this.get('tokens').access;
  }
  explain(e, linking = false) {
    if (e.status === 401 && !linking) return 'Tesla herkent de koppeling niet meer. Koppel de auto opnieuw.';
    if (e.name === 'TimeoutError' || e instanceof TypeError) return 'Tesla is niet bereikbaar.';
    return e.message;
  }

  // --- Ritten volgen ---
  start(driver) {
    return this.serial(async () => {
      this.put('state', signal(this.get('state', emptyState()), driver, Date.now()));
      this.put('tries', 0);
      await this.ctx.storage.setAlarm(Date.now()); // antwoord de telefoon meteen, meet daarna
    });
  }
  alarm() { return this.serial(() => this.poll()); }

  async poll() {
    let state = this.get('state', emptyState());
    if (!active(state)) return;
    const seconds = Number(this.env.POLL_SECONDS) || 300;
    const month = new Date().toISOString().slice(0, 7);
    const used = this.get('polls', { month, n: 0 });
    const n = used.month === month ? used.n : 0;
    if (n >= Number(this.env.MAX_POLLS_PER_MONTH)) { this.put('error', 'De maandlimiet voor metingen is bereikt.'); return; }

    let reading = null;
    let failed = null;
    try {
      const access = await this.access();
      if (!this.get('vin')) throw new Error('De auto is nog niet gekoppeld.');
      this.put('polls', { month, n: n + 1 });
      reading = tesla.toReading(await tesla.vehicleData(this.base(), access, this.get('vin')), Date.now());
    } catch (e) { failed = e; }

    let again;
    if (reading) {
      const out = step(state, reading, { cap: this.capacity() });
      state = out.state;
      this.ctx.storage.transactionSync(() => {
        for (const t of out.trips) this.sql.exec('INSERT OR REPLACE INTO trips VALUES (?,?,?,?,?,?,?,?)', t.at, t.endAt, t.driver, t.km, t.kwh, t.estimated ? 1 : 0, t.from, t.to);
        for (const c of out.charges) this.sql.exec('INSERT OR REPLACE INTO detected (at, since, kwh, place) VALUES (?,?,?,?)', c.at, c.since, c.kwh, c.place);
        this.put('state', state);
        this.put('error', null);
        this.put('seen', reading.at);
        this.put('tries', 0);
      });
      again = active(state) ? seconds : null;
    } else {
      const out = unreachable(state, Date.now());
      this.put('state', out.state);
      // 408 = auto slaapt of heeft geen bereik; dat is normaal
      if (failed && failed.status !== 408) { this.put('error', this.explain(failed)); console.error(failed.message); }
      const tries = this.get('tries', 0) + 1;
      this.put('tries', tries);
      again = out.retry ? (tries <= 3 ? Math.min(60, seconds) : seconds) : null;
    }
    if (again) await this.ctx.storage.setAlarm(Date.now() + again * 1000);
  }
  capacity() {
    const v = Number(String(this.prefs('cfg').cap ?? '').replace(',', '.'));
    return v > 0 ? v : 62; // zelfde standaard als de app (split.js)
  }
  /** Ritten zijn bewaard in kWh; reken ze om als de accucapaciteit verandert. */
  rescale() {
    const old = this.get('capUsed', 75), cap = this.capacity(); // 75 was de eerste standaard
    if (old === cap) return;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('UPDATE trips SET kwh = kwh * ? WHERE estimated = 0', cap / old);
      this.put('capUsed', cap);
    });
  }

  // --- Supercharger-beurten ---
  sync() {
    return this.serial(async () => {
      if (!this.get('tokens') || !this.get('vin')) return { error: 'De auto is nog niet gekoppeld.' };
      try {
        const list = await tesla.chargingHistory(this.base(), await this.access(), this.get('vin'), Date.now() - 60 * DAY, Date.now());
        const rows = list.map(tesla.toCharge).filter(Boolean);
        for (const c of rows) this.sql.exec('INSERT OR REPLACE INTO superchargers VALUES (?,?,?,?,?,?,?)', c.id, c.at, c.until, c.kwh, c.cost, c.currency, c.place);
        this.put('synced', Date.now());
        this.put('error', null);
        return { found: list.length, saved: rows.length };
      } catch (e) { const error = this.explain(e); this.put('error', error); return { error }; }
    });
  }

  // --- App ---
  prefs(kind) {
    return Object.fromEntries(this.sql.exec('SELECT k, v FROM prefs WHERE kind = ?', kind).toArray().map((r) => [r.k, JSON.parse(r.v)]));
  }
  async setPref(kind, key, value) {
    if (!Object.hasOwn(PREFS, kind) || typeof key !== 'string') return false;
    if (value === null) this.sql.exec('DELETE FROM prefs WHERE kind = ? AND k = ?', kind, key);
    else if (!PREFS[kind](key, value)) return false;
    else this.sql.exec('INSERT OR REPLACE INTO prefs VALUES (?,?,?)', kind, key, JSON.stringify(value));
    this.rescale();
    return true;
  }
  async read(from, to) {
    const back = from - 45 * DAY; // een rit begin van de maand gebruikt de vorige laadprijs
    const drives = this.sql.exec('SELECT * FROM trips WHERE at >= ? AND at < ? ORDER BY at', from, to).toArray()
      .map((t) => ({ at: t.at, driver: t.driver, km: t.km, energyKwh: t.kwh, from: t.from_place, to: t.to_place }));
    const paid = this.sql.exec('SELECT * FROM superchargers WHERE until >= ? AND at < ? ORDER BY at', back, to + DAY).toArray();
    const other = this.sql.exec('SELECT * FROM detected WHERE at >= ? AND at < ?', back, to).toArray()
      .filter((d) => !paid.some((p) => p.until >= d.since - 600000 && p.at <= d.at + 600000)); // zelfde beurt niet dubbel
    const charges = [
      ...paid.filter((p) => p.at >= back && p.at < to).map((p) => ({ at: p.at, energyKwh: p.kwh, cost: p.cost, place: p.place, supercharger: true })),
      ...other.map((d) => ({ at: d.at, energyKwh: d.kwh, cost: null, place: d.place, supercharger: false })),
    ].sort((a, b) => a.at - b.at);
    return {
      drives, charges,
      prefs: Object.fromEntries(Object.keys(PREFS).map((k) => [k, this.prefs(k)])),
      status: { linked: Boolean(this.get('tokens') && this.get('vin')), tracking: active(this.get('state', emptyState())), seen: this.get('seen'), synced: this.get('synced'), error: this.get('error'), polls: this.get('polls') },
    };
  }
  /** Om veldnamen te controleren: zonder VIN, locatie of namen. */
  raw() {
    return this.serial(async () => {
      const out = {};
      try {
        const access = await this.access();
        try {
          const v = await tesla.vehicleData(this.base(), access, this.get('vin'));
          const pick = (o, ks) => Object.fromEntries(ks.map((k) => [k, o?.[k] ?? null]));
          out.car = {
            ...pick(v.charge_state, ['battery_level', 'battery_range', 'charging_state', 'charge_energy_added', 'fast_charger_present']),
            ...pick(v.vehicle_state, ['odometer', 'is_user_present', 'car_version']),
            shift_state: v.drive_state?.shift_state ?? null, has_location: v.drive_state?.latitude != null,
          };
        } catch (e) { out.car = e.status === 408 ? 'De auto slaapt.' : this.explain(e); }
        const [c] = await tesla.chargingHistory(this.base(), access, this.get('vin'), Date.now() - 365 * DAY, Date.now());
        out.charge = c ? { fields: Object.keys(c), start: c.chargeStartDateTime, stop: c.chargeStopDateTime, fees: c.fees?.map(({ feeType, currencyCode, pricingType, rateBase, usageBase, usageTier1, usageTier2, totalDue, uom, status }) => ({ feeType, currencyCode, pricingType, rateBase, usageBase, usageTier1, usageTier2, totalDue, uom, status })) } : 'Geen laadbeurten gevonden.';
      } catch (e) { out.error = this.explain(e); }
      return out;
    });
  }
}
