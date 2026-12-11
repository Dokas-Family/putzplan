// Mogeln melden (Felix, 11.12.2026): Wer sieht, dass jemand mogelt, meldet es anonym mit Beweisvideo und Begründung.
// Die Admins bekommen die Meldung als Pflicht-Fenster und entscheiden: bestätigen mit Strafe oder abweisen.
// Die anderen Admins bestätigen danach mit „OK“, die bestrafte Person mit „Verstanden“. Wer gemeldet hat,
// steht nur in der Datenbank (gegen Falschmeldungen) und wird nie an die App oder an Claude gegeben.
// Dazu die Durchsagen: Sie bleiben gespeichert und liegen bei allen als Fenster über der App, bis sie gelesen sind.
import { randomUUID } from 'node:crypto';
import { q, row } from './db.js';
import { on, Fail, now, emit, emitOnly, logCtx } from './core.js';
import { notify } from './push.js';
import { strafe, strafenWeg, punkteVon } from './quote.js';
import * as L from '../shared/logic.js';

const GOLD = { keine: 0, wenig: 6, mittel: 12, hart: 25 };
const TAGE = 14; // so lange bleiben entschiedene Meldungen in der App sichtbar
const str = (v, n) => String(v ?? '').trim().slice(0, n);
const nameOf = id => row('members', id)?.name || 'Jemand';
const admins = () => q.all("select id from members where role = 'admin' and active = 1").map(m => m.id);
const aktive = () => q.all('select id, role from members where active = 1');
const json = v => { try { return JSON.parse(v || '{}') || {}; } catch { return {}; } };
const seit = () => new Date(Date.now() - TAGE * 864e5).toISOString();

function log(me, text) {
  const r = q.run('insert into log (at, member_id, text, undo) values (?, ?, ?, ?)', now(), me?.id || L.SYSTEM.id, text + (logCtx.suffix || ''), null);
  emit('log', row('log', Number(r.lastInsertRowid)), { adminOnly: true });
}
const meldung = id => { const r = q.get('select * from meldungen where id = ?', id); if (!r) throw new Fail(404, 'Meldung nicht gefunden'); return r; };

/** Was eine Person von den Meldungen sieht. Wer gemeldet hat, steht nie drin (nur „mine“ für die eigene). */
export function meldungenFor(me) {
  if (!me) return [];
  const rows = q.all("select * from meldungen where status <> 'video' and (status = 'offen' or decided_at >= ? or (status = 'bestaetigt' and strafe_bis >= ?)) order by at desc limit 60", seit(), L.dKey(new Date()));
  const out = [];
  for (const r of rows) {
    const base = { id: r.id, member_id: r.member_id, status: r.status, at: r.at, decided_at: r.decided_at, strafe: r.strafe, strafe_bis: r.strafe_bis, gold: r.gold, gesehen: json(r.gesehen), mine: r.by === me.id };
    if (me.role === 'admin' && r.member_id !== me.id) out.push({ ...base, entry_id: r.entry_id, text: r.text, video: r.video, decided_by: r.decided_by, falsch: !!r.falsch, notiz: r.notiz, darf: r.member_id !== me.id && r.by !== me.id });
    else if (r.member_id === me.id) { if (r.status === 'bestaetigt') out.push({ ...base, text: r.text, entry_id: r.entry_id }); } // gegen sich selbst sieht man erst die Strafe, auch als Admin
    else if (r.by === me.id) out.push({ id: r.id, member_id: r.member_id, status: r.status, at: r.at, mine: true, gesehen: {} });
  }
  return out;
}
/** Durchsagen der letzten zwei Wochen, mit „gelesen von“. */
export function durchsagenFor(me) {
  if (!me) return [];
  return q.all('select * from durchsagen where at >= ? order by id desc limit 30', seit()).map(r => ({ ...r, gelesen: json(r.gelesen) }));
}
/** Der eigene Stand als Antwort auf eine Aktion. */
const stand = me => ({ meldungen: meldungenFor(row('members', me.id)), durchsagen: durchsagenFor(me) });
/** Allen offenen Geräten den neuen Stand schicken, jeder Person nur ihren eigenen. */
export function verteilen() {
  for (const m of aktive()) {
    const me = row('members', m.id);
    emitOnly(m.id, { t: 'meldungen', row: meldungenFor(me) });
    emitOnly(m.id, { t: 'durchsagen', row: durchsagenFor(me) });
  }
}

// ---------- Melden ----------
on('POST', '/api/meldungen', 'member', ({ body, me }) => {
  const m = row('members', str(body.member_id, 64));
  if (!m?.active) throw new Fail(400, 'Wen willst du melden?');
  if (m.id === me.id) throw new Fail(400, 'Dich selbst kannst du nicht melden');
  const text = str(body.text, 1000);
  if (text.length < 15) throw new Fail(400, 'Schreib bitte genauer, was passiert ist (mindestens ein Satz)');
  if (q.get('select count(*) as n from meldungen where by = ? and at >= ?', me.id, new Date(Date.now() - 864e5).toISOString()).n >= 5) throw new Fail(429, 'Heute hast du schon genug gemeldet. Morgen wieder.');
  let entry_id = null;
  if (body.entry_id) {
    const e = row('entries', str(body.entry_id, 64));
    if (!e || e.member_id !== m.id) throw new Fail(400, 'Diese Aufgabe gehört nicht zu der Person');
    entry_id = e.id;
  }
  const id = randomUUID();
  q.run("insert into meldungen (id, member_id, entry_id, by, text, at, status, gesehen) values (?, ?, ?, ?, ?, ?, 'video', '{}')", id, m.id, entry_id, me.id, text, now());
  return { id };
});
/** Nach dem Video: jetzt erst geht die Meldung an die Admins. Aufgerufen vom Video-Upload in index.js. */
export function videoDa(id, name) {
  const r = meldung(id);
  q.run("update meldungen set video = ?, status = case when status = 'video' then 'offen' else status end where id = ?", name, id);
  if (r.status !== 'video') return;
  const e = r.entry_id && row('entries', r.entry_id);
  const an = admins().filter(a => a !== r.member_id && a !== r.by);
  notify(an, `Mogeln gemeldet: ${nameOf(r.member_id)}`, `${e ? `„${e.title}“: ` : ''}${r.text.slice(0, 120)}. Bitte in der App entscheiden.`);
  log(null, `Neue anonyme Meldung: ${nameOf(r.member_id)} soll gemogelt haben${e ? ` bei „${e.title}“` : ''}. Begründung: „${r.text}“`);
  verteilen();
}
export const meldungVon = id => q.get('select id, by, status, video from meldungen where id = ?', id);

// ---------- Entscheiden ----------
on('POST', '/api/meldungen/:id/decide', 'admin', ({ p, body, me }) => {
  const r = meldung(p.id);
  if (r.status !== 'offen') throw new Fail(409, 'Darüber ist schon entschieden');
  if (r.member_id === me.id) throw new Fail(403, 'Über eine Meldung gegen dich entscheiden die anderen Admins');
  if (r.by === me.id) throw new Fail(403, 'Darüber entscheidet ein anderer Admin');
  const iso = now(), gesehen = { ...json(r.gesehen), [me.id]: iso }, wer = nameOf(r.member_id);
  const e = r.entry_id && row('entries', r.entry_id);
  if (body.urteil === 'bestaetigt') {
    const gold = GOLD[body.gold] ?? 0, extra = str(body.strafe, 300) || null;
    const bis = /^\d{4}-\d{2}-\d{2}$/.test(body.bis || '') ? body.bis : extra ? L.dKey(L.noon(new Date(), -7)) : null;
    let abgelehnt = false;
    if (e && e.status === 'done' && !L.ADMIN_KINDS.has(e.task_id)) { // die gemeldete Aufgabe zählt nicht, die Aufgabe ist wieder offen
      q.run("update entries set status = 'rejected', note = 'abgelehnt' where id = ?", e.id);
      strafenWeg(e.id);
      strafe(e, punkteVon(e), `Abgelehnt, gemogelt: ${e.title}`, { melden: false });
      emit('entries', row('entries', e.id));
      abgelehnt = true;
    }
    if (gold) strafe({ id: 'meldung-' + r.id, member_id: r.member_id }, gold, `Gemogelt (gemeldet): ${r.text.slice(0, 100)}`, { melden: false });
    const notiz = `Beim Mogeln erwischt (anonyme Meldung, bestätigt von ${me.name}): ${r.text}${extra ? `. Strafe: ${extra}${bis ? ` bis ${bis}` : ''}` : ''}`;
    q.run('insert into notizen (member_id, at, risiko, text, anlass, chat_id, by) values (?, ?, ?, ?, ?, ?, ?)', r.member_id, iso, 'hoch', notiz.slice(0, 600), 'Meldung', null, me.id);
    q.run("update meldungen set status = 'bestaetigt', decided_by = ?, decided_at = ?, gold = ?, strafe = ?, strafe_bis = ?, gesehen = ? where id = ?", me.id, iso, gold, extra, bis, JSON.stringify(gesehen), r.id);
    notify(r.member_id, 'Beim Mogeln erwischt', `${extra ? `Strafe: ${extra}. ` : ''}${gold ? 'Kostet Gold. ' : ''}Öffne die App.`);
    notify(admins().filter(a => a !== me.id && a !== r.member_id), `Meldung bestätigt: ${wer}`, `${me.name} hat bestraft${extra ? `: ${extra}` : ''}. Bitte in der App mit OK bestätigen.`);
    if (r.by !== r.member_id) notify(r.by, 'Danke fürs Melden', `Deine Meldung zu ${wer} wurde bestätigt.`);
    log(me, `hat die anonyme Meldung gegen ${wer} bestätigt${e ? ` („${e.title}“${abgelehnt ? ', Eintrag abgelehnt' : ''})` : ''}. Strafe: ${[gold ? `−${gold} Gold` : '', extra ? `${extra}${bis ? ` bis ${bis}` : ''}` : ''].filter(Boolean).join(', ') || 'keine zusätzliche'}. Begründung der Meldung: „${r.text}“`);
  } else if (body.urteil === 'abgewiesen') {
    const falsch = !!body.falsch, grund = str(body.grund, 200) || null;
    q.run("update meldungen set status = 'abgewiesen', decided_by = ?, decided_at = ?, falsch = ?, strafe = ?, gesehen = ? where id = ?", me.id, iso, falsch ? 1 : 0, grund, JSON.stringify(gesehen), r.id);
    if (falsch) { // Falschmeldung: wer gemeldet hat, bekommt die Strafe, ohne dass jemand erfährt, wer es war
      strafe({ id: 'falsch-' + r.id, member_id: r.by }, GOLD.mittel, `Falschmeldung gegen ${wer}`, { melden: false });
      notify(r.by, 'Falschmeldung', `Deine Meldung gegen ${wer} war falsch. Das kostet Gold.`);
    } else notify(r.by, 'Meldung geprüft', `Deine Meldung zu ${wer} wurde geprüft und nicht bestätigt.`);
    notify(admins().filter(a => a !== me.id && a !== r.member_id), `Meldung abgewiesen: ${wer}`, `${me.name} hat sie abgewiesen. Bitte in der App mit OK bestätigen.`);
    log(me, `hat die anonyme Meldung gegen ${wer} abgewiesen${falsch ? ' als Falschmeldung (die meldende Person bekommt −12 Gold, bleibt aber anonym)' : ''}${grund ? `: ${grund}` : ''}. Begründung der Meldung war: „${r.text}“`);
  } else throw new Fail(400, 'Bestätigen oder abweisen?');
  verteilen();
  return stand(me);
});
/** „OK“ der anderen Admins und „Verstanden“ der bestraften Person. */
on('POST', '/api/meldungen/:id/gesehen', 'member', ({ p, me }) => {
  const r = meldung(p.id);
  const darf = me.role === 'admin' ? r.status !== 'offen' : r.member_id === me.id && r.status === 'bestaetigt';
  if (!darf) throw new Fail(403, 'Nicht für dich');
  const g = json(r.gesehen);
  if (!g[me.id]) {
    g[me.id] = now();
    q.run('update meldungen set gesehen = ? where id = ?', JSON.stringify(g), r.id);
    log(me, r.member_id === me.id ? 'hat die Strafe aus einer Meldung gelesen und mit „Verstanden“ bestätigt' : `hat die Entscheidung zur Meldung gegen ${nameOf(r.member_id)} mit OK bestätigt`);
  }
  verteilen();
  return stand(me);
});

// ---------- Durchsagen ----------
on('POST', '/api/announce', 'admin', ({ body, me }) => {
  const text = str(body.text, 300);
  if (!text) throw new Fail(400, 'Die Nachricht ist leer');
  const an = aktive().map(m => m.id).filter(id => id !== me.id);
  const r = q.run('insert into durchsagen (from_id, text, at, gelesen) values (?, ?, ?, ?)', me.id, text, now(), JSON.stringify({ [me.id]: now() }));
  notify(an, `Durchsage von ${me.name}`, text);
  log(me, `hat eine Durchsage geschickt: „${text}“`);
  verteilen();
  const push = an.length ? q.get(`select count(distinct member_id) as n from push_subs where member_id in (${an.map(() => '?').join(',')})`, ...an).n : 0;
  return { id: Number(r.lastInsertRowid), an: an.length, push, ...stand(me) };
});
on('POST', '/api/durchsagen/:id/gelesen', 'member', ({ p, me }) => {
  const r = q.get('select * from durchsagen where id = ?', +p.id);
  if (!r) throw new Fail(404, 'Durchsage nicht gefunden');
  const g = json(r.gelesen);
  if (!g[me.id]) { g[me.id] = now(); q.run('update durchsagen set gelesen = ? where id = ?', JSON.stringify(g), r.id); }
  verteilen();
  return stand(me);
});

/** Wer hat Benachrichtigungen? Für die Admins, damit sie sehen, wen eine Durchsage nur in der App erreicht. */
export const pushStand = () => Object.fromEntries(q.all('select member_id, count(*) as n from push_subs group by member_id').map(r => [r.member_id, r.n]));
