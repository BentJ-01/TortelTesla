// Kleine server voor de laadkosten-app: ontvangt telefoonsignalen, volgt ritten en deelt de gegevens.
// Eén Durable Object bewaart alles en heeft een wekker die bepaalt wanneer er gemeten wordt.
import { DurableObject } from 'cloudflare:workers';
import { upgrade, signal, step, unreachable, nextMinutes } from './tracker.js';
import * as tesla from './tesla.js';

const DAY = 86400000;
const RESERVE = 150; // aanvragen per maand die we overhouden voor laadbeurten en koppelen
const KEY_PATH = '/.well-known/appspecific/com.tesla.3p.public-key.pem';

// Vóór 2 januari 2027 kreeg een plek de naam van het dichtstbijzijnde centrum, in Brussel in het Frans.
// Grote delen van Schaarbeek heetten toen zo; nieuwe ritten krijgen deze Franse namen nooit meer.
const OLD_NAMES = { Schaerbeek: 'Schaarbeek', 'Saint-Josse-ten-Noode': 'Schaarbeek' };

const PREVIEW = /bot|whatsapp|facebookexternalhit|preview/i; // chat-apps openen een link zelf voor een voorbeeld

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

    // Persoonlijke link voor Hannahs iPhone: kan alleen melden dat zij instapt, niets lezen of wijzigen.
    const ring = ['GET', 'POST'].includes(req.method) && url.pathname.match(/^\/start\/(\w{32})$/);
    if (ring) {
      if (PREVIEW.test(req.headers.get('user-agent') ?? '')) return page('Deze link hoort in de app Opdrachten op de iPhone.');
      return await car.ring(ring[1]) ? page('Gelukt. Als de auto nu vertrekt, staat de rit op naam van Hannah.') : page('Deze link klopt niet. Kopieer hem opnieuw in de app.', 404);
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
  cfg: (k, v) => ['cap', 'home', 'homes'].includes(k) && typeof v === 'string' && v.length < (k === 'homes' ? 200 : 10), // homes = thuisplaatsen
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
    ctx.blockConcurrencyWhile(async () => { if (this.linked() && await ctx.storage.getAlarm() == null) await ctx.storage.setAlarm(Date.now() + 1000); });
  }
  linked() { return Boolean(this.get('tokens') && this.get('vin')); }
  state() { return upgrade(this.get('state')); }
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
  // --- Budget: Tesla rekent per aanvraag, met $10 korting per maand ---
  budget(now = new Date()) {
    const month = now.toISOString().slice(0, 7);
    const used = this.get('polls');
    const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
    const n = used?.month === month ? used.n : 0;
    return { month, n, max: Number(this.env.MAX_REQUESTS_PER_MONTH), next, days: (next - now) / DAY };
  }
  api() {
    return { base: this.base(), spend: () => {
      const { month, n, max } = this.budget();
      if (n >= max) throw new Error('Het gratis maandbudget bij Tesla is op. Volgende maand gaat het vanzelf verder; gereden kilometers worden dan bijgeteld.');
      this.put('polls', { month, n: n + 1 });
    } };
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
        try { vin = await tesla.firstVin(this.api(), access); } catch (e) {
          if (e.status !== 421) throw e;
          this.put('base', await tesla.findRegion(this.api(), access)); // blijft bewaard voor een volgende poging
          await this.register(new URL(redirect).hostname);
          vin = await tesla.firstVin(this.api(), access);
        }
        if (!vin) throw new Error('Geen auto gevonden op dit Tesla-account.');
        this.put('vin', vin);
        await this.ctx.storage.setAlarm(Date.now());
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
      this.put('phones', { ...this.get('phones'), [driver]: Date.now() });
      this.put('state', signal(this.state(), driver, Date.now()));
      this.put('tries', 0);
      await this.ctx.storage.setAlarm(Date.now()); // antwoord de telefoon meteen, meet daarna
    });
  }
  startCode() {
    if (!this.get('startCode')) this.put('startCode', crypto.randomUUID().replaceAll('-', ''));
    return this.get('startCode');
  }
  async ring(code) {
    if (!await sameKey(code, this.startCode())) return false;
    await this.start('Hannah');
    return true;
  }
  alarm() {
    return this.serial(async () => {
      if (!this.linked()) return;
      let minutes = 60;
      try { minutes = await this.poll(); }
      catch (e) { console.error(e); this.put('error', this.explain(e)); }
      const unit = Number(this.env.MINUTE_MS) || 60000;
      await this.ctx.storage.setAlarm(Date.now() + Math.round(minutes * unit)); // er staat altijd een volgende klaar
    });
  }

  /** Eén meting. Geeft terug hoeveel minuten er tot de volgende mogen zitten. */
  async poll() {
    const { n, max, next } = this.budget();
    if (n >= max - RESERVE) { // wat overblijft is voor de laadbeurten
      this.put('error', 'Het gratis maandbudget bij Tesla is op. Volgende maand gaat het vanzelf verder; gereden kilometers worden dan bijgeteld.');
      return (next - Date.now()) / 60000 + 5;
    }
    let reading = null, failed = null;
    try { reading = tesla.toReading(await tesla.vehicleData(this.api(), await this.access(), this.get('vin')), Date.now()); }
    catch (e) { failed = e; }

    const now = Date.now(), opts = { cap: this.capacity() };
    const asleep = failed?.status === 408; // slaapt of geen bereik; dat is normaal
    const out = reading ? step(this.state(), reading, opts) : asleep ? unreachable(this.state(), now, opts) : { state: this.state(), trips: [] };
    this.ctx.storage.transactionSync(() => {
      for (const t of out.trips) this.addTrip(t);
      this.put('state', out.state);
      const { last } = out.state;
      if (last?.place) this.sql.exec('UPDATE trips SET to_place = ? WHERE end_at = ? AND to_place IS NOT ?', last.place, last.at, last.place);
      this.put('tries', reading ? 0 : this.get('tries', 0) + 1);
      if (reading) this.put('seen', now);
      if (reading || asleep) this.put('error', null);
      else if (failed) { this.put('error', this.explain(failed)); console.error(failed.message); }
    });
    if (failed && !asleep && this.get('tries') > 3) return 60; // koppeling stuk: niet blijven proberen
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Brussels' }).format(now));
    const b = this.budget();
    return nextMinutes(out.state, { now, hour, reading, tries: this.get('tries'), left: b.max - RESERVE - b.n, days: b.days });
  }
  addTrip(t) {
    let { kwh } = t;
    if (t.drain > 0) { // verlies tijdens stilstand, vóór het laden: nog aan de oude prijs
      const prev = this.sql.exec('SELECT MAX(at) AS at FROM trips WHERE at < ?', t.at).one().at;
      if (prev) this.sql.exec('UPDATE trips SET kwh = kwh + ? WHERE at = ?', t.drain, prev); else kwh += t.drain;
    }
    const c = t.charge;
    if (c) this.sql.exec('INSERT OR REPLACE INTO detected (at, since, kwh, place) VALUES (?,?,?,?)', c.at, c.since, c.kwh, c.place);
    this.sql.exec('INSERT OR REPLACE INTO trips VALUES (?,?,?,?,?,?,?,?)', t.at, t.endAt, t.driver, t.km, kwh, t.estimated ? 1 : 0, t.from, t.to);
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
      this.sql.exec('UPDATE detected SET kwh = kwh * ?', cap / old);
      this.put('capUsed', cap);
    });
  }

  // --- Supercharger-beurten ---
  sync() {
    return this.serial(async () => {
      if (!this.linked()) return { error: 'De auto is nog niet gekoppeld.' };
      try {
        const list = await tesla.chargingHistory(this.api(), await this.access(), this.get('vin'), Date.now() - 60 * DAY, Date.now());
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
    const name = (p) => OLD_NAMES[p] ?? p;
    const back = from - 45 * DAY; // een rit begin van de maand gebruikt de vorige laadprijs
    const drives = this.sql.exec('SELECT * FROM trips WHERE at >= ? AND at < ? ORDER BY at', from, to).toArray()
      .map((t) => ({ at: t.at, endAt: t.end_at, driver: t.driver, km: t.km, energyKwh: t.kwh, from: name(t.from_place), to: name(t.to_place) }));
    const paid = this.sql.exec('SELECT * FROM superchargers WHERE until >= ? AND at < ? ORDER BY at', back, to + DAY).toArray();
    const detected = this.sql.exec('SELECT * FROM detected WHERE at >= ? AND at < ?', back, to + DAY).toArray();
    const other = [];
    for (const d of detected) {
      // Dezelfde beurt op de factuur van Tesla? Dan telt de energie die echt in de batterij kwam,
      // zodat het volledige bedrag (ook laadverlies) over de ritten verdeeld wordt.
      const match = paid.filter((p) => !p.battery && p.until >= d.since - 600000 && p.at <= d.at + 600000);
      const billed = match.reduce((n, p) => n + p.kwh, 0);
      if (!match.length) { other.push(d); continue; }
      const factor = d.kwh / billed;
      for (const p of match) p.battery = p.kwh * (factor > 0.7 && factor < 1.2 ? factor : 1);
      if (factor >= 1.2) other.push({ ...d, kwh: d.kwh - billed }); // ook nog ergens anders geladen
    }
    const charges = [
      ...paid.map((p) => ({ at: p.at, energyKwh: p.battery ?? p.kwh, billedKwh: p.kwh, cost: p.cost, place: p.place, supercharger: true })),
      ...other.map((d) => ({ at: d.at, energyKwh: d.kwh, cost: null, place: name(d.place), supercharger: false })),
    ].filter((c) => c.at >= back && c.at < to).sort((a, b) => a.at - b.at);
    // De rit vóór deze periode: wie de auto toen ergens liet staan, had hem bij het begin nog
    const b = this.sql.exec('SELECT * FROM trips WHERE at < ? ORDER BY at DESC LIMIT 1', from).toArray()[0];
    const before = b ? { at: b.at, endAt: b.end_at, km: b.km, driver: b.driver, to: name(b.to_place) } : null;
    return {
      drives, charges, before,
      prefs: Object.fromEntries(Object.keys(PREFS).map((k) => [k, this.prefs(k)])),
      status: { linked: this.linked(), tracking: Boolean(this.state().trip), seen: this.get('seen'), synced: this.get('synced'), error: this.get('error'), polls: this.get('polls'), startCode: this.startCode(), phones: this.get('phones') },
    };
  }
  /** Om veldnamen te controleren: zonder VIN, locatie of namen. */
  raw() {
    return this.serial(async () => {
      const out = {};
      try {
        const access = await this.access();
        try {
          const v = await tesla.vehicleData(this.api(), access, this.get('vin'));
          const pick = (o, ks) => Object.fromEntries(ks.map((k) => [k, o?.[k] ?? null]));
          out.car = {
            ...pick(v.charge_state, ['battery_level', 'battery_range', 'charging_state', 'charge_energy_added', 'fast_charger_present']),
            ...pick(v.vehicle_state, ['odometer', 'is_user_present', 'car_version']),
            shift_state: v.drive_state?.shift_state ?? null, has_location: v.drive_state?.latitude != null,
          };
        } catch (e) { out.car = e.status === 408 ? 'De auto slaapt.' : this.explain(e); }
        const [c] = await tesla.chargingHistory(this.api(), access, this.get('vin'), Date.now() - 365 * DAY, Date.now());
        out.charge = c ? { fields: Object.keys(c), start: c.chargeStartDateTime, stop: c.chargeStopDateTime, fees: c.fees?.map(({ feeType, currencyCode, pricingType, rateBase, usageBase, usageTier1, usageTier2, totalDue, uom, status }) => ({ feeType, currencyCode, pricingType, rateBase, usageBase, usageTier1, usageTier2, totalDue, uom, status })) } : 'Geen laadbeurten gevonden.';
      } catch (e) { out.error = this.explain(e); }
      return out;
    });
  }
}
