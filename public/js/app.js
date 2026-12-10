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

const now = new Date();
const current = { y: now.getUTCFullYear(), m: now.getUTCMonth() };
let ym = { ...current };
let cfg = store.get('cfg', { token: '', vin: '', cap: String(DEFAULT_CAPACITY_KWH), home: '' });
let overrides = store.get('overrides', {}); // { [rit-starttijd]: 'Bent' | 'Hannah' | 'Samen' }
let freeCharges = store.get('freeCharges', {}); // { [laadbeurt-starttijd]: true } = gratis, niet gefactureerd
let settled = store.get('settled', {}); // { '2026-12': { amount, at } }
let data = null;
let error = null;

const isDemo = () => !(cfg.token && cfg.vin);
const monthKey = () => `${ym.y}-${String(ym.m + 1).padStart(2, '0')}`;
const range = () => ({ from: Date.UTC(ym.y, ym.m, 1), to: Date.UTC(ym.y, ym.m + 1, 1) });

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

const check = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const mii = (name) => `<img class="mii mii-${name.toLowerCase()}" src="avatars/${name.toLowerCase()}.svg" alt="" width="36" height="36">`;
const pair = () => `<span class="mii-pair">${mii(OWNER)}${mii(PARTNER)}</span>`;
const face = (name) => (name === SHARED ? pair() : mii(name));
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const route = (x) => {
  if (!x.from && !x.to) return '';
  const txt = x.from && x.to && x.from !== x.to ? `${esc(x.from)} → ${esc(x.to)}` : `${esc(x.from || x.to)} (rondrit)`;
  return `<div class="route">${txt}</div>`;
};
const arrow = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';

function render() {
  const label = new Date(Date.UTC(ym.y, ym.m, 1)).toLocaleDateString('nl-BE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  $('monthLabel').textContent = label;
  $('next').disabled = ym.y === current.y && ym.m === current.m;

  const banners = [];
  if (isDemo()) banners.push('<div class="banner">Demo-data. Vul je Tessie-gegevens in om echte ritten te zien. <button data-open="settings">Instellingen</button></div>');
  if (error) banners.push(`<div class="banner err" role="alert"><span></span><button data-act="retry">Opnieuw proberen</button><button data-open="settings">Instellingen</button></div>`);
  $('banners').innerHTML = banners.join('');
  if (error) $('banners').querySelector('.err span').textContent = error;

  if (!data) { for (const id of ['hero', 'split', 'tripsWrap', 'chargesWrap']) $(id).innerHTML = ''; return; }

  const r = splitCosts(data, { capacityKwh: Number(cfg.cap) || DEFAULT_CAPACITY_KWH, homePrice: cfg.home ? Number(cfg.home.replace(',', '.')) : null, overrides, freeCharges, range: range() });
  const st = settlement(r);
  const done = settled[monthKey()];
  const own = (n) => r.totals[n].cost;
  const stale = done && Math.abs(done.amount - st.amount) > 0.005;

  // Hero
  $('hero').className = 'hero' + (done ? ' done' : '');
  $('hero').innerHTML = `
    <div class="flow">${mii(PARTNER)}${st.amount < 0.005 ? '<span class="eq">=</span>' : arrow}${mii(OWNER)}<span class="sr">${st.amount < 0.005 ? 'Alles is gelijk' : `${PARTNER} betaalt ${OWNER}`}</span></div>
    <div class="amount num">${eur(st.amount)}</div>
    <p><span class="inl">${mii(PARTNER)} ${eur(own(PARTNER))}</span> + <span class="inl">½ ${pair()} ${eur(own(SHARED) / 2)}</span></p>
    ${r.unassigned ? `<p class="stale">${r.unassigned} ${r.unassigned === 1 ? 'rit wacht' : 'ritten wachten'} op een bestuurder (${eur(r.unassignedCost)} nog niet meegeteld)</p>` : ''}
    ${stale ? `<p class="stale">Het bedrag is gewijzigd sinds je afrekende (${eur(done.amount)}).</p>` : ''}
    <button class="settle" id="settle">${done ? `${check}Afgerekend · Ongedaan maken` : 'Markeer als afgerekend'}</button>`;
  const status = st.amount < 0.005 ? `Alles is gelijk in ${label}` : `${PARTNER} betaalt ${OWNER} ${eur(st.amount)} voor ${label}${done ? ', afgerekend' : ''}`;
  if ($('sr').textContent !== status) $('sr').textContent = status;

  // Verdeling
  const sum = own(OWNER) + own(SHARED) + own(PARTNER);
  const grow = (n) => (sum > 0 ? own(n) / sum : 0);
  const leg = (cls, name, t) => `<div><span class="who">${face(name)}<span class="sr">${name}</span></span><b class="num">${eur(t.cost)}</b><small class="num">${nr(t.km, 0)} km<br>${nr(t.kwh)} kWh</small></div>`;
  const avg = r.rows.reduce((s, x) => s + x.kwh, 0);
  $('split').innerHTML = `
    <h2>Verdeling van de maand</h2>
    <div class="bar" role="img" aria-label="Verdeling: ${OWNER} ${eur(own(OWNER))}, samen ${eur(own(SHARED))}, ${PARTNER} ${eur(own(PARTNER))}">
      <i class="seg-bent" style="flex-grow:${grow(OWNER)}"></i><i class="seg-samen" style="flex-grow:${grow(SHARED)}"></i><i class="seg-hannah" style="flex-grow:${grow(PARTNER)}"></i></div>
    <div class="legend">${leg('', OWNER, r.totals[OWNER])}${leg('', SHARED, r.totals[SHARED])}${leg('', PARTNER, r.totals[PARTNER])}</div>
    <div class="facts num"><span>Geladen: ${eur(r.actual)}</span><span>Verbruikt: ${nr(avg)} kWh</span><span>${r.rows.length} ritten</span></div>`;

  // Ritten
  const dtf = new Intl.DateTimeFormat('nl-BE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const trips = r.rows.slice().reverse().sort((a, b) => Number(!b.driver) - Number(!a.driver)).map((x) => {
    const open = !x.driver;
    const note = open ? 'Wie reed? Kies hieronder.' : x.overridden ? 'Aangepast door jou' : x.detected ? 'Automatisch herkend' : '';
    const radios = [OWNER, SHARED, PARTNER].map((n) => `<input type="radio" name="d${x.at}" id="d${x.at}-${n}" value="${n}"${x.driver === n ? ' checked' : ''}><label for="d${x.at}-${n}">${face(n)}<span class="sr">${n}</span></label>`).join('');
    return `<li class="trip${open ? ' open' : ''}" data-at="${x.at}">
      <div class="trip-main"><div><div class="when">${dtf.format(x.at)}</div><div class="meta num">${nr(x.km, 0)} km · ${nr(x.kwh)} kWh · ${x.freePrice ? 'gratis geladen' : `${eur(x.price)}/kWh`}</div>${route(x)}</div><div class="cost num">${eur(x.cost)}</div></div>
      <div class="seg" role="radiogroup" aria-label="Bestuurder voor de rit van ${dtf.format(x.at)}">${radios}</div>${note ? `<div class="note">${note}</div>` : ''}</li>`;
  });
  $('tripsWrap').innerHTML = `<div class="section-head"><h2>Ritten</h2><span>${r.rows.length} deze maand</span></div>` +
    (trips.length ? `<ul class="trips">${trips.join('')}</ul>` : '<div class="card empty">Nog geen ritten in deze maand.</div>');

  // Laadbeurten
  const cdtf = new Intl.DateTimeFormat('nl-BE', { weekday: 'short', day: 'numeric', month: 'short' });
  const nFree = r.chargeRows.filter((c) => c.free).length;
  $('chargesWrap').innerHTML = `<summary><span>Laadbeurten <span class="tag">${r.chargeRows.length}</span>${nFree ? ` <span class="tag good">${nFree} gratis</span>` : ''}</span></summary><ul class="charges">${r.chargeRows.map((c) => {
    const home = c.cost == null;
    const was = pricePerKwh(c, cfg.home ? Number(cfg.home.replace(',', '.')) : null); // prijs als hij gefactureerd wordt
    const info = c.free ? 'Gratis, niet gefactureerd' : was == null ? '<span class="tag warn">prijs ontbreekt</span>' : `${eur(was)}/kWh`;
    const total = c.free ? eur(0) : was != null ? eur(c.cost ?? was * c.energyKwh) : '';
    return `<li data-at="${c.at}"><div class="charge-main"><div>${cdtf.format(c.at)}${home ? '<span class="tag">thuis</span>' : ''}<small class="num">${nr(c.energyKwh)} kWh · ${info}</small></div><div class="right num"><b>${total}</b></div></div>
      <div class="seg two" role="radiogroup" aria-label="Facturatie van de laadbeurt van ${cdtf.format(c.at)}">
        <input type="radio" name="c${c.at}" id="c${c.at}-billed" value="billed"${c.free ? '' : ' checked'}><label for="c${c.at}-billed">Gefactureerd</label>
        <input type="radio" name="c${c.at}" id="c${c.at}-free" value="free"${c.free ? ' checked' : ''}><label for="c${c.at}-free">Gratis</label></div></li>`;
  }).join('') || '<li><small>Geen laadbeurten.</small></li>'}</ul>`;
}

// Gebeurtenissen
document.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.act === 'retry') load();
  if (t.id === 'prev') { ym = ym.m === 0 ? { y: ym.y - 1, m: 11 } : { y: ym.y, m: ym.m - 1 }; load(); }
  if (t.id === 'next') { ym = ym.m === 11 ? { y: ym.y + 1, m: 0 } : { y: ym.y, m: ym.m + 1 }; load(); }
  if (t.id === 'settle') {
    const k = monthKey();
    if (settled[k]) delete settled[k];
    else settled[k] = { amount: settlement(splitCosts(data, { capacityKwh: Number(cfg.cap) || DEFAULT_CAPACITY_KWH, homePrice: cfg.home ? Number(cfg.home.replace(',', '.')) : null, overrides, freeCharges, range: range() })).amount, at: Date.now() };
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
  if (e.target.value === 'free') freeCharges[li.dataset.at] = true; else delete freeCharges[li.dataset.at];
  store.set('freeCharges', freeCharges); render();
  $('chargesWrap').open = true;
});

// Instellingen
const sheet = $('sheet');
function openSettings() {
  $('token').value = cfg.token; $('vin').value = cfg.vin; $('cap').value = cfg.cap; $('home').value = cfg.home; $('rawout').textContent = ''; $('formErr').textContent = '';
  sheet.showModal();
}
$('settingsForm').addEventListener('submit', (e) => {
  if (e.submitter?.value === 'cancel') return;
  const token = $('token').value.trim(), vin = $('vin').value.trim();
  if (Boolean(token) !== Boolean(vin)) { // half ingevuld: sheet blijft open
    e.preventDefault();
    $('formErr').textContent = token ? 'Vul ook de VIN in.' : 'Vul ook het Tessie-token in.';
    $(token ? 'vin' : 'token').focus();
    return;
  }
  cfg = { token: $('token').value.trim(), vin: $('vin').value.trim(), cap: $('cap').value.trim() || String(DEFAULT_CAPACITY_KWH), home: $('home').value.trim() };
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
