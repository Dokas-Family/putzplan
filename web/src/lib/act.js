// Abläufe, die aus mehreren Schritten bestehen: Team wählen, Foto (oder Video) machen, speichern.
import { S, G, post, del, mName, apply } from './store.svelte.js';
import { open, toast, rain, tryDo } from './ui.svelte.js';
import { DEFAULT_RAIN, VIDEO_SEK } from '../../../shared/logic.js';
import Team from '../sheets/Team.svelte';
import Camera from '../sheets/Camera.svelte';
import FotoVorschlag from '../sheets/FotoVorschlag.svelte';

// Video-Pflicht (Felix, 11.12.2026): das Nachher ist dann ein Video von mindestens VIDEO_SEK Sekunden
const pflicht = () => (S.settings.video_pflicht ? VIDEO_SEK : 0);
// Nur noch Videos (Felix, 11.12.2026): Vorher mindestens 5 Sekunden, Nachher mit Video-Pflicht 30 Sekunden
const VORHER_SEK = 5;
const shoot = (label, kind) => open(Camera, { label, kind, minSek: kind === 'after' ? pflicht() || VORHER_SEK : VORHER_SEK }, true);
const CHEERS = ['Mega!', 'Stark gemacht!', 'Sauber!', 'Du rockst!', 'Haken dran!'];
const photoOnly = img => ({ photo: img.photo, thumb: img.thumb });

/** Das Video kommt nach dem Foto hinterher (roh, nicht als JSON). Klappt es nicht, bleibt das Foto trotzdem. */
async function sendVideo(id, step, blob) {
  if (!blob) return;
  toast('Video wird hochgeladen …', 60000);
  try {
    const r = await fetch(`/api/entries/${id}/video?step=${step}`, { method: 'POST', headers: { 'Content-Type': blob.type || 'video/mp4', 'X-Putzplan': '1' }, body: blob });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Das Video ging nicht hoch');
    for (const c of data.changes || []) apply(c);
    toast('Video ist drin.');
  } catch (e) { toast(`${e.message || 'Das Video ging nicht hoch'}. Das Foto ist aber gespeichert.`, 5000); }
}

/** Aufgabe aus dem Plan starten (task) oder eine zugewiesene/Extra-Aufgabe (entry). */
export async function start({ task, entry }) {
  const title = task?.title || entry.title;
  const team = await open(Team, { title });
  if (!team) return;
  const img = await shoot(title, 'before');
  if (!img) return;
  let res;
  if (await tryDo(async () => { res = await post('/entries/start', { ...(task ? { task_id: task.id } : { entry_id: entry.id }), helpers: team, ...photoOnly(img) }); })) {
    toast(team.length ? `Vorher ist drin. Los geht's im Team mit ${team.map(mName).join(' & ')}!` : 'Vorher ist drin. Jetzt loslegen!');
    await sendVideo(res.id, 'before', img.video);
  }
}
export async function finish(e) {
  const wait = (+S.settings.min_minutes || 0) * 60e3 - (Date.now() - new Date(e.before_at));
  if (wait > 0) return toast(`So schnell? Noch ${Math.ceil(wait / 60e3)} Min. Erst putzen, dann Foto!`);
  const img = await shoot(e.title, 'after');
  if (!img) return;
  let res;
  if (await tryDo(async () => { res = await post(`/entries/${e.id}/finish`, photoOnly(img)); })) {
    rain(G.me?.rain || DEFAULT_RAIN);
    toast(CHEERS[Math.floor(Math.random() * CHEERS.length)]);
    await sendVideo(e.id, 'after', img.video);
  }
}
/** Foto-Aufgabe: erst das Vorher-Foto, ohne vorher zu sagen, was. Den Rest erkennt Claude beim Nachher-Foto. */
export async function fotoAufgabe() {
  if (G.extrasLocked) return toast(`Erst deine Dienste, dann Extras. Noch ${G.myOpen.length} offen.`);
  const img = await open(Camera, { label: 'Foto-Aufgabe: erst so, wie es jetzt aussieht', kind: 'before', minSek: VORHER_SEK }, true);
  let r;
  if (img && (await tryDo(async () => { r = await post('/foto/start', photoOnly(img)); }))) {
    toast('Vorher ist drin. Jetzt loslegen! Danach auf „Weiter“ tippen.', 4500);
    if (r?.id) await sendVideo(r.id, 'before', img.video);
  }
}
/** Foto-Aufgabe weiter: Nachher-Foto (falls noch keins da ist oder nochmal), dann Claudes Vorschlag speichern. */
export async function fotoWeiter(e, neu = false) {
  if (neu || !e.after_photo || !e.ai?.vorschlag && !e.ai?.wartet) {
    const wait = (+S.settings.min_minutes || 0) * 60e3 - (Date.now() - new Date(e.before_at));
    if (wait > 0) return toast(`So schnell? Noch ${Math.ceil(wait / 60e3)} Min. Erst machen, dann Foto!`);
    const img = await open(Camera, { label: 'Foto-Aufgabe: so sieht es jetzt aus', kind: 'after', minSek: pflicht() || VORHER_SEK }, true);
    if (!img || !(await tryDo(() => post(`/foto/${e.id}/nachher`, photoOnly(img))))) return;
    if (img.video) await sendVideo(e.id, 'after', img.video);
  }
  if ((await open(FotoVorschlag, { id: e.id })) === 'nochmal') return fotoWeiter(e, true);
}
export async function redo(e) {
  const img = await shoot(e.title, 'after');
  if (img && (await tryDo(() => post(`/entries/${e.id}/redo`, photoOnly(img))))) {
    toast('Neues Nachher-Foto ist drin.');
    await sendVideo(e.id, 'after', img.video);
  }
}
export async function cancel(e) {
  if (confirm('Abbrechen? Das Vorher-Foto wird gelöscht.')) await tryDo(() => post(`/entries/${e.id}/cancel`));
}
export async function join(e) {
  if (await tryDo(() => post(`/entries/${e.id}/join`))) toast(`Anfrage ist raus. ${mName(e.member_id)} muss dich noch bestätigen.`);
}
/** Wer angefangen hat: Mithelf-Anfrage annehmen oder ablehnen. */
export async function decideHelper(e, who, accept) {
  if (await tryDo(() => post(`/entries/${e.id}/pending`, { member_id: who, accept })) && accept) { rain('🤝💪✨'); toast(`${mName(who)} hilft jetzt mit!`); }
}
/** Einen offenen Dienst von jemand anderem übernehmen: Punkte und ein Bonuspunkt für mich. */
export async function takeover(e) {
  if (!confirm(`„${e.title}“ für ${mName(e.member_id)} übernehmen? Du bekommst die Punkte und +1 Bonus, ${mName(e.member_id)} hat den Dienst dann nicht mehr.`)) return;
  if (await tryDo(() => post(`/entries/${e.id}/takeover`))) { rain('🦸✨🤝'); toast(`Übernommen. ${mName(e.member_id)} bekommt Bescheid.`); }
}
export const dropEntry = e => confirm('Diese Aufgabe von der Liste nehmen?') && tryDo(() => del(`/entries/${e.id}`));
/** Admins: PIN einer Person zurücksetzen. Sie legt beim nächsten Öffnen eine neue fest. */
export async function resetPin(m) {
  if (!confirm(`PIN von ${m.name} zurücksetzen? Beim nächsten Öffnen legt ${m.name} eine neue fest.`)) return;
  if (await tryDo(() => post(`/members/${m.id}/reset-pin`))) toast(`PIN zurückgesetzt. ${m.name} kann jetzt eine neue festlegen.`);
}
/** Krank melden (sich selbst, Admins auch andere): ab heute 1 bis 3 Tage. */
export async function krank(days, memberId = S.meId) {
  let res;
  if (await tryDo(async () => { res = await post('/krank', { days, member_id: memberId }); })) {
    if (res.abstimmung && !res.angenommen) toast(`Gute Besserung! 🤒 Die Krankmeldung gilt, sobald alle Admins zugestimmt haben (fehlt noch: ${res.fehlt.join(', ')}). Bis dahin bleiben die Dienste.`, 6000);
    else toast(memberId === S.meId ? 'Gute Besserung! 🤒 Deine Dienste machen heute die anderen.' : `${mName(memberId)} ist krank gemeldet.`, 4000);
    return res;
  }
}
/** Wieder gesund: Krankentage ab morgen zurücknehmen. */
export async function gesund(memberId = S.meId) {
  if (await tryDo(() => post('/gesund', { member_id: memberId }))) toast(memberId === S.meId ? 'Schön, dass es dir besser geht! 💪' : `${mName(memberId)} ist wieder gesund gemeldet.`);
}
export async function redeem() {
  let res;
  if (await tryDo(async () => { res = await post('/redeem'); })) { rain('💰🪙✨😎'); toast(`${res.amount} Punkte eingelöst. Tagesziel geschafft!`); }
}

/** Joker einsetzen (Felix, 11.12.2026): eigenen Dienst abgeben, ohne dass er in der Quote zählt. */
export async function jokerSetzen(e, n) {
  if (!confirm(`Joker für „${e.title}“ einsetzen? Der Dienst ist dann frei für alle und zählt bei dir nicht. ${n > 1 ? `Du hast noch ${n - 1} weiteren.` : 'Das ist dein letzter Joker.'}`)) return;
  if (await tryDo(() => post(`/entries/${e.id}/joker`))) toast('Joker eingesetzt');
}
