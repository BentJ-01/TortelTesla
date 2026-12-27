import { splitCosts, settlement, pricePerKwh, OWNER, PARTNER, SHARED, DEFAULT_CAPACITY_KWH } from './split.js';
import { fetchMonth, fetchRaw } from './tessie.js';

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
let cfg = store.get('cfg', { token: '', vin: '', cap: String(DEFAULT_CAPACITY_KWH), home: '' });
let overrides = store.get('overrides', {}); // { [rit-starttijd]: 'Bent' | 'Hannah' | 'Samen' }
let freeCharges = store.get('freeCharges', {}); // { [laadbeurt-starttijd]: true } = gratis
let settled = store.get('settled', {}); // { '2026-12': { amount, at } }
let theme = store.get('theme', 'system');
let tab = 'costs';
let data = null;
let error = null;
let lastAmount = null;

const isDemo = () => !(cfg.token && cfg.vin);
const monthKey = () => `${ym.y}-${String(ym.m + 1).padStart(2, '0')}`;
const range = () => ({ from: Date.UTC(ym.y, ym.m, 1), to: Date.UTC(ym.y, ym.m + 1, 1) });
const params = () => ({ capacityKwh: Number(cfg.cap) || DEFAULT_CAPACITY_KWH, homePrice: cfg.home ? Number(cfg.home.replace(',', '.')) : null, overrides, freeCharges, range: range() });

// Weergave: systeem, licht of donker
function applyTheme() {
  const root = document.documentElement;
  if (theme === 'system') root.removeAttribute('data-theme'); else root.dataset.theme = theme;
  requestAnimationFrame(() => document.querySelector('meta[name="theme-color"]').setAttribute('content', getComputedStyle(document.body).backgroundColor));
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
applyTheme();

async function load() {
  const { from, to } = range();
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
      data = await fetchMonth({ token: cfg.token, vin: cfg.vin, from, to });
    }
  } catch (e) {
    data = null;
    error = e.message;
  } finally {
    clearTimeout(t);
    app.classList.remove('busy');
    app.removeAttribute('aria-busy');
  }
  render();
}

const AVATAR_FILE = { bent: 'bent.svg', hannah: 'hannah.webp' };
const mii = (name) => `<img class="mii" src="avatars/${AVATAR_FILE[name.toLowerCase()]}" alt="" width="40" height="40">`;
const pair = () => `<span class="mii-pair">${mii(OWNER)}${mii(PARTNER)}</span>`;
const face = (name) => (name === SHARED ? pair() : mii(name));
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const routeText = (x) => {
  if (!x.from && !x.to) return '';
  return x.from && x.to && x.from !== x.to ? `${esc(x.from)} → ${esc(x.to)}` : `${esc(x.from || x.to)} (rondrit)`;
};
const arrow = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const check = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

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
  const label = new Date(Date.UTC(ym.y, ym.m, 1)).toLocaleDateString('nl-BE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  $('monthLabel').textContent = label;
  $('next').disabled = ym.y === current.y && ym.m === current.m;

  const banners = [];
  if (isDemo()) banners.push('<button class="pill" data-open="settings">Demo-data · koppel Tessie</button>');
  if (error) banners.push('<div class="notice err" role="alert"><span></span><button data-act="retry">Opnieuw proberen</button><button data-open="settings">Instellingen</button></div>');
  $('banners').innerHTML = banners.join('');
  if (error) $('banners').querySelector('.err span').textContent = error;

  if (!data) { for (const id of ['stats', 'hero', 'split', 'tripsWrap', 'chargesWrap']) $(id).innerHTML = ''; return; }

  const r = splitCosts(data, params());
  const st = settlement(r);
  const done = settled[monthKey()];
  const own = (n) => r.totals[n].cost;
  renderStats(r);
  const stale = done && Math.abs(done.amount - st.amount) > 0.005;
  const equal = st.amount < 0.005;

  // Bedrag
  $('hero').innerHTML = `
    <div class="flow">${mii(PARTNER)}${equal ? '<span class="eq">=</span>' : arrow}${mii(OWNER)}<span class="sr">${equal ? 'Alles is gelijk' : `${PARTNER} betaalt ${OWNER}`}</span></div>
    <div class="amount num" aria-hidden="true">${eur(lastAmount ?? st.amount)}</div>
    <p class="sub"><span class="inl">${mii(PARTNER)} ${eur(own(PARTNER))}</span> + <span class="inl">½ ${pair()} ${eur(own(SHARED) / 2)}</span></p>
    ${r.unassigned ? `<p class="alert">${r.unassigned} ${r.unassigned === 1 ? 'rit wacht' : 'ritten wachten'} op een bestuurder · ${eur(r.unassignedCost)} niet meegeteld</p>` : ''}
    ${stale ? `<p class="alert">Bedrag gewijzigd sinds afrekenen (${eur(done.amount)})</p>` : ''}
    <button class="cta${done ? ' done' : ''}" id="settle">${done ? `${check}Afgerekend · Ongedaan maken` : 'Markeer als afgerekend'}</button>`;
  countTo($('hero').querySelector('.amount'), st.amount, lastAmount);
  lastAmount = st.amount;
  const status = equal ? `Alles is gelijk in ${label}` : `${PARTNER} betaalt ${OWNER} ${eur(st.amount)} voor ${label}${done ? ', afgerekend' : ''}`;
  if ($('sr').textContent !== status) $('sr').textContent = status;

  // Verdeling
  const sum = own(OWNER) + own(SHARED) + own(PARTNER);
  const grow = (n) => (sum > 0 ? own(n) / sum : 0);
  const leg = (name) => `<div>${face(name)}<span class="sr">${name}</span><b class="num">${eur(r.totals[name].cost)}</b><small class="num">${nr(r.totals[name].km, 0)} km</small></div>`;
  const kwh = r.rows.reduce((s, x) => s + x.kwh, 0);
  $('split').innerHTML = `
    <div class="bar" role="img" aria-label="Verdeling: ${OWNER} ${eur(own(OWNER))}, samen ${eur(own(SHARED))}, ${PARTNER} ${eur(own(PARTNER))}">
      <i class="s-bent" style="flex-grow:${grow(OWNER)}"></i><i class="s-samen" style="flex-grow:${grow(SHARED)}"></i><i class="s-hannah" style="flex-grow:${grow(PARTNER)}"></i></div>
    <div class="legend">${leg(OWNER)}${leg(SHARED)}${leg(PARTNER)}</div>
    <div class="facts num"><span>Gefactureerd ${eur(r.actual)}</span><span>${nr(kwh)} kWh</span><span>${r.rows.length} ritten</span></div>`;

  // Laadbeurten
  const cdtf = new Intl.DateTimeFormat('nl-BE', { weekday: 'short', day: 'numeric', month: 'short' });
  const nFree = r.chargeRows.filter((c) => c.free).length;
  $('chargesWrap').innerHTML = `<summary>Laadbeurten<small class="num">${r.chargeRows.length}${nFree ? ` · ${nFree} gratis` : ''}</small></summary><ul class="charges">${r.chargeRows.map((c) => {
    const was = pricePerKwh(c, cfg.home ? Number(cfg.home.replace(',', '.')) : null); // prijs als hij gefactureerd wordt
    const info = c.free ? 'niet gefactureerd' : was == null ? '<span class="tag warn">prijs ontbreekt</span>' : `${eur(c.cost ?? was * c.energyKwh)} · ${eur(was)}/kWh`;
    return `<li data-at="${c.at}"><div><b>${cdtf.format(c.at)}</b>${c.cost == null ? '<span class="tag">thuis</span>' : ''}<small class="num">${nr(c.energyKwh)} kWh · ${info}</small></div>
      <label class="free" for="c${c.at}"><span>Gratis</span><input type="checkbox" role="switch" id="c${c.at}"${c.free ? ' checked' : ''}><i></i></label></li>`;
  }).join('') || '<li><small>Geen laadbeurten.</small></li>'}</ul>`;

  // Ritten
  const dtf = new Intl.DateTimeFormat('nl-BE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const trips = r.rows.slice().reverse().sort((a, b) => Number(!b.driver) - Number(!a.driver)).map((x) => {
    const open = !x.driver;
    const route = routeText(x);
    const parts = [...(route ? [dtf.format(x.at)] : []), `${nr(x.km, 0)} km`, `${nr(x.kwh)} kWh`];
    const radios = [OWNER, SHARED, PARTNER].map((n) => `<input type="radio" name="d${x.at}" id="d${x.at}-${n}" value="${n}"${x.driver === n ? ' checked' : ''}><label for="d${x.at}-${n}">${face(n)}<span class="sr">${n}</span></label>`).join('');
    return `<li class="trip${open ? ' open' : ''}" data-at="${x.at}" data-who="${x.driver ?? ''}">
      <button type="button" class="trip-row" aria-expanded="${open}">
        <span class="who">${x.driver ? face(x.driver) : '<span class="mii ph" aria-hidden="true">?</span>'}</span>
        <span class="t-main"><b>${route || dtf.format(x.at)}</b><small class="num">${parts.join(' · ')}</small></span>
        <span class="cost num${x.freePrice ? ' free' : ''}">${x.freePrice ? 'Gratis' : eur(x.cost)}</span>
      </button>
      <div class="pick" role="radiogroup" aria-label="Bestuurder van de rit op ${dtf.format(x.at)}">${open ? '<p class="ask">Wie reed?</p>' : ''}${radios}</div></li>`;
  });
  $('tripsWrap').innerHTML = `<div class="head"><h2>Ritten</h2><span class="num">${r.rows.length}</span></div>` +
    (trips.length ? `<ul class="trips">${trips.join('')}</ul>` : '<p class="empty">Nog geen ritten in deze maand.</p>');
}

// Overzicht: aantal ritten en kilometers per persoon in de gekozen maand
const trips = (n) => `${n} ${n === 1 ? 'rit' : 'ritten'}`;
function renderStats(r) {
  const all = Object.values(r.totals);
  const km = all.reduce((s, t) => s + t.km, 0);
  const max = Math.max(...all.map((t) => t.km));
  const row = (name, avatar, label) => {
    const t = r.totals[name];
    return `<li class="p-${name.toLowerCase()}">${avatar}<div class="st"><span class="sr">${label}: </span>
      <div class="st-n num"><b>${nr(t.km, 0)} km</b><span>${trips(t.drives)}</span></div>
      <div class="st-bar" aria-hidden="true"><i style="width:${max > 0 ? (t.km / max) * 100 : 0}%"></i></div></div></li>`;
  };
  $('stats').innerHTML = `
    <div class="amount num">${nr(km, 0)}<small> km</small></div>
    <p class="sub">${trips(r.rows.length)}</p>
    <ul class="people">${row(OWNER, mii(OWNER), OWNER)}${row(PARTNER, mii(PARTNER), PARTNER)}${row(SHARED, pair(), SHARED)}${r.unassigned ? row('Onbekend', '<span class="mii ph" aria-hidden="true">?</span>', 'Nog geen bestuurder') : ''}</ul>`;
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
  if (t.dataset.act === 'retry') load();
  if (t.id === 'prev') { ym = ym.m === 0 ? { y: ym.y - 1, m: 11 } : { y: ym.y, m: ym.m - 1 }; load(); }
  if (t.id === 'next') { ym = ym.m === 11 ? { y: ym.y + 1, m: 0 } : { y: ym.y, m: ym.m + 1 }; load(); }
  if (t.id === 'settle') {
    const k = monthKey();
    if (settled[k]) delete settled[k]; else settled[k] = { amount: settlement(splitCosts(data, params())).amount, at: Date.now() };
    store.set('settled', settled); render();
  }
  if (t.id === 'settingsBtn' || t.dataset.open === 'settings') openSettings();
});

$('tripsWrap').addEventListener('change', (e) => {
  const li = e.target.closest('.trip');
  if (!li) return;
  const at = li.dataset.at;
  const row = splitCosts(data, { range: range() }).rows.find((x) => String(x.at) === at);
  if (e.target.value === row?.detected) delete overrides[at]; else overrides[at] = e.target.value;
  store.set('overrides', overrides); render();
});

$('chargesWrap').addEventListener('change', (e) => {
  const li = e.target.closest('li[data-at]');
  if (!li) return;
  if (e.target.checked) freeCharges[li.dataset.at] = true; else delete freeCharges[li.dataset.at];
  store.set('freeCharges', freeCharges); render();
});

// Instellingen
const sheet = $('sheet');
function openSettings() {
  $('token').value = cfg.token; $('vin').value = cfg.vin; $('cap').value = cfg.cap; $('home').value = cfg.home;
  $('rawout').textContent = ''; $('formErr').textContent = '';
  $('th-' + theme).checked = true;
  sheet.showModal();
}
document.querySelectorAll('input[name="theme"]').forEach((i) => i.addEventListener('change', () => {
  theme = i.value; store.set('theme', theme); applyTheme();
}));
$('settingsForm').addEventListener('submit', (e) => {
  if (e.submitter?.value === 'cancel') return;
  const token = $('token').value.trim(), vin = $('vin').value.trim();
  if (Boolean(token) !== Boolean(vin)) { // half ingevuld: venster blijft open
    e.preventDefault();
    $('formErr').textContent = token ? 'Vul ook de VIN in.' : 'Vul ook het Tessie-token in.';
    $(token ? 'vin' : 'token').focus();
    return;
  }
  cfg = { token, vin, cap: $('cap').value.trim() || String(DEFAULT_CAPACITY_KWH), home: $('home').value.trim() };
  store.set('cfg', cfg); load();
});
$('raw').addEventListener('click', async () => {
  const { from, to } = range();
  $('rawout').textContent = 'Bezig…';
  try { $('rawout').textContent = JSON.stringify(await fetchRaw({ token: $('token').value.trim(), vin: $('vin').value.trim(), from, to }), null, 1).slice(0, 5000); }
  catch (err) { $('rawout').textContent = err.message; }
});

load();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
