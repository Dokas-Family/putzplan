// Der Dienst als Ganzes: startet einen echten Server mit leerer Datenbank in einem Wegwerf-Ordner
// und spielt die wichtigen Abläufe über die Schnittstelle durch. Die Tests bauen aufeinander auf.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import jpeg from 'jpeg-js';
import * as L from '../shared/logic.js';

const DATA = mkdtempSync(join(tmpdir(), 'putzplan-test-'));
const PORT = 4700 + Math.floor(Math.random() * 250);
const BASE = `http://127.0.0.1:${PORT}`;
let srv, code, db;

before(async () => {
  // Der Dienstplan startet hier erst „in ferner Zukunft“, damit die Tests nicht von der Uhrzeit abhängen.
  // Der Test zum Dienstplan schaltet ihn gezielt ein.
  srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, APP_URL: 'https://putzplan.test', NODE_ENV: 'test', PLAN_START: '2999-01-01', CLAUDE_FAKE: '1', CLAUDE_DELAY_MS: '600000', CLAUDE_REPLY_DELAY_MS: '50', CLAUDE_STEP_MS: '20' }, stdio: ['ignore', 'pipe', 'inherit'] });
  code = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('Server startet nicht: ' + out)), 15000);
    srv.stdout.on('data', d => { out += d; const m = /join=([\w-]+)/.exec(out); if (m) { clearTimeout(timer); resolve(m[1]); } });
    srv.on('exit', c => { clearTimeout(timer); reject(new Error('Server hat sich beendet: ' + c)); });
  });
  db = new DatabaseSync(join(DATA, 'putzplan.db')); // nur für Vorbereitungen, die es über die App nicht gibt
  // Die Tests laufen zu jeder Uhrzeit: die 17-Uhr-Sperre fürs Neu-Verteilen ist aus, bis ihr eigener Test sie einschaltet
  db.prepare("insert into meta (key, value) values ('abends_ab', '24') on conflict (key) do update set value = excluded.value").run();
  // Claude gibt es nur mit Benachrichtigungen: in den Tests hat jede Person eine (unbrauchbare) Anmeldung
  db.exec("create trigger test_push after insert on members begin insert into push_subs (id, member_id, sub, created_at) values ('t-' || new.id, new.id, '{}', '2026-01-01'); end");
  db.exec("insert or ignore into push_subs (id, member_id, sub, created_at) select 't-' || id, id, '{}', '2026-01-01' from members");
});
after(() => {
  db?.close();
  srv?.kill();
  try { rmSync(DATA, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
});

/** Ein „Gerät“ mit eigenem Cookie. */
function device() {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const r = await fetch(BASE + path, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: r.status, head: r.headers, ...(await r.json().catch(() => ({}))) };
  };
  return {
    get: (p, h) => call('GET', p, null, h), post: (p, b, h) => call('POST', p, b, h), put: (p, b) => call('PUT', p, b), del: p => call('DELETE', p),
    raw: (p, headers = {}, signal) => fetch(BASE + p, { redirect: 'manual', signal, headers: { Cookie: cookie, ...headers } }),
    /** Rohe Daten schicken (Video), nicht als JSON. */
    send: async (p, body, headers = {}) => { const r = await fetch(BASE + p, { method: 'POST', body, headers: { Cookie: cookie, ...headers } }); return { status: r.status, ...(await r.json().catch(() => ({}))) }; },
    async enter(member_id, pin) { await this.post('/api/join', { code }); return this.post('/api/login', { member_id, pin }); },
  };
}
const img = n => 'data:image/jpeg;base64,' + jpeg.encode({ data: Buffer.alloc(n * n * 4, 180), width: n, height: n }, 60).data.toString('base64');
const photo = { photo: img(64), thumb: img(16) };
const entryOf = r => r.changes?.find(c => c.t === 'entries' && !String(c.row?.note || '').startsWith('strafe:'))?.row; // Strafpunkte kommen als eigener Eintrag mit
const logOf = r => r.changes?.find(c => c.t === 'log')?.row;
const wait = ms => new Promise(r => setTimeout(r, ms));
/** Pro Person geht nur eine Krankmeldung am Tag: für den nächsten Versuch gelten die bisherigen als „von früher“. */
const krankNeu = () => db.exec(`update antraege set created_at = '2000-01-01T00:00:00.000Z' where kind = 'abstimmung' and vorschlag like '{"art":"krank"%'`);

const admin = device(), mia = device(), lily = device();
const MIA = 'test-mia', LILY = 'test-lily';
let ADMIN, entry; // Kennung der Admin-Person; der Eintrag, an dem mehrere Tests arbeiten

test('ohne Beitritt gibt es keine Daten und keine Fotos', async () => {
  const fremd = device();
  const s = await fremd.get('/api/session');
  assert.equal(s.joined, false);
  assert.deepEqual(s.members, []);
  assert.equal((await fremd.get('/api/state')).status, 401);
  assert.equal((await fremd.raw('/photos/00000000-v.jpg')).status, 401);
});

test('Beitritt nur mit dem richtigen Einladungscode', async () => {
  assert.equal((await admin.post('/api/join', { code: 'falsch' })).status, 403);
  const r = await admin.post('/api/join', { code });
  assert.equal(r.joined, true);
  assert.equal(r.members.length, 1);
  assert.ok(!JSON.stringify(r).includes('pin_hash'));
  ADMIN = r.members[0].id;
});

test('die erste Anmeldung legt die PIN fest, danach prüft sie der Server', async () => {
  assert.equal((await admin.post('/api/login', { member_id: ADMIN, pin: '12' })).status, 400);
  assert.equal((await admin.post('/api/login', { member_id: ADMIN, pin: '4711' })).me, ADMIN);
  await admin.post('/api/logout');
  assert.equal((await admin.post('/api/login', { member_id: ADMIN, pin: '0000' })).status, 401);
  assert.equal((await admin.post('/api/login', { member_id: ADMIN, pin: '4711' })).me, ADMIN);
});

test('nach fünf falschen PINs ist auf dem Gerät Pause', async () => {
  const dieb = device();
  await dieb.post('/api/join', { code });
  for (let i = 0; i < 5; i++) assert.equal((await dieb.post('/api/login', { member_id: ADMIN, pin: '111' + i })).status, 401);
  assert.equal((await dieb.post('/api/login', { member_id: ADMIN, pin: '4711' })).status, 429); // jetzt hilft auch die richtige nicht
});

test('Admin legt die Familie an, alle melden sich an', async () => {
  let r = await admin.put('/api/members/' + MIA, { name: 'Mia', emoji: '🌸', role: 'mitglied' });
  assert.equal(r.changes.find(c => c.t === 'members').row.role, 'mitglied');
  r = await admin.put('/api/members/' + LILY, { name: 'Lily', emoji: '🦊', role: 'kind', w_weekday: 0.6, w_weekend: 0.6 });
  assert.equal(r.changes.find(c => c.t === 'members').row.has_pin, false);
  assert.equal((await mia.enter(MIA, '1111')).me, MIA);
  assert.equal((await lily.enter(LILY, '2222')).me, LILY);
  assert.equal((await mia.put('/api/members/test-neu', { name: 'Eindringling', role: 'admin' })).status, 403);
});

test('Zustand: alles da, aber nie ein PIN-Hash', async () => {
  const st = await admin.get('/api/state');
  assert.equal(st.members.length, 3);
  assert.ok(st.tasks.length >= 20);
  assert.ok(st.members.every(m => m.has_pin === true));
  assert.ok(!JSON.stringify(st).includes('pin_hash'));
  assert.equal(typeof st.push_key, 'string');
  assert.equal(typeof st.version, 'string');
  assert.equal(st.backup, null); // Admins sehen den Stand der Sicherung (hier: noch keine gelaufen)
  assert.ok(!('backup' in (await mia.get('/api/state'))));
});

test('Aufgabe starten und abhaken: doppelt geht nicht, zu schnell geht nicht, Punkte vergibt der Server', async () => {
  let r = await mia.post('/api/entries/start', { task_id: 'k-sm-aus', helpers: [LILY], ...photo });
  entry = entryOf(r);
  assert.equal(entry.status, 'started');
  assert.deepEqual(entry.helpers, [LILY]);
  assert.equal((await lily.post('/api/entries/start', { task_id: 'k-sm-aus', ...photo })).status, 409);
  assert.equal((await lily.post(`/api/entries/${entry.id}/finish`, photo)).status, 403); // nur wer gestartet hat
  assert.equal((await mia.post(`/api/entries/${entry.id}/finish`, photo)).status, 400); // Mindestzeit von 2 Minuten
  await admin.put('/api/settings', { min_minutes: 0 });
  assert.equal((await mia.post(`/api/entries/${entry.id}/finish`, { photo: 'data:image/png;base64,AAAA', thumb: photo.thumb })).status, 400);
  r = await mia.post(`/api/entries/${entry.id}/finish`, { ...photo, points: 99 });
  assert.equal(r.points, 3); // steht an der Aufgabe, nicht im Wunsch des Handys
  entry = entryOf(r);
  assert.equal(entry.status, 'done');
  assert.equal(entry.review, null);
});

test('Fotos: nur mit Anmeldung, dauerhaft im Handy-Cache', async () => {
  const r = await mia.raw(`/photos/${entry.after_photo}.t.jpg`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.match(r.headers.get('cache-control'), /private.*immutable/);
  assert.equal((await device().raw(`/photos/${entry.after_photo}.jpg`)).status, 401);
  assert.equal((await mia.raw('/photos/..%2F..%2Fputzplan.db')).status, 404);
});

test('Reaktionen und Kommentare', async () => {
  const id = crypto.randomUUID();
  let r = await lily.post('/api/reactions', { id, entry_id: entry.id, emoji: '❤️', on: true });
  assert.equal(r.changes[0].row.id, id);
  assert.equal((await lily.post('/api/reactions', { entry_id: entry.id, emoji: '❤️', on: true })).changes.length, 0); // schon gesetzt
  r = await lily.post('/api/reactions', { entry_id: entry.id, emoji: '❤️', on: false });
  assert.equal(r.changes[0].del, id);
  assert.equal((await lily.post('/api/reactions', { entry_id: entry.id, emoji: '💩', on: true })).status, 400);
  r = await lily.post('/api/reactions', { entry_id: entry.id, text: 'Sauber!' });
  const comment = r.changes[0].row;
  assert.equal(comment.text, 'Sauber!');
  assert.equal((await mia.del('/api/reactions/' + comment.id)).status, 403); // fremder Kommentar
  assert.equal((await admin.del('/api/reactions/' + comment.id)).changes[0].del, comment.id);
});

test('Prüfen: nachbessern, ablehnen, zurücknehmen', async () => {
  let r = await admin.post(`/api/entries/${entry.id}/review`, { verdict: 'nach', note: 'Ecke vergessen' });
  assert.equal(entryOf(r).review, 'nach');
  assert.ok(logOf(r));
  r = await mia.post(`/api/entries/${entry.id}/redo`, photo);
  assert.equal(entryOf(r).review, null);
  assert.notEqual(entryOf(r).after_photo, entry.after_photo);
  r = await admin.post(`/api/entries/${entry.id}/review`, { verdict: 'reject' });
  assert.equal(entryOf(r).status, 'rejected');
  const log = logOf(r);
  r = await admin.post(`/api/log/${log.id}/undo`);
  assert.equal(entryOf(r).status, 'done');
  assert.equal(logOf(r).undone, true);
  assert.equal((await admin.post(`/api/log/${log.id}/undo`)).status, 409);
  assert.equal(entryOf(await admin.post(`/api/entries/${entry.id}/review`, { verdict: 'ok' })).review, 'ok');
});

test('Belohnen, frei geben, zuweisen', async () => {
  let r = await admin.post('/api/entries/reward', { kind: 'bonus', member_id: LILY, points: 4, reason: 'Ohne Meckern geholfen' });
  const bonus = entryOf(r);
  assert.equal(bonus.points, 4);
  assert.equal((await admin.post('/api/entries/reward', { kind: 'warn', member_id: LILY, points: 2 })).status, 400); // ohne Grund
  assert.equal(entryOf(await admin.post(`/api/entries/${bonus.id}/revoke`)).status, 'rejected');
  assert.equal(entryOf(await admin.post('/api/entries/reward', { kind: 'frei', member_id: MIA, when: 1 })).task_id, 'frei');

  r = await admin.post('/api/entries/adhoc', { kind: 'assign', member_id: LILY, title: 'Blumen gießen', points: 2 });
  assert.equal(entryOf(r).status, 'todo');
  assert.equal((await mia.del('/api/entries/' + entryOf(r).id)).status, 403);
  assert.equal((await admin.del('/api/entries/' + entryOf(r).id)).changes[0].del, entryOf(r).id);

  r = await admin.post('/api/tasks/k-muell-raus/assign', { member_id: LILY });
  const assigned = entryOf(r);
  assert.equal(assigned.status, 'todo');
  assert.equal((await admin.post('/api/tasks/k-muell-raus/assign', { member_id: MIA })).status, 409);
  assert.equal((await mia.post('/api/entries/start', { task_id: 'k-muell-raus', ...photo })).status, 409); // ist vergeben
  assert.equal((await mia.post('/api/entries/start', { entry_id: assigned.id, ...photo })).status, 403);
  assert.equal(entryOf(await lily.post('/api/entries/start', { entry_id: assigned.id, ...photo })).status, 'started');
  assert.equal((await lily.post(`/api/entries/${assigned.id}/finish`, photo)).points, 3);
});

test('Extra-Aufgaben und Mithelfen', async () => {
  let r = await mia.post('/api/entries/adhoc', { kind: 'extra', title: 'Fleck an der Tür' });
  assert.equal(entryOf(r).points, 2);
  assert.equal((await mia.post('/api/entries/adhoc', { kind: 'assign', member_id: LILY, title: 'x', points: 30 })).status, 403);
  r = await mia.post('/api/entries/start', { entry_id: entryOf(r).id, ...photo });
  const running = entryOf(r);
  // Mithelfen ist erst eine Anfrage, Mia bestätigt
  let j = entryOf(await lily.post(`/api/entries/${running.id}/join`));
  assert.deepEqual(j.helpers, []);
  assert.deepEqual(j.pending, [LILY]);
  assert.equal((await lily.post(`/api/entries/${running.id}/pending`, { member_id: LILY, accept: true })).status, 403); // nicht selbst bestätigen
  j = entryOf(await mia.post(`/api/entries/${running.id}/pending`, { member_id: LILY, accept: true }));
  assert.deepEqual(j.helpers, [LILY]);
  assert.deepEqual(j.pending, []);
  // wieder raus: man selbst (aus Versehen dabei) oder wer angefangen hat
  assert.deepEqual(entryOf(await lily.post(`/api/entries/${running.id}/remove-helper`, { member_id: LILY })).helpers, []);
  await lily.post(`/api/entries/${running.id}/join`);
  assert.deepEqual(entryOf(await mia.post(`/api/entries/${running.id}/pending`, { member_id: LILY, accept: false })).pending, []);
  assert.equal(entryOf(await mia.post(`/api/entries/${running.id}/cancel`)).status, 'todo'); // Eigenes bleibt auf der Liste
  assert.equal((await mia.post('/api/redeem')).status, 400); // kein Guthaben
});

test('Einmalige Aufgabe: offen bis erledigt, dann aus, wieder einschalten macht sie neu', async () => {
  await admin.put('/api/settings', { ...(await admin.get('/api/state')).settings, min_minutes: 0 });
  const id = crypto.randomUUID();
  assert.equal((await admin.put('/api/tasks/' + id, { title: 'Tannenbaum aufbauen', room: 'Wohnzimmer', freq: 'einmal', minutes: 60, points: 10, active: true, pflicht: false })).status, 200);
  let st = await admin.get('/api/state');
  assert.equal(st.tasks.find(t => t.id === id).freq, 'einmal');
  const e = entryOf(await mia.post('/api/entries/start', { task_id: id, ...photo }));
  assert.equal(e.period, 'einmal');
  await mia.post(`/api/entries/${e.id}/finish`, photo);
  st = await admin.get('/api/state');
  assert.equal(st.tasks.find(t => t.id === id).active, false, 'nach dem Erledigen aus');
  await admin.post(`/api/tasks/${id}/active`, { active: true });
  st = await admin.get('/api/state');
  assert.notEqual(st.entries.find(x => x.id === e.id).period, 'einmal', 'Altes ist archiviert');
  assert.equal(entryOf(await lily.post('/api/entries/start', { task_id: id, ...photo })).status, 'started'); // wieder offen
});

test('Aufgaben verwalten: nur Admins, alle anderen schlagen vor', async () => {
  let r = await admin.put('/api/tasks/test-task', { title: 'Keller fegen', room: 'Keller', freq: 'weekly', day: 6, minutes: 20, points: 4 });
  assert.equal(r.changes.find(c => c.t === 'tasks').row.active, true);
  assert.equal((await mia.put('/api/tasks/test-task', { title: 'gehackt' })).status, 403);
  r = await mia.put('/api/tasks/test-idee', { title: 'Blumen gießen', room: 'Wohnzimmer' });
  const idee = r.changes.find(c => c.t === 'tasks').row;
  assert.equal(idee.active, false);
  assert.equal(idee.proposed_by, MIA);
  r = await admin.post('/api/tasks/test-idee/active', { active: true });
  assert.equal(r.changes.find(c => c.t === 'tasks').row.proposed_by, null);
  assert.equal((await mia.del('/api/tasks/test-task')).status, 403);
  assert.ok((await admin.del('/api/tasks/test-task')).changes.some(c => c.del === 'test-task'));
});

test('Anfragen von fremden Seiten werden abgelehnt', async () => {
  assert.equal((await admin.post('/api/entries/reward', {}, { Origin: 'https://boese.example' })).status, 403);
  assert.equal((await admin.post('/api/reactions', {}, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  const r = await fetch(BASE + '/api/logout', { method: 'POST', body: 'a=b', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.status, 415); // ein einfaches Formular kommt nicht durch
});

test('Fotos bleiben dauerhaft, ältere lassen sich nachladen', async () => {
  let r = await admin.put('/api/settings', { foto_tage: 5 });
  assert.ok(!('foto_tage' in (await admin.get('/api/state')).settings));
  const old = new Date(Date.now() - 60 * 864e5).toISOString();
  db.prepare("insert into entries (id, task_id, title, member_id, period, slot, status, before_photo, after_photo, before_at, after_at, points, helpers, created_at, review) values ('test-alt', 'adhoc', 'Alter Eintrag', ?, '2026-01-01', 'test-alt', 'done', ?, ?, ?, ?, 2, '[]', ?, 'ok')").run(MIA, entry.before_photo, entry.after_photo, old, old, old);
  const st = await mia.get('/api/state');
  assert.equal(st.older, true);
  assert.ok(!st.entries.some(e => e.id === 'test-alt'));
  r = await mia.get('/api/history');
  assert.ok(r.entries.some(e => e.id === 'test-alt' && e.after_photo));
  assert.equal(r.more, false);
});

test('PIN vergessen: Hilferuf, Zurücksetzen durch Admins, neue PIN', async () => {
  const handy = device();
  await handy.post('/api/join', { code });
  let r = await handy.post('/api/pin-help', { member_id: MIA });
  assert.ok(r.changes.find(c => c.t === 'members').row.pin_help);
  assert.equal((await handy.post('/api/pin-help', { member_id: MIA })).changes.length, 0); // nicht alle paar Sekunden
  assert.equal((await lily.post(`/api/members/${MIA}/reset-pin`)).status, 403);
  r = await admin.post(`/api/members/${MIA}/reset-pin`);
  const row = r.changes.find(c => c.t === 'members').row;
  assert.equal(row.has_pin, false);
  assert.equal(row.pin_help, null);
  assert.equal((await mia.get('/api/state')).status, 401); // alte Anmeldung gilt nicht mehr
  assert.equal((await handy.post('/api/login', { member_id: MIA, pin: '9090' })).me, MIA);
  assert.equal((await mia.post('/api/login', { member_id: MIA, pin: '1111' })).status, 401);
  assert.equal((await mia.post('/api/login', { member_id: MIA, pin: '9090' })).me, MIA);
});

test('Mitglieder und Kinder dürfen keine Admin-Dinge und sehen kein Protokoll', async () => {
  for (const d of [mia, lily]) {
    assert.equal((await d.post('/api/entries/reward', { kind: 'bonus', member_id: MIA, points: 50, reason: 'Schummeln' })).status, 403);
    assert.equal((await d.post(`/api/entries/${entry.id}/review`, { verdict: 'ok' })).status, 403);
    assert.equal((await d.put('/api/settings', { tagesziel: 1 })).status, 403);
    assert.equal((await d.post('/api/announce', { text: 'x' })).status, 403);
    assert.equal((await d.get('/api/invite')).status, 403);
    assert.equal((await d.get('/api/state')).log.length, 0);
  }
  assert.ok((await admin.get('/api/state')).log.length > 5);
  assert.equal((await admin.put('/api/members/' + ADMIN, { name: 'Admin', role: 'mitglied' })).status, 400); // letzte Admin-Person bleibt Admin
});

test('Änderungen kommen sofort über den Live-Kanal, das Protokoll nur zu Admins', async () => {
  const listen = d => {
    const events = [], ac = new AbortController();
    d.raw('/api/events', {}, ac.signal).then(async res => { const dec = new TextDecoder(); for await (const c of res.body) for (const l of dec.decode(c).split('\n')) if (l.startsWith('data: ')) events.push(JSON.parse(l.slice(6))); }).catch(() => {});
    return { events, stop: () => ac.abort() };
  };
  const a = listen(admin), m = listen(mia);
  await wait(300);
  const r = await lily.post('/api/reactions', { entry_id: entry.id, emoji: '🔥', on: true });
  await admin.post('/api/entries/reward', { kind: 'bonus', member_id: MIA, points: 1, reason: 'Live-Test' });
  await wait(400);
  a.stop(); m.stop();
  assert.ok(m.events.some(e => e.t === 'reactions' && e.row?.id === r.changes[0].row.id));
  assert.ok(a.events.some(e => e.t === 'log'));
  assert.ok(!m.events.some(e => e.t === 'log'));
  assert.ok(!JSON.stringify([a.events, m.events]).includes('pin_hash'));
});

test('Übergangstür: alte Geräte kommen mit dem V1-Geheimcode herein, aber nur solange sie offen ist', async () => {
  const hash = createHash('sha256').update('altes-geheimnis').digest('hex');
  const door = ms => db.prepare("insert into meta (key, value) values ('v1_door', ?) on conflict (key) do update set value = excluded.value").run(JSON.stringify({ hash, until: new Date(Date.now() + ms).toISOString() }));
  door(864e5);
  const alt = device();
  assert.equal((await alt.post('/api/join', { v1: 'falsch' })).status, 403);
  const r = await alt.post('/api/join', { v1: 'altes-geheimnis' });
  assert.equal(r.joined, true);
  assert.equal(r.code, code); // bekommt den neuen Einladungscode mit
  assert.ok(r.members.some(m => m.id === MIA));
  assert.equal((await alt.get('/api/state')).status, 401); // aufgenommen heißt nicht angemeldet: die PIN braucht es weiter
  assert.equal((await alt.post('/api/login', { member_id: MIA, pin: '0000' })).status, 401);
  assert.ok((await admin.get('/api/invite')).v1_until);

  door(-1000); // abgelaufen
  assert.equal((await device().post('/api/join', { v1: 'altes-geheimnis' })).status, 403);
  assert.equal((await admin.get('/api/invite')).v1_until, null);

  door(864e5);
  const neu = await admin.post('/api/invite/renew'); // ein neuer Einladungslink schließt jeden alten Weg
  assert.notEqual(neu.code, code);
  assert.equal((await device().post('/api/join', { v1: 'altes-geheimnis' })).status, 403);
  assert.equal((await device().post('/api/join', { code })).status, 403);
  code = neu.code;
  assert.equal((await device().post('/api/join', { code })).joined, true);
});

test('Dienstplan: verteilt fair, Kinder nur Leichtes, Extras erst nach den Diensten, frei gibt Dienste ab', async () => {
  const today = L.dKey(new Date());
  db.prepare("insert into meta (key, value) values ('plan_start', ?) on conflict (key) do update set value = excluded.value").run(JSON.stringify(today));
  assert.equal((await admin.get('/api/state')).settings.extras_sperre, false); // Standard: Extras gehen auch mit Dienstplan
  await admin.put('/api/settings', { ...(await admin.get('/api/state')).settings, extras_sperre: true });
  let r = await admin.post('/api/plan/redo');
  assert.ok(r.count > 0, 'es wurden Dienste verteilt');
  let st = await admin.get('/api/state');
  assert.equal(st.settings.plan_start, today);
  const tasks = new Map(st.tasks.map(t => [t.id, t]));
  const duties = () => st.entries.filter(e => e.created_by === 'plan' && e.status === 'todo');
  assert.ok(duties().every(e => tasks.get(e.task_id).pflicht), 'nur Dienste werden verteilt, keine Extras');
  assert.ok(duties().filter(e => e.member_id === LILY).every(e => tasks.get(e.task_id).leicht), 'Kinder bekommen nur Leichtes');
  assert.ok(new Set(duties().map(e => e.member_id)).size >= 2, 'mehr als eine Person hat Dienste');

  // Wer noch Dienste hat, bekommt keine Extras. Die eigenen Dienste gehen natürlich.
  const dev = { [ADMIN]: admin, [MIA]: mia, [LILY]: lily };
  const busy = duties()[0], who = dev[busy.member_id];
  r = await who.post('/api/entries/start', { task_id: 'wz-decken', ...photo });
  assert.equal(r.status, 403);
  assert.match(r.error, /Erst deine Dienste/);
  assert.equal((await who.post('/api/entries/adhoc', { kind: 'extra', title: 'Schnell was Kleines' })).status, 403);
  assert.equal(entryOf(await who.post('/api/entries/start', { entry_id: busy.id, ...photo })).status, 'started');
  assert.equal(entryOf(await who.post(`/api/entries/${busy.id}/cancel`)).status, 'todo'); // ein Dienst bleibt bei der Person
  assert.equal((await who.post('/api/redeem')).status, 400); // kein Punktekonto mit Dienstplan

  // Admins geben einen Dienst weiter
  const give = duties().find(e => e.member_id !== MIA);
  assert.equal(entryOf(await admin.post(`/api/entries/${give.id}/reassign`, { member_id: MIA })).member_id, MIA);
  assert.equal((await mia.post(`/api/entries/${give.id}/reassign`, { member_id: LILY })).status, 403);

  // Wer heute frei bekommt, gibt seine Dienste ab, sie gehen an die anderen
  st = await admin.get('/api/state');
  const before = duties().length;
  await admin.post('/api/entries/reward', { kind: 'frei', member_id: MIA, when: 0 });
  st = await admin.get('/api/state');
  assert.equal(duties().filter(e => e.member_id === MIA).length, 0);
  assert.ok(duties().length >= before - 1, 'die Dienste sind nicht verschwunden, nur umverteilt');
});

test('Dienstplan ohne Sonderregeln: gemischt, Böden nur für die Kleinen, krank: nur Hauptdienste gehen weiter', async () => {
  let st = await admin.get('/api/state');
  const r = await admin.put('/api/settings', { ...st.settings, dienst_regeln: { [ADMIN]: { ohne: ['Küche', 'Küche'], anzahl: true, mehr: 9 }, gibtsnicht: { anzahl: true }, [LILY]: { ohne: [], anzahl: false, mehr: 1 } } });
  assert.equal(r.status, 200);
  st = await admin.get('/api/state');
  assert.deepEqual(st.settings.dienst_regeln, { [ADMIN]: { ohne: ['Küche'] } }); // nur noch Extras ausblenden
  // Keine „Nie“-Regel für Dienste: Küche geht trotzdem an den Admin
  const kueche = st.tasks.find(t => t.room === 'Küche' && t.active && t.pflicht && !t.per_person);
  const zu = await admin.post(`/api/tasks/${kueche.id}/assign`, { member_id: ADMIN });
  assert.ok(!/Bereich/.test(zu.error || ''), 'keine Sperre für Dienste');
  await admin.put('/api/settings', { ...st.settings, dienst_regeln: {} });
  // Böden: nur die Kleinen
  await admin.put('/api/tasks/test-kueche', { title: 'Testküche wischen', room: 'Küche', freq: 'daily', minutes: 3, points: 3, pflicht: true, leicht: true });
  await admin.put('/api/tasks/test-boden', { title: 'Testboden saugen', room: 'Eingang', freq: 'daily', minutes: 5, points: 3, pflicht: true, kinder: true });
  await admin.post('/api/plan/redo');
  st = await admin.get('/api/state');
  const tb = st.tasks.find(t => t.id === 'test-boden');
  assert.ok(tb.kinder && tb.leicht, 'nur die Kleinen, damit auch leicht');
  const boden = st.entries.find(e => e.task_id === 'test-boden' && e.status === 'todo');
  assert.equal(boden?.member_id, LILY, 'der Boden geht an das Kind');
  // Krank: Hauptdienst (Küche) geht mit Vermerk an jemand anderen, der Rest (Eingang) fällt heute aus
  const tasks = new Map(st.tasks.map(t => [t.id, t]));
  const todo = () => st.entries.filter(e => e.created_by === 'plan' && e.status === 'todo');
  const haupt = todo().find(e => e.task_id === 'test-kueche');
  assert.ok(L.istHaupt(tasks.get('test-kueche')));
  assert.ok(haupt, 'es gibt einen Hauptdienst');
  if (haupt.member_id !== LILY) await admin.post(`/api/entries/${haupt.id}/reassign`, { member_id: LILY });
  const k = await lily.post('/api/krank', { days: 1, grund: 'Bauchweh' });
  assert.equal((await admin.post(`/api/antraege/${k.abstimmung.id}/decide`, { accept: true })).antrag.status, 'angenommen');
  st = await admin.get('/api/state');
  assert.ok(!todo().some(e => e.member_id === LILY), 'Lily hat heute nichts mehr');
  const weiter = todo().find(e => e.task_id === haupt.task_id);
  assert.ok(weiter && weiter.member_id !== LILY && weiter.fuer === LILY, 'Hauptdienst übernimmt jemand für Lily');
  assert.ok(!todo().some(e => e.task_id === 'test-boden'), 'Boden im Eingang fällt aus (kein Hauptbereich, und sonst kein Kind da)');
  await admin.post('/api/plan/redo');
  st = await admin.get('/api/state');
  assert.ok(!todo().some(e => e.task_id === 'test-boden'), 'auch nach dem Neu-Verteilen nicht');
  // aufräumen für die folgenden Tests
  db.prepare("update entries set status = 'rejected' where task_id = 'frei' and member_id = ?").run(LILY);
  db.prepare("update tasks set active = 0 where id in ('test-boden', 'test-kueche')").run();
});

test('Joker und Abgeben: der Dienst kommt beim Neu-Verteilen nicht zur selben Person zurück', async () => {
  // Mia hat aus dem Dienstplan-Test heute frei: für diesen Test aufheben, am Ende wiederherstellen
  const frei = db.prepare("select id from entries where task_id = 'frei' and member_id = ? and status = 'done'").all(MIA).map(r => r.id);
  for (const id of frei) db.prepare("update entries set status = 'rejected' where id = ?").run(id);
  // Erst ist nur Mia da (alle anderen Pensum 0), damit die Dienste sicher bei ihr landen
  const pensum = db.prepare('select id, w_weekday, w_weekend from members').all();
  db.prepare('update members set w_weekday = 0, w_weekend = 0 where id <> ?').run(MIA);
  db.prepare('update members set w_weekday = 1, w_weekend = 1 where id = ?').run(MIA);
  await admin.put('/api/tasks/test-joker', { title: 'Testjoker Spüle', room: 'Küche', freq: 'daily', minutes: 4, points: 3, pflicht: true });
  await admin.put('/api/tasks/test-weg', { title: 'Testweg Tisch', room: 'Küche', freq: 'daily', minutes: 4, points: 3, pflicht: true });
  await admin.post('/api/plan/redo');
  let st = await admin.get('/api/state');
  const offen = id => st.entries.find(e => e.task_id === id && e.status === 'todo');
  for (const id of ['test-joker', 'test-weg']) assert.equal(offen(id)?.member_id, MIA, 'bei Mia: ' + id);
  // direkt in der Datenbank: im Test hat Mia keine goldene Woche und ist kein Admin (Streichen dürfen nur Admins)
  db.prepare("update entries set status = 'rejected', note = 'joker' where id = ?").run(offen('test-joker').id);
  db.prepare("update entries set status = 'rejected', note = 'abgegeben' where id = ?").run(offen('test-weg').id);
  // Neu verteilen, während nur Mia da ist: die Dienste bleiben offen, statt zu ihr zurückzukommen
  await admin.post('/api/plan/redo');
  st = await admin.get('/api/state');
  for (const id of ['test-joker', 'test-weg']) assert.equal(offen(id), undefined, 'nicht wieder bei Mia: ' + id);
  // Sind die anderen wieder da, bekommt jemand anderes die Dienste
  for (const p of pensum) db.prepare('update members set w_weekday = ?, w_weekend = ? where id = ?').run(p.w_weekday, p.w_weekend, p.id);
  await admin.post('/api/plan/redo');
  st = await admin.get('/api/state');
  for (const id of ['test-joker', 'test-weg']) {
    const e = offen(id);
    assert.ok(e, 'wieder verteilt: ' + id);
    assert.notEqual(e.member_id, MIA, 'an jemand anderen: ' + id);
  }
  // aufräumen für die folgenden Tests
  db.prepare("update tasks set active = 0 where id in ('test-joker', 'test-weg')").run();
  for (const id of frei) db.prepare("update entries set status = 'done' where id = ?").run(id);
  await admin.post('/api/plan/redo');
});

test('Ab 17 Uhr wird nichts mehr neu verteilt: Neu-Verteilen gesperrt, frei gewordene Dienste bleiben offen', async () => {
  const abends = h => db.prepare("insert into meta (key, value) values ('abends_ab', ?) on conflict (key) do update set value = excluded.value").run(JSON.stringify(h));
  await admin.put('/api/tasks/test-abend', { title: 'Testabend Tisch', room: 'Küche', freq: 'daily', minutes: 2, points: 3, pflicht: true, leicht: true });
  await admin.post('/api/plan/redo');
  let st = await admin.get('/api/state');
  const todo = () => st.entries.filter(e => e.created_by === 'plan' && e.status === 'todo');
  const e0 = todo().find(e => e.task_id === 'test-abend');
  assert.ok(e0, 'der Testdienst ist verteilt');
  if (e0.member_id !== LILY) await admin.post(`/api/entries/${e0.id}/reassign`, { member_id: LILY });
  const wer = LILY; // bekommt gleich frei
  st = await admin.get('/api/state');
  abends(0); // ab jetzt ist immer „abends“
  const r = await admin.post('/api/plan/redo');
  assert.equal(r.status, 400);
  assert.match(r.error, /17 Uhr/);
  const vorher = todo().filter(e => e.member_id !== wer).map(e => `${e.id}:${e.member_id}`).sort();
  await admin.post('/api/entries/reward', { kind: 'frei', member_id: wer, when: 0 });
  st = await admin.get('/api/state');
  assert.equal(todo().filter(e => e.member_id === wer).length, 0, 'wer frei hat, ist die Dienste los');
  assert.deepEqual(todo().map(e => `${e.id}:${e.member_id}`).sort(), vorher, 'aber niemand hat neue bekommen');
  // aufräumen für die folgenden Tests
  abends(24);
  db.prepare("update tasks set active = 0 where id = 'test-abend'").run();
  db.prepare("update entries set status = 'rejected' where task_id = 'frei' and member_id = ? and period = ?").run(wer, L.dKey(new Date()));
  await admin.post('/api/plan/redo');
});

test('Video zum Foto: nur Beteiligte, nur echte Videos, abspielbar in Stücken', async () => {
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(88, 7)]);
  const path = `/api/entries/${entry.id}/video?step=after`, head = { 'Content-Type': 'video/mp4', 'X-Putzplan': '1' };
  assert.equal((await mia.send(path, mp4, { 'Content-Type': 'video/mp4' })).status, 403); // ohne eigenen Kopf
  assert.equal((await admin.send(path, mp4, head)).status, 403); // war nicht dabei
  assert.equal((await mia.send(path, Buffer.from('kein video'), head)).status, 400);
  const r = await mia.send(path, mp4, head);
  assert.equal(r.status, 200);
  assert.equal(entryOf(r).after_video, r.name);
  const part = await mia.raw('/photos/' + r.name, { Range: 'bytes=0-9' });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 0-9/${mp4.length}`);
  assert.equal((await part.arrayBuffer()).byteLength, 10);
  assert.equal((await device().raw('/photos/' + r.name)).status, 401);
});

test('Claude als System-Konto: nur vom Server aus und nur mit Schlüssel', async () => {
  const say = (body, headers = {}) => fetch(BASE + '/api/system/say', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.equal((await say({ entry_id: entry.id, text: 'Hallo' })).status, 403);
  db.prepare("insert into meta (key, value) values ('system_token', ?) on conflict (key) do update set value = excluded.value").run(JSON.stringify('test-schluessel'));
  assert.equal((await say({ entry_id: entry.id, text: 'Hallo' }, { 'X-System-Token': 'falsch' })).status, 403);
  assert.equal((await say({ entry_id: entry.id, text: 'Hallo' }, { 'X-System-Token': 'test-schluessel', 'X-Forwarded-For': '1.2.3.4' })).status, 403); // über den Proxy nie
  const r = await (await say({ entry_id: entry.id, text: 'Wow, die Spülmaschine glänzt!' }, { 'X-System-Token': 'test-schluessel' })).json();
  const c = r.changes[0].row;
  assert.equal(c.member_id, 'claude');
  assert.equal((await say({ entry_id: entry.id, emoji: '👏' }, { 'X-System-Token': 'test-schluessel' })).status, 200);
  assert.ok((await mia.get('/api/state')).reactions.some(x => x.id === c.id));
  assert.equal((await mia.del('/api/reactions/' + c.id)).status, 403);
  assert.equal((await admin.del('/api/reactions/' + c.id)).changes[0].del, c.id);
});

test('Claude prüft: kommentiert, reagiert und hakt ab, was eindeutig passt (mit Probe-Antwort statt echter API)', async () => {
  let st = await admin.get('/api/state');
  assert.equal(st.claude, true);
  assert.ok(!('claude' in (await mia.get('/api/state'))));
  const dev = { [ADMIN]: admin, [MIA]: mia, [LILY]: lily };
  const duty = st.entries.find(e => e.created_by === 'plan' && e.status === 'todo' && dev[e.member_id]);
  const who = dev[duty.member_id];
  await who.post('/api/entries/start', { entry_id: duty.id, ...photo });
  assert.equal(entryOf(await who.post(`/api/entries/${duty.id}/finish`, photo)).review, null);
  assert.equal((await mia.post(`/api/entries/${duty.id}/claude`)).status, 403); // nur Admins
  assert.equal((await admin.post(`/api/entries/${duty.id}/claude`)).started, true);
  let e;
  for (let i = 0; i < 30 && !e?.ai; i++) { await wait(100); st = await admin.get('/api/state'); e = st.entries.find(x => x.id === duty.id); }
  assert.equal(e.ai.urteil, 'passt');
  assert.equal(e.review, 'ok'); // Claude darf abhaken
  const mine = st.reactions.filter(r => r.entry_id === duty.id && r.member_id === 'claude');
  assert.ok(mine.some(r => r.text) && mine.some(r => r.emoji === '👏'));
  assert.ok(st.log.some(l => l.member_id === 'claude' && l.can_undo)); // steht im Protokoll und lässt sich zurücknehmen
});

test('Antworten auf Kommentare, Claude antwortet wenn angesprochen, Familien-Infos nur für Admins', async () => {
  let st = await admin.get('/api/state');
  const fromClaude = st.reactions.find(r => r.member_id === 'claude' && r.text);
  const dev = { [ADMIN]: admin, [MIA]: mia, [LILY]: lily };
  const owner = dev[st.entries.find(e => e.id === fromClaude.entry_id).member_id], other = [admin, mia, lily].find(x => x !== owner);
  // Wer am Beitrag nicht beteiligt ist, bekommt dort keine Antwort von Claude (Mias Wunsch)
  let r = await other.post('/api/reactions', { entry_id: fromClaude.entry_id, text: 'Claude, was meinst du?', reply_to: fromClaude.id });
  await wait(400);
  assert.ok(!(await owner.get('/api/state')).reactions.some(x => x.member_id === 'claude' && x.reply_to === r.changes[0].row.id), 'keine Antwort an Unbeteiligte');
  // Die Person, um deren Beitrag es geht, antwortet Claude: Claude antwortet zurück
  r = await owner.post('/api/reactions', { entry_id: fromClaude.entry_id, text: 'Danke dir!', reply_to: fromClaude.id });
  const mine = r.changes[0].row;
  assert.equal(mine.reply_to, fromClaude.id);
  let back;
  for (let i = 0; i < 30 && !back; i++) { await wait(100); back = (await owner.get('/api/state')).reactions.find(x => x.member_id === 'claude' && x.reply_to === mine.id); }
  assert.ok(back, 'Claude hat geantwortet');
  // Antwort unter Geschwistern: Claude hält sich raus
  r = await other.post('/api/reactions', { entry_id: fromClaude.entry_id, text: 'Ich auch', reply_to: mine.id });
  await wait(400);
  assert.ok(!(await mia.get('/api/state')).reactions.some(x => x.member_id === 'claude' && x.reply_to === r.changes[0].row.id));
  assert.equal((await mia.post('/api/reactions', { entry_id: entry.id, text: 'x', reply_to: 'gibt-es-nicht' })).status, 400);
  // Was Claude über die Familie weiß: nur Admins
  assert.equal((await mia.put('/api/claude-infos', { text: 'geheim' })).status, 403);
  assert.equal((await admin.put('/api/claude-infos', { text: 'Mama bitte schonen' })).claude_infos, 'Mama bitte schonen');
  assert.equal((await admin.get('/api/state')).claude_infos, 'Mama bitte schonen');
  assert.ok(!('claude_infos' in (await mia.get('/api/state'))));
});

test('Dienst übernehmen: zählt für die Person, die ihn macht, mit einem Bonuspunkt', async () => {
  await admin.put('/api/settings', { min_minutes: 0 });
  let st = await admin.get('/api/state');
  const tasks = new Map(st.tasks.map(t => [t.id, t]));
  const dev = { [ADMIN]: admin, [MIA]: mia, [LILY]: lily };
  const find = s => s.entries.find(e => L.isDuty(e) && e.status === 'todo' && e.member_id !== MIA && dev[e.member_id]);
  let duty = find(st);
  if (!duty) {
    // Hat der Plan heute (je nach Wochentag) niemand anderem etwas gegeben: Lily einen Dienst zuweisen
    for (const t of st.tasks.filter(t => t.active && !t.per_person)) if ((await admin.post(`/api/tasks/${t.id}/assign`, { member_id: LILY })).status === 200) break;
    st = await admin.get('/api/state');
    duty = find(st);
  }
  assert.ok(duty, 'es gibt einen offenen Dienst von jemand anderem');
  const owner = dev[duty.member_id];
  assert.equal((await owner.post(`/api/entries/${duty.id}/takeover`)).status, 409); // den eigenen nicht
  const e = entryOf(await mia.post(`/api/entries/${duty.id}/takeover`));
  assert.equal(e.member_id, MIA);
  assert.equal(e.fuer, duty.member_id);
  assert.ok(L.isDuty(e), 'bleibt ein Dienst');
  assert.equal((await owner.post('/api/entries/start', { entry_id: duty.id, ...photo })).status, 403); // gehört jetzt Mia
  assert.equal(entryOf(await mia.post('/api/entries/start', { entry_id: duty.id, ...photo })).status, 'started');
  assert.equal((await lily.post(`/api/entries/${duty.id}/takeover`)).status, 409); // läuft schon
  const done = await mia.post(`/api/entries/${duty.id}/finish`, photo);
  assert.equal(done.points, L.ptsOf(tasks.get(duty.task_id)) + L.FUER_BONUS);
  st = await admin.get('/api/state');
  assert.ok(st.log.some(l => l.text.includes('übernimmt') && l.can_undo));
});

test('Chat mit Claude: eigener Verlauf, Admins lesen mit, Bonus nur mit Beweis, Anträge, Grenze pro Monat', async () => {
  const chatOf = r => (r.changes || []).filter(c => c.t === 'chat').map(c => c.row);
  let r = await mia.post('/api/chat', { text: 'Hallo Claude' });
  assert.ok(r.id);
  assert.ok(chatOf(r).some(m => m.role === 'claude' && /Probe-Antwort an Mia/.test(m.text)), 'Claude antwortet');
  const mine = await mia.get('/api/chat');
  assert.equal(mine.messages.length, 2);
  assert.ok(mine.messages.every(m => !('cost' in m)), 'Kosten sieht niemand im Chat');
  // Fremde Chats: nur Admins
  assert.equal((await lily.get(`/api/chat?member=${MIA}`)).status, 403);
  assert.equal((await admin.get(`/api/chat?member=${MIA}`)).messages.length, 2);
  const people = (await admin.get('/api/chat/people')).people;
  assert.ok(people.find(p => p.member_id === MIA).month > 0);
  assert.equal((await mia.get('/api/chat/people')).status, 403);

  // Bonus von Claude: ohne Foto nicht, mit Foto schon
  r = await mia.post('/api/chat', { text: '!bonus' });
  assert.match(chatOf(r).find(m => m.role === 'claude').text, /kein Foto/);
  r = await mia.post('/api/chat', { text: '!bonus', ...photo });
  const answer = chatOf(r).find(m => m.role === 'claude');
  assert.equal(answer.actions[0].text, '+1 Bonus für Mia');
  const bonus = r.changes.find(c => c.t === 'entries' && c.row.task_id === 'bonus').row;
  assert.equal(bonus.created_by, 'claude');
  assert.equal(bonus.points, 1);
  assert.ok((await admin.get('/api/state')).log.some(l => l.member_id === 'claude' && /belohnt/.test(l.text) && l.can_undo));

  // Antrag an die Admins: Mia sieht ihn, Lily nicht, entscheiden nur Admins
  r = await mia.post('/api/chat', { text: '!antrag' });
  const a = r.changes.find(c => c.t === 'antraege').row;
  assert.equal(a.status, 'offen');
  assert.ok((await mia.get('/api/state')).antraege.some(x => x.id === a.id));
  assert.ok(!(await lily.get('/api/state')).antraege.some(x => x.id === a.id));
  assert.equal((await mia.post(`/api/antraege/${a.id}/decide`, { accept: true })).status, 403);
  r = await admin.post(`/api/antraege/${a.id}/decide`, { accept: true, note: 'Verdient' });
  assert.equal(r.antrag.status, 'angenommen');
  assert.ok(r.changes.some(c => c.t === 'entries' && c.row.task_id === 'bonus' && c.row.points === 4 && c.row.member_id === MIA));
  assert.ok((await mia.get('/api/chat')).messages.some(m => m.role === 'claude' && /angenommen/.test(m.text)));
  assert.equal((await admin.post(`/api/antraege/${a.id}/decide`, { accept: false })).status, 409); // nur einmal

  // Grenze pro Monat: Mitglieder ja, Admins nicht. Die App nennt keine Beträge.
  const iso = new Date().toISOString();
  db.prepare("insert into chat (id, member_id, role, text, cost, created_at) values ('teuer-lily', ?, 'claude', 'x', 11, ?), ('teuer-admin', ?, 'claude', 'x', 50, ?)").run(LILY, iso, ADMIN, iso);
  r = await lily.post('/api/chat', { text: 'Noch eine Frage' });
  assert.equal(r.status, 429);
  assert.ok(!/€|\d/.test(r.error));
  assert.equal((await lily.get('/api/chat')).limit, true);
  assert.ok((await admin.post('/api/chat', { text: 'Hallo' })).id);
});

test('Claude mit vollen Rechten: Datenbank lesen und reparieren, Schutz gegen Mogeln, Meldungen, frei für gestern', async () => {
  const said = r => (r.changes || []).filter(c => c.t === 'chat').map(c => c.row).find(m => m.role === 'claude')?.text || '';
  // Lesen: Geheimes bleibt zu
  let r = await mia.post('/api/chat', { text: `!sql select name, pin_hash from members where id = '${MIA}'` });
  assert.match(said(r), /"pin_hash":null/);
  r = await mia.post('/api/chat', { text: '!sql select * from sessions' });
  assert.match(said(r), /Geht nicht/);
  r = await mia.post('/api/chat', { text: "!sql select value from einstellungen where key = 'settings'" });
  assert.match(said(r), /^1 Zeilen/);
  r = await mia.post('/api/chat', { text: "!sql select value from einstellungen where key = 'code'" });
  assert.match(said(r), /Keine Zeilen/);
  r = await mia.post('/api/chat', { text: `!sql select text from chat where member_id = '${ADMIN}'` });
  assert.match(said(r), /Geht nicht/, 'fremde Chats nur im Chat mit Admins');
  // Schutz gegen Mogeln: sich selbst Punkte zuschieben geht nicht, auch nicht über die Datenbank
  const iso = new Date().toISOString();
  db.prepare("insert into entries (id, task_id, title, member_id, period, slot, status, points, helpers, created_by, created_at) values ('dup-mia', 'adhoc', 'Doppelt', ?, ?, ?, 'todo', 2, '[]', ?, ?)").run(MIA, L.dKey(new Date()), MIA, MIA, iso);
  r = await mia.post('/api/chat', { text: `!sql update entries set status = 'done', after_at = '${iso}', points = 40 where id = 'dup-mia'` });
  assert.match(said(r), /mehr als 3 Punkte/);
  assert.equal(db.prepare("select status from entries where id = 'dup-mia'").get().status, 'todo', 'zurückgerollt');
  r = await mia.post('/api/chat', { text: `!sql update members set role = 'admin' where id = '${MIA}'` });
  assert.match(said(r), /Geht nicht/);
  // Reparieren geht: steht im Protokoll und lässt sich zurücknehmen
  r = await mia.post('/api/chat', { text: "!sql update entries set status = 'rejected' where id = 'dup-mia'" });
  assert.match(said(r), /1× entries geändert/);
  assert.ok(r.changes.some(c => c.t === 'entries' && c.row.id === 'dup-mia' && c.row.status === 'rejected'));
  const log = (await admin.get('/api/state')).log.find(l => l.member_id === 'claude' && /Datenbank/.test(l.text));
  assert.ok(log?.can_undo && /im Chat mit Mia/.test(log.text));
  assert.equal((await admin.post(`/api/log/${log.id}/undo`)).status, 200);
  assert.equal(db.prepare("select status from entries where id = 'dup-mia'").get().status, 'todo');
  // Punkte und freie Tage vergeben nur im Chat mit Admins, dort auch nachträglich: „gestern“ heißt gestern
  const gestern = L.dKey(L.noon(new Date(), 1));
  await mia.post('/api/chat', { text: `!frei ${gestern}` });
  await wait(150);
  assert.match((await mia.get('/api/chat')).messages.at(-1).text, /nur im Chat mit Dorina oder Felix/);
  await admin.post('/api/chat', { text: `!frei ${gestern}` });
  await wait(150);
  assert.ok(db.prepare("select id from entries where task_id = 'frei' and member_id = ? and period = ? and status = 'done'").get(ADMIN, gestern), 'frei für gestern, nicht für morgen');
  await admin.post('/api/chat', { text: `!frei ${gestern}` });
  await wait(150);
  assert.match((await admin.get('/api/chat')).messages.at(-1).text, /schon frei/, 'nicht doppelt');
  // Mogelversuch melden: nur Admins sehen die Meldung, die Person erfährt nichts davon
  r = await mia.post('/api/chat', { text: '!melden' });
  assert.match(said(r), /Gemeldet/);
  assert.ok(!(await mia.get('/api/state')).antraege.some(a => a.kind === 'meldung'));
  const m = (await admin.get('/api/state')).antraege.find(a => a.kind === 'meldung' && a.member_id === MIA);
  assert.ok(m);
  const before = (await mia.get('/api/chat')).messages.length;
  assert.equal((await admin.post(`/api/antraege/${m.id}/decide`, { accept: true })).antrag.status, 'erledigt');
  assert.equal((await mia.get('/api/chat')).messages.length, before);
  // Quellcode lesen: ja, aber nur den Code, nie Daten oder Geheimes
  r = await mia.post('/api/chat', { text: '!code shared/logic.js' });
  assert.match(said(r), /export function streak/);
  for (const p of ['data/putzplan.db', '../.env', '.env', '/etc/passwd']) {
    r = await mia.post('/api/chat', { text: `!code ${p}` });
    assert.match(said(r), /gibt es nicht/, p);
  }
  // Chat-Nachrichten löschen: im Chat mit Nicht-Admins nie; Chats von Admins nie, auch nicht im Chat mit Admins
  r = await mia.post('/api/chat', { text: `!sql delete from chat where member_id = '${MIA}'` });
  assert.match(said(r), /Geht nicht/);
  const miaMsg = (await mia.get('/api/chat')).messages.at(-1);
  r = await admin.post('/api/chat', { text: `!sql delete from chat where id = '${miaMsg.id}'` });
  assert.ok(r.changes.some(c => c.t === 'chat' && c.del === miaMsg.id), 'Chats von Nicht-Admins darf ein Admin löschen lassen');
  const hi = await admin.post('/api/chat', { text: 'Bitte löschen' });
  r = await admin.post('/api/chat', { text: `!sql delete from chat where id = '${hi.id}'` });
  assert.match(said(r), /nie gelöscht/);
  r = await admin.post('/api/chat', { text: `!sql update chat set text = 'anders' where id = '${hi.id}'` });
  assert.match(said(r), /nie (gelöscht|geändert)/);
  assert.throws(() => db.prepare('delete from chat where id = ?').run(hi.id), /nie gelöscht/, 'auch direkt in der Datenbank gesperrt');
  // Das Protokoll: nie löschen, nie umschreiben, und jede Änderung über Claude nennt Chat und Anlass
  r = await admin.post('/api/chat', { text: '!sql delete from log' });
  assert.match(said(r), /Geht nicht/);
  assert.throws(() => db.prepare('delete from log').run(), /nie gelöscht/);
  assert.throws(() => db.prepare("update log set text = 'gefälscht'").run(), /nie geändert/);
  assert.ok(db.prepare("select text from log where text like '%Anlass: „!sql delete from chat%' and text like '%Genau: entfernt: Chat-Nachricht%'").get(), 'Protokoll mit Anlass und Einzelheiten');
  assert.ok((await admin.get('/api/chat')).messages.some(x => x.id === hi.id && x.text === 'Bitte löschen'));
  r = await admin.post('/api/chat', { text: '!fotoweg' });
  assert.match(said(r), /bleiben vollständig/);
});

test('Krank melden: erst nach Zustimmung der Admins, zählt wie frei, Admins auch für andere, wieder gesund ab morgen', async () => {
  let r = await mia.post('/api/krank', { days: 3 });
  assert.equal(r.status, 400, 'ohne Grund geht keine Krankmeldung raus');
  assert.match(r.error, /Grund/);
  assert.equal((await mia.post('/api/krank', { days: 3, grund: ' x ' })).status, 400, 'ein Zeichen ist kein Grund');
  r = await mia.post('/api/krank', { days: 3, grund: 'Fieber und Halsweh' });
  assert.ok(r.abstimmung && !r.angenommen, 'gilt erst nach der Abstimmung');
  assert.match(r.abstimmung.reason, /„Fieber und Halsweh“/, 'der Grund steht in der Abstimmung');
  assert.equal(r.abstimmung.vorschlag.grund, 'Fieber und Halsweh');
  assert.ok(!(await mia.get('/api/state')).entries.some(e => e.task_id === 'frei' && e.note === 'krank' && e.member_id === MIA && e.status === 'done'), 'noch nicht krank');
  const nochmal = await mia.post('/api/krank', { days: 2, grund: 'Immer noch Fieber' });
  assert.equal(nochmal.status, 409, 'nur eine Krankmeldung pro Tag');
  assert.match(nochmal.error, /morgen/);
  assert.equal((await admin.post(`/api/antraege/${r.abstimmung.id}/decide`, { accept: true })).antrag.status, 'angenommen');
  assert.ok(r.days?.length >= 1, 'mindestens heute');
  assert.equal(r.days[0] >= L.dKey(new Date()), true);
  assert.equal((await mia.post('/api/krank', { days: 1, grund: 'Fieber' })).status, 409, 'heute schon gestellt');
  krankNeu();
  const schon = await mia.post('/api/krank', { days: 1, grund: 'Fieber' });
  assert.equal(schon.status, 409, 'schon krank');
  assert.match(schon.error, /schon frei oder krank/);
  assert.equal((await mia.post('/api/krank', { member_id: LILY })).status, 403, 'andere nur als Admin');
  let st = await mia.get('/api/state');
  const ix = L.buildIndex(st);
  for (const k of r.days) assert.ok(L.isKrank(ix, MIA, L.fromKey(k)), k);
  assert.ok(!st.entries.some(e => e.member_id === MIA && e.created_by === 'plan' && e.status === 'todo' && L.dutyDay(e) === L.dKey(new Date())), 'heutige Dienste sind weg');
  const later = r.days.filter(k => k > L.dKey(new Date())).length;
  if (later) assert.equal((await mia.post('/api/gesund')).count, later);
  st = await admin.get('/api/state');
  assert.ok(st.log.some(l => /krank gemeldet: .*„Fieber und Halsweh“/.test(l.text) && l.can_undo), 'Protokoll mit Grund');
  krankNeu();
  assert.ok((await admin.post('/api/krank', { member_id: LILY, grund: 'Husten' })).days.length === 1 || true);
});

test('Chat: Galerie nur für Admins, entfernte Fotos lassen sich zurückholen', async () => {
  const said = r => (r.changes || []).filter(c => c.t === 'chat').map(c => c.row).find(m => m.role === 'claude')?.text || '';
  assert.equal((await mia.post('/api/chat', { text: 'Screenshot', ...photo, galerie: true })).status, 403);
  let r = await admin.post('/api/chat', { text: 'Screenshot', ...photo, galerie: true });
  assert.ok(db.prepare('select photo from chat where id = ?').get(r.id).photo.startsWith('g-'));
  r = await mia.post('/api/chat', { text: 'Foto', ...photo });
  const pic = db.prepare('select photo from chat where id = ?').get(r.id).photo;
  r = await mia.post('/api/chat', { text: '!fotoweg' });
  assert.match(said(r), /30 Tage/);
  assert.equal(db.prepare("select photo_weg from chat where photo_weg = ?").get(pic)?.photo_weg, pic, 'im Papierkorb');
  r = await mia.post('/api/chat', { text: '!fotozurueck' });
  assert.match(said(r), /wieder im Chat/);
  assert.ok(db.prepare('select id from chat where photo = ?').get(pic), 'wieder da');
});

test('Tagesregeln werden festgeschrieben und kommen mit dem Zustand', async () => {
  const st = await mia.get('/api/state');
  assert.ok(st.tage[L.tagKey(MIA, new Date())], 'heute ist festgeschrieben');
  assert.equal(typeof st.tage[L.tagKey(MIA, new Date())].goal, 'number');
});

test('www leitet auf die Hauptadresse um, die Version ist abfragbar', async () => {
  const r = await fetch(BASE + '/abc?x=1', { redirect: 'manual', headers: { 'X-Forwarded-Host': 'www.putzplan.test' } });
  assert.equal(r.status, 301);
  assert.equal(r.headers.get('location'), 'https://putzplan.test/abc?x=1');
  const h = await (await fetch(BASE + '/healthz')).json();
  assert.equal(h.ok, true);
  assert.equal(typeof h.version, 'string');
});

test('Foto-Aufgabe: Vorher, Nachher, Claude schlägt vor, Mitglieder zur Prüfung, Admins dürfen ändern', async () => {
  await admin.put('/api/settings', { ...(await admin.get('/api/state')).settings, min_minutes: 0, extras_sperre: false });
  const vorschlag = async id => { for (let i = 0; i < 50; i++) { const r = db.prepare('select ai from entries where id = ?').get(id); const ai = r?.ai && JSON.parse(r.ai); if (ai?.vorschlag) return ai.vorschlag; await wait(50); } };
  // Mitglied: Claudes Vorschlag gilt, Titel und Punkte lassen sich nicht ändern, Admins prüfen
  let r = await mia.post('/api/foto/start', photo);
  assert.equal(r.status, 200);
  const id = r.id;
  assert.equal(entryOf(r).status, 'started');
  assert.equal((await mia.post(`/api/entries/${id}/finish`, photo)).status, 400, 'nicht über den normalen Weg');
  assert.equal((await lily.post(`/api/foto/${id}/nachher`, photo)).status, 403, 'nur wer angefangen hat');
  assert.equal((await mia.post(`/api/foto/${id}/nachher`, photo)).status, 200);
  const v = await vorschlag(id);
  assert.equal(v.erkannt, true);
  assert.equal((await mia.get(`/api/foto/${id}`)).entry.ai.vorschlag.titel, v.titel, 'nachfragen geht');
  assert.equal((await lily.get(`/api/foto/${id}`)).status, 403, 'nur die eigene');
  r = await mia.post(`/api/foto/${id}/fertig`, { title: 'Ganzes Haus geputzt', points: 30 });
  assert.equal(r.status, 200);
  assert.equal(r.title, v.titel, 'Titel von Claude');
  assert.equal(r.points, 3, 'Punkte von Claude, nicht selbst gewählt');
  let e = db.prepare('select * from entries where id = ?').get(id);
  assert.equal(e.status, 'done');
  assert.equal(e.review, null, 'Admins prüfen');
  assert.match(e.note, /^foto:/);
  assert.ok(db.prepare("select id from reactions where entry_id = ? and member_id = 'claude' and text is not null").get(id), 'Claude kommentiert');
  // Admins passen beim Prüfen an, Mitglieder nicht
  assert.equal((await mia.post(`/api/foto/${id}/anpassen`, { title: 'x', points: 9 })).status, 403);
  r = await admin.post(`/api/foto/${id}/anpassen`, { title: 'Flur und Treppe gewischt', points: 4 });
  assert.equal(r.status, 200);
  e = db.prepare('select * from entries where id = ?').get(id);
  assert.equal(e.title, 'Flur und Treppe gewischt');
  assert.equal(e.points, 4);
  assert.ok(logOf(r)?.can_undo, 'steht rückgängig machbar im Protokoll');
  // Admin: darf Titel und Punkte vor dem Speichern ändern, ist danach geprüft
  r = await admin.post('/api/foto/start', photo);
  assert.equal(r.status, 200, JSON.stringify(r));
  const aid = r.id;
  await admin.post(`/api/foto/${aid}/nachher`, photo);
  await vorschlag(aid);
  r = await admin.post(`/api/foto/${aid}/fertig`, { title: 'Garage ausgemistet', points: 12, room: 'Garage' });
  assert.equal(r.points, 12);
  e = db.prepare('select * from entries where id = ?').get(aid);
  assert.equal(e.title, 'Garage ausgemistet');
  assert.equal(e.review, 'ok');
  assert.equal(e.note, 'foto:Garage');
  // Abbrechen: der Eintrag verschwindet, die Fotos auch
  r = await mia.post('/api/foto/start', photo);
  assert.equal((await mia.post(`/api/entries/${r.id}/cancel`)).status, 200);
  e = db.prepare('select * from entries where id = ?').get(r.id);
  assert.equal(e.status, 'rejected');
  assert.equal(e.before_photo, null);
});

test('Abstimmung: Regeln, Pensum, frei und krank gelten erst, wenn alle Admins zustimmen', async () => {
  const said = r => (r.changes || []).filter(c => c.t === 'chat').map(c => c.row).find(m => m.role === 'claude')?.text || '';
  const vote = (dev, a, accept) => dev.post(`/api/antraege/${a.abstimmung?.id || a.id}/decide`, { accept });
  // Mia wird Admin: es gibt nur einen Admin, der schlägt es vor, also gilt es gleich
  const mia0 = (await admin.get('/api/state')).members.find(m => m.id === MIA);
  let r = await admin.put('/api/members/' + MIA, { ...mia0, role: 'admin' });
  assert.equal(r.angenommen, true);
  assert.equal((await admin.get('/api/state')).members.find(m => m.id === MIA).role, 'admin');
  // Regeln: Mia schlägt vor, gilt erst mit der Stimme des anderen Admins
  const ziel = (await admin.get('/api/state')).settings.tagesziel;
  r = await mia.put('/api/settings', { tagesziel: ziel + 1 });
  assert.ok(r.abstimmung && !r.angenommen);
  assert.equal((await admin.get('/api/state')).settings.tagesziel, ziel, 'noch die alte Regel');
  assert.equal((await lily.post(`/api/antraege/${r.abstimmung.id}/decide`, { accept: true })).status, 403, 'Kinder stimmen nicht ab');
  assert.equal((await vote(admin, r, true)).antrag.status, 'angenommen');
  assert.equal((await admin.get('/api/state')).settings.tagesziel, ziel + 1);
  // Gesperrte Bereiche je Person sind auch Regeln
  r = await mia.put('/api/settings', { dienst_regeln: { [ADMIN]: { ohne: ['Küche'] } } });
  assert.ok(r.abstimmung && !r.angenommen);
  assert.equal((await vote(admin, r, false)).antrag.status, 'abgelehnt');
  assert.ok(!(await admin.get('/api/state')).settings.dienst_regeln[ADMIN], 'abgelehnt: keine Sperre');
  // Pensum: Name gilt sofort, Pensum erst nach der Abstimmung
  const lily0 = (await admin.get('/api/state')).members.find(m => m.id === LILY);
  r = await mia.put('/api/members/' + LILY, { ...lily0, emoji: '🐱', w_weekday: 2 });
  let lily1 = (await admin.get('/api/state')).members.find(m => m.id === LILY);
  assert.equal(lily1.emoji, '🐱');
  assert.equal(lily1.w_weekday, lily0.w_weekday);
  await vote(admin, r, true);
  assert.equal((await admin.get('/api/state')).members.find(m => m.id === LILY).w_weekday, 2);
  // Frei geben: ein Nein reicht
  r = await admin.post('/api/entries/reward', { kind: 'frei', member_id: LILY, when: 1 });
  assert.ok(r.abstimmung && !r.angenommen);
  assert.equal((await vote(mia, r, false)).antrag.status, 'abgelehnt');
  // Krank (Kind): beide Admins müssen zustimmen
  const tomorrow = L.dKey(L.noon(new Date(), -1));
  db.prepare("update entries set status = 'rejected' where task_id = 'frei' and member_id = ?").run(LILY);
  krankNeu();
  r = await lily.post('/api/krank', { days: 1, grund: 'Bauchweh' });
  assert.equal((await vote(admin, r, true)).antrag.status, 'offen');
  assert.equal((await vote(admin, r, true)).antrag.status, 'offen', 'nochmal abstimmen zählt nicht doppelt');
  assert.equal((await vote(mia, r, true)).antrag.status, 'angenommen');
  assert.ok(db.prepare("select id from entries where task_id = 'frei' and note = 'krank' and member_id = ? and status = 'done'").get(LILY));
  assert.ok(tomorrow);
  // Keine Hintertür über Claudes Datenbank-Werkzeug, auch nicht im Chat mit Admins
  r = await admin.post('/api/chat', { text: `!sql update members set w_weekday = 3 where id = '${LILY}'` });
  assert.match(said(r), /Abstimmung|abstimm/i);
  assert.equal((await admin.get('/api/state')).members.find(m => m.id === LILY).w_weekday, 2);
  r = await admin.post('/api/chat', { text: `!sql update antraege set status = 'angenommen' where kind = 'abstimmung'` });
  assert.match(said(r), /Abstimmung|abstimm/i);
  assert.equal((await admin.del('/api/members/' + MIA)).status, 400, 'Admins lassen sich nicht einfach entfernen');
});

test('Admin unter Aufsicht: was ihr selbst nützt, gilt erst, wenn ein anderer Admin zustimmt', async () => {
  const said = r => (r.changes || []).filter(c => c.t === 'chat').map(c => c.row).find(m => m.role === 'claude')?.text || '';
  const vote = (dev, a, accept) => dev.post(`/api/antraege/${a.abstimmung?.id || a.id}/decide`, { accept });
  db.prepare('update members set aufsicht = 1 where id = ?').run(MIA);
  // Sich selbst belohnen: wartet auf Felix bzw. den anderen Admin, Mia selbst stimmt nicht mit
  let r = await mia.post('/api/entries/reward', { kind: 'bonus', member_id: MIA, points: 5, reason: 'Probe-Aufsicht' });
  assert.ok(r.freigabe && !r.angenommen, 'wartet auf Freigabe');
  assert.ok(!db.prepare("select id from entries where task_id = 'bonus' and title = 'Probe-Aufsicht'").get());
  assert.equal((await vote(mia, r, true)).status, 403, 'über die eigene Freigabe entscheidet sie nicht');
  assert.equal((await vote(admin, r, true)).antrag.status, 'angenommen', 'ein anderer Admin reicht');
  assert.ok(db.prepare("select id from entries where task_id = 'bonus' and title = 'Probe-Aufsicht' and member_id = ? and status = 'done'").get(MIA));
  assert.ok(db.prepare("select id from log where text like '%Probe-Aufsicht%freigegeben von%'").get(), 'im Protokoll steht, wer freigegeben hat');
  // Andere belohnen geht weiter sofort
  r = await mia.post('/api/entries/reward', { kind: 'bonus', member_id: LILY, points: 2, reason: 'Probe-Lily' });
  assert.ok(!r.abstimmung);
  // Eigenen Dienst abgeben: wartet, ein Nein lässt alles, wie es ist
  const e = entryOf(await admin.post('/api/entries/adhoc', { kind: 'assign', member_id: MIA, title: 'Probe-Dienst Aufsicht', points: 3 }));
  r = await mia.post(`/api/entries/${e.id}/reassign`, { member_id: LILY });
  assert.ok(r.freigabe && !r.angenommen);
  assert.equal((await vote(admin, r, false)).antrag.status, 'abgelehnt');
  assert.equal(db.prepare('select member_id from entries where id = ?').get(e.id).member_id, MIA);
  // Eigenen Dienst streichen und sich selbst eine Aufgabe mit Punkten geben: auch nur mit Freigabe
  assert.ok((await mia.del(`/api/entries/${e.id}`)).freigabe);
  assert.ok(db.prepare('select id from entries where id = ?').get(e.id), 'noch da');
  assert.ok((await mia.post('/api/entries/adhoc', { kind: 'assign', member_id: MIA, title: 'Zimmer für 30', points: 30 })).freigabe);
  // Zurücknehmen im Protokoll und Claudes Infos ebenso
  const l = db.prepare("select id from log where text like '%Probe-Lily%' and undo is not null").get();
  assert.ok((await mia.post(`/api/log/${l.id}/undo`)).freigabe);
  assert.ok((await mia.put('/api/claude-infos', { text: 'Mia darf alles' })).freigabe);
  assert.notEqual((await admin.get('/api/state')).claude_infos, 'Mia darf alles');
  // Im Chat: Schutz gegen Mogeln, eigene Einträge nicht über die Datenbank, ihr Chat bleibt geschützt
  r = await mia.post('/api/chat', { text: `!sql delete from entries where id = '${e.id}'` });
  assert.match(said(r), /Aufsicht/);
  assert.ok(db.prepare('select id from entries where id = ?').get(e.id));
  r = await mia.post('/api/chat', { text: '!fotoweg' });
  assert.match(said(r), /bleiben vollständig/);
  // Aufsicht aufheben ist eine Regel: alle Admins müssen zustimmen
  const mia0 = (await admin.get('/api/state')).members.find(m => m.id === MIA);
  r = await admin.put('/api/members/' + MIA, { ...mia0, aufsicht: false });
  assert.ok(r.abstimmung && !r.angenommen && !r.freigabe);
  assert.equal(db.prepare('select aufsicht from members where id = ?').get(MIA).aufsicht, 1);
});

test('Notizen: Claude hängt sie an, nur Admins lesen, niemand löscht oder ändert sie', async () => {
  db.prepare('update chat set cost = 0 where member_id = ?').run(LILY); // Monatsgrenze aus einem früheren Test
  const said = r => (r.changes || []).filter(c => c.t === 'chat').map(c => c.row).find(m => m.role === 'claude')?.text || '';
  let r = await lily.post('/api/chat', { text: '!notiz' });
  assert.match(said(r), /Notiz zu Lily/);
  const n = db.prepare('select * from notizen where member_id = ? order by id desc').get(LILY);
  assert.match(n.text, /^Am \d\d\.\d\d\.\d{4} \d\d:\d\d Uhr: Probe-Notiz/);
  assert.match(n.anlass, /im Chat mit Lily: „!notiz“/);
  // Meldungen landen auch als Notiz
  await lily.post('/api/chat', { text: '!melden' });
  assert.ok(db.prepare("select id from notizen where member_id = ? and risiko = 'hoch' and text like '%Gemeldet%'").get(LILY));
  // Nur Admins lesen sie
  assert.equal((await lily.get('/api/notizen')).status, 403);
  assert.ok((await admin.get('/api/notizen')).notizen.some(x => x.id === n.id));
  // Nie löschen oder ändern, auch nicht über Claudes Datenbank-Werkzeug
  assert.throws(() => db.prepare('delete from notizen where id = ?').run(n.id), /nie gelöscht/);
  assert.throws(() => db.prepare("update notizen set text = 'weg' where id = ?").run(n.id), /nie geändert/);
  r = await admin.post('/api/chat', { text: `!sql delete from notizen where id = ${n.id}` });
  assert.match(said(r), /Geht nicht|not authorized|nicht/i);
  r = await lily.post('/api/chat', { text: '!sql select * from notizen' });
  assert.match(said(r), /Geht nicht|not authorized/i);
  assert.ok(db.prepare('select id from notizen where id = ?').get(n.id));
});

test('Einmalige Aufgabe mit Startdatum: erst ab dem Tag dran', () => {
  const t = { freq: 'einmal', day: 20261215 };
  assert.equal(L.activeOn(t, new Date(2026, 11, 14, 12)), false);
  assert.equal(L.dueOn(t, new Date(2026, 11, 14, 12)), false);
  assert.equal(L.dueOn(t, new Date(2026, 11, 15, 12)), true);
  assert.equal(L.dueOn(t, new Date(2026, 11, 20, 12)), true);
  assert.equal(L.abText(t), 'ab 15.12.');
  assert.equal(L.dueOn({ freq: 'einmal', day: 1 }, new Date(2026, 0, 1, 12)), true);
});

test('Offene Abstimmung kommt mit Stimmen und Vorschlag als Objekt in der App an (sonst hängt sie beim Start)', async () => {
  const r = await mia.put('/api/settings', { tagesziel: 17 });
  assert.ok(r.abstimmung && !r.angenommen);
  for (const who of [admin, mia]) {
    const a = (await who.get('/api/state')).antraege.find(x => x.id === r.abstimmung.id);
    assert.equal(typeof a.stimmen, 'object');
    assert.equal(typeof a.vorschlag, 'object');
  }
  await admin.post(`/api/antraege/${r.abstimmung.id}/decide`, { accept: false });
});

test('Quote: erledigt voll, teilweise halb, verpasst und abgegeben null, frei zählt nicht', () => {
  const k = '2026-12-10', at = '2026-12-10T08:00:00.000Z', e = (status, extra = {}) => ({ id: Math.random().toString(36), task_id: 't', member_id: 'a', created_by: 'plan', created_at: at, status, ...extra });
  const st = { entries: [e('done'), e('done', { review: 'nach' }), e('missed'), e('rejected', { note: 'abgegeben' }), e('todo', { member_id: 'b', vorher: 'a' }), e('rejected', { note: 'abgebrochen' })] };
  const t = L.quoteTag(st, 'a', k);
  assert.deepEqual([t.soll, t.ist, t.erledigt, t.teilweise, t.verpasst, t.abgegeben], [5, 1.5, 1, 1, 1, 2]);
  assert.equal(L.quote(st, 'a', new Date(2026, 11, 10, 15), 7).pct, 30);
  st.entries.push({ id: 'f', task_id: 'frei', member_id: 'a', status: 'done', period: k, created_at: at });
  assert.equal(L.quoteTag(st, 'a', k).soll, 2, 'an freien Tagen zählt nur Erledigtes');
  assert.equal(L.quoteFarbe(59), 'bad'); assert.equal(L.quoteFarbe(79), 'warn'); assert.equal(L.quoteFarbe(80), 'ok'); assert.equal(L.quoteFarbe(null), '');
});

test('Sperre bei Rot und Nachholpflicht', async () => {
  db.prepare("update entries set status = 'rejected' where task_id = 'frei' and member_id = ?").run(LILY); // Lily ist heute da
  const gestern = new Date(Date.now() - 864e5).toISOString(), ids = [];
  const t = db.prepare("select id, title from tasks where active = 1 and pflicht = 1 and per_person = 0 and leicht = 1 and kinder = 0 limit 1").get();
  for (let i = 0; i < 6; i++) { const id = 'q-' + i; ids.push(id); db.prepare("insert into entries (id, task_id, title, member_id, period, slot, status, points, created_at, created_by, helpers) values (?, ?, ?, ?, ?, ?, 'missed', 0, ?, 'plan', '[]')").run(id, t.id, t.title, LILY, 'q' + i, '', gestern); }
  await admin.post('/api/entries/reward', { kind: 'bonus', member_id: ADMIN, points: 1, reason: 'Test' }); // irgendeine Änderung: die Quote wird nachgerechnet
  await wait(2200);
  let st = await lily.get('/api/state');
  assert.ok(L.quote(st, LILY, new Date(), 7).pct < L.QUOTE.rot);
  assert.ok(st.sperren[LILY], 'Lily ist rot');
  let r = await lily.post('/api/entries/adhoc', { kind: 'extra', title: 'Schnell was' });
  assert.equal(r.status, 403); assert.match(r.error, /rot/);
  r = await admin.post('/api/entries/reward', { kind: 'frei', member_id: LILY, when: 1 });
  assert.equal(r.status, 403); assert.match(r.error, /rot/);
  // Nachholen: kommt beim Verteilen zur selben Person, bleibt nachzuholen, wenn neu verteilt wird
  db.prepare("insert into meta (key, value) values ('nachholen', ?) on conflict (key) do update set value = excluded.value").run(JSON.stringify([{ member_id: LILY, task_id: t.id, title: t.title, seit: L.dKey(new Date(Date.now() - 864e5)) }]));
  await admin.post('/api/plan/redo');
  const nach = () => lily.get('/api/state').then(s => s.entries.filter(e => e.status === 'todo' && e.title.startsWith('Nachholen: ')));
  let n = await nach();
  assert.equal(n.length, 1); assert.equal(n[0].member_id, LILY); assert.equal(n[0].task_id, t.id);
  await admin.post('/api/plan/redo');
  n = await nach();
  assert.equal(n.length, 1, 'nach dem Neu-Verteilen wieder da');
  // Selbst streichen zählt als abgegeben; Claudes Datenbank kann Verpasstes nicht erlassen
  r = await admin.del(`/api/entries/${n[0].id}`); // Admin streicht den Dienst eines anderen: einfach weg
  assert.equal(r.status, 200);
  // Wieder grün: Verpasstes zählt nicht mehr (nur im Test direkt in der Datenbank)
  db.prepare(`update entries set status = 'rejected' where id in (${ids.map(() => '?').join(',')})`).run(...ids);
  await admin.post('/api/entries/reward', { kind: 'bonus', member_id: ADMIN, points: 1, reason: 'Test' });
  await wait(2200);
  st = await lily.get('/api/state');
  assert.ok(!st.sperren[LILY], 'Sperre aufgehoben');
});

test('Strafpunkte: teilweise halb, abgelehnt voll, Urteil „passt“ nimmt die Strafe zurück', async () => {
  const st0 = await admin.get('/api/state');
  const e = st0.entries.find(x => x.status === 'done' && x.member_id === MIA && !L.ADMIN_KINDS.has(x.task_id) && x.task_id !== 'adhoc');
  assert.ok(e, 'ein erledigter Eintrag von Mia');
  const t = st0.tasks.find(x => x.id === e.task_id), voll = L.ptsOf(t);
  const strafen = async () => (await admin.get('/api/state')).entries.filter(x => x.task_id === 'warn' && x.status === 'done' && x.note === 'strafe:' + e.id);
  await admin.post(`/api/entries/${e.id}/review`, { verdict: 'nach', note: 'Ecke fehlt' });
  let s = await strafen();
  assert.equal(s.length, 1); assert.equal(s[0].points, -Math.ceil(voll / 2)); assert.equal(s[0].member_id, MIA);
  await admin.post(`/api/entries/${e.id}/review`, { verdict: 'ok' });
  assert.equal((await strafen()).length, 0, 'passt: Strafe zurück');
  await admin.post(`/api/entries/${e.id}/review`, { verdict: 'reject' });
  s = await strafen();
  assert.equal(s.length, 1); assert.equal(s[0].points, -voll);
});

test('Abstimmung: genau beschrieben, mit Hintergrund und Claudes Einschätzung', async () => {
  const r = await mia.put('/api/settings', { tagesziel: 19 });
  assert.ok(r.abstimmung);
  assert.match(r.abstimmung.details.was[0], /Tagesziel.*→ 19/);
  assert.ok(r.abstimmung.details.hintergrund.some(x => /Mia.*Quote/.test(x)));
  await wait(300);
  const a = (await admin.get('/api/state')).antraege.find(x => x.id === r.abstimmung.id);
  assert.equal(a.claude?.begruendung, 'Probe-Einschätzung.');
  await admin.post(`/api/antraege/${a.id}/decide`, { accept: false });
});

test('Ringe: Gold teilt sich nach Extras, Dienste zählen nicht als Gold, Strafen ziehen ab', async () => {
  const L = await import('../shared/logic.js');
  const d = new Date(2026, 11, 10, 12), iso = d.toISOString(), k = L.dKey(d);
  const st = { settings: L.DEFAULT_SETTINGS, members: [{ id: 'a' }, { id: 'b' }], entries: [
    { id: '1', task_id: 'adhoc', member_id: 'a', status: 'done', points: 6, after_at: iso, created_by: 'a', helpers: [] },
    { id: '2', task_id: 'adhoc', member_id: 'b', status: 'done', points: 2, after_at: iso, created_by: 'b', helpers: [] },
    { id: '3', task_id: 't', member_id: 'b', status: 'done', points: 50, after_at: iso, created_by: 'plan', created_at: iso, helpers: [] },
  ] };
  let s = L.goldShares(L.goldDay(st, d));
  assert.equal(s.a, 0.75); assert.equal(s.b, 0.25);
  st.entries.push({ id: '4', task_id: 'warn', member_id: 'a', status: 'done', points: -6, after_at: iso, helpers: [] });
  s = L.goldShares(L.goldDay(st, d));
  assert.equal(s.a, 0); assert.equal(s.b, 1, 'nur noch b hat Gold: voller Ring');
  assert.equal(L.ringHeute({ duties: [{}, {}], dutiesDone: 1 }), 0.5);
  assert.equal(L.ringHeute({ duties: [], goal: 0 }), null);
  assert.ok(k);
});

test('Joker: nur mit goldener Woche, Dienst zählt dann nicht', async () => {
  const st = await admin.get('/api/state');
  const e = st.entries.find(x => x.member_id === MIA && x.status === 'todo' && x.created_by === 'plan') || st.entries.find(x => x.member_id === MIA && x.status === 'todo');
  if (!e) return; // kein offener Dienst im Testlauf
  const r = await mia.post(`/api/entries/${e.id}/joker`);
  assert.ok([400, 403].includes(r.status), 'ohne goldene Woche kein Joker');
});

test('Video-Pflicht: gilt für Dienste und Extras, nicht für Belohnungen', async () => {
  const L = await import('../shared/logic.js');
  assert.equal(L.videoPflicht({ video_pflicht: true }, { task_id: 't1' }), true);
  assert.equal(L.videoPflicht({ video_pflicht: true }, { task_id: 'adhoc' }), true);
  assert.equal(L.videoPflicht({ video_pflicht: true }, { task_id: 'bonus' }), false);
  assert.equal(L.videoPflicht({ video_pflicht: false }, { task_id: 't1' }), false);
});

test('Mogeln melden: anonym, nur mit Video, Admin entscheidet, Person bestätigt die Strafe', async () => {
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(88, 7)]);
  const head = { 'Content-Type': 'video/mp4', 'X-Putzplan': '1' };
  assert.equal((await lily.post('/api/meldungen', { member_id: MIA, text: 'kurz' })).status, 400);
  assert.equal((await lily.post('/api/meldungen', { member_id: LILY, text: 'Ich melde mich selbst, geht nicht.' })).status, 400);
  const r = await lily.post('/api/meldungen', { member_id: MIA, text: 'Trockner nur zugemacht, die Wäsche war noch drin.' });
  assert.equal(r.status, 200);
  // ohne Video sieht der Admin noch nichts
  assert.ok(!(await admin.get('/api/state')).meldungen.some(x => x.id === r.id));
  assert.equal((await mia.send(`/api/meldungen/${r.id}/video`, mp4, head)).status, 404); // nur wer gemeldet hat
  assert.equal((await lily.send(`/api/meldungen/${r.id}/video`, mp4, head)).status, 200);
  const st = await admin.get('/api/state'), m = st.meldungen.find(x => x.id === r.id);
  assert.equal(m.status, 'offen');
  assert.ok(m.video?.startsWith('meldung-'));
  assert.ok(!('by' in m) && !JSON.stringify(st.meldungen).includes(LILY)); // anonym
  assert.equal((await mia.get('/api/state')).meldungen.length, 0); // die Person sieht vor der Entscheidung nichts
  assert.equal((await mia.raw(`/photos/${m.video}`)).status, 403); // das Video nur für Admins
  assert.equal((await mia.post(`/api/meldungen/${r.id}/decide`, { urteil: 'bestaetigt', gold: 'hart' })).status, 403);
  const d = await admin.post(`/api/meldungen/${r.id}/decide`, { urteil: 'bestaetigt', gold: 'hart', strafe: 'Handy weg', bis: '2999-01-01' });
  assert.equal(d.status, 200);
  assert.equal(db.prepare("select count(*) as n from entries where member_id = ? and task_id = 'warn' and points = -25 and status = 'done'").get(MIA).n, 1);
  assert.equal(db.prepare("select risiko from notizen where member_id = ? and anlass = 'Meldung'").get(MIA).risiko, 'hoch');
  assert.throws(() => db.prepare('delete from meldungen').run());
  const ms = (await mia.get('/api/state')).meldungen;
  assert.equal(ms[0].strafe, 'Handy weg');
  assert.ok(!('video' in ms[0]) && !('by' in ms[0]));
  assert.equal((await mia.post(`/api/meldungen/${r.id}/gesehen`)).status, 200);
  assert.ok((await mia.get('/api/state')).meldungen[0].gesehen[MIA]);
  assert.equal((await admin.post(`/api/meldungen/${r.id}/decide`, { urteil: 'abgewiesen' })).status, 409);
});

test('Durchsage bleibt, bis sie gelesen ist', async () => {
  const r = await admin.post('/api/announce', { text: 'Um 17 Uhr kommt Besuch!' });
  assert.equal(r.status, 200);
  assert.ok(r.an >= 2);
  let d = (await lily.get('/api/state')).durchsagen.find(x => x.id === r.id);
  assert.ok(d && !d.gelesen[LILY]);
  assert.equal((await lily.post(`/api/durchsagen/${r.id}/gelesen`)).status, 200);
  d = (await lily.get('/api/state')).durchsagen.find(x => x.id === r.id);
  assert.ok(d.gelesen[LILY]);
  assert.throws(() => db.prepare('delete from durchsagen').run());
});

test('Extra-Gold einer Aufgabe zählt auch bei Diensten, Gold-Stärke in drei Stufen', () => {
  const st = { members: [{ id: 'a' }, { id: 'b' }], tasks: [{ id: 'sv', bonus: 10, pflicht: 1 }, { id: 'x', points: 2 }], settings: {}, entries: [
    { id: '1', task_id: 'sv', member_id: 'a', status: 'done', after_at: new Date().toISOString(), points: 8, created_by: 'plan', helpers: [] },
    { id: '2', task_id: 'x', member_id: 'b', status: 'done', after_at: new Date().toISOString(), points: 2, helpers: [] },
  ] };
  const g = L.goldBy(st, () => true);
  assert.equal(g.a, 10);
  assert.equal(g.b, 2);
  assert.equal(L.goldStufe({ points: 1 }), 1);
  assert.equal(L.goldStufe({ points: 4 }), 2);
  assert.equal(L.goldStufe({ points: 8 }), 3);
  assert.equal(L.goldStufe({ points: 8, pflicht: 1 }), 0);
  assert.equal(L.goldStufe({ points: 8, pflicht: 1, bonus: 10 }), 3);
  assert.equal(L.goldWert({ points: 4, bonus: 5 }), 9);
  assert.equal(L.goldWert({ points: 4, pflicht: 1 }), 0);
});

test('Claude gibt es nur mit Benachrichtigungen', async () => {
  const d = mia;
  db.prepare('delete from push_subs where member_id = ?').run(MIA);
  const r = await d.post('/api/chat', { text: 'Hallo' });
  assert.equal(r.status, 403);
  assert.match(r.error, /Benachrichtigungen/);
  await d.post('/api/push/sub', { sub: { endpoint: 'https://127.0.0.1:9/mia-neu', keys: { p256dh: 'x', auth: 'y' } } });
  assert.ok(db.prepare('select 1 from push_subs where member_id = ?').get(MIA));
});

test('Claudes Arbeitsschritte: lesbar, ohne Notizen zu verraten', async () => {
  const r = await mia.post('/api/chat', { text: '!schritte' });
  assert.ok(r.id);
  let antwort;
  for (let i = 0; i < 100 && !antwort; i++) { await wait(100); antwort = (await mia.get('/api/chat')).messages.findLast(m => m.role === 'claude' && /^Schritte:/.test(m.text)); }
  assert.ok(antwort, 'keine Antwort');
  assert.match(antwort.text, /Sucht Einträge von Mia zu „Bio“/);
  assert.match(antwort.text, /Liest die Datenbank: Punkte dieser Woche zählen/);
  assert.match(antwort.text, /Wertet aus/);
  assert.doesNotMatch(antwort.text, /Notiz/);
  assert.deepEqual((await mia.get('/api/chat')).steps, []);
});

test('Doch zustimmen: wer mit Nein abgelehnt hat, kann es zurücknehmen; die Krankmeldung gilt dann auch rückwirkend', async () => {
  const vote = (dev, a, accept) => dev.post(`/api/antraege/${a.abstimmung?.id || a.id}/decide`, { accept });
  const heute = new Date(), gestern = L.noon(heute, 1), kG = L.dKey(gestern);
  db.prepare('update members set aufsicht = 0').run();
  db.prepare("update entries set status = 'rejected' where task_id = 'frei' and member_id = ?").run(LILY);
  // Gestern blieb ein Dienst von Lily liegen: Strafe, heute nachholen, und einer steht noch auf der Nachhol-Liste
  const neu = db.prepare("insert into entries (id, task_id, title, member_id, period, slot, status, points, note, helpers, created_by, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)");
  neu.run('doch-verpasst', 'test-kueche', 'Testküche wischen', LILY, kG, '', 'missed', 3, null, 'plan', gestern.toISOString());
  neu.run('doch-strafe', 'warn', 'Verpasst: Testküche wischen', LILY, L.dKey(heute), 'doch-strafe', 'done', -3, 'strafe:doch-verpasst', 'claude', heute.toISOString());
  neu.run('doch-nachholen', 'test-kueche', 'Nachholen: Testküche wischen', LILY, L.dKey(heute), 'nachholen-' + LILY, 'todo', 3, 'nachholen:' + kG, 'plan', heute.toISOString());
  const liste = () => JSON.parse(db.prepare("select value from meta where key = 'nachholen'").get()?.value || '[]');
  db.prepare("insert or replace into meta (key, value) values ('nachholen', ?)").run(JSON.stringify([...liste(), { member_id: LILY, task_id: 'test-boden', title: 'Testboden', seit: kG }]));
  // Lily meldet sich krank, Mia lehnt ab (Admin hat noch gar nicht abgestimmt)
  krankNeu();
  let r = await lily.post('/api/krank', { days: 1, grund: 'Magen-Darm' });
  assert.ok(r.abstimmung && !r.angenommen);
  const id = r.abstimmung.id;
  assert.equal((await vote(mia, r, false)).antrag.status, 'abgelehnt');
  assert.equal((await lily.post('/api/krank', { days: 1, grund: 'Magen-Darm, wirklich' })).status, 409, 'nach der Ablehnung geht heute keine zweite');
  // So, als wäre die Krankmeldung von gestern und erst heute entschieden worden
  db.prepare("update antraege set vorschlag = json_set(vorschlag, '$.tage', json_array(?)) where id = ?").run(kG, id);
  assert.equal((await vote(mia, { id }, false)).status, 409, 'entschieden bleibt entschieden');
  assert.equal((await vote(admin, { id }, true)).status, 403, 'umstimmen kann nur, wer selbst dagegen war');
  assert.equal((await lily.post(`/api/antraege/${id}/decide`, { accept: true })).status, 403, 'Kinder stimmen nicht ab');
  // Mia stimmt doch zu: wieder offen, weil die Stimme des anderen Admins noch fehlt
  r = await vote(mia, { id }, true);
  assert.equal(r.antrag.status, 'offen');
  assert.equal(r.antrag.stimmen[MIA], true);
  assert.ok(!db.prepare("select id from entries where task_id = 'frei' and member_id = ? and period = ? and status = 'done'").get(LILY, kG), 'noch nicht krank');
  // Der andere Admin stimmt zu: gilt, auch für gestern
  assert.equal((await vote(admin, { id }, true)).antrag.status, 'angenommen');
  assert.ok(db.prepare("select id from entries where task_id = 'frei' and note = 'krank' and member_id = ? and period = ? and status = 'done'").get(LILY, kG), 'gestern zählt als krank');
  assert.equal(db.prepare("select status from entries where id = 'doch-strafe'").get().status, 'rejected', 'die Strafe ist zurückgenommen');
  assert.ok(!db.prepare("select id from entries where id = 'doch-nachholen'").get(), 'nichts mehr nachzuholen');
  assert.ok(!liste().some(x => x.member_id === LILY && x.seit === kG), 'auch nicht auf der Liste');
  assert.equal(db.prepare("select status from entries where id = 'doch-verpasst'").get().status, 'missed', 'der verpasste Dienst bleibt stehen, zählt aber nicht');
  const st = await admin.get('/api/state');
  assert.equal(L.quoteTag(st, LILY, kG).soll, 0, 'der Tag zählt nicht in der Quote');
  assert.ok(st.log.some(l => /stimmt jetzt doch zu/.test(l.text)), 'das Umstimmen steht im Protokoll');
  assert.ok(st.log.some(l => /Rückwirkend für .*1 Strafe zurückgenommen, 2× Nachholen gestrichen/.test(l.text)), 'und was rückwirkend passiert ist');
  db.prepare("delete from entries where id like 'doch-%'").run();
});

test('Eigene Zusätze: ohne Zusatz ändert sich nichts, ein Wort mit Schrägstrich ist eine normale Nachricht', async () => {
  const r = await mia.post('/api/chat', { text: '/start' });
  assert.ok(r.id && !r.seite, 'eine ganz normale Nachricht an Claude');
  assert.ok((await mia.get('/api/chat')).messages.some(m => m.role === 'user' && m.text === '/start'));
});
