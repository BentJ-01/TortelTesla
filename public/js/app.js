import { splitCosts, usageDays, isHome, canonicalDriver, OWNER, PARTNER, SHARED, DEFAULT_CAPACITY_KWH } from './split.js';
import { fetchMonth, savePref, connectTesla, syncCharges, fetchRaw } from './api.js';

const $ = (id) => document.getElementById(id);
const DEMO_REF = Date.UTC(2025, 11, 1); // sample.json begint op 1 dec 2025
const money = new Intl.NumberFormat('nl-BE', { style: 'currency', currency: 'EUR' });
const eur = (x) => money.format(x);
const nr = (x, d = 1) => x.toLocaleString('nl-BE', { minimumFractionDigits: d, maximumFractionDigits: d });
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem(k, JSON.stringify(v)); },
};
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

const now = new Date();
const current = { y: now.getUTCFullYear(), m: now.getUTCMonth() };
let ym = { ...current };
let server = store.get('server', { url: '', key: '' }); // per toestel; de rest komt van de server en is gedeeld
const DEFAULT_CFG = { cap: String(DEFAULT_CAPACITY_KWH), home: '', homes: '' };
let cfg = { ...DEFAULT_CFG, ...store.get('cfg', {}) };
let overrides = store.get('overrides', {}); // { [rit-starttijd]: 'Bent' | 'Hannah' | 'Samen' }
let freeCharges = store.get('freeCharges', {}); // { [laadbeurt-starttijd]: true } = gratis
let chargeCosts = store.get('chargeCosts', {}); // { [laadbeurt-starttijd]: betaald bedrag }
let extraCharges = store.get('extraCharges', {}); // { [starttijd]: { kwh, cost } } = zelf toegevoegd
let theme = store.get('theme', 'system');
let tab = 'costs';
let data = null;
let error = null;
let lastAmounts = {};

const isDemo = () => !(server.url && server.key);
const range = () => ({ from: Date.UTC(ym.y, ym.m, 1), to: Date.UTC(ym.y, ym.m + 1, 1) });
const params = () => ({ capacityKwh: Number(cfg.cap.replace(',', '.')) || DEFAULT_CAPACITY_KWH, homePrice: cfg.home ? Number(cfg.home.replace(',', '.')) : null, overrides, freeCharges, chargeCosts, extraCharges, range: range() });

// Weergave: systeem, licht of donker
function applyTheme() {
  const root = document.documentElement;
  if (theme === 'system') root.removeAttribute('data-theme'); else root.dataset.theme = theme;
  requestAnimationFrame(() => document.querySelector('meta[name="theme-color"]').setAttribute('content', getComputedStyle(document.body).backgroundColor));
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
applyTheme();

let saving = Promise.resolve(); // laden wacht hierop, anders komt de oude keuze terug
/** Bewaar een aanpassing: gedeeld via de server, of lokaal in de demo. value null = wissen. */
async function save(kind, all, key, value) {
  if (value === null) delete all[key]; else all[key] = value;
  if (isDemo()) { store.set(kind, all); return; }
  const sent = savePref(server, kind, key, value);
  saving = Promise.allSettled([saving, sent]);
  try { await sent; }
  catch (e) { await load(); error = `Niet bewaard. ${e.message}`; render(); }
}

let loads = 0;
async function load() {
  const { from, to } = range();
  const id = ++loads;
  error = null;
  const app = $('app');
  app.setAttribute('aria-busy', 'true');
  const t = setTimeout(() => app.classList.add('busy'), 150);
  try {
    if (isDemo()) {
      const s = await (await fetch('sample.json')).json();
      const shift = from - DEMO_REF; // demo-data verschuift mee naar de gekozen maand
      data = { drives: s.drives.map((x) => ({ ...x, at: x.at + shift })), charges: s.charges.map((x) => ({ ...x, at: x.at + shift })) };
    } else {
      await saving;
      const d = await fetchMonth(server, { from, to });
      if (id !== loads) return; // ondertussen is een andere maand gekozen
      data = d;
      ({ overrides, freeCharges, chargeCosts = {}, extraCharges = {} } = d.prefs);
      cfg = { ...DEFAULT_CFG, ...d.prefs.cfg };
    }
  } catch (e) {
    if (id !== loads) return;
    data = null;
    error = e.message;
  } finally {
    clearTimeout(t);
    if (id === loads) { app.classList.remove('busy'); app.removeAttribute('aria-busy'); }
  }
  render();
}

const AVATAR_FILE = { bent: 'bent.svg', hannah: 'hannah.webp' };
const mii = (name) => `<img class="mii" src="avatars/${AVATAR_FILE[name.toLowerCase()]}" alt="" width="40" height="40">`;
const pair = () => `<span class="mii-pair">${mii(OWNER)}${mii(PARTNER)}</span>`;
const face = (name) => (name === SHARED ? pair() : mii(name));
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** Icoon uit de sprite in index.html. Met label: staat het icoon in de plaats van tekst, dan leest een schermlezer het label. */
const ico = (name, label) => `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>${label ? `<span class="sr">${label}</span>` : ''}`;
const iconBtn = (name, label, attrs) => `<button type="button" class="icon-btn" aria-label="${label}" title="${label}" ${attrs}>${ico(name)}</button>`;
const countTrips = (n) => `<span class="cnt">${ico('car')}${n}<span class="sr"> ${n === 1 ? 'rit' : 'ritten'}</span></span>`;
const routeText = (x) => {
  if (!x.from && !x.to) return '';
  return x.from && x.to && x.from !== x.to ? `${esc(x.from)} → ${esc(x.to)}` : `${esc(x.from || x.to)} ${ico('repeat', 'rondrit')}`;
};

function countTo(el, to, from) {
  if (reduceMotion.matches || from == null || Math.abs(to - from) < 0.005) { el.textContent = eur(to); return; }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / 550);
    el.textContent = eur(from + (to - from) * (1 - Math.pow(1 - k, 3)));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function render() {
  if (sheet.open) renderSettings();
  const label = new Date(Date.UTC(ym.y, ym.m, 1)).toLocaleDateString('nl-BE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  $('monthLabel').textContent = label;
  $('next').disabled = ym.y === current.y && ym.m === current.m;

  const banners = [];
  const pill = (icon, text) => `<button type="button" class="pill" data-open="settings">${ico(icon)}${text}${ico('chevron-right')}</button>`;
  const notice = (text, attrs, retry) => `<div class="notice"${attrs}>${ico('triangle-alert')}<span>${esc(text)}</span>${retry ? iconBtn('refresh-cw', 'Opnieuw proberen', 'data-act="retry"') : ''}${iconBtn('sliders-horizontal', 'Instellingen', 'data-open="settings"')}</div>`;
  if (isDemo()) banners.push(pill('server', 'Demo-data · verbinden'));
  const st0 = data?.status;
  if (st0 && !st0.linked) banners.push(pill('link', 'Koppel je Tesla'));
  else if (st0?.tracking) banners.push(`<span class="pill live">${ico('car')}Rit bezig</span>`);
  if (st0?.linked && st0.error && !error) banners.push(notice(st0.error, ''));
  if (error) banners.push(notice(error, ' role="alert"', true));
  if (invited && navigator.standalone === false) banners.push(`<span class="pill">${ico('share')}Deel → Zet op beginscherm</span>`); // iPhone, in Safari
  $('banners').innerHTML = banners.join('');

  if (!data) { for (const id of ['stats', 'hero', 'split', 'tripsWrap', 'chargesWrap']) $(id).innerHTML = ''; return; }

  const r = splitCosts(data, params());
  const own = (n) => r.totals[n].cost;
  renderStats(r);

  // Nog te doen: korte vraag met aantal, de volledige zin staat in het label
  const chip = (act, icon, text, n, label) => `<button type="button" class="alert" data-act="${act}" aria-label="${label}" title="${label}">${ico(icon)}${text}<b class="num">${n}</b></button>`;
  const todo = [];
  if (r.unassigned) todo.push(chip('who', 'circle-help', 'Wie reed?', r.unassigned, `${r.unassigned} ${r.unassigned === 1 ? 'rit wacht' : 'ritten wachten'} op een bestuurder, ${eur(r.unassignedCost)} niet meegeteld`));
  if (r.missing) todo.push(chip('charges', 'receipt-euro', 'Bedrag?', r.missing, `${r.missing === 1 ? 'Bedrag van 1 laadbeurt ontbreekt' : `Bedrag van ${r.missing} laadbeurten ontbreekt`}, invullen`));

  // Bedrag per persoon: Hannah links, Bent rechts
  const half = own(SHARED) / 2;
  const people = [PARTNER, OWNER];
  $('hero').innerHTML = `<div class="shares">${people.map((n) => `<div>${mii(n)}<div class="amount num" aria-hidden="true">${eur(lastAmounts[n] ?? r.perPerson[n])}</div>${half ? `<p class="sub num">incl. ½ ${pair()} ${eur(half)}</p>` : ''}</div>`).join('')}</div>
    ${todo.length ? `<div class="todos">${todo.join('')}</div>` : ''}`;
  $('hero').querySelectorAll('.amount').forEach((el, k) => countTo(el, r.perPerson[people[k]], lastAmounts[people[k]]));
  lastAmounts = { ...r.perPerson };
  const status = `${label}: ${people.map((n) => `${n} ${eur(r.perPerson[n])}`).join(', ')}`;
  if ($('sr').textContent !== status) $('sr').textContent = status;

  // Verdeling: Hannah links, Bent rechts, zoals bij de bedragen
  const sum = own(OWNER) + own(SHARED) + own(PARTNER);
  const grow = (n) => (sum > 0 ? own(n) / sum : 0);
  const leg = (name) => `<div class="l-${name.toLowerCase()}">${face(name)}<span class="sr">${name}</span><b class="num">${eur(r.totals[name].cost)}</b><small class="num">${nr(r.totals[name].km, 0)} km</small></div>`;
  const kwh = r.rows.reduce((s, x) => s + x.kwh, 0);
  $('split').innerHTML = `
    <div class="bar" role="img" aria-label="Verdeling: ${PARTNER} ${eur(own(PARTNER))}, samen ${eur(own(SHARED))}, ${OWNER} ${eur(own(OWNER))}">
      <i class="s-hannah" style="flex-grow:${grow(PARTNER)}"></i><i class="s-samen" style="flex-grow:${grow(SHARED)}"></i><i class="s-bent" style="flex-grow:${grow(OWNER)}"></i></div>
    <div class="legend">${leg(PARTNER)}${leg(SHARED)}${leg(OWNER)}</div>
    <div class="facts num"><span title="Gefactureerd">${ico('receipt-euro', 'Gefactureerd')}${eur(r.actual)}</span><span title="Verbruikt">${ico('zap', 'Verbruikt')}${nr(kwh)} kWh</span>${countTrips(r.rows.length)}</div>`;

  // Laadbeurten
  const cdtf = new Intl.DateTimeFormat('nl-BE', { weekday: 'short', day: 'numeric', month: 'short' });
  const nFree = r.chargeRows.filter((c) => c.free).length;
  $('chargesWrap').innerHTML = `<summary><span class="ttl">${ico('zap')}Laadbeurten</span><small class="num">${r.chargeRows.length}${nFree ? ` <span class="cnt good">${ico('gift')}${nFree}<span class="sr"> gratis</span></span>` : ''}</small></summary><ul class="charges">${r.chargeRows.map((c) => {
    const day = cdtf.format(c.at);
    const known = c.price != null && !c.free; // betaald bedrag, of berekend met de thuisprijs
    const total = known ? c.cost ?? c.price * c.energyKwh : 0;
    const amount = c.free ? '' : c.askCost
      ? `<label class="paid${known ? '' : ' todo'}"><span aria-hidden="true">€</span><input inputmode="decimal" autocomplete="off" placeholder="${nr(total, 2)}" aria-label="Betaald bedrag voor ${day}" value="${c.cost == null ? '' : nr(c.cost, 2)}"></label>`
      : `<b>${eur(total)}</b>`;
    const info = [c.place && esc(c.place), `${nr(c.billedKwh ?? c.energyKwh)} kWh`].filter(Boolean).join(' · ');
    const kind = c.supercharger ? 'Supercharger' : 'Andere lader';
    return `<li data-at="${c.at}"><span class="kind${c.supercharger ? ' sc' : ''}" title="${kind}">${ico(c.supercharger ? 'zap' : 'plug', kind)}</span>
      <div class="t-main"><b>${day}</b><small class="num">${info}</small>${c.supercharger && !known && !c.free ? `<small>${ico('clock')} factuur volgt</small>` : ''}</div>
      <div class="c-amt num">${amount}${known ? `<small>${eur(c.cost != null && c.billedKwh ? c.cost / c.billedKwh : c.price)}/kWh</small>` : ''}</div>
      ${c.manual ? iconBtn('trash-2', `Laadbeurt van ${day} verwijderen`, 'data-act="remove"') : `<label class="gift" title="Gratis"><input type="checkbox" role="switch" aria-label="Gratis"${c.free ? ' checked' : ''}><span>${ico('gift')}</span></label>`}</li>`;
  }).join('') || '<li><small>Geen laadbeurten.</small></li>'}</ul><button type="button" class="btn add" data-act="add" aria-label="Laadbeurt toevoegen" title="Laadbeurt toevoegen">${ico('plus')}</button>`;

  // Ritten
  const dtf = new Intl.DateTimeFormat('nl-BE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const trips = r.rows.slice().reverse().sort((a, b) => Number(!b.driver) - Number(!a.driver)).map((x) => {
    const open = !x.driver;
    const route = routeText(x);
    const parts = [...(route ? [dtf.format(x.at)] : []), `${nr(x.km, 0)} km`, `${nr(x.kwh)} kWh`];
    const radios = [PARTNER, SHARED, OWNER].map((n) => `<input type="radio" name="d${x.at}" id="d${x.at}-${n}" value="${n}"${x.driver === n ? ' checked' : ''}><label for="d${x.at}-${n}">${face(n)}<span class="sr">${n}</span></label>`).join('');
    return `<li class="trip${open ? ' open' : ''}" data-at="${x.at}" data-who="${x.driver ?? ''}">
      <button type="button" class="trip-row" aria-expanded="${open}">
        <span class="who">${x.driver ? face(x.driver) : '<span class="mii ph" aria-hidden="true">?</span>'}</span>
        <span class="t-main"><b>${route || dtf.format(x.at)}</b><small class="num">${parts.join(' · ')}</small></span>
        <span class="cost num${x.freePrice ? ' free' : ''}">${x.freePrice ? ico('gift', 'Gratis') : eur(x.cost)}</span>
      </button>
      <div class="pick" role="radiogroup" aria-label="Bestuurder van de rit op ${dtf.format(x.at)}">${open ? '<p class="ask">Wie reed?</p>' : ''}${radios}</div></li>`;
  });
  $('tripsWrap').innerHTML = `<div class="head"><h2 class="ttl">${ico('car')}Ritten</h2><span class="num">${r.rows.length}</span></div>` +
    (trips.length ? `<ul class="trips">${trips.join('')}</ul>` : `<p class="empty">${ico('car')}Nog geen ritten in deze maand.</p>`);
}

// Overzicht: aantal ritten en kilometers per persoon in de gekozen maand
const hoursAway = (h) => (h > 0 && h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : `${nr(h, 0)} u`);
function renderStats(r) {
  const all = Object.values(r.totals);
  const km = all.reduce((s, t) => s + t.km, 0);
  const max = Math.max(...all.map((t) => t.km));
  const homes = cfg.homes || (isDemo() ? 'Thuis' : '');
  const b = data.before;
  const before = b && { ...b, driver: overrides[b.at] ?? canonicalDriver(b.driver) };
  const used = homes ? usageDays(r.rows, { range: range(), homes, before, now: isDemo() ? range().to : Date.now() }) : null; // zonder thuisplaats weten we niet wat 'weg' is
  // Stond de auto bij het begin van de maand al ergens anders? Toon van welke rit dat komt.
  const carried = before?.to && homes && !isHome(before.to, homes) ? before : null;
  const since = new Intl.DateTimeFormat('nl-BE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const row = (name, avatar, label) => {
    const t = r.totals[name];
    const u = used?.[name] ?? { hours: 0, days: 0, weekend: 0, places: [] };
    return `<li class="p-${name.toLowerCase()}">${avatar}<div class="st"><span class="sr">${label}: </span>
      <div class="st-n num"><b>${nr(t.km, 0)} km</b>${countTrips(t.drives)}</div>
      <div class="st-bar" aria-hidden="true"><i style="width:${max > 0 ? (t.km / max) * 100 : 0}%"></i></div>
      ${used ? `<small class="num">${ico('clock')}${hoursAway(u.hours)} van huis${u.days ? ` · ${u.days} ${u.days === 1 ? 'dag' : 'dagen'}${u.weekend ? ` (${u.weekend} weekend)` : ''}` : ''}</small>` : ''}
      ${u.places.length ? `<p class="where num">${u.places.slice(0, 4).map(([p, h]) => `${esc(p)} ${hoursAway(h)}`).join(' · ')}</p>` : ''}
      ${carried && (carried.driver ?? 'Onbekend') === name ? `<p class="where num">${esc(carried.to)} begon met de rit van ${since.format(carried.at)}</p>` : ''}</div></li>`;
  };
  $('stats').innerHTML = `
    <div class="amount num">${nr(km, 0)}<small> km</small></div>
    <p class="sub">${countTrips(r.rows.length)}</p>
    ${used ? '' : `<button type="button" class="pill" data-open="settings">${ico('house')}Vul jullie thuisplaatsen in${ico('chevron-right')}</button>`}
    <ul class="people">${row(PARTNER, mii(PARTNER), PARTNER)}${row(OWNER, mii(OWNER), OWNER)}${row(SHARED, pair(), SHARED)}${r.unassigned ? row('Onbekend', '<span class="mii ph" aria-hidden="true">?</span>', 'Nog geen bestuurder') : ''}</ul>`;
}

function showTab(name) {
  tab = name;
  document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
  $('stats').hidden = tab !== 'stats';
  for (const id of ['hero', 'split', 'chargesWrap', 'tripsWrap']) $(id).hidden = tab !== 'costs';
}

// Gebeurtenissen
document.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.classList.contains('trip-row')) {
    const li = t.closest('.trip');
    li.classList.toggle('open');
    t.setAttribute('aria-expanded', li.classList.contains('open'));
    return;
  }
  if (t.dataset.tab) showTab(t.dataset.tab);
  if (t.dataset.act === 'retry') busy(t, load);
  if (t.id === 'prev') { ym = ym.m === 0 ? { y: ym.y - 1, m: 11 } : { y: ym.y, m: ym.m - 1 }; load(); }
  if (t.id === 'next') { ym = ym.m === 11 ? { y: ym.y + 1, m: 0 } : { y: ym.y, m: ym.m + 1 }; load(); }
  if (t.dataset.act === 'charges') { $('chargesWrap').open = true; $('chargesWrap').querySelector('.paid.todo input')?.focus(); }
  if (t.dataset.act === 'who') $('tripsWrap').querySelector('[data-who=""]')?.scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth', block: 'center' });
  if (t.dataset.act === 'add') openAdd();
  if (t.dataset.act === 'remove' && confirm(`${t.title}?`)) { save('extraCharges', extraCharges, t.closest('li').dataset.at, null); render(); }
  if (t.id === 'settingsBtn' || t.dataset.open === 'settings') openSettings();
});

$('tripsWrap').addEventListener('change', (e) => {
  const li = e.target.closest('.trip');
  if (!li) return;
  const at = li.dataset.at;
  const row = splitCosts(data, { range: range() }).rows.find((x) => String(x.at) === at);
  save('overrides', overrides, at, e.target.value === row?.detected ? null : e.target.value); render();
});

$('chargesWrap').addEventListener('change', (e) => {
  const li = e.target.closest('li[data-at]');
  if (!li) return;
  const at = li.dataset.at;
  if (e.target.type === 'checkbox') save('freeCharges', freeCharges, at, e.target.checked ? true : null);
  else {
    const v = e.target.value.trim(), x = parseAmount(v);
    if (!v) save('chargeCosts', chargeCosts, at, null);
    else if (x != null) save('chargeCosts', chargeCosts, at, x);
  }
  render();
});

/** "18,50" of "€ 18.50" naar 18.5; null als het geen geldig bedrag is. */
function parseAmount(v) {
  const x = Number(v.replace(/[€\s]/g, '').replace(',', '.'));
  return v.trim() && Number.isFinite(x) && x >= 0 && x < 1000 ? x : null;
}

// Laadbeurt zelf toevoegen
const addSheet = $('addSheet');
function openAdd() {
  $('addForm').reset(); $('addErr').textContent = '';
  const d = new Date();
  $('addAt').value = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  addSheet.showModal();
}
$('closeAdd').addEventListener('click', () => addSheet.close());
addSheet.addEventListener('click', (e) => { if (e.target === addSheet) addSheet.close(); }); // naast het venster getikt
$('addForm').addEventListener('submit', (e) => {
  const at = Date.parse($('addAt').value), kwh = parseAmount($('addKwh').value), cost = parseAmount($('addCost').value);
  const bad = !(at > 0 && at <= Date.now() + 60000) ? ['addAt', 'Kies een tijdstip in het verleden.'] : !kwh ? ['addKwh', 'Vul het aantal kWh in.'] : cost == null ? ['addCost', 'Vul het betaalde bedrag in.'] : null;
  if (bad) { e.preventDefault(); $('addErr').textContent = bad[1]; $(bad[0]).focus(); return; }
  save('extraCharges', extraCharges, String(at), { kwh, cost }); render();
});

// Instellingen: alles wordt meteen bewaard; alleen de verbinding heeft een eigen knop, want die wordt eerst getest
const sheet = $('sheet');
const when = new Intl.DateTimeFormat('nl-BE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const clock = new Intl.DateTimeFormat('nl-BE', { hour: '2-digit', minute: '2-digit' });
function ago(at) {
  const min = Math.floor((Date.now() - at) / 60000);
  if (min < 1) return 'zonet';
  if (min < 60) return `${min} min geleden`;
  return new Date(at).toDateString() === new Date().toDateString() ? `vandaag om ${clock.format(at)}` : when.format(at);
}
const CFG_FIELDS = {
  home: (x) => (x == null || x > 5 ? 'Vul een prijs per kWh in, bijvoorbeeld 0,30.' : ''),
  cap: (x) => (x == null || x < 10 || x > 200 ? 'Vul een getal tussen 10 en 200 in.' : ''),
  homes: (x) => (x.length >= 200 ? 'Dat is te lang.' : ''),
};
const cleanHomes = (v) => v.split(',').map((p) => p.trim()).filter(Boolean).join(', ');
let shownAt = 0; // sinds wanneer de laatste foutmelding zichtbaar is
const dirty = (el) => el.value !== el.defaultValue;
function fieldError(el, msg) {
  $(`${el.id}Err`).textContent = msg;
  if (!msg) { el.removeAttribute('aria-invalid'); return; }
  if (!el.hasAttribute('aria-invalid')) shownAt = Date.now();
  el.setAttribute('aria-invalid', 'true');
}

/** Vul alleen als er iets verandert, zodat een schermlezer niet telkens hetzelfde voorleest. */
function put(el, html) { if (el.shown !== html) el.innerHTML = el.shown = html; }

/** Toestand van de auto en de verbinding; laat velden waarin iemand bezig is met rust. */
function renderSettings() {
  const demo = isDemo(), st = data?.status;
  const card = (ok, title, lines, act, label) => `<span class="kind ${ok ? 'ok' : 'warn'}">${ico(ok ? 'check' : 'triangle-alert')}</span><div><b>${title}</b>${lines.filter(Boolean).map((l) => `<p>${l}</p>`).join('')}</div>${act ? `<button type="button" class="btn primary" data-act="${act}">${ico(act === 'link' ? 'link' : 'refresh-cw')}${label}</button>` : ''}`;
  const seen = st?.seen ? `Laatste meting ${ago(st.seen)}` : 'Nog geen meting. Open de Tesla-app om de auto wakker te maken.';
  const asleep = st?.seen && Date.now() - st.seen > 2 * 3600000 ? 'Slaapt de auto, dan wordt er niet gemeten.' : '';
  let html;
  if (demo) html = card(false, 'Je ziet demo-data', ['Open de link die je kreeg, of vul hieronder het serveradres en de sleutel in.']);
  else if (!data) html = error ? card(false, 'Geen gegevens', [esc(error)], 'retry', 'Opnieuw proberen') : card(true, 'Gegevens laden…', []);
  else if (!st?.linked) html = card(false, 'Tesla nog niet gekoppeld', ['Log één keer in met het Tesla-account van de auto.'], 'link', 'Koppel Tesla');
  else if (st.error) html = card(false, 'Tesla gekoppeld, maar er is een probleem', [esc(st.error), seen], /koppel/i.test(st.error) && 'link', 'Opnieuw koppelen');
  else html = card(true, st.tracking ? 'Tesla gekoppeld · rit bezig' : 'Tesla gekoppeld', [seen, asleep]);
  put($('carState'), html);

  $('syncRow').hidden = $('help').hidden = !st?.linked;
  $('shareRow').hidden = demo || !data;
  $('shareMsg').textContent = 'Met deze link staat alles meteen goed';
  $('phone').hidden = demo || !st?.linked || !st.startCode;
  const rang = st?.phones?.[PARTNER];
  put($('phoneState'), rang ? `${ago(rang)}<span class="good">${ico('check', 'sein ontvangen')}</span>` : 'instellen');
  $('syncMsg').textContent = `Automatisch${st?.synced ? ` · ${ago(st.synced)}` : ' elke dag'}`;
  put($('costsNote'), demo ? '' : `${pair()}<span class="sr">voor jullie allebei</span>`);
  $('relinkMsg').textContent = 'Als er geen metingen meer binnenkomen';
  $('rawMsg').textContent = `${nr(st?.polls?.n ?? 0, 0)} aanvragen deze maand`;
  put($('connState'), demo ? '' : data ? `<span class="good">${ico('check', 'verbonden')}</span>` : error ? `<span class="bad">${ico('cloud-off', 'geen verbinding')}</span>` : '');
  $('costs').hidden = !demo && !data; // gedeelde waarden, dus pas tonen als we ze kennen
  const before = demo ? $('car') : $('look'); // zonder server is verbinden de eerste stap
  if (before.nextElementSibling !== $('conn')) before.after($('conn'));
  for (const k of Object.keys(CFG_FIELDS)) if (!dirty($(k))) $(k).value = $(k).defaultValue = cfg[k];
}

function openSettings() {
  $('url').value = server.url; $('key').value = server.key; showKey(false);
  $('copyMsg').textContent = '';
  for (const k of Object.keys(CFG_FIELDS)) { $(k).value = $(k).defaultValue = cfg[k]; fieldError($(k), ''); }
  fieldError($('url'), ''); fieldError($('key'), '');
  $('rawout').textContent = '';
  $('th-' + theme).checked = true;
  $('conn').open = isDemo() || (!data && Boolean(error));
  $('help').open = false;
  renderSettings();
  sheet.showModal();
  sheet.scrollTop = 0;
}

function closeSettings() {
  const bad = Object.keys(CFG_FIELDS).map($).find((el) => !saveCfg(el));
  if (bad && Date.now() - shownAt < 700) { bad.focus(); return; } // de fout verschijnt nu pas: laat ze eerst zien
  sheet.close();
}
$('closeSettings').addEventListener('click', closeSettings);
sheet.addEventListener('cancel', (e) => { e.preventDefault(); closeSettings(); });
sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSettings(); }); // naast het venster getikt

document.querySelectorAll('input[name="theme"]').forEach((i) => i.addEventListener('change', () => {
  theme = i.value; store.set('theme', theme); applyTheme();
}));

/** Controleer en bewaar één kostenveld. Geeft false terug als de invoer niet klopt. */
function saveCfg(el) {
  if (!dirty(el)) { fieldError(el, ''); return true; }
  const k = el.id, v = (k === 'homes' ? cleanHomes(el.value) : el.value.replace(/[€\s]/g, '')) || DEFAULT_CFG[k];
  const msg = v && CFG_FIELDS[k](k === 'homes' ? v : parseAmount(v));
  fieldError(el, msg);
  if (msg) return false;
  const old = el.defaultValue;
  el.value = el.defaultValue = v;
  if (v === old) return true;
  (async () => {
    try {
      if (isDemo()) store.set('cfg', { ...cfg, [k]: v }); else await savePref(server, 'cfg', k, v);
      cfg[k] = v;
      await load();
      put($('costsNote'), `<span class="good">${ico('check')} Bewaard</span>`);
      clearTimeout(saveCfg.t); saveCfg.t = setTimeout(renderSettings, 2500);
    } catch (e) {
      el.defaultValue = old;
      if (sheet.open) fieldError(el, `Niet bewaard. ${e.message}`);
      else { error = `Niet bewaard. ${e.message}`; render(); }
    }
  })();
  return true;
}
for (const k of Object.keys(CFG_FIELDS)) $(k).addEventListener('change', (e) => saveCfg(e.target));

// Verbinding
/** Maak van een ingetikt adres een https-adres zonder slash op het einde; null als het niet klopt. */
function cleanUrl(v) {
  let url = v.trim().replace(/\/+$/, '');
  if (!/^https?:/.test(url)) url = `https://${url}`;
  return URL.canParse(url) && url.startsWith('https://') ? url : null;
}
/** De deellink draagt adres en sleutel achter #, dat deel gaat nooit naar een webserver. */
const shareLink = () => `${location.origin}${location.pathname}#${new URLSearchParams({ sleutel: server.key, server: server.url.replace('https://', '') })}`;
function readInvite(text) {
  const q = new URLSearchParams(text.split('#')[1] ?? '');
  const key = q.get('sleutel'), url = q.get('server') && cleanUrl(q.get('server'));
  return key && url ? { url, key } : null;
}
/** App geopend via een deellink: neem de verbinding over. Dezelfde link telt maar één keer, zodat latere wijzigingen blijven. */
function acceptInvite() {
  const invite = readInvite(location.hash);
  if (!invite) return false;
  if (store.get('invite') !== location.hash) {
    if (isDemo() || invite.url === server.url || confirm(`De app verbinden met ${new URL(invite.url).host}?`)) {
      server = invite;
      store.set('server', server);
    }
    store.set('invite', location.hash);
  }
  // In Safari op iPhone blijft de link staan: die gaat mee naar het beginscherm.
  if (navigator.standalone !== false) history.replaceState(null, '', location.pathname);
  return true;
}
addEventListener('hashchange', () => { if (readInvite(location.hash)) location.reload(); });
$('url').addEventListener('input', () => { // deellink geplakt in plaats van een adres
  const invite = readInvite($('url').value);
  if (invite) { $('url').value = invite.url; $('key').value = invite.key; $('connForm').requestSubmit(); }
});
$('share').addEventListener('click', async () => {
  const url = shareLink();
  try {
    if (navigator.share) { await navigator.share({ title: 'TortelTesla', url }); return; }
    await navigator.clipboard.writeText(url);
    $('shareMsg').textContent = 'Link gekopieerd';
  } catch (e) { if (e.name !== 'AbortError') $('shareMsg').textContent = 'Delen is niet gelukt.'; }
});
$('openShortcuts').hidden = !('standalone' in navigator); // alleen op iPhone
$('copyStart').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(`${server.url}/start/${data.status.startCode}`);
    $('copyMsg').textContent = 'Gekopieerd';
  } catch { $('copyMsg').textContent = 'Kopiëren is niet gelukt.'; }
});
function showKey(on) {
  $('key').type = on ? 'text' : 'password';
  $('showKey').innerHTML = ico(on ? 'eye-off' : 'eye');
  $('showKey').setAttribute('aria-pressed', on);
}
$('showKey').addEventListener('click', () => showKey($('key').type === 'password'));
$('connForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fail = (id, msg) => { fieldError($(id), msg); $(id).focus(); };
  fieldError($('url'), ''); fieldError($('key'), '');
  const typed = $('url').value.trim(), key = $('key').value.trim();
  const url = typed && cleanUrl(typed);
  const leave = !typed && !key && !isDemo(); // beide leeggemaakt: terug naar de demo
  if (!leave) {
    if (!typed) return fail('url', 'Vul het serveradres in.');
    if (!url) return fail('url', 'Dit serveradres klopt niet.');
    if (!key) return fail('key', 'Vul de sleutel in.');
  }
  await busy($('connect'), async () => {
    try { if (!leave) await fetchMonth({ url, key }, range()); }
    catch (err) { return err.status === 401 ? fail('key', 'Deze sleutel klopt niet.') : fail('url', err.message); }
    server = { url, key };
    store.set('server', server);
    data = null;
    overrides = store.get('overrides', {}); freeCharges = store.get('freeCharges', {}); chargeCosts = store.get('chargeCosts', {}); extraCharges = store.get('extraCharges', {});
    cfg = { ...DEFAULT_CFG, ...store.get('cfg', {}) };
    await load();
    $('url').value = url; showKey(false);
    $('conn').open = isDemo();
    sheet.scrollTop = 0; $('carState').focus({ preventScroll: true });
  });
});

// Knoppen die op de server wachten
async function busy(btn, fn) {
  const html = btn.innerHTML;
  btn.disabled = true; btn.innerHTML = `<span class="spin">${ico('loader-circle')}</span>${btn.classList.contains('icon-btn') ? '' : 'Bezig…'}`;
  try { return await fn(); } finally { btn.disabled = false; btn.innerHTML = html; }
}
const tool = (btn, msg, fn) => busy(btn, async () => { try { await fn(); } catch (err) { $(msg).textContent = err.message; } });
$('sync').addEventListener('click', (e) => tool(e.currentTarget, 'syncMsg', async () => {
  const r = await syncCharges(server);
  await load();
  $('syncMsg').textContent = `Bijgewerkt · ${r.saved} ${r.saved === 1 ? 'beurt' : 'beurten'} in de laatste 60 dagen`;
}));
$('raw').addEventListener('click', (e) => tool(e.currentTarget, 'rawMsg', async () => { $('rawout').textContent = JSON.stringify(await fetchRaw(server), null, 1); }));
sheet.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act="link"]');
  if (!btn) return;
  const inCard = $('carState').contains(btn);
  busy(btn, async () => {
    try { location.href = (await connectTesla(server)).url; }
    catch (err) { (inCard ? $('carState').querySelector('p') : $('relinkMsg')).textContent = err.message; $('carState').shown = null; }
  });
});

// Terug in de app: toon meteen nieuwe ritten en aanpassingen van het andere toestel
document.addEventListener('visibilitychange', () => { if (!document.hidden && !isDemo() && !addSheet.open) load(); });

const invited = acceptInvite();
load();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
