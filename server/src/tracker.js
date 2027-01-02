// Pure logica: maakt ritten van metingen van de auto en (optioneel) signalen van een telefoon.
//
// Basisregel: elke rit begint waar de vorige eindigde, zowel in km als in batterij%.
// Zo hoort elke gereden km en elk verbruikt procent, ook verlies tijdens stilstand, bij precies één rit.
//
// Meting:   { at, km, soc, range, parked, present, plugged, fast, added, place }
// Toestand: last    = einde van de vorige rit { at, km, p, place }
//           stand   = wat we zagen sinds de auto stilstaat { at, low, peak } (peak - low = bijgeladen)
//           trip    = lopende rit, session = wie met een signaal instapte, signal = nog te verwerken signaal
//           r100    = rijbereik per procent, om fijner te meten dan hele procenten

const MIN = 60000;
export const DEFAULT_DRIVER = 'Bent'; // zonder signaal
const SHARED = 'Samen';
const LOST_MS = 40 * MIN; // zo lang geen contact tijdens een rit
const IDLE_MS = 20 * MIN; // zo lang geldt een signaal zonder dat er gereden wordt
const MOVED_KM = 0.2;
const CHARGED = 3; // procentpunten erbij = geladen
const KWH_PER_KM = 0.16; // schatting, alleen als laden het verbruik verbergt

export const emptyState = () => ({ v: 2, r100: null, last: null, stand: null, trip: null, session: null, signal: null });

/** Neem een oude toestand over: het einde van de vorige rit is genoeg. */
export function upgrade(s) {
  if (s?.v === 2) return s;
  const n = emptyState();
  if (s?.last) {
    const { at, km, soc, place } = s.last;
    n.last = { at, km, p: soc, place }; n.stand = { at, low: soc, peak: soc };
  }
  return n;
}

/** Een telefoon maakt verbinding met de auto. */
export function signal(state, driver, at) {
  const s = structuredClone(state);
  const other = s.signal ?? (s.session && !s.session.driven ? s.session : null);
  const both = other && other.driver !== driver && at - other.at < IDLE_MS;
  s.signal = { driver: both ? SHARED : driver, at };
  return s;
}

export function step(state, reading, { cap = 62 } = {}) {
  const s = structuredClone(state);
  const trips = [];
  if (!s.r100 && reading.range > 0 && reading.soc >= 50) s.r100 = reading.range / reading.soc;
  const r = { ...reading, p: s.r100 && reading.range != null ? reading.range / s.r100 : reading.soc };
  const pct = (kwh) => (kwh / cap) * 100;
  const est = (km) => pct(km * KWH_PER_KM);
  /** Batterij bij aankomst: zonder wat er tijdens deze stop al bijkwam. */
  const arrival = (x) => (x.parked && x.plugged && x.added > 0 ? Math.max(0, x.p - pct(x.added)) : x.p);

  if (!s.last) { // allereerste meting: vanaf hier tellen we
    s.last = { at: r.at, km: r.km, p: r.p, place: r.place };
    s.stand = { at: r.at, low: r.p, peak: r.p };
  }

  const open = (driver, at) => {
    const delta = Math.max(0, r.km - s.last.km);
    let a = arrival(r);
    let { low, peak } = s.stand;
    if (a - low >= CHARGED) peak = Math.max(peak, a + est(delta)); // geladen en al deels weer opgereden
    const charged = peak - low >= CHARGED;
    if (at == null) { // begin schatten: niet vroeger dan de laatste keer dat hij stilstond
      const drive = (delta / 45) * 60 * MIN + (r.parked ? 5 * MIN : 0);
      at = Math.max(r.at - drive, s.stand.at);
    }
    s.trip = {
      at: Math.max(Math.round(at), s.last.at + MIN), driver, latest: r, end: r.parked ? r : null,
      startP: charged ? peak : s.last.p,
      charge: charged ? peak - low : 0,
      drain: charged ? Math.max(0, s.last.p - low) : 0, // verlies van vóór het laden: hoort nog bij de vorige rit
    };
    s.session = null;
  };

  const close = (end, before = null) => {
    const t = s.trip;
    s.trip = null;
    const km = end.km - s.last.km;
    if (km < MOVED_KM) return; // niet gereden; niets gaat verloren, want 'last' en 'stand' blijven staan
    let a = arrival(end);
    let estimated = false;
    if (before && a - before.p >= CHARGED) a = before.p - est(end.km - before.km); // ongezien bijgeladen na aankomst
    if (t.startP - a <= 0 && km > 3) { a = t.startP - est(km); estimated = true; }
    a = Math.max(0, Math.min(a, t.startP));
    const kwh = (x) => (x / 100) * cap;
    trips.push({
      at: t.at, endAt: end.at, driver: t.driver, km, kwh: kwh(Math.max(0, t.startP - a)), estimated,
      from: s.last.place ?? null, to: end.place ?? null, drain: kwh(t.drain),
      charge: t.charge ? { at: t.at - MIN / 2, since: s.last.at, kwh: kwh(t.charge), place: s.last.place ?? null } : null,
    });
    s.last = { at: end.at, km: end.km, p: a, place: end.place };
    s.stand = { at: end.at, low: a, peak: Math.max(a, end.p) };
  };
  const sameSpot = (x) => x && Math.abs(r.km - x.km) < 0.1;
  const session = (g) => ({ driver: g.driver, at: g.at, driven: false });

  if (s.signal) {
    const g = s.signal;
    s.signal = null;
    if (s.trip) {
      const t = s.trip;
      const lost = r.at - t.latest.at > LOST_MS;
      if (r.parked || lost) {
        close(!r.parked ? t.latest : sameSpot(t.end) ? t.end : r, t.latest);
        s.session = session(g);
      } else if (g.at <= t.at + 5 * MIN) t.driver = g.driver; // zelfde vertrek, sein kwam net later
      else { close(t.latest); s.session = session(g); } // onderweg van bestuurder gewisseld
    } else {
      const min = (r.at - g.at) / MIN;
      const delta = r.km - s.last.km;
      const own = delta <= 1 + min * 2.3 && min >= (r.parked ? 3 : 1);
      if (delta > MOVED_KM && !own) { open(DEFAULT_DRIVER); close(r); } // gereden vóór het signaal
      s.session = session(g);
    }
  }

  if (s.trip) {
    const t = s.trip;
    const lost = r.at - t.latest.at > LOST_MS;
    if (!r.parked && lost) close(t.latest); // nieuwe rit; begint hieronder
    else if (r.parked && (sameSpot(t.end) || (lost && !r.present))) {
      const { driver } = t;
      close(sameSpot(t.end) ? t.end : r, t.latest);
      s.stand.at = r.at;
      s.stand.peak = Math.max(s.stand.peak, r.p);
      if (r.present || r.fast) s.session = { driver, at: r.at, driven: true }; // blijft in de auto zitten
      return { state: s, trips };
    } else {
      t.end = r.parked ? r : null;
      t.latest = r;
      return { state: s, trips };
    }
  }

  if (!r.parked || r.km - s.last.km > MOVED_KM) {
    const ses = s.session;
    open(ses?.driver ?? DEFAULT_DRIVER, ses && !ses.driven ? ses.at : null);
    return { state: s, trips };
  }

  // Staat stil
  if (r.place) s.last.place = r.place; // zelfde plek: een ontbrekende of oude naam wordt zo verbeterd
  const st = s.stand;
  st.at = r.at;
  if (st.peak - st.low < CHARGED && r.p < st.low) st.low = st.peak = r.p;
  else st.peak = Math.max(st.peak, r.p);
  if (s.session) {
    if (s.session.driven ? !r.present && !r.fast : r.at - s.session.at > IDLE_MS) s.session = null;
  }
  return { state: s, trips };
}

/** De auto slaapt of is onbereikbaar. Was hij geparkeerd, dan is de rit voorbij. */
export function unreachable(state, at, opts) {
  let s = structuredClone(state);
  let trips = [];
  if (s.trip?.end && !s.signal) ({ state: s, trips } = step(s, { ...s.trip.end, present: false, fast: false }, opts));
  if (!s.trip && s.stand) s.stand.at = at;
  if (s.signal && at - s.signal.at > IDLE_MS && !s.trip) { s.session = null; s.signal = null; }
  if (s.session?.driven) s.session = null;
  return { state: s, trips };
}

const HOUR = 60;
/** Minuten tot de volgende meting. left = resterende metingen, days = resterende dagen van de maand. */
export function nextMinutes(s, { now, hour, reading, tries = 0, left, days }) {
  const perDay = left / Math.max(days, 0.5);
  const busy = perDay > 80 ? 5 : perDay > 50 ? 8 : perDay > 25 ? 15 : 30;
  if (s.signal && now - s.signal.at <= LOST_MS) return tries <= 3 ? 1 : busy; // net ingestapt, auto wordt wakker
  if (s.trip && now - s.trip.latest.at <= LOST_MS) return busy;
  if (s.session) return busy;
  // Stil: spreid wat overblijft over de dag, met 45 metingen per dag opzij voor het rijden.
  let idle = perDay > 63 ? Math.min(HOUR, Math.max(10, (18 * HOUR) / (perDay - 45))) : HOUR;
  if (hour < 6) idle = HOUR;
  if (!reading) return idle; // slaapt: vragen houdt hem niet wakker
  if (now - s.last.at < 15 * MIN) return Math.max(10, idle);
  return Math.max(25, idle); // wakker: met rust laten zodat hij kan slapen
}
