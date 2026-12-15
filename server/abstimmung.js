// Abstimmungen (Felix, 11.12.2026): Krank melden, frei geben und Regeln ändern gelten erst, wenn ALLE Admins
// zugestimmt haben. Wer es vorschlägt und Admin ist, hat damit schon zugestimmt. Ein Nein reicht zum Ablehnen.
// Gespeichert als Antrag (antraege.kind 'abstimmung'): vorschlag = was passiert, stimmen = { Personenkennung: true/false }.
// Claude zählt nicht als Admin: Nur echte Personen mit der Rolle Admin stimmen ab.
// Freigabe (Felix, 11.12.2026, für Admins unter Aufsicht): Was der Person selbst nützt, braucht nur EINEN anderen
// Admin. Die Person selbst stimmt dabei nicht mit, das erste Ja oder Nein eines anderen Admins entscheidet.
import { randomUUID } from 'node:crypto';
import { q, row, out, insert, patch, settings, logicState, getMeta } from './db.js';
import { Fail, now, logCtx, emit, emitTo, logError } from './core.js';
import { notify } from './push.js';
import { abstimmungMeinung } from './reviewer.js';
import * as L from '../shared/logic.js';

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
export const emitA = a => {
  a = out('antraege', a);
  emitTo(a.member_id, 'antraege', a);
  if (a.by && a.by !== a.member_id) emitTo(a.by, 'antraege', a);
};

// ---------- Genau beschreiben, was sich ändert (Felix: „muss detaillierter sein“) ----------
const REGEL = {
  tagesziel: ['Tagesziel (Punkte pro Tag)', 'So viele Punkte braucht man am Tag, wenn der Dienstplan aus ist.'],
  ziel_gross: ['Mindestziel Erwachsene', 'Punkte, die Erwachsene am Tag mindestens schaffen sollen.'],
  ziel_klein: ['Mindestziel Kinder', 'Punkte, die die Kleinen am Tag mindestens schaffen sollen.'],
  min_minutes: ['Mindestzeit zwischen Vorher- und Nachher-Foto (Minuten)', 'Schützt davor, dass jemand Fotos ohne echte Arbeit dazwischen macht.'],
  koch_regel: ['„Wer kocht, räumt auf“', 'Wer kocht, bekommt das Aufräumen danach als Dienst.'],
  review_first: ['Punkte erst nach dem Prüfen', 'Punkte zählen erst, wenn ein Admin oder Claude das Foto geprüft hat.'],
  erinnerung: ['Erinnerungen (17 und 20 Uhr)', 'Benachrichtigungen an alle, die noch offene Dienste haben.'],
  dienste: ['Dienstplan', 'Ist er aus, verteilt die App keine Dienste mehr, dann zählt nur das Tagesziel in Punkten.'],
  extras_sperre: ['Extras erst nach den eigenen Diensten', 'Extras gehen erst, wenn die eigenen Dienste erledigt sind.'],
  claude_aktiv: ['Claude in der App', 'Chat, Kommentare und Hilfe von Claude.'],
  video_pflicht: ['Nachher als Video (5 bis 30 Sekunden)', 'Wer etwas abhakt, filmt das Ergebnis mindestens 5 Sekunden lang statt eines Fotos. Gegen Fake-Fotos.'],
  claude_prueft: ['Claude prüft Fotos', 'Claude schaut sich Vorher- und Nachher-Fotos an und hakt Eindeutiges ab.'],
};
const PERSON = {
  w_weekday: ['Pensum Mo–Fr', 'Wie viele Dienste die Person unter der Woche bekommt: 0 heißt keine, 1 normal, 1,2 etwas mehr.'],
  w_weekend: ['Pensum am Wochenende', 'Wie viele Dienste die Person am Wochenende bekommt.'],
  role: ['Rolle', 'Admins stimmen über Regeln ab und dürfen fast alles. Kinder bekommen nur leichte Dienste.'],
  active: ['Aktiv', 'Pausiert bekommt die Person keine Dienste und zählt nirgends mit.'],
  ziel_min: ['Eigenes Mindestziel', 'Weicht vom Mindestziel für alle ab.'],
  away_from: ['Abwesend ab', 'In der Zeit bekommt die Person keine Dienste.'],
  away_to: ['Abwesend bis', 'In der Zeit bekommt die Person keine Dienste.'],
  aufsicht: ['Admin unter Aufsicht', 'Was der Person selbst nützt, braucht die Zustimmung eines anderen Admins.'],
};
const wert = v => (v === true ? 'an' : v === false ? 'aus' : v == null || v === '' ? 'nichts' : typeof v === 'number' ? String(v).replace('.', ',') : L.ROLES?.[v] || String(v));
const tagText = k => L.fromKey(k).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'numeric' });
/** Was sich genau ändert, als Liste für Menschen. */
function beschreiben(art, d) {
  const st = logicState(), was = [];
  if (art === 'regeln') {
    const s = settings();
    for (const [k, v] of Object.entries(d.set || {})) was.push(`${REGEL[k]?.[0] || k}: ${wert(s[k])} → ${wert(v)}. ${REGEL[k]?.[1] || ''}`.trim());
    for (const [id, r] of Object.entries(d.personen || {})) {
      const alt = L.dienstRegel(s, id).ohne, neu = r?.ohne || [];
      was.push(`Ausgeblendete Extras bei ${nameOf(id)}: ${alt.join(', ') || 'keine'} → ${neu.join(', ') || 'keine'}.${alt.filter(x => !neu.includes(x)).length ? ` ${nameOf(id)} bekommt dann wieder angezeigt: ${alt.filter(x => !neu.includes(x)).join(', ')}.` : ''}`);
    }
  } else if (art === 'person') {
    const old = row('members', d.id) || {};
    for (const [k, v] of Object.entries(d.set || {})) was.push(`${PERSON[k]?.[0] || k} bei ${old.name}: ${wert(k === 'role' ? old[k] : k === 'active' || k === 'aufsicht' ? !!old[k] : old[k])} → ${wert(v)}. ${PERSON[k]?.[1] || ''}`.trim());
  } else if (art === 'krank' || art === 'frei') {
    const name = nameOf(d.member_id), tage = art === 'krank' ? d.tage : [d.day];
    was.push(`${name} ist ${art === 'krank' ? 'krank' : 'frei'}: ${tage.map(tagText).join(', ')}${d.title && art === 'frei' ? ` („${d.title}“)` : ''}.`);
    if (art === 'krank' && d.grund) was.push(`Grund: ${d.grund}`);
    was.push(art === 'krank' ? 'An diesen Tagen fallen die Dienste aus. Nur Küche, Bad, Wohn- und Esszimmer und Katzen übernehmen andere, zuerst wer öfter krank war.' : 'Die Dienste an dem Tag gehen an die anderen.');
    was.push('Die Tage zählen nicht in der Quote, die Serie bleibt.');
    const heute = L.dKey(new Date());
    if (tage.includes(heute)) {
      const offen = st.entries.filter(e => e.member_id === d.member_id && L.isDuty(e) && L.isOpen(e) && L.dutyDay(e) === heute);
      if (offen.length) was.push(`Heute betroffen: ${offen.map(e => e.title).join(', ')}.`);
    }
  } else if (art === 'aufsicht') {
    was.push(`Die App würde ausführen: ${d.method} ${d.path}${d.body && Object.keys(d.body).length ? ` mit ${JSON.stringify(d.body).slice(0, 200)}` : ''}.`);
  }
  return was;
}
/** Hintergrund für die Admins und für Claudes Einschätzung: Quote, Krankmeldungen, frühere Abstimmungen, Notizen. */
function hintergrund(byId, memberId) {
  const st = logicState(), out2 = [], d = new Date(), von = L.dKey(L.noon(d, 30));
  for (const id of [...new Set([memberId, byId])].filter(Boolean)) {
    const m = row('members', id);
    if (!m) continue;
    const q7 = L.quote(st, id, d, 7), q30 = L.quote(st, id, d, 30);
    const krank = q.get("select count(*) as n from entries where task_id = 'frei' and status = 'done' and note = 'krank' and member_id = ? and period >= ?", id, von).n;
    const frei = q.get("select count(*) as n from entries where task_id = 'frei' and status = 'done' and (note is null or note <> 'krank') and member_id = ? and period >= ?", id, von).n;
    const abst = q.all("select status from antraege where kind = 'abstimmung' and (by = ? or member_id = ?) and created_at >= ?", id, id, L.noon(d, 30).toISOString());
    const notizen = q.all('select risiko, text from notizen where member_id = ? order by id desc limit 3', id);
    out2.push(`${m.name}${m.aufsicht ? ' (Admin unter Aufsicht)' : ''}: Quote 7 Tage ${q7.pct ?? '–'} %, 30 Tage ${q30.pct ?? '–'} %${st.sperren?.[id] ? ', gerade rot' : ''}. In 30 Tagen ${krank} Tage krank, ${frei} Tage frei, ${abst.length} Abstimmungen${abst.filter(x => x.status === 'abgelehnt').length ? ` (${abst.filter(x => x.status === 'abgelehnt').length} abgelehnt)` : ''}.${notizen.length ? ` Notizen: ${notizen.map(n => `[${n.risiko}] ${n.text}`).join(' ')}` : ''}`);
  }
  return out2;
}
/** Claude schätzt die Abstimmung ein (im Hintergrund, kommt nach ein paar Sekunden dazu). */
export function einschaetzen(id) {
  setTimeout(async () => {
    try {
      const a = out('antraege', row('antraege', id));
      if (!a || a.status !== 'offen') return;
      const r = await abstimmungMeinung(a, { infos: String(getMeta('claude_infos') || '') });
      if (!r) return;
      patch('antraege', id, { claude: JSON.stringify({ ...r, at: now() }) });
      emitA(out('antraege', row('antraege', id)));
    } catch (e) { logError('Abstimmung einschätzen', e); }
  }, 10).unref?.();
}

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
  let details = null;
  try { details = JSON.stringify({ was: beschreiben(art, daten), hintergrund: hintergrund(me.id, member_id || me.id) }); } catch (e) { logError('Abstimmung beschreiben', e); }
  insert('antraege', { id, member_id: member_id || me.id, kind: 'abstimmung', reason: text, status: 'offen', by: me.id, created_at: now(), vorschlag, stimmen: JSON.stringify(stimmen), details });
  log(me, freigabe ? `möchte: ${text} (unter Aufsicht: gilt erst, wenn ein anderer Admin zustimmt)` : `möchte: ${text} (Abstimmung, alle Admins müssen zustimmen)`);
  const a = auswerten(id, me);
  if (a.status === 'offen') {
    einschaetzen(a.id);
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

/**
 * Doch zustimmen (Felix, 15.12.2026): Wer eine Abstimmung mit seinem Nein abgelehnt hat, kann das bis zu 14 Tage lang
 * zurücknehmen. War es das einzige Nein, wird neu gezählt: Sind alle dafür, gilt es ab jetzt (eine Krankmeldung auch
 * für vergangene Tage), fehlt noch jemand, ist die Abstimmung wieder offen. Aus einem Ja wird so nie ein Nein.
 */
const UMSTIMMEN_TAGE = 14;
export function umstimmen(me, id) {
  const a = row('antraege', String(id ?? '').slice(0, 64));
  if (!a || a.kind !== 'abstimmung') throw new Fail(404, 'Diese Abstimmung gibt es nicht');
  if (a.status !== 'abgelehnt') throw new Fail(409, 'Darüber ist schon entschieden');
  const st = parse(a.stimmen, {}), ids = waehler(a);
  if (!ids.includes(me.id) || st[me.id] !== false) throw new Fail(403, 'Umstimmen kann nur, wer selbst dagegen gestimmt hat');
  if (Date.now() - new Date(a.decided_at || a.created_at) > UMSTIMMEN_TAGE * 864e5) throw new Fail(409, `Das ist länger als ${UMSTIMMEN_TAGE} Tage her. Bitte neu beantragen.`);
  st[me.id] = true;
  if (ids.some(i => st[i] === false)) { // jemand anderes ist weiter dagegen: nur die eigene Stimme ändert sich
    patch('antraege', a.id, { stimmen: JSON.stringify(st) });
    log(me, `stimmt jetzt doch zu (bleibt abgelehnt, ${names(ids.filter(i => st[i] === false))} dagegen): ${a.reason}`);
    const r = out('antraege', row('antraege', a.id));
    emitA(r);
    return r;
  }
  patch('antraege', a.id, { stimmen: JSON.stringify(st), status: 'offen', decided_by: null, decided_at: null });
  log(me, `stimmt jetzt doch zu: ${a.reason}`);
  let r;
  try { r = auswerten(a.id, me); } catch (e) { // ließ sich nicht ausführen: alles wie vorher
    patch('antraege', a.id, { stimmen: a.stimmen, status: a.status, decided_by: a.decided_by, decided_at: a.decided_at });
    emitA(row('antraege', a.id));
    throw e;
  }
  if (r.status === 'offen') notify(stand(r).fehlt, 'Abstimmung wieder offen', `${me.name} stimmt jetzt doch zu: ${a.reason}. Deine Stimme fehlt noch.`);
  return r;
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
