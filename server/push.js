// Push-Benachrichtigungen und der stündliche Wecker (Waschtag, Tagesziel).
import * as webpush from 'web-push';
import { q, getMeta, setMeta, logicState, purgeChatPhotos } from './db.js';
import { isoDay, isAway, goalOf, dayPoints, buildIndex, planOn, dutiesOn, isOpen, dKey } from '../shared/logic.js';
import { ensurePlan, tell, fixDays } from './plan.js';
import { sweep } from './reviewer.js';
import { logError } from './core.js';
import { sperrenPruefen, wochenbericht } from './quote.js';

let keys = getMeta('vapid');
if (!keys) { keys = webpush.generateVAPIDKeys(); setMeta('vapid', keys); }
webpush.setVapidDetails(process.env.PUSH_CONTACT || 'mailto:putzplan@example.com', keys.publicKey, keys.privateKey);
export const publicKey = keys.publicKey;

/** Schickt eine Benachrichtigung an eine oder mehrere Personen. Wartet nicht auf den Versand. */
export function notify(to, title, body) {
  const ids = [...new Set([].concat(to).filter(Boolean))];
  if (!ids.length) return;
  const subs = q.all(`select * from push_subs where member_id in (${ids.map(() => '?').join(',')})`, ...ids);
  for (const s of subs) {
    webpush.sendNotification(JSON.parse(s.sub), JSON.stringify({ title, body }), { TTL: 6 * 3600 }).catch(e => {
      if (e?.statusCode === 404 || e?.statusCode === 410) q.run('delete from push_subs where id = ?', s.id);
      else console.error('Push fehlgeschlagen:', e?.statusCode, e?.message);
    });
  }
}

function hourly(d) {
  fixDays(d); // kurz nach Mitternacht: Regeln für den neuen Tag festschreiben
  ensurePlan(d); // ab 4 Uhr: Dienstplan für den Tag
  sweep(); // Claude holt nach, was noch nicht angesehen ist
  sperrenPruefen(d); // Quote nachrechnen: rot sperren, ab 70 % wieder frei
  if (d.getHours() === 3) purgeChatPhotos(); // Papierkorb der Chat-Fotos nach 30 Tagen leeren
  const st = logicState(), h = d.getHours(), wd = isoDay(d), tomorrow = wd % 7 + 1;
  const active = st.members.filter(m => m.active && !isAway(m, d));
  if (h === 7) for (const m of active) if (+m.waschtag === wd) notify(m.id, 'Heute ist dein Waschtag!', 'Wäschekorb runterbringen nicht vergessen.');
  if (h === 19) for (const m of active) if (+m.waschtag === tomorrow) notify(m.id, 'Morgen ist Waschtag', 'Denk an deinen Wäschekorb!');
  if (planOn(st.settings, d)) {
    const ix = buildIndex(st);
    if (h === 7) tell(active.flatMap(m => dutiesOn(ix, m.id, d, d).filter(isOpen)));
    if (h === 17 && st.settings.erinnerung) {
      for (const m of active) {
        const open = dutiesOn(ix, m.id, d, d).filter(isOpen);
        if (open.length) notify(m.id, open.length === 1 ? 'Ein Dienst ist noch offen' : `Noch ${open.length} Dienste offen`, open.map(e => e.title).join(', '));
      }
    }
    if (h === 20 && st.settings.erinnerung) { // zweite Erinnerung: sonst morgen nachholen
      for (const m of active) {
        const open = dutiesOn(ix, m.id, d, d).filter(e => e.status === 'todo' && e.period === dKey(d));
        if (open.length) notify(m.id, 'Letzte Erinnerung für heute', `Noch offen: ${open.map(e => e.title).join(', ')}. Was heute liegen bleibt, musst du morgen zusätzlich nachholen.`);
      }
    }
    if (h === 19 && wd === 7) wochenbericht(d); // Sonntagabend: Quoten der Woche an die Admins
    return;
  }
  if (h === 17 && st.settings.erinnerung) {
    const ix = buildIndex(st);
    for (const m of active) {
      const goal = goalOf(st, m, d), p = dayPoints(ix, m.id, d);
      if (goal > 0 && p < goal) notify(m.id, p === 0 ? 'Noch nichts gemacht heute?' : 'Fast geschafft!', `Noch ${goal - p} Punkte bis zu deinem Tagesziel. Such dir was aus!`);
    }
  }
}

export function startJobs() {
  let last = new Date().getHours(); // die laufende Stunde nicht nachholen, sonst kämen Erinnerungen nach einem Neustart doppelt
  setInterval(() => {
    const d = new Date();
    if (d.getHours() === last) return;
    last = d.getHours();
    try { hourly(d); } catch (e) { logError('Wecker', e, String(e?.stack || '').split('\n')[1]?.trim()); }
  }, 60e3).unref();
}
