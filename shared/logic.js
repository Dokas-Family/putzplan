// Gemeinsame Regeln für Server und App: Datumsschlüssel, Fälligkeit, Punkte, Serie, Konto.
// Alles reine Funktionen. "st" ist der Zustand { members, tasks, entries, settings }.

export const pad = n => String(n).padStart(2, '0');
export const dKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const mKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
export const isoDay = d => ((d.getDay() + 6) % 7) + 1; // Mo=1 … So=7
export function weekKey(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const w = Math.ceil(((t - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7);
  return `${y}-W${pad(w)}`;
}
/** Mittag des Tages, n Tage vor (oder mit negativem n nach) dem Bezugstag. */
export const noon = (base = new Date(), back = 0) => { const x = new Date(base); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - back); return x; };
export const fromKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d, 12); };

export const DAYS = ['', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
export const DAYS_SHORT = ['', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
export const FREQ = { daily: 'täglich', weekdays: 'Mo–Fr', tage: 'an bestimmten Tagen', weekly: '1x pro Woche', monthly: '1x im Monat', weekend: 'am Wochenende', einmal: 'einmalig' };
/** „An bestimmten Tagen“: die Tage stehen als Bits in "day" (Mo = 1, Di = 2, Mi = 4 … So = 64). */
export const onDay = (t, d) => !!((+t.day || 0) & (1 << (isoDay(d) - 1)));
export const daysOf = t => [1, 2, 3, 4, 5, 6, 7].filter(i => (+t.day || 0) & (1 << (i - 1)));
export const ROLES = { admin: 'Admin', mitglied: 'Mitglied', kind: 'Kind' };
export const REACTS = ['❤️', '👏', '😍', '🔥', '😂', '🤢', '🙈'];
export const DEFAULT_SETTINGS = { min_minutes: 2, koch_regel: true, tagesziel: 10, ziel_gross: 10, ziel_klein: 6, review_first: false, erinnerung: true, dienste: true, extras_sperre: false, claude_aktiv: true, claude_prueft: true, video_pflicht: false, rooms: {}, dienst_regeln: {} };
/** Video-Pflicht (Felix, 11.12.2026, gegen Fake-Fotos): das Nachher ist ein Video von mindestens so vielen Sekunden. */
export const VIDEO_SEK = 10; // Felix, 11.12.2026: 10 statt 30 Sekunden
/** Videos sollen höchstens 30 Sekunden lang sein, im Notfall bis 1 Minute (dann endet die Aufnahme von selbst). */
export const VIDEO_SOLL = 30, VIDEO_NOTFALL = 60;
export const videoPflicht = (settings, e) => !!settings?.video_pflicht && !!e && !ADMIN_KINDS.has(e.task_id);
/**
 * Dienstplan-Regeln je Person (settings.dienst_regeln[personId]):
 * ohne = Bereiche, aus denen die Person nie Dienste bekommt (z. B. ['Küche']),
 * anzahl = nach Anzahl der Dienste verteilen statt nach Minuten (jeder Dienst zählt gleich),
 * mehr = Faktor fürs Pensum im Dienstplan (1 normal, 1,5 heißt anderthalb mal so viele Dienste).
 */
export const dienstRegel = (settings, id) => {
  const r = settings?.dienst_regeln?.[id] || {};
  return { ohne: Array.isArray(r.ohne) ? r.ohne : [], anzahl: !!r.anzahl, mehr: +r.mehr > 0 ? +r.mehr : 1 };
};
/** Hauptbereiche (Felix, 11.12.2026): müssen jeden Tag gemacht werden. Ist jemand krank, gehen nur diese Dienste an andere. */
export const HAUPT = ['Küche', 'Gästebad', 'Bad', 'Wohnzimmer', 'Esszimmer', 'Katzen'];
export const istHaupt = t => !!t && HAUPT.some(h => String(t.room || '').startsWith(h));
export const krankAm = (st, id, k) => st.entries.some(e => e.task_id === 'frei' && e.note === 'krank' && e.status === 'done' && e.member_id === id && e.period === k);
/** „Ohne“ blendet seit 11.12.2026 nur noch Extras „für jeden“ aus (z. B. Katze filmen). Dienste kennen keine „Nie“-Regel mehr. */
export const darfBereich = (settings, id, room) => !room || !dienstRegel(settings, id).ohne.includes(room);
export function dienstRegelText(settings, id) {
  const r = dienstRegel(settings, id), bits = [];
  if (r.ohne.length) bits.push(`ohne die Extras ${r.ohne.join(', ')}`);
  return bits.join(', ');
}
export const DEFAULT_RAIN = '🎉✨⭐🧽💪🌈';
/** Claude als System-Konto: schreibt Kommentare und reagiert, ist aber keine Person im Haushalt. */
export const SYSTEM = { id: 'claude', name: 'Claude', emoji: '✨', role: 'system', active: false, system: true };

// Einträge ohne echte Aufgabe dahinter
export const ADMIN_KINDS = new Set(['bonus', 'warn', 'frei', 'redeem']);
export const SPECIAL = new Set(['adhoc', 'bonus', 'warn', 'frei', 'redeem']);
export const NOT_WEEK = new Set(['redeem', 'frei']);
export const WASCH = { id: 'wasch', title: 'Waschtag: Wäschekorb runterbringen (und abends Saubere wieder mitnehmen!)', room: 'Wäsche', freq: 'daily', minutes: 5, points: 2, leicht: true, per_person: true, active: true, virtual: true };

export const ptsOf = t => (t?.points != null && t.points !== '' ? +t.points : Math.max(1, Math.round((t?.minutes || 5) / 5)));

// ---------- Fälligkeit ----------
export function periodOf(t, d) {
  if (t.id === 'adhoc') return dKey(d);
  switch (t.freq) { case 'weekly': case 'weekend': return weekKey(d); case 'monthly': return mKey(d); case 'einmal': return 'einmal'; default: return dKey(d); }
}
/** Einmalige Aufgaben können ein Startdatum haben: day = JJJJMMTT (z. B. 20261215), vorher sind sie nicht dran. */
export const einmalAb = t => (t?.freq === 'einmal' && +t.day > 20000000 ? +t.day : 0);
const vorStart = (t, d) => einmalAb(t) > +dKey(d).replaceAll('-', '');
export const abText = t => { const n = einmalAb(t); return n ? `ab ${String(n % 100).padStart(2, '0')}.${String(Math.floor(n / 100) % 100).padStart(2, '0')}.` : ''; };
export function activeOn(t, d) {
  const wd = isoDay(d);
  if (vorStart(t, d)) return false;
  if (t.freq === 'weekdays') return wd <= 5;
  if (t.freq === 'weekend') return wd >= 6;
  if (t.freq === 'tage') return onDay(t, d);
  return true;
}
export function dueOn(t, d) {
  const wd = isoDay(d);
  if (vorStart(t, d)) return false;
  switch (t.freq) {
    case 'daily': case 'einmal': return true; // einmalig: offen, bis es erledigt ist, danach schaltet es sich aus
    case 'weekdays': return wd <= 5;
    case 'weekend': return wd >= 6;
    case 'tage': return onDay(t, d);
    case 'weekly': return wd === (+t.day || 1);
    case 'monthly': return d.getDate() === Math.min(+t.day || 1, 28);
  }
  return false;
}
export function overdueInPeriod(t, d) {
  if (t.freq === 'weekly') return isoDay(d) > (+t.day || 1);
  if (t.freq === 'monthly') return d.getDate() > Math.min(+t.day || 1, 28);
  return false;
}
export const lateLabel = t => (t.freq === 'weekly' ? `seit ${DAYS[+t.day || 1]}` : `seit dem ${Math.min(+t.day || 1, 28)}.`);
export const slotOf = (t, memberId) => (t.per_person ? memberId : '');
export const entryKey = (taskId, period, slot) => `${taskId}|${period}|${slot || ''}`;

// ---------- Personen ----------
export const isAway = (m, d) => !!(m.away_from && m.away_to && dKey(d) >= m.away_from && dKey(d) <= m.away_to);
export const weight = (m, d) => (isAway(m, d) ? 0 : +(isoDay(d) >= 6 ? m.w_weekend : m.w_weekday) || 0);
/**
 * Tagesziel: Pensum mal Tagesziel, aber nie unter dem Minimum (eigenes der Person, sonst Erwachsene/Kinder).
 * Wer frei hat (Gewicht 0), hat kein Ziel.
 */
export function dayGoal(m, d, settings) {
  const w = weight(m, d);
  if (w <= 0) return 0;
  const own = m.ziel_min != null && m.ziel_min !== '' ? +m.ziel_min : null;
  const min = own ?? (m.role === 'kind' ? +(settings.ziel_klein ?? 6) : +(settings.ziel_gross ?? 10));
  return Math.max(Math.round(w * (+settings.tagesziel || 10)), min || 0);
}
/**
 * Festgeschriebene Regeln eines Tages ("st.tage", Schlüssel "Person|JJJJ-MM-TT"): Tagesziel und ob der Dienstplan galt.
 * Der Server schreibt sie zu Beginn jedes Tages fest. So gelten neue Regeln (Pensum, Tagesziel, Dienstplan an/aus)
 * ab dem nächsten Tag und rechnen nie die Vergangenheit um, also auch keine Serie.
 */
export const tagKey = (id, d) => `${id}|${dKey(d)}`;
const tagOf = (st, m, d) => st.tage?.[tagKey(m.id, d)];
/** Tagesziel, das an diesem Tag gilt. Abwesend heißt immer: kein Ziel. */
export function goalOf(st, m, d) {
  if (isAway(m, d)) return 0;
  const t = tagOf(st, m, d);
  return t ? +t.goal || 0 : dayGoal(m, d, st.settings);
}
/** Galt an diesem Tag der Dienstplan? Für heute zählt die aktuelle Einstellung (Ausschalten wirkt sofort). */
export function planFor(st, m, d, today = new Date()) {
  const t = tagOf(st, m, d);
  return t && dKey(d) < dKey(today) ? !!t.plan : planOn(st.settings, d);
}
/**
 * Aufgaben „für jeden“, die heute bei der Person stehen. Nicht bei Pensum 0 („keine Aufgaben“, z. B. Dorina:
 * Fenster putzen stand bei ihr und ließ sich nicht wegmachen) und nicht aus Bereichen, die ihre Dienstplan-Regel ausschließt.
 */
export function personalTasksFor(st, m, d) {
  const out = [];
  if (weight(m, d) <= 0) return out;
  for (const t of st.tasks) {
    if (!t.active || !t.per_person || !activeOn(t, d)) continue;
    if (m.role === 'kind' && !t.leicht) continue;
    if (!darfBereich(st.settings, m.id, t.room)) continue;
    out.push(t);
  }
  if (+m.waschtag === isoDay(d)) out.unshift(WASCH);
  return out;
}

// ---------- Punkte ----------
export const involved = (e, id) => e.member_id === id || (e.helpers || []).includes(id);
/** Punkte einer Aufgabe werden fair geteilt (aufgerundet). */
export function shares(e) {
  const ids = [e.member_id, ...(e.helpers || []).filter(x => x !== e.member_id)];
  const p = +e.points || 0;
  if (ids.length === 1 || p < 0) return { [e.member_id]: p };
  const each = Math.ceil(p / ids.length);
  return Object.fromEntries(ids.map(i => [i, each]));
}
/** Zählt der Eintrag für Punkte? Mit der Regel "erst nach dem Prüfen" nur geprüfte Aufgaben. */
export const counts = (e, settings) => e.status === 'done' && !!e.after_at && (!settings.review_first || ADMIN_KINDS.has(e.task_id) || e.review === 'ok');

// ---------- Dienste ----------
/**
 * Ein Dienst ist, was jemand bekommen hat: vom Dienstplan, von einem Admin zugewiesen oder „Wer kocht, räumt auf“.
 * Was man sich selbst aussucht, ist kein Dienst.
 */
export const isDuty = e => !!e && !ADMIN_KINDS.has(e.task_id) && (e.created_by === 'plan' || e.note === 'koch' || !!e.fuer || (!!e.created_by && e.created_by !== e.member_id));
/** Wer einen Dienst für jemand anderen übernimmt, bekommt so viel obendrauf. */
export const FUER_BONUS = 1;
export const isOpen = e => e.status === 'todo' || e.status === 'started';
/** Der Tag, für den ein Dienst gedacht war. */
export const dutyDay = e => dKey(new Date(e.created_at));
/** Gilt an diesem Tag schon der Dienstplan? Davor zählte das Tagesziel in Punkten. */
export const planOn = (settings, d) => !!settings?.dienste && !!settings.plan_start && dKey(d) >= settings.plan_start;
/** Ähnliche Aufgaben gelten als dieselbe („Spülmaschine einräumen“ gibt es mehrfach). */
export const taskKey = title => String(title || '').toLowerCase().replace(/[^a-zäöüß ]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 2).join(' ');

/** Einmal pro Zustand bauen, danach sind Tagespunkte, Dienste und "gibt es schon einen Eintrag?" billig. */
export function buildIndex(st) {
  const day = new Map(), byKey = new Map(), redeemed = {}, duty = new Map(), open = new Map(), frei = new Set(), krank = new Set();
  const push = (map, k, e) => (map.get(k) || map.set(k, []).get(k)).push(e);
  for (const e of st.entries) {
    if (e.task_id === 'frei' && e.status === 'done') { frei.add(`${e.member_id}|${e.period}`); if (e.note === 'krank') krank.add(`${e.member_id}|${e.period}`); }
    if (e.status !== 'rejected' && isDuty(e)) {
      push(duty, `${e.member_id}|${dutyDay(e)}`, e);
      if (isOpen(e)) push(open, e.member_id, e);
    }
    if (e.status !== 'rejected' && e.task_id !== 'adhoc') byKey.set(entryKey(e.task_id, e.period, e.slot), e);
    if (!counts(e, st.settings)) continue;
    if (e.task_id === 'redeem') redeemed[e.member_id] = (redeemed[e.member_id] || 0) + (+e.points || 0);
    if (e.task_id === 'bonus' || e.task_id === 'warn') continue;
    const k = dKey(new Date(e.after_at));
    for (const [id, p] of Object.entries(shares(e))) day.set(`${id}|${k}`, (day.get(`${id}|${k}`) || 0) + p);
  }
  return { day, byKey, redeemed, duty, open, frei, krank };
}
/** Hat die Person an diesem Tag frei bekommen (Admin, Antrag, königlicher Tag, krank)? */
export const hasFrei = (ix, id, d) => ix.frei.has(`${id}|${dKey(d)}`);
/** Krank gemeldet: ein freier Tag mit Vermerk „krank“ (Dienste gehen an die anderen, die Serie bleibt). */
export const isKrank = (ix, id, d) => ix.krank.has(`${id}|${dKey(d)}`);
export const KRANK_TAGE = 3; // so viele Tage am Stück kann man sich selbst krank melden
export const entryFor = (ix, t, d, memberId) => ix.byKey.get(entryKey(t.id, periodOf(t, d), slotOf(t, memberId)));
export const dayPoints = (ix, id, d) => ix.day.get(`${id}|${dKey(d)}`) || 0;
/** Dienste einer Person für einen Tag. Für heute kommen ältere dazu, die noch offen sind (z. B. ein Wochendienst von gestern). */
export function dutiesOn(ix, id, d, today = d) {
  const k = dKey(d), list = ix.duty.get(`${id}|${k}`) || [];
  if (k !== dKey(today)) return list;
  return [...(ix.open.get(id) || []).filter(e => dutyDay(e) < k), ...list];
}
export const openDuties = (ix, id) => ix.open.get(id) || [];
/** Dienste der laufenden Woche bis heute: wie viele es waren und wie viele erledigt sind. */
export function dutyWeek(ix, id, today = new Date()) {
  let total = 0, done = 0;
  for (let i = 0; i < isoDay(today); i++) {
    for (const e of ix.duty.get(`${id}|${dKey(noon(today, i))}`) || []) { total++; if (e.status === 'done') done++; }
  }
  return { total, done };
}

// ---------- Quote (Felix, 11.12.2026) ----------
/** Ab hier ist man rot (gesperrt), und ab hier wieder frei. Unter so vielen Diensten im Zeitraum gibt es keine Quote. */
export const QUOTE = { rot: 60, gelb: 80, frei: 70, min: 3 };
export const quoteFarbe = pct => (pct == null ? '' : pct < QUOTE.rot ? 'bad' : pct < QUOTE.gelb ? 'warn' : 'ok');
/**
 * Wie viel von den eigenen Diensten erledigt wurde, je Tag. Erledigt zählt 1, „nur teilweise“ (beim Prüfen) ½,
 * verpasst, abgelehnt und selbst abgegeben 0. Nicht gezählt: was noch offen ist, Tage mit frei oder krank,
 * und was ein Admin einfach anders verteilt hat.
 */
export function quoteTag(st, id, k) {
  const r = { soll: 0, ist: 0, erledigt: 0, teilweise: 0, verpasst: 0, abgegeben: 0, abgelehnt: 0 };
  const frei = st.entries.some(e => e.task_id === 'frei' && e.status === 'done' && e.member_id === id && e.period === k);
  for (const e of st.entries) {
    if (!isDuty(e) || dutyDay(e) !== k) continue;
    if (e.member_id === id) {
      if (e.status === 'done') { r.soll++; if (e.review === 'nach') { r.ist += 0.5; r.teilweise++; } else { r.ist++; r.erledigt++; } }
      else if (frei) continue;
      else if (e.status === 'missed') { r.soll++; r.verpasst++; }
      else if (e.status === 'rejected' && e.note === 'abgelehnt') { r.soll++; r.abgelehnt++; }
      else if (e.status === 'rejected' && e.note === 'abgegeben') { r.soll++; r.abgegeben++; }
      else if (e.status === 'rejected' && e.note === 'joker') { r.joker = (r.joker || 0) + 1; } // Joker: zählt gar nicht
    } else if (e.vorher === id && !frei) { r.soll++; r.abgegeben++; }
  }
  return r;
}
/** Quote über die letzten n Tage (heute mitgezählt, soweit schon erledigt). pct ist null, wenn es zu wenig Dienste waren. */
export function quote(st, id, today = new Date(), n = 7) {
  const sum = { soll: 0, ist: 0, erledigt: 0, teilweise: 0, verpasst: 0, abgegeben: 0, abgelehnt: 0 }, tage = [];
  for (let i = n - 1; i >= 0; i--) {
    const k = dKey(noon(today, i)), t = quoteTag(st, id, k);
    tage.push({ k, ...t });
    for (const x of Object.keys(sum)) sum[x] += t[x];
  }
  return { ...sum, tage, pct: sum.soll >= QUOTE.min ? Math.round((100 * sum.ist) / sum.soll) : null };
}
/** Ist die Person gerade gesperrt (rot)? Der Server führt die Liste (meta „sperren“). */
export const gesperrt = (st, id) => !!st?.sperren?.[id];

/** Punktekonto: was an den letzten 35 Tagen über dem Tagesziel lag, minus Eingelöstes. */
export function bank(ix, m, st, today = new Date()) {
  let earned = 0;
  for (let i = 1; i <= 35; i++) { const d = noon(today, i); earned += Math.max(0, dayPoints(ix, m.id, d) - goalOf(st, m, d)); }
  return Math.max(0, earned - (ix.redeemed[m.id] || 0));
}
/**
 * Serie: Tage am Stück, die geschafft sind. Jeder Tag nach seinen eigenen Regeln: mit Dienstplan alle Dienste
 * erledigt, ohne das Tagesziel erreicht. Freie Tage und Tage ohne Dienste zählen nicht mit und brechen nichts ab.
 * Heute zählt, sobald er geschafft ist; solange nicht, bricht er auch nichts ab.
 */
export function streak(ix, m, st, today = new Date()) {
  let n = 0;
  for (let i = 0; i <= 60; i++) {
    const s = dayState(st, ix, m, noon(today, i), today);
    if (s === 'ok') n++;
    else if (s !== 'frei' && s !== 'now') break;
  }
  return n;
}
function sumBy(st, match) {
  const pts = {}, cnt = {}, warn = {}, bonus = {};
  for (const m of st.members) { pts[m.id] = 0; cnt[m.id] = 0; warn[m.id] = 0; bonus[m.id] = 0; }
  for (const e of st.entries) {
    if (!counts(e, st.settings) || NOT_WEEK.has(e.task_id) || !match(new Date(e.after_at))) continue;
    const bag = e.task_id === 'warn' ? warn : e.task_id === 'bonus' ? bonus : cnt;
    for (const [id, p] of Object.entries(shares(e))) { pts[id] = (pts[id] || 0) + p; bag[id] = (bag[id] || 0) + 1; }
  }
  return { pts, cnt, warn, bonus };
}
/** Punkte eines Tages, einer Woche, eines Monats: Aufgaben, Belohnungen und Abmahnungen. Überall dieselbe Rechnung. */
export const dayTotals = (st, d = new Date()) => { const k = dKey(d); return sumBy(st, x => dKey(x) === k); };
export const weekPoints = (st, d = new Date()) => { const wk = weekKey(d); return sumBy(st, x => weekKey(x) === wk); };
export const monthPoints = (st, d = new Date()) => { const mk = mKey(d); return sumBy(st, x => mKey(x) === mk); };

// ---------- Ringe und Gold (Felix, 11.12.2026: keine Punkte mehr zu sehen, stattdessen Ringe) ----------
// Weißer Ring: wie viel von den eigenen Diensten erledigt ist. Goldring: der eigene Anteil an allem, was die Familie
// zusätzlich gemacht hat (Extras). Intern bleibt der Wert einer Aufgabe ihre Punktzahl (≈ 5 Minuten je Punkt);
// die sieht aber niemand mehr. Belohnungen geben Gold, Strafen und Abmahnungen nehmen Gold.
/** Gold je Person in einem Zeitraum (match prüft das Datum). Dienste zählen nicht als Gold, sie füllen den weißen Ring. */
export function goldBy(st, match) {
  const g = {}, bonus = new Map((st.tasks || []).filter(t => +t.bonus > 0).map(t => [t.id, +t.bonus]));
  for (const m of st.members) g[m.id] = 0;
  for (const e of st.entries) {
    if (!counts(e, st.settings) || NOT_WEEK.has(e.task_id) || !match(new Date(e.after_at))) continue;
    const b = bonus.get(e.task_id) || 0; // Extra-Gold einer Aufgabe gibt es auch, wenn sie ein Dienst ist
    if (isDuty(e) && !b) continue;
    for (const [id, p] of Object.entries(shares({ ...e, points: (isDuty(e) ? 0 : +e.points || 0) + b }))) g[id] = (g[id] || 0) + p;
  }
  return g;
}
/** Wie viel Gold eine Aufgabe bringt, in drei Stufen (für die Anzeige, Punkte sieht niemand): 1 wenig, 2 mittel, 3 viel. */
/** Wie viel Gold eine Aufgabe bringt (Dienste nur ihr Extra-Gold). */
export const goldWert = t => (t?.pflicht ? 0 : ptsOf(t)) + (+t?.bonus || 0);
export const goldStufe = t => { const p = goldWert(t); return p <= 0 ? 0 : p <= 2 ? 1 : p <= 5 ? 2 : 3; };
/** Anteil am Gold (0 bis 1) je Person: nur wer mehr als nichts hat, bekommt ein Stück vom Ring. */
export function goldShares(g) {
  const pos = Object.fromEntries(Object.entries(g).map(([id, v]) => [id, Math.max(0, v)]));
  const sum = Object.values(pos).reduce((a, b) => a + b, 0);
  return Object.fromEntries(Object.entries(pos).map(([id, v]) => [id, sum ? v / sum : 0]));
}
export const goldDay = (st, d = new Date()) => { const k = dKey(d); return goldBy(st, x => dKey(x) === k); };
/** Gold der letzten n Tage (wie die Quote rollierend, heute mitgezählt). */
export const goldTage = (st, d = new Date(), n = 7) => { const von = dKey(noon(d, n - 1)), bis = dKey(d); return goldBy(st, x => { const k = dKey(x); return k >= von && k <= bis; }); };
/** Weißer Ring heute: Anteil erledigter Dienste (mit Dienstplan) oder des Tagesziels (ohne). null = heute nichts zu tun. */
export function ringHeute(per) {
  if (!per || per.frei || per.krank) return null;
  if (per.duties?.length) return per.dutiesDone / per.duties.length;
  if (per.goal > 0) return Math.min(1, per.goalPts / per.goal);
  return null;
}

// ---------- Joker (ersetzen das Punkte-Einlösen) ----------
/** Eine Woche (Mo–So) ist golden, wenn alle Dienste erledigt waren (mindestens 3, frei und krank zählen nicht). */
export function goldeneWoche(st, id, monday) {
  const sonntag = noon(monday, -6), q = quote(st, id, sonntag, 7);
  return q.soll >= QUOTE.min && q.ist === q.soll;
}
export const JOKER_MAX = 2;
/** Joker: je goldene Woche einer (aus den letzten 8 Wochen), minus eingesetzte, höchstens 2 auf einmal. */
export function joker(st, id, today = new Date()) {
  const montag = noon(today, isoDay(today) - 1);
  let verdient = 0;
  for (let w = 1; w <= 8; w++) if (goldeneWoche(st, id, noon(montag, 7 * w))) verdient++;
  const von = dKey(noon(montag, 56));
  const benutzt = st.entries.filter(e => e.member_id === id && e.status === 'rejected' && e.note === 'joker' && dutyDay(e) >= von).length;
  return Math.max(0, Math.min(JOKER_MAX, verdient - benutzt));
}

/**
 * König/Königin der Woche: wer in der Vorwoche das meiste Gold geholt hat, und zwar nur, wer dabei mindestens 90 %
 * der eigenen Dienste geschafft hat (oder keine hatte). Ohne Gold gibt es keine Majestät.
 */
export function royals(st, d = new Date()) {
  const vor = noon(d, 7), sonntag = noon(vor, isoDay(vor) - 7);
  const wk = weekKey(vor), g = goldBy(st, x => weekKey(x) === wk);
  const act = st.members.filter(m => m.active && (() => { const q = quote(st, m.id, sonntag, 7); return q.pct == null || q.pct >= 90; })());
  const max = Math.max(0, ...act.map(m => g[m.id] || 0));
  return max <= 0 ? [] : act.filter(m => (g[m.id] || 0) === max).map(m => ({ m, pts: max }));
}
export const royalDayTaken = (st, m, d = new Date()) => st.entries.find(e => e.task_id === 'frei' && e.member_id === m.id && e.note === 'royal' && e.status === 'done' && weekKey(new Date(e.after_at)) === weekKey(d));
export const royalTitle = m => ({ k: 'König', q: 'Königin' })[m.titel] || 'Majestät';

/** Tagesstand für das Wochenraster: ok | teil | miss | frei | future | now */
export function dayState(st, ix, m, d, today = new Date(), since = '') {
  const k = dKey(d), tk = dKey(today);
  if (k > tk || k < since) return 'future'; // "since": Tage, bevor es überhaupt Einträge gab, bleiben leer
  if (hasFrei(ix, m.id, d) || isAway(m, d)) return 'frei';
  if (planFor(st, m, d, today)) {
    const ds = dutiesOn(ix, m.id, d, today), done = ds.filter(e => e.status === 'done').length;
    if (!ds.length) return 'frei';
    if (done === ds.length) return 'ok';
    if (k === tk) return 'now';
    return done ? 'teil' : 'miss';
  }
  const g = goalOf(st, m, d), p = dayPoints(ix, m.id, d);
  if (g <= 0) return 'frei';
  if (p >= g) return 'ok';
  if (k === tk) return 'now';
  return p > 0 ? 'teil' : 'miss';
}
