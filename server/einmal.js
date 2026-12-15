// Einmalige Aufträge von Felix. Jeder läuft beim Start des Dienstes genau einmal (gemerkt in meta), danach nie wieder.
// Was dabei passiert, steht wie alles andere im Protokoll.
import { q, out, getMeta, setMeta } from './db.js';
import { now, emit, logError } from './core.js';
import { umstimmen, vorschlagen } from './abstimmung.js';
import * as L from '../shared/logic.js';

const by = name => q.all('select * from members').find(m => m.name?.trim().toLowerCase() === name);
const komma = v => String(v).replace('.', ',');
function notiz(text) {
  const r = q.run('insert into log (at, member_id, text) values (?, ?, ?)', now(), L.SYSTEM.id, text);
  emit('log', q.get('select * from log where id = ?', Number(r.lastInsertRowid)), { adminOnly: true });
}
function einmal(key, fn) {
  if (getMeta(key)) return;
  let was;
  try { was = fn() || 'nichts zu tun'; } catch (e) { logError('Einmalig ' + key, e); was = `ging nicht: ${e.message}`; notiz(`Einmaliger Auftrag von Felix (${key}) ging nicht: ${e.message}`); }
  setMeta(key, { at: now(), was });
}

export function einmalig() {
  // 15.12.2026: Iris war am Montag, 14.12., krank (Durchfall). Felix hatte die Krankmeldung am Dienstag abgelehnt, das
  // war ein Versehen. Er stimmt jetzt doch zu: Der Montag zählt als krank, die Strafen gehen zurück, nichts nachzuholen.
  einmal('einmal_iris_krank_1412', () => {
    const felix = by('felix'), iris = by('iris');
    if (!felix || !iris) return 'Felix oder Iris gibt es hier nicht';
    const a = q.all("select * from antraege where kind = 'abstimmung' and status = 'abgelehnt' and member_id = ? order by created_at desc", iris.id).map(r => out('antraege', r))
      .find(x => x.vorschlag?.art === 'krank' && (x.vorschlag.tage || []).includes('2026-12-14') && x.stimmen?.[felix.id] === false);
    if (!a) return 'keine von Felix abgelehnte Krankmeldung von Iris für den 14.12. gefunden';
    return `Abstimmung ${a.id}: ${umstimmen(felix, a.id).status}`;
  });
  // 15.12.2026: Mia arbeitet unter der Woche im Mini-Job, darum tauscht sie das Pensum von Mo–Fr mit dem vom Wochenende.
  // Pensum ist eine Regel: Felix schlägt es vor, es gilt, sobald die anderen Admins zugestimmt haben.
  einmal('einmal_mia_pensum_tausch', () => {
    const felix = by('felix'), mia = by('mia');
    if (!felix || !mia || felix.role !== 'admin') return 'Felix (Admin) oder Mia gibt es hier nicht';
    const wt = +mia.w_weekday, we = +mia.w_weekend;
    if (wt === we) return `Mo–Fr und Wochenende sind gleich (${komma(wt)}), da gibt es nichts zu tauschen`;
    const r = vorschlagen(felix, { art: 'person', member_id: mia.id, text: `${mia.name}: Pensum Mo–Fr ${komma(wt)} → ${komma(we)}, Pensum Wochenende ${komma(we)} → ${komma(wt)} (getauscht, Mia arbeitet unter der Woche im Mini-Job)`, daten: { id: mia.id, set: { w_weekday: we, w_weekend: wt } } });
    return r.angenommen ? 'getauscht' : `Abstimmung ${r.abstimmung.id} gestartet`;
  });
}
