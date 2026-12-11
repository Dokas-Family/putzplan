// Quote, Sperre bei Rot und Nachholpflicht (Felix, 11.12.2026).
// Quote: wie viel von den eigenen Diensten in den letzten 7 Tagen erledigt wurde (Rechnung in shared/logic.js).
// Unter 60 % ist man rot: keine Extras, kein Punkte-Einlösen, kein freier Tag, bis die Quote wieder bei 70 % ist.
// Nachholpflicht: Ein verpasster Dienst kommt am nächsten Tag zusätzlich zur selben Person zurück.
import { randomUUID } from 'node:crypto';
import { q, row, insert, getMeta, setMeta, logicState } from './db.js';
import { emit, now, Fail } from './core.js';
import { notify } from './push.js';
import * as L from '../shared/logic.js';

const pctText = p => (p == null ? 'keine Quote' : `${p} %`);
function sysLog(text) {
  const r = q.run('insert into log (at, member_id, text) values (?, ?, ?)', now(), L.SYSTEM.id, text);
  emit('log', q.get('select * from log where id = ?', Number(r.lastInsertRowid)), { adminOnly: true });
}
const admins = st => st.members.filter(m => m.role === 'admin' && m.active).map(m => m.id);

// ---------- Sperre ----------
export const sperren = () => getMeta('sperren') || {};
/** Rechnet für alle die Quote nach und sperrt (unter 60 %) oder entsperrt (ab 70 %). */
export function sperrenPruefen(d = new Date()) {
  const st = logicState();
  if (!L.planOn(st.settings, d)) return;
  const alt = sperren(), neu = { ...alt };
  for (const m of st.members) {
    if (!m.active || m.system) continue;
    const { pct, verpasst, abgegeben, abgelehnt } = L.quote(st, m.id, d, 7);
    if (!alt[m.id] && pct != null && pct < L.QUOTE.rot) {
      neu[m.id] = { seit: now(), pct };
      sysLog(`hat ${m.name} gesperrt: Quote der letzten 7 Tage ${pct} % (unter ${L.QUOTE.rot} %; ${verpasst} verpasst, ${abgegeben} abgegeben, ${abgelehnt} abgelehnt). Keine Extras, kein Punkte-Einlösen, kein freier Tag, bis die Quote wieder bei ${L.QUOTE.frei} % ist. Familienregel von Felix, 11.12.2026`);
      notify(m.id, 'Deine Quote ist rot 🔴', `Nur ${pct} % deiner Dienste in den letzten 7 Tagen erledigt. Bis du wieder bei ${L.QUOTE.frei} % bist: keine Extras, kein Einlösen, kein freier Tag.`);
      notify(admins(st).filter(a => a !== m.id), `${m.name} ist rot`, `Quote ${pct} % in den letzten 7 Tagen.`);
    } else if (alt[m.id] && (pct == null || pct >= L.QUOTE.frei)) {
      delete neu[m.id];
      sysLog(`hat die Sperre von ${m.name} aufgehoben: Quote der letzten 7 Tage ${pctText(pct)}`);
      notify(m.id, 'Sperre aufgehoben 🟢', `Deine Quote ist wieder bei ${pctText(pct)}. Extras und alles andere gehen wieder.`);
    } else if (alt[m.id]) neu[m.id] = { ...alt[m.id], pct };
  }
  if (JSON.stringify(neu) === JSON.stringify(alt)) return;
  setMeta('sperren', neu);
  emit('sperren', neu);
}
let timer = null;
/** Nach einer Änderung an Diensten: gleich nachrechnen (gebündelt, nicht bei jedem Klick einzeln). */
export function sperrenBald() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; try { sperrenPruefen(); } catch (e) { console.error('Sperren:', e); } }, 1500);
  timer.unref?.();
}
/** Wirft, wenn die Person gerade gesperrt ist. was: z. B. „Extras“. */
export function nichtGesperrt(me, was) {
  const s = sperren()[me.id];
  if (s) throw new Fail(403, `${was} geht gerade nicht: Deine Quote der letzten 7 Tage ist rot (${pctText(s.pct)}). Erst deine Dienste, ab ${L.QUOTE.frei} % geht es wieder.`);
}

// ---------- Strafpunkte (Felix, 11.12.2026: „nur teilweise oder gar nicht gemacht: Punkte abziehen“) ----------
/** Punkte, um die es bei einem Eintrag geht: die der Aufgabe, bei Eigenem die eingetragenen. */
export const punkteVon = e => { const t = e.task_id && row('tasks', e.task_id); return Math.max(1, t ? L.ptsOf(t) : Math.abs(+e.points || 0) || 2); };
/**
 * Strafe als Abmahnung von Claude (zählt in Woche und Monat, wie eine Abmahnung). Verknüpft über note „strafe:<Eintrag>“,
 * damit sie verschwindet, wenn das Urteil geändert wird. Gibt die Kennung zurück.
 */
export function strafe(e, punkte, grund, { melden = true } = {}) {
  if (!e?.member_id || punkte <= 0) return null;
  if (q.get("select id from entries where task_id = 'warn' and status = 'done' and note = ? and title = ?", 'strafe:' + e.id, grund)) return null; // schon bestraft
  const id = randomUUID(), iso = now();
  insert('entries', { id, task_id: 'warn', title: grund, member_id: e.member_id, period: L.dKey(new Date()), slot: id, status: 'done', points: -punkte, note: 'strafe:' + e.id, after_at: iso, created_at: iso, created_by: L.SYSTEM.id, helpers: [] });
  emit('entries', row('entries', id));
  if (melden) notify(e.member_id, `−${punkte} Punkte`, grund);
  return id;
}
/** Strafen zu einem Eintrag zurücknehmen (z. B. Urteil auf „Passt“ geändert). Gibt die Kennungen zurück. */
export function strafenWeg(entryId) {
  const ids = q.all("select id from entries where task_id = 'warn' and status = 'done' and note = ?", 'strafe:' + entryId).map(r => r.id);
  for (const id of ids) { q.run("update entries set status = 'rejected' where id = ?", id); emit('entries', row('entries', id)); }
  return ids;
}

// ---------- Nachholpflicht ----------
const MAX_TAGE = 14; // länger als zwei Wochen wird nichts nachgeschleppt
export const nachholListe = () => getMeta('nachholen') || [];
/** Ein verpasster Dienst: morgen zusätzlich wieder an dieselbe Person. */
export function nachholenMerken(e, d = new Date()) {
  if (!e?.member_id || !e.task_id || e.task_id === 'adhoc') return;
  const list = nachholListe();
  if (list.some(x => x.member_id === e.member_id && x.task_id === e.task_id)) return;
  const seit = String(e.note || '').startsWith('nachholen:') ? e.note.slice(10) : L.dutyDay(e);
  if (L.dKey(L.noon(d, MAX_TAGE)) > seit) return;
  list.push({ member_id: e.member_id, task_id: e.task_id, title: String(e.title || '').replace(/^Nachholen: /, ''), seit });
  setMeta('nachholen', list);
}
/** Für den Dienstplan: was heute nachzuholen ist, für die Personen, die da sind. Nimmt es aus der Liste. */
export function nachholenHeute(ids, d = new Date()) {
  const list = nachholListe(), grenze = L.dKey(L.noon(d, MAX_TAGE)), heute = [], bleibt = [];
  for (const x of list) {
    if (x.seit < grenze) continue;
    (ids.includes(x.member_id) ? heute : bleibt).push(x);
  }
  if (heute.length || bleibt.length !== list.length) setMeta('nachholen', bleibt);
  return heute;
}

// ---------- Wochenübersicht für die Admins (Sonntagabend) ----------
export function wochenText(d = new Date()) {
  const st = logicState();
  const zeilen = st.members.filter(m => m.active && !m.system).map(m => ({ m, q: L.quote(st, m.id, d, 7) })).filter(x => x.q.soll > 0).sort((a, b) => (a.q.pct ?? 101) - (b.q.pct ?? 101));
  return zeilen.map(({ m, q }) => `${m.name} ${pctText(q.pct)} (${q.erledigt}/${q.soll}${q.verpasst ? `, ${q.verpasst} verpasst` : ''}${q.abgegeben ? `, ${q.abgegeben} abgegeben` : ''})${sperren()[m.id] ? ' 🔴' : ''}`).join(' · ');
}
export function wochenbericht(d = new Date()) {
  const st = logicState(), text = wochenText(d);
  if (text) notify(admins(st), 'Die Woche im Putzplan', text);
}
