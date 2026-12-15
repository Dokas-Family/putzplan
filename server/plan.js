// Dienstplan: verteilt jeden Morgen die Dienste (die großen Aufgaben) fair auf alle, die da sind.
// Fair heißt: nach Pensum (Gewicht der Person), und wer etwas zuletzt oft gemacht hat, ist seltener wieder dran.
// So landet zum Beispiel die Küche nicht immer bei derselben Person.
// Seit 11.12.2026 (Felix): keine „Nie“-Regeln und keine Bevorzugung, gut gemischt per Zufall. Böden (Aufgaben „nur die
// Kleinen“) bekommen nur die Kinder. Ist jemand krank, fallen seine Dienste weg, nur Hauptdienste (Küche, Bad,
// Wohnzimmer, Esszimmer, Katzen) gehen an andere, und zwar zuerst an wen, der in letzter Zeit öfter krank war.
import { randomUUID, createHash } from 'node:crypto';
import { q, row, out, insert, patch, remove, getMeta, setMeta, settings, logicState } from './db.js';
import { emit, emitDel, emitSettings, emitAll, now } from './core.js';
import { notify } from './push.js';
import { nachholenHeute, nachholenMerken, nachholListe, strafe, strafenWeg, sperrenBald, punkteVon } from './quote.js';
import * as L from '../shared/logic.js';

const tie = s => createHash('sha256').update(s).digest().readUInt32BE(0) / 2 ** 32;
const AB_STUNDE = 4; // vorher wird für den neuen Tag noch nichts verteilt
/**
 * Ab 17 Uhr wird nichts mehr neu verteilt (Felix, 15.12.2026, Mias Wunsch: wer abends nach einer späten Abstimmung
 * plötzlich neue Dienste bekommt, hat keine Chance mehr). Was dann frei wird, bleibt für heute offen für alle.
 * Die Stunde steht nur für die Tests in der Meta „abends_ab“.
 */
export const ABENDS_AB = 17;
export const abends = (d = new Date()) => d.getHours() >= (getMeta('abends_ab') ?? ABENDS_AB);

/** Ab wann gilt der Dienstplan? Beim ersten Einschalten: heute, wenn noch Vormittag ist, sonst ab morgen. */
export function initPlan(d = new Date()) {
  const s = settings();
  if (!s.dienste || s.plan_start) return;
  const env = process.env.PLAN_START;
  setMeta('plan_start', env && /^\d{4}-\d{2}-\d{2}$/.test(env) ? env : L.dKey(L.noon(d, d.getHours() < 12 ? 0 : -1)));
  emitSettings(settings());
}

/** Wer kann an diesem Tag Dienste bekommen? Aktiv, da, Pensum über null und kein freier Tag. */
function people(st, d) {
  const k = L.dKey(d);
  return st.members.filter(m => m.active && L.weight(m, d) > 0 && !st.entries.some(e => e.task_id === 'frei' && e.member_id === m.id && e.status === 'done' && e.period === k));
}
/**
 * Einmalig (wenn es noch keine Dienstplan-Regeln gibt): Dorinas Wünsche vom 18.11.2026 eintragen.
 * Iris bekommt nie Küche, Mia und Iris werden nach Anzahl verteilt, Mia ist tagsüber zuhause und bekommt etwas mehr.
 * Danach ändern Admins das unter Verwaltung → Regeln.
 */
export function seedRegeln() {
  // 18.11.2026: Extras für alle auch trotz Dienstplan (Dorinas Wunsch: wer Müll oder Dreck sieht, macht es schnell weg). Einmalig.
  if (!getMeta('mig_extras_frei')) {
    setMeta('settings', { ...getMeta('settings', {}), extras_sperre: false });
    setMeta('mig_extras_frei', true);
    emitSettings(settings());
  }
  const raw = getMeta('settings', {});
  if (raw.dienst_regeln) return;
  const ms = q.all('select * from members').map(r => out('members', r)), by = n => ms.find(m => m.name?.trim().toLowerCase() === n);
  const regeln = {}, iris = by('iris'), mia = by('mia');
  if (iris) regeln[iris.id] = { ohne: ['Küche'], anzahl: true, mehr: 1 };
  if (mia) regeln[mia.id] = { ohne: [], anzahl: true, mehr: 1.3 };
  setMeta('settings', { ...raw, dienst_regeln: regeln });
  emitSettings(settings());
}

/** Dienste, die wegen einer Krankmeldung heute ausfallen (nicht verteilt werden). */
const skipped = k => { const s = getMeta('plan_skip'); return new Set(s?.day === k ? s.ids : []); };
function skip(k, taskId) { const s = skipped(k); s.add(taskId); setMeta('plan_skip', { day: k, ids: [...s] }); }
/** Dienste, die heute dran oder liegengeblieben sind und die noch niemand hat oder erledigt hat. */
function dueTasks(st, d, ix) {
  const sk = skipped(L.dKey(d));
  return st.tasks.filter(t => t.active && t.pflicht && !t.per_person && !t.proposed_by && !sk.has(t.id) && L.activeOn(t, d) && (L.dueOn(t, d) || L.overdueInPeriod(t, d)) && !L.entryFor(ix, t, d, null));
}
/** Wer darf diesen Dienst bekommen? Böden („nur die Kleinen“) nur die Kinder, Kinder sonst nur Leichtes. */
const darf = (m, t) => (t.kinder ? m.role === 'kind' : m.role !== 'kind' || t.leicht);
/**
 * Wer einen Dienst per Joker eingesetzt oder selbst abgegeben hat, bekommt ihn im selben Zeitraum nicht wieder
 * (Felix, 15.12.2026: Mias Joker für die Sven-Küche kam am nächsten Morgen und noch einmal beim Neu-Verteilen nach
 * Iris' Krankmeldung zu ihr zurück). Einmalige Aufgaben haben immer den Zeitraum „einmal“, kommen also gar nicht wieder.
 */
function abgegeben(st) {
  const weg = new Set();
  for (const e of st.entries) if (e.status === 'rejected' && (e.note === 'joker' || e.note === 'abgegeben')) weg.add(`${e.task_id}|${e.period}|${e.member_id}`);
  return (m, t, period) => weg.has(`${t.id}|${period}|${m.id}`);
}
/** Offene Dienst-Minuten je Person an diesem Tag. */
function loadOf(st, k, ids) {
  const load = Object.fromEntries(ids.map(id => [id, 0])), tasks = new Map(st.tasks.map(t => [t.id, t]));
  for (const e of st.entries) if (e.status !== 'rejected' && L.isDuty(e) && L.isOpen(e) && L.dutyDay(e) === k && load[e.member_id] != null) load[e.member_id] += +tasks.get(e.task_id)?.minutes || 5;
  return load;
}
/**
 * Wer übernimmt einen Hauptdienst von jemandem, der krank ist? Zuerst, wer in den letzten 30 Tagen öfter krank war
 * (zwei Vertretungen gleichen einen Krankentag aus), sonst wer heute am wenigsten hat.
 */
function vertretung(st, d, cands, load, w) {
  if (!cands.length) return null;
  const k = L.dKey(d), von = L.dKey(L.noon(d, 30)), seit = L.noon(d, 30).toISOString();
  const schuld = m => st.entries.filter(e => e.member_id === m.id && e.task_id === 'frei' && e.note === 'krank' && e.status === 'done' && e.period >= von && e.period < k).length
    - 0.5 * st.entries.filter(e => e.member_id === m.id && e.fuer && e.created_by === 'plan' && e.created_at >= seit && e.status !== 'rejected').length;
  return cands.map(m => ({ m, s: schuld(m), l: (load[m.id] || 0) / (w[m.id] || 1) + tie(k + m.id) })).sort((a, b) => (b.s > 0 || a.s > 0 ? b.s - a.s : 0) || a.l - b.l)[0].m;
}

/**
 * Verteilt alle offenen Dienste des Tages. Was schon vergeben ist, bleibt, wie es ist.
 * Liefert die neuen Einträge. "d" ist der Tag (für Tests und die Probe auch ein anderer als heute).
 */
export function makePlan(d = new Date(), st = logicState()) {
  const k = L.dKey(d), ix = L.buildIndex(st);
  const ppl = people(st, d), tasks = dueTasks(st, d, ix).sort((a, b) => b.minutes - a.minutes || a.id.localeCompare(b.id));
  // Wer heute krank ist, zählt beim Verteilen mit: Was auf ihn fiele, fällt aus, Hauptdienste übernimmt jemand anderes
  const krank = st.members.filter(m => m.active && L.weight(m, d) > 0 && L.krankAm(st, m.id, k)), ghost = new Set(krank.map(m => m.id));
  const alle = [...ppl, ...krank.filter(m => !ppl.includes(m))];
  if (!ppl.length) return []; // auch ohne fällige Dienste: Nachholen kommt trotzdem
  const w = Object.fromEntries(alle.map(m => [m.id, L.weight(m, d)])); // nur das Pensum, keine Sonderregeln
  const cost = (id, t) => +t?.minutes || 5;
  const load = Object.fromEntries(alle.map(m => [m.id, 0])); // Minuten, die jemand heute schon hat
  const hist = Object.fromEntries(alle.map(m => [m.id, { min: 0, task: {}, room: {} }])); // die letzten 7 Tage
  const tasksById = new Map(st.tasks.map(t => [t.id, t])), since = L.dKey(L.noon(d, 7));
  for (const e of st.entries) {
    if (e.status === 'rejected' || L.ADMIN_KINDS.has(e.task_id)) continue;
    const t = tasksById.get(e.task_id);
    if (L.isDuty(e) && L.isOpen(e) && L.dutyDay(e) === k && load[e.member_id] != null) load[e.member_id] += cost(e.member_id, t);
    if (e.status !== 'done') continue; // Verpasstes zählt nicht als „schon gemacht“, sonst käme man so drum herum
    const day = L.dKey(new Date(e.after_at));
    if (day < since || day >= k) continue;
    const team = [e.member_id, ...(e.helpers || []).filter(x => x !== e.member_id)];
    for (const id of team) {
      const h = hist[id];
      if (!h) continue;
      h.min += cost(id, t) / team.length;
      const tk = L.taskKey(e.title);
      h.task[tk] = (h.task[tk] || 0) + 1;
      if (t?.room) h.room[t.room] = (h.room[t.room] || 0) + 1;
    }
  }
  const made = [], todayTask = Object.fromEntries(alle.map(m => [m.id, {}]));
  // Nachholpflicht: Verpasstes kommt zusätzlich zur selben Person zurück (zählt nicht zum Pensum, ist obendrauf)
  for (const x of nachholenHeute(ppl.map(m => m.id), d)) {
    const t = st.tasks.find(t2 => t2.id === x.task_id && t2.active);
    if (!t) continue;
    const i = tasks.indexOf(t), regulaer = i >= 0; // ist heute sowieso dran: dann bekommt sie genau diesen
    const e = { id: randomUUID(), task_id: t.id, title: `Nachholen: ${t.title}`, member_id: x.member_id, period: L.periodOf(t, d), slot: regulaer ? '' : `nachholen-${x.member_id}`, status: 'todo', points: 0, created_at: d.toISOString(), created_by: 'plan', helpers: [], note: `nachholen:${x.seit}` };
    try { insert('entries', e); } catch (err) { if (/UNIQUE/i.test(err.message)) continue; throw err; }
    if (regulaer) tasks.splice(i, 1);
    todayTask[x.member_id][L.taskKey(t.title)] = (todayTask[x.member_id][L.taskKey(t.title)] || 0) + 1;
    st.entries.push(out('entries', row('entries', e.id)));
    made.push(row('entries', e.id));
  }
  const weg = abgegeben(st);
  for (const t of tasks) {
    const period = L.periodOf(t, d), cands = alle.filter(m => darf(m, t) && !weg(m, t, period));
    if (!cands.some(m => !ghost.has(m.id))) continue; // heute niemand da, der darf: bleibt offen
    const tk = L.taskKey(t.title);
    let best = null, bestScore = Infinity;
    for (const m of cands) {
      const h = hist[m.id];
      const score = (load[m.id] + cost(m.id, t)) / w[m.id] // heute nach Pensum gleich verteilt
        + (0.3 * h.min) / 7 / w[m.id] // wer zuletzt viel gemacht hat, bekommt etwas weniger
        + 3 * Math.min(3, h.task[tk] || 0) // dieselbe Aufgabe wandert weiter …
        + 25 * (todayTask[m.id][tk] || 0) // … und dreimal Spülmaschine am selben Tag geht nicht an eine Person
        + 8 * tie(k + t.id + m.id + Date.now()); // gut gemischt: Zufall, niemand wird bevorzugt
      if (score < bestScore) { bestScore = score; best = m; }
    }
    todayTask[best.id][tk] = (todayTask[best.id][tk] || 0) + 1;
    load[best.id] += cost(best.id, t);
    let wer = best, fuer = null;
    if (ghost.has(best.id)) { // fiele auf jemanden, der krank ist
      if (!L.istHaupt(t)) { skip(k, t.id); continue; } // fällt heute aus
      wer = vertretung(st, d, cands.filter(m => !ghost.has(m.id)), load, w);
      if (!wer) continue;
      fuer = best.id;
      load[wer.id] += cost(wer.id, t);
    }
    const e = { id: randomUUID(), task_id: t.id, title: t.title, member_id: wer.id, period: L.periodOf(t, d), slot: '', status: 'todo', points: 0, created_at: d.toISOString(), created_by: 'plan', helpers: [], fuer };
    try { insert('entries', e); } catch (err) { if (/UNIQUE/i.test(err.message)) continue; throw err; }
    st.entries.push(out('entries', row('entries', e.id)));
    made.push(row('entries', e.id));
  }
  for (const e of made) emit('entries', e);
  return made;
}

/** Dienste, deren Zeitraum vorbei ist und die keiner angefangen hat, gelten als verpasst. */
export function expire(d = new Date()) {
  const k = L.dKey(d), straf = {};
  for (const r of q.all("select * from entries where status = 'todo'")) {
    const e = out('entries', r);
    if (!L.isDuty(e)) continue;
    const t = e.task_id === 'adhoc' ? null : row('tasks', e.task_id);
    const over = t ? e.period !== L.periodOf(out('tasks', t), d) : e.period < k;
    if (!over) continue;
    patch('entries', e.id, { status: 'missed' });
    emit('entries', row('entries', e.id));
    // Nachholpflicht, außer die Person hatte an dem Tag frei oder war krank
    if (q.get("select id from entries where task_id = 'frei' and status = 'done' and member_id = ? and period = ?", e.member_id, L.dutyDay(e))) continue;
    nachholenMerken(e, d);
    // Strafe: die Punkte des Dienstes werden abgezogen (Nachholen bringt sie wieder)
    const n = punkteVon(e);
    if (strafe(e, n, `Verpasst: ${e.title}`, { melden: false })) (straf[e.member_id] ||= []).push([e.title, n]);
  }
  for (const [id, l] of Object.entries(straf)) notify(id, l.length === 1 ? 'Dienst verpasst' : `${l.length} Dienste verpasst`, `${l.map(x => x[0]).join(', ')}. Kostet Gold. Heute zusätzlich nachholen.`);
}

const list = es => es.map(e => e.title.replace(/\s*\(.*?\)\s*/g, ' ').trim()).join(', ');
/** Jedem sagen, welche Dienste er (neu) hat. */
export function tell(entries, title = 'Deine Dienste heute') {
  const by = {};
  for (const e of entries) (by[e.member_id] ||= []).push(e);
  for (const [id, es] of Object.entries(by)) notify(id, title, list(es));
}

/** Einmal pro Tag (ab 4 Uhr): Verpasstes markieren, dann verteilen. Mit force auch ein zweites Mal (Admins: „neu verteilen“). */
export function ensurePlan(d = new Date(), { force = false } = {}) {
  const s = settings(), k = L.dKey(d);
  if (!L.planOn(s, d) || (!force && (d.getHours() < AB_STUNDE || getMeta('plan_day') === k))) return [];
  setMeta('plan_day', k);
  expire(d);
  const made = makePlan(d);
  if (!force && d.getHours() >= 7) tell(made); // der Morgen-Wecker um 7 hat schon geläutet
  return made;
}

/** Unangefangene Plan-Dienste von heute wieder einsammeln (nur von "memberId" oder von allen). */
export function takeBack(d = new Date(), memberId = null) {
  const k = L.dKey(d), gone = [];
  for (const r of q.all("select * from entries where status = 'todo' and created_by = 'plan' and fuer is null")) { // Übernommenes bleibt, wo es ist
    if (L.dutyDay(r) !== k || (memberId && r.member_id !== memberId)) continue;
    remove('entries', r.id);
    emitDel('entries', r.id);
    if (String(r.note || '').startsWith('nachholen:')) nachholenMerken(r, d); // bleibt nachzuholen, nur nicht heute
    gone.push(r);
  }
  return gone;
}
/**
 * Eine Krankmeldung gilt erst im Nachhinein (Felix, 15.12.2026, Iris war am 14.12. krank und es wurde zu spät
 * abgestimmt): Was an dem Tag liegen blieb, zählt nicht. Die Strafen dafür gehen zurück, und was deswegen nachzuholen
 * ist, fällt weg, auch „Nachholen: …“ von heute. War so ein Dienst heute ohnehin dran, wird er neu verteilt (ab 17 Uhr
 * nicht mehr, dann bleibt er offen).
 * Angefangenes und Erledigtes bleibt. In der Quote zählt der Tag durch den Krank-Eintrag von selbst nicht mehr.
 */
export function krankNachtrag(memberId, k, d = new Date()) {
  const res = { strafen: 0, nachholen: 0 }, nach = 'nachholen:' + k;
  for (const r of q.all("select * from entries where member_id = ? and status = 'missed'", memberId)) {
    const e = out('entries', r), spaeter = e.note === nach;
    if (!L.isDuty(e) || (!spaeter && L.dutyDay(e) !== k)) continue;
    res.strafen += strafenWeg(e.id).length;
    if (spaeter) { patch('entries', e.id, { status: 'rejected' }); emit('entries', row('entries', e.id)); } // an einem späteren Tag wieder liegen geblieben
  }
  const list = nachholListe(), bleibt = list.filter(x => !(x.member_id === memberId && x.seit === k));
  if (bleibt.length !== list.length) { setMeta('nachholen', bleibt); res.nachholen += list.length - bleibt.length; }
  let neu = false;
  for (const r of q.all("select * from entries where member_id = ? and status = 'todo' and note = ?", memberId, nach)) {
    remove('entries', r.id);
    emitDel('entries', r.id);
    res.nachholen++;
    if (!r.slot) neu = true; // war heute ohnehin dran: jemand muss ihn machen
  }
  if (neu && L.planOn(settings(), d) && !abends(d)) tell(makePlan(d), 'Neuer Dienst für dich');
  sperrenBald(); // die Woche neu rechnen: ohne den Tag ist die Person vielleicht nicht mehr rot
  return res;
}
/**
 * Tagesregeln festschreiben (beim Start und jede Stunde, also kurz nach Mitternacht für den neuen Tag):
 * Tagesziel und Dienstplan an/aus je Person für heute und alle fehlenden Tage der letzten zwei Wochen.
 * Was schon festgeschrieben ist, bleibt. So gelten geänderte Regeln erst ab dem nächsten Tag.
 */
export function fixDays(d = new Date()) {
  const s = settings(), members = q.all('select * from members').map(r => out('members', r)), iso = now();
  for (let i = 14; i >= 0; i--) {
    const day = L.noon(d, i);
    for (const m of members) {
      const id = L.tagKey(m.id, day);
      if (row('tage', id)) continue;
      insert('tage', { id, member_id: m.id, day: L.dKey(day), goal: L.dayGoal({ ...m, away_from: null, away_to: null }, day, s), plan: L.planOn(s, day) ? 1 : 0, created_at: iso });
      emitAll({ t: 'tage', row: out('tage', row('tage', id)) });
    }
  }
}
/**
 * Jemand hat heute doch frei (oder ist weg): seine Dienste gehen an die anderen. Ist die Person krank, gehen nur die
 * Hauptdienste an andere (zuerst an wen, der öfter krank war), alles andere fällt heute aus. Ab 17 Uhr bekommt sie
 * niemand mehr zugeteilt, sie bleiben für heute offen.
 */
export function freeUp(memberId, d = new Date()) {
  if (!L.planOn(settings(), d)) return;
  const gone = takeBack(d, memberId), name = row('members', memberId)?.name || 'jemand';
  if (!gone.length || abends(d)) return; // abends bleiben die Dienste offen, niemand bekommt sie zugeteilt
  const st = logicState(), k = L.dKey(d);
  if (!L.krankAm(st, memberId, k)) return tell(makePlan(d, st), `Neuer Dienst, ${name} hat frei`);
  const tasks = new Map(st.tasks.map(t => [t.id, t])), ppl = people(st, d), made = [];
  const load = loadOf(st, k, ppl.map(m => m.id)), w = Object.fromEntries(ppl.map(m => [m.id, L.weight(m, d)])), weg = abgegeben(st);
  for (const r of gone) {
    const t = tasks.get(r.task_id);
    if (!t || !L.istHaupt(t)) { if (t) skip(k, t.id); continue; }
    const wer = vertretung(st, d, ppl.filter(m => darf(m, t) && !weg(m, t, r.period)), load, w);
    if (!wer) continue;
    const e = { id: randomUUID(), task_id: t.id, title: r.title, member_id: wer.id, period: r.period, slot: r.slot || '', status: 'todo', points: 0, created_at: now(), created_by: 'plan', helpers: [], fuer: memberId };
    try { insert('entries', e); } catch (err) { if (/UNIQUE/i.test(err.message)) continue; throw err; }
    load[wer.id] += +t.minutes || 5;
    st.entries.push(out('entries', row('entries', e.id)));
    made.push(row('entries', e.id));
    emit('entries', row('entries', e.id));
  }
  tell(made, `Vertretung, ${name} ist krank`);
}
