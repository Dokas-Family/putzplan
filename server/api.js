// Alle Anfragen der App. Jede Regel (wer darf was, wie viele Punkte) wird hier geprüft, nicht im Handy.
import { randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { q, row, out, insert, patch, save, remove, settings, getMeta, setMeta, inviteCode, newCode, savePhoto, delPhoto, delVideo, logicState, since40, lastBackup, tageMap, PFLICHT_AB } from './db.js';
import { on, match, Fail, now, logCtx, emit, emitDel, emitAll, emitSettings, emitSay, restoreRow, hashPin, checkPin, pinGuard, startSession, endSession, openStream, dropStreams, STREAM, VERSION } from './core.js';
import { notify, publicKey } from './push.js';
import { ensurePlan, initPlan, takeBack, freeUp, tell, fixDays, krankNachtrag, abends, ABENDS_AB } from './plan.js';
import { soon, reviewNow, reviewerReady, heard, fotoJetzt, fotoKommentar } from './reviewer.js';
import { antraegeFor, chatLast, chatReady } from './chat.js';
import { vorschlagen, wennAngenommen, stand } from './abstimmung.js';
import { meldungenFor, durchsagenFor, pushStand } from './meldungen.js';
import { sperrenBald, nichtGesperrt, sperren, strafe, strafenWeg, punkteVon } from './quote.js';
import * as L from '../shared/logic.js';

// ---------- Helfer ----------
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const int = (v, min, max, dflt) => { const n = Math.round(+v); return Number.isFinite(n) && v !== null && v !== '' ? Math.min(max, Math.max(min, n)) : dflt; };
const num = (v, min, max, dflt) => { const n = +v; return Number.isFinite(n) && v !== null && v !== '' ? Math.min(max, Math.max(min, n)) : dflt; };
const isId = v => typeof v === 'string' && /^[a-z0-9-]{1,64}$/i.test(v);
const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const firstEmoji = v => [...new Intl.Segmenter().segment(str(v, 16))].map(x => x.segment).find(x => x.trim()) || '';
const need = (table, id, msg = 'Nicht gefunden') => { const r = row(table, id); if (!r) throw new Fail(404, msg); return r; };
const member = id => need('members', id, 'Person nicht gefunden');
const entry = id => out('entries', need('entries', id, 'Eintrag nicht gefunden'));
const nameOf = id => row('members', id)?.name || 'Jemand';
const admins = () => q.all("select id from members where role = 'admin' and active = 1").map(m => m.id);
const emitEntry = id => { emit('entries', row('entries', id)); sperrenBald(); }; // die Quote kann sich geändert haben
const dayText = d => `${L.DAYS[L.isoDay(d)]}, ${d.getDate()}.${d.getMonth() + 1}.`;
function addLog(me, text, undo) {
  const r = q.run('insert into log (at, member_id, text, undo) values (?, ?, ?, ?)', now(), me.id, text + logCtx.suffix, undo ? JSON.stringify(undo) : null);
  emit('log', row('log', Number(r.lastInsertRowid)), { adminOnly: true });
}
/**
 * Admins unter Aufsicht (Felix, 11.12.2026, für Mia): Was ihnen selbst nützt, gilt erst, wenn ein anderer Admin
 * zustimmt (Freigabe): eigene Dienste abgeben oder streichen, sich selbst Punkte geben oder Aufgaben mit Punkten
 * zuweisen, Punkte erhöhen, andere aus Teams nehmen, Abmahnungen gegen sich zurücknehmen, ändern, was Claude über die
 * Familie weiß, und Zurücknehmen im Protokoll. Gleich, ob in der App oder über Claude: Im Chat handelt Claude mit
 * ihren Rechten. Die Anfrage wird gespeichert und nach dem Ja genau so ausgeführt.
 */
const aufsicht = me => !!me?.aufsicht && me.role === 'admin';
const freigabe = (me, method, path, body, text) => vorschlagen(me, { art: 'aufsicht', member_id: me.id, text, daten: { method, path, body }, freigabe: true });
wennAngenommen('aufsicht', ({ method, path, body }, wer, a) => {
  const r = match(method, path);
  if (!r) throw new Fail(409, 'Das gibt es so nicht mehr');
  const alt = logCtx.suffix, ja = stand(a).ja.map(nameOf).join(' und ');
  logCtx.suffix = ` · freigegeben von ${ja || 'einem Admin'}`;
  try { r.fn({ p: r.p, body: body || {}, me: { ...wer, aufsicht: 0 }, url: new URL('http://x' + path), req: null, res: null, sess: null }); }
  finally { logCtx.suffix = alt; }
});
const picker = () => q.all('select id, name, emoji, pin_hash from members where active = 1 order by sort, name').map(m => ({ id: m.id, name: m.name, emoji: m.emoji, has_pin: !!m.pin_hash }));
/** Offene Dienste einer Person (zugeteilt, noch nicht erledigt). */
const openDuties = id => q.all("select * from entries where member_id = ? and status in ('todo', 'started')", id).map(r => out('entries', r)).filter(L.isDuty);
/** Mit Dienstplan gibt es Extras erst, wenn die eigenen Dienste erledigt sind. */
function extrasAllowed(me) {
  nichtGesperrt(me, 'Extras');
  const s = settings();
  if (!L.planOn(s, new Date()) || !s.extras_sperre) return;
  const n = openDuties(me.id).length;
  if (n) throw new Fail(403, `Erst deine Dienste, dann Extras. Noch ${n} offen.`);
}

// ---------- Beitreten und Anmelden ----------
on('GET', '/api/session', 'open', ({ sess, me }) => ({ joined: !!sess, me: me?.active ? me.id : null, members: sess ? picker() : [] }));
/**
 * Übergangstür nach dem Umstieg von V1: Geräte, die noch die alte App kennen, weisen sich mit deren
 * Familien-Geheimcode aus und müssen den neuen Einladungslink nicht eigens bekommen. Hier liegt nur eine
 * Prüfsumme davon, und die Tür hat ein Ablaufdatum (server/v1-door.js). Die PIN braucht es danach trotzdem.
 */
function v1Door(secret) {
  const door = getMeta('v1_door');
  if (!door || typeof secret !== 'string' || !secret || door.until < now()) return false;
  const a = Buffer.from(createHash('sha256').update(secret).digest('hex')), b = Buffer.from(String(door.hash));
  return a.length === b.length && timingSafeEqual(a, b);
}
on('POST', '/api/join', 'open', ({ req, res, body, sess }) => {
  const old = v1Door(body.v1);
  if (!old && str(body.code, 64) !== inviteCode()) throw new Fail(403, body.v1 ? 'Der automatische Umzug geht nicht mehr. Bitte den neuen Einladungslink öffnen.' : 'Der Einladungslink ist nicht (mehr) gültig');
  if (!sess) startSession(req, res);
  // Wer über die alte App kommt, bekommt den neuen Einladungscode mit (für „Zum Home-Bildschirm“ auf dem iPhone)
  return { joined: true, members: picker(), ...(old ? { code: inviteCode() } : {}) };
});
on('POST', '/api/login', 'device', ({ body, sess }) => {
  const m = member(body.member_id), pin = str(body.pin, 12);
  if (!m.active) throw new Fail(403, 'Diese Person ist gerade pausiert');
  if (!/^\d{4}$/.test(pin)) throw new Fail(400, 'Die PIN hat 4 Ziffern');
  const guard = pinGuard(sess, m.id);
  if (!m.pin_hash) {
    patch('members', m.id, { pin_hash: hashPin(pin) });
    emit('members', row('members', m.id));
  } else {
    const c = checkPin(m, pin);
    if (!c.ok) { guard.miss(); throw new Fail(401, 'Falsche PIN'); }
    if (c.old) patch('members', m.id, { pin_hash: hashPin(pin) });
    if (m.pin_help) { patch('members', m.id, { pin_help: null }); emit('members', row('members', m.id)); } // PIN ist wieder eingefallen
  }
  guard.hit();
  q.run('update sessions set member_id = ? where id = ?', m.id, sess.id);
  return { me: m.id };
});
/** „PIN vergessen“ auf dem Anmeldeschirm: sagt den Admins Bescheid. Zurücksetzen können nur sie. */
const helpAsked = new Map();
on('POST', '/api/pin-help', 'device', ({ body }) => {
  const m = member(body.member_id);
  if (!m.active || !m.pin_hash) throw new Fail(400, 'Hier gibt es nichts zurückzusetzen');
  if (Date.now() - (helpAsked.get(m.id) || 0) < 10 * 60e3) return; // nicht öfter als alle 10 Minuten Bescheid geben
  helpAsked.set(m.id, Date.now());
  patch('members', m.id, { pin_help: now() });
  notify(admins().filter(a => a !== m.id), 'PIN vergessen', `${m.name} braucht eine neue PIN. Unter „Familie“ zurücksetzen.`);
  emit('members', row('members', m.id));
});
on('POST', '/api/logout', 'device', ({ sess }) => { q.run('update sessions set member_id = null where id = ?', sess.id); });
on('POST', '/api/leave', 'device', ({ sess, res }) => { endSession(sess, res); });

// ---------- Zustand und Live-Kanal ----------
on('GET', '/api/state', 'member', ({ me }) => {
  ensurePlan(); // falls der Wecker um 4 Uhr (z. B. wegen eines Neustarts) nicht dran war
  const st = logicState(), ids = new Set(st.entries.map(e => e.id));
  return {
    me: me.id, ...st,
    reactions: q.all('select * from reactions where created_at >= ?', since40()).filter(r => ids.has(r.entry_id)),
    log: me.role === 'admin' ? q.all('select * from log order by id desc limit 150').map(r => out('log', r)) : [],
    push_key: publicKey,
    version: VERSION,
    backup: me.role === 'admin' ? lastBackup() : undefined,
    claude: me.role === 'admin' ? reviewerReady() : undefined, // ist ein API-Schlüssel eingetragen?
    claude_infos: me.role === 'admin' ? getMeta('claude_infos') || '' : undefined, // was Claude über die Familie wissen soll
    antraege: antraegeFor(me), // Anträge, die Claude für die Admins gestellt hat
    meldungen: meldungenFor(me), // Mogeln melden (anonym)
    durchsagen: durchsagenFor(me),
    aktion: getMeta('aktion'), // Sonderaktion mit Countdown, z. B. Besuch von Sven
    push: me.role === 'admin' ? pushStand() : undefined, // wer Benachrichtigungen bekommt
    chat: { ready: chatReady(), last: chatLast(me.id) },
    older: !!q.get("select 1 as x from entries where created_at < ? and status = 'done' limit 1", since40()),
  };
});
/** Ältere Fotos nachladen: alles, was vor dem geladenen Zeitraum (oder vor „before“) erledigt wurde. */
on('GET', '/api/history', 'member', ({ url }) => {
  const before = url.searchParams.get('before'), cut = since40();
  const entries = q.all(`select * from entries where created_at < ? and status = 'done' and task_id not in ('bonus', 'warn', 'frei', 'redeem') order by created_at desc limit 31`, before && before < cut ? before : cut).map(r => out('entries', r));
  const page = entries.slice(0, 30);
  const reactions = page.length ? q.all(`select * from reactions where entry_id in (${page.map(() => '?').join(',')})`, ...page.map(e => e.id)) : [];
  return { entries: page, reactions, more: entries.length > 30 };
});
on('GET', '/api/events', 'member', ({ req, res, me }) => { openStream(req, res, me); return STREAM; });

// ---------- Aufgaben erledigen ----------
on('POST', '/api/entries/start', 'member', ({ body, me }) => {
  const d = new Date(), iso = d.toISOString();
  const helpers = [...new Set((Array.isArray(body.helpers) ? body.helpers : []).filter(h => isId(h) && h !== me.id && row('members', h)?.active))];
  let id;
  if (body.entry_id) { // zugewiesene oder Extra-Aufgabe
    const e = entry(body.entry_id);
    id = e.id;
    if (e.member_id !== me.id) throw new Fail(403, 'Das ist nicht deine Aufgabe');
    if (e.status !== 'todo') throw new Fail(e.status === 'missed' ? 410 : 409, e.status === 'missed' ? 'Der Tag für diesen Dienst ist vorbei' : 'Die Aufgabe läuft schon');
    if (!L.isDuty(e)) extrasAllowed(me);
    patch('entries', id, { status: 'started', before_photo: savePhoto(id + '-v', body.photo, body.thumb), before_at: iso, helpers });
  } else {
    const t = body.task_id === 'wasch' ? L.WASCH : out('tasks', need('tasks', body.task_id, 'Aufgabe nicht gefunden'));
    if (!t.active || !L.activeOn(t, d)) throw new Fail(400, 'Diese Aufgabe ist heute nicht dran');
    if (t.virtual && +me.waschtag !== L.isoDay(d)) throw new Fail(400, 'Heute ist nicht dein Waschtag');
    if (!t.pflicht && !t.per_person) extrasAllowed(me); // Dienste ohne Besitzer und eigene Aufgaben gehen immer
    const period = L.periodOf(t, d), slot = L.slotOf(t, me.id);
    if (q.get("select id from entries where task_id = ? and period = ? and slot = ? and status <> 'rejected'", t.id, period, slot)) throw new Fail(409, 'Oha, da war jemand schneller');
    id = randomUUID();
    savePhoto(id + '-v', body.photo, body.thumb);
    try {
      insert('entries', { id, task_id: t.id, title: t.title, member_id: me.id, period, slot, status: 'started', before_photo: id + '-v', before_at: iso, created_at: iso, created_by: me.id, helpers, points: 0 });
    } catch (e) {
      delPhoto(id + '-v');
      if (/UNIQUE/i.test(e.message)) throw new Fail(409, 'Oha, da war jemand schneller');
      throw e;
    }
  }
  const e = row('entries', id);
  if (helpers.length) notify(helpers, 'Teamwork!', `${me.name} hat dich dazugeholt: ${e.title}`);
  emit('entries', e);
  return { id };
});
/** Einmalige Aufgaben (z. B. Tannenbaum aufbauen) schalten sich nach dem Erledigen aus, nach einem Ablehnen wieder an. */
function einmalAus(t, an) {
  if (!t || t.freq !== 'einmal' || t.per_person || !!t.active === an) return;
  patch('tasks', t.id, { active: an });
  emit('tasks', row('tasks', t.id));
}
/** Eine einmalige Aufgabe wird wieder eingeschaltet (z. B. nächstes Jahr wieder Tannenbaum): das alte Erledigte wandert ins Archiv, sie ist wieder offen. */
function einmalNeu(t) {
  if (!t || t.freq !== 'einmal') return;
  for (const r of q.all("select id from entries where task_id = ? and period = 'einmal' and status = 'done'", t.id)) {
    patch('entries', r.id, { period: 'einmal-' + r.id.slice(0, 8) });
    emitEntry(r.id);
  }
}
on('POST', '/api/entries/:id/finish', 'member', ({ p, body, me }) => {
  const e = entry(p.id);
  if (e.member_id !== me.id) throw new Fail(403, 'Nur wer das Vorher-Foto gemacht hat, darf abhaken');
  if (e.status !== 'started') throw new Fail(409, 'Diese Aufgabe läuft nicht');
  if (isFoto(e)) throw new Fail(400, 'Foto-Aufgaben bitte über „Weiter“ abschließen');
  const wait = (+settings().min_minutes || 0) * 60e3 - (Date.now() - new Date(e.before_at));
  if (wait > 0) throw new Fail(400, `So schnell? Noch ${Math.ceil(wait / 60e3)} Min. Erst putzen, dann Foto!`);
  const t = e.task_id === 'wasch' ? L.WASCH : row('tasks', e.task_id);
  const points = (e.task_id === 'adhoc' ? (+e.points || 2) : t ? L.ptsOf(t) : 1) + (e.fuer ? L.FUER_BONUS : 0); // für jemand anderen: Bonus obendrauf
  patch('entries', e.id, { status: 'done', after_photo: savePhoto(e.id + '-n', body.photo, body.thumb), after_at: now(), points, review: null, review_note: null });
  emitEntry(e.id);
  einmalAus(t, false);
  soon(e.id); // Claude schaut gleich drauf
  return { points };
});
on('POST', '/api/entries/:id/redo', 'member', ({ p, body, me }) => {
  const e = entry(p.id);
  if (!L.involved(e, me.id)) throw new Fail(403, 'Das ist nicht deine Aufgabe');
  if (e.status !== 'done' || e.review !== 'nach') throw new Fail(409, 'Hier ist nichts nachzubessern');
  const name = savePhoto(`${e.id}-n${Date.now().toString(36)}`, body.photo, body.thumb);
  delPhoto(e.after_photo);
  patch('entries', e.id, { after_photo: name, review: null, review_note: null, ai: null });
  notify(admins().filter(a => a !== me.id), 'Nachgebessert', `${me.name}: ${e.title}`);
  emitEntry(e.id);
  soon(e.id); // Claude schaut sich das neue Foto an
});
on('POST', '/api/entries/:id/cancel', 'member', ({ p, me }) => {
  const e = entry(p.id);
  if (e.member_id !== me.id && me.role !== 'admin') throw new Fail(403, 'Das ist nicht deine Aufgabe');
  if (e.status !== 'started') throw new Fail(409, 'Diese Aufgabe läuft nicht');
  // Dienste und Eigenes bleiben auf der Liste, alles andere wird wieder frei
  if (isFoto(e)) { patch('entries', e.id, { status: 'rejected', note: 'foto abgebrochen', before_photo: null, after_photo: null, before_video: null }); delPhoto(e.after_photo); }
  else if (e.task_id === 'adhoc' || L.isDuty(e)) patch('entries', e.id, { status: 'todo', before_photo: null, before_at: null, before_video: null, helpers: [] });
  else patch('entries', e.id, { status: 'rejected', note: 'abgebrochen', before_photo: null, before_video: null });
  delPhoto(e.before_photo);
  delVideo(e.before_video);
  emitEntry(e.id);
});
/** Mithelfen ist eine Anfrage: Wer die Aufgabe angefangen hat, bestätigt sie (sonst kann sich jeder Punkte dazuholen). */
on('POST', '/api/entries/:id/join', 'member', ({ p, me }) => {
  const e = entry(p.id);
  if (e.status !== 'started') throw new Fail(409, 'Die Aufgabe läuft nicht mehr');
  if (L.involved(e, me.id) || e.pending.includes(me.id)) return;
  patch('entries', e.id, { pending: [...e.pending, me.id] });
  notify(e.member_id, `${me.name} möchte mithelfen`, `${e.title}: in der App bestätigen`);
  emitEntry(e.id);
});
/** Wer die Aufgabe angefangen hat (oder ein Admin): eine Mithelf-Anfrage annehmen oder ablehnen. */
on('POST', '/api/entries/:id/pending', 'member', ({ p, body, me }) => {
  const e = entry(p.id), who = String(body.member_id || '');
  if (e.member_id !== me.id && me.role !== 'admin') throw new Fail(403, 'Das entscheidet, wer die Aufgabe angefangen hat');
  if (!e.pending.includes(who)) return;
  const pending = e.pending.filter(x => x !== who);
  if (body.accept && e.status === 'started') {
    patch('entries', e.id, { pending, helpers: [...new Set([...e.helpers, who])] });
    notify(who, 'Du bist dabei!', `${nameOf(e.member_id)} hat dich bei „${e.title}“ dazugenommen`);
  } else patch('entries', e.id, { pending });
  emitEntry(e.id);
});
/**
 * Jemanden wieder aus dem Team nehmen: wer die Aufgabe angefangen hat, bis 24 Stunden nach dem Abhaken; man selbst
 * (aus Versehen dabei) ebenso; Admins jederzeit. Die Punkte teilen sich danach automatisch neu auf.
 */
on('POST', '/api/entries/:id/remove-helper', 'member', ({ p, body, me }) => {
  const e = entry(p.id), who = String(body.member_id || '');
  if (!e.helpers.includes(who)) return;
  const owner = e.member_id === me.id, self = who === me.id, admin = me.role === 'admin';
  if (!owner && !self && !admin) throw new Fail(403, 'Das darf nur, wer die Aufgabe angefangen hat');
  if (!admin && e.status === 'done' && Date.now() - new Date(e.after_at) > 24 * 3600e3) throw new Fail(409, 'Das geht nur bis 24 Stunden nach dem Abhaken. Frag einen Admin.');
  if (!['started', 'done'].includes(e.status)) throw new Fail(409, 'Hier gibt es kein Team mehr');
  if (aufsicht(me) && !self && e.status === 'done') return freigabe(me, 'POST', `/api/entries/${e.id}/remove-helper`, { member_id: who }, `${me.name} nimmt ${nameOf(who)} aus „${e.title}“ von ${nameOf(e.member_id)} (${e.period}) heraus, die Punkte teilen sich dann neu`);
  patch('entries', e.id, { helpers: e.helpers.filter(x => x !== who) });
  if (!self) notify(who, 'Aus dem Team genommen', `${me.name} hat dich bei „${e.title}“ herausgenommen`);
  addLog(me, self ? `war bei „${e.title}“ von ${nameOf(e.member_id)} doch nicht dabei und ist ausgetreten` : `hat ${nameOf(who)} aus „${e.title}“ herausgenommen`, [{ t: 'entries', id: e.id, patch: { helpers: e.helpers } }]);
  emitEntry(e.id);
});
/**
 * Einen offenen Dienst von jemand anderem übernehmen (z. B. „Iris hat gekocht, ich räume für sie auf“).
 * Wer übernimmt, bekommt die Punkte und einen Bonuspunkt obendrauf. Die andere Person hat den Dienst dann nicht mehr.
 */
on('POST', '/api/entries/:id/takeover', 'member', ({ p, me }) => {
  const e = entry(p.id), from = e.member_id;
  if (from === me.id) throw new Fail(409, 'Das ist schon dein Dienst');
  if (e.status !== 'todo') throw new Fail(409, e.status === 'started' ? `${nameOf(from)} ist schon dran. Frag lieber, ob du mithelfen kannst.` : 'Dieser Dienst ist schon vorbei');
  if (!L.isDuty(e)) throw new Fail(400, 'Übernehmen geht nur bei Diensten');
  checkBereich(me, e.task_id);
  patch('entries', e.id, { member_id: me.id, slot: e.task_id === 'adhoc' ? me.id : e.slot, fuer: e.fuer || from });
  notify(from, 'Dienst übernommen', `${me.name} macht „${e.title}“ für dich`);
  addLog(me, `übernimmt „${e.title}“ für ${nameOf(from)}`, [{ t: 'entries', id: e.id, patch: { member_id: from, slot: e.slot, fuer: e.fuer }, only: { status: 'todo' } }]);
  emitEntry(e.id);
});
on('POST', '/api/entries/adhoc', 'member', ({ body, me }) => {
  const kind = body.kind, iso = now(), id = randomUUID();
  let who = me.id, points = 2, title = str(body.title, 120), note = null;
  if (kind === 'koch') {
    if (!settings().koch_regel) throw new Fail(400, 'Die Koch-Regel ist ausgeschaltet');
    who = member(body.member_id).id; points = 3; title = 'Gekocht? Töpfe, Pfannen & Herd sauber machen und wegräumen'; note = 'koch';
  } else if (kind === 'assign') {
    if (me.role !== 'admin') throw new Fail(403, 'Nur Admins können Aufgaben zuweisen');
    who = member(body.member_id).id; points = int(body.points, 1, 30, 3);
  } else if (kind === 'extra') extrasAllowed(me);
  else throw new Fail(400, 'Unbekannte Art');
  if (!title) throw new Fail(400, 'Was ist zu tun?');
  if (kind === 'assign' && aufsicht(me) && who === me.id) return freigabe(me, 'POST', '/api/entries/adhoc', body, `${me.name} gibt sich selbst „${title}“ für ${points} P`);
  insert('entries', { id, task_id: 'adhoc', title, member_id: who, period: L.dKey(new Date()), slot: who, status: 'todo', points, note, created_at: iso, created_by: me.id, helpers: [] });
  if (who !== me.id) notify(who, 'Neue Aufgabe für dich', title);
  if (kind === 'assign') addLog(me, `hat ${nameOf(who)} „${title}“ zugewiesen`, [{ t: 'entries', id, del: true, only: { status: 'todo' } }]);
  emitEntry(id);
});
// ---------- Foto-Aufgabe: Vorher-Foto, machen, Nachher-Foto, Claude schlägt Titel, Raum und Punkte vor ----------
const isFoto = e => e.task_id === 'adhoc' && String(e.note || '').startsWith('foto');
const myFoto = (id, me) => {
  const e = entry(id);
  if (!isFoto(e)) throw new Fail(400, 'Das ist keine Foto-Aufgabe');
  if (e.member_id !== me.id) throw new Fail(403, 'Nur wer das Vorher-Foto gemacht hat, darf weitermachen');
  if (e.status !== 'started') throw new Fail(409, 'Diese Foto-Aufgabe läuft nicht mehr');
  return e;
};
on('POST', '/api/foto/start', 'member', ({ body, me }) => {
  extrasAllowed(me);
  const id = randomUUID(), iso = now();
  savePhoto(id + '-v', body.photo, body.thumb);
  insert('entries', { id, task_id: 'adhoc', title: 'Foto-Aufgabe', member_id: me.id, period: L.dKey(new Date()), slot: me.id, status: 'started', before_photo: id + '-v', before_at: iso, note: 'foto', points: 0, created_at: iso, created_by: me.id, helpers: [] });
  emitEntry(id);
  return { id };
});
/** Stand einer laufenden Foto-Aufgabe nachfragen, falls der Live-Kanal hängt (die App fragt alle paar Sekunden). */
on('GET', '/api/foto/:id', 'member', ({ p, me }) => {
  const e = entry(p.id);
  if (!isFoto(e) || e.member_id !== me.id) throw new Fail(403, 'Das ist nicht deine Foto-Aufgabe');
  return { entry: e };
});
/** Nachher-Foto. Der Eintrag läuft weiter, bis gespeichert wird. Claude schaut im Hintergrund drauf (ai.vorschlag). */
on('POST', '/api/foto/:id/nachher', 'member', ({ p, body, me }) => {
  const e = myFoto(p.id, me);
  const wait = (+settings().min_minutes || 0) * 60e3 - (Date.now() - new Date(e.before_at));
  if (wait > 0) throw new Fail(400, `So schnell? Noch ${Math.ceil(wait / 60e3)} Min. Erst machen, dann Foto!`);
  const name = savePhoto(`${e.id}-n${Date.now().toString(36)}`, body.photo, body.thumb);
  if (e.after_photo) delPhoto(e.after_photo);
  patch('entries', e.id, { after_photo: name, after_at: now(), ai: { wartet: true } });
  emitEntry(e.id);
  fotoJetzt(e.id);
});
/**
 * Speichern. Admins dürfen Titel, Raum und Punkte (1 bis 30) ändern, der Eintrag gilt dann als geprüft.
 * Alle anderen bekommen Claudes Vorschlag (1 bis 5 Punkte), und die Admins prüfen ihn. Hat Claude nichts erkannt,
 * beschreiben sie es selbst und bekommen die üblichen 2 Extra-Punkte, ebenfalls zur Prüfung.
 */
on('POST', '/api/foto/:id/fertig', 'member', ({ p, body, me }) => {
  const e = myFoto(p.id, me), admin = me.role === 'admin', v = e.ai?.vorschlag;
  if (!e.after_photo) throw new Fail(400, 'Erst das Nachher-Foto');
  if (!v) throw new Fail(409, 'Claude schaut noch, einen Moment');
  const ok = v.erkannt && v.titel;
  const title = admin ? str(body.title, 120) || v.titel : ok ? v.titel : str(body.title, 120);
  if (!title) throw new Fail(400, 'Was hast du gemacht?');
  const points = admin ? int(body.points, 1, 30, v.punkte || 2) : ok ? int(v.punkte, 1, 5, 2) : 2;
  const room = admin ? str(body.room, 40) || v.raum || 'Extra' : (ok && v.raum) || 'Extra';
  const grund = admin ? 'Foto-Aufgabe, von einem Admin gespeichert' : ok ? `Foto-Aufgabe: Claudes Vorschlag „${v.titel}“, ${points} P. ${v.grund || ''}`.trim() : `Foto-Aufgabe: Claude hat nichts erkannt (${v.grund || 'ohne Grund'}). Selbst beschrieben, ${points} P.`;
  patch('entries', e.id, { status: 'done', title, points, note: 'foto:' + room, review: admin ? 'ok' : null, ai: { at: now(), urteil: admin ? 'passt' : 'unklar', grund: grund.slice(0, 300), vorschlag: v } });
  emitEntry(e.id);
  if (v.kommentar && ok) fotoKommentar(e.id, v.kommentar, v.emoji);
  if (!admin) notify(admins(), 'Foto-Aufgabe prüfen', `${me.name}: ${title} (+${points})`);
  return { points, title };
});
/** Admins: Titel und Punkte einer Foto-Aufgabe beim Prüfen anpassen. */
on('POST', '/api/foto/:id/anpassen', 'admin', ({ p, body, me }) => {
  const e = entry(p.id);
  if (!isFoto(e) || e.status !== 'done') throw new Fail(409, 'Das geht nur bei fertigen Foto-Aufgaben');
  const title = str(body.title, 120) || e.title, points = int(body.points, 1, 30, e.points);
  if (title === e.title && points === e.points) return;
  if (aufsicht(me) && L.involved(e, me.id) && points > e.points) return freigabe(me, 'POST', `/api/foto/${e.id}/anpassen`, { title, points }, `${me.name} setzt die eigene Foto-Aufgabe „${e.title}“ von ${e.points} auf ${points} P`);
  patch('entries', e.id, { title, points });
  addLog(me, `hat die Foto-Aufgabe von ${nameOf(e.member_id)} angepasst: „${title}“, ${points} P (vorher „${e.title}“, ${e.points} P)`, [{ t: 'entries', id: e.id, patch: { title: e.title, points: e.points } }]);
  if (points !== e.points) notify(e.member_id, 'Foto-Aufgabe angepasst', `${title}: der Wert fürs Gold ist angepasst`);
  emitEntry(e.id);
});
on('DELETE', '/api/entries/:id', 'member', ({ p, me }) => {
  const e = entry(p.id);
  if (e.status !== 'todo') throw new Fail(409, 'Lässt sich nicht mehr löschen');
  if (me.role !== 'admin' && e.created_by !== me.id) throw new Fail(403, 'Das hat dir jemand anders eingetragen');
  if (aufsicht(me) && e.member_id === me.id && (L.isDuty(e) || e.created_by !== me.id)) return freigabe(me, 'DELETE', `/api/entries/${e.id}`, {}, `${me.name} streicht den eigenen Dienst „${e.title}“ (${e.period})`);
  if (e.member_id === me.id && L.isDuty(e) && e.created_by !== me.id) { // eigenen Dienst streichen = abgeben: zählt in der Quote als nicht erledigt
    patch('entries', e.id, { status: 'rejected', note: 'abgegeben' });
    addLog(me, `streicht den eigenen Dienst „${e.title}“ (zählt in der Quote als nicht erledigt)`, [{ t: 'entries', id: e.id, patch: { status: 'todo', note: e.note } }]);
    return emitEntry(e.id);
  }
  remove('entries', e.id);
  emitDel('entries', e.id);
});

// ---------- Joker (Felix, 11.12.2026): für jede goldene Woche einer, damit gibt man einen Dienst ab, ohne dass er zählt ----------
on('POST', '/api/entries/:id/joker', 'member', ({ p, me }) => {
  const e = entry(p.id);
  if (e.member_id !== me.id || !L.isDuty(e)) throw new Fail(403, 'Einen Joker setzt man nur für eigene Dienste ein');
  if (e.status !== 'todo') throw new Fail(409, 'Der Dienst ist schon angefangen oder erledigt');
  nichtGesperrt(me, 'Joker einsetzen');
  const st = logicState(), n = L.joker(st, me.id, new Date());
  if (n < 1) throw new Fail(400, 'Du hast gerade keinen Joker. Einen gibt es für jede Woche, in der du alle Dienste geschafft hast.');
  patch('entries', e.id, { status: 'rejected', note: 'joker' });
  addLog(me, `setzt einen Joker für „${e.title}“ ein (zählt nicht in der Quote, noch ${n - 1} Joker übrig). Der Dienst ist jetzt frei für alle.`, [{ t: 'entries', id: e.id, patch: { status: 'todo', note: e.note } }]);
  return emitEntry(e.id);
});

// ---------- Punktekonto und freier Tag der Wochensieger ----------
on('POST', '/api/redeem', 'member', ({ me }) => {
  const st = logicState(), ix = L.buildIndex(st), d = L.noon(), m = out('members', me);
  if (L.planOn(st.settings, d)) throw new Fail(400, 'Mit dem Dienstplan gibt es kein Punktekonto mehr');
  nichtGesperrt(me, 'Punkte einlösen');
  const amount = Math.min(L.bank(ix, m, st, d), L.goalOf(st, m, d) - L.dayPoints(ix, m.id, d));
  if (amount <= 0) throw new Fail(400, 'Gerade gibt es nichts einzulösen');
  const id = randomUUID(), iso = now();
  insert('entries', { id, task_id: 'redeem', title: 'Punkte vom Konto eingelöst', member_id: m.id, period: L.dKey(d), slot: id, status: 'done', points: amount, after_at: iso, created_at: iso, created_by: m.id, helpers: [] });
  emitEntry(id);
  return { amount };
});
on('POST', '/api/royal', 'member', ({ body, me }) => {
  nichtGesperrt(me, 'Ein freier Tag');
  const st = logicState(), today = L.noon(), m = out('members', me);
  if (!isDate(body.day)) throw new Fail(400, 'Welcher Tag?');
  const d = L.fromKey(body.day);
  if (L.weekKey(d) !== L.weekKey(today) || L.dKey(d) < L.dKey(today)) throw new Fail(400, 'Der Tag muss in dieser Woche liegen');
  if (!L.royals(st, today).some(r => r.m.id === m.id)) throw new Fail(403, 'Das dürfen nur die Wochensieger');
  if (L.royalDayTaken(st, m, today)) throw new Fail(409, 'Dein freier Tag ist schon vergeben');
  const id = randomUUID();
  insert('entries', { id, task_id: 'frei', title: 'Königlicher freier Tag', note: 'royal', member_id: m.id, period: L.dKey(d), slot: id, status: 'done', points: L.goalOf(st, m, d) || 1, after_at: d.toISOString(), created_at: now(), created_by: m.id, helpers: [] });
  emitEntry(id);
  if (L.dKey(d) === L.dKey(today)) freeUp(m.id); // heute frei: die Dienste gehen an die anderen
});

// ---------- Reaktionen und Kommentare ----------
on('POST', '/api/reactions', 'member', ({ body, me }) => {
  const e = entry(body.entry_id);
  const id = isId(body.id) && !row('reactions', body.id) ? body.id : randomUUID();
  const others = [e.member_id, ...e.helpers].filter(x => x !== me.id);
  if (body.text != null) {
    const text = str(body.text, 300);
    if (!text) throw new Fail(400, 'Der Kommentar ist leer');
    // Antwort auf einen Kommentar unter demselben Eintrag
    const parent = body.reply_to ? row('reactions', body.reply_to) : null;
    if (body.reply_to && (!parent?.text || parent.entry_id !== e.id)) throw new Fail(400, 'Diesen Kommentar gibt es nicht mehr');
    insert('reactions', { id, entry_id: e.id, member_id: me.id, text, reply_to: parent?.id || null, created_at: now() });
    const answered = parent && parent.member_id !== me.id && parent.member_id !== L.SYSTEM.id ? parent.member_id : null;
    if (answered) notify(answered, `${me.name} hat dir geantwortet`, `${text} (${e.title})`);
    notify(others.filter(x => x !== answered), `${me.name} schreibt`, `${text} (${e.title})`);
    emit('reactions', row('reactions', id));
    return void heard(id); // Claude antwortet, wenn angesprochen
  }
  if (!L.REACTS.includes(body.emoji)) throw new Fail(400, 'Diese Reaktion gibt es nicht');
  const old = q.get('select id from reactions where entry_id = ? and member_id = ? and emoji = ?', e.id, me.id, body.emoji);
  if (body.on === false) { if (old) { remove('reactions', old.id); emitDel('reactions', old.id); } return; }
  if (old) return;
  insert('reactions', { id, entry_id: e.id, member_id: me.id, emoji: body.emoji, created_at: now() });
  notify(others, `${body.emoji} ${me.name}`, `hat auf dein Foto reagiert: ${e.title}`);
  emit('reactions', row('reactions', id));
});
/**
 * Claude als System-Konto. Geht nur vom Server selbst aus (node server/claude.js im Container) und nur mit dem
 * Schlüssel, der in der Datenbank liegt. Über den Proxy von außen kommt hier niemand durch.
 */
function systemOnly(req) {
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !req.headers['x-forwarded-for'];
  const key = getMeta('system_token'), given = String(req.headers['x-system-token'] || '');
  const a = Buffer.from(createHash('sha256').update(given).digest('hex')), b = Buffer.from(createHash('sha256').update(String(key)).digest('hex'));
  if (!local || !key || !timingSafeEqual(a, b)) throw new Fail(403, 'Nur vom Server aus');
}
/** Claude einen Eintrag ansehen lassen (aus der Konsole, z. B. für Nachzügler). Läuft im Server, damit offene Apps es sofort sehen. */
on('POST', '/api/system/review', 'open', ({ req, body }) => {
  systemOnly(req);
  const e = entry(body.entry_id);
  reviewNow(e.id);
  return { started: true };
});
on('POST', '/api/system/say', 'open', ({ req, body }) => {
  systemOnly(req);
  const e = entry(body.entry_id), team = [e.member_id, ...e.helpers], id = randomUUID();
  if (body.text != null) {
    const text = str(body.text, 600);
    if (!text) throw new Fail(400, 'Der Kommentar ist leer');
    const parent = body.reply_to ? row('reactions', body.reply_to) : null;
    insert('reactions', { id, entry_id: e.id, member_id: L.SYSTEM.id, text, reply_to: parent?.entry_id === e.id ? parent.id : null, created_at: now() });
    if (!body.leise) notify(parent?.entry_id === e.id && parent.member_id !== L.SYSTEM.id ? parent.member_id : team, 'Claude ✨', `${text} (${e.title})`); // „leise“: für Nachgeholtes ohne Benachrichtigung
  } else {
    if (!L.REACTS.includes(body.emoji)) throw new Fail(400, 'Diese Reaktion gibt es nicht');
    if (q.get('select id from reactions where entry_id = ? and member_id = ? and emoji = ?', e.id, L.SYSTEM.id, body.emoji)) return;
    insert('reactions', { id, entry_id: e.id, member_id: L.SYSTEM.id, emoji: body.emoji, created_at: now() });
  }
  emit('reactions', row('reactions', id));
  return { id };
});
on('DELETE', '/api/reactions/:id', 'member', ({ p, me }) => {
  const r = need('reactions', p.id);
  if (r.member_id !== me.id && me.role !== 'admin') throw new Fail(403, 'Das ist nicht deins');
  remove('reactions', r.id);
  emitDel('reactions', r.id);
});

// ---------- Eigenes Profil ----------
on('POST', '/api/me', 'member', ({ body, me }) => {
  patch('members', me.id, { emoji: firstEmoji(body.emoji) || me.emoji, rain: str(body.rain, 40) || null });
  emit('members', row('members', me.id));
});

// ---------- Vorschläge und Aufgaben-Verwaltung ----------
/** Was sich an einer Aufgabe geändert hat, lesbar fürs Protokoll. */
const TASK_TEXT = { title: 'Name', room: 'Bereich', freq: 'Häufigkeit', day: 'Tag', minutes: 'Minuten', points: 'Punkte', leicht: 'auch für Kinder', kinder: 'nur die Kleinen', per_person: 'für jeden', active: 'an', pflicht: 'Dienst', bonus: 'Extra-Gold' };
const tWert = (k, v) => (k === 'freq' ? L.FREQ[v] || v : ['leicht', 'kinder', 'per_person', 'active', 'pflicht'].includes(k) ? (v ? 'ja' : 'nein') : v ?? '-');
function taskDiff(old, f) {
  return Object.keys(TASK_TEXT).filter(k => norm(old[k]) !== norm(f[k])).map(k => `${TASK_TEXT[k]} ${tWert(k, old[k])} → ${tWert(k, f[k])}`).join(', ');
}
const taskFields = (b, old) => {
  const f = {
    title: str(b.title, 120), room: str(b.room, 40) || 'Extra', freq: L.FREQ[b.freq] ? b.freq : 'daily', day: b.freq === 'tage' ? int(b.day, 1, 127, 9) : b.freq === 'einmal' ? int(b.day, 0, 99991231, 0) : int(b.day, 0, 28, 0),
    minutes: int(b.minutes, 1, 240, 5), points: int(b.points, 1, 30, 1), leicht: !!b.leicht || !!b.kinder, kinder: !!b.kinder, per_person: !!b.per_person, active: b.active !== false,
    bonus: int(b.bonus, 0, 60, old ? +old.bonus || 0 : 0),
  };
  // Dienst oder Extra: wie angegeben, sonst wie bisher, bei Neuem nach Punkten
  f.pflicht = !f.per_person && (b.pflicht != null ? !!b.pflicht : old ? !!old.pflicht : f.points >= PFLICHT_AB);
  return f;
};
on('PUT', '/api/tasks/:id', 'member', ({ p, body, me }) => {
  if (!isId(p.id) || L.SPECIAL.has(p.id) || p.id === 'wasch') throw new Fail(400, 'Ungültige Kennung');
  const old = row('tasks', p.id), f = taskFields(body, old);
  if (!f.title) throw new Fail(400, 'Die Aufgabe braucht einen Namen');
  if (me.role !== 'admin') {
    if (old) throw new Fail(403, 'Nur Admins können Aufgaben ändern');
    insert('tasks', { id: p.id, ...f, active: false, proposed_by: me.id });
    notify(admins(), 'Neuer Vorschlag', `${me.name}: ${f.title}`);
  } else {
    if (aufsicht(me) && old && f.points > old.points) return freigabe(me, 'PUT', `/api/tasks/${p.id}`, body, `${me.name} setzt „${old.title}“ von ${old.points} auf ${f.points} P`);
    save('tasks', { id: p.id, ...f, proposed_by: old?.proposed_by && !f.active ? old.proposed_by : null });
    if (old && f.active && !old.active) einmalNeu({ ...f, id: p.id });
    const was = old ? taskDiff(old, f) : `${f.room}, ${L.FREQ[f.freq]}, ${f.minutes} Min, ${f.points} P, ${f.pflicht ? 'Dienst' : 'Extra'}${f.leicht ? ', auch für Kinder' : ''}`;
    addLog(me, `hat die Aufgabe „${f.title}“ ${old ? 'geändert' : 'angelegt'}${was ? `: ${was}` : ''}`);
  }
  emit('tasks', row('tasks', p.id));
});
on('POST', '/api/tasks/:id/active', 'admin', ({ p, body, me }) => {
  const t = need('tasks', p.id), active = !!body.active;
  patch('tasks', t.id, { active, proposed_by: null });
  if (active && !t.active) einmalNeu(t);
  addLog(me, `hat die Aufgabe „${t.title}“ ${active ? 'eingeschaltet' : 'ausgeschaltet'}`, [{ t: 'tasks', id: t.id, patch: { active: !!t.active, proposed_by: t.proposed_by } }]);
  if (t.proposed_by && active) notify(t.proposed_by, 'Vorschlag angenommen', t.title);
  emit('tasks', row('tasks', t.id));
});
on('DELETE', '/api/tasks/:id', 'admin', ({ p, me }) => {
  const t = need('tasks', p.id);
  remove('tasks', t.id);
  addLog(me, t.proposed_by ? `hat den Vorschlag „${t.title}“ von ${nameOf(t.proposed_by)} abgelehnt` : `hat die Aufgabe „${t.title}“ gelöscht`);
  emitDel('tasks', t.id);
});

// ---------- Admin: prüfen, belohnen, frei geben ----------
on('POST', '/api/entries/:id/review', 'admin', ({ p, body, me }) => {
  const e = entry(p.id), who = nameOf(e.member_id), team = [e.member_id, ...e.helpers].filter(x => x !== me.id);
  if (e.status !== 'done' || L.ADMIN_KINDS.has(e.task_id)) throw new Fail(409, 'Dieser Eintrag lässt sich nicht prüfen');
  const before = { review: e.review, review_note: e.review_note };
  const weg = body.verdict === 'reject' ? [] : strafenWeg(e.id).map(id => ({ t: 'entries', id, patch: { status: 'done' } })); // neues Urteil: alte Strafe weg
  if (body.verdict === 'ok') { patch('entries', e.id, { review: 'ok', review_note: null }); if (weg.length) addLog(me, `hat „${e.title}“ von ${who} doch als „passt“ geprüft, die Strafe ist zurückgenommen`, [{ t: 'entries', id: e.id, patch: before }, ...weg]); }
  else if (body.verdict === 'nach') {
    const note = str(body.note, 200);
    patch('entries', e.id, { review: 'nach', review_note: note || null });
    const n = Math.ceil(punkteVon(e) / 2), sid = strafe(e, n, `Nur teilweise: ${e.title}`, { melden: false });
    notify(team, 'Nur teilweise gemacht', `${e.title}${note ? ': ' + note : ''}. Kostet Gold und zählt in deinem Ring nur halb, bis du nachbesserst (neues Foto).`);
    addLog(me, `hat „${e.title}“ von ${who} als nur teilweise gemacht zurückgegeben: −${n} P Strafe, zählt in der Quote halb, bis nachgebessert${note ? ': ' + note : ''}`, [{ t: 'entries', id: e.id, patch: before }, ...weg, ...(sid ? [{ t: 'entries', id: sid, patch: { status: 'rejected' } }] : [])]);
  } else if (body.verdict === 'reject') {
    patch('entries', e.id, { status: 'rejected', note: 'abgelehnt' });
    const tk = row('tasks', e.task_id);
    if (tk) einmalAus(out('tasks', tk), true);
    strafenWeg(e.id); // „teilweise“ von vorher zählt nicht doppelt
    const n = punkteVon(e), sid = strafe(e, n, `Abgelehnt, nicht gemacht: ${e.title}`, { melden: false });
    notify(team, 'Abgelehnt', `„${e.title}“ wurde abgelehnt. Das kostet Gold, die Aufgabe ist wieder offen.`);
    addLog(me, `hat „${e.title}“ von ${who} abgelehnt (−${e.points} P, dazu −${n} P Strafe)`, [{ t: 'entries', id: e.id, patch: { status: 'done', note: null } }, ...(sid ? [{ t: 'entries', id: sid, patch: { status: 'rejected' } }] : [])]);
  } else throw new Fail(400, 'Unbekanntes Urteil');
  emitEntry(e.id);
});
on('POST', '/api/entries/review-all', 'admin', () => {
  const ids = q.all(`select id from entries where status = 'done' and review is null and task_id not in ('bonus', 'warn', 'frei', 'redeem')`).map(r => r.id);
  for (const id of ids) { patch('entries', id, { review: 'ok' }); emitEntry(id); }
  return { count: ids.length };
});
on('POST', '/api/entries/reward', 'admin', ({ body, me }) => {
  const kind = body.kind, m = out('members', member(body.member_id)), id = randomUUID(), iso = now(), reason = str(body.reason, 160);
  let points, period = L.dKey(new Date()), after_at = iso, title = reason, text;
  if (kind === 'frei') {
    // "day" (JJJJ-MM-TT, bis 6 Tage zurück oder 14 voraus) oder "when" (0 heute, 1 morgen … wie in der App)
    const today = L.noon(), d = isDate(body.day) ? L.fromKey(body.day) : L.noon(today, -int(body.when, 0, 6, 0));
    const diff = Math.round((d - today) / 864e5);
    if (diff < -6 || diff > 14) throw new Fail(400, 'Frei geht von 6 Tagen zurück bis 14 Tage voraus');
    if (sperren()[m.id]) throw new Fail(403, `${m.name} ist gerade rot (Quote unter ${L.QUOTE.rot} %). Frei gibt es erst wieder ab ${L.QUOTE.frei} %. Krank melden geht.`);
    if (q.get("select id from entries where task_id = 'frei' and member_id = ? and period = ? and status = 'done'", m.id, L.dKey(d))) throw new Fail(409, `${m.name} hat an dem Tag schon frei`);
    // Freie Tage gelten erst, wenn alle Admins zugestimmt haben
    return vorschlagen(me, { art: 'frei', member_id: m.id, text: `${m.name} hat ${dayText(d)} frei${reason ? ` („${reason}“)` : ''}`, daten: { member_id: m.id, day: L.dKey(d), title: reason || 'Freier Tag' } });
  } else if (kind === 'bonus' || kind === 'warn') {
    if (!reason) throw new Fail(400, 'Bitte einen Grund angeben');
    const n = int(body.points, 1, 50, kind === 'bonus' ? 5 : 3);
    points = kind === 'bonus' ? n : -n;
    if (kind === 'bonus' && aufsicht(me) && m.id === me.id) return freigabe(me, 'POST', '/api/entries/reward', body, `${me.name} bekommt +${n} P: „${reason}“`);
    notify(m.id, kind === 'bonus' ? 'Belohnung!' : 'Abmahnung', kind === 'bonus' ? `Extra Gold: ${reason}` : `${reason} (kostet Gold)`);
    text = kind === 'bonus' ? `hat ${m.name} belohnt: +${n} P „${reason}“` : `hat ${m.name} abgemahnt: −${n} P „${reason}“`;
  } else throw new Fail(400, 'Unbekannte Art');
  insert('entries', { id, task_id: kind, title, member_id: m.id, period, slot: id, status: 'done', points, after_at, created_at: iso, created_by: me.id, helpers: [] });
  addLog(me, text, [{ t: 'entries', id, patch: { status: 'rejected' } }]);
  emitEntry(id);
});
/** Freier Tag, nachdem alle Admins zugestimmt haben. */
wennAngenommen('frei', ({ member_id, day, title }, wer) => {
  const m = out('members', member(member_id)), d = L.fromKey(day);
  if (q.get("select id from entries where task_id = 'frei' and member_id = ? and period = ? and status = 'done'", m.id, day)) return;
  const id = randomUUID();
  insert('entries', { id, task_id: 'frei', title, member_id: m.id, period: day, slot: id, status: 'done', points: L.goalOf({ settings: settings(), tage: tageMap() }, m, d) || 1, after_at: d.toISOString(), created_at: now(), created_by: wer.id, helpers: [] });
  notify(m.id, 'Du hast frei!', `${dayText(d)} ${title}`);
  addLog(wer, `hat ${m.name} am ${dayText(d)} frei gegeben (alle Admins dafür)`, [{ t: 'entries', id, patch: { status: 'rejected' } }]);
  emitEntry(id);
  if (day === L.dKey(new Date())) freeUp(m.id); // heute frei: die Dienste gehen an die anderen
});

// ---------- Krank melden ----------
/**
 * Krank melden: jeder für sich selbst, Admins auch für andere. Ab heute 1 bis 3 Tage. Zählt wie ein freier Tag
 * (Vermerk „krank“): Die Dienste gehen an die anderen, die Serie bleibt stehen. Seit 11.12.2026 gilt es erst, wenn
 * alle Admins zugestimmt haben (Abstimmung). Im Protokoll lässt es sich zurücknehmen. „Wieder gesund“ nimmt die
 * Tage ab morgen zurück.
 * Seit 15.12.2026 (Felix): Der Grund ist Pflicht, damit die Admins nicht erst nachfragen müssen, und pro Person gibt
 * es nur eine Krankmeldung am Tag (die nächste geht am nächsten Tag). Stimmen alle erst später zu, gilt sie auch für
 * die Tage, die dann schon vorbei sind: Strafen zurück, nichts nachzuholen (krankNachtrag in server/plan.js).
 */
const spanText = ds => (ds.length === 1 ? dayText(ds[0]) : `${dayText(ds[0])} bis ${dayText(ds.at(-1))}`);
on('POST', '/api/krank', 'member', ({ body, me }) => {
  const other = body.member_id && body.member_id !== me.id;
  if (other && me.role !== 'admin') throw new Fail(403, 'Krank melden kannst du nur dich selbst');
  const m = out('members', member(other ? body.member_id : me.id)), days = int(body.days, 1, L.KRANK_TAGE, 1), grund = str(body.grund, 160);
  if (grund.length < 3) throw new Fail(400, 'Bitte schreib dazu, was los ist (zum Beispiel „Fieber“ oder „Magen-Darm“). Ohne Grund geht keine Krankmeldung raus.');
  const seit = new Date(new Date().setHours(0, 0, 0, 0)).toISOString();
  if (q.all("select vorschlag from antraege where kind = 'abstimmung' and member_id = ? and created_at >= ?", m.id, seit).some(a => /^\{"art":"krank"/.test(a.vorschlag || ''))) throw new Fail(409, `${other ? `Für ${m.name} wurde` : 'Du hast'} heute schon eine Krankmeldung gestellt. Die nächste geht erst morgen.`);
  const today = L.noon(), keys = [];
  for (let i = 0; i < days; i++) {
    const k = L.dKey(L.noon(today, -i));
    if (!q.get("select id from entries where task_id = 'frei' and member_id = ? and period = ? and status = 'done'", m.id, k)) keys.push(k);
  }
  if (!keys.length) throw new Fail(409, 'Für diese Tage ist schon frei oder krank eingetragen');
  const span = spanText(keys.map(L.fromKey));
  const r = vorschlagen(me, { art: 'krank', member_id: m.id, text: `${m.name} ist krank: ${span} („${grund}“)`, daten: { member_id: m.id, tage: keys, grund } });
  return { ...r, days: keys };
});
/** Krankmeldung, nachdem alle Admins zugestimmt haben. Für Tage, die schon vorbei sind, gilt sie rückwirkend. */
wennAngenommen('krank', ({ member_id, tage, grund }, wer) => {
  const m = out('members', member(member_id)), today = L.noon(), st = { settings: settings(), tage: tageMap() }, made = [], undo = [];
  for (const k of tage) {
    const d = L.fromKey(k);
    if (q.get("select id from entries where task_id = 'frei' and member_id = ? and period = ? and status = 'done'", m.id, k)) continue;
    const id = randomUUID();
    insert('entries', { id, task_id: 'frei', title: 'Krank', note: 'krank', member_id: m.id, period: k, slot: id, status: 'done', points: L.goalOf(st, m, d) || 1, after_at: d.toISOString(), created_at: now(), created_by: wer.id, helpers: [] });
    emitEntry(id);
    made.push(d);
    undo.push({ t: 'entries', id, patch: { status: 'rejected' } });
  }
  if (!made.length) return;
  const span = spanText(made), k0 = L.dKey(today), alt = made.filter(d => L.dKey(d) < k0), nach = { strafen: 0, nachholen: 0 };
  for (const d of alt) { const r = krankNachtrag(m.id, L.dKey(d)); nach.strafen += r.strafen; nach.nachholen += r.nachholen; }
  const rueck = alt.length ? `Rückwirkend für ${spanText(alt)}: ${nach.strafen ? `${nach.strafen} ${nach.strafen === 1 ? 'Strafe' : 'Strafen'} zurückgenommen` : 'keine Strafen'}, ${nach.nachholen ? `${nach.nachholen}× Nachholen gestrichen` : 'nichts nachzuholen'}` : '';
  addLog(wer, `${wer.id === m.id ? 'hat sich' : `hat ${m.name}`} krank gemeldet: ${span}${grund ? ` („${grund}“)` : ''} (alle Admins dafür)${rueck ? `. ${rueck}` : ''}`, undo);
  notify(m.id, 'Gute Besserung 🤒', alt.length === made.length ? `Krankmeldung gilt nachträglich: ${span}. Die Strafen dafür sind zurück, nachholen musst du nichts.` : `Krankmeldung gilt: ${span}. Küche, Bad, Wohnzimmer und Katzen übernehmen die anderen, der Rest fällt aus.`);
  if (made.some(d => L.dKey(d) === k0)) freeUp(m.id); // heute krank: die Dienste gehen an die anderen
});
on('POST', '/api/gesund', 'member', ({ body, me }) => {
  const other = body.member_id && body.member_id !== me.id;
  if (other && me.role !== 'admin') throw new Fail(403, 'Das geht nur für dich selbst');
  const m = member(other ? body.member_id : me.id), k = L.dKey(new Date());
  const rows = q.all("select * from entries where task_id = 'frei' and note = 'krank' and member_id = ? and period > ? and status = 'done'", m.id, k);
  if (!rows.length) throw new Fail(409, 'Ab morgen ist nichts krank eingetragen. Heute bleibt, wie es ist.');
  for (const r of rows) { patch('entries', r.id, { status: 'rejected' }); emitEntry(r.id); }
  addLog(me, `${other ? `meldet ${m.name}` : 'ist'} wieder gesund (${rows.length} ${rows.length === 1 ? 'Tag' : 'Tage'} zurückgenommen)`, rows.map(r => ({ t: 'entries', id: r.id, patch: { status: 'done' } })));
  return { count: rows.length };
});

/** Admins: was Claude über die Familie wissen soll (Arbeitszeiten, Schule, wer geschont werden soll). Nur für Admins sichtbar. */
on('PUT', '/api/claude-infos', 'admin', ({ body, me }) => {
  const text = String(body.text ?? '').trim().slice(0, 3000);
  if (aufsicht(me)) return freigabe(me, 'PUT', '/api/claude-infos', { text }, `${me.name} ändert, was Claude über die Familie weiß. Neu: „${text.slice(0, 400)}${text.length > 400 ? ' …' : ''}“`);
  setMeta('claude_infos', text);
  addLog(me, `hat geändert, was Claude über die Familie weiß. Neu: „${text.slice(0, 600)}${text.length > 600 ? ' …' : ''}“`);
  return { claude_infos: text };
});
/** Admins: Claude sich einen Eintrag (nochmal) ansehen lassen. Das Ergebnis kommt über den Live-Kanal. */
on('POST', '/api/entries/:id/claude', 'admin', ({ p }) => {
  const e = entry(p.id);
  if (!reviewerReady()) throw new Fail(400, 'Für Claude ist noch kein API-Schlüssel eingetragen');
  if (e.status !== 'done' || !e.before_photo || !e.after_photo) throw new Fail(409, 'Dafür braucht es Vorher- und Nachher-Foto');
  reviewNow(e.id, { force: true });
  return { started: true };
});
/** Admins: einen Dienst jemand anderem geben. */
on('POST', '/api/entries/:id/reassign', 'admin', ({ p, body, me }) => {
  const e = entry(p.id), m = member(body.member_id);
  if (e.status !== 'todo') throw new Fail(409, 'Schon angefangen oder vorbei, lässt sich nicht mehr umverteilen');
  if (!m.active) throw new Fail(400, 'Diese Person ist pausiert');
  if (m.id === e.member_id) return;
  checkBereich(m, e.task_id);
  if (aufsicht(me) && e.member_id === me.id) return freigabe(me, 'POST', `/api/entries/${e.id}/reassign`, { member_id: m.id }, `${me.name} gibt den eigenen Dienst „${e.title}“ an ${m.name} ab`);
  const selbst = e.member_id === me.id && L.isDuty(e); // eigenen Dienst abgeben zählt in der Quote als nicht erledigt
  patch('entries', e.id, { member_id: m.id, slot: e.task_id === 'adhoc' ? m.id : e.slot, vorher: selbst ? e.vorher || me.id : e.vorher });
  if (m.id !== me.id) notify(m.id, 'Neuer Dienst für dich', e.title);
  addLog(me, `hat „${e.title}“ von ${nameOf(e.member_id)} an ${m.name} gegeben${selbst ? ' (eigener Dienst: zählt in der Quote als nicht erledigt)' : ''}`, [{ t: 'entries', id: e.id, patch: { member_id: e.member_id, slot: e.slot, vorher: e.vorher }, only: { status: 'todo' } }]);
  emitEntry(e.id);
});
/** Admins: den heutigen Dienstplan neu verteilen (z. B. nachdem Aufgaben geändert wurden). Angefangenes bleibt. */
on('POST', '/api/plan/redo', 'admin', ({ me }) => {
  if (!L.planOn(settings(), new Date())) throw new Fail(400, 'Der Dienstplan ist aus');
  if (abends()) throw new Fail(400, `Ab ${ABENDS_AB} Uhr wird nicht mehr neu verteilt, damit abends niemand neue Dienste bekommt. Morgen früh verteilt der Plan von selbst.`);
  takeBack();
  const made = ensurePlan(new Date(), { force: true });
  tell(made, 'Dienstplan neu verteilt, deine Dienste heute');
  addLog(me, `hat den Dienstplan für heute neu verteilt (${made.length} Dienste)`);
  return { count: made.length };
});
on('POST', '/api/entries/:id/revoke', 'admin', ({ p, me }) => {
  const e = entry(p.id);
  if (!['bonus', 'warn', 'frei'].includes(e.task_id) || e.status !== 'done') throw new Fail(409, 'Lässt sich nicht zurücknehmen');
  if (aufsicht(me) && e.member_id === me.id && e.task_id === 'warn') return freigabe(me, 'POST', `/api/entries/${e.id}/revoke`, {}, `${me.name} nimmt die eigene Abmahnung „${e.title}“ zurück`);
  patch('entries', e.id, { status: 'rejected' });
  addLog(me, `hat „${e.title}“ für ${nameOf(e.member_id)} zurückgenommen`, [{ t: 'entries', id: e.id, patch: { status: 'done' } }]);
  emitEntry(e.id);
});
/** Eine Aufgabe aus dem Plan gezielt einer Person geben. Sie steht dann bei ihr unter „Meins“ und ist für die anderen vergeben. */
on('POST', '/api/tasks/:id/assign', 'admin', ({ p, body, me }) => {
  const t = out('tasks', need('tasks', p.id, 'Aufgabe nicht gefunden')), m = member(body.member_id), d = new Date(), id = randomUUID();
  const period = L.periodOf(t, d), slot = L.slotOf(t, m.id);
  checkBereich(m, t.id);
  if (q.get("select id from entries where task_id = ? and period = ? and slot = ? and status <> 'rejected'", t.id, period, slot)) throw new Fail(409, 'Die Aufgabe ist schon vergeben oder erledigt');
  insert('entries', { id, task_id: t.id, title: t.title, member_id: m.id, period, slot, status: 'todo', points: 0, created_at: now(), created_by: me.id, helpers: [] });
  if (m.id !== me.id) notify(m.id, 'Neue Aufgabe für dich', t.title);
  addLog(me, `hat ${m.name} „${t.title}“ zugewiesen`, [{ t: 'entries', id, del: true, only: { status: 'todo' } }]);
  emitEntry(id);
});
// Durchsagen und Meldungen: server/meldungen.js

// ---------- Admin: Familie, Regeln, Einladung, Protokoll ----------
/** Was an einer Person zu den Regeln gehört und nur per Abstimmung aller Admins geändert wird. */
const PERSON_REGEL = { role: 'Rolle', active: 'aktiv', w_weekday: 'Pensum Mo–Fr', w_weekend: 'Pensum Wochenende', ziel_min: 'eigenes Mindestziel', away_from: 'abwesend ab', away_to: 'abwesend bis', aufsicht: 'Admin unter Aufsicht' };
const norm = v => (v === true ? 1 : v === false ? 0 : v ?? null);
const wertText = (k, v) => (k === 'role' ? L.ROLES[v] || v : k === 'active' ? (norm(v) ? 'ja' : 'nein (pausiert)') : k === 'aufsicht' ? (norm(v) ? 'ja' : 'nein') : v == null || v === '' ? 'keins' : typeof v === 'number' ? String(v).replace('.', ',') : String(v));
const personText = (old, ch) => Object.entries(ch).map(([k, v]) => `${PERSON_REGEL[k] || k} ${wertText(k, old?.[k])} → ${wertText(k, v)}`).join(', ');
const lastAdmin = (id, f) => f.role !== 'admin' || f.active === false || f.active === 0 ? !q.get("select id from members where role = 'admin' and active = 1 and id <> ?", id) : false;
on('PUT', '/api/members/:id', 'admin', ({ p, body, me }) => {
  if (!isId(p.id)) throw new Fail(400, 'Ungültige Kennung');
  const old = row('members', p.id);
  const f = {
    name: str(body.name, 30), emoji: firstEmoji(body.emoji) || '🙂', role: L.ROLES[body.role] ? body.role : 'mitglied',
    w_weekday: num(body.w_weekday, 0, 3, 1), w_weekend: num(body.w_weekend, 0, 3, 1), waschtag: int(body.waschtag, 1, 7, null),
    active: body.active !== false, titel: ['k', 'q'].includes(body.titel) ? body.titel : null,
    away_from: isDate(body.away_from) && isDate(body.away_to) ? body.away_from : null, away_to: isDate(body.away_from) && isDate(body.away_to) ? body.away_to : null,
    ziel_min: int(body.ziel_min, 0, 50, null), aufsicht: body.aufsicht === undefined ? !!old?.aufsicht : !!body.aufsicht,
  };
  if (!f.name) throw new Fail(400, 'Der Name fehlt');
  if (!old) {
    if (f.role === 'admin') throw new Fail(400, 'Neue Personen bitte erst ohne Admin-Rechte anlegen. Admin wird man per Abstimmung aller Admins.');
    insert('members', { id: p.id, ...f, sort: (q.get('select max(sort) as m from members').m ?? 0) + 1 }); fixDays();
    addLog(me, `hat ${f.name} hinzugefügt`);
    emit('members', row('members', p.id));
    return;
  }
  // Pensum, Rolle, Pause und Abwesenheit sind Regeln: die gelten erst, wenn alle Admins zugestimmt haben
  const ch = {}, rest = { ...f };
  for (const k of Object.keys(PERSON_REGEL)) { delete rest[k]; if (norm(old[k]) !== norm(f[k])) ch[k] = f[k]; }
  if (old.role === 'admin' && lastAdmin(p.id, { role: ch.role ?? old.role, active: ch.active ?? old.active })) throw new Fail(400, 'Mindestens eine Person muss Admin bleiben');
  const FREI = { name: 'Name', emoji: 'Emoji', waschtag: 'Waschtag', titel: 'Titel' }, anders = Object.keys(FREI).filter(k => norm(old[k]) !== norm(rest[k]));
  if (anders.length) {
    patch('members', p.id, rest);
    addLog(me, `hat bei ${old.name} geändert: ${anders.map(k => `${FREI[k]} ${old[k] ?? '-'} → ${rest[k] ?? '-'}`).join(', ')}`);
    emit('members', row('members', p.id));
  }
  if (Object.keys(ch).length) return vorschlagen(me, { art: 'person', member_id: p.id, text: `${f.name}: ${personText(old, ch)}`, daten: { id: p.id, set: ch } });
});
/** Pensum, Rolle, Pause oder Abwesenheit einer Person, nachdem alle Admins zugestimmt haben. */
wennAngenommen('person', ({ id, set }, wer) => {
  const old = member(id);
  if (old.role === 'admin' && lastAdmin(id, { role: set.role ?? old.role, active: set.active ?? old.active })) throw new Fail(400, 'Mindestens eine Person muss Admin bleiben');
  patch('members', id, set);
  if ('role' in set || set.active === false) dropStreams(id);
  addLog(wer, `hat bei ${old.name} geändert: ${personText(old, set)} (alle Admins dafür)`);
  emit('members', row('members', id));
  const m = out('members', row('members', id));
  if (!m.active || L.isAway(m, new Date())) freeUp(id); // heute nicht da: die Dienste gehen an die anderen
});
on('DELETE', '/api/members/:id', 'admin', ({ p, me }) => {
  const m = member(p.id);
  if (m.id === me.id) throw new Fail(400, 'Dich selbst kannst du nicht entfernen');
  if (m.role === 'admin') throw new Fail(400, 'Admins lassen sich nicht entfernen. Erst die Admin-Rechte per Abstimmung aller Admins abgeben.');
  q.run('update sessions set member_id = null where member_id = ?', m.id);
  q.run('delete from push_subs where member_id = ?', m.id);
  remove('members', m.id);
  dropStreams(m.id);
  addLog(me, `hat ${m.name} entfernt`);
  emitDel('members', m.id);
});
on('POST', '/api/members/:id/reset-pin', 'admin', ({ p, me }) => {
  const m = member(p.id);
  patch('members', m.id, { pin_hash: null, pin_help: null });
  if (m.id !== me.id) { q.run('update sessions set member_id = null where member_id = ?', m.id); dropStreams(m.id); }
  addLog(me, `hat die PIN von ${m.name} zurückgesetzt`);
  emit('members', row('members', m.id));
});
/** Dienstplan-Regeln je Person prüfen: nur bekannte Personen, Bereiche als Text, Faktor zwischen 0,3 und 3. */
function cleanRegeln(v, old) {
  if (!v || typeof v !== 'object') return old || {};
  const ids = new Set(q.all('select id from members').map(r => r.id)), res = {};
  for (const [id, r] of Object.entries(v)) {
    if (!ids.has(id) || !r || typeof r !== 'object') continue;
    const ohne = [...new Set((Array.isArray(r.ohne) ? r.ohne : []).map(x => str(x, 40)).filter(Boolean))].slice(0, 30);
    if (ohne.length) res[id] = { ohne }; // seit 11.12.2026 nur noch Extras ausblenden, keine Sonderregeln für Dienste
  }
  return res;
}
/** Extras „für jeden“ ausgeblendet? Dienste kennen seit 11.12.2026 keine „Nie“-Regel mehr (Felix). */
function checkBereich(m, taskId) {
  const t = taskId && row('tasks', taskId);
  if (t?.per_person && !L.darfBereich(settings(), m.id, t.room)) throw new Fail(400, `${m.name} bekommt keine Dienste im Bereich ${t.room} (Regel unter Verwaltung → Regeln)`);
}
/** Die Regeln (alles unter Verwaltung › Regeln außer den Raum-Symbolen) ändern sich nur per Abstimmung aller Admins. */
const REGEL_TEXT = { tagesziel: 'Tagesziel', ziel_gross: 'Mindestziel Erwachsene', ziel_klein: 'Mindestziel Kinder', min_minutes: 'Mindestzeit zwischen den Fotos', koch_regel: '„Wer kocht, räumt auf“', review_first: 'Punkte erst nach dem Prüfen', erinnerung: 'Erinnerungen', dienste: 'Dienstplan', extras_sperre: 'Extras erst nach den Diensten', video_pflicht: 'Nachher als Video (5 bis 30 Sekunden)', claude_aktiv: 'Claude', claude_prueft: 'Claude prüft Fotos' };
const an = v => (v === true ? 'an' : v === false ? 'aus' : String(v ?? '-'));
function regelnText(s, set, personen) {
  const bits = Object.entries(set).map(([k, v]) => `${REGEL_TEXT[k] || k} ${an(s[k])} → ${an(v)}`);
  for (const [id, r] of Object.entries(personen)) bits.push(`Dienstplan-Regel ${nameOf(id)}: ${L.dienstRegelText({ dienst_regeln: { [id]: r } }, id) || 'keine Sonderregel'}`);
  return `Regeln ändern: ${bits.join('; ')}`;
}
on('PUT', '/api/settings', 'admin', ({ body, me }) => {
  const s = settings(), rooms = {};
  for (const [k, v] of Object.entries(body.rooms && typeof body.rooms === 'object' ? body.rooms : s.rooms || {}).slice(0, 60)) rooms[str(k, 40)] = str(v, 30);
  const next = {
    min_minutes: int(body.min_minutes, 0, 60, s.min_minutes), tagesziel: int(body.tagesziel, 1, 50, s.tagesziel),
    ziel_gross: int(body.ziel_gross, 0, 50, s.ziel_gross ?? 10), ziel_klein: int(body.ziel_klein, 0, 50, s.ziel_klein ?? 6),
    koch_regel: body.koch_regel ?? s.koch_regel ? true : false, review_first: body.review_first ?? s.review_first ? true : false, erinnerung: body.erinnerung ?? s.erinnerung ? true : false, rooms,
    dienste: body.dienste ?? s.dienste ? true : false, extras_sperre: body.extras_sperre ?? s.extras_sperre ? true : false,
    claude_aktiv: body.claude_aktiv ?? s.claude_aktiv ? true : false, claude_prueft: body.claude_prueft ?? s.claude_prueft ? true : false,
    video_pflicht: body.video_pflicht ?? s.video_pflicht ? true : false,
    dienst_regeln: cleanRegeln(body.dienst_regeln, s.dienst_regeln),
  };
  const set = {}, personen = {}, same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  for (const k of Object.keys(REGEL_TEXT)) if (!same(next[k], s[k])) set[k] = next[k];
  const alt = s.dienst_regeln || {};
  for (const id of new Set([...Object.keys(alt), ...Object.keys(next.dienst_regeln)])) if (!same(next.dienst_regeln[id], alt[id])) personen[id] = next.dienst_regeln[id] ?? null;
  // Raum-Symbole gehören nicht zu den Regeln: die gelten sofort
  if (!same(rooms, s.rooms)) {
    const keep = { ...s, rooms };
    delete keep.plan_start;
    setMeta('settings', keep);
    emitSettings(settings());
  }
  if (Object.keys(set).length || Object.keys(personen).length) return vorschlagen(me, { art: 'regeln', member_id: me.id, text: regelnText(s, set, personen), daten: { set, personen } });
});
/** Regeln, nachdem alle Admins zugestimmt haben. Dienstplan-Regeln nur für die Personen, um die es ging. */
wennAngenommen('regeln', ({ set, personen }, wer, a) => {
  const s = settings(), dr = { ...(s.dienst_regeln || {}) };
  for (const [id, r] of Object.entries(personen || {})) if (r) dr[id] = r; else delete dr[id];
  const next = { ...s, ...set, dienst_regeln: dr };
  delete next.plan_start;
  if (set?.video_pflicht && !s.video_pflicht) setMeta('video_pflicht_seit', now()); // gilt für alles, was ab jetzt abgehakt wird
  setMeta('settings', next);
  if (next.dienste && !s.dienste) { setMeta('plan_start', null); initPlan(); ensurePlan(); } // wieder eingeschaltet: neu beginnen
  if (!next.dienste && s.dienste) takeBack(); // ausgeschaltet: Unangefangenes von heute wieder einsammeln
  addLog(wer, `hat die Regeln geändert (alle Admins dafür): ${a.reason.replace(/^Regeln ändern: /, '')}`);
  emitSettings(settings());
});
const doorUntil = () => { const d = getMeta('v1_door'); return d && d.until > now() ? d.until : null; };
on('GET', '/api/invite', 'admin', () => ({ code: inviteCode(), v1_until: doorUntil() }));
on('POST', '/api/invite/renew', 'admin', ({ me }) => {
  const code = newCode();
  setMeta('code', code);
  setMeta('v1_door', null); // ein neuer Link schließt jeden alten Weg herein, auch den über die alte App
  addLog(me, 'hat einen neuen Einladungslink erzeugt (der alte gilt nicht mehr)');
  return { code, v1_until: null };
});
/** Würde das Zurücknehmen einen freien Tag oder eine Krankmeldung wieder gelten lassen oder Pensum, Rolle usw. ändern? */
function brauchtAbstimmung(op) {
  const cur = row(op.t, op.id), next = op.restore || (op.patch && cur ? { ...cur, ...op.patch } : null);
  if (!next || op.del) return false;
  if (op.t === 'entries') return next.task_id === 'frei' && next.status === 'done' && !(cur?.task_id === 'frei' && cur.status === 'done' && cur.period === next.period && cur.member_id === next.member_id);
  if (op.t === 'members') return Object.keys(PERSON_REGEL).some(k => k in next && norm(next[k]) !== norm(cur?.[k]));
  if (op.t === 'antraege') return next.kind === 'abstimmung' || cur?.kind === 'abstimmung';
  return false;
}
on('POST', '/api/log/:id/undo', 'admin', ({ p, me }) => {
  const l = need('log', +p.id);
  if (!l.undo || l.undone) throw new Fail(409, 'Lässt sich nicht (mehr) zurücknehmen');
  const ops = JSON.parse(l.undo);
  if (ops.some(brauchtAbstimmung)) throw new Fail(409, 'Freie Tage, Krankmeldungen, Pensum und Rollen gelten nur, wenn alle Admins zustimmen. Bitte neu beantragen, dann wird abgestimmt.');
  if (aufsicht(me)) return freigabe(me, 'POST', `/api/log/${l.id}/undo`, {}, `${me.name} nimmt im Protokoll zurück: „${nameOf(l.member_id)} ${l.text.slice(0, 240)}“`);
  for (const op of ops) {
    if (op.restore) continue; // ganze alte Zeile zurückschreiben (Änderungen von Claude an der Datenbank)
    const cur = row(op.t, op.id);
    if (!cur && !op.gone) throw new Fail(409, 'Den Eintrag gibt es nicht mehr');
    for (const [k, v] of Object.entries(op.only || {})) if (cur[k] !== v) throw new Fail(409, 'Schon angefangen, lässt sich nicht mehr zurücknehmen');
  }
  for (const op of ops) {
    if (op.restore) { restoreRow(op.t, op.restore); continue; }
    if (op.del) { remove(op.t, op.id); if (op.t === 'tage') emitAll({ t: 'tage', del: op.id }); else emitDel(op.t, op.id); continue; }
    try { patch(op.t, op.id, op.patch); } catch (e) { if (/UNIQUE/i.test(e.message)) throw new Fail(409, 'Die Aufgabe wurde inzwischen neu gemacht'); throw e; }
    if (op.t === 'tage') emitAll({ t: 'tage', row: out('tage', row('tage', op.id)) }); else emit(op.t, row(op.t, op.id));
  }
  q.run('update log set undone = 1 where id = ?', l.id);
  emit('log', row('log', l.id), { adminOnly: true });
});

/** Admins: Notizen, die Claude zu Personen angehängt hat (nur lesen, nie löschbar). */
on('GET', '/api/notizen', 'admin', () => ({ notizen: q.all('select * from notizen order by id desc limit 500') }));

// ---------- Push ----------
on('POST', '/api/push/sub', 'member', ({ body, me }) => {
  const sub = body.sub;
  if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) throw new Fail(400, 'Ungültige Push-Anmeldung');
  const id = createHash('sha256').update(sub.endpoint).digest('hex').slice(0, 32);
  q.run('insert into push_subs (id, member_id, sub, created_at) values (?, ?, ?, ?) on conflict (id) do update set member_id = excluded.member_id, sub = excluded.sub', id, me.id, JSON.stringify(sub), now());
});
// Fehler und Gerätedaten von den Handys (Felix, 11.12.2026: Knöpfe reagieren auf Alex' iPhone nicht). Nur ins Server-Log.
const handyLog = new Map();
on('POST', '/api/handy-log', 'device', ({ body, sess }) => {
  const n = (handyLog.get(sess.id) || 0) + 1;
  handyLog.set(sess.id, n);
  if (n > 40) return; // pro Gerät und Serverstart nicht mehr
  const wer = sess.member_id ? row('members', sess.member_id)?.name || '?' : 'nicht angemeldet';
  console.error(`Handy [${wer}] ${str(body.kind, 20)}: ${str(body.msg, 400)} | ${str(body.where, 120)} | ${str(body.ua, 200)}`);
});
on('POST', '/api/push/test', 'member', ({ me }) => { notify(me.id, 'Putzplan', 'Benachrichtigungen funktionieren!'); });
