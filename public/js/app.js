import { splitCosts, settlement, OWNER, PARTNER, SHARED, DEFAULT_CAPACITY_KWH } from './split.js';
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
const DEFAULT_CFG = { cap: String(DEFAULT_CAPACITY_KWH), home: '' };
let cfg = { ...DEFAULT_CFG, ...store.get('cfg', {}) };
let overrides = store.get('overrides', {}); // { [rit-starttijd]: 'Bent' | 'Hannah' | 'Samen' }
let freeCharges = store.get('freeCharges', {}); // { [laadbeurt-starttijd]: true } = gratis
let chargeCosts = store.get('chargeCosts', {}); // { [laadbeurt-starttijd]: betaald bedrag }
let extraCharges = store.get('extraCharges', {}); // { [starttijd]: { kwh, cost } } = zelf toegevoegd
let theme = store.get('theme', 'system');
let tab = 'costs';
let data = null;
let error = null;
let lastAmount = null;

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

/** Bewaar een aanpassing: gedeeld via de server, of lokaal in de demo. value null = wissen. */
async function save(kind, all, key, value) {
  if (value === null) delete all[key]; else all[key] = value;
  if (isDemo()) { store.set(kind, all); return; }
  try { await savePref(server, kind, key, value); }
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
const routeText = (x) => {
  if (!x.from && !x.to) return '';
  return x.from && x.to && x.from !== x.to ? `${esc(x.from)} → ${esc(x.to)}` : `${esc(x.from || x.to)} (rondrit)`;
};
const arrow = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';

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
  if (isDemo()) banners.push('<button class="pill" data-open="settings">Demo-data · koppel de server</button>');
  const st0 = data?.status;
  if (st0 && !st0.linked) banners.push('<button class="pill" data-open="settings">Koppel je Tesla om te starten</button>');
  else if (st0?.tracking) banners.push('<span class="pill">Rit bezig</span>');
  if (st0?.linked && st0.error && !error) banners.push(`<div class="notice err"><span>${esc(st0.error)}</span><button data-open="settings">Instellingen</button></div>`);
  if (error) banners.push('<div class="notice err" role="alert"><span></span><button data-act="retry">Opnieuw proberen</button><button data-open="settings">Instellingen</button></div>');
  $('banners').innerHTML = banners.join('');
  if (error) $('banners').querySelector('.err[role="alert"] span').textContent = error;

  if (!data) { for (const id of ['stats', 'hero', 'split', 'tripsWrap', 'chargesWrap']) $(id).innerHTML = ''; return; }

  const r = splitCosts(data, params());
  const st = settlement(r);
  const own = (n) => r.totals[n].cost;
  renderStats(r);
  const equal = st.amount < 0.005;

  // Bedrag
  $('hero').innerHTML = `
    <div class="flow">${mii(PARTNER)}${equal ? '<span class="eq">=</span>' : arrow}${mii(OWNER)}<span class="sr">${equal ? 'Alles is gelijk' : `${PARTNER} betaalt ${OWNER}`}</span></div>
    <div class="amount num" aria-hidden="true">${eur(lastAmount ?? st.amount)}</div>
    <p class="sub"><span class="inl">${mii(PARTNER)} ${eur(own(PARTNER))}</span> + <span class="inl">½ ${pair()} ${eur(own(SHARED) / 2)}</span></p>
    ${r.unassigned ? `<p class="alert">${r.unassigned} ${r.unassigned === 1 ? 'rit wacht' : 'ritten wachten'} op een bestuurder · ${eur(r.unassignedCost)} niet meegeteld</p>` : ''}
    ${r.missing ? `<button type="button" class="alert" data-act="charges">${r.missing === 1 ? 'Bedrag van 1 laadbeurt ontbreekt' : `Bedrag van ${r.missing} laadbeurten ontbreekt`} · invullen</button>` : ''}`;
  countTo($('hero').querySelector('.amount'), st.amount, lastAmount);
  lastAmount = st.amount;
  const status = equal ? `Alles is gelijk in ${label}` : `${PARTNER} betaalt ${OWNER} ${eur(st.amount)} voor ${label}`;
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
    const price = c.free ? 'niet gefactureerd' : c.price == null ? (c.supercharger ? 'factuur volgt' : '') : `${eur(c.cost ?? c.price * c.energyKwh)} · ${eur(c.cost != null && c.billedKwh ? c.cost / c.billedKwh : c.price)}/kWh`;
    const info = [c.place && esc(c.place), `${nr(c.billedKwh ?? c.energyKwh)} kWh`, price].filter(Boolean).join(' · ');
    const day = cdtf.format(c.at);
    const paid = c.askCost && !c.free ? `<label class="paid${c.price == null ? ' todo' : ''}"><span>Betaald €</span><input inputmode="decimal" autocomplete="off" placeholder="0,00" aria-label="Betaald bedrag voor ${day}" value="${c.cost == null ? '' : nr(c.cost, 2)}"></label>` : '';
    return `<li data-at="${c.at}"><div><b>${day}</b>${c.supercharger ? '' : '<span class="tag">geen Tesla-lader</span>'}<small class="num">${info}</small>${paid}</div>
      ${c.manual ? '<button type="button" class="link" data-act="remove">Verwijder</button>' : `<label class="free" for="c${c.at}"><span>Gratis</span><input type="checkbox" role="switch" id="c${c.at}"${c.free ? ' checked' : ''}><i></i></label>`}</li>`;
  }).join('') || '<li><small>Geen laadbeurten.</small></li>'}</ul><button type="button" class="btn add" data-act="add">Laadbeurt toevoegen</button>`;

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
  if (t.dataset.act === 'charges') { $('chargesWrap').open = true; $('chargesWrap').querySelector('.paid.todo input')?.focus(); }
  if (t.dataset.act === 'add') openAdd();
  if (t.dataset.act === 'remove') { save('extraCharges', extraCharges, t.closest('li').dataset.at, null); render(); }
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
$('addForm').addEventListener('submit', (e) => {
  if (e.submitter?.value === 'cancel') return;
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
};
let shownAt = 0; // sinds wanneer de laatste foutmelding zichtbaar is
const dirty = (el) => el.value !== el.defaultValue;
function fieldError(el, msg) {
  $(`${el.id}Err`).textContent = msg;
  if (!msg) { el.removeAttribute('aria-invalid'); return; }
  if (!el.hasAttribute('aria-invalid')) shownAt = Date.now();
  el.setAttribute('aria-invalid', 'true');
}

/** Toestand van de auto en de verbinding; laat velden waarin iemand bezig is met rust. */
function renderSettings() {
  const demo = isDemo(), st = data?.status;
  const icon = (ok) => `<svg class="${ok ? 'ok' : 'warn'}" viewBox="0 0 24 24" aria-hidden="true"><path d="${ok ? 'M6 12.5l4 4 8-9' : 'M12 6v7M12 17.5v.01'}"/></svg>`;
  const card = (ok, title, lines, act, label) => `${icon(ok)}<div><b>${title}</b>${lines.filter(Boolean).map((l) => `<p>${l}</p>`).join('')}</div>${act ? `<button type="button" class="btn primary" data-act="${act}">${label}</button>` : ''}`;
  const seen = st?.seen ? `Laatste meting ${ago(st.seen)}` : 'Nog geen meting. Open de Tesla-app om de auto wakker te maken.';
  const asleep = st?.seen && Date.now() - st.seen > 2 * 3600000 ? 'Slaapt de auto, dan wordt er niet gemeten.' : '';
  let html;
  if (demo) html = card(false, 'Je ziet demo-data', ['Vul hieronder het serveradres en je sleutel in om jullie eigen ritten te zien.']);
  else if (!data) html = error ? card(false, 'Geen gegevens', [esc(error)], 'retry', 'Opnieuw proberen') : card(true, 'Gegevens laden…', []);
  else if (!st?.linked) html = card(false, 'Tesla nog niet gekoppeld', ['Log één keer in met het Tesla-account van de auto.'], 'link', 'Koppel Tesla');
  else if (st.error) html = card(false, 'Tesla gekoppeld, maar er is een probleem', [esc(st.error), seen], /koppel/i.test(st.error) && 'link', 'Opnieuw koppelen');
  else html = card(true, st.tracking ? 'Tesla gekoppeld · rit bezig' : 'Tesla gekoppeld', [seen, asleep]);
  if ($('carState').innerHTML !== html) $('carState').innerHTML = html;

  $('syncRow').hidden = $('help').hidden = !st?.linked;
  $('syncMsg').textContent = `Elke dag automatisch${st?.synced ? `\nLaatst ${ago(st.synced)}` : ''}`;
  $('costsNote').textContent = demo ? '' : 'voor jullie allebei';
  $('relinkMsg').textContent = 'Alleen nodig als er geen metingen meer binnenkomen.';
  $('rawMsg').textContent = `Wat Tesla doorgeeft, zonder locatie. ${nr(st?.polls?.n ?? 0, 0)} aanvragen deze maand.`;
  $('connState').textContent = demo ? '' : data ? 'verbonden' : error ? 'geen verbinding' : '';
  $('costs').hidden = !demo && !data; // gedeelde waarden, dus pas tonen als we ze kennen
  const before = demo ? $('car') : $('look'); // zonder server is verbinden de eerste stap
  if (before.nextElementSibling !== $('conn')) before.after($('conn'));
  for (const k of Object.keys(CFG_FIELDS)) if (!dirty($(k))) $(k).value = $(k).defaultValue = cfg[k];
}

function openSettings() {
  $('url').value = server.url; $('key').value = server.key; showKey(false);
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
  const k = el.id, v = el.value.replace(/[€\s]/g, '') || DEFAULT_CFG[k];
  const msg = v && CFG_FIELDS[k](parseAmount(v));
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
      $('costsNote').textContent = 'Bewaard ✓';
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
function showKey(on) {
  $('key').type = on ? 'text' : 'password';
  $('showKey').textContent = on ? 'Verberg' : 'Toon';
  $('showKey').setAttribute('aria-pressed', on);
}
$('showKey').addEventListener('click', () => showKey($('key').type === 'password'));
$('connForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fail = (id, msg) => { fieldError($(id), msg); $(id).focus(); };
  fieldError($('url'), ''); fieldError($('key'), '');
  let url = $('url').value.trim().replace(/\/+$/, '');
  const key = $('key').value.trim();
  if (url && !/^https?:/.test(url)) url = `https://${url}`;
  const leave = !url && !key && !isDemo(); // beide leeggemaakt: terug naar de demo
  if (!leave) {
    if (!url) return fail('url', 'Vul het serveradres in.');
    if (!(URL.canParse(url) && url.startsWith('https://'))) return fail('url', 'Dit serveradres klopt niet.');
    if (!key) return fail('key', 'Vul je sleutel in.');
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
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Bezig…';
  try { return await fn(); } finally { btn.disabled = false; btn.textContent = label; }
}
const tool = (btn, msg, fn) => busy(btn, async () => { try { await fn(); } catch (err) { $(msg).textContent = err.message; } });
$('sync').addEventListener('click', (e) => tool(e.target, 'syncMsg', async () => {
  const r = await syncCharges(server);
  await load();
  $('syncMsg').textContent = `Bijgewerkt · ${r.saved} ${r.saved === 1 ? 'beurt' : 'beurten'} in de laatste 60 dagen`;
}));
$('raw').addEventListener('click', (e) => tool(e.target, 'rawMsg', async () => { $('rawout').textContent = JSON.stringify(await fetchRaw(server), null, 1); }));
sheet.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act="link"]');
  if (!btn) return;
  const inCard = $('carState').contains(btn);
  busy(btn, async () => {
    try { location.href = (await connectTesla(server)).url; }
    catch (err) { (inCard ? $('carState').querySelector('p') : $('relinkMsg')).textContent = err.message; }
  });
});

// Terug in de app: toon meteen nieuwe ritten en aanpassingen van het andere toestel
document.addEventListener('visibilitychange', () => { if (!document.hidden && !isDemo() && !addSheet.open) load(); });

load();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
