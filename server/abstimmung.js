// Abstimmungen (Felix, 11.12.2026): Krank melden, frei geben und Regeln ändern gelten erst, wenn ALLE Admins
// zugestimmt haben. Wer es vorschlägt und Admin ist, hat damit schon zugestimmt. Ein Nein reicht zum Ablehnen.
// Gespeichert als Antrag (antraege.kind 'abstimmung'): vorschlag = was passiert, stimmen = { Personenkennung: true/false }.
// Claude zählt nicht als Admin: Nur echte Personen mit der Rolle Admin stimmen ab.
// Freigabe (Felix, 11.12.2026, für Admins unter Aufsicht): Was der Person selbst nützt, braucht nur EINEN anderen
// Admin. Die Person selbst stimmt dabei nicht mit, das erste Ja oder Nein eines anderen Admins entscheidet.
import { randomUUID } from 'node:crypto';
import { q, row, out, insert, patch } from './db.js';
import { Fail, now, logCtx, emit, emitTo } from './core.js';
import { notify } from './push.js';

/** Was beim Annehmen passiert, je Art (regeln, person, krank, frei). Trägt api.js ein. */
const APPLY = {};
export const wennAngenommen = (art, fn) => { APPLY[art] = fn; };

/** Wer abstimmt: alle aktiven Admins (echte Personen, nicht Claude). */
export const adminIds = () => q.all("select id from members where role = 'admin' and active = 1 order by sort, name").map(m => m.id);
const nameOf = id => row('members', id)?.name || (id === 'claude' ? 'Claude' : 'Jemand');
const names = ids => ids.map(nameOf).join(', ').replace(/, ([^,]*)$/, ' und $1');
const parse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };

const vorschlagOf = a => (typeof a.vorschlag === 'object' && a.vorschlag ? a.vorschlag : parse(a.vorschlag, {}));
/** Nur Freigabe: ein anderer Admin reicht. */
export const istFreigabe = a => !!vorschlagOf(a).freigabe;
/** Wer abstimmen darf: alle Admins, bei einer Freigabe alle außer der Person, um die es geht. */
export const waehler = a => adminIds().filter(i => !istFreigabe(a) || (i !== a.by && i !== a.member_id));
/** Stand einer Abstimmung: wer dafür, wer dagegen, wer fehlt noch. */
export function stand(a) {
  const st = typeof a.stimmen === 'object' && a.stimmen ? a.stimmen : parse(a.stimmen, {}), ids = waehler(a);
  return { ja: ids.filter(i => st[i] === true), nein: ids.filter(i => st[i] === false), fehlt: ids.filter(i => !(i in st)) };
}
const oder = ids => ids.map(nameOf).join(', ').replace(/, ([^,]*)$/, ' oder $1');
export const standText = a => {
  const s = stand(a);
  if (istFreigabe(a) && !s.ja.length && !s.nein.length) return `wartet auf ${oder(s.fehlt)} (einer reicht)`;
  return [s.ja.length && `dafür: ${names(s.ja)}`, s.nein.length && `dagegen: ${names(s.nein)}`, s.fehlt.length && `fehlt noch: ${names(s.fehlt)}`].filter(Boolean).join('; ');
};

function log(me, text) {
  const r = q.run('insert into log (at, member_id, text) values (?, ?, ?)', now(), me.id, text + logCtx.suffix);
  emit('log', row('log', Number(r.lastInsertRowid)), { adminOnly: true });
}
const emitA = a => {
  a = out('antraege', a);
  emitTo(a.member_id, 'antraege', a);
  if (a.by && a.by !== a.member_id) emitTo(a.by, 'antraege', a);
};

/**
 * Eine Änderung zur Abstimmung stellen. art: regeln | person | krank | frei, member_id: um wen es geht,
 * text: was passieren soll (für Menschen), daten: was beim Annehmen ausgeführt wird.
 * Gibt es nur einen Admin und schlägt der es vor, gilt es sofort.
 */
export function vorschlagen(me, { art, member_id, text, daten, freigabe = false }) {
  if (!APPLY[art]) throw new Error('Unbekannte Abstimmung ' + art);
  const vorschlag = JSON.stringify({ art, ...daten, ...(freigabe ? { freigabe: true } : {}) });
  const same = q.get("select id from antraege where kind = 'abstimmung' and status = 'offen' and vorschlag = ?", vorschlag);
  if (same) throw new Fail(409, 'Darüber wird schon abgestimmt. Die anderen Admins müssen noch zustimmen.');
  const id = randomUUID().slice(0, 8), stimmen = !freigabe && adminIds().includes(me.id) ? { [me.id]: true } : {};
  insert('antraege', { id, member_id: member_id || me.id, kind: 'abstimmung', reason: text, status: 'offen', by: me.id, created_at: now(), vorschlag, stimmen: JSON.stringify(stimmen) });
  log(me, freigabe ? `möchte: ${text} (unter Aufsicht: gilt erst, wenn ein anderer Admin zustimmt)` : `möchte: ${text} (Abstimmung, alle Admins müssen zustimmen)`);
  const a = auswerten(id, me);
  if (a.status === 'offen') {
    const s = stand(a);
    notify(s.fehlt, freigabe ? `Freigabe für ${me.name}` : `Abstimmung von ${me.name}`, freigabe ? `${text}. Gilt erst, wenn einer von euch zustimmt.` : `${text}. Gilt erst, wenn alle Admins zustimmen.`);
  }
  return { abstimmung: a, angenommen: a.status === 'angenommen', freigabe, fehlt: stand(a).fehlt.map(nameOf) };
}

/** Ein Admin stimmt ab. Alle dafür: wird ausgeführt. Einer dagegen: abgelehnt. */
export function abstimmen(me, id, ja, note = '') {
  const a = row('antraege', String(id ?? '').slice(0, 64));
  if (!a || a.kind !== 'abstimmung') throw new Fail(404, 'Diese Abstimmung gibt es nicht');
  if (a.status !== 'offen') throw new Fail(409, 'Darüber ist schon entschieden');
  if (!adminIds().includes(me.id)) throw new Fail(403, 'Abstimmen dürfen nur die Admins selbst');
  if (!waehler(a).includes(me.id)) throw new Fail(403, 'Darüber entscheiden die anderen Admins');
  const st = parse(a.stimmen, {});
  st[me.id] = !!ja;
  patch('antraege', a.id, { stimmen: JSON.stringify(st), note: String(note || '').trim().slice(0, 200) || a.note });
  log(me, `stimmt ${ja ? 'zu' : 'dagegen'}: ${a.reason}`);
  return auswerten(a.id, me);
}

/** Nachzählen: fertig, wenn einer dagegen ist oder alle aktiven Admins zugestimmt haben (Freigabe: einer). */
function auswerten(id, me) {
  const a = out('antraege', row('antraege', id)), s = stand(a);
  if (s.nein.length) {
    patch('antraege', a.id, { status: 'abgelehnt', decided_by: s.nein[0], decided_at: now() });
    log(me, `Abstimmung abgelehnt (${names(s.nein)} dagegen): ${a.reason}`);
    notify([...new Set([a.by, a.member_id])].filter(x => x && x !== me.id), 'Abgelehnt', `${a.reason} (${names(s.nein)} war dagegen)`);
  } else if (istFreigabe(a) ? s.ja.length : !s.fehlt.length) {
    APPLY[a.vorschlag.art](a.vorschlag, row('members', a.by) || me, a);
    patch('antraege', a.id, { status: 'angenommen', decided_by: me.id, decided_at: now() });
    log(me, istFreigabe(a) ? `hat freigegeben (${names(s.ja)} dafür): ${a.reason}` : `Abstimmung angenommen (alle Admins dafür): ${a.reason}`);
    notify([...new Set([a.by, a.member_id])].filter(x => x && x !== me.id), istFreigabe(a) ? `${names(s.ja)} hat zugestimmt` : 'Alle Admins sind dafür', a.reason);
  } else { emitA(a); return a; }
  const done = out('antraege', row('antraege', a.id));
  emitA(done);
  return done;
}

/** Was eine Antwort über die Abstimmung sagt (App und Claude). */
export function antwortText(r) {
  if (r.angenommen) return 'Gilt ab sofort.';
  if (r.freigabe) return `Gilt erst, wenn einer der anderen Admins zustimmt: ${r.fehlt.join(' oder ')}.`;
  return `Gilt erst, wenn alle Admins zustimmen. Es fehlen noch: ${r.fehlt.join(', ')}.`;
}
