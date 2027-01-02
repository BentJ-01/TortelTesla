// Draait de echte Worker in workerd, met een nagebootste Tesla.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, Response, convertV4MiniflareOptions } from 'miniflare';

const BENT = 'b'.repeat(32), HANNAH = 'h'.repeat(32), SITE = 'https://bentj-01.github.io';
const car = { odo: 1000, soc: 80, shift: null, asleep: false, present: false };
let deny = null;
const NA = 'fleet-api.prd.na.vn.cloud.tesla.com';
const seen = { refresh: 0, registered: [], bodies: [] };
let history = [];
let mf, options;

async function fakeTesla(req) {
  const u = new URL(req.url);
  if (u.pathname.endsWith('/token')) {
    const b = new URLSearchParams(await req.text());
    if (deny) return Response.json({ error: 'invalid_client', error_description: deny }, { status: 401 });
    if (b.get('grant_type') === 'refresh_token') seen.refresh++;
    if (b.get('code') === 'fout') return new Response('{}', { status: 400 });
    return Response.json({ access_token: 'toegang', refresh_token: `r${seen.refresh}`, expires_in: 301 }); // verloopt na 1 s
  }
  if (req.headers.get('authorization') !== 'Bearer toegang') return new Response('{}', { status: 401 });
  if (u.pathname === '/api/1/partner_accounts') { seen.registered.push(`${u.hostname} ${(await req.json()).domain}`); return Response.json({}); }
  if (u.pathname === '/api/1/users/region') return Response.json({ response: { region: 'na', fleet_api_base_url: `https://${NA}` } });
  if (u.hostname !== NA) return new Response('{}', { status: 421 }); // dit account hoort bij Noord-Amerika
  if (u.pathname === '/api/1/vehicles') return Response.json({ response: [{ vin: 'GEHEIMVIN' }] });
  if (u.pathname.endsWith('/vehicle_data')) {
    if (car.asleep) return new Response('{}', { status: 408 });
    return Response.json({ response: {
      charge_state: { battery_level: car.soc, battery_range: car.soc * 3, charging_state: 'Disconnected', charge_energy_added: 0 },
      drive_state: { shift_state: car.shift, latitude: car.at?.[0] ?? 51.309, longitude: car.at?.[1] ?? 4.89 },
      vehicle_state: { odometer: car.odo / 1.609344, is_user_present: car.present } } });
  }
  if (u.pathname === '/api/1/dx/charging/history') return Response.json({ data: history });
  return new Response('{}', { status: 404 });
}
const api = (method, path, { key = BENT, body } = {}) => mf.dispatchFetch('https://laadkosten.test' + path, { method, headers: key ? { authorization: `Bearer ${key}` } : {}, body: body && JSON.stringify(body) });
const data = async () => (await api('GET', `/data?from=${Date.now() - 864e5}&to=${Date.now() + 864e5}`)).json();
async function until(fn) {
  for (let i = 0; i < 60; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 200)); }
  assert.fail('duurde te lang');
}

before(async () => {
  const out = await build({ entryPoints: [fileURLToPath(new URL('../src/index.js', import.meta.url))], bundle: true, format: 'esm', write: false, external: ['cloudflare:workers'] });
  options = {
    modules: true, script: out.outputFiles[0].text, compatibilityDate: '2026-10-01',
    durableObjects: { CAR: { className: 'Car', useSQLite: true } },
    bindings: { APP_ORIGIN: SITE, MINUTE_MS: '60', MAX_REQUESTS_PER_MONTH: '4000', KEY_BENT: BENT, KEY_HANNAH: HANNAH, TESLA_CLIENT_ID: 'id', TESLA_CLIENT_SECRET: 'geheim' },
    outboundService: fakeTesla,
  };
  mf = new Miniflare(convertV4MiniflareOptions(options));
  await mf.ready;
});
after(() => mf?.dispose());

test('zonder juiste sleutel kom je nergens', async () => {
  for (const [m, p] of [['GET', '/data?from=1&to=2'], ['POST', '/start'], ['GET', '/raw'], ['POST', '/sync'], ['PUT', '/pref'], ['POST', '/tesla/connect']]) {
    assert.equal((await api(m, p, { key: null })).status, 401);
    assert.equal((await api(m, p, { key: 'x'.repeat(32) })).status, 401);
  }
});

test('CORS laat de app toe, en alleen die', async () => {
  const r = await api('OPTIONS', '/data', { key: null });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), SITE);
});

test('publieke sleutel is geldig en blijft dezelfde', async () => {
  const path = '/.well-known/appspecific/com.tesla.3p.public-key.pem';
  const a = await (await api('GET', path, { key: null })).text();
  const { createPublicKey } = await import('node:crypto');
  assert.equal(createPublicKey(a).asymmetricKeyDetails.namedCurve, 'prime256v1');
  assert.equal(await (await api('GET', path, { key: null })).text(), a);
});

test('koppelen geweigerd: de app toont de reden van Tesla', async () => {
  deny = 'Client <b>onbekend</b>';
  const r = await api('POST', '/tesla/connect');
  assert.equal(r.status, 502);
  assert.equal((await r.json()).error, 'Aanmelden: Tesla antwoordde met fout 401 (Client <b>onbekend</b>).');
  deny = null;
  const { url } = await (await api('POST', '/tesla/connect')).json();
  deny = 'Code <b>fout</b>';
  const cb = await api('GET', `/tesla/callback?state=${new URL(url).searchParams.get('state')}&code=x`, { key: null });
  deny = null;
  assert.equal(cb.status, 400);
  const html = await cb.text();
  assert.match(html, /fout 401/); assert.doesNotMatch(html, /<b>/);
});

test('koppelen: domein geregistreerd, state gecontroleerd', async () => {
  const { url } = await (await api('POST', '/tesla/connect')).json();
  const u = new URL(url);
  assert.equal(u.searchParams.get('redirect_uri'), 'https://laadkosten.test/tesla/callback');
  assert.equal((await api('GET', '/tesla/callback?state=fout&code=x', { key: null })).status, 400);
  assert.equal((await data()).status.linked, false);
  const cb = `/tesla/callback?state=${u.searchParams.get('state')}&code=x`;
  assert.equal((await api('GET', cb, { key: null })).status, 200);
  assert.equal((await api('GET', cb, { key: null })).status, 400); // maar één keer bruikbaar
  assert.equal((await data()).status.linked, true);
  // eerst Europa, na fout 421 de juiste regio
  assert.deepEqual(seen.registered, ['fleet-api.prd.eu.vn.cloud.tesla.com laadkosten.test', `${NA} laadkosten.test`]);
});

test('volgt de auto vanzelf; signaal van Hannah bepaalt de bestuurder', async () => {
  await until(async () => (await data()).status.seen); // begint zonder signaal, meteen na het koppelen
  Object.assign(car, { odo: 1005, soc: 78 });
  let d = await until(async () => { const x = await data(); return x.drives.length && x; });
  assert.equal(d.drives[0].driver, 'Bent');
  assert.ok(Math.abs(d.drives[0].km - 5) < 0.01);

  car.asleep = true;
  assert.deepEqual(await (await api('POST', '/start', { key: HANNAH })).json(), { ok: true, driver: 'Hannah' });
  await new Promise((r) => setTimeout(r, 100));
  Object.assign(car, { asleep: false, shift: 'D', present: true });
  await until(async () => (await data()).status.tracking);
  Object.assign(car, { odo: 1017, soc: 75, shift: 'P', present: false });
  d = await until(async () => { const x = await data(); return x.drives.length === 2 && x; });
  assert.equal(d.drives[1].driver, 'Hannah');
  assert.ok(Math.abs(d.drives[1].km - 12) < 0.01);
  assert.ok(Math.abs(d.drives[1].energyKwh - 1.86) < 0.01);
  assert.equal(d.drives[1].to, 'Vosselaar');
  assert.equal(typeof d.drives[1].endAt, 'number');
  assert.equal(d.before, null);
  const later = await (await api('GET', `/data?from=${d.drives[1].at}&to=${Date.now() + 1e9}`)).json();
  assert.deepEqual([later.before.at, later.before.driver, later.before.to], [d.drives[0].at, 'Bent', 'Vosselaar']);
  assert.equal(d.status.tracking, false);
  assert.equal(d.status.error, null);
  assert.ok(seen.refresh > 0);
  assert.ok(d.status.polls.n > 3);

  // Zelfde plek, maar de naam was fout: de laatste rit wordt verbeterd, de vorige niet
  for (const [at, name] of [[[51.0543, 3.7174], 'Gent'], [null, 'Vosselaar']]) {
    car.at = at;
    const x = await until(async () => { const y = await data(); return y.drives[1].to === name && y; });
    assert.equal(x.drives.length, 2);
    assert.equal(x.drives[0].to, 'Vosselaar');
  }
});

test('link voor Hannahs iPhone: meldt alleen dat zij instapt', async () => {
  const before = (await data()).status;
  assert.match(before.startCode, /^\w{32}$/);
  const open = (code, init) => mf.dispatchFetch(`https://laadkosten.test/start/${code}`, init);
  assert.equal((await open('0'.repeat(32))).status, 404);
  assert.equal((await open('kort')).status, 401);
  assert.equal((await open(before.startCode, { headers: { 'user-agent': 'WhatsApp/2.26' } })).status, 200); // voorbeeld in een chat
  assert.deepEqual((await data()).status.phones, before.phones);

  const at = Date.now();
  for (const method of ['GET', 'POST']) assert.equal((await open(before.startCode, { method, headers: { 'user-agent': 'BackgroundShortcutRunner/3000 CFNetwork/3800 Darwin/26' } })).status, 200);
  const { status } = await data();
  assert.ok(status.phones.Hannah >= at);
  assert.equal(status.startCode, before.startCode);
  assert.equal((await api('GET', '/data?from=1&to=2', { key: before.startCode })).status, 401); // geen toegang tot gegevens

  const km = car.odo;
  Object.assign(car, { shift: 'D', present: true });
  await until(async () => (await data()).status.tracking);
  Object.assign(car, { odo: km + 8, shift: 'P', present: false });
  const d = await until(async () => { const x = await data(); return !x.status.tracking && x.drives.at(-1).km > 7.9 && x.drives.at(-1).km < 8.1 && x; });
  assert.equal(d.drives.at(-1).driver, 'Hannah');
});

test('Supercharger-beurten ophalen, zonder dubbels', async () => {
  const at = Date.now() - 36e5;
  history = [{ sessionId: 7, chargeStartDateTime: new Date(at).toISOString(), chargeStopDateTime: new Date(at + 18e5).toISOString(), siteLocationName: 'Antwerpen', fees: [{ feeType: 'CHARGING', uom: 'kwh', usageBase: 40, totalDue: 18, currencyCode: 'EUR' }, { feeType: 'PARKING', uom: 'min', usageBase: 0, totalDue: 0 }] }, { fees: null }];
  assert.deepEqual(await (await api('POST', '/sync')).json(), { found: 2, saved: 1 });
  await api('POST', '/sync');
  const { charges } = await data();
  assert.equal(charges.length, 1);
  assert.deepEqual([charges[0].energyKwh, charges[0].cost], [40, 18]);
});

test('Supercharger herkend aan de batterij: volledig bedrag over de geladen batterij, niet dubbel', async () => {
  history = [];
  Object.assign(car, { soc: 90, odo: 1017 });
  await new Promise((r) => setTimeout(r, 1800)); // meting tijdens stilstand
  const at = Date.now() - 500;
  history = [{ sessionId: 8, chargeStartDateTime: new Date(at).toISOString(), chargeStopDateTime: new Date(at).toISOString(), fees: [{ uom: 'kwh', usageBase: 10, totalDue: 5, currencyCode: 'EUR' }] }];
  await api('POST', '/sync');
  Object.assign(car, { soc: 88, odo: 1025 });
  const d = await until(async () => { const x = await data(); return x.drives.length === 3 && x; });
  const c = d.charges.find((x) => x.cost === 5);
  assert.equal(d.charges.filter((x) => !x.supercharger).length, 0);
  assert.equal(c.billedKwh, 10);
  assert.ok(Math.abs(c.energyKwh - 0.15 * 62) < 1.5, String(c.energyKwh)); // wat in de batterij kwam
});

test('aanpassingen zijn gedeeld en worden gecontroleerd', async () => {
  const put = (kind, key, value, key2 = BENT) => api('PUT', '/pref', { key: key2, body: { kind, key, value } });
  assert.equal((await put('overrides', '123', 'Samen')).status, 200);
  assert.equal((await put('extraCharges', '456', { kwh: 41, cost: 18.5 }, HANNAH)).status, 200);
  assert.deepEqual((await data()).prefs, { overrides: { 123: 'Samen' }, freeCharges: {}, chargeCosts: {}, extraCharges: { 456: { kwh: 41, cost: 18.5 } }, cfg: {} });
  assert.equal((await put('overrides', '123', null)).status, 200);
  assert.deepEqual((await data()).prefs.overrides, {});
  for (const bad of [['overrides', '1', 'Piet'], ['chargeCosts', '1', -5], ['chargeCosts', '1', '5'], ['extraCharges', '1', { kwh: 0, cost: 5 }], ['extraCharges', '1', { cost: 5 }], ['constructor', '1', 'x'], ['tokens', 'a', 'b'], [undefined, undefined, undefined]]) assert.equal((await put(...bad)).status, 400);
});

test('andere accucapaciteit: ritten worden herrekend', async () => {
  const kwh = async () => (await data()).drives[1].energyKwh;
  await api('PUT', '/pref', { body: { kind: 'cfg', key: 'cap', value: '60,5' } });
  assert.ok(Math.abs(await kwh() - 1.815) < 0.001);
  await api('PUT', '/pref', { body: { kind: 'cfg', key: 'cap', value: null } });
  assert.equal((await api('PUT', '/pref', { body: { kind: 'cfg', key: 'homes', value: 'Gent, Oostende' } })).status, 200);
  assert.equal((await data()).prefs.cfg.homes, 'Gent, Oostende');
  await api('PUT', '/pref', { body: { kind: 'cfg', key: 'homes', value: null } });
  assert.ok(Math.abs(await kwh() - 1.86) < 0.001);
});

test('ruwe data verklapt geen VIN of locatie', async () => {
  const t = await (await api('GET', '/raw')).text();
  assert.match(t, /battery_level/);
  assert.doesNotMatch(t, /GEHEIMVIN|51\.309|Antwerpen|toegang/);
});

test('budget op: geen enkele aanvraag meer naar Tesla', async () => {
  const mf2 = new Miniflare(convertV4MiniflareOptions({ ...options, bindings: { ...options.bindings, MAX_REQUESTS_PER_MONTH: '152' } }));
  try {
    const call = async (method, path) => (await mf2.dispatchFetch('https://laadkosten.test' + path, { method, headers: { authorization: `Bearer ${BENT}` } }));
    const { url } = await (await call('POST', '/tesla/connect')).json();
    await call('GET', `/tesla/callback?state=${new URL(url).searchParams.get('state')}&code=x`);
    await new Promise((r) => setTimeout(r, 1500));
    const st = async () => (await (await call('GET', '/data?from=1&to=2')).json()).status;
    const a = await st();
    assert.match(a.error, /budget/);
    await call('POST', '/start');
    await new Promise((r) => setTimeout(r, 800));
    assert.ok((await st()).polls.n <= 152);
  } finally { await mf2.dispose(); }
});
