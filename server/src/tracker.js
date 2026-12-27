// Pure logica: maakt ritten van metingen (kilometerstand, batterij, geparkeerd) en telefoonsignalen.
//
// Meting: { at, km, soc, range, parked, present, charging, fast, added, place }
//   soc = batterij%, range = rijbereik (fijner dan hele procenten), added = kWh bijgeladen in deze laadsessie.
// Toestand: { last, session, trip, pending }
//   last = einde van de vorige rit, session = iemand zit (bijna) in de auto, trip = lopende rit.

const MIN = 60000;
export const LOST_MS = 40 * MIN; // zo lang geen contact: niet meer blijven meten
const IDLE_MS = 20 * MIN; // zo lang stil met niemand in de auto: klaar
const MAX_IDLE_MS = 120 * MIN; // ook met iemand in de auto stopt het meten ooit
const KWH_PER_KM = 0.18; // schatting, alleen als de batterij niets zegt (tussendoor geladen)
const MOVED_KM = 0.2;

export const emptyState = () => ({ last: null, session: null, trip: null, pending: null });
const newSession = ({ driver, at }) => ({ driver, at, idleStart: at, idleSince: at, base: null, driven: false });

/** Een telefoon maakt verbinding met de auto. */
export function signal(state, driver, at) {
  const s = structuredClone(state);
  if (s.trip) s.pending = { driver, at }; // de volgende meting zegt of de vorige rit voorbij is
  else if (!s.session || s.session.driven || at - s.session.idleSince > IDLE_MS) s.session = newSession({ driver, at });
  else {
    if (s.session.driver !== driver) s.session.driver = null; // beide telefoons: vraag het in de app
    s.session.idleSince = at;
  }
  return s;
}

/** Moet er nog gemeten worden? */
export const active = (s) => Boolean(s.session || s.trip);

/** De auto was onbereikbaar. Geeft terug of we moeten blijven proberen. */
export function unreachable(state, at) {
  const s = structuredClone(state);
  if (s.trip) return { state: s, retry: at - Math.max(s.trip.latest.at, s.pending?.at ?? 0) <= LOST_MS };
  if (s.session && at - s.session.idleSince > IDLE_MS) s.session = null;
  return { state: s, retry: active(s) };
}

/** Procentpunten verbruikt tussen twee metingen (negatief = bijgeladen). */
function drop(a, b) {
  const perPct = a.soc > 0 && a.range > 0 ? a.range / a.soc : null;
  return perPct && b.range != null ? (a.range - b.range) / perPct : a.soc - b.soc;
}

/** Trek af wat er in de huidige laadsessie al bijkwam: zo kennen we de stand bij aankomst. */
function atArrival(r, cap) {
  if (!r.charging || !(r.added > 0) || !(r.soc > 0)) return r;
  const soc = Math.max(0, r.soc - (r.added / cap) * 100);
  return { ...r, soc, range: r.range == null ? null : (r.range * soc) / r.soc };
}

function makeTrip(at, driver, start, end, cap) {
  const km = Math.max(0, end.km - start.km);
  const used = drop(start, end);
  const estimated = used <= 0 && km > 3;
  const kwh = estimated ? km * KWH_PER_KM : (Math.max(0, used) / 100) * cap;
  return { at, endAt: end.at, driver, km, kwh, estimated, from: start.place ?? null, to: end.place ?? null };
}

/** Verwerk een meting. Geeft de nieuwe toestand en afgewerkte ritten/laadbeurten terug. */
export function step(state, r, { cap = 75 } = {}) {
  const s = structuredClone(state);
  const trips = [];
  const charges = [];

  const close = (end) => {
    const t = s.trip;
    const e = atArrival(end, cap);
    const trip = makeTrip(t.at, t.driver, t.start, e, cap);
    s.trip = null;
    if (trip.km >= MOVED_KM) { trips.push(trip); s.last = e; }
  };
  // Batterij hoger dan na de vorige rit: er is geladen (thuis, bij de ouders, ...).
  // Supercharger-beurten komen ook uit de Tesla-historiek; die ontdubbelen we bij het uitlezen.
  const detectCharge = (soc, at) => {
    if (!s.last || soc - s.last.soc < 3) return;
    const est = ((soc - s.last.soc) / 100) * cap;
    // De auto onthoudt hoeveel er de laatste keer bijkwam: preciezer, als het ongeveer klopt met het peil.
    const kwh = Math.abs(r.added - est) < est * 0.25 ? r.added : est;
    charges.push({ at, since: s.last.at, kwh, place: s.last.place ?? null });
  };

  if (s.trip && s.pending) {
    const lost = r.at - s.trip.latest.at > LOST_MS;
    if (r.parked || lost) {
      const { end, latest } = s.trip;
      close(!r.parked ? latest : end && Math.abs(r.km - end.km) < 0.1 ? end : r);
      s.session = newSession(s.pending);
    } else if (s.pending.driver !== s.trip.driver) s.trip.driver = null; // tweede telefoon tijdens het rijden
    s.pending = null;
  }

  if (s.trip) {
    const t = s.trip;
    const still = t.end && Math.abs(r.km - t.end.km) < 0.1;
    t.latest = r;
    if (!r.parked) t.end = null;
    else if (!still) t.end = r;
    else { // twee keer na elkaar geparkeerd: rit voorbij
      const end = t.end;
      close(end);
      s.session = r.present || r.fast ? { ...newSession({ driver: t.driver, at: end.at }), driven: true, base: r, idleSince: r.at } : null;
    }
    return { state: s, trips, charges };
  }

  const ses = s.session;
  if (!ses) return { state: s, trips, charges };

  if (!ses.base) { // eerste meting van deze sessie
    let start = r;
    if (s.last) {
      const delta = r.km - s.last.km;
      const min = (r.at - ses.at) / MIN;
      const own = delta <= 1 || (min >= 1 && delta <= 1 + min * 2.3); // gereden sinds het signaal
      if (own) {
        start = { ...r, km: s.last.km, place: s.last.place };
        if (delta > 1 && drop(s.last, r) > 0) Object.assign(start, { soc: s.last.soc, range: s.last.range });
      } else { // gemiste rit(ten): bestuurder onbekend
        const at = Math.max(s.last.at + MIN, ses.at - 2 * MIN);
        const gap = makeTrip(at, null, s.last, r, cap);
        if (gap.estimated) detectCharge(r.soc + (gap.kwh / cap) * 100, at - MIN / 2);
        trips.push(gap);
        s.last = r;
      }
    }
    ses.base = start;
    if (Math.abs(r.km - start.km) > 1) ses.moved = true;
  }

  if (!r.parked || ses.moved || r.km - ses.base.km > MOVED_KM) {
    // Het hoogste peil van de laatste twee metingen: na een laadstop is de vorige meting verouderd.
    const start = drop(ses.base, r) < 0 ? { ...ses.base, soc: r.soc, range: r.range } : ses.base;
    const at = ses.driven ? r.at : ses.at;
    detectCharge(start.soc, at - MIN);
    s.trip = { at, driver: ses.driver, start, latest: r, end: r.parked ? r : null };
    s.session = null;
    return { state: s, trips, charges };
  }

  ses.base = { ...r, km: ses.base.km, place: r.place ?? ses.base.place };
  if (r.present || r.fast) ses.idleSince = r.at;
  if (r.at - ses.idleSince > IDLE_MS || r.at - ses.idleStart > MAX_IDLE_MS) s.session = null;
  return { state: s, trips, charges };
}
